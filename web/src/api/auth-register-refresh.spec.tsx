import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';

function makeFakeJwt(expSecFromNow = 3600): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = btoa(
    JSON.stringify({
      sub: 'std_new_01',
      role: 'STUDENT',
      exp: Math.floor(Date.now() / 1000) + expSecFromNow,
    }),
  );
  return `${header}.${payload}.signature`;
}

describe('Auth Registration, Automatic 401 Refresh & Logout Flow (A1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('HttpApiClient supports register, refreshSession, logoutSession, and automatic single-retry on 401', async () => {
    const freshAccess = makeFakeJwt(3600);
    const rotatedRefresh = makeFakeJwt(7 * 24 * 3600);
    const fetchMock = vi.fn<typeof fetch>();

    // 1. POST /auth/register
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          accessToken: 'expired-access-token',
          refreshToken: 'rt-initial',
          expiresIn: 3600,
          user: {
            id: 'std_new_01',
            username: 'an.nguyen',
            email: 'an.nguyen@leetkob.edu.vn',
            displayName: 'Nguyễn Văn An',
            role: 'STUDENT',
            classIds: [],
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // 2. First GET /classes fails with 401
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          type: 'https://leetkob.edu.vn/errors/unauthorized',
          title: 'Unauthorized',
          status: 401,
          detail: 'Token expired',
          instance: '/classes',
        }),
        { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
      ),
    );

    // 3. Handler calls POST /auth/refresh and returns rotated pair
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          accessToken: freshAccess,
          refreshToken: rotatedRefresh,
          expiresIn: 3600,
          user: {
            id: 'std_new_01',
            username: 'an.nguyen',
            email: 'an.nguyen@leetkob.edu.vn',
            displayName: 'Nguyễn Văn An',
            role: 'STUDENT',
            classIds: ['class_cs101'],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // 4. Retried GET /classes succeeds with refreshed accessToken
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              id: 'class_cs101',
              code: 'CSC10002-24CLC1',
              name: 'Kỹ thuật lập trình',
              term: 'HK2 2025-2026',
              inviteCode: 'LK-24CLC1',
              studentCount: 2,
              labCount: 2,
            },
          ],
          nextCursor: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // 5. POST /auth/logout revokes rotated refresh token
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ revoked: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const client = new HttpApiClient('/api');

    const session = await client.register({
      displayName: 'Nguyễn Văn An',
      email: 'an.nguyen@leetkob.edu.vn',
      password: 'Password2026!',
    });
    expect(session.refreshToken).toBe('rt-initial');
    expect(session.user.role).toBe('STUDENT');

    let latestRefreshToken = session.refreshToken!;
    client.setTokenRefreshHandler(async () => {
      const next = await client.refreshSession(latestRefreshToken);
      latestRefreshToken = next.refreshToken!;
      return next.accessToken;
    });

    const classesPage = await client.listClasses(session.accessToken);
    expect(classesPage.items).toHaveLength(1);
    expect(classesPage.items[0].code).toBe('CSC10002-24CLC1');
    expect(latestRefreshToken).toBe(rotatedRefresh);

    // Verify retry sent the fresh access token in Authorization header
    const retryInit = fetchMock.mock.calls[3]?.[1];
    expect((retryInit?.headers as Record<string, string>)?.Authorization).toBe(
      `Bearer ${freshAccess}`,
    );

    await client.logoutSession(latestRefreshToken);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock.mock.calls[4]?.[0]).toBe('/api/auth/logout');
  });

  it('LoginPage Sign-Up tab enforces accessible validation, autofill semantics, password toggle, and registers a new student into /student/labs', async () => {
    const mockClient = new MockApiClient({ judgeStepDelayMs: 0 });
    render(<App apiClient={mockClient} initialPath="/login" />);

    // Switch to Sign-Up tab
    fireEvent.click(screen.getByRole('tab', { name: /Đăng ký \(Sinh viên\)/i }));

    const nameInput = screen.getByLabelText(/Họ và tên/i) as HTMLInputElement;
    const emailInput = screen.getByLabelText(/^Email$/i) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(/^Mật khẩu$/i) as HTMLInputElement;

    // Verify modern-web-guidance autofill-sign-up-form & validate-input-after-interaction contracts
    expect(nameInput.getAttribute('autocomplete')).toBe('name');
    expect(emailInput.getAttribute('autocomplete')).toBe('username');
    expect(emailInput.getAttribute('type')).toBe('email');
    expect(passwordInput.getAttribute('autocomplete')).toBe('new-password');
    expect(passwordInput.getAttribute('type')).toBe('password');
    expect(nameInput.getAttribute('aria-invalid')).toBe('false');
    expect(emailInput.getAttribute('aria-invalid')).toBe('false');
    expect(passwordInput.getAttribute('aria-invalid')).toBe('false');
    // No duplicate confirm-password input
    expect(screen.queryByLabelText(/Xác nhận mật khẩu/i)).toBeNull();

    // Password show/hide toggle works and exposes aria-pressed
    const toggleBtn = screen.getByRole('button', { name: /Hiện mật khẩu/i });
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggleBtn);
    expect(passwordInput.getAttribute('type')).toBe('text');
    expect(screen.getByRole('button', { name: /Ẩn mật khẩu/i }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    // Submitting empty form focuses first invalid field and sets aria-invalid="true"
    fireEvent.click(screen.getByRole('button', { name: /Tạo tài khoản Sinh viên/i }));
    expect(nameInput.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(nameInput);
    expect(screen.getByText(/Vui lòng nhập họ và tên/i)).toBeTruthy();

    // Fill valid Unicode name, email, and >=8 char password and submit
    fireEvent.change(nameInput, { target: { value: 'Lê Hoàng Khánh Vy' } });
    fireEvent.change(emailInput, { target: { value: 'vy.le@leetkob.edu.vn' } });
    fireEvent.change(passwordInput, { target: { value: 'SecurePass2026!' } });

    fireEvent.click(screen.getByRole('button', { name: /Tạo tài khoản Sinh viên/i }));

    // Redirects to Student Labs and shows the newly registered Unicode display name
    await waitFor(() => {
      expect(screen.getByText(/Lê Hoàng Khánh Vy/i)).toBeTruthy();
      expect(screen.getByRole('heading', { name: /Bài Lab của tôi/i })).toBeTruthy();
    });

    // Stored session contains both accessToken and refreshToken
    const rawSession = window.sessionStorage.getItem('leetkob.session.v1');
    expect(rawSession).toBeTruthy();
    const parsedSession = JSON.parse(rawSession!) as {
      accessToken?: string;
      refreshToken?: string;
    };
    expect(parsedSession.accessToken).toBeTruthy();
    expect(parsedSession.refreshToken).toBeTruthy();

    // Clicking logout revokes the refresh token and clears sessionStorage
    const oldRefreshToken = parsedSession.refreshToken!;
    fireEvent.click(screen.getByRole('button', { name: /Đăng xuất/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Đăng nhập LeeTKOB/i })).toBeTruthy();
    });
    expect(window.sessionStorage.getItem('leetkob.session.v1')).toBeNull();
    await expect(mockClient.refreshSession(oldRefreshToken)).rejects.toThrow();
  });
});
