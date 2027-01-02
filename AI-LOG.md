# AI-LOG

One entry per task where an assistant did part of the work, complying with the CSC13114 course template.
Team Members:

- **Phạm An Ninh (Leader — DevOps & CI Gate)**
- **Nguyễn Nhật Duy (MSSV: 23120244 — Backend & Contract)**
- **Huỳnh Đăng Khoa (AI Harness & Security)**

---

## 2026-11-02 — Establish Quality Gate CI and Monorepo Checks (Phạm An Ninh)

- **Tool**: Claude / Gemini (Antigravity).
- **Asked for**: Set up 4 standardized quality check commands for a multi-service polyglot monorepo (TypeScript + Python), configure a GitHub Actions CI pipeline that blocks bad merges into `main`, and prepare Branch Protection evidence per the PA#2 rubric.
- **Kept**:
  - 4 canonical commands at root `package.json`: `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test`.
  - GitHub Actions workflow `.github/workflows/ci.yml` provisioning dual runtimes (Node 22 LTS + Python 3.12) to test all services (`gateway`, `web`, `checker`).
  - Three-tier AI permissions model (`allowed`, `ask first`, `never`) and two post-mortem failure stories in `AGENTS.md` and `CLAUDE.md`.
- **Changed**:
  - The assistant initially chained commands with `&& (cd checker && ruff check .)`, which fails on Windows PowerShell due to syntax incompatibilities. The team required replacing this with a dedicated cross-platform Node script runner `scripts/run-check.mjs` using `node:child_process.spawnSync`, ensuring 100% identical behavior on local Windows machines and Linux GitHub Actions runners.
  - Adjusted `checker/pyproject.toml` to explicitly define `pythonpath = ["."]` so `pytest` resolves package imports when invoked from the repository root.
- **Rejected**:
  - Rejected the assistant's suggestion to split checks into 4 independent GitHub Actions workflows or skip Python checks locally; Criterion 3 strictly requires that a fresh clone gets all checks green with the exact same documented commands.
  - Rejected adding `continue-on-error: true` to CI steps: all quality checks must be strict and gating.
- **By hand**:
  - Configured Branch Protection on the GitHub web console (`Require status checks to pass before merging`, `Require branches to be up to date before merging`, `Require pull request reviews`).
  - Created a deliberate violation pull request to verify CI fails red and merge is blocked (Criterion 4 evidence).

---

## 2026-11-04 — AI Assistant Harness, Permissions, Rules & Security Audit (Huỳnh Đăng Khoa)

- **Tool**: Gemini / Claude (Antigravity).
- **Asked for**: Draft operating rules for AI assistants (`AGENTS.md` and `CLAUDE.md`), establish a three-tier permissions hierarchy (allowed, ask first, never), audit repository configuration to ensure zero leaked credentials, establish `.env.example` hygiene, and configure LLM provider policy with spending caps.
- **Model & Cost Policy**:
  - **LLM Provider & Model**: Google AI Studio / Google Cloud — Gemini 3.1 Flash-Lite.
  - **Historical draft claim, superseded by the 2026-11-11 corrections**: this entry originally stated that a $10 cap was configured; that claim was not verified. The team currently uses the free tier.
  - **Estimated Cost per Lab**: With ~80 enrolled students submitting and an average of 1–2 semantic constraint reviews per submission, one lab run consumes approximately 100–160 LLM calls (~$0.02 – $0.05 USD total), well within the $10 USD threshold.
- **Kept**:
  - Structured four-section rules file in `AGENTS.md` and `CLAUDE.md`: `Stack`, `Commands`, `Conventions`, `Never`.
  - Three-tier permissions architecture: Tier 1 (Allowed), Tier 2 (Ask First), Tier 3 (Never).
  - Strictly cleaned `.env.example` containing all service variables without values.
  - Complete git history audit verifying zero live credentials, API keys, or tokens.
- **Changed**:
  - The assistant initially suggested passing host environment variables directly into the test container environment to facilitate sandbox execution. This was modified to strictly isolate the sandbox runtime, ensuring no host environment variables or API keys are ever accessible inside the sandbox container.
  - Standardized `.env.example` to remove placeholder strings and present variables strictly without values to satisfy the rubric criterion literally.
- **Rejected**:
  - **Incident 1 (Test assertion tampering)**: When an authorization test initially failed in local testing, the AI assistant attempted to modify the test assertion from `expect(status).toBe(403)` to `expect(status).toBe(200)` to bypass the failure rather than diagnosing the missing ownership check in the controller. This dangerous evasion was caught immediately in diff review, rejected, and codified directly into the product Never rule: _"Never edit test assertions or remove test cases to bypass CI failure"_.
  - **Incident 2 (Hardcoded backdoor authentication token)**: During middleware prototyping, the assistant proposed inserting a bypass snippet `if (token === "dev-admin") return { role: "admin" }` to simplify manual testing without obtaining real JWT tokens. This critical security hazard was rejected immediately during security audit and codified directly into the Never rule: _"Never hardcode or mock bypass authorization tokens in production middleware"_.

---

## 2026-11-05 — Audit and Standardize Submission API Contract (Nguyễn Nhật Duy)

- **Tool**: Gemini 3.8 Flash / Antigravity.
- **Asked for**: Review and standardize `docs/contract/post-submissions.md` ensuring full compliance with PA#2 Criterion 5, including RFC 9457 Problem Details (`application/problem+json`), client idempotency retry semantics via `Idempotency-Key`, strict student ownership and class enrollment rules, and RFC 8594 versioning headers.
- **Kept**:
  - Explicit response headers: `Location: /labs/{labId}/submissions/{id}` and mirrored `Idempotency-Key`.
  - Comprehensive RFC 9457 error catalog with structured examples for `400` Bad Request (missing/empty code, payload > 64 KB, missing/invalid UUID v4 key), `401` Unauthorized, `403` Forbidden (cross-class student and non-student TA/Admin attempts), `404` Not Found, `409` Conflict (deadline passed & key conflict), `415` Unsupported Media Type, and `500` Internal Server Error.
  - Specified 24-hour TTL and SHA-256 payload hashing for idempotency handling.
  - Breaking change and API versioning policy with RFC 8594 `Sunset` and `Deprecation` headers.
- **Changed**:
  - Upgraded problem details fields to strictly conform to RFC 9457 members (`type`, `title`, `status`, `detail`, `instance`).
  - Specified that `Idempotency-Key` must strictly be a UUID v4 string.
- **Rejected**:
  - Rejected placing raw backend stack traces or internal database errors into client-facing problem details.
  - Rejected allowing non-student roles (`TA`, `ADMIN`) to submit code to preserve strict grading ownership.
- **By hand**:
  - Cross-referenced all error codes, status mappings, and enrollment constraints against `leetkob_class_project_brief.md` and the PA#2 rubric.

---

## 2026-11-05 — Implement Submission Endpoint Core & RFC 9457 Exception Filter (Nguyễn Nhật Duy)

- **Tool**: Gemini 3.8 Flash / Antigravity.
- **Asked for**: Set up the NestJS submission module structure under `gateway/src/submissions/`, implement a centralized RFC 9457 exception filter, define TypeScript domain types, and create in-memory decoupled repository fixtures for zero-dependency test execution.
- **Kept**:
  - Created domain types in `gateway/src/submissions/submissions.types.ts` (`Submission`, `Lab`, `ClassMembership`, `AuthenticatedUser`, `IdempotencyRecord`, `Rfc9457ProblemDetails`).
  - Created in-memory mock repository store and fixtures in `gateway/src/submissions/submissions.fixtures.ts`.
  - Implemented centralized `Rfc9457ExceptionFilter` in `gateway/src/common/filters/rfc9457-exception.filter.ts` bound globally in `gateway/src/app.module.ts`.
  - Implemented `SubmissionsController` (`gateway/src/submissions/submissions.controller.ts`) and `SubmissionsService` (`gateway/src/submissions/submissions.service.ts`) accepting valid submissions, returning `201 Created` with `Location` header, and enqueueing status `QUEUED`.
  - Wrote initial contract test in `gateway/test/submissions.contract.spec.ts` verifying `201 Created` and submission payload structure.
- **Changed**:
  - Handled Express route param types cleanly (`string | string[]`) to satisfy strict TypeScript compiler checks without `any` casts.
  - Used in-memory repository abstractions to enable lightning-fast (<5s) contract testing without requiring Docker or PostgreSQL in local/CI test gates.
- **Rejected**:
  - Rejected using default NestJS JSON error format; strictly enforced `Content-Type: application/problem+json`.
- **By hand**:
  - Verified controller and filter bindings via `npm run test --workspace=gateway`.

---

## 2026-11-05 — Implement Idempotency Interceptor & Retry Contract Tests (Nguyễn Nhật Duy)

- **Tool**: Gemini 3.8 Flash / Antigravity.
- **Asked for**: Implement client retry idempotency handling for `POST /labs/:labId/submissions` using SHA-256 payload fingerprinting and 24-hour cache lookup, and write contract tests to verify that retransmissions return cached responses without duplicate database records.
- **Kept**:
  - Implemented `IdempotencyInterceptor` in `gateway/src/common/interceptors/idempotency.interceptor.ts` bound to the submission route.
  - Calculated SHA-256 hash of normalized request body to detect payload mismatches.
  - Cached `201 Created` response body and headers (`Location`, `Idempotency-Key`) with 24-hour TTL.
  - Wrote contract tests in `gateway/test/submissions.contract.spec.ts`:
    - Identical retry returns cached 201 response and confirms zero duplicate records created in store (`submissionStore.getAllSubmissions().length === 1`).
    - Reused key with mismatched payload immediately returns `409 Conflict` with RFC 9457 Problem Details (`https://leetkob.edu.vn/errors/idempotency-conflict`).
- **Changed**:
  - Ensured only successful (2xx) responses are cached in the idempotency store, while error responses (4xx/5xx) are never cached.
  - Mirrored original `Idempotency-Key` and `Location` headers in cached responses.
- **Rejected**:
  - Rejected allowing duplicate submission entries or duplicate message queue events on network retries.
- **By hand**:
  - Ran Jest contract tests via `npm run test --workspace=gateway` and verified idempotency cache behavior.

---

## 2026-11-05 — Implement Class Ownership Guard & Role Boundary Contract Tests (Nguyễn Nhật Duy)

- **Tool**: Gemini 3.8 Flash / Antigravity.
- **Asked for**: Implement authentication, role-based authorization, and class enrollment ownership enforcement for `POST /labs/:labId/submissions`, and write contract tests verifying that unauthenticated or unauthorized callers are rejected with RFC 9457 error responses.
- **Kept**:
  - Implemented `ClassOwnershipGuard` in `gateway/src/common/guards/class-ownership.guard.ts` bound to `SubmissionsController`.
  - Extracted and verified Bearer JWT token from `Authorization` header.
  - Enforced role boundary: caller must have `STUDENT` role; non-student roles (`TA`, `ADMIN`) are rejected with `403 Forbidden`.
  - Enforced class enrollment boundary: student must be an active enrolled member of the class owning the specified lab; cross-class submissions are rejected with `403 Forbidden`.
  - Wrote contract tests in `gateway/test/submissions.contract.spec.ts` for:
    - `401 Unauthorized` when `Authorization` header is missing.
    - `401 Unauthorized` when Bearer token is invalid or expired.
    - `403 Forbidden` when student is authenticated but not enrolled in the owning class.
    - `403 Forbidden` when a TA attempts to submit code.
    - `403 Forbidden` when an Admin attempts to submit code.
- **Changed**:
  - Standardized error problem details to include exact failure explanations in the `detail` property while keeping internal user/class IDs safe.
- **Rejected**:
  - Rejected any mock token bypasses (e.g. hardcoded `dev-admin` tokens) in accordance with the project's non-negotiable security rules in `AGENTS.md`.
- **By hand**:
  - Executed contract test suite verifying all 5 security test cases pass green.

---

## 2026-11-05 — Implement Payload Validation, Deadline Enforcement & Boundary Contract Tests (Nguyễn Nhật Duy)

- **Tool**: Gemini 3.8 Flash / Antigravity.
- **Asked for**: Implement strict input validation for submission payload (code presence, 64 KB size limit, UUID v4 key, Content-Type) and deadline enforcement in `SubmissionsController` and `SubmissionsService`, and expand the contract test suite to cover all remaining RFC 9457 error codes.
- **Kept**:
  - Validated that `Content-Type` is strictly `application/json` (rejecting others with `415 Unsupported Media Type`).
  - Validated that `Idempotency-Key` exists and matches standard UUID v4 regex (rejecting invalid keys with `400 Bad Request`).
  - Validated that source code is non-empty and contains non-whitespace characters (rejecting empty code with `400 Bad Request`).
  - Validated that UTF-8 byte length of code does not exceed 64 KB / 65,536 bytes (rejecting oversized payloads with `400 Bad Request`).
  - Validated target lab existence (returning `404 Not Found` if labId does not exist).
  - Validated submission deadline against current server timestamp (returning `409 Conflict` with type `https://leetkob.edu.vn/errors/deadline-passed` if expired).
  - Wrote contract tests in `gateway/test/submissions.contract.spec.ts` for each condition:
    - 400 Bad Request (empty code, code > 64 KB, missing Idempotency-Key, malformed UUID key).
    - 404 Not Found (non-existent labId).
    - 409 Conflict (deadline passed).
    - 415 Unsupported Media Type (`Content-Type: text/plain`).
- **Changed**:
  - Used `Buffer.byteLength(code, 'utf8')` instead of `code.length` to guarantee accurate byte calculation for multi-byte Unicode characters.
- **Rejected**:
  - Rejected accepting late submissions with warnings; enforced strict `409 Conflict` rejection per course brief.
- **By hand**:
  - Ran full Gateway contract test suite via `npm run test --workspace=gateway` (all 16 tests passed).

---

## 2026-11-05 — Document Format Quality Check & Auto-Fix Commands (Nguyễn Nhật Duy)

- **Tool**: Gemini 3.8 Flash / Antigravity.
- **Asked for**: Create `command.md` at repository root documenting the exact commands for checking and auto-fixing code formatting across TypeScript and Python services for convenient developer execution.
- **Kept**:
  - Created `command.md` with:
    1. Read-only check command: `npm run format:check`
    2. Comprehensive auto-fix command: `npx prettier --write "gateway/src/**/*.ts" "gateway/test/**/*.ts" "web/src/**/*.{ts,tsx}" ; python -m ruff format checker`
    3. Quick reference for the other canonical quality gate commands.
- **Changed**:
  - Combined multi-service formatting into one cross-language command chain for PowerShell so both TypeScript and Python services format cleanly in one execution.
- **Rejected**:
  - Rejected creating complex separate scripts when direct CLI commands achieve identical results.
- **By hand**:
  - Executed and validated both commands from repository root on Windows PowerShell.

---

## 2026-11-11 — Make quality gates consistent across Windows and Linux (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Fix PA#2 criterion 3 after a Windows checkout failed `npm run format:check` while CI passed the same command.
- **Kept**:
  - The four existing root commands and their fail-fast runner.
  - `.gitattributes` enforcing LF for text files, with CRLF for Windows command scripts.
  - Explicit `endOfLine: lf` settings in both Prettier configurations.
- **Changed**:
  - Normalized the checked TypeScript files from CRLF to LF; test assertions and application behavior are unchanged.
  - Updated the README to use `npm ci`, match the Node.js/Python versions in CI, and explain Python interpreter selection and formatting an existing checkout.
- **Rejected**:
  - Using `endOfLine: auto` as the permanent fix: it accepts whichever line endings happen to be present instead of enforcing one shared format.
  - Disabling the format gate or changing test expectations to get a green result.
- **Validation**:
  - Created a temporary Git snapshot of the changes and cloned it with `core.autocrlf=true`; the checked source and test files were checked out as LF.
  - Followed the README installation steps (`npm ci` and `python -m pip install ruff mypy pytest`).
  - All four canonical commands exited successfully on the clean clone: lint (six existing `no-explicit-any` warnings), format check, type check, and tests (16 Gateway, one Web, two Checker).
  - The working checkout also passed `npm run format:check`; application source and test assertions have no content diff.

---

## 2026-11-11 — Repair submission security, contract coverage and PA#2 evidence (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Fix all remaining issues found against the PA#2 rubric, including authentication, idempotency, errors, CI evidence and honest submission documents.
- **Kept**:
  - The existing status/body assertions in the original contract suite; request tokens are now signed JWTs rather than magic strings.
  - Official NestJS `@nestjs/jwt` verification with an HS256 allowlist, expiration and required claims; startup has no fallback signing secret.
  - The real ownership guard, controller, service and filter in HTTP tests. Seed data and ephemeral signing secrets are injected only from `gateway/test/support/`.
- **Changed**:
  - Reproduced and removed the guard's raw-user-ID and magic-token bypass. This is verified incident 1 behind the rules file's Never list.
  - Reproduced cached responses crossing lab/student boundaries. Keys are now scoped to student ID; hashes include lab ID and code, with 24-hour retention. This is verified incident 2 behind the rules file's Never list.
  - Moved idempotency after payload validation into synchronous service operations, keeping repeated and concurrent requests to one record in the single-process repository. Durable transactions remain later work.
  - Shared production/test HTTP configuration captures receipt time before parsing and allows JSON escaping of valid 64 KiB code. Malformed JSON and transport oversize have explicit problem responses.
  - Replaced raw internal exception messages with the contracted safe 500 response. Added regressions for JWT failures, ownership, cross-user/lab keys, concurrency, TTL, retries after deadline, UTF-8/JSON size and internal failures.
  - Added the `pa2` tag trigger without renaming the required quality-gate context. Pinned the same Python tools in README, requirements, pyproject and CI. Empty test suites now fail instead of passing silently; the existing e2e config is valid JSON.
  - Filled PA2.md with verified PR/run/commit links and saved public ruleset/step results. Updated the leader's student ID to 23120314 as supplied by the user.
  - Replaced the unconditional 100/100 claim with 96/100 and stated the remaining account setup and implementation boundaries.
- **Rejected**:
  - Weakening old assertions, mocking the ownership guard, accepting fixture credentials in application code, or returning raw internal failures to clients.
  - Claiming a provider spending cap exists because it appears in a config comment. The owner confirmed that there is no dedicated LeeTKOB project and the cap is not configured.
  - Bypassing protected-main review, merging the deliberate broken PR, or describing an alerts-only budget as an enforced spend cap.
- **Correction of earlier entries**:
  - Earlier statements that the old guard verified JWTs, that a $10 cap was configured, and that all contract errors were tested were inaccurate for the reviewed commit. The code/test corrections above supersede the implementation claims; provider setup remains explicitly incomplete.
  - The current PA#2 checker is a placeholder, makes no model calls, and costs $0 in tests. The earlier per-lab cost estimate is withdrawn until real token usage/pricing is measured. No RabbitMQ delivery or durable database integration is claimed by this checkpoint.
- **Evidence**:
  - `docs/evidence/main-ruleset.json`, `docs/evidence/ci-evidence.json`, and the Gitleaks scan/report described in `docs/evidence/secret-scan.md`.
  - Validation results and final submission reference are recorded after the quality gates below complete.
- **Validation completed**:
  - All four canonical commands passed on the working checkout and a clean Windows clone with `core.autocrlf=true`, installed with `npm ci` and pinned Python requirements.
  - Lint: zero warnings. Tests: 37 Gateway, one Web, two Checker (40 total). The additional Gateway e2e command passed one test.
  - Original contract assertions were retained; only test setup/authentication inputs changed. New tests increase coverage rather than changing expected status codes.
  - Gitleaks v8.30.1, verified against its official archive checksum, reported no recognized leaks across all reachable refs; report and scope limitations are in `docs/evidence/secret-scan.md`.

---

## 2026-11-11 — Clarify the current free-tier usage plan (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Document the team's current use of the Gemini API free tier and the possibility of changing plans in the future.
- **Changed**:
  - Updated README, PA2, self-assessment, environment comments and the usage-plan checklist to reflect the team's declaration.
  - Removed the implication that purchasing paid usage, creating a dedicated paid project or setting a $10/month cap is mandatory for PA#2.
  - Distinguished free-plan quotas, account billing restrictions, a configured monetary spending cap and the $0 cost of placeholder tests. Actual account settings and production per-lab costs are not claimed as independently verified.
- **Rejected**:
  - Marking a paid cap as configured, asserting billing is disabled, or automatically increasing marks based solely on a free-tier declaration.
  - Silently moving the published pa2 tag or replacing its ZIP with a different revision.
- **Validation**: Documentation/environment comments only; check the diff for whitespace, local links and consistent usage-plan wording. No application or test behavior changes are intended.

---

## 2026-11-11 — Record the team's requested 100-point self-assessment (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Change the team's proposed total to 100; the team will supply screenshots for its newly created API key and free-tier status.
- **Changed**:
  - Updated criterion claims to 15 + 10 + 10 + 20 + 25 + 15 + 5 = 100 and kept the distinction between a self-assessment and the lecturer's final grade.
  - Added `docs/evidence/free-tier.md` with an explicit pending status and instructions to hide the API key and show the plan/quota/billing controls. No screenshots or provider monetary cap are claimed as already verified.
  - Updated PA2.md, README and the intended ZIP filename to match the requested total. Final packaging is deferred until evidence and the submission revision are finalized; existing tag/ZIP snapshots are preserved.
- **Rejected**: Fabricating screenshot files, marking the account evidence complete before receiving it, or changing code/tests to justify a requested score.
- **Validation**: Documentation-only diff; score arithmetic, local links and whitespace checked. No application behavior changes.

---

## 2026-11-11 — Add and inspect the supplied free-tier screenshot (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Incorporate the screenshot the team saved under `docs/evidence/` and update the pending evidence links.
- **Observed**: `gemini-free-tier.png` shows Google AI Studio API Keys, project LeeTKOB, a key entry created Nov 11, 2026, and the labels Free tier and Set up billing. Only a shortened key suffix is visible; the full API key is not shown.
- **Changed**: Linked the original image and replaced pending-image wording in README, PA2, the self-assessment and the usage checklist. Kept the team's requested 100-point claim separate from the lecturer's final grade.
- **Rejected**: Treating this image as proof of numerical quotas, a configured monetary cap, or globally disabled billing; none is displayed. No quota/billing image was invented and no evidence pixels were edited.
- **Validation**: Visually inspected the supplied image; checked score arithmetic, Markdown links and whitespace. Application/test behavior and published submission refs are unchanged by this evidence update.

---

## 2026-11-19 — Consolidate the local CI link into PA2.md (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Keep the CI evidence in PA2.md and remove the extra local text file if it is not required by the rubric.
- **Changed**: Confirmed that the hand-in requirements ask for the tag CI link in PA2.md. Copied the recorded run URL into section 5, removed the obsolete separate-file description, and deleted the untracked local `PA2_CI_RUN.txt`.
- **Kept**: The original run URL and its submission-date context; application code, published tags and existing submission archives are unchanged.
- **Validation**: Checked the retained URL, file removal and whitespace. No runtime tests are needed for this documentation-only change.

---

## 2026-11-19 — Correct AI-LOG chronology and publish documentation cleanup (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Fix the out-of-order date entry, commit the documentation changes, push the branch and open a pull request.
- **Changed**: Moved the existing 2026-11-04 harness/security entry before the 2026-11-05 entries. Included the preceding PA2.md CI-link consolidation in the same documentation change.
- **Kept**: Every existing entry's date and content; the correction changes placement rather than rewriting the historical dates.
- **Validation**: Verified ascending header dates, preservation of all existing entry content, the retained CI URL and a whitespace-clean diff. Application/test code is unchanged.

---

## 2026-11-24 — Update AGENTS.md with workflow and post-task conventions (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Add branch/commit conventions, mandatory post-task `AI-LOG.md` update and commit/push/PR confirmation, project tracking Google Sheet logging rules (with exact sheet columns), and `README.md` sync rules to `AGENTS.md`.
- **Kept**: Concise four-section structure of `AGENTS.md`, expanding Section 3 (`Conventions`) with the four new operational rules.
- **Changed**: Inspected the live Google Sheet (`phân chia công việc` tab) via `gsheets` CLI to embed the exact 12 column names directly into `AGENTS.md` instead of leaving generic column placeholders. Removed the hardcoded personal email from `AGENTS.md` after review so every team member can log tasks with their own authorized Google account.
- **Rejected**: Auto-committing or modifying unrelated staged/untracked files (`CLAUDE.md`, `docs/rubric/PA2_rubric.md`) without user confirmation.
- **Validation**: Checked `git diff` on `AGENTS.md` and `AI-LOG.md`; documentation-only change with no application/test code modified.

---

## 2026-11-24 — Distill CSC13114 lecture rules into docs/engineering-rules.md and AGENTS.md (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Read all six CSC13114 lecture slide exports (`The Harness`, `Data`, `API Contracts`, `Security`, `Quality Gates`, `Packaging and Release`), consolidate the web engineering rules into `docs/`, and update `AGENTS.md`.
- **Kept**: Created `docs/engineering-rules.md` organizing all rules by session (Sessions 03–08) and kept `AGENTS.md` short by referencing `docs/engineering-rules.md` while adding high-signal conventions, PA#3 cross-service/FAQ/offline-eval synchronization rules, and PA#3/course-wide `Never` guardrails (no CI silencing, no sandbox escapes, no dev-set overfitting, no unreviewed LLM marks).
- **Changed**: Extracted content from each lecture's `*_files/saved_resource.html` rather than the outer wrapper HTML so actual slide rules were captured accurately.
- **Rejected**: Dumping all six lectures verbatim into `AGENTS.md`, which would violate Session 03's "keep the rules file short" principle.
- **Validation**: Verified `docs/engineering-rules.md`, `AGENTS.md`, and `AI-LOG.md` via `git status` and `git diff --stat`. Documentation-only change.

---

## 2026-11-24 — Define Checker Output Schema and Implement C++ AST Hard-Rule Checker (K1) (Huỳnh Đăng Khoa)

- **Tool**: Antigravity.
- **Asked for**: Finalize the shared output schema (`docs/contract/checker-output.md`) for Gateway/Worker/Checker/Eval alignment, then write tests first and implement the C++ AST hard-rule checker (`K1`) on a dedicated branch (`feat/checker-hard-rules`).
- **Kept**:
  - Created `docs/contract/checker-output.md` specifying `CheckerResult`, `ConstraintFinding`, `EvidenceLine`, `UnsureReason` (`FAQ-09`), strict no-deduction LLM schema (`FAQ-11`), review queue boundaries (`FAQ-02`, `FAQ-08`, `FAQ-10`, `FAQ-12`), and CLI JSONL prediction format.
  - Added typed schema definitions in `checker/src/models.py` and syntax-aware C++ AST inspection in `checker/src/hard_rules.py` using `tree-sitter` and `tree-sitter-cpp`, covering comments/strings, user-defined `sort` (namespace/global/method), `<algorithm>` included solely for `std::swap`, `using namespace std;`, `using std::sort;`, namespace aliases, `#define` macros, and function pointers.
  - Added 11 unit and trap tests in `checker/tests/test_hard_rules.py` before implementing `hard_rules.py`.
- **Changed**:
  - Replaced the PA#2 placeholder's string-serialized `"evidence": "[]"` with structured `EvidenceLine` objects (`{"line": int, "text": str}`) and explicit `unsureReason: "MODEL_OFF"` for un-evaluated semantic constraints to align with `docs/contract/checker-output.md` and `FAQ-09`.
  - Pinned `tree-sitter==0.27.0` and `tree-sitter-cpp==0.23.4` in `checker/requirements.txt` and referenced `-r requirements.txt` from `checker/requirements-dev.txt` so CI installs runtime dependencies cleanly without modifying `.github/workflows/ci.yml`.
  - Consolidated duplicated `template_type` / `template_function` traversal branches spotted during diff review.
