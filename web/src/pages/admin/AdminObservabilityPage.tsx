import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  Clock,
  Cpu,
  DollarSign,
  Eye,
  GitBranch,
  HelpCircle,
  Layers,
  RefreshCw,
  Scale,
  Search,
  Terminal,
} from 'lucide-react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { ProblemBanner } from '../../components/ProblemBanner';
import tableStyles from '../../components/ResponsiveTable.module.css';
import { ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { Badge } from '../../components/ui/Badge';
import { CopyButton } from '../../components/ui/CopyButton';
import { useNavigate } from 'react-router-dom';
import type {
  AdminObservabilitySnapshot,
  LabCapStatus,
  ObservabilityLogEntry,
  ObservabilityServiceName,
  SloAlertsResponse,
  SubmissionTraceSpan,
  SubmissionTraceView,
  UnsureReason,
} from '../../types/observability';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import styles from './AdminObservabilityPage.module.css';

const UNSURE_REASONS: ReadonlyArray<UnsureReason> = [
  'MODEL_UNSURE',
  'SCHEMA_INVALID',
  'EVIDENCE_MISMATCH',
  'TIMEOUT',
  'COST_CAP_EXCEEDED',
  'MODEL_OFF',
  'PROVIDER_ERROR',
];

function formatMs(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  return `${val.toLocaleString('en-US')} ms`;
}

function formatUsd(val: number): string {
  return `$${val.toFixed(4)}`;
}

function formatCapLabel(status: LabCapStatus): string {
  if (status === 'EXCEEDED') return 'Đã chạm trần';
  if (status === 'WARNING') return 'Sắp chạm trần';
  return 'Bình thường';
}

function formatTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString('vi-VN');
}

function serviceBadgeClass(service: ObservabilityServiceName): string {
  if (service === 'gateway') return styles.serviceGateway;
  if (service === 'judge-worker') return styles.serviceJudge;
  return styles.serviceChecker;
}

function spanBarClass(span: SubmissionTraceSpan): string {
  if (span.status === 'ERROR') return styles.barError;
  if (span.service === 'gateway') return styles.barGateway;
  if (span.service === 'judge-worker') return styles.barJudge;
  return styles.barChecker;
}

