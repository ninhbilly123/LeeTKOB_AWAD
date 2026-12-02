"""Gemini API HTTP client and transport abstraction for offline testing."""

from __future__ import annotations

import http.client
import json
import os
import re
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite-preview"
DEFAULT_TIMEOUT_SECONDS = 20.0
DEFAULT_MAX_TRANSIENT_RETRIES = 4
_MAX_BACKOFF_SECONDS = 20.0
_PER_ATTEMPT_SOCKET_CAP_SECONDS = 30.0
_MIN_TIMEOUT_RETRY_REMAINING_SECONDS = 5.0
_RETRYABLE_HTTP_CODES = frozenset({429, 502, 503, 504})
_RETRY_DELAY_JSON_RE = re.compile(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"')
_RETRY_IN_TEXT_RE = re.compile(r"retry in (\d+(?:\.\d+)?)s", re.IGNORECASE)

# Reference paid-tier USD rates per 1M tokens for cost estimation (free-tier actual spend is $0).
_ESTIMATED_RATES_PER_1M: dict[str, tuple[float, float]] = {
    "gemini-3.1-flash-lite": (0.10, 0.40),
    "gemini-2.5-flash-lite": (0.10, 0.40),
    "gemini-2.5-flash": (0.30, 2.50),
    "gemini-2.0-flash": (0.10, 0.40),
}


@dataclass(frozen=True, slots=True)
class LlmRawResponse:
    """Raw provider response with token/request metadata."""

    text: str
    request_id: str
    model: str
    input_tokens: int
    output_tokens: int
    latency_ms: int


class LlmTransport(Protocol):
    """Transport protocol so unit tests can inject offline fake models."""

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse: ...


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    """Estimate paid-tier USD cost from token counts for reporting."""
    in_rate, out_rate = (0.10, 0.40)
    lower = model.lower()
    for prefix, rates in _ESTIMATED_RATES_PER_1M.items():
        if prefix in lower:
            in_rate, out_rate = rates
            break
    cost = (input_tokens * in_rate + output_tokens * out_rate) / 1_000_000.0
    return round(cost, 8)


def _parse_retry_after_seconds(headers: Any, body_text: str = "") -> float | None:
    if headers is not None:
        raw = headers.get("Retry-After") or headers.get("retry-after")
        if raw is not None:
            try:
                parsed = float(str(raw).strip())
                if parsed >= 0:
                    return parsed
            except ValueError:
                pass

    if body_text:
        try:
            body_json = json.loads(body_text)
        except ValueError:
            body_json = None
        if isinstance(body_json, dict):
            err_obj = body_json.get("error")
            details = err_obj.get("details") if isinstance(err_obj, dict) else None
            if isinstance(details, list):
                for item in details:
                    if not isinstance(item, dict):
                        continue
                    delay_str = item.get("retryDelay")
                    if isinstance(delay_str, str) and delay_str.endswith("s"):
                        try:
                            parsed = float(delay_str[:-1])
                            if parsed > 0:
                                return parsed
                        except ValueError:
                            pass

        for pattern in (_RETRY_DELAY_JSON_RE, _RETRY_IN_TEXT_RE):
            match = pattern.search(body_text)
            if match is not None:
                try:
                    parsed = float(match.group(1))
                    if parsed > 0:
                        return parsed
                except ValueError:
                    pass
    return None


def _compute_backoff_seconds(attempt: int, retry_after: float | None = None) -> float:
    if retry_after is not None:
        return retry_after
    return min(_MAX_BACKOFF_SECONDS, float(2 * (1 << attempt)))


class GeminiHttpTransport:
    """Calls Google Gemini REST API using GEMINI_API_KEY from environment only."""

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        *,
        max_transient_retries: int = DEFAULT_MAX_TRANSIENT_RETRIES,
        opener: Callable[[urllib.request.Request, float], Any] | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
    ) -> None:
        self._api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self._base_url = (
            base_url
            or os.environ.get(
                "GEMINI_API_BASE_URL", "https://generativelanguage.googleapis.com/v1beta"
            )
        ).rstrip("/")
        self._max_transient_retries = max(0, max_transient_retries)
        self._opener = opener
        self._sleep_fn = sleep_fn

    def _open_request(self, req: urllib.request.Request, timeout_seconds: float) -> Any:
        if self._opener is not None:
            return self._opener(req, timeout_seconds)
        return urllib.request.urlopen(req, timeout=timeout_seconds)

    def _sleep_for_retry(
        self,
        attempt: int,
        deadline: float,
        retry_after: float | None = None,
    ) -> bool:
        if attempt >= self._max_transient_retries:
            return False
        backoff = _compute_backoff_seconds(attempt, retry_after)
        remaining_after_err = deadline - time.monotonic()
        if remaining_after_err <= backoff + 0.25:
            return False
        self._sleep_fn(backoff)
        return True

    def _sleep_for_timeout_retry(
        self,
        attempt: int,
        attempt_timeout: float,
        remaining: float,
        deadline: float,
    ) -> bool:
        if (
            attempt >= self._max_transient_retries
            or attempt_timeout >= remaining
            or (deadline - time.monotonic()) <= _MIN_TIMEOUT_RETRY_REMAINING_SECONDS
        ):
            return False
        self._sleep_fn(0.5)
        return True

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        if not self._api_key:
            raise RuntimeError("GEMINI_API_KEY is not configured in the backend environment.")

        url = f"{self._base_url}/models/{model}:generateContent"
        payload: dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.0,
                "responseMimeType": "application/json",
            },
        }
        body_bytes = json.dumps(payload).encode("utf-8")

        started = time.monotonic()
        deadline = started + max(0.05, timeout_seconds)
        raw_bytes = b""
        resp_headers: dict[str, str] = {}

        for attempt in range(self._max_transient_retries + 1):
            remaining = deadline - time.monotonic()
            if remaining <= 0.05:
                raise TimeoutError("Gemini request exceeded total timeout budget")

            req = urllib.request.Request(
                url=url,
                data=body_bytes,
                method="POST",
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": self._api_key,
                },
            )

            socket_retry_threshold = (
                _PER_ATTEMPT_SOCKET_CAP_SECONDS + _MIN_TIMEOUT_RETRY_REMAINING_SECONDS
            )
            attempt_timeout = (
                min(remaining, _PER_ATTEMPT_SOCKET_CAP_SECONDS)
                if attempt < self._max_transient_retries and remaining > socket_retry_threshold
                else remaining
            )

            try:
                with self._open_request(req, attempt_timeout) as resp:
                    raw_bytes = resp.read()
                    resp_headers = {k.lower(): v for k, v in resp.headers.items()}
                break
            except urllib.error.HTTPError as exc:
                raw_err = exc.read(8192).decode("utf-8", errors="replace")
                detail = raw_err[:300]
                if exc.code in _RETRYABLE_HTTP_CODES and self._sleep_for_retry(
                    attempt,
                    deadline,
                    _parse_retry_after_seconds(exc.headers, raw_err),
                ):
                    continue
                raise RuntimeError(f"Gemini HTTP {exc.code}: {detail}") from exc
            except TimeoutError as exc:
                if self._sleep_for_timeout_retry(attempt, attempt_timeout, remaining, deadline):
                    continue
                raise TimeoutError("Gemini request timed out") from exc
            except urllib.error.URLError as exc:
                if isinstance(exc.reason, TimeoutError):
                    if self._sleep_for_timeout_retry(attempt, attempt_timeout, remaining, deadline):
                        continue
                    raise TimeoutError("Gemini request timed out") from exc
                if self._sleep_for_retry(attempt, deadline):
                    continue
                raise RuntimeError(f"Gemini network error: {exc.reason}") from exc
            except (http.client.HTTPException, ConnectionError) as exc:
                if self._sleep_for_retry(attempt, deadline):
                    continue
                raise RuntimeError(f"Gemini network error: {exc}") from exc

        latency_ms = int((time.monotonic() - started) * 1000)
        parsed = json.loads(raw_bytes.decode("utf-8"))

        candidates = parsed.get("candidates") or []
        text = ""
        if candidates:
            parts = (candidates[0].get("content") or {}).get("parts") or []
            text = "".join(str(p.get("text", "")) for p in parts if isinstance(p, dict))

        usage = parsed.get("usageMetadata") or {}
        input_tokens = int(usage.get("promptTokenCount") or 0)
        output_tokens = int(usage.get("candidatesTokenCount") or 0)
        request_id = str(
            parsed.get("responseId")
            or resp_headers.get("x-goog-request-id")
            or resp_headers.get("request-id")
            or ""
        )
        resolved_model = str(parsed.get("modelVersion") or model)

        return LlmRawResponse(
            text=text,
            request_id=request_id,
            model=resolved_model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_ms=latency_ms,
        )
