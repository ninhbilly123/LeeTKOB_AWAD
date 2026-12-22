"""Offline 80-submission concurrency, 429/5xx retry, and cost accounting tests for K2."""

from __future__ import annotations

import io
import json
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from email.message import Message
from typing import Any

import pytest

from src.llm_client import AnthropicHttpTransport, estimate_cost_usd
from src.server import CheckerHttpServer, create_server


class _CountingErrorStream(io.BytesIO):
    def __init__(self, payload: bytes, on_close: Any) -> None:
        super().__init__(payload)
        self._on_close = on_close

    def close(self) -> None:
        self._on_close()
        super().close()


class _FakeAnthropicOkResponse:
    def __init__(self, request_id: str, model: str, in_tok: int, out_tok: int) -> None:
        body = {
            "id": request_id,
            "type": "message",
            "model": model,
            "stop_reason": "tool_use",
            "content": [
                {
                    "type": "tool_use",
                    "id": "toolu_k2",
                    "name": "submit_constraint_verdicts",
                    "input": {
                        "results": [
                            {
                                "constraint": "C2",
                                "verdict": "pass",
                                "evidence": [],
                                "reason": "Custom merge sort verified.",
                            }
                        ]
                    },
                }
            ],
            "usage": {"input_tokens": in_tok, "output_tokens": out_tok},
        }
        self._raw = json.dumps(body).encode("utf-8")
        self.headers = {"request-id": request_id}

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeAnthropicOkResponse:
        return self

    def __exit__(self, *args: object) -> None:
        return None


def _start_server(
    transport: AnthropicHttpTransport,
) -> tuple[CheckerHttpServer, threading.Thread, str]:
    server = create_server("127.0.0.1", 0, transport=transport, model_off=False)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, f"http://127.0.0.1:{port}"


def _inc_closed(lock: threading.Lock, state: dict[str, int]) -> None:
    with lock:
        state["closed_errors"] += 1


