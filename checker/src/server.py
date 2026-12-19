"""Internal HTTP server exposing POST /check and GET /health for judge-worker (Task N1).

Isolates LLM provider API keys (ANTHROPIC_API_KEY / GEMINI_API_KEY) inside the checker
container so neither judge-worker nor the C++ sandbox ever sees credentials.
"""

from __future__ import annotations

import json
import os
import re
import signal
import sys
import threading
import time
import uuid
from collections.abc import Sequence
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from src.llm_client import DEFAULT_TIMEOUT_SECONDS, LlmTransport, create_default_transport
from src.models import CheckerResult, ConstraintInput
from src.semantic_checker import check_submission, is_model_off
from src.structured_logger import emit_structured_log

DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 8000
MAX_REQUEST_BYTES = 1_048_576  # 1 MiB safety cap for internal check requests
_REQUEST_ID_RE = re.compile(r"^[\w.:-]{1,128}$")


def resolve_request_id(raw: str | None) -> str:
    """Return sanitized incoming X-Request-Id or generate a fresh UUID."""
    if raw is not None:
        trimmed = raw.strip()
        if _REQUEST_ID_RE.match(trimmed):
            return trimmed
    return str(uuid.uuid4())


class CheckerRequestError(ValueError):
    """Raised when a POST /check payload violates the internal contract."""


def parse_check_request(payload: Any) -> dict[str, Any]:
    """Validate and normalize a JSON payload for POST /check."""
    if not isinstance(payload, dict):
        raise CheckerRequestError("Request body must be a JSON object.")

    submission_id = payload.get("submissionId")
    if not isinstance(submission_id, str) or not submission_id.strip():
        raise CheckerRequestError("Field 'submissionId' must be a non-empty string.")

    source_code = payload.get("sourceCode")
    if not isinstance(source_code, str) or not source_code.strip():
        raise CheckerRequestError("Field 'sourceCode' must be a non-empty string.")

    statement = payload.get("statement", "")
    if not isinstance(statement, str):
        raise CheckerRequestError("Field 'statement' must be a string.")

    raw_constraints = payload.get("constraints")
    if not isinstance(raw_constraints, list):
        raise CheckerRequestError("Field 'constraints' must be an array.")

    constraints: list[ConstraintInput] = []
    for idx, item in enumerate(raw_constraints):
        if not isinstance(item, dict):
            raise CheckerRequestError(f"constraints[{idx}] must be an object.")
        cid = item.get("id")
        ctext = item.get("text")
        if not isinstance(cid, str) or not cid.strip():
            raise CheckerRequestError(f"constraints[{idx}].id must be a non-empty string.")
        if not isinstance(ctext, str) or not ctext.strip():
            raise CheckerRequestError(f"constraints[{idx}].text must be a non-empty string.")
        constraints.append({"id": cid.strip(), "text": ctext.strip()})

    raw_identifiers = payload.get("studentIdentifiers", [])
    if not isinstance(raw_identifiers, list) or not all(
        isinstance(x, str) for x in raw_identifiers
    ):
        raise CheckerRequestError("Field 'studentIdentifiers' must be an array of strings.")

    cost_cap_exceeded = payload.get("costCapExceeded", False)
    if not isinstance(cost_cap_exceeded, bool):
        raise CheckerRequestError("Field 'costCapExceeded' must be a boolean.")

    timeout_raw = payload.get("timeoutSeconds", DEFAULT_TIMEOUT_SECONDS)
    if (
        isinstance(timeout_raw, bool)
        or not isinstance(timeout_raw, (int, float))
        or timeout_raw <= 0
    ):
        raise CheckerRequestError("Field 'timeoutSeconds' must be a positive number.")

    model = payload.get("model")
    if model is not None and (not isinstance(model, str) or not model.strip()):
        raise CheckerRequestError("Field 'model' must be a non-empty string when provided.")

    return {
        "submission_id": submission_id.strip(),
        "statement": statement,
        "source_code": source_code,
        "constraints": constraints,
        "student_identifiers": [x for x in raw_identifiers if x.strip()],
        "cost_cap_exceeded": cost_cap_exceeded,
        "timeout_seconds": float(timeout_raw),
        "model": model.strip() if isinstance(model, str) else None,
    }


