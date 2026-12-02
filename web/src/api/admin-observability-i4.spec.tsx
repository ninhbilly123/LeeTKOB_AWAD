import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';

describe('I4 / E3 / I1 Admin Observability & LLM Usage Dashboard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('HttpApiClient.getAdminObservability calls GET /api/admin/observability with Bearer JWT', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          generatedAt: '2026-12-02T14:00:00.000Z',
          persistenceMode: 'postgres',
          queue: {
            judgePending: 1,
            judgeProcessing: 0,
            judgeRetrying: 0,
            judgeFailed: 0,
            checkPending: 0,
            checkProcessing: 0,
            checkRetrying: 0,
            checkFailed: 0,
            totalDepth: 1,
            oldestPendingAgeSec: 3,
          },
          grading: {
            totalSubmissions: 10,
            totalJudged: 9,
            verdictBreakdown: { AC: 7, WA: 2, TLE: 0, MLE: 0, RE: 0, CE: 0 },
            endToEndAvgMs: 1200,
            endToEndP50Ms: 1100,
            endToEndP95Ms: 2100,
            sandboxAvgMs: 40,
            sandboxP95Ms: 90,
          },
          llm: {
            totalCalls: 7,
            statusBreakdown: {
              OK: 7,
              SCHEMA_INVALID: 0,
              EVIDENCE_MISMATCH: 0,
              TIMEOUT: 0,
              PROVIDER_ERROR: 0,
            },
            latencyAvgMs: 1700,
            latencyP50Ms: 1650,
            latencyP95Ms: 2400,
          },
          usage: {
            totalInputTokens: 10000,
            totalOutputTokens: 1400,
            totalEstimatedCostUsd: 0.017,
            budget: {
              maxCallsPerLab: 200,
              maxCostUsdPerLab: 2.0,
              maxCostUsdTotal: 100.0,
              totalBudgetUsedPct: 0.02,
            },
            byLab: [],
          },
          taReview: {
            totalReviewedLlmFindings: 5,
            llmViolationReviewed: 4,
            llmViolationRejectedToPass: 1,
            llmPassReviewed: 1,
            llmPassOverriddenToViolation: 0,
            rejectionRatePct: 20,
            violationRejectionRatePct: 25,
            blindReviewWarning: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new HttpApiClient('/api');
    const snap = await client.getAdminObservability('jwt-admin-1');
    expect(snap.queue.totalDepth).toBe(1);
    expect(snap.usage.budget.maxCostUsdTotal).toBe(100);
    expect(snap.usage.budget.maxCostUsdPerLab).toBe(2);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/observability',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer jwt-admin-1' }),
      }),
    );
  });

  it('MockApiClient.getAdminObservability enforces ADMIN-only RBAC (403 for TA and STUDENT)', async () => {
    const mockClient = new MockApiClient({ judgeStepDelayMs: 0 });
    const adminSession = await mockClient.login({
      email: 'admin@leetkob.edu.vn',
      password: 'demo-password',
    });
    const taSession = await mockClient.login({
      email: 'ta1@leetkob.edu.vn',
      password: 'demo-password',
    });
    const studentSession = await mockClient.login({
      email: 'student1@leetkob.edu.vn',
      password: 'demo-password',
    });

    await expect(mockClient.getAdminObservability(taSession.accessToken)).rejects.toMatchObject({
      problem: { status: 403, type: 'https://leetkob.edu.vn/errors/forbidden' },
    });
    await expect(
      mockClient.getAdminObservability(studentSession.accessToken),
    ).rejects.toMatchObject({
      problem: { status: 403, type: 'https://leetkob.edu.vn/errors/forbidden' },
    });

    const snap = await mockClient.getAdminObservability(adminSession.accessToken);
    expect(snap.usage.budget.maxCostUsdTotal).toBe(100);
    expect(snap.usage.budget.maxCostUsdPerLab).toBe(2);
    expect(snap.usage.byLab.length).toBeGreaterThan(0);
  });

  it('renders Admin Observability Dashboard with all 5 I4 KPIs, <progress> budget meter, lab usage table, and blocks TA with 403', async () => {
    const mockClient = new MockApiClient({ judgeStepDelayMs: 0 });
    const adminSession = await mockClient.login({
      email: 'admin@leetkob.edu.vn',
      password: 'demo-password',
    });
    const taSession = await mockClient.login({
      email: 'ta1@leetkob.edu.vn',
      password: 'demo-password',
    });

    // 1. Admin sees the new nav tab and all 5 I4 KPIs on /admin/observability
    const { unmount } = render(
      <App
        apiClient={mockClient}
        initialSession={adminSession}
        initialPath="/admin/observability"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Giám sát hệ thống & Chi phí LLM \(Admin\)/i }),
      ).toBeTruthy();
    });

    expect(screen.getByRole('link', { name: /Giám sát & Chi phí LLM/i })).toBeTruthy();
    expect(screen.getByText(/1\. Độ sâu hàng đợi/i)).toBeTruthy();
    expect(screen.getByText(/2\. Thời gian chấm/i)).toBeTruthy();
    expect(screen.getByText(/3\. Độ trễ mô hình LLM/i)).toBeTruthy();
    expect(screen.getByText(/4\. Chi phí token/i)).toBeTruthy();
    expect(screen.getByText(/5\. Tỉ lệ TA bác đề xuất LLM/i)).toBeTruthy();

    // Native <progress> budget bar with $100.00 total and $2.00/lab limits
    const progressEl = screen.getByRole('progressbar') as HTMLProgressElement;
    expect(progressEl.max).toBe(100);
    expect(screen.getAllByText(/\$100\.00/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/\$2\.00/).length).toBeGreaterThanOrEqual(1);

    // Semantic table with per-lab LLM usage
    expect(screen.getByRole('table')).toBeTruthy();

    // Manual refresh triggers polite status update
    fireEvent.click(screen.getByRole('button', { name: /Làm mới ngay/i }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toMatch(/Đã cập nhật số liệu lúc/i);
    });

    unmount();

    // 2. TA attempting direct navigation to /admin/observability gets 403 and no Admin nav tab
    render(
      <App apiClient={mockClient} initialSession={taSession} initialPath="/admin/observability" />,
    );
    await waitFor(() => {
      expect(screen.getByText(/403/i)).toBeTruthy();
    });
    expect(screen.queryByRole('link', { name: /Giám sát & Chi phí LLM/i })).toBeNull();
  });
});
