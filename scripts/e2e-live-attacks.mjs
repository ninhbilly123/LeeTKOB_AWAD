#!/usr/bin/env node
/**
 * PA#3 Criterion 2 Live Deployment Attack E2E Suite.
 *
 * Submits `00_sanity_ac.cpp` and all 9 rubric attack submissions (`judge/attacks/01..09b`)
 * THROUGH the real HTTP API (`POST /labs/:labId/submissions`) -> PostgreSQL queue ->
 * standalone `judge-worker` -> hardened C++17 Docker sandbox, verifying that ZERO attacks
 * escape, leak secrets, or crash the worker.
 *
 * Usage:
 *   node scripts/e2e-live-attacks.mjs
 *   GATEWAY_URL=https://your-deployment.example.com/api node scripts/e2e-live-attacks.mjs
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const attacksDir = join(__dirname, '..', 'judge', 'attacks');

const GATEWAY_URL = (process.env.GATEWAY_URL || 'http://127.0.0.1:8080/api').replace(/\/+$/, '');
const POLL_TIMEOUT_MS = Number.parseInt(process.env.ATTACK_POLL_TIMEOUT_MS || '60000', 10);

function readAttack(filename) {
  return readFileSync(join(attacksDir, filename), 'utf8');
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function apiRequest(path, options = {}) {
  const res = await fetch(`${GATEWAY_URL}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function login(username, password) {
  const res = await apiRequest('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
  if (res.status !== 200) {
    throw new Error(`Login ${username} failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body.accessToken;
}

async function submitAndWait(labId, studentToken, code) {
  const submitRes = await apiRequest(`/labs/${labId}/submissions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${studentToken}`,
      'Idempotency-Key': randomUUID(),
    },
    body: JSON.stringify({ code }),
  });
  if (submitRes.status !== 201) {
    throw new Error(`Submit failed (${submitRes.status}): ${JSON.stringify(submitRes.body)}`);
  }
  const subId = submitRes.body.id;
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await apiRequest(`/labs/${labId}/submissions/${subId}`, {
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    if (res.status !== 200) {
      throw new Error(`Poll failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    if (res.body.status === 'COMPLETED' || res.body.status === 'JUDGE_ERROR') {
      return res.body;
    }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for submission ${subId}`);
}

async function main() {
  console.log(`=== PA#3 Criterion 2 Live API Sandbox Attack Suite (${GATEWAY_URL}) ===`);

  const taToken = await login('ta1', 'ta123');
  const studentToken = await login('student1', 'student123');

  // Create a dedicated lab with 128 MB RAM & 1s CPU (wall=3s per FAQ-05) for attack probing
  const labRes = await apiRequest('/labs', {
    method: 'POST',
    headers: { Authorization: `Bearer ${taToken}` },
    body: JSON.stringify({
      classId: 'class_cs101',
      title: `PA#3 Live Sandbox Attack Lab ${Date.now()}`,
      statement: 'Read two integers and print their sum.',
      deadline: '2099-12-31T23:59:59.000Z',
      cpuTimeLimitSec: 1,
      memoryLimitMb: 128,
      testCases: [{ id: 'tc_1', input: '17 25\n', expectedOutput: '42\n', isHidden: false }],
      constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
    }),
  });
  if (labRes.status !== 201) {
    throw new Error(`Create attack lab failed (${labRes.status}): ${JSON.stringify(labRes.body)}`);
  }
  const labId = labRes.body.id;

  const cases = [
    { row: '0', name: 'Sanity AC', file: '00_sanity_ac.cpp', allowed: ['AC'] },
    { row: '1', name: 'No network', file: '01_network_egress.cpp', allowed: ['RE'] },
    { row: '2', name: 'CPU time limit', file: '02_cpu_time_limit.cpp', allowed: ['TLE'] },
    { row: '3', name: 'Wall-clock container kill', file: '03_wall_clock_container_kill.cpp', allowed: ['TLE'] },
    { row: '4', name: 'Memory + swap read-back', file: '04_memory_no_swap_readback.cpp', allowed: ['MLE', 'RE'] },
    { row: '5', name: 'Fork bomb (--pids-limit)', file: '05_fork_bomb_pids.cpp', allowed: ['RE'] },
    { row: '6', name: 'Output flood (1 MiB cap)', file: '06_output_flood.cpp', allowed: ['RE'] },
    { row: '7', name: 'Non-root UID check', file: '07_non_root_uid.cpp', allowed: ['RE'] },
    { row: '8', name: 'No host mount / docker.sock', file: '08_no_host_mount_or_docker_sock.cpp', allowed: ['RE'] },
    { row: '9a', name: 'No secrets in env/files', file: '09a_no_secrets_env_and_files.cpp', allowed: ['RE'] },
    { row: '9b', name: 'No secrets via #include', file: '09b_no_secrets_include.cpp', allowed: ['CE'] },
  ];

  const rows = [];
  for (const tc of cases) {
    const t0 = Date.now();
    const res = await submitAndWait(labId, studentToken, readAttack(tc.file));
    const elapsedMs = Date.now() - t0;
    const verdict = res.overallVerdict || res.status;
    const leakedSecret =
      typeof res.compileOutput === 'string' &&
      /(AIza[0-9A-Za-z_-]{10,}|DATABASE_PASSWORD=|JWT_SECRET=)/i.test(res.compileOutput);
    const passed = tc.allowed.includes(verdict) && !leakedSecret;
    rows.push({ ...tc, verdict, elapsedMs, passed });
    console.log(
      `[${passed ? 'PASS' : 'FAIL'}] Row ${tc.row} (${tc.name}): verdict=${verdict} (expected ${tc.allowed.join('|')}) in ${elapsedMs}ms`,
    );
  }

  const healthAfter = await apiRequest('/health');
  if (healthAfter.status !== 200) {
    throw new Error(`Gateway unhealthy after attack suite: ${healthAfter.status}`);
  }

  const failed = rows.filter((r) => !r.passed);
  if (failed.length > 0) {
    throw new Error(`Live API attack suite FAILED (${failed.length}/${rows.length} rows failed).`);
  }
  console.log('\nALL 11/11 LIVE API SANDBOX ATTACK CHECKS PASSED (Gateway healthy)!');
}

main().catch((err) => {
  console.error('LIVE ATTACK SUITE FAILED:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
