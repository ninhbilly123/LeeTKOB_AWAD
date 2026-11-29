import { PostgresJobStore, type PgClientLike, type PgPoolLike } from '../src/queue/job-store';

describe('Task D4: Judge PostgresJobStore submission_updates NOTIFY emissions', () => {
  it('emits pg_notify(submission_updates, submissionId) on JUDGING, COMPLETED, terminal JUDGE_ERROR, and stale recovery', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client: PgClientLike = {
      query: async (text, values) => {
        const trimmed = text.trim();
        queries.push({ text: trimmed, values });
        if (
          trimmed.includes('FROM submission_jobs') &&
          trimmed.includes('FOR UPDATE SKIP LOCKED')
        ) {
          return {
            rows: [
              {
                id: 'job_sse_1',
                payload: {
                  id: 'job_sse_1',
                  submissionId: 'sub_sse_notify_1',
                  labId: 'lab_1',
                  studentId: 'std_1',
                  code: 'int main() { return 0; }',
                  submittedAt: '2026-11-29T00:00:00.000Z',
                  limits: {
                    cpuTimeSec: 1,
                    wallTimeSec: 3,
                    memoryMb: 256,
                    maxProcesses: 16,
                    outputLimitBytes: 65536,
                  },
                  testCases: [],
                  constraints: [],
                  stage: 'JUDGE',
                  status: 'PENDING',
                  createdAt: '2026-11-29T00:00:00.000Z',
                },
              },
            ] as never[],
            rowCount: 1,
          };
        }
        if (
          trimmed.includes('UPDATE submission_jobs') &&
          trimmed.includes('RETURNING status, stage')
        ) {
          return {
            rows: [{ status: 'FAILED', stage: 'JUDGE' }] as never[],
            rowCount: 1,
          };
        }
        if (trimmed.includes('AS affected_count')) {
          return { rows: [{ affected_count: 1, notified_count: 1 }] as never[], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: jest.fn(),
    };
    const pool: PgPoolLike = {
      query: client.query,
      connect: async () => client,
      end: async () => undefined,
    };

    const store = new PostgresJobStore({ injectedPool: pool });

    await store.claimNextJob('worker-1', 'JUDGE');
    await store.recordJudgeResult({
      submissionId: 'sub_sse_notify_1',
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 8, memoryKb: 2048 }],
      maxTimeMs: 8,
      maxMemoryKb: 2048,
      judgedAt: '2026-11-29T00:00:01.000Z',
    });
    await store.recordJobFailure('job_sse_2', 'sub_sse_err_1', 'Docker daemon error', 5);
    await store.requeueStaleJobs(120);

    const notifyCalls = queries.filter((q) => q.text.includes("pg_notify('submission_updates'"));
    // 1) claimNextJob (JUDGING)
    expect(notifyCalls.some((q) => q.values?.[0] === 'sub_sse_notify_1')).toBe(true);
    // 2) recordJudgeResult (COMPLETED) -> at least 2 emits for sub_sse_notify_1
    expect(notifyCalls.filter((q) => q.values?.[0] === 'sub_sse_notify_1')).toHaveLength(2);
    // 3) recordJobFailure (JUDGE_ERROR)
    expect(notifyCalls.some((q) => q.values?.[0] === 'sub_sse_err_1')).toBe(true);
    // 4) requeueStaleJobs CTE notifies failed_subs
    const staleQuery = queries.find((q) => q.text.includes('WITH updated_jobs AS'));
    expect(staleQuery?.text).toContain("pg_notify('submission_updates', id)");
  });
});
