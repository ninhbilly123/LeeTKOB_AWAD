import {
  HttpCheckerClient,
  type CheckerClient,
  type CheckerRequest,
} from '../src/checker/checker-http.client';
import { loadWorkerConfig } from '../src/config';
import { InMemoryJobStore } from '../src/queue/job-store';
import { JudgeWorker } from '../src/queue/worker';
import type { SandboxRunner } from '../src/sandbox/runner.interface';
import type { CheckerResult, SandboxExecutionResult, SubmissionJob } from '../src/types';

function makeCheckJob(overrides: Partial<SubmissionJob> = {}): SubmissionJob {
  return {
    id: overrides.id ?? 'job_cost_1',
    submissionId: overrides.submissionId ?? 'sub_cost_1',
    labId: overrides.labId ?? 'lab_budget_a',
    studentId: overrides.studentId ?? 'std_1',
    studentIdentifiers: ['std_1'],
    statement: '# Merge Sort',
    code: 'int main() { return 0; }\n',
    submittedAt: '2026-12-02T10:00:00.000Z',
    limits: {
      cpuTimeSec: 1,
      wallTimeSec: 3,
      memoryMb: 256,
      maxProcesses: 16,
      outputLimitBytes: 1048576,
    },
    testCases: [{ id: 'tc1', input: '1\n', expectedOutput: '1\n' }],
    constraints: [{ id: 'C2', code: 'C2', text: 'Implement merge sort yourself.', deduction: 4 }],
    stage: 'CHECK',
    status: 'PENDING',
    attempts: 0,
    lastError: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  };
}

const noopSandbox: SandboxRunner = {
  evaluate: async (): Promise<SandboxExecutionResult> => ({
    overallVerdict: 'AC',
    compileOutput: null,
    testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 2048 }],
    maxTimeMs: 10,
    maxMemoryKb: 2048,
  }),
};

