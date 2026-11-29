import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';
import type { LeeTkobApiClient } from './client.interface';
import { App } from '../App';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

async function loginAs(client: MockApiClient, email: string) {
  return client.login({ email, password: 'demo-password' });
}

describe('Student Submitted Source Code Viewer (GET /submissions/:id/source)', () => {
  it('HttpApiClient.getSubmissionSource calls GET /submissions/:id/source with Bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          submissionId: 'sub_abc',
          labId: 'lab_1',
          studentId: 'usr_stu_1',
          code: 'int main() { return 0; }\n',
          submittedAt: '2026-11-29T10:00:00.000Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new HttpApiClient('http://localhost:3000');
    const source = await client.getSubmissionSource('jwt-token-123', 'sub_abc');

    expect(source.code).toBe('int main() { return 0; }\n');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/submissions/sub_abc/source');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer jwt-token-123');
  });

  it('MockApiClient.getSubmissionSource allows owner and rejects other students with 403', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const stu1 = await loginAs(client, 'student1@leetkob.edu.vn');
    const stu2 = await loginAs(client, 'student2@leetkob.edu.vn');

    const ownSource = await client.getSubmissionSource(stu1.accessToken, 'sub_pa3_01');
    expect(ownSource.submissionId).toBe('sub_pa3_01');
    expect(ownSource.code).toContain('mergeSort');

    await expect(client.getSubmissionSource(stu2.accessToken, 'sub_pa3_01')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('StudentLabSolvePage lazy-loads source via getSubmissionSource when getStudentSubmission omits code and highlights clicked evidence line after Publish', async () => {
    const mock = new MockApiClient({
      judgeStepDelayMs: 0,
      nowProvider: () => Date.parse('2027-02-01T00:00:00.000Z'),
    });
    const stu1 = await loginAs(mock, 'student1@leetkob.edu.vn');
    const ta1 = await loginAs(mock, 'ta1@leetkob.edu.vn');

    // Approve & publish lab_sort_merge so student1's counted submission (sub_pa3_03) has confirmed deduction evidence on line 6
    await mock.reviewFinding(ta1.accessToken, 'lab_sort_merge', 'sub_pa3_03', 'fnd_sub_pa3_03_C2', {
      decision: 'VIOLATION',
      deduction: 5,
      evidence: [{ line: 6, text: 'for (int i = 0; i < n; ++i) {' }],
      reason: 'Confirmed iterative bubble sort instead of merge sort.',
    });
    await mock.publishLab(ta1.accessToken, 'lab_sort_merge');

    const getSourceSpy = vi.fn((token: string, submissionId: string) =>
      mock.getSubmissionSource(token, submissionId),
    );

    // Simulate real HTTP gateway behavior: getStudentSubmission returns code: '' (redacted/omitted)
    const httpLikeClient: LeeTkobApiClient = {
      mode: 'http',
      login: (input) => mock.login(input),
      getCurrentUser: (token) => mock.getCurrentUser(token),
      listUsers: (token, role) => mock.listUsers(token, role),
      listClasses: (token) => mock.listClasses(token),
      createClass: (token, input) => mock.createClass(token, input),
      listClassLabs: (token, classId) => mock.listClassLabs(token, classId),
      createLab: (token, classId, input) => mock.createLab(token, classId, input),
      getStudentLab: (token, labId) => mock.getStudentLab(token, labId),
      getTaLab: (token, labId) => mock.getTaLab(token, labId),
      createSubmission: (token, labId, input, key) =>
        mock.createSubmission(token, labId, input, key),
      listMySubmissions: (token, labId) => mock.listMySubmissions(token, labId),
      getStudentSubmission: async (token, submissionId) => {
        const sub = await mock.getStudentSubmission(token, submissionId);
        return { ...sub, code: '' };
      },
      getSubmissionSource: getSourceSpy,
      listLabSubmissions: (token, labId) => mock.listLabSubmissions(token, labId),
      listReviewQueue: (token, labId, query) => mock.listReviewQueue(token, labId, query),
      getTaSubmissionReview: (token, submissionId) =>
        mock.getTaSubmissionReview(token, submissionId),
      reviewFinding: (token, labId, submissionId, findingId, input) =>
        mock.reviewFinding(token, labId, submissionId, findingId, input),
      publishLab: (token, labId) => mock.publishLab(token, labId),
    };

    render(
      <App
        apiClient={httpLikeClient}
        initialPath="/student/labs/lab_sort_merge"
        initialSession={stu1}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Xem lại mã nguồn đã nộp/i })).toBeTruthy();
    });

    // Source is NOT fetched during initial render / polling (lazy-loaded)
    expect(getSourceSpy).not.toHaveBeenCalled();

    // Clicking evidence line 6 button opens modal, fetches source once, and activates line 6
    const evidenceBtn = screen.getByRole('button', {
      name: /Dòng 6:.*for \(int i = 0/i,
    });
    fireEvent.click(evidenceBtn);

    await waitFor(() => {
      expect(getSourceSpy).toHaveBeenCalledTimes(1);
      expect(getSourceSpy).toHaveBeenCalledWith(stu1.accessToken, 'sub_pa3_03');
      const dialog = document.querySelector('dialog.app-dialog');
      expect(dialog?.getAttribute('closedby')).toBe('any');
      const activeRow = document.querySelector('tr[data-line-number="6"][data-active="true"]');
      expect(activeRow).not.toBeNull();
      expect(activeRow?.getAttribute('data-highlighted')).toBe('true');
    });

    // Re-opening modal for the same submission uses cached source without extra network call
    fireEvent.click(screen.getByRole('button', { name: /^Đóng$/i, hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: /Xem lại mã nguồn đã nộp/i }));
    await waitFor(() => {
      expect(getSourceSpy).toHaveBeenCalledTimes(1);
    });
  });
});