class CheckerHttpServer(ThreadingHTTPServer):
    """ThreadingHTTPServer storing optional injected transport and model_off flag for tests."""

    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 128

    def __init__(
        self,
        server_address: tuple[str, int],
        *,
        transport: LlmTransport | None = None,
        model_off: bool | None = None,
    ) -> None:
        self.transport = transport
        self.model_off = model_off
        self._transport_lock = threading.Lock()
        super().__init__(server_address, CheckerRequestHandler)

    def get_shared_transport(self) -> LlmTransport:
        if self.transport is not None:
            return self.transport
        with self._transport_lock:
            if self.transport is None:
                self.transport = create_default_transport()
            return self.transport

    def handle_error(self, request: Any, client_address: Any) -> None:
        """Emit redacted single-line JSON instead of unredacted plain-text tracebacks."""
        _exc_type, exc, _tb = sys.exc_info()
        client_host = (
            str(client_address[0])
            if isinstance(client_address, tuple) and client_address
            else "unknown"
        )
        emit_structured_log(
            level="error",
            event="http_unhandled_error",
            metadata={
                "client": client_host,
                "errorType": type(exc).__name__ if exc is not None else "UnknownError",
            },
        )


class CheckerRequestHandler(BaseHTTPRequestHandler):
    """HTTP handler implementing GET /health and POST /check."""

    server: CheckerHttpServer
    _trace_id: str | None = None
    _request_id: str | None = None
    _submission_id: str | None = None
    _student_identifiers: Sequence[str] = ()

    def _reset_request_context(self, request_id: str) -> None:
        self._trace_id = request_id
        self._request_id = request_id
        self._submission_id = None
        self._student_identifiers = ()

    def log_message(self, format: str, *args: Any) -> None:
        # Emit single-line redacted JSON logs without ever logging prompts, PII, or secrets.
        message = format % args if args else format
        emit_structured_log(
            level="info",
            event="http_access",
            trace_id=self._trace_id,
            request_id=self._request_id,
            submission_id=self._submission_id,
            extra_pii=self._student_identifiers,
            metadata={
                "client": self.address_string(),
                "message": message,
            },
        )

    def log_error(self, format: str, *args: Any) -> None:
        message = format % args if args else format
        emit_structured_log(
            level="error",
            event="http_error",
            trace_id=self._trace_id,
            request_id=self._request_id,
            submission_id=self._submission_id,
            extra_pii=self._student_identifiers,
            metadata={
                "client": self.address_string(),
                "message": message,
            },
        )

    def _send_json(
        self,
        status: HTTPStatus,
        body: dict[str, Any],
        *,
        request_id: str | None = None,
    ) -> None:
        encoded = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(int(status))
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        if request_id:
            self.send_header("X-Request-Id", request_id)
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self) -> None:  # noqa: N802
        request_id = resolve_request_id(self.headers.get("X-Request-Id"))
        self._reset_request_context(request_id)
        if self.path == "/health":
            off = is_model_off() if self.server.model_off is None else self.server.model_off
            self._send_json(
                HTTPStatus.OK,
                {"status": "ok", "service": "checker", "modelOff": off},
                request_id=request_id,
            )
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not Found"}, request_id=request_id)

    def do_POST(self) -> None:  # noqa: N802
        request_id = resolve_request_id(self.headers.get("X-Request-Id"))
        self._reset_request_context(request_id)
        if self.path != "/check":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not Found"}, request_id=request_id)
            return

        content_length_raw = self.headers.get("Content-Length", "")
        try:
            content_length = int(content_length_raw)
        except ValueError:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Missing or invalid Content-Length header."},
                request_id=request_id,
            )
            return

        if content_length <= 0 or content_length > MAX_REQUEST_BYTES:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": f"Request body size must be between 1 and {MAX_REQUEST_BYTES} bytes."},
                request_id=request_id,
            )
            return

        raw_body = self.rfile.read(content_length)
        try:
            parsed_json = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": f"Invalid JSON payload: {exc}"},
                request_id=request_id,
            )
            return

        try:
            req = parse_check_request(parsed_json)
        except CheckerRequestError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)}, request_id=request_id)
            return

        self._submission_id = req["submission_id"]
        self._student_identifiers = tuple(req["student_identifiers"])

        started = time.monotonic()
        try:
            off = is_model_off() if self.server.model_off is None else self.server.model_off
            active_transport = (
                self.server.transport
                if self.server.transport is not None
                else (
                    None if off or req["cost_cap_exceeded"] else self.server.get_shared_transport()
                )
            )
            result: CheckerResult = check_submission(
                submission_id=req["submission_id"],
                statement=req["statement"],
                source_code=req["source_code"],
                constraints=req["constraints"],
                student_identifiers=req["student_identifiers"],
                transport=active_transport,
                model=req["model"],
                timeout_seconds=req["timeout_seconds"],
                model_off=self.server.model_off,
                cost_cap_exceeded=req["cost_cap_exceeded"],
            )
        except Exception as exc:
            duration_ms = int((time.monotonic() - started) * 1000)
            emit_structured_log(
                level="error",
                event="check_error",
                trace_id=request_id,
                request_id=request_id,
                submission_id=req["submission_id"],
                duration_ms=duration_ms,
                extra_pii=req["student_identifiers"],
                metadata={"errorType": type(exc).__name__},
            )
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"error": "Internal checker error."},
                request_id=request_id,
            )
            return

        call_logs = result.get("callLogs", [])
        duration_ms = int((time.monotonic() - started) * 1000)
        emit_structured_log(
            level="info",
            event="check_completed",
            trace_id=request_id,
            request_id=request_id,
            submission_id=req["submission_id"],
            duration_ms=duration_ms,
            extra_pii=req["student_identifiers"],
            metadata={
                "model": result.get("model"),
                "hardRulesMs": result.get("hardRulesMs", 0),
                "calls": len(call_logs),
                "inputTokens": sum(int(c.get("inputTokens", 0)) for c in call_logs),
                "outputTokens": sum(int(c.get("outputTokens", 0)) for c in call_logs),
                "estimatedCostUsd": round(
                    sum(float(c.get("estimatedCostUsd", 0.0)) for c in call_logs), 8
                ),
                "latencyMs": duration_ms,
                "costCapExceeded": bool(req["cost_cap_exceeded"]),
                "modelOff": bool(off),
            },
        )
        self._send_json(HTTPStatus.OK, dict(result), request_id=request_id)


