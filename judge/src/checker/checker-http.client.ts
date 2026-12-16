import type {
  CheckerFinding,
  CheckerResult,
  JobConstraint,
  ModelCallLog,
  UnsureReason,
} from '../types';

export interface CheckerRequest {
  submissionId: string;
  statement: string;
  sourceCode: string;
  constraints: Array<{ id: string; text: string }>;
  studentIdentifiers: string[];
  costCapExceeded: boolean;
  timeoutSeconds?: number;
  requestId?: string;
}

export interface CheckerClient {
  check(request: CheckerRequest): Promise<CheckerResult>;
}

const VALID_SOURCES = new Set(['HARD_RULE', 'LLM']);
const VALID_VERDICTS = new Set(['pass', 'violation', 'unsure']);
const VALID_UNSURE_REASONS = new Set<UnsureReason>([
  'MODEL_UNSURE',
  'SCHEMA_INVALID',
  'EVIDENCE_MISMATCH',
  'TIMEOUT',
  'COST_CAP_EXCEEDED',
  'MODEL_OFF',
  'PROVIDER_ERROR',
]);

function makeFallbackResult(
  request: CheckerRequest,
  reasonCode: UnsureReason,
  detail: string,
): CheckerResult {
  const results: CheckerFinding[] = request.constraints.map((c) => ({
    constraint: c.id,
    source: 'LLM',
    verdict: 'unsure',
    evidence: [],
    unsureReason: reasonCode,
    reason: detail,
  }));
  return {
    submissionId: request.submissionId,
    results,
    model: null,
    promptVersion: null,
    checkedAt: new Date().toISOString(),
    callLogs: [],
  };
}

function isValidEvidenceLine(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') {
    return false;
  }
  const ev = entry as Record<string, unknown>;
  return (
    typeof ev.line === 'number' &&
    Number.isInteger(ev.line) &&
    ev.line >= 1 &&
    typeof ev.text === 'string'
  );
}

function isValidFinding(item: unknown): item is CheckerFinding {
  if (!item || typeof item !== 'object') {
    return false;
  }
  const f = item as Record<string, unknown>;
  if (typeof f.constraint !== 'string' || f.constraint.trim() === '') {
    return false;
  }
  if (typeof f.source !== 'string' || !VALID_SOURCES.has(f.source)) {
    return false;
  }
  if (typeof f.verdict !== 'string' || !VALID_VERDICTS.has(f.verdict)) {
    return false;
  }
  if (!Array.isArray(f.evidence) || !f.evidence.every(isValidEvidenceLine)) {
    return false;
  }
  if (f.verdict === 'violation' && f.evidence.length === 0) {
    return false;
  }
  if (f.verdict === 'unsure') {
    if (
      typeof f.unsureReason !== 'string' ||
      !VALID_UNSURE_REASONS.has(f.unsureReason as UnsureReason)
    ) {
      return false;
    }
  } else if (f.unsureReason !== null && f.unsureReason !== undefined) {
    return false;
  }
  return true;
}

function validateCheckerResponse(
  raw: unknown,
  expectedConstraints: ReadonlyArray<{ id: string }>,
): CheckerResult | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.submissionId !== 'string' || !Array.isArray(obj.results)) {
    return null;
  }
  const findings: CheckerFinding[] = [];
  const seenCodes = new Set<string>();
  for (const item of obj.results) {
    if (!isValidFinding(item)) {
      return null;
    }
    if (seenCodes.has(item.constraint)) {
      return null;
    }
    seenCodes.add(item.constraint);
    findings.push({
      constraint: item.constraint,
      source: item.source,
      verdict: item.verdict,
      evidence: item.evidence,
      unsureReason: item.verdict === 'unsure' ? item.unsureReason : null,
      reason: typeof item.reason === 'string' ? item.reason : null,
    });
  }
  if (findings.length !== expectedConstraints.length) {
    return null;
  }
  for (const expected of expectedConstraints) {
    if (!seenCodes.has(expected.id)) {
      return null;
    }
  }
  const callLogs: ModelCallLog[] = Array.isArray(obj.callLogs)
    ? (obj.callLogs as ModelCallLog[])
    : [];

  const hardRulesMs =
    typeof obj.hardRulesMs === 'number' && Number.isFinite(obj.hardRulesMs) && obj.hardRulesMs >= 0
      ? Math.round(obj.hardRulesMs)
      : undefined;

  return {
    submissionId: obj.submissionId,
    results: findings,
    model: typeof obj.model === 'string' ? obj.model : null,
    promptVersion: typeof obj.promptVersion === 'string' ? obj.promptVersion : null,
    checkedAt: typeof obj.checkedAt === 'string' ? obj.checkedAt : new Date().toISOString(),
    callLogs,
    ...(hardRulesMs !== undefined ? { hardRulesMs } : {}),
    ...(typeof obj.hardRulesStartedAt === 'string'
      ? { hardRulesStartedAt: obj.hardRulesStartedAt }
      : {}),
    ...(typeof obj.hardRulesEndedAt === 'string' ? { hardRulesEndedAt: obj.hardRulesEndedAt } : {}),
  };
}

export function toCheckerConstraints(
  constraints: ReadonlyArray<JobConstraint>,
): Array<{ id: string; text: string }> {
  return constraints.map((c) => ({
    id: (c.code ?? c.id).trim(),
    text: c.text,
  }));
}

export interface HttpCheckerClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/**
 * Calls the internal Python checker service over HTTP.
 * Any network error, HTTP failure, timeout, or schema mismatch degrades safely to `unsure`
 * with FAQ-09 UnsureReason codes so no Accepted submission is ever lost or mis-penalized.
 */
export class HttpCheckerClient implements CheckerClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: HttpCheckerClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 35_000;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async check(request: CheckerRequest): Promise<CheckerResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const derivedTimeoutSec =
        this.timeoutMs > 4000
          ? Math.max(1, Math.floor((this.timeoutMs - 3000) / 1000))
          : Math.max(1, Math.floor(this.timeoutMs / 1000));
      const { requestId, ...wireRequest } = request;
      const payload: Omit<CheckerRequest, 'requestId'> = {
        ...wireRequest,
        timeoutSeconds: request.timeoutSeconds ?? derivedTimeoutSec,
      };
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (requestId && requestId.trim().length > 0) {
        headers['X-Request-Id'] = requestId.trim();
      }
      const response = await this.fetchFn(`${this.baseUrl}/check`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        return makeFallbackResult(
          request,
          'PROVIDER_ERROR',
          `Internal checker service returned HTTP ${response.status}; routed to TA manual review.`,
        );
      }

      const parsed: unknown = await response.json();
      const validated = validateCheckerResponse(parsed, request.constraints);
      if (!validated) {
        return makeFallbackResult(
          request,
          'SCHEMA_INVALID',
          'Internal checker service returned an invalid payload; routed to TA manual review.',
        );
      }
      return validated;
    } catch (err) {
      const isAbort =
        err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
      if (isAbort) {
        return makeFallbackResult(
          request,
          'TIMEOUT',
          `Internal checker HTTP request exceeded ${this.timeoutMs}ms timeout; routed to TA manual review.`,
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      return makeFallbackResult(
        request,
        'PROVIDER_ERROR',
        `Internal checker request failed (${message}); routed to TA manual review.`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
