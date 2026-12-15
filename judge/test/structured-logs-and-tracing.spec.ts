import {
  HttpCheckerClient,
  type CheckerClient,
  type CheckerRequest,
} from '../src/checker/checker-http.client';
import { InMemoryJobStore } from '../src/queue/job-store';
import { JudgeWorker } from '../src/queue/worker';
import type { SandboxRunner } from '../src/sandbox/runner.interface';
import type { CheckerResult, SandboxExecutionResult, SubmissionJob } from '../src/types';

function makeJob(overrides: Partial<SubmissionJob> = {}): SubmissionJob {
  return {
    id: overrides.id ?? 'job_d3_1',
    submissionId: overrides.submissionId ?? 'sub_d3_1',
    traceId: overrides.traceId,
    labId: overrides.labId ?? 'lab_d3_1',
    studentId: overrides.studentId ?? 'std_23120244',
    studentIdentifiers: overrides.studentIdentifiers ?? [
      'std_23120244',
      'student1',
      'duy23120244@student.hcmus.edu.vn',
      'Nguyễn Nhật Duy',
    ],
    statement: '# Merge Sort',
    code: '#include <iostream>\nint main() { return 0; }\n',
    submittedAt: '2026-12-15T10:00:00.000Z',
    limits: {
      cpuTimeSec: 1,
      wallTimeSec: 3,
      memoryMb: 256,
      maxProcesses: 16,
      outputLimitBytes: 1048576,
    },
    testCases: [{ id: 'tc1', input: '1\n', expectedOutput: '1\n' }],
    constraints: [
      { id: 'C1', code: 'C1', text: 'Do not call `std::sort`.', deduction: 3 },
      { id: 'C2', code: 'C2', text: 'Implement merge sort yourself.', deduction: 4 },
    ],
    stage: overrides.stage ?? 'JUDGE',
    status: 'PENDING',
    attempts: 0,
    lastError: null,
    createdAt: overrides.createdAt ?? '2026-12-15T10:00:00.000Z',
  };
}

