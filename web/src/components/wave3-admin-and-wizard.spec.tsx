import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MockApiClient } from '../api/mock-client';
import { App } from '../App';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('UI/UX Wave 3: Admin Observability, Data Tables & Create Lab Wizard', () => {
  it('TaCreateLabPage provides deadline presets (+2 phút Demo, +1 giờ, +7 ngày), 4-step stepper, and sticky bottom bar', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const ta1 = await client.login({ email: 'ta1@leetkob.edu.vn', password: 'demo-password' });

    render(
      <App apiClient={client} initialPath="/ta/classes/cls_1/labs/new" initialSession={ta1} />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Tạo bài Lab mới/i })).toBeTruthy();
    });

    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.getByTestId('wizard-sticky-bar')).toBeTruthy();

    const openedInput = screen.getByLabelText(/Thời điểm mở bài/i) as HTMLInputElement;
    const deadlineInput = screen.getByLabelText(/Hạn nộp bài/i) as HTMLInputElement;

    // Click "+2 phút (Demo)" preset and verify deadline is set 2 minutes after openedAt/now
    fireEvent.click(screen.getByRole('button', { name: /\+2 phút \(Demo\)/i }));
    const openMs = Date.parse(openedInput.value);
    const demoDeadlineMs = Date.parse(deadlineInput.value);
    expect(demoDeadlineMs).toBeGreaterThan(openMs);
    expect(demoDeadlineMs - openMs).toBeLessThanOrEqual(4 * 60 * 1000);

    // Click "+1 giờ" preset -> ~60 minutes ahead
    fireEvent.click(screen.getByRole('button', { name: /\+1 giờ/i }));
    const oneHourMs = Date.parse(deadlineInput.value);
    expect(oneHourMs - openMs).toBeGreaterThanOrEqual(55 * 60 * 1000);
    expect(oneHourMs - openMs).toBeLessThanOrEqual(65 * 60 * 1000);
  });

  it('AdminClassesPage and TaClassLabsPage provide 1-click CopyButton for Class Invite Codes', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const admin = await client.login({ email: 'admin@leetkob.edu.vn', password: 'demo-password' });

    const { unmount } = render(
      <App apiClient={client} initialPath="/admin/classes" initialSession={admin} />,
    );

    const adminCopyBtn = await screen.findByRole('button', {
      name: /Sao chép mã mời LK-24CLC1/i,
    });
    fireEvent.click(adminCopyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('LK-24CLC1');
    });
    unmount();

    const ta1 = await client.login({ email: 'ta1@leetkob.edu.vn', password: 'demo-password' });
    render(<App apiClient={client} initialPath="/ta/classes/cls_1" initialSession={ta1} />);

    const taCopyBtn = await screen.findByRole('button', {
      name: /Sao chép mã mời LK-24CLC1/i,
    });
    fireEvent.click(taCopyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(2);
    });
  });

  it('AdminObservabilityPage keeps single <table> invariant, shows SLO header summary, and offers CopyButton on Trace Waterfall', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const admin = await client.login({ email: 'admin@leetkob.edu.vn', password: 'demo-password' });

    render(<App apiClient={client} initialPath="/admin/observability" initialSession={admin} />);

    await waitFor(() => {
      expect(screen.getByText(/Mốc cảnh báo: 80%/i)).toBeTruthy();
      expect(screen.getByText(/SLO OK/i)).toBeTruthy();
    });

    // Strictly 1 <table> on the entire Observability page (I4 invariant)
    expect(screen.getAllByRole('table')).toHaveLength(1);

    // Clicking a Log Explorer submission opens Trace Waterfall with 1-click CopyButton
    const subButtons = screen.getAllByTestId('log-submission-trace-btn');
    fireEvent.click(subButtons[0]);

    await waitFor(() => {
      expect(screen.getByText(/SPANS OK/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Sao chép submissionId/i })).toBeTruthy();
    });
  });

  it('hides TA-only Lab actions for ADMIN on TaClassLabsPage and blocks ADMIN from Create Lab & Review Queue routes with 403', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const admin = await client.login({ email: 'admin@leetkob.edu.vn', password: 'demo-password' });

    const { unmount } = render(
      <App apiClient={client} initialPath="/ta/classes/cls_1" initialSession={admin} />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Quản lý Bài Lab/i })).toBeTruthy();
      expect(screen.getByRole('table')).toBeTruthy();
    });
    expect(screen.getByRole('link', { name: /Quay lại Quản lý Lớp học/i })).toBeTruthy();
    expect(screen.queryByRole('tablist', { name: /Chọn lớp phụ trách/i })).toBeNull();
    expect(screen.queryByLabelText(/Chuyển lớp phụ trách/i)).toBeNull();
    expect(screen.queryByRole('link', { name: /Tạo bài Lab mới/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Tạo bài Lab đầu tiên/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Mở Hàng chờ Review/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Sửa ràng buộc/i })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /^Thao tác$/i })).toBeNull();
    unmount();

    const { unmount: unmountNew } = render(
      <App apiClient={client} initialPath="/ta/classes/cls_1/labs/new" initialSession={admin} />,
    );
    expect(screen.getByText(/HTTP 403/i)).toBeTruthy();
    unmountNew();

    render(<App apiClient={client} initialPath="/ta/labs/lab_1/review" initialSession={admin} />);
    expect(screen.getByText(/HTTP 403/i)).toBeTruthy();

    await expect(
      client.updateLabConstraints(admin.accessToken, 'lab_1', [], 'Admin attempt'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      client.listReviewQueue(admin.accessToken, 'lab_1', { scope: 'counted' }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
