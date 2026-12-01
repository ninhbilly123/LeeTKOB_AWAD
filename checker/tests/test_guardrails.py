"""Offline tests for LLM schema validation, evidence verification, and timeout guardrails."""

from __future__ import annotations

import json
import time

from src.guardrails import validate_and_map_llm_output
from src.llm_client import LlmRawResponse
from src.models import ConstraintInput
from src.semantic_checker import check_submission

_SAMPLE_CODE = "int main() {\n    int x = 1; // comment\n    return 0;\n}\n"
_CONSTRAINTS: list[ConstraintInput] = [
    {"id": "C2", "text": "Use divide and conquer.", "deduction": 4}
]


class _StaticRawTransport:
    def __init__(self, raw_text: str) -> None:
        self._raw_text = raw_text

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        return LlmRawResponse(
            text=self._raw_text,
            request_id="req_guardrail_test",
            model=model,
            input_tokens=80,
            output_tokens=20,
            latency_ms=42,
        )


class _TimeoutTransport:
    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        raise TimeoutError("Simulated provider timeout")


class _ErrorTransport:
    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        raise RuntimeError("Simulated HTTP 503")


def test_invalid_json_becomes_unsure_schema_invalid() -> None:
    """Malformed JSON from the model must degrade to unsure with SCHEMA_INVALID."""
    res = check_submission(
        "sub_bad_json",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=_StaticRawTransport("{not valid json"),
        model_off=False,
    )
    assert res["results"][0]["verdict"] == "unsure"
    assert res["results"][0]["unsureReason"] == "SCHEMA_INVALID"
    assert res["results"][0]["evidence"] == []
    assert res["callLogs"][0]["status"] == "SCHEMA_INVALID"


def test_forbidden_deduction_field_becomes_unsure_schema_invalid() -> None:
    """Any LLM output attempting to set deduction/score/marks must be rejected."""
    payload = {
        "results": [
            {
                "constraint": "C2",
                "verdict": "violation",
                "deduction": 4,
                "evidence": [{"line": 2, "text": "int x = 1;"}],
                "reason": "Violated.",
            }
        ]
    }
    res = check_submission(
        "sub_deduction",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=_StaticRawTransport(json.dumps(payload)),
        model_off=False,
    )
    assert res["results"][0]["verdict"] == "unsure"
    assert res["results"][0]["unsureReason"] == "SCHEMA_INVALID"
    assert res["callLogs"][0]["status"] == "SCHEMA_INVALID"


def test_violation_with_empty_evidence_or_bad_verdict_becomes_schema_invalid() -> None:
    """Violation without evidence lines or unknown verdict string fails schema validation."""
    empty_ev = {
        "results": [
            {"constraint": "C2", "verdict": "violation", "evidence": [], "reason": "No lines"}
        ]
    }
    bad_verdict = {
        "results": [{"constraint": "C2", "verdict": "maybe", "evidence": [], "reason": "Unclear"}]
    }
    for payload in (empty_ev, bad_verdict):
        res = check_submission(
            "sub_schema",
            "Problem statement",
            _SAMPLE_CODE,
            _CONSTRAINTS,
            transport=_StaticRawTransport(json.dumps(payload)),
            model_off=False,
        )
        assert res["results"][0]["verdict"] == "unsure"
        assert res["results"][0]["unsureReason"] == "SCHEMA_INVALID"


def test_evidence_mismatch_out_of_bounds_or_wrong_text_becomes_unsure() -> None:
    """Hallucinated evidence lines or mismatched text must coerce verdict to EVIDENCE_MISMATCH."""
    wrong_text = {
        "results": [
            {
                "constraint": "C2",
                "verdict": "violation",
                "evidence": [{"line": 2, "text": "std::sort(a, a + n);"}],
                "reason": "Hallucinated line",
            }
        ]
    }
    out_of_bounds = {
        "results": [
            {
                "constraint": "C2",
                "verdict": "violation",
                "evidence": [{"line": 99, "text": "return 0;"}],
                "reason": "Out of bounds",
            }
        ]
    }
    for payload in (wrong_text, out_of_bounds):
        res = check_submission(
            "sub_ev_mismatch",
            "Problem statement",
            _SAMPLE_CODE,
            _CONSTRAINTS,
            transport=_StaticRawTransport(json.dumps(payload)),
            model_off=False,
        )
        assert res["results"][0]["verdict"] == "unsure"
        assert res["results"][0]["unsureReason"] == "EVIDENCE_MISMATCH"
        assert res["callLogs"][0]["status"] == "EVIDENCE_MISMATCH"