describe('PA#5 Task D3: Judge Worker Structured JSON Logs, Cross-Queue Trace Spans & PII/Secret Redaction', () => {
  it('emits 100% structured JSON logs, propagates Gateway traceId to checker, and records all 6 worker/checker spans plus logs', async () => {
    const store = new InMemoryJobStore();
    const emittedLines: string[] = [];
    const checkerRequests: CheckerRequest[] = [];

    const sandbox: SandboxRunner = {
      evaluate: async (): Promise<SandboxExecutionResult> => ({
        overallVerdict: 'AC',
        compileOutput: null,
        testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 12, memoryKb: 2048 }],
        maxTimeMs: 12,
        maxMemoryKb: 2048,
      }),
    };

    const checker: CheckerClient = {
      check: async (req: CheckerRequest): Promise<CheckerResult> => {
        checkerRequests.push(req);
        return {
          submissionId: req.submissionId,
          results: [
            {
              constraint: 'C1',
              source: 'HARD_RULE',
              verdict: 'pass',
              evidence: [],
              unsureReason: null,
              reason: null,
            },
            {
              constraint: 'C2',
              source: 'LLM',
              verdict: 'pass',
              evidence: [],
              unsureReason: null,
              reason: 'Merge sort verified.',
            },
          ],
          model: 'claude-haiku-4-5-20251001',
          promptVersion: 'v1',
          checkedAt: '2026-12-15T10:00:02.000Z',
          hardRulesMs: 14,
          hardRulesStartedAt: '2026-12-15T10:00:01.000Z',
          hardRulesEndedAt: '2026-12-15T10:00:01.014Z',
          callLogs: [
            {
              callOrdinal: 1,
              requestId: 'msg_01providerreq',
              model: 'claude-haiku-4-5-20251001',
              promptVersion: 'v1',
              constraints: ['C2'],
              sanitizedPrompt: 'TOP_SECRET_SANITIZED_PROMPT_MUST_NOT_APPEAR_IN_SPANS',
              rawResponse: '{"raw":"RAW_RESPONSE_MUST_NOT_APPEAR_IN_SPANS"}',
              inputTokens: 820,
              outputTokens: 130,
              latencyMs: 310,
              estimatedCostUsd: 0.00147,
              status: 'OK',
              startedAt: '2026-12-15T10:00:01.020Z',
              endedAt: '2026-12-15T10:00:01.330Z',
            },
          ],
        };
      },
    };

    const worker = new JudgeWorker({
      workerId: 'w_d3_trace',
      jobStore: store,
      sandboxRunner: sandbox,
      checkerClient: checker,
      logger: (line) => emittedLines.push(line),
    });

    store.enqueue(makeJob({ id: 'job_tr_1', submissionId: 'sub_tr_1', traceId: 'trace-gw-42' }));
    await worker.drainOnce();

    // 1) Every single emitted line MUST be valid structured JSON with traceId + submissionId
    expect(emittedLines.length).toBeGreaterThanOrEqual(2);
    for (const line of emittedLines) {
      expect(line.startsWith('{')).toBe(true);
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(typeof parsed.ts).toBe('string');
      expect(['debug', 'info', 'warn', 'error']).toContain(parsed.level);
      expect(parsed.service).toBe('judge-worker');
      expect(parsed.traceId).toBe('trace-gw-42');
      expect(parsed.submissionId).toBe('sub_tr_1');
      expect(typeof parsed.event).toBe('string');
    }

    // 2) traceId propagated to checker HTTP request
    expect(checkerRequests).toHaveLength(1);
    expect(checkerRequests[0].requestId).toBe('trace-gw-42');

    // 3) All 6 worker/checker spans persisted with exact metadata and ZERO prompt/rawResponse leaks
    expect(store.traceSpans.map((s) => s.spanName)).toEqual([
      'queue.wait_judge',
      'judge.sandbox',
      'queue.wait_check',
      'checker.hard_rules',
      'checker.llm_call',
      'store.verdict',
    ]);
    expect(store.traceSpans.every((s) => s.traceId === 'trace-gw-42')).toBe(true);

    const hardRulesSpan = store.traceSpans.find((s) => s.spanName === 'checker.hard_rules')!;
    expect(hardRulesSpan.service).toBe('checker');
    expect(hardRulesSpan.durationMs).toBe(14);

    const llmSpan = store.traceSpans.find((s) => s.spanName === 'checker.llm_call')!;
    expect(llmSpan.service).toBe('checker');
    expect(llmSpan.metadata).toMatchObject({
      callOrdinal: 1,
      model: 'claude-haiku-4-5-20251001',
      inputTokens: 820,
      outputTokens: 130,
      estimatedCostUsd: 0.00147,
      callStatus: 'OK',
    });

    // 4) Observability logs persisted for both judge-worker AND checker by submissionId
    const services = new Set(store.observabilityLogs.map((l) => l.service));
    expect(services).toEqual(new Set(['judge-worker', 'checker']));
    expect(
      store.observabilityLogs.every(
        (l) => l.submissionId === 'sub_tr_1' && l.traceId === 'trace-gw-42',
      ),
    ).toBe(true);

    // 5) Zero prompts, raw responses, source code, or student PII in any emitted log or persisted span/log
    const allOutput = [
      ...emittedLines,
      JSON.stringify(store.traceSpans),
      JSON.stringify(store.observabilityLogs),
    ].join('\n');
    for (const forbidden of [
      'TOP_SECRET_SANITIZED_PROMPT_MUST_NOT_APPEAR_IN_SPANS',
      'RAW_RESPONSE_MUST_NOT_APPEAR_IN_SPANS',
      'Nguyễn Nhật Duy',
      'duy23120244@student.hcmus.edu.vn',
      '23120244',
      '#include <iostream>',
    ]) {
      expect(allOutput).not.toContain(forbidden);
    }
  });

  it('parses optional K1 timing fields in HttpCheckerClient while staying backward-compatible when omitted', async () => {
    const client = new HttpCheckerClient({
      baseUrl: 'http://checker.local:8000',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            submissionId: 'sub_k1',
            results: [
              {
                constraint: 'C1',
                source: 'HARD_RULE',
                verdict: 'pass',
                evidence: [],
                unsureReason: null,
                reason: null,
              },
            ],
            model: null,
            promptVersion: 'v1',
            checkedAt: '2026-12-15T10:00:02.000Z',
            hardRulesMs: 9,
            hardRulesStartedAt: '2026-12-15T10:00:01.990Z',
            hardRulesEndedAt: '2026-12-15T10:00:01.999Z',
            callLogs: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const result = await client.check({
      submissionId: 'sub_k1',
      statement: '',
      sourceCode: 'int main() { return 0; }',
      constraints: [{ id: 'C1', text: 'Do not call `std::sort`.' }],
      studentIdentifiers: [],
      costCapExceeded: false,
      requestId: 'trace-k1',
    });

    expect(result.hardRulesMs).toBe(9);
    expect(result.hardRulesStartedAt).toBe('2026-12-15T10:00:01.990Z');
    expect(result.hardRulesEndedAt).toBe('2026-12-15T10:00:01.999Z');
  });

  it('redacts secrets, DB passwords, and student PII even when a sandbox failure exception leaks them', async () => {
    const store = new InMemoryJobStore();
    const emittedLines: string[] = [];

    const leakingSandbox: SandboxRunner = {
      evaluate: async (): Promise<SandboxExecutionResult> => {
        throw new Error(
          'Sandbox crashed with key=sk-ant-api03-LEAKTEST-987654321 db=postgresql://leetkob:DbPassSecret99@postgres:5432/leetkob student=Nguyễn Nhật Duy (duy23120244@student.hcmus.edu.vn)',
        );
      },
    };

    const noopChecker: CheckerClient = {
      check: async () => {
        throw new Error('Should not run');
      },
    };

    const worker = new JudgeWorker({
      workerId: 'w_redact',
      jobStore: store,
      sandboxRunner: leakingSandbox,
      checkerClient: noopChecker,
      logger: (line) => emittedLines.push(line),
    });

    store.enqueue(makeJob({ id: 'job_err_1', submissionId: 'sub_err_1', traceId: 'trace-err-1' }));
    await worker.processOnce('JUDGE');

    expect(emittedLines).toHaveLength(1);
    const parsed = JSON.parse(emittedLines[0]) as Record<string, unknown>;
    expect(parsed.level).toBe('error');
    expect(parsed.event).toBe('judge_failed');
    expect(parsed.traceId).toBe('trace-err-1');

    const serialized = [
      emittedLines[0],
      JSON.stringify(store.observabilityLogs),
      JSON.stringify(store.traceSpans),
    ].join('\n');
    for (const forbidden of [
      'sk-ant-api03-LEAKTEST-987654321',
      'DbPassSecret99',
      'Nguyễn Nhật Duy',
      'duy23120244@student.hcmus.edu.vn',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(serialized).toContain('[REDACTED]');
  });
});
