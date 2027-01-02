import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  Cpu,
  FileCode2,
  HardDrive,
  Send,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { CodeEditor } from '../../components/CodeEditor';
import { CodeViewer } from '../../components/CodeViewer';
import { ProblemBanner } from '../../components/ProblemBanner';
import tableStyles from '../../components/ResponsiveTable.module.css';
import { EmptyPanel, ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { Badge } from '../../components/ui/Badge';
import { CopyButton } from '../../components/ui/CopyButton';
import { useToast } from '../../components/ui/toast-context';
import { JudgeVerdictBadge, PipelineStatusBadge } from '../../components/VerdictBadge';
import { Link, useNavigate } from 'react-router-dom';
import {
  MAX_CPP_CODE_BYTES,
  type ConstraintRevisionItem,
  type StudentLabDetail,
} from '../../types/lab';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import type { StudentSubmissionSummary, StudentSubmissionView } from '../../types/submission';
import { generateIdempotencyKey } from '../../utils/idempotency';
import { SafeMarkdown } from '../../utils/safe-markdown';
import { formatDateTimeVi, formatKilobytes, utf8ByteLength } from '../../utils/utf8';
import styles from './StudentLabSolvePage.module.css';

interface StudentLabSolvePageProps {
  labId: string;
}

type LeftTab = 'statement' | 'constraints' | 'history';

export function StudentLabSolvePage({ labId }: StudentLabSolvePageProps) {
  const api = useApiClient();
  const { session, logout, setExpiredMessage } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [lab, setLab] = useState<StudentLabDetail | null>(null);
  const [constraintRevisions, setConstraintRevisions] = useState<ConstraintRevisionItem[]>([]);
  const [constraintsUpdatedAt, setConstraintsUpdatedAt] = useState<string | null>(null);
  const [history, setHistory] = useState<StudentSubmissionSummary[]>([]);
  const [activeSub, setActiveSub] = useState<StudentSubmissionView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadProblem, setLoadProblem] = useState<Rfc9457ProblemDetails | null>(null);

  const [leftTab, setLeftTab] = useState<LeftTab>('statement');
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitProblem, setSubmitProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const [sourceCache, setSourceCache] = useState<{ submissionId: string; code: string } | null>(
    null,
  );
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceProblem, setSourceProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [activeCodeLine, setActiveCodeLine] = useState<number | null>(null);

  const [openAppealFindingId, setOpenAppealFindingId] = useState<string | null>(null);
  const [appealDrafts, setAppealDrafts] = useState<Record<string, string>>({});
  const [appealTouched, setAppealTouched] = useState<Record<string, boolean>>({});
  const [appealSubmittingId, setAppealSubmittingId] = useState<string | null>(null);
  const [appealProblem, setAppealProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [appealNotice, setAppealNotice] = useState<string | null>(null);
  const [streamFallbackSubId, setStreamFallbackSubId] = useState<string | null>(null);
  const [liveStreamActive, setLiveStreamActive] = useState(false);

  const codeDialogRef = useRef<HTMLDialogElement | null>(null);
  const sourceRequestSeqRef = useRef(0);
  const appealInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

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

  const loadLabAndHistory = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setLoadProblem(null);
    try {
      const [labDetail, subList, revRes] = await Promise.all([
        api.getStudentLab(session.accessToken, labId),
        api.listMySubmissions(session.accessToken, labId),
        api.listLabConstraintRevisions
          ? api.listLabConstraintRevisions(session.accessToken, labId).catch(() => null)
          : Promise.resolve(null),
      ]);
      setLab(labDetail);
      setConstraintRevisions(revRes?.revisions ?? []);
      setConstraintsUpdatedAt(
        revRes?.constraintsUpdatedAt ?? labDetail.constraintsUpdatedAt ?? null,
      );
      setHistory(subList.items);
      if (subList.items.length > 0) {
        const latestDetail = await api.getStudentSubmission(
          session.accessToken,
          subList.items[0].id,
        );
        setActiveSub(latestDetail);
      } else {
        setActiveSub(null);
      }
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setLoadProblem(err.problem);
      }
    } finally {
      setLoading(false);
    }
  }, [api, handleAuthError, labId, session]);

  useEffect(() => {
    void loadLabAndHistory();
  }, [loadLabAndHistory]);

  const activeSubId = activeSub?.id ?? null;
  const isActiveSubInProgress = activeSub?.status === 'QUEUED' || activeSub?.status === 'JUDGING';

  // D4: Realtime SSE stream while submission is QUEUED or JUDGING (with automatic polling fallback)
  useEffect(() => {
    if (!session || !activeSubId || !isActiveSubInProgress) {
      setLiveStreamActive(false);
      return;
    }
    if (!api.subscribeSubmissionEvents || streamFallbackSubId === activeSubId) {
      setLiveStreamActive(false);
      return;
    }

    let cancelled = false;
    setLiveStreamActive(true);

    const refreshHistory = async () => {
      try {
        const refreshedList = await api.listMySubmissions(session.accessToken, labId);
        if (!cancelled) {
          setHistory(refreshedList.items);
        }
      } catch {
        // Ignore non-fatal history list refresh failures during SSE transition
      }
    };

    const subscription = api.subscribeSubmissionEvents(session.accessToken, activeSubId, {
      onUpdate: (updated) => {
        if (cancelled) return;
        setActiveSub(updated);
        if (updated.status === 'COMPLETED' || updated.status === 'JUDGE_ERROR') {
          setLiveStreamActive(false);
          void refreshHistory();
        }
      },
      onDone: (finalSub) => {
        if (cancelled) return;
        setActiveSub(finalSub);
        setLiveStreamActive(false);
        void refreshHistory();
      },
      onError: (err) => {
        if (cancelled) return;
        setLiveStreamActive(false);
        if (isApiError(err) && handleAuthError(err.status)) {
          return;
        }
        // Automatically degrade to 1.2s polling fallback without blocking the student
        setStreamFallbackSubId(activeSubId);
      },
    });

    return () => {
      cancelled = true;
      setLiveStreamActive(false);
      subscription.close();
    };
  }, [
    activeSubId,
    api,
    handleAuthError,
    isActiveSubInProgress,
    labId,
    session,
    streamFallbackSubId,
  ]);

  // Fallback polling when SSE is unavailable or disconnected before terminal state
  useEffect(() => {
    if (!session || !activeSub || !isActiveSubInProgress) return;
    if (api.subscribeSubmissionEvents && streamFallbackSubId !== activeSub.id) return;

    const pollIntervalMs = api.mode === 'http' ? 1200 : 500;
    const timer = window.setTimeout(async () => {
      try {
        const updated = await api.getStudentSubmission(session.accessToken, activeSub.id);
        setActiveSub(updated);
        const refreshedList = await api.listMySubmissions(session.accessToken, labId);
        setHistory(refreshedList.items);
      } catch (err) {
        if (isApiError(err)) {
          handleAuthError(err.status);
        }
      }
    }, pollIntervalMs);

    return () => window.clearTimeout(timer);
  }, [activeSub, api, handleAuthError, isActiveSubInProgress, labId, session, streamFallbackSubId]);

  const byteCount = utf8ByteLength(code);
  const maxBytes = lab?.maxCodeBytes ?? MAX_CPP_CODE_BYTES;
  const isOverLimit = byteCount > maxBytes;
  const isNotYetOpen = lab?.openedAt ? Date.now() < new Date(lab.openedAt).getTime() : false;
  const isDeadlinePassed = lab ? Date.now() > new Date(lab.deadline).getTime() : false;

  const clientCodeError = (() => {
    if (!codeTouched && !submitAttempted) return null;
    if (!code.trim()) return 'Vui lòng dán hoặc tải lên mã nguồn C++17 trước khi nộp.';
    if (isOverLimit) {
      return `Mã nguồn vượt quá giới hạn 64 KB (${formatKilobytes(byteCount)} / 64.00 KB).`;
    }
    return null;
  })();

  const handleCodeChange = (nextCode: string) => {
    setCode(nextCode);
    // Reset idempotency key when code changes so retry key matches exact payload fingerprint
    setPendingKey(null);
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    handleCodeChange(text);
    setCodeTouched(true);
  };

  const submitWithKey = async (reuseKey: string | null) => {
    if (!session || !lab) return;
    setSubmitAttempted(true);
    if (!code.trim() || isOverLimit || isNotYetOpen || isDeadlinePassed) return;

    const idempotencyKey = reuseKey ?? generateIdempotencyKey();
    setPendingKey(idempotencyKey);
    setSubmitting(true);
    setSubmitProblem(null);

    try {
      const accepted = await api.createSubmission(
        session.accessToken,
        lab.id,
        { code },
        idempotencyKey,
      );
      setPendingKey(null);
      const [detail, listRes] = await Promise.all([
        api.getStudentSubmission(session.accessToken, accepted.id),
        api.listMySubmissions(session.accessToken, lab.id),
      ]);
      setStreamFallbackSubId(null);
      setActiveSub(detail);
      setHistory(listRes.items);
      pushToast('Đã gửi bài nộp mới — hệ thống đang chấm test.', 'success');
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setSubmitProblem(err.problem);
        // Keep pendingKey on network/5xx errors so "Thử gửi lại" reuses the exact Idempotency-Key
        if (err.status >= 400 && err.status < 500) {
          setPendingKey(null);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitForm = async (event: React.FormEvent) => {
    event.preventDefault();
    await submitWithKey(pendingKey);
  };

  const selectSubmission = async (submissionId: string) => {
    if (!session) return;
    try {
      const detail = await api.getStudentSubmission(session.accessToken, submissionId);
      setStreamFallbackSubId(null);
      setActiveSub(detail);
      setSourceProblem(null);
      setActiveCodeLine(null);
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setSubmitProblem(err.problem);
      }
    }
  };

  // Light-dismiss fallback for browsers without native <dialog closedby="any"> (e.g., Safari)
  useEffect(() => {
    const dialog = codeDialogRef.current;
    if (!dialog || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [loading, lab]);

  const displayedSubmittedCode =
    activeSub && activeSub.code.trim().length > 0
      ? activeSub.code
      : activeSub && sourceCache?.submissionId === activeSub.id
        ? sourceCache.code
        : null;

  const canViewSubmittedCode = Boolean(
    activeSub && (activeSub.code.trim().length > 0 || api.getSubmissionSource),
  );

  const publishedEvidenceLines = activeSub?.publishedGrade
    ? Array.from(
        new Set(
          activeSub.publishedGrade.confirmedDeductions.flatMap((ded) =>
            ded.evidence && ded.evidence.length > 0
              ? ded.evidence.map((ev) => ev.line)
              : ded.evidenceLines,
          ),
        ),
      )
    : [];

  const openSubmittedCodeModal = async (focusLine: number | null = null) => {
    if (!session || !activeSub) return;
    setActiveCodeLine(focusLine);
    setSourceProblem(null);

    const dialog = codeDialogRef.current;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }

    if (
      activeSub.code.trim().length > 0 ||
      (sourceCache && sourceCache.submissionId === activeSub.id)
    ) {
      return;
    }

    if (!api.getSubmissionSource) {
      return;
    }

    const requestSeq = ++sourceRequestSeqRef.current;
    const targetSubId = activeSub.id;
    setSourceLoading(true);
    try {
      const res = await api.getSubmissionSource(session.accessToken, targetSubId);
      if (sourceRequestSeqRef.current !== requestSeq) return;
      setSourceCache({ submissionId: res.submissionId, code: res.code });
    } catch (err) {
      if (sourceRequestSeqRef.current !== requestSeq) return;
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setSourceProblem(err.problem);
      }
    } finally {
      if (sourceRequestSeqRef.current === requestSeq) {
        setSourceLoading(false);
      }
    }
  };

  const closeSubmittedCodeModal = () => {
    const dialog = codeDialogRef.current;
    if (dialog) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
    setActiveCodeLine(null);
  };

  const handleAppealSubmit = async (
    event: React.FormEvent,
    findingId: string,
    constraintCode: string,
  ) => {
    event.preventDefault();
    if (!session || !activeSub || !api.submitGradeAppeal) return;
    setAppealTouched((prev) => ({ ...prev, [findingId]: true }));
    setAppealProblem(null);
    setAppealNotice(null);

    const reason = (appealDrafts[findingId] ?? '').trim();
    if (reason.length === 0) {
      appealInputRefs.current[findingId]?.focus();
      return;
    }

    setAppealSubmittingId(findingId);
    try {
      await api.submitGradeAppeal(
        session.accessToken,
        activeSub.labId,
        activeSub.id,
        findingId,
        reason,
      );
      const refreshed = await api.getStudentSubmission(session.accessToken, activeSub.id);
      setActiveSub(refreshed);
      setOpenAppealFindingId(null);
      setAppealDrafts((prev) => ({ ...prev, [findingId]: '' }));
      setAppealTouched((prev) => ({ ...prev, [findingId]: false }));
      setAppealNotice(
        `Đã gửi khiếu nại cho khoản trừ ${constraintCode}. Trợ giảng sẽ xem xét và phản hồi kèm lý do.`,
      );
      pushToast(`Đã gửi khiếu nại ${constraintCode} tới Trợ giảng.`, 'success');
    } catch (err) {
      if (isApiError(err)) {
        if (handleAuthError(err.status)) return;
        setAppealProblem(err.problem);
      }
    } finally {
      setAppealSubmittingId(null);
    }
  };

  if (loading) {
    return (
      <div className="container-wide">
        <LoadingPanel message="Đang tải đề bài Lab và lịch sử bài nộp..." />
      </div>
    );
  }

  if (loadProblem && (loadProblem.status === 403 || loadProblem.status === 404)) {
    return <ForbiddenPanel status={loadProblem.status} message={loadProblem.detail} />;
  }

  if (loadProblem || !lab) {
    return (
      <div className="container-page">
        {loadProblem && <ProblemBanner problem={loadProblem} onRetry={loadLabAndHistory} />}
      </div>
    );
  }

  return (
    <div className="container-wide space-y-3.5">
      {/* Compact Lab IDE Header (Draft 03) */}
      <header className="rounded-md border border-line-subtle bg-surface px-4 py-3.5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Link
                to="/student/labs"
                className="inline-flex items-center gap-1 font-semibold text-ink-muted hover:text-brand-600"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Danh sách bài Lab
              </Link>
              <span className="text-ink-muted" aria-hidden="true">
                /
              </span>
              <Badge variant="brand" className="mono">
                Lớp {lab.classCode}
              </Badge>
            </div>
            <h1
              id="main-content"
              tabIndex={-1}
              className="m-0 text-xl font-bold tracking-tight text-ink-primary sm:text-2xl"
            >
              {lab.title}
            </h1>
            <div className="field-hint mono flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                Mở bài: {formatDateTimeVi(lab.openedAt)}
              </span>
              <span>•</span>
              <span>Hạn nộp: {formatDateTimeVi(lab.deadline)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="neutral" className="mono">
              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
              {lab.cpuTimeLimitSec}s CPU
            </Badge>
            <Badge variant="neutral" className="mono">
              <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
              {lab.memoryLimitMb} MB RAM
            </Badge>
            <Badge variant="neutral" className="mono">
              64 KB · C++17
            </Badge>
            {isNotYetOpen ? (
              <Badge variant="warn" className="mono">
                Chưa tới giờ mở bài
              </Badge>
            ) : isDeadlinePassed ? (
              <Badge variant="fail" className="mono">
                Đã hết hạn nộp
              </Badge>
            ) : (
              <Badge variant="pass" className="mono">
                Đang mở nộp bài
              </Badge>
            )}
          </div>
        </div>
      </header>

      <div className={styles.split}>
        {/* Left Pane: Statement, Sample Tests, Public Constraints + FAQ-07 History, Submission History */}
        <section className={`card ${styles.pane}`} aria-label="Thông tin bài Lab">
          <div className="tablist" role="tablist" aria-label="Mục bài Lab">
            <button
              type="button"
              role="tab"
              className="tab-btn text-sm"
              aria-selected={leftTab === 'statement'}
              onClick={() => setLeftTab('statement')}
            >
              Đề bài &amp; Ví dụ
            </button>
            <button
              type="button"
              role="tab"
              className="tab-btn text-sm"
              aria-selected={leftTab === 'constraints'}
              onClick={() => setLeftTab('constraints')}
            >
              Ràng buộc ({lab.constraints.length})
            </button>
            <button
              type="button"
              role="tab"
              className="tab-btn text-sm"
              aria-selected={leftTab === 'history'}
              onClick={() => setLeftTab('history')}
            >
              Lịch sử nộp ({history.length})
            </button>
          </div>

          {leftTab === 'statement' && (
            <div role="tabpanel" className="space-y-4">
              <SafeMarkdown content={lab.statement} />

              {lab.sampleTests.length > 0 && (
                <div className="space-y-3 border-t border-line-subtle pt-4">
                  <h3 className="m-0 text-sm font-bold uppercase tracking-wide text-ink-secondary">
                    Ví dụ minh họa (Sample thuộc đề bài)
                  </h3>
                  <div className="grid gap-3">
                    {lab.sampleTests.map((st) => (
                      <div
                        key={st.ordinal}
                        className="rounded-md border border-line-subtle bg-subtle/40 p-3"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="mono text-xs font-bold uppercase tracking-wide text-ink-secondary">
                            TEST MẪU #{st.ordinal}
                          </span>
                          <CopyButton
                            value={st.input}
                            label="Chép Input"
                            ariaLabel={`Sao chép Sample #${st.ordinal} Input`}
                            toastMessage={`Đã sao chép Input mẫu #${st.ordinal}`}
                          />
                        </div>
                        <div className={styles.sampleGrid}>
                          <div className={styles.sampleBox}>
                            <strong className="text-xs font-semibold text-ink-secondary">
                              Sample #{st.ordinal} — Input
                            </strong>
                            <pre className={`${styles.samplePre} mono`}>{st.input}</pre>
                          </div>
                          <div className={styles.sampleBox}>
                            <strong className="text-xs font-semibold text-ink-secondary">
                              Sample #{st.ordinal} — Output
                            </strong>
                            <pre className={`${styles.samplePre} mono`}>{st.expectedOutput}</pre>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {leftTab === 'constraints' && (
            <div role="tabpanel" className="space-y-3">
              <p className="field-hint m-0">
                Các ràng buộc kỹ thuật và mức trừ tối đa do Trợ giảng công bố trước khi nộp bài.
              </p>
              {constraintsUpdatedAt && (
                <div className="rounded-sm border border-line-subtle bg-subtle px-3 py-2 text-xs text-ink-secondary">
                  <span className="mono">
                    Ngày sửa ràng buộc gần nhất (<code>FAQ-07</code>):{' '}
                    <strong className="text-ink-primary">
                      {formatDateTimeVi(constraintsUpdatedAt)}
                    </strong>
                  </span>
                </div>
              )}
              {lab.constraints.length === 0 ? (
                <EmptyPanel
                  title="Không có ràng buộc phụ"
                  description="Bài Lab này chỉ chấm theo kết quả test."
                />
              ) : (
                <ul className="m-0 grid list-none gap-2.5 p-0">
                  {lab.constraints.map((c) => (
                    <li
                      key={c.id}
                      className="rounded-md border border-line-subtle bg-surface p-3.5 shadow-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong className="mono text-sm text-ink-primary">{c.code}</strong>
                        <Badge variant="warn" className="mono">
                          Trừ tối đa: -{c.deduction} điểm
                        </Badge>
                      </div>
                      <p className="mb-0 mt-1.5 text-sm text-ink-secondary">{c.description}</p>
                    </li>
                  ))}
                </ul>
              )}

              {constraintRevisions.length > 0 && (
                <details open className="rounded-md border border-line-subtle bg-subtle/40 p-3.5">
                  <summary className="cursor-pointer text-sm font-bold text-ink-primary">
                    Lịch sử sửa ràng buộc ({constraintRevisions.length}) — đối chiếu theo FAQ-07
                  </summary>
                  <ul className="mb-0 mt-3 grid list-none gap-2.5 p-0">
                    {constraintRevisions.map((rev) => (
                      <li
                        key={rev.id}
                        className="border-t border-dashed border-line-subtle pt-2.5 text-xs sm:text-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong className="mono text-ink-primary">
                            {rev.constraintCode} —{' '}
                            {rev.action === 'DELETE'
                              ? 'ĐÃ XÓA'
                              : rev.action === 'CREATE'
                                ? 'THÊM TRƯỚC MỞ'
                                : 'CẬP NHẬT'}
                          </strong>
                          <span className="field-hint mono">{formatDateTimeVi(rev.createdAt)}</span>
                        </div>
                        <div className="mono mt-0.5 text-ink-secondary">
                          Mức trừ: -{rev.previousDeduction}đ &rarr; -{rev.newDeduction}đ
                        </div>
                        {rev.previousText && (
                          <div className="field-hint mt-0.5">
                            <strong>Trước:</strong> {rev.previousText}
                          </div>
                        )}
                        {rev.newText && (
                          <div className="mt-0.5 text-ink-primary">
                            <strong>Sau:</strong> {rev.newText}
                          </div>
                        )}
                        {rev.reason && (
                          <div className="field-hint mt-0.5">
                            <strong>Lý do TA:</strong> {rev.reason}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {leftTab === 'history' && (
            <div role="tabpanel">
              {history.length === 0 ? (
                <EmptyPanel
                  title="Chưa có bài nộp nào"
                  description="Dán mã nguồn C++17 hoặc tải file .cpp ở cột bên phải để nộp bài đầu tiên."
                />
              ) : (
                <div
                  className={tableStyles.wrapper}
                  tabIndex={0}
                  role="region"
                  aria-labelledby="stu-hist-cap"
                >
                  <table className={tableStyles.table}>
                    <caption id="stu-hist-cap">
                      Lịch sử nộp bài ({history.length}) — Bài hợp lệ mới nhất trước hạn được tính
                      điểm (FAQ-04)
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Mã bài</th>
                        <th scope="col">Thời gian</th>
                        <th scope="col">Kết quả test</th>
                        <th scope="col">Ghi chú</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((sub) => (
                        <tr
                          key={sub.id}
                          className={activeSub?.id === sub.id ? styles.activeHistoryRow : undefined}
                        >
                          <th scope="row" className="mono">
                            <button
                              type="button"
                              className="btn !px-2.5 !py-1 text-xs"
                              onClick={() => void selectSubmission(sub.id)}
                            >
                              {sub.id}
                            </button>
                          </th>
                          <td data-label="Thời gian" className="mono text-xs">
                            {formatDateTimeVi(sub.submittedAt)}
                          </td>
                          <td data-label="Kết quả test">
                            {sub.overallVerdict ? (
                              <JudgeVerdictBadge
                                verdict={sub.overallVerdict}
                                labelSuffix={`(${sub.passedTests}/${sub.totalTests})`}
                              />
                            ) : (
                              <PipelineStatusBadge status={sub.status} />
                            )}
                          </td>
                          <td data-label="Ghi chú">
                            {sub.isCountedForGrade ? (
                              <Badge variant="brand">★ Bài tính điểm</Badge>
                            ) : (
                              <span className="field-hint">Bản cũ</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right Pane: C++17 IDE CodeEditor + Live Verdict Tracker */}
        <div className={`${styles.pane} grid gap-4`}>
          <section className="card space-y-3.5" aria-labelledby="submit-cpp-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="submit-cpp-heading"
                className="m-0 flex items-center gap-2 text-base font-bold text-ink-primary"
              >
                <FileCode2 className="h-4 w-4 text-brand-600" aria-hidden="true" />
                Nộp mã nguồn C++17
              </h2>
              <label className="btn cursor-pointer !py-1.5 text-xs">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                Tải file .cpp
                <input
                  type="file"
                  accept=".cpp,.cc,.cxx,.h,.hpp,text/plain"
                  onChange={handleFileUpload}
                  className="sr-only"
                />
              </label>
            </div>

            <div className="notice-box flex items-start gap-2.5 text-xs sm:text-sm">
              <ShieldCheck
                className="mt-0.5 h-4 w-4 shrink-0 text-status-info-text"
                aria-hidden="true"
              />
              <div>
                <strong>Thông báo minh bạch kiểm tra (FAQ-06):</strong>
                <ul className="mb-0 mt-1 space-y-0.5 pl-4">
                  <li>
                    Bài nộp đạt <code>AC</code> được kiểm tra ràng buộc bằng{' '}
                    <strong>quy tắc cứng (AST)</strong> và <strong>mô hình ngôn ngữ (LLM)</strong>.
                  </li>
                  <li>
                    Mô hình chỉ nhận <strong>đề bài, danh sách ràng buộc và mã nguồn</strong> đã
                    lược bỏ toàn bộ comment, tên sinh viên và MSSV.
                  </li>
                  <li>
                    Mô hình <strong>không quyết định điểm số</strong> — mọi khoản trừ điểm đều do{' '}
                    <strong>Trợ giảng (TA)</strong> trực tiếp xem xét và xác nhận trước khi công bố
                    (Publish).
                  </li>
                </ul>
              </div>
            </div>

            {submitProblem && (
              <ProblemBanner
                problem={submitProblem}
                onRetry={pendingKey ? () => void submitWithKey(pendingKey) : undefined}
                retryLabel="Thử gửi lại (giữ nguyên Idempotency-Key)"
              />
            )}

            <form onSubmit={handleSubmitForm} noValidate className="space-y-3">
              <div>
                <CodeEditor
                  id="cpp-source-input"
                  label="Mã nguồn C++17 (g++ -std=c++17 -O2)"
                  value={code}
                  onChange={handleCodeChange}
                  onBlur={() => setCodeTouched(true)}
                  onShortcutSubmit={() => {
                    if (!submitting && !isOverLimit && !isNotYetOpen && !isDeadlinePassed) {
                      void submitWithKey(pendingKey);
                    }
                  }}
                  byteCount={byteCount}
                  maxBytes={maxBytes}
                  isOverLimit={isOverLimit}
                  invalid={Boolean(clientCodeError)}
                  sizeHintId="cpp-size-hint"
                  describedBy="cpp-size-hint cpp-source-error"
                  placeholder="#include <iostream>&#10;int main() {&#10;  return 0;&#10;}"
                  disabled={submitting}
                />
                {clientCodeError && (
                  <span id="cpp-source-error" className="field-error mt-1.5 block">
                    {clientCodeError}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting || isOverLimit || isNotYetOpen || isDeadlinePassed}
                  aria-busy={submitting}
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {submitting
                    ? 'Đang gửi bài...'
                    : isNotYetOpen
                      ? 'Chưa tới giờ mở bài'
                      : 'Nộp bài C++17'}
                </button>
                <span className="text-xs text-ink-muted">
                  Tự động bảo vệ chống nộp trùng (Idempotency-Key)
                </span>
              </div>
            </form>
          </section>

          <section className="card space-y-3" aria-labelledby="latest-result-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="latest-result-heading" className="m-0 text-base font-bold text-ink-primary">
                Theo dõi kết quả chấm test
              </h2>
              {isActiveSubInProgress && (
                <Badge variant="info">
                  <span
                    className="h-2 w-2 animate-pulse rounded-full bg-current"
                    aria-hidden="true"
                  />
                  {liveStreamActive
                    ? 'Đang nhận trạng thái & verdict trực tiếp qua SSE...'
                    : 'Đang tự động cập nhật trạng thái chấm bài...'}
                </Badge>
              )}
            </div>

            {!activeSub ? (
              <p className="field-hint m-0">
                Bạn chưa có bài nộp nào cho bài Lab này. Sau khi nộp, kết quả từng test sẽ tự động
                cập nhật tại đây.
              </p>
            ) : (
              <div role="status" aria-live="polite" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-line-subtle bg-subtle/50 px-3.5 py-2.5">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="mono text-sm text-ink-primary">{activeSub.id}</strong>
                      <CopyButton
                        value={activeSub.id}
                        ariaLabel={`Sao chép mã bài nộp ${activeSub.id}`}
                        toastMessage={`Đã sao chép ${activeSub.id}`}
                      />
                      {activeSub.isCountedForGrade && (
                        <Badge variant="brand">★ Bài đang tính điểm (FAQ-04)</Badge>
                      )}
                    </div>
                    <div className="field-hint mono text-xs">
                      Nộp lúc: {formatDateTimeVi(activeSub.submittedAt)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <PipelineStatusBadge status={activeSub.status} />
                    {activeSub.overallVerdict && (
                      <JudgeVerdictBadge
                        verdict={activeSub.overallVerdict}
                        labelSuffix={`(${activeSub.passedTests}/${activeSub.totalTests})`}
                      />
                    )}
                  </div>
                </div>

                {activeSub.status === 'COMPLETED' && (
                  <>
                    {activeSub.maxTimeMs !== null && activeSub.maxMemoryKb !== null && (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <Badge variant="neutral" className="mono">
                          Thời gian tối đa: {activeSub.maxTimeMs} ms
                        </Badge>
                        <Badge variant="neutral" className="mono">
                          Bộ nhớ tối đa: {(activeSub.maxMemoryKb / 1024).toFixed(2)} MB
                        </Badge>
                      </div>
                    )}

                    {activeSub.compileOutput && (
                      <pre className="mono m-0 overflow-x-auto rounded-sm border border-status-compile-border bg-status-compile-bg p-3 text-xs text-status-compile-text">
                        {activeSub.compileOutput}
                      </pre>
                    )}

                    {activeSub.testVerdicts.length > 0 && (
                      <div className={styles.testChips} aria-label="Kết quả từng test case">
                        {activeSub.testVerdicts.map((tv) => (
                          <JudgeVerdictBadge
                            key={tv.ordinal}
                            verdict={tv.verdict}
                            labelSuffix={`T${tv.ordinal}${tv.timeMs !== undefined ? ` (${tv.timeMs}ms)` : ''}`}
                          />
                        ))}
                      </div>
                    )}

                    <p className="field-hint m-0 text-xs">
                      Chi tiết dữ liệu vào/ra của từng test được ẩn theo quy định (
                      <code>FAQ-02</code>).
                    </p>

                    {!activeSub.publishedGrade ? (
                      <div className="notice-box text-xs sm:text-sm">
                        Kết quả soát ràng buộc kỹ thuật và điểm chính thức sẽ chỉ hiển thị sau khi
                        Trợ giảng xem xét và công bố bảng điểm (<code>FAQ-08</code>).
                      </div>
                    ) : (
                      <div
                        className="grid gap-2.5 rounded-md border border-line-subtle bg-subtle/60 p-4"
                        aria-label="Kết quả điểm chính thức sau công bố"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong className="text-sm text-ink-primary">
                            Điểm chính thức (Đã công bố — FAQ-08, FAQ-11)
                          </strong>
                          <span className="mono rounded-md border border-brand-600/30 bg-brand-soft px-2.5 py-1 text-base font-bold text-brand-700">
                            {activeSub.publishedGrade.finalScore} / 10 điểm
                          </span>
                        </div>
                        <div className="field-hint mono text-xs">
                          Điểm gốc: {activeSub.publishedGrade.rawScore} • Tổng trừ: -
                          {activeSub.publishedGrade.totalDeductions}
                          {activeSub.publishedGrade.manualScore !== null &&
                          activeSub.publishedGrade.manualScore !== undefined
                            ? ' • Áp dụng điểm chỉnh tay của TA'
                            : ''}{' '}
                          • Công bố lúc: {formatDateTimeVi(activeSub.publishedGrade.publishedAt)}
                        </div>
                        {activeSub.publishedGrade.manualScore !== null &&
                          activeSub.publishedGrade.manualScore !== undefined && (
                            <div
                              className="notice-box"
                              style={{ fontSize: '0.86rem', display: 'grid', gap: '0.2rem' }}
                              aria-label="Thông tin điểm chỉnh tay của Trợ giảng"
                            >
                              <strong>
                                Điểm chỉnh tay của Trợ giảng (FAQ-04 / FAQ-12):{' '}
                                <span className="mono">
                                  {activeSub.publishedGrade.manualScore} / 10 điểm
                                </span>
                              </strong>
                              {activeSub.publishedGrade.manualScoreReason && (
                                <div>
                                  <strong>Lý do của TA:</strong>{' '}
                                  {activeSub.publishedGrade.manualScoreReason}
                                </div>
                              )}
                            </div>
                          )}
                        {(() => {
                          const appealDeadlineMs =
                            Date.parse(activeSub.publishedGrade.publishedAt) +
                            7 * 24 * 60 * 60 * 1000;
                          const isAppealWindowOpen = Date.now() <= appealDeadlineMs;
                          const allAppeals = activeSub.publishedGrade.appeals ?? [];
                          const appealByFindingId = new Map(
                            allAppeals.map((a) => [a.findingId, a]),
                          );
                          const acceptedAppeals = allAppeals.filter((a) => a.status === 'ACCEPTED');
                          const hasManualScoreOverride =
                            activeSub.publishedGrade.manualScore !== null &&
                            activeSub.publishedGrade.manualScore !== undefined;
                          const scoreAdjustments = activeSub.publishedGrade.scoreAdjustments ?? [];
                          const canAppealSubmission = Boolean(
                            activeSub.isCountedForGrade &&
                            activeSub.overallVerdict === 'AC' &&
                            !hasManualScoreOverride &&
                            api.submitGradeAppeal,
                          );

                          return (
                            <>
                              <div className="field-hint">
                                Hạn khiếu nại khoản trừ (7 ngày — <code>FAQ-13</code>,{' '}
                                <code>FAQ-14</code>):{' '}
                                <span className="mono">
                                  {formatDateTimeVi(new Date(appealDeadlineMs).toISOString())}
                                </span>
                                {isAppealWindowOpen ? '' : ' (Đã hết hạn khiếu nại)'}
                              </div>

                              {appealProblem && <ProblemBanner problem={appealProblem} />}
                              {appealNotice && (
                                <div className="notice-box" role="status">
                                  {appealNotice}
                                </div>
                              )}

                              {activeSub.publishedGrade.confirmedDeductions.length === 0 ? (
                                <div style={{ fontSize: '0.88rem' }}>
                                  Không có khoản trừ ràng buộc nào được áp dụng cho bài nộp này.
                                </div>
                              ) : (
                                <ul
                                  style={{
                                    listStyle: 'none',
                                    padding: 0,
                                    margin: 0,
                                    display: 'grid',
                                    gap: '0.6rem',
                                  }}
                                >
                                  {activeSub.publishedGrade.confirmedDeductions.map((ded) => {
                                    const findingId = ded.findingId;
                                    const existingAppeal = findingId
                                      ? appealByFindingId.get(findingId)
                                      : undefined;
                                    const isFormOpen =
                                      Boolean(findingId) && openAppealFindingId === findingId;
                                    const draftValue = findingId
                                      ? (appealDrafts[findingId] ?? '')
                                      : '';
                                    const isInvalid = Boolean(
                                      findingId &&
                                      appealTouched[findingId] &&
                                      draftValue.trim().length === 0,
                                    );
                                    const hintId = `appeal-hint-${ded.constraintCode}`;
                                    const errId = `appeal-err-${ded.constraintCode}`;

                                    return (
                                      <li
                                        key={findingId ?? ded.constraintCode}
                                        style={{
                                          border: '1px solid var(--status-warn-border)',
                                          background: 'var(--status-warn-bg)',
                                          color: 'var(--status-warn-text)',
                                          borderRadius: 'var(--radius-sm)',
                                          padding: '0.6rem 0.75rem',
                                          fontSize: '0.86rem',
                                          display: 'grid',
                                          gap: '0.35rem',
                                        }}
                                      >
                                        <div
                                          style={{
                                            display: 'flex',
                                            justifyContent: 'space-between',
                                            gap: '0.5rem',
                                            flexWrap: 'wrap',
                                          }}
                                        >
                                          <strong className="mono">{ded.constraintCode}</strong>
                                          <strong className="mono">-{ded.deduction} điểm</strong>
                                        </div>
                                        <div>{ded.description}</div>
                                        {ded.evidence && ded.evidence.length > 0 ? (
                                          <div
                                            style={{
                                              display: 'flex',
                                              flexWrap: 'wrap',
                                              gap: '0.35rem',
                                              alignItems: 'center',
                                            }}
                                          >
                                            <span className="mono" style={{ fontSize: '0.8rem' }}>
                                              Bằng chứng:
                                            </span>
                                            {ded.evidence.map((ev, evIdx) => (
                                              <button
                                                key={`${ded.constraintCode}-${ev.line}-${evIdx}`}
                                                type="button"
                                                className="btn mono"
                                                style={{
                                                  padding: '0.15rem 0.45rem',
                                                  fontSize: '0.78rem',
                                                }}
                                                onClick={() => void openSubmittedCodeModal(ev.line)}
                                              >
                                                Dòng {ev.line}: {ev.text}
                                              </button>
                                            ))}
                                          </div>
                                        ) : ded.evidenceLines.length > 0 ? (
                                          <div className="mono" style={{ fontSize: '0.8rem' }}>
                                            Dòng bằng chứng: {ded.evidenceLines.join(', ')}
                                          </div>
                                        ) : null}
                                        {ded.taNote && (
                                          <div>
                                            <strong>Ghi chú TA:</strong> {ded.taNote}
                                          </div>
                                        )}

                                        {existingAppeal ? (
                                          <div
                                            style={{
                                              marginTop: '0.25rem',
                                              padding: '0.5rem 0.65rem',
                                              borderRadius: 'var(--radius-sm)',
                                              background: 'var(--bg-surface)',
                                              color: 'var(--text-primary)',
                                              border: '1px solid var(--border-subtle)',
                                              display: 'grid',
                                              gap: '0.25rem',
                                            }}
                                          >
                                            <div>
                                              <strong>Trạng thái khiếu nại:</strong>{' '}
                                              {existingAppeal.status === 'PENDING'
                                                ? 'Đang chờ TA xem xét'
                                                : existingAppeal.status === 'REJECTED'
                                                  ? 'Bị bác (không thể mở lại — FAQ-14)'
                                                  : 'Đã chấp nhận'}
                                            </div>
                                            <div>
                                              <strong>Giải trình của bạn:</strong>{' '}
                                              {existingAppeal.studentReason}
                                            </div>
                                            {existingAppeal.taDecisionReason && (
                                              <div>
                                                <strong>Phản hồi của TA:</strong>{' '}
                                                {existingAppeal.taDecisionReason}
                                              </div>
                                            )}
                                            {existingAppeal.status !== 'PENDING' && (
                                              <div className="field-hint">
                                                Người quyết định:{' '}
                                                <strong>
                                                  {existingAppeal.resolvedByName ??
                                                    existingAppeal.resolvedBy ??
                                                    'TA'}
                                                </strong>{' '}
                                                • Lúc:{' '}
                                                {existingAppeal.resolvedAt
                                                  ? formatDateTimeVi(existingAppeal.resolvedAt)
                                                  : '—'}
                                              </div>
                                            )}
                                          </div>
                                        ) : canAppealSubmission && findingId ? (
                                          isAppealWindowOpen ? (
                                            <div style={{ marginTop: '0.25rem' }}>
                                              {!isFormOpen ? (
                                                <button
                                                  type="button"
                                                  className="btn"
                                                  onClick={() => {
                                                    setOpenAppealFindingId(findingId);
                                                    setAppealProblem(null);
                                                  }}
                                                >
                                                  Khiếu nại khoản trừ {ded.constraintCode}
                                                </button>
                                              ) : (
                                                <form
                                                  onSubmit={(e) =>
                                                    void handleAppealSubmit(
                                                      e,
                                                      findingId,
                                                      ded.constraintCode,
                                                    )
                                                  }
                                                  noValidate
                                                  style={{
                                                    padding: '0.6rem 0.7rem',
                                                    borderRadius: 'var(--radius-sm)',
                                                    background: 'var(--bg-surface)',
                                                    color: 'var(--text-primary)',
                                                    border: '1px solid var(--border-subtle)',
                                                    display: 'grid',
                                                    gap: '0.45rem',
                                                  }}
                                                >
                                                  <div
                                                    className="field"
                                                    style={{ marginBottom: 0 }}
                                                  >
                                                    <label htmlFor={`appeal-reason-${findingId}`}>
                                                      Giải trình khiếu nại {ded.constraintCode}{' '}
                                                      (FAQ-13)
                                                    </label>
                                                    <span id={hintId} className="field-hint">
                                                      Nhập ít nhất một câu giải thích vì sao bài làm
                                                      không vi phạm ràng buộc này (mỗi khoản trừ chỉ
                                                      được khiếu nại 1 lần — FAQ-14).
                                                    </span>
                                                    <textarea
                                                      ref={(el) => {
                                                        appealInputRefs.current[findingId] = el;
                                                      }}
                                                      id={`appeal-reason-${findingId}`}
                                                      rows={3}
                                                      required
                                                      aria-invalid={isInvalid ? 'true' : 'false'}
                                                      aria-describedby={
                                                        isInvalid ? `${hintId} ${errId}` : hintId
                                                      }
                                                      value={draftValue}
                                                      onChange={(e) =>
                                                        setAppealDrafts((prev) => ({
                                                          ...prev,
                                                          [findingId]: e.target.value,
                                                        }))
                                                      }
                                                      onBlur={() =>
                                                        setAppealTouched((prev) => ({
                                                          ...prev,
                                                          [findingId]: true,
                                                        }))
                                                      }
                                                      placeholder="Ví dụ: Em tự cài hàm mergeSort đệ quy từ dòng 12 đến dòng 28..."
                                                    />
                                                    {isInvalid && (
                                                      <span id={errId} className="field-error">
                                                        Vui lòng nhập ít nhất một câu giải thích lý
                                                        do khiếu nại.
                                                      </span>
                                                    )}
                                                  </div>
                                                  <div
                                                    style={{
                                                      display: 'flex',
                                                      gap: '0.5rem',
                                                      flexWrap: 'wrap',
                                                    }}
                                                  >
                                                    <button
                                                      type="submit"
                                                      className="btn btn-primary"
                                                      disabled={appealSubmittingId === findingId}
                                                      aria-busy={appealSubmittingId === findingId}
                                                    >
                                                      {appealSubmittingId === findingId
                                                        ? 'Đang gửi...'
                                                        : 'Gửi khiếu nại'}
                                                    </button>
                                                    <button
                                                      type="button"
                                                      className="btn"
                                                      onClick={() => setOpenAppealFindingId(null)}
                                                    >
                                                      Hủy
                                                    </button>
                                                  </div>
                                                </form>
                                              )}
                                            </div>
                                          ) : (
                                            <div className="field-hint">
                                              Đã hết thời hạn khiếu nại 7 ngày (FAQ-13).
                                            </div>
                                          )
                                        ) : null}
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}

                              {acceptedAppeals.length > 0 && (
                                <div
                                  style={{
                                    marginTop: '0.25rem',
                                    padding: '0.6rem 0.75rem',
                                    borderRadius: 'var(--radius-sm)',
                                    border: '1px solid var(--status-pass-border)',
                                    background: 'var(--status-pass-bg)',
                                    color: 'var(--status-pass-text)',
                                    fontSize: '0.86rem',
                                    display: 'grid',
                                    gap: '0.35rem',
                                  }}
                                  aria-label="Khiếu nại đã được chấp nhận"
                                >
                                  <strong>
                                    Khiếu nại đã được TA chấp nhận — đã gỡ khoản trừ (FAQ-13)
                                  </strong>
                                  {acceptedAppeals.map((apl) => (
                                    <div key={apl.id} style={{ display: 'grid', gap: '0.15rem' }}>
                                      <div>
                                        <strong className="mono">{apl.constraintCode}</strong> (gỡ -
                                        {apl.deduction} điểm): <strong>Phản hồi TA:</strong>{' '}
                                        {apl.taDecisionReason}
                                      </div>
                                      <div style={{ fontSize: '0.82rem', opacity: 0.92 }}>
                                        Người quyết định:{' '}
                                        <strong>
                                          {apl.resolvedByName ?? apl.resolvedBy ?? 'TA'}
                                        </strong>{' '}
                                        • Lúc:{' '}
                                        {apl.resolvedAt ? formatDateTimeVi(apl.resolvedAt) : '—'}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {scoreAdjustments.length > 0 && (
                                <div
                                  style={{
                                    marginTop: '0.25rem',
                                    padding: '0.6rem 0.75rem',
                                    borderRadius: 'var(--radius-sm)',
                                    border: '1px solid var(--border-subtle)',
                                    background: 'var(--bg-surface)',
                                    fontSize: '0.85rem',
                                    display: 'grid',
                                    gap: '0.4rem',
                                  }}
                                  aria-label="Lịch sử điều chỉnh điểm sau công bố"
                                >
                                  <strong>
                                    Lịch sử điều chỉnh điểm sau công bố (FAQ-12 —{' '}
                                    {scoreAdjustments.length})
                                  </strong>
                                  <ul
                                    style={{
                                      listStyle: 'none',
                                      padding: 0,
                                      margin: 0,
                                      display: 'grid',
                                      gap: '0.4rem',
                                    }}
                                  >
                                    {scoreAdjustments.map((adj) => (
                                      <li
                                        key={adj.id}
                                        style={{
                                          borderTop: '1px dashed var(--border-subtle)',
                                          paddingTop: '0.35rem',
                                        }}
                                      >
                                        <div
                                          style={{
                                            display: 'flex',
                                            justifyContent: 'space-between',
                                            gap: '0.4rem',
                                            flexWrap: 'wrap',
                                          }}
                                        >
                                          <strong className="mono">
                                            {adj.type === 'MANUAL_SCORE'
                                              ? `Chỉnh điểm tay: ${adj.previousScore ?? '—'} → ${adj.newScore ?? '—'} điểm`
                                              : `Cập nhật ${adj.constraintCode ?? 'ràng buộc'}: ${
                                                  adj.decision === 'PASS'
                                                    ? 'Gỡ vi phạm (PASS, 0đ)'
                                                    : `VIOLATION (-${adj.deduction ?? 0}đ)`
                                                }`}
                                          </strong>
                                          <span className="field-hint mono">
                                            {formatDateTimeVi(adj.adjustedAt)}
                                          </span>
                                        </div>
                                        <div>
                                          <strong>Lý do TA:</strong> {adj.reason}
                                        </div>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}
                  </>
                )}

                {canViewSubmittedCode && (
                  <div style={{ marginTop: '0.75rem' }}>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void openSubmittedCodeModal(null)}
                    >
                      Xem lại mã nguồn đã nộp
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      <dialog
        ref={codeDialogRef}
        className="app-dialog"
        style={{ maxWidth: 'min(840px, 94vw)' }}
        aria-labelledby="submitted-code-title"
        onClose={() => setActiveCodeLine(null)}
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="submitted-code-title" className="m-0 text-base font-bold text-ink-primary">
              Mã nguồn bài nộp {activeSub?.id}
            </h2>
            {activeSub?.id && (
              <CopyButton
                value={activeSub.id}
                ariaLabel={`Sao chép mã bài nộp ${activeSub.id}`}
                toastMessage={`Đã sao chép ${activeSub.id}`}
              />
            )}
          </div>
          <button type="button" className="btn" autoFocus onClick={closeSubmittedCodeModal}>
            Đóng
          </button>
        </div>
        {sourceLoading ? (
          <LoadingPanel message="Đang tải mã nguồn đã nộp..." />
        ) : sourceProblem ? (
          <ProblemBanner
            problem={sourceProblem}
            onRetry={() => void openSubmittedCodeModal(activeCodeLine)}
          />
        ) : activeSub && displayedSubmittedCode !== null ? (
          <CodeViewer
            code={displayedSubmittedCode}
            highlightedLines={publishedEvidenceLines}
            activeLine={activeCodeLine}
            caption={`Mã nguồn ${activeSub.id}`}
          />
        ) : (
          <p className="field-hint" style={{ margin: 0 }}>
            Không có mã nguồn để hiển thị.
          </p>
        )}
      </dialog>
    </div>
  );
}