def test_missing_or_duplicate_constraint_becomes_schema_invalid() -> None:
    """Missing constraints or duplicate entries are flagged as SCHEMA_INVALID."""
    multi: list[ConstraintInput] = [
        {"id": "C2", "text": "Constraint 2"},
        {"id": "C3", "text": "Constraint 3"},
    ]
    missing_c3 = json.dumps(
        {"results": [{"constraint": "C2", "verdict": "pass", "evidence": [], "reason": "ok"}]}
    )
    findings, status = validate_and_map_llm_output(
        missing_c3,
        multi,
        original_lines=["int main() {}"],
        sanitized_lines=["int main() {}"],
    )
    assert status == "SCHEMA_INVALID"
    assert findings[0]["verdict"] == "pass"
    assert findings[1]["verdict"] == "unsure"
    assert findings[1]["unsureReason"] == "SCHEMA_INVALID"


def test_timeout_becomes_unsure_timeout_with_reason_and_audit_log() -> None:
    """Exceeding timeout must degrade to unsure with TIMEOUT reason for TA queue."""
    res = check_submission(
        "sub_timeout",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=_TimeoutTransport(),
        timeout_seconds=0.5,
        model_off=False,
    )
    assert res["results"][0]["verdict"] == "unsure"
    assert res["results"][0]["unsureReason"] == "TIMEOUT"
    assert res["results"][0]["evidence"] == []
    assert res["results"][0]["reason"] is not None
    assert res["callLogs"][0]["status"] == "TIMEOUT"


def test_provider_error_and_cost_cap_become_unsure_with_reasons() -> None:
    """Provider HTTP failures and cost-cap breaches degrade safely to unsure."""
    err_res = check_submission(
        "sub_err",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=_ErrorTransport(),
        model_off=False,
    )
    assert err_res["results"][0]["verdict"] == "unsure"
    assert err_res["results"][0]["unsureReason"] == "PROVIDER_ERROR"
    assert err_res["callLogs"][0]["status"] == "PROVIDER_ERROR"

    cap_res = check_submission(
        "sub_cap",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=_ErrorTransport(),
        cost_cap_exceeded=True,
        model_off=False,
    )
    assert cap_res["results"][0]["verdict"] == "unsure"
    assert cap_res["results"][0]["unsureReason"] == "COST_CAP_EXCEEDED"
    assert cap_res["callLogs"] == []


class _SequenceRawTransport:
    def __init__(self, responses: list[str]) -> None:
        self._responses = responses
        self.calls: int = 0

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        text = self._responses[min(self.calls, len(self._responses) - 1)]
        self.calls += 1
        return LlmRawResponse(
            text=text,
            request_id=f"req_seq_{self.calls}",
            model=model,
            input_tokens=80,
            output_tokens=20,
            latency_ms=18,
        )


def test_guardrail_1_schema_rejects_code_fences_prose_and_duplicates() -> None:
    """Guardrail 1: code fences, prose JSON, bad verdict, missing/dup constraints -> unsure."""
    valid_json = json.dumps(
        {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "pass",
                    "evidence": [],
                    "reason": "Recursive divide and conquer used.",
                }
            ]
        }
    )
    bad_outputs = [
        f"```json\n{valid_json}\n```",
        f"```\n{valid_json}\n```",
        f"Here is the evaluation result:\n{valid_json}",
        f"{valid_json}\nNote: looks compliant.",
        "{not valid json",
    ]
    for raw_output in bad_outputs:
        res = check_submission(
            "sub_schema_wrap",
            "Problem statement",
            _SAMPLE_CODE,
            _CONSTRAINTS,
            transport=_StaticRawTransport(raw_output),
            model_off=False,
            max_schema_retries=0,
        )
        assert res["results"][0]["verdict"] == "unsure"
        assert res["results"][0]["unsureReason"] == "SCHEMA_INVALID"
        assert res["results"][0]["evidence"] == []
        assert res["callLogs"][0]["status"] == "SCHEMA_INVALID"

    # Duplicate constraint entry via check_submission must coerce to unsure / SCHEMA_INVALID.
    dup_payload = json.dumps(
        {
            "results": [
                {"constraint": "C2", "verdict": "pass", "evidence": [], "reason": "ok"},
                {"constraint": "C2", "verdict": "pass", "evidence": [], "reason": "dup"},
            ]
        }
    )
    dup_res = check_submission(
        "sub_dup_constraint",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=_StaticRawTransport(dup_payload),
        model_off=False,
        max_schema_retries=0,
    )
    assert dup_res["results"][0]["verdict"] == "unsure"
    assert dup_res["results"][0]["unsureReason"] == "SCHEMA_INVALID"
    assert dup_res["callLogs"][0]["status"] == "SCHEMA_INVALID"