def create_server(
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    *,
    transport: LlmTransport | None = None,
    model_off: bool | None = None,
) -> CheckerHttpServer:
    """Create a configured CheckerHttpServer instance."""
    return CheckerHttpServer((host, port), transport=transport, model_off=model_off)


def trigger_graceful_shutdown(server: CheckerHttpServer) -> threading.Thread:
    """Stop ThreadingHTTPServer from a daemon thread to avoid main-thread deadlock."""
    thread = threading.Thread(target=server.shutdown, daemon=True)
    thread.start()
    return thread


def main() -> int:
    """Run the internal checker HTTP server until SIGTERM/SIGINT."""
    host = os.environ.get("CHECKER_HOST", DEFAULT_HOST).strip() or DEFAULT_HOST
    port_raw = os.environ.get("CHECKER_PORT", str(DEFAULT_PORT)).strip() or str(DEFAULT_PORT)
    port = int(port_raw)
    server = create_server(host, port)

    def _handle_shutdown(_signum: int, _frame: Any) -> None:
        trigger_graceful_shutdown(server)

    signal.signal(signal.SIGTERM, _handle_shutdown)
    signal.signal(signal.SIGINT, _handle_shutdown)

    emit_structured_log(
        level="info",
        event="checker_listening",
        metadata={"host": host, "port": port, "modelOff": is_model_off()},
    )
    try:
        server.serve_forever()
    finally:
        server.server_close()
        emit_structured_log(
            level="info",
            event="checker_stopped",
            metadata={"host": host, "port": port},
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
