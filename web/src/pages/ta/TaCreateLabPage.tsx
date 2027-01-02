import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Download,
  FileArchive,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { ProblemBanner } from '../../components/ProblemBanner';
import { ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { Badge } from '../../components/ui/Badge';
import { cn } from '../../lib/cn';
import { Link, useNavigate } from 'react-router-dom';
import {
  DEFAULT_CPU_LIMIT_SEC,
  DEFAULT_MEMORY_LIMIT_MB,
  MAX_TEST_CASES_ZIP_BYTES,
  MAX_ZIP_TEST_CASES,
  type ConstraintInput,
  type ConstraintType,
  type ParsedTestCasesZipResult,
  type TestCaseInput,
} from '../../types/lab';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import { parseBanListFromConstraintText } from '../../utils/constraints';
import { SafeMarkdown } from '../../utils/safe-markdown';
import { buildSampleTestCasesZipBlob } from '../../utils/test-cases-zip';

interface TaCreateLabPageProps {
  classId: string;
}

const STEP_LABELS = [
  '1. Đề bài & Thời hạn',
  '2. Bộ Test (Sample & Hidden)',
  '3. Ràng buộc & Mức trừ',
  '4. Giới hạn & Xác nhận',
];

const STEP_SUBTITLES = [
  'Đề Markdown & Hạn nộp',
  'File .zip / nhập tay',
  'AST + LLM',
  'CPU / RAM / 64 KB',
];

const DEADLINE_PRESETS: Array<{ label: string; offsetMinutes: number; isDemo?: boolean }> = [
  { label: '+2 phút (Demo)', offsetMinutes: 2, isDemo: true },
  { label: '+1 giờ', offsetMinutes: 60 },
  { label: '+7 ngày', offsetMinutes: 7 * 24 * 60 },
];

function formatDateTimeLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const HARD_RULE_PRESETS: Array<{ label: string; template: Omit<ConstraintInput, 'code'> }> = [
  {
    label: '+ Mẫu: Cấm std::sort / qsort',
    template: {
      type: 'BAN_LIST',
      description:
        'Do not call a library sort function: `std::sort`, `std::stable_sort`, `std::partial_sort`, `qsort`.',
      patterns: ['std::sort', 'std::stable_sort', 'std::partial_sort', 'qsort'],
      deduction: 3,
    },
  },
  {
    label: '+ Mẫu: Cấm vòng lặp for / while / do',
    template: {
      type: 'BAN_LIST',
      description: 'Do not use loop statements: `for`, `while`, `do`.',
      patterns: ['for', 'while', 'do'],
      deduction: 4,
    },
  },
  {
    label: '+ Mẫu: Cấm cấp phát động new / delete / malloc',
    template: {
      type: 'BAN_LIST',
      description: 'Do not use dynamic memory operators: `new`, `delete`, `malloc`, `free`.',
      patterns: ['new', 'delete', 'malloc', 'free'],
      deduction: 3,
    },
  },
];

function defaultDateTimeLocal(daysFromNow: number): string {
  return formatDateTimeLocal(new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000));
}

function formatBytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function truncatePreviewText(value: string, maxLen = 64): string {
  const compact = value.replace(/\n/g, ' ↵ ').trim();
  if (!compact) return '(rỗng)';
  return compact.length > maxLen ? `${compact.slice(0, maxLen - 1)}…` : compact;
}