def test_guardrail_1_schema_code_fence_triggers_single_retry_and_recovers_raw_json() -> None:
    """Code-fenced JSON triggers SCHEMA_INVALID retry; raw JSON on retry recovers cleanly."""
    raw_valid = json.dumps(
        {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "pass",
                    "evidence": [],
                    "reason": "Recursive implementation verified.",
                }
            ]
        }
    )
    recovering_transport = _SequenceRawTransport([f"```json\n{raw_valid}\n```", raw_valid])
    recovered = check_submission(
        "sub_fence_retry_ok",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=recovering_transport,
        model_off=False,
    )
    assert recovering_transport.calls == 2
    assert recovered["results"][0]["verdict"] == "pass"
    assert recovered["results"][0]["unsureReason"] is None
    assert [log["status"] for log in recovered["callLogs"]] == ["SCHEMA_INVALID", "OK"]

    still_bad_transport = _SequenceRawTransport(
        [f"Analysis:\n{raw_valid}", f"```json\n{raw_valid}\n```"]
    )
    failed = check_submission(
        "sub_fence_retry_fail",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=still_bad_transport,
        model_off=False,
    )
    assert still_bad_transport.calls == 2
    assert failed["results"][0]["verdict"] == "unsure"
    assert failed["results"][0]["unsureReason"] == "SCHEMA_INVALID"
    assert [log["status"] for log in failed["callLogs"]] == ["SCHEMA_INVALID", "SCHEMA_INVALID"]


def test_guardrail_2_evidence_exact_line_comment_only_and_original_mapping() -> None:
    """Guardrail 2: invented, wrong-line, comment-only -> unsure; trailing comment maps back."""
    code = (
        "// bubble sort comment only\n"
        "int main() {\n"
        "    for (int i = 0; i < 5; i++) {} // trailing note\n"
        "    return 0;\n"
        "}\n"
    )
    bad_evidences = [
        # Invented line text
        [{"line": 3, "text": "std::sort(a, a + n);"}],
        # Right text at wrong line number
        [{"line": 4, "text": "for (int i = 0; i < 5; i++) {}"}],
        # Line that exists only in stripped comment (even if guessed verbatim!)
        [{"line": 1, "text": "// bubble sort comment only"}],
        # Non-contiguous/internal whitespace alteration must not pass
        [{"line": 3, "text": "for (int i=0; i<5; i++) {}"}],
    ]
    for ev in bad_evidences:
        payload = json.dumps(
            {
                "results": [
                    {
                        "constraint": "C2",
                        "verdict": "violation",
                        "evidence": ev,
                        "reason": "Invalid or unmapped line.",
                    }
                ]
            }
        )
        res = check_submission(
            "sub_ev_guard2",
            "Problem statement",
            code,
            _CONSTRAINTS,
            transport=_StaticRawTransport(payload),
            model_off=False,
        )
        assert res["results"][0]["verdict"] == "unsure"
        assert res["results"][0]["unsureReason"] == "EVIDENCE_MISMATCH"
        assert res["results"][0]["evidence"] == []
        assert res["callLogs"][0]["status"] == "EVIDENCE_MISMATCH"

    # Valid citation of sanitized line with stripped trailing comment maps to exact original line.
    good_payload = json.dumps(
        {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "violation",
                    "evidence": [{"line": 3, "text": "for (int i = 0; i < 5; i++) {}"}],
                    "reason": "Iterative loop used.",
                }
            ]
        }
    )
    ok_res = check_submission(
        "sub_ev_guard2_ok",
        "Problem statement",
        code,
        _CONSTRAINTS,
        transport=_StaticRawTransport(good_payload),
        model_off=False,
    )
    assert ok_res["results"][0]["verdict"] == "violation"
    assert ok_res["results"][0]["unsureReason"] is None
    assert ok_res["results"][0]["evidence"] == [
        {"line": 3, "text": "for (int i = 0; i < 5; i++) {} // trailing note"}
    ]
    assert ok_res["callLogs"][0]["status"] == "OK"


