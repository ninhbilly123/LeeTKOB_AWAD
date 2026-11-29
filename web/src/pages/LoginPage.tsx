import React, { useRef, useState } from 'react';
import { useApiClient } from '../api/api-context';
import { DEMO_ACCOUNTS } from '../api/mock-seed';
import { defaultHomePathForRole, useAuth } from '../auth/auth-context-core';
import { ProblemBanner } from '../components/ProblemBanner';
import { useRouter } from '../router/router-core';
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
  const { navigate } = useRouter();

  const showDemoAccounts =
    api.mode === 'mock' || import.meta.env.VITE_SHOW_DEMO_ACCOUNTS === 'true';
  const demoAccounts: QuickDemoAccount[] =
    api.mode === 'mock' ? DEMO_ACCOUNTS : BACKEND_DEMO_ACCOUNTS;

  const [authMode, setAuthMode] = useState<AuthMode>('login');

  // Login form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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
    <div className="container-page" style={{ maxWidth: '860px' }}>
      <h1 id="main-content" tabIndex={-1} style={{ marginTop: 0 }}>
        Đăng nhập LeeTKOB
      </h1>
      <p style={{ color: 'var(--text-secondary)', marginTop: '-0.35rem', marginBottom: '1.25rem' }}>
        Hệ thống chấm Lab C++17 và soát ràng buộc kỹ thuật có sự xác nhận của Trợ giảng.
      </p>

      {expiredMessage && (
        <div className="notice-box" role="status" style={{ marginBottom: '1rem' }}>
          {expiredMessage}
        </div>
      )}

      {problem && <ProblemBanner problem={problem} />}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: '1.25rem',
          alignItems: 'start',
        }}
      >
        <section className="card" aria-labelledby="login-form-heading">
          <h2 id="login-form-heading" style={{ marginTop: 0, fontSize: '1.15rem' }}>
            {authMode === 'login' ? 'Tài khoản của bạn' : 'Đăng ký tài khoản Sinh viên'}
          </h2>

          <div className="tablist" role="tablist" aria-label="Chế độ xác thực">
            <button
              id="auth-tab-login"
              type="button"
              role="tab"
              className="tab-btn"
              aria-selected={authMode === 'login'}
              aria-controls="auth-panel-login"
              onClick={() => switchAuthMode('login')}
            >
              Đăng nhập
            </button>
            <button
              id="auth-tab-register"
              type="button"
              role="tab"
              className="tab-btn"
              aria-selected={authMode === 'register'}
              aria-controls="auth-panel-register"
              onClick={() => switchAuthMode('register')}
            >
              Đăng ký (Sinh viên)
            </button>
          </div>

          {authMode === 'login' ? (
            <div id="auth-panel-login" role="tabpanel" aria-labelledby="auth-tab-login">
              <form onSubmit={handleSubmit} noValidate>
                <div className="field">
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

                <div className="field">
                  <label htmlFor="login-password">Mật khẩu</label>
                  <input
                    ref={loginPasswordRef}
                    id="login-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    enterKeyHint="done"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onBlur={() => setTouched((prev) => ({ ...prev, password: true }))}
                    aria-invalid={passwordError ? 'true' : 'false'}
                    aria-describedby={passwordError ? 'login-password-error' : undefined}
                    required
                  />
                  {passwordError && (
                    <span id="login-password-error" className="field-error">
                      {passwordError}
                    </span>
                  )}
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                  aria-busy={submitting}
                  style={{ width: '100%' }}
                >
                  {submitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
                </button>
              </form>
            </div>
          ) : (
            <div id="auth-panel-register" role="tabpanel" aria-labelledby="auth-tab-register">
              <p className="field-hint" style={{ marginTop: 0, marginBottom: '0.9rem' }}>
                Tài khoản tự đăng ký luôn có vai trò <strong>Sinh viên (STUDENT)</strong>. Sau khi
                tạo tài khoản, bạn có thể nhập mã mời (ví dụ:{' '}
                <span className="mono">LK-24CLC1</span>) để tham gia lớp học.
              </p>

              <form onSubmit={handleRegisterSubmit} noValidate>
                <div className="field">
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

                <div className="field">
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

                <div className="field">
                  <label htmlFor="register-password">Mật khẩu</label>
                  <span id="register-password-hint" className="field-hint">
                    Tối thiểu 8 ký tự. Hỗ trợ dán từ trình quản lý mật khẩu.
                  </span>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'stretch' }}>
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
                      style={{ flex: 1, minWidth: 0 }}
                      required
                    />
                    <button
                      type="button"
                      className="btn"
                      aria-pressed={showRegPassword}
                      aria-controls="register-password"
                      onClick={() => setShowRegPassword((prev) => !prev)}
                      style={{ whiteSpace: 'nowrap' }}
                    >
                      {showRegPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    </button>
                  </div>
                  {regPasswordError && (
                    <span id="register-password-error" className="field-error">
                      {regPasswordError}
                    </span>
                  )}
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                  aria-busy={submitting}
                  style={{ width: '100%' }}
                >
                  {submitting ? 'Đang tạo tài khoản...' : 'Tạo tài khoản Sinh viên'}
                </button>
              </form>
            </div>
          )}
        </section>

        {showDemoAccounts && (
          <section className="card" aria-labelledby="demo-accounts-heading">
            <h2 id="demo-accounts-heading" style={{ marginTop: 0, fontSize: '1.15rem' }}>
              {api.mode === 'mock'
                ? '5 Tài khoản mẫu PA#3 (Chế độ Mock)'
                : '5 Tài khoản mẫu PA#3 (Chế độ Demo HTTP)'}
            </h2>
            <p className="field-hint" style={{ marginTop: '-0.25rem', marginBottom: '0.85rem' }}>
              Bấm chọn nhanh để kiểm thử cách ly quyền giữa Admin, 2 TA khác lớp và 2 Sinh viên.
            </p>
            <ul
              style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.6rem' }}
            >
              {demoAccounts.map((acc) => (
                <li
                  key={acc.email}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.65rem 0.8rem',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.6rem',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>
                      {acc.displayName}{' '}
                      <span
                        className="mono"
                        style={{ fontSize: '0.78rem', color: 'var(--brand-600)' }}
                      >
                        [{acc.role}]
                      </span>
                    </div>
                    <div className="field-hint">{acc.summary}</div>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    disabled={submitting}
                    onClick={() => {
                      setAuthMode('login');
                      setEmail(acc.email);
                      setPassword(acc.password);
                      void doLogin(acc.email, acc.password);
                    }}
                  >
                    Vào ngay
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