function summarizeMetadata(metadata: Record<string, unknown>): string {
  const entries = Object.entries(metadata).filter(([, v]) => v !== null && v !== undefined);
  if (entries.length === 0) return '—';
  return entries
    .slice(0, 6)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

function formatSpanExtraDetails(span: SubmissionTraceSpan): string | null {
  const m = span.metadata;
  if (span.spanName === 'checker.llm_call') {
    const parts: string[] = [];
    if (m.model) parts.push(`Model: ${String(m.model)}`);
    if (m.inputTokens !== undefined || m.outputTokens !== undefined) {
      parts.push(`Tokens: ${String(m.inputTokens ?? 0)} in / ${String(m.outputTokens ?? 0)} out`);
    }
    if (typeof m.estimatedCostUsd === 'number') {
      parts.push(`Chi phí: $${m.estimatedCostUsd.toFixed(6)}`);
    }
    if (m.callStatus) parts.push(`Trạng thái: ${String(m.callStatus)}`);
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  const summary = summarizeMetadata(m);
  return summary === '—' ? null : summary;
}

export function AdminObservabilityPage() {
  const api = useApiClient();
  const { session, logout, setExpiredMessage } = useAuth();
  const navigate = useNavigate();

  const isObserver = session?.user.role === 'OBSERVER';

  const [snapshot, setSnapshot] = useState<AdminObservabilitySnapshot | null>(null);
  const [alerts, setAlerts] = useState<SloAlertsResponse | null>(null);
  const [logs, setLogs] = useState<ObservabilityLogEntry[]>([]);
  const [trace, setTrace] = useState<SubmissionTraceView | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [evaluatingSlo, setEvaluatingSlo] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [traceLoading, setTraceLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [statusAnnouncement, setStatusAnnouncement] = useState<string | null>(null);
  const [problem, setProblem] = useState<Rfc9457ProblemDetails | null>(null);

  const [logSubmissionFilter, setLogSubmissionFilter] = useState('');
  const [logTraceFilter, setLogTraceFilter] = useState('');
  const [traceSubmissionInput, setTraceSubmissionInput] = useState('');

  const handleApiError = useCallback(
    (err: unknown) => {
      if (isApiError(err)) {
        if (err.status === 401) {
          logout();
          setExpiredMessage('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
          navigate('/login', { replace: true });
          return;
        }
        setProblem(err.problem);
      }
    },
    [logout, navigate, setExpiredMessage],
  );

  const fetchMetrics = useCallback(
    async (isManualRefresh = false) => {
      if (!session || !api.getAdminObservability) return;
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setProblem(null);
      try {
        const data = await api.getAdminObservability(session.accessToken);
        setSnapshot(data);

        const secondaryTasks: Promise<void>[] = [];
        if (api.getObservabilityAlerts) {
          secondaryTasks.push(
            api
              .getObservabilityAlerts(session.accessToken, 50)
              .then((alertData) => setAlerts(alertData))
              .catch(() => undefined),
          );
        }
        if (api.getObservabilityLogs && !isManualRefresh) {
          secondaryTasks.push(
            api
              .getObservabilityLogs(session.accessToken, { limit: 40 })
              .then((logData) => setLogs(logData.items))
              .catch(() => undefined),
          );
        }
        await Promise.all(secondaryTasks);

        if (isManualRefresh) {
          setStatusAnnouncement(
            `Đã cập nhật số liệu lúc ${new Date(data.generatedAt).toLocaleTimeString('vi-VN')}.`,
          );
        }
      } catch (err) {
        handleApiError(err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, handleApiError, session],
  );

  const fetchFilteredLogs = useCallback(
    async (submissionId?: string, traceId?: string) => {
      if (!session || !api.getObservabilityLogs) return;
      setLogsLoading(true);
      try {
        const res = await api.getObservabilityLogs(session.accessToken, {
          submissionId: submissionId?.trim() || undefined,
          traceId: traceId?.trim() || undefined,
          limit: 100,
        });
        setLogs(res.items);
      } catch (err) {
        handleApiError(err);
      } finally {
        setLogsLoading(false);
      }
    },
    [api, handleApiError, session],
  );

  const fetchTrace = useCallback(
    async (submissionId: string) => {
      const trimmed = submissionId.trim();
      if (!session || !api.getSubmissionTrace || !trimmed) return;
      setTraceLoading(true);
      setTraceSubmissionInput(trimmed);
      try {
        const res = await api.getSubmissionTrace(session.accessToken, trimmed);
        setTrace(res);
      } catch (err) {
        handleApiError(err);
      } finally {
        setTraceLoading(false);
      }
    },
    [api, handleApiError, session],
  );

  const handleEvaluateSlosNow = async () => {
    if (!session || isObserver || !api.triggerSloEvaluation) return;
    setEvaluatingSlo(true);
    try {
      const updated = await api.triggerSloEvaluation(session.accessToken, 50);
      setAlerts(updated);
      setStatusAnnouncement(
        `Đã chạy đánh giá SLO lúc ${new Date(updated.evaluatedAt).toLocaleTimeString('vi-VN')}.`,
      );
    } catch (err) {
      handleApiError(err);
    } finally {
      setEvaluatingSlo(false);
    }
  };

  const handleLogSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void fetchFilteredLogs(logSubmissionFilter, logTraceFilter);
  };

  const handleClearLogFilters = () => {
    setLogSubmissionFilter('');
    setLogTraceFilter('');
    void fetchFilteredLogs('', '');
  };

  const handleTraceSubmit = (e: FormEvent) => {
    e.preventDefault();
    void fetchTrace(traceSubmissionInput);
  };

  useEffect(() => {
    void fetchMetrics(false);
  }, [fetchMetrics]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = window.setInterval(() => {
      void fetchMetrics(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, fetchMetrics]);

  if (problem && (problem.status === 403 || problem.status === 404)) {
    return <ForbiddenPanel status={problem.status} message={problem.detail} />;
  }

  const budgetPct = snapshot
    ? Math.min(100, Math.max(0, snapshot.usage.budget.totalBudgetUsedPct))
    : 0;
  const budgetBarClass =
    budgetPct >= 100
      ? styles.budgetExceeded
      : budgetPct >= 80
        ? styles.budgetWarn
        : styles.budgetOk;

  const http5m = snapshot?.http?.window5m;
  const http1m = snapshot?.http?.window1m;
  const http15m = snapshot?.http?.window15m;
  const unsureMetrics = snapshot?.unsure;

  const traceMinStartMs =
    trace && trace.spans.length > 0
      ? Math.min(...trace.spans.map((s) => Date.parse(s.startedAt)))
      : 0;
  const traceTotalSpanMs = Math.max(1, trace?.totalDurationMs ?? 0);

  const sloTotal = alerts?.slos.length ?? 0;
  const sloBreaching = alerts ? alerts.slos.filter((s) => s.status === 'BREACHING').length : 0;
  const sloOkCount = sloTotal - sloBreaching;
  const traceErrorSpans = trace ? trace.spans.filter((s) => s.status === 'ERROR').length : 0;

  return (
    <div className="container-page">
      <div className={styles.headerCard}>
        <div className={styles.headerRow}>
          <div className="min-w-0 space-y-1">
            <h1 id="main-content" tabIndex={-1} className="m-0 text-xl font-bold sm:text-2xl">
              {isObserver
                ? 'Giám sát hệ thống (Chỉ đọc — Observer)'
                : 'Giám sát hệ thống & Chi phí LLM (Admin)'}
            </h1>
            <p className="m-0 text-sm text-ink-secondary">
              Theo dõi toàn diện 7 nhóm chỉ số vận hành (hàng đợi, thời gian chấm, độ trễ LLM, chi
              phí token, tỉ lệ TA bác, lưu lượng/lỗi HTTP, tỉ lệ <code>unsure</code>), Log Explorer,
              Trace Waterfall và cảnh báo SLO.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {isObserver && (
                <span className={styles.readOnlyBanner} data-testid="observer-readonly-badge">
                  <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Chế độ chỉ đọc (OBSERVER) · Không thể sửa lớp, bài Lab, điểm số hay kích hoạt ghi
                </span>
              )}
              {alerts && sloTotal > 0 && (
                <Badge variant={sloBreaching > 0 ? 'fail' : 'pass'} className="mono">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${sloBreaching > 0 ? 'bg-status-fail-border' : 'bg-status-pass-border'}`}
                    aria-hidden="true"
                  />
                  {sloOkCount}/{sloTotal} SLO OK · Webhook{' '}
                  {alerts.webhookConfigured ? 'ON' : 'LOCAL'}
                </Badge>
              )}
            </div>
          </div>

          <div className={styles.controls}>
            <label className={styles.autoRefreshToggle}>
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
              />
              <span>Tự làm mới mỗi 10 giây</span>
            </label>
            <button
              type="button"
              className="btn btn-primary text-sm"
              disabled={refreshing || loading}
              onClick={() => void fetchMetrics(true)}
            >
              <RefreshCw
                className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {refreshing ? 'Đang cập nhật...' : 'Làm mới ngay'}
            </button>
          </div>
        </div>
      </div>

      {statusAnnouncement && (
        <p role="status" aria-live="polite" className="field-hint" style={{ marginTop: 0 }}>
          {statusAnnouncement}
        </p>
      )}

      {problem && <ProblemBanner problem={problem} onRetry={() => void fetchMetrics(false)} />}

      {loading && !snapshot ? (
        <LoadingPanel message="Đang tổng hợp số liệu giám sát & chi phí LLM..." />
      ) : snapshot ? (
        <>
          {snapshot.usage.budget.totalBudgetUsedPct >= 80 && (
            <div
              role="alert"
              className={`${styles.alertBox} ${
                snapshot.usage.budget.totalBudgetUsedPct >= 100
                  ? styles.alertFail
                  : styles.alertWarn
              }`}
            >
              <strong>
                {snapshot.usage.budget.totalBudgetUsedPct >= 100
                  ? 'Đã chạm trần chi phí LLM toàn hệ thống:'
                  : 'Cảnh báo sắp chạm trần chi phí LLM:'}
              </strong>{' '}
              Đã tiêu ước tính{' '}
              <span className="mono">{formatUsd(snapshot.usage.totalEstimatedCostUsd)}</span> /{' '}
              <span className="mono">${snapshot.usage.budget.maxCostUsdTotal.toFixed(2)}</span> (
              <span className="mono">{snapshot.usage.budget.totalBudgetUsedPct}%</span>). Các bài
              nộp vượt ngưỡng sẽ tự động chuyển sang <code>unsure (COST_CAP_EXCEEDED)</code> để TA
              duyệt thủ công.
            </div>
          )}

          {snapshot.taReview.blindReviewWarning && (
            <div role="alert" className={`${styles.alertBox} ${styles.alertWarn}`}>
              <strong>Cảnh báo nguy cơ TA duyệt mù (Proposal §2.5):</strong> Trong{' '}
              <span className="mono">{snapshot.taReview.totalReviewedLlmFindings}</span> đề xuất LLM
              đã duyệt, tỉ lệ TA bác chỉ đạt{' '}
              <span className="mono">{snapshot.taReview.rejectionRatePct}%</span> (&lt; 2%). Hãy
              kiểm tra lại chất lượng duyệt ở các lớp đang chấm.
            </div>
          )}

          <section className={`card ${styles.budgetCard}`} aria-labelledby="budget-heading">
            <div className={styles.budgetHeader}>
              <label
                htmlFor="llm-total-budget-progress"
                id="budget-heading"
                className="text-sm font-bold text-ink-primary"
              >
                Ngân sách LLM ước tính toàn hệ thống (từ <code>model_call_logs</code>)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={budgetPct >= 100 ? 'fail' : budgetPct >= 80 ? 'warn' : 'brand'}
                  className="mono"
                >
                  {formatUsd(snapshot.usage.totalEstimatedCostUsd)} / $
                  {snapshot.usage.budget.maxCostUsdTotal.toFixed(2)} (
                  {snapshot.usage.budget.totalBudgetUsedPct}%)
                </Badge>
                <span className="mono text-xs text-ink-muted">Mốc cảnh báo: 80%</span>
              </div>
            </div>
            <div className={styles.budgetTrackWrap}>
              <progress
                id="llm-total-budget-progress"
                className={`${styles.budgetProgress} ${budgetBarClass}`}
                max={100}
                value={budgetPct}
              />
              <span
                className={styles.budgetThresholdTick}
                aria-hidden="true"
                title="Mốc cảnh báo 80% ngân sách"
              />
            </div>
            <p className="field-hint mb-0 mt-2">
              Trần bảo vệ đang áp dụng: tối đa{' '}
              <strong className="mono">${snapshot.usage.budget.maxCostUsdPerLab.toFixed(2)}</strong>
              /lab &middot; <strong className="mono">
                {snapshot.usage.budget.maxCallsPerLab}
              </strong>{' '}
              lượt gọi/lab &middot;{' '}
              <strong className="mono">${snapshot.usage.budget.maxCostUsdTotal.toFixed(2)}</strong>{' '}
              tổng hệ thống. Số liệu ước tính theo bảng giá danh sách từ token trả về; đối chiếu số
              dư thực tế gói 30 ngày tại cổng nhà cung cấp.
            </p>
          </section>

          <section className={styles.kpiGrid} aria-label="7 chỉ số vận hành hệ thống">
            <article className={styles.kpiCard}>
              <div className={styles.kpiCardHeader}>
                <span className={styles.kpiLabel}>1. Độ sâu hàng đợi</span>
                <Layers className="h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
              </div>
              <span className={`${styles.kpiValue} mono`}>{snapshot.queue.totalDepth}</span>
              <span className={styles.kpiSub}>
                JUDGE: {snapshot.queue.judgePending} chờ / {snapshot.queue.judgeProcessing} đang
                chạy &middot; CHECK: {snapshot.queue.checkPending} chờ /{' '}
                {snapshot.queue.checkProcessing} đang chạy
              </span>
              <span className={styles.kpiSub}>
                Lỗi (FAILED):{' '}
                <strong className="mono">
                  {snapshot.queue.judgeFailed + snapshot.queue.checkFailed}
                </strong>{' '}
                &middot; Job chờ lâu nhất:{' '}
                <strong className="mono">
                  {snapshot.queue.oldestPendingAgeSec !== null
                    ? `${snapshot.queue.oldestPendingAgeSec}s`
                    : '0s'}
                </strong>
              </span>
            </article>

            <article className={styles.kpiCard}>
              <div className={styles.kpiCardHeader}>
                <span className={styles.kpiLabel}>2. Thời gian chấm (p50 / p95)</span>
                <Clock className="h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
              </div>
              <span className={`${styles.kpiValue} mono`}>
                {formatMs(snapshot.grading.endToEndP50Ms)} /{' '}
                {formatMs(snapshot.grading.endToEndP95Ms)}
              </span>
              <span className={styles.kpiSub}>
                Trung bình E2E:{' '}
                <strong className="mono">{formatMs(snapshot.grading.endToEndAvgMs)}</strong>
              </span>
              <span className={styles.kpiSub}>
                Sandbox p95:{' '}
                <strong className="mono">{formatMs(snapshot.grading.sandboxP95Ms)}</strong> (
                {snapshot.grading.totalJudged}/{snapshot.grading.totalSubmissions} bài)
              </span>
            </article>

            <article className={styles.kpiCard}>
              <div className={styles.kpiCardHeader}>
                <span className={styles.kpiLabel}>3. Độ trễ mô hình LLM (p50 / p95)</span>
                <Cpu className="h-4 w-4 shrink-0 text-status-compile-text" aria-hidden="true" />
              </div>
              <span className={`${styles.kpiValue} mono`}>
                {formatMs(snapshot.llm.latencyP50Ms)} / {formatMs(snapshot.llm.latencyP95Ms)}
              </span>
              <span className={styles.kpiSub}>
                Tổng lượt gọi: <strong className="mono">{snapshot.llm.totalCalls}</strong> (OK:{' '}
                <strong className="mono">{snapshot.llm.statusBreakdown.OK}</strong>)
              </span>
              <span className={styles.kpiSub}>
                Timeout: <strong className="mono">{snapshot.llm.statusBreakdown.TIMEOUT}</strong>{' '}
                &middot; Lỗi provider:{' '}
                <strong className="mono">{snapshot.llm.statusBreakdown.PROVIDER_ERROR}</strong>
              </span>
            </article>

            <article className={styles.kpiCard}>
              <div className={styles.kpiCardHeader}>
                <span className={styles.kpiLabel}>4. Chi phí token (Ước tính)</span>
                <DollarSign className="h-4 w-4 shrink-0 text-status-pass-text" aria-hidden="true" />
              </div>
              <span className={`${styles.kpiValue} mono`}>
                {formatUsd(snapshot.usage.totalEstimatedCostUsd)}
              </span>
              <span className={styles.kpiSub}>
                Input:{' '}
                <strong className="mono">
                  {snapshot.usage.totalInputTokens.toLocaleString('en-US')}
                </strong>{' '}
                tokens
              </span>
              <span className={styles.kpiSub}>
                Output:{' '}
                <strong className="mono">
                  {snapshot.usage.totalOutputTokens.toLocaleString('en-US')}
                </strong>{' '}
                tokens
              </span>
            </article>

            <article className={styles.kpiCard}>
              <div className={styles.kpiCardHeader}>
                <span className={styles.kpiLabel}>5. Tỉ lệ TA bác đề xuất LLM</span>
                <Scale className="h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
              </div>
              <span className={`${styles.kpiValue} mono`}>
                {snapshot.taReview.rejectionRatePct !== null
                  ? `${snapshot.taReview.rejectionRatePct}%`
                  : '—'}
              </span>
              <span className={styles.kpiSub}>
                Bác violation:{' '}
                <strong className="mono">
                  {snapshot.taReview.llmViolationRejectedToPass}/
                  {snapshot.taReview.llmViolationReviewed}
                </strong>
              </span>
              <span className={styles.kpiSub}>
                Lật mẫu 10% pass:{' '}
                <strong className="mono">
                  {snapshot.taReview.llmPassOverriddenToViolation}/
                  {snapshot.taReview.llmPassReviewed}
                </strong>
              </span>
            </article>

            <article className={styles.kpiCard} data-testid="kpi-http-metrics">
              <div className={styles.kpiCardHeader}>
                <span className={styles.kpiLabel}>6. Lưu lượng HTTP &amp; Lỗi (5m)</span>
                <Activity className="h-4 w-4 shrink-0 text-status-info-text" aria-hidden="true" />
              </div>
              <span className={`${styles.kpiValue} mono`}>
                {http5m ? `${http5m.reqPerMin} req/m` : '—'}
              </span>
              <span className={styles.kpiSub}>
                4xx: <strong className="mono">{http5m?.error4xxRatePct ?? 0}%</strong> (
                {http5m?.status4xx ?? 0}) &middot; 5xx:{' '}
                <strong className="mono">{http5m?.error5xxRatePct ?? 0}%</strong> (
                {http5m?.status5xx ?? 0})
              </span>
              <span className={styles.kpiSub}>
                1m/5m/15m:{' '}
                <strong className="mono">
                  {http1m?.requestCount ?? 0}/{http5m?.requestCount ?? 0}/
                  {http15m?.requestCount ?? 0}
                </strong>{' '}
                &middot; p95: <strong className="mono">{formatMs(http5m?.latencyP95Ms)}</strong>
              </span>
            </article>

            <article className={styles.kpiCard} data-testid="kpi-unsure-metrics">
              <div className={styles.kpiCardHeader}>
                <span className={styles.kpiLabel}>7. Tỉ lệ kết quả Unsure (%)</span>
                <HelpCircle className="h-4 w-4 shrink-0 text-status-warn-text" aria-hidden="true" />
              </div>
              <span className={`${styles.kpiValue} mono`}>
                {unsureMetrics ? `${unsureMetrics.unsureRatePct}%` : '0%'}
              </span>
              <span className={styles.kpiSub}>
                Số finding unsure:{' '}
                <strong className="mono">
                  {unsureMetrics?.unsureCount ?? 0} / {unsureMetrics?.totalFindings ?? 0}
                </strong>
              </span>
              <span className={styles.kpiSub}>
                Chuyển vào hàng đợi TA duyệt (<code>FAQ-09</code>)
              </span>
            </article>
          </section>

          <div className={styles.twoCol}>
            <section className="card" aria-labelledby="verdict-dist-heading">
              <h2 id="verdict-dist-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
                Phân bố kết quả chấm Sandbox
              </h2>
              <div className={styles.pillRow}>
                {(['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE'] as const).map((verdict) => (
                  <span key={verdict} className={styles.pill}>
                    <strong>{verdict}</strong>
                    <span className="mono">{snapshot.grading.verdictBreakdown[verdict]}</span>
                  </span>
                ))}
              </div>
            </section>

            <section className="card" aria-labelledby="llm-status-heading">
              <h2 id="llm-status-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
                Trạng thái gọi mô hình (Guardrails)
              </h2>
              <div className={styles.pillRow}>
                {(
                  [
                    'OK',
                    'SCHEMA_INVALID',
                    'EVIDENCE_MISMATCH',
                    'TIMEOUT',
                    'PROVIDER_ERROR',
                  ] as const
                ).map((st) => (
                  <span key={st} className={styles.pill}>
                    <code>{st}</code>
                    <span className="mono">{snapshot.llm.statusBreakdown[st]}</span>
                  </span>
                ))}
              </div>
            </section>

            <section className="card" aria-labelledby="unsure-reason-heading">
              <h2 id="unsure-reason-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
                Phân rã lý do Unsure (FAQ-09)
              </h2>
              <div className={styles.pillRow}>
                {UNSURE_REASONS.map((reason) => (
                  <span key={reason} className={styles.pill}>
                    <code>{reason}</code>
                    <span className="mono">{unsureMetrics?.byReason[reason] ?? 0}</span>
                  </span>
                ))}
              </div>
            </section>
          </div>

          <section className="card" aria-labelledby="lab-usage-caption">
            <div
              className={tableStyles.wrapper}
              tabIndex={0}
              role="region"
              aria-labelledby="lab-usage-caption"
            >
              <table className={tableStyles.table}>
                <caption id="lab-usage-caption">
                  Chi phí token &amp; hạn mức theo từng bài Lab ({snapshot.usage.byLab.length})
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Bài Lab</th>
                    <th scope="col">Lớp</th>
                    <th scope="col">Lượt gọi LLM</th>
                    <th scope="col">Input tokens</th>
                    <th scope="col">Output tokens</th>
                    <th scope="col">Chi phí ước tính</th>
                    <th scope="col">Trạng thái trần</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.usage.byLab.length === 0 ? (
                    <tr>
                      <td colSpan={7}>Chưa có bài Lab nào được tạo trong hệ thống.</td>
                    </tr>
                  ) : (
                    snapshot.usage.byLab.map((lab) => (
                      <tr key={lab.labId}>
                        <th scope="row">{lab.labTitle}</th>
                        <td data-label="Lớp" className="mono">
                          {lab.classCode}
                        </td>
                        <td data-label="Lượt gọi LLM" className="mono">
                          {lab.calls} / {snapshot.usage.budget.maxCallsPerLab}
                        </td>
                        <td data-label="Input tokens" className="mono">
                          {lab.inputTokens.toLocaleString('en-US')}
                        </td>
                        <td data-label="Output tokens" className="mono">
                          {lab.outputTokens.toLocaleString('en-US')}
                        </td>
                        <td data-label="Chi phí ước tính" className="mono">
                          {formatUsd(lab.estimatedCostUsd)} / $
                          {snapshot.usage.budget.maxCostUsdPerLab.toFixed(2)}
                        </td>
                        <td data-label="Trạng thái trần">
                          <span
                            className={`${styles.statusBadge} ${
                              lab.capStatus === 'EXCEEDED'
                                ? styles.statusExceeded
                                : lab.capStatus === 'WARNING'
                                  ? styles.statusWarning
                                  : styles.statusOk
                            }`}
                          >
                            {formatCapLabel(lab.capStatus)}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <p className="field-hint" style={{ margin: '0.75rem 0 0' }}>
              Cập nhật lần cuối:{' '}
              <span className="mono">{formatTimestamp(snapshot.generatedAt)}</span> &middot; Kho lưu
              trữ: <code className="mono">{snapshot.persistenceMode}</code> &middot; Prometheus
              metrics: <code className="mono">GET /api/admin/metrics</code>
            </p>
          </section>

          {alerts && (
            <section
              className={`card ${styles.sectionBlock}`}
              aria-labelledby="slo-alerts-heading"
              data-testid="slo-alerts-panel"
            >
              <div className={styles.sectionHeader}>
                <div>
                  <h2
                    id="slo-alerts-heading"
                    className="m-0 flex items-center gap-2 text-base font-bold text-ink-primary"
                  >
                    <Bell className="h-4 w-4 text-brand-600" aria-hidden="true" />
                    SLO &amp; Lịch sử Cảnh báo (Alert History)
                  </h2>
                  <p className="field-hint mb-0 mt-1">
                    Webhook:{' '}
                    <strong>
                      {alerts.webhookConfigured ? 'Đã cấu hình' : 'Chưa cấu hình (lưu DB & log)'}
                    </strong>{' '}
                    &middot; Đánh giá gần nhất:{' '}
                    <span className="mono">{formatTimestamp(alerts.evaluatedAt)}</span>
                  </p>
                </div>
                {!isObserver && api.triggerSloEvaluation && (
                  <button
                    type="button"
                    className="btn"
                    disabled={evaluatingSlo}
                    onClick={() => void handleEvaluateSlosNow()}
                  >
                    {evaluatingSlo ? 'Đang đánh giá...' : 'Đánh giá SLO ngay'}
                  </button>
                )}
              </div>

              <div className={styles.sloGrid}>
                {alerts.slos.map((slo) => (
                  <article key={slo.key} className={styles.sloCard}>
                    <div className={styles.sloCardHeader}>
                      <strong style={{ fontSize: '0.9rem' }}>{slo.name}</strong>
                      <span
                        className={`${styles.statusBadge} ${
                          slo.status === 'BREACHING' ? styles.statusExceeded : styles.statusOk
                        }`}
                      >
                        {slo.status}
                      </span>
                    </div>
                    <span className={styles.kpiSub}>{slo.objective}</span>
                    <span className="mono" style={{ fontSize: '0.88rem', fontWeight: 700 }}>
                      Đo được: {slo.measured ?? '—'} {slo.unit} (ngưỡng {slo.operator}{' '}
                      {slo.threshold} {slo.unit})
                    </span>
                    <span className={styles.kpiSub}>{slo.summary}</span>
                  </article>
                ))}
              </div>

              <h3 style={{ margin: '0.25rem 0 0.5rem', fontSize: '0.95rem' }}>
                Lịch sử kích hoạt &amp; hồi phục Alert ({alerts.history.length})
              </h3>
              {alerts.history.length === 0 ? (
                <p className="field-hint" style={{ margin: 0 }}>
                  Chưa ghi nhận chuyển trạng thái cảnh báo nào.
                </p>
              ) : (
                <ol className={styles.eventList} aria-label="Lịch sử kích hoạt cảnh báo SLO">
                  {alerts.history.map((evt) => (
                    <li key={evt.id} className={styles.eventRow}>
                      <span className="mono">{formatTimestamp(evt.triggeredAt)}</span>
                      <span>
                        <span
                          className={`${styles.statusBadge} ${
                            evt.state === 'FIRING' ? styles.statusExceeded : styles.statusOk
                          }`}
                        >
                          {evt.state}
                        </span>
                      </span>
                      <span className={`mono ${styles.eventMetric}`}>
                        <code>{evt.sloKey}</code>
                        <span className="field-hint">
                          ({evt.measuredValue}/{evt.thresholdValue})
                        </span>
                      </span>
                      <span>
                        {evt.summary}{' '}
                        <span className="field-hint">
                          &middot; Webhook: {evt.webhookDelivered ? 'Đã gửi' : '—'}
                        </span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}

          {api.getObservabilityLogs && (
            <section
              className={`card ${styles.sectionBlock}`}
              aria-labelledby="log-explorer-heading"
              data-testid="log-explorer-panel"
            >
              <div className={styles.sectionHeader}>
                <div>
                  <h2
                    id="log-explorer-heading"
                    className="m-0 flex items-center gap-2 text-base font-bold text-ink-primary"
                  >
                    <Terminal className="h-4 w-4 text-brand-600" aria-hidden="true" />
                    Tra cứu Structured Logs (Log Explorer)
                  </h2>
                  <p className="field-hint mb-0 mt-1">
                    Lọc theo <code>submissionId</code> hoặc <code>traceId</code> trên đủ 3 service (
                    <code>gateway</code>, <code>judge-worker</code>, <code>checker</code>) · Chỉ
                    hiển thị metadata đã lọc secret/PII.
                  </p>
                </div>
              </div>

              <form className={styles.filterForm} onSubmit={handleLogSearchSubmit}>
                <div className={styles.filterField}>
                  <label htmlFor="obs-log-submission-id">Submission ID</label>
                  <input
                    id="obs-log-submission-id"
                    type="text"
                    placeholder="Ví dụ: sub_demo_ac_01"
                    value={logSubmissionFilter}
                    onChange={(e) => setLogSubmissionFilter(e.target.value)}
                  />
                </div>
                <div className={styles.filterField}>
                  <label htmlFor="obs-log-trace-id">Trace ID</label>
                  <input
                    id="obs-log-trace-id"
                    type="text"
                    placeholder="Ví dụ: trc_sub_demo_ac_01"
                    value={logTraceFilter}
                    onChange={(e) => setLogTraceFilter(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn btn-primary" disabled={logsLoading}>
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  {logsLoading ? 'Đang tìm...' : 'Tra cứu Log'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={logsLoading}
                  onClick={handleClearLogFilters}
                >
                  Xoá bộ lọc
                </button>
              </form>

              <h3 style={{ margin: '0.25rem 0 0.5rem', fontSize: '0.95rem' }}>
                Kết quả Structured Logs ({logs.length})
              </h3>
              {logs.length === 0 ? (
                <p className="field-hint" style={{ margin: 0 }}>
                  Không có dòng log nào khớp bộ lọc hiện tại.
                </p>
              ) : (
                <ol className={styles.eventList} aria-label="Danh sách structured logs">
                  {logs.map((entry) => (
                    <li key={entry.id} className={styles.logRow}>
                      <span className="mono">{formatTimestamp(entry.ts)}</span>
                      <span>
                        <span
                          className={`${styles.statusBadge} ${
                            entry.level === 'error'
                              ? styles.statusExceeded
                              : entry.level === 'warn'
                                ? styles.statusWarning
                                : styles.statusOk
                          }`}
                        >
                          {entry.level}
                        </span>
                      </span>
                      <span>
                        <span
                          className={`${styles.serviceBadge} ${serviceBadgeClass(entry.service)}`}
                        >
                          {entry.service}
                        </span>
                      </span>
                      <code className="mono">{entry.event}</code>
                      <span className="mono">
                        {entry.submissionId ? (
                          <button
                            type="button"
                            className={`${styles.linkBtn} mono`}
                            data-testid="log-submission-trace-btn"
                            onClick={() => void fetchTrace(entry.submissionId!)}
                            title="Mở Trace Waterfall của bài nộp này"
                          >
                            {entry.submissionId}
                          </button>
                        ) : (
                          '—'
                        )}
                      </span>
                      <span className="mono">{formatMs(entry.durationMs)}</span>
                      <span className={`${styles.metadataCell} mono`}>
                        {summarizeMetadata(entry.metadata)}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}

          {api.getSubmissionTrace && (
            <section
              className={`card ${styles.sectionBlock}`}
              aria-labelledby="trace-waterfall-heading"
              data-testid="trace-waterfall-panel"
            >
              <div className={styles.sectionHeader}>
                <div>
                  <h2
                    id="trace-waterfall-heading"
                    className="m-0 flex items-center gap-2 text-base font-bold text-ink-primary"
                  >
                    <GitBranch className="h-4 w-4 text-brand-600" aria-hidden="true" />
                    Distributed Trace Waterfall (7 chặng xuyên hàng đợi)
                  </h2>
                  <p className="field-hint mb-0 mt-1">
                    Theo dõi thời gian từng bước từ <code>http.submit</code> &rarr;{' '}
                    <code>queue.wait_judge</code> &rarr; <code>judge.sandbox</code> &rarr;{' '}
                    <code>queue.wait_check</code> &rarr; <code>checker.hard_rules</code> &rarr;{' '}
                    <code>checker.llm_call</code> &rarr; <code>store.verdict</code>.
                  </p>
                </div>
                {trace && trace.spans.length > 0 && (
                  <Badge variant={traceErrorSpans > 0 ? 'fail' : 'pass'} className="mono">
                    {traceErrorSpans > 0
                      ? `${traceErrorSpans} SPAN ERROR`
                      : `${trace.spans.length}/7 SPANS OK`}
                  </Badge>
                )}
              </div>

              <form className={styles.filterForm} onSubmit={handleTraceSubmit}>
                <div className={styles.filterField}>
                  <label htmlFor="obs-trace-submission-id">Submission ID cần xem Trace</label>
                  <input
                    id="obs-trace-submission-id"
                    type="text"
                    placeholder="Nhập submissionId hoặc bấm từ Log Explorer"
                    value={traceSubmissionInput}
                    onChange={(e) => setTraceSubmissionInput(e.target.value)}
                  />
                </div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={traceLoading || !traceSubmissionInput.trim()}
                >
                  {traceLoading ? 'Đang tải trace...' : 'Xem Trace Waterfall'}
                </button>
              </form>

              {trace ? (
                trace.spans.length === 0 ? (
                  <p className="field-hint">
                    Chưa tìm thấy span trace nào cho <code>{trace.submissionId}</code>.
                  </p>
                ) : (
                  <>
                    <div className={styles.waterfallSummary}>
                      <span className="inline-flex items-center gap-1.5">
                        Submission:{' '}
                        <strong className="mono text-ink-primary">{trace.submissionId}</strong>
                        <CopyButton
                          value={trace.submissionId}
                          ariaLabel={`Sao chép submissionId ${trace.submissionId}`}
                          toastMessage={`Đã sao chép ${trace.submissionId}`}
                        />
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        Trace ID:{' '}
                        <strong className="mono text-ink-primary">{trace.traceId ?? '—'}</strong>
                        {trace.traceId && (
                          <CopyButton
                            value={trace.traceId}
                            ariaLabel={`Sao chép traceId ${trace.traceId}`}
                            toastMessage={`Đã sao chép ${trace.traceId}`}
                          />
                        )}
                      </span>
                      <span>
                        Tổng thời lượng:{' '}
                        <strong className="mono text-ink-primary">
                          {formatMs(trace.totalDurationMs)}
                        </strong>
                      </span>
                      <span>
                        Số chặng:{' '}
                        <strong className="mono text-ink-primary">{trace.spans.length}</strong>
                      </span>
                    </div>

                    <div className={styles.waterfallList}>
                      {trace.spans.map((span) => {
                        const startMs = Date.parse(span.startedAt);
                        const offsetPct =
                          Number.isFinite(startMs) && traceTotalSpanMs > 0
                            ? Math.min(
                                98,
                                Math.max(0, ((startMs - traceMinStartMs) / traceTotalSpanMs) * 100),
                              )
                            : 0;
                        const widthPct = Math.min(
                          100 - offsetPct,
                          Math.max(2, (span.durationMs / traceTotalSpanMs) * 100),
                        );
                        const extraDetail = formatSpanExtraDetails(span);

                        return (
                          <div key={span.id} className={styles.waterfallRow}>
                            <div className={styles.waterfallMeta}>
                              <code style={{ fontWeight: 700 }}>{span.spanName}</code>
                              <div>
                                <span
                                  className={`${styles.serviceBadge} ${serviceBadgeClass(span.service)}`}
                                >
                                  {span.service}
                                </span>{' '}
                                <span
                                  className={`${styles.statusBadge} ${
                                    span.status === 'ERROR'
                                      ? styles.statusExceeded
                                      : span.status === 'SKIPPED'
                                        ? styles.statusWarning
                                        : styles.statusOk
                                  }`}
                                >
                                  {span.status}
                                </span>
                              </div>
                            </div>

                            <div className={styles.waterfallTrack} aria-hidden="true">
                              <div
                                className={`${styles.waterfallBar} ${spanBarClass(span)}`}
                                style={{
                                  left: `${offsetPct.toFixed(2)}%`,
                                  width: `${widthPct.toFixed(2)}%`,
                                }}
                                title={`${span.spanName}: ${span.durationMs} ms`}
                              />
                            </div>

                            <span className="mono" style={{ fontWeight: 700, textAlign: 'right' }}>
                              {formatMs(span.durationMs)}
                            </span>

                            {extraDetail && (
                              <div className={`${styles.waterfallSpanDetail} mono`}>
                                {extraDetail}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )
              ) : (
                <p className="field-hint">
                  Nhập <code>submissionId</code> (hoặc bấm vào một dòng trong Log Explorer) để mở
                  biểu đồ Trace Waterfall chi tiết.
                </p>
              )}
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}
