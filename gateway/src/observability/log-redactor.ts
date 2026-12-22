import { randomUUID } from 'node:crypto';

export type ObservabilityLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type ObservabilityServiceName = 'gateway' | 'judge-worker' | 'checker';
export type TraceSpanName =
  | 'http.submit'
  | 'queue.wait_judge'
  | 'judge.sandbox'
  | 'queue.wait_check'
  | 'checker.hard_rules'
  | 'checker.llm_call'
  | 'store.verdict';
export type TraceSpanStatus = 'OK' | 'ERROR' | 'SKIPPED';

export interface ObservabilityLogEntry {
  id: string;
  ts: string;
  level: ObservabilityLogLevel;
  service: ObservabilityServiceName;
  traceId: string | null;
  requestId: string | null;
  submissionId: string | null;
  labId: string | null;
  event: string;
  durationMs: number | null;
  metadata: Record<string, unknown>;
}

export interface RecordObservabilityLogInput {
  id?: string;
  ts?: string;
  level: ObservabilityLogLevel;
  service: ObservabilityServiceName;
  traceId?: string | null;
  requestId?: string | null;
  submissionId?: string | null;
  labId?: string | null;
  event: string;
  durationMs?: number | null;
  metadata?: Record<string, unknown> | null;
}

export interface SubmissionTraceSpanRecord {
  id: string;
  submissionId: string;
  traceId: string;
  service: ObservabilityServiceName;
  spanName: TraceSpanName;
  status: TraceSpanStatus;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  metadata: Record<string, unknown>;
}

export interface RecordTraceSpanInput {
  id?: string;
  submissionId: string;
  traceId: string;
  service: ObservabilityServiceName;
  spanName: TraceSpanName;
  status?: TraceSpanStatus;
  startedAt: string;
  endedAt: string;
  durationMs?: number;
  metadata?: Record<string, unknown> | null;
}

export interface SubmissionTraceView {
  submissionId: string;
  traceId: string | null;
  totalDurationMs: number;
  spans: SubmissionTraceSpanRecord[];
}

export interface ObservabilityLogQuery {
  submissionId?: string;
  traceId?: string;
  limit?: number;
}

/**
 * Keys that MUST NEVER appear in observability logs, trace spans, or stdout/stderr
 * (PA#5 Criterion 3 anti-penalty invariant: zero API keys, zero student PII, zero prompts/source).
 */
const FORBIDDEN_OBSERVABILITY_KEY_RE =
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
  'ALERT_WEBHOOK_URL',
] as const;

const REDACTED = '[REDACTED]';
const MAX_STRING_LEN = 500;
const MAX_DEPTH = 5;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectRuntimeSensitiveLiterals(extraPii?: ReadonlyArray<string>): string[] {
  const literals = new Set<string>();
  for (const envKey of SECRET_ENV_KEYS) {
    const val = process.env[envKey]?.trim();
    if (val && val.length >= 6) {
      literals.add(val);
    }
  }
  if (extraPii) {
    for (const item of extraPii) {
      const trimmed = item.trim();
      // Preserve opaque studentId (`std_*`) when someone explicitly passes it,
      // while scrubbing names, emails, usernames, and student IDs (>= 4 chars).
      if (trimmed.length >= 4) {
        literals.add(trimmed);
      }
    }
  }
  return [...literals].sort((a, b) => b.length - a.length);
}

/**
 * Scrubs known credential token formats, email addresses, runtime secret env values,
 * and caller-supplied student PII literals from any free-text log string.
 */
