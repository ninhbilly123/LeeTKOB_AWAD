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

describe('Grade Appeals UI & Client (G2: FAQ-13 & FAQ-14)', () => {
  it('HttpApiClient sends expected HTTP requests for submitGradeAppeal, listLabAppeals, and resolveGradeAppeal', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'apl_1',
            labId: 'lab_1',
            submissionId: 'sub_1',
            findingId: 'fnd_1',
            studentId: 'usr_stu_1',
            constraintCode: 'C1',
            constraintText: 'Do not call std::sort',
            deduction: 3,
            evidence: [{ line: 5, text: 'std::sort(a, a+n);' }],
            studentReason: 'My explanation',
            status: 'PENDING',
            taDecisionReason: null,
            resolvedBy: null,
            createdAt: '2026-11-29T10:00:00.000Z',
            resolvedAt: null,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            labId: 'lab_1',
            labTitle: 'Sort Lab',
            isPublished: true,
            publishedAt: '2026-11-29T09:00:00.000Z',
            pendingCount: 1,
            appeals: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'apl_1',
            labId: 'lab_1',
            submissionId: 'sub_1',
            findingId: 'fnd_1',
            studentId: 'usr_stu_1',
            constraintCode: 'C1',
            constraintText: 'Do not call std::sort',
            deduction: 3,
            evidence: [],
            studentReason: 'My explanation',
            status: 'ACCEPTED',
            taDecisionReason: 'Confirmed compliant.',
            resolvedBy: 'usr_ta_1',
            createdAt: '2026-11-29T10:00:00.000Z',
            resolvedAt: '2026-11-29T10:05:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new HttpApiClient('http://localhost:3000');
    const created = await client.submitGradeAppeal(
      'stu-jwt',
      'lab_1',
      'sub_1',
      'fnd_1',
      'My explanation',
    );
    expect(created.id).toBe('apl_1');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3000/labs/lab_1/submissions/sub_1/findings/fnd_1/appeals',
    );

    const listed = await client.listLabAppeals('ta-jwt', 'lab_1', 'PENDING');
    expect(listed.pendingCount).toBe(1);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'http://localhost:3000/labs/lab_1/appeals?status=PENDING',
    );

    const resolved = await client.resolveGradeAppeal(
      'ta-jwt',
      'lab_1',
      'apl_1',
      'ACCEPTED',
      'Confirmed compliant.',
    );
    expect(resolved.status).toBe('ACCEPTED');
    expect(fetchMock.mock.calls[2][0]).toBe('http://localhost:3000/labs/lab_1/appeals/apl_1');
  });

  it('allows Student to submit appeal on published deduction, TA to accept with mandatory reason, and updates Student final score', async () => {
    const client = new MockApiClient({
      judgeStepDelayMs: 0,
      nowProvider: () => Date.parse('2027-02-01T00:00:00.000Z'),
    });
    const stu1 = await loginAs(client, 'student1@leetkob.edu.vn');
    const ta1 = await loginAs(client, 'ta1@leetkob.edu.vn');

    await client.reviewFinding(
      ta1.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      {
        decision: 'VIOLATION',
        deduction: 5,
        evidence: [{ line: 6, text: 'for (int i = 0; i < n; ++i) {' }],
        reason: 'Iterative bubble sort instead of merge sort.',
      },
    );
    await client.publishLab(ta1.accessToken, 'lab_sort_merge');

    // 1) Student opens lab, sees 5 / 10 score, submits appeal on C2
    const stuView1 = render(
      <App apiClient={client} initialPath="/student/labs/lab_sort_merge" initialSession={stu1} />,
    );

    await waitFor(() => {
      expect(screen.getByText(/5 \/ 10 điểm/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Khiếu nại khoản trừ C2/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Khiếu nại khoản trừ C2/i }));
    const reasonBox = screen.getByLabelText(/Giải trình khiếu nại C2/i) as HTMLTextAreaElement;
    expect(reasonBox.getAttribute('aria-invalid')).toBe('false');

    // Submitting empty explanation marks field invalid & keeps focus
    fireEvent.click(screen.getByRole('button', { name: /^Gửi khiếu nại$/i }));
    await waitFor(() => {
      expect(reasonBox.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText(/Vui lòng nhập ít nhất một câu giải thích/i)).toBeTruthy();
    });

    fireEvent.change(reasonBox, {
      target: { value: 'Em đã cài hàm trộn đệ quy ở phiên bản nộp kèm theo yêu cầu đề.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Gửi khiếu nại$/i }));

    await waitFor(() => {
      expect(screen.getByText(/Đang chờ TA xem xét/i)).toBeTruthy();
    });
    stuView1.unmount();

    // 2) TA opens review page, switches to Appeals tab, validates mandatory reason, then ACCEPTS
    const taView = render(
      <App apiClient={client} initialPath="/ta/labs/lab_sort_merge/review" initialSession={ta1} />,
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Khiếu nại của sinh viên \(1 chờ\)/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('tab', { name: /Khiếu nại của sinh viên \(1 chờ\)/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Em đã cài hàm trộn đệ quy ở phiên bản nộp kèm theo yêu cầu đề/i),
      ).toBeTruthy();
    });

    const taReasonInput = screen.getByLabelText(/Lý do phản hồi của TA/i) as HTMLTextAreaElement;
    expect(taReasonInput.getAttribute('aria-invalid')).toBe('false');

    // Clicking accept with empty reason is blocked by FAQ-13 validation
    fireEvent.click(screen.getByRole('button', { name: /Chấp nhận khiếu nại/i }));
    await waitFor(() => {
      expect(taReasonInput.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText(/TA bắt buộc nhập lý do/i)).toBeTruthy();
    });

    fireEvent.change(taReasonInput, {
      target: { value: 'Đã kiểm tra lại code và chấp nhận gỡ khoản trừ C2.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Chấp nhận khiếu nại/i }));

    await waitFor(() => {
      expect(screen.getByText('ĐÃ CHẤP NHẬN')).toBeTruthy();
      expect(screen.getByRole('tab', { name: /Khiếu nại của sinh viên \(0 chờ\)/i })).toBeTruthy();
    });
    taView.unmount();

    // 3) Student sees updated score 10 / 10 and green accepted appeal summary with TA reason
    render(
      <App apiClient={client} initialPath="/student/labs/lab_sort_merge" initialSession={stu1} />,
    );

    await waitFor(() => {
      expect(screen.getByText(/10 \/ 10 điểm/i)).toBeTruthy();
      expect(screen.getByText(/Khiếu nại đã được TA chấp nhận — đã gỡ khoản trừ/i)).toBeTruthy();
      expect(screen.getByText(/Đã kiểm tra lại code và chấp nhận gỡ khoản trừ C2\./i)).toBeTruthy();
    });
  });

  it('shows REJECTED appeal status + TA reason and hides re-appeal button (FAQ-14)', async () => {
    const client = new MockApiClient({
      judgeStepDelayMs: 0,
      nowProvider: () => Date.parse('2027-02-01T00:00:00.000Z'),
    });
    const stu1 = await loginAs(client, 'student1@leetkob.edu.vn');
    const ta1 = await loginAs(client, 'ta1@leetkob.edu.vn');

    await client.reviewFinding(
      ta1.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      {
        decision: 'VIOLATION',
        deduction: 5,
        evidence: [{ line: 6, text: 'for (int i = 0; i < n; ++i) {' }],
        reason: 'Iterative bubble sort.',
      },
    );
    await client.publishLab(ta1.accessToken, 'lab_sort_merge');

    const appeal = await client.submitGradeAppeal(
      stu1.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      'Em nghĩ thuật toán của em đạt yêu cầu.',
    );
    await client.resolveGradeAppeal(
      ta1.accessToken,
      'lab_sort_merge',
      appeal.id,
      'REJECTED',
      'Mã nguồn dùng hai vòng for lồng nhau O(n^2), không phải Merge Sort.',
    );

    render(
      <App apiClient={client} initialPath="/student/labs/lab_sort_merge" initialSession={stu1} />,
    );

    await waitFor(() => {
      expect(screen.getByText(/5 \/ 10 điểm/i)).toBeTruthy();
      expect(screen.getByText(/Bị bác \(không thể mở lại — FAQ-14\)/i)).toBeTruthy();
      expect(screen.getByText(/Mã nguồn dùng hai vòng for lồng nhau O\(n\^2\)/i)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: /Khiếu nại khoản trừ C2/i })).toBeNull();
  });

  it('displays decision author (resolvedByName), timestamp, and reason on both ACCEPTED and REJECTED appeals across Student and TA views (PA#5 D2)', async () => {
    const client = new MockApiClient({
      judgeStepDelayMs: 0,
      nowProvider: () => Date.parse('2027-02-01T10:30:00.000Z'),
    });
    const stu1 = await loginAs(client, 'student1@leetkob.edu.vn');
    const ta1 = await loginAs(client, 'ta1@leetkob.edu.vn');

    await client.reviewFinding(
      ta1.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      {
        decision: 'VIOLATION',
        deduction: 5,
        evidence: [{ line: 6, text: 'for (int i = 0; i < n; ++i) {' }],
        reason: 'Iterative sort instead of merge sort.',
      },
    );
    await client.publishLab(ta1.accessToken, 'lab_sort_merge');

    const rejectedAppeal = await client.submitGradeAppeal(
      stu1.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      'Xin TA xem lại hàm sắp xếp.',
    );
    const resolvedRejected = await client.resolveGradeAppeal(
      ta1.accessToken,
      'lab_sort_merge',
      rejectedAppeal.id,
      'REJECTED',
      'Không có bước chia để trị merge sort.',
    );
    expect(resolvedRejected.resolvedByName).toBe(ta1.user.displayName);

    // Student sees who decided, when, and why on REJECTED appeal
    const stuRejected = render(
      <App apiClient={client} initialPath="/student/labs/lab_sort_merge" initialSession={stu1} />,
    );
    await waitFor(() => {
      expect(screen.getByText(/Không có bước chia để trị merge sort\./i)).toBeTruthy();
      const decisionMeta = screen.getByText(/Người quyết định:/i);
      expect(decisionMeta.textContent).toContain(ta1.user.displayName);
      expect(decisionMeta.textContent).toMatch(/Lúc:.*2027/);
    });
    stuRejected.unmount();

    // TA Appeals tab also shows who decided, when, and why
    const taView = render(
      <App apiClient={client} initialPath="/ta/labs/lab_sort_merge/review" initialSession={ta1} />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Khiếu nại của sinh viên/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('tab', { name: /Khiếu nại của sinh viên/i }));
    await waitFor(() => {
      expect(screen.getByText(/Không có bước chia để trị merge sort\./i)).toBeTruthy();
      const taDecisionMeta = screen.getByText(/Người quyết định:/i);
      expect(taDecisionMeta.textContent).toContain(ta1.user.displayName);
      expect(taDecisionMeta.textContent).toMatch(/Đã chốt lúc:.*2027/);
    });
    taView.unmount();

    // Separate client for ACCEPTED appeal verification on Student page
    const acceptClient = new MockApiClient({
      judgeStepDelayMs: 0,
      nowProvider: () => Date.parse('2027-02-01T11:45:00.000Z'),
    });
    const stu1b = await loginAs(acceptClient, 'student1@leetkob.edu.vn');
    const ta1b = await loginAs(acceptClient, 'ta1@leetkob.edu.vn');
    await acceptClient.reviewFinding(
      ta1b.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      {
        decision: 'VIOLATION',
        deduction: 5,
        evidence: [{ line: 6, text: 'for (int i = 0; i < n; ++i) {' }],
        reason: 'Iterative sort.',
      },
    );
    await acceptClient.publishLab(ta1b.accessToken, 'lab_sort_merge');
    const acceptedAppeal = await acceptClient.submitGradeAppeal(
      stu1b.accessToken,
      'lab_sort_merge',
      'sub_pa3_03',
      'fnd_sub_pa3_03_C2',
      'Hàm merge sort nằm ở dòng 15.',
    );
    const resolvedAccepted = await acceptClient.resolveGradeAppeal(
      ta1b.accessToken,
      'lab_sort_merge',
      acceptedAppeal.id,
      'ACCEPTED',
      'Xác nhận cài đúng merge sort đệ quy.',
    );
    expect(resolvedAccepted.resolvedByName).toBe(ta1b.user.displayName);

    render(
      <App
        apiClient={acceptClient}
        initialPath="/student/labs/lab_sort_merge"
        initialSession={stu1b}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText(/10 \/ 10 điểm/i)).toBeTruthy();
      expect(screen.getByText(/Xác nhận cài đúng merge sort đệ quy\./i)).toBeTruthy();
      const acceptedMeta = screen.getByText(/Người quyết định:/i);
      expect(acceptedMeta.textContent).toContain(ta1b.user.displayName);
      expect(acceptedMeta.textContent).toMatch(/Lúc:.*2027/);
    });
  });
});
