import { HttpCheckerClient, type CheckerRequest } from '../src/checker/checker-http.client';
import { loadWorkerConfig } from '../src/config';
import {
  InMemoryJobStore,
  PostgresJobStore,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryResult,
} from '../src/queue/job-store';
import { JudgeWorker } from '../src/queue/worker';
import {
  classifyRunOutcome,
  DEFAULT_SANDBOX_IMAGE,
  DockerSandboxRunner,
  isDockerInfraError,
  parseSandboxStats,
  type DockerCommandExecutor,
  type DockerExecOptions,
  type DockerExecResult,
} from '../src/sandbox/docker-runner';
import type { SandboxRunner } from '../src/sandbox/runner.interface';
import type { CheckerResult, SandboxExecutionResult, SubmissionJob } from '../src/types';

function makeJob(overrides: Partial<SubmissionJob> = {}): SubmissionJob {
  return {
    id: overrides.id ?? 'job_h_1',
    submissionId: overrides.submissionId ?? 'sub_h_1',
    labId: overrides.labId ?? 'lab_h_1',
    studentId: overrides.studentId ?? 'std_h_1',
    statement: '# Lab',
    code: 'int main() { return 0; }\n',
    submittedAt: '2026-11-29T00:00:00.000Z',
    limits: {
      cpuTimeSec: 1,
      wallTimeSec: 3,
      memoryMb: 256,
      maxProcesses: 16,
      outputLimitBytes: 1_048_576,
    },
    testCases: [{ id: 'tc1', input: '1 2\n', expectedOutput: '3\n' }],
    constraints: [
      { id: 'C1', code: 'C1', text: 'Do not call `std::sort`.', deduction: 3 },
      { id: 'C2', code: 'C2', text: 'Use merge sort.', deduction: 4 },
    ],
    stage: 'JUDGE',
    status: 'PENDING',
    attempts: 0,
    lastError: null,
    createdAt: '2026-11-29T00:00:00.000Z',
    ...overrides,
  };
}