export function redactSecretString(raw: string, extraPii?: ReadonlyArray<string>): string {
  let out = raw;
  out = out.replace(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, REDACTED);
  out = out.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, REDACTED);
  out = out.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, REDACTED);
  out = out.replace(/\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, REDACTED);
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`);
  out = out.replace(/\b(x-api-key|authorization)\s*[:=]\s*[^\s,;]+/gi, `$1=${REDACTED}`);
  out = out.replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi, `$1${REDACTED}$3`);
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, REDACTED);

  const literals = collectRuntimeSensitiveLiterals(extraPii);
  for (const literal of literals) {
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
    return redactSecretString(value, extraPii);
  }
  if (depth >= MAX_DEPTH) {
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeValue(item, extraPii, depth + 1));
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_OBSERVABILITY_KEY_RE.test(key)) {
        continue;
      }
      clean[key] = sanitizeValue(val, extraPii, depth + 1);
    }
    return clean;
  }
  return redactSecretString(String(value), extraPii);
}

/**
 * Strips forbidden secret/PII/prompt/code keys and redacts credential patterns from
 * any structured observability metadata object before persistence or stdout output.
 */
export function sanitizeObservabilityMetadata(
  raw: Record<string, unknown> | null | undefined,
  extraPii?: ReadonlyArray<string>,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return sanitizeValue(raw, extraPii, 0) as Record<string, unknown>;
}

export function normalizeObservabilityLogEntry(
  input: RecordObservabilityLogInput,
  extraPii?: ReadonlyArray<string>,
): ObservabilityLogEntry {
  const safeMetadata = sanitizeObservabilityMetadata(input.metadata, extraPii);
  const safeDuration =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? Math.max(0, Math.round(input.durationMs))
      : null;

  return {
    id: input.id ?? `log_${randomUUID()}`,
    ts: input.ts ?? new Date().toISOString(),
    level: input.level,
    service: input.service,
    traceId: input.traceId?.trim() ? redactSecretString(input.traceId.trim()) : null,
    requestId: input.requestId?.trim() ? redactSecretString(input.requestId.trim()) : null,
    submissionId: input.submissionId?.trim() || null,
    labId: input.labId?.trim() || null,
    event: redactSecretString(input.event.trim() || 'event', extraPii),
    durationMs: safeDuration,
    metadata: safeMetadata,
  };
}

export function normalizeTraceSpanRecord(
  input: RecordTraceSpanInput,
  extraPii?: ReadonlyArray<string>,
): SubmissionTraceSpanRecord {
  const startedMs = Date.parse(input.startedAt);
  const endedMs = Date.parse(input.endedAt);
  const safeStartedAt = Number.isFinite(startedMs)
    ? new Date(startedMs).toISOString()
    : new Date().toISOString();
  const safeEndedMs =
    Number.isFinite(endedMs) && Number.isFinite(startedMs) && endedMs >= startedMs
      ? endedMs
      : Date.parse(safeStartedAt);
  const safeEndedAt = new Date(safeEndedMs).toISOString();
  const derivedDuration = Math.max(0, Math.round(safeEndedMs - Date.parse(safeStartedAt)));
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? Math.max(0, Math.round(input.durationMs))
      : derivedDuration;

  return {
    id: input.id ?? `spn_${randomUUID()}`,
    submissionId: input.submissionId.trim(),
    traceId: redactSecretString(input.traceId.trim()),
    service: input.service,
    spanName: input.spanName,
    status: input.status ?? 'OK',
    startedAt: safeStartedAt,
    endedAt: safeEndedAt,
    durationMs,
    metadata: sanitizeObservabilityMetadata(input.metadata, extraPii),
  };
}

export function formatStructuredLogJson(entry: ObservabilityLogEntry): string {
  const payload: Record<string, unknown> = {
    ts: entry.ts,
    level: entry.level,
    service: entry.service,
    traceId: entry.traceId,
    requestId: entry.requestId,
    submissionId: entry.submissionId,
    labId: entry.labId,
    event: entry.event,
    ...(entry.durationMs !== null ? { durationMs: entry.durationMs } : {}),
    ...entry.metadata,
  };
  return JSON.stringify(payload);
}

export function extractSubmissionIdFromPath(path: string): string | null {
  const match = path.match(/\/submissions\/([^/?#]+)/);
  if (!match?.[1]) {
    return null;
  }
  const candidate = decodeURIComponent(match[1]).trim();
  return candidate.length > 0 && candidate.length <= 128 ? candidate : null;
}

export function extractLabIdFromPath(path: string): string | null {
  const match = path.match(/\/labs\/([^/?#]+)/);
  if (!match?.[1]) {
    return null;
  }
  const candidate = decodeURIComponent(match[1]).trim();
  return candidate.length > 0 && candidate.length <= 128 ? candidate : null;
}
