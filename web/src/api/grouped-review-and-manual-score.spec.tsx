import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';
import { App } from '../App';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

async function loginAs(client: MockApiClient, email: string) {
  return client.login({ email, password: 'demo-password' });
}

describe('F2 Grouped LLM Review, Keyboard Shortcuts & G3/F8 Manual Score UI', () => {
  it('HttpApiClient maps review-queue findings and calls PATCH .../manual-score correctly', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            labId: 'lab_1',
            labTitle: 'Sort Lab',
            scope: 'counted',
            isPublished: false,
            publishedAt: null,
            pendingReviewCount: 1,
            nextCursor: null,
            items: [
              {
                findingId: 'fnd_sub1_C2',
                submissionId: 'sub_1',
                studentId: 'std_1',
                studentName: 'Nguyen Van A',
                isCounting: true,
                submittedAt: '2026-11-29T10:00:00.000Z',
                constraintId: 'con_C2',
                constraintCode: 'C2',
                constraintText: 'Must implement recursive merge sort.',
                configuredDeduction: 4,
                proposedDeduction: 4,
                source: 'LLM',
                verdict: 'violation',
                unsureReason: null,
                evidence: [{ line: 8, text: 'for (int i = 0; i < n; ++i) swap(a[i], a[j]);' }],
                reason: 'Uses nested bubble sort loops instead of merge sort.',
                isSampledPass: false,
                reviewStatus: 'PENDING_REVIEW',
                taDecision: null,
                taDeduction: null,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            submissionId: 'sub_1',
            labId: 'lab_1',
            manualScore: 8.5,
            manualScoreReason: 'Partial credit for edge case handling.',
            manualScoredBy: 'ta_01',
            manualScoredAt: '2026-11-29T11:00:00.000Z',
            finalScore: 8.5,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new HttpApiClient('http://localhost:3000');
    const queueRes = await client.listReviewQueue('ta-jwt', 'lab_1', {
      scope: 'counted',
      bucket: 'LLM_VIOLATION',
    });
    expect(queueRes.findings).toHaveLength(1);
    expect(queueRes.findings?.[0]).toMatchObject({
      findingId: 'fnd_sub1_C2',
      constraintCode: 'C2',
      source: 'LLM',
      verdict: 'violation',
      reason: 'Uses nested bubble sort loops instead of merge sort.',
    });
    expect(queueRes.findings?.[0].evidence).toEqual([
      { line: 8, text: 'for (int i = 0; i < n; ++i) swap(a[i], a[j]);' },
    ]);

    const manualRes = await client.setSubmissionManualScore(
      'ta-jwt',
      'lab_1',
      'sub_1',
      8.5,
      'Partial credit for edge case handling.',
    );
    expect(manualRes.finalScore).toBe(8.5);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'http://localhost:3000/labs/lab_1/submissions/sub_1/manual-score',
    );
    const patchInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(patchInit.method).toBe('PATCH');
    expect(JSON.parse(String(patchInit.body))).toEqual({
      score: 8.5,
      reason: 'Partial credit for edge case handling.',
    });
  });

  it('groups LLM_VIOLATION items by constraint with inline evidence/rationale, has NO bulk-approve LLM button, and supports safe J/K/P shortcuts', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const ta1 = await loginAs(client, 'ta1@leetkob.edu.vn');

    render(
      <App apiClient={client} initialPath="/ta/labs/lab_sort_merge/review" initialSession={ta1} />,
    );

    // Wait for queue to load then switch bucket to LLM_VIOLATION
    const bucketSelect = await screen.findByLabelText(/Nhóm ưu tiên/i);
    fireEvent.change(bucketSelect, { target: { value: 'LLM_VIOLATION' } });

    await waitFor(() => {
      expect(screen.getByText(/Nhóm C2 \(/i)).toBeTruthy();
      expect(screen.getAllByText(/không có nút duyệt hàng loạt/i).length).toBeGreaterThanOrEqual(1);
    });

    // Inline evidence line snippet and model rationale appear directly in the grouped queue pane
    const groupedSection = screen.getByLabelText(/Nhóm ràng buộc C2/i);
    expect(groupedSection.textContent).toContain('Dòng ');
    expect(groupedSection.textContent).toContain('sub_pa3_03');

    // Strictly NO bulk approve button for LLM violations
    expect(
      screen.queryByRole('button', { name: /duyệt.*LLM|xác nhận hàng loạt.*LLM/i }),
    ).toBeNull();

    // Typing 'p' inside an input MUST NOT trigger the quick single-item shortcut
    const lookupInput = screen.getByLabelText(/Tra cứu trực tiếp theo Submission ID/i);
    lookupInput.focus();
    fireEvent.keyDown(lookupInput, { key: 'p' });
    expect(screen.queryByText(/Phím tắt \(P\)/i)).toBeNull();

    // Blurring input and pressing 'p' dismisses ONLY the currently focused single LLM finding as PASS
    lookupInput.blur();
    fireEvent.keyDown(document.body, { key: 'p' });

    await waitFor(() => {
      expect(screen.getByText(/Phím tắt \(P\): đã lưu quyết định đơn lẻ cho C2/i)).toBeTruthy();
    });
  });

  it('allows TA to set manual score post-Publish with mandatory reason and immediately shows it + adjustment log to Student (G3)', async () => {
    const client = new MockApiClient({
      judgeStepDelayMs: 0,
      nowProvider: () => Date.parse('2027-02-01T00:00:00.000Z'),
    });
    const ta1 = await loginAs(client, 'ta1@leetkob.edu.vn');
    const stu1 = await loginAs(client, 'student1@leetkob.edu.vn');

    // Review pending C2 on counted submission sub_pa3_03 and publish lab
    await client.reviewFinding(
      ta1.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      {
        decision: 'VIOLATION',
        deduction: 5,
        evidence: [{ line: 6, text: 'for (int i = 0; i < n; ++i) {' }],
        reason: 'Used bubble sort.',
      },
    );
    await client.publishLab(ta1.accessToken, 'lab_sort_merge');

    // 1) TA opens review queue, selects sub_pa3_03, validates empty manual score/reason, then saves 8.5
    const taView = render(
      <App apiClient={client} initialPath="/ta/labs/lab_sort_merge/review" initialSession={ta1} />,
    );

    const selectSub = await screen.findByLabelText(/Hoặc chọn mọi bài nộp trong Lab/i);
    fireEvent.change(selectSub, { target: { value: 'sub_pa3_03' } });

    const scoreInput = await screen.findByLabelText(/Điểm chỉnh tay \(0–10\)/i);
    const reasonInput = screen.getByLabelText(/Lý do chỉnh điểm/i);

    // Before interaction: aria-invalid must explicitly be "false" (accessible-error-announcement)
    expect(scoreInput.getAttribute('aria-invalid')).toBe('false');
    expect(reasonInput.getAttribute('aria-invalid')).toBe('false');

    // Submit empty -> moves focus to invalid score input & exposes error text
    fireEvent.click(screen.getByRole('button', { name: /Lưu điểm tay/i }));
    await waitFor(() => {
      expect(scoreInput.getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(scoreInput);
    });

    // Fill valid score 8.5 and mandatory reason -> submits successfully
    fireEvent.change(scoreInput, { target: { value: '8.5' } });
    fireEvent.change(reasonInput, {
      target: { value: 'Điều chỉnh điểm sau phúc tra trực tiếp (FAQ-12).' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Lưu điểm tay/i }));

    await waitFor(() => {
      expect(screen.getByText(/Đã lưu điểm chỉnh tay 8.5 \/ 10 điểm/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Gỡ điểm tay về công thức/i })).toBeTruthy();
    });

    taView.unmount();

    // 2) Student opens lab and immediately sees updated 8.5 score, manual reason, and post-Publish adjustment log
    render(
      <App apiClient={client} initialPath="/student/labs/lab_sort_merge" initialSession={stu1} />,
    );

    await waitFor(() => {
      expect(screen.getAllByText(/8\.5 \/ 10 điểm/i).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/Điểm chỉnh tay của Trợ giảng/i)).toBeTruthy();
      expect(
        screen.getAllByText(/Điều chỉnh điểm sau phúc tra trực tiếp \(FAQ-12\)\./i).length,
      ).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/Lịch sử điều chỉnh điểm sau công bố/i)).toBeTruthy();
    });
  });
});