describe('Judge & Sandbox Hardening (AC1–AC4)', () => {
  it('AC1: throws retryable error on Docker infra failure (exit 125 / daemon error) instead of CE or RE', async () => {
    expect(isDockerInfraError(125, '')).toBe(true);
    expect(isDockerInfraError(1, 'Cannot connect to the Docker daemon at tcp://docker-proxy')).toBe(
      true,
    );
    expect(isDockerInfraError(1, '/tmp/solution.cpp:1:1: error: expected ;')).toBe(false);

    let failStage: 'compile' | 'run' = 'compile';
    const fakeExecutor: DockerCommandExecutor = {
      run: async (args: string[]): Promise<DockerExecResult> => {
        const mode = args[args.indexOf(DEFAULT_SANDBOX_IMAGE) + 1];
        if (mode === 'compile') {
          if (failStage === 'compile') {
            return {
              exitCode: 125,
              signal: null,
              stdout: Buffer.alloc(0),
              stderr: 'docker: Error response from daemon: proxy unavailable',
              timedOut: false,
              outputExceeded: false,
              durationMs: 20,
            };
          }
          return {
            exitCode: 0,
            signal: null,
            stdout: Buffer.from('ELF_BIN'),
            stderr: '',
            timedOut: false,
            outputExceeded: false,
            durationMs: 30,
          };
        }
        return {
          exitCode: 125,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: 'docker: Cannot connect to the Docker daemon',
          timedOut: false,
          outputExceeded: false,
          durationMs: 15,
        };
      },
      inspectContainer: async () => ({ oomKilled: false, exitCode: 125 }),
      removeContainer: async () => undefined,
    };

    const runner = new DockerSandboxRunner({ executor: fakeExecutor });
    await expect(runner.evaluate(makeJob())).rejects.toThrow(
      /Docker sandbox compile infrastructure error/,
    );

    failStage = 'run';
    await expect(runner.evaluate(makeJob())).rejects.toThrow(
      /Docker sandbox execution infrastructure error/,
    );
  });

  it('AC1: parses kernel rusage stats, disambiguates exit 137 using cpuMs, and truncates compile stderr flood into CE', async () => {
    const stats = parseSandboxStats(
      '__LEETKOB_SANDBOX_STATS__ cpu_ms=14 wall_ms=19 max_rss_kb=3420\n',
    );
    expect(stats).toEqual({ cpuMs: 14, wallMs: 19, maxRssKb: 3420 });

    // Non-CPU SIGKILL (cpuMs=20ms) despite slow 1100ms container startup must be RE, not TLE
    expect(
      classifyRunOutcome({
        timedOut: false,
        outputExceeded: false,
        oomKilled: false,
        exitCode: 137,
        stdout: '',
        expectedOutput: '3\n',
        durationMs: 1100,
        cpuTimeSec: 1,
        cpuMs: 20,
      }),
    ).toBe('RE');

    // Genuine RLIMIT_CPU SIGKILL (cpuMs=1010ms) is TLE
    expect(
      classifyRunOutcome({
        timedOut: false,
        outputExceeded: false,
        oomKilled: false,
        exitCode: 137,
        stdout: '',
        expectedOutput: '3\n',
        durationMs: 1050,
        cpuTimeSec: 1,
        cpuMs: 1010,
      }),
    ).toBe('TLE');

    let simulateCompileFlood = false;
    const fakeExecutor: DockerCommandExecutor = {
      run: async (args: string[], options: DockerExecOptions): Promise<DockerExecResult> => {
        const mode = args[args.indexOf(DEFAULT_SANDBOX_IMAGE) + 1];
        if (mode === 'compile') {
          expect(options.onStderrExceeded).toBeDefined();
          if (simulateCompileFlood) {
            return {
              exitCode: null,
              signal: 'SIGKILL',
              stdout: Buffer.alloc(0),
              stderr: '/tmp/solution.cpp:1:1: error: massive template recursion',
              timedOut: false,
              outputExceeded: false,
              stderrExceeded: true,
              durationMs: 45,
            };
          }
          return {
            exitCode: 0,
            signal: null,
            stdout: Buffer.from('ELF_OK'),
            stderr: '',
            timedOut: false,
            outputExceeded: false,
            durationMs: 40,
          };
        }
        return {
          exitCode: 0,
          signal: null,
          stdout: Buffer.from('3\n'),
          stderr: '__LEETKOB_SANDBOX_STATS__ cpu_ms=8 wall_ms=11 max_rss_kb=2816\n',
          timedOut: false,
          outputExceeded: false,
          durationMs: 420,
        };
      },
      inspectContainer: async () => ({ oomKilled: false, exitCode: 0 }),
      removeContainer: async () => undefined,
    };

    const runner = new DockerSandboxRunner({ executor: fakeExecutor });
    const ac = await runner.evaluate(makeJob());
    expect(ac.overallVerdict).toBe('AC');
    expect(ac.maxTimeMs).toBe(11);
    expect(ac.maxMemoryKb).toBe(2816);
    expect(ac.testResults[0]).toEqual({ ordinal: 1, verdict: 'AC', timeMs: 11, memoryKb: 2816 });

    simulateCompileFlood = true;
    const ce = await runner.evaluate(makeJob());
    expect(ce.overallVerdict).toBe('CE');
    expect(ce.compileOutput).toContain('solution.cpp:1:1: error:');
  });

  it('AC2: blocks SANDBOX_MODE=process in NODE_ENV=production and parses WORKER_CONCURRENCY', () => {
    expect(() =>
      loadWorkerConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://leetkob:pw@postgres:5432/leetkob',
        SANDBOX_MODE: 'process',
      }),
    ).toThrow(/SANDBOX_MODE='process' is forbidden when NODE_ENV=production/);

    const devCfg = loadWorkerConfig({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://leetkob:pw@postgres:5432/leetkob',
      SANDBOX_MODE: 'process',
      WORKER_CONCURRENCY: '3',
    });
    expect(devCfg.sandboxMode).toBe('process');
    expect(devCfg.workerConcurrency).toBe(3);

    const cappedCfg = loadWorkerConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://leetkob:pw@postgres:5432/leetkob',
      SANDBOX_MODE: 'docker',
      WORKER_CONCURRENCY: '99',
    });
    expect(cappedCfg.workerConcurrency).toBe(8);
  });

  it('AC3: renews job lease during slow runs, enforces locked_by fencing, degrades terminal CHECK failures, and runs concurrently', async () => {
    const store = new InMemoryJobStore();
    store.enqueue(makeJob({ id: 'job_slow', submissionId: 'sub_slow' }));

    const slowRunner: SandboxRunner = {
      evaluate: async (): Promise<SandboxExecutionResult> => {
        await new Promise((resolve) => setTimeout(resolve, 75));
        return {
          overallVerdict: 'AC',
          compileOutput: null,
          testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 1024 }],
          maxTimeMs: 10,
          maxMemoryKb: 1024,
        };
      },
    };
    const okChecker = {
      check: async (req: CheckerRequest): Promise<CheckerResult> => ({
        submissionId: req.submissionId,
        results: req.constraints.map((c) => ({
          constraint: c.id,
          source: 'LLM',
          verdict: 'pass',
          evidence: [],
          unsureReason: null,
          reason: null,
        })),
        model: 'gemini-3.1-flash-lite-preview',
        promptVersion: 'v1',
        checkedAt: '2026-11-29T00:00:01.000Z',
        callLogs: [],
      }),
    };

    const worker = new JudgeWorker({
      workerId: 'wk-lease',
      jobStore: store,
      sandboxRunner: slowRunner,
      checkerClient: okChecker,
      leaseRenewIntervalMs: 20,
      logger: () => undefined,
    });
    await worker.drainOnce();
    expect(store.leaseRenewals.get('job_slow') ?? 0).toBeGreaterThanOrEqual(2);
    expect(store.submissions.get('sub_slow')?.checkerStatus).toBe('COMPLETED');

    // Fencing: stale worker cannot rewind an already-DONE job back to CHECK
    await store.recordJudgeResult({
      submissionId: 'sub_slow',
      workerId: 'wk-stale-zombie',
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 1024 }],
      maxTimeMs: 10,
      maxMemoryKb: 1024,
      judgedAt: '2026-11-29T00:00:02.000Z',
    });
    expect(store.jobs.get('job_slow')?.status).toBe('DONE');
    expect(store.submissions.get('sub_slow')?.checkerStatus).toBe('COMPLETED');

    // Terminal CHECK failure degrades safely to unsure(PROVIDER_ERROR) and completes checkerStatus
    store.enqueue(makeJob({ id: 'job_chk_fail', submissionId: 'sub_chk_fail' }));
    const sub = store.submissions.get('sub_chk_fail');
    if (sub) {
      sub.pipelineStatus = 'COMPLETED';
      sub.overallVerdict = 'AC';
      sub.checkerStatus = 'PENDING';
    }
    const job = store.jobs.get('job_chk_fail');
    if (job) {
      job.stage = 'CHECK';
      job.status = 'PENDING';
      job.attempts = 2;
    }
    await store.claimNextJob('wk-1', 'CHECK'); // attempts -> 3
    const failOutcome = await store.recordJobFailure(
      'job_chk_fail',
      'sub_chk_fail',
      'DB transient error',
      5,
      'wk-1',
    );
    expect(failOutcome).toBe('FAILED');
    expect(store.submissions.get('sub_chk_fail')?.checkerStatus).toBe('COMPLETED');
    expect(store.findings.get('sub_chk_fail')?.get('C1')?.verdict).toBe('unsure');
    expect(store.findings.get('sub_chk_fail')?.get('C1')?.unsureReason).toBe('PROVIDER_ERROR');
    expect(store.findings.get('sub_chk_fail')?.get('C2')?.verdict).toBe('unsure');

    // PostgresJobStore fencing rollback when locked_by does not match (rowCount = 0)
    const pgQueries: string[] = [];
    const client: PgClientLike = {
      query: async <R = Record<string, unknown>>(text: string): Promise<PgQueryResult<R>> => {
        pgQueries.push(text.trim());
        return { rows: [], rowCount: 0 };
      },
      release: jest.fn(),
    };
    const pool: PgPoolLike = {
      query: client.query,
      connect: async () => client,
      end: async () => undefined,
    };
    const pgStore = new PostgresJobStore({ injectedPool: pool });
    await pgStore.recordJudgeResult({
      submissionId: 'sub_fenced',
      workerId: 'wk-lost-lease',
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 5, memoryKb: 512 }],
      maxTimeMs: 5,
      maxMemoryKb: 512,
      judgedAt: '2026-11-29T00:00:00.000Z',
    });
    expect(pgQueries).toContain('ROLLBACK');
    expect(pgQueries.some((q) => q.includes('UPDATE submissions'))).toBe(false);

    // Concurrency = 2 runs two jobs in parallel and drains cleanly on stop()
    const concStore = new InMemoryJobStore();
    concStore.enqueue(makeJob({ id: 'job_c_1', submissionId: 'sub_c_1' }));
    concStore.enqueue(makeJob({ id: 'job_c_2', submissionId: 'sub_c_2' }));
    let inFlight = 0;
    let maxInFlight = 0;
    const parallelRunner: SandboxRunner = {
      evaluate: async (): Promise<SandboxExecutionResult> => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 40));
        inFlight -= 1;
        return {
          overallVerdict: 'WA',
          compileOutput: null,
          testResults: [{ ordinal: 1, verdict: 'WA', timeMs: 5, memoryKb: 512 }],
          maxTimeMs: 5,
          maxMemoryKb: 512,
        };
      },
    };
    const concWorker = new JudgeWorker({
      workerId: 'wk-conc',
      jobStore: concStore,
      sandboxRunner: parallelRunner,
      checkerClient: okChecker,
      concurrency: 2,
      pollIntervalMs: 20,
      logger: () => undefined,
    });
    await concWorker.start();
    await new Promise((resolve) => setTimeout(resolve, 120));
    await concWorker.stop();
    expect(maxInFlight).toBe(2);
    expect(concStore.jobs.get('job_c_1')?.status).toBe('DONE');
    expect(concStore.jobs.get('job_c_2')?.status).toBe('DONE');
  });

  it('AC4: HttpCheckerClient propagates timeoutSeconds and rejects invalid evidence entries or duplicate constraints', async () => {
    const capturedBodies: Record<string, unknown>[] = [];
    const badEvidenceFetch = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          submissionId: 'sub_ev',
          results: [
            {
              constraint: 'C1',
              source: 'HARD_RULE',
              verdict: 'violation',
              evidence: [{ line: 0, text: 'bad line number' }],
              unsureReason: null,
              reason: 'Invalid line 0',
            },
            {
              constraint: 'C2',
              source: 'LLM',
              verdict: 'pass',
              evidence: [],
              unsureReason: null,
              reason: null,
            },
          ],
          model: 'gemini-3.1-flash-lite-preview',
          promptVersion: 'v1',
          checkedAt: '2026-11-29T00:00:00.000Z',
          callLogs: [],
        }),
      };
    }) as unknown as typeof fetch;

    const client = new HttpCheckerClient({
      baseUrl: 'http://checker:8000',
      timeoutMs: 25_000,
      fetchFn: badEvidenceFetch,
    });

    const req: CheckerRequest = {
      submissionId: 'sub_ev',
      statement: '# Lab',
      sourceCode: 'int main() { return 0; }',
      constraints: [
        { id: 'C1', text: 'Do not call `std::sort`.' },
        { id: 'C2', text: 'Use merge sort.' },
      ],
      studentIdentifiers: ['std_1'],
      costCapExceeded: false,
    };
    const badEvRes = await client.check(req);
    expect(capturedBodies[0].timeoutSeconds).toBe(22);
    expect(
      badEvRes.results.every((f) => f.verdict === 'unsure' && f.unsureReason === 'SCHEMA_INVALID'),
    ).toBe(true);

    // Duplicate constraint ID must also degrade to SCHEMA_INVALID
    const dupFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        submissionId: 'sub_ev',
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
            reason: null,
          },
        ],
        model: null,
        promptVersion: null,
        checkedAt: '2026-11-29T00:00:00.000Z',
        callLogs: [],
      }),
    })) as unknown as typeof fetch;

    const dupClient = new HttpCheckerClient({
      baseUrl: 'http://checker:8000',
      fetchFn: dupFetch,
    });
    const dupRes = await dupClient.check(req);
    expect(
      dupRes.results.every((f) => f.verdict === 'unsure' && f.unsureReason === 'SCHEMA_INVALID'),
    ).toBe(true);
  });
});
