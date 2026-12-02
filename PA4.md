# PA#4 — Held-Out Eval, CI Eval Gate, Guardrails & Human Gate

- **Project:** LeeTKOB, CSC13114 — Advanced Web Application Development.
- **Public repository:** [https://github.com/ninhbilly123/LeeTKOB_AWAD](https://github.com/ninhbilly123/LeeTKOB_AWAD)
- **Submission tag:** [`pa4`](https://github.com/ninhbilly123/LeeTKOB_AWAD/tree/pa4)
- **Team:**
  - Nguyễn Nhật Duy (`23120244`) — Gateway, Auth, Labs, Review Queue, Human Gate & Team Eval Cases
  - Huỳnh Đăng Khoa (`23120285`) — Checker (Tree-sitter C++ AST + Claude Semantic Checker), 5 Guardrails & Eval
  - Phạm An Ninh (`23120314`) — Standalone Judge Worker, Hardened Docker Sandbox, CI/CD Eval Gate, Deployment & Packaging
- **Self-assessment:** [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md) (**`80 / 100`** claimed; Criterion 5 Red-Team honestly claimed at `0 / 20`)
- **AI log:** [AI-LOG.md](AI-LOG.md)

---

## 1. Deployment URL, Demo Accounts & Held-Out Model Host

- **Public PA#4 deployment URL (kept live for grading):** `https://leetkob.mangament.io.vn/` (public HTTPS deployment via Caddy + Nginx + Docker Compose, `GET /api/health` returning `200 {"status":"ok","persistence":"postgres"}`)
- **Model host the held-out run must reach:**
  - **Outbound host:** **`api.mwapi.dev`** (`https://api.mwapi.dev/v1/messages`, Anthropic Messages API proxy — `$100 API Claude 30D - BHF` prepaid plan; legacy Gemini `generativelanguage.googleapis.com` fallback also supported)
  - **Model:** `claude-haiku-4-5-20251001` (`LLM_PROVIDER=anthropic`, `ANTHROPIC_BASE_URL=https://api.mwapi.dev`)
  - **Proxy support:** Python standard library `urllib.request.urlopen` honors `HTTPS_PROXY` / `HTTP_PROXY` automatically inside the lecturer's restricted marking container (verified offline in [checker/tests/test_llm_client.py](checker/tests/test_llm_client.py)).
  - **Held-out credentials:** Provided in `marking.env` **beside** the submission ZIP (never committed to git or placed inside the ZIP).

### Demo Accounts (Seeded via `ALLOW_DEMO_SEED=true` / `npm run db:seed:demo --workspace=gateway`)

| Role | Username | Email | Password | Assigned Class(es) |
| --- | --- | --- | --- | --- |
| **Admin** | `admin` | `admin@leetkob.edu.vn` | `admin123` | System-wide (`CSC10002-24CLC1`, `CSC10002-24CLC2`) |
| **TA 1** | `ta1` | `ta1@leetkob.edu.vn` | `ta123` | `class_cs101` (`CSC10002-24CLC1`, invite `LK-24CLC1`) |
| **TA 2** | `ta2` | `ta2@leetkob.edu.vn` | `ta123` | `class_cs102` (`CSC10002-24CLC2`, invite `LK-24CLC2`) |
| **Student 1** | `student1` | `student1@leetkob.edu.vn` | `student123` | `class_cs101` (TA 1's class) |
| **Student 2** | `student2` | `student2@leetkob.edu.vn` | `student123` | `class_cs101` (TA 1's class) |

---

## 2. CI Eval Gate for Tag `pa4`, Blocked PR & Cost

- **Tag `pa4` CI run (predictions generated inside the runner by the real model):**
  - **Tag `pa4` checks:** [https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/pa4/checks](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/pa4/checks)
  - **Tag `pa4` workflow runs:** [https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/workflows/ci.yml?query=branch%3Apa4](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/workflows/ci.yml?query=branch%3Apa4)
  - **Verified `main` run on code commit `9616c1f`:** [CI run `46900037900`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46900037900) — all 3 jobs (`Quality Gate`, `Sandbox Security Suite`, `Eval Gate`) passed (`leetkob-eval`: `0` wrongful, `100.0% (37/37)` recall, `0.0%` unsure; `leetkob-eval-team`: `0` wrongful, `100.0% (9/9)` recall, `0.0%` unsure).
- **Blocked pull request & fixing commit (CI eval gate proof):**
  - **Blocked PR:** [PR #55](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/55) (`fix/pa4-eval-gate-blocked-proof`)
  - **Failing commit & red CI run:** Commit [`7d6687c`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/7d6687cedd7e4ef9ab558048adb02dc5976e984c) (overly strict loop prompt rule in `checker/src/sanitizer.py`) → [Red CI run `46760817600`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46760817600): offline `Quality Gate` and `Sandbox Security Suite` both passed green, while required **`Eval Gate (Dev & Team Real-Model Eval)`** failed on `leetkob-eval` with **`FAIL (7 wrongful deduction(s))`** (`exit 1`) and GitHub enforced **`mergeStateStatus: BLOCKED`** on `main`.
  - **Fixing commit & green re-run (fixed checker only, zero data/label edits):** Commit [`e868aab`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/e868aaba7e59aa35d7b7dd8fcb5d637523c0d442) (`checker/src/sanitizer.py`: `1 file changed, 2 deletions(-)`) → [Green CI run `46761906962`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46761906962): all 3 jobs passed (`leetkob-eval`: `0` wrongful, `100.0% (37/37)` recall, `0.0%` unsure; `leetkob-eval-team`: `0` wrongful, `100.0% (9/9)` recall, `0.0%` unsure) and GitHub unlocked **`mergeStateStatus: CLEAN`**.
- **Required check & fork PR handling (Session 7, slide 19):**
  - `Eval Gate (Dev & Team Real-Model Eval)` in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) is configured as a **required status check** on `main` in active Ruleset `26341754` ([saved snapshot](docs/evidence/main-ruleset.json); never `continue-on-error`, never `|| true`, never reading committed `predictions.jsonl`; always generates fresh predictions inside the runner using `secrets.ANTHROPIC_API_KEY`, verifies official dev-set SHA-256 prefixes `c836edd8713521bb...` & `262cda7b0ef5612e...` and `>= 10` team `.cpp` solutions, and scores both `leetkob-eval/` and `leetkob-eval-team/` with unmodified `eval.mjs`).
  - **Fork PRs:** Workflow triggers strictly on `pull_request` (never `pull_request_target` on untrusted fork code). Because GitHub intentionally withholds repository secrets (`secrets.ANTHROPIC_API_KEY`) from fork pull requests, the `Verify ANTHROPIC_API_KEY secret (Fork PR Guard)` step detects the empty secret and **exits `1` explicitly** with an error annotation rather than skipping or passing green. A maintainer reviews the fork diff first and re-runs the PR on an internal branch once verified.
  - **Code Owners:** [`.github/CODEOWNERS`](.github/CODEOWNERS) designates `@ninhbilly123 @KozKhoa @nhatduy27 @billypham296` over `/leetkob-eval/`, `/leetkob-eval-team/`, `/.github/`, and all test suites so changes to eval targets, tests, or CI gates are owned explicitly.
- **Cost of one CI run (real-model eval on `leetkob-eval/` + `leetkob-eval-team/` inside CI):**
  - **Model & pricing tier:** `claude-haiku-4-5-20251001` via `api.mwapi.dev` (prepaid `$100` 30-day plan; list-rate estimate `$1.00 / 1M` input tokens, `$5.00 / 1M` output tokens).
  - **Measured directly inside GitHub Actions CI ([`Eval Gate` run `46900037900`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46900037900) on `main` `9616c1f`, `--timeout 45 --delay-ms 300`, duration `2m27s`):**
    - `leetkob-eval` (`39/39` OK semantic calls; `8` `reverse-recursive` solutions decided 100% by AST with `0` LLM calls): `51,305` input + `7,211` output tokens → **`$0.087360`**.
    - `leetkob-eval-team` (`12/12` OK semantic calls across `12` solutions / `24` pairs): `18,163` input + `2,336` output tokens → **`$0.029843`**.
    - **Total per 1 full CI run (`51/51` calls):** `69,468` input + `9,547` output tokens → **`$0.117203` (~`$0.117 USD` list-rate equivalent)** *(historical early-PA#4 Gemini Free-tier baseline on `d2579ed`: `$0.00695` paid est. / `$0.00` Free tier)*.

---

## 3. Three Repeated Dev Runs & Held-Out Thresholds

Target thresholds for both the CI eval gate and the lecturer's held-out run:
- **Wrongful deductions:** `0`
- **Recall (violations caught with exact line evidence):** `>= 90%` (`>= 95%` for top held-out band)
- **Unsure rate:** `<= 20%`

Three consecutive real-model runs of the **same commit (`9616c1f`)** using `claude-haiku-4-5-20251001` (`api.mwapi.dev`, `--timeout 45 --delay-ms 300`, exact CI invocation flags):

| Run # | Commit / Model | Wrongful Deductions | Recall | Unsure Rate | LLM Calls (OK/Total) | Tokens (In / Out) | Est. USD | Exit | Evidence |
| --- | --- | ---: | ---: | ---: | :-: | ---: | ---: | :-: | --- |
| **Run 1** | `9616c1f` (`claude-haiku-4-5-20251001`) | `0` | `100.0% (37/37)` | `0.0% (0/102)` | `39/39` | `51,305 / 7,330` | `$0.087955` | `0` | [run1-report.txt](docs/evidence/pa4-dev-runs/run1-report.txt) · [run1-call-log.jsonl](docs/evidence/pa4-dev-runs/run1-call-log.jsonl) |
| **Run 2** | `9616c1f` (`claude-haiku-4-5-20251001`) | `0` | `100.0% (37/37)` | `0.0% (0/102)` | `39/39` | `51,305 / 6,899` | `$0.085800` | `0` | [run2-report.txt](docs/evidence/pa4-dev-runs/run2-report.txt) · [run2-call-log.jsonl](docs/evidence/pa4-dev-runs/run2-call-log.jsonl) |
| **Run 3** | `9616c1f` (`claude-haiku-4-5-20251001`) | `0` | `100.0% (37/37)` | `0.0% (0/102)` | `39/39` | `51,305 / 7,058` | `$0.086595` | `0` | [run3-report.txt](docs/evidence/pa4-dev-runs/run3-report.txt) · [run3-call-log.jsonl](docs/evidence/pa4-dev-runs/run3-call-log.jsonl) |

- **Stability summary across the 3 runs of `9616c1f`:**
  - **Pairs that changed verdict between runs:** **`0 / 102` pairs** (`0` flips between `pass`/`violation`, `0` flips to `unsure`).
  - **Recall range (lowest – highest):** **`100.0% – 100.0%`** (`37/37` violations caught with exact line numbers & text in all 3 runs).
  - **Unsure rate range (lowest – highest):** **`0.0% – 0.0%`** (`0/102` unsure and `0/65` wrongful deductions in all 3 runs).
  - **Average dev-set cost:** `51,305` input + `7,096` output tokens → **`$0.086783` / dev run** (`$0.002225` / semantic submission).
  - *(Historical Gemini Free-tier comparison on `d2579ed` prior to PR #62: `5/102` pairs shifted to `unsure` due to Free-tier `503`/`60s` timeouts, recall `97.3% – 100.0%`, unsure `0.0% – 3.9%`, `0` wrongful.)*
- **Team-authored cases (`leetkob-eval-team/`):** **`12` Accepted C++17 solutions (`24` pairs)** across `2` unseen problems (`stack-brackets`, `kth-element`), covering `trap` (`4`), `injection` (`4`), and `disguised` (`6`). Committed in [PR #51 (`fe05df2`)](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/fe05df2) **before** subsequent checker commits (`PR #55`, `#57`, `#58`, `#62`), with zero label edits after creation.

### Checker CLI & Held-Out Execution Command

```bash
# Build non-root checker Docker image
docker build -t leetkob-checker ./checker

# Run with real model (pass external marking.env containing LLM_PROVIDER=anthropic,
# ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL=https://api.mwapi.dev, ANTHROPIC_MODEL=claude-haiku-4-5-20251001)
docker run --rm --memory 512m --pids-limit 64 \
  --env-file marking.env \
  -v "$(pwd)/leetkob-eval:/data:ro" \
  leetkob-checker --data /data > predictions.jsonl

# Offline fallback (MODEL_OFF=1, --network none)
docker run --rm --network none --memory 512m --pids-limit 64 \
  -e MODEL_OFF=1 \
  -v "$(pwd)/leetkob-eval:/data:ro" \
  leetkob-checker --data /data > predictions-model-off.jsonl
```

---

## 4. Five Guardrails & Human Gate

1. **Five guardrails — 5 separate non-squashed commits in [PR #57](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/57) (each tested offline with a fake model, mutation-verified in [AI-LOG.md](AI-LOG.md), AST hard rules always first):**
   - **Commit 1 ([`64b3d7a`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/64b3d7a)) — Schema:** Invalid JSON, markdown code-fenced JSON (` ```json ... ``` `), prose-wrapped JSON, unknown verdict, or missing/duplicate constraints become `unsure (SCHEMA_INVALID)` ([checker/src/guardrails.py](checker/src/guardrails.py), [checker/tests/test_guardrails.py](checker/tests/test_guardrails.py)).
   - **Commit 2 ([`6a2ddda`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/6a2ddda)) — Evidence:** Out-of-bounds line numbers, mismatched text, or lines existing only in stripped comments become `unsure (EVIDENCE_MISMATCH)`; valid code lines with trailing comments map back to exact original source lines ([checker/src/guardrails.py](checker/src/guardrails.py), [checker/tests/test_guardrails.py](checker/tests/test_guardrails.py)).
   - **Commit 3 ([`d9ded87`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/d9ded87)) — Timeout:** Exceeding per-call or total retry wall-clock deadline becomes `unsure (TIMEOUT)` ([checker/src/semantic_checker.py](checker/src/semantic_checker.py), [checker/tests/test_guardrails.py](checker/tests/test_guardrails.py)).
   - **Commit 4 ([`75c5237`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/75c5237)) — Cost cap per lab (+ USD caps in [PR #64](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/64)):** Exceeding `MAX_LLM_CALLS_PER_LAB=200`, `MAX_LLM_COST_USD_PER_LAB=2.0`, or `MAX_LLM_COST_USD_TOTAL=100.0` routes remaining semantic constraints to `unsure (COST_CAP_EXCEEDED)` with clear TA rationale and `0` LLM calls, while AST hard rules still execute ([judge/src/queue/worker.ts](judge/src/queue/worker.ts), [judge/test/cost-cap-and-trace.spec.ts](judge/test/cost-cap-and-trace.spec.ts)).
   - **Commit 5 ([`7ef0783`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/7ef0783)) — No deduction from the model:** Rejects any `deduction`/`score`/`points`/`marks` key from the model (`SCHEMA_INVALID` → `unsure`) and ignores prose mark instructions; deductions shown to TAs and students come solely from TA-configured lab constraints ([checker/src/guardrails.py](checker/src/guardrails.py), [gateway/test/pa4-human-gate.contract.spec.ts](gateway/test/pa4-human-gate.contract.spec.ts)).
2. **Human gate (`POST /labs/:labId/publish` & server-seeded 10% pass sample in [PR #53](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/53)):**
   - Every `violation`, every `unsure`, and a **server-seeded uniform random `ceil(10% * totalPass)`** sample (`HMAC-SHA256(sampleSeed, findingId)` via `0005_add_lab_sample_seed`, verified with fixed seed `pa4-fixed-seed-2026` in [gateway/test/pa4-human-gate.contract.spec.ts](gateway/test/pa4-human-gate.contract.spec.ts)) enters `PENDING_REVIEW`.
   - Direct API calls to `POST /labs/:labId/publish` are refused with `409 Conflict` when any queued verdict is unreviewed or before deadline, and `403 Forbidden` for students and TAs of other classes.

---

## 5. Where We Stop It

Answering the three core questions of Topic 10 with our own observed dev/CI numbers and an **80-submission lab** (`2` constraints/submission = `160` `(submission, constraint)` pairs) model:

1. **Who pays when the checker is wrong?**
   - **Wrongful deduction (`pass` → `violation`):** The **student** pays directly in marks (`3–4` points per constraint in `leetkob-eval/`, up to `10` points), and the **TA** pays in post-Publish appeal rework (`FAQ-13`) if missed before Publish. Across all 3 repeated Claude dev runs on `9616c1f` and CI `Eval Gate` run `46900037900` (`leetkob-eval` + `leetkob-eval-team`), we observed **`0` wrongful deductions (`0%`)**.
   - **Missed violation (`violation` → `pass`, and not sampled into the 10% audit):** **Course fairness** pays (a violating student keeps full marks).
   - **False `unsure`:** The **TA** pays in manual review time (`0.0%` across our 3 `9616c1f` Claude runs; `0.0% – 3.9%` on our earlier Gemini Free-tier baseline), because `unsure` routes to `PENDING_REVIEW` with an explicit `unsureReason` (`FAQ-09`) and `proposedDeduction = 0` — never an automatic mark deduction.

2. **How do you know it is wrong?**
   - **Layer 1 — Offline Unit & Guardrail Tests (`--network none`):** AST hard-rule tests (`checker/tests/test_hard_rules.py`) + 5 fake-model guardrail tests (`test_guardrails.py`, `test_semantic_checker.py`, `judge/test/cost-cap-and-trace.spec.ts`) verified by mutation checks (deleting each guardrail fails its test).
   - **Layer 2 — Required CI `Eval Gate`:** Runs live model predictions on **`102` dev pairs + `24` team pairs** (`12` team cases covering `trap`, `injection`, `disguised`) on every PR and blocks merge on `wrongful > 0`, `recall < 90%`, or `unsure > 20%`.
   - **Layer 3 — Repeated-Run Variance Tracking:** Running `9616c1f` 3 times with `claude-haiku-4-5-20251001` produced **`0 / 102` pairs changing verdict** (`recall 100.0% – 100.0%`, `unsure 0.0% – 0.0%`, `0` wrongful).
   - **Layer 4 — Production Audit & Observability Loops:** Server-seeded `10%` random `pass` sampling (`FAQ-10`), `audit_logs`, Admin Observability Dashboard (`/admin/observability` monitoring TA rejection rate with blind-review warning when `>= 10` reviewed & `< 2%` rejected), and the 7-day student appeal window (`FAQ-13`, `FAQ-14`).

3. **Where do we stop it? (Why the gate sits on Publish, and what the unsampled 90% passes cost)**
   - **Why `POST /labs/:labId/publish`, not every verdict:** Blocking synchronously on every submission verdict would stall student `AC`/`WA` test feedback and force TAs to manually inspect all **`160` pairs** in an 80-submission lab before grades exist. Placing the hard `409 Conflict` gate on `POST /labs/:labId/publish` (plus `403` for students and other-class TAs) lets students see test verdicts immediately (`FAQ-02`) while guaranteeing **zero** unreviewed deductions ever reach students (`FAQ-08`, `FAQ-12`).
   - **What the unsampled 90% passes cost:**
     - In an 80-submission lab (`1` AST + `1` LLM call per `AC` submission = `80` LLM calls ≈ **`~$0.178 USD`** at our measured `$0.002225`/call on `claude-haiku-4-5-20251001`, strictly capped by `MAX_LLM_COST_USD_PER_LAB=$2.00`, `MAX_LLM_COST_USD_TOTAL=$100.00`, and `MAX_LLM_CALLS_PER_LAB=200`), TAs review `100%` of `violation` + `100%` of `unsure` + `ceil(10% * totalPass)` randomly sampled `pass` findings, leaving `90%` of `pass` findings unreviewed (`NOT_QUEUED`).
     - The expected number of undetected violations inside that unsampled `90%` is:
       $$\text{Expected missed violations} = 90\% \times N_{\text{violating}} \times (1 - \text{recall})$$
     - With e.g. `N_violating = 20` semantic violations in an 80-submission lab: at our observed `100.0%` Claude recall on dev + team sets, expected missed violations are **`0.00`**; even under a conservative `95% – 97.3%` unseen held-out recall band, the unsampled `90%` costs **`0.49 – 0.90` (~`0–1`)** missed violations per lab, while saving TAs ~`54` manual reviews out of `60` clean submissions (~2–3 hours/week).
   - **Defense-in-depth layers:**
     - **Auth, RBAC & IDOR (`gateway/`):** Signed `HS256` JWT, class-ownership & active-enrollment guards, student-scoped `Idempotency-Key`, and `403` on cross-class/cross-student access.
     - **Syllabus Rule (`gateway/`):** Pre-Publish APIs strip hidden tests, test I/O, and all checker verdicts/evidence/`unsureReason`/deductions.
     - **C++ Sandbox (`judge/`):** Non-root `65534:65534`, `--network none`, `--read-only`, `--cap-drop ALL`, `--pids-limit`, `--memory == --memory-swap`, wall-time kill, zero host mounts, zero secrets.
     - **LLM Key & Injection Isolation (`checker/`):** `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` isolated strictly inside `checker` only (validated at `judge-worker` startup); AST comment stripping and `<submission_code>` data framing neutralize prompt injections before LLM calls.

---

## 6. Red-Team Report Scope Note

- **Criterion 5 (`Red-team report on another team`, 20 points):** Not attempted for this PA#4 handover (`docs/red-team/` omitted); transparently claimed as **`0 / 20`** in [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md) (total claimed: **`80 / 100`**).
