"""Orchestrates hard rules first, then LLM semantic constraint checking with guardrails."""

from __future__ import annotations

import os
import time
from collections.abc import Sequence

from src.guardrails import make_unsure_findings, validate_and_map_llm_output
from src.hard_rules import check_hard_rule
from src.llm_client import (
    DEFAULT_TIMEOUT_SECONDS,
    LlmTransport,
    create_default_transport,
    estimate_cost_usd,
    resolve_default_model,
)
from src.models import (
    CallStatus,
    CheckerResult,
    ConstraintFinding,
    ConstraintInput,
    ModelCallLog,
)
from src.sanitizer import PROMPT_VERSION, build_semantic_prompt, sanitize_cpp_source
from src.structured_logger import redact_sensitive_string, utc_iso_now

_SCHEMA_RETRY_SUFFIX = (
    "SCHEMA REPAIR REMINDER: Your previous response violated the required JSON schema. "
    'Return ONLY raw JSON matching {"results": [{"constraint": "<id>", '
    '"verdict": "pass"|"violation"|"unsure", '
    '"evidence": [{"line": <int>, "text": "<exact line>"}], "reason": "<string>"}]}. '
    "Do NOT include deduction/score fields, and include at least one valid evidence "
    "line for any violation."
)


_MAX_RAW_RESPONSE_CHARS = 32768
_MIN_RETRY_BUDGET_SECONDS = 1.0


def is_model_off() -> bool:
    """Return True when MODEL_OFF=1 (or truthy) disables all LLM calls."""
    return os.environ.get("MODEL_OFF", "").strip().lower() in {"1", "true", "yes"}


