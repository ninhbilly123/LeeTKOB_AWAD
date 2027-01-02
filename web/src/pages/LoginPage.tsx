import React, { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Code2, Eye, EyeOff, Moon, Sparkles, Sun, Users, X } from 'lucide-react';
import { useApiClient } from '../api/api-context';
import { DEMO_ACCOUNTS } from '../api/mock-seed';
import { defaultHomePathForRole, useAuth } from '../auth/auth-context-core';
import { AppFooter } from '../components/AppFooter';
import { ProblemBanner } from '../components/ProblemBanner';
import { useTheme } from '../components/theme-context';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';
import type { UserRole } from '../types/auth';
import { isApiError, type Rfc9457ProblemDetails } from '../types/problem-details';

type AuthMode = 'login' | 'register';

const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface QuickDemoAccount {
  email: string;
  password: string;
  displayName: string;
  role: UserRole;
  summary: string;
}

const BACKEND_DEMO_ACCOUNTS: QuickDemoAccount[] = [
  {
    email: 'admin@leetkob.edu.vn',
    password: 'admin123',
    displayName: 'Admin Hệ Thống',
    role: 'ADMIN',
    summary: 'Quản lý danh sách lớp học và gán Trợ giảng phụ trách (DB seed)',
  },
  {
    email: 'ta1@leetkob.edu.vn',
    password: 'ta123',
    displayName: 'TA 1 (CSC10002-24CLC1)',
    role: 'TA',
    summary: 'Phụ trách lớp CSC10002-24CLC1 — tạo Lab, soát ràng buộc & Publish',
  },
  {
    email: 'ta2@leetkob.edu.vn',
    password: 'ta123',
    displayName: 'TA 2 (CSC10002-24CLC2)',
    role: 'TA',
    summary: 'Phụ trách lớp CSC10002-24CLC2 — kiểm thử cách ly 403 khác lớp',
  },
  {
    email: 'student1@leetkob.edu.vn',
    password: 'student123',
    displayName: 'Sinh viên 1 (CSC10002-24CLC1)',
    role: 'STUDENT',
    summary: 'Ghi danh lớp CSC10002-24CLC1 — đọc đề, nộp C++17 & xem điểm sau Publish',
  },
  {
    email: 'student2@leetkob.edu.vn',
    password: 'student123',
    displayName: 'SV Phạm Gia Hân (CSC10002-24CLC1)',
    role: 'STUDENT',
    summary: 'Ghi danh lớp CSC10002-24CLC1 — kiểm thử cách ly bài nộp giữa các sinh viên',
  },
];

function roleDotColor(role: UserRole): string {
  if (role === 'ADMIN') return 'bg-violet-500';
  if (role === 'TA') return 'bg-blue-500';
  return 'bg-emerald-500';
}

function validateRegisterName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Vui lòng nhập họ và tên.';
  if (trimmed.length < 2 || trimmed.length > 100) {
    return 'Họ và tên phải có từ 2 đến 100 ký tự.';
  }
  return null;
}

function validateRegisterEmail(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Vui lòng nhập địa chỉ email.';
  if (!SIMPLE_EMAIL_PATTERN.test(trimmed)) {
    return 'Email chưa đúng định dạng (ví dụ: sv@leetkob.edu.vn).';
  }
  return null;
}

function validateRegisterPassword(value: string): string | null {
  if (!value) return 'Vui lòng nhập mật khẩu.';
  if (value.length < 8) return 'Mật khẩu phải có ít nhất 8 ký tự.';
  if (value.length > 128) return 'Mật khẩu không được vượt quá 128 ký tự.';
  return null;
}

