import { randomUUID } from 'node:crypto';
import type {
  ObservabilityLogLevel,
  ObservabilityServiceName,
  WorkerObservabilityLogInput,
  WorkerTraceSpanInput,
} from '../types';

const FORBIDDEN_KEY_RE =
  /(secret|password|passwd|api[_-]?key|authorization|auth[_-]?token|access[_-]?token|refresh[_-]?token|cookie|prompt|source[_-]?code|raw[_-]?response|student[_-]?name|display[_-]?name|username|email|student[_-]?identifiers|^code$)/i;

const SECRET_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'LLM_API_KEY',
  'MODEL_API_KEY',
  'GOOGLE_API_KEY',
  'JWT_SECRET',
  'DATABASE_PASSWORD',
  'DATABASE_URL',
] as const;

const REDACTED = '[REDACTED]';
const MAX_STRING_LEN = 500;
const MAX_DEPTH = 5;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectSensitiveLiterals(extraPii?: ReadonlyArray<string>): string[] {
  const literals = new Set<string>();
  for (const key of SECRET_ENV_KEYS) {
    const val = process.env[key]?.trim();
    if (val && val.length >= 6) {
      literals.add(val);
    }
  }
  if (extraPii) {
    for (const item of extraPii) {
      const trimmed = item.trim();
      if (trimmed.length >= 4) {
        literals.add(trimmed);
      }
    }
  }
  return [...literals].sort((a, b) => b.length - a.length);
}

/**
 * Redacts credential tokens, connection-string passwords, email addresses,
 * secret env values, and student PII literals before emitting or storing logs.
 */
export function redactWorkerString(raw: string, extraPii?: ReadonlyArray<string>): string {
  let out = raw;
  out = out.replace(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, REDACTED);
  out = out.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, REDACTED);
  out = out.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, REDACTED);
  out = out.replace(/\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, REDACTED);
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`);
  out = out.replace(/\b(x-api-key|authorization)\s*[:=]\s*[^\s,;]+/gi, `$1=${REDACTED}`);
  out = out.replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi, `$1${REDACTED}$3`);
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, REDACTED);

  for (const literal of collectSensitiveLiterals(extraPii)) {
    out = out.replace(new RegExp(escapeRegExp(literal), 'gi'), REDACTED);
  }

  if (out.length > MAX_STRING_LEN) {
    return `${out.slice(0, MAX_STRING_LEN)}...[truncated]`;
  }
  return out;
}

function sanitizeValue(
  value: unknown,
  extraPii: ReadonlyArray<string> | undefined,
  depth: number,
): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    return redactWorkerString(value, extraPii);
  }
  if (depth >= MAX_DEPTH) {
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeValue(item, extraPii, depth + 1));
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY_RE.test(k)) {
        continue;
      }
      clean[k] = sanitizeValue(v, extraPii, depth + 1);
    }
    return clean;
  }
  return redactWorkerString(String(value), extraPii);
}

export function sanitizeWorkerMetadata(
  raw: Record<string, unknown> | null | undefined,
  extraPii?: ReadonlyArray<string>,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return sanitizeValue(raw, extraPii, 0) as Record<string, unknown>;
}

export interface BuildWorkerLogOptions {
  level: ObservabilityLogLevel;
  service?: ObservabilityServiceName;
  event: string;
  traceId?: string | null;
  requestId?: string | null;
  jobId?: string | null;
  submissionId?: string | null;
  labId?: string | null;
  durationMs?: number | null;
  metadata?: Record<string, unknown>;
  ts?: string;
}

export function buildSanitizedWorkerLog(
  options: BuildWorkerLogOptions,
  extraPii?: ReadonlyArray<string>,
): { record: WorkerObservabilityLogInput; jsonLine: string } {
  const ts = options.ts ?? new Date().toISOString();
  const service: ObservabilityServiceName = options.service ?? 'judge-worker';
  const traceId = options.traceId?.trim() ? redactWorkerString(options.traceId.trim()) : null;
  const requestId = options.requestId?.trim()
    ? redactWorkerString(options.requestId.trim())
    : traceId;
  const submissionId = options.submissionId?.trim() || null;
  const labId = options.labId?.trim() || null;
  const jobId = options.jobId?.trim() || null;
  const durationMs =
    typeof options.durationMs === 'number' && Number.isFinite(options.durationMs)
      ? Math.max(0, Math.round(options.durationMs))
      : null;
  const safeEvent = redactWorkerString(options.event.trim() || 'worker_event', extraPii);
  const safeMetadata = sanitizeWorkerMetadata(
    {
      ...(jobId ? { jobId } : {}),
      ...(options.metadata ?? {}),
    },
    extraPii,
  );

  const record: WorkerObservabilityLogInput = {
    id: `log_${randomUUID()}`,
    ts,
    level: options.level,
    service,
    traceId,
    requestId,
    submissionId,
    labId,
    event: safeEvent,
    durationMs,
    metadata: safeMetadata,
  };

  const payload: Record<string, unknown> = {
    ts,
    level: options.level,
    service,
    traceId,
    requestId,
    ...(jobId ? { jobId } : {}),
    submissionId,
    labId,
    event: safeEvent,
    ...(durationMs !== null ? { durationMs } : {}),
    ...safeMetadata,
  };

  return { record, jsonLine: JSON.stringify(payload) };
}

export function buildSanitizedSpan(
  span: Omit<WorkerTraceSpanInput, 'id' | 'durationMs'> & { id?: string; durationMs?: number },
  extraPii?: ReadonlyArray<string>,
): WorkerTraceSpanInput {
  const startMs = Date.parse(span.startedAt);
  const endMs = Date.parse(span.endedAt);
  const safeStartMs = Number.isFinite(startMs) ? startMs : Date.now();
  const safeEndMs = Number.isFinite(endMs) && endMs >= safeStartMs ? endMs : safeStartMs;
  const durationMs =
    typeof span.durationMs === 'number' && Number.isFinite(span.durationMs)
      ? Math.max(0, Math.round(span.durationMs))
      : Math.max(0, Math.round(safeEndMs - safeStartMs));

  return {
    id: span.id ?? `spn_${randomUUID()}`,
    submissionId: span.submissionId.trim(),
    traceId: redactWorkerString(span.traceId.trim()),
    service: span.service,
    spanName: span.spanName,
    status: span.status ?? 'OK',
    startedAt: new Date(safeStartMs).toISOString(),
    endedAt: new Date(safeEndMs).toISOString(),
    durationMs,
    metadata: sanitizeWorkerMetadata(span.metadata, extraPii),
  };
}