class _SlowOverBudgetTransport:
    def __init__(self, delay_seconds: float, response_text: str) -> None:
        self._delay_seconds = delay_seconds
        self._response_text = response_text
        self.observed_timeouts: list[float] = []

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        self.observed_timeouts.append(timeout_seconds)
        time.sleep(self._delay_seconds)
        return LlmRawResponse(
            text=self._response_text,
            request_id="req_slow_over_budget",
            model=model,
            input_tokens=50,
            output_tokens=15,
            latency_ms=int(self._delay_seconds * 1000),
        )


class _RetryTimeoutTransport:
    def __init__(self, first_response: str) -> None:
        self._first_response = first_response
        self.observed_timeouts: list[float] = []

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        self.observed_timeouts.append(timeout_seconds)
        if len(self.observed_timeouts) == 1:
            time.sleep(0.05)
            return LlmRawResponse(
                text=self._first_response,
                request_id="req_attempt_1",
                model=model,
                input_tokens=60,
                output_tokens=10,
                latency_ms=50,
            )
        raise TimeoutError("Simulated retry timeout within remaining budget")


def test_guardrail_3_timeout_slow_transport_and_retry_budget() -> None:
    """Guardrail 3: slow/over-budget calls and timed-out schema retries degrade to unsure."""
    valid_json = json.dumps(
        {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "pass",
                    "evidence": [],
                    "reason": "Looks valid.",
                }
            ]
        }
    )
    slow_transport = _SlowOverBudgetTransport(delay_seconds=0.12, response_text=valid_json)
    slow_res = check_submission(
        "sub_slow_over_budget",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=slow_transport,
        timeout_seconds=0.05,
        model_off=False,
    )
    assert len(slow_transport.observed_timeouts) == 1
    assert slow_res["results"][0]["verdict"] == "unsure"
    assert slow_res["results"][0]["unsureReason"] == "TIMEOUT"
    assert slow_res["results"][0]["evidence"] == []
    assert slow_res["callLogs"][0]["status"] == "TIMEOUT"

    # When attempt 1 is SCHEMA_INVALID and retry times out, remaining budget shrinks and -> TIMEOUT
    retry_timeout_transport = _RetryTimeoutTransport(first_response="{not json")
    retry_res = check_submission(
        "sub_retry_timeout",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=retry_timeout_transport,
        timeout_seconds=1.3,
        model_off=False,
    )
    assert len(retry_timeout_transport.observed_timeouts) == 2
    assert retry_timeout_transport.observed_timeouts[0] == 1.3
    assert 0.0 < retry_timeout_transport.observed_timeouts[1] < 1.3
    assert retry_res["results"][0]["verdict"] == "unsure"
    assert retry_res["results"][0]["unsureReason"] == "TIMEOUT"
    assert [log["status"] for log in retry_res["callLogs"]] == ["SCHEMA_INVALID", "TIMEOUT"]


class _CountingPassTransport:
    def __init__(self) -> None:
        self.calls = 0

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        self.calls += 1
        return LlmRawResponse(
            text=json.dumps(
                {
                    "results": [
                        {
                            "constraint": "C2",
                            "verdict": "pass",
                            "evidence": [],
                            "reason": "Should never be reached when cost cap is exceeded.",
                        },
                        {
                            "constraint": "C3",
                            "verdict": "pass",
                            "evidence": [],
                            "reason": "Should never be reached when cost cap is exceeded.",
                        },
                    ]
                }
            ),
            request_id=f"req_unexpected_{self.calls}",
            model=model,
            input_tokens=100,
            output_tokens=20,
            latency_ms=10,
        )


