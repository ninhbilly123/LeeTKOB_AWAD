import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  CheckCircle2,
  Code2,
  Scale,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { CodeViewer } from '../../components/CodeViewer';
import { ProblemBanner } from '../../components/ProblemBanner';
import { EmptyPanel, ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { TaConstraintsModal } from '../../components/TaConstraintsModal';
import { Badge } from '../../components/ui/Badge';
import { CopyButton } from '../../components/ui/CopyButton';
import { useToast } from '../../components/ui/toast-context';
import { ConstraintVerdictBadge, JudgeVerdictBadge } from '../../components/VerdictBadge';
import { Link, useNavigate } from 'react-router-dom';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import type { GradeAppealItem, GradeAppealStatus } from '../../types/submission';
import type {
  ConstraintVerdictDetail,
  FindingReviewStatus,
  LabSubmissionLookupItem,
  ReviewEvidenceLine,
  ReviewQueueBucket,
  ReviewQueueFindingItem,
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
  MODEL_UNSURE: 'MODEL_UNSURE — Mô hình tự đánh dấu không chắc chắn, cần TA xem code',
  SCHEMA_INVALID: 'SCHEMA_INVALID — Đầu ra mô hình sai schema JSON',
  EVIDENCE_MISMATCH: 'EVIDENCE_MISMATCH — Dòng bằng chứng mô hình nêu không khớp code gốc',
  TIMEOUT: 'TIMEOUT — Hết thời gian chờ phản hồi mô hình',
  COST_CAP_EXCEEDED: 'COST_CAP_EXCEEDED — Lab đã vượt hạn mức chi phí / số lần gọi',
  MODEL_OFF: 'MODEL_OFF — Đang chạy ở chế độ tắt mô hình (MODEL_OFF=1)',
  PROVIDER_ERROR: 'PROVIDER_ERROR — Lỗi kết nối / nhà cung cấp mô hình',
  PARSE_FAILURE: 'PARSE_FAILURE — Không thể phân tích cấu trúc đầu ra mô hình',
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED — Đạt giới hạn quota miễn phí',
  LOW_CONFIDENCE: 'LOW_CONFIDENCE — Mô hình không đủ độ tin cậy, cần TA tự xem code',
};

const REVIEW_STATUS_LABELS: Record<FindingReviewStatus, string> = {
  NOT_QUEUED: 'Ngoài hàng chờ 10% (có thể đổi nếu cần)',
  PENDING_REVIEW: 'Chờ TA quyết định',
  APPROVED_VIOLATION: 'TA xác nhận vi phạm',
  DISMISSED_PASS: 'TA bác / xác nhận đạt',
  OVERRIDDEN: 'TA đã ghi đè quyết định',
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
  const { pushToast } = useToast();
  const navigate = useNavigate();

  // FAQ-02: Default to latest counted submissions in live HTTP mode (keep 'all' in mock demo)
  const [scope, setScope] = useState<ReviewScope>(() => (api.mode === 'http' ? 'counted' : 'all'));
  const [bucket, setBucket] = useState<ReviewQueueBucket | 'ALL'>('ALL');
  const [queue, setQueue] = useState<ReviewQueueItem[]>([]);
  const [queueFindings, setQueueFindings] = useState<ReviewQueueFindingItem[]>([]);
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [pendingHardRuleCount, setPendingHardRuleCount] = useState(0);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [allSubmissions, setAllSubmissions] = useState<LabSubmissionLookupItem[]>([]);
  const [lookupInput, setLookupInput] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaSubmissionReviewView | null>(null);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [mobilePanel, setMobilePanel] = useState<'queue' | 'code' | 'verdicts'>('verdicts');

  const [drafts, setDrafts] = useState<Record<string, FindingDraftState>>({});
  const [expandedFindingIds, setExpandedFindingIds] = useState<Record<string, boolean>>({});
  const [savingFindingId, setSavingFindingId] = useState<string | null>(null);
  const [reviewActionProblem, setReviewActionProblem] = useState<Rfc9457ProblemDetails | null>(
    null,
  );
  const [reviewActionNotice, setReviewActionNotice] = useState<string | null>(null);

  // G3 / F8: TA single-submission manual score state
  const [manualScoreDraft, setManualScoreDraft] = useState('');
  const [manualReasonDraft, setManualReasonDraft] = useState('');
  const [manualScoreTouched, setManualScoreTouched] = useState(false);
  const [manualReasonTouched, setManualReasonTouched] = useState(false);
  const [savingManualScore, setSavingManualScore] = useState(false);
  const [manualScoreProblem, setManualScoreProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [manualScoreNotice, setManualScoreNotice] = useState<string | null>(null);
  const manualScoreInputRef = useRef<HTMLInputElement | null>(null);
  const manualReasonRef = useRef<HTMLTextAreaElement | null>(null);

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
        setQueueFindings(res.findings ?? []);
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
    async (submissionId: string, silent = false, preserveDrafts = silent) => {
      if (!session) return;
      if (!silent) {
        setLoadingDetail(true);
        setDetailProblem(null);
        setReviewActionProblem(null);
        setActiveLine(null);
        setExpandedFindingIds({});
      }
      try {
        const res = await api.getTaSubmissionReview(session.accessToken, submissionId);
        setDetail(res);
        if (res.publishedAt) {
          setLabPublishedAt(res.publishedAt);
        }
        if (!silent) {
          setManualScoreDraft(
            res.manualScore !== null && res.manualScore !== undefined
              ? String(res.manualScore)
              : '',
          );
          setManualReasonDraft(res.manualScoreReason ?? '');
          setManualScoreTouched(false);
          setManualReasonTouched(false);
          setManualScoreProblem(null);
          setManualScoreNotice(null);
        }
        setDrafts((prev) => {
          const nextDrafts: Record<string, FindingDraftState> = {};
          for (const cv of res.constraintVerdicts) {
            const key = cv.findingId ?? cv.constraintId;
            nextDrafts[key] = preserveDrafts && prev[key] ? prev[key] : buildInitialDraft(cv);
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
      pushToast(
        decision === 'ACCEPTED' ? 'Đã chấp nhận khiếu nại.' : 'Đã bác khiếu nại.',
        'success',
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
          'Ràng buộc đang ở trạng thái Unsure chưa có lựa chọn mặc định — vui lòng chọn PASS hoặc VIOLATION.',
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
          'Thay đổi mức trừ khác với mức cấu hình của bài Lab bắt buộc phải có lý do ghi chú.',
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
      pushToast(`Đã lưu quyết định cho ${cv.code}.`, 'success');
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
      pushToast('Đã hoàn tất duyệt nhóm HARD_RULE.', 'success');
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
      pushToast('Publish thành công — sinh viên đã xem được điểm.', 'success');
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

  // F2 (Proposal §2.5): Group LLM_VIOLATION findings by constraintCode with inline evidence & rationale
  const llmGroupedByConstraint = useMemo(() => {
    const groups = new Map<
      string,
      {
        constraintCode: string;
        constraintText: string;
        configuredDeduction: number;
        items: ReviewQueueFindingItem[];
      }
    >();
    const llmOnly = queueFindings.filter((f) => f.source === 'LLM' && f.verdict === 'violation');
    for (const item of llmOnly) {
      const existing = groups.get(item.constraintCode);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.set(item.constraintCode, {
          constraintCode: item.constraintCode,
          constraintText: item.constraintText,
          configuredDeduction: item.configuredDeduction,
          items: [item],
        });
      }
    }
    return [...groups.values()].sort((a, b) => a.constraintCode.localeCompare(b.constraintCode));
  }, [queueFindings]);

  const llmOrderedFindings = useMemo(
    () => llmGroupedByConstraint.flatMap((group) => group.items),
    [llmGroupedByConstraint],
  );

  const isLlmGroupedView = bucket === 'LLM_VIOLATION' && llmOrderedFindings.length > 0;

  useEffect(() => {
    if (!isLlmGroupedView) {
      return;
    }
    if (activeFindingId && llmOrderedFindings.some((f) => f.findingId === activeFindingId)) {
      return;
    }
    const matchingForSelected = llmOrderedFindings.find((f) => f.submissionId === selectedId);
    const first = matchingForSelected ?? llmOrderedFindings[0];
    if (first) {
      setActiveFindingId(first.findingId);
      if (first.submissionId !== selectedId) {
        setSelectedId(first.submissionId);
      }
      if (first.evidence[0]) {
        setActiveLine(first.evidence[0].line);
      }
    }
  }, [activeFindingId, isLlmGroupedView, llmOrderedFindings, selectedId]);

  const effectivePublishedAt = detail?.publishedAt ?? labPublishedAt;

  // F2: Single-item quick decision helper for keyboard shortcuts V / P (never bulk!)
  const handleQuickSingleDecision = useCallback(
    async (cv: ConstraintVerdictDetail, decision: TaDecision) => {
      if (!session || !detail || !cv.findingId || savingFindingId) return;
      const key = cv.findingId;
      const draft = drafts[key] ?? buildInitialDraft(cv);
      setReviewActionProblem(null);
      setReviewActionNotice(null);

      if (effectivePublishedAt && !draft.reason.trim()) {
        setExpandedFindingIds((prev) => ({ ...prev, [key]: true }));
        setReviewActionNotice(
          `Bài Lab đã công bố: vui lòng nhập lý do cho ${cv.code} trước khi đổi quyết định.`,
        );
        window.setTimeout(() => document.getElementById(`ta-reason-${key}`)?.focus(), 0);
        return;
      }

      let evidence: ReviewEvidenceLine[] | undefined;
      if (decision === 'VIOLATION') {
        const parsedFromDraft = parseEvidenceLinesFromCode(draft.evidenceLinesText, detail.code);
        const fallbackFromFinding =
          cv.taEvidence && cv.taEvidence.length > 0
            ? cv.taEvidence
            : cv.evidence.map((ev) => ({ line: ev.lineStart, text: ev.snippet }));
        evidence = parsedFromDraft.length > 0 ? parsedFromDraft : fallbackFromFinding;
        if (evidence.length === 0) {
          setExpandedFindingIds((prev) => ({ ...prev, [key]: true }));
          updateDraft(key, { decision: 'VIOLATION', deduction: String(cv.taConfiguredDeduction) });
          setReviewActionNotice(
            `Ràng buộc ${cv.code} chưa có dòng bằng chứng — hãy nhập số dòng bằng chứng trước khi xác nhận vi phạm.`,
          );
          window.setTimeout(() => document.getElementById(`ta-evidence-${key}`)?.focus(), 0);
          return;
        }
      }

      setSavingFindingId(key);
      try {
        await api.reviewFinding(session.accessToken, detail.labId, detail.submissionId, key, {
          decision,
          deduction: decision === 'VIOLATION' ? cv.taConfiguredDeduction : 0,
          evidence,
          reason: draft.reason.trim() ? draft.reason.trim() : null,
        });
        setReviewActionNotice(
          `Phím tắt (${decision === 'VIOLATION' ? 'V' : 'P'}): đã lưu quyết định đơn lẻ cho ${cv.code} (${
            decision === 'VIOLATION' ? `VIOLATION -${cv.taConfiguredDeduction}đ` : 'PASS 0đ'
          }).`,
        );
        pushToast(`Đã cập nhật nhanh ${cv.code}.`, 'success');
        await Promise.all([loadDetail(detail.submissionId, true, false), loadQueue(true)]);
      } catch (err) {
        if (isApiError(err)) {
          if (handleAuthError(err.status)) return;
          setReviewActionProblem(err.problem);
        }
      } finally {
        setSavingFindingId(null);
      }
    },
    [
      api,
      detail,
      drafts,
      effectivePublishedAt,
      handleAuthError,
      loadDetail,
      loadQueue,
      pushToast,
      savingFindingId,
      session,
    ],
  );

  // F2: Safe single-item keyboard shortcuts (J/K navigate, V confirm single violation, P dismiss single pass)
  useEffect(() => {
    if (mainTab !== 'queue' || constraintsModalOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = (event.target ?? document.activeElement) as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }

      const key = event.key.toLowerCase();
      if (key === 'j' || key === 'k') {
        const delta = key === 'j' ? 1 : -1;
        if (isLlmGroupedView && llmOrderedFindings.length > 0) {
          event.preventDefault();
          const currentIdx = llmOrderedFindings.findIndex((f) => f.findingId === activeFindingId);
          const nextIdx =
            currentIdx === -1
              ? 0
              : Math.min(llmOrderedFindings.length - 1, Math.max(0, currentIdx + delta));
          const targetFinding = llmOrderedFindings[nextIdx];
          if (targetFinding) {
            setActiveFindingId(targetFinding.findingId);
            setSelectedId(targetFinding.submissionId);
            setActiveLine(targetFinding.evidence[0]?.line ?? null);
          }
        } else if (queue.length > 0) {
          event.preventDefault();
          const currentIdx = queue.findIndex((item) => item.submissionId === selectedId);
          const nextIdx =
            currentIdx === -1 ? 0 : Math.min(queue.length - 1, Math.max(0, currentIdx + delta));
          const targetItem = queue[nextIdx];
          if (targetItem) {
            setActiveFindingId(null);
            setSelectedId(targetItem.submissionId);
          }
        }
        return;
      }

      if ((key === 'v' || key === 'p') && detail && detail.constraintVerdicts.length > 0) {
        const targetCv =
          (activeFindingId
            ? detail.constraintVerdicts.find((cv) => cv.findingId === activeFindingId)
            : undefined) ??
          (bucket === 'LLM_VIOLATION'
            ? (detail.constraintVerdicts.find(
                (cv) =>
                  cv.source === 'LLM' &&
                  cv.verdict === 'violation' &&
                  cv.reviewStatus === 'PENDING_REVIEW',
              ) ??
              detail.constraintVerdicts.find(
                (cv) => cv.source === 'LLM' && cv.verdict === 'violation',
              ))
            : undefined) ??
          detail.constraintVerdicts.find((cv) => cv.reviewStatus === 'PENDING_REVIEW') ??
          (detail.constraintVerdicts.length === 1 ? detail.constraintVerdicts[0] : undefined);

        if (targetCv?.findingId) {
          event.preventDefault();
          setActiveFindingId(targetCv.findingId);
          void handleQuickSingleDecision(targetCv, key === 'v' ? 'VIOLATION' : 'PASS');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeFindingId,
    bucket,
    constraintsModalOpen,
    detail,
    handleQuickSingleDecision,
    isLlmGroupedView,
    llmOrderedFindings,
    mainTab,
    queue,
    selectedId,
  ]);

  // G3 / F8: TA manual score validation & submit (accessible error announcement + focus first invalid)
  const parsedManualScore =
    manualScoreDraft.trim() === '' ? Number.NaN : Number(manualScoreDraft.trim());
  const isManualScoreInvalid =
    manualScoreTouched &&
    (!Number.isFinite(parsedManualScore) || parsedManualScore < 0 || parsedManualScore > 10);
  const isManualReasonInvalid = manualReasonTouched && manualReasonDraft.trim().length === 0;

  const computedFormulaScore = useMemo(() => {
    if (!detail) return 0;
    if (detail.overallVerdict !== 'AC') return 0;
    const seenCodes = new Set<string>();
    let totalDed = 0;
    for (const cv of detail.constraintVerdicts) {
      if (cv.reviewStatus !== 'APPROVED_VIOLATION' || cv.taDecision !== 'VIOLATION') continue;
      if (seenCodes.has(cv.code)) continue;
      seenCodes.add(cv.code);
      totalDed += cv.taDeduction ?? cv.taConfiguredDeduction;
    }
    return Math.max(0, Math.round((10 - totalDed) * 100) / 100);
  }, [detail]);

  const handleSaveManualScore = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session || !detail || !api.setSubmissionManualScore) return;
    setManualScoreTouched(true);
    setManualReasonTouched(true);
    setManualScoreProblem(null);
    setManualScoreNotice(null);

    const scoreVal = manualScoreDraft.trim() === '' ? Number.NaN : Number(manualScoreDraft.trim());
    const scoreBad = !Number.isFinite(scoreVal) || scoreVal < 0 || scoreVal > 10;
    const reasonTrimmed = manualReasonDraft.trim();
    const reasonBad = reasonTrimmed.length === 0;

    if (scoreBad) {
      manualScoreInputRef.current?.focus();
      return;
    }
    if (reasonBad) {
      manualReasonRef.current?.focus();
      return;
    }

    setSavingManualScore(true);
    try {
      const updated = await api.setSubmissionManualScore(
        session.accessToken,
        detail.labId,
        detail.submissionId,
        scoreVal,
        reasonTrimmed,
      );
      setManualScoreNotice(
        `Đã lưu điểm chỉnh tay ${updated.finalScore} / 10 điểm cho bài ${detail.submissionId} (ghi nhật ký SET_MANUAL_SCORE).`,
      );
      pushToast('Đã cập nhật điểm chỉnh tay thành công.', 'success');
      setManualScoreTouched(false);
      setManualReasonTouched(false);
      await loadDetail(detail.submissionId, true);
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setManualScoreProblem(err.problem);
      }
    } finally {
      setSavingManualScore(false);
    }
  };

  const handleClearManualScore = async () => {
    if (!session || !detail || !api.setSubmissionManualScore) return;
    setManualReasonTouched(true);
    setManualScoreProblem(null);
    setManualScoreNotice(null);

    const reasonTrimmed = manualReasonDraft.trim();
    if (reasonTrimmed.length === 0) {
      manualReasonRef.current?.focus();
      return;
    }

    setSavingManualScore(true);
    try {
      const updated = await api.setSubmissionManualScore(
        session.accessToken,
        detail.labId,
        detail.submissionId,
        null,
        reasonTrimmed,
      );
      setManualScoreDraft('');
      setManualReasonDraft('');
      setManualScoreTouched(false);
      setManualReasonTouched(false);
      setManualScoreNotice(
        `Đã gỡ điểm chỉnh tay — điểm quay về công thức tự động (${updated.finalScore} / 10 điểm).`,
      );
      pushToast('Đã gỡ điểm chỉnh tay.', 'info');
      await loadDetail(detail.submissionId, true);
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setManualScoreProblem(err.problem);
      }
    } finally {
      setSavingManualScore(false);
    }
  };

  const highlightedLinesSummary = useMemo(() => {
    if (highlightedLines.length === 0) return null;
    const sorted = [...highlightedLines].sort((a, b) => a - b);
    if (sorted.length === 1) return `Dòng ${sorted[0]}`;
    if (sorted.length <= 4) return `Dòng ${sorted.join(', ')}`;
    return `Dòng ${sorted[0]}–${sorted[sorted.length - 1]} (${sorted.length} dòng)`;
  }, [highlightedLines]);

  if (queueProblem && (queueProblem.status === 403 || queueProblem.status === 404)) {
    return <ForbiddenPanel status={queueProblem.status} message={queueProblem.detail} />;
  }

  return (
    <div className={`container-wide ${styles.page} space-y-3.5`}>
      {/* Compact Workspace Top Bar (Draft 02) */}
      <div className="rounded-md border border-line-subtle bg-surface px-4 py-3.5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <Link
              to="/ta/classes"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-muted hover:text-brand-600"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Quay lại danh sách bài Lab
            </Link>
            <h1
              id="main-content"
              tabIndex={-1}
              className="m-0 text-xl font-bold tracking-tight text-ink-primary sm:text-2xl"
            >
              Hàng chờ Soát Ràng buộc — {queueLabTitle ?? detail?.labTitle ?? labId}
            </h1>
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-ink-secondary">
              <span>Trạng thái:</span>
              <Badge variant={effectivePublishedAt ? 'pass' : 'warn'}>
                {effectivePublishedAt
                  ? `Đã công bố (${formatDateTimeVi(effectivePublishedAt)})`
                  : 'NHÁP — Chưa công bố cho sinh viên'}
              </Badge>
              {hasPendingPipeline && (
                <Badge variant="info" role="status" aria-live="polite">
                  <span
                    className="h-1.5 w-1.5 animate-pulse rounded-full bg-current"
                    aria-hidden="true"
                  />
                  Đang tự động cập nhật tiến trình chấm test / phân tích ràng buộc...
                </Badge>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {api.bulkApproveHardRuleViolations && pendingHardRuleCount > 0 && (
              <button
                type="button"
                className="btn text-xs sm:text-sm"
                disabled={bulkApproving}
                aria-busy={bulkApproving}
                onClick={() => void handleBulkApproveHardRule()}
              >
                <CheckCheck className="h-4 w-4 text-status-pass-text" aria-hidden="true" />
                {bulkApproving
                  ? 'Đang duyệt quy tắc cứng...'
                  : `Xác nhận nhóm quy tắc cứng (HARD_RULE: ${pendingHardRuleCount})`}
              </button>
            )}

            {api.updateLabConstraints && (
              <button
                type="button"
                className="btn text-xs sm:text-sm"
                onClick={() => setConstraintsModalOpen(true)}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                {effectivePublishedAt ? 'Xem ràng buộc' : 'Sửa ràng buộc'}
              </button>
            )}

            <button
              type="button"
              className={
                effectivePublishedAt
                  ? 'btn cursor-default border-status-pass-border bg-status-pass-bg text-xs text-status-pass-text sm:text-sm'
                  : 'btn btn-primary text-xs sm:text-sm'
              }
              disabled={publishing || Boolean(effectivePublishedAt)}
              aria-busy={publishing}
              onClick={() => void handlePublishLab()}
            >
              {effectivePublishedAt ? (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              {publishing
                ? 'Đang công bố...'
                : effectivePublishedAt
                  ? 'Đã công bố điểm'
                  : 'Công bố điểm (Publish)'}
            </button>
          </div>
        </div>
      </div>

      {/* Streamlined Workspace Toolbar: Tabs + Queue Filters + Direct Lookup */}
      <div className="rounded-md border border-line-subtle bg-surface shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-3">
          {api.listLabAppeals ? (
            <div
              className="tablist !mb-0 !border-b-0"
              role="tablist"
              aria-label="Chế độ xem hàng chờ và khiếu nại"
            >
              <button
                type="button"
                role="tab"
                className="tab-btn rounded-t-sm !py-2 text-sm"
                aria-selected={mainTab === 'queue'}
                onClick={() => setMainTab('queue')}
              >
                Hàng chờ soát ràng buộc ({queue.length})
              </button>
              <button
                type="button"
                role="tab"
                className="tab-btn rounded-t-sm !py-2 text-sm"
                aria-selected={mainTab === 'appeals'}
                onClick={() => setMainTab('appeals')}
              >
                Khiếu nại của sinh viên ({pendingAppealsCount} chờ)
              </button>
            </div>
          ) : (
            <div className="text-sm font-semibold text-ink-primary">
              Hàng chờ soát ràng buộc ({queue.length})
            </div>
          )}

          <div className="flex flex-wrap items-end gap-2.5">
            <div className="field !mb-0 min-w-[210px]">
              <label htmlFor="review-scope" className="!text-xs text-ink-muted">
                Phạm vi bài nộp AC
              </label>
              <select
                id="review-scope"
                className="!py-1.5 text-sm"
                value={scope}
                onChange={(e) => setScope(e.target.value as ReviewScope)}
              >
                <option value="all">Mọi bài nộp AC (đối chiếu nhiều lần nộp)</option>
                <option value="counted">Chỉ bài tính điểm mới nhất mỗi SV</option>
              </select>
            </div>

            <div className="field !mb-0 min-w-[205px]">
              <label htmlFor="review-bucket" className="!text-xs text-ink-muted">
                Nhóm ưu tiên
              </label>
              <select
                id="review-bucket"
                className="!py-1.5 text-sm"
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
          </div>
        </div>

        {/* Direct single-submission lookup strip (FAQ-10) */}
        <form
          onSubmit={handleLookupSubmit}
          className="flex flex-wrap items-end gap-2.5 border-t border-line-subtle bg-subtle/50 px-4 py-2.5"
          aria-label="Tra cứu từng bài nộp trong Lab"
        >
          <div className="field !mb-0 min-w-[210px] flex-1">
            <label htmlFor="ta-submission-lookup" className="!text-xs text-ink-muted">
              Tra cứu trực tiếp theo Submission ID
            </label>
            <input
              id="ta-submission-lookup"
              name="submissionLookup"
              type="text"
              className="mono !py-1.5 text-sm"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Nhập mã bài nộp (ví dụ: sub_...)"
              value={lookupInput}
              onChange={(e) => setLookupInput(e.target.value)}
            />
          </div>
          <button type="submit" className="btn !py-1.5 text-sm">
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            Mở bài nộp
          </button>

          {allSubmissions.length > 0 && (
            <div className="field !mb-0 min-w-[250px] flex-1">
              <label htmlFor="ta-all-submissions-select" className="!text-xs text-ink-muted">
                Hoặc chọn mọi bài nộp trong Lab ({allSubmissions.length})
              </label>
              <select
                id="ta-all-submissions-select"
                className="!py-1.5 text-sm"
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
      </div>

      {publishProblem && <ProblemBanner problem={publishProblem} />}
      {publishNotice && (
        <div className="notice-box" role="status">
          {publishNotice}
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
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Khiếu nại khoản trừ của sinh viên</h2>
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
                        <div className="field-hint mono flex flex-wrap items-center gap-1.5">
                          <span>
                            Bài nộp: {appeal.submissionId} • Gửi lúc:{' '}
                            {formatDateTimeVi(appeal.createdAt)}
                          </span>
                          <CopyButton
                            value={appeal.submissionId}
                            ariaLabel={`Sao chép mã bài nộp ${appeal.submissionId}`}
                            toastMessage={`Đã sao chép ${appeal.submissionId}`}
                          />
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
                            Lý do phản hồi của TA (bắt buộc cho cả Chấp nhận và Bác)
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
                          Người quyết định:{' '}
                          <strong>{appeal.resolvedByName ?? appeal.resolvedBy ?? 'TA'}</strong> • Đã
                          chốt lúc: {appeal.resolvedAt ? formatDateTimeVi(appeal.resolvedAt) : '—'}{' '}
                          • Sinh viên không thể mở lại; TA vẫn có thể chỉnh tay từng bài trong hàng
                          chờ nếu cần.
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
                  Kết quả &amp; Bằng chứng
                </button>
              </div>

              <div className={styles.workbench}>
                {/* Left Column: Queue list (supports F2 constraint-grouped LLM review + keyboard shortcuts) */}
                <aside
                  className={`card ${styles.stickyQueuePane} ${mobilePanel !== 'queue' ? styles.hiddenMobile : ''}`}
                  aria-label="Danh sách bài chờ soát"
                >
                  <h2 style={{ marginTop: 0, fontSize: '1rem' }}>
                    {isLlmGroupedView
                      ? `Nhóm LLM đề xuất vi phạm (${llmOrderedFindings.length} mục)`
                      : `Danh sách bài (${queue.length})`}
                  </h2>

                  <div className={styles.shortcutBar} aria-label="Phím tắt duyệt từng bài">
                    <span>Phím tắt:</span>
                    <span>
                      <kbd className={styles.kbd}>J</kbd>/<kbd className={styles.kbd}>K</kbd> chuyển
                      mục
                    </span>
                    <span>
                      <kbd className={styles.kbd}>V</kbd> xác nhận 1 vi phạm
                    </span>
                    <span>
                      <kbd className={styles.kbd}>P</kbd> bác (Pass)
                    </span>
                  </div>

                  {isLlmGroupedView ? (
                    <div
                      style={{ display: 'grid', gap: '0.7rem' }}
                      aria-label="Danh sách LLM đề xuất vi phạm gom theo từng ràng buộc"
                    >
                      <div className="field-hint" style={{ margin: 0 }}>
                        Gom theo từng ràng buộc để đối chiếu nhanh — duyệt từng bài,{' '}
                        <strong>không có nút duyệt hàng loạt</strong> cho LLM.
                      </div>
                      {llmGroupedByConstraint.map((group) => (
                        <section
                          key={group.constraintCode}
                          className={styles.constraintGroup}
                          aria-label={`Nhóm ràng buộc ${group.constraintCode}`}
                        >
                          <div className={styles.constraintGroupHeader}>
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '0.4rem',
                              }}
                            >
                              <strong className="mono">
                                Nhóm {group.constraintCode} ({group.items.length} bài)
                              </strong>
                              <span className="field-hint mono">-{group.configuredDeduction}đ</span>
                            </div>
                            <span className="field-hint">{group.constraintText}</span>
                          </div>
                          <ul className={styles.queueList}>
                            {group.items.map((item) => {
                              const isSelected =
                                item.findingId === activeFindingId ||
                                (!activeFindingId && item.submissionId === selectedId);
                              const statusBadge =
                                item.reviewStatus === 'APPROVED_VIOLATION'
                                  ? 'Đã xác nhận'
                                  : item.reviewStatus === 'DISMISSED_PASS'
                                    ? 'Đã bác (Pass)'
                                    : 'Chờ TA duyệt';
                              return (
                                <li key={item.findingId}>
                                  <button
                                    type="button"
                                    className={`${styles.queueBtn} ${isSelected ? styles.queueBtnActive : ''}`}
                                    aria-current={isSelected ? 'true' : undefined}
                                    onClick={() => {
                                      setActiveFindingId(item.findingId);
                                      setSelectedId(item.submissionId);
                                      setActiveLine(item.evidence[0]?.line ?? null);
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
                                      <strong style={{ fontSize: '0.88rem' }}>
                                        {item.studentName}
                                      </strong>
                                      <span className="field-hint mono">{statusBadge}</span>
                                    </div>
                                    <div className="field-hint mono">
                                      {item.submissionId} • {item.constraintCode}
                                      {item.isCountedForGrade ? ' • ★ Tính điểm' : ''}
                                    </div>
                                    {item.evidence.length > 0 && (
                                      <div className={`${styles.inlineSnippet} mono`}>
                                        {item.evidence
                                          .slice(0, 2)
                                          .map((ev) => `Dòng ${ev.line}: ${ev.text}`)
                                          .join('\n')}
                                      </div>
                                    )}
                                    {item.reason && (
                                      <p className={styles.inlineRationale}>{item.reason}</p>
                                    )}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </section>
                      ))}
                    </div>
                  ) : queue.length === 0 ? (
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
                                setActiveFindingId(null);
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

                {/* Center Column: Original C++ Code Viewer (Draft 02 Dark IDE Frame) */}
                <section
                  className={`${styles.stickyCodePane} ${mobilePanel !== 'code' ? styles.hiddenMobile : ''}`}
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
                    <div className={styles.codeFrame}>
                      <div className={styles.codeFrameHeader}>
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <Code2 className="h-4 w-4 shrink-0 text-blue-400" aria-hidden="true" />
                          <h2 className="m-0 text-sm font-semibold text-slate-100">
                            Mã nguồn C++ gốc — <span className="mono">{detail.submissionId}</span>
                          </h2>
                          <CopyButton
                            value={detail.submissionId}
                            ariaLabel={`Sao chép mã bài nộp ${detail.submissionId}`}
                            toastMessage={`Đã sao chép ${detail.submissionId}`}
                            tone="dark"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="mono rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-xs text-slate-300">
                            {detail.overallVerdict ?? 'QUEUED'} · {detail.passedTests}/
                            {detail.totalTests} AC
                            {detail.maxTimeMs !== null ? ` · ${detail.maxTimeMs}ms` : ''}
                          </span>
                          {highlightedLinesSummary && (
                            <span className="mono rounded border border-amber-500/40 bg-amber-950/70 px-2 py-0.5 text-xs font-semibold text-amber-200">
                              Bằng chứng: {highlightedLinesSummary}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className={styles.codeFrameBody}>
                        <CodeViewer
                          code={detail.code}
                          highlightedLines={highlightedLines}
                          activeLine={activeLine}
                          caption={`Mã nguồn C++ của ${detail.studentName} (${detail.submissionId})`}
                        />
                      </div>
                    </div>
                  ) : null}
                </section>

                {/* Right Column: Per-constraint Verdicts, Evidence Lines, TA Deductions & Decision Form */}
                <section
                  className={`card ${mobilePanel !== 'verdicts' ? styles.hiddenMobile : ''}`}
                  aria-label="Chi tiết đánh giá theo từng ràng buộc"
                >
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="m-0 text-base font-bold text-ink-primary">
                      Kết quả soát từng ràng buộc
                    </h2>
                    {detail && detail.constraintVerdicts.length > 0 && (
                      <Badge variant="neutral" className="mono">
                        {detail.constraintVerdicts.length} mục
                      </Badge>
                    )}
                  </div>
                  {reviewActionProblem && <ProblemBanner problem={reviewActionProblem} />}
                  {reviewActionNotice && (
                    <div className="notice-box mb-3" role="status">
                      {reviewActionNotice}
                    </div>
                  )}

                  {loadingDetail ? (
                    <LoadingPanel message="Đang tải kết quả soát ràng buộc..." />
                  ) : !detail ? null : detail.checkerStatus === 'NOT_APPLICABLE' ? (
                    <div className="notice-box" role="status">
                      Bài nộp không đạt <code>AC</code> (
                      <code>{detail.overallVerdict ?? 'N/A'}</code>), nên không chạy soát ràng buộc
                      (mặc định 0 điểm).
                    </div>
                  ) : detail.checkerStatus === 'PENDING' ? (
                    <div className="notice-box" role="status">
                      Checker đang phân tích ràng buộc cho bài nộp này. Kết quả sẽ hiển thị sau giây
                      lát.
                    </div>
                  ) : (
                    <div className={styles.verdictList} style={{ display: 'grid', gap: '0.85rem' }}>
                      <div className="notice-box flex items-start gap-2.5 text-xs sm:text-sm">
                        <ShieldAlert
                          className="mt-0.5 h-4 w-4 shrink-0 text-status-info-text"
                          aria-hidden="true"
                        />
                        <div>
                          <strong>Lưu ý duyệt bài:</strong> Mọi kết luận vi phạm từ quy tắc cứng hay
                          LLM đều là đề xuất cho Trợ giảng xem xét — chưa tự động trừ điểm sinh viên
                          và không có nút duyệt hàng loạt cho cờ LLM.
                        </div>
                      </div>

                      {detail.constraintVerdicts.map((cv) => {
                        const draftKey = cv.findingId ?? cv.constraintId;
                        const draft = drafts[draftKey] ?? buildInitialDraft(cv);
                        const isSaving = savingFindingId === draftKey;
                        const isFocusedFinding = Boolean(
                          cv.findingId && activeFindingId === cv.findingId,
                        );
                        const allowQuickShortcuts = Boolean(
                          cv.findingId && !(cv.verdict === 'unsure' && !cv.taDecision),
                        );

                        return (
                          <article
                            key={draftKey}
                            className={`${styles.finding} ${styles.findingCard} ${isFocusedFinding ? styles.findingActive : ''}`}
                            onClick={() => {
                              if (cv.findingId) {
                                setActiveFindingId(cv.findingId);
                              }
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <strong className="mono text-sm text-ink-primary">{cv.code}</strong>
                                <Badge variant={cv.source === 'HARD_RULE' ? 'brand' : 'compile'}>
                                  {cv.source === 'HARD_RULE' ? 'Quy tắc cứng' : 'LLM hỗ trợ TA'}
                                </Badge>
                              </div>
                              <ConstraintVerdictBadge verdict={cv.verdict} />
                            </div>

                            {cv.reviewStatus && (
                              <div className="field-hint mono text-xs">
                                Trạng thái duyệt:{' '}
                                <strong className="text-ink-primary">
                                  {REVIEW_STATUS_LABELS[cv.reviewStatus]}
                                </strong>
                              </div>
                            )}

                            <p className="m-0 text-sm text-ink-secondary">{cv.description}</p>

                            <div className="mono grid gap-1 rounded-sm border border-line-subtle bg-subtle px-3 py-2 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-ink-secondary">Mức trừ TA cấu hình:</span>
                                <strong className="text-status-fail-text">
                                  -{cv.taConfiguredDeduction} điểm
                                </strong>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-ink-secondary">Khoản trừ đề xuất:</span>
                                <strong className="text-ink-primary">
                                  {cv.verdict === 'unsure'
                                    ? '0 điểm (Unsure — TA tự quyết định)'
                                    : `-${cv.proposedDeduction} điểm`}
                                </strong>
                              </div>
                              {cv.taDecision && (
                                <div className="flex items-center justify-between gap-2 border-t border-line-subtle pt-1">
                                  <span className="text-ink-secondary">Mức trừ TA đã đặt:</span>
                                  <strong
                                    className={
                                      cv.taDecision === 'VIOLATION'
                                        ? 'text-status-fail-text'
                                        : 'text-status-pass-text'
                                    }
                                  >
                                    {cv.taDecision === 'VIOLATION'
                                      ? `-${cv.taDeduction ?? cv.taConfiguredDeduction} điểm (VIOLATION)`
                                      : '0 điểm (PASS)'}
                                  </strong>
                                </div>
                              )}
                            </div>

                            {cv.verdict === 'unsure' && cv.unsureReason && (
                              <div className="rounded-sm border border-status-warn-border bg-status-warn-bg px-3 py-2 text-xs text-status-warn-text">
                                <strong>Lý do Unsure:</strong> {UNSURE_LABELS[cv.unsureReason]}
                              </div>
                            )}

                            <div className="rounded-sm border-l-2 border-brand-600/60 bg-subtle/70 px-3 py-2 text-sm text-ink-primary">
                              {cv.rationale}
                            </div>

                            {cv.evidence.length > 0 && (
                              <div>
                                <div className="mb-1.5 text-xs font-semibold text-ink-secondary">
                                  Dòng bằng chứng (bấm để nhảy tới dòng code):
                                </div>
                                <div className="flex flex-wrap gap-1.5">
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
                                        <span className="truncate">{ev.snippet}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Quick single-item decision bar matching Draft 02 (disabled on unreviewed unsure per FAQ-09) */}
                            {allowQuickShortcuts && (
                              <div className="grid grid-cols-2 gap-2 pt-1">
                                <button
                                  type="button"
                                  className="btn btn-danger whitespace-nowrap !px-2 !py-1.5 text-xs"
                                  disabled={isSaving}
                                  aria-busy={isSaving}
                                  onClick={() => void handleQuickSingleDecision(cv, 'VIOLATION')}
                                >
                                  <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  Xác nhận Vi phạm (V)
                                </button>
                                <button
                                  type="button"
                                  className="btn whitespace-nowrap !px-2 !py-1.5 text-xs"
                                  disabled={isSaving}
                                  aria-busy={isSaving}
                                  onClick={() => void handleQuickSingleDecision(cv, 'PASS')}
                                >
                                  <Check
                                    className="h-3.5 w-3.5 shrink-0 text-status-pass-text"
                                    aria-hidden="true"
                                  />
                                  Bác / Đạt (P)
                                </button>
                              </div>
                            )}

                            {/* Per-finding TA review decision form (collapsed cleanly once decided) */}
                            {cv.findingId &&
                              (() => {
                                const isUnreviewed =
                                  !cv.taDecision || cv.reviewStatus === 'PENDING_REVIEW';
                                const isDetailOpen = expandedFindingIds[draftKey] ?? isUnreviewed;

                                const decisionFormBody = (
                                  <div
                                    className={styles.decisionForm}
                                    style={{
                                      marginTop: isUnreviewed ? '0.2rem' : '0.55rem',
                                      paddingTop: isUnreviewed ? '0.6rem' : '0',
                                      borderTop: isUnreviewed
                                        ? '1px dashed var(--border-subtle)'
                                        : 'none',
                                      display: 'grid',
                                      gap: '0.5rem',
                                    }}
                                  >
                                    <div className={styles.decisionFields}>
                                      <div className="field !mb-0">
                                        <label
                                          htmlFor={`ta-decision-${draftKey}`}
                                          className="!text-xs"
                                        >
                                          Quyết định của TA
                                        </label>
                                        <select
                                          id={`ta-decision-${draftKey}`}
                                          className="!py-1.5 text-sm"
                                          value={draft.decision}
                                          onChange={(e) => {
                                            const nextDecision = e.target.value as TaDecision | '';
                                            const nextPatch: Partial<FindingDraftState> = {
                                              decision: nextDecision,
                                            };
                                            if (
                                              nextDecision === 'VIOLATION' &&
                                              Number(draft.deduction) === 0 &&
                                              cv.taConfiguredDeduction > 0
                                            ) {
                                              nextPatch.deduction = String(
                                                cv.taConfiguredDeduction,
                                              );
                                            }
                                            updateDraft(draftKey, nextPatch);
                                          }}
                                        >
                                          {draft.decision === '' && (
                                            <option value="">
                                              -- Chọn quyết định (bắt buộc) --
                                            </option>
                                          )}
                                          <option value="PASS">Đạt / Bác đề xuất (0đ)</option>
                                          <option value="VIOLATION">Xác nhận vi phạm</option>
                                        </select>
                                      </div>

                                      <div className="field !mb-0">
                                        <label
                                          htmlFor={`ta-deduction-${draftKey}`}
                                          className="!text-xs"
                                        >
                                          Mức trừ (0–10)
                                        </label>
                                        <input
                                          id={`ta-deduction-${draftKey}`}
                                          type="number"
                                          min={0}
                                          max={10}
                                          step={0.25}
                                          className="mono !py-1.5 text-sm"
                                          disabled={draft.decision !== 'VIOLATION'}
                                          value={
                                            draft.decision === 'VIOLATION' ? draft.deduction : '0'
                                          }
                                          onChange={(e) =>
                                            updateDraft(draftKey, { deduction: e.target.value })
                                          }
                                        />
                                      </div>
                                    </div>

                                    {draft.decision === 'VIOLATION' && (
                                      <div className="field !mb-0">
                                        <label
                                          htmlFor={`ta-evidence-${draftKey}`}
                                          className="!text-xs"
                                        >
                                          Số dòng bằng chứng (bắt buộc, cách nhau dấu phẩy)
                                        </label>
                                        <input
                                          id={`ta-evidence-${draftKey}`}
                                          type="text"
                                          className="mono !py-1.5 text-sm"
                                          placeholder="Ví dụ: 2, 10"
                                          value={draft.evidenceLinesText}
                                          onChange={(e) =>
                                            updateDraft(draftKey, {
                                              evidenceLinesText: e.target.value,
                                            })
                                          }
                                        />
                                      </div>
                                    )}

                                    <div className="field !mb-0">
                                      <label htmlFor={`ta-reason-${draftKey}`} className="!text-xs">
                                        Ghi chú / Lý do TA
                                        {effectivePublishedAt
                                          ? ' (bắt buộc sau Publish)'
                                          : draft.decision === 'VIOLATION' &&
                                              Number(draft.deduction) !== cv.taConfiguredDeduction
                                            ? ' (bắt buộc khi đổi mức trừ)'
                                            : ''}
                                      </label>
                                      <input
                                        id={`ta-reason-${draftKey}`}
                                        type="text"
                                        className="!py-1.5 text-sm"
                                        placeholder="Ghi lý do ngắn gọn để lưu nhật ký và hiển thị cho SV sau Publish"
                                        value={draft.reason}
                                        onChange={(e) =>
                                          updateDraft(draftKey, { reason: e.target.value })
                                        }
                                      />
                                    </div>

                                    <button
                                      type="button"
                                      className="btn btn-primary text-sm"
                                      disabled={isSaving || draft.decision === ''}
                                      aria-busy={isSaving}
                                      onClick={() => void handleSaveDecision(cv)}
                                    >
                                      {isSaving ? 'Đang lưu...' : `Lưu quyết định ${cv.code}`}
                                    </button>
                                  </div>
                                );

                                if (isUnreviewed) {
                                  return decisionFormBody;
                                }

                                return (
                                  <div className="mt-1 border-t border-dashed border-line-subtle pt-2">
                                    <button
                                      type="button"
                                      className="text-xs font-semibold text-brand-600 hover:underline"
                                      aria-expanded={isDetailOpen}
                                      onClick={() =>
                                        setExpandedFindingIds((prev) => ({
                                          ...prev,
                                          [draftKey]: !isDetailOpen,
                                        }))
                                      }
                                    >
                                      {isDetailOpen
                                        ? `Thu gọn chỉnh sửa chi tiết ${cv.code}`
                                        : `Chỉnh sửa chi tiết ${cv.code} (mức trừ / bằng chứng / lý do)`}
                                    </button>
                                    {isDetailOpen && decisionFormBody}
                                  </div>
                                );
                              })()}
                          </article>
                        );
                      })}
                    </div>
                  )}

                  {/* G3 / F8: TA single-submission manual score form (non-AC FAQ-04 & post-Publish FAQ-12) */}
                  {!loadingDetail && detail && api.setSubmissionManualScore && (
                    <section
                      className={styles.manualScoreCard}
                      aria-labelledby="ta-manual-score-heading"
                    >
                      <h3
                        id="ta-manual-score-heading"
                        className="m-0 flex items-center gap-1.5 text-sm font-bold text-ink-primary"
                      >
                        <Scale className="h-4 w-4 text-brand-600" aria-hidden="true" />
                        Chỉnh điểm tay từng bài
                      </h3>

                      <div
                        className="mono"
                        style={{
                          fontSize: '0.84rem',
                          padding: '0.5rem 0.65rem',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-subtle)',
                          display: 'grid',
                          gap: '0.2rem',
                        }}
                      >
                        <div>
                          Điểm theo công thức tự động:{' '}
                          <strong>{computedFormulaScore} / 10 điểm</strong>
                        </div>
                        {detail.manualScore !== null && detail.manualScore !== undefined ? (
                          <div>
                            <strong>
                              Đang áp dụng điểm chỉnh tay: {detail.manualScore} / 10 điểm
                            </strong>
                            {detail.manualScoreReason && (
                              <div className="field-hint">
                                Lý do hiện tại: {detail.manualScoreReason}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="field-hint">
                            {effectivePublishedAt
                              ? 'Chưa đặt điểm chỉnh tay — sinh viên hiện đang nhận điểm theo công thức tự động.'
                              : 'Chưa đặt điểm chỉnh tay — sinh viên sẽ nhận điểm theo công thức khi công bố.'}
                          </div>
                        )}
                      </div>

                      {manualScoreProblem && <ProblemBanner problem={manualScoreProblem} />}
                      {manualScoreNotice && (
                        <div className="notice-box" role="status">
                          {manualScoreNotice}
                        </div>
                      )}

                      <form
                        onSubmit={(e) => void handleSaveManualScore(e)}
                        noValidate
                        style={{ display: 'grid', gap: '0.5rem' }}
                      >
                        <div className="field" style={{ marginBottom: 0 }}>
                          <label htmlFor="ta-manual-score-input">Điểm chỉnh tay (0–10)</label>
                          <span id="ta-manual-score-hint" className="field-hint">
                            Áp dụng cho cả bài không đạt AC (chấm bán phần) lẫn sửa điểm sau
                            Publish.
                          </span>
                          <input
                            ref={manualScoreInputRef}
                            id="ta-manual-score-input"
                            type="number"
                            min={0}
                            max={10}
                            step={0.25}
                            required
                            aria-invalid={isManualScoreInvalid ? 'true' : 'false'}
                            aria-describedby={
                              isManualScoreInvalid
                                ? 'ta-manual-score-hint ta-manual-score-err'
                                : 'ta-manual-score-hint'
                            }
                            value={manualScoreDraft}
                            onChange={(e) => setManualScoreDraft(e.target.value)}
                            onBlur={() => setManualScoreTouched(true)}
                            placeholder="Ví dụ: 8.5"
                          />
                          {isManualScoreInvalid && (
                            <span id="ta-manual-score-err" className="field-error">
                              Vui lòng nhập điểm hợp lệ từ 0 đến 10.
                            </span>
                          )}
                        </div>

                        <div className="field" style={{ marginBottom: 0 }}>
                          <label htmlFor="ta-manual-score-reason">
                            Lý do chỉnh điểm (bắt buộc — lưu nhật ký &amp; hiển thị sau Publish)
                          </label>
                          <span id="ta-manual-reason-hint" className="field-hint">
                            Ghi rõ lý do chấm tay hoặc gỡ điểm tay để đảm bảo minh bạch cho sinh
                            viên và nhật ký kiểm toán.
                          </span>
                          <textarea
                            ref={manualReasonRef}
                            id="ta-manual-score-reason"
                            rows={2}
                            required
                            aria-invalid={isManualReasonInvalid ? 'true' : 'false'}
                            aria-describedby={
                              isManualReasonInvalid
                                ? 'ta-manual-reason-hint ta-manual-reason-err'
                                : 'ta-manual-reason-hint'
                            }
                            value={manualReasonDraft}
                            onChange={(e) => setManualReasonDraft(e.target.value)}
                            onBlur={() => setManualReasonTouched(true)}
                            placeholder="Ví dụ: Cộng điểm bán phần cho lời giải gần đúng / Sửa điểm sau phúc tra..."
                          />
                          {isManualReasonInvalid && (
                            <span id="ta-manual-reason-err" className="field-error">
                              Bắt buộc nhập lý do trước khi lưu hoặc gỡ điểm chỉnh tay.
                            </span>
                          )}
                        </div>

                        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <button
                            type="submit"
                            className="btn btn-primary"
                            disabled={savingManualScore}
                            aria-busy={savingManualScore}
                          >
                            {savingManualScore ? 'Đang lưu điểm...' : 'Lưu điểm tay'}
                          </button>
                          {detail.manualScore !== null && detail.manualScore !== undefined && (
                            <button
                              type="button"
                              className="btn"
                              disabled={savingManualScore}
                              aria-busy={savingManualScore}
                              onClick={() => void handleClearManualScore()}
                            >
                              Gỡ điểm tay về công thức
                            </button>
                          )}
                        </div>
                      </form>
                    </section>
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
