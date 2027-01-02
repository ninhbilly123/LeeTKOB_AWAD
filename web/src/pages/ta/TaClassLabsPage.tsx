import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ClipboardCheck, Plus, SlidersHorizontal, UserPlus, Users } from 'lucide-react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { ProblemBanner } from '../../components/ProblemBanner';
import tableStyles from '../../components/ResponsiveTable.module.css';
import { EmptyPanel, ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { TaConstraintsModal } from '../../components/TaConstraintsModal';
import { Badge } from '../../components/ui/Badge';
import { CopyButton } from '../../components/ui/CopyButton';
import { Link, useNavigate } from 'react-router-dom';
import type { ClassSummary, LabSummary } from '../../types/lab';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import { formatDateTimeVi } from '../../utils/utf8';

interface TaClassLabsPageProps {
  classId?: string;
}

function parseIdentifiersInput(raw: string): string[] {
  const headerWords = new Set(['email', 'username', 'student', 'student_id', 'mssv', 'identifier']);
  return Array.from(
    new Set(
      raw
        .split(/[\r\n,;]+/)
        .map((token) => token.trim().replace(/^["']|["']$/g, ''))
        .filter((token) => token.length > 0 && !headerWords.has(token.toLowerCase())),
    ),
  );
}

export function TaClassLabsPage({ classId }: TaClassLabsPageProps) {
  const api = useApiClient();
  const { session, logout, setExpiredMessage } = useAuth();
  const navigate = useNavigate();

  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(classId ?? null);
  const [labs, setLabs] = useState<LabSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<Rfc9457ProblemDetails | null>(null);

  const enrollDialogRef = useRef<HTMLDialogElement | null>(null);
  const [identifiersText, setIdentifiersText] = useState('');
  const [enrolling, setEnrolling] = useState(false);
  const [enrollError, setEnrollError] = useState<Rfc9457ProblemDetails | null>(null);
  const [enrollNotice, setEnrollNotice] = useState<string | null>(null);
  const [editingConstraintsLabId, setEditingConstraintsLabId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setProblem(null);
    try {
      const clsRes = await api.listClasses(session.accessToken);
      setClasses(clsRes.items);
      const targetClassId = classId ?? clsRes.items[0]?.id ?? null;
      setSelectedClassId(targetClassId);

      if (targetClassId) {
        const labsRes = await api.listClassLabs(session.accessToken, targetClassId);
        setLabs(labsRes.items);
      } else {
        setLabs([]);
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
    }
  }, [api, classId, logout, navigate, session, setExpiredMessage]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openEnrollDialog = () => {
    setEnrollError(null);
    enrollDialogRef.current?.showModal();
  };

  const closeEnrollDialog = () => {
    enrollDialogRef.current?.close();
  };

  const handleCsvUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseIdentifiersInput(text);
    setIdentifiersText((prev) => {
      const merged = Array.from(new Set([...parseIdentifiersInput(prev), ...parsed]));
      return merged.join('\n');
    });
  };

  const handleEnrollSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session || !selectedClassId || !api.enrollStudents) return;
    const identifiers = parseIdentifiersInput(identifiersText);
    setEnrolling(true);
    setEnrollError(null);
    setEnrollNotice(null);
    try {
      const result = await api.enrollStudents(session.accessToken, selectedClassId, identifiers);
      const unknownSuffix =
        result.unknownIdentifiers.length > 0
          ? ` Không tìm thấy: ${result.unknownIdentifiers.join(', ')}.`
          : '';
      setEnrollNotice(
        `Đã ghi danh ${result.enrolledCount} sinh viên vào lớp thành công.${unknownSuffix}`,
      );
      setIdentifiersText('');
      closeEnrollDialog();
      await loadData();
    } catch (err) {
      if (isApiError(err)) {
        setEnrollError(err.problem);
      }
    } finally {
      setEnrolling(false);
    }
  };

  if (problem && (problem.status === 403 || problem.status === 404)) {
    return <ForbiddenPanel status={problem.status} message={problem.detail} />;
  }

  const activeClass = classes.find((c) => c.id === selectedClassId);
  const isAdmin = session?.user.role === 'ADMIN';
  const isTa = session?.user.role === 'TA';

  return (
    <div className="container-page space-y-4">
      <div className="rounded-md border border-line-subtle bg-surface px-4 py-3.5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            {isAdmin && (
              <Link
                to="/admin/classes"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-muted hover:text-brand-600"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Quay lại Quản lý Lớp học
              </Link>
            )}
            <h1 id="main-content" tabIndex={-1} className="m-0 text-xl font-bold sm:text-2xl">
              Quản lý Bài Lab
            </h1>
            <p className="m-0 text-sm text-ink-secondary">
              {activeClass
                ? `Lớp ${activeClass.code} — ${activeClass.name} (${activeClass.term})`
                : 'Chọn lớp bạn phụ trách để tạo Lab hoặc mở Hàng chờ Soát Ràng buộc.'}
            </p>
            {activeClass && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="inline-flex items-center gap-1.5 text-ink-muted">
                  Mã mời lớp:
                  <Badge variant="brand" className="mono">
                    {activeClass.inviteCode ?? 'Chưa có'}
                  </Badge>
                  {activeClass.inviteCode && (
                    <CopyButton
                      value={activeClass.inviteCode}
                      ariaLabel={`Sao chép mã mời ${activeClass.inviteCode}`}
                      toastMessage={`Đã sao chép mã mời ${activeClass.inviteCode}`}
                    />
                  )}
                </span>
                <Badge variant="neutral" className="mono">
                  <Users className="h-3.5 w-3.5" aria-hidden="true" />
                  Sĩ số: {activeClass.studentCount} sinh viên
                </Badge>
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {!isAdmin && classes.length > 1 && selectedClassId && (
              <div className="max-w-full">
                <label htmlFor="ta-class-switcher" className="sr-only">
                  Chuyển lớp phụ trách
                </label>
                <select
                  id="ta-class-switcher"
                  className="h-9 w-52 max-w-full truncate rounded-sm border border-line-strong bg-surface px-2.5 text-sm font-medium text-ink-primary"
                  title={activeClass ? `${activeClass.code} — ${activeClass.name}` : undefined}
                  value={selectedClassId}
                  onChange={(e) => navigate(`/ta/classes/${e.target.value}`)}
                >
                  {classes.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {cls.code} — {cls.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {selectedClassId && api.enrollStudents && (
              <button
                type="button"
                className="btn h-9 whitespace-nowrap text-sm"
                onClick={openEnrollDialog}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">+ </span>Thêm sinh viên / CSV
              </button>
            )}
            {selectedClassId && isTa && (
              <Link
                to={`/ta/classes/${selectedClassId}/labs/new`}
                className="btn btn-primary h-9 whitespace-nowrap text-sm no-underline hover:no-underline"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">+ </span>Tạo bài Lab mới
              </Link>
            )}
          </div>
        </div>
      </div>

      {enrollNotice && (
        <div className="notice-box" role="status">
          {enrollNotice}
        </div>
      )}

      {problem && <ProblemBanner problem={problem} onRetry={loadData} />}

      {loading ? (
        <LoadingPanel message="Đang tải danh sách bài Lab của lớp..." />
      ) : !selectedClassId ? (
        <EmptyPanel
          title="Chưa được phân công lớp nào"
          description="Liên hệ quản trị viên (Admin) để được gán vào lớp học."
        />
      ) : labs.length === 0 ? (
        <EmptyPanel
          title="Lớp chưa có bài Lab nào"
          description={
            isTa
              ? 'Tạo bài Lab mới với đề Markdown, bộ test và danh sách ràng buộc kỹ thuật.'
              : 'Lớp này hiện chưa có bài Lab nào. Trợ giảng phụ trách lớp có thể tạo bài Lab mới.'
          }
          action={
            isTa ? (
              <Link to={`/ta/classes/${selectedClassId}/labs/new`} className="btn btn-primary">
                + Tạo bài Lab đầu tiên
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div
          className={tableStyles.wrapper}
          tabIndex={0}
          role="region"
          aria-labelledby="ta-labs-cap"
        >
          <table className={tableStyles.table}>
            <caption id="ta-labs-cap">
              Bài Lab của lớp {activeClass?.code ?? selectedClassId} ({labs.length})
            </caption>
            <thead>
              <tr>
                <th scope="col">Bài Lab</th>
                <th scope="col">Hạn nộp</th>
                <th scope="col">Bài nộp / Chờ duyệt</th>
                <th scope="col">Trạng thái công bố</th>
                {isTa && <th scope="col">Thao tác</th>}
              </tr>
            </thead>
            <tbody>
              {labs.map((lab) => (
                <tr key={lab.id}>
                  <th scope="row">
                    <div className="font-semibold text-ink-primary">{lab.title}</div>
                    <div className="field-hint mono text-xs">{lab.id}</div>
                  </th>
                  <td data-label="Hạn nộp" className="mono whitespace-nowrap text-xs sm:text-sm">
                    {formatDateTimeVi(lab.deadline)}
                  </td>
                  <td data-label="Bài nộp / Chờ duyệt" className="whitespace-nowrap">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mono text-xs font-semibold text-ink-primary sm:text-sm">
                        {lab.submissionCount} bài nộp
                      </span>
                      {lab.pendingReviewCount > 0 && (
                        <Badge variant="info" className="mono">
                          {lab.pendingReviewCount} mục chờ duyệt
                        </Badge>
                      )}
                    </div>
                  </td>
                  <td data-label="Trạng thái công bố" className="whitespace-nowrap">
                    <Badge variant={lab.publishedAt ? 'pass' : 'warn'}>
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${lab.publishedAt ? 'bg-status-pass-border' : 'bg-status-warn-border'}`}
                        aria-hidden="true"
                      />
                      {lab.publishedAt ? 'Đã công bố' : 'Nháp — Chờ TA duyệt'}
                    </Badge>
                  </td>
                  {isTa && (
                    <td data-label="Thao tác">
                      <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
                        <Link
                          to={`/ta/labs/${lab.id}/review`}
                          className="btn btn-primary whitespace-nowrap !px-3 !py-1.5 text-xs no-underline hover:no-underline"
                        >
                          <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          Mở Hàng chờ Review
                        </Link>
                        {api.updateLabConstraints && (
                          <button
                            type="button"
                            className="btn whitespace-nowrap !px-3 !py-1.5 text-xs"
                            onClick={() => setEditingConstraintsLabId(lab.id)}
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                            Sửa ràng buộc
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <dialog
        ref={enrollDialogRef}
        className="app-dialog"
        aria-labelledby="enroll-students-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <h2 id="enroll-students-title" style={{ marginTop: 0 }}>
          Thêm sinh viên vào lớp {activeClass?.code ?? selectedClassId}
        </h2>
        <p className="field-hint" style={{ marginTop: 0 }}>
          Nhập danh sách email hoặc tên đăng nhập sinh viên (mỗi dòng hoặc phân cách bằng dấu phẩy),
          hoặc chọn tệp CSV từ máy.
        </p>
        {enrollError && <ProblemBanner problem={enrollError} />}
        <form onSubmit={handleEnrollSubmit}>
          <div className="field">
            <label htmlFor="enroll-csv-file">Tải tệp CSV danh sách sinh viên (tuỳ chọn)</label>
            <input
              id="enroll-csv-file"
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              onChange={handleCsvUpload}
            />
          </div>
          <div className="field">
            <label htmlFor="enroll-identifiers">Danh sách email / tên đăng nhập sinh viên</label>
            <textarea
              id="enroll-identifiers"
              name="identifiers"
              rows={5}
              className="mono"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={'student1@leetkob.edu.vn\nstudent2@leetkob.edu.vn'}
              value={identifiersText}
              onChange={(e) => setIdentifiersText(e.target.value)}
              required
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
            <button type="button" className="btn" onClick={closeEnrollDialog}>
              Hủy
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={enrolling}
              aria-busy={enrolling}
            >
              {enrolling ? 'Đang ghi danh...' : 'Ghi danh sinh viên'}
            </button>
          </div>
        </form>
      </dialog>

      {isTa && editingConstraintsLabId && (
        <TaConstraintsModal
          labId={editingConstraintsLabId}
          open={Boolean(editingConstraintsLabId)}
          onClose={() => setEditingConstraintsLabId(null)}
          onSaved={() => void loadData()}
        />
      )}
    </div>
  );
}
