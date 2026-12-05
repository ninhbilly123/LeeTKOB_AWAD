"""Offline tests for GeminiHttpTransport 429 retryDelay, pacing, and HTTPS_PROXY."""

from __future__ import annotations

import io
import json
import socket
import threading
import urllib.error
import urllib.request
from email.message import Message
from pathlib import Path
from typing import Any

import pytest

from src.cli import main
from src.guardrails import validate_and_map_llm_output
from src.llm_client import (
    DEFAULT_ANTHROPIC_MODEL,
    DEFAULT_GEMINI_HOST,
    DEFAULT_GEMINI_MODEL,
    AnthropicHttpTransport,
    GeminiHttpTransport,
    _parse_retry_delay_seconds,
    create_default_transport,
    estimate_cost_usd,
    resolve_default_model,
    resolve_provider,
)
from src.models import ConstraintInput


class _FakeOkResponse:
    def __init__(self, body: dict[str, Any]) -> None:
        self._raw = json.dumps(body).encode("utf-8")
        self.headers = {"x-goog-request-id": "req_429_ok"}

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeOkResponse:
        return self

    def __exit__(self, *args: object) -> None:
        return None


def _ok_body() -> dict[str, Any]:
    return {
        "responseId": "req_429_ok",
        "modelVersion": "gemini-3.1-flash-lite-preview",
        "candidates": [{"content": {"parts": [{"text": '{"results":[]}'}]}}],
        "usageMetadata": {"promptTokenCount": 25, "candidatesTokenCount": 8},
    }


def test_parse_retry_delay_seconds_handles_seconds_and_milliseconds() -> None:
    """Gemini RetryInfo JSON payloads parse cleanly into float seconds."""
    sec_body = json.dumps(
        {
            "error": {
                "code": 429,
                "details": [
                    {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "4.5s"}
                ],
            }
        }
    )
    ms_body = json.dumps({"error": {"details": [{"retryDelay": "1500ms"}]}})
    assert _parse_retry_delay_seconds(sec_body) == pytest.approx(4.5)
    assert _parse_retry_delay_seconds(ms_body) == pytest.approx(1.5)
    assert _parse_retry_delay_seconds("not-json") is None


def test_gemini_transport_uses_json_retry_delay_and_exponential_429_backoff() -> None:
    """HTTP 429 honors Gemini JSON retryDelay (or Retry-After) and falls back to 2s/4s."""
    sleeps: list[float] = []
    attempts = 0
    seen_urls: list[str] = []

    def fake_opener(req: urllib.request.Request, timeout: float) -> _FakeOkResponse:
        nonlocal attempts
        attempts += 1
        seen_urls.append(req.full_url)
        if attempts == 1:
            hdrs = Message()
            hdrs["Retry-After"] = "0.2"
            err_body = json.dumps(
                {
                    "error": {
                        "code": 429,
                        "status": "RESOURCE_EXHAUSTED",
                        "details": [{"retryDelay": "0.45s"}],
                    }
                }
            ).encode("utf-8")
            raise urllib.error.HTTPError(
                req.full_url, 429, "Too Many Requests", hdrs, io.BytesIO(err_body)
            )
        if attempts == 2:
            # No Retry-After and no retryDelay -> exponential 429 backoff on attempt=1 -> 4.0s
            raise urllib.error.HTTPError(
                req.full_url, 429, "Too Many Requests", Message(), io.BytesIO(b"rate limit")
            )
        return _FakeOkResponse(_ok_body())

    transport = GeminiHttpTransport(
        api_key="offline-test-key",
        opener=fake_opener,
        sleep_fn=sleeps.append,
        min_interval_ms=0,
        max_transient_retries=3,
    )
    resp = transport.generate("prompt", "gemini-3.1-flash-lite-preview", timeout_seconds=20.0)
    assert attempts == 3
    assert sleeps == [0.45, 4.0]
    assert resp.request_id == "req_429_ok"
    assert all(url.startswith(f"https://{DEFAULT_GEMINI_HOST}/v1beta/models/") for url in seen_urls)


