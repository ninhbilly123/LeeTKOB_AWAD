import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { HttpCheckerClient } from './checker/checker-http.client';
import { loadWorkerConfig } from './config';
import { PostgresJobStore } from './queue/job-store';
import { JudgeWorker } from './queue/worker';
import { DockerSandboxRunner } from './sandbox/docker-runner';
import { ProcessSandboxRunner } from './sandbox/process-runner';
import type { SandboxRunner } from './sandbox/runner.interface';

const ALLOWED_LOCAL_ENV_KEYS = new Set([
  'NODE_ENV',
  'WORKER_ID',
  'DATABASE_URL',
  'DB_POOL_MAX',
  'CHECKER_URL',
  'CHECKER_TIMEOUT_MS',
  'WORKER_POLL_INTERVAL_MS',
  'WORKER_CONCURRENCY',
  'STALE_JOB_AFTER_SEC',
  'STALE_SWEEP_INTERVAL_MS',
  'JOB_RETRY_BACKOFF_SEC',
  'MAX_LLM_CALLS_PER_LAB',
  'MAX_LLM_COST_USD_PER_LAB',
  'MAX_LLM_COST_USD_TOTAL',
  'SANDBOX_MODE',
  'SANDBOX_IMAGE',
  'DOCKER_HOST',
  'DOCKER_BINARY',
  'GPP_BINARY',
  'COMPILE_TIMEOUT_MS',
  'HEALTH_FILE_PATH',
]);

/**
 * Loads ONLY allowlisted judge-worker variables from local `.env` files outside Docker.
 * Explicitly excludes LLM provider keys (GEMINI_API_KEY, MODEL_API_KEY) that may live
 * in a shared developer `.env`, while loadWorkerConfig still strictly rejects them if
 * ever injected into process.env.
 */
function loadLocalEnv(): void {
  for (const envPath of ['.env', '../.env']) {
    if (!existsSync(envPath)) {
      continue;
    }
    const content = readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) {
        continue;
      }
      const eq = line.indexOf('=');
      if (eq <= 0) {
        continue;
      }
      const key = line.slice(0, eq).trim();
      if (!ALLOWED_LOCAL_ENV_KEYS.has(key) || process.env[key] !== undefined) {
        continue;
      }
      const rawVal = line.slice(eq + 1).trim();
      const unquoted =
        (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
        (rawVal.startsWith("'") && rawVal.endsWith("'"))
          ? rawVal.slice(1, -1)
          : rawVal;
      if (unquoted.length > 0) {
        process.env[key] = unquoted;
      }
    }
    break;
  }
}

function writeHealthHeartbeat(filePath: string): void {
  try {
    writeFileSync(filePath, `${Date.now()}\n`, 'utf8');
  } catch {
    // Non-fatal on platforms without writable /tmp path
  }
}

function removeHealthHeartbeat(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Ignore missing file on shutdown
  }
}

async function bootstrap(): Promise<void> {
  loadLocalEnv();
  const config = loadWorkerConfig(process.env);
  const jobStore = new PostgresJobStore({
    databaseUrl: config.databaseUrl,
    poolMax: config.dbPoolMax,
  });
  const sandboxRunner: SandboxRunner =
    config.sandboxMode === 'docker'
      ? new DockerSandboxRunner({
          image: config.sandboxImage,
          dockerBinary: config.dockerBinary,
          compileTimeoutMs: config.compileTimeoutMs,
        })
      : new ProcessSandboxRunner({
          gppBinary: config.gppBinary,
          compileTimeoutMs: config.compileTimeoutMs,
        });
  const checkerClient = new HttpCheckerClient({
    baseUrl: config.checkerUrl,
    timeoutMs: config.checkerTimeoutMs,
  });
  const worker = new JudgeWorker({
    workerId: config.workerId,
    jobStore,
    sandboxRunner,
    checkerClient,
    pollIntervalMs: config.pollIntervalMs,
    concurrency: config.workerConcurrency,
    staleJobAfterSec: config.staleJobAfterSec,
    staleSweepIntervalMs: config.staleSweepIntervalMs,
    retryBackoffSec: config.retryBackoffSec,
    maxLlmCallsPerLab: config.maxLlmCallsPerLab,
    maxLlmCostUsdPerLab: config.maxLlmCostUsdPerLab,
    maxLlmCostUsdTotal: config.maxLlmCostUsdTotal,
  });

  let healthTimer: NodeJS.Timeout | null = null;
  const refreshHealth = async (): Promise<void> => {
    if (!worker.isRunning()) {
      return;
    }
    const dbOk = await jobStore.ping();
    if (dbOk) {
      writeHealthHeartbeat(config.healthFilePath);
    }
  };

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
    removeHealthHeartbeat(config.healthFilePath);
    console.log(
      `[judge-worker] Received ${signal}; draining in-flight job(s) and shutting down...`,
    );
    await worker.stop();
    await jobStore.close();
    console.log('[judge-worker] Clean shutdown complete.');
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  console.log(
    `[judge-worker] Starting id=${config.workerId} concurrency=${config.workerConcurrency} sandbox=${config.sandboxMode} image=${config.sandboxImage} checkerUrl=${config.checkerUrl}`,
  );
  await worker.start();
  await refreshHealth();
  healthTimer = setInterval(() => {
    void refreshHealth();
  }, 15_000);
}

bootstrap().catch((err) => {
  console.error('[judge-worker] Fatal startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
