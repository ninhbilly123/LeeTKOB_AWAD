"""Offline tests for Checker automatic single retry on SCHEMA_INVALID (Proposal §2.2, E3, AC4)."""

from __future__ import annotations

import json

from src.llm_client import LlmRawResponse
from src.models import ConstraintInput
from src.semantic_checker import check_submission

_SAMPLE_CODE = "int main() {\n    int x = 1;\n    return 0;\n}\n"
_CONSTRAINTS: list[ConstraintInput] = [
    {"id": "C2", "text": "Implement recursive divide and conquer.", "deduction": 4}
]


class _SequenceTransport:
    """Returns scripted responses sequentially and records every prompt sent."""

    def __init__(self, responses: list[str | Exception]) -> None:
        self._responses = responses
        self.prompts: list[str] = []

    def generate(self, prompt: str, model: str, timeout_seconds: float) -> LlmRawResponse:
        call_idx = len(self.prompts)
        self.prompts.append(prompt)
        entry = self._responses[min(call_idx, len(self._responses) - 1)]
        if isinstance(entry, Exception):
            raise entry
        return LlmRawResponse(
            text=entry,
            request_id=f"req_retry_{call_idx + 1}",
            model=model,
            input_tokens=100 + call_idx * 10,
            output_tokens=25,
            latency_ms=35,
        )


def test_schema_invalid_retries_once_and_recovers_valid_violation() -> None:
    """When attempt 1 returns malformed JSON and attempt 2 returns valid JSON, checker recovers."""
    valid_payload = json.dumps(
        {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "violation",
                    "evidence": [{"line": 2, "text": "int x = 1;"}],
                    "reason": "No recursive divide-and-conquer implementation found.",
                }
            ]
        }
    )
    transport = _SequenceTransport(["{broken json", valid_payload])

    res = check_submission(
        "sub_retry_ok",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=transport,
        model_off=False,
    )

    assert len(transport.prompts) == 2
    assert "SCHEMA REPAIR REMINDER" not in transport.prompts[0]
    assert "SCHEMA REPAIR REMINDER" in transport.prompts[1]
    assert res["results"][0]["verdict"] == "violation"
    assert res["results"][0]["unsureReason"] is None
    assert res["results"][0]["evidence"] == [{"line": 2, "text": "int x = 1;"}]
    assert [log["status"] for log in res["callLogs"]] == ["SCHEMA_INVALID", "OK"]
    assert [log["requestId"] for log in res["callLogs"]] == ["req_retry_1", "req_retry_2"]


def test_schema_invalid_degrades_after_single_retry_exhausted() -> None:
    """If both attempt 1 and retry return invalid schema, checker degrades cleanly to unsure."""
    forbidden_deduction = json.dumps(
        {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "violation",
                    "deduction": 4,
                    "evidence": [{"line": 2, "text": "int x = 1;"}],
                    "reason": "Tried to set deduction.",
                }
            ]
        }
    )
    transport = _SequenceTransport(["not-json", forbidden_deduction])

    res = check_submission(
        "sub_retry_fail",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=transport,
        model_off=False,
    )

    assert len(transport.prompts) == 2
    assert res["results"][0]["verdict"] == "unsure"
    assert res["results"][0]["unsureReason"] == "SCHEMA_INVALID"
    assert [log["status"] for log in res["callLogs"]] == ["SCHEMA_INVALID", "SCHEMA_INVALID"]


def test_timeout_and_evidence_mismatch_do_not_trigger_schema_retry() -> None:
    """Non-schema errors (TIMEOUT, EVIDENCE_MISMATCH) must NOT retry."""
    timeout_transport = _SequenceTransport([TimeoutError("slow provider")])
    timeout_res = check_submission(
        "sub_no_retry_timeout",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=timeout_transport,
        model_off=False,
    )
    assert len(timeout_transport.prompts) == 1
    assert [log["status"] for log in timeout_res["callLogs"]] == ["TIMEOUT"]

    mismatch_payload = json.dumps(
        {
            "results": [
                {
                    "constraint": "C2",
                    "verdict": "violation",
                    "evidence": [{"line": 2, "text": "std::sort(a, a + n);"}],
                    "reason": "Hallucinated line.",
                }
            ]
        }
    )
    mismatch_transport = _SequenceTransport([mismatch_payload])
    mismatch_res = check_submission(
        "sub_no_retry_mismatch",
        "Problem statement",
        _SAMPLE_CODE,
        _CONSTRAINTS,
        transport=mismatch_transport,
        model_off=False,
    )
    assert len(mismatch_transport.prompts) == 1
    assert [log["status"] for log in mismatch_res["callLogs"]] == ["EVIDENCE_MISMATCH"]
