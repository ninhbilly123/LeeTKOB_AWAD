import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { defaultHomePathForRole } from '../auth/auth-context-core';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';

describe('PA#5 Task D4: Web Observability Dashboard (HTTP & Unsure KPIs, Log Explorer, Trace Waterfall, SLO Alerts & OBSERVER Role)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('routes OBSERVER to /admin/observability in read-only mode and blocks /admin/classes with 403', async () => {
    expect(defaultHomePathForRole('OBSERVER')).toBe('/admin/observability');

    const mock = new MockApiClient({ judgeStepDelayMs: 0 });
    const observerSession = await mock.login({
      email: 'observer@leetkob.edu.vn',
      password: 'demo-password',
    });
    expect(observerSession.user.role).toBe('OBSERVER');

    // MockApiClient blocks OBSERVER from non-observability endpoints
    await expect(mock.listClasses(observerSession.accessToken)).rejects.toMatchObject({
      status: 403,
    });
    await expect(mock.listUsers(observerSession.accessToken)).rejects.toMatchObject({
      status: 403,
    });
    await expect(mock.triggerSloEvaluation(observerSession.accessToken)).rejects.toMatchObject({
      status: 403,
    });

    // Attempting to visit /admin/classes in UI renders 403 ForbiddenPanel
    const { unmount } = render(
      <App apiClient={mock} initialPath="/admin/classes" initialSession={observerSession} />,
    );
    expect(await screen.findByText(/403/)).toBeTruthy();
    expect(screen.getByText(/không có quyền truy cập trang này/i)).toBeTruthy();
    unmount();

    // Visiting /admin/observability renders read-only Observer view with NO write button and NO classes nav link
    render(
      <App apiClient={mock} initialPath="/admin/observability" initialSession={observerSession} />,
    );

    expect(
      await screen.findByRole('heading', { name: /Giám sát hệ thống \(Chỉ đọc — Observer\)/i }),
    ).toBeTruthy();
    expect(screen.getByTestId('observer-readonly-badge')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Quản lý Lớp học/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Đánh giá SLO ngay/i })).toBeNull();
  });

  it('renders HTTP & Unsure KPI cards, SLO Alert History, interactive Log Explorer, and 7-span Trace Waterfall', async () => {
    const mock = new MockApiClient({ judgeStepDelayMs: 0 });
    const adminSession = await mock.login({
      email: 'admin@leetkob.edu.vn',
      password: 'demo-password',
    });

    render(
      <App apiClient={mock} initialPath="/admin/observability" initialSession={adminSession} />,
    );

    // Preserves existing I4 Admin heading + renders new KPI cards 6 & 7
    expect(
      await screen.findByRole('heading', { name: /Giám sát hệ thống & Chi phí LLM \(Admin\)/i }),
    ).toBeTruthy();
    expect(screen.getByTestId('kpi-http-metrics').textContent).toMatch(/6\. Lưu lượng HTTP & Lỗi/i);
    expect(screen.getByTestId('kpi-unsure-metrics').textContent).toMatch(
      /7\. Tỉ lệ kết quả Unsure \(%\)/i,
    );
    expect(screen.getByText(/Phân rã lý do Unsure \(FAQ-09\)/i)).toBeTruthy();
    expect(screen.getByText('COST_CAP_EXCEEDED')).toBeTruthy();

    // SLO & Alert History panel + ADMIN-only trigger button
    const sloPanel = screen.getByTestId('slo-alerts-panel');
    expect(sloPanel.textContent).toContain('Judge End-to-End p95 Latency');
    expect(sloPanel.textContent).toContain('Oldest Pending Queue Job Age');
    expect(sloPanel.textContent).toContain('FIRING');
    expect(sloPanel.textContent).toContain('RESOLVED');
    expect(screen.getByRole('button', { name: /Đánh giá SLO ngay/i })).toBeTruthy();

    // Log Explorer shows logs across all 3 services and allows jumping to Trace Waterfall
    const logPanel = screen.getByTestId('log-explorer-panel');
    expect(logPanel.textContent).toContain('gateway');
    expect(logPanel.textContent).toContain('judge-worker');
    expect(logPanel.textContent).toContain('checker');

    // Click a submissionId button inside Log Explorer to open Trace Waterfall
    const subButtons = screen.getAllByTestId('log-submission-trace-btn');
    expect(subButtons.length).toBeGreaterThan(0);
    fireEvent.click(subButtons[0]);

    // Trace Waterfall renders all 7 distributed trace spans + model/tokens/cost on checker.llm_call
    const tracePanel = screen.getByTestId('trace-waterfall-panel');
    await waitFor(() => {
      expect(tracePanel.textContent).toContain('http.submit');
    });
    expect(tracePanel.textContent).toContain('queue.wait_judge');
    expect(tracePanel.textContent).toContain('judge.sandbox');
    expect(tracePanel.textContent).toContain('queue.wait_check');
    expect(tracePanel.textContent).toContain('checker.hard_rules');
    expect(tracePanel.textContent).toContain('checker.llm_call');
    expect(tracePanel.textContent).toContain('store.verdict');
    expect(tracePanel.textContent).toContain('claude-haiku-4-5-20251001');
    expect(tracePanel.textContent).toMatch(/Tokens:\s*1480 in \/ 185 out/);
  });

  it('HttpApiClient calls /admin/logs, /admin/traces/:submissionId, /admin/alerts, and POST /admin/alerts/evaluate with Bearer auth', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/admin/logs')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/admin/traces/')) {
        return new Response(
          JSON.stringify({
            submissionId: 'sub_123',
            traceId: 'trc_1',
            totalDurationMs: 50,
            spans: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          evaluatedAt: '2026-12-16T00:00:00.000Z',
          webhookConfigured: false,
          slos: [],
          history: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new HttpApiClient('http://localhost:3000/api');
    await client.getObservabilityLogs('obs-jwt', {
      submissionId: 'sub_123',
      traceId: 'trc_1',
      limit: 25,
    });
    await client.getSubmissionTrace('obs-jwt', 'sub_123');
    await client.getObservabilityAlerts('obs-jwt', 30);
    await client.triggerSloEvaluation('adm-jwt', 10);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://localhost:3000/api/admin/logs?submissionId=sub_123&traceId=trc_1&limit=25',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer obs-jwt' }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'http://localhost:3000/api/admin/traces/sub_123',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer obs-jwt' }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'http://localhost:3000/api/admin/alerts?limit=30',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer obs-jwt' }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      'http://localhost:3000/api/admin/alerts/evaluate?limit=10',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer adm-jwt' }),
      }),
    );
  });
});