def test_80_concurrent_submissions_with_transient_429_503_and_cost_reconciliation(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """80 concurrent POST /check calls complete with 0 5xx, 0 deadlocks, and exact cost totals."""
    lock = threading.Lock()
    thread_local = threading.local()
    state = {"attempts": 0, "closed_errors": 0, "ok_calls": 0}
    recorded_sleeps: list[float] = []
    model = "claude-haiku-4-5-20251001"
    in_tok = 420
    out_tok = 75

    def bounded_sleep(seconds: float) -> None:
        with lock:
            recorded_sleeps.append(seconds)
        time.sleep(min(seconds, 0.002))

    def fake_opener(req: urllib.request.Request, timeout: float) -> _FakeAnthropicOkResponse:
        # Track retries per handler thread deterministically so scheduling stays bounded.
        local_attempt = getattr(thread_local, "attempt", 0) + 1
        thread_local.attempt = local_attempt
        with lock:
            state["attempts"] += 1
            call_num = state["attempts"]
        # Inject transient 429 and 503 on first/second attempts to exercise retry & fd close.
        if local_attempt == 1 and call_num % 5 == 0:
            hdrs = Message()
            hdrs["Retry-After"] = "0.05"
            err_stream = _CountingErrorStream(
                b'{"error":"rate_limited"}',
                lambda: _inc_closed(lock, state),
            )
            raise urllib.error.HTTPError(req.full_url, 429, "Too Many Requests", hdrs, err_stream)
        if local_attempt <= 2 and call_num % 7 == 0:
            err_stream = _CountingErrorStream(
                b'{"error":"upstream_busy"}',
                lambda: _inc_closed(lock, state),
            )
            raise urllib.error.HTTPError(
                req.full_url, 503, "Service Unavailable", Message(), err_stream
            )
        thread_local.attempt = 0
        with lock:
            state["ok_calls"] += 1
            ok_seq = state["ok_calls"]
        return _FakeAnthropicOkResponse(f"msg_k2_{ok_seq:03d}", model, in_tok, out_tok)

    transport = AnthropicHttpTransport(
        api_key="sk-ant-k2-load-test-secret",
        base_url="https://api.mwapi.dev",
        min_interval_ms=1,
        max_transient_retries=4,
        opener=fake_opener,
        sleep_fn=bounded_sleep,
    )
    server, thread, base_url = _start_server(transport)
    assert server.request_queue_size >= 80
    assert server.daemon_threads is True

    def submit_one(idx: int) -> tuple[int, dict[str, Any], str | None]:
        payload = json.dumps(
            {
                "submissionId": f"sub_load_{idx:03d}",
                "statement": "# Merge Sort\nImplement recursive merge sort.",
                "sourceCode": (
                    f"// Student {idx} (23120{idx:03d})\n"
                    "void mergeSort(int* a, int l, int r) {}\n"
                    "int main() { return 0; }\n"
                ),
                "constraints": [
                    {"id": "C1", "text": "Do not call `std::sort`."},
                    {"id": "C2", "text": "Implement recursive merge sort."},
                ],
                "studentIdentifiers": [f"23120{idx:03d}", f"Student {idx}"],
                "costCapExceeded": False,
                "model": model,
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            f"{base_url}/check",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "X-Request-Id": f"trace-load-{idx:03d}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return (
                resp.status,
                json.loads(resp.read().decode("utf-8")),
                resp.headers.get("X-Request-Id"),
            )

    try:
        with ThreadPoolExecutor(max_workers=80) as pool:
            futures = [pool.submit(submit_one, i) for i in range(80)]
            responses = [f.result(timeout=15) for f in futures]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)

    assert len(responses) == 80
    total_resp_cost = 0.0
    total_resp_in = 0
    total_resp_out = 0

    for idx, (status, body, echoed_id) in enumerate(responses):
        assert status == 200
        assert body["submissionId"] == f"sub_load_{idx:03d}"
        assert echoed_id == f"trace-load-{idx:03d}"
        assert body["results"][0]["source"] == "HARD_RULE"
        assert body["results"][0]["verdict"] == "pass"
        assert body["results"][1]["source"] == "LLM"
        assert body["results"][1]["verdict"] == "pass"
        assert len(body["callLogs"]) == 1
        call = body["callLogs"][0]
        assert call["status"] == "OK"
        total_resp_in += int(call["inputTokens"])
        total_resp_out += int(call["outputTokens"])
        total_resp_cost += float(call["estimatedCostUsd"])

    expected_per_call_cost = estimate_cost_usd(model, in_tok, out_tok)
    assert total_resp_in == 80 * in_tok
    assert total_resp_out == 80 * out_tok
    assert total_resp_cost == pytest.approx(80 * expected_per_call_cost, rel=1e-6)
    assert state["closed_errors"] > 0
    assert any(s >= 2.0 for s in recorded_sleeps)
    assert any(s == pytest.approx(0.05) for s in recorded_sleeps)

    captured = capsys.readouterr()
    assert captured.out == ""
    log_records = [json.loads(line) for line in captured.err.splitlines() if line.strip()]
    completed_logs = [r for r in log_records if r["event"] == "check_completed"]
    assert len(completed_logs) == 80
    logged_cost = sum(float(r["estimatedCostUsd"]) for r in completed_logs)
    assert logged_cost == pytest.approx(total_resp_cost, rel=1e-6)
    assert "sk-ant-k2-load-test-secret" not in captured.err


def test_80_concurrent_burst_degrades_to_timeout_without_5xx_under_pacing() -> None:
    """When pacing exceeds timeoutSeconds under an 80-way burst, checker returns unsure/TIMEOUT."""
    model = "claude-haiku-4-5-20251001"

    def fast_ok_opener(req: urllib.request.Request, timeout: float) -> _FakeAnthropicOkResponse:
        return _FakeAnthropicOkResponse("msg_burst_ok", model, 100, 20)

    transport = AnthropicHttpTransport(
        api_key="sk-ant-k2-burst",
        base_url="https://api.mwapi.dev",
        min_interval_ms=300,
        max_transient_retries=0,
        opener=fast_ok_opener,
        sleep_fn=lambda s: time.sleep(min(s, 0.002)),
    )
    server, thread, base_url = _start_server(transport)

    def submit_burst(idx: int) -> tuple[int, dict[str, Any]]:
        payload = json.dumps(
            {
                "submissionId": f"sub_burst_{idx:03d}",
                "statement": "# Sort",
                "sourceCode": "int main() { return 0; }\n",
                "constraints": [{"id": "C2", "text": "Use merge sort."}],
                "timeoutSeconds": 0.5,
                "model": model,
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            f"{base_url}/check",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    try:
        with ThreadPoolExecutor(max_workers=80) as pool:
            futures = [pool.submit(submit_burst, i) for i in range(80)]
            results = [f.result(timeout=15) for f in futures]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)

    assert len(results) == 80
    assert all(status == 200 for status, _ in results)
    verdicts = [body["results"][0]["verdict"] for _, body in results]
    assert all(v in {"pass", "unsure"} for v in verdicts)
    # Only ~1-2 requests can fit inside 0.5s with 300ms min_interval_ms; the rest fail fast cleanly.
    timed_out = [body for _, body in results if body["results"][0].get("unsureReason") == "TIMEOUT"]
    assert len(timed_out) >= 75
