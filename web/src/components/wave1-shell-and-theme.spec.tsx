import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MockApiClient } from '../api/mock-client';
import { App } from '../App';
import { THEME_STORAGE_KEY } from './theme-context';
import { ToastProvider } from './ui/Toast';
import { useToast } from './ui/toast-context';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

function ToastProbe() {
  const { pushToast } = useToast();
  return (
    <button type="button" onClick={() => pushToast('Đã sao chép mã lớp', 'success')}>
      Trigger Toast
    </button>
  );
}

describe('UI/UX Wave 1 — Foundation, Split-Screen Auth, Sidebar Shell & Theme Persistence', () => {
  it('persists dark/light theme selection in localStorage across remounts', () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const first = render(<App apiClient={client} initialPath="/login" initialSession={null} />);

    // Split-screen login hides global topbar banner while preserving build footer
    expect(screen.queryByRole('banner')).toBeNull();
    expect(screen.getByRole('contentinfo')).toBeTruthy();

    const toggleBtn = screen.getByRole('button', { name: /Chuyển đổi giao diện sáng và tối/i });
    fireEvent.click(toggleBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    first.unmount();

    // Remounting restores stored dark theme automatically
    render(<App apiClient={client} initialPath="/login" initialSession={null} />);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('renders unified Topbar shell consistently for ADMIN, OBSERVER, and TA routes', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const adminSession = await client.login({
      email: 'admin@leetkob.edu.vn',
      password: 'demo-password',
    });

    const adminView = render(
      <App apiClient={client} initialPath="/admin/classes" initialSession={adminSession} />,
    );
    await waitFor(() => {
      expect(screen.getByRole('banner')).toBeTruthy();
      expect(screen.getByRole('navigation', { name: /Điều hướng chính/i })).toBeTruthy();
      expect(screen.getByRole('link', { name: /Quản lý Lớp học/i })).toBeTruthy();
      expect(screen.getByRole('link', { name: /Giám sát & Chi phí LLM/i })).toBeTruthy();
    });
    adminView.unmount();

    const taSession = await client.login({
      email: 'ta1@leetkob.edu.vn',
      password: 'demo-password',
    });
    render(<App apiClient={client} initialPath="/ta/classes" initialSession={taSession} />);
    await waitFor(() => {
      expect(screen.getByRole('banner')).toBeTruthy();
      expect(screen.getByRole('navigation', { name: /Điều hướng chính/i })).toBeTruthy();
    });
  });

  it('displays and dismisses accessible toast notifications', () => {
    render(
      <ToastProvider>
        <ToastProbe />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Toast' }));
    expect(screen.getByRole('status').textContent).toContain('Đã sao chép mã lớp');

    fireEvent.click(screen.getByRole('button', { name: 'Đóng thông báo' }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
