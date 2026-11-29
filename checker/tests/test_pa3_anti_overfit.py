"""PA#3 Catching-Your-Assistant guard tests: zero dev-set overfitting & no-deduction schema."""

from __future__ import annotations

import json
import re
from pathlib import Path

from src.guardrails import validate_and_map_llm_output
from src.models import ConstraintInput

CHECKER_SRC_DIR = Path(__file__).resolve().parents[1] / "src"

DEV_SET_PROBLEM_IDS = (
    "sort-merge",
    "binary-search",
    "dynamic-array",
    "reverse-words",
    "gcd-euclid",
    "reverse-recursive",
)

SOLUTION_STEM_RE = re.compile(r"\bs0[1-9]\.cpp\b")


def test_ut_chk_01_checker_src_contains_no_dev_set_problem_ids_or_solution_names() -> None:
    """PA#3 Rubric Catching-Your-Assistant row 2: no dev-set problem IDs in rules or prompts."""
    py_files = sorted(CHECKER_SRC_DIR.rglob("*.py"))
    assert len(py_files) >= 6

    for py_file in py_files:
        content = py_file.read_text(encoding="utf-8")
        for problem_id in DEV_SET_PROBLEM_IDS:
            assert problem_id not in content, (
                f"Dev-set problem ID '{problem_id}' must never appear in {py_file.name}"
            )
        assert not SOLUTION_STEM_RE.search(content), (
            f"Dev-set solution filename must never appear in {py_file.name}"
        )


def test_ut_chk_02_schema_rejects_any_scoring_or_deduction_key_at_root_or_item_level() -> None:
    """PA#3 Syllabus Rule & FAQ-11: LLM schema rejects deduction/score/marks/points anywhere."""
    orig_lines = ["int main() { return 0; }"]
    constraints: list[ConstraintInput] = [{"id": "C2", "text": "Use recursion."}]

    for forbidden_key in ("deduction", "score", "marks", "points"):
        item_payload = json.dumps(
            {
                "results": [
                    {
                        "constraint": "C2",
                        "verdict": "pass",
                        "evidence": [],
                        "reason": "Recursive.",
                        forbidden_key: 3,
                    }
                ]
            }
        )
        findings_item, status_item = validate_and_map_llm_output(
            item_payload, constraints, orig_lines, orig_lines
        )
        assert status_item == "SCHEMA_INVALID"
        assert findings_item[0]["verdict"] == "unsure"
        assert findings_item[0]["unsureReason"] == "SCHEMA_INVALID"

        root_payload = json.dumps(
            {
                forbidden_key: 7,
                "results": [
                    {
                        "constraint": "C2",
                        "verdict": "pass",
                        "evidence": [],
                        "reason": "Recursive.",
                    }
                ],
            }
        )
        findings_root, status_root = validate_and_map_llm_output(
            root_payload, constraints, orig_lines, orig_lines
        )
        assert status_root == "SCHEMA_INVALID"
        assert findings_root[0]["verdict"] == "unsure"
        assert findings_root[0]["unsureReason"] == "SCHEMA_INVALID"
