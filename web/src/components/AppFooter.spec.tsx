import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MockApiClient } from '../api/mock-client';
import { App } from '../App';
import { formatBuildCommit, formatBuildTime } from '../utils/build-info';
import { AppFooter } from './AppFooter';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe('AppFooter & Build Commit Display (PA#5 Task D1)', () => {
  it('formats missing, short, and full 40-char commit SHAs deterministically', () => {
    expect(formatBuildCommit(undefined)).toBe('dev');
    expect(formatBuildCommit('   ')).toBe('dev');
    expect(formatBuildCommit('4b37c06')).toBe('4b37c06');
    expect(formatBuildCommit('  4b37c06a1234  ')).toBe('4b37c06a1234');
    expect(formatBuildCommit('4b37c06a1234567890abcdef1234567890abcdef')).toBe('4b37c06a1234');
    expect(formatBuildTime(undefined)).toBeNull();
    expect(formatBuildTime('  ')).toBeNull();
    expect(formatBuildTime(' 2026-12-15T05:00:00Z ')).toBe('2026-12-15T05:00:00Z');
  });

  it('renders Build commit chip and optional build time inside contentinfo landmark', () => {
    render(
      <AppFooter
        commitSha="4b37c06a1234567890abcdef1234567890abcdef"
        buildTime="2026-12-15T05:00:00Z"
      />,
    );

    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain('Build: 4b37c06a1234');
    expect(screen.getByTestId('build-commit').textContent).toBe('Build: 4b37c06a1234');
    expect(screen.getByTestId('build-time').textContent).toBe('2026-12-15T05:00:00Z');
  });

  it('renders build footer on /login and on authenticated role pages', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const { unmount } = render(
      <App apiClient={client} initialPath="/login" initialSession={null} />,
    );

    expect(screen.getByRole('contentinfo')).toBeTruthy();
    expect(screen.getByTestId('build-commit').textContent).toMatch(/^Build: \S+$/);
    unmount();

    const adminSession = await client.login({
      email: 'admin@leetkob.edu.vn',
      password: 'demo-password',
    });
    render(<App apiClient={client} initialPath="/admin/classes" initialSession={adminSession} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Quản lý Lớp học/i })).toBeTruthy();
    });
    expect(screen.getByRole('contentinfo')).toBeTruthy();
    expect(screen.getByTestId('build-commit').textContent).toMatch(/^Build: \S+$/);
  });
});