describe('E3 + I1 + I4: USD Cost Caps (Per-Lab & Total) and X-Request-Id Trace Propagation', () => {
  it('loadWorkerConfig parses MAX_LLM_COST_USD_PER_LAB ($2 default) and MAX_LLM_COST_USD_TOTAL ($100 default) while blocking LLM API keys', () => {
    const defaults = loadWorkerConfig({
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/leetkob',
    });
    expect(defaults.maxLlmCallsPerLab).toBe(200);
    expect(defaults.maxLlmCostUsdPerLab).toBe(2.0);
    expect(defaults.maxLlmCostUsdTotal).toBe(100.0);

    const custom = loadWorkerConfig({
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/leetkob',
      MAX_LLM_CALLS_PER_LAB: '150',
      MAX_LLM_COST_USD_PER_LAB: '1.5',
      MAX_LLM_COST_USD_TOTAL: '80',
    });
    expect(custom.maxLlmCallsPerLab).toBe(150);
    expect(custom.maxLlmCostUsdPerLab).toBe(1.5);
    expect(custom.maxLlmCostUsdTotal).toBe(80);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/leetkob',
        MAX_LLM_COST_USD_PER_LAB: '-1',
      }),
    ).toThrow(/MAX_LLM_COST_USD_PER_LAB/);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/leetkob',
        ANTHROPIC_API_KEY: 'sk-forbidden',
      }),
    ).toThrow(/Security violation/);
  });

  it('enforces per-lab USD cost cap ($2.00) even when call count is below MAX_LLM_CALLS_PER_LAB, without blocking other labs', async () => {
    const store = new InMemoryJobStore();
    const received: CheckerRequest[] = [];
    const logs: string[] = [];

    const fakeChecker: CheckerClient = {
      check: async (req: CheckerRequest): Promise<CheckerResult> => {
        received.push(req);
        return {
          submissionId: req.submissionId,
          results: [
            {
              constraint: 'C2',
              source: 'LLM',
              verdict: req.costCapExceeded ? 'unsure' : 'pass',
              evidence: [],
              unsureReason: req.costCapExceeded ? 'COST_CAP_EXCEEDED' : null,
              reason: req.costCapExceeded ? 'Lab cost cap reached' : 'OK',
            },
          ],
          model: req.costCapExceeded ? null : 'claude-haiku-4-5-20251001',
          promptVersion: req.costCapExceeded ? null : 'v1',
          checkedAt: '2026-12-02T10:00:05.000Z',
          callLogs: req.costCapExceeded
            ? []
            : [
                {
                  requestId: `req_${req.submissionId}`,
                  model: 'claude-haiku-4-5-20251001',
                  promptVersion: 'v1',
                  constraints: ['C2'],
                  sanitizedPrompt: 'sanitized',
                  inputTokens: 1_000_000,
                  outputTokens: 210_000,
                  latencyMs: 320,
                  estimatedCostUsd: 2.05, // Exceeds $2.00 per-lab cap in 1 call
                  status: 'OK',
                },
              ],
        };
      },
    };

    const worker = new JudgeWorker({
      workerId: 'w_cost_test',
      jobStore: store,
      sandboxRunner: noopSandbox,
      checkerClient: fakeChecker,
      maxLlmCallsPerLab: 200,
      maxLlmCostUsdPerLab: 2.0,
      maxLlmCostUsdTotal: 100.0,
      logger: (msg) => logs.push(msg),
    });

    // Submission 1 in lab A runs under cap and spends $2.05
    store.enqueue(makeCheckJob({ id: 'j1', submissionId: 'sub_a1', labId: 'lab_a' }));
    await worker.drainOnce();
    expect(received[0].costCapExceeded).toBe(false);
    expect(received[0].requestId).toBe('job:j1:sub:sub_a1');

    // Submission 2 in lab A has only 1 call (< 200) but lab cost is $2.05 >= $2.00 -> COST_CAP_EXCEEDED!
    store.enqueue(makeCheckJob({ id: 'j2', submissionId: 'sub_a2', labId: 'lab_a' }));
    await worker.drainOnce();
    expect(received[1].costCapExceeded).toBe(true);
    expect(store.findings.get('sub_a2')?.get('C2')?.unsureReason).toBe('COST_CAP_EXCEEDED');
    expect(logs.some((line) => line.includes('"capReason":"usd_per_lab"'))).toBe(true);

    // Submission 1 in lab B is still under lab B's $2.00 cap and global $100.00 cap -> runs normally!
    store.enqueue(makeCheckJob({ id: 'j3', submissionId: 'sub_b1', labId: 'lab_b' }));
    await worker.drainOnce();
    expect(received[2].costCapExceeded).toBe(false);
  });

  it('enforces global USD spending cap ($100.00) across all labs once total cost reaches limit', async () => {
    const store = new InMemoryJobStore();
    const received: CheckerRequest[] = [];
    const logs: string[] = [];

    const fakeChecker: CheckerClient = {
      check: async (req: CheckerRequest): Promise<CheckerResult> => {
        received.push(req);
        return {
          submissionId: req.submissionId,
          results: [
            {
              constraint: 'C2',
              source: 'LLM',
              verdict: req.costCapExceeded ? 'unsure' : 'pass',
              evidence: [],
              unsureReason: req.costCapExceeded ? 'COST_CAP_EXCEEDED' : null,
              reason: req.costCapExceeded ? 'Global cap reached' : 'OK',
            },
          ],
          model: req.costCapExceeded ? null : 'claude-haiku-4-5-20251001',
          promptVersion: req.costCapExceeded ? null : 'v1',
          checkedAt: '2026-12-02T10:00:05.000Z',
          callLogs: req.costCapExceeded
            ? []
            : [
                {
                  requestId: `req_${req.submissionId}`,
                  model: 'claude-haiku-4-5-20251001',
                  promptVersion: 'v1',
                  constraints: ['C2'],
                  sanitizedPrompt: 'sanitized',
                  inputTokens: 1000,
                  outputTokens: 200,
                  latencyMs: 250,
                  estimatedCostUsd: 100.0,
                  status: 'OK',
                },
              ],
        };
      },
    };

    const worker = new JudgeWorker({
      workerId: 'w_global_cap',
      jobStore: store,
      sandboxRunner: noopSandbox,
      checkerClient: fakeChecker,
      maxLlmCallsPerLab: 200,
      maxLlmCostUsdPerLab: 200.0,
      maxLlmCostUsdTotal: 100.0,
      logger: (msg) => logs.push(msg),
    });

    store.enqueue(makeCheckJob({ id: 'g1', submissionId: 'sub_g1', labId: 'lab_1' }));
    await worker.drainOnce();
    expect(received[0].costCapExceeded).toBe(false);

    // Brand-new lab_2 with 0 calls is still halted because total spend >= $100.00!
    store.enqueue(makeCheckJob({ id: 'g2', submissionId: 'sub_g2', labId: 'lab_2' }));
    await worker.drainOnce();
    expect(received[1].costCapExceeded).toBe(true);
    expect(store.findings.get('sub_g2')?.get('C2')?.unsureReason).toBe('COST_CAP_EXCEEDED');
    expect(logs.some((line) => line.includes('"capReason":"usd_total"'))).toBe(true);
  });

  it('HttpCheckerClient forwards X-Request-Id header without injecting requestId into the JSON body', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const client = new HttpCheckerClient({
      baseUrl: 'http://checker.local:8000',
      fetchFn: async (input, init) => {
        calls.push({
          url: String(input),
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: String(init?.body ?? ''),
        });
        return new Response(
          JSON.stringify({
            submissionId: 'sub_trace_1',
            results: [
              {
                constraint: 'C2',
                source: 'LLM',
                verdict: 'pass',
                evidence: [],
                unsureReason: null,
                reason: 'OK',
              },
            ],
            model: 'claude-haiku-4-5-20251001',
            promptVersion: 'v1',
            checkedAt: '2026-12-02T10:00:05.000Z',
            callLogs: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    await client.check({
      submissionId: 'sub_trace_1',
      statement: '# Sort',
      sourceCode: 'int main() { return 0; }\n',
      constraints: [{ id: 'C2', text: 'Use merge sort.' }],
      studentIdentifiers: ['std_1'],
      costCapExceeded: false,
      requestId: 'job:j99:sub:sub_trace_1',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].headers['X-Request-Id']).toBe('job:j99:sub:sub_trace_1');
    const parsedBody = JSON.parse(calls[0].body) as Record<string, unknown>;
    expect(parsedBody.requestId).toBeUndefined();
  });
});
