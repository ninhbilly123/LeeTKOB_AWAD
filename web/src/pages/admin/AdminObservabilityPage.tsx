import { useCallback, useEffect, useState } from 'react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { ProblemBanner } from '../../components/ProblemBanner';
import tableStyles from '../../components/ResponsiveTable.module.css';
import { ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { useRouter } from '../../router/router-core';
import type { AdminObservabilitySnapshot, LabCapStatus } from '../../types/observability';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import styles from './AdminObservabilityPage.module.css';

function formatMs(val: number | null): string {
  if (val === null) return '—';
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

export function AdminObservabilityPage() {
  const api = useApiClient();
  const { session, logout, setExpiredMessage } = useAuth();
  const { navigate } = useRouter();

  const [snapshot, setSnapshot] = useState<AdminObservabilitySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [statusAnnouncement, setStatusAnnouncement] = useState<string | null>(null);
  const [problem, setProblem] = useState<Rfc9457ProblemDetails | null>(null);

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
        if (isManualRefresh) {
          setStatusAnnouncement(
            `Đã cập nhật số liệu lúc ${new Date(data.generatedAt).toLocaleTimeString('vi-VN')}.`,
          );
        }
      } catch (err) {
        if (isApiError(err)) {
          if (err.status === 401) {
            logout();
            setExpiredMessage('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
            navigate('/login', { replace: true });
            return;
          }
          setProblem(err.problem);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, logout, navigate, session, setExpiredMessage],
  );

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

  return (
    <div className="container-page">
      <div className={styles.headerRow}>
        <div>
          <h1 id="main-content" tabIndex={-1} style={{ margin: 0 }}>
            Giám sát hệ thống &amp; Chi phí LLM (Admin)
          </h1>
          <p style={{ margin: '0.25rem 0 0', color: 'var(--text-secondary)' }}>
            Theo dõi đủ 5 chỉ số vận hành <code>I4</code> (độ sâu hàng đợi, thời gian chấm, độ trễ
            mô hình, chi phí token, tỉ lệ TA bác) và hạn mức chi phí <code>E3</code> /{' '}
            <code>I1</code>.
          </p>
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
            className="btn btn-primary"
            disabled={refreshing || loading}
            onClick={() => void fetchMetrics(true)}
          >
            {refreshing ? 'Đang cập nhật...' : 'Làm mới ngay'}
          </button>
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
                style={{ fontWeight: 700 }}
              >
                Ngân sách LLM ước tính toàn hệ thống (từ <code>model_call_logs</code>)
              </label>
              <span className="mono" style={{ fontWeight: 700 }}>
                {formatUsd(snapshot.usage.totalEstimatedCostUsd)} / $
                {snapshot.usage.budget.maxCostUsdTotal.toFixed(2)} (
                {snapshot.usage.budget.totalBudgetUsedPct}%)
              </span>
            </div>
            <progress
              id="llm-total-budget-progress"
              className={`${styles.budgetProgress} ${budgetBarClass}`}
              max={100}
              value={budgetPct}
            />
            <p className="field-hint" style={{ margin: '0.45rem 0 0' }}>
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

          <section className={styles.kpiGrid} aria-label="5 chỉ số vận hành cốt lõi I4">
            <article className={styles.kpiCard}>
              <span className={styles.kpiLabel}>1. Độ sâu hàng đợi</span>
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
              <span className={styles.kpiLabel}>2. Thời gian chấm (p50 / p95)</span>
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
              <span className={styles.kpiLabel}>3. Độ trễ mô hình LLM (p50 / p95)</span>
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
              <span className={styles.kpiLabel}>4. Chi phí token (Ước tính)</span>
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
              <span className={styles.kpiLabel}>5. Tỉ lệ TA bác đề xuất LLM</span>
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
              <span className="mono">{new Date(snapshot.generatedAt).toLocaleString('vi-VN')}</span>{' '}
              &middot; Kho lưu trữ: <code className="mono">{snapshot.persistenceMode}</code>{' '}
              &middot; Prometheus metrics: <code className="mono">GET /api/admin/metrics</code>
            </p>
          </section>
        </>
      ) : null}
    </div>
  );
}
