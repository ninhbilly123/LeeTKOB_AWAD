"""Gemini API HTTP client and transport abstraction for offline testing."""

from __future__ import annotations

import http.client
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any, Protocol

DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite-preview"
DEFAULT_GEMINI_HOST = "generativelanguage.googleapis.com"
DEFAULT_TIMEOUT_SECONDS = 30.0
DEFAULT_MAX_TRANSIENT_RETRIES = 4
DEFAULT_MIN_INTERVAL_MS = 3000
_RETRY_DELAY_RE = re.compile(r"^(\d+(?:\.\d+)?)\s*(ms|s)$", re.IGNORECASE)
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


def _parse_retry_after_seconds(headers: Any) -> float | None:
    if headers is None:
        return None
    raw = headers.get("Retry-After") or headers.get("retry-after")
    if raw is None:
        return None
    text = str(raw).strip()
    try:
        parsed = float(text)
        return parsed if parsed >= 0 else None
    except ValueError:
        pass
    try:
        target = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if target.tzinfo is None:
        target = target.replace(tzinfo=UTC)
    delta = (target - datetime.now(UTC)).total_seconds()
    return max(0.0, delta)


def _find_retry_delay_value(node: Any) -> str | None:
    if isinstance(node, dict):
        if isinstance(node.get("retryDelay"), str):
            return str(node["retryDelay"])
        for value in node.values():
            found = _find_retry_delay_value(value)
            if found is not None:
                return found
    elif isinstance(node, list):
        for item in node:
            found = _find_retry_delay_value(item)
            if found is not None:
                return found
    return None


def _parse_retry_delay_seconds(raw_body: str) -> float | None:
    """Extract RetryInfo.retryDelay (e.g. '4.5s' or '1500ms') from Gemini error bodies."""
    if not raw_body.strip():
        return None
    try:
        parsed = json.loads(raw_body)
    except json.JSONDecodeError:
        parsed = None

    if parsed is not None:
        raw_delay = _find_retry_delay_value(parsed)
        if raw_delay is not None:
            match = _RETRY_DELAY_RE.match(raw_delay.strip())
            if match:
                value = float(match.group(1))
                unit = match.group(2).lower()
                seconds = value / 1000.0 if unit == "ms" else value
                if seconds >= 0:
                    return seconds

    for pattern in (_RETRY_DELAY_JSON_RE, _RETRY_IN_TEXT_RE):
        text_match = pattern.search(raw_body)
        if text_match is not None:
            try:
                parsed_sec = float(text_match.group(1))
                if parsed_sec > 0:
                    return parsed_sec
            except ValueError:
                pass
    return None


def _compute_backoff_seconds(attempt: int, retry_after: float | None = None) -> float:
    if retry_after is not None:
        return retry_after
    return min(_MAX_BACKOFF_SECONDS, float(2 * (1 << attempt)))


def _resolve_retry_hint_seconds(headers: Any, raw_body: str) -> float | None:
    retry_after = _parse_retry_after_seconds(headers)
    retry_delay = _parse_retry_delay_seconds(raw_body)
    if retry_after is not None and retry_delay is not None:
        return max(retry_after, retry_delay)
    return retry_after if retry_after is not None else retry_delay


def _resolve_min_interval_ms(explicit: int | None) -> int:
    if explicit is not None:
        return max(0, explicit)
    raw = os.environ.get("CHECKER_MIN_INTERVAL_MS", "").strip()
    if not raw:
        return DEFAULT_MIN_INTERVAL_MS
    try:
        return max(0, int(raw))
    except ValueError:
        return DEFAULT_MIN_INTERVAL_MS


class GeminiHttpTransport:
    """Calls Google Gemini REST API using GEMINI_API_KEY from environment only."""

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        *,
        max_transient_retries: int = DEFAULT_MAX_TRANSIENT_RETRIES,
        min_interval_ms: int | None = None,
        opener: Callable[[urllib.request.Request, float], Any] | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        time_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self._base_url = (
            base_url
            or os.environ.get("GEMINI_API_BASE_URL", f"https://{DEFAULT_GEMINI_HOST}/v1beta")
        ).rstrip("/")
        self._max_transient_retries = max(0, max_transient_retries)
        self._min_interval_seconds = _resolve_min_interval_ms(min_interval_ms) / 1000.0
        self._opener = opener
        self._sleep_fn = sleep_fn
        self._time_fn = time_fn
        self._pacing_lock = threading.Lock()
        self._next_allowed_at: float | None = None

    def _wait_for_pacing_slot(self, deadline: float) -> None:
        if self._min_interval_seconds <= 0:
            return
        sleep_seconds = 0.0
        with self._pacing_lock:
            now = self._time_fn()
            if self._next_allowed_at is None or now >= self._next_allowed_at:
                self._next_allowed_at = now + self._min_interval_seconds
            else:
                sleep_seconds = self._next_allowed_at - now
                if now + sleep_seconds >= deadline - 0.05:
                    raise TimeoutError("Gemini request exceeded total timeout budget while pacing")
                self._next_allowed_at = self._next_allowed_at + self._min_interval_seconds
        if sleep_seconds > 0:
            self._sleep_fn(sleep_seconds)

    def _bump_pacing_after_retry(self, delay_seconds: float) -> None:
        if self._min_interval_seconds <= 0:
            return
        with self._pacing_lock:
            target = self._time_fn() + max(delay_seconds, self._min_interval_seconds)
            if self._next_allowed_at is None or target > self._next_allowed_at:
                self._next_allowed_at = target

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
        remaining_after_err = deadline - self._time_fn()
        if remaining_after_err <= backoff + 0.25:
            return False
        self._bump_pacing_after_retry(backoff)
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
            or (deadline - self._time_fn()) <= _MIN_TIMEOUT_RETRY_REMAINING_SECONDS
        ):
            return False
        self._bump_pacing_after_retry(0.5)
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

        started = self._time_fn()
        deadline = started + max(0.05, timeout_seconds)
        raw_bytes = b""
        resp_headers: dict[str, str] = {}

        self._wait_for_pacing_slot(deadline)

        for attempt in range(self._max_transient_retries + 1):
            remaining = deadline - self._time_fn()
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
                raw_error_body = exc.read(8192).decode("utf-8", errors="replace")
                detail = raw_error_body[:300]
                if exc.code in _RETRYABLE_HTTP_CODES and self._sleep_for_retry(
                    attempt,
                    deadline,
                    _resolve_retry_hint_seconds(exc.headers, raw_error_body),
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

        latency_ms = int((self._time_fn() - started) * 1000)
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
