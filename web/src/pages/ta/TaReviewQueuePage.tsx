import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { CodeViewer } from '../../components/CodeViewer';
import { ProblemBanner } from '../../components/ProblemBanner';
import { EmptyPanel, ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { TaConstraintsModal } from '../../components/TaConstraintsModal';
import { ConstraintVerdictBadge, JudgeVerdictBadge } from '../../components/VerdictBadge';
import { Link } from '../../router/router';
import { useRouter } from '../../router/router-core';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import type { GradeAppealItem, GradeAppealStatus } from '../../types/submission';
import type {
  ConstraintVerdictDetail,
  FindingReviewStatus,
  LabSubmissionLookupItem,
  ReviewEvidenceLine,
  ReviewQueueBucket,
  ReviewQueueItem,
  ReviewScope,
  TaDecision,
  TaSubmissionReviewView,
  UnsureReason,
} from '../../types/review';
import { formatDateTimeVi } from '../../utils/utf8';
import styles from './TaReviewQueuePage.module.css';

interface TaReviewQueuePageProps {
  labId: string;
}

interface FindingDraftState {
  decision: TaDecision | '';
  deduction: string;
  evidenceLinesText: string;
  reason: string;
}

const BUCKET_OPTIONS: Array<{ value: ReviewQueueBucket | 'ALL'; label: string }> = [
  { value: 'ALL', label: 'Tất cả nhóm ưu tiên' },
  { value: 'HARD_RULE_VIOLATION', label: 'Vi phạm quy tắc cứng' },
  { value: 'LLM_VIOLATION', label: 'LLM đề xuất vi phạm' },
  { value: 'UNSURE', label: 'Không chắc chắn (Unsure)' },
  { value: 'PASS_SAMPLE_10PCT', label: 'Mẫu đối chứng 10% Pass' },
];

const UNSURE_LABELS: Record<UnsureReason, string> = {
  MODEL_UNSURE: 'MODEL_UNSURE — Mô hình tự đánh dấu không chắc chắn, cần TA xem code (FAQ-09)',
  SCHEMA_INVALID: 'SCHEMA_INVALID — Đầu ra mô hình sai schema JSON (FAQ-09)',
  EVIDENCE_MISMATCH: 'EVIDENCE_MISMATCH — Dòng bằng chứng mô hình nêu không khớp code gốc (FAQ-09)',
  TIMEOUT: 'TIMEOUT — Hết thời gian chờ phản hồi mô hình (FAQ-09)',
  COST_CAP_EXCEEDED: 'COST_CAP_EXCEEDED — Lab đã vượt hạn mức chi phí / số lần gọi (FAQ-09)',
  MODEL_OFF: 'MODEL_OFF — Đang chạy ở chế độ tắt mô hình (MODEL_OFF=1)',
  PROVIDER_ERROR: 'PROVIDER_ERROR — Lỗi kết nối / nhà cung cấp mô hình (FAQ-09)',
  PARSE_FAILURE: 'PARSE_FAILURE — Không thể phân tích cấu trúc đầu ra mô hình',
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED — Đạt giới hạn quota miễn phí (FAQ-09)',
  LOW_CONFIDENCE: 'LOW_CONFIDENCE — Mô hình không đủ độ tin cậy, cần TA tự xem code',
};

const REVIEW_STATUS_LABELS: Record<FindingReviewStatus, string> = {
  NOT_QUEUED: 'Ngoài hàng chờ 10% (có thể đổi nếu cần)',
  PENDING_REVIEW: 'Chờ TA quyết định (PENDING_REVIEW)',
  APPROVED_VIOLATION: 'TA xác nhận vi phạm (APPROVED_VIOLATION)',
  DISMISSED_PASS: 'TA bác / xác nhận đạt (DISMISSED_PASS)',
  OVERRIDDEN: 'TA đã ghi đè quyết định (OVERRIDDEN)',
};

function buildInitialDraft(cv: ConstraintVerdictDetail): FindingDraftState {
  // FAQ-09: Unreviewed 'unsure' findings MUST have NO pre-selected default decision
  const initialDecision: TaDecision | '' =
    cv.taDecision ??
    (cv.verdict === 'unsure' ? '' : cv.verdict === 'violation' ? 'VIOLATION' : 'PASS');
  const initialDeduction =
    cv.taDeduction !== null && cv.taDeduction !== undefined
      ? String(cv.taDeduction)
      : String(cv.taConfiguredDeduction);
  const evLines =
    cv.taEvidence && cv.taEvidence.length > 0
      ? cv.taEvidence.map((e) => e.line)
      : cv.evidence.map((span) => span.lineStart);
  const uniqueLines = Array.from(new Set(evLines)).sort((a, b) => a - b);
  return {
    decision: initialDecision,
    deduction: initialDeduction,
    evidenceLinesText: uniqueLines.join(', '),
    reason: cv.taReason ?? '',
  };
}

function parseEvidenceLinesFromCode(linesText: string, code: string): ReviewEvidenceLine[] {
  const sourceLines = code.replace(/\r\n/g, '\n').split('\n');
  const tokens = linesText
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const seen = new Set<number>();
  const result: ReviewEvidenceLine[] = [];
  for (const token of tokens) {
    const num = Number(token);
    if (!Number.isInteger(num) || num < 1 || num > sourceLines.length || seen.has(num)) {
      continue;
    }
    seen.add(num);
    const rawText = sourceLines[num - 1]?.trim();
    result.push({
      line: num,
      text: rawText && rawText.length > 0 ? rawText : `(line ${num})`,
    });
  }
  return result;
}

export function TaReviewQueuePage({ labId }: TaReviewQueuePageProps) {
  const api = useApiClient();
  const { session, logout, setExpiredMessage } = useAuth();
  const { navigate } = useRouter();

  // FAQ-02: Default to latest counted submissions in live HTTP mode (keep 'all' in mock demo)
  const [scope, setScope] = useState<ReviewScope>(() => (api.mode === 'http' ? 'counted' : 'all'));
  const [bucket, setBucket] = useState<ReviewQueueBucket | 'ALL'>('ALL');
  const [queue, setQueue] = useState<ReviewQueueItem[]>([]);
  const [pendingHardRuleCount, setPendingHardRuleCount] = useState(0);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [allSubmissions, setAllSubmissions] = useState<LabSubmissionLookupItem[]>([]);
  const [lookupInput, setLookupInput] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaSubmissionReviewView | null>(null);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [mobilePanel, setMobilePanel] = useState<'queue' | 'code' | 'verdicts'>('verdicts');

  const [drafts, setDrafts] = useState<Record<string, FindingDraftState>>({});
  const [savingFindingId, setSavingFindingId] = useState<string | null>(null);
  const [reviewActionProblem, setReviewActionProblem] = useState<Rfc9457ProblemDetails | null>(
    null,
  );
  const [reviewActionNotice, setReviewActionNotice] = useState<string | null>(null);

  const [publishing, setPublishing] = useState(false);
  const [publishProblem, setPublishProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
  const [labPublishedAt, setLabPublishedAt] = useState<string | null>(null);
  const [queueLabTitle, setQueueLabTitle] = useState<string | null>(null);
  const pollCountRef = useRef(0);

  const [loadingQueue, setLoadingQueue] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [queueProblem, setQueueProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [detailProblem, setDetailProblem] = useState<Rfc9457ProblemDetails | null>(null);

  const [mainTab, setMainTab] = useState<'queue' | 'appeals'>('queue');
  const [appealStatusFilter, setAppealStatusFilter] = useState<GradeAppealStatus | 'ALL'>('ALL');
  const [appeals, setAppeals] = useState<GradeAppealItem[]>([]);
  const [pendingAppealsCount, setPendingAppealsCount] = useState(0);
  const [loadingAppeals, setLoadingAppeals] = useState(false);
  const [appealsProblem, setAppealsProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [appealNotice, setAppealNotice] = useState<string | null>(null);
  const [appealReasons, setAppealReasons] = useState<Record<string, string>>({});
  const [appealTouched, setAppealTouched] = useState<Record<string, boolean>>({});
  const [resolvingAppealId, setResolvingAppealId] = useState<string | null>(null);
  const appealReasonRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const [constraintsModalOpen, setConstraintsModalOpen] = useState(false);

  const handleAuthError = useCallback(
    (status: number) => {
      if (status === 401) {
        logout();
        setExpiredMessage('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
        navigate('/login', { replace: true });
        return true;
      }
      return false;
    },
    [logout, navigate, setExpiredMessage],
  );

  const loadQueue = useCallback(
    async (silent = false) => {
      if (!session) return;
      if (!silent) {
        setLoadingQueue(true);
        setQueueProblem(null);
      }
      try {
        const [res, subList] = await Promise.all([
          api.listReviewQueue(session.accessToken, labId, { scope, bucket }),
          api.listLabSubmissions(session.accessToken, labId).catch(() => ({
            labId,
            isPublished: false,
            submissions: [] as LabSubmissionLookupItem[],
          })),
        ]);
        setQueue(res.items);
        setPendingHardRuleCount(res.pendingHardRuleCount ?? 0);
        if (res.labTitle) {
          setQueueLabTitle(res.labTitle);
        }
        if (res.publishedAt) {
          setLabPublishedAt(res.publishedAt);
        }
        setAllSubmissions(subList.submissions);
        setSelectedId((prev) => {
          if (prev && res.items.some((item) => item.submissionId === prev)) {
            return prev;
          }
          if (prev && subList.submissions.some((item) => item.id === prev)) {
            return prev;
          }
          return res.items[0]?.submissionId ?? subList.submissions[0]?.id ?? null;
        });
      } catch (err) {
        if (isApiError(err)) {
          if (handleAuthError(err.status)) return;
          if (!silent) {
            setQueueProblem(err.problem);
          }
        }
      } finally {
        if (!silent) {
          setLoadingQueue(false);
        }
      }
    },
    [api, bucket, handleAuthError, labId, scope, session],
  );

  useEffect(() => {
    pollCountRef.current = 0;
    void loadQueue();
  }, [loadQueue]);

  const loadAppeals = useCallback(
    async (silent = false) => {
      if (!session || !api.listLabAppeals) return;
      if (!silent) {
        setLoadingAppeals(true);
        setAppealsProblem(null);
      }
      try {
        const res = await api.listLabAppeals(session.accessToken, labId, appealStatusFilter);
        setAppeals(res.appeals);
        setPendingAppealsCount(res.pendingCount);
      } catch (err) {
        if (isApiError(err)) {
          if (handleAuthError(err.status)) return;
          if (!silent) {
            setAppealsProblem(err.problem);
          }
        }
      } finally {
        if (!silent) {
          setLoadingAppeals(false);
        }
      }
    },
    [api, appealStatusFilter, handleAuthError, labId, session],
  );

  useEffect(() => {
    void loadAppeals();
  }, [loadAppeals]);

  const loadDetail = useCallback(
    async (submissionId: string, silent = false) => {
      if (!session) return;
      if (!silent) {
        setLoadingDetail(true);
        setDetailProblem(null);
        setReviewActionProblem(null);
        setActiveLine(null);
      }
      try {
        const res = await api.getTaSubmissionReview(session.accessToken, submissionId);
        setDetail(res);
        if (res.publishedAt) {
          setLabPublishedAt(res.publishedAt);
        }
        setDrafts((prev) => {
          const nextDrafts: Record<string, FindingDraftState> = {};
          for (const cv of res.constraintVerdicts) {
            const key = cv.findingId ?? cv.constraintId;
            nextDrafts[key] = silent && prev[key] ? prev[key] : buildInitialDraft(cv);
          }
          return nextDrafts;
        });
      } catch (err) {
        if (isApiError(err)) {
          if (handleAuthError(err.status)) return;
          if (!silent) {
            setDetailProblem(err.problem);
          }
        }
      } finally {
        if (!silent) {
          setLoadingDetail(false);
        }
      }
    },
    [api, handleAuthError, session],
  );

  const handleResolveAppeal = async (
    appeal: GradeAppealItem,
    decision: 'ACCEPTED' | 'REJECTED',
  ) => {
    if (!session || !api.resolveGradeAppeal) return;
    setAppealTouched((prev) => ({ ...prev, [appeal.id]: true }));
    setAppealsProblem(null);
    setAppealNotice(null);

    const reason = (appealReasons[appeal.id] ?? '').trim();
    if (reason.length === 0) {
      appealReasonRefs.current[appeal.id]?.focus();
      return;
    }

    setResolvingAppealId(appeal.id);
    try {
      await api.resolveGradeAppeal(session.accessToken, labId, appeal.id, decision, reason);
      setAppealNotice(
        decision === 'ACCEPTED'
          ? `Đã CHẤP NHẬN khiếu nại ${appeal.constraintCode} của ${appeal.studentName ?? appeal.studentId} — khoản trừ đã được gỡ và điểm đã cập nhật.`
          : `Đã BÁC khiếu nại ${appeal.constraintCode} của ${appeal.studentName ?? appeal.studentId} kèm lý do.`,
      );
      setAppealReasons((prev) => ({ ...prev, [appeal.id]: '' }));
      setAppealTouched((prev) => ({ ...prev, [appeal.id]: false }));
      await Promise.all([loadAppeals(true), loadQueue(true)]);
      if (selectedId === appeal.submissionId) {
        await loadDetail(appeal.submissionId, true);
      }
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setAppealsProblem(err.problem);
      }
    } finally {
      setResolvingAppealId(null);
    }
  };

  useEffect(() => {
    pollCountRef.current = 0;
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId);
  }, [loadDetail, selectedId]);

  const hasPendingPipeline =
    allSubmissions.some((s) => s.status === 'QUEUED' || s.status === 'JUDGING') ||
    detail?.checkerStatus === 'PENDING';

  // Bounded live polling while async Judge/Checker pipeline is still processing
  useEffect(() => {
    if (!session || !hasPendingPipeline) {
      return;
    }
    if (pollCountRef.current >= 40) {
      return;
    }
    const intervalMs = api.mode === 'http' ? 1500 : 500;
    const timer = window.setTimeout(() => {
      pollCountRef.current += 1;
      void loadQueue(true);
      if (selectedId) {
        void loadDetail(selectedId, true);
      }
    }, intervalMs);
    return () => window.clearTimeout(timer);
  }, [
    api.mode,
    hasPendingPipeline,
    loadDetail,
    loadQueue,
    selectedId,
    session,
    detail,
    allSubmissions,
  ]);

  const highlightedLines = useMemo(() => {
    if (!detail) return [];
    const lines = new Set<number>();
    detail.constraintVerdicts.forEach((cv) => {
      cv.evidence.forEach((span) => {
        for (let ln = span.lineStart; ln <= span.lineEnd; ln += 1) {
          lines.add(ln);
        }
      });
      cv.taEvidence?.forEach((ev) => lines.add(ev.line));
    });
    return Array.from(lines);
  }, [detail]);

  const handleLookupSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = lookupInput.trim();
    if (!trimmed) return;
    setSelectedId(trimmed);
    setMobilePanel('code');
  };

  const updateDraft = (key: string, patch: Partial<FindingDraftState>) => {
    setDrafts((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] ?? { decision: 'PASS', deduction: '0', evidenceLinesText: '', reason: '' }),
        ...patch,
      },
    }));
  };

  const handleSaveDecision = async (cv: ConstraintVerdictDetail) => {
    if (!session || !detail || !cv.findingId) return;
    const key = cv.findingId;
    const draft = drafts[key] ?? buildInitialDraft(cv);
    setReviewActionProblem(null);
    setReviewActionNotice(null);

    if (draft.decision !== 'PASS' && draft.decision !== 'VIOLATION') {
      setReviewActionProblem({
        type: 'https://leetkob.edu.vn/errors/bad-request',
        title: 'Bad Request',
        status: 400,
        detail:
          'Ràng buộc đang ở trạng thái Unsure chưa có lựa chọn mặc định — vui lòng chọn PASS hoặc VIOLATION (FAQ-09).',
        instance: `/labs/${detail.labId}/submissions/${detail.submissionId}/findings/${key}`,
      });
      return;
    }

    const parsedDeduction = Number(draft.deduction);
    if (
      draft.decision === 'VIOLATION' &&
      Number.isFinite(parsedDeduction) &&
      parsedDeduction !== cv.taConfiguredDeduction &&
      !draft.reason.trim()
    ) {
      setReviewActionProblem({
        type: 'https://leetkob.edu.vn/errors/bad-request',
        title: 'Bad Request',
        status: 400,
        detail:
          'Thay đổi mức trừ khác với mức cấu hình của bài Lab bắt buộc phải có lý do ghi chú (FAQ-11).',
        instance: `/labs/${detail.labId}/submissions/${detail.submissionId}/findings/${key}`,
      });
      return;
    }

    const evidence =
      draft.decision === 'VIOLATION'
        ? parseEvidenceLinesFromCode(draft.evidenceLinesText, detail.code)
        : undefined;

    setSavingFindingId(key);
    try {
      await api.reviewFinding(session.accessToken, detail.labId, detail.submissionId, key, {
        decision: draft.decision,
        deduction:
          draft.decision === 'VIOLATION' && Number.isFinite(parsedDeduction) ? parsedDeduction : 0,
        evidence,
        reason: draft.reason.trim() ? draft.reason.trim() : null,
      });
      setReviewActionNotice(
        `Đã lưu quyết định TA cho ràng buộc ${cv.code} (${draft.decision === 'VIOLATION' ? `VIOLATION -${draft.deduction}đ` : 'PASS 0đ'}).`,
      );
      await Promise.all([loadDetail(detail.submissionId), loadQueue()]);
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setReviewActionProblem(err.problem);
      }
    } finally {
      setSavingFindingId(null);
    }
  };

  const handleBulkApproveHardRule = async () => {
    if (!session || !api.bulkApproveHardRuleViolations) return;
    setBulkApproving(true);
    setReviewActionProblem(null);
    setReviewActionNotice(null);
    try {
      const result = await api.bulkApproveHardRuleViolations(session.accessToken, labId);
      setReviewActionNotice(
        `Đã xác nhận nhóm ${result.approvedCount} vi phạm quy tắc cứng (HARD_RULE). Các cờ LLM và Unsure vẫn yêu cầu TA duyệt từng bài.`,
      );
      await loadQueue();
      if (selectedId) {
        await loadDetail(selectedId);
      }
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setReviewActionProblem(err.problem);
      }
    } finally {
      setBulkApproving(false);
    }
  };

  const handlePublishLab = async () => {
    if (!session) return;
    setPublishing(true);
    setPublishProblem(null);
    setPublishNotice(null);
    try {
      const result = await api.publishLab(session.accessToken, labId);
      setLabPublishedAt(result.publishedAt);
      setPublishNotice(
        `Đã công bố điểm chính thức cho Lab lúc ${formatDateTimeVi(result.publishedAt)}.`,
      );
      if (selectedId) {
        await loadDetail(selectedId);
      }
      await loadQueue();
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setPublishProblem(err.problem);
      }
    } finally {
      setPublishing(false);
    }
  };

  if (queueProblem && (queueProblem.status === 403 || queueProblem.status === 404)) {
    return <ForbiddenPanel status={queueProblem.status} message={queueProblem.detail} />;
  }

  const effectivePublishedAt = detail?.publishedAt ?? labPublishedAt;

  return (
    <div className={`container-wide ${styles.page}`}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
          flexWrap: 'wrap',
          marginBottom: '0.85rem',
        }}
      >
        <div>
          <Link to="/ta/classes">&larr; Quay lại danh sách bài Lab</Link>
          <h1 id="main-content" tabIndex={-1} style={{ margin: '0.2rem 0 0', fontSize: '1.35rem' }}>
            Hàng chờ Soát Ràng buộc (TA) — {queueLabTitle ?? detail?.labTitle ?? labId}
          </h1>
          <div className="field-hint">
            Trạng thái:{' '}
            <strong>
              {effectivePublishedAt
                ? `Đã công bố (${formatDateTimeVi(effectivePublishedAt)})`
                : 'NHÁP — Chưa công bố cho sinh viên (Syllabus Rule / FAQ-08)'}
            </strong>
          </div>
          {hasPendingPipeline && (
            <div className="field-hint" role="status" aria-live="polite">
              Đang tự động cập nhật tiến trình chấm test / phân tích ràng buộc...
            </div>
          )}
        </div>

        <div className={styles.actions}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="review-scope">Phạm vi bài nộp AC</label>
            <select
              id="review-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as ReviewScope)}
            >
              <option value="all">Mọi bài nộp AC (đối chiếu nhiều lần nộp)</option>
              <option value="counted">Chỉ bài tính điểm mới nhất mỗi SV (FAQ-04)</option>
            </select>
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="review-bucket">Nhóm ưu tiên (FAQ-10)</label>
            <select
              id="review-bucket"
              value={bucket}
              onChange={(e) => setBucket(e.target.value as ReviewQueueBucket | 'ALL')}
            >
              {BUCKET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {api.bulkApproveHardRuleViolations && pendingHardRuleCount > 0 && (
            <button
              type="button"
              className="btn"
              disabled={bulkApproving}
              aria-busy={bulkApproving}
              onClick={() => void handleBulkApproveHardRule()}
            >
              {bulkApproving
                ? 'Đang duyệt quy tắc cứng...'
                : `Xác nhận nhóm quy tắc cứng (HARD_RULE: ${pendingHardRuleCount})`}
            </button>
          )}

          {api.updateLabConstraints && (
            <button type="button" className="btn" onClick={() => setConstraintsModalOpen(true)}>
              Sửa ràng buộc (FAQ-07)
            </button>
          )}

          <button
            type="button"
            className="btn btn-primary"
            disabled={publishing}
            aria-busy={publishing}
            onClick={() => void handlePublishLab()}
          >
            {publishing
              ? 'Đang công bố...'
              : effectivePublishedAt
                ? 'Đã công bố điểm'
                : 'Công bố điểm (Publish)'}
          </button>
        </div>
      </div>

      {/* Direct single-submission lookup bar for live demo (FAQ-10) */}
      <form
        onSubmit={handleLookupSubmit}
        className="card"
        style={{
          marginBottom: '0.85rem',
          padding: '0.7rem 0.9rem',
          display: 'flex',
          gap: '0.75rem',
          alignItems: 'end',
          flexWrap: 'wrap',
        }}
        aria-label="Tra cứu từng bài nộp trong Lab"
      >
        <div className="field" style={{ marginBottom: 0, flex: '1 1 220px' }}>
          <label htmlFor="ta-submission-lookup">Tra cứu trực tiếp theo Submission ID (demo)</label>
          <input
            id="ta-submission-lookup"
            name="submissionLookup"
            type="text"
            className="mono"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Nhập mã bài nộp (ví dụ: sub_...)"
            value={lookupInput}
            onChange={(e) => setLookupInput(e.target.value)}
          />
        </div>
        <button type="submit" className="btn">
          Mở bài nộp
        </button>

        {allSubmissions.length > 0 && (
          <div className="field" style={{ marginBottom: 0, flex: '1 1 260px' }}>
            <label htmlFor="ta-all-submissions-select">
              Hoặc chọn mọi bài nộp trong Lab ({allSubmissions.length})
            </label>
            <select
              id="ta-all-submissions-select"
              value={selectedId ?? ''}
              onChange={(e) => {
                if (e.target.value) {
                  setSelectedId(e.target.value);
                  setMobilePanel('code');
                }
              }}
            >
              <option value="">-- Chọn bài nộp bất kỳ (AC / WA / TLE / CE...) --</option>
              {allSubmissions.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.id} — {sub.studentName} ({sub.overallVerdict ?? sub.status}
                  {sub.isCountedForGrade ? ', ★ Tính điểm' : ''})
                </option>
              ))}
            </select>
          </div>
        )}
      </form>

      {publishProblem && <ProblemBanner problem={publishProblem} />}
      {publishNotice && (
        <div className="notice-box" role="status" style={{ marginBottom: '0.85rem' }}>
          {publishNotice}
        </div>
      )}

      {api.listLabAppeals && (
        <div
          className="tablist"
          role="tablist"
          aria-label="Chế độ xem hàng chờ và khiếu nại"
          style={{ marginBottom: '0.85rem' }}
        >
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={mainTab === 'queue'}
            onClick={() => setMainTab('queue')}
          >
            Hàng chờ soát ràng buộc ({queue.length})
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={mainTab === 'appeals'}
            onClick={() => setMainTab('appeals')}
          >
            Khiếu nại của sinh viên ({pendingAppealsCount} chờ)
          </button>
        </div>
      )}

      {mainTab === 'appeals' && api.listLabAppeals ? (
        <section className="card" aria-label="Danh sách khiếu nại điểm của sinh viên">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
              flexWrap: 'wrap',
              marginBottom: '0.85rem',
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>
                Khiếu nại khoản trừ của sinh viên (FAQ-13, FAQ-14)
              </h2>
              <p className="field-hint" style={{ margin: '0.2rem 0 0' }}>
                Cả chấp nhận (gỡ khoản trừ, cập nhật điểm ngay) lẫn bác khiếu nại đều bắt buộc ghi
                lý do. Sinh viên không thể mở lại khiếu nại đã bị bác.
              </p>
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="appeal-status-filter">Trạng thái khiếu nại</label>
              <select
                id="appeal-status-filter"
                value={appealStatusFilter}
                onChange={(e) => setAppealStatusFilter(e.target.value as GradeAppealStatus | 'ALL')}
              >
                <option value="ALL">Tất cả ({appeals.length})</option>
                <option value="PENDING">Đang chờ xử lý ({pendingAppealsCount})</option>
                <option value="ACCEPTED">Đã chấp nhận</option>
                <option value="REJECTED">Đã bác</option>
              </select>
            </div>
          </div>

          {appealsProblem && (
            <ProblemBanner problem={appealsProblem} onRetry={() => void loadAppeals()} />
          )}
          {appealNotice && (
            <div className="notice-box" role="status" style={{ marginBottom: '0.85rem' }}>
              {appealNotice}
            </div>
          )}

          {loadingAppeals ? (
            <LoadingPanel message="Đang tải danh sách khiếu nại..." />
          ) : appeals.length === 0 ? (
            <EmptyPanel
              title="Chưa có khiếu nại nào"
              description="Khi sinh viên gửi khiếu nại cho khoản trừ trong vòng 7 ngày sau công bố điểm, yêu cầu sẽ hiển thị tại đây."
            />
          ) : (
            <div style={{ display: 'grid', gap: '0.85rem' }}>
              {appeals.map((appeal) => {
                const draftReason = appealReasons[appeal.id] ?? '';
                const isInvalid = Boolean(
                  appealTouched[appeal.id] && draftReason.trim().length === 0,
                );
                const hintId = `ta-appeal-hint-${appeal.id}`;
                const errId = `ta-appeal-err-${appeal.id}`;
                const isResolving = resolvingAppealId === appeal.id;

                return (
                  <article
                    key={appeal.id}
                    style={{
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '0.85rem 1rem',
                      display: 'grid',
                      gap: '0.5rem',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.6rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <strong>{appeal.studentName ?? appeal.studentId}</strong> •{' '}
                        <span className="mono">{appeal.constraintCode}</span> (
                        <strong className="mono">-{appeal.deduction} điểm</strong>)
                        <div className="field-hint mono">
                          Bài nộp: {appeal.submissionId} • Gửi lúc:{' '}
                          {formatDateTimeVi(appeal.createdAt)}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <span
                          className="mono"
                          style={{
                            padding: '0.2rem 0.55rem',
                            borderRadius: 'var(--radius-sm)',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            border: '1px solid var(--border-subtle)',
                            background:
                              appeal.status === 'PENDING'
                                ? 'var(--status-warn-bg)'
                                : appeal.status === 'ACCEPTED'
                                  ? 'var(--status-pass-bg)'
                                  : 'var(--status-fail-bg)',
                            color:
                              appeal.status === 'PENDING'
                                ? 'var(--status-warn-text)'
                                : appeal.status === 'ACCEPTED'
                                  ? 'var(--status-pass-text)'
                                  : 'var(--status-fail-text)',
                          }}
                        >
                          {appeal.status === 'PENDING'
                            ? 'ĐANG CHỜ'
                            : appeal.status === 'ACCEPTED'
                              ? 'ĐÃ CHẤP NHẬN'
                              : 'ĐÃ BÁC'}
                        </span>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setSelectedId(appeal.submissionId);
                            setMainTab('queue');
                            setMobilePanel('code');
                          }}
                        >
                          Xem bài &amp; mã nguồn
                        </button>
                      </div>
                    </div>

                    <div style={{ fontSize: '0.88rem' }}>
                      <strong>Ràng buộc:</strong> {appeal.constraintText}
                    </div>
                    {appeal.evidence.length > 0 && (
                      <div className="mono" style={{ fontSize: '0.82rem' }}>
                        Bằng chứng đã trừ:{' '}
                        {appeal.evidence.map((ev) => `Dòng ${ev.line}: ${ev.text}`).join(' | ')}
                      </div>
                    )}
                    <div
                      style={{
                        padding: '0.55rem 0.7rem',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-subtle)',
                        fontSize: '0.88rem',
                      }}
                    >
                      <strong>Giải trình của sinh viên:</strong> {appeal.studentReason}
                    </div>

                    {appeal.status === 'PENDING' && api.resolveGradeAppeal ? (
                      <div style={{ display: 'grid', gap: '0.5rem' }}>
                        <div className="field" style={{ marginBottom: 0 }}>
                          <label htmlFor={`ta-appeal-reason-${appeal.id}`}>
                            Lý do phản hồi của TA (bắt buộc cho cả Chấp nhận và Bác — FAQ-13,
                            FAQ-14)
                          </label>
                          <span id={hintId} className="field-hint">
                            Giải thích rõ vì sao chấp nhận gỡ khoản trừ hoặc vì sao giữ nguyên khoản
                            trừ để sinh viên nắm rõ.
                          </span>
                          <textarea
                            ref={(el) => {
                              appealReasonRefs.current[appeal.id] = el;
                            }}
                            id={`ta-appeal-reason-${appeal.id}`}
                            rows={2}
                            required
                            aria-invalid={isInvalid ? 'true' : 'false'}
                            aria-describedby={isInvalid ? `${hintId} ${errId}` : hintId}
                            value={draftReason}
                            onChange={(e) =>
                              setAppealReasons((prev) => ({
                                ...prev,
                                [appeal.id]: e.target.value,
                              }))
                            }
                            onBlur={() =>
                              setAppealTouched((prev) => ({ ...prev, [appeal.id]: true }))
                            }
                            placeholder="Nhập lý do phản hồi cho sinh viên..."
                          />
                          {isInvalid && (
                            <span id={errId} className="field-error">
                              TA bắt buộc nhập lý do trước khi chấp nhận hoặc bác khiếu nại.
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={isResolving}
                            aria-busy={isResolving}
                            onClick={() => void handleResolveAppeal(appeal, 'ACCEPTED')}
                          >
                            {isResolving ? 'Đang xử lý...' : 'Chấp nhận khiếu nại (Gỡ khoản trừ)'}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={isResolving}
                            aria-busy={isResolving}
                            onClick={() => void handleResolveAppeal(appeal, 'REJECTED')}
                          >
                            {isResolving ? 'Đang xử lý...' : 'Bác khiếu nại'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: '0.88rem', display: 'grid', gap: '0.25rem' }}>
                        <div>
                          <strong>Phản hồi TA:</strong> {appeal.taDecisionReason}
                        </div>
                        <div className="field-hint">
                          Đã chốt lúc:{' '}
                          {appeal.resolvedAt ? formatDateTimeVi(appeal.resolvedAt) : '—'} • Sinh
                          viên không thể mở lại (<code>FAQ-14</code>); TA vẫn có thể chỉnh tay từng
                          bài trong hàng chờ nếu cần (<code>FAQ-12</code>).
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <>
          {queueProblem && (
            <ProblemBanner problem={queueProblem} onRetry={() => void loadQueue()} />
          )}

          {loadingQueue ? (
            <LoadingPanel message="Đang tải hàng chờ soát ràng buộc..." />
          ) : queue.length === 0 && !selectedId ? (
            <EmptyPanel
              title={
                bucket === 'ALL'
                  ? 'Chưa có bài nộp AC nào trong hàng chờ'
                  : 'Không có bài nộp nào khớp bộ lọc hiện tại'
              }
              description={
                bucket === 'ALL'
                  ? 'Các bài nộp đạt AC của sinh viên sẽ tự động xuất hiện tại đây sau khi Checker hoàn tất, hoặc bạn có thể tra cứu trực tiếp bằng Submission ID ở trên.'
                  : 'Thử chuyển nhóm ưu tiên về "Tất cả nhóm ưu tiên" hoặc chuyển phạm vi sang "Mọi bài nộp AC".'
              }
              action={
                bucket !== 'ALL' ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setBucket('ALL')}
                  >
                    Xóa bộ lọc
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div
                className={`tablist ${styles.mobileTabs}`}
                role="tablist"
                aria-label="Chuyển vùng xem trên màn hình nhỏ"
              >
                <button
                  type="button"
                  role="tab"
                  className="tab-btn"
                  aria-selected={mobilePanel === 'queue'}
                  onClick={() => setMobilePanel('queue')}
                >
                  Hàng chờ ({queue.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  className="tab-btn"
                  aria-selected={mobilePanel === 'code'}
                  onClick={() => setMobilePanel('code')}
                >
                  Mã nguồn C++
                </button>
                <button
                  type="button"
                  role="tab"
                  className="tab-btn"
                  aria-selected={mobilePanel === 'verdicts'}
                  onClick={() => setMobilePanel('verdicts')}
                >
                  Verdict &amp; Bằng chứng
                </button>
              </div>

              <div className={styles.workbench}>
                {/* Left Column: Queue list */}
                <aside
                  className={`card ${mobilePanel !== 'queue' ? styles.hiddenMobile : ''}`}
                  aria-label="Danh sách bài chờ soát"
                >
                  <h2 style={{ marginTop: 0, fontSize: '1rem' }}>Danh sách bài ({queue.length})</h2>
                  {queue.length === 0 ? (
                    <p className="field-hint">
                      Hàng chờ hiện không có mục khớp bộ lọc — đang mở bài tra cứu trực tiếp.
                    </p>
                  ) : (
                    <ul className={styles.queueList}>
                      {queue.map((item) => {
                        const isSelected = item.submissionId === selectedId;
                        return (
                          <li key={item.submissionId}>
                            <button
                              type="button"
                              className={`${styles.queueBtn} ${isSelected ? styles.queueBtnActive : ''}`}
                              aria-current={isSelected ? 'true' : undefined}
                              onClick={() => {
                                setSelectedId(item.submissionId);
                                setMobilePanel('verdicts');
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: '0.4rem',
                                }}
                              >
                                <strong style={{ fontSize: '0.9rem' }}>{item.studentName}</strong>
                                <JudgeVerdictBadge verdict={item.overallVerdict} />
                              </div>
                              <div className="field-hint mono">
                                {item.submissionId}{' '}
                                {item.isCountedForGrade ? '• ★ Tính điểm' : '• Lần nộp khác'}
                              </div>
                              <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                                {item.checkerStatus === 'PENDING'
                                  ? 'Đang phân tích ràng buộc...'
                                  : item.summaryLabel}
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </aside>

                {/* Center Column: Original C++ Code Viewer */}
                <section
                  className={mobilePanel !== 'code' ? styles.hiddenMobile : ''}
                  aria-label="Mã nguồn C++ gốc có số dòng"
                >
                  {loadingDetail ? (
                    <LoadingPanel message="Đang tải mã nguồn bài nộp..." />
                  ) : detailProblem ? (
                    <ProblemBanner
                      problem={detailProblem}
                      onRetry={selectedId ? () => void loadDetail(selectedId) : undefined}
                    />
                  ) : detail ? (
                    <div className="card">
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '0.5rem',
                          flexWrap: 'wrap',
                          marginBottom: '0.65rem',
                        }}
                      >
                        <h2 style={{ margin: 0, fontSize: '1rem' }}>
                          Mã nguồn C++ gốc — <span className="mono">{detail.submissionId}</span>
                        </h2>
                        <span className="field-hint mono">
                          {detail.overallVerdict ?? 'QUEUED'} • Test: {detail.passedTests}/
                          {detail.totalTests} AC
                          {detail.maxTimeMs !== null ? ` • ${detail.maxTimeMs}ms` : ''}
                        </span>
                      </div>
                      <CodeViewer
                        code={detail.code}
                        highlightedLines={highlightedLines}
                        activeLine={activeLine}
                        caption={`Mã nguồn C++ của ${detail.studentName} (${detail.submissionId})`}
                      />
                    </div>
                  ) : null}
                </section>

                {/* Right Column: Per-constraint Verdicts, Evidence Lines, TA Deductions & Decision Form */}
                <section
                  className={`card ${mobilePanel !== 'verdicts' ? styles.hiddenMobile : ''}`}
                  aria-label="Chi tiết đánh giá theo từng ràng buộc"
                >
                  <h2 style={{ marginTop: 0, fontSize: '1rem' }}>Verdict theo từng ràng buộc</h2>
                  {reviewActionProblem && <ProblemBanner problem={reviewActionProblem} />}
                  {reviewActionNotice && (
                    <div className="notice-box" role="status" style={{ marginBottom: '0.65rem' }}>
                      {reviewActionNotice}
                    </div>
                  )}

                  {loadingDetail ? (
                    <LoadingPanel message="Đang tải kết quả soát ràng buộc..." />
                  ) : !detail ? null : detail.checkerStatus === 'NOT_APPLICABLE' ? (
                    <div className="notice-box" role="status">
                      Bài nộp không đạt <code>AC</code> (
                      <code>{detail.overallVerdict ?? 'N/A'}</code>), nên không chạy soát ràng buộc
                      theo <code>FAQ-04</code> (mặc định 0 điểm).
                    </div>
                  ) : detail.checkerStatus === 'PENDING' ? (
                    <div className="notice-box" role="status">
                      Checker đang phân tích ràng buộc cho bài nộp này. Kết quả sẽ hiển thị sau giây
                      lát.
                    </div>
                  ) : (
                    <div className={styles.verdictList} style={{ display: 'grid', gap: '0.85rem' }}>
                      <div className="notice-box">
                        <strong>Nguyên tắc Syllabus Rule:</strong> Mọi kết luận vi phạm từ quy tắc
                        cứng hay LLM đều là đề xuất cho Trợ giảng xem xét — chưa tự động trừ điểm
                        sinh viên và không có nút duyệt hàng loạt cho cờ LLM.
                      </div>

                      {detail.constraintVerdicts.map((cv) => {
                        const draftKey = cv.findingId ?? cv.constraintId;
                        const draft = drafts[draftKey] ?? buildInitialDraft(cv);
                        const isSaving = savingFindingId === draftKey;

                        return (
                          <article
                            key={draftKey}
                            className={styles.finding}
                            style={{
                              border: '1px solid var(--border-subtle)',
                              borderRadius: 'var(--radius-sm)',
                              padding: '0.8rem',
                              display: 'grid',
                              gap: '0.45rem',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '0.4rem',
                                flexWrap: 'wrap',
                              }}
                            >
                              <strong className="mono">
                                {cv.code}{' '}
                                <span className="field-hint">
                                  ({cv.source === 'HARD_RULE' ? 'Quy tắc cứng' : 'LLM hỗ trợ TA'})
                                </span>
                              </strong>
                              <ConstraintVerdictBadge verdict={cv.verdict} />
                            </div>

                            {cv.reviewStatus && (
                              <div className="field-hint mono" style={{ fontSize: '0.8rem' }}>
                                Trạng thái duyệt:{' '}
                                <strong>{REVIEW_STATUS_LABELS[cv.reviewStatus]}</strong>
                              </div>
                            )}

                            <p
                              style={{
                                margin: 0,
                                fontSize: '0.88rem',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              {cv.description}
                            </p>

                            <div
                              className="mono"
                              style={{
                                fontSize: '0.85rem',
                                padding: '0.45rem 0.6rem',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--bg-subtle)',
                              }}
                            >
                              <div>
                                Mức trừ TA cấu hình:{' '}
                                <strong>-{cv.taConfiguredDeduction} điểm</strong>
                              </div>
                              <div>
                                Khoản trừ đề xuất:{' '}
                                <strong>
                                  {cv.verdict === 'unsure'
                                    ? '0 điểm (Unsure — TA tự quyết định)'
                                    : `-${cv.proposedDeduction} điểm`}
                                </strong>
                              </div>
                              {cv.taDecision && (
                                <div>
                                  Mức trừ TA đã đặt:{' '}
                                  <strong>
                                    {cv.taDecision === 'VIOLATION'
                                      ? `-${cv.taDeduction ?? cv.taConfiguredDeduction} điểm (VIOLATION)`
                                      : '0 điểm (PASS)'}
                                  </strong>
                                </div>
                              )}
                            </div>

                            {cv.verdict === 'unsure' && cv.unsureReason && (
                              <div
                                style={{
                                  fontSize: '0.83rem',
                                  padding: '0.45rem 0.6rem',
                                  borderRadius: 'var(--radius-sm)',
                                  background: 'var(--status-warn-bg)',
                                  color: 'var(--status-warn-text)',
                                  border: '1px solid var(--status-warn-border)',
                                }}
                              >
                                <strong>Lý do Unsure (FAQ-09):</strong>{' '}
                                {UNSURE_LABELS[cv.unsureReason]}
                              </div>
                            )}

                            <p style={{ margin: 0, fontSize: '0.88rem' }}>{cv.rationale}</p>

                            {cv.evidence.length > 0 && (
                              <div>
                                <div
                                  style={{
                                    fontSize: '0.82rem',
                                    fontWeight: 700,
                                    marginBottom: '0.3rem',
                                  }}
                                >
                                  Dòng bằng chứng (bấm để nhảy tới dòng code):
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                                  {cv.evidence.map((ev, idx) => {
                                    const label =
                                      ev.lineStart === ev.lineEnd
                                        ? `Dòng ${ev.lineStart}`
                                        : `Dòng ${ev.lineStart}–${ev.lineEnd}`;
                                    return (
                                      <button
                                        key={`${cv.constraintId}-ev-${idx}`}
                                        type="button"
                                        className={`${styles.evidenceBtn} mono`}
                                        onClick={() => {
                                          setActiveLine(ev.lineStart);
                                          setMobilePanel('code');
                                        }}
                                      >
                                        <span>{label}:</span>
                                        <span>{ev.snippet}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Per-finding TA review decision form (FAQ-09, FAQ-10, FAQ-12) */}
                            {cv.findingId && (
                              <div
                                className={styles.decisionForm}
                                style={{
                                  marginTop: '0.35rem',
                                  paddingTop: '0.55rem',
                                  borderTop: '1px dashed var(--border-subtle)',
                                  display: 'grid',
                                  gap: '0.45rem',
                                }}
                              >
                                <div className={styles.decisionFields}>
                                  <div className="field" style={{ marginBottom: 0 }}>
                                    <label htmlFor={`ta-decision-${draftKey}`}>
                                      Quyết định của TA
                                    </label>
                                    <select
                                      id={`ta-decision-${draftKey}`}
                                      value={draft.decision}
                                      onChange={(e) =>
                                        updateDraft(draftKey, {
                                          decision: e.target.value as TaDecision | '',
                                        })
                                      }
                                    >
                                      {draft.decision === '' && (
                                        <option value="">
                                          -- Chọn quyết định (bắt buộc với Unsure — FAQ-09) --
                                        </option>
                                      )}
                                      <option value="PASS">PASS — Đạt / Bác đề xuất (0đ)</option>
                                      <option value="VIOLATION">
                                        VIOLATION — Xác nhận vi phạm
                                      </option>
                                    </select>
                                  </div>

                                  <div className="field" style={{ marginBottom: 0 }}>
                                    <label htmlFor={`ta-deduction-${draftKey}`}>
                                      Mức trừ (0–10)
                                    </label>
                                    <input
                                      id={`ta-deduction-${draftKey}`}
                                      type="number"
                                      min={0}
                                      max={10}
                                      step={0.25}
                                      disabled={draft.decision !== 'VIOLATION'}
                                      value={draft.decision === 'VIOLATION' ? draft.deduction : '0'}
                                      onChange={(e) =>
                                        updateDraft(draftKey, { deduction: e.target.value })
                                      }
                                    />
                                  </div>
                                </div>

                                {draft.decision === 'VIOLATION' && (
                                  <div className="field" style={{ marginBottom: 0 }}>
                                    <label htmlFor={`ta-evidence-${draftKey}`}>
                                      Số dòng bằng chứng (bắt buộc theo FAQ-09, cách nhau dấu phẩy)
                                    </label>
                                    <input
                                      id={`ta-evidence-${draftKey}`}
                                      type="text"
                                      className="mono"
                                      placeholder="Ví dụ: 2, 10"
                                      value={draft.evidenceLinesText}
                                      onChange={(e) =>
                                        updateDraft(draftKey, { evidenceLinesText: e.target.value })
                                      }
                                    />
                                  </div>
                                )}

                                <div className="field" style={{ marginBottom: 0 }}>
                                  <label htmlFor={`ta-reason-${draftKey}`}>
                                    Ghi chú / Lý do TA
                                    {effectivePublishedAt
                                      ? ' (bắt buộc sau Publish — FAQ-12)'
                                      : draft.decision === 'VIOLATION' &&
                                          Number(draft.deduction) !== cv.taConfiguredDeduction
                                        ? ' (bắt buộc khi đổi mức trừ — FAQ-11)'
                                        : ''}
                                  </label>
                                  <input
                                    id={`ta-reason-${draftKey}`}
                                    type="text"
                                    placeholder="Ghi lý do ngắn gọn để lưu nhật ký và hiển thị cho SV sau Publish"
                                    value={draft.reason}
                                    onChange={(e) =>
                                      updateDraft(draftKey, { reason: e.target.value })
                                    }
                                  />
                                </div>

                                <button
                                  type="button"
                                  className="btn btn-primary"
                                  disabled={isSaving || draft.decision === ''}
                                  aria-busy={isSaving}
                                  onClick={() => void handleSaveDecision(cv)}
                                >
                                  {isSaving ? 'Đang lưu...' : `Lưu quyết định ${cv.code}`}
                                </button>
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            </>
          )}
        </>
      )}

      {api.updateLabConstraints && (
        <TaConstraintsModal
          labId={labId}
          open={constraintsModalOpen}
          onClose={() => setConstraintsModalOpen(false)}
          onSaved={() => {
            void loadQueue(true);
            if (selectedId) {
              void loadDetail(selectedId, true);
            }
          }}
        />
      )}
    </div>
  );
}