export function TaCreateLabPage({ classId }: TaCreateLabPageProps) {
  const api = useApiClient();
  const { session, logout, setExpiredMessage } = useAuth();
  const navigate = useNavigate();

  const [checkingAccess, setCheckingAccess] = useState(true);
  const [accessError, setAccessError] = useState<Rfc9457ProblemDetails | null>(null);

  const [step, setStep] = useState(0);
  const [title, setTitle] = useState('');
  const [statement, setStatement] = useState(
    '# Đề bài\n\nMô tả bài toán, định dạng dữ liệu vào/ra và yêu cầu thuật toán...',
  );
  const [openedAt, setOpenedAt] = useState(() => defaultDateTimeLocal(0));
  const [deadline, setDeadline] = useState(() => defaultDateTimeLocal(7));
  const [testCases, setTestCases] = useState<TestCaseInput[]>([
    { ordinal: 1, isSample: true, input: '5\n4 1 3 9 7\n', expectedOutput: '1 3 4 7 9\n' },
    { ordinal: 2, isSample: false, input: '3\n9 2 1\n', expectedOutput: '1 2 9\n' },
  ]);
  const [constraints, setConstraints] = useState<ConstraintInput[]>([
    {
      code: 'C1',
      type: 'BAN_LIST',
      description:
        'Do not call a library sort function: `std::sort`, `std::stable_sort`, `std::partial_sort`, `qsort`.',
      patterns: ['std::sort', 'std::stable_sort', 'std::partial_sort', 'qsort'],
      deduction: 3,
    },
    {
      code: 'C2',
      type: 'SEMANTIC_LLM',
      description: 'Sort with a merge sort you wrote yourself.',
      patterns: [],
      deduction: 4,
    },
  ]);
  const [cpuTimeLimitSec, setCpuTimeLimitSec] = useState(DEFAULT_CPU_LIMIT_SEC);
  const [memoryLimitMb, setMemoryLimitMb] = useState(DEFAULT_MEMORY_LIMIT_MB);

  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const [stepAttempted, setStepAttempted] = useState<Record<number, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<Rfc9457ProblemDetails | null>(null);

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const [zipParsing, setZipParsing] = useState(false);
  const [zipImportMode, setZipImportMode] = useState<'replace' | 'append'>('replace');
  const [zipPreview, setZipPreview] = useState<ParsedTestCasesZipResult | null>(null);
  const [zipFileName, setZipFileName] = useState<string | null>(null);
  const [zipError, setZipError] = useState<Rfc9457ProblemDetails | null>(null);
  const [zipStatusMessage, setZipStatusMessage] = useState<string | null>(null);

  // Verify class ownership upfront so TA of another class is stopped immediately
  useEffect(() => {
    let active = true;
    const verifyClass = async () => {
      if (!session) return;
      setCheckingAccess(true);
      try {
        await api.listClassLabs(session.accessToken, classId);
        if (active) setAccessError(null);
      } catch (err) {
        if (!active) return;
        if (isApiError(err)) {
          if (err.status === 401) {
            logout();
            setExpiredMessage('Phiên đăng nhập đã hết hạn.');
            navigate('/login', { replace: true });
            return;
          }
          setAccessError(err.problem);
        }
      } finally {
        if (active) setCheckingAccess(false);
      }
    };
    void verifyClass();
    return () => {
      active = false;
    };
  }, [api, classId, logout, navigate, session, setExpiredMessage]);

  const validateStep = (targetStep: number): Record<string, string> => {
    const errors: Record<string, string> = {};
    if (targetStep === 0) {
      if (!title.trim()) errors.title = 'Tiêu đề bài Lab không được để trống.';
      if (!statement.trim()) errors.statement = 'Đề bài Markdown không được để trống.';
      if (new Date(deadline).getTime() <= new Date(openedAt).getTime()) {
        errors.deadline = 'Hạn nộp phải diễn ra sau thời điểm mở bài.';
      }
    }
    if (targetStep === 1) {
      if (testCases.length === 0) {
        errors.testCases = 'Cần ít nhất 1 test case để chấm bài.';
      }
      testCases.forEach((tc, idx) => {
        if (!tc.expectedOutput.trim()) {
          errors[`tc.${idx}.expectedOutput`] =
            `Test #${idx + 1} cần đầu ra mong đợi (expected stdout).`;
        }
      });
    }
    if (targetStep === 2) {
      constraints.forEach((c, idx) => {
        const trimmedDesc = c.description.trim();
        if (!trimmedDesc) {
          errors[`con.${idx}.description`] =
            `Ràng buộc #${idx + 1} cần mô tả công khai cho sinh viên.`;
        } else if (
          c.type === 'BAN_LIST' &&
          parseBanListFromConstraintText(trimmedDesc).length === 0
        ) {
          errors[`con.${idx}.description`] =
            'Quy tắc cứng (BAN_LIST) cần bắt đầu bằng "Do not use" hoặc "Do not call" và đặt tên ký hiệu/hàm bị cấm trong dấu backtick (ví dụ: `std::sort`).';
        }
        if (Number.isNaN(c.deduction) || c.deduction <= 0 || c.deduction > 10) {
          errors[`con.${idx}.deduction`] = `Mức trừ phải lớn hơn 0 và nhỏ hơn hoặc bằng 10 điểm.`;
        }
      });
    }
    if (targetStep === 3) {
      if (cpuTimeLimitSec < 1 || cpuTimeLimitSec > 5) {
        errors.cpuTimeLimitSec = 'Thời gian CPU phải trong khoảng 1–5 giây.';
      }
      if (memoryLimitMb < 64 || memoryLimitMb > 512) {
        errors.memoryLimitMb = 'Bộ nhớ phải trong khoảng 64–512 MB.';
      }
    }
    return errors;
  };

  const currentErrors = validateStep(step);

  const showError = (fieldKey: string): string | null => {
    if (touchedFields[fieldKey] || stepAttempted[step]) {
      return currentErrors[fieldKey] ?? null;
    }
    return null;
  };

  const handleNext = (event?: React.MouseEvent<HTMLButtonElement>) => {
    event?.preventDefault();
    setStepAttempted((prev) => ({ ...prev, [step]: true }));
    if (Object.keys(currentErrors).length > 0) return;
    setStep((prev) => Math.min(STEP_LABELS.length - 1, prev + 1));
  };

  const applyDeadlinePreset = (offsetMinutes: number) => {
    const parsedOpen = Date.parse(openedAt);
    const baseMs = Number.isFinite(parsedOpen) ? Math.max(Date.now(), parsedOpen) : Date.now();
    setDeadline(formatDateTimeLocal(new Date(baseMs + offsetMinutes * 60 * 1000)));
    setTouchedFields((prev) => ({ ...prev, deadline: true }));
  };

  const handleDownloadSampleZip = () => {
    const blob = buildSampleTestCasesZipBlob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'leetkob-sample-tests.zip';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleZipFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !session) return;

    setZipError(null);
    setZipStatusMessage(null);

    if (file.size === 0) {
      setZipPreview(null);
      setZipFileName(null);
      setZipError({
        type: 'https://leetkob.edu.vn/errors/invalid-zip-archive',
        title: 'Bad Request',
        status: 400,
        detail: 'File .zip rỗng, không thể giải nén bộ test.',
        instance: '/labs/test-cases/parse-zip',
      });
      if (zipInputRef.current) zipInputRef.current.value = '';
      return;
    }

    if (file.size > MAX_TEST_CASES_ZIP_BYTES) {
      setZipPreview(null);
      setZipFileName(null);
      setZipError({
        type: 'https://leetkob.edu.vn/errors/payload-too-large',
        title: 'Payload Too Large',
        status: 413,
        detail: `File "${file.name}" (${formatBytesLabel(file.size)}) vượt quá giới hạn tối đa 2 MB cho file .zip bộ test (C2).`,
        instance: '/labs/test-cases/parse-zip',
      });
      if (zipInputRef.current) zipInputRef.current.value = '';
      return;
    }

    if (!api.parseTestCasesZip) {
      setZipError({
        type: 'https://leetkob.edu.vn/errors/not-supported',
        title: 'Not Supported',
        status: 501,
        detail: 'API client hiện tại chưa hỗ trợ phân tích file .zip bộ test.',
        instance: '/labs/test-cases/parse-zip',
      });
      if (zipInputRef.current) zipInputRef.current.value = '';
      return;
    }

    setZipParsing(true);
    try {
      const parsed = await api.parseTestCasesZip(session.accessToken, file);
      setZipPreview(parsed);
      setZipFileName(file.name);
      setZipError(null);
      setZipStatusMessage(
        `Đã kiểm tra và giải nén an toàn ${parsed.summary.totalTests} test case từ "${file.name}". Xem trước bên dưới và bấm Áp dụng để đưa vào bài Lab.`,
      );
    } catch (err) {
      setZipPreview(null);
      setZipFileName(null);
      if (isApiError(err)) {
        if (err.status === 401) {
          logout();
          setExpiredMessage('Phiên đăng nhập đã hết hạn.');
          navigate('/login', { replace: true });
          return;
        }
        setZipError(err.problem);
      } else {
        setZipError({
          type: 'https://leetkob.edu.vn/errors/invalid-zip-archive',
          title: 'Lỗi giải nén ZIP',
          status: 400,
          detail: 'Không thể đọc file .zip đã chọn. Vui lòng kiểm tra lại tệp tin.',
          instance: '/labs/test-cases/parse-zip',
        });
      }
    } finally {
      setZipParsing(false);
      if (zipInputRef.current) zipInputRef.current.value = '';
    }
  };

  const handleTogglePreviewSample = (index: number, isSample: boolean) => {
    setZipPreview((prev) => {
      if (!prev) return prev;
      const updated = prev.testCases.map((tc, i) =>
        i === index ? { ...tc, isSample, isHidden: !isSample } : tc,
      );
      const sampleCount = updated.filter((tc) => tc.isSample).length;
      return {
        ...prev,
        testCases: updated,
        summary: {
          ...prev.summary,
          sampleCount,
          hiddenCount: updated.length - sampleCount,
        },
      };
    });
  };

  const handleApplyZipPreview = () => {
    if (!zipPreview) return;
    const incoming: TestCaseInput[] = zipPreview.testCases.map((tc) => ({
      ordinal: tc.ordinal,
      isSample: tc.isSample,
      input: tc.input,
      expectedOutput: tc.expectedOutput,
    }));
    const combined = zipImportMode === 'replace' ? incoming : [...testCases, ...incoming];
    if (combined.length > MAX_ZIP_TEST_CASES) {
      setZipError({
        type: 'https://leetkob.edu.vn/errors/zip-test-limit-exceeded',
        title: 'Bad Request',
        status: 400,
        detail: `Tổng số test sau khi gộp (${combined.length}) vượt giới hạn tối đa ${MAX_ZIP_TEST_CASES} test/Lab. Hãy chọn chế độ "Thay thế bộ test hiện tại" hoặc giảm số test trước khi áp dụng.`,
        instance: '/labs/test-cases/parse-zip',
      });
      return;
    }

    const reindexed = combined.map((tc, idx) => ({ ...tc, ordinal: idx + 1 }));
    setTestCases(reindexed);
    setZipPreview(null);
    setZipFileName(null);
    setZipError(null);
    setZipStatusMessage(
      `Đã ${zipImportMode === 'replace' ? 'thay thế bằng' : 'thêm'} ${incoming.length} test case từ file .zip (hiện có ${reindexed.length} test).`,
    );
  };

  const handleCancelZipPreview = () => {
    setZipPreview(null);
    setZipFileName(null);
    setZipError(null);
    setZipStatusMessage('Đã hủy xem trước file .zip; danh sách test hiện tại không thay đổi.');
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (step < STEP_LABELS.length - 1) {
      handleNext();
      return;
    }
    if (!session) return;
    setStepAttempted({ 0: true, 1: true, 2: true, 3: true });
    for (let s = 0; s < STEP_LABELS.length; s += 1) {
      if (Object.keys(validateStep(s)).length > 0) {
        setStep(s);
        return;
      }
    }

    setSubmitting(true);
    setProblem(null);
    try {
      await api.createLab(session.accessToken, classId, {
        title: title.trim(),
        statement,
        openedAt: new Date(openedAt).toISOString(),
        deadline: new Date(deadline).toISOString(),
        cpuTimeLimitSec,
        memoryLimitMb,
        testCases: testCases.map((tc, idx) => ({ ...tc, ordinal: idx + 1 })),
        constraints: constraints.map((c) => ({
          ...c,
          patterns: c.type === 'BAN_LIST' ? parseBanListFromConstraintText(c.description) : [],
        })),
      });
      navigate(`/ta/classes/${classId}`);
    } catch (err) {
      if (isApiError(err)) {
        setProblem(err.problem);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingAccess) {
    return (
      <div className="container-page">
        <LoadingPanel message="Đang kiểm tra quyền phụ trách lớp..." />
      </div>
    );
  }

  if (accessError && (accessError.status === 403 || accessError.status === 404)) {
    return <ForbiddenPanel status={accessError.status} message={accessError.detail} />;
  }

  return (
    <div className="container-page space-y-4 pb-6">
      <div className="rounded-md border border-line-subtle bg-surface px-4 py-3.5 shadow-sm">
        <div className="space-y-1">
          <Link
            to={`/ta/classes/${classId}`}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-muted hover:text-brand-600"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Quay lại danh sách bài Lab
          </Link>
          <h1 id="main-content" tabIndex={-1} className="m-0 text-xl font-bold sm:text-2xl">
            Tạo bài Lab mới
          </h1>
          <p className="m-0 text-sm text-ink-secondary">
            Thiết lập đề bài Markdown, bộ test chấm tự động, ràng buộc AST/LLM và giới hạn sandbox
            trong 4 bước.
          </p>
        </div>
      </div>

      {/* Numbered 4-Step Stepper (Draft 05) preserving role="tablist" / role="tab" */}
      <div
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4"
        role="tablist"
        aria-label="Các bước tạo bài Lab"
      >
        {STEP_LABELS.map((label, idx) => {
          const isCurrent = step === idx;
          const isCompleted = idx < step;
          return (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              onClick={() => setStep(idx)}
              className={cn(
                'flex items-center gap-3 rounded-md border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600',
                isCurrent
                  ? 'border-brand-600 bg-brand-soft/60 shadow-sm'
                  : isCompleted
                    ? 'border-status-pass-border/40 bg-surface hover:bg-subtle'
                    : 'border-line-subtle bg-surface hover:bg-subtle',
              )}
            >
              <span
                className={cn(
                  'mono flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                  isCurrent
                    ? 'bg-brand-600 text-brand-on'
                    : isCompleted
                      ? 'bg-status-pass-bg text-status-pass-text ring-1 ring-status-pass-border/50'
                      : 'bg-subtle text-ink-muted ring-1 ring-line-subtle',
                )}
                aria-hidden="true"
              >
                {isCompleted ? <Check className="h-3.5 w-3.5" /> : idx + 1}
              </span>
              <span className="min-w-0">
                <span
                  className={cn(
                    'block truncate text-xs font-bold sm:text-sm',
                    isCurrent ? 'text-brand-700' : 'text-ink-primary',
                  )}
                >
                  {label}
                </span>
                <span className="block truncate text-[11px] text-ink-muted">
                  {isCurrent ? 'Đang nhập' : STEP_SUBTITLES[idx]}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {problem && <ProblemBanner problem={problem} />}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {step === 0 && (
          <section className="card space-y-4" aria-labelledby="step-1-heading">
            <h2 id="step-1-heading" className="m-0 text-base font-bold text-ink-primary">
              Bước 1: Thông tin chung &amp; Đề bài Markdown
            </h2>
            <div className="field !mb-0">
              <label htmlFor="lab-title">Tiêu đề bài Lab</label>
              <input
                id="lab-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => setTouchedFields((p) => ({ ...p, title: true }))}
                aria-invalid={showError('title') ? 'true' : undefined}
                aria-describedby={showError('title') ? 'lab-title-err' : undefined}
                placeholder="Ví dụ: Merge Sort — Chia để trị (sort-merge)"
                required
              />
              {showError('title') && (
                <span id="lab-title-err" className="field-error">
                  {showError('title')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="field !mb-0">
                <label htmlFor="lab-opened" className="inline-flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  Thời điểm mở bài
                </label>
                <input
                  id="lab-opened"
                  type="datetime-local"
                  value={openedAt}
                  onChange={(e) => setOpenedAt(e.target.value)}
                  required
                />
              </div>
              <div className="field !mb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="lab-deadline">Hạn nộp bài</label>
                  <div
                    role="group"
                    className="flex flex-wrap items-center gap-1"
                    aria-label="Preset thời gian nhanh"
                  >
                    {DEADLINE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => applyDeadlinePreset(preset.offsetMinutes)}
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600',
                          preset.isDemo
                            ? 'border-brand-600/40 bg-brand-soft text-brand-700 hover:bg-brand-600 hover:text-brand-on'
                            : 'border-line-subtle bg-subtle text-ink-secondary hover:bg-hover hover:text-ink-primary',
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  id="lab-deadline"
                  type="datetime-local"
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                  onBlur={() => setTouchedFields((p) => ({ ...p, deadline: true }))}
                  aria-invalid={showError('deadline') ? 'true' : undefined}
                  aria-describedby={showError('deadline') ? 'lab-deadline-err' : undefined}
                  required
                />
                {showError('deadline') && (
                  <span id="lab-deadline-err" className="field-error">
                    {showError('deadline')}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="field !mb-0">
                <label htmlFor="lab-statement">Đề bài (Markdown)</label>
                <textarea
                  id="lab-statement"
                  rows={10}
                  className="mono"
                  value={statement}
                  onChange={(e) => setStatement(e.target.value)}
                  onBlur={() => setTouchedFields((p) => ({ ...p, statement: true }))}
                  aria-invalid={showError('statement') ? 'true' : undefined}
                  aria-describedby={showError('statement') ? 'lab-statement-err' : undefined}
                  required
                />
                {showError('statement') && (
                  <span id="lab-statement-err" className="field-error">
                    {showError('statement')}
                  </span>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="m-0 text-sm font-semibold text-ink-primary">
                    Xem trước hiển thị (An toàn XSS)
                  </p>
                  <Badge variant="pass">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    XSS-Safe Preview
                  </Badge>
                </div>
                <div className="min-h-[245px] flex-1 rounded-sm border border-line-subtle bg-subtle/60 px-4 py-3">
                  <SafeMarkdown content={statement} />
                </div>
              </div>
            </div>
          </section>
        )}

        {step === 1 && (
          <section className="card space-y-3.5" aria-labelledby="step-2-heading">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="step-2-heading" className="m-0 text-base font-bold text-ink-primary">
                Bước 2: Bộ Test Case ({testCases.length})
              </h2>
              <button
                type="button"
                className="btn text-sm"
                onClick={() =>
                  setTestCases((prev) => [
                    ...prev,
                    { ordinal: prev.length + 1, isSample: false, input: '', expectedOutput: '' },
                  ])
                }
              >
                + Thêm Test Case
              </button>
            </div>
            <p className="field-hint m-0">
              Test đánh dấu <strong>Sample</strong> chỉ hiển thị minh họa trong đề bài. Toàn bộ
              input/output khi chạy chấm đều bị ẩn với sinh viên.
            </p>

            <div
              className="rounded-md border border-dashed border-line-strong bg-subtle/50 p-4"
              aria-labelledby="lab-zip-heading"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h3
                  id="lab-zip-heading"
                  className="m-0 flex items-center gap-2 text-sm font-bold text-ink-primary"
                >
                  <FileArchive className="h-4 w-4 text-brand-600" aria-hidden="true" />
                  Tải bộ test bằng file <code>.zip</code> (C2)
                </h3>
                <button
                  type="button"
                  className="btn !px-3 !py-1.5 text-xs"
                  onClick={handleDownloadSampleZip}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Tải file .zip mẫu
                </button>
              </div>

              <div className="field" style={{ marginBottom: '0.75rem' }}>
                <label htmlFor="lab-testcases-zip">Chọn file .zip chứa các cặp test</label>
                <input
                  ref={zipInputRef}
                  id="lab-testcases-zip"
                  name="testCasesZip"
                  type="file"
                  accept=".zip,application/zip,application/x-zip-compressed"
                  disabled={zipParsing}
                  aria-busy={zipParsing}
                  aria-invalid={zipError ? 'true' : undefined}
                  aria-describedby={zipError ? 'lab-zip-help lab-zip-error' : 'lab-zip-help'}
                  onChange={handleZipFileChange}
                />
                <span id="lab-zip-help" className="field-hint">
                  Ghép tự động <code>*.in</code> với <code>*.out</code> hoặc <code>*.ans</code>. Tên
                  chứa <code>sample</code>/<code>example</code> (ví dụ <code>sample1.in</code>,{' '}
                  <code>samples/01.in</code>) tự đánh dấu <strong>Sample</strong>; còn lại mặc định
                  là <strong>Hidden</strong>. Tối đa 2 MB nén, 384 KB giải nén, {MAX_ZIP_TEST_CASES}{' '}
                  test; tự chặn Zip-Slip, symlink và Zip-Bomb.
                </span>
              </div>

              <fieldset
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '0.6rem 0.85rem',
                  margin: '0 0 0.75rem',
                  background: 'var(--bg-surface)',
                }}
              >
                <legend style={{ fontWeight: 600, fontSize: '0.88rem', padding: '0 0.35rem' }}>
                  Chế độ nhập vào danh sách test
                </legend>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                    <input
                      type="radio"
                      name="zipImportMode"
                      value="replace"
                      checked={zipImportMode === 'replace'}
                      onChange={() => setZipImportMode('replace')}
                    />
                    <span>Thay thế bộ test hiện tại</span>
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                    <input
                      type="radio"
                      name="zipImportMode"
                      value="append"
                      checked={zipImportMode === 'append'}
                      onChange={() => setZipImportMode('append')}
                    />
                    <span>Thêm vào cuối danh sách ({testCases.length} test hiện có)</span>
                  </label>
                </div>
              </fieldset>

              {zipParsing && (
                <p role="status" aria-live="polite" className="field-hint" style={{ margin: 0 }}>
                  Đang kiểm tra bảo mật và giải nén file .zip trên máy chủ...
                </p>
              )}

              {!zipParsing && zipStatusMessage && (
                <p
                  role="status"
                  aria-live="polite"
                  className="notice-box"
                  style={{ margin: '0 0 0.75rem', padding: '0.55rem 0.85rem' }}
                >
                  {zipStatusMessage}
                </p>
              )}

              {zipError && (
                <div
                  id="lab-zip-error"
                  role="alert"
                  style={{
                    border: '1px solid var(--status-fail-border)',
                    background: 'var(--status-fail-bg)',
                    color: 'var(--status-fail-text)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.7rem 0.9rem',
                    marginBottom: zipPreview ? '0.75rem' : 0,
                    fontSize: '0.9rem',
                  }}
                >
                  <strong>Không thể nhập file .zip ({zipError.status}):</strong> {zipError.detail}
                  {zipError.errors && zipError.errors.length > 0 && (
                    <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.25rem' }}>
                      {zipError.errors.map((err, i) => (
                        <li key={`${err.field}-${i}`}>
                          <code className="mono">{err.field}</code>: {err.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {zipPreview && (
                <div
                  style={{
                    border: '1px solid var(--border-strong)',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-surface)',
                    padding: '0.85rem',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '0.5rem',
                      marginBottom: '0.6rem',
                    }}
                  >
                    <div>
                      <strong>Xem trước bộ test từ {zipFileName ?? 'file .zip'}</strong>
                      <div className="field-hint">
                        Tổng <strong className="mono">{zipPreview.summary.totalTests}</strong> test
                        (<strong className="mono">{zipPreview.summary.sampleCount}</strong> Sample,{' '}
                        <strong className="mono">{zipPreview.summary.hiddenCount}</strong> Hidden)
                        &middot; Nén{' '}
                        <span className="mono">
                          {formatBytesLabel(zipPreview.summary.compressedBytes)}
                        </span>{' '}
                        / Giải nén{' '}
                        <span className="mono">
                          {formatBytesLabel(zipPreview.summary.uncompressedBytes)}
                        </span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={handleApplyZipPreview}
                      >
                        Áp dụng {zipPreview.testCases.length} test vào bài Lab
                      </button>
                      <button type="button" className="btn" onClick={handleCancelZipPreview}>
                        Hủy xem trước
                      </button>
                    </div>
                  </div>

                  {zipPreview.warnings.length > 0 && (
                    <div
                      className="notice-box"
                      style={{ marginBottom: '0.65rem', padding: '0.5rem 0.75rem' }}
                    >
                      <strong>Tệp không phải test đã được bỏ qua:</strong>
                      <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.25rem' }}>
                        {zipPreview.warnings.map((warning, i) => (
                          <li key={i}>{warning}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div style={{ overflowX: 'auto' }}>
                    <table
                      style={{
                        width: '100%',
                        borderCollapse: 'collapse',
                        fontSize: '0.86rem',
                      }}
                    >
                      <caption className="sr-only">
                        Danh sách test case xem trước từ file .zip trước khi áp dụng
                      </caption>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border-strong)' }}>
                          <th scope="col" style={{ textAlign: 'left', padding: '0.45rem' }}>
                            #
                          </th>
                          <th scope="col" style={{ textAlign: 'left', padding: '0.45rem' }}>
                            Cặp file (.in / .out)
                          </th>
                          <th scope="col" style={{ textAlign: 'left', padding: '0.45rem' }}>
                            Phân loại
                          </th>
                          <th scope="col" style={{ textAlign: 'left', padding: '0.45rem' }}>
                            Input (xem nhanh)
                          </th>
                          <th scope="col" style={{ textAlign: 'left', padding: '0.45rem' }}>
                            Expected Output (xem nhanh)
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {zipPreview.testCases.map((tc, idx) => (
                          <tr
                            key={`${tc.inputFile}-${idx}`}
                            style={{ borderBottom: '1px solid var(--border-subtle)' }}
                          >
                            <td className="mono" style={{ padding: '0.45rem' }}>
                              {idx + 1}
                            </td>
                            <td className="mono" style={{ padding: '0.45rem' }}>
                              <div>{tc.inputFile}</div>
                              <div className="field-hint">{tc.outputFile}</div>
                            </td>
                            <td style={{ padding: '0.45rem', whiteSpace: 'nowrap' }}>
                              <label
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.35rem',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={tc.isSample}
                                  onChange={(e) => handleTogglePreviewSample(idx, e.target.checked)}
                                />
                                <span>{tc.isSample ? 'Sample' : 'Hidden'}</span>
                              </label>
                            </td>
                            <td className="mono" style={{ padding: '0.45rem' }}>
                              {truncatePreviewText(tc.input)}
                            </td>
                            <td className="mono" style={{ padding: '0.45rem' }}>
                              {truncatePreviewText(tc.expectedOutput)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {showError('testCases') && <p className="field-error">{showError('testCases')}</p>}

            <div style={{ display: 'grid', gap: '1rem' }}>
              {testCases.map((tc, idx) => (
                <fieldset
                  key={idx}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.9rem',
                  }}
                >
                  <legend style={{ fontWeight: 700, padding: '0 0.4rem' }}>Test #{idx + 1}</legend>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '0.6rem',
                    }}
                  >
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                      <input
                        type="checkbox"
                        checked={tc.isSample}
                        onChange={(e) =>
                          setTestCases((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, isSample: e.target.checked } : item,
                            ),
                          )
                        }
                      />
                      <span>Test mẫu (hiển thị trong đề bài)</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-danger !px-2.5 !py-1 text-xs"
                      disabled={testCases.length <= 1}
                      onClick={() => setTestCases((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Xóa test
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                      gap: '0.75rem',
                    }}
                  >
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label htmlFor={`tc-in-${idx}`}>Input (stdin)</label>
                      <textarea
                        id={`tc-in-${idx}`}
                        rows={3}
                        className="mono"
                        value={tc.input}
                        onChange={(e) =>
                          setTestCases((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, input: e.target.value } : item,
                            ),
                          )
                        }
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label htmlFor={`tc-out-${idx}`}>Expected Output (stdout)</label>
                      <textarea
                        id={`tc-out-${idx}`}
                        rows={3}
                        className="mono"
                        value={tc.expectedOutput}
                        onChange={(e) =>
                          setTestCases((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, expectedOutput: e.target.value } : item,
                            ),
                          )
                        }
                        onBlur={() =>
                          setTouchedFields((p) => ({ ...p, [`tc.${idx}.expectedOutput`]: true }))
                        }
                        aria-invalid={showError(`tc.${idx}.expectedOutput`) ? 'true' : undefined}
                      />
                      {showError(`tc.${idx}.expectedOutput`) && (
                        <span className="field-error">{showError(`tc.${idx}.expectedOutput`)}</span>
                      )}
                    </div>
                  </div>
                </fieldset>
              ))}
            </div>
          </section>
        )}

        {step === 2 && (
          <section className="card" aria-labelledby="step-3-heading">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
                flexWrap: 'wrap',
                marginBottom: '0.75rem',
              }}
            >
              <h2 id="step-3-heading" style={{ margin: 0, fontSize: '1.15rem' }}>
                Bước 3: Ràng buộc kỹ thuật &amp; Mức trừ điểm ({constraints.length})
              </h2>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setConstraints((prev) => [
                    ...prev,
                    {
                      code: `C${prev.length + 1}`,
                      type: 'SEMANTIC_LLM',
                      description: '',
                      patterns: [],
                      deduction: 5,
                    },
                  ])
                }
              >
                + Thêm ràng buộc
              </button>
            </div>

            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-line-subtle bg-subtle/60 px-3 py-2.5">
              <span className="field-hint inline-flex items-center gap-1.5 text-xs font-semibold">
                <Sparkles className="h-3.5 w-3.5 text-brand-600" aria-hidden="true" />
                Mẫu quy tắc cứng chuẩn Checker (C7):
              </span>
              {HARD_RULE_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="btn !px-2.5 !py-1 text-xs"
                  onClick={() =>
                    setConstraints((prev) => [
                      ...prev,
                      {
                        code: `C${prev.length + 1}`,
                        ...preset.template,
                        patterns: [...preset.template.patterns],
                      },
                    ])
                  }
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'grid', gap: '1rem', marginBottom: '1rem' }}>
              {constraints.map((c, idx) => (
                <fieldset
                  key={idx}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.9rem',
                  }}
                >
                  <legend style={{ fontWeight: 700, padding: '0 0.4rem' }}>
                    Ràng buộc {c.code || `C${idx + 1}`}
                  </legend>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                      gap: '0.75rem',
                    }}
                  >
                    <div className="field">
                      <label htmlFor={`con-code-${idx}`}>Mã ràng buộc</label>
                      <input
                        id={`con-code-${idx}`}
                        className="mono"
                        value={c.code}
                        onChange={(e) =>
                          setConstraints((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, code: e.target.value } : item,
                            ),
                          )
                        }
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`con-type-${idx}`}>Cơ chế kiểm tra</label>
                      <select
                        id={`con-type-${idx}`}
                        value={c.type}
                        onChange={(e) =>
                          setConstraints((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, type: e.target.value as ConstraintType }
                                : item,
                            ),
                          )
                        }
                      >
                        <option value="BAN_LIST">Quy tắc cứng (AST / Include / Hàm cấm)</option>
                        <option value="SEMANTIC_LLM">Ngữ nghĩa thuật toán (LLM hỗ trợ TA)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor={`con-deduct-${idx}`}>Mức trừ điểm (0–10)</label>
                      <input
                        id={`con-deduct-${idx}`}
                        type="number"
                        step="0.5"
                        min="0.5"
                        max="10"
                        className="mono"
                        value={c.deduction}
                        onChange={(e) =>
                          setConstraints((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, deduction: Number(e.target.value) } : item,
                            ),
                          )
                        }
                        onBlur={() =>
                          setTouchedFields((p) => ({ ...p, [`con.${idx}.deduction`]: true }))
                        }
                        aria-invalid={showError(`con.${idx}.deduction`) ? 'true' : undefined}
                      />
                      {showError(`con.${idx}.deduction`) && (
                        <span className="field-error">{showError(`con.${idx}.deduction`)}</span>
                      )}
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor={`con-desc-${idx}`}>Mô tả hiển thị cho sinh viên</label>
                    <input
                      id={`con-desc-${idx}`}
                      value={c.description}
                      onChange={(e) =>
                        setConstraints((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, description: e.target.value } : item,
                          ),
                        )
                      }
                      onBlur={() =>
                        setTouchedFields((p) => ({ ...p, [`con.${idx}.description`]: true }))
                      }
                      aria-invalid={showError(`con.${idx}.description`) ? 'true' : undefined}
                    />
                    {showError(`con.${idx}.description`) && (
                      <span className="field-error">{showError(`con.${idx}.description`)}</span>
                    )}
                  </div>

                  {c.type === 'BAN_LIST' &&
                    (() => {
                      const parsedSymbols = parseBanListFromConstraintText(c.description);
                      return (
                        <div className="mb-3 rounded-sm border border-line-subtle bg-subtle/60 px-3 py-2 text-xs">
                          {parsedSymbols.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-ink-secondary">
                                AST tự động chặn ({parsedSymbols.length}):
                              </span>
                              {parsedSymbols.map((sym) => (
                                <code
                                  key={sym}
                                  className="mono rounded border border-line-subtle bg-surface px-1.5 py-0.5 text-[11px] font-semibold text-ink-primary"
                                >
                                  {sym}
                                </code>
                              ))}
                            </div>
                          ) : (
                            <span className="text-ink-muted">
                              Viết câu bắt đầu bằng <code>Do not use</code> hoặc{' '}
                              <code>Do not call</code> và đặt tên hàm/header bị cấm trong cặp dấu{' '}
                              <code>`...`</code> (ví dụ: <code>`std::sort`</code>) để AST tự động
                              nhận diện.
                            </span>
                          )}
                        </div>
                      );
                    })()}

                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => setConstraints((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      Xóa ràng buộc
                    </button>
                  </div>
                </fieldset>
              ))}
            </div>

            <div className="notice-box">
              <strong>Xem trước thông báo minh bạch phía Sinh viên:</strong> Bài nộp đạt AC sẽ được
              kiểm tra ràng buộc bằng quy tắc cứng (AST) và mô hình ngôn ngữ (LLM). Mô hình chỉ nhận
              đề bài, danh sách ràng buộc và mã nguồn đã lược bỏ toàn bộ comment, tên sinh viên và
              MSSV; mô hình không tự quyết định điểm số — mọi khoản trừ đều do Trợ giảng trực tiếp
              xem xét và xác nhận trước khi công bố.
            </div>
          </section>
        )}

        {step === 3 && (
          <section className="card" aria-labelledby="step-4-heading">
            <h2 id="step-4-heading" style={{ marginTop: 0, fontSize: '1.15rem' }}>
              Bước 4: Giới hạn chạy sandbox &amp; Xác nhận tạo
            </h2>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '1rem',
              }}
            >
              <div className="field">
                <label htmlFor="lab-cpu">Giới hạn thời gian CPU (1–5 giây)</label>
                <input
                  id="lab-cpu"
                  type="number"
                  min={1}
                  max={5}
                  className="mono"
                  value={cpuTimeLimitSec}
                  onChange={(e) => setCpuTimeLimitSec(Number(e.target.value))}
                  aria-invalid={showError('cpuTimeLimitSec') ? 'true' : undefined}
                />
                {showError('cpuTimeLimitSec') && (
                  <span className="field-error">{showError('cpuTimeLimitSec')}</span>
                )}
              </div>

              <div className="field">
                <label htmlFor="lab-mem">Giới hạn bộ nhớ RAM (64–512 MB)</label>
                <input
                  id="lab-mem"
                  type="number"
                  min={64}
                  max={512}
                  step={64}
                  className="mono"
                  value={memoryLimitMb}
                  onChange={(e) => setMemoryLimitMb(Number(e.target.value))}
                  aria-invalid={showError('memoryLimitMb') ? 'true' : undefined}
                />
                {showError('memoryLimitMb') && (
                  <span className="field-error">{showError('memoryLimitMb')}</span>
                )}
              </div>

              <div className="field">
                <label htmlFor="lab-size">Giới hạn dung lượng mã nguồn (Cố định)</label>
                <input id="lab-size" className="mono" value="64 KB (C++17 g++ -O2)" readOnly />
              </div>
            </div>

            <div
              style={{
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: '0.85rem 1rem',
                marginTop: '0.5rem',
              }}
            >
              <h3 style={{ margin: '0 0 0.5rem', fontSize: '1rem' }}>Tóm tắt cấu hình</h3>
              <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                <li>
                  Tiêu đề: <strong>{title || '(Chưa nhập)'}</strong>
                </li>
                <li>
                  Số test case: <strong className="mono">{testCases.length}</strong> (
                  {testCases.filter((t) => t.isSample).length} Sample,{' '}
                  {testCases.filter((t) => !t.isSample).length} Hidden)
                </li>
                <li>
                  Số ràng buộc kỹ thuật: <strong className="mono">{constraints.length}</strong>
                </li>
                <li>
                  Giới hạn chạy:{' '}
                  <span className="mono">
                    {cpuTimeLimitSec}s CPU / {memoryLimitMb} MB RAM / 64 KB mã nguồn
                  </span>
                </li>
              </ul>
            </div>
          </section>
        )}

        {/* Sticky Bottom Action Bar (Draft 05) — keeps distinct DOM nodes for Step 3 Next vs Step 4 Submit */}
        <div
          className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-md border border-line-subtle bg-surface/95 px-4 py-3 shadow-md backdrop-blur"
          data-testid="wizard-sticky-bar"
        >
          <button
            type="button"
            className="btn text-sm"
            disabled={step === 0}
            onClick={() => setStep((prev) => Math.max(0, prev - 1))}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Bước trước
          </button>

          <span className="text-xs font-medium text-ink-muted">
            Bước <strong className="mono text-ink-primary">{step + 1}</strong> /{' '}
            {STEP_LABELS.length} · {STEP_SUBTITLES[step]}
          </span>

          {step < STEP_LABELS.length - 1 ? (
            <button
              key="btn-next-step"
              type="button"
              className="btn btn-primary text-sm"
              onClick={handleNext}
            >
              Tiếp theo
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              key="btn-submit-lab"
              type="submit"
              className="btn btn-primary text-sm"
              disabled={submitting}
              aria-busy={submitting}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {submitting ? 'Đang tạo bài Lab...' : 'Tạo bài Lab'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
