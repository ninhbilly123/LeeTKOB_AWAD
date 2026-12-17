"""Structured JSON logger with strict secret, PII, and prompt redaction for checker."""

from __future__ import annotations

import json
import math
import os
import re
import sys
import threading
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, Literal, TextIO

LogLevel = Literal["debug", "info", "warn", "error"]

REDACTED = "[REDACTED]"
_LOG_WRITE_LOCK = threading.Lock()
_MAX_STRING_LEN = 500
_MAX_DEPTH = 5
_MAX_SEQUENCE_ITEMS = 50

_SECRET_ENV_KEYS = (
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "LLM_API_KEY",
    "MODEL_API_KEY",
    "GOOGLE_API_KEY",
    "JWT_SECRET",
    "DATABASE_PASSWORD",
    "DATABASE_URL",
)

_FORBIDDEN_KEY_RE = re.compile(
    r"(secret|password|passwd|api[_-]?key|authorization|auth[_-]?token|"
    r"access[_-]?token|refresh[_-]?token|cookie|prompt|source[_-]?code|"
    r"raw[_-]?response|student[_-]?name|display[_-]?name|username|email|"
    r"student[_-]?identifiers|^code$|x-api-key|x-goog-api-key)",
    re.IGNORECASE,
)

_SK_ANT_RE = re.compile(r"\bsk-ant-[A-Za-z0-9_-]{8,}\b")
_SK_GENERIC_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b")
_AIZA_RE = re.compile(r"\bAIza[0-9A-Za-z_-]{16,}\b")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b")
_BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE)
_HEADER_SECRET_RE = re.compile(
    r"\b(x-api-key|x-goog-api-key|authorization)\s*[:=]\s*[^\s,;\"']+",
    re.IGNORECASE,
)
_URL_USERINFO_RE = re.compile(
    r"((?:postgres(?:ql)?|https?)://[^:\s/]+:)([^@\s/]+)(@)",
    re.IGNORECASE,
)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")


def utc_iso_now() -> str:
    """Return current UTC timestamp in ISO 8601 millisecond precision ending with Z."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _collect_sensitive_literals(extra_pii: Sequence[str] = ()) -> list[str]:
    literals: set[str] = set()
    for env_key in _SECRET_ENV_KEYS:
        val = os.environ.get(env_key, "").strip()
        if len(val) >= 6:
            literals.add(val)

    for item in extra_pii:
        cleaned = item.strip()
        if not cleaned:
            continue
        has_id_marker = any(ch.isdigit() or ch == "@" for ch in cleaned)
        if len(cleaned) >= 4 or (has_id_marker and len(cleaned) >= 2):
            literals.add(cleaned)

    return sorted(literals, key=len, reverse=True)


def redact_sensitive_string(raw: str, extra_pii: Sequence[str] = ()) -> str:
    """Scrub API keys, bearer tokens, URL credentials, emails, and student PII from text."""
    out = raw
    out = _SK_ANT_RE.sub(REDACTED, out)
    out = _SK_GENERIC_RE.sub(REDACTED, out)
    out = _AIZA_RE.sub(REDACTED, out)
    out = _JWT_RE.sub(REDACTED, out)
    out = _BEARER_RE.sub(f"Bearer {REDACTED}", out)
    out = _HEADER_SECRET_RE.sub(rf"\1={REDACTED}", out)
    out = _URL_USERINFO_RE.sub(rf"\1{REDACTED}\3", out)
    out = _EMAIL_RE.sub(REDACTED, out)

    for literal in _collect_sensitive_literals(extra_pii):
        out = re.sub(re.escape(literal), REDACTED, out, flags=re.IGNORECASE)

    if len(out) > _MAX_STRING_LEN:
        return f"{out[:_MAX_STRING_LEN]}...[truncated]"
    return out


def sanitize_log_value(
    value: Any,
    *,
    extra_pii: Sequence[str] = (),
    depth: int = 0,
) -> Any:
    """Recursively redact sensitive strings and strip forbidden keys from log structures."""
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return redact_sensitive_string(value, extra_pii)
    if depth >= _MAX_DEPTH:
        return "[TRUNCATED]"
    if isinstance(value, Mapping):
        clean: dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if _FORBIDDEN_KEY_RE.search(key_str):
                continue
            clean[key_str] = sanitize_log_value(v, extra_pii=extra_pii, depth=depth + 1)
        return clean
    if isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)):
        return [
            sanitize_log_value(item, extra_pii=extra_pii, depth=depth + 1)
            for item in list(value)[:_MAX_SEQUENCE_ITEMS]
        ]
    return redact_sensitive_string(str(value), extra_pii)


def build_structured_log(
    *,
    level: LogLevel,
    event: str,
    trace_id: str | None = None,
    request_id: str | None = None,
    submission_id: str | None = None,
    duration_ms: int | float | None = None,
    extra_pii: Sequence[str] = (),
    metadata: Mapping[str, Any] | None = None,
    ts: str | None = None,
) -> dict[str, Any]:
    """Build a sanitized single-line structured JSON log dictionary for checker."""
    resolved_trace = (
        redact_sensitive_string(trace_id.strip()) if trace_id and trace_id.strip() else None
    )
    resolved_req = (
        redact_sensitive_string(request_id.strip())
        if request_id and request_id.strip()
        else resolved_trace
    )
    resolved_sub = submission_id.strip() if submission_id and submission_id.strip() else None
    safe_event = redact_sensitive_string(event.strip() or "checker_event", extra_pii)

    payload: dict[str, Any] = {
        "ts": ts or utc_iso_now(),
        "level": level,
        "service": "checker",
        "traceId": resolved_trace,
        "requestId": resolved_req,
        "submissionId": resolved_sub,
        "event": safe_event,
    }
    if duration_ms is not None and math.isfinite(duration_ms):
        payload["durationMs"] = max(0, int(round(duration_ms)))

    if metadata:
        sanitized_meta = sanitize_log_value(metadata, extra_pii=extra_pii)
        if isinstance(sanitized_meta, dict):
            for k, v in sanitized_meta.items():
                if k not in payload:
                    payload[k] = v

    return payload


def emit_structured_log(
    *,
    level: LogLevel,
    event: str,
    trace_id: str | None = None,
    request_id: str | None = None,
    submission_id: str | None = None,
    duration_ms: int | float | None = None,
    extra_pii: Sequence[str] = (),
    metadata: Mapping[str, Any] | None = None,
    stream: TextIO | None = None,
) -> dict[str, Any]:
    """Format and write a single-line redacted JSON log record to stderr (or stream)."""
    record = build_structured_log(
        level=level,
        event=event,
        trace_id=trace_id,
        request_id=request_id,
        submission_id=submission_id,
        duration_ms=duration_ms,
        extra_pii=extra_pii,
        metadata=metadata,
    )
    target = stream if stream is not None else sys.stderr
    line = json.dumps(record, ensure_ascii=False) + "\n"
    with _LOG_WRITE_LOCK:
        target.write(line)
    return record
