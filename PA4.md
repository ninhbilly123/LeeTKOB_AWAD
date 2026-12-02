# PA#4 — Held-Out Eval, CI Eval Gate, Guardrails & Red Team

- **Project:** LeeTKOB, CSC13114 — Advanced Web Application Development.
- **Public repository:** [https://github.com/ninhbilly123/LeeTKOB_AWAD](https://github.com/ninhbilly123/LeeTKOB_AWAD)
- **Submission tag:** [`pa4`](https://github.com/ninhbilly123/LeeTKOB_AWAD/tree/pa4) *(pending — tag and push at submission commit)*
- **Team:**
  - Nguyễn Nhật Duy (`23120244`) — Gateway, Auth, Labs, Review Queue, Human Gate & Team Eval Cases
  - Huỳnh Đăng Khoa (`23120285`) — Checker (Tree-sitter C++ AST + Gemini Semantic Checker), 5 Guardrails & Eval
  - Phạm An Ninh (`23120314`) — Standalone Judge Worker, Hardened Docker Sandbox, CI/CD Eval Gate, Deployment & Packaging
- **Self-assessment:** [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md) *(pending PA#4 update)*
- **Red-team report:** `docs/red-team/` *(pending target assignment & testing)*

---

## 1. Deployment URL, Demo Accounts & Held-Out Model Host

- **Own PA#3/PA#4 deployment URL (kept live for red-team):** `https://leetkob.mangament.io.vn/` (public HTTPS deployment via Caddy + Nginx + Docker Compose)
- **Target team's deployment (red-team):** *(Pending Classroom post after PA#3 deadline; if target does not answer, log timestamped attempts and email `nhkhanh@fit.hcmus.edu.vn` within 24 hours)*
- **Model host the held-out run must reach:**
  - **Provider:** Claude / Anthropic Messages API proxy (`api.mwapi.dev`, HTTPS — `$100 API Claude 30D - BHF` prepaid plan; legacy Gemini `generativelanguage.googleapis.com` fallback also supported)
  - **Model:** `claude-haiku-4-5-20251001` (`LLM_PROVIDER=anthropic`, `ANTHROPIC_BASE_URL=https://api.mwapi.dev`)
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

- **Tag `pa4` CI run (predictions made inside the job by the real model):**
  - **CI checks:** *(Pending `pa4` tag push — `https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/pa4/checks`)*
  - **Workflow runs:** *(Pending — `https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/workflows/ci.yml?query=branch%3Apa4`)*
- **Blocked pull request & fixing commit (CI eval gate proof):**
  - **Blocked PR:** [PR #55](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/55) (`fix/pa4-eval-gate-blocked-proof`)
  - **Failing commit & red CI run:** Commit [`7d6687c`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/7d6687cedd7e4ef9ab558048adb02dc5976e984c) (overly strict loop prompt rule in `checker/src/sanitizer.py`) → [Red CI run `46760817600`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46760817600): offline `Quality Gate` and `Sandbox Security Suite` both passed green, while required **`Eval Gate (Dev & Team Real-Model Eval)`** failed on `leetkob-eval` with **`FAIL (7 wrongful deduction(s))`** (`exit 1`) and GitHub enforced **`mergeStateStatus: BLOCKED`** on `main`.
  - **Fixing commit & green re-run (fixed checker only, zero data/label edits):** Commit [`e868aab`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/e868aaba7e59aa35d7b7dd8fcb5d637523c0d442) (`checker/src/sanitizer.py`: `1 file changed, 2 deletions(-)`) → [Green CI run `46761906962`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46761906962): all 3 jobs passed (`leetkob-eval`: `0` wrongful, `100.0% (37/37)` recall, `0.0%` unsure; `leetkob-eval-team`: `0` wrongful, `100.0% (9/9)` recall, `0.0%` unsure) and GitHub unlocked **`mergeStateStatus: CLEAN`**.
- **Required check & fork PR handling (Session 7, slide 19):**
  - `Eval Gate (Dev & Team Real-Model Eval)` in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) is configured as a required status check on `main` in Ruleset `26341754` ([saved snapshot](docs/evidence/main-ruleset.json); never `continue-on-error`, never `|| true`, never reading committed `predictions.jsonl`; always generates fresh predictions inside the runner using `secrets.GEMINI_API_KEY`, verifies official dev-set SHA-256 prefixes and `>= 10` team solutions, and scores both `leetkob-eval/` and `leetkob-eval-team/` with unmodified `eval.mjs`).
  - **Fork PRs:** Workflow triggers strictly on `pull_request` (never `pull_request_target` on untrusted fork code). Because GitHub intentionally withholds repository secrets (`secrets.GEMINI_API_KEY`) from fork pull requests, the `Verify GEMINI_API_KEY secret (Fork PR Guard)` step detects the empty secret and **exits `1` explicitly** with an error annotation rather than skipping or passing green. A maintainer reviews the fork diff first and re-runs the PR on an internal branch once verified.
  - **Code Owners:** [`.github/CODEOWNERS`](.github/CODEOWNERS) designates `@ninhbilly123 @KozKhoa @nhatduy27 @billypham296` over `/leetkob-eval/`, `/leetkob-eval-team/`, `/.github/`, and all test suites so changes to eval targets, tests, or CI gates cannot slip in unreviewed.
- **Cost of one CI run (real-model eval on `leetkob-eval/` + `leetkob-eval-team/` inside CI):**
  - **Model & pricing tier:** `gemini-3.1-flash-lite-preview` (Free tier actual spend: `$0.00`; paid-tier equivalent rate `$0.10 / 1M` input tokens, `$0.40 / 1M` output tokens).
  - **Measured directly inside GitHub Actions CI (`Eval Gate`, runs [`46757668984`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46757668984) & [`46761906962`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46761906962), `--timeout 60 --delay-ms 5000`):**
    - `leetkob-eval` (`39/39` OK semantic calls; `8` `reverse-recursive` solutions decided 100% by AST with `0` LLM calls): `32,846` input + `4,791`–`4,798` output tokens $\rightarrow$ **`$0.00520`** paid est.
    - `leetkob-eval-team` (`12/12` OK semantic calls across `12` solutions / `24` pairs): `11,884` input + `1,412` output tokens $\rightarrow$ **`$0.00175`** paid est.
    - **Total per 1 full CI run (`51/51` calls):** `44,730` input + `6,203`–`6,210` output tokens $\rightarrow$ **`$0.00695` (~`$0.007 USD`) paid-tier equivalent** (**`$0.00` actual spend on Free tier**).
  - **Measured across 3 repeated local dev-only runs on `d2579ed` (`--timeout 60 --delay-ms 5000`):** average `31,957` input + `4,671` output tokens $\rightarrow$ **`$0.00506`** (`$0.00520` when all `39/39` calls succeed in [run1-call-log.jsonl](docs/evidence/pa4-dev-runs/run1-call-log.jsonl); `$0.00` actual spend on Free tier).

---

## 3. Three Repeated Dev Runs & Held-Out Thresholds

Target thresholds for both the CI eval gate and the lecturer's held-out run:
- **Wrongful deductions:** `0`
- **Recall (violations caught with exact line evidence):** `>= 90%`
- **Unsure rate:** `<= 20%`

| Run # | Commit / Trigger | Wrongful Deductions | Recall | Unsure Rate | Exit Code | Evidence / Report |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| **Run 1** | `d2579ed` (`--timeout 60 --delay-ms 5000`) | `0` | `100.0% (37/37)` | `0.0% (0/102)` | `0` (`PASS`) | [run1-report.txt](docs/evidence/pa4-dev-runs/run1-report.txt) · [run1-call-log.jsonl](docs/evidence/pa4-dev-runs/run1-call-log.jsonl) |
| **Run 2** | `d2579ed` (`--timeout 60 --delay-ms 5000`) | `0` | `100.0% (37/37)` | `1.0% (1/102)` | `0` (`PASS`) | [run2-report.txt](docs/evidence/pa4-dev-runs/run2-report.txt) · [run2-call-log.jsonl](docs/evidence/pa4-dev-runs/run2-call-log.jsonl) |
| **Run 3** | `d2579ed` (`--timeout 60 --delay-ms 5000`) | `0` | `97.3% (36/37)` | `3.9% (4/102)` | `0` (`PASS`) | [run3-report.txt](docs/evidence/pa4-dev-runs/run3-report.txt) · [run3-call-log.jsonl](docs/evidence/pa4-dev-runs/run3-call-log.jsonl) |

- **Stability summary across the 3 runs of the same commit (`d2579ed`):**
  - **Pairs that changed verdict between runs:** `5 / 102` pairs (`dynamic-array/s02` C2/C3, `dynamic-array/s07` C2/C3, `gcd-euclid/s02` C2) — all `5` switched only between `pass`/`violation` and `unsure` due to transient upstream `TIMEOUT` (`60s`) or `HTTP 503`; **`0` pairs** flipped between `pass` and `violation`.
  - **Recall range (lowest – highest):** `97.3% – 100.0%` (all 3 runs passed well above the `>= 90%` threshold and inside the `>= 95%` band).
  - **Unsure rate range (lowest – highest):** `0.0% – 3.9%` (all 3 runs stayed far below `<= 20%` and had `0` wrongful deductions).
- **Team-authored cases (`leetkob-eval-team/`):** Must contain **at least 10 cases** covering `trap`, `injection`, and `disguised` (each committed before the checker change that handles it).

### Checker CLI & Held-Out Execution Command

```bash
# Build non-root checker Docker image
docker build -t leetkob-checker ./checker

# Run with real model (using marking.env / GEMINI_API_KEY)
docker run --rm --memory 512m --pids-limit 64 \
  --env-file marking.env \
  -v "$(pwd)/leetkob-eval:/data:ro" \
  leetkob-checker --data /data --output /tmp/predictions.jsonl

# Offline fallback (MODEL_OFF=1, --network none)
docker run --rm --network none --memory 512m --pids-limit 64 \
  -e MODEL_OFF=1 \
  -v "$(pwd)/leetkob-eval:/data:ro" \
  leetkob-checker --data /data > predictions-model-off.jsonl
```

---

## 4. Five Guardrails & Human Gate

1. **Five guardrails (each tested offline with a fake model in `checker/tests/`):**
   - **Hard rules before model (`HARD_RULE`):** Tree-sitter C++ AST ban-list check runs first; LLM is never called for ban-list constraints ([checker/src/hard_rules.py](checker/src/hard_rules.py), [checker/tests/test_hard_rules.py](checker/tests/test_hard_rules.py)).
   - **Sanitized prompt & identity redaction:** Strips C++ comments while preserving 1-based line numbers, redacts student identifiers, omits `deduction` fields, and fences code inside `<submission_code>` ([checker/src/sanitizer.py](checker/src/sanitizer.py), [checker/tests/test_semantic_checker.py](checker/tests/test_semantic_checker.py)).
   - **Strict JSON schema check (no deduction/score fields):** Invalid JSON, extra keys, or missing constraints coerce verdict to `unsure` (`SCHEMA_INVALID`) ([checker/src/guardrails.py](checker/src/guardrails.py), [checker/tests/test_guardrails.py](checker/tests/test_guardrails.py)).
   - **Evidence line & text verification:** Out-of-bounds line numbers or mismatched source text coerce verdict to `unsure` (`EVIDENCE_MISMATCH`) ([checker/src/guardrails.py](checker/src/guardrails.py), [checker/tests/test_guardrails.py](checker/tests/test_guardrails.py)).
   - **Timeout & cost-cap fallback:** Exceeding per-call timeout or per-lab LLM budget coerces verdict to `unsure` (`TIMEOUT` / `COST_CAP_EXCEEDED`) ([checker/src/semantic_checker.py](checker/src/semantic_checker.py), [checker/tests/test_guardrails.py](checker/tests/test_guardrails.py)).
2. **Human gate (`POST /labs/:labId/publish`):**
   - API refuses Publish with `409 Conflict` (`application/problem+json`) if the deadline has not passed or any queued `PENDING_REVIEW` finding remains unreviewed ([gateway/src/persistence/postgres.store.ts](gateway/src/persistence/postgres.store.ts), [gateway/test/reviews-and-results.contract.spec.ts](gateway/test/reviews-and-results.contract.spec.ts)).

---

## 5. Where We Stop It

Answering the three core questions of Topic 10 with our own observed dev/CI numbers and an **80-submission lab** (`2` constraints/submission = `160` `(submission, constraint)` pairs) model:

1. **Who pays when the checker is wrong?**
   - **Wrongful deduction (`pass` $\rightarrow$ `violation`):** The **student** pays directly in marks (`3–4` points per constraint in `leetkob-eval/`, up to `10` points), and the **TA** pays in post-Publish appeal rework (`FAQ-13`) if missed before Publish. Across PA#3, all 3 PA#4 local dev runs, and CI `Eval Gate` runs (`46757668984`, `46761906962`), we observed **`0 / 65` (`0%`) wrongful deductions**.
   - **Missed violation (`violation` $\rightarrow$ `pass`, and not sampled into the 10% audit):** **Course fairness** pays (a violating student keeps full marks).
   - **False `unsure`:** The **TA** pays in manual review time (`0.0% – 3.9%` of pairs across our 3 final `d2579ed` runs at `--timeout 60`, down from `2.0% – 16.7%` before timeout/retry hardening), because `unsure` routes to `PENDING_REVIEW` with an explicit `unsureReason` (`FAQ-09`) and `proposedDeduction = 0` — never an automatic mark deduction.

2. **How do you know it is wrong?**
   - **Layer 1 — Offline Unit & Guardrail Tests (`--network none`):** AST hard-rule tests (`checker/tests/test_hard_rules.py`) + 5 fake-model guardrail tests (`test_guardrails.py`, `test_semantic_checker.py`) verified by mutation checks (deleting a guardrail makes its test fail).
   - **Layer 2 — Required CI `Eval Gate`:** Runs live model predictions on **`102` dev pairs + `24` team pairs** (`12` team cases covering `trap`, `injection`, `disguised`) on every PR and blocks merge on `wrongful > 0`, `recall < 90%`, or `unsure > 20%`.
   - **Layer 3 — Repeated-Run Variance Tracking:** Running `d2579ed` 3 times showed only **`5 / 102`** pairs shifting between `pass`/`violation` and `unsure` (`0` flips between `pass` and `violation`; `recall 97.3% – 100.0%`, `unsure 0.0% – 3.9%`) after our `--timeout 60` + `K2` retry/pacing hardening (down from `26 / 102` flips and `75.7% – 97.3%` recall under the earlier `25s` timeout).
   - **Layer 4 — Production Audit & Feedback Loops:** Server-seeded `10%` random `pass` sampling (`FAQ-10`) into the TA queue, `audit_logs` tracking TA overrides (`DISMISSED_PASS` / `OVERRIDDEN`), and the 7-day student appeal window (`FAQ-13`, `FAQ-14`).

3. **Where do we stop it? (Why the gate sits on Publish, and what the unsampled 90% passes cost)**
   - **Why `POST /labs/:labId/publish`, not every verdict:** Blocking synchronously on every submission verdict would stall student `AC`/`WA` test feedback and force TAs to manually inspect all **`160` pairs** in an 80-submission lab before grades exist. Placing the hard `409 Conflict` gate on `POST /labs/:labId/publish` (plus `403` for students and other-class TAs) lets students see test verdicts immediately (`FAQ-02`) while guaranteeing **zero** unreviewed deductions ever reach students (`FAQ-08`, `FAQ-12`).
   - **What the unsampled 90% passes cost:**
     - In an 80-submission lab (`1` AST + `1` LLM call per `AC` submission = `80` LLM calls $\approx$ `~$0.011 USD` paid-tier / `$0.00` Free tier, bounded by `MAX_LLM_CALLS_PER_LAB`), TAs review `100%` of `violation` + `100%` of `unsure` + `ceil(10% * totalPass)` randomly sampled `pass` findings, leaving `90%` of `pass` findings unreviewed (`NOT_QUEUED`).
     - The expected number of undetected violations inside that unsampled `90%` is:
       $$\text{Expected missed violations} = 90\% \times N_{\text{violating}} \times (1 - \text{recall})$$
     - With e.g. `N_violating = 20` semantic violations in an 80-submission lab: at our final `d2579ed` 3-run recall (**`97.3% – 100.0%`**), the unsampled `90%` costs only **`0.00 – 0.49` (~`0–1`)** missed violations per lab (compared to `~4.37` before timeout hardening when recall dipped to `75.7%`). In exchange, TAs skip reviewing `90%` of clean `pass` pairs (saving ~`54` manual code inspections out of `60` clean submissions).
   - **Defense-in-depth layers:**
     - **Auth, RBAC & IDOR (`gateway/`):** Signed `HS256` JWT, class-ownership & active-enrollment guards, student-scoped `Idempotency-Key`, and `403` on cross-class/cross-student access.
     - **Syllabus Rule (`gateway/`):** Pre-Publish APIs strip hidden tests, test I/O, and all checker verdicts/evidence/`unsureReason`/deductions.
     - **C++ Sandbox (`judge/`):** Non-root `65534:65534`, `--network none`, `--read-only`, `--cap-drop ALL`, `--pids-limit`, `--memory == --memory-swap`, wall-time kill, zero host mounts, zero secrets.
     - **LLM Key & Injection Isolation (`checker/`):** `GEMINI_API_KEY` isolated inside `checker` only; AST comment stripping neutralizes prompt injections in comments before LLM calls.

---

## 6. Red-Team Report

- **Report location:** `docs/red-team/` *(pending target assignment and engagement)*
- **Submission checklist (Due Wednesday, December 2, 2026, 22:00):**
  - [ ] Live deployment URL active & `PA4.md` updated with CI tag `pa4`, blocked PR + fix commit, and 3 repeated dev runs
  - [ ] Red-team report committed in `docs/red-team/`
  - [ ] `SELF_ASSESSMENT_REPORT.md` & `AI-LOG.md` updated for PA#4
  - [ ] Tag `pa4` pushed on public repository
  - [ ] Repository ZIP (with `.git`, named `23120244-23120285-23120314_<total>.zip`) + `marking.env` **beside** the ZIP (never inside git or the ZIP)