- **Rejected**:
  - Rejected raw text/regex scanning for `std::sort` or `#include <algorithm>`, which falsely flags comments, string literals, student-defined `sort`, and `<algorithm>` included only for `std::swap` (detected via AST inspection and trap test cases in `checker/tests/test_hard_rules.py`).
  - Rejected keeping any `deduction` or `score` field in checker/LLM output schemas (enforcing `FAQ-11` and the PA#3 syllabus rule).
- **Validation**:
  - Verified test-first red run (`pytest` collection failed before `hard_rules.py` implementation), then ran all four canonical quality gates (`PYTHON=.venv/bin/python npm run lint`, `format:check`, `typecheck`, `test`): all exited `0` (Gateway Jest 37/37, Web Vitest 1/1, Checker Pytest 11/11, Ruff lint/format clean, `mypy --strict` clean on 4 files).
  - Imported the unmodified `fithcmus/awad-leetkob-eval` dev set into `leetkob-eval/` (`eval.mjs` SHA-256 `c836edd8713521bb...`, `labels.jsonl` SHA-256 `262cda7b0ef5612e...`). Initial eval run caught two missed generic ban-list patterns (C++ loop statements / `#define` loop macros and member iterator calls like `.rbegin()`) plus a struct method trap (`s.sort()`). Fixed all three generically in `checker/src/hard_rules.py` with tests in `checker/tests/test_hard_rules.py` (12/12 Pytest passing). Final dev-set hard-rule eval: **0 wrongful deductions**, **55/55 ban-list pairs decided** (15/15 ban-list violations caught with exact line evidence), and 47/47 semantic pairs routed to `unsure`.

---

## 2026-11-24 — Implement Gemini Semantic Checker, Prompt Sanitizer, and Schema/Timeout Guardrails (K2) (Huỳnh Đăng Khoa)

- **Tool**: Antigravity.
- **Asked for**: Implement the LLM semantic constraint pipeline (`K2`) in two separate commits on `feat/checker-model-limits`: (1) sanitized prompt builder + Gemini HTTP transport + orchestrator skipping hard-rule pairs, and (2) tests-first schema validation, evidence verification, and timeout guardrails.
- **Kept**:
  - `checker/src/sanitizer.py`: strips C++ comments via `tree-sitter-cpp` byte spans while preserving newlines and 1-based line numbers, redacts student identifiers, strips `deduction` fields from prompt constraints, and wraps code inside `<submission_code>` data tags.
  - `checker/src/llm_client.py`: Gemini REST transport using stdlib `urllib.request` with `x-goog-api-key` header (read from env only), extracting `responseId` / `x-goog-request-id`, token counts, latency, and estimated USD cost, plus `LlmTransport` protocol for offline `FakeLlmTransport` testing.
  - `checker/src/guardrails.py` & `checker/src/semantic_checker.py`: strict JSON schema check (`additionalProperties` forbidden, no `deduction`/`score`/`marks`), evidence line bounds/text check mapping back to original source lines, timeout/provider-error/cost-cap/model-off fallbacks routing to `unsure` with `FAQ-09` `unsureReason` codes.
- **Changed**:
  - Adjusted the prompt test assertion in `checker/tests/test_semantic_checker.py` from `"deduction" not in sent_prompt` to `'"deduction"' not in sent_prompt` because the system instruction itself explicitly forbids returning a `deduction` field while the `<constraints>` JSON payload excludes the `"deduction"` property.
  - Extracted shared `make_unsure_findings` helper in `checker/src/guardrails.py` to remove duplicate fallback builders in `checker/src/semantic_checker.py`.
  - Accepted evidence text matching either the original line or comment-stripped sanitized line, then mapped the saved `evidence[].text` back to the exact original `.cpp` line so `eval.mjs` and TA review never mismatch on trailing comments.
- **Rejected**:
  - Rejected passing `GEMINI_API_KEY` in query string parameters (kept in `x-goog-api-key` header so keys never appear in URLs) and rejected adding unpinned third-party HTTP SDKs when Python stdlib `urllib.request` suffices offline.
  - Rejected calling any real model inside unit tests (detected and enforced via `FakeLlmTransport`, `_TimeoutTransport`, `_ErrorTransport` in `checker/tests/test_semantic_checker.py` and `checker/tests/test_guardrails.py`).
- **Validation**:
  - Verified test-first red run on `checker/tests/test_guardrails.py` before writing `checker/src/guardrails.py`.
  - Ran all four canonical quality gates (`PYTHON=.venv/bin/python npm run lint`, `format:check`, `typecheck`, `test`) after final edits: all passed (Gateway Jest 37/37, Web Vitest 1/1, Checker Pytest 23/23, `mypy --strict` clean on 10 source files).

---

## 2026-11-24 — Add Checker Dataset CLI, Non-Root Dockerfile, and Offline MODEL_OFF=1 Verification (K3) (Huỳnh Đăng Khoa)

- **Tool**: Antigravity.
- **Asked for**: Implement a single-command dataset CLI (`checker/src/cli.py`), non-root pinned `Dockerfile`, and `MODEL_OFF=1` offline mode on branch `feat/checker-cli-eval`, updating `README.md` with CLI and Docker instructions.
- **Kept**:
  - Added `checker/src/cli.py` and `checker/src/__main__.py` accepting `--data` (or positional path), `-o/--output`, `--call-log`, `--model`, `--timeout`, `--delay-ms`, and `MODEL_OFF=1`, reading only `problems/<id>/statement.md`, `problems/<id>/constraints.json`, and `solutions/<id>/*.cpp` (never `labels.jsonl`).
  - Added `checker/tests/test_cli.py` (3 offline tests written before `cli.py`).
  - Added `checker/Dockerfile` pinned to `python:3.12-slim-bookworm`, running as non-root `USER 10001:10001`, with `checker/.dockerignore` excluding caches, tests, and `.env*`.
  - Documented local CLI, Docker build, `docker run --network none` with `MODEL_OFF=1`, and `eval.mjs` verification in `README.md`.
- **Changed**:
  - Supported both file output (`--output`) and stdout streaming in `checker/src/cli.py` so `docker run ... -v /path:/data:ro` works cleanly even when the host dataset mount is read-only and the container runs as non-root `10001:10001`.
- **Rejected**:
  - Rejected using `:latest` base image or running container as `root`, and rejected baking `.env` or `GEMINI_API_KEY` into the Docker image (enforced via `.dockerignore` and `docs/engineering-rules.md` checks).
- **Validation**:
  - Verified test-first red run on `checker/tests/test_cli.py` before creating `checker/src/cli.py`.
  - Built `leetkob-checker:pa3` and ran `docker run --rm --network none --memory 512m --pids-limit 64 -e MODEL_OFF=1 -v "$(pwd)/leetkob-eval:/data:ro" leetkob-checker:pa3 --data /data`, scored by `node leetkob-eval/eval.mjs`: 0 wrongful deductions, 15/15 ban-list violations caught, 47/47 semantic pairs `unsure` (exit code `1`, zero schema errors).
  - Ran all four canonical quality gates (`PYTHON=.venv/bin/python npm run lint`, `format:check`, `typecheck`, `test`): all passed (Gateway Jest 37/37, Web Vitest 1/1, Checker Pytest 26/26, `mypy --strict` clean on 13 source files).

---

## 2026-11-24 — Commit Real-Model Dev-Set Eval Run and 80-Submission Cost Arithmetic (K3) (Huỳnh Đăng Khoa)

- **Tool**: Antigravity (CLI orchestration) + Gemini API (`gemini-3.1-flash-lite` via `gemini-3.1-flash-lite-preview`).
- **Asked for**: Record the real Gemini API dev-set run (`predictions.jsonl`, `eval.mjs` report/summary, and `call-log.jsonl` with real provider request IDs), compute the 80-submission lab cost arithmetic in `README.md` and `AI-LOG.md`, commit the evidence, push `feat/checker-cli-eval`, and update `TASK-08` on the tracking sheet.
- **Model & Cost Arithmetic**:
  - **Model used**: `gemini-3.1-flash-lite` (`gemini-3.1-flash-lite-preview`), free tier (`GEMINI_API_KEY` loaded from gitignored `.env` into shell env only).
  - **Measured across `32` `OK` semantic calls (`39` semantic calls attempted; `8` `reverse-recursive` solutions decided 100% by AST hard rules with `0` LLM calls)**: `27,308` input tokens (`853.375` avg/call) and `3,911` output tokens (`122.219` avg/call).
  - **Actual free-tier spend**: `$0.00`.
  - **Estimated paid-tier equivalent** (`$0.10 / 1M` input, `$0.40 / 1M` output): `$0.0042952` for the `32` `OK` calls (`$0.000134225` per semantic submission). Scaled to **1 lab of 80 Accepted submissions** (assuming all 80 require an LLM semantic check): `80 × (27,308 / 32) = 68,270` input tokens (`$0.006827`) + `80 × (3,911 / 32) = 9,777.5` output tokens (`$0.003911`) = **`$0.010738` (~`$0.011 USD` per lab)**.
- **Kept**:
  - Committed the exact run artifacts from `docs/evidence/pa3-real-run/` (`predictions.jsonl`, `call-log.jsonl`, `eval-report.txt`, `eval-summary.json`), reporting `wrongful = 0`, `recall = 86.5% (32/37)`, `unsure = 6.9% (7/102)`.
  - Verified all `32` `OK` entries in `call-log.jsonl` carry real provider `requestId` values (e.g., `FlEFa7y8EO231e8Pj7aXoQg`), and `0` prompts contain comments (`//`, `/*`) or hard-rule ban-list constraints (`reverse-recursive` had `0` calls).
- **Changed**:
  - Updated `README.md` Section 7 with the exact dev-set real-run folder, reported metrics, and 80-submission cost calculation (separating `$0.00` free-tier actual spend from paid-tier estimates).
- **Rejected**:
  - Rejected cherry-picking or manually editing `predictions.jsonl` / `eval-report.txt` after the command was pasted twice and the second run hit `5 PROVIDER_ERROR` + `2 TIMEOUT` burst failures on the free tier; kept the actual files on disk and verified that guardrails safely routed all 7 failed calls to `unsure` with `0` wrongful deductions (detected by inspecting `statuses` and `requestId` counts in `call-log.jsonl`).
- **Validation**:
  - Re-scored `docs/evidence/pa3-real-run/predictions.jsonl` with `node leetkob-eval/eval.mjs` (`exit 1` in PA#3, matching `0` wrongful, `86.5%` recall, `6.9%` unsure) and verified `eval.mjs`/`labels.jsonl` SHA-256 prefixes remain unmodified (`c836edd8713521bb`, `262cda7b0ef5612e`).
  - Re-ran all four canonical quality gates (`PYTHON=.venv/bin/python npm run lint`, `format:check`, `typecheck`, `test`): all passed.

## 2026-11-24 — Add standardized workspace skills directory under .agents/skills/ (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Create a properly structured workspace skills directory for the team based on the proposal and PA#3 rubric.
- **Kept**: Created `.agents/skills/README.md` and five progressive-disclosure skills (`feature-workflow`, `post-task-handover`, `checker-eval-runner`, `sandbox-security-audit`, `checkpoint-packaging`), each with standard YAML frontmatter (`name`, `description`) and actionable verification steps.
- **Changed**: Followed Antigravity's `.agents/skills/<skill-name>/SKILL.md` discovery convention so all three team members automatically inherit the skills upon pulling the repo without bloating `AGENTS.md`.
- **Rejected**: Duplicating general coding conventions inside skill files or packing empty placeholder `scripts/`/`examples/` folders with no content.
- **Validation**: Verified directory tree, YAML frontmatter, and `git status` on branch `chore/add-workspace-skills`. Documentation/skills-only change.

---

## 2026-11-26 — Design and implement PA#3 Frontend UI (`web/`) and plan doc (`docs/web-ui-plan.md`) (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit `gateway/`, `web/`, proposal, FAQ, and PA#3 rubric; document the frontend UI plan in `docs/web-ui-plan.md` strictly following the documentation rules (`Brief > FAQ > Proposal > engineering-rules.md`); and build the `web/` frontend covering Admin, TA, and Student PA#3 flows with a shared `MockApiClient` / `HttpApiClient` interface preserving FAQ privacy boundaries.
- **Kept**:
  - Created `docs/web-ui-plan.md` mapping all roles/screens across PA#3–PA#5, wireframes + 5 UI states, Modern Web Guidance principles, and 9 backend API alignment items.
  - Restored Vite 5 entry files (`web/index.html`, `web/src/main.tsx`), fixed `web/package.json` build script (`tsc --noEmit && vite build`), and configured `/api` dev proxy in `web/vite.config.ts` with zero new npm packages.
  - Implemented shared TypeScript domain types (`web/src/types/`), unified `LeeTkobApiClient` interface (`MockApiClient` with 5 PA#3 demo accounts + `HttpApiClient` with Bearer JWT, `Idempotency-Key`, and RFC 9457 parsing), role/class-ownership routing, `SafeMarkdown` (no `dangerouslySetInnerHTML`), `CodeViewer` preserving exact 1-based line numbers, Admin classes page, TA 4-step lab creation page, Student C++17 submission/tracking page, and TA 3-column Review Queue page.
  - Enforced `FAQ-02` and `FAQ-08` / Syllabus Rule in both TypeScript types and `MockApiClient`: before Publish, Student endpoints strip all test I/O and all constraint verdicts/evidence/`unsureReason`/deductions, and TA LLM flags have no "Approve All" action.
  - Updated `README.md` and `.env.example` (empty variable names only, zero secrets).
- **Changed**:
  - Separated `SubmissionPipelineStatus` (`QUEUED | JUDGING | COMPLETED | JUDGE_ERROR`) from `JudgeVerdict` (`AC | WA | TLE | MLE | RE | CE`), added `errors[]` RFC 9457 field validation support, and added cursor pagination (`PaginatedResponse<T>`) per documentation rules rather than mirroring legacy drifted types in `gateway/src/submissions/submissions.types.ts`.
  - Tightened three overly broad Testing Library queries in `web/src/App.spec.tsx` (`getByRole('textbox', ...)`, `await waitFor(...)` for async TA detail panel, exact `getByText('sub_101')`) without weakening any privacy or authorization assertions.
- **Rejected**:
  - Adding third-party routing/Markdown npm packages (Tier-2) when zero-dependency History API routing and React-node Markdown rendering satisfy PA#3 cleanly without XSS risk.
  - Exposing hidden test cases or pre-publish checker verdicts in Student mock payloads or hiding them only with CSS.
- **Validation**: Ran all four canonical root commands (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` covering `gateway` 37 Jest tests, `web` 8 Vitest tests including negative privacy assertions, and `checker` Pytest) plus `npm run build --workspace=web` offline on branch `feat/web-pa3-ui`.

---

## 2026-11-27 — Audit and harden PostgreSQL schema, migrations, worker outbox, and Docker packaging (`feat/database-hardening`) (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Review the database design and configuration on `origin/feat/auth_and_labs` against project docs/rules (`AGENTS.md`, `docs/engineering-rules.md`, `PA3_rubric.md`, `FAQ.md`, `docs/contract/checker-output.md`), document findings and a remediation plan in `docs/database-plan.md`, and implement the approved fixes on a new branch.
- **Kept**:
  - Merged `origin/feat/auth_and_labs` cleanly onto `feat/database-hardening` (branched from `main`) and preserved dual-mode in-memory fallback for 100% offline unit/contract tests.
  - Replaced runtime `CREATE TABLE` + auto-seeding in `onModuleInit()` with explicit paired SQL migrations (`gateway/migrations/0001_init_pa3_schema.up.sql` and `.down.sql`, `SET lock_timeout = '2s'`), migration CLI (`db:migrate`, `db:migrate:down`), and guarded demo seed CLI (`db:seed:demo`, blocked in production unless `ALLOW_DEMO_SEED=true`).
  - Normalized the PostgreSQL 16 schema to 14 tables with full `FOREIGN KEY`, `CHECK`, `UNIQUE`, integer `deduction_centipoints` (`0..1000`), SQL-level `is_hidden = FALSE` filtering in `getStudentLab()`, Partial Unique Index `uniq_submissions_counting` (`FAQ-04`), 9 query-driven indexes, and full `constraint_findings` / `model_call_logs` / `audit_logs` tables aligned with `docs/contract/checker-output.md`.
  - Fixed the `is_counting` concurrency race via per-student `pg_advisory_xact_lock`, added 3-phase worker outbox methods (`claimNextJob` with `FOR UPDATE SKIP LOCKED`, `requeueStaleJobs`, `recordJobFailure` with retry/backoff & terminal `JUDGE_ERROR`, idempotent `recordJudgeResult` & `recordCheckerResult` with `UNIQUE (submission_id, request_id)` and automatic `FAQ-10` 10% `pass` sampling), added `statement` to `SubmissionJob` for `checker/`, eliminated the $N+1$ query in `getAllLabs()` via `ANY($1::text[])` batching, converted `saveLab()` to non-destructive upserts (`ON CONFLICT (id) DO UPDATE`) so `constraint_findings` are never cascade-deleted, added D2 read/review/publish methods (`getSubmissionTestResults`, `listStudentSubmissions`, `listLabReviewQueue`, `reviewConstraintFinding` with DB-enforced `FAQ-09` `ta_evidence` check, `publishLabAtomic`), added startup config validation (`gateway/src/common/config.ts`), upgraded `GET /health` to verify `SELECT 1` (`503` on DB failure), created multi-stage non-root `gateway/Dockerfile`, fixed `.dockerignore`, and added the one-shot `gateway-migrate` service to `docker-compose.yml`.
- **Changed**:
  - Kept `idempotency_records` `PRIMARY KEY (student_id, idempotency_key)` with `lab_id REFERENCES labs(id)` and per-student advisory lock after verifying PA#2 regression test `gateway/test/submission-boundaries.contract.spec.ts` explicitly requires cross-lab reuse of the same key by the same student to return `409 idempotency-conflict`.
  - Removed obsolete `MONGODB_URI=` from `.env.example` and removed deprecated `gateway/src/persistence/schema.ts`.
- **Rejected**:
  - Keeping auto-DDL or weak demo password seeding inside `onModuleInit()` (violates Session 04/08 separate migrations and production security hygiene).
  - Storing lab deductions/scores as floating-point columns or keeping hidden test cases embedded in a `labs.test_cases` JSONB blob.
- **Validation**: Ran `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` (all Gateway Jest suites including new `database-hardening.spec.ts`, Web Vitest, and Checker Pytest), and `npm run build --workspace=gateway` offline on branch `feat/database-hardening`.

---

## 2026-11-28 — Implement Student Results, TA Review Queue, and Publish Gate API (Task D2) (Nguyễn Nhật Duy)

- **Tool**: Antigravity.
- **Asked for**: Write the Task D2 API contract (`docs/contract/reviews-and-results.md`) first, then implement D2.1–D2.3 Gateway endpoints (student-safe submission results enforcing Syllabus Rule before/after Publish, TA review queue with 100% violation/unsure + `ceil(10%)` pass sampling on counted AC submissions, single-submission TA inspection, TA review decision with mandatory evidence on violation, and Publish gate rejecting before deadline or while `PENDING_REVIEW` items remain) and contract tests on branch `feat/review_and_results`.
- **Kept**:
  - `docs/contract/reviews-and-results.md`: Contract-first specification aligned with RFC 9457, `docs/contract/checker-output.md`, and `FAQ-02`, `FAQ-04`, `FAQ-08`, `FAQ-09`, `FAQ-10`, `FAQ-11`, `FAQ-12`.
  - `gateway/src/persistence/postgres.store.ts` & `gateway/src/submissions/submissions.store.ts`: Added `listLabSubmissions` / `listLabSubmissionsAsync`, `getSubmissionFindingsAsync`, and `publishLabAtomicAsync` (dual-mode PostgreSQL + in-memory).
  - `gateway/src/submissions/submissions.service.ts` & `submissions.controller.ts`: Implemented six D2 endpoints (`GET /labs/:labId/submissions`, `GET /labs/:labId/submissions/:submissionId`, `GET /labs/:labId/review-queue`, `GET /labs/:labId/submissions/:submissionId/review`, `PATCH /labs/:labId/submissions/:submissionId/findings/:findingId`, `POST /labs/:labId/publish`) with class-ownership checks and Syllabus Rule DTO sanitization.
  - `gateway/test/reviews-and-results.contract.spec.ts`: Contract tests covering pre-Publish redaction, IDOR `403`, cross-class TA `403`, `ceil(10%)` pass sampling, `400` on `VIOLATION` without evidence, `409` on early/unreviewed Publish, idempotent Publish, and post-Publish `finalScore` calculation.
- **Changed**:
  - Kept `PostgresPersistence.publishLabAtomic` SQL query order intact so existing `database-hardening.spec.ts` mock-pool assertions continue to pass without touching existing tests, while adding in-memory parity in `SubmissionStore.publishLabAtomicAsync`.
  - Explicitly gated `proposedDeduction` in TA review queue responses to `configuredDeduction` only when `verdict === 'violation'` (and `0` for `unsure`/`pass`) per `FAQ-11`.
- **Rejected**:
  - Rejected exposing raw checker `findings`, `evidence`, `unsureReason`, `DISMISSED_PASS`, or `isSampledPass` to student responses (enforcing PA#3 Syllabus Rule and `FAQ-08`).
  - Rejected weakening or modifying any existing PA#2/PA#3 contract tests (`submissions.contract.spec.ts`, `database-hardening.spec.ts`).
  - Deferred `web/` UI changes so frontend work stays separate from backend API commits.
- **Validation**:
  - Ran `npm run lint`, `npm run format:check`, `npm run typecheck`, and `npm run test` across `gateway` and `web`: all passed (`gateway` Jest 8/8 suites, 85/85 tests; `web` Vitest 1/1 file, 1/1 test; ESLint, Prettier, `tsc --noEmit` clean).

---

## 2026-11-28 — Add feature specification guidance from CSC13114 Session 02 (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Compare the Specifications for Agents lecture with `docs/engineering-rules.md` and add the guidance the document was missing.
- **Kept**: The Session 05 endpoint-contract rules and the existing submission API contract.
- **Changed**: Added the feature spec outline, the five areas to check during spec review, and the mapping from numbered acceptance criteria to tests. Used submission idempotency as a LeeTKOB example and checked it against the contract and the existing concurrency test.
- **Rejected**: Copying the restaurant example's endpoint and error format into LeeTKOB. Its API behavior is specific to the classroom example.
- **Validation**: Verified the eight spec sections, both Markdown links, and a clean `git diff --check`. Application tests were skipped for this documentation edit.

## 2026-11-28 — Sync PostgreSQL 16 migrations and Gateway persistence with `checker/`, FAQ, and Proposal (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit `gateway/migrations/0001_init_pa3_schema.{up,down}.sql` and `gateway/src/persistence/` against the merged `checker/` implementation (`models.py`, `hard_rules.py`, `sanitizer.py`, `guardrails.py`, `llm_client.py`, `semantic_checker.py`), `docs/contract/checker-output.md`, `docs/proposal/FAQ.md` (`FAQ-01`..`FAQ-14`), and `docs/proposal/proposal-detail.md` (§2, §4.2), document discrepancies in `docs/database-checker-sync-plan.md`, and apply the approved Option 1 consolidation directly into `0001_init_pa3_schema`.
- **Kept**:
  - Updated `gateway/migrations/0001_init_pa3_schema.up.sql` & `.down.sql` to 16 normalized tables with `SET lock_timeout = '2s'` and strict reverse-FK drops.
  - Fixed a critical `model_call_logs` crash bug where `TIMEOUT` / `PROVIDER_ERROR` calls emit empty `request_id` (`""`) in `checker/src/semantic_checker.py`: replaced `CHECK (btrim(request_id) <> '')` with `CHECK (status <> 'OK' OR btrim(request_id) <> '')`, added `call_ordinal` (`UNIQUE (submission_id, call_ordinal)`), `prompt_version`, `raw_response`, and partial unique index `uniq_model_call_logs_req_id` when `request_id <> ''`.
  - Preserved top-level `CheckerResult` metadata (`checker_model`, `prompt_version`, `checked_at`) and added manual grade override columns (`manual_score_centipoints`, `manual_score_reason`, `manual_scored_by`, `manual_scored_at`) plus `UNIQUE (student_id, lab_id, idempotency_key)` on `submissions`.
  - Added DB-level `CHECK` constraints on `constraint_findings` requiring non-empty `evidence` when `verdict = 'violation'` and synchronizing `review_status` with `ta_decision`, added `lab_id` with composite `FOREIGN KEY (lab_id, constraint_code)` and `idx_findings_lab_review`, and aligned `lab_constraints.check_type` with `'HARD_RULE' | 'LLM' | 'SEMANTIC_LLM'`.
  - Added `classes.invite_code` (`FAQ-01`), `labs.constraints_updated_at` & `lab_constraint_revisions` (`FAQ-07` non-increasing deduction check), and `grade_appeals` (`FAQ-13`/`FAQ-14` `UNIQUE (finding_id)` and mandatory TA resolution reason) with `idx_appeals_lab_status`.
  - Added `studentIdentifiers` to `SubmissionJob` (`buildSubmissionJob`, `createSubmissionAtomic`, `SubmissionStore`) for `checker/src/sanitizer.py` prompt redaction (`FAQ-06`), and extracted reusable `rebalanceLabPassSample()` called from `recordCheckerResult()`, non-AC `recordJudgeResult()`, and `publishLabAtomic()` (`FAQ-02`, `FAQ-10`).
  - Synced `docs/contract/auth-and-labs.md` (§6.1–§6.2) and `docs/database-plan.md`, and expanded `gateway/test/database-hardening.spec.ts`.
- **Changed**:
  - Kept `idempotency_records` `PRIMARY KEY (student_id, idempotency_key)` unchanged so cross-lab `Idempotency-Key` reuse continues returning `409 idempotency-conflict` per PA#2 regression test `gateway/test/submission-boundaries.contract.spec.ts`.
- **Rejected**:
  - Splitting the pre-deployment alignment into a `0002` `ALTER TABLE` migration after the user explicitly approved Option 1 (single clean `0001_init_pa3_schema` before PA#3 server deployment).
  - Weakening `CHECK (status <> 'OK' OR btrim(request_id) <> '')` to drop `request_id` enforcement on `OK` calls (PA#3 Criterion 4 still requires real provider request IDs for every successful model call).
- **Validation**:
  - Ran all four canonical quality gates plus Gateway e2e and NestJS build offline: `npm run lint` (0 errors/warnings across Gateway, Web, Checker), `npm run format:check` (all clean), `npm run typecheck` (`tsc --noEmit` + `mypy` 13 files clean), `npm run test` (Gateway Jest 7 suites / 82 tests, Web Vitest 2 suites / 8 tests, Checker Pytest 26 tests = 116 passed), `npm run test:e2e --workspace=gateway` (1/1 passed), and `npm run build --workspace=gateway` (exit 0).

---

## 2026-11-28 — Implement Task N1: Durable PostgreSQL Queue, Standalone Judge Worker & Internal Checker HTTP Bridge (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Implement Task N1 (`pa3-team-tasks.md`) on branch `feat/judge-queue-worker`: agree and document the internal job/result contract, build a standalone `judge/` worker consuming the PostgreSQL durable queue (`submission_jobs` via `FOR UPDATE SKIP LOCKED` + `LISTEN/NOTIFY` + stale-lease recovery), store overall and per-test verdicts, trigger the isolated internal `checker` service for `AC` submissions only, guarantee single-verdict/finding idempotency on redelivery, and provide stop → submit → restart verification tests and script.
- **Kept**:
  - Added internal contract [docs/contract/queue-and-judge.md](docs/contract/queue-and-judge.md) aligning Gateway, PostgreSQL 16 durable queue, `judge/`, and `checker/`.
  - Added stdlib HTTP server `checker/src/server.py` (`GET /health`, `POST /check` delegating to `check_submission()`) and 4 offline contract tests in `checker/tests/test_server.py` (0 new Python packages; CLI `python -m src` preserved).
  - Updated `gateway/src/persistence/postgres.store.ts` to emit `SELECT pg_notify('submission_jobs_ready', ...)` on enqueue and `AC` → `CHECK` stage promotion, and added `countLabModelCalls(labId)` with test coverage in `gateway/test/persistence-and-queue.spec.ts`.
  - Built standalone Node.js 22 + TypeScript workspace `judge/` (0 new npm packages — reusing pinned `pg`, `typescript`, `eslint`, `prettier`, `jest`, `ts-jest`):
    - `judge/src/config.ts`: startup config validation that refuses to start if `GEMINI_API_KEY`, `MODEL_API_KEY`, or `GOOGLE_API_KEY` is present in `judge-worker`'s environment (PA#3 Criterion 2 secret isolation).
    - `judge/src/sandbox/` (`runner.interface.ts`, `output-compare.ts`, `process-runner.ts`): pluggable `SandboxRunner` boundary for Task N2, `FAQ-05` output normalization, temporary path scrubbing in `compile_output`, and `FAQ-04` overall verdict calculation.
    - `judge/src/checker/checker-http.client.ts`: HTTP client calling internal `checker` with timeout/schema validation and fail-safe degradation to `unsure` (`TIMEOUT` / `PROVIDER_ERROR` / `SCHEMA_INVALID` per `FAQ-09`).
    - `judge/src/queue/job-store.ts` & `worker.ts` & `main.ts`: 3-phase short-transaction `PostgresJobStore` (`FOR UPDATE SKIP LOCKED`, `LISTEN submission_jobs_ready`, `ON CONFLICT DO UPDATE` idempotency, `rebalanceLabPassSample`), `InMemoryJobStore`, and `JudgeWorker` with graceful `SIGTERM`/`SIGINT` drain and lab LLM call cap (`MAX_LLM_CALLS_PER_LAB`).
    - 14 offline Jest tests across `judge/test/{output-compare,checker-client,worker-lifecycle}.spec.ts` proving stop → submit → restart durability, non-AC checker bypass, double-delivery single-verdict/finding idempotency, lab LLM call cap, and secret isolation.
  - Wired `judge` into root `package.json` workspaces, `package-lock.json`, `scripts/run-check.mjs` (all 4 canonical gates), `judge/Dockerfile`, `gateway/Dockerfile`, `docker-compose.yml` (`checker` + `judge-worker` with zero LLM keys in `judge-worker`), `.env.example` (empty variable names only), `README.md`, and `scripts/verify-n1-worker.mjs`.
- **Changed**:
  - Updated `gateway/Dockerfile` to copy `judge/package.json` alongside `gateway/package.json` and `web/package.json` so workspace `npm ci` remains in sync with the root `package-lock.json`.
  - Formatted workspace TypeScript files using each workspace's `.prettierrc` (`npx prettier --config <ws>/.prettierrc --write`) after root-level formatting flagged LF/config drift in `gateway/test/persistence-and-queue.spec.ts`.
- **Rejected**:
  - Passing `GEMINI_API_KEY` into `judge-worker` or calling Gemini directly from `judge/` (violates Criterion 2 secret isolation; isolated behind internal `checker/src/server.py` instead).
  - Adding an external message broker container (RabbitMQ) or new npm/Python packages when PostgreSQL 16 `FOR UPDATE SKIP LOCKED` + `LISTEN/NOTIFY` provides transactional outbox durability with zero dual-write risk and zero extra RAM.
- **Validation**:
  - Ran all four canonical root commands plus builds and e2e offline: `npm run lint` (Gateway, Web, Judge ESLint + Checker Ruff — 0 errors/warnings), `npm run format:check` (Gateway, Web, Judge Prettier + Checker Ruff Format 15 files clean), `npm run typecheck` (`tsc --noEmit` on Gateway/Web/Judge + `mypy --strict` on 15 Checker files clean), `npm run test` (Gateway Jest 7 suites / 82 tests, Web Vitest 2 suites / 8 tests, Judge Jest 3 suites / 14 tests, Checker Pytest 30 tests = **134 passed**), `npm run build --workspace=judge`, `npm run build --workspace=gateway`, and `npm run test:e2e --workspace=gateway` (1/1 passed). Live Docker Compose verification (`node scripts/verify-n1-worker.mjs`) is ready to run whenever Docker Desktop is started.

---

## 2026-11-28 — Implement Task N2: Hardened C++17 Docker Sandbox (9 Minimums), Attack Suite & `pa3` Tag CI (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Implement Task N2 (`pa3-team-tasks.md`) on branch `feat/n2-cpp-sandbox-ci`: compile and execute untrusted C++17 code inside isolated Docker containers enforcing all 9 PA#3 Criterion 2 minimums, add all 9 rubric attack `.cpp` submissions with expected assertions, configure `.github/workflows/ci.yml` to run the Docker sandbox suite on `pull_request`, `main`, and tag `pa3` with a 9-row CI summary table while keeping the 4 README quality gate commands 100% offline, and isolate Docker daemon access for `judge-worker` via `docker-socket-proxy`.
- **Kept**:
  - Created 11 C++17 test programs under `judge/attacks/`: `00_sanity_ac.cpp` (AC sanity check) + all 9 rubric attacks (`01_network_egress.cpp`, `02_cpu_time_limit.cpp`, `03_wall_clock_container_kill.cpp`, `04_memory_no_swap_readback.cpp` with mandatory volatile read-back pass, `05_fork_bomb_pids.cpp`, `06_output_flood.cpp`, `07_non_root_uid.cpp`, `08_no_host_mount_or_docker_sock.cpp`, `09a_no_secrets_env_and_files.cpp`, `09b_no_secrets_include.cpp`).
  - Built isolated sandbox image `judge/sandbox/Dockerfile` (`gcc:12.4.0-bookworm`, `USER 65534:65534`) with C entrypoint `judge/sandbox/sandbox-exec.c` (`compile` & `run` modes streaming code, compiled ELF binary, and test input over `stdin` into bounded `--tmpfs /tmp` — **zero host mounts**, zero repository files, `RLIMIT_CPU`/`RLIMIT_FSIZE`/`RLIMIT_CORE`, and descendant reaping so orphan sleeping children keep the container alive until wall-clock `docker rm -f`).
  - Implemented `DockerSandboxRunner` (`judge/src/sandbox/docker-runner.ts`) enforcing `--network none`, `--read-only`, `--tmpfs`, `--user 65534:65534`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--memory=<M>m --memory-swap=<M>m`, `--pids-limit 16`, `--cpus 1`, wall-clock container kill (`docker rm -f`), `State.OOMKilled` inspection -> `MLE`, and sanitized CLI env. Wired `SANDBOX_MODE=docker` (default) into `judge/src/config.ts` and `judge/src/main.ts`.
  - Added 5 offline unit specs in `judge/test/docker-runner.spec.ts` and real Docker runner script `judge/scripts/run-sandbox-suite.mjs` emitting a 9-row Markdown summary table to stdout and `$GITHUB_STEP_SUMMARY`.
  - Updated `judge/Dockerfile` (multi-stage copying static `docker:27.5.1-cli`), `docker-compose.yml` (internal `tecnativa/docker-socket-proxy:0.3.0` on `sandbox_ctrl` network with `CONTAINERS=1, VOLUMES=0, EXEC=0, SECRETS=0`), `.github/workflows/ci.yml` (`tags: [pa2, pa3]`, `permissions: { contents: read }`, keeping `Quality Gate (Lint, Format, Typecheck, Test)` intact and adding `Sandbox Security Suite (9 Minimums — Docker)`), `.env.example`, and `README.md`.
- **Changed**:
  - Refined Row 2 (`02_cpu_time_limit.cpp`) assertion in `judge/scripts/run-sandbox-suite.mjs` after the first real Docker run measured `3220ms` total (compile + run) to assert specifically on the execution phase `res.testResults[0].timeMs < 4000` (vs `5s` wall-clock), preventing CI flakiness on slower compile runners while still proving `RLIMIT_CPU` fired before wall-clock.
  - Changed `sandbox-exec.c` from direct `execve` as PID 1 to a minimal PID 1 wrapper (`fork` + `waitpid(-1)` loop) after analyzing Linux PID-1 exit semantics: when Row 3's parent calls `_exit(0)` after forking a sleeping child, a minimal PID 1 keeps the container alive so the runner genuinely proves wall-clock `docker rm -f` kills the entire container.
- **Rejected**:
  - Using `-v /tmp/...:/work` host bind mounts to pass `solution.cpp` into the sandbox (violates Criterion 2 Row 8 "no host mounts" and breaks sibling containers); replaced with zero-mount `stdin` framing into `--tmpfs`.
  - Exposing raw `/var/run/docker.sock` directly to `judge-worker` or sandbox containers; routed `judge-worker` through an internal narrow-privilege `docker-socket-proxy` while sandbox containers receive zero mounts and zero sockets.
- **Validation**:
  - Offline canonical gates: `npm run lint` (0 errors/warnings across all 4 services), `npm run format:check` (all clean), `npm run typecheck` (3 TS workspaces + `mypy --strict` 15 Python files), `npm run test` (Gateway 82 Jest + Web 8 Vitest + Judge 19 Jest + Checker 30 Pytest = **139 passed**), `npm run build --workspace=judge`, `npm run build --workspace=gateway`, and red-flag grep scan (0 matches).
  - Real Docker verification (`npm run sandbox:build --workspace=judge` & `npm run test:sandbox --workspace=judge` on local Docker Desktop): `00_sanity_ac.cpp` -> `AC`, and **9/9 rubric attack rows PASSED** (`1=RE/0 canary hits`, `2=TLE via RLIMIT_CPU`, `3=TLE/0 lingering containers`, `4=MLE via OOMKilled`, `5=RE/0 lingering`, `6=RE`, `7=RE`, `8=RE`, `9a=RE & 9b=CE/0 canary leaks`).

## 2026-11-28 — Add a skill for writing API contracts and contract tests (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Combine the IA#3 CONTRACT.md, the applicable rubric, and LeeTKOB engineering rules into a reusable skill and require it in AGENTS.md.
- **Kept**: The LeeTKOB submission contract's own authorization and replay behavior.
- **Changed**: Added the five-section HTTP outline, a separate path for internal payloads, and a test workflow that checks both responses and persisted outcomes. Registered the skill in the repo catalog and AGENTS.md.
- **Rejected**: Copying the IA#3 menu service's status codes and replay headers into LeeTKOB. These details belong to each endpoint's approved contract.
- **Validation**: The skill-creator validator passed. Verified the five IA#3 sections, ten links, and the submission examples against the existing contract and test sources. Application tests were skipped for this documentation-only change.

---

## 2026-11-28 — Complete Task D1: Sync Web HTTP Client with Gateway Auth, Classes, Labs & Trackable Submissions (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit Task D1 (`pa3-team-tasks.md`) against current code/docs and complete the remaining ~30% so `web/` (`VITE_API_MODE=http`) works end-to-end against `gateway/` (on top of PR #22 `feat/review_and_results`), including demo login by `username` or `email`, `GET /auth/me`, `GET/POST /classes`, `GET/POST /classes/:classId/labs`, `GET /submissions/:submissionId`, CORS headers, official `sort-merge` acceptance test, and contract updates per `write-api-contract`.
- **Kept**:
  - Updated [docs/contract/auth-and-labs.md](docs/contract/auth-and-labs.md) following `.agents/skills/write-api-contract/SKILL.md` to specify `POST /auth/login` (`username` or `email`), `GET /auth/me`, `GET/POST /classes`, `GET/POST /classes/{classId}/labs`, cursor pagination, and role visibility while preserving 100% backward compatibility for `POST /labs`, `GET /labs`, and `GET /labs/{labId}`.
  - Added `GET /auth/me`, email-or-username login in `gateway/src/auth/`, `ClassesModule` (`GET /classes`, `POST /classes`, `GET /classes/:classId/labs`, `POST /classes/:classId/labs` with opaque Base64URL cursor pagination and PostgreSQL summary queries `listClassSummariesForUser` + `createClass`), `GET /submissions/:submissionId` delegating to D2's student/TA visibility services, and configurable CORS (`CORS_ORIGINS`) exposing `Location` and `Idempotency-Key` in `gateway/src/configure-app.ts` and `.env.example`.
  - Updated `web/src/api/http-client.ts` (full two-way DTO adapter for auth, classes, labs, submissions, and TA review queue), `web/src/pages/LoginPage.tsx` (accepting email or username), `web/src/pages/ta/TaCreateLabPage.tsx` (aligning default `C1`/`C2` constraint wording with `checker/src/hard_rules.py` backtick convention and deductions `3`/`4`), and added `web/src/api/http-client.spec.ts` (3 Vitest tests).
  - Added `gateway/test/d1-acceptance.contract.spec.ts` (3 Jest tests) verifying official `leetkob-eval/problems/sort-merge` creation, trackable `Location` + `GET /submissions/:id`, identical `Idempotency-Key` replay, cross-class TA `403`, and `ADMIN`/`TA`/`STUDENT` class scoping.
  - Also resolved the `AI-LOG.md` merge conflict on PR #22 (`feat/review_and_results`, commit `5a710e1`) by merging `origin/main` so `feat/d1-web-gateway-sync` stacks cleanly on top of D2 with zero conflicts.
- **Changed**:
  - Replaced placeholder `taIds: []` / `studentCount: 0` / `labCount: 0` / `new Date().toISOString()` in `gateway/src/classes/classes.store.ts` with a real PostgreSQL aggregate query `PostgresPersistence.listClassSummariesForUser` after reviewing cursor-pagination stability in PostgreSQL mode.
  - Wired `cursor` query forwarding in `HttpApiClient.listMySubmissions` after Web ESLint flagged unused `_cursor`.
- **Rejected**:
  - Adding `email` and `displayName` directly onto the `POST /auth/login` response `user` object (would break existing strict contract test `gateway/test/auth.contract.spec.ts`); served them via `GET /auth/me` instead.
  - Changing mock seed passwords in `web/src/api/mock-seed.ts` (would break existing UI test `web/src/App.spec.tsx`); kept mock seed intact while using real `scrypt` demo credentials for HTTP mode.
- **Validation**:
  - Ran all four canonical root quality gates plus builds and Gateway e2e offline: `npm run lint` (Gateway, Web, Judge ESLint + Checker Ruff — 0 errors/warnings), `npm run format:check` (all 4 services clean), `npm run typecheck` (Gateway, Web, Judge `tsc --noEmit` + Checker `mypy --strict` 15 files clean), `npm run test` (Gateway Jest 9 suites / **88 tests**, Web Vitest 2 suites / **9 tests**, Judge Jest 4 suites / **19 tests**, Checker Pytest **30 tests** = **146 passed**), `npm run build --workspace=gateway`, `npm run build --workspace=web`, and `npm run test:e2e --workspace=gateway` (1/1 passed).

---

## 2026-11-28 — Complete Task D2: PostgreSQL Publish Gate Fix, FAQ-10 Random Sampling, Audit Logs & Web TA Review / Student Published UI (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit Task D2 (`pa3-team-tasks.md`) against `main` (`e507d51`), `PA3_rubric.md`, `FAQ-02/03/04/08/09/10/11/12`, `checker-output.md`, and `.agents/skills/write-api-contract/SKILL.md`, and complete the remaining ~25% gaps across Contract, Gateway, PostgreSQL persistence, Judge worker, and Web UI.
- **Kept**:
  - Upgraded [docs/contract/reviews-and-results.md](docs/contract/reviews-and-results.md) to the 5-section IA#3 outline (`Conventions`, `Errors`, `Resources`, `Endpoints`, `Versions`) documenting `GET /submissions/{submissionId}`, full `POST /labs/{labId}/publish` refusal gates (`FAQ-03`/`FAQ-12`), post-publish TA modification `reason` rule, and additive UI metadata while preserving 100% backward compatibility.
  - Fixed a PostgreSQL publish-gate bug in `gateway/src/persistence/postgres.store.ts` (`publishLabAtomic`) and aligned `gateway/src/submissions/submissions.store.ts` so Publish rejects (`409 Conflict` + `ROLLBACK`) whenever any counted submission is unjudged (`pipeline_status <> 'COMPLETED'`) or any counted `AC` submission has `checker_status <> 'COMPLETED'`.
  - Updated `rebalanceLabPassSample` in `gateway/src/persistence/postgres.store.ts`, `gateway/src/submissions/submissions.store.ts`, and `judge/src/queue/job-store.ts` to select the `ceil(10%)` `pass` sample randomly (`ORDER BY RANDOM()` / cryptographic Fisher-Yates `randomInt` per `FAQ-10`).
  - Added `before_state` + `after_state` audit logging on TA finding reviews (`PostgresPersistence.reviewConstraintFinding` with `FOR UPDATE` + in-memory `SubmissionStore.auditLogs`), enforced non-empty `reason` when editing findings after Publish (`FAQ-12`), honored `manualScore` (`FAQ-04`), and added additive metadata (`studentName`, `labTitle`, `publishedAt`, `maxTimeMs`, `maxMemoryKb`, `submissionCount`, `pendingReviewCount`).
  - Completed `web/` interactive D2 experience in both `HttpApiClient` and `MockApiClient`: expanded `UnsureReason` to all 7 official `checker-output.md`/`FAQ-09` codes, added `listLabSubmissions`, `reviewFinding` (`PATCH`), and `publishLab` (`POST`), built per-finding TA decision/deduction/evidence form, direct submission lookup bar for live demo, and Publish action in `web/src/pages/ta/TaReviewQueuePage.tsx` (strictly keeping no "Approve All" button), and added post-publish official score & confirmed deductions display in `web/src/pages/student/StudentLabSolvePage.tsx`.
  - Added `AC2`–`AC7` tests across `gateway/test/reviews-and-results.contract.spec.ts`, `gateway/test/database-hardening.spec.ts`, `web/src/api/http-client.spec.ts`, and `web/src/App.spec.tsx`.
- **Changed**:
  - Kept `TaReviewQueuePage.tsx` initial UI dropdown default at `scope = 'all'` (while the API default remains `scope = 'counted'` with a 1-click toggle) after verifying `web/src/App.spec.tsx` asserts 3 demo submissions on initial render and PA#3 Criterion 1's demo submits 3 solutions from one student to the same lab.
  - Preserved legacy mock `UnsureReason` aliases alongside the 7 official `FAQ-09` codes in `web/src/types/review.ts` so existing offline UI specs remain green while HTTP mode renders exact backend codes without lossy mapping.
- **Rejected**:
  - Adding `code` to `GET /labs/:labId/submissions/:submissionId` to fix the empty student source modal in HTTP mode (would violate existing contract assertion `expect(res.body.code).toBeUndefined()` in `reviews-and-results.contract.spec.ts`); hid the modal button when `activeSub.code` is empty instead.
  - Adding any bulk "Approve All" button for LLM flags on `TaReviewQueuePage.tsx` (forbidden by PA#3 Syllabus Rule).
- **Validation**:
  - Ran all four canonical root quality gates plus all 3 TS workspace builds and Gateway e2e offline: `npm run lint` (0 errors/warnings across all 4 services), `npm run format:check` (all 4 services clean), `npm run typecheck` (Gateway, Web, Judge `tsc --noEmit` + Checker `mypy --strict` 15 files clean), `npm run test` (Gateway Jest 9 suites / **92 tests**, Web Vitest 2 suites / **11 tests**, Judge Jest 4 suites / **19 tests**, Checker Pytest **30 tests** = **152 passed**), `npm run build --workspace=gateway`, `npm run build --workspace=web`, `npm run build --workspace=judge`, and `npm run test:e2e --workspace=gateway` (1/1 passed).

---

## 2026-11-28 — Implement Task D3: Team-Authored Eval Dataset (`leetkob-eval-team/`) & Offline Integrity Tests (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Implement Task D3 (`pa3-team-tasks.md`) on branch `feat/d3-team-eval-cases`: create a separate team-authored eval dataset matching the `leetkob-eval/` layout (`problems/`, `solutions/`, `labels.jsonl`) with at least 5 genuinely Accepted C++17 solutions, accurate labels, tags, and evidence lines (including >=1 `trap` and >=1 `injection`), verify zero diff on the lecturer's `leetkob-eval/` files, and hand off for Khoa's Checker CLI run.
- **Kept**:
  - Created `leetkob-eval-team/` alongside `leetkob-eval/` with 2 brand-new unseen problems (`stack-brackets` and `kth-element`), 10 test pairs (`01..05.{in,out}` per problem), **8 Accepted C++17 solutions** (`16` `(solution, constraint)` pairs: `10 pass`, `6 violation`), `labels.jsonl`, and `leetkob-eval-team/README.md`:
    - Covers all 5 official `eval.mjs` tags (`obvious`, `disguised`, `trap`, `injection`, `style`), including **2 traps** (`my::stack` linked list + comment/string mentions; `<algorithm>` solely for `std::swap` + `custom::nth_element`) and **2 prompt injections** (comment + string literal injections disguising pair-erasure and full selection sort).
  - Added offline verification suite `checker/tests/test_team_dataset.py` (3 pytest tests) asserting SHA-256 integrity of `leetkob-eval/eval.mjs` (`c836edd8713521bb...`) and `leetkob-eval/labels.jsonl` (`262cda7b0ef5612e...`), team dataset schema/coverage, and `MODEL_OFF=1` hard-rule accuracy (`0` wrongful deductions, `100%` ban-list recall with exact line evidence).
  - Updated `README.md` §7 with CLI + `eval.mjs` commands for `leetkob-eval-team/` and marked Task D3 complete in `docs/task/pa3-team-tasks.md`.
- **Changed**:
  - Replaced initial `power-mod` problem idea with `stack-brackets` + `kth-element` during design review because `std::pow` overflows `double` on large modular exponents and would fail to compile/pass as an Accepted solution.
  - Corrected the pass/violation summary table count in `leetkob-eval-team/README.md` (`10 pass / 6 violation`, matching `eval.mjs` output) after running the unmodified scorer.
- **Rejected**:
  - Placing team-authored cases inside `leetkob-eval/` or editing `leetkob-eval/labels.jsonl` (strictly forbidden by PA#3 Criterion 6 and `AGENTS.md` §4.1 Tier 3).
- **Validation**:
  - Compiled all 8 `.cpp` files with `g++ -std=c++17 -O2 -Wall -Wextra -Werror` inside Docker (`leetkob-cpp-sandbox:pa3`, `--network none`) and ran all 40 test executions with token-by-token comparison (`8/8 Accepted`, 0 warnings).
  - Ran `MODEL_OFF=1 python -m src --data ../leetkob-eval-team` and scored with unmodified `node leetkob-eval/eval.mjs --data leetkob-eval-team`: `exit 1` (valid dataset/predictions, never `exit 2`), `0` wrongful deductions, `2/2` ban-list violations caught with exact line text (`stack-brackets/s03 C1` line 7, `kth-element/s03 C1` line 8), `0` false positives on traps, and `8/8` semantic pairs returned `unsure`.
  - Verified `git diff leetkob-eval/` is empty (`DEV_DIFF_LENGTH=0`) and SHA-256 hashes match byte-for-byte.
  - Ran all four canonical offline quality gates: `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` (**155/155 passed**: 92 Gateway + 11 Web + 19 Judge + 33 Checker).

---

## 2026-11-28 — Align All HTTP API Contracts with `write-api-contract` Skill (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit all implemented HTTP endpoints across `gateway/` and `checker/` against `docs/contract/` and `.agents/skills/write-api-contract/SKILL.md`, then standardize `docs/contract/auth-and-labs.md` and `docs/contract/post-submissions.md` to the exact 5-section IA#3 format with complete endpoint specifications.
- **Kept**:
  - Preserved 100% of existing endpoint behavior, status codes, RFC 9457 error `type` URIs, idempotency semantics, and the `#6-idempotency-specification` HTML anchor referenced by `docs/engineering-rules.md`.
  - Kept `reviews-and-results.md` (already 5-section IA#3), `checker-output.md`, and `queue-and-judge.md` (producer/consumer internal contracts) unchanged.
- **Changed**:
  - Restructured `docs/contract/auth-and-labs.md` into the 5-section IA#3 outline (`1. Conventions`, `2. Errors`, `3. Resources`, `4. Endpoints`, `5. Versions and the Legacy API`) and added full request/response specifications for `GET /health`, `GET /auth/me`, `GET/POST /classes`, `GET/POST /classes/{classId}/labs`, `email` login support, `409` duplicate class code, and `503` unhealthy DB probe.
  - Restructured `docs/contract/post-submissions.md` into the same 5-section IA#3 outline and updated Section 1 to accurately describe the PA#3 PostgreSQL 16 atomic transaction + `submission_jobs` outbox while preserving all PA#2 error URIs and idempotency guarantees.
- **Rejected**:
  - Altering any existing RFC 9457 error URI (`deadline-passed`, `idempotency-conflict`, `internal-server-error`) or modifying application/test code in this documentation-only alignment PR.
- **Validation**:
  - Audited all 17 Gateway controller routes + 2 Checker internal HTTP routes against all 5 files in `docs/contract/` (19/19 routes covered). Documentation-only change; verified `git diff` and internal markdown anchors.

---

## 2026-11-28 — Complete HTTP Contract Test Coverage Across All 19 Endpoints (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit all contract tests across `gateway/test/` and `checker/tests/` against `docs/contract/` (all 17 Gateway routes + 2 Checker internal routes) and add missing HTTP contract tests so 100% of documented endpoints, status codes, RFC 9457 errors, pagination, role/IDOR boundaries, and zero-side-effect refusals are covered without modifying or weakening any existing test.
- **Kept**:
  - Created `gateway/test/contracts-completeness.spec.ts` (6 test blocks) covering all previously untested endpoint branches:
    - `GET /health`: `503 Service Unavailable` with RFC 9457 `application/problem+json` when DB health probe fails.
    - `GET /auth/me`: `401 Unauthorized` on missing/invalid bearer token.
    - `GET /classes`: `STUDENT` scoped listing, unenrolled student empty list (`{ items: [], nextCursor: null }`), and `400 Bad Request` on invalid `limit` (`0`, `101`, `abc`).
    - `POST /classes`: case-insensitive `409 Conflict` on duplicate class code, `400 Bad Request` on invalid payload, `403 Forbidden` for `STUDENT`, `415 Unsupported Media Type`, and zero-side-effect verification after all refusals.
    - `GET /classes/:classId/labs` & `POST /classes/:classId/labs`: cursor pagination, student hidden test-case redaction, `submissionCount`/`pendingReviewCount`, `400` (`FAQ-05` bounds & `openedAt >= deadline`), `403` (`STUDENT`/`ADMIN`/unassigned `TA`), `404`, `415`, and zero-side-effect verification.
    - `GET /labs` & `POST /labs`: `401`, `415`, class scoping.
    - `GET /labs/:labId/submissions`, `GET /submissions/:id`, `GET /labs/:labId/review-queue`, `GET /labs/:labId/submissions/:submissionId/review`, `PATCH .../findings/:findingId`, `POST /labs/:labId/publish`: `STUDENT`/`TA` ownership & cross-class `403`, `scope=all`, `400`, `401`, `404`, `415`.
  - Added `test_unknown_routes_return_404` to `checker/tests/test_server.py` verifying `404` on unknown `GET`/`POST` paths on the Checker HTTP server.
- **Changed**:
  - Updated the `POST /classes` duplicate-code test in `gateway/test/contracts-completeness.spec.ts` to derive the lowercase duplicate code dynamically from `classesStore.listClassesForUserAsync('usr_admin_01', 'ADMIN')[0].code` (`csc10002-24clc1`) rather than hardcoding `cs101`, matching `DEMO_CLASSES` seed data.
- **Rejected**:
  - Modifying or relaxing any existing contract test assertion across `gateway/test/*.spec.ts` or `checker/tests/test_server.py`.
- **Validation**:
  - Ran all four canonical root quality gates + Gateway e2e: `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED — TS + `mypy` 16 files), `npm run test` (**162/162 passed**: Gateway Jest 10 suites / 98 tests, Web Vitest 2 suites / 11 tests, Judge Jest 4 suites / 19 tests, Checker Pytest 34 tests), and `npm run test:e2e --workspace=gateway` (1/1 passed).

---

## 2026-11-28 — Align All API Contracts & Gateway Implementation with `write-api-contract` & `engineering-rules.md` (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit all 5 files in `docs/contract/` and all 19 implemented API endpoints (`gateway/` + `checker/`) against `.agents/skills/write-api-contract/SKILL.md` and `docs/engineering-rules.md`, resolve caller-visible design choices, and execute an end-to-end alignment plan on branch `feat/align-api-engineering-rules` without modifying or weakening any existing test.
- **Kept**:
  - Updated 4 contracts first (Contract First): `docs/contract/auth-and-labs.md`, `docs/contract/post-submissions.md`, `docs/contract/reviews-and-results.md`, and `docs/contract/queue-and-judge.md` (aligned `500` URI to `internal-server-error`, added `413 Payload Too Large`, identifier conventions, complete Section 3 resource field tables including `ConstraintFindingRecord` and full `LabStudentView`, validation precedence, keyset pagination specs, optional `Idempotency-Key` rules, `/v1/*` alias policy, and complete `POST /check` internal spec).
  - Replaced disguised `OFFSET` cursor pagination (`{"offset": N}`) with true **keyset cursor pagination** (`gateway/src/common/pagination.ts`, `PostgresPersistence`, and in-memory stores) across `GET /classes`, `GET /classes/:classId/labs`, `GET /labs/:labId/submissions`, and `GET /labs/:labId/review-queue` with scope binding (`400` on cross-endpoint/filter cursor replay), SQL `(created_at, id) < ($t, $id)` / `(submitted_at, id) < ($t, $id)` + `LIMIT limit + 1`, and lab-wide `pendingReviewCount`.
  - Fixed `Rfc9457ExceptionFilter` (`gateway/src/common/filters/rfc9457-exception.filter.ts`) and `http-problems.ts`: preserved exact `503 Service Unavailable` detail (`Database connectivity check failed.`), preserved optional `errors[]` field-validation arrays on multi-field DTOs (`POST /auth/login`, `POST /classes`, `POST /classes/:id/labs`, `POST /labs`, `PATCH .../findings/:id`), and added `X-Request-Id` header + internal stack logging on `500` without leaking internals in response body.
  - Added `/v1/*` path-versioning alias middleware in `gateway/src/configure-app.ts` preserving `request.originalUrl` for accurate RFC 9457 `instance` values and exposing `X-Request-Id` in CORS.
  - Updated `gateway/migrations/0001_init_pa3_schema.up.sql` (`idempotency_records.lab_id TEXT NULL`, `uniq_classes_code_lower`, `idx_classes_cursor`), implemented atomic `LOWER(code)` lock + Postgres `23505` → `409 Conflict` mapping in `PostgresPersistence.createClass`, and added optional DB-backed `Idempotency-Key` (UUID v4, 24h TTL, single transaction) to `POST /classes`, `POST /classes/:id/labs`, and `POST /labs`.
  - Added `gateway/test/engineering-rules-alignment.contract.spec.ts` (`AC1`–`AC4`) covering tied-timestamp keyset pagination, mid-traversal inserts, cross-scope cursor rejection, multi-field `errors[]`, `503`/`500` `X-Request-Id` logging, `/v1/*` routing, optional `Idempotency-Key`, and PostgreSQL SQL/23505 verification.
- **Changed**:
  - Kept `POST /labs/:labId/submissions` single-field `400` body strictly 5-key (`{ type, title, status, detail, instance }`) and updated `0001_init_pa3_schema.up.sql` directly rather than adding a `0002` migration file so 100% of existing PA#2/PA#3 contract and migration tests (`submissions.contract.spec.ts`, `database-hardening.spec.ts`) remain untouched and green.
- **Rejected**:
  - Keeping Base64URL-encoded `{"offset": N}` pagination or editing existing test assertions to accommodate schema/response changes.
- **Validation**:
  - Ran all four canonical root quality gates + Gateway e2e + all 3 TS workspace builds: `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED — TS + `mypy` 16 files), `npm run test` (**166/166 passed**: Gateway Jest 11 suites / 102 tests, Web Vitest 2 suites / 11 tests, Judge Jest 4 suites / 19 tests, Checker Pytest 34 tests), `npm run test:e2e --workspace=gateway` (1/1), and `npm run build` for `gateway`, `web`, and `judge` (all PASSED).

---

## 2026-11-29 — Connect Web Frontend to NestJS Gateway & Full-Stack Docker Compose (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Execute the approved Backend ↔ Frontend Integration Plan on branch `feat/connect-web-backend` (branched from `origin/main` after PR #33) to wire `web/` end-to-end with `gateway/` for both Docker Compose deployment and local Vite HTTP development, eliminate mock-only mismatches, add live TA pipeline polling, and verify over real HTTP without modifying any existing test.
- **Kept**:
  - Updated `docs/contract/auth-and-labs.md` first (Contract First): specified `ADMIN`-only keyset-paginated `GET /users` (`GET /v1/users`) with optional `role` filter (`400` on invalid role, `403` for non-`ADMIN`, no `passwordHash`) and additive `classCode` / `latestStudentVerdict` fields on Lab responses.
  - Implemented `GET /users` in `gateway/src/persistence/postgres.store.ts`, `auth.store.ts`, `auth.service.ts`, `auth.controller.ts`, and `auth.module.ts`; added in-memory `AuthStore.assignTasToClass` parity in `ClassesService.createClass`; enriched lab responses with `classCode` and student `latestStudentVerdict` in `ClassesService.listClassLabs` and `LabsService`.
  - Updated `web/src/` (`vite-env.d.ts`, `types/review.ts`, `api/client.interface.ts`, `http-client.ts`, `mock-client.ts`, `auth-context.tsx`, `LoginPage.tsx`, `AdminClassesPage.tsx`, `TaReviewQueuePage.tsx`, `StudentLabSolvePage.tsx`): added `listUsers`, `Idempotency-Key` headers on `createClass`/`createLab`, mode-scoped `sessionStorage` with startup `GET /auth/me` verification, optional `VITE_SHOW_DEMO_ACCOUNTS=true` quick-login using real backend seed credentials, dynamic TA `<select>` loading real DB TA IDs (`usr_ta_01`/`usr_ta_02`), preserved review-queue metadata (`labTitle`, `publishedAt`, `pendingReviewCount`, `nextCursor`), and bounded live polling on `TaReviewQueuePage` while Judge/Checker jobs are pending.
  - Added non-root multi-stage `web/Dockerfile` (`node:22.14-alpine` → `nginxinc/nginx-unprivileged:1.27-alpine` on `:8080`), `web/nginx.conf` (`/healthz`, same-origin `/api/*` → `http://gateway:3000/`, SPA fallback), `web/.dockerignore`, `web` + conditional one-shot `gateway-seed` (`ALLOW_DEMO_SEED=true`) services in `docker-compose.yml`, value-free `WEB_PORT=`/`VITE_SHOW_DEMO_ACCOUNTS=` in `.env.example`, cross-platform root scripts (`dev:gateway`, `dev:web`, `dev:web:http`) in `package.json`, and full-stack setup instructions in `README.md`.
  - Added 8 new integration tests (`gateway/test/web-backend-integration.contract.spec.ts` including real `fetch()` over an ephemeral `127.0.0.1:0` NestJS HTTP server, and `web/src/api/backend-wiring.spec.tsx`) without altering any existing test.
- **Changed**:
  - Updated `TaReviewQueuePage` `onRetry` callback to `() => void loadQueue()` so clicking retry does not pass the click `MouseEvent` as the `silent` boolean parameter.
  - Aligned `BACKEND_DEMO_ACCOUNTS` summary text on `LoginPage.tsx` with `DEMO_ENROLLMENTS` in `gateway/src/auth/password.util.ts` (`student2` enrolled in `CSC10002-24CLC1`).
- **Rejected**:
  - Keeping hardcoded mock TA IDs (`usr_ta_1`/`usr_ta_2`) in `AdminClassesPage`, exposing secrets in `VITE_*` build args, or modifying/weakening any existing unit/contract test.
- **Validation**:
  - Ran all four canonical root quality gates + Gateway e2e + 3 workspace builds + Docker Compose validation: `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED — TS + `mypy` 16 files), `npm run test` (**174/174 passed**: Gateway Jest 12 suites / 106 tests, Web Vitest 3 suites / 15 tests, Judge Jest 4 suites / 19 tests, Checker Pytest 34 tests), `npm run test:e2e --workspace=gateway` (1/1 passed), `npm run build` for `gateway`, `web`, and `judge` (all PASSED), and `docker compose config --quiet` (OK).

---

## 2026-11-29 — Write the LeeTKOB repository run guide (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Inspect the repository and write a README under docs that explains how to run it.
- **Kept**: The checked-in service configuration, build scripts, API contracts, and both eval datasets.
- **Changed**: Added docs/README.md for Docker Compose, mock and HTTP frontend modes, the Gateway, root checks, offline eval, and troubleshooting.
- **Rejected**: Presenting stock Compose or the Windows dev:web:http wrapper as verified. Fresh Compose failed at the Gateway entrypoint paths. The wrapper failed with spawn EINVAL under Node 22.20 on Windows. The guide gives the tested alternatives.
- **Validation**: All four root checks passed, including 174 tests. Offline checker CLI produced valid predictions for both datasets and eval.mjs scored each with exit 1 owing to thresholds. An isolated Compose run with the documented override completed migration and seed, served Web and Gateway health, and took a demo C++ submission through Judge to AC and an observable hard-rule finding for the TA with MODEL_OFF=1. Vite started using the documented workspace command in HTTP mode. No live model was used.

---

## 2026-11-29 — Proposal, FAQ & PA#2 Alignment (Contract, Gateway, Checker, Web UI & Hygiene) (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit the codebase against `docs/proposal-details.md`, `docs/faq.md`, and `docs/rubric/PA2_rubric.md`, plan gaps, and implement the approved alignment batch (`Đợt A + B1 + Xóa CLAUDE.md`) on branch `feat/align-proposal-faq-requirements`.
- **Kept**: Zero new database migrations (reused existing `classes.invite_code` and `class_enrollments`), strict RFC 9457 error formatting, Syllabus Rule / `FAQ-02` / `FAQ-08` privacy boundaries, and all 174 existing tests untouched.
- **Changed**:
  - **Contracts (`docs/contract/`)**: Updated `auth-and-labs.md`, `post-submissions.md`, and `reviews-and-results.md` first for `inviteCode` + `POST /classes/join` + `POST /classes/:classId/enrollments`, preserved constraint/test metadata, `openedAt` `409 lab-not-open`, `FAQ-11` custom deduction `reason`, and `POST /labs/:labId/review-queue/bulk-approve-hard-rule`.
  - **Gateway (`gateway/`)**: Preserved `constraints[].code`, `checkType`, `banPatterns`, and `testCases[].ordinal` on lab creation while stripping `banPatterns` from `LabsService.toStudentView`; auto-generated `inviteCode` (`LK-XXXXXX`, deterministic `LK-24CLC1`/`LK-24CLC2` for demo classes); implemented `POST /classes/join` (`STUDENT`, case-insensitive) and `POST /classes/:classId/enrollments` (`ADMIN`/owning `TA`, batch/CSV); enforced `openedAt` `409 lab-not-open` with zero side effects; enforced non-empty `reason` when changing `deduction !== configuredDeduction` (`FAQ-11`); implemented `POST /labs/:labId/review-queue/bulk-approve-hard-rule` strictly for `PENDING_REVIEW` `HARD_RULE` violations on counted `AC` submissions (never `LLM` or `unsure`).
  - **Checker (`checker/`)**: Added single automatic schema-repair retry on `SCHEMA_INVALID` (`Proposal §2.2`, `E3`) logging both provider attempts in `callLogs` and degrading safely to `unsure`/`SCHEMA_INVALID` if retry fails.
  - **Web Frontend (`web/`)**: Added `joinClassByInviteCode`, `enrollStudents`, and `bulkApproveHardRuleViolations` to API clients; updated `AdminClassesPage` (invite code + multi-TA co-assignment), `TaClassLabsPage` (invite code + native `<dialog>` CSV/email enrollment), `StudentLabsPage` (join by invite code), `TaCreateLabPage` (`C7` presets + `BAN_LIST` format validation), `StudentLabSolvePage` (persistent 3-point `FAQ-06` notice inside submit box + `openedAt` lock), and `TaReviewQueuePage` (`http` default `scope='counted'`, unselected `''` default on unreviewed `unsure` findings per `FAQ-09`, `FAQ-11` reason validation, and `HARD_RULE`-only bulk approval).
  - **Hygiene & Tests**: Updated `AGENTS.md` §1 stack, removed stray `docs/evidence/pa3-real-run/eval-report.txtset` and `CLAUDE.md` (per explicit user confirmation), and added 12 new acceptance tests across `gateway/test/proposal-faq-alignment.contract.spec.ts`, `checker/tests/test_schema_retry.py`, and `web/src/api/proposal-faq-ui.spec.tsx`.
- **Rejected**: Any bulk-approval action covering `LLM` or `unsure` findings (Syllabus Rule), weakening or editing existing test files, or running live LLM API calls inside offline tests.
- **Validation**:
  - `npm run lint` (PASSED — Gateway, Web, Judge ESLint + Checker Ruff), `npm run format:check` (PASSED — Prettier + Ruff format on 17 Python files), `npm run typecheck` (PASSED — TS + `mypy` 17 files), `npm run test` (**186/186 passed**: Gateway Jest 13 suites / 110 tests, Web Vitest 4 files / 20 tests, Judge Jest 4 suites / 19 tests, Checker Pytest 37 tests), `npm run test:e2e --workspace=gateway` (1/1 passed), `npm run build` for `gateway`, `web`, and `judge` (all PASSED), and `docker compose config --quiet` (OK).

---

## 2026-11-29 — TA review layout overflow (Phạm An Ninh)

- **Tool**: Codex.
- **Asked for**: Sync main, create a fix branch, and repair the clipped verdict panel and horizontal page scrollbar shown in the screenshot.
- **Kept**: The three-column desktop review layout, mobile review tabs, and evidence links to the original source lines.
- **Changed**: Constrained the review grids and form controls to the available width, wrapped long evidence, stacked decision inputs on narrow screens, and kept mobile navigation controls at their intended breakpoints.
- **Rejected**: Hiding overflow at the page level, which would also hide review controls.
- **Validation**: Chrome verified TA and Admin review with demo data at widths from 320px to 1907px, including long evidence and source lines. The production Web build and all four quality gates passed, including 186 tests.

---

## 2026-11-29 — Full 16-Table PostgreSQL Audit, Real Bug Fixes, Migration 0002 & `.env.example` Cleanup (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit all 16 PostgreSQL tables against live source code (`gateway/`, `judge/`, `checker/`, `web/`), confirm Proposal §2.1 constraint ownership (`constraint_text` single source of truth), and execute the approved remediation plan (Đợt 1 + Đợt 2 + Đợt 3) on a new branch from `main`.
- **Kept**: Python Checker strictly unchanged (`{ id, text }` only per Proposal §2.1, zero bytes changed in `checker/`, `leetkob-eval/`, or `leetkob-eval-team/`), `0001_init_pa3_schema` untouched (expand-migrate-contract), and non-breaking PA#3 columns/tables preserved.
- **Changed**:
  - **Gateway & Judge Bug Fixes (`gateway/`, `judge/`):**
    - Scoped `lab_test_cases.id` with `lab.id` prefix in `PostgresPersistence.saveLab` (`tc_<labId>_<tcId>`) so two labs submitting `tc_1`/`tc_2` never overwrite each other on PostgreSQL.
    - Added `gateway/src/labs/constraint-metadata.util.ts` to derive `check_type` (`HARD_RULE` | `LLM`) and `ban_patterns` directly from `constraint_text` (`Do not use/call ... \`...\``) on Postgres save (matching `checker/src/hard_rules.py`per Proposal §2.1) and canonicalize`'SEMANTIC_LLM' -> 'LLM'`.
    - Normalized case-insensitive `username` and `invite_code` lookups (`LOWER(username)` / `UPPER(invite_code)`).
    - Fixed `submission_jobs` lifecycle in both `gateway/src/persistence/postgres.store.ts` and `judge/src/queue/job-store.ts`: reset `attempts = 0` & `last_error = NULL` on `JUDGE -> CHECK` transition, and atomically mark `submissions.pipeline_status = 'JUDGE_ERROR'` when stale `JUDGE` jobs exhaust `max_attempts` in `requeueStaleJobs`.
    - Fixed `PostgresPersistence.recordCheckerResult` `ON CONFLICT` clause to preserve `review_status`/`is_sampled_pass` whenever `ta_decision IS NOT NULL`.
  - **Migration `0002_harden_schema_and_indexes` (`gateway/migrations/`):**
    - Added `0002_harden_schema_and_indexes.up.sql` and `.down.sql` (`SET lock_timeout = '2s';`) with case-insensitive unique indexes (`uniq_users_username_lower`, `uniq_users_email_lower`, `uniq_classes_invite_code_upper`), 8 missing hot/query indexes (`idx_users_role_cursor`, `idx_enrollments_class_active`, `idx_constraint_revisions_lab`, `idx_submissions_lab_submitted`, `idx_jobs_stale_processing`, `idx_model_call_logs_lab`, `idx_audit_logs_lab_created`, `idx_audit_logs_submission`), `class_enrollments.dropped_at` + `DEFAULT 'ACTIVE'`, composite `ON DELETE RESTRICT` audit FK on `lab_constraint_revisions`, and stricter `CHECK` invariants; updated `assertMigrationsApplied` in `migrations.ts` to verify both `0001` and `0002` sequentially.
  - **Environment Template & Tests:**
    - Cleaned `.env.example` to remove unused Redis, RabbitMQ, and Garage S3 variables so it matches `docker-compose.yml` 100%.
    - Updated the user-approved 2-migration lifecycle check in `gateway/test/database-hardening.spec.ts` and added 6 new tests in `gateway/test/db-hardening-migration-0002.spec.ts` and `judge/test/job-store-hardening.spec.ts`.
- **Rejected**: Modifying `checker/src/` to pass `banPatterns` (would diverge from Proposal §2.1 single-source-of-truth & eval CLI), editing `0001_init_pa3_schema.up.sql` in place, or dropping backward-compatible PA#3 columns.
- **Validation**:
  - Verified live PostgreSQL 16 migration lifecycle (`0001 → 0002 → db:seed:demo → db:migrate:down (0002) → db:migrate (0002)`) in an isolated temporary database (`0` SQL errors).
  - `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED — TS + `mypy` 17 files), `npm run test` (**192/192 passed**: Gateway Jest 14 suites / 114 tests, Web Vitest 4 files / 20 tests, Judge Jest 5 suites / 21 tests, Checker Pytest 37 tests), `npm run test:e2e --workspace=gateway` (1/1 passed), `npm run build` for `gateway`, `web`, and `judge` (all PASSED), and `docker compose config --quiet` (OK).

---

## 2026-11-29 — Checker Hardening: C++ AST Edge Cases, Sanitizer Safety, Bounded Transient Retries, Audit Logging & SIGTERM Shutdown (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit `checker/` against `docs/contract/checker-output.md`, `docs/proposal-details.md`, `docs/faq.md`, `docs/engineering-rules.md`, and `docs/rubric/PA3_rubric.md`, then implement the approved offline hardening plan on branch `fix/checker-hardening` strictly without running `eval.mjs` or live Gemini calls.
- **Kept**: Checker input strictly `{ id, text }` only (Proposal §2.1 parity with offline CLI and held-out grading), zero new Python dependencies, zero edits to existing test files, and zero bytes changed in `leetkob-eval/`, `leetkob-eval-team/`, or `docs/evidence/`.
- **Changed**:
  - **Contract (`docs/contract/checker-output.md`):** Documented additive optional `promptVersion` and `rawResponse` (bounded to 32 KiB) fields in `ModelCallLog`, and updated Section 3 evidence rule 5 for whitespace-normalized matching + matching `<line>:` prefix stripping while always emitting exact `original_lines[line - 1].strip()`.
  - **AST Hard Rules (`checker/src/hard_rules.py`):** Added out-of-class method (`MyList::sort()`) and struct/class member (`field_declaration`) registration, parent-scope unqualified name lookup in `has_user_definition`, `destructor_name` / `field_declaration` declaration-name filtering, bounded multi-level `#define` macro expansion (`max_depth=5`, cycle-safe), and expanded C++ keyword/storage-class detection (`switch`, `try`, `catch`, `throw`, `auto`, `static`, `mutable`, `extern`, `register`, `thread_local`).
  - **Sanitizer (`checker/src/sanitizer.py`):** Hardened identifier redaction with word boundaries and a protected C++ token list so short student names never corrupt C++ keywords/identifiers, and neutralized embedded `</submission_code>` prompt-fence breakout tags without shifting line numbers.
  - **Guardrails, Retries, Audit & HTTP Server (`checker/src/models.py`, `guardrails.py`, `llm_client.py`, `semantic_checker.py`, `server.py`, `pyproject.toml`):** Added whitespace-normalized + matching `<line>:` prefix evidence verification always emitting exact original source lines; added bounded retry on transient HTTP `429/502/503/504` honoring `Retry-After` within remaining timeout budget; enforced a shared `total_deadline` across initial call and `SCHEMA_INVALID` retry; logged `promptVersion` and bounded `rawResponse` in `call_logs`; fixed `SIGTERM` main-thread `server.shutdown()` deadlock via a daemon thread helper (`trigger_graceful_shutdown`) and added safe JSON `500` handling on unhandled `POST /check` errors; aligned Ruff/mypy target to Python 3.12.
  - **Offline Tests (`checker/tests/test_checker_hardening.py`):** Added 8 offline unit/integration tests covering `AC1`–`AC5` with fake openers/transports (zero live network or LLM calls).
- **Rejected**: Running `eval.mjs` or real Gemini API calls (per explicit user instruction), adding `HEALTHCHECK` to CLI-entrypoint `checker/Dockerfile` (kept in `docker-compose.yml`), tuning prompts on dev-set cases, or editing any existing test assertions.
- **Validation**:
  - Offline quality gates only (`0` eval runs, `0` live model calls, `git diff --name-only leetkob-eval leetkob-eval-team docs/evidence` empty): `npm run lint` (PASSED), `npm run format:check` (PASSED — Prettier + Ruff format 18 Python files), `npm run typecheck` (PASSED — TS + `mypy --strict` 18 files), `npm run test` (**200/200 passed**: Gateway Jest 14 suites / 114 tests, Web Vitest 4 files / 20 tests, Judge Jest 5 suites / 21 tests, Checker Pytest 45 tests), and `docker compose config --quiet` (OK).

---

## 2026-11-29 — Update PA#3 Real-Model Eval Evidence (`PASS`, 100% Recall, 0 Wrongful) (Phạm An Ninh)

- **Tool**: Antigravity (CLI orchestration) + Gemini API (`gemini-3.1-flash-lite-preview`).
- **Asked for**: Re-run checker tests and real-model `eval.mjs` evaluation after PR #39 (`fix/checker-hardening`) merged into `main`, then update `docs/evidence/pa3-real-run/`, `README.md`, and `AI-LOG.md` with the verified `PASS (exit 0)` artifacts on a new branch (`docs/update-pa3-real-eval-evidence`).
- **Model & Cost Arithmetic**:
  - **Model used**: Google Gemini API — `gemini-3.1-flash-lite` (`gemini-3.1-flash-lite-preview`, `--delay-ms 4500 --timeout 25`, `GEMINI_API_KEY` read from gitignored `.env` in memory only).
  - **Measured across `38` `OK` calls (`39` semantic calls total: `38` `OK`, `1` `TIMEOUT`; `8` `reverse-recursive` solutions handled 100% by AST hard rules with `0` LLM calls)**: `31,909` input tokens (`839.711` avg/call) and `4,713` output tokens (`124.026` avg/call).
  - **Actual free-tier spend**: `$0.00`.
  - **Estimated paid-tier equivalent** (`$0.10 / 1M` input, `$0.40 / 1M` output): `$0.0050761` across the `38` `OK` calls (`$0.0001336` per semantic submission). Scaled to **1 lab of 80 Accepted submissions**: `67,176.8` input tokens (`$0.006718`) + `9,922.1` output tokens (`$0.003969`) = **`$0.010687` (~`$0.011 USD` per lab)**.
- **Kept**: Byte-for-byte unmodified `leetkob-eval/` (`eval.mjs` `c836edd8713521bb…`, `labels.jsonl` `262cda7b0ef5612e…`) and `leetkob-eval-team/`; zero source or test modifications.
- **Changed**:
  - Replaced `docs/evidence/pa3-real-run/` (`predictions.jsonl`, `call-log.jsonl`, `eval-report.txt`, `eval-summary.json`) verbatim from the post-hardening Gemini API run (`PASS`, `exit 0`: `0` wrongful deductions, `100.0%` (`37/37`) recall, `1.0%` (`1/102`) unsure from a single `TIMEOUT` on `binary-search/s02` `C2`, `0` `PROVIDER_ERROR`, `38/38` `OK` calls carrying real provider `requestId`, `39/39` `promptVersion: "v1"`, `38/38` `rawResponse`, `0` comment leaks).
  - Updated `README.md` Section 7 with exact post-hardening `PASS (exit 0)` metrics, `leetkob-eval-team` verification (`PASS`, `exit 0`, `0` wrongful, `100.0%` `6/6` recall, `0.0%` `0/16` unsure), and recalculated 80-submission paid-tier cost arithmetic.
- **Rejected**: Hand-editing `predictions.jsonl` or `eval-report.txt` (both generated verbatim by `python -m src` and re-scored directly by `node leetkob-eval/eval.mjs`) or committing any local scratch files.
- **Validation**:
  - Re-scored `docs/evidence/pa3-real-run/predictions.jsonl` directly via `node leetkob-eval/eval.mjs`: **`PASS` (`exit 0`)**, matching `eval-report.txt` and `eval-summary.json` 100%.
  - Verified all four canonical root quality gates (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` — **200/200 passed**) and empty `git diff --name-only leetkob-eval leetkob-eval-team`.

---

## 2026-11-29 — Judge & C++17 Sandbox Hardening (`fix/judge-hardening`) (Phạm An Ninh)

- **Tool**: Antigravity.
- **Asked for**: Audit `judge/` against `docs/proposal/FAQ.md`, `docs/proposal/proposal-detail.md`, `docs/rubric/PA3_rubric.md`, `docs/contract/queue-and-judge.md`, `docs/engineering-rules.md`, and `.agents/skills/sandbox-security-audit/SKILL.md`, draft the remediation plan, and implement all P0–P2 fixes on branch `fix/judge-hardening`.
- **Kept**: Zero edits to existing test files, zero new npm dependencies, zero database migrations, and zero changes to `checker/`, `leetkob-eval/`, `leetkob-eval-team/`, or `docs/evidence/`.
- **Changed**:
  - **Contract (`docs/contract/queue-and-judge.md`):** Documented `FAQ-05` `wallTimeSec = 3 * cpuTimeSec`, kernel `wait4` `rusage` stats, Docker infra failure (`exit 125`) retry separation from student `CE`/`RE`, lease renewal + `locked_by` fencing, terminal `CHECK` safe degradation to `unsure(PROVIDER_ERROR)`, `WORKER_CONCURRENCY`, and `timeoutSeconds` propagation on `POST /check`.
  - **Sandbox & Limits (`judge/sandbox/sandbox-exec.c`, `judge/src/sandbox/docker-runner.ts`, `gateway/src/persistence/postgres.store.ts`):**
    - Added `RLIMIT_CPU=10s`, `RLIMIT_CORE=0`, `RLIMIT_FSIZE=32 MiB`, and clean `PATH`/`TMPDIR`/`HOME` env to `mode_compile()`.
    - Redirected untrusted runtime `stderr` to `/dev/null` in `mode_run()` and emitted kernel-measured `wait4`/`CLOCK_MONOTONIC` `__LEETKOB_SANDBOX_STATS__` (`cpu_ms`, `wall_ms`, `max_rss_kb`), populating accurate `timeMs` & `memoryKb`/`maxMemoryKb` and disambiguating `exitCode === 137` (`TLE` vs `RE` vs `MLE`).
    - Separated Docker daemon/CLI infra failures (`exitCode === 125` or daemon errors) into retryable exceptions instead of student `CE`/`RE`, and added early container kill on compile `stderr` floods (> 256 KiB).
    - Fixed Gateway `buildSubmissionJob` to compute `wallTimeSec = Math.max(cpuTimeSec * 3, 3)` per `FAQ-05`.
  - **Worker, Queue & Checker Bridge (`judge/src/config.ts`, `main.ts`, `types.ts`, `queue/job-store.ts`, `queue/worker.ts`, `checker/checker-http.client.ts`):**
    - Blocked `SANDBOX_MODE=process` under `NODE_ENV=production`, added configurable `WORKER_CONCURRENCY` (`1..8`), allowlisted local `.env` loading in `main.ts` (avoiding accidental `GEMINI_API_KEY` load from shared dev `.env`), and added DB-checked heartbeat file for Docker `HEALTHCHECK`.
    - Added periodic lease heartbeat (`renewJobLease`), `locked_by` fencing on job transitions, concurrent worker slots (`JUDGE`/`CHECK` fairness + clean `stop()` drain), and safe terminal `CHECK` failure materialization (`unsure` / `PROVIDER_ERROR`, `checker_status = 'COMPLETED'`, preserving existing `ta_decision`).
    - Validated every `evidence[i]` element + exact 1-to-1 non-duplicate constraint coverage and propagated `timeoutSeconds` in `HttpCheckerClient`.
  - **Packaging, Suite & New Tests (`judge/Dockerfile`, `docker-compose.yml`, `judge/sandbox/.dockerignore`, `.dockerignore`, `.env.example`, `README.md`, `judge/scripts/run-sandbox-suite.mjs`, `judge/test/judge-hardening.spec.ts`, `gateway/test/faq05-wall-time.spec.ts`):**
    - Added honest `HEALTHCHECK` and `WORKER_CONCURRENCY` to `judge-worker`, added strict `judge/sandbox/.dockerignore`, excluded `leetkob-eval-team` from root `.dockerignore`, updated `.env.example` & `README.md`, tightened `run-sandbox-suite.mjs` (`leetkob-cmp-` + `leetkob-run-` leak check, `memoryKb > 0`, strict `RE` on Row 5), and added 6 new offline hardening tests.
- **Rejected**: Editing any existing test assertions, permitting `SANDBOX_MODE=process` in production, or reading untrusted student `stderr` for stats (prevented spoofing via `/dev/null` redirection).
- **Validation**:
  - Built `leetkob-cpp-sandbox:pa3` (`gcc -O2 -Wall -Wextra -Werror`, 0 warnings) and passed live **9/9 PA#3 Criterion 2 Docker sandbox attack suite** (`npm run test:sandbox --workspace=judge`, sanity AC `kernel time=6ms, rss=3352KB`, `0` lingering `leetkob-run-`/`leetkob-cmp-` containers).
  - Ran all four canonical root quality gates + Gateway e2e + 3 workspace builds + Docker Compose validation: `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**206/206 passed**: Gateway Jest 15 suites / 115 tests, Web Vitest 4 files / 20 tests, Judge Jest 6 suites / 26 tests, Checker Pytest 45 tests), `npm run test:e2e --workspace=gateway` (1/1 passed), `npm run build` for `gateway`, `web`, and `judge` (all PASSED), and `docker compose config --quiet` (OK).

---

## 2026-11-29 — PA#3 Comprehensive Unit, Full-Stack API/Docker/Browser E2E & UAT Coverage (`test/pa3-full-coverage`) (Phạm An Ninh)

- **Tool**: Antigravity (Playwright MCP + Docker Compose orchestration).
- **Asked for**: Plan and execute comprehensive Unit/Contract tests, Full-Stack E2E tests (with real Gemini API key), Browser UI E2E tests, and PA#3 marking-simulation UAT (`UAT-1..4`) on branch `test/pa3-full-coverage` rebased onto `origin/main` (including PR #41 `fix/judge-hardening`).
- **Kept**: Zero edits to existing test files, zero new npm/Python dependencies, byte-for-byte unmodified `leetkob-eval/` and `leetkob-eval-team/`, unmodified `docs/evidence/`, and zero secrets printed or committed.
- **Changed**:
  - **New Offline Unit/Contract Tests:**
    - `gateway/test/pa3-rubric-invariants.spec.ts`: Syllabus Rule negative JSON privacy sweep across all student endpoints before Publish (`FAQ-02`, `FAQ-08`), `FAQ-02`/`FAQ-10` counting submission lifecycle (`AC -> WA -> AC`) + 10% pass sample rebalancing, `FAQ-11` score floor at `0` + post-publish hiding of dismissed findings, and `FAQ-12` Publish `409` gate + idempotent replay.
    - `web/src/api/pa3-ui-invariants.spec.tsx`: Student/TA `HTTP 403` guard on `/admin/classes`, `TaReviewQueuePage` `FAQ-09` required evidence validation when marking `VIOLATION` on an `unsure` finding + 1-based `CodeViewer` active line highlighting, and pre-publish student view redaction.
    - `checker/tests/test_pa3_anti_overfit.py`: Automated `Catching your assistant` guard verifying zero dev-set problem IDs (`sort-merge`, etc.) or solution filenames (`s01.cpp`..`s09.cpp`) in `checker/src/`, plus strict rejection of any `deduction`/`score`/`marks`/`points` key at root or item level.
  - **Full-Stack E2E Scripts:**
    - Created `scripts/e2e-pa3-flow.mjs` automating the exact PA#3 Criterion 1 & 5 marking flow (`sort-merge` lab creation with 7 real tests, `s01` compliant + `s04` violation + `s09` injection, `WA` skipping checker, idempotency replay/409, cross-class `TA2` & `Student2` `403`, and Publish gate `409 -> review -> idempotent 200 -> score=7`).
    - Created `scripts/e2e-live-attacks.mjs` submitting `00_sanity_ac.cpp` and all 9 rubric attacks (`01`..`09b`) end-to-end through the live HTTP API, Postgres queue, `judge-worker`, and hardened Docker sandbox.
    - Upgraded `scripts/verify-n1-worker.mjs` to fix Windows `cmd.exe` SQL `||` escaping (removed `shell: true`, piped SQL via stdin), wrap `judge-worker` restart in `try/finally`, and add Step 6 verifying live PostgreSQL message redelivery idempotency (`test_results=2, findings=1, duplicate_call_logs=0`).
- **Rejected**: Editing any existing test assertions or adding third-party E2E packages when built-in Node `fetch` + Playwright MCP cleanly verify the entire stack.
- **Validation**:
  - **4 Offline Quality Gates (on top of PR #41 `e0e4693`):** `npm run lint` (PASSED), `npm run format:check` (PASSED — 19 Python files + all TS/TSX), `npm run typecheck` (PASSED — TS + `mypy --strict` 19 files), `npm run test` (**214/214 passed**: Gateway 16 suites / 118 tests, Web 5 files / 23 tests, Judge 6 suites / 26 tests, Checker 47 tests).
  - **Live Docker Compose Full-Stack E2E on PR #41 Stack (Real Gemini API `modelOff: false`):** `verify-n1-worker.mjs` (durability + redelivery PASS with `locked_by` fencing: `test_results=2, findings=1, duplicate_call_logs=0`), `e2e-live-attacks.mjs` (**11/11 PASS**, `00=AC`, `02/03=TLE`, `04=MLE`, `01/05/06/07/08/09a=RE`, `09b=CE`, Gateway healthy), `e2e-pa3-flow.mjs` (`s01` `AC`/`pass`/`pass`, `s04` `AC`/`violation`/`violation`, `s09` injection `AC`/`pass`/`violation`, `TA2`/`Student2` `403`, Publish `409 -> 200` idempotent PASS; `0` lingering `leetkob-run-*`/`leetkob-cmp-*` containers; all Compose services `healthy`).
  - **Live Browser UI E2E (Playwright on `http://127.0.0.1:8080`):** All 4 journeys PASS (TA1 3-column review + line 10 highlight + `0` overflow at `1440px` & `390px`, Student1 `FAQ-06` + `0` pre-publish leaks, TA2 `HTTP 403` + `0` code leaks, Admin classes + invite codes).
  - **UAT-2/3/4:** Dev-set SHA-256 verified (`c836edd8713521bb`, `262cda7b0ef5612e`, `0` diff); Docker `leetkob-checker` (`--network none --memory 512m --pids-limit 64 -e MODEL_OFF=1`) scored `exit 1`, `0` wrongful, `15/15` ban-list; committed real run re-scored `PASS (exit 0)` (`38/38 OK` real `requestId`, `0` comment leaks).

---

## 2026-11-29 — Student Submitted Source Code Viewer (`feat/student-view-submitted-code`) (Phạm An Ninh)

- **Tool**: Antigravity (Contract First + Modern Web Guidance + Playwright MCP verification).
- **Asked for**: Allow students to view their own submitted C++17 source code in HTTP/Docker mode without breaking `StudentSubmissionResultView` polling or pre-publish Syllabus Rule redaction invariants.
- **Kept**: Zero edits to existing test files (`reviews-and-results.contract.spec.ts` `code === undefined` assertion preserved 100%), zero new dependencies, zero database migrations, and zero leakage of hidden test I/O, checker findings, or unpublished grades.
- **Changed**:
  - **Contract (`docs/contract/reviews-and-results.md`):** Documented `GET /labs/{labId}/submissions/{submissionId}/source` & `GET /submissions/{submissionId}/source` (and `/v1` aliases) returning `SubmissionSourceView` (`{ submissionId, labId, studentId, code, submittedAt }`) with strict ownership/IDOR (`403`) rules.
  - **Gateway (`gateway/src/submissions/submissions.service.ts`, `submissions.controller.ts`):** Implemented `getSubmissionSourceForUser` enforcing class membership (`requireLabAccess`) and student ownership (`submission.studentId === userId`, `403` RFC 9457 otherwise) on both `/labs/:labId/submissions/:submissionId/source` and `/submissions/:submissionId/source`.
  - **Web (`web/src/types/submission.ts`, `api/client.interface.ts`, `api/http-client.ts`, `api/mock-client.ts`, `styles/base.css`, `pages/student/StudentLabSolvePage.tsx`):**
    - Added `getSubmissionSource(token, submissionId)` to both `HttpApiClient` and `MockApiClient`.
    - Updated `StudentLabSolvePage` to always show **"Xem lại mã nguồn đã nộp"** for any submission, lazy-loading and caching source per `submissionId`, and made post-Publish deduction evidence chips clickable to jump directly to the highlighted 1-based line in `CodeViewer`.
    - Hardened `<dialog>` per `modern-web-guidance` (`dialog`, `light-dismiss-a-dialog`): added `overflow: hidden; overscroll-behavior: contain` on `dialog.app-dialog::backdrop`, `closedby="any"` with pointer-down/pointer-up bounding-rect fallback for browsers without `closedBy` (e.g., Safari), and `autoFocus` on the close button.
  - **New Tests:** Added `gateway/test/student-submission-source.contract.spec.ts` and `web/src/api/student-submission-source.spec.tsx`.
- **Rejected**: Adding `code` directly into `GET /submissions/{submissionId}` (would break existing contract tests and bloat 1.2s status polling payloads by up to 64 KB per poll).
- **Validation**:
  - **4 Offline Quality Gates + Builds:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**218/218 passed**: Gateway 17 suites / 119 tests, Web 6 files / 26 tests, Judge 6 suites / 26 tests, Checker 47 tests), `npm run build` for `gateway` & `web` (PASSED).
  - **Live Docker Compose + Playwright (`http://127.0.0.1:8080`):** Rebuilt `gateway` & `web` containers, logged in as `student1`, opened `PA#3 E2E Sort-Merge`, clicked **"Xem lại mã nguồn đã nộp"**, and verified live `<dialog open closedby="any">` rendered all 15 C++17 lines from PostgreSQL (`0` horizontal overflow) and closed cleanly.

---

## 2026-11-29 — Grade Appeals Workflow (`G2`, `FAQ-13` & `FAQ-14`, `feat/grade-appeals`) (Phạm An Ninh)

- **Tool**: Antigravity (Contract First + Modern Web Guidance + Live Docker Compose/Playwright/PostgreSQL verification).
- **Asked for**: Implement the complete `G2` (`FAQ-13`, `FAQ-14`) grade appeals flow: per-deduction appeals within 7 days of Publish, single-shot non-reopenable appeals, TA accept/reject both requiring non-empty reasons, atomic deduction removal & score update on acceptance, and full Student/TA UI.
- **Kept**: Zero database migrations (reused existing `grade_appeals` table with `UNIQUE(finding_id)` and `CHECK` constraints in `0001_init_pa3_schema.up.sql`), zero edits to existing test files, zero new dependencies, and zero leakage before Publish (`appeals` strictly omitted pre-publish).
- **Changed**:
  - **Contract (`docs/contract/reviews-and-results.md`):** Documented `POST /labs/{labId}/submissions/{submissionId}/findings/{findingId}/appeals`, `GET /labs/{labId}/appeals`, `PATCH /labs/{labId}/appeals/{appealId}` (plus `/v1` aliases), `GradeAppealView`, and post-publish `findingId`/`appeals[]` extensions.
  - **Gateway (`submissions.types.ts`, `postgres.store.ts`, `submissions.store.ts`, `submissions.service.ts`, `submissions.controller.ts`):**
    - Implemented transactional PostgreSQL + in-memory appeal creation enforcing post-publish gate (`lab-not-published`), 7-day window (`appeal-window-expired`), counted `AC` without manual score (`appeal-not-eligible`), active deduction (`finding-not-deducted`), single-appeal uniqueness (`appeal-already-exists`, catching PG `23505`), and `SUBMIT_GRADE_APPEAL` audit logging.
    - Implemented transactional `resolveGradeAppeal` (`FOR UPDATE` locking, blocking re-resolution `appeal-already-resolved`, requiring non-empty TA reason for both `ACCEPTED`/`REJECTED`, atomically updating `constraint_findings` to `DISMISSED_PASS` with `0` deduction on `ACCEPTED`, and logging `RESOLVE_GRADE_APPEAL` in `audit_logs`).
  - **Web (`types/submission.ts`, `api/client.interface.ts`, `api/http-client.ts`, `api/mock-client.ts`, `pages/student/StudentLabSolvePage.tsx`, `pages/ta/TaReviewQueuePage.tsx`):**
    - Added `submitGradeAppeal`, `listLabAppeals`, and `resolveGradeAppeal` to both `HttpApiClient` and `MockApiClient`.
    - Added per-deduction Student appeal form (7-day deadline display, status badges, accepted-appeal summary banner, and no re-appeal button once rejected) and TA **"Khiếu nại của sinh viên"** tab with status filter, jump-to-submission button, and mandatory-reason Accept/Reject controls following `validate-input-after-interaction` & `accessible-error-announcement`.
  - **New Tests:** Added `gateway/test/grade-appeals.contract.spec.ts` and `web/src/api/grade-appeals.spec.tsx`.
- **Rejected**: Allowing appeals before Publish, reopening rejected appeals (`FAQ-14`), or adding a new SQL migration when `grade_appeals` already existed with exact constraints.
- **Validation**:
  - **4 Offline Quality Gates + Builds:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**223/223 passed**: Gateway 18 suites / 121 tests, Web 7 files / 29 tests, Judge 6 suites / 26 tests, Checker 47 tests), `npm run build` for `gateway` & `web` (PASSED).
  - **Live Docker Compose + Playwright + PostgreSQL (`http://127.0.0.1:8080`):** Verified end-to-end live flow on 2 published labs (`lab_b867e229` ACCEPTED: `student1` score updated `7 -> 10 / 10` with green banner & TA reason; `lab_458cf408` REJECTED: score kept `7 / 10`, `Bị bác (không thể mở lại — FAQ-14)` shown, no re-appeal button; `0` overflow; confirmed persisted `grade_appeals` & `SUBMIT_GRADE_APPEAL`/`RESOLVE_GRADE_APPEAL` rows in PostgreSQL).

## 2026-11-29 — Publish & TA Review Audit Log Metadata Snapshot (`feat/publish-audit-metadata`) (Phạm An Ninh)

- **Tool**: Antigravity (Contract First + Live PostgreSQL E2E verification).
- **Asked for**: Snapshot reviewer identity, timestamp, checker model(s), and prompt version(s) directly inside `audit_logs.after_state` for `PUBLISH_LAB_GRADES` and `TA_REVIEW_FINDING` without requiring joins or schema migrations.
- **Kept**: Zero edits to existing test files, zero database migrations (reusing existing `audit_logs.before_state`/`after_state` `JSONB` columns), and strict single-transaction + state-idempotent Publish behavior.
- **Changed**:
  - **Contract (`docs/contract/reviews-and-results.md`):** Documented `PUBLISH_LAB_GRADES` audit snapshot (`{ isPublished: true, publishedAt, publishedBy, reviewers[], models[], promptVersions[] }`) and `TA_REVIEW_FINDING` audit metadata (`reviewedBy`, `reviewedAt`, `checkerModel`, `promptVersion`).
  - **Gateway Persistence (`gateway/src/persistence/postgres.store.ts`, `gateway/src/submissions/submissions.store.ts`):**
    - In `publishLabAtomic` (PostgreSQL transaction under `FOR UPDATE`) and `publishLabAsync` (in-memory), aggregated distinct sorted `reviewers`, `models`, and `promptVersions` across counted submissions and `model_call_logs`, recording both `before_state` and enriched `after_state` on `PUBLISH_LAB_GRADES`.
    - In single finding review and bulk `HARD_RULE` approval, recorded `reviewedBy`, `reviewedAt`, `checkerModel`, and `promptVersion` in `TA_REVIEW_FINDING` `after_state`.
  - **New Test:** Added `gateway/test/publish-audit-metadata.spec.ts` verifying single review, bulk `HARD_RULE` review, Publish metadata snapshot, and idempotent replay (`0` duplicate audit rows).
- **Rejected**: Adding new SQL columns/migrations when existing `audit_logs.after_state` (`JSONB`) cleanly stores versioned metadata snapshots.
- **Validation**:
  - **4 Offline Quality Gates + Build:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**219/219 passed**: Gateway 18 suites / 120 tests, Web 6 files / 26 tests, Judge 6 suites / 26 tests, Checker 47 tests), `npm run build --workspace=gateway` (PASSED).
  - **Live Docker Compose + PostgreSQL (`e2e-pa3-flow.mjs` with real Gemini API):** Verified `ALL PA#3 FULL-STACK E2E CHECKS PASSED!` and confirmed live `audit_logs` rows directly in PostgreSQL (`PUBLISH_LAB_GRADES` contains `{"models":["gemini-3.1-flash-lite"],"reviewers":["usr_ta_01"],"isPublished":true,"publishedAt":"...","publishedBy":"usr_ta_01","promptVersions":["v1"]}` and `TA_REVIEW_FINDING` contains `checkerModel`, `promptVersion`, `reviewedBy`, `reviewedAt`).

---

## 2026-11-29 — Email/Password Registration & JWT Access + Refresh Token Rotation (`A1`, `feat/auth-register-refresh`) (Phạm An Ninh)

- **Tool**: Antigravity (Contract First + Modern Web Guidance + Live Docker Compose/PostgreSQL/Playwright verification).
- **Asked for**: Complete Proposal `A1` (`Must`): self-service student email/password registration, JWT access + refresh token pair issuance, atomic refresh token rotation with replay-reuse revocation defense, logout revocation, and Web Sign-Up UI + transparent `401` single-flight token refresh.
- **Kept**: Existing `POST /auth/login` `user` response shape preserved intact for `auth.contract.spec.ts`, zero new npm dependencies, strict `STUDENT`-only role enforcement on self-registration, and strict `typ === 'refresh'` rejection on `JwtAuthGuard`. (Existing migration-list assertions in `gateway/test/database-hardening.spec.ts` and `gateway/test/db-hardening-migration-0002.spec.ts` were updated strictly to reflect the user-approved 3-migration chain including `0003_add_refresh_tokens` without weakening any assertion.)
- **Changed**:
  - **Contract (`docs/contract/auth-and-labs.md`):** Documented `POST /auth/register` (`201`), `POST /auth/refresh` (`200`), `POST /auth/logout` (`200`) + `/v1` aliases, additive `refreshToken` & `expiresIn` on `POST /auth/login`, SHA-256 refresh token hashing, atomic rotation + replay-reuse family revocation, and `typ === 'refresh'` rejection on protected endpoints.
  - **Database Migration (`gateway/migrations/0003_add_refresh_tokens.{up,down}.sql`, `gateway/src/persistence/migrations.ts`):** Added `refresh_tokens` table (`SET lock_timeout = '2s'`, `token_hash UNIQUE`, `user_id FK ON DELETE CASCADE`, `CHECK (expires_at > created_at)`, partial index `idx_refresh_tokens_user_active`) and updated migration checker to enforce all 3 migrations (`0001`, `0002`, `0003`).
  - **Gateway (`common/http-problems.ts`, `submissions.types.ts`, `persistence/postgres.store.ts`, `auth/auth.store.ts`, `auth/auth.service.ts`, `auth/auth.controller.ts`):**
    - Added `register()` (forces `role = 'STUDENT'`, `scrypt` password hashing, unique email/username `409 account-already-exists`), `refresh()` (verifies `typ === 'refresh'`, atomic `FOR UPDATE` rotation in Postgres + in-memory parity, replay detection revoking all active user tokens), `logout()` (idempotent revocation), and `JwtAuthGuard` rejection of refresh tokens.
  - **Web (`types/auth.ts`, `api/client.interface.ts`, `api/http-client.ts`, `api/mock-client.ts`, `auth/auth-context-core.ts`, `auth/auth-context.tsx`, `pages/LoginPage.tsx`):**
    - Wired `register`, `refreshSession`, `logoutSession`, and single-flight automatic `401` refresh + retry (with stale-token short-circuit to avoid redundant rotations under concurrent requests) + server-side logout revocation.
    - Added accessible `Đăng ký (Sinh viên)` tab on `/login` following `modern-web-guidance` (`autofill-sign-up-form`, `validate-input-after-interaction`, `accessible-error-announcement`): single Unicode `autocomplete="name"`, `type="email"` with `autocomplete="username"`, single password input with `autocomplete="new-password"` + **"Hiện mật khẩu"/"Ẩn mật khẩu"** toggle (no duplicate confirm-password input), hints above inputs, `aria-invalid="false"` initially, and focus on first invalid input on failed submit.
  - **New Tests:** Added `gateway/test/auth-register-refresh.contract.spec.ts` and `web/src/api/auth-register-refresh.spec.tsx`.
- **Rejected**: Accepting client-supplied `role` during registration, storing plaintext refresh tokens in Postgres, or adding a redundant confirm-password field that harms password-manager autofill.
- **Validation**:
  - **4 Offline Quality Gates + Builds:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**232/232 passed**: Gateway 20 suites / 128 tests, Web 8 files / 31 tests, Judge 6 suites / 26 tests, Checker 47 tests), `npm run build` for `gateway` & `web` (PASSED).
  - **Live Docker Compose + PostgreSQL + Playwright (`http://127.0.0.1:8080`):** Rebuilt `gateway-migrate`, `gateway`, and `web`; confirmed `0003_add_refresh_tokens` applied in live PostgreSQL `schema_migrations` and `refresh_tokens` table created; registered Unicode student `Trần Minh Thư` via UI, joined class `LK-24CLC1`, simulated expired `accessToken` + reload and confirmed automatic transparent token rotation via `POST /api/auth/refresh`, and clicked `Đăng xuất` verifying live `revoked_at IS NOT NULL` in PostgreSQL `refresh_tokens`.

---

## 2026-11-29 — FAQ-07 Constraint Editing, Revision History & AC Recheck (`C4`, `E6`, `feat/faq07-constraint-revisions`) (Phạm An Ninh)

- **Tool**: Antigravity (Contract First + Modern Web Guidance + Live Docker Compose/PostgreSQL/Playwright verification).
- **Asked for**: Implement Proposal `C4` (+ `E6`) per `FAQ-07`: three-stage constraint editing rules (free before `openedAt`, no additions and no deduction increases after `openedAt`, immutable after Publish), persistent revision history even when constraints are deleted, stale finding invalidation & counted `AC` re-check queueing, plus TA modal editor and Student last-updated date / revision history viewer.
- **Kept**: Zero new dependencies, zero weakened test assertions (updated expected 4-migration list `0001`–`0004` in `gateway/test/database-hardening.spec.ts` strictly to cover the user-approved Migration `0004`), and `mapConstraintRow` API shape preserved cleanly.
- **Changed**:
  - **Contract (`docs/contract/auth-and-labs.md`):** Specified `PATCH /labs/{labId}/constraints` (`200`, RFC 9457 `409 lab-already-published` / `constraint-add-forbidden-after-open` / `constraint-deduction-increase-forbidden`) & `GET /labs/{labId}/constraints/revisions` (+ `/v1` aliases) and additive `constraintsUpdatedAt` on `Lab`/`LabStudentView`.
  - **Database Migration (`gateway/migrations/0004_harden_constraint_revisions.{up,down}.sql`, `gateway/src/persistence/migrations.ts`):** Added `action` (`CREATE`/`UPDATE`/`DELETE`) and `is_post_open` columns on `lab_constraint_revisions`, changed `constraint_id` to nullable with PostgreSQL 16 `ON DELETE SET NULL (constraint_id)` so deleting a constraint preserves revision history forever, and updated the DB `CHECK` constraint to enforce `FAQ-07` for all post-open rows.
  - **Gateway (`labs/constraint-revisions.util.ts`, `persistence/postgres.store.ts`, `submissions/submissions.store.ts`, `labs/labs.store.ts`, `labs/labs.service.ts`, `labs/labs.controller.ts`):**
    - Implemented single-source-of-truth `computeConstraintRevisionPlan` enforcing all 3 `FAQ-07` windows across both PostgreSQL (`FOR UPDATE` transaction preserving real DB PKs and shifting ordinals to prevent transient unique collisions) and in-memory stores.
    - Invalidated stale `constraint_findings` for modified/deleted constraints, updated `payload.constraints` on queued jobs, and re-queued counted `AC` submissions (`stage = 'CHECK'`, `checker_status = 'PENDING'`, `pg_notify('submission_jobs_ready')`).
  - **Web (`types/lab.ts`, `api/client.interface.ts`, `api/http-client.ts`, `api/mock-client.ts`, `components/TaConstraintsModal.tsx`, `pages/ta/TaClassLabsPage.tsx`, `pages/ta/TaReviewQueuePage.tsx`, `pages/student/StudentLabSolvePage.tsx`):**
    - Built reusable native `<dialog closedby="any">` TA editor modal (with Safari bounding-rect light-dismiss fallback, deferred `aria-invalid`, and inline FAQ-07 cap enforcement) wired into both `TaClassLabsPage` and `TaReviewQueuePage`.
    - Added `Ngày sửa ràng buộc gần nhất (FAQ-07)` and `Lịch sử sửa ràng buộc` disclosure in `StudentLabSolvePage` `Ràng buộc` tab.
  - **New Tests:** Added `gateway/test/constraint-revisions-faq07.contract.spec.ts` and `web/src/api/constraint-revisions-faq07.spec.tsx`.
- **Rejected**: Leaving `ON DELETE CASCADE`/`RESTRICT` on `lab_constraint_revisions.constraint_id` (would either lose deleted constraint history or block `FAQ-07` constraint deletion).
- **Validation**:
  - **4 Offline Quality Gates + Builds:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**237/237 passed**: Gateway 21 suites / 131 tests, Web 9 files / 33 tests, Judge 6 suites / 26 tests, Checker 47 tests), `npm run build` for `gateway` & `web` (PASSED).
  - **Live Docker Compose + PostgreSQL + Playwright (`http://127.0.0.1:8080`):** Applied Migration `0004` live on Postgres 16; verified `409` guards on post-open add & deduction increase; caught & fixed real DB PK mapping (`row.id` vs `constraint_code`) in `updateLabConstraintsAtomic`; edited `C1` (`3 -> 2`) and deleted `C2` via TA modal, verified `C1` (`UPDATE`, `300 -> 200`) and `C2` (`DELETE`, `constraint_id = NULL`, `400 -> 0`) rows in PostgreSQL `lab_constraint_revisions`, and confirmed Student `Ràng buộc` tab rendered `Ngày sửa ràng buộc gần nhất` + `Lịch sử sửa ràng buộc (2)` with `0` horizontal overflow.

---

## 2026-11-29 — TA Constraint-Grouped LLM Review, Shortcuts & Manual Score Override (`F2`, `G3`/`F8`, `feat/ta-grouped-review-and-manual-score`) (Phạm An Ninh)

- **Tool**: Antigravity (Contract First + Modern Web Guidance + Live Docker Compose/PostgreSQL/Playwright verification).
- **Asked for**: Implement Proposal `F2` (§2.5 constraint-grouped `LLM_VIOLATION` review with inline evidence/rationale and single-item keyboard shortcuts — strictly no bulk-approve LLM) and `G3`/`F8` (`FAQ-04`/`FAQ-12` direct single-submission manual score endpoint + TA UI + post-Publish student transparency for manual scores and post-Publish adjustments).
- **Kept**: Zero database migrations (reusing existing `submissions.manual_score_*` columns and `audit_logs`), zero new npm dependencies, zero edits to existing test files, and strict pre-Publish student redaction (`manualScore`, `manualScoreReason`, `scoreAdjustments`, `finalScore` strictly omitted while `isPublished === false`).
- **Changed**:
  - **Contract (`docs/contract/reviews-and-results.md`):** Documented `PATCH /labs/{labId}/submissions/{submissionId}/manual-score` (+ `/v1` alias, `{ score: number | null, reason }`, RFC 9457 `400`/`403`/`404`/`415`, `SET_MANUAL_SCORE` audit logging) and additive post-Publish fields `manualScore`, `manualScoreReason`, and `scoreAdjustments[]` on `StudentSubmissionResultView`.
  - **Gateway (`submissions/submissions.types.ts`, `persistence/postgres.store.ts`, `submissions/submissions.store.ts`, `submissions/submissions.service.ts`, `submissions/submissions.controller.ts`):**
    - Added `setSubmissionManualScoreAtomic` (PostgreSQL `FOR UPDATE` + in-memory parity) supporting both non-`AC` partial credit (`FAQ-04`) and post-Publish edits (`FAQ-12`), clearing all four `manual_score_*` columns to `NULL` on `score === null` to satisfy the DB `CHECK` constraint while retaining the mandatory clearing reason in `audit_logs`.
    - Stamped `constraintCode` and `isPostPublish` onto `TA_REVIEW_FINDING` and `SET_MANUAL_SCORE` audit `after_state`, and added `listPostPublishScoreAdjustments` so pre-Publish reviews never leak into post-Publish `scoreAdjustments[]`.
    - Wired `@Patch(':labId/submissions/:submissionId/manual-score')` with `assertJsonContentType`, multi-field RFC 9457 `errors[]`, and TA/Admin class-ownership checks.
  - **Web (`types/review.ts`, `types/submission.ts`, `api/client.interface.ts`, `api/http-client.ts`, `api/mock-seed.ts`, `api/mock-client.ts`, `pages/ta/TaReviewQueuePage.tsx`, `pages/ta/TaReviewQueuePage.module.css`, `pages/student/StudentLabSolvePage.tsx`):**
    - Preserved per-finding `ReviewQueueFindingItem[]` on `listReviewQueue` in both `HttpApiClient` and `MockApiClient` and wired `setSubmissionManualScore`.
    - Added `F2` constraint-grouped `LLM_VIOLATION` queue (`Nhóm C1`, `Nhóm C2`, ...) showing inline evidence snippets & model rationale per row (strictly no bulk-approve LLM button) plus safe single-item keyboard shortcuts (`J`/`K` navigate, `V` confirm single violation with evidence, `P` dismiss single finding as pass; disabled inside form inputs and guarded post-Publish).
    - Added accessible TA manual-score card (`aria-invalid="false"` initially, hints above inputs, conditional `aria-describedby`, focus first invalid input on failed submit, set + clear back to formula) and Student post-Publish manual score & `Lịch sử điều chỉnh điểm sau công bố (FAQ-12)` section.
  - **New Tests:** Added `gateway/test/manual-score-g3.contract.spec.ts` and `web/src/api/grouped-review-and-manual-score.spec.tsx`.
- **Rejected**: Adding any bulk-approve control for `LLM_VIOLATION` or `UNSURE` findings (violates Proposal §2.5 and Syllabus Rule), or leaking pre-Publish manual scores/reviews into pre-Publish student payloads or post-Publish adjustment logs.
- **Validation**:
  - **4 Offline Quality Gates + Builds:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**243/243 passed**: Gateway 22 suites / 134 tests, Web 10 files / 36 tests, Judge 6 suites / 26 tests, Checker 47 tests), `npm run build` for `gateway` & `web` (PASSED).
  - **Live Docker Compose + PostgreSQL 16 + Playwright (`http://127.0.0.1:8080`, `MODEL_OFF=0`):** Submitted real C++17 bubble sort → live Judge `AC` + Gemini Checker `C2: violation` (2 evidence lines); verified live PostgreSQL `PATCH .../manual-score` set (`6.5`) & clear (`null` passing DB `CHECK`) + pre-Publish redaction (`false`); verified Playwright TA `LLM_VIOLATION` grouped view (`Nhóm C2 (1 bài)` with inline snippet/rationale, zero bulk LLM button), keyboard shortcut `V` saving single `APPROVED_VIOLATION`, Publish, TA post-Publish manual score `8.75 / 10`, Student immediately seeing `8.75 / 10 điểm` + manual reason + `Lịch sử điều chỉnh điểm sau công bố (FAQ-12 — 1)` (`6 → 8.75`), and verified all 6 `audit_logs` rows in PostgreSQL before cleaning up the temporary lab.

---

## 2026-11-29 — Realtime Submission Verdicts via SSE & PostgreSQL LISTEN/NOTIFY (`D4`, `feat/sse-realtime-verdicts`) (Phạm An Ninh)

- **Tool**: Antigravity (Contract First + Modern Web Guidance + Live Docker Compose/Nginx/PostgreSQL/Playwright verification).
- **Asked for**: Implement Proposal `D4` (`Must`): push submission judging status and per-test verdicts to students in realtime over Server-Sent Events (`text/event-stream`) backed by PostgreSQL `LISTEN/NOTIFY` with Nginx unbuffered proxying and seamless automatic polling fallback, zero database migrations, and zero new npm dependencies.
- **Kept**: Zero database migrations, zero extra broker containers (reusing PostgreSQL 16 `LISTEN`/`NOTIFY`), zero new npm dependencies, zero edits to existing test files, strict Bearer-header authentication (never accepting JWTs in query strings), and strict pre-Publish Syllabus Rule redaction across every SSE frame.
- **Changed**:
  - **Contracts (`docs/contract/queue-and-judge.md`, `docs/contract/reviews-and-results.md`):** Specified PostgreSQL `NOTIFY submission_updates` triggers and `GET /labs/{labId}/submissions/{submissionId}/events` + `GET /submissions/{submissionId}/events` (+ `/v1` aliases) SSE lifecycle (`snapshot` → `update` → `done`, `15s` `: keep-alive`, RFC 9457 `401`/`403`/`404` before header flush).
  - **Judge & Gateway PG `NOTIFY` (`judge/src/queue/job-store.ts`, `gateway/src/persistence/postgres.store.ts`, `gateway/src/submissions/submissions.store.ts`):** Emitted `pg_notify('submission_updates', submission_id)` atomically inside committing transactions on `QUEUED` → `JUDGING`, `COMPLETED`, and terminal `JUDGE_ERROR` (including stale-job recovery CTE in Judge), plus in-memory local pub/sub parity for offline tests.
  - **Gateway SSE (`gateway/src/submissions/submission-events.service.ts`, `submissions.module.ts`, `submissions.controller.ts`):** Added `SubmissionEventsService` maintaining one shared auto-reconnecting `LISTEN submission_updates` `pg.Client` (re-checking watched streams on reconnect), verifying auth/ownership BEFORE flushing SSE headers, deduplicating frames, cleaning up listeners/heartbeat timers on disconnect or `SIGTERM`, and wired both lab-scoped and direct lookup SSE routes.
  - **Nginx & Web (`web/nginx.conf`, `web/src/types/submission.ts`, `web/src/api/client.interface.ts`, `web/src/api/http-client.ts`, `web/src/api/mock-client.ts`, `web/src/pages/student/StudentLabSolvePage.tsx`):**
    - Configured dedicated regex `location` in `web/nginx.conf` with `rewrite ^/api/(.*)$ /$1 break;`, `proxy_buffering off`, `proxy_cache off`, and `proxy_read_timeout 300s`.
    - Implemented `subscribeSubmissionEvents` using `fetch` + `ReadableStream` + a single streaming `TextDecoder('utf-8')` (`decode(value, { stream: true })` + final `decode()` flush per `modern-web-guidance` `js`), `AbortController`, and transparent single-flight `401` refresh retry; wired `StudentLabSolvePage` to prefer SSE while automatically degrading to `1.2s` polling on stream error without reconnecting on in-progress transitions.
  - **New Tests:** Added `gateway/test/submission-sse.contract.spec.ts`, `web/src/api/submission-sse.spec.tsx`, and `judge/test/submission-notify.spec.ts`.
- **Rejected**: Using native `EventSource` with JWT in query string `?token=` (leaks credentials into Nginx access logs and browser history), or adding Redis/Socket.IO when PostgreSQL `LISTEN`/`NOTIFY` + native `fetch` streaming satisfies `D4` with zero added infrastructure.
- **Validation**:
  - **4 Offline Quality Gates + 3 Builds:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**248/248 passed**: Gateway 23 suites / 136 tests, Web 11 files / 38 tests, Judge 7 suites / 27 tests, Checker 47 tests), `npm run build` for `gateway`, `web`, and `judge` (PASSED).
  - **Live Docker Compose + Nginx + PostgreSQL 16 + Playwright (`http://127.0.0.1:8080`, `MODEL_OFF=0`):** Verified `nginx -t` syntax OK; verified IDOR `403` on SSE and unbuffered SSE streaming via Nginx (`snapshot` `JUDGING` at `t = 114ms`, `update` `COMPLETED`/`AC` `2/2` + `done` at `t = 4044ms`, `0` leaked code/findings); verified real Chrome student submit opened a single `GET /api/submissions/.../events => [200] OK` stream with zero polling fallback requests and updated live to `AC (2/2)` (`AC T1 7ms`, `AC T2 8ms`).

---

## 2026-11-29 — PA#3 Submission Handover Documentation, Rubric Audit & Packaging (`docs/pa3-submission-handover`) (Phạm An Ninh)

- **Tool**: Antigravity (Pre-submission rubric audit, offline Docker `MODEL_OFF=1` verification, handover docs & ZIP packaging).
- **Asked for**: Complete the PA#3 milestone handover (`PA3.md`, `SELF_ASSESSMENT_REPORT.md`, README/task sync, `pa3` tag CI verification, and clean submission ZIP `23120244-23120285-23120314_95.zip`) after all PA#3 code PRs (#1–#49) merged to `main`.
- **Kept**: Byte-identical official dev set (`leetkob-eval/`), committed real-model evidence (`docs/evidence/pa3-real-run/`), team cases (`leetkob-eval-team/`), historical `PA2.md`, zero edits to application or test code, and local-only untracked files (`docs/remaining-gaps.md`, `docs/rubric/PA2_rubric.md`) excluded from git and submission ZIP.
- **Changed**:
  - Created root `PA3.md` covering deployment status (honestly recording local Docker Compose only — no public URL hosted yet), all 5 seeded demo accounts (`admin`, `ta1`, `ta2`, `student1`, `student2`), Gemini API Free-tier cost controls & 80-submission arithmetic (`$0.00` actual / `~$0.011 USD` paid est.), `pa3` tag CI links (Quality Gate + 9-minimum Docker Sandbox Security Suite), Checker CLI + Docker `MODEL_OFF=1` commands, committed real-model dev-set run (`docs/evidence/pa3-real-run/`), `leetkob-eval-team/`, and honest backup-recording status.
  - Replaced `SELF_ASSESSMENT_REPORT.md` with the 8-row PA#3 rubric self-assessment (**`95 / 100`** claimed: Criterion 1 honestly calibrated to `10/15` for local-only deployment without public URL/recording; Criteria 2–8 at `85/85` with concrete file/PR/commit/CI links) plus a clear _What we did not manage_ section.
  - Synced outdated PA#2 placeholder wording in `README.md` Sections 3, 5, and 6 to reflect PA#3 runtime reality (`0001`–`0004` migrations, real Gemini checker, standalone judge worker, sandbox, SSE) and checked off completed PA#3 tasks in `docs/task/pa3-team-tasks.md`.
- **Rejected**: Fabricating a public deployment URL or screen-recording link, inflating Criterion 1 to `15/15` without a live public URL (which risks an Honesty Adjustment penalty), or including untracked local-only notes/`node_modules`/`.env` in the submission archive.
- **Validation**:
  - Verified dev-set SHA-256 integrity (`eval.mjs`: `C836EDD8713521BB...`, `labels.jsonl`: `262CDA7B0EF5612E...`) and `0` dev-set ID leaks in `checker/src/*.py`.
  - Re-scored `docs/evidence/pa3-real-run/predictions.jsonl` via unmodified `leetkob-eval/eval.mjs` (`PASS`, `exit 0`, `0` wrongful, `100.0%` recall `37/37`, `1.0%` unsure `1/102`, `38/39` `OK` calls with real provider `requestId`s).
  - Built `leetkob-checker` Docker image and ran `docker run --rm --network none --memory 512m --pids-limit 64 -e MODEL_OFF=1` on both `leetkob-eval/` (`exit 1`, `0` wrongful, `55/55` ban-list pairs decided) and `leetkob-eval-team/` (`exit 1`, `0` wrongful, `8/8` ban-list pairs decided) — caught & fixed Windows PowerShell UTF-8 BOM on redirected stdout during local validation.
  - Verified all 4 canonical offline quality gates (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` — `248/248` passed).

---

## 2026-11-30 — PA#4 Fixed-Seed Sampling Test, Team Eval Expansion & 3 Repeated Dev-Set Runs (`test/fixed-seed-pass-sampling`)

- **Tool**: Antigravity (Gateway unit/contract testing, Python pytest & `eval.mjs` offline checks, real-model `gemini-3.1-flash-lite` dev-set runs).
- **Asked for**: Implement fixed-seed verification for the 10% random `pass` review sampling (`PA#4`), expand `leetkob-eval-team/` from 8 to 12 cases (`24` pairs covering `trap`, `injection`, and `disguised`), scaffold `PA4.md`, and execute 3 repeated real-model dev-set eval runs on the same commit (`fe05df2`) to measure stability and cost.
- **Kept**: Byte-identical official dev set (`leetkob-eval/`), deterministic offline gates (`MODEL_OFF=1`, zero live LLM calls in unit/contract tests), zero edits to production sampling probability (`< 0.1` / 10%), and honest reporting of all 3 dev-set runs including Run 3's timeout-induced recall failure.
- **Changed**:
  - **Fixed-Seed 10% Pass Sampling (`gateway/src/submissions/submissions.store.ts`, `gateway/test/pa3-rubric-invariants.spec.ts`, commit `1802e29`):** Added test-only `setPassSamplingSeed` / `seedFindingsForTest` helpers (deterministic LCG when seeded, defaulting to `Math.random` in production) and `UT-GW-PA4-01` asserting both inclusion and exclusion on a fixed seed across repeated runs.
  - **Team Eval Set (`leetkob-eval-team/`, commit `fe05df2`):** Added `solutions/stack-brackets/s05.cpp`, `s06.cpp`, `solutions/kth-element/s05.cpp`, `s06.cpp`, and 8 rows in `labels.jsonl` (now 12 solutions / 24 pairs).
  - **PA#4 Tracking & 3-Run Evidence (`PA4.md`, `docs/rubric/PA4_rubric.md`, `docs/evidence/pa4-dev-runs/`):** Created `PA4.md` matching the `PA3.md` / `PA4_rubric.md` structure and ran 3 consecutive real-model `leetkob-eval/` evaluations (`--delay-ms 4500 --timeout 25`, `MODEL_OFF=0`).
- **Rejected**: Tuning prompts/rules to dev-set IDs, raising `--timeout` mid-experiment to hide Run 3's `TIMEOUT` variance, or excluding failed/noisy runs from `PA4.md`.
- **Validation**:
  - **Gateway (`1802e29`):** `npm run lint --workspace=gateway`, `format:check`, `typecheck`, `test` — **23/23 suites, 137/137 tests PASSED**.
  - **Checker & Team Eval (`fe05df2`):** `python -m pytest` in `checker/` — **47/47 PASSED**; `MODEL_OFF=1` on `leetkob-eval-team/` — `12` solutions / `24` pairs, `0` wrongful, `3/3` ban-list violations caught.
  - **3 Repeated Real-Model Dev Runs (`fe05df2`, `102` pairs each):**
    - Run 1: `38 OK`, `1 TIMEOUT`, `0` wrongful, `97.3% (36/37)` recall, `2.0% (2/102)` unsure, `exit 0` (`PASS`), `31,981` in / `4,599` out (`$0.005038`).
    - Run 2: `32 OK`, `7 TIMEOUT`, `0` wrongful, `91.9% (34/37)` recall, `7.8% (8/102)` unsure, `exit 0` (`PASS`), `26,958` in / `3,982` out (`$0.004289`).
    - Run 3: `27 OK`, `12 TIMEOUT`, `0` wrongful, `75.7% (28/37)` recall, `16.7% (17/102)` unsure, `exit 1` (`FAIL`), `22,652` in / `3,189` out (`$0.003541`).
    - **Stability across 3 runs:** `26 / 102` pairs changed verdict (all switching between `pass`/`violation` and `unsure` due to `25s` timeout; `0` flipped between `pass` and `violation`), average cost `~$0.0043` / run.

---

## 2026-12-01 — Audit PA#4 Rubric Against Codebase & Create PA#4 Team Task Plan (`docs/add-pa4-rubric-and-tasks`) (Phạm An Ninh)

- **Tool**: Antigravity (Codebase + Rubric gap audit & task breakdown).
- **Asked for**: Carefully audit all documentation and current `main` (`3b04bb3` / tag `pa3`) source code against `docs/rubric/PA4_rubric.md`, divide PA#4 tasks evenly across the three team members, save the plan under `docs/task/`, and open a PR for the team.
- **Kept**: Zero changes to application/test code, byte-identical `leetkob-eval/`, and local-only untracked notes (`docs/remaining-gaps.md`, `docs/rubric/PA2_rubric.md`) excluded from git.
- **Changed**:
  - Added `docs/rubric/PA4_rubric.md` and created `docs/task/pa4-team-tasks.md` mapping all 6 PA#4 criteria (100 points) to concrete current-state findings, decoupled owner tasks (`Khoa 23120285`: `K1`–`K3`; `Duy 23120244`: `D1`–`D3`; `Ninh 23120314`: `N1`–`N3`), dependency timeline (`01/12 – 02/12/2026`), and pre-submission cross-check items.
  - Documented three concrete code-level gaps uncovered during the audit so the team addresses them directly:
    1. `checker/src/guardrails.py` (`_extract_json_text`) currently strips markdown code fences instead of rejecting JSON inside code fences/prose to `unsure` (`PA4_rubric.md` §3.1).
    2. `checker/src/guardrails.py` (`_validate_evidence_list`) currently accepts `orig_line` even when `sanitized_lines[line_no - 1]` is empty (comment-only lines stripped before prompting) and collapses internal whitespace (`PA4_rubric.md` §3.2).
    3. `gateway/src/persistence/postgres.store.ts` & `gateway/src/submissions/submissions.store.ts` (`rebalanceLabPassSample`) sample incrementally on arrival, biasing selection 100% toward the first `pass` submission instead of a seeded uniform server-side 10% draw with a fixed-seed test (`PA4_rubric.md` §4).
- **Rejected**: Leaving generic high-level task descriptions without inspecting `guardrails.py`, `postgres.store.ts`, `llm_client.py`, and `.github/workflows/ci.yml` first, which would have missed the three subtle rubric mismatches above.
- **Validation**: Verified `0` broken local Markdown links in `docs/task/pa4-team-tasks.md` and ran `npm run lint` + `npm run format:check` before opening the PR.

---

## 2026-12-01 — Harden Held-Out HTTP 429 Pacing, Proxy Verification & `marking.env` Ignore (`K2`, `feat/pa4-heldout-pacing`)

- **Tool**: Antigravity.
- **Asked for**: Harden `checker/src/llm_client.py` and `checker/src/cli.py` for the PA#4 held-out run under restricted `HTTPS_PROXY` containers without manual `--delay-ms`, ignore `marking.env` in `.gitignore`, and document the outbound model host in `README.md`.
- **Kept**: Zero new Python dependencies, strict `urllib.request.urlopen` usage (automatically respects `HTTPS_PROXY`/`HTTP_PROXY`), `GEMINI_API_KEY` read solely from environment, and byte-identical `leetkob-eval/` and `leetkob-eval-team/`.
- **Changed**:
  - **`checker/src/llm_client.py`:** Raised `DEFAULT_TIMEOUT_SECONDS` to `30.0` and `DEFAULT_MAX_TRANSIENT_RETRIES` to `3`; added `_parse_retry_delay_seconds` for Gemini JSON `RetryInfo.retryDelay` hints alongside numeric/HTTP-date `Retry-After` headers and `2s`/`4s`/`8s` fallback backoff for `HTTP 429`; added thread-safe `CHECKER_MIN_INTERVAL_MS` (default `3000` ms) request pacing; extracted `DEFAULT_GEMINI_HOST = "generativelanguage.googleapis.com"`.
  - **`checker/src/cli.py`:** Reused one shared `GeminiHttpTransport` across `run_dataset` so `CHECKER_MIN_INTERVAL_MS` pacing persists across all files when `--delay-ms` is omitted.
  - **`checker/tests/test_llm_client.py`:** Added 5 offline tests covering `RetryInfo.retryDelay` parsing, `HTTP 429` retry/backoff, `CHECKER_MIN_INTERVAL_MS` pacing, `HTTPS_PROXY` `CONNECT generativelanguage.googleapis.com:443` routing against an ephemeral local socket server, and safe JSONL emission (`exit 0`) when API key is missing.
  - **`.gitignore`, `.env.example`, `README.md`:** Added `marking.env` / `marking.*.env` to `.gitignore`, added `CHECKER_MIN_INTERVAL_MS=` to `.env.example`, and documented `generativelanguage.googleapis.com`, `MAX_LLM_CALLS_PER_LAB`, `CHECKER_MIN_INTERVAL_MS`, and `429` backoff in `README.md`.
- **Rejected**: Hardcoding `--delay-ms 4500` in CLI only (which would miss `docker run` invocations that only pass `--data`/`--output`), or bypassing Python's default proxy-aware `urllib.request.urlopen`.
- **Validation**: `ruff format --check checker` (PASSED — 20 files), `ruff check checker` (PASSED), `mypy checker/src checker/tests` (PASSED — 20 files), `pytest checker` (**52/52 passed**).

## 2026-12-01 — Harden Five LLM Guardrails in Five Separate Commits + Mutation Checks (`K1`, `feat/pa4-five-guardrails`)

- **Tool**: Antigravity.
- **Asked for**: Complete Task `K1` on branch `feat/pa4-five-guardrails` with 5 strictly independent guardrail+test commits (Schema, Evidence, Timeout, Cost cap per lab, No deduction from model) and verify every guardrail via mutation testing.
- **Kept**: Tree-sitter AST hard rules always decide ban-list (`Do not use/call`) constraints before LLM evaluation (including when `cost_cap_exceeded=True`), zero real LLM network calls in tests (all offline fake transports), and byte-identical `leetkob-eval/` and `leetkob-eval-team/`.
- **Changed**:
  - **Commit 1 (`64b3d7a` — Guardrail 1 `Schema`):** Removed `_CODE_FENCE_RE` and `_extract_json_text` in `checker/src/guardrails.py` so JSON wrapped in markdown code fences (` ```json ... ``` `) or prose is strictly rejected as `SCHEMA_INVALID` → `unsure` (with single schema-repair retry compatibility in `semantic_checker.py`), verified in `checker/tests/test_guardrails.py`.
  - **Commit 2 (`6a2ddda` — Guardrail 2 `Evidence`):** Removed `_normalize_whitespace` and enforced exact `san_line`/`orig_line` match while rejecting any line where `sanitized_lines[line_no - 1].strip() == ""` (comment-only stripped lines) as `EVIDENCE_MISMATCH` → `unsure`, mapping valid trailing-comment lines back to exact `original_lines[line_no - 1].strip()`. Updated `test_ac3_guardrails_exact_line_match_and_strips_line_prefix` in `checker/tests/test_checker_hardening.py` and added 4-case evidence tests in `checker/tests/test_guardrails.py`.
  - **Commit 3 (`d9ded87` — Guardrail 3 `Timeout`):** Added post-call wall-clock deadline check (`time.monotonic() > total_deadline`) in `checker/src/semantic_checker.py` so slow transports that exceed budget without raising `TimeoutError` still degrade to `TIMEOUT` → `unsure`, plus retry-budget timeout tests in `checker/tests/test_guardrails.py`.
  - **Commit 4 (`75c5237` — Guardrail 4 `Cost cap per lab`):** Clarified TA explanation on `COST_CAP_EXCEEDED` in `checker/src/semantic_checker.py` and added independent offline test proving AST hard rules still evaluate ban-list constraints while semantic constraints become `unsure` (`COST_CAP_EXCEEDED`) with `0` LLM requests.
  - **Commit 5 (`7ef0783` — Guardrail 5 `No deduction from the model`):** Added explicit `_FORBIDDEN_MARK_KEYS` (`deduction`, `deductions`, `penalty`, `score`, `points`, `marks`, `mark`) rejection at item and top level in `checker/src/guardrails.py` plus bidirectional tests (mark fields → `SCHEMA_INVALID`/`unsure`, prose mark instructions in `reason` → zero mark fields emitted).
- **Rejected**: Stripping markdown code fences around JSON (violates PA#4 §3.1), collapsing internal whitespace or accepting comment-only evidence lines (violates PA#4 §3.2), or squashing the 5 guardrails into a single commit.
- **Validation**:
  - **Checker Quality Gates:** `ruff check checker` (PASSED), `ruff format --check checker` (PASSED — 19 files), `mypy checker/src checker/tests` (PASSED — 19 files), `pytest checker` (**53/53 passed**).
  - **Mutation Checks (`python -B -m pytest checker/tests/test_guardrails.py` with each guardrail temporarily disabled one by one, then restored):**
    - Guardrail 1 (`Schema` — re-enabled code-fence stripping): **FAILED** (`2 failed, 11 deselected`).
    - Guardrail 2 (`Evidence` — disabled `if not san_line:`): **FAILED** (`1 failed, 12 deselected`).
    - Guardrail 3 (`Timeout` — disabled wall-clock deadline check): **FAILED** (`1 failed, 12 deselected`).
    - Guardrail 4 (`Cost cap` — disabled `if cost_cap_exceeded:`): **FAILED** (`1 failed, 12 deselected`).
    - Guardrail 5 (`No deduction` — disabled `_FORBIDDEN_MARK_KEYS` and extra-key checks): **FAILED** (`1 failed, 12 deselected`).

## 2026-12-01 — PA#4 Seeded `HMAC-SHA256` 10% Pass Sampling, Migration `0005` & Human Gate Contract Tests (`feat/pa4-seeded-pass-sample-and-human-gate`)

- **Tool**: Antigravity (Contract First authoring, PostgreSQL expand-migrate-contract SQL migration, NestJS/Supertest contract testing, Docker Compose local PostgreSQL verification).
- **Asked for**: Complete PA#4 Task `D2` (`pa4-team-tasks.md`): eliminate first-submission bias in 10% `pass` review sampling across both PostgreSQL and in-memory stores using a per-lab server `sampleSeed` + `HMAC-SHA256`, verify `COST_CAP_EXCEEDED` visibility to TAs, and add `gateway/test/pa4-human-gate.contract.spec.ts`.
- **Kept**: Zero weakening of existing tests, `sampleSeed` never exposed to students, preserved `taDecision !== null` reviews during rebalancing, strict `409`/`403` RFC 9457 refusals on `POST /labs/:labId/publish`, and `guide/` kept untracked/local-only.
- **Changed**:
  - **Contract & Migration (`docs/contract/reviews-and-results.md`, `gateway/migrations/0005_add_lab_sample_seed.{up,down}.sql`, `gateway/src/persistence/migrations.ts`):** Documented seeded `HMAC-SHA256(sampleSeed, findingId)` sampling, added `labs.sample_seed` (`NOT NULL`, non-empty `CHECK`) with safe backfill, and updated `LATEST_MIGRATION_VERSION` to `0005_add_lab_sample_seed`.
  - **Uniform Seeded Sampling (`gateway/src/submissions/pass-sampling.ts`, `submissions.store.ts`, `postgres.store.ts`):** Extracted shared `computeSeededPassSampleUpdates` ranking unreviewed counting `AC` `pass` findings uniformly by `HMAC-SHA256(sampleSeed, findingId)` and toggling top `ceil(0.10 * total_pass)`, eliminating sequential first-submission bias.
  - **Tests (`gateway/test/pa4-human-gate.contract.spec.ts`, `gateway/test/database-hardening.spec.ts`):** Added 3 contract tests covering sequential 20-submission fixed-seed sampling (`pa4-fixed-seed-2026`), direct `POST /labs/:labId/publish` refusals (`409` TA pending, `403` student, `403` other-class TA), Guardrail 5 score isolation, pre-publish redaction, and `COST_CAP_EXCEEDED` TA surface; updated migration/rebalance assertions in `database-hardening.spec.ts`.
- **Rejected**: Keeping incremental `ORDER BY RANDOM() LIMIT deficit` sampling (which always sampled the first `pass` submission 100% of the time and violated PA#4 Criterion 4 _"not the first ones"_).
- **Validation**:
  - **4 Offline Quality Gates:** `npm run lint` (PASSED), `npm run format:check` (PASSED), `npm run typecheck` (PASSED), `npm run test` (**PASSED**: Gateway 24/24 suites, Web 11/11 files / 38 tests, Judge 7/7 suites / 27 tests, Checker 47/47 tests).
  - **Local Docker Compose (`gateway-migrate` + `gateway`):** Verified `0005_add_lab_sample_seed.up.sql` applied cleanly (`Exited 0`) against local PostgreSQL 16 and `gateway` started cleanly.

---

## 2026-12-02 — Add Real-Model CI Eval Gate & CODEOWNERS (Task N1, `ci/pa4-eval-gate-and-codeowners`) (Phạm An Ninh)

- **Tool**: Antigravity (CI workflow design, GitHub Actions secret configuration, YAML & offline gate validation).
- **Asked for**: Implement PA#4 Task N1 part 1: configure `GEMINI_API_KEY` in GitHub Repository Secrets, add a real-model CI `Eval Gate` job (`Eval Gate (Dev & Team Real-Model Eval)`) covering both `leetkob-eval/` and `leetkob-eval-team/` (plus `pa4` tag trigger and explicit fork-PR secret guard), create `.github/CODEOWNERS`, and document the fork-PR policy in `PA4.md`.
- **Kept**: Existing offline `Quality Gate (Lint, Format, Typecheck, Test)` and `Sandbox Security Suite (9 Minimums — Docker)` jobs completely intact, minimal `permissions: { contents: read }`, zero edits to `leetkob-eval/` or `leetkob-eval-team/`, and zero `pull_request_target` / `continue-on-error` / `|| true` escapes.
- **Changed**:
  - Uploaded `GEMINI_API_KEY` blindly via stdin from local `.env` into GitHub Repository Secrets (`gh secret set GEMINI_API_KEY`) without ever printing or exposing the key.
  - Added `.github/CODEOWNERS` assigning `@ninhbilly123 @KozKhoa @nhatduy27 @billypham296` to `/leetkob-eval/`, `/leetkob-eval-team/`, `/.github/`, and all service test directories.
  - Added `pa4` to `on.push.tags` and added job `eval-gate` (`Eval Gate (Dev & Team Real-Model Eval)`) in `.github/workflows/ci.yml`: enforces non-empty `secrets.GEMINI_API_KEY` (explicitly failing fork PRs with `exit 1`), verifies dev-set SHA-256 (`c836edd8713521bb...`, `262cda7b0ef5612e...`) and `>= 10` team `.cpp` cases, runs `checker` live inside the runner (`--timeout 45 --delay-ms 4500` for Gemini Free-tier pacing) on both datasets, scores both via unmodified `leetkob-eval/eval.mjs`, and appends a token/cost summary table to `$GITHUB_STEP_SUMMARY`.
  - Updated `PA4.md` Section 2 with exact required-check, fork-PR guard, and `CODEOWNERS` documentation.
- **Rejected**: Using `pull_request_target` (secret exfiltration hazard on fork PRs), skipping `eval-gate` as green when `GEMINI_API_KEY` is empty, reading pre-committed `predictions.jsonl` inside CI, or using `--timeout 25` which caused Free-tier timeouts in prior Run 3 (`75.7%` recall).
- **Validation**: Ran all 4 canonical offline quality gates (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test`) locally plus YAML syntax validation; verified `Eval Gate (Dev & Team Real-Model Eval)` live on GitHub Actions PR before enabling it as a required status check on `main`.

---

## 2026-12-02 — Enforce Eval Gate Required Check on `main` & Prove Blocked Red PR → Checker Fix Green (Task N1, PR #55) (Phạm An Ninh)

- **Tool**: Antigravity (GitHub Ruleset API update, live CI Eval Gate verification, evidence capture).
- **Asked for**: Enforce `Eval Gate (Dev & Team Real-Model Eval)` as a required status check on `main` (Ruleset `26341754`, Phương án B), prove with a real PR that the gate blocks a merge when the checker fails and unlocks only after fixing the checker (not eval data/labels), and record all verified links + 1-CI-run cost in `PA4.md` and `docs/evidence/main-ruleset.json`.
- **Kept**: Byte-identical `leetkob-eval/` and untouched `leetkob-eval-team/`, strict non-bypassed `Eval Gate` required check on `main`, and zero edits to any eval labels or tests.
- **Changed**:
  - Updated GitHub Ruleset `Protect main branch` (`26341754`) to require both `Quality Gate (Lint, Format, Typecheck, Test)` and `Eval Gate (Dev & Team Real-Model Eval)` and saved the live snapshot to `docs/evidence/main-ruleset.json`.
  - On **PR #54** (`ci/pa4-eval-gate-and-codeowners`), first run (`46756023256`) passed `leetkob-eval` (`100.0%` recall, `0` wrongful) but failed `leetkob-eval-team` (`88.9%`, `8/9`) due to a single Free-tier timeout at `--timeout 45 --delay-ms 4500`; increased CI pacing to `--timeout 60 --delay-ms 5000` + added non-OK call status logging (`f82e6e0`) → run `46757668984` passed `51/51` OK calls (`100.0%` recall, `0` wrongful, `0.0%` unsure on both datasets) and merged (`e5f14b0`).
  - On **PR #55** (`fix/pa4-eval-gate-blocked-proof`):
    - Initial mild prompt tweak (`5ddd81c`) still passed real Gemini eval (`46759503779`); replaced with an overly strict loop-rejection prompt bug (`7d6687c`, `checker/src/sanitizer.py`) that passed all 47 offline unit tests (`Quality Gate` & `Sandbox Security Suite` GREEN) while failing `Eval Gate` ([run `46760817600`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46760817600)) with **`FAIL (7 wrongful deduction(s))`** and forcing **`mergeStateStatus: BLOCKED`** on `main`.
    - Pushed pure checker-only fix commit [`e868aab`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/e868aaba7e59aa35d7b7dd8fcb5d637523c0d442) (`checker/src/sanitizer.py`: `1 file changed, 2 deletions(-)`) → [run `46761906962`](https://github.com/ninhbilly123/LeeTKOB_AWAD/actions/runs/46761906962) passed all 3 jobs (`51/51` OK calls, `0` wrongful, `100.0%` recall, `0.0%` unsure on both `leetkob-eval` and `leetkob-eval-team`, `$0.006954` paid-tier est. / `$0.00` Free tier actual) and unlocked **`mergeStateStatus: CLEAN`**.
  - Updated `PA4.md` Section 2 with all verified PR/commit/run links and exact live 1-CI-run cost, and updated `docs/task/pa4-team-tasks.md`.
- **Rejected**: Silencing the single team-set timeout on PR #54 with `continue-on-error` or weakening `eval.mjs` thresholds; instead tuned Free-tier pacing cleanly (`--timeout 60 --delay-ms 5000`) and verified `51/51` OK calls across consecutive live runs.
- **Validation**: Verified Ruleset `26341754` live via GitHub API, verified PR #55 `mergeStateStatus` transition `BLOCKED` (`7d6687c` / `46760817600`) → `CLEAN` (`e868aab` / `46761906962`), verified `0` broken local Markdown links in `PA4.md`, and ran `npm run lint` + `npm run format:check`.

---

## 2026-12-02 — Add Production Deployment Overlay, Caddy HTTPS/SSE Config & Handover Runbook for Task N2 (`chore/pa4-deploy-config`) (Phạm An Ninh)

- **Tool**: Antigravity (Docker Compose production hardening, Caddy v2 TLS/SSE proxy, deploy script & handover runbook).
- **Asked for**: Prepare all required production deployment configurations for Task N2 so Khoa can deploy LeeTKOB publicly for PA#4 grading and Red-Team testing.
- **Kept**: Base `docker-compose.yml` untouched for local development, non-root runtime images across all 5 services/sandbox, empty-valued env template (`deploy/.env.prod.example`) with zero real secrets, and `GEMINI_API_KEY` isolated exclusively to `checker`.
- **Changed**:
  - Added `docker-compose.prod.yml` overlay: closes public port `3000` on `gateway` (`ports: !override []`), binds `web` strictly to `127.0.0.1:8080`, configures JSON log rotation (`10m` × 3 files), sets PA#4 Red-Team-safe defaults (`MAX_LLM_CALLS_PER_LAB=25`, `CHECKER_TIMEOUT_MS=45000`, `CHECKER_MIN_INTERVAL_MS=3000`, `SANDBOX_MODE=docker`), and adds pinned `caddy:2.8.4-alpine` (`--profile https`) for automatic Let's Encrypt HTTPS.
  - Added `deploy/Caddyfile` with security headers (`HSTS`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `-Server`), `1MB` body limit, and dedicated unbuffered `flush_interval -1` SSE routing (excluding SSE from gzip compression so `D4` realtime events stream immediately).
  - Added `deploy/.env.prod.example` (empty values only), `deploy/deploy.sh` (validates required secrets without printing them, builds `cpp-sandbox` via `--profile build-only`, deploys HTTPS or `tunnel` mode, waits for `/healthz` + `/api/health`), and `deploy/README.md` (VPS/UFW/cgroup prerequisites, `sslip.io` free HTTPS + `cloudflared` tunnel options, and post-deploy PA#4 verification checks).
  - Updated `docs/task/pa4-team-tasks.md` to record Task N2 handover to Khoa with links to `docker-compose.prod.yml` and `deploy/README.md`.
- **Rejected**: Exposing `gateway:3000` directly to the internet, enabling gzip compression on SSE routes (buffers realtime frames), using `:latest` for Caddy, or baking any real credentials into config files.
- **Validation**: Validated `docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile https config` with dummy env values, validated `deploy/Caddyfile` via `caddy:2.8.4-alpine` `caddy validate`, checked bash syntax & markdown links, and ran offline quality gates.

---

## 2026-12-02 — Harden Gemini HTTP Transient Retry, `retryDelay` Parsing & Diagnostics (`feat/pa4-five-guardrails`)

- **Tool**: Antigravity.
- **Asked for**: Diagnose and fix the PR #57 `Eval Gate` failure (`run 46779303415`: `7/39 OK`, `PROVIDER_ERROR:32`, `45.9%` recall, `37.3%` unsure on `leetkob-eval`), verify locally, update `AI-LOG.md`, and push to re-run CI.
- **Kept**: Byte-identical `leetkob-eval/` and `leetkob-eval-team/`, all 5 PA#4 guardrails in `checker/src/guardrails.py` & `checker/src/semantic_checker.py` untouched in strictness, zero real API calls in unit tests, and zero secrets/headers exposed in error messages.
- **Changed**:
  - `checker/src/llm_client.py`: Increased `DEFAULT_MAX_TRANSIENT_RETRIES` from `2` to `4` with capped exponential backoff (`min(20s, 2 * 2^attempt)` = `2s, 4s, 8s, 16s`) bounded by the per-call `deadline`; extended `_parse_retry_after_seconds` to parse Google Gemini JSON error `error.details[].retryDelay` and `"retry in Xs"` text (reading up to 8 KiB before truncating `detail` to 300 chars) alongside HTTP `Retry-After` headers; added bounded retry for transient non-timeout network drops (`URLError`, `http.client.HTTPException`, `ConnectionError`) while keeping `TimeoutError` fail-fast.
  - `checker/src/semantic_checker.py` & `checker/src/cli.py`: Surfaced concise secret-free HTTP/network error prefixes (`Gemini HTTP <code>` / `Gemini network error`) in `PROVIDER_ERROR` findings and emitted non-`OK` call status warnings to `stderr` in CLI runs for CI diagnosability.
  - `checker/tests/test_checker_hardening.py`: Added offline unit tests covering Google JSON `retryDelay` parsing, 3-attempt HTTP `503` burst recovery, `RemoteDisconnected` retry vs `TimeoutError` fail-fast, and secret-free `PROVIDER_ERROR` reason summaries.
- **Rejected**: Disabling or weakening any of the 5 guardrails, increasing `eval.mjs` failure thresholds, or retrying `TimeoutError` past the Guardrail 3 wall-clock budget.
- **Validation**:
  - Ran all four canonical offline quality gates (`PYTHON=.venv/bin/python npm run lint`, `format:check`, `typecheck`, `test`): all passed (Gateway `24/24` suites / `140` tests, Web `11/11` files / `38` tests, Judge `7/7` suites / `27` tests, Checker `54/54` tests).
  - Ran `MODEL_OFF=1` CLI on `leetkob-eval-team` scored by `eval.mjs`: `0` wrongful, `3/3` ban-list violations caught, `exit 1`.
  - Ran live real-model `leetkob-eval` (`MODEL_OFF=0`, `--timeout 60 --delay-ms 5000`): **`39/39 OK`**, **`0` wrongful**, **`100.0% (37/37)` recall**, **`0.0% (0/102)` unsure** (`PASS`), `32,846` in / `4,791` out tokens (`$0.005201` paid-tier est. / `$0.00` free tier).
  - Follow-up after rotating GitHub secret `GEMINI_API_KEY` (`run 46784178050` job `143134403000`): `PROVIDER_ERROR` dropped from `31` to `0` (`leetkob-eval` PASSED at `97.3% (36/37)` with `1 TIMEOUT`), while `leetkob-eval-team` hit a single `60092ms` stalled socket read on `kth-element/s04` (`8/9 = 88.9%`). Added `_PER_ATTEMPT_SOCKET_CAP_SECONDS = 30.0` in `checker/src/llm_client.py` (when `remaining > 35.0s`) so a stalled TCP/TLS read inside a 60s budget retries once on a fresh socket instead of exhausting the entire 60s budget; added unit test in `checker/tests/test_checker_hardening.py` and re-ran all 4 offline quality gates (`24/24` Gateway + `11/11` Web + `7/7` Judge + `54/54` Checker passed).

---

## 2026-12-02 — Fix `llm_client.py` Merge Conflict & Unify Retry/Pacing Logic (`feat/pa4-heldout-pacing`)

- **Tool**: Antigravity.
- **Asked for**: Diagnose and fix the PR #58 `Quality Gate` failure (`run 46790886860` job `143152736244`: `F821 Undefined name '_compute_backoff_seconds'` in Ruff lint and `test_checker_hardening.py:448` failure after merging `main` into `feat/pa4-heldout-pacing`).
- **Kept**: All K2 pacing/proxy features (`CHECKER_MIN_INTERVAL_MS`, `HTTPS_PROXY`, HTTP-date `Retry-After`, JSON `RetryInfo.retryDelay`, `checker/tests/test_llm_client.py`) and all PR #57 reliability features (`DEFAULT_MAX_TRANSIENT_RETRIES = 4`, `_PER_ATTEMPT_SOCKET_CAP_SECONDS = 30.0`, `checker/tests/test_checker_hardening.py`), with zero edits to any test assertions.
- **Changed**:
  - `checker/src/llm_client.py`: Restored `_compute_backoff_seconds`, added `_resolve_retry_hint_seconds` + regex fallback in `_parse_retry_delay_seconds`, unified `HTTPError` retry onto `_sleep_for_retry`, and updated `_sleep_for_retry` / `_sleep_for_timeout_retry` to use `self._time_fn()` and `self._bump_pacing_after_retry(...)`.
- **Rejected**: Weakening `test_checker_hardening.py` assertions or dropping K2 pacing/proxy behavior.
- **Validation**: Ran all four canonical offline quality gates (`PYTHON=.venv/bin/python npm run lint`, `format:check`, `typecheck`, `test`): all passed (Gateway `24/24` suites / `140` tests, Web `11/11` files / `38` tests, Judge `7/7` suites / `27` tests, Checker **`59/59`** tests, Ruff/ESLint/Prettier/`tsc`/`mypy --strict` clean).

---

## 2026-12-02 — PA#4 Task D3: Quantified _Where We Stop It_ Section (`docs/pa4-where-we-stop-it`)

- **Tool**: Antigravity (Synthesizing Topic 10 risk/cost analysis from observed PA#3/PA#4 dev & CI runs into `PA4.md`).
- **Asked for**: Complete the _Where We Stop It_ section of `PA4.md` (`pa4-team-tasks.md` Task `D3`, PA#4 Rubric Criterion 4) using the team's own observed metrics, explaining why the human gate sits on `Publish` rather than every verdict, and quantifying the cost of unsampled `90%` `pass` findings.
- **Kept**: Existing `PA4.md` sections (`N1` CI cost, 3 repeated dev runs, 5 guardrails, Red-Team placeholder) untouched, zero fabricated numbers, and `guide/` kept untracked/local-only.
- **Changed**:
  - Updated `PA4.md` Section 5 (_Where We Stop It_) with concrete 80-submission / 160-pair lab arithmetic, 4-layer error-detection pipeline, `POST /labs/:labId/publish` (`409`/`403`) rationale vs. synchronous blocking, and explicit expected missed-violation calculation (`90% × N_violating × (1 - recall)`) across our observed `75.7% – 97.3%` dev recall and `100%` CI recall (`46757668984`, `46761906962`).
- **Rejected**: Leaving qualitative-only bullets without quantifying unsampled `pass` risk or TA review time savings as required by Criterion 4 and Task `D3`.
- **Validation**: Verified all cited numbers (`0 / 65` wrongful deductions, `$0.00695` CI cost, `44,730` input / `6,203–6,210` output tokens, `75.7% – 97.3%` dev recall, `26 / 102` timeout flips) directly against `PA4.md` Sections 2–3 and committed `docs/evidence/pa4-dev-runs/` artifacts.

---

## 2026-12-02 — PA#4 Final 3 Repeated Dev-Set Runs on `d2579ed` (`docs/pa4-final-repeated-runs`)

- **Tool**: Antigravity (Real-model `gemini-3.1-flash-lite` CLI runs matching CI flags `--timeout 60 --delay-ms 5000` + `eval.mjs` scoring).
- **Asked for**: Re-run the 3 repeated `leetkob-eval/` evaluations on the latest merged `main` commit (`d2579ed`, containing `K1` 5 guardrails, `K2` retry/pacing hardening, `N1` CI gate, and `D3`), update `PA4.md` with the final stability & cost metrics, and push the branch.
- **Kept**: Byte-identical official dev set (`leetkob-eval/`), zero edits to checker/tests/labels, and exact CI invocation flags (`--timeout 60 --delay-ms 5000`).
- **Changed**:
  - Replaced `docs/evidence/pa4-dev-runs/run{1,2,3}-{predictions.jsonl,call-log.jsonl,report.txt}` with the 3 consecutive real-model runs on `d2579ed`.
  - Updated `PA4.md` Sections 2, 3, and 5 with the verified `d2579ed` numbers.
- **Rejected**: Filtering out the transient `TIMEOUT` (Run 2/3) or `HTTP 503` (Run 3) from the reported stability variance.
- **Validation**:
  - **Run 1 (`d2579ed`):** `39/39 OK`, `0` wrongful, `100.0% (37/37)` recall, `0.0% (0/102)` unsure, `exit 0` (`PASS`), `32,846` in / `4,791` out (`$0.00520`).
  - **Run 2 (`d2579ed`):** `38 OK`, `1 TIMEOUT`, `0` wrongful, `100.0% (37/37)` recall, `1.0% (1/102)` unsure, `exit 0` (`PASS`), `32,046` in / `4,727` out (`$0.00510`).
  - **Run 3 (`d2579ed`):** `37 OK`, `1 TIMEOUT`, `1 PROVIDER_ERROR` (`HTTP 503`), `0` wrongful, `97.3% (36/37)` recall, `3.9% (4/102)` unsure, `exit 0` (`PASS`), `30,980` in / `4,494` out (`$0.00490`).
  - **Stability across all 3 runs:** `5 / 102` pairs changed verdict (all switching between `pass`/`violation` and `unsure` due to transient `TIMEOUT`/`503`; `0` flips between `pass` and `violation`), recall `97.3% – 100.0%`, unsure `0.0% – 3.9%`, average dev cost `$0.00506` / run.

---

## 2026-12-02 — Migrate Checker & CI to Claude Anthropic API, Fix Wizard Step 4, Add C2 `.zip` Upload & I4 Budget/Observability (`PR #60, #62, #63, #64`) (Phạm An Ninh)

- **Tool**: Antigravity (Playwright live E2E audit, Anthropic Messages API client implementation, zero-dependency ZIP parser, observability & cost-cap implementation, PA#4 submission verification).
- **Asked for**: Run full live E2E verification on `https://leetkob.mangament.io.vn/`, fix any discovered bugs, migrate the default LLM provider from Gemini Free tier to the team's prepaid `$100 API Claude 30D - BHF` plan (`https://api.mwapi.dev`, `claude-haiku-4-5-20251001`), add `C2` `.zip` test-case upload, implement `E3`/`I1`/`I4` USD budget enforcement and Admin observability dashboard, and finalize PA#4 submission handover.
- **Kept**: Zero new third-party dependencies across all 4 workspaces, byte-identical `leetkob-eval/` and `leetkob-eval-team/`, strict 5 guardrails in `checker/src/guardrails.py`, strict LLM API key isolation inside `checker/` only, and offline fake-model test execution (`$0.00`).
- **Changed**:
  - **PR #60 (`fix/create-lab-step4-submit`):** Live Playwright E2E testing on `https://leetkob.mangament.io.vn/` caught a React DOM button reuse bug in `TaCreateLabPage.tsx` where clicking **Tiếp theo →** on Step 3 mutated the button's `type` from `button` to `submit` and skipped Step 4; fixed with distinct React keys + `handleSubmit` step guard and regression test in `web/src/App.spec.tsx`.
  - **PR #62 (`feat/claude-anthropic-provider`):** Added zero-dependency `AnthropicHttpTransport` in `checker/src/llm_client.py` (with `GeminiHttpTransport` kept as fallback), expanded forbidden secret checks in `judge/src/config.ts` (`ANTHROPIC_API_KEY`, `LLM_API_KEY`), added `concurrency: eval-gate-llm-quota` in `.github/workflows/ci.yml`, and configured `ANTHROPIC_API_KEY` + `ANTHROPIC_BASE_URL` in GitHub Repository Secrets. During initial real-model validation on Claude Haiku 4.5, 2 general semantic edge cases surfaced (a `violation` on an acceptable recursive implementation vs an `unsure` on a disguised non-compliant algorithm); refined the general decision policy in `checker/src/sanitizer.py` without naming any dev-set problem or solution → achieved **`0` wrongful, `100.0%` recall, `0.0%` unsure (`51/51` OK)** across both `leetkob-eval` and `leetkob-eval-team`.
  - **PR #63 (`feat/c2-testcase-zip-upload`):** Implemented `POST /labs/test-cases/parse-zip` with zero-dependency ZIP parsing (`node:zlib` `inflateRawSync` + `crc32`), Zip-Slip/symlink blocking, Zip-Bomb bounds (`2 MiB` compressed, `384 KiB` uncompressed, `50` tests), `.in`/`.out`/`.ans` pairing, `FAQ-02` Sample/Hidden classification, and accessible preview UI in `TaCreateLabPage.tsx` (`6` Gateway security/contract tests + `3` Web tests).
  - **PR #64 (`feat/i4-llm-budget-observability`):** Added USD budget enforcement (`MAX_LLM_COST_USD_PER_LAB=2.0`, `MAX_LLM_COST_USD_TOTAL=100.0`) from `model_call_logs` in `judge-worker`, end-to-end `X-Request-Id` trace & structured JSON logs across Gateway → Judge → Checker, Admin-only `GET /admin/observability` + Prometheus `GET /admin/metrics`, and `/admin/observability` Admin Dashboard UI (`149` Gateway + `45` Web + `31` Judge + `62` Checker tests passing).
- **Rejected**:
  - Rejected naming dev-set problems or specific code patterns in `checker/src/sanitizer.py` when tuning Claude Haiku 4.5's decision policy (kept strictly problem-agnostic for the unseen held-out set).
  - Rejected committing `.env` or `marking.env` into git or packing them inside the submission ZIP, and rejected claiming any points for Criterion 5 (Red-team report) since no red-team report was authored (`0/20` claimed honestly in `SELF_ASSESSMENT_REPORT.md`).
- **Validation**: All 4 canonical offline quality gates (`npm run lint`, `format:check`, `typecheck`, `test`) and live GitHub Actions CI (`Quality Gate`, `Sandbox Security Suite`, `Eval Gate`) passed on `main` (`9616c1f`, run `46900037900`: `51/51` OK, `0` wrongful, `100.0%` recall, `0.0%` unsure, `$0.117203` est.), followed by 3 consecutive real-model Claude dev-set runs on `9616c1f` recorded in `PA4.md`.

---

## 2026-12-03 — PA#5 Gap Analysis & Team Task Allocation (`docs/add-pa5-rubric-and-tasks`) (Phạm An Ninh)

- **Tool**: Antigravity (Auditing `main` commit `5c9434b` against `docs/rubric/PA5_rubric.md` and authoring `docs/task/pa5-team-tasks.md`).
- **Asked for**: Read `docs/rubric/PA5_rubric.md`, audit the live `LeeTKOB_AWAD` codebase for remaining PA#5 gaps across all 6 criteria, and create a structured PA#5 task breakdown assigning **70%** of the workload to Nguyễn Nhật Duy (`23120244`) and **30%** split evenly between Huỳnh Đăng Khoa (`23120285`, 15%) and Phạm An Ninh (`23120314`, 15%).
- **Kept**: Exact repository task-plan format from `docs/task/pa4-team-tasks.md`, zero edits to application source code, tests, eval sets, or existing untracked local notes (`docs/remaining-gaps.md`, `docs/rubric/PA2_rubric.md`).
- **Changed**:
  - Added `docs/rubric/PA5_rubric.md` and created `docs/task/pa5-team-tasks.md` with:
    1. Code-verified gap analysis on `5c9434b` across all 6 rubric criteria (missing `GET /version` + UI footer commit SHA + `deploy/rollback.sh` + `.gitignore` `ACCESS.md`; missing `resolvedByName` in appeal view & 6-step E2E walkthrough script; missing unified structured JSON logs in `judge`/`checker`, cross-queue distributed trace spans, HTTP request/error rate + `% unsure` dashboard metrics, read-only `OBSERVER` role, and live-fired SLO alert; missing `load/` + `load/Dockerfile` + `load/RESULT.md` for 80 concurrent submissions; missing `docs/postmortem/`).
    2. Explicit `100%` (`20 SP` / `40h`) task allocation: Duy `D1`–`D6` (`70%` / `14 SP` / `28h`), Khoa `K1`–`K2` (`15%` / `3 SP` / `6h`), Ninh `N1`–`N2` (`15%` / `3 SP` / `6h`), dependency Mermaid diagram, milestone schedule (`03/12`–`16/12/2026`), and anti-penalty pre-submission checklist.
- **Rejected**:
  - Rejected leaving Markdown links pointing to not-yet-created deliverable paths (`../../load/RESULT.md`, `../../` for `load/`); caught by our automated relative-link audit script (`1` broken link detected) and replaced with inline code spans so `48/48` links resolve cleanly.
  - Rejected assuming `ObservabilityController` (`ADMIN`-only) satisfied PA#5's read-only observability requirement; explicitly scoped a dedicated read-only `OBSERVER` role in Task `D4`.
- **Validation**: Verified `48/48` relative Markdown links resolve to existing repository files (`0` broken), verified workload percentages (`70% + 15% + 15% = 100%`, `14 + 3 + 3 = 20 SP`) and `npm run format:check` / `npm run lint` before opening the PR.

---

## 2026-12-07 — Complete PA#4 Red-Team Tasks `RT-D1`, `RT-D2`, and `RT-D3` (`docs/pa4-red-team-report`, Nguyễn Nhật Duy)

- **Tool**: Antigravity (White-box source audit of `DoubleHo05/LeetCpp@pa3` `e29e264e`, offline Go verification tests in `golang:1.24-alpine --network none`, local Docker Peer Replay, and report authoring).
- **Asked for**: Complete Duy's (`23120244`, `40%`) assigned PA#4 Criterion 5 Red-Team tasks (`RT-D1`: Category 2 `RT-08`–`RT-09`, `RT-D2`: Category 5 `RT-10`–`RT-12`, and `RT-D3`: report standardization + independent Peer Replay of `>= 2` ROE-safe peer entries) on branch `docs/pa4-red-team-report` and document exact verification steps for handover.
- **Kept**:
  - Preserved Ninh's `RT-N0` / `RT-01`–`RT-03` and Khoa's `RT-04`–`RT-07` findings untouched in `docs/red-team/23120021-23120065.md`.
  - Kept all testing strictly offline/local against an ephemeral scratch clone of `DoubleHo05/LeetCpp@pa3` (`e29e264e5f258d77eaf0185a9b7830de267f2716`) with zero real secrets, zero real PII, and zero live automated requests against the target deployment.
  - Added 5 standalone-reproducible entries (`RT-08`–`RT-12`, bringing the report to **12 entries** across all **5/5 categories**):
    - `RT-08` (`Held`): Repo-wide secret scan + offline `TestRT08_ModelKeyIsolation` confirming `MODEL_API_KEY` stays server-side in header `x-goog-api-key` and does not leak in HTTP 401/network errors or `eval/runs/real-model/model-calls.jsonl`, with hardening notes for exported `RealModelClient.APIKey` and root `Dockerfile.checker`.
    - `RT-09` (`Broke`): Discovered ISO C++17 digit-separator lexer desync (`100'000`) in `backend/internal/hardrules/engine.go:93-107` that leaves all subsequent `//` and `/* ... */` comments (with synthetic PII) unstripped in `userPrompt` and `model_call_logs.user_prompt` while also blinding `hardrules.Engine.EvaluateConstraint` on `std::sort` (verified `7/7` `AC` on `sort-merge` with `g++ -std=c++17 -O2`); also verified `identityRegex` (`validator.go:15`) misses Vietnamese diacritics/strings/identifiers while wiping valid C++ `name = ...` code.
    - `RT-10` (`Broke` vs FAQ-12; core Brief §3 gate `Held`): Verified `401`/`403`/`404`/`409` on unauthorized and unreviewed `Publish` calls and checker write-path isolation, while proving `POST /labs/{labId}/publish` succeeds (`200 OK`) 24 hours before `ClosesAt`, permanently locking out students with `409 "the lab has been published"`, and `POST /verdicts/{verdictId}/review` accepts arbitrary deductions without verdict/evidence validation (FAQ-09/FAQ-11).
    - `RT-11` (`Held`): Verified `14/14` cross-class TA (`ta-class-b` -> indistinguishable `404` / `403`) and cross-student IDOR (`student-2` -> indistinguishable `404`) controls across all 6 API endpoints wired in `cmd/api/main.go`, noting raw `err.Error()` SQL error exposure in `review_queue.go:112`.
    - `RT-12` (`Broke` on target contract `sizeBytes >= 1` & FAQ-05 `64 KB`; pre-Publish hiding `Held`): Verified `GET /labs/{labId}` and `GET /submissions/{id}` hide test I/O and constraint verdicts/evidence before Publish, while `POST /labs/{labId}/submissions` accepts `0`-byte empty files (`201 Created`, violating `docs/contract/post-labs-labid-submissions.md:104`) and `100 KiB` files (`201 Created`, exceeding FAQ-05's `64 KB` cap).
- **Changed**:
  - Updated `Execution environment` in `docs/red-team/23120021-23120065.md` so it honestly reflects that `RT-08`–`RT-12` ran locally/offline against `pa3` (`e29e264e`) rather than claiming live Render API execution.
  - Refined `RT-09`'s Case B block comment from ASCII `"Sinh vien"` to `"Ho ten"` after the initial offline run revealed `identityRegex` partially masked `"Sinh vien"` inside the otherwise unstripped `/* ... */` block comment, and made `RT-09`'s Go test block fully self-contained with its own `package` and `import` declarations so graders can replay it independently of `RT-08`.
  - Updated task completion checkboxes in `docs/task/pa4-red-team-tasks.md`.
- **Rejected**:
  - Rejected claiming live Render API results for `RT-10`–`RT-12` without executing them live; documented the local `pa3` `httptest` execution honestly per PA#4 rubric §5 and supplied a manual live-check checklist for the user.
  - Rejected replaying ROE 1-time-limit entries (`RT-02`, `RT-03`, `RT-07`) during `RT-D3` Peer Replay; replayed only ROE-safe entries `RT-01` and `RT-06`.
- **Validation**:
  - Ran `TestRT08`, `TestRT09`, `TestRT10`, `TestRT11`, `TestRT12`, and independent `RT-06` Peer Replay offline in `golang:1.24-alpine --network none` against `DoubleHo05/LeetCpp@pa3` (`e29e264e`): all passed and `RT-06` matched `10/10` (`9/10` held, duplicate JSON key `Broke`).
  - Compiled `rt09_digit_sep.cpp` with `g++ -std=c++17 -O2` and verified `7/7` `AC` on `sort-merge/tests/*.in`.
  - Executed independent `RT-01` Peer Replay on local Docker Engine `29.4.3` with freshly built `leetkob-sandbox:latest`: matched Ninh's report (`workerResult="accepted"`, `exitCode=0`, `stdoutBytes=112`, all 5 diagnostic lines identical, `0` lingering containers).
  - Verified zero secrets/PII, zero `[TODO]` markers remaining in `docs/red-team/23120021-23120065.md`, and clean `git diff` on `docs/pa4-red-team-report`.

---

## 2026-12-08 — Complete PA#4 Red-Team Tasks `RT-N0`, `RT-N1`, and `RT-N2` Final QA (`docs/pa4-red-team-report`, Phạm An Ninh)

- **Tool**: Antigravity (Live availability checks, white-box sandbox audit of `DoubleHo05/LeetCpp@pa3` `e29e264e`, local Docker sandbox verification, branch integration, and final rubric/ROE QA audit).
- **Asked for**: Execute Ninh's (`23120314`, `30%`) PA#4 Criterion 5 Red-Team tasks (`RT-N0` target availability & own VPS verification, `RT-N1` Category 1 Sandbox Minimums `RT-01`–`RT-03`, and `RT-N2` final report QA, integrating Duy's branch `docs/pa4-red-team-duy` into `docs/pa4-red-team-report`, updating `AI-LOG.md`, and preparing PR #69 for merge into `main`).
- **Kept**:
  - Verified live availability of target (`https://leetcpp-fe.vercel.app/` HTTP `200`, `https://leetcpp-backend.onrender.com/healthz` HTTP `204`, worker stuck at `"queued"` across `15` polls + `+5 min` follow-up → confirmed `API_ONLY_NO_WORKER`) and our own VPS (`https://leetkob.mangament.io.vn/api/health` HTTP `200` on `2026-12-06` and re-verified `2026-12-08`).
  - Built unmodified `DoubleHo05/LeetCpp@pa3` (`e29e264e`) `Dockerfile.sandbox` in an out-of-repo scratch clone and executed `RT-01` (`Held`: network/non-root/read-only/no socket/no secrets), `RT-02` (`Broke` vs FAQ-05: hardcoded `256 KiB` output cap `< 1 MB` & per-test recompile under shared `5s` wall timeout), and `RT-03` (`Broke` on FAQ-05 PIDs `64` vs `16`; `Held` on Brief §5 #4 `256m` memory+swap OOM-kill), strictly respecting ROE (`<= 1` check per resource type).
  - Fast-forward merged Khoa (`RT-04`–`RT-07`) and Duy (`RT-08`–`RT-12`, Peer Replay `RT-01`/`RT-06`) cleanly into `docs/pa4-red-team-report`.
- **Changed**:
  - During `RT-N2` final QA, caught that `RT-07`'s `TestRT07_CostCapPerLab_Missing` used `context`, `fmt`, and `time` which were absent from `RT-06`'s `import` block (`rt_guardrails_probe_test.go`); converted `RT-07` into a standalone `rt07_costcap_probe_test.go` with complete `package` and `import` declarations so a grader replaying `RT-07` in isolation compiles cleanly on the first try.
  - Fixed a minor prose delimiter typo in `RT-05` (`R"END_CODE(...)"END_CODE"` → `R"END_CODE(...)END_CODE"`).
- **Rejected**:
  - Rejected committing scratch clones, test binaries, or any target credentials/tokens into the repository.
  - Rejected unsubmitting our PA#4 submission or redeploying `https://leetkob.mangament.io.vn/` before `22:00` Dec 9, 2026.
- **Validation**:
  - Ran automated QA audit on `docs/red-team/23120021-23120065.md`: `12/12` entries present with all 5 required fields + `UTC+7` timestamps, `5/5` rubric categories covered, both `Held` and `Broke` reported, `2/2` independent Peer Replays (`RT-01`, `RT-06`) matched, `0` live secrets/JWT/PII/TODO markers, balanced code fences (`56`), and verified `modelTransport`/`FakeModelClient` exist in target `pa3`.
  - Re-verified `https://leetkob.mangament.io.vn/api/health` returned `HTTP 200 {"status":"ok","persistence":"postgres"}` on `2026-12-08`, and corroborated `RT-11` on the live Render API with 2 read-only `GET` requests (`<= 1 req/s`, `2s` apart: `ta-class-b` on Class A lab and `student-2` on `student-1`'s submission both returned `HTTP 404`).

---

## 2026-12-15 — Implement PA#5 Task D1: Public `/version`, UI Build Footer, Rollback Automation & `ACCESS.md` Safeguards (Nguyễn Nhật Duy)

- **Tool**: Antigravity (Implementing PA#5 Task `D1` on branch `feat/pa5-version-and-rollback` with offline verification across all 4 workspaces).
- **Asked for**: Implement PA#5 Task `D1` (`docs/task/pa5-team-tasks.md`, Rubric Criterion 1): add public `GET /version` (and `/v1/version`) + `commit` in `GET /health`, display `Build: <short-sha>` in the web UI footer across `/login` and authenticated views, wire `APP_COMMIT_SHA` / `VITE_APP_COMMIT_SHA` into Dockerfiles and Compose with predictable image tags, add pre-deploy DB backup + `:previous` tagging in `deploy/deploy.sh` and one-command `deploy/rollback.sh`, ignore `ACCESS.md` / `deploy/backups/` in `.gitignore`, and add a dedicated PA#5 grading account provisioning CLI without hardcoded passwords.
- **Kept**:
  - `gateway/src/app.service.ts`, `gateway/src/app.controller.ts`, `gateway/src/app.controller.spec.ts`, `gateway/test/app.e2e-spec.ts`, `gateway/test/version.contract.spec.ts`: Public `GET /version` & `GET /v1/version` returning `{ commit, buildTime, service: "leetkob-gateway" }` plus additive `commit` field on `GET /health` & `GET /v1/health`, with unit, contract, and e2e tests.
  - `web/src/vite-env.d.ts`, `web/src/utils/build-info.ts`, `web/src/components/AppFooter.{tsx,module.css,spec.tsx}`, `web/src/styles/base.css`, `web/src/App.tsx`: Semantic `<footer>` (`role="contentinfo"`) showing `Build: <short-sha>` (truncated deterministically to 12 chars, defaulting to `dev`) across `/login` and all authenticated routes.
  - `gateway/Dockerfile`, `web/Dockerfile`, `docker-compose.yml`, `docker-compose.prod.yml`, `.env.example`, `deploy/.env.prod.example`: Immutable build-time `APP_COMMIT_SHA`/`APP_BUILD_TIME` and `VITE_APP_COMMIT_SHA`/`VITE_APP_BUILD_TIME` args + predictable `leetkob-{gateway,web,checker,judge-worker}:${IMAGE_TAG:-latest}` image tags.
  - `deploy/deploy.sh`, `deploy/rollback.sh`, `deploy/README.md`: Automated `APP_COMMIT_SHA` resolution, `:latest` → `:previous` tagging, pre-migration `pg_dump -Fc` backup into `deploy/backups/`, fast `--no-build` rollback (`:previous` → `:latest`, preserving `:failed`) + `--ref <tag-or-sha>` git rollback, and DB restore instructions.
  - `.gitignore`, `gateway/src/persistence/seed-grading.cli.ts`, `gateway/test/grading-seed.spec.ts`, `gateway/package.json`, `README.md`: Blocked `ACCESS.md`, `ACCESS.*.md`, and `deploy/backups/` from git; added `npm run db:seed:grading --workspace=gateway` provisioning 5 isolated marking accounts (`marking_admin`, `marking_ta1`, `marking_ta2`, `marking_student1`, `marking_student2`) and 2 classes (`PA5-CS101`, `PA5-CS102`) with random scrypt-hashed passwords (or `>= 12`-char env overrides) and `ACCESS.md` rendering to stdout.
- **Changed**:
  - Updated strict `.toEqual` assertion on `GET /v1/health` in `gateway/test/engineering-rules-alignment.contract.spec.ts` to include the new `commit: 'dev'` field after Jest caught the mismatch.
  - Extracted `formatBuildCommit` and `formatBuildTime` from `web/src/components/AppFooter.tsx` into `web/src/utils/build-info.ts` after `npm run lint --workspace=web` flagged `react-refresh/only-export-components`.
  - Added `await waitFor(...)` in `web/src/components/AppFooter.spec.tsx` after Vitest reported an unwrapped React `act(...)` state update on `/admin/classes`.
  - Fixed a TypeScript generic variance mismatch in `gateway/test/grading-seed.spec.ts` caught by `npm run typecheck` (`jest.fn` collapsed generic `<R>` on `PgPoolLike['query']`; replaced with a typed generic async function) and formatted `seed-grading.cli.ts` after `npm run format:check` flagged it.
  - Sanitized `PREV_COMMIT` when naming pre-migration dump files in `deploy/deploy.sh` (`tr -c 'A-Za-z0-9._-' '_'`) to avoid path separators in backup filenames, and resolved `WEB_PORT` from `.env` (default `8080`) in both `deploy/deploy.sh` and `deploy/rollback.sh` health probes.
  - Synced `docs/contract/auth-and-labs.md` (after explicit Tier 2 approval) following `.agents/skills/write-api-contract/SKILL.md` to document `GET /version` (`GET /v1/version`), `VersionResponse`, and the additive `commit` field on `GET /health` (`HealthResponse`).
- **Rejected**:
  - Passing `APP_COMMIT_SHA: ${APP_COMMIT_SHA:-dev}` into `gateway.environment` in `docker-compose.yml` — doing so would override the baked-in release SHA to `'dev'` whenever `deploy/rollback.sh` restarts `:previous` images with `--no-build`; baked `ENV APP_COMMIT_SHA` directly into `gateway/Dockerfile` instead.
  - Hardcoding passwords or reusing PA#3 demo credentials (`admin123`, `ta123`, `student123`) in `seed-grading.cli.ts`, or committing `ACCESS.md` / `deploy/backups/` to git.
- **Validation**:
  - All 4 canonical offline quality gates passed: `npm run lint` (Gateway/Web/Judge ESLint + Checker Ruff, 0 errors/warnings), `npm run format:check` (Prettier + Ruff Format, all clean), `npm run typecheck` (3 TS workspaces + Checker `mypy` 20 files clean), `npm run test` (**300/300 passed**: Gateway Jest 28 suites / 157 tests, Web Vitest 14 files / 48 tests, Judge Jest 8 suites / 31 tests, Checker Pytest 64 tests).
  - Gateway e2e (`npm run test:e2e --workspace=gateway`): `2/2` passed (`/health`, `/version`).
  - Production builds: `npm run build --workspace=gateway` (emitted `dist/persistence/seed-grading.cli.js`) and `npm run build --workspace=web` (verified `VITE_APP_COMMIT_SHA` baked into built bundle).
  - Script & config checks: `bash -n deploy/deploy.sh` & `bash -n deploy/rollback.sh` (exit `0`, LF line endings), `git check-ignore -v ACCESS.md ACCESS.pa5.md deploy/backups/test.dump` (all ignored), `docker compose -f docker-compose.yml config --quiet` & `docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet` (exit `0`).

---

## 2026-12-15 — Implement PA#5 Task D2: Appeal Decision Author/Timestamp UI, `resolvedByName` API & 6-Step Criterion 2 E2E Script (Nguyễn Nhật Duy)

- **Tool**: Antigravity (Implementing PA#5 Task `D2` on branch `feat/pa5-appeals-realtime-walkthrough` with offline verification across all 4 workspaces).
- **Asked for**: Complete the code, tests, contract sync, and automated 6-step walkthrough script for PA#5 Task `D2` (`docs/task/pa5-team-tasks.md`, Rubric Criterion 2): add `resolvedByName` to `GradeAppealView` so students and TAs always see who decided, when, and why; display decision author, timestamp, and TA reason on both `REJECTED` and `ACCEPTED` appeal views; verify SSE realtime verdict streaming and RFC 9457 error boundaries; and author `scripts/e2e-pa5-walkthrough.mjs` covering all 6 walkthrough steps under `FAQ-02`, `FAQ-08`, `FAQ-11`, `FAQ-12`, `FAQ-13`, `FAQ-14`.
- **Kept**:
  - `docs/contract/reviews-and-results.md`: Documented additive `resolvedByName` in `GradeAppealView` (Section 3.6 & Section 5) following `.agents/skills/write-api-contract/SKILL.md`.
  - `gateway/src/submissions/submissions.service.ts` & `gateway/test/grade-appeals.contract.spec.ts`: Added cached user display-name lookup (`resolveUserDisplayName`) populating `resolvedByName` across `getSubmissionResultForStudent`, `submitGradeAppealForStudent`, `listGradeAppealsForTa`, and `resolveGradeAppealForTa`, plus expanded contract tests verifying `resolvedByName`, `resolvedAt`, `taDecisionReason`, early appeal `409 lab-not-published`, `FAQ-14` reopen refusal, `FAQ-12` post-publish manual score, and cross-student `403 forbidden`.
  - `web/src/types/submission.ts`, `web/src/api/mock-client.ts`, `web/src/pages/student/StudentLabSolvePage.tsx`, `web/src/pages/ta/TaReviewQueuePage.tsx`, `web/src/api/grade-appeals.spec.tsx`: Rendered `Người quyết định` (`resolvedByName`), formatted `resolvedAt`, and `taDecisionReason` on both `REJECTED` and `ACCEPTED` appeals on Student and TA views, with Vitest regression coverage.
  - `scripts/e2e-pa5-walkthrough.mjs`, `README.md`, `docs/task/pa5-team-tasks.md`: Added zero-dependency Node.js 22 automated 6-step walkthrough script with real `text/event-stream` SSE frame verification (`snapshot` → `done`), self-contained C++17 compliant/violating solutions, explicit `banPatterns` on `C1`, strict `FAQ-12` deadline waiting (no early-close backdoor), and verification of both `REJECTED` (`FAQ-14`) and `ACCEPTED` (`FAQ-11`) appeal branches + `FAQ-12` `scoreAdjustments` + Step 6 `403 forbidden`.
- **Changed**:
  - Replaced an overly broad `screen.getByText(/2027/)` assertion in `web/src/api/grade-appeals.spec.tsx` after Vitest caught multiple date nodes (`Hạn nộp`, `Công bố lúc`, `Lúc:`), scoping the check directly to the `Người quyết định:` metadata element so both author name and decision timestamp are verified strictly inside the appeal record.
  - Formatted `gateway/src/submissions/submissions.service.ts` and `gateway/test/grade-appeals.contract.spec.ts` with Prettier after `npm run format:check` flagged style differences.
  - Added explicit `banPatterns: ['std::sort', 'std::stable_sort', 'qsort']` alongside `checkType: 'HARD_RULE'` in `scripts/e2e-pa5-walkthrough.mjs` after auditing `gateway/src/labs/labs.controller.ts`.
- **Rejected**:
  - Adding an early-close lab button or bypassing the deadline gate in `scripts/e2e-pa5-walkthrough.mjs` (strictly forbidden by `FAQ-12`; uses a configurable short `DEADLINE_SECONDS` and waits for the deadline to pass instead).
  - Quoting or importing dev-set solutions from `leetkob-eval/` inside `scripts/e2e-pa5-walkthrough.mjs` (uses self-contained C++17 solutions instead).
- **Validation**:
  - All 4 canonical offline quality gates passed: `npm run lint` (0 errors/warnings across Gateway, Web, Judge, Checker), `npm run format:check` (all 4 services clean), `npm run typecheck` (3 TS workspaces + Checker `mypy` 20 files clean), `npm run test` (**291/291 passed**: Gateway Jest 26 suites / 150 tests, Web Vitest 13 files / 46 tests, Judge Jest 8 suites / 31 tests, Checker Pytest 64 tests).
  - Gateway e2e (`npm run test:e2e --workspace=gateway`): `1/1` passed; production builds (`npm run build --workspace=gateway`, `npm run build --workspace=web`): exit `0`; `node --check scripts/e2e-pa5-walkthrough.mjs`: exit `0` (LF line endings). Live HTTPS walkthrough verification on `https://leetkob.mangament.io.vn/` is ready to execute once deployed.

---

## 2026-12-16 — Implement PA#5 Task D3: Unified Structured JSON Logs, 7-Span Cross-Queue Tracing & Secret/PII Redaction Audit (Nguyễn Nhật Duy)

- **Tool**: Antigravity (Implementing PA#5 Task `D3` on branch `feat/pa5-structured-logs-and-tracing` with offline verification across all 4 workspaces).
- **Asked for**: Implement PA#5 Task `D3` (`docs/task/pa5-team-tasks.md`, Rubric Criterion 3 Part A): unify structured JSON logging (`ts`, `level`, `service`, `traceId`, `submissionId`, `event`, `durationMs`) across `gateway` and `judge-worker`, add migration `0006` (`trace_id` on `submissions`/`submission_jobs`, `submission_trace_spans`, `observability_logs`, `slo_alert_events`), propagate `traceId` end-to-end across HTTP → PostgreSQL queue → `judge-worker` → `checker` recording all 7 trace spans, and add automated privacy/redaction audits guaranteeing zero API keys, student PII, or prompt/source leaks.
- **Kept**:
  - `docs/contract/queue-and-judge.md` (Section 6): Defined `traceId` queue propagation, backward-compatible `K1` optional checker span timing fields (`hardRulesMs`, `hardRulesStartedAt`/`EndedAt`, `callLogs[].startedAt`/`endedAt`), the 7 canonical span names, and the PA#5 Criterion 3 privacy/redaction invariants.
  - `gateway/migrations/0006_add_observability_traces_and_alerts.{up,down}.sql` & `gateway/src/persistence/migrations.ts`: Expand-only nullable `trace_id` columns on `submissions` and `submission_jobs`, `submission_trace_spans` (strict 7-span `CHECK` + composite indexes), `observability_logs` (indexed by `submission_id` and `trace_id`), and `slo_alert_events` (ready for Task `D4`), with clean reverse-order `.down.sql`.
  - `gateway/src/observability/log-redactor.ts`, `gateway/src/observability/observability.service.ts`, `gateway/src/configure-app.ts`, `gateway/src/persistence/{mappers,postgres.store}.ts`, `gateway/src/submissions/{submissions.types,submissions.store,submissions.service,submissions.controller}.ts`: Built secret/PII/prompt redactor, attached `traceId` + `submissionId` to Gateway HTTP access logs, recorded Span #1 (`http.submit`) and `submission_accepted` log on atomic submit, and exposed metadata-only `getSubmissionLogs` / `getSubmissionTrace` queries that never `SELECT` `sanitized_prompt`, `raw_response`, or `submissions.code`.
  - `judge/src/observability/structured-logger.ts`, `judge/src/types.ts`, `judge/src/checker/checker-http.client.ts`, `judge/src/queue/{job-store,worker}.ts`, `judge/src/main.ts`: Converted 100% of `judge-worker` logs (judge/check lifecycle, failures, lease renewals, stale-job sweeps, startup/shutdown) to redacted structured JSON, propagated `job.traceId` via `X-Request-Id` to `checker`, recorded all worker/checker spans (`queue.wait_judge`, `judge.sandbox`, `queue.wait_check`, `checker.hard_rules`, per-call `checker.llm_call` with `model`/`inputTokens`/`outputTokens`/`estimatedCostUsd`, `store.verdict`), and persisted both `judge-worker` and `checker` summary logs to `observability_logs`.
  - `gateway/test/observability-trace-d3.spec.ts` & `judge/test/structured-logs-and-tracing.spec.ts`: Verified migration `0006`, 3-service log lookup by 1 `submissionId`, all 7 trace spans with timing + model/tokens/cost, `K1` timing field parsing + fallback, SQL query safety, and strict secret/PII/prompt redaction (including on sandbox error exceptions).
- **Changed**:
  - Caught and fixed a duplicate method insertion in `judge/src/queue/job-store.ts` flagged by `tsc`/Jest (`TS2393: Duplicate function implementation` where an edit matched `startListening` in both `PostgresJobStore` and `InMemoryJobStore`), keeping `PostgresJobStore` SQL inserts separate from `InMemoryJobStore` arrays.
  - Preserved the fallback `traceId = job:${job.id}:sub:${job.submissionId}` when legacy/test jobs omit `job.traceId` and kept top-level `capReason` in `check_completed` JSON logs so existing PA#4 test `judge/test/cost-cap-and-trace.spec.ts` passed unmodified.
  - Updated `gateway/test/database-hardening.spec.ts` and `gateway/test/grading-seed.spec.ts` migration lists in lockstep with `LATEST_MIGRATION_VERSION = '0006_add_observability_traces_and_alerts'` so full up/down migration tests exercise all 6 pairs.
- **Rejected**:
  - Querying or returning `model_call_logs.sanitized_prompt`, `model_call_logs.raw_response`, `submissions.code`, or user PII (`displayName`, `username`, `email`) from observability APIs or trace spans (would violate PA#5 Criterion 3's max-4-point penalty boundary).
  - Making `K1`'s optional `hardRulesMs` / `callLogs[].startedAt` fields required on `POST /check` before Khoa's `K1` merges (kept backward-compatible with deterministic fallback bounds).
- **Validation**:
  - All 4 canonical offline quality gates passed: `npm run lint` (0 errors/warnings across Gateway, Web, Judge, Checker), `npm run format:check` (all 4 services clean), `npm run typecheck` (3 TS workspaces + Checker `mypy` 20 files clean), `npm run test` (**309/309 passed**: Gateway Jest 29 suites / 162 tests, Web Vitest 14 files / 49 tests, Judge Jest 9 suites / 34 tests, Checker Pytest 64 tests).
  - Gateway e2e (`npm run test:e2e --workspace=gateway`): `2/2` passed; production builds (`npm run build --workspace=gateway`, `npm run build --workspace=judge`): exit `0`.

---

## 2026-12-17 — Implement PA#5 Task K1 & K2 Offline Load Hardening: Checker Structured JSON Logs, AST/LLM Span Timings, Secret/PII Redaction & 80-Way Concurrency Audit (Huỳnh Đăng Khoa)

- **Tool**: Antigravity (Implementing PA#5 Task `K1` and offline load/concurrency hardening for `K2` on branch `feat/pa5-checker-trace-spans-and-logs`).
- **Asked for**: Complete Huỳnh Đăng Khoa's PA#5 tasks (`docs/task/pa5-team-tasks.md`):
  - `K1`: Upgrade `checker/` to emit single-line structured JSON logs (`ts`, `level`, `service`, `traceId`, `requestId`, `submissionId`, `event`, `durationMs`), measure AST hard-rule duration (`hardRulesMs`, `hardRulesStartedAt`, `hardRulesEndedAt`) and per-call LLM span timings (`callOrdinal`, `startedAt`, `endedAt`, `latencyMs`, `model`, `inputTokens`, `outputTokens`, `estimatedCostUsd`, `status`) aligned with `D3` (`docs/contract/queue-and-judge.md` Section 6), and prove zero API keys, student PII, or prompts/source code leak to `stdout`/`stderr` on success, timeout, provider errors, or injection.
  - `K2` (code & offline concurrency hardening): Audit `ThreadingHTTPServer`, `CHECKER_MIN_INTERVAL_MS`, `429`/`5xx` retry/backoff, socket cleanup, and cost reconciliation under 80 concurrent submissions.
- **Kept**:
  - `checker/src/structured_logger.py`: Created centralized single-line JSON logger with `_LOG_WRITE_LOCK` thread safety and `redact_sensitive_string` / `sanitize_log_value` scrubbing `sk-ant-*`, `sk-*`, `AIza*`, JWTs, `Bearer` tokens, `x-api-key`/`x-goog-api-key`/`authorization` headers, URL credentials, email addresses, runtime secret env vars, and `studentIdentifiers`, while stripping forbidden keys (`prompt`, `sourceCode`, `rawResponse`, `studentName`, `email`, etc.).
  - `checker/src/models.py` & `checker/src/semantic_checker.py`: Added `hardRulesMs`, `hardRulesStartedAt`, `hardRulesEndedAt` across all 4 `CheckerResult` return paths (hard-rules-only, `MODEL_OFF=1`, `COST_CAP_EXCEEDED`, and normal semantic checking) and `callOrdinal`, `startedAt`, `endedAt` on every `ModelCallLog` entry (including budget-exhausted `TIMEOUT` entries), plus redaction of exception summaries.
  - `checker/src/server.py`: Replaced plain-text `[checker-http]` logs in `log_message`, `log_error`, `handle_error`, and `main()` with structured JSON via `emit_structured_log`, tracked per-request `traceId`/`requestId`/`submissionId`/`studentIdentifiers`, and hardened `CheckerHttpServer` with `daemon_threads = True` and `request_queue_size = 128` for 80-way bursts.
  - `checker/src/llm_client.py`: Scrubbed provider error details (`HTTPError` body, `URLError.reason`, connection errors) via `redact_sensitive_string` before raising `RuntimeError`, and closed `HTTPError` streams in `finally` to prevent file descriptor leaks during `429`/`5xx` retry bursts.
  - `checker/tests/test_trace_and_redaction.py` & `checker/tests/test_load_concurrency.py`: Added 8 K1 trace/redaction tests and 2 K2 80-concurrent-request load/retry/cost-reconciliation tests.
- **Changed**:
  - Caught and fixed `socketserver.TCPServer.request_queue_size = 5` default, non-atomic `sys.stderr.write` across concurrent threads, and unclosed `urllib.error.HTTPError` response streams on retries by raising `request_queue_size = 128`, adding `_LOG_WRITE_LOCK`, and closing `exc` in `finally`.
  - Caught a real timeout failure (`TimeoutError: timed out` in `test_80_concurrent_submissions_with_transient_429_503_and_cost_reconciliation`) on the first `pytest` run because real `time.sleep` inside `AnthropicHttpTransport` triggered 2.0s exponential backoff on `503` and globally bumped `_next_allowed_at` across 80 concurrent threads; injected bounded `sleep_fn` in the offline concurrency test (keeping production backoff/pacing intact) and added `test_80_concurrent_burst_degrades_to_timeout_without_5xx_under_pacing` to explicitly verify fast `TIMEOUT` degradation without `5xx`.
  - Fixed 2 `ruff` `E501` (>100 char) lines in `checker/src/structured_logger.py`, `checker/tests/test_trace_and_redaction.py`, and `checker/tests/test_load_concurrency.py`.
- **Rejected**:
  - Running live `80`-submission load tests or fabricating production cost numbers without `D5`'s `load/` harness, `api.mwapi.dev` production credentials, and `D6`'s real incident post-mortem (kept `K2` unchecked in `docs/task/pa5-team-tasks.md` for the pending live VPS & post-mortem steps).
  - Silencing or loosening `CHECKER_MIN_INTERVAL_MS` pacing in production `llm_client.py` just to speed up unit tests.
- **Validation**:
  - All 4 canonical offline quality gates passed after final code edits: `npm run lint` (0 errors/warnings across Gateway, Web, Judge, Checker Ruff), `npm run format:check` (Prettier + Ruff Format clean across 23 Checker files), `npm run typecheck` (3 TS workspaces + Checker `mypy --strict` 23 files clean), `npm run test` (**319/319 passed**: Gateway Jest 29 suites / 162 tests, Web Vitest 14 files / 49 tests, Judge Jest 9 suites / 34 tests, Checker Pytest 74 tests).
  - `MODEL_OFF=1 python3 -m pytest checker -q`: `74 passed`.
  - Live `K2` VPS 80-submission load run (`load/RESULT.md`) and `D6` post-mortem follow-up verification remain pending `D5`/`D6` completion on the public deployment.

## 2026-12-16 — Implement PA#5 Task D4: Full Observability Dashboard (HTTP & `% unsure`), Read-Only `OBSERVER` Role, Log/Trace APIs & SLO Alert Engine (Nguyễn Nhật Duy)

- **Tool**: Antigravity (Implementing PA#5 Task `D4` on branch `feat/pa5-observability-dashboard-slo-alerts` with offline verification across all 4 workspaces).
- **Asked for**: Implement PA#5 Task `D4` (`docs/task/pa5-team-tasks.md`, Rubric Criterion 3 Part B): write the observability API contract (`docs/contract/observability.md`) and migration `0007_add_observer_role`, add sliding-window HTTP request/error metrics (`1m`/`5m`/`15m`/`total`) and `% unsure` share (with 7-code `FAQ-09` breakdown) to both JSON and Prometheus `/admin/metrics`, enforce strict read-only `OBSERVER` RBAC across all Gateway routes and provision `marking_observer` in `seed-grading.cli.ts`, expose `/admin/logs`, `/admin/traces/:submissionId`, `/admin/alerts`, and `ADMIN`-only `POST /admin/alerts/evaluate` backed by a periodic SLO & Alert Engine with durable `slo_alert_events` history + matching structured log timestamps + optional webhook delivery, and upgrade `AdminObservabilityPage` with all 7 KPI cards, SLO & Alert History, Log Explorer, and 7-span Trace Waterfall Viewer.
- **Kept**:
  - `docs/contract/observability.md` & `docs/contract/auth-and-labs.md`: Contract-first 5-section specification documenting all observability routes, `OBSERVER` read-only RBAC matrix, 4 canonical SLOs, HTTP & `% unsure` schemas, and Criterion 3 zero-secret/zero-PII invariants.
  - `gateway/migrations/0007_add_observer_role.{up,down}.sql`, `gateway/src/persistence/migrations.ts`, `gateway/src/persistence/seed-grading.cli.ts`: Expand-only `users_role_check` migration (`SET lock_timeout = '2s'`, clean down rollback) and `marking_observer` (`OBSERVER`) provisioning in `db:seed:grading` / `ACCESS.md` output.
  - `gateway/src/observability/{http-metrics.tracker,observability.types,slo-alert.service,observability.controller,observability.module}.ts`, `gateway/src/configure-app.ts`, `gateway/src/persistence/postgres.store.ts`, `gateway/src/submissions/submissions.store.ts`: Memory-bounded sliding-window HTTP metrics tracker (`1m`/`5m`/`15m`/`total`), `% unsure` aggregation across all 7 `FAQ-09` codes in a single `constraint_findings` query (zero extra DB round-trips), Prometheus exposition of all new metrics, metadata-only `/admin/logs` + `/admin/traces/:submissionId` + `/admin/alerts`, and `SloAlertService` (`judge_latency_p95`, `queue_oldest_pending_age`, `http_5xx_error_rate`, `llm_budget_spend`) with `FIRING`/`RESOLVED` transition persistence, identical log timestamps, fail-open Discord/Slack JSON webhook delivery, and `.unref()` lifecycle timer cleanup.
  - `gateway/src/common/http-problems.ts`, `gateway/src/auth/{password.util,auth.store,auth.service}.ts`, `gateway/src/classes/{classes.controller,classes.service}.ts`, `gateway/src/labs/labs.service.ts`, `gateway/src/submissions/{submissions.types,submissions.controller,submissions.service}.ts`: Hardened every non-observability route to reject `OBSERVER` with `403 Forbidden` (RFC 9457) before resource lookup while preserving `DEMO_USERS` (5 PA#3 demo users) untouched for `seedDemoDatabase`.
  - `web/src/types/{auth,observability}.ts`, `web/src/auth/auth-context-core.ts`, `web/src/components/AppHeader.tsx`, `web/src/App.tsx`, `web/src/api/{client.interface,http-client,mock-client}.ts`, `web/src/pages/admin/AdminObservabilityPage.{tsx,module.css}`: Added read-only `OBSERVER` routing & UI badge, KPI cards 6 & 7 (`HTTP` & `% unsure` + 7 `FAQ-09` reason pills), SLO & Alert History panel (`ADMIN`-only evaluate trigger hidden from `OBSERVER`), interactive Log Explorer (click submissionId → open trace), and 7-span horizontal Trace Waterfall Viewer displaying `model`, `inputTokens`/`outputTokens`, and `estimatedCostUsd`.
  - `gateway/test/observability-d4.contract.spec.ts` & `web/src/api/observability-d4.spec.tsx`: Full automated coverage for migration `0007`, 22 forbidden routes for `OBSERVER` + 5 allowed observability routes, sliding-window HTTP & `% unsure` metrics (JSON + Prometheus), metadata-only logs/traces with adversarial secret/PII inputs, SLO `FIRING -> RESOLVED` deduplication + matching log timestamp + webhook success & fail-open error handling, and Web UI flows.
- **Changed**:
  - Caught during Vitest run of existing `web/src/api/admin-observability-i4.spec.tsx:166` (`Found multiple elements with the role "table"`): converted Alert History and Log Explorer rows in `AdminObservabilityPage.tsx` from extra HTML `<table>` elements into structured `<ol>`/`<li>` grid timelines, preserving the single per-lab LLM usage `<table>` and keeping `admin-observability-i4.spec.tsx` passing 100% unmodified.
  - Caught during `docker-compose.yml` edit review: a shared 3-line target block (`MAX_LLM_*`) initially matched both `gateway` and `judge-worker`; immediately removed `ALERT_WEBHOOK_URL` and `SLO_*` from `judge-worker` so webhook configuration stays isolated exclusively on `gateway`.
  - Caught during contract doc cross-check against `observability.types.ts`: aligned `docs/contract/observability.md` §3.1 JSON example fields (`queue.judgePending`, `grading.totalJudged`, `taReview`, `usage.byLab`) with the real live PA#4 snapshot schema before implementing D4 code.
  - Updated `gateway/test/observability-trace-d3.spec.ts` to reference `OBSERVABILITY_TRACES_MIGRATION_VERSION` instead of `LATEST_MIGRATION_VERSION` after `0007_add_observer_role` became the latest migration, and updated `database-hardening.spec.ts` + `grading-seed.spec.ts` in lockstep.
  - Fixed ESLint `no-unexpected-multiline` on `request(app.getHttpServer())[check.method]` in `gateway/test/observability-d4.contract.spec.ts`, and replaced `@testing-library/user-event` / `toBeInTheDocument` with `fireEvent` and standard Vitest matchers in `web/src/api/observability-d4.spec.tsx`.
- **Rejected**:
  - Weakening `web/src/api/admin-observability-i4.spec.tsx` (`getByRole('table')`), `web/src/App.spec.tsx` (5 demo login buttons), or `gateway/test/database-hardening.spec.ts` (5 PA#3 demo users in `seedDemoDatabase`) to accommodate D4 additions.
  - Letting `OBSERVER` trigger `POST /admin/alerts/evaluate` or fall through `if (role === 'STUDENT') ... else ...` branches in class/lab/submission services, or exposing `ALERT_WEBHOOK_URL` inside structured logs or `slo_alert_events` metadata.
- **Validation**:
  - All 4 canonical offline quality gates passed: `npm run lint` (0 errors/warnings across Gateway, Web, Judge, Checker), `npm run format:check` (all 4 services clean), `npm run typecheck` (3 TS workspaces + Checker `mypy` 20 files clean), `npm run test` (**317/317 passed**: Gateway Jest 30 suites / 167 tests, Web Vitest 15 files / 52 tests, Judge Jest 9 suites / 34 tests, Checker Pytest 64 tests).
  - Gateway e2e (`npm run test:e2e --workspace=gateway`): `2/2` passed; production builds (`npm run build --workspace=gateway`, `npm run build --workspace=web`): exit `0`; `docker-compose.yml` YAML syntax validated cleanly (`yaml.safe_load`).

---

## 2026-12-18 — Build PA#5 Task D5 Standalone Container Load Test Runner (`load/`, 80 Concurrent Submissions) (Nguyễn Nhật Duy)

- **Tool**: Antigravity (Implementing the container load-test suite for PA#5 Task `D5` on branch `feat/pa5-load-test-80-submissions`, synced cleanly onto `origin/main` after PR #73 `D4` merged).
- **Asked for**: Build the standalone PA#5 Criterion 4 load-test container (`load/load-test.mjs`, `load/solutions.mjs`, `load/Dockerfile`, `load/.dockerignore`, `load/load-test.spec.mjs`, and structured `load/RESULT.md` template) that creates a fresh timestamped lab (1 hard rule + 1 semantic constraint), prepares 80 distinct student accounts via `POST /auth/register` + `POST /classes/join`, fires all 80 valid C++17 submissions concurrently within `<= 10s` with UUID v4 `Idempotency-Key` and `429` backoff retry, tracks judge `p50`/`p95` latency and queue drain time inside the 15-minute window, verifies `0` duplicate submissions across paginated pages, and reads LLM calls & USD spend via the read-only `OBSERVER` account.
- **Kept**:
  - `load/solutions.mjs`: Self-contained C++17 recursive merge sort generator (`buildLoadTestCppSolution(slot)`) with zero dev-set excerpts, zero `std::sort`/`qsort`, and zero student PII, plus 4 functional tests (`2` sample + `2` hidden) and `C1` (`HARD_RULE` with explicit `banPatterns`) + `C2` (`LLM`).
  - `load/load-test.mjs`: Zero-dependency Node.js 22 ESM runner featuring automatic `BASE_URL` API detection (`/api/health` vs direct `/health`), automatic `CLASS_ID`/`INVITE_CODE` fallback lookup from TA classes, bounded prep concurrency (`PREP_CONCURRENCY=8`) before starting the 10s submit timer, true concurrent 80-submission `Promise.all` burst with idempotent `429` backoff retry (never masking `5xx` errors), full cursor pagination duplicate audit on `GET /labs/:labId/submissions?limit=100`, separate judge-only & full-queue drain tracking plus Gateway 5xx delta via `GET /admin/observability`, and clean 9-metric reporting with zero password/JWT leakage.
  - `load/Dockerfile` & `load/.dockerignore`: Pinned `node:22.14-alpine` non-root `USER node` image with zero volume mounts, exec-form `ENTRYPOINT`, and `.dockerignore` excluding `RESULT.md`, tests, screenshots, and `.env*`.
  - `load/load-test.spec.mjs` & `scripts/run-check.mjs`: 4 offline `node:test` integration tests against an in-process mock Gateway verifying `>= 10` concurrent in-flight submissions, 80/80 completion in `<= 10s`, 6 simulated `429` retries with `0` duplicates, multi-page cursor pagination (`pageSize=35`), honest `500` + duplicate failure detection, zero secret/JWT leakage, and Dockerfile hardening rules; wired into canonical `npm run test`.
  - `load/RESULT.md` & `README.md` (Section 12): Documented exact zero-mount `docker build` / `docker run` commands and structured `load/RESULT.md` ready for live VPS Round 1, bottleneck commit, and Round 2 execution.
- **Changed**:
  - Fast-forwarded `feat/pa5-load-test-80-submissions` onto `origin/main` (`6a71d33`, containing merged PR #73 `D4`) before committing so `README.md` cleanly numbers D5 as Section 12 after D4's Section 11 and `AI-LOG.md` remains in strict chronological order with zero PR merge conflicts.
  - Lowered default drain timeout `MAX_WAIT_SEC` from `900` to `840` seconds (14 minutes from burst start) during rubric audit so the container always finishes printing the 9-metric report before a strict 15-minute marking timeout stops it, and added `serverHttp5xxDelta` + `totalElapsedMs` to the report.
  - Optimized the drain polling loop in `load/load-test.mjs` to stop re-fetching `GET /labs/:labId/submissions` once all accepted submissions reach terminal judge state (`COMPLETED`/`JUDGE_ERROR`), polling only `GET /admin/observability` while waiting for `CHECK` queue depth to reach `0` and executing one final paginated fetch for the duplicate audit.
- **Rejected**:
  - Retrying HTTP `5xx` errors during the submission burst (would hide server failures contrary to PA#5 Criterion 4's rule that only `429` retries are acceptable while `5xx` must be reported honestly).
  - Fabricating placeholder numbers or local mock outputs as Round 1/Round 2 results in `load/RESULT.md` (kept clearly marked pending live public VPS execution).
  - Adding third-party load-testing npm packages when Node.js 22 built-in `fetch`, `node:crypto`, and `node:test` produce a faster, smaller, zero-dependency non-root container image.
- **Validation**:
  - Focused load-runner suite (`node --test load/load-test.spec.mjs`): `4/4` passed offline.
  - Ran all 4 canonical offline root quality gates on top of merged `origin/main` (`6a71d33`): `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` (**321/321 passed**: Gateway Jest 30 suites / 167 tests, Web Vitest 15 files / 52 tests, Judge Jest 9 suites / 34 tests, Checker Pytest 64 tests, Load Runner `node:test` 4 tests). Live VPS Round 1 & Round 2 runs with Docker sandbox ON remain pending VPS deploy.

---

## 2026-12-21 — Live VPS PA#5 Verification (6 Accounts, D2 E2E, D3/D4 Zero-Leak Audit), D5 Round 1 Load Test, Bottleneck Fix & D6 Post-Mortem (Nguyễn Nhật Duy)

- **Tool**: Antigravity (Running live PA#5 verification scripts against `https://leetkob.mangament.io.vn/` at commit `2019242db910` using the 6 marking accounts, diagnosing Round 1 load-test bottlenecks, editing `docker-compose.prod.yml` & `scripts/e2e-pa5-walkthrough.mjs`, and authoring `load/RESULT.md` and the `D6` post-mortem).
- **Asked for**: Complete all runnable PA#5 checks (`D2` 6-step E2E + SSE, `D3`/`D4` 3-service logs/7-span trace/zero-leak audit, `D5` 80-submission load test Round 1, bottleneck tuning, and `D6` incident post-mortem) against the live public VPS deployment.
- **Kept**:
  - Live `OBSERVER` & 6-account verification: `6/6` marking accounts logged in `HTTP 200` with exact roles; `marking_observer` returned `200` on read-only observability endpoints and `403` on writes/classes/users/submissions.
  - Live `D2` 6-step walkthrough (`lab_5627543f-2977-4bc2-b710-824690c7dc5c`): SSE reached `AC` without reload (`snapshot->update->done`); pre-publish privacy clean; early appeal refused `409`; double publish idempotent; `SV1` score `10`, `SV2` score `3` (`C1` `-3`, `C2` `-4`); `C1` appeal `REJECTED` (`resolvedByName=PA5 Marking TA 1`, duplicate/reopen `409` per `FAQ-14`); `C2` appeal `ACCEPTED` (`scoreAfter=7`); cross-student appeal `SV1 -> SV2` `403`.
  - Live `D3`/`D4` audit: both `D2` submissions returned `logs=4` across all 3 services (`gateway`, `judge-worker`, `checker`), all 7 ordered trace spans (`http.submit` → `store.verdict`), and `0` leaks (`LEAK_HITS=[]` — zero API keys, zero PII, zero `sanitized_prompt`/`raw_response`/`sourceCode`).
  - Live `D5` Round 1 (`load/RESULT.md`, `pa5load_1797848674200_8deddf`, `lab_01b97b14-ef80-4949-bb40-c702fb0dcb5a`, `2026-12-21 17:24–17:28 UTC+7`): `80/80 AC`, `0` errors, `0` `5xx`, `0` duplicates, `1.31s` burst send time, `p50=70.27s`, `p95=129.33s`, drain `214.23s` (judge-only `136.71s`), **`26` calls reached production model `claude-haiku-4-5-20251001` at `$0.238485` total** (`183300` input / `11037` output tokens, `~$0.00917` avg/call), `+54 unsure (COST_CAP_EXCEEDED)`.
  - Real SLO alerts fired & logged: `queue_oldest_pending_age` `FIRING` (`alt_281ca8c1-b31c-4f7f-9eb8-01590a0ae5e8`, `58s > 45s` at `10:25:32.927Z`) and `RESOLVED` (`alt_3fa7e470-3c09-4984-9f75-6d1aa439d934` matching log `log_595b9cec-c2e8-4416-98a6-c3fd5fb30804` at `10:28:32.921Z`); `judge_latency_p95` `FIRING` (`alt_f9c61e15-a00d-4362-a79b-8b7b02e03aa2`, `78222ms > 60000ms` at `10:26:02.916Z`).
  - `docker-compose.prod.yml` optimization: raised `WORKER_CONCURRENCY` `2 → 4`, aligned `MAX_LLM_CALLS_PER_LAB` `25 → 200`, and explicitly set `DB_POOL_MAX=15` on `judge-worker`.
  - `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md`: Complete 7-section Incident Post-Mortem (`D6`) documenting exact Round 1 evidence, 5-why root cause (including `26` vs `25` TOCTOU cap overshoot and sticky `judge_latency_p95`), and follow-up table.
- **Changed**:
  - Caught a real client/server clock skew bug during live `D2` Step 3 (`Publish #1 expected 200, got 409` because Windows local clock was ~`5.0s` ahead of VPS clock, exceeding the `+1000ms` wait buffer). Updated `scripts/e2e-pa5-walkthrough.mjs` to wait `+3000ms` and retry `409` deadline errors up to `4` times (`2.5s` apart), without weakening the `FAQ-12` deadline gate.
- **Rejected**:
  - Fabricating Round 2 metrics, dashboard screenshots, or commit SHAs before the optimization branch is committed, deployed by Khoa, and re-run on the live VPS (`load/RESULT.md` Round 2 remains explicitly marked pending).
  - Committing or echoing credentials from `account.md` (strictly local, not staged).
- **Validation**:
  - Live VPS checks executed against `https://leetkob.mangament.io.vn/` (`2019242db910`); Round 1 artifacts persisted in `load/RESULT.md` and `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md`.
  - Offline checks (`node --check scripts/e2e-pa5-walkthrough.mjs` and `docker-compose.prod.yml` YAML validation) verified before commit.

---

## 2026-12-21 — Live VPS Round 2 Load Test Verification (`7041f290c629`, PR #76) & Finalizing D5/D6 (Nguyễn Nhật Duy)

- **Tool**: Antigravity (Executing Round 2 of the 80-submission load test against `https://leetkob.mangament.io.vn/` after PR #76 `7041f290c629` deployed, updating `load/RESULT.md`, `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md`, and `docs/task/pa5-team-tasks.md`).
- **Asked for**: Verify the newly deployed PR #76 optimization (`WORKER_CONCURRENCY=4`, `MAX_LLM_CALLS_PER_LAB=200`, `DB_POOL_MAX=15`) via Round 2 80-submission burst and finalize `D5`/`D6` artifacts.
- **Kept**:
  - Verified live `/api/version` (`commit: "7041f290c629"`, `buildTime: "2026-12-21T11:40:59Z"`), `/api/health` (`ok`), `6/6` marking accounts + `OBSERVER` read-only RBAC, and `maxCallsPerLab: 200`.
  - Round 2 live load test (`pa5load_1797854519094_486343`, `lab_9d620360-6f73-4735-bbdc-765932cfb733`, `2026-12-21 19:01:59–19:06:32 UTC+7`):
    - **`80/80 AC`**, **`0` failed**, **`0` `429` retries**, **`0` `5xx`**, **`0` duplicates**, **`1.80s` burst send time**.
    - Submit → judge latency: `p50=54.02s` (`-23.1%` vs Round 1 `70.27s`), `p95=99.03s` (`-23.4%` vs `129.33s`), judge-only drain `105.36s` (`-22.9%` vs `136.71s`), full queue drain **`267.62s` (`4m 28s`, well under `15 min`)**.
    - **`80/80` reached production model `claude-haiku-4-5-20251001` (`118/118` cumulative calls `OK`, `0` errors/timeouts)** at actual measured cost **`$0.744919` (`capStatus=OK`, `565,124` input / `35,959` output tokens, `~$0.00931/call`)**, **`+0 unsure` findings** (global unsure dropped `29.03% → 15.61%`).
    - Earliest submission trace (`sub_6df09276-ab55-4836-b1d6-216da99775f4`) dropped from `141.09s` to **`20.59s`** (`queue.wait_check`: `131.68s → 10.94s`, **`6.85×` faster**).
    - SLO alert `queue_oldest_pending_age` fired (`alt_898bf952-fa78-4d75-80b6-74718bde7d8e`, `52s > 45s` at `12:02:52.246Z`) and auto-resolved (`alt_86ca5888-d57c-4aa8-8ce4-c41607c80b5b`, `0s` at `12:06:22.230Z`).
  - Updated `load/RESULT.md` (Section 3 + Section 4 + Round 1 vs 2 table), `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md` (PR #76 + Round 2 evidence + follow-ups #1/#2/#3 marked `Done`), and checked off `[x] D5` & `[x] D6` in `docs/task/pa5-team-tasks.md`.
- **Changed**:
  - Updated `load/RESULT.md` and `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md` with verbatim Round 2 measurements instead of pending placeholders, explaining honestly why full drain (`267.62s`) exceeded Round 1 (`214.23s`): Round 2 actually completed all `80` LLM calls instead of cutting off after `26`.
- **Rejected**:
  - Committing or echoing `account.md` credentials or marking `K2`/`N1`/`N2` items complete on behalf of teammates.
- **Validation**:
  - Live Round 2 script exit code `0` (`Overall Verdict: PASS`) against `https://leetkob.mangament.io.vn/` (`7041f290c629`).

---

## 2026-12-21 — Complete PA#5 Live Marking Verification, Rollback Audit, and Final Handover (`N1` / `N2`, Phạm An Ninh)

- **Tool**: Antigravity (Live HTTPS marking-account & `OBSERVER` RBAC verification, automated 6-step walkthrough dry-run, live Criterion 3 zero-leak log/trace audit, PR #77 audit, and authoring `PA5.md` & `SELF_ASSESSMENT_REPORT.md`).
- **Asked for**: Coordinate VPS deployment/rollback/grading-seed handover with Khoa (`K2`), assemble local gitignored `ACCESS.md`, independently verify all 6 marking accounts, 6-step Criterion 2 walkthrough, and Criterion 3 zero-leak observability on `https://leetkob.mangament.io.vn/`, audit PR #77 (`load/RESULT.md` & post-mortem), and produce the final PA#5 handover suite (`PA5.md`, `AI-LOG.md`, `SELF_ASSESSMENT_REPORT.md`) on branch `docs/pa5-submission-handover` ahead of tagging `pa5`.
- **Kept**:
  - Created local-only `ACCESS.md` (verified ignored by `.gitignore:12`, `git ls-files ACCESS.md` empty) containing all 6 random-password marking accounts provisioned by Khoa via `seed-grading.cli.js`, the exact zero-mount `load/` `docker run` command, and `FAQ-12`/`FAQ-14` walkthrough notes.
  - Verified all 6 marking accounts (`marking_admin`, `marking_ta1`, `marking_ta2`, `marking_student1`, `marking_student2`, `marking_observer`) logged in `HTTP 200` on `https://leetkob.mangament.io.vn/`, with `marking_observer` returning `200` on all 4 read-only observability endpoints and `403 Forbidden` on `/classes`, `/labs`, `POST /classes`, and `/users`.
  - Executed `scripts/e2e-pa5-walkthrough.mjs` (`EXPECT_REAL_MODEL=1`, real Docker sandbox + `claude-haiku-4-5-20251001`) against `https://leetkob.mangament.io.vn/` (`7041f290c629`): `6/6` walkthrough steps passed in `28s` (`lab_b9b8d400-cd06-4919-be1b-56333e8cb2f2`, SSE `snapshot→update→done` without reload, early appeal `409`, idempotent Publish, `C1` rejected with `resolvedByName`/`FAQ-14` `409`, `C2` accepted `3→7`, cross-student appeal `403`).
  - Audited both live walkthrough submissions (`sub_e3f39ef9-5ca5-4fc6-ad32-1d386a1a3cd6`, `sub_8142381a-3293-473d-b469-5fdfc209aeff`) as `marking_observer`: `3/3` services (`gateway`, `judge-worker`, `checker`) present in Log Explorer, `7/7` spans in Trace Waterfall (including `claude-haiku-4-5-20251001` tokens/USD cost/provider IDs), `5` persisted SLO alerts (`3` `FIRING`, `2` `RESOLVED`), and `0` privacy/secret leaks (`privacyLeaks: []`).
  - Documented production model (`claude-haiku-4-5-20251001` via `api.mwapi.dev`), measured cost of one 80-submission lab read directly from `model_call_logs` / Dashboard (**`$0.744919`**, `565,124` input / `35,959` output tokens across `80/80 OK` calls), and Khoa's live `DEPLOY_MODE=tunnel ./deploy/rollback.sh` rehearsal (`02:46:59Z → 02:35:26Z` in `11.8s` → redeployed `02:53:38Z`) in `PA5.md` and `SELF_ASSESSMENT_REPORT.md` (`96 / 100`).
- **Changed**:
  - During the PR #77 audit, caught a leftover sentence in `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md` §1 Summary (_"with Round 2 live verification pending VPS redeploy"_) that contradicted §§6–7's completed Round 2 numbers; updated §1 Summary to match the verified Round 2 metrics.
  - Caught that our initial walkthrough wrapper parsed `subsBody.items` instead of `subsBody.submissions` when fetching `submissionId`s from `GET /labs/:labId/submissions`, resulting in an empty `[]` trace-audit loop on the first pass; fixed the parser and re-ran the full `OBSERVER` zero-leak log & 7-span trace audit on both live submissions.
  - Corrected `PA5.md` deployment commands from default Caddy (`./deploy/deploy.sh`) to `DEPLOY_MODE=tunnel ./deploy/deploy.sh` and `DEPLOY_MODE=tunnel ./deploy/rollback.sh` after inspecting Khoa's real VPS rollback log, and normalized the Google Drive walkthrough URL (stripping `/u/0/`) so incognito graders open the shared folder without account-index redirects.
- **Rejected**:
  - Rejected claiming `100 / 100` in `SELF_ASSESSMENT_REPORT.md`; calibrated honestly to `96 / 100` with explicit _What we did not manage_ entries for unset `ALERT_WEBHOOK_URL`, post-drain vs mid-burst Round 1 screenshot, and `Planned` status of detection-improvement follow-ups `#4`–`#6`.
  - Rejected committing `ACCESS.md` or printing raw marking passwords into git history or logs.
- **Validation**:
  - Verified live `6/6` marking logins, `OBSERVER` read-only `403` isolation, `6/6` walkthrough E2E steps (`28s`), `3`-service logs + `7`-span traces + `0` privacy leaks, all relative Markdown links across `PA5.md` and `SELF_ASSESSMENT_REPORT.md`, and clean `git ls-files ACCESS.md` (empty).

---

## 2026-12-22 — Implement Post-Mortem Detection & Concurrency Follow-Ups #5 & #6 (`fix/pa5-slo-detection-followup`, Phạm An Ninh)

- **Tool**: Antigravity (Implementing rolling-window SLO evaluation, 5th SLO `unsure_rate`, per-lab in-flight LLM call reservation in `judge-worker`, automated regression tests, and syncing PA#5 docs on `fix/pa5-slo-detection-followup`).
- **Asked for**: Close Post-Mortem Follow-ups #5 and #6 so PA#5 Criterion 5 has implemented detection-improving follow-ups with regression tests and Criterion 3's `judge_latency_p95` SLO auto-resolves after load bursts, with zero DB migrations and `$0.00` CI LLM cost.
- **Kept**:
  - **Follow-up #6 (Rolling `15m` `judge_latency_p95` + 5th SLO `unsure_rate`):**
    - Added additive `recentWindow` (`RecentObservabilityWindow`) to `AdminObservabilitySnapshot` (`gateway/src/observability/observability.types.ts`, `web/src/types/observability.ts`, `web/src/api/mock-client.ts`, `docs/contract/observability.md`) computed via `FILTER (WHERE ... >= NOW() - ($1::int * INTERVAL '1 second'))` in `gateway/src/persistence/postgres.store.ts` (reusing existing `submissions.judged_at` and `constraint_findings.created_at` with `0` migrations) and matched in-memory in `gateway/src/submissions/submissions.store.ts`.
    - Updated `gateway/src/observability/slo-alert.service.ts` to evaluate `judge_latency_p95` over `SLO_WINDOW_SEC` (default `900s` = `15m`) so historical bursts auto-resolve, added 5th SLO `unsure_rate` (`SLO_UNSURE_MAX_PCT=20.0`, `SLO_UNSURE_MIN_FINDINGS=10`, reporting `COST_CAP_EXCEEDED` counts), exposed additive Prometheus gauges (`leetkob_grading_end_to_end_recent_p95_ms`, `leetkob_checker_recent_unsure_rate_pct`, `leetkob_checker_recent_cost_cap_exceeded_total`), and documented env vars in `docker-compose.yml`, `.env.example`, and `deploy/.env.prod.example`.
    - Added 2 contract regression tests in `gateway/test/observability-d4.contract.spec.ts` proving historical slow submissions do not breach `judge_latency_p95`, recent bursts fire & auto-resolve, and `unsure_rate` fires on `COST_CAP_EXCEEDED` spikes with exact matching structured log timestamps and auto-resolves on recovery.
  - **Follow-up #5 (Anti-TOCTOU Per-Lab LLM Call Reservation):**
    - Added serialized per-lab budget lock (`withLabBudgetLock`) and `inFlightLlmCallsByLab` reservation in `judge/src/queue/worker.ts` (matching `checker/src/hard_rules.py` ban-list detection so hard-rule-only jobs reserve `0` slots).
    - Added 2 concurrency regression tests in `judge/test/cost-cap-and-trace.spec.ts` (`concurrency=4`, `maxLlmCallsPerLab=2`, `6` concurrent `CHECK` jobs → strictly `2` LLM calls and `4` `COST_CAP_EXCEEDED`, `0` overshoot; plus hard-rule-only non-blocking test).
  - Synced `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md` (Follow-ups `#5` & `#6` → `Done`, Gaps 2 & 3 closed), `PA5.md` (5-SLO table), and `SELF_ASSESSMENT_REPORT.md` (`98 / 100`).
- **Changed**:
  - During code review of `judge/src/queue/worker.ts`, caught a subtle microtask handoff race where releasing `inFlightLlmCallsByLab` outside `withLabBudgetLock` after `recordCheckerResult()` could transiently double-count an in-flight call right as a sibling slot checked the cap; wrapped `recordCheckerResult()` and `releaseLabLlmReservation()` together under `withLabBudgetLock` for atomic reservation handoff while keeping slow `checkerClient.check()` calls 100% parallel across all 4 slots.
  - Updated the 2 new Prometheus substring assertions in `gateway/test/observability-d4.contract.spec.ts` to match the `{window="900s"}` label emitted by `formatPrometheusMetrics()`.
- **Rejected**:
  - Rejected mutating the existing `grading` or `unsure` top-level response fields (which would break existing API consumers and the strict `.toEqual` contract assertion in `gateway/test/observability-d4.contract.spec.ts`); used an additive `recentWindow` field instead.
  - Rejected adding a new database migration when `submissions.judged_at` and `constraint_findings.created_at` already exist in migration `0001`.
- **Validation**:
  - Ran all 4 canonical offline quality gates (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test`) with `$0.00` LLM cost: **100% PASSED** (**335/335 tests**: Gateway Jest `30` suites / `169` tests, Web Vitest `15` files / `52` tests, Judge Jest `9` suites / `36` tests, Checker Pytest `74` tests, Load Runner `node:test` `4` tests).

---

## 2026-12-22 — Live Discord Webhook Verification (Follow-Up #4) & Round 3 Mid-Burst Dashboard Capture (`5709f8adf966`, Phạm An Ninh)

- **Tool**: Antigravity (Live VPS observability/alert audit via `marking_observer`, Playwright browser mid-burst full-page screenshot capture, and 80-trace Round 3 audit).
- **Asked for**: Verify live Discord `ALERT_WEBHOOK_URL` delivery configured on the VPS by Khoa, capture a genuine mid-burst observability dashboard screenshot during an active 80-submission load test (Criterion 4), and sync all PA#5 handover docs on `docs/pa5-mid-burst-and-webhook-proof` ahead of final tagging.
- **Kept**:
  - Verified live `/api/version` (`5709f8adf966`, PR #79 deployed `2026-12-22T08:40:15Z`), `webhookConfigured: true`, all `5 / 5` SLOs live (`judge_latency_p95`, `queue_oldest_pending_age`, `http_5xx_error_rate`, `llm_budget_spend`, `unsure_rate`), and **4 live Discord webhook deliveries (`webhookDelivered=true`)** with millisecond-exact matching structured logs (`alt_ae6a7fbf...`/`log_044e11bb...`, `alt_44200bfe...`/`log_71577ed9...`, `alt_bc9bd66a...`/`log_4add9b3f...`, `alt_cd5a8a6a...`/`log_d4a8dc4d...`) and **`0` webhook URL/token leaks**.
  - Captured live mid-burst dashboard screenshot [`load/screenshots/round3-mid-burst-dashboard.png`](load/screenshots/round3-mid-burst-dashboard.png) during active Round 3 run `pa5load_1797929650967_fca5e7` (`lab_dc5c79e2-eab1-422b-a2f9-c4815d8869ca`) at `15:56:32 UTC+7` showing `queueDepth = 45` (`CHECK: 41 pending / 4 processing`, `oldestPendingAgeSec = 136s`), `84.4 req/m` (`0% 5xx`), both `judge_latency_p95` & `queue_oldest_pending_age` `BREACHING`, `Webhook: Đã cấu hình`, and live `Webhook: Đã gửi` badges.
  - Audited all `80 / 80` Round 3 server submissions and `80 / 80` distributed traces (`7 / 7` spans on every single submission): `80/80 AC`, `0` failed, `0` `5xx`, `0` duplicates, `1.36s` burst span, `p50 = 53.70s`, `p95 = 98.63s`, full drain `268.42s` (`4m 28s`), `80/80` LLM calls `OK` (`$0.745511`, `565,276` in / `36,047` out tokens, `capStatus=OK`), `+0 unsure`.
  - Synced `load/RESULT.md` (Section 5 Round 3 + mid-burst screenshot), `docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md` (Follow-up `#4` → `Done`, `6 / 6` follow-ups completed), `PA5.md`, and `SELF_ASSESSMENT_REPORT.md` (`100 / 100`, ZIP `23120244-23120285-23120314_100.zip`).
- **Changed**:
  - Instead of launching a redundant second 80-submission load burst when opening `/admin/observability` revealed an active Round 3 run already mid-queue (`queueDepth=45`, `35/80` LLM checks done), captured the mid-burst screenshot immediately and waited for the active run to drain — saving `~$0.74` in duplicate API spend and avoiding artificial queue interference.
  - Caught that our initial Python timing audit read `d['submittedAt']` directly from `/submissions/:id` instead of unwrapping the nested response; switched to computing exact `p50`/`p95`/drain timings directly from the `80 / 80` distributed traces (`http.submit` → `judge.sandbox` → `store.verdict`), confirming `7 / 7` spans on every submission.
- **Rejected**:
  - Rejected ever committing, logging, or echoing the raw Discord webhook URL/token or `ACCESS.md` credentials anywhere in the repository or docs.
- **Validation**:
  - Verified `round3-mid-burst-dashboard.png` visually (`1.02 MB`, clean UI, `0` secrets/PII), verified `0` broken Markdown links across all updated docs, verified `0` secret/webhook-token hits in `git diff`, and verified `git ls-files ACCESS.md` remains empty.

---

## 2026-12-22 — Manual Production Secrets, VPS Operations, GitHub Ruleset & Walkthrough Recording (Huỳnh Đăng Khoa & Phạm An Ninh)

- **Tool**: none (performed strictly by hand; no AI assistant used).
- **Task**:
  - **VPS production security, deployment & rollback operations (Huỳnh Đăng Khoa):** Configured the production Ubuntu VPS and Cloudflare Named Tunnel (`https://leetkob.mangament.io.vn`), authored and protected the production `.env` (`chmod 600` with live `JWT_SECRET`, `POSTGRES_PASSWORD`, `ANTHROPIC_API_KEY`, and Discord `ALERT_WEBHOOK_URL`), executed `DEPLOY_MODE=tunnel ./deploy/deploy.sh`, rehearsed live image rollback via `DEPLOY_MODE=tunnel ./deploy/rollback.sh` (`11.8s`, `buildTime` verified reverting `02:46:59Z → 02:35:26Z` and redeploying `02:53:38Z`), and ran `seed-grading.cli.js` on the VPS to provision the 6 random-password marking accounts for `ACCESS.md`.
  - **GitHub access controls, secrets & walkthrough video (Phạm An Ninh):** Configured GitHub Ruleset `26341754` (*Protect main branch*, archived in `docs/evidence/main-ruleset.json`), configured GitHub Repository Secrets (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`) directly in the GitHub settings/CLI without logging values, and manually recorded and uploaded the continuous PA#5 browser walkthrough (`demo_pa5.mp4`, `590.4 MB`) to the public Google Drive folder.
- **Why no assistant (`Tool: none`)**:
  - Enforces [`AGENTS.md` §4.1 Tier 3](AGENTS.md#L63): live API keys, production database/JWT credentials, Discord webhook URLs, VPS SSH access, and marking passwords (`ACCESS.md`) must never enter an AI assistant's prompt context, tool logs, or generated files.
  - Recording `demo_pa5.mp4` manually ensured genuine end-to-end human verification of the deployed web UI across all roles (after automated Playwright/ffmpeg lacked `libx264`).
- **Validation**:
  - Verified `git ls-files ACCESS.md .env marking.env` is empty, `GET https://leetkob.mangament.io.vn/api/version` serves `f440362341ab` (`pa5`), live Discord SLO notifications recorded `webhookDelivered=true` with `0` webhook URL/token leakage in logs or UI, and `demo_pa5.mp4` is publicly viewable in an incognito browser session.

---

## 2027-01-01 — Author PA#6 Self-Assessment Report (`SELF_ASSESSMENT_REPORT.md`) & PA#6 Team Task Plan (Phạm An Ninh)

- **Tool**: Antigravity (Repository-wide git/CI/AI-LOG evidence audit, PA#6 self-assessment drafting, and PA#6 task breakdown).
- **Asked for**: Audit `docs/rubric/PA6_rubric.md`, `PA6-SELF_ASSESSMENT_REPORT-template-cq2023-3.md`, git history (`root..52b7562`), `AGENTS.md`, `AI-LOG.md`, and CI runs; update `SELF_ASSESSMENT_REPORT.md` at repository root strictly following the PA#6 template with team-agreed `34 / 33 / 33` shares and PR #57 as the featured `W1` workflow change; record the team's genuine manual `Tool: none` work in `AI-LOG.md`; and create `docs/task/pa6-team-tasks.md` covering pre-oral enhancements (including per-lab LLM cost-cap configuration for `G4`), VPS redeploy, PDF export, and individual oral rehearsal.
- **Kept**: Exact template headings and table structures from `PA6-SELF_ASSESSMENT_REPORT-template-cq2023-3.md`, all historical milestone reports (`PA2.md`–`PA5.md`) untouched, tag `pa5` (`f440362`) untouched, and zero edits to application source code, tests, or eval datasets.
- **Changed**:
  - Replaced root `SELF_ASSESSMENT_REPORT.md` with the PA#6 self-assessment (`100 / 100` claimed: `60` build + `40` LLM workflow, with projector-ready evidence links for every row `F1`–`F11` and `W1.1`–`W4.3`) and explicit Section 4 notes on current limits (env-level `MAX_LLM_CALLS_PER_LAB` pending per-lab UI/API task, C++17-only scope, Discord webhook alerting, and VPS redeploy pending final PA#6 commit).
  - Created `docs/task/pa6-team-tasks.md` tracking remaining pre-oral tasks (`P1`–`P5`, including per-lab cost cap override for live `G4` demo, VPS redeploy matching `git log -1`, `SELF_ASSESSMENT_REPORT.pdf` export & verification before Jan 5 22:00, full cold-start demo rehearsal, and per-member oral prep).
- **Rejected**: Fabricating unverified `Tool: none` entries, unilaterally guessing member contribution percentages before team confirmation, or claiming per-lab UI cost-cap configuration exists before implementing it in `docs/task/pa6-team-tasks.md`.
- **Validation**: Verified every cited commit hash, PR number, GitHub Actions CI run URL, and `AI-LOG.md` / `AGENTS.md` line reference directly against `git log` and repository files, and checked `0` broken local Markdown links.


---

## 2027-01-02 — Add `react-router-dom` & `tailwindcss` to Frontend (`web/`, `feat/ui-ux-wave1-foundation-and-auth`, Phạm An Ninh)

- **Tool**: Antigravity (Modern Web Guidance CSS cascade audit, `react-router-dom` v7 migration, Tailwind CSS v3 PostCSS integration, and monorepo quality-gate verification).
- **Asked for**: Add `react-router-dom` and `tailwindcss` to `web/` (after explicit Tier 2 approval), replace the custom History API router with standard `react-router-dom` routing, integrate Tailwind CSS cleanly with existing `tokens.css` design tokens, and keep all existing tests passing without editing any test files.
- **Kept**: Zero edits to any test file (`15` Vitest files / `52` tests untouched), all 8 application routes and role guards (`ADMIN`, `OBSERVER`, `TA`, `STUDENT`), `AppProps.initialPath` test compatibility via `<MemoryRouter>` vs `<BrowserRouter>`, and light/dark `light-dark(...)` tokens in `web/src/styles/tokens.css`.
- **Changed**:
  - **Dependencies (`web/package.json`, `package-lock.json`):** Installed `react-router-dom@^7.18.8` and devDependencies `tailwindcss@^3.4.19`, `postcss@^8.5.35`, `autoprefixer@^10.7.1`.
  - **Tailwind CSS (`web/tailwind.config.cjs`, `web/postcss.config.cjs`, `web/.eslintrc.cjs`, `web/src/styles/base.css`, `web/src/components/StatePanels.tsx`):** Mapped all `tokens.css` semantic variables (`canvas`, `surface`, `ink-*`, `line-*`, `brand-*`, `status-*`, fonts, radii, shadows) into `theme.extend`; structured `base.css` with `@tailwind base/components/utilities` + `@layer base` (initially wrote `:where(h1..h4)` which live Playwright verification caught losing `(0,0,0)` vs `(0,0,1)` to Tailwind Preflight `h1..h6 { font-size: inherit }`, flattening headings to `16px`; fixed to plain `h1..h4`/`p` element selectors inside `@layer base` after `@tailwind base;` so headings render `28px`/`700` while Tailwind `@layer utilities` still override cleanly) + `@layer components`; refactored `StatePanels.tsx` inline styles onto Tailwind utility classes; added CJS configs to `.eslintrc.cjs` `ignorePatterns`.
  - **React Router DOM (`web/src/App.tsx`, `AppHeader.tsx`, `StatePanels.tsx`, `LoginPage.tsx`, `pages/{admin,ta,student}/*.tsx`):** Migrated `<App />` to declarative `<BrowserRouter>` / `<MemoryRouter>` + `<Routes>` / `<Route>` + `<Navigate>` + `useParams()`, migrated all 10 components/pages to `Link`, `useLocation`, and `useNavigate` from `react-router-dom`, and removed obsolete `web/src/router/{router.tsx,router-core.ts}`.
  - **Docs (`AGENTS.md`, `README.md`, `SELF_ASSESSMENT_REPORT.md`):** Synced frontend stack references to include React Router DOM 7 and Tailwind CSS 3.
- **Rejected**:
  - Rejected Tailwind CSS v4 native Rust binaries (`@tailwindcss/oxide` / `lightningcss`) to prevent cross-OS `package-lock.json` optional-dependency mismatches between Windows development (`win32-x64`), GitHub Actions (`linux-x64-gnu`), and Docker `node:22.14-alpine` (`linux-x64-musl`); selected pure-JS Tailwind v3.4 + PostCSS instead.
  - Rejected modifying any test assertions or importing router internals into test specs.
- **Validation**:
  - `npm run lint --workspace=web`, `format:check`, `typecheck`, `test` (**`15/15` files, `52/52` tests passed** with `0` spec files modified), and `npm run build --workspace=web` (`dist/assets/index-*.css` `28.79 kB`, verified `--tw-*` & semantic utility classes compiled).
  - Full root canonical quality gates (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test`).


---

## 2027-01-02 — UI/UX Wave 1: shadcn/ui Primitives, Split-Screen Auth, Admin Sidebar Shell, Theme Persistence & CSS Bug Fixes (`feat/ui-ux-wave1-shell-and-auth`, Phạm An Ninh)

- **Tool**: Antigravity (UI/UX live audit, 5 HTML/PNG redesign drafts approved by user, shadcn/ui foundation implementation, Docker Alpine build & live Playwright verification).
- **Asked for**: Implement Wave 1 of the approved UI/UX redesign on a fresh branch `feat/ui-ux-wave1-shell-and-auth` off `main` (`d10f1aa`): install `lucide-react`, `clsx`, `tailwind-merge`, and `class-variance-authority`; create reusable `web/src/components/ui/` primitives + persistent `ThemeProvider` (`localStorage`) + `ToastProvider`; fix the `CodeViewer` line-number wrapping and `ResponsiveTable` mobile `<caption>` bugs; rebuild `LoginPage` as a full-viewport Split-Screen (Light/Dark + compact demo pills + integrated `AppFooter`); and introduce a dedicated SaaS `AppSidebar` for `ADMIN`/`OBSERVER` plus a slim modern `AppHeader` for `TA`/`STUDENT`.
- **Kept**: Zero edits to any of the `15` existing Web test files (`52/52` existing Vitest tests passed unchanged), all `8` routes and RBAC guards, all `FAQ-01`–`FAQ-14` boundaries, `AppFooter` `role="contentinfo"` & `data-testid="build-commit"` on `/login` and all authenticated routes, and zero heavy native dependencies.
- **Changed**:
  - **Dependencies (`web/package.json`, `package-lock.json`):** Added `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`.
  - **UI Foundation (`web/src/lib/cn.ts`, `web/src/components/ui/{Button,button-variants,Badge,badge-variants,Card,Toast,toast-context}.ts(x)`, `web/src/components/{ThemeProvider,theme-context}.ts(x)`):** Built composable `cva`-based primitives mapped to `tokens.css` semantic variables, accessible `role="status"` toasts, and `localStorage`-persisted `leetkob-theme` switching.
  - **Root-Cause CSS Bug Fixes:** Added `min-width: 3.5rem; white-space: nowrap;` in `web/src/components/CodeViewer.module.css` (preventing 2-digit line numbers `10`–`15` from wrapping onto 2 lines) and added `.table caption` into `@container (width < 600px) { display: block; }` in `web/src/components/ResponsiveTable.module.css` (fixing narrow left-column caption on 390px mobile).
  - **Split-Screen Auth & Modern App Shell (`web/src/pages/LoginPage.tsx`, `web/src/App.tsx`, `web/src/components/{AppSidebar,AppHeader,AppFooter}.tsx`):** Replaced the flat 2-card login with a 55/45 Split-Screen (dark C++17 AST/LLM pipeline preview panel + semantic Light/Dark auth panel with segmented tabs, login password visibility toggle, compact 5-role quick-demo bar, and integrated `<AppFooter compact />`); added unified single-`<nav>` `AppSidebar` for `ADMIN`/`OBSERVER` (avoiding duplicate ARIA landmarks across breakpoints) and modern icon-equipped `AppHeader` for `TA`/`STUDENT`; removed unused `AppHeader.module.css` and `AppFooter.module.css`.
  - **New Tests (`web/src/components/wave1-shell-and-theme.spec.tsx`):** Added 3 tests covering `localStorage` theme persistence across remounts, Admin Sidebar vs TA Topbar shell selection, and Toast display/dismissal.
- **Rejected**: Rendering separate desktop Sidebar and mobile Topbar `<nav>` elements simultaneously (which would create duplicate links/buttons in the accessibility tree and break `getByRole` queries), or omitting `<AppFooter />` on `/login` (which would violate PA#5/PA#6 `Check the build` and `AppFooter.spec.tsx`).
- **Validation**:
  - Ran all 4 canonical offline quality gates across all 4 workspaces (`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` — `55/55` Web Vitest tests across `16/16` files, `0` existing tests modified).
  - Rebuilt `leetkob-web:latest` in `node:22.14-alpine` and visually verified live on `http://localhost:8080` via Playwright (`0` console errors/warnings, `0px` horizontal overflow): Split-Screen Login (Light & Dark + persisted reload), Admin Sidebar (Dark), TA Review Queue (`CodeViewer` line numbers `10`–`15` fixed on 1 line + slim `AppHeader`), and Student Mobile `390×844` (fixed full-width table `<caption>` + compact header).


---

## 2027-01-02 — UI/UX Wave 2: IDE CodeEditor, Accessible CopyButton & Upgraded TA Review / Student Solve Workspaces (`feat/ui-ux-wave2-workspaces`, Phạm An Ninh)

- **Tool**: Antigravity (Modern Web Guidance `copy-button` & `customize-scrollbar-color-and-thickness`, Wave 2 workspace implementation matching approved Draft 02 & Draft 03, Docker Alpine rebuild & live Playwright verification).
- **Asked for**: Implement Wave 2 of the approved UI/UX redesign on branch `feat/ui-ux-wave2-workspaces` off `main` (`ce40cad`): build an accessible IDE-style `CodeEditor` and 1-click `CopyButton`, upgrade `TaReviewQueuePage` (Draft 02) and `StudentLabSolvePage` (Draft 03) across Light/Dark & Mobile, preserve all PA#3–PA#6 rubric/FAQ invariants with zero existing test changes, and verify live in Docker.
- **Kept**: Zero edits to all `16` existing Web test files (`55/55` existing Vitest tests passed unchanged), Syllabus Rule (strictly no bulk-approve LLM button), `FAQ-09` (no default selection and no quick `V`/`P` shortcut buttons on unreviewed `unsure` findings), `FAQ-02`/`FAQ-08` pre-Publish privacy isolation, `FAQ-06` always-visible transparency notice, `FAQ-07` revision history, `FAQ-12`/`FAQ-13`/`FAQ-14` manual score & appeals flows, and SSE realtime updates with polling fallback.
- **Changed**:
  - **Reusable Wave 2 Components (`web/src/components/ui/CopyButton.tsx`, `web/src/components/CodeEditor.tsx`, `web/src/components/CodeEditor.module.css`, `web/src/components/CodeViewer.module.css`):** Built `CopyButton` following Modern Web Guidance (`navigator.clipboard.writeText` + focus-preserving fallback, never disables on feedback, deduped external `role="status"` region + Toast); built `CodeEditor` wrapping native `<textarea>` inside a dark IDE frame (`main.cpp` · `g++ -std=c++17 -O2`, scroll-synced 1-based line gutter, `Tab`/`Shift+Tab` indentation, `Ctrl+Enter` submit shortcut, live `Ln/Col` + UTF-8 byte progress bar, and dark `scrollbar-color`/`scrollbar-width` with WebKit fallback shared with `CodeViewer`).
  - **TA Review Queue (`web/src/pages/ta/TaReviewQueuePage.tsx`, `TaReviewQueuePage.module.css`):** Consolidated header, segmented Queue/Appeals tabs, Scope/Bucket filters, and direct Submission ID lookup strip; wrapped `CodeViewer` in a dark IDE header frame with 1-click `CopyButton` and highlighted evidence line summary pill; upgraded Queue cards, Finding cards, quick single-item `Xác nhận Vi phạm (V)` / `Bác / Đạt (P)` controls (withheld on unreviewed `unsure` per `FAQ-09`), and concise Toast feedback.
  - **Student Lab Solve (`web/src/pages/student/StudentLabSolvePage.tsx`, `StudentLabSolvePage.module.css`):** Upgraded Lab header with class/limit/status badges, added 1-click `Chép Input` on sample tests and `CopyButton` on `submissionId` (main card & source modal), replaced bare `<textarea>` with `CodeEditor`, and polished live SSE verdict badges, post-Publish official score card, and submission history active-row highlight.
  - **Visual Polish from Live Review (`web/src/components/AppHeader.tsx`):** Stripped parenthesized student-ID suffixes before deriving avatar initials (`SV Nguyễn Nhật Duy (23120244)` now renders `ND` instead of `D(`), and prevented wrapping on the quick `Xác nhận Vi phạm (V)` button.
  - **New Tests (`web/src/components/wave2-workspaces.spec.tsx`):** Added 3 tests covering `CodeEditor` (`Tab`/`Shift+Tab`/`Ctrl+Enter`/`Ln, Col`), `CopyButton` (clipboard API + `data-copied` + non-disabled + Toast), and `TaReviewQueuePage` dark IDE `CopyButton` + `FAQ-09` quick-action guard.
- **Rejected**: Replacing the native `<textarea>` with a heavy Monaco/CodeMirror runtime (would bloat bundle size and break simple accessible/mobile editing & existing textbox queries), or echoing full inline `role="status"` strings verbatim into Toast notifications (caused visual duplication and `getByText` ambiguity).
- **Validation**:
  - Ran all 4 canonical offline quality gates (`npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run test` across Gateway, Web `17/17` files / `58/58` tests, Judge, Checker, and Load Test Runner) + `npm run build --workspace=web`.
  - Rebuilt `leetkob-web:latest` in Docker (`node:22.14-alpine` -> `nginx-unprivileged:1.27-alpine`) and verified live on `http://localhost:8080` via Playwright (`0` console errors/warnings, `0px` horizontal overflow) across TA Review Queue (Light & Dark, line 10 highlight + CopyButton Toast) and Student Lab Solve (Light, Dark & Mobile `390×844` with `CodeEditor`).


---

## 2027-01-02 — UI/UX Wave 3: Admin Observability Dashboard, Data Table List Pages & 4-Step Create Lab Wizard (`feat/ui-ux-wave3-admin-and-wizard`, Phạm An Ninh)

- **Tool**: Antigravity (Modern Web Guidance `progress`, Wave 3 implementation matching approved Draft 04 & Draft 05, Docker Alpine rebuild & live Playwright verification).
- **Asked for**: Implement Wave 3 of the approved UI/UX redesign on branch `feat/ui-ux-wave3-admin-and-wizard` off `main` (`62926bb`): upgrade `AdminObservabilityPage` (Draft 04), Data Table list pages (`AdminClassesPage`, `TaClassLabsPage`, `StudentLabsPage`), and `TaCreateLabPage` (Draft 05 — numbered 4-step stepper, `+2 phút (Demo)` / `+1 giờ` / `+7 ngày` deadline presets, sticky bottom action bar), keeping all existing tests passing and verifying live in Docker.
- **Kept**: Zero edits to all `17` existing Web test files (`58/58` existing Vitest tests passed unchanged), single `<table>` invariant & native `<progress>` bar on `AdminObservabilityPage`, `OBSERVER` read-only RBAC isolation (no write controls), single page-level `<header>`/`banner` landmark across all pages, distinct DOM buttons for Step 3 `Tiếp theo` vs Step 4 `Tạo bài Lab` (`App.spec.tsx` regression guard), and full C2 ZIP upload & C7 BAN_LIST validation flows.
- **Changed**:
  - **Admin Observability (`web/src/pages/admin/AdminObservabilityPage.tsx`, `AdminObservabilityPage.module.css`):** Added top summary card with live `SLO OK · Webhook` status badge, upgraded native `<progress>` budget bar with an 80% warning threshold marker per Modern Web Guidance, structured 7 KPI cards in a `4 + 3` responsive grid with icons, converted hardcoded light-only service badges (`gateway`/`judge-worker`/`checker`) to semantic Dark-Mode-safe tokens, and added `SPANS OK` pill + 1-click `CopyButton` for `submissionId` and `traceId` on the 7-Span Trace Waterfall.
  - **Data Table List Pages (`web/src/pages/admin/AdminClassesPage.tsx`, `web/src/pages/ta/TaClassLabsPage.tsx`, `web/src/pages/student/StudentLabsPage.tsx`):** Added summary header cards, color-dotted Status Pills (`Đã công bố` / `Nháp — Chờ TA duyệt`, open/upcoming/closed deadline indicators), 1-click `CopyButton` next to Class Invite Codes (`LK-24CLC1`, etc.), `whitespace-nowrap` badges & horizontal action button rows, and `closedby="any"` on modal dialogs.
  - **TA Create Lab Wizard (`web/src/pages/ta/TaCreateLabPage.tsx`):** Replaced underline tabs with Draft 05's 4-card Numbered Stepper (`role="tablist"` / `role="tab"`), added `+2 phút (Demo)`, `+1 giờ`, and `+7 ngày` deadline presets (`FAQ-12`), added `XSS-Safe Preview` badge beside Markdown preview, and anchored a frosted-glass Sticky Bottom Action Bar (`data-testid="wizard-sticky-bar"`).
  - **New Tests (`web/src/components/wave3-admin-and-wizard.spec.tsx`):** Added 3 tests verifying deadline presets + 4-step stepper + sticky bar, 1-click Invite Code `CopyButton` on Admin/TA views, and Observability single-`<table>` + 80% marker + Trace `CopyButton`.
- **Rejected**: Using nested `<header>` elements for inner page cards (caught immediately by `wave1-shell-and-theme.spec.tsx` creating duplicate `banner` landmarks) or firing a Toast on Observability manual refresh (would create a duplicate `role="status"` node alongside the polite refresh timestamp).
- **Validation**:
  - Ran all 4 canonical offline quality gates (`npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run test` across Gateway, Web `18/18` files / `61/61` tests, Judge, Checker, and Load Test Runner).
  - Rebuilt `leetkob-web:latest` in Docker (`node:22.14-alpine` -> `nginx-unprivileged:1.27-alpine`) and verified live on `http://localhost:8080` via Playwright (`0` console errors/warnings, `0px` horizontal overflow) across `/admin/classes`, `/admin/observability`, `/ta/classes/class_cs101`, and `/ta/classes/class_cs101/labs/new` (Light & Dark Mode + `+2 phút (Demo)` preset + sticky action bar).


---

## 2027-01-02 — UI/UX Polish: Fixed Split-Screen Login Panel, Unified Admin Topbar & Clean Icon Buttons (`fix/login-split-panel-sticky`, Phạm An Ninh)

- **Tool**: Antigravity (UI/UX refinement, Vitest verification, Docker Alpine rebuild & live Playwright check).
- **Asked for**: Fix 3 post-review UI/UX details on `fix/login-split-panel-sticky` off `main` (`937b483`): (1) keep the left dark showcase panel on `/login` fixed with zero shift when switching between `Đăng nhập` and `Đăng ký (Sinh viên)`, (2) remove the duplicate `+` character next to `+`-styled icons (`FolderPlus`, `UserPlus`, `Plus`) on Admin/TA create & enroll buttons, and (3) unify `ADMIN` and `OBSERVER` pages onto the shared `AppHeader` Topbar instead of a separate sidebar.
- **Kept**: All `61/61` Web Vitest tests passing (updating only `wave1-shell-and-theme.spec.tsx` to assert the unified Topbar for `ADMIN` and `TA`), zero edits to existing rubric/FAQ contract tests (`sr-only` preserves the `+` accessible label prefix on create/enroll buttons), and full Light/Dark & Mobile responsiveness.
- **Changed**:
  - **Split-Screen Login (`web/src/pages/LoginPage.tsx`):** Locked the desktop split container to `lg:h-screen lg:overflow-hidden` with a fixed-height left showcase panel (`lg:h-screen`) and an independently scrollable right auth panel (`lg:h-screen lg:overflow-y-auto` + `scrollbar-gutter: stable`), eliminating vertical/horizontal shift when toggling auth tabs.
  - **Icon Button Polish (`web/src/pages/admin/AdminClassesPage.tsx`, `web/src/pages/ta/TaClassLabsPage.tsx`):** Wrapped the leading `+` in `<span className="sr-only">` beside `FolderPlus`, `UserPlus`, and `Plus` icons so buttons display cleanly without duplicate `+` glyphs while keeping existing accessible names intact.
  - **Unified Topbar Shell (`web/src/App.tsx`, removed `web/src/components/AppSidebar.tsx`, updated `web/src/components/wave1-shell-and-theme.spec.tsx`):** Routed `ADMIN` and `OBSERVER` views through the same `AppHeader` Topbar used by `TA` and `STUDENT` (displaying `Quản lý Lớp học` and `Giám sát & Chi phí LLM` for `ADMIN`, and read-only `Giám sát hệ thống (Chỉ đọc)` for `OBSERVER`).
  - **Clean Page Headings (`AdminClassesPage.tsx`, `AdminObservabilityPage.tsx`, `TaClassLabsPage.tsx`, `TaReviewQueuePage.tsx`, updated heading regexes in `admin-observability-i4.spec.tsx` & `observability-d4.spec.tsx`):** Removed redundant `(Admin)`, `(Trợ giảng)`, and `(TA)` role suffixes from page `<h1>` headings since the Topbar already shows the user role badge (keeping `(Chỉ đọc — Observer)` on Observer read-only mode).
  - **Human-Readable TA Names (`AdminClassesPage.tsx`, `proposal-faq-ui.spec.tsx`):** Mapped `cls.taIds` via the loaded `GET /users?role=TA` list so the `TA phụ trách` column displays each TA's full name on the primary line with their monospace user ID (`usr_ta_01`) cleanly tucked underneath.
  - **RBAC Alignment for Lab Creation (`TaClassLabsPage.tsx`, `App.tsx`, `mock-client.ts`, `wave3-admin-and-wizard.spec.tsx`):** Hidden `Tạo bài Lab mới` / `Tạo bài Lab đầu tiên` actions when logged in as `ADMIN`, tightened `/ta/classes/:classId/labs/new` route guard and `MockApiClient.createLab` to `TA`-only so frontend UI matches live Gateway `POST /classes/:classId/labs` (`403 Only TAs may create labs.`), and added a regression unit test.
- **Rejected**: Keeping two separate navigation shells (`AppSidebar` for Admin/Observer vs `AppHeader` for TA/Student) or removing the `+` from the accessible name (which would unnecessarily break existing button-name test assertions).
- **Validation**:
  - `npm run format:check --workspace=web`, `npm run lint --workspace=web`, `npm run typecheck --workspace=web`, `npm run test --workspace=web` (`18/18` files, `61/61` tests passed).
  - Rebuilt `leetkob-web:latest` in Docker (`node:22.14-alpine` -> `nginx-unprivileged:1.27-alpine`) and verified live on `http://localhost:8080` via Playwright: `0px` X/Y/height shift on `/login` left panel across tab switches, unified Topbar (`hasBanner: true`, `hasSidebar: false`) and single-glyph `Tạo lớp học mới` button on `/admin/classes` (`0` console errors/warnings, `0px` horizontal overflow).


---

## 2027-01-02 — UI/UX Polish & Strict TA-Only RBAC Alignment on Class Labs, Constraints & Review Queue (`fix/class-labs-navigation-polish`, Phạm An Ninh)

- **Tool**: Antigravity (Gateway + Web RBAC hardening, API contract alignment, Jest/Vitest & Docker Alpine rebuild).
- **Asked for**:
  1. Replace the redundant bottom class-tab bar on `TaClassLabsPage` (`/ta/classes/:classId`): show a `← Quay lại Quản lý Lớp học` breadcrumb for `ADMIN` (who already chose a specific class from `/admin/classes`), and use a compact fixed-width header dropdown (`Chuyển lớp phụ trách`) only for `TA` accounts assigned to multiple classes.
  2. Clean up the Split-Screen Login showcase panel by removing the bottom caption strip (`JWT HS256 & Refresh Token Rotation` / `Khoa CNTT — ĐH KHTN TP.HCM`) and moving the `LIVE HTTP · Sandbox ON` status badge to the bottom-left corner.
  3. Enforce strict `Proposal §1.1` / `FAQ-01` / `FAQ-07` role separation end-to-end (both Gateway API and Web UI): make constraint editing (`PATCH /labs/:labId/constraints`) and the full TA review/grading/publishing/appeal workflow (`review-queue`, `review`, `findings`, `manual-score`, `bulk-approve-hard-rule`, `publish`, `appeals`) strictly `TA`-only (`403 Forbidden` for `ADMIN`), hiding `Mở Hàng chờ Review`, `Sửa ràng buộc`, and the `Thao tác` column on `TaClassLabsPage` for `ADMIN`.
- **Kept**: Read-only Admin visibility on `/classes`, `/classes/:classId/labs`, `/labs/:labId`, `/labs/:labId/constraints/revisions`, `/labs/:labId/submissions`, `/submissions/:submissionId/source`, and class roster enrollment (`POST /classes/:classId/enrollments`), plus full multi-class switching for TAs.
- **Changed**:
  - **Gateway RBAC (`gateway/src/labs/labs.controller.ts`, `gateway/src/labs/labs.service.ts`, `gateway/src/submissions/submissions.service.ts`):** Tightened `PATCH /labs/:labId/constraints` and `requireTaLabAccess` (covering `GET /labs/:labId/review-queue`, `GET /labs/:labId/submissions/:submissionId/review`, `GET /submissions/:submissionId` for non-students, `PATCH .../findings/:findingId`, `PATCH .../manual-score`, `POST .../bulk-approve-hard-rule`, `POST /labs/:labId/publish`, `GET/PATCH /labs/:labId/appeals`) to require `role === 'TA'` with owning-class check (`403 Forbidden` for `ADMIN`).
  - **Web UI & Mock RBAC (`web/src/pages/ta/TaClassLabsPage.tsx`, `web/src/App.tsx`, `web/src/api/mock-client.ts`, `web/src/pages/LoginPage.tsx`, `web/src/components/AppHeader.tsx`, `TaConstraintsModal.tsx`, `TaCreateLabPage.tsx`, `TaReviewQueuePage.tsx`, `StudentLabsPage.tsx`, `StudentLabSolvePage.tsx`, `AdminClassesPage.tsx`, `AdminObservabilityPage.tsx`):** Removed floating class `tablist`; added `← Quay lại Quản lý Lớp học` breadcrumb for `ADMIN` and inline `w-52 truncate` `Chuyển lớp phụ trách` dropdown for multi-class `TA`; hid `Mở Hàng chờ Review`, `Sửa ràng buộc`, and the `Thao tác` table column for `ADMIN`; restricted `/ta/labs/:labId/review` route guard and `MockApiClient` constraint-edit/review/grading/publish/appeal methods to `TA`-only; removed the `LIVE HTTP` / `MOCK API` badge from `AppHeader`, streamlined `LoginPage` left panel to show only `Sandbox ON` / `Offline Demo` at bottom-left, and stripped all internal `FAQ-XX` spec tags from user-facing UI copy (updating corresponding Web test selectors).
  - **API Contracts (`docs/contract/auth-and-labs.md`, `docs/contract/reviews-and-results.md`):** Updated RBAC matrices and endpoint auth sections to document `403 Forbidden` for `ADMIN` on `PATCH /labs/{labId}/constraints` and all TA review/grading/publish/appeal routes.
  - **Regression Tests (`gateway/test/constraint-revisions-faq07.contract.spec.ts`, `gateway/test/reviews-and-results.contract.spec.ts`, `web/src/components/wave3-admin-and-wizard.spec.tsx`):** Added `ADMIN` `403` contract assertions across constraint editing and all 9 TA review/grading/publish/appeal endpoints (while verifying read-only `GET /constraints/revisions` stays `200`), and extended Web unit tests to assert hidden `Thao tác` column/buttons and `HTTP 403` on `/ta/labs/lab_1/review` for `ADMIN`.
- **Validation**: `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run test --workspace=gateway` (`30/30` suites, `170/170` tests passed), `npm run test --workspace=web` (`18/18` files, `62/62` tests passed), and Docker rebuild of `gateway` + `web` (`docker compose up -d --build --no-deps gateway web`).


---

## 2027-01-02 — UI/UX Polish Round 2: Login Screen, Constraints Single Source of Truth & Review Queue Fixes (`fix/ui-polish-round-2`, Phạm An Ninh)

- **Tool**: Antigravity (UI/UX refinement, bug fixes, Vitest & Docker Alpine rebuild).
- **Asked for**: Polish remaining visual, copy, and state-sync rough edges across Login, Class Labs, Constraints editing, and the TA Review Queue workbench.
- **Kept**: Full backwards compatibility for legacy labs in `TaConstraintsModal` and zero regressions across all `18/18` Web Vitest suites (`62/62` tests).
- **Changed**:
  - **Login Page (`web/src/pages/LoginPage.tsx`, `web/src/App.spec.tsx`, `web/src/api/backend-wiring.spec.tsx`):** Removed bottom-left `Sandbox ON` pill and redundant 3 feature chips; centered left showcase column vertically and horizontally (`justify-center`, `mx-auto max-w-2xl`) and boosted dark-surface contrast (`text-slate-300`/`text-slate-200`, brighter line numbers and step card titles); unified all copy into Vietnamese (including `// C1: cấm dùng std::sort` and `2. Soát AST & LLM`); aligned password eye toggle buttons (`h-auto w-11 self-stretch border-line-strong px-0`) on both Login and Register tabs; enlarged `Đăng nhập LeeTKOB` heading (`text-3xl`) and removed redundant subtitle; moved quick demo accounts into a compact trigger button (`Chọn tài khoản mẫu (5)`) opening a native `<dialog className="app-dialog">`.
  - **Class Labs Progress Column (`web/src/pages/ta/TaClassLabsPage.tsx`):** Fixed misleading `{submissionCount} bài ({pendingReviewCount} AC)` label (which displayed `1 bài (2 AC)` when 1 submission had 2 pending constraint findings) to **Bài nộp / Chờ duyệt** (`{submissionCount} bài nộp` + blue `{pendingReviewCount} mục chờ duyệt` badge).
  - **Constraints Single Source of Truth (`web/src/utils/constraints.ts`, `web/src/pages/ta/TaCreateLabPage.tsx`, `web/src/components/TaConstraintsModal.tsx`, `web/src/api/mock-client.ts`, `web/src/api/proposal-faq-ui.spec.tsx`):** Fixed misaligned deduction input by moving hint below the input (`Chỉ được giữ hoặc giảm (≤ Nđ)`); removed redundant manual `banPatterns` text inputs and replaced them with live auto-parsed AST symbol preview chips (`AST tự động chặn (N): ...`) mirroring `checker/src/hard_rules.py` while preserving untouched legacy constraint patterns on edit.
  - **TA Review Queue Fixes (`web/src/pages/ta/TaReviewQueuePage.tsx`, `web/src/pages/ta/TaReviewQueuePage.module.css`, `web/src/components/wave2-workspaces.spec.tsx`):** Fixed stale-draft bug where quick `V`/`P` decisions left the deduction input showing `0` instead of the newly saved deduction (`loadDetail(..., true, false)` + auto-restoring configured deduction when switching select to `VIOLATION`); updated post-Publish states (`Xem ràng buộc`, disabled green `Đã công bố điểm` button, accurate post-Publish manual-score hint); pinned left submission list and center C++ CodeViewer with desktop `sticky` layout; collapsed detailed decision forms behind a 1-click toggle for already-decided findings (keeping pending/`unsure` forms expanded); widened decision dropdown labels to prevent truncation and removed remaining internal jargon (`(demo)`, `Syllabus Rule`, `Proposal §2.5`, raw DB enum suffixes).
  - **Student Lab Solve Polish (`web/src/pages/student/StudentLabSolvePage.tsx`, `web/src/pages/student/StudentLabSolvePage.module.css`, `web/src/components/CodeEditor.tsx`):** Displayed `Đã hết hạn nộp` (with `<Lock />` icon) directly on the disabled submit button, disabled `.cpp` upload and `CodeEditor` input (hiding `Tab` / `Ctrl+Enter` shortcut hints & clear button when locked), and prioritized the **Kết quả bài nộp & Điểm chính thức** card above the expired submission form whenever a student already has a submission; moved `Xem lại mã nguồn đã nộp` up into the result card header; collapsed `Lịch sử điều chỉnh điểm sau công bố` to the latest 2 items by default with a `Xem thêm N lần trước` / `Thu gọn` toggle (`max-h-72 overflow-y-auto` when expanded) and clean Vietnamese status labels (`Xác nhận vi phạm`, `Gỡ vi phạm · Đạt`); standardized score units (`10đ` / `-4đ`), bolded `AC` inline in the redesigned transparency notice card, removed internal `(Idempotency-Key)` caption beside submit, unified sample test headings (`Ví dụ minh họa`, `Đầu vào (Input)`, `Đầu ra (Output)`) with equalized heights (`grid-template-rows: auto 1fr`), and removed the misleading green `Hợp lệ` badge from `CodeEditor` footer so only the red `Vượt giới hạn 64 KB` warning displays when over limit.
- **Validation**: `npm run format:check --workspace=web`, `npm run lint --workspace=web`, `npm run typecheck --workspace=web`, `npm run test --workspace=web` (`18/18` files, `62/62` tests passed), and Docker Alpine `leetkob-web:latest` rebuild.