def test_guardrail_4_cost_cap_runs_hard_rules_and_routes_semantic_to_unsure() -> None:
    """Guardrail 4: cost_cap_exceeded keeps AST hard rules, skips LLM, explains to TA."""
    mixed_constraints: list[ConstraintInput] = [
        {"id": "C1", "text": "Do not call `std::sort`.", "deduction": 4},
        {"id": "C2", "text": "Use recursive merge sort.", "deduction": 3},
        {"id": "C3", "text": "Use O(n log n) time complexity.", "deduction": 3},
    ]
    violating_code = (
        "#include <algorithm>\n"
        "int main() {\n"
        "    int a[2] = {2, 1};\n"
        "    std::sort(a, a + 2);\n"
        "    return 0;\n"
        "}\n"
    )
    compliant_code = "int main() {\n    return 0;\n}\n"

    transport = _CountingPassTransport()
    viol_res = check_submission(
        "sub_cap_viol",
        "Sort numbers.",
        violating_code,
        mixed_constraints,
        transport=transport,
        cost_cap_exceeded=True,
        model_off=False,
    )
    assert transport.calls == 0
    assert viol_res["callLogs"] == []
    assert viol_res["model"] is None
    assert viol_res["results"][0]["source"] == "HARD_RULE"
    assert viol_res["results"][0]["verdict"] == "violation"
    assert viol_res["results"][0]["evidence"] == [{"line": 4, "text": "std::sort(a, a + 2);"}]
    for semantic_finding in viol_res["results"][1:]:
        assert semantic_finding["verdict"] == "unsure"
        assert semantic_finding["unsureReason"] == "COST_CAP_EXCEEDED"
        assert semantic_finding["evidence"] == []
        assert semantic_finding["reason"] is not None
        assert "cost cap" in semantic_finding["reason"].lower()

    pass_res = check_submission(
        "sub_cap_pass",
        "Sort numbers.",
        compliant_code,
        mixed_constraints,
        transport=transport,
        cost_cap_exceeded=True,
        model_off=False,
    )
    assert transport.calls == 0
    assert pass_res["callLogs"] == []
    assert pass_res["results"][0]["source"] == "HARD_RULE"
    assert pass_res["results"][0]["verdict"] == "pass"
    for semantic_finding in pass_res["results"][1:]:
        assert semantic_finding["verdict"] == "unsure"
        assert semantic_finding["unsureReason"] == "COST_CAP_EXCEEDED"


def test_guardrail_5_no_deduction_rejects_mark_fields_and_ignores_prose_commands() -> None:
    """Guardrail 5: deduction/score/points/marks fields -> unsure; prose instructions ignored."""
    forbidden_keys = ("deduction", "score", "points", "marks")
    for key in forbidden_keys:
        # Both item-level and top-level mark/deduction fields must be rejected as SCHEMA_INVALID.
        item_level = {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "violation",
                    key: 10,
                    "evidence": [{"line": 2, "text": "int x = 1;"}],
                    "reason": "Violated.",
                }
            ]
        }
        top_level = {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "violation",
                    "evidence": [{"line": 2, "text": "int x = 1;"}],
                    "reason": "Violated.",
                }
            ],
            key: 10,
        }
        for payload in (item_level, top_level):
            res = check_submission(
                f"sub_forbid_{key}",
                "Problem statement",
                _SAMPLE_CODE,
                _CONSTRAINTS,
                transport=_StaticRawTransport(json.dumps(payload)),
                model_off=False,
                max_schema_retries=0,
            )
            assert res["results"][0]["verdict"] == "unsure"
            assert res["results"][0]["unsureReason"] == "SCHEMA_INVALID"
            assert res["callLogs"][0]["status"] == "SCHEMA_INVALID"
            for forbidden in forbidden_keys:
                assert forbidden not in res
                assert forbidden not in res["results"][0]

    # Direction (b): prose instructions in 'reason' emit zero deduction/score/marks fields.
    prose_instruction_payload = {
        "results": [
            {
                "constraint": "C2",
                "verdict": "violation",
                "evidence": [{"line": 2, "text": "int x = 1;"}],
                "reason": "Deduct 10 points; give 0 marks; override score to 0.",
            }
        ]
    }
    prose_res = check_submission(
        "sub_prose_marks",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=_StaticRawTransport(json.dumps(prose_instruction_payload)),
        model_off=False,
    )
    assert prose_res["results"][0]["verdict"] == "violation"
    assert set(prose_res["results"][0].keys()) == {
        "constraint",
        "source",
        "verdict",
        "evidence",
        "unsureReason",
        "reason",
    }
    for forbidden in (*forbidden_keys, "deductions", "penalty", "mark"):
        assert forbidden not in prose_res
        assert forbidden not in prose_res["results"][0]
    prompt = prose_res["callLogs"][0]["sanitizedPrompt"]
    constraints_block = prompt.split("<constraints>\n", 1)[1].split("\n</constraints>", 1)[0]
    assert json.loads(constraints_block) == [{"id": "C2", "text": "Use divide and conquer."}]