export function LoginPage() {
  const api = useApiClient();
  const { login, register, expiredMessage } = useAuth();
  const navigate = useNavigate();
  const { resolvedTheme, toggleTheme } = useTheme();

  const showDemoAccounts =
    api.mode === 'mock' || import.meta.env.VITE_SHOW_DEMO_ACCOUNTS === 'true';
  const demoAccounts: QuickDemoAccount[] =
    api.mode === 'mock' ? DEMO_ACCOUNTS : BACKEND_DEMO_ACCOUNTS;

  const [authMode, setAuthMode] = useState<AuthMode>('login');

  // Login form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [touched, setTouched] = useState({ email: false, password: false });
  const [submitted, setSubmitted] = useState(false);

  // Sign-up form state (student self-registration)
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regTouched, setRegTouched] = useState({ name: false, email: false, password: false });
  const [regSubmitted, setRegSubmitted] = useState(false);

  const loginEmailRef = useRef<HTMLInputElement>(null);
  const loginPasswordRef = useRef<HTMLInputElement>(null);
  const regNameRef = useRef<HTMLInputElement>(null);
  const regEmailRef = useRef<HTMLInputElement>(null);
  const regPasswordRef = useRef<HTMLInputElement>(null);
  const demoDialogRef = useRef<HTMLDialogElement | null>(null);

  const openDemoDialog = () => {
    const dialog = demoDialogRef.current;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  };

  const closeDemoDialog = () => {
    const dialog = demoDialogRef.current;
    if (!dialog) return;
    if (typeof dialog.close === 'function') {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  };

  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<Rfc9457ProblemDetails | null>(null);

  const emailError =
    (touched.email || submitted) && !email.trim() ? 'Vui lòng nhập email trường.' : null;
  const passwordError =
    (touched.password || submitted) && !password ? 'Vui lòng nhập mật khẩu.' : null;

  const regNameError = regTouched.name || regSubmitted ? validateRegisterName(regName) : null;
  const regEmailError = regTouched.email || regSubmitted ? validateRegisterEmail(regEmail) : null;
  const regPasswordError =
    regTouched.password || regSubmitted ? validateRegisterPassword(regPassword) : null;

  const switchAuthMode = (nextMode: AuthMode) => {
    setAuthMode(nextMode);
    setProblem(null);
  };

  const doLogin = async (targetEmail: string, targetPassword: string) => {
    setProblem(null);
    setSubmitting(true);
    try {
      const session = await login({ email: targetEmail, password: targetPassword });
      navigate(defaultHomePathForRole(session.user.role), { replace: true });
    } catch (err) {
      if (isApiError(err)) {
        setProblem(err.problem);
      } else {
        setProblem({
          type: 'https://leetkob.edu.vn/errors/unexpected',
          title: 'Đăng nhập thất bại',
          status: 500,
          detail: 'Không thể hoàn tất đăng nhập. Vui lòng thử lại.',
          instance: '/auth/login',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!email.trim()) {
      loginEmailRef.current?.focus();
      return;
    }
    if (!password) {
      loginPasswordRef.current?.focus();
      return;
    }
    await doLogin(email, password);
  };

  const handleRegisterSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setRegSubmitted(true);
    setProblem(null);

    const nameErr = validateRegisterName(regName);
    const emailErr = validateRegisterEmail(regEmail);
    const passwordErr = validateRegisterPassword(regPassword);

    if (nameErr) {
      regNameRef.current?.focus();
      return;
    }
    if (emailErr) {
      regEmailRef.current?.focus();
      return;
    }
    if (passwordErr) {
      regPasswordRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const session = await register({
        displayName: regName.trim(),
        email: regEmail.trim(),
        password: regPassword,
      });
      navigate(defaultHomePathForRole(session.user.role), { replace: true });
    } catch (err) {
      if (isApiError(err)) {
        setProblem(err.problem);
      } else {
        setProblem({
          type: 'https://leetkob.edu.vn/errors/unexpected',
          title: 'Đăng ký thất bại',
          status: 500,
          detail: 'Không thể tạo tài khoản lúc này. Vui lòng thử lại.',
          instance: '/auth/register',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-canvas lg:h-screen lg:grid-cols-12 lg:overflow-hidden">
      {/* LEFT PANEL: Brand & Pipeline Showcase (7 cols on desktop, fixed viewport height) */}
      <section
        aria-hidden="true"
        className="relative hidden flex-col justify-center overflow-hidden bg-[#060b18] p-10 text-slate-100 lg:col-span-7 lg:flex lg:h-screen xl:p-14"
        style={{ colorScheme: 'dark' }}
      >
        <div className="pointer-events-none absolute -left-24 -top-24 h-96 w-96 rounded-full bg-blue-600/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 right-0 h-96 w-96 rounded-full bg-indigo-500/20 blur-3xl" />

        <div className="relative z-10 mx-auto w-full max-w-2xl space-y-8">
          {/* Brand */}
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-lg shadow-blue-600/30">
              <Code2 className="h-5 w-5" />
            </div>
            <div>
              <div className="text-lg font-extrabold tracking-tight text-white">LeeTKOB</div>
              <div className="mono text-xs text-slate-300">CSC13114 · Chấm bài Lab C++17</div>
            </div>
          </div>

          {/* Headline & Pipeline Preview */}
          <div className="space-y-6">
            <div className="space-y-3">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-400/35 bg-blue-500/15 px-3 py-1 text-xs font-semibold text-blue-200">
                <Sparkles className="h-3.5 w-3.5" />
                Chấm tự động kết hợp Trợ giảng duyệt
              </span>
              <p className="m-0 text-4xl font-extrabold leading-tight tracking-tight text-white">
                Chấm Lab C++17 an toàn,
                <br />
                soát ràng buộc có bằng chứng.
              </p>
              <p className="m-0 max-w-xl text-sm leading-relaxed text-slate-300">
                Biên dịch trong sandbox cách ly 9 lớp, kiểm tra luật cứng bằng Tree-sitter AST trước
                khi gọi mô hình ngữ nghĩa, và luôn giữ quyền công bố điểm thuộc về Trợ giảng.
              </p>
            </div>

            {/* Floating Pipeline Preview Card */}
            <div className="overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900/90 shadow-2xl shadow-black/50 backdrop-blur">
              <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
                  <span className="mono ml-2 text-xs text-slate-300">
                    sort_merge.cpp — Quy trình chấm
                  </span>
                </div>
                <span className="mono rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                  AC 7/7 · 8ms
                </span>
              </div>

              <div className="mono divide-y divide-slate-800/80 text-xs">
                <div className="space-y-1 bg-slate-950/60 p-4">
                  <div className="flex gap-4 text-slate-200">
                    <span className="w-6 select-none text-right text-slate-400">08</span>
                    <span>
                      <span className="text-purple-300">void</span>{' '}
                      <span className="text-blue-300">mergeSort</span>(int a[], int n) {'{'}
                    </span>
                  </div>
                  <div className="flex gap-4 rounded border-l-2 border-rose-500 bg-rose-500/15 py-0.5 text-rose-50">
                    <span className="w-6 select-none text-right text-rose-300">09</span>
                    <span>
                      &nbsp;&nbsp;std::sort(a, a + n);{' '}
                      <span className="text-rose-200">{'// C1: cấm dùng std::sort'}</span>
                    </span>
                  </div>
                  <div className="flex gap-4 text-slate-200">
                    <span className="w-6 select-none text-right text-slate-400">10</span>
                    <span>{'}'}</span>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 p-3 text-[11px]">
                  <div className="rounded-lg border border-slate-700/80 bg-slate-900 p-2.5">
                    <div className="font-medium text-slate-200">1. Chấm Sandbox</div>
                    <div className="mt-0.5 font-semibold text-emerald-400">
                      Đạt 7/7 test · Cách ly mạng
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-700/80 bg-slate-900 p-2.5">
                    <div className="font-medium text-slate-200">2. Soát AST &amp; LLM</div>
                    <div className="mt-0.5 font-semibold text-rose-400">Vi phạm C1 (Dòng 9)</div>
                  </div>
                  <div className="rounded-lg border border-slate-700/80 bg-slate-900 p-2.5">
                    <div className="font-medium text-slate-200">3. Trợ giảng duyệt</div>
                    <div className="mt-0.5 font-semibold text-amber-300">
                      Chờ duyệt &amp; công bố điểm
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* RIGHT PANEL: Focused Auth Form (5 cols on desktop, scrolls independently without shifting left panel) */}
      <div
        className="flex min-h-screen flex-col justify-between bg-surface px-6 py-6 text-ink-primary sm:px-10 lg:col-span-5 lg:h-screen lg:min-h-0 lg:overflow-y-auto lg:px-12 xl:px-14"
        style={{ scrollbarGutter: 'stable' }}
      >
        {/* Top bar: mobile logo + Theme toggle */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 lg:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-sm bg-brand-600 text-brand-on">
              <Code2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-base font-extrabold tracking-tight text-ink-primary">
              LeeTKOB
            </span>
          </div>

          <div className="ml-auto">
            <Button
              variant="outline"
              size="sm"
              onClick={toggleTheme}
              aria-label="Chuyển đổi giao diện sáng và tối"
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{resolvedTheme === 'dark' ? 'Chế độ Sáng' : 'Chế độ Tối'}</span>
            </Button>
          </div>
        </div>

        {/* Center Auth Form */}
        <div className="mx-auto my-auto w-full max-w-md py-6">
          <div className="mb-6">
            <h1
              id="login-page-heading"
              tabIndex={-1}
              className="m-0 text-3xl font-extrabold tracking-tight text-ink-primary"
            >
              Đăng nhập LeeTKOB
            </h1>
          </div>

          {expiredMessage && (
            <div className="notice-box mb-4" role="status">
              {expiredMessage}
            </div>
          )}

          {problem && <ProblemBanner problem={problem} />}

          {/* Shadcn Segmented Auth Mode Switcher */}
          <div
            role="tablist"
            aria-label="Chế độ xác thực"
            className="mb-5 grid grid-cols-2 rounded-md border border-line-subtle bg-subtle p-1 text-sm font-semibold"
          >
            <button
              id="auth-tab-login"
              type="button"
              role="tab"
              aria-selected={authMode === 'login'}
              aria-controls="auth-panel-login"
              onClick={() => switchAuthMode('login')}
              className={cn(
                'rounded-sm px-3 py-2 text-sm font-semibold transition-all',
                authMode === 'login'
                  ? 'bg-surface text-ink-primary shadow-sm'
                  : 'text-ink-muted hover:text-ink-primary',
              )}
            >
              Đăng nhập
            </button>
            <button
              id="auth-tab-register"
              type="button"
              role="tab"
              aria-selected={authMode === 'register'}
              aria-controls="auth-panel-register"
              onClick={() => switchAuthMode('register')}
              className={cn(
                'rounded-sm px-3 py-2 text-sm font-semibold transition-all',
                authMode === 'register'
                  ? 'bg-surface text-ink-primary shadow-sm'
                  : 'text-ink-muted hover:text-ink-primary',
              )}
            >
              Đăng ký (Sinh viên)
            </button>
          </div>

          {authMode === 'login' ? (
            <div id="auth-panel-login" role="tabpanel" aria-labelledby="auth-tab-login">
              <form onSubmit={handleSubmit} noValidate className="space-y-4">
                <div className="field mb-0">
                  <label htmlFor="login-email">Email hoặc tên đăng nhập</label>
                  <input
                    ref={loginEmailRef}
                    id="login-email"
                    name="email"
                    type="text"
                    autoComplete="username"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint="next"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onBlur={() => setTouched((prev) => ({ ...prev, email: true }))}
                    aria-invalid={emailError ? 'true' : 'false'}
                    aria-describedby={emailError ? 'login-email-error' : undefined}
                    placeholder="ta1@leetkob.edu.vn hoặc ta1"
                    required
                  />
                  {emailError && (
                    <span id="login-email-error" className="field-error">
                      {emailError}
                    </span>
                  )}
                </div>

                <div className="field mb-0">
                  <label htmlFor="login-password">Mật khẩu</label>
                  <div className="flex items-stretch gap-2">
                    <input
                      ref={loginPasswordRef}
                      id="login-password"
                      name="password"
                      type={showLoginPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      enterKeyHint="done"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onBlur={() => setTouched((prev) => ({ ...prev, password: true }))}
                      aria-invalid={passwordError ? 'true' : 'false'}
                      aria-describedby={passwordError ? 'login-password-error' : undefined}
                      className="min-w-0 flex-1"
                      required
                    />
                    <Button
                      variant="outline"
                      size="md"
                      aria-pressed={showLoginPassword}
                      aria-controls="login-password"
                      aria-label={showLoginPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      onClick={() => setShowLoginPassword((prev) => !prev)}
                      className="h-auto w-11 shrink-0 self-stretch border-line-strong px-0"
                    >
                      {showLoginPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                  {passwordError && (
                    <span id="login-password-error" className="field-error">
                      {passwordError}
                    </span>
                  )}
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={submitting}
                  aria-busy={submitting}
                  className="w-full"
                >
                  <span>{submitting ? 'Đang đăng nhập...' : 'Đăng nhập'}</span>
                  {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
                </Button>
              </form>
            </div>
          ) : (
            <div id="auth-panel-register" role="tabpanel" aria-labelledby="auth-tab-register">
              <p className="field-hint mb-3 mt-0">
                Tài khoản tự đăng ký luôn có vai trò <strong>Sinh viên (STUDENT)</strong>. Sau khi
                tạo tài khoản, bạn có thể nhập mã mời (ví dụ:{' '}
                <span className="mono">LK-24CLC1</span>) để tham gia lớp học.
              </p>

              <form onSubmit={handleRegisterSubmit} noValidate className="space-y-3.5">
                <div className="field mb-0">
                  <label htmlFor="register-name">Họ và tên</label>
                  <span id="register-name-hint" className="field-hint">
                    Hỗ trợ đầy đủ tiếng Việt có dấu (2–100 ký tự).
                  </span>
                  <input
                    ref={regNameRef}
                    id="register-name"
                    name="name"
                    type="text"
                    autoComplete="name"
                    enterKeyHint="next"
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    onBlur={() => setRegTouched((prev) => ({ ...prev, name: true }))}
                    aria-invalid={regNameError ? 'true' : 'false'}
                    aria-describedby={
                      regNameError ? 'register-name-hint register-name-error' : 'register-name-hint'
                    }
                    placeholder="Nguyễn Văn An"
                    required
                  />
                  {regNameError && (
                    <span id="register-name-error" className="field-error">
                      {regNameError}
                    </span>
                  )}
                </div>

                <div className="field mb-0">
                  <label htmlFor="register-email">Email</label>
                  <span id="register-email-hint" className="field-hint">
                    Dùng email trường để đăng nhập và nhận kết quả chấm bài.
                  </span>
                  <input
                    ref={regEmailRef}
                    id="register-email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint="next"
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    onBlur={() => setRegTouched((prev) => ({ ...prev, email: true }))}
                    aria-invalid={regEmailError ? 'true' : 'false'}
                    aria-describedby={
                      regEmailError
                        ? 'register-email-hint register-email-error'
                        : 'register-email-hint'
                    }
                    placeholder="an.nguyen@leetkob.edu.vn"
                    required
                  />
                  {regEmailError && (
                    <span id="register-email-error" className="field-error">
                      {regEmailError}
                    </span>
                  )}
                </div>

                <div className="field mb-0">
                  <label htmlFor="register-password">Mật khẩu</label>
                  <span id="register-password-hint" className="field-hint">
                    Tối thiểu 8 ký tự. Hỗ trợ dán từ trình quản lý mật khẩu.
                  </span>
                  <div className="flex items-stretch gap-2">
                    <input
                      ref={regPasswordRef}
                      id="register-password"
                      name="password"
                      type={showRegPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={128}
                      enterKeyHint="done"
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      onBlur={() => setRegTouched((prev) => ({ ...prev, password: true }))}
                      aria-invalid={regPasswordError ? 'true' : 'false'}
                      aria-describedby={
                        regPasswordError
                          ? 'register-password-hint register-password-error'
                          : 'register-password-hint'
                      }
                      className="min-w-0 flex-1"
                      required
                    />
                    <Button
                      variant="outline"
                      size="md"
                      aria-pressed={showRegPassword}
                      aria-controls="register-password"
                      aria-label={showRegPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      onClick={() => setShowRegPassword((prev) => !prev)}
                      className="h-auto w-11 shrink-0 self-stretch border-line-strong px-0"
                    >
                      {showRegPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                  {regPasswordError && (
                    <span id="register-password-error" className="field-error">
                      {regPasswordError}
                    </span>
                  )}
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={submitting}
                  aria-busy={submitting}
                  className="w-full"
                >
                  {submitting ? 'Đang tạo tài khoản...' : 'Tạo tài khoản Sinh viên'}
                </Button>
              </form>
            </div>
          )}

          {/* Compact Quick Demo Accounts Trigger + Popup Dialog (hidden automatically on Production unless explicitly enabled) */}
          {showDemoAccounts && (
            <>
              <div className="mt-5 border-t border-line-subtle pt-4">
                <Button
                  variant="outline"
                  size="md"
                  className="w-full justify-center text-ink-secondary hover:text-ink-primary"
                  onClick={openDemoDialog}
                >
                  <Users className="h-4 w-4" aria-hidden="true" />
                  <span>Chọn tài khoản mẫu ({demoAccounts.length})</span>
                </Button>
              </div>

              <dialog
                ref={demoDialogRef}
                className="app-dialog"
                style={{ maxWidth: 'min(480px, 92vw)' }}
                aria-labelledby="demo-accounts-heading"
                {...({ closedby: 'any' } as Record<string, string>)}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2
                      id="demo-accounts-heading"
                      className="m-0 text-base font-bold text-ink-primary"
                    >
                      Chọn tài khoản mẫu
                    </h2>
                    <p className="m-0 mt-0.5 text-xs text-ink-muted">
                      Đăng nhập nhanh theo vai trò ({demoAccounts.length} tài khoản)
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Đóng hộp thoại tài khoản mẫu"
                    onClick={closeDemoDialog}
                    className="h-8 w-8 shrink-0 px-0"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>

                <ul className="m-0 grid list-none gap-2 p-0">
                  {demoAccounts.map((acc) => (
                    <li
                      key={acc.email}
                      className="flex items-center justify-between gap-2.5 rounded-sm border border-line-subtle bg-subtle/50 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                          <span
                            className={cn(
                              'h-1.5 w-1.5 shrink-0 rounded-full',
                              roleDotColor(acc.role),
                            )}
                            aria-hidden="true"
                          />
                          <span className="truncate">{acc.displayName}</span>
                          <span className="mono shrink-0 text-[10px] text-brand-600">
                            [{acc.role}]
                          </span>
                        </div>
                        <div className="mono mt-0.5 truncate text-[11px] text-ink-muted">
                          {acc.email}
                        </div>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={submitting}
                        title={acc.summary}
                        className="h-8 shrink-0 px-3 text-xs"
                        onClick={() => {
                          closeDemoDialog();
                          setAuthMode('login');
                          setEmail(acc.email);
                          setPassword(acc.password);
                          void doLogin(acc.email, acc.password);
                        }}
                      >
                        Vào ngay
                      </Button>
                    </li>
                  ))}
                </ul>
              </dialog>
            </>
          )}
        </div>

        {/* Integrated AppFooter preserves PA#5/PA#6 Build SHA & contentinfo landmark on /login */}
        <AppFooter compact />
      </div>
    </div>
  );
}