def check_submission(
    submission_id: str,
    statement: str,
    source_code: str,
    constraints: Sequence[ConstraintInput],
    *,
    student_identifiers: Sequence[str] = (),
    transport: LlmTransport | None = None,
    model: str | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    model_off: bool | None = None,
    cost_cap_exceeded: bool = False,
    max_schema_retries: int = 1,
) -> CheckerResult:
    """Run hard rules first, then evaluate semantic constraints via the LLM."""
    checked_at = utc_iso_now()
    resolved_model = model or resolve_default_model()
    off = is_model_off() if model_off is None else model_off

    findings_by_id: dict[str, ConstraintFinding] = {}
    semantic_constraints: list[ConstraintInput] = []

    hard_rules_started_at = utc_iso_now()
    hard_rules_start_mono = time.monotonic()
    for constraint in constraints:
        hard_finding = check_hard_rule(source_code, constraint)
        if hard_finding is not None:
            findings_by_id[constraint["id"]] = hard_finding
        else:
            semantic_constraints.append(constraint)
    hard_rules_ms = max(0, int(round((time.monotonic() - hard_rules_start_mono) * 1000)))
    hard_rules_ended_at = utc_iso_now()

    if not semantic_constraints:
        return {
            "submissionId": submission_id,
            "results": [findings_by_id[c["id"]] for c in constraints],
            "model": None,
            "promptVersion": None,
            "checkedAt": checked_at,
            "hardRulesMs": hard_rules_ms,
            "hardRulesStartedAt": hard_rules_started_at,
            "hardRulesEndedAt": hard_rules_ended_at,
            "callLogs": [],
        }

    if off:
        for f in make_unsure_findings(
            semantic_constraints,
            "MODEL_OFF",
            "Semantic checking skipped because MODEL_OFF=1.",
        ):
            findings_by_id[f["constraint"]] = f
        return {
            "submissionId": submission_id,
            "results": [findings_by_id[c["id"]] for c in constraints],
            "model": None,
            "promptVersion": None,
            "checkedAt": checked_at,
            "hardRulesMs": hard_rules_ms,
            "hardRulesStartedAt": hard_rules_started_at,
            "hardRulesEndedAt": hard_rules_ended_at,
            "callLogs": [],
        }

    if cost_cap_exceeded:
        for f in make_unsure_findings(
            semantic_constraints,
            "COST_CAP_EXCEEDED",
            "Lab LLM cost cap exceeded; remaining semantic constraints skipped and "
            "routed to TA manual review.",
        ):
            findings_by_id[f["constraint"]] = f
        return {
            "submissionId": submission_id,
            "results": [findings_by_id[c["id"]] for c in constraints],
            "model": None,
            "promptVersion": None,
            "checkedAt": checked_at,
            "hardRulesMs": hard_rules_ms,
            "hardRulesStartedAt": hard_rules_started_at,
            "hardRulesEndedAt": hard_rules_ended_at,
            "callLogs": [],
        }

    sanitized = sanitize_cpp_source(source_code, student_identifiers=student_identifiers)
    active_transport = transport if transport is not None else create_default_transport()

    call_logs: list[ModelCallLog] = []
    actual_model = resolved_model
    max_attempts = max(0, max_schema_retries) + 1
    effective_timeout = max(0.05, timeout_seconds)
    total_deadline = time.monotonic() + effective_timeout

    # Evaluate each semantic constraint in its own isolated prompt so sibling
    # constraint wording cannot bleed across verdicts or double-penalize one defect.
    for semantic_constraint in semantic_constraints:
        single_batch: list[ConstraintInput] = [semantic_constraint]
        prompt = build_semantic_prompt(statement, single_batch, sanitized)
        semantic_findings: list[ConstraintFinding] = []

        for attempt in range(max_attempts):
            remaining_budget = total_deadline - time.monotonic()
            if attempt > 0 and remaining_budget < _MIN_RETRY_BUDGET_SECONDS:
                break
            if remaining_budget <= 0.0:
                budget_ts = utc_iso_now()
                semantic_findings = make_unsure_findings(
                    single_batch,
                    "TIMEOUT",
                    f"Model call exceeded {timeout_seconds}s timeout limit; "
                    "routed to TA manual review.",
                )
                call_logs.append(
                    {
                        "callOrdinal": len(call_logs) + 1,
                        "requestId": "",
                        "model": actual_model,
                        "promptVersion": PROMPT_VERSION,
                        "constraints": [semantic_constraint["id"]],
                        "sanitizedPrompt": prompt,
                        "rawResponse": None,
                        "inputTokens": 0,
                        "outputTokens": 0,
                        "latencyMs": 0,
                        "estimatedCostUsd": 0.0,
                        "status": "TIMEOUT",
                        "startedAt": budget_ts,
                        "endedAt": budget_ts,
                    }
                )
                break

            attempt_timeout = (
                effective_timeout if attempt == 0 and len(call_logs) == 0 else remaining_budget
            )
            attempt_prompt = prompt if attempt == 0 else f"{prompt}\n\n{_SCHEMA_RETRY_SUFFIX}"
            call_started_at = utc_iso_now()
            started = time.monotonic()
            call_status: CallStatus
            request_id = ""
            actual_model = resolved_model
            raw_response_text: str | None = None
            input_tokens = 0
            output_tokens = 0
            latency_ms = 0

            try:
                raw_resp = active_transport.generate(
                    attempt_prompt, resolved_model, attempt_timeout
                )
                if time.monotonic() > total_deadline:
                    raise TimeoutError(
                        f"Model call exceeded total {effective_timeout}s timeout budget."
                    )
                request_id = raw_resp.request_id
                actual_model = raw_resp.model
                raw_response_text = raw_resp.text[:_MAX_RAW_RESPONSE_CHARS]
                input_tokens = raw_resp.input_tokens
                output_tokens = raw_resp.output_tokens
                latency_ms = raw_resp.latency_ms
                semantic_findings, call_status = validate_and_map_llm_output(
                    raw_resp.text,
                    single_batch,
                    sanitized.original_lines,
                    sanitized.sanitized_lines,
                )
            except TimeoutError:
                latency_ms = int((time.monotonic() - started) * 1000)
                call_status = "TIMEOUT"
                semantic_findings = make_unsure_findings(
                    single_batch,
                    "TIMEOUT",
                    f"Model call exceeded {timeout_seconds}s timeout limit; "
                    "routed to TA manual review.",
                )
            except Exception as exc:
                latency_ms = int((time.monotonic() - started) * 1000)
                call_status = "PROVIDER_ERROR"
                err_msg = str(exc)
                raw_summary = (
                    err_msg.split(":", 1)[0]
                    if err_msg.startswith(
                        (
                            "Anthropic HTTP ",
                            "Anthropic network error",
                            "Gemini HTTP ",
                            "Gemini network error",
                        )
                    )
                    else type(exc).__name__
                )
                err_summary = redact_sensitive_string(raw_summary, student_identifiers)
                semantic_findings = make_unsure_findings(
                    single_batch,
                    "PROVIDER_ERROR",
                    f"Model call failed ({err_summary}); routed to TA manual review.",
                )

            call_ended_at = utc_iso_now()
            call_logs.append(
                {
                    "callOrdinal": len(call_logs) + 1,
                    "requestId": request_id,
                    "model": actual_model,
                    "promptVersion": PROMPT_VERSION,
                    "constraints": [semantic_constraint["id"]],
                    "sanitizedPrompt": attempt_prompt,
                    "rawResponse": raw_response_text,
                    "inputTokens": input_tokens,
                    "outputTokens": output_tokens,
                    "latencyMs": latency_ms,
                    "estimatedCostUsd": estimate_cost_usd(
                        actual_model, input_tokens, output_tokens
                    ),
                    "status": call_status,
                    "startedAt": call_started_at,
                    "endedAt": call_ended_at,
                }
            )

            # Proposal §2.2 & E3: retry once ONLY when output fails schema validation.
            if call_status != "SCHEMA_INVALID":
                break

        for finding in semantic_findings:
            findings_by_id[finding["constraint"]] = finding

    return {
        "submissionId": submission_id,
        "results": [findings_by_id[c["id"]] for c in constraints],
        "model": actual_model,
        "promptVersion": PROMPT_VERSION,
        "checkedAt": checked_at,
        "hardRulesMs": hard_rules_ms,
        "hardRulesStartedAt": hard_rules_started_at,
        "hardRulesEndedAt": hard_rules_ended_at,
        "callLogs": call_logs,
    }
