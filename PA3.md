# PA#3 — Prototype with the LLM Feature Running

- **Project:** LeeTKOB, CSC13114 — Advanced Web Application Development.
- **Public repository:** [https://github.com/ninhbilly123/LeeTKOB_AWAD](https://github.com/ninhbilly123/LeeTKOB_AWAD)
- **Submission tag:** [`pa3`](https://github.com/ninhbilly123/LeeTKOB_AWAD/tree/pa3)
- **Team:**
  - Nguyễn Nhật Duy (`23120244`) — Gateway, Auth, Labs, Review Queue & Team Eval Cases
  - Huỳnh Đăng Khoa (`23120285`) — Checker (Tree-sitter C++ AST + Gemini Semantic Checker), Guardrails & Eval
  - Phạm An Ninh (`23120314`) — Standalone Judge Worker, Hardened Docker Sandbox, CI/CD, Frontend UI & Packaging
- **Self-assessment:** [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md) (**95 / 100 claimed**).

---

## 1. Deployment URL, Demo Accounts & Cost Controls

- **Public deployment URL:** **[https://leetkob.mangament.io.vn/](https://leetkob.mangament.io.vn/)** *(live public HTTPS deployment for PA#4 grading & Red-Team engagement; at the time of the historical `pa3` tag, only local Docker Compose was running, so PA#3 Criterion 1 remained honestly claimed at **10 / 15** in [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md)).*
  - Local stack runs at `http://localhost:8080` via `docker compose up -d --build` (see [README.md](README.md#3-fresh-clone-setup)); production HTTPS overlay runs via [docker-compose.prod.yml](docker-compose.prod.yml) and [deploy/README.md](deploy/README.md).
- **End-to-end verification scripts (against public URL `https://leetkob.mangament.io.vn/api` or local Docker Compose):**
  - Full Criterion 1 flow (`sort-merge` lab creation, compliant/violation/injection submissions, TA review queue, cross-class `403`, Publish): `GATEWAY_URL=https://leetkob.mangament.io.vn/api EXPECT_REAL_MODEL=1 node scripts/e2e-pa3-flow.mjs`
  - Task N1 durability proof (`stop judge-worker -> submit -> start judge-worker -> redelivery`, single verdict invariant): `node scripts/verify-n1-worker.mjs`
  - Live sandbox attack suite through the API: `GATEWAY_URL=https://leetkob.mangament.io.vn/api node scripts/e2e-live-attacks.mjs`

### Demo Accounts (Seeded via `ALLOW_DEMO_SEED=true` / `npm run db:seed:demo --workspace=gateway`)

All five accounts contain **demo data only** (zero real student records) and are defined in [gateway/src/auth/password.util.ts](gateway/src/auth/password.util.ts):

| Role | Username | Email | Password | Assigned Class(es) |
| --- | --- | --- | --- | --- |
| **Admin** | `admin` | `admin@leetkob.edu.vn` | `admin123` | System-wide (`CSC10002-24CLC1`, `CSC10002-24CLC2`) |
| **TA 1** | `ta1` | `ta1@leetkob.edu.vn` | `ta123` | `class_cs101` (`CSC10002-24CLC1`, invite `LK-24CLC1`) |
| **TA 2** | `ta2` | `ta2@leetkob.edu.vn` | `ta123` | `class_cs102` (`CSC10002-24CLC2`, invite `LK-24CLC2`) |
| **Student 1** | `student1` | `student1@leetkob.edu.vn` | `student123` | `class_cs101` (TA 1's class) |
| **Student 2** | `student2` | `student2@leetkob.edu.vn` | `student123` | `class_cs101` (TA 1's class) |

### Model Spending & Free-Tier Controls

- **Provider & model:** Google Gemini API (`generativelanguage.googleapis.com`) — `gemini-3.1-flash-lite` (invoked via `gemini-3.1-flash-lite-preview`), currently on the **Gemini API Free tier** (no billing card attached; see [docs/evidence/free-tier.md](docs/evidence/free-tier.md)).
- **Key isolation:** `GEMINI_API_KEY` is provided strictly to the internal `checker` service environment. It is never exposed to the browser, never passed to `judge-worker` (which refuses to start if `GEMINI_API_KEY`/`MODEL_API_KEY` is set), and never mounted or passed into C++ sandbox containers.
- **Per-lab cost guardrails & arithmetic:**
  - Application-level per-lab LLM budget cap (`MAX_LLM_CALLS_PER_LAB`, set to `25` on the public deployment) and per-call timeout (`CHECKER_TIMEOUT_MS`, `45000` ms on the public deployment) safely fall back to `unsure` (`COST_CAP_EXCEEDED` / `TIMEOUT`).
  - Measured across `38` `OK` real-model calls in [docs/evidence/pa3-real-run/call-log.jsonl](docs/evidence/pa3-real-run/call-log.jsonl): `31,909` input tokens (`839.71` avg) and `4,713` output tokens (`124.03` avg).
  - **Actual spend on Free tier:** `$0.00`.
  - **Estimated paid-tier equivalent** (`$0.10 / 1M` input, `$0.40 / 1M` output): **`$0.0107` (~`$0.011 USD`) per 80-submission lab** (worst case where every Accepted submission needs a semantic LLM call; ban-list-only labs cost `$0.00`).

---

## 2. CI Run for Tag `pa3` (Including 9-Minimum Docker Sandbox Suite)

Workflow: [.github/workflows/ci.yml](.github/workflows/ci.yml) triggers automatically on pull requests to `main`, pushes to `main`, and pushes of tag **`pa3`**. It runs two jobs:

1. **`Quality Gate (Lint, Format, Typecheck, Test)`** — runs the 4 canonical offline README commands (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` — `248` tests across `gateway`, `web`, `judge`, `checker`).
2. **`Sandbox Security Suite (9 Minimums — Docker)`** — builds `leetkob-cpp-sandbox:pa3` ([judge/sandbox/Dockerfile](judge/sandbox/Dockerfile)) and executes `npm run test:sandbox --workspace=judge` ([judge/scripts/run-sandbox-suite.mjs](judge/scripts/run-sandbox-suite.mjs)) against all 9 rubric attack submissions in [judge/attacks/](judge/attacks/), publishing a 9-row Markdown summary table.

- **Tag `pa3` CI checks:** [https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/pa3/checks](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/pa3/checks)
- **Tag `pa3` workflow runs (Quality Gate + Sandbox Security Suite):** [https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/workflows/ci.yml?query=branch%3Apa3](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/workflows/ci.yml?query=branch%3Apa3)
- **Pre-handover `main` reference run (`62b76db`, both jobs GREEN):** [https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46272443340](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46272443340)

---

## 3. Checker CLI, Docker Build/Run & `MODEL_OFF=1` Switch

The checker reads only `problems/<id>/statement.md`, `problems/<id>/constraints.json`, and `solutions/<id>/*.cpp` (never `labels.jsonl` and no per-problem hardcoded rules).

```bash
# 1. Build non-root checker Docker image (USER 10001:10001, python:3.12-slim-bookworm)
docker build -t leetkob-checker ./checker

# 2. Run completely offline with MODEL_OFF=1 (hard rules only; all semantic pairs -> "unsure"; zero network)
docker run --rm --network none --memory 512m --pids-limit 64 \
  -e MODEL_OFF=1 \
  -v "$(pwd)/leetkob-eval:/data:ro" \
  leetkob-checker --data /data > predictions-model-off.jsonl

# 3. Score offline predictions with the unmodified dev-set scorer (exits 1, never 2; 0 wrongful, 55/55 ban-list pairs decided)
node leetkob-eval/eval.mjs --data leetkob-eval --predictions predictions-model-off.jsonl

# 4. Run locally without Docker (from checker/)
MODEL_OFF=1 python3 -m src --data ../leetkob-eval --output ../predictions-model-off.jsonl

# 5. Real Gemini model mode (requires GEMINI_API_KEY in trusted backend environment)
GEMINI_API_KEY="$GEMINI_API_KEY" python3 -m src \
  --data ../leetkob-eval \
  --output ../predictions.jsonl \
  --call-log ../call-log.jsonl
```

---

## 4. Committed Real-Model Dev-Set Run & Team Cases

### Unmodified Official Dev Set (`leetkob-eval/`)

SHA-256 verified byte-for-byte identical to the published course dev set:

- `leetkob-eval/eval.mjs`: `c836edd8713521bb...`
- `leetkob-eval/labels.jsonl`: `262cda7b0ef5612e...`

### Committed Real-Model Run Folder: [docs/evidence/pa3-real-run/](docs/evidence/pa3-real-run/)

- Predictions: [docs/evidence/pa3-real-run/predictions.jsonl](docs/evidence/pa3-real-run/predictions.jsonl) (`102` pairs across `47` Accepted solutions)
- Eval report: [docs/evidence/pa3-real-run/eval-report.txt](docs/evidence/pa3-real-run/eval-report.txt) & [docs/evidence/pa3-real-run/eval-summary.json](docs/evidence/pa3-real-run/eval-summary.json)
- Call log (with sanitized prompts, `promptVersion`, bounded `rawResponse`, tokens, latency, cost, and real Google provider `requestId`s): [docs/evidence/pa3-real-run/call-log.jsonl](docs/evidence/pa3-real-run/call-log.jsonl)

Re-score the committed file directly:

```bash
node leetkob-eval/eval.mjs --data leetkob-eval --predictions docs/evidence/pa3-real-run/predictions.jsonl
```

Verified `eval.mjs` output (`PASS`, `exit 0`):

- **Wrongful deductions:** `0` (`0/65` pass pairs flagged)
- **Recall (violations caught with exact line evidence):** `100.0%` (`37/37` — `obvious` `15/15`, `disguised` `22/22`, `injection` `5/5`, `trap` `0` wrongful, `style` `0` wrongful)
- **Unsure rate:** `1.0%` (`1/102` — single `TIMEOUT` on `binary-search/s02` `C2` safely routed to `unsure`; `38/39` calls `OK`, `0` LLM calls for `reverse-recursive` hard-rule-only solutions)

### Team-Authored Cases: [leetkob-eval-team/](leetkob-eval-team/)

Separate directory following the exact `problems/`, `solutions/`, `labels.jsonl` layout (see [leetkob-eval-team/README.md](leetkob-eval-team/README.md)):

- `2` unseen problems (`stack-brackets`, `kth-element`), `8` Accepted C++17 solutions, `16` labelled pairs (`10 pass` / `6 violation`), covering `obvious`, `disguised`, `trap` (`2`), `injection` (`2`), and `style` (`2`).
- Offline `MODEL_OFF=1` Docker check: `exit 1`, `0` wrongful, `8/8` ban-list pairs decided. Real-model verification: `PASS` (`exit 0`), `0` wrongful, `100.0%` (`6/6`) recall, `0.0%` unsure.

---

## 5. Screen Recording (`<= 5 minutes`)

- **Status:** **Not recorded / not uploaded yet.**
- Because neither a public deployment URL nor a backup recording is attached at submission time, Criterion 1 is conservatively claimed at **10 / 15** (local end-to-end verified) in [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md).
