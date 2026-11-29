import {
  InMemoryJobStore,
  PostgresJobStore,
  type PgClientLike,
  type PgPoolLike,
} from '../src/queue/job-store';
import type { SubmissionJob } from '../src/types';

function makeJob(overrides: Partial<SubmissionJob> = {}): SubmissionJob {
  return {
    id: 'job_1',
    submissionId: 'sub_1',
    labId: 'lab_1',
    studentId: 'std_1',
    code: 'int main() { return 0; }',
    submittedAt: '2026-11-29T00:00:00.000Z',
    limits: {
      cpuTimeSec: 1,
      wallTimeSec: 3,
      memoryMb: 256,
      maxProcesses: 64,
      outputLimitBytes: 65536,
    },
    testCases: [{ id: 'tc_1', input: '', expectedOutput: '' }],
    constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
    stage: 'JUDGE',
    status: 'PENDING',
    attempts: 0,
    lastError: null,
    createdAt: '2026-11-29T00:00:00.000Z',
    ...overrides,
  };
}

describe('Judge Worker Job Store Hardening (AC2)', () => {
  it('PostgresJobStore resets attempts=0 on JUDGE->CHECK transition and syncs JUDGE_ERROR on terminal stale jobs', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client: PgClientLike = {
      query: async (text, values) => {
        queries.push({ text: text.trim(), values });
        if (text.includes('AS affected_count')) {
          return { rows: [{ affected_count: 1 }] as never[], rowCount: 1 };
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

    await store.recordJudgeResult({
      submissionId: 'sub_retry_then_ac',
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 2048 }],
      maxTimeMs: 10,
      maxMemoryKb: 2048,
      judgedAt: '2026-11-29T00:00:00.000Z',
    });

    const transition = queries.find(
      (q) => q.text.includes('UPDATE submission_jobs') && q.text.includes("stage = 'CHECK'"),
    );
    expect(transition?.text).toContain('attempts = 0');
    expect(transition?.text).toContain('last_error = NULL');

    const affected = await store.requeueStaleJobs(120);
    expect(affected).toBe(1);
    const staleQuery = queries.find((q) => q.text.includes('WITH updated_jobs AS'));
    expect(staleQuery?.text).toContain("pipeline_status = 'JUDGE_ERROR'");
    expect(staleQuery?.text).toContain("status = 'FAILED' AND stage = 'JUDGE'");
  });

  it('InMemoryJobStore resets attempts on JUDGE->CHECK and transitions terminal stale JUDGE jobs to JUDGE_ERROR', async () => {
    const store = new InMemoryJobStore();

    // Case 1: JUDGE succeeds on attempt 3 -> CHECK must start fresh with attempts = 0
    store.enqueue(
      makeJob({ id: 'job_ac', submissionId: 'sub_ac', attempts: 2, lastError: 'Transient error' }),
    );
    await store.claimNextJob('w1', 'JUDGE'); // attempts -> 3
    await store.recordJudgeResult({
      submissionId: 'sub_ac',
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 8, memoryKb: 2048 }],
      maxTimeMs: 8,
      maxMemoryKb: 2048,
      judgedAt: '2026-11-29T00:00:01.000Z',
    });
    expect(store.jobs.get('job_ac')?.stage).toBe('CHECK');
    expect(store.jobs.get('job_ac')?.attempts).toBe(0);
    expect(store.jobs.get('job_ac')?.lastError).toBeNull();

    // Case 2: Stale JUDGE job exhausting max_attempts (3) flips submission pipelineStatus to JUDGE_ERROR
    store.enqueue(makeJob({ id: 'job_stale', submissionId: 'sub_stale', attempts: 2 }));
    await store.claimNextJob('w1', 'JUDGE'); // status = PROCESSING, attempts = 3
    const recovered = await store.requeueStaleJobs();
    expect(recovered).toBe(1);
    expect(store.jobs.get('job_stale')?.status).toBe('FAILED');
    expect(store.submissions.get('sub_stale')?.pipelineStatus).toBe('JUDGE_ERROR');
  });
});