def test_gemini_transport_pacing_respects_checker_min_interval_ms(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """CHECKER_MIN_INTERVAL_MS paces consecutive requests without double-sleeping."""
    monkeypatch.setenv("CHECKER_MIN_INTERVAL_MS", "2500")
    now = 100.0
    sleeps: list[float] = []

    def fake_time() -> float:
        return now

    def fake_sleep(seconds: float) -> None:
        nonlocal now
        sleeps.append(round(seconds, 3))
        now += seconds

    def fake_opener(req: urllib.request.Request, timeout: float) -> _FakeOkResponse:
        return _FakeOkResponse(_ok_body())

    transport = GeminiHttpTransport(
        api_key="offline-test-key",
        opener=fake_opener,
        sleep_fn=fake_sleep,
        time_fn=fake_time,
    )
    transport.generate("p1", "gemini-3.1-flash-lite-preview", timeout_seconds=20.0)
    # 1.0s elapsed naturally -> should sleep remaining 1.5s
    now += 1.0
    transport.generate("p2", "gemini-3.1-flash-lite-preview", timeout_seconds=20.0)
    # 3.0s elapsed already (>= 2.5s) -> should sleep 0s
    now += 3.0
    transport.generate("p3", "gemini-3.1-flash-lite-preview", timeout_seconds=20.0)

    assert sleeps == [1.5]


def test_gemini_transport_honors_https_proxy_offline(monkeypatch: pytest.MonkeyPatch) -> None:
    """urllib.request.urlopen honors HTTPS_PROXY and requests CONNECT to generativelanguage host."""
    captured_connect: list[str] = []
    server_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_sock.bind(("127.0.0.1", 0))
    server_sock.listen(1)
    proxy_port = server_sock.getsockname()[1]

    def _accept_once() -> None:
        conn, _ = server_sock.accept()
        with conn:
            data = conn.recv(1024).decode("ascii", errors="replace")
            captured_connect.append(data.splitlines()[0] if data else "")
            conn.sendall(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")

    thread = threading.Thread(target=_accept_once, daemon=True)
    thread.start()
    monkeypatch.setenv("HTTPS_PROXY", f"http://127.0.0.1:{proxy_port}")
    monkeypatch.setenv("https_proxy", f"http://127.0.0.1:{proxy_port}")
    monkeypatch.delenv("NO_PROXY", raising=False)
    monkeypatch.delenv("no_proxy", raising=False)
    monkeypatch.setattr(urllib.request, "_opener", None)

    transport = GeminiHttpTransport(
        api_key="offline-test-key",
        min_interval_ms=0,
        max_transient_retries=0,
    )
    try:
        with pytest.raises(RuntimeError):
            transport.generate("prompt", "gemini-3.1-flash-lite-preview", timeout_seconds=3.0)
    finally:
        thread.join(timeout=2.0)
        server_sock.close()

    assert captured_connect
    assert f"CONNECT {DEFAULT_GEMINI_HOST}:443" in captured_connect[0]


def test_cli_emits_valid_jsonl_when_api_key_missing_offline(tmp_path: Path) -> None:
    """Missing key degrades semantic pairs to unsure/PROVIDER_ERROR without corrupting JSONL."""
    dataset = tmp_path / "ds"
    prob = dataset / "problems" / "p1"
    sol = dataset / "solutions" / "p1"
    prob.mkdir(parents=True)
    sol.mkdir(parents=True)
    (prob / "statement.md").write_text("# P1\nImplement merge sort.\n", encoding="utf-8")
    (prob / "constraints.json").write_text(
        json.dumps([{"id": "C1", "text": "Use merge sort."}]), encoding="utf-8"
    )
    (sol / "s01.cpp").write_text("int main() { return 0; }\n", encoding="utf-8")
    out_file = tmp_path / "preds.jsonl"

    code = main(["--data", str(dataset), "--output", str(out_file)], env={})
    assert code == 0
    rows = [json.loads(line) for line in out_file.read_text(encoding="utf-8").splitlines() if line]
    assert len(rows) == 1
    assert rows[0]["verdict"] == "unsure"


def test_anthropic_transport_sends_messages_payload_and_retries_429_529() -> None:
    """AnthropicHttpTransport normalizes proxy base URL, sends x-api-key, and retries 429/529."""
    sleeps: list[float] = []
    captured_reqs: list[tuple[str, dict[str, str], dict[str, Any]]] = []
    attempts = 0

    def fake_opener(req: urllib.request.Request, timeout: float) -> _FakeOkResponse:
        nonlocal attempts
        attempts += 1
        headers = {k.lower(): v for k, v in req.header_items()}
        raw_data = req.data if isinstance(req.data, bytes) else b"{}"
        payload = json.loads(raw_data.decode("utf-8"))
        captured_reqs.append((req.full_url, headers, payload))
        if attempts == 1:
            hdrs = Message()
            hdrs["Retry-After"] = "0.5"
            raise urllib.error.HTTPError(
                req.full_url, 429, "Too Many Requests", hdrs, io.BytesIO(b"rate_limit")
            )
        if attempts == 2:
            raise urllib.error.HTTPError(
                req.full_url, 529, "Overloaded", Message(), io.BytesIO(b"overloaded")
            )
        return _FakeOkResponse(
            {
                "id": "msg_anthropic_ok",
                "type": "message",
                "model": "claude-haiku-4-5-20251001",
                "content": [{"type": "text", "text": '{"results":[]}'}],
                "usage": {"input_tokens": 120, "output_tokens": 24},
            }
        )

    transport = AnthropicHttpTransport(
        api_key="sk-offline-test",
        base_url="https://api.mwapi.dev/",
        opener=fake_opener,
        sleep_fn=sleeps.append,
        min_interval_ms=0,
        max_transient_retries=3,
    )
    resp = transport.generate("check this code", "claude-haiku-4-5-20251001", timeout_seconds=20.0)
    assert attempts == 3
    assert sleeps == [0.5, 4.0]
    assert resp.request_id == "msg_anthropic_ok"
    assert resp.model == "claude-haiku-4-5-20251001"
    assert resp.input_tokens == 120
    assert resp.output_tokens == 24
    assert resp.text == '{"results":[]}'

    url, headers, payload = captured_reqs[0]
    assert url == "https://api.mwapi.dev/v1/messages"
    assert headers["x-api-key"] == "sk-offline-test"
    assert headers["anthropic-version"] == "2023-06-01"
    assert payload["model"] == "claude-haiku-4-5-20251001"
    assert payload["temperature"] == 0.0
    assert payload["messages"] == [{"role": "user", "content": "check this code"}]
    assert payload["tool_choice"] == {"type": "tool", "name": "submit_constraint_verdicts"}
    assert len(payload["tools"]) == 1
    assert payload["tools"][0]["name"] == "submit_constraint_verdicts"


def test_anthropic_transport_extracts_tool_use_json_and_preserves_fence_rejection() -> None:
    """Forced tool_use yields raw JSON for guardrails; plain fenced text is never stripped."""
    tool_result = {
        "results": [
            {
                "constraint": "C2",
                "verdict": "violation",
                "evidence": [{"line": 2, "text": "std::sort(v.begin(), v.end());"}],
                "reason": "Uses std::sort instead of custom merge sort.",
            }
        ]
    }
    responses = iter(
        [
            {
                "id": "msg_tool_ok",
                "type": "message",
                "model": "claude-haiku-4-5-20251001",
                "stop_reason": "tool_use",
                "content": [
                    {
                        "type": "tool_use",
                        "id": "toolu_01",
                        "name": "submit_constraint_verdicts",
                        "input": tool_result,
                    }
                ],
                "usage": {"input_tokens": 100, "output_tokens": 40},
            },
            {
                "id": "msg_fenced_fallback",
                "type": "message",
                "model": "claude-haiku-4-5-20251001",
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": f"```json\n{json.dumps(tool_result)}\n```"}],
                "usage": {"input_tokens": 100, "output_tokens": 42},
            },
        ]
    )

    def fake_opener(req: urllib.request.Request, timeout: float) -> _FakeOkResponse:
        return _FakeOkResponse(next(responses))

    transport = AnthropicHttpTransport(
        api_key="sk-offline-test",
        base_url="https://api.mwapi.dev",
        opener=fake_opener,
        min_interval_ms=0,
        max_transient_retries=0,
    )
    constraints: list[ConstraintInput] = [{"id": "C2", "text": "Implement merge sort manually."}]
    code_lines = ["int main() {", "  std::sort(v.begin(), v.end());", "}"]

    ok_resp = transport.generate("prompt", "claude-haiku-4-5-20251001", timeout_seconds=10.0)
    assert json.loads(ok_resp.text) == tool_result
    findings, status = validate_and_map_llm_output(
        ok_resp.text, constraints, code_lines, code_lines
    )
    assert status == "OK"
    assert findings[0]["verdict"] == "violation"
    assert findings[0]["evidence"] == [{"line": 2, "text": "std::sort(v.begin(), v.end());"}]

    fenced_resp = transport.generate("prompt", "claude-haiku-4-5-20251001", timeout_seconds=10.0)
    assert fenced_resp.text.startswith("```json")
    fenced_findings, fenced_status = validate_and_map_llm_output(
        fenced_resp.text, constraints, code_lines, code_lines
    )
    assert fenced_status == "SCHEMA_INVALID"
    assert fenced_findings[0]["verdict"] == "unsure"
    assert fenced_findings[0]["unsureReason"] == "SCHEMA_INVALID"


def test_provider_and_model_resolution_prefers_anthropic_and_keeps_gemini_fallback() -> None:
    """Auto-detection selects Anthropic when ANTHROPIC_API_KEY is set and falls back to Gemini."""
    assert resolve_provider({"ANTHROPIC_API_KEY": "sk-test"}) == "anthropic"
    assert resolve_provider({"ANTHROPIC_API_KEY": "sk-test", "GEMINI_API_KEY": "g-test"}) == (
        "anthropic"
    )
    assert resolve_provider({"GEMINI_API_KEY": "g-test"}) == "gemini"
    assert resolve_provider({"LLM_PROVIDER": "gemini", "ANTHROPIC_API_KEY": "sk-test"}) == "gemini"

    assert resolve_default_model({"ANTHROPIC_API_KEY": "sk-test"}) == DEFAULT_ANTHROPIC_MODEL
    assert (
        resolve_default_model(
            {"ANTHROPIC_API_KEY": "sk-test", "ANTHROPIC_MODEL": "claude-sonnet-4-6"}
        )
        == "claude-sonnet-4-6"
    )
    assert resolve_default_model({"GEMINI_API_KEY": "g-test"}) == DEFAULT_GEMINI_MODEL
    assert isinstance(
        create_default_transport({"ANTHROPIC_API_KEY": "sk-test"}), AnthropicHttpTransport
    )
    assert isinstance(create_default_transport({"GEMINI_API_KEY": "g-test"}), GeminiHttpTransport)
    assert estimate_cost_usd("claude-haiku-4-5-20251001", 1000, 500) == pytest.approx(0.0035)
