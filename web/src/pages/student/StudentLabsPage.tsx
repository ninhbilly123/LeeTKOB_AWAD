import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Code2, KeyRound } from 'lucide-react';
import { useApiClient } from '../../api/api-context';
import { useAuth } from '../../auth/auth-context-core';
import { ProblemBanner } from '../../components/ProblemBanner';
import tableStyles from '../../components/ResponsiveTable.module.css';
import { EmptyPanel, ForbiddenPanel, LoadingPanel } from '../../components/StatePanels';
import { Badge } from '../../components/ui/Badge';
import { JudgeVerdictBadge } from '../../components/VerdictBadge';
import { Link, useNavigate } from 'react-router-dom';
import type { ClassSummary, LabSummary } from '../../types/lab';
import { isApiError, type Rfc9457ProblemDetails } from '../../types/problem-details';
import { formatDateTimeVi } from '../../utils/utf8';

export function StudentLabsPage() {
  const api = useApiClient();
  const { session, logout, setExpiredMessage } = useAuth();
  const navigate = useNavigate();

  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [labs, setLabs] = useState<LabSummary[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('ALL');
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<Rfc9457ProblemDetails | null>(null);

  const [inviteCode, setInviteCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinProblem, setJoinProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [joinNotice, setJoinNotice] = useState<string | null>(null);

  const loadLabs = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setProblem(null);
    try {
      const clsRes = await api.listClasses(session.accessToken);
      setClasses(clsRes.items);
      const allLabs: LabSummary[] = [];
      for (const cls of clsRes.items) {
        const res = await api.listClassLabs(session.accessToken, cls.id);
        allLabs.push(...res.items);
      }
      setLabs(allLabs);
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
  }, [api, logout, navigate, session, setExpiredMessage]);

  useEffect(() => {
    void loadLabs();
  }, [loadLabs]);

  const handleJoinClass = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session || !api.joinClassByInviteCode) return;
    setJoining(true);
    setJoinProblem(null);
    setJoinNotice(null);
    try {
      const joined = await api.joinClassByInviteCode(session.accessToken, inviteCode);
      setJoinNotice(`Đã tham gia lớp ${joined.code} — ${joined.name}.`);
      setInviteCode('');
      await loadLabs();
    } catch (err) {
      if (isApiError(err)) {
        if (err.status === 401) {
          logout();
          setExpiredMessage('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
          navigate('/login', { replace: true });
          return;
        }
        setJoinProblem(err.problem);
      }
    } finally {
      setJoining(false);
    }
  };

  if (problem && (problem.status === 403 || problem.status === 404)) {
    return <ForbiddenPanel status={problem.status} message={problem.detail} />;
  }

  const visibleLabs =
    selectedClassId === 'ALL' ? labs : labs.filter((l) => l.classId === selectedClassId);
  const nowMs = Date.now();

  return (
    <div className="container-page space-y-4">
      <div className="rounded-md border border-line-subtle bg-surface px-4 py-3.5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h1 id="main-content" tabIndex={-1} className="m-0 text-xl font-bold sm:text-2xl">
              Bài Lab của tôi
            </h1>
            <p className="m-0 text-sm text-ink-secondary">
              Chọn bài Lab trong lớp đang ghi danh để đọc đề, xem ràng buộc và nộp mã nguồn C++17.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Badge variant="brand" className="mono">
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                {classes.length} lớp đang học
              </Badge>
              <Badge variant="neutral" className="mono">
                {visibleLabs.length} bài Lab
              </Badge>
            </div>
          </div>

          {classes.length > 1 && (
            <div className="field !mb-0 min-w-[220px]">
              <label htmlFor="student-class-filter" className="!text-xs text-ink-muted">
                Lọc theo lớp
              </label>
              <select
                id="student-class-filter"
                className="!py-1.5 text-sm"
                value={selectedClassId}
                onChange={(e) => setSelectedClassId(e.target.value)}
              >
                <option value="ALL">Tất cả lớp ({classes.length})</option>
                {classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.code} — {cls.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {api.joinClassByInviteCode && (
        <form
          onSubmit={handleJoinClass}
          className="card flex flex-wrap items-end gap-3 !p-4"
          aria-label="Tham gia lớp học bằng mã mời"
        >
          <div className="field !mb-0 min-w-[220px] flex-1">
            <label htmlFor="join-invite-code" className="inline-flex items-center gap-1.5 !text-xs">
              <KeyRound className="h-3.5 w-3.5 text-brand-600" aria-hidden="true" />
              Tham gia lớp bằng mã mời (FAQ-01)
            </label>
            <input
              id="join-invite-code"
              name="inviteCode"
              type="text"
              className="mono !py-1.5 text-sm"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Nhập mã mời lớp (ví dụ: LK-24CLC2)"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              required
            />
          </div>
          <button
            type="submit"
            className="btn btn-primary !py-1.5 text-sm"
            disabled={joining || !inviteCode.trim()}
            aria-busy={joining}
          >
            {joining ? 'Đang tham gia...' : 'Tham gia lớp'}
          </button>
        </form>
      )}

      {joinProblem && <ProblemBanner problem={joinProblem} />}
      {joinNotice && (
        <div className="notice-box" role="status">
          {joinNotice}
        </div>
      )}

      {problem && <ProblemBanner problem={problem} onRetry={loadLabs} />}

      {loading ? (
        <LoadingPanel message="Đang tải danh sách bài Lab..." />
      ) : visibleLabs.length === 0 ? (
        <EmptyPanel
          title="Chưa có bài Lab nào được mở"
          description="Khi Trợ giảng mở bài Lab mới trong lớp của bạn, bài sẽ xuất hiện tại đây."
        />
      ) : (
        <div
          className={tableStyles.wrapper}
          tabIndex={0}
          role="region"
          aria-labelledby="stu-labs-cap"
        >
          <table className={tableStyles.table}>
            <caption id="stu-labs-cap">Danh sách bài Lab đang học ({visibleLabs.length})</caption>
            <thead>
              <tr>
                <th scope="col">Bài Lab</th>
                <th scope="col">Lớp</th>
                <th scope="col">Hạn nộp</th>
                <th scope="col">Kết quả test gần nhất</th>
                <th scope="col">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {visibleLabs.map((lab) => {
                const isClosed = Date.parse(lab.deadline) < nowMs;
                const isUpcoming = lab.openedAt ? Date.parse(lab.openedAt) > nowMs : false;
                return (
                  <tr key={lab.id}>
                    <th scope="row" className="font-semibold text-ink-primary">
                      {lab.title}
                    </th>
                    <td data-label="Lớp" className="mono">
                      <Badge variant="brand" className="mono">
                        {lab.classCode}
                      </Badge>
                    </td>
                    <td data-label="Hạn nộp" className="mono whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            isUpcoming
                              ? 'bg-status-warn-border'
                              : isClosed
                                ? 'bg-status-fail-border'
                                : 'bg-status-pass-border'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="text-xs sm:text-sm">{formatDateTimeVi(lab.deadline)}</span>
                      </div>
                    </td>
                    <td data-label="Kết quả test gần nhất">
                      {lab.latestStudentVerdict ? (
                        <JudgeVerdictBadge verdict={lab.latestStudentVerdict} />
                      ) : (
                        <Badge variant="neutral">Chưa nộp</Badge>
                      )}
                    </td>
                    <td data-label="Thao tác">
                      <Link
                        to={`/student/labs/${lab.id}`}
                        className="btn btn-primary whitespace-nowrap !px-3 !py-1.5 text-xs no-underline hover:no-underline"
                      >
                        <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Làm bài &amp; Nộp C++
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
