import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';

describe('FAQ-07 Constraint Editing & Student Revision History (C4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('HttpApiClient maps updateLabConstraints and listLabConstraintRevisions cleanly', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          lab: {
            id: 'lab_1',
            classId: 'class_cs101',
            title: 'Merge Sort',
            statement: '# Statement',
            openedAt: '2026-11-01T00:00:00.000Z',
            deadline: '2026-12-31T00:00:00.000Z',
            publishedAt: null,
            constraintsUpdatedAt: '2026-11-29T12:00:00.000Z',
            testCases: [],
            constraints: [
              {
                id: 'con_lab_1_C1',
                code: 'C1',
                checkType: 'HARD_RULE',
                text: 'Do not call `std::sort` (clarified).',
                banPatterns: ['std::sort'],
                deduction: 2,
              },
            ],
          },
          revisions: [
            {
              id: 'crev_1',
              labId: 'lab_1',
              constraintId: 'con_lab_1_C1',
              constraintCode: 'C1',
              action: 'UPDATE',
              isPostOpen: true,
              previousText: 'Do not call `std::sort`.',
              newText: 'Do not call `std::sort` (clarified).',
              previousDeduction: 3,
              newDeduction: 2,
              changedBy: 'usr_ta_01',
              reason: 'Lowered penalty',
              createdAt: '2026-11-29T12:00:00.000Z',
            },
          ],
          recheckQueuedCount: 2,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          labId: 'lab_1',
          constraintsUpdatedAt: '2026-11-29T12:00:00.000Z',
          revisions: [
            {
              id: 'crev_1',
              labId: 'lab_1',
              constraintId: 'con_lab_1_C1',
              constraintCode: 'C1',
              action: 'UPDATE',
              isPostOpen: true,
              previousText: 'Do not call `std::sort`.',
              newText: 'Do not call `std::sort` (clarified).',
              previousDeduction: 3,
              newDeduction: 2,
              changedBy: 'usr_ta_01',
              reason: 'Lowered penalty',
              createdAt: '2026-11-29T12:00:00.000Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    vi.stubGlobal('fetch', fetchMock);
    const client = new HttpApiClient('/api');

    const updated = await client.updateLabConstraints(
      'jwt-ta',
      'lab_1',
      [
        {
          id: 'con_lab_1_C1',
          code: 'C1',
          type: 'BAN_LIST',
          description: 'Do not call `std::sort` (clarified).',
          patterns: ['std::sort'],
          deduction: 2,
        },
      ],
      'Lowered penalty',
    );
    expect(updated.lab.constraintsUpdatedAt).toBe('2026-11-29T12:00:00.000Z');
    expect(updated.recheckQueuedCount).toBe(2);
    expect(updated.revisions).toHaveLength(1);

    const history = await client.listLabConstraintRevisions('jwt-student', 'lab_1');
    expect(history.revisions).toHaveLength(1);
    expect(history.revisions[0].newDeduction).toBe(2);
  });

  it('TA edits constraint on open lab under FAQ-07 rules and Student sees last-updated date and revision history', async () => {
    const mockClient = new MockApiClient({ judgeStepDelayMs: 0 });
    const taSession = await mockClient.login({
      email: 'ta1@leetkob.edu.vn',
      password: 'demo-password',
    });
    const studentSession = await mockClient.login({
      email: 'student1@leetkob.edu.vn',
      password: 'demo-password',
    });

    const labId = 'lab_sort_merge';

    // 1. TA opens Review Queue and clicks "Sửa ràng buộc (FAQ-07)"
    const { unmount } = render(
      <App
        apiClient={mockClient}
        initialSession={taSession}
        initialPath={`/ta/labs/${labId}/review`}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Sửa ràng buộc \(FAQ-07\)/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Sửa ràng buộc \(FAQ-07\)/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Quản lý & Sửa ràng buộc/i })).toBeTruthy();
    });

    const modal = screen
      .getByRole('heading', { name: /Quản lý & Sửa ràng buộc/i })
      .closest('dialog')!;
    const modalQueries = within(modal);

    // Lab is already open -> "+ Thêm ràng buộc mới" must NOT be available
    expect(modalQueries.queryByRole('button', { name: /Thêm ràng buộc mới/i })).toBeNull();

    // Attempting to raise C2 deduction (5 -> 6) triggers accessible inline FAQ-07 error
    const deductInputs = modalQueries.getAllByLabelText(/Mức trừ \(0–10\)/i) as HTMLInputElement[];
    const secondDeduct = deductInputs[1];
    expect(Number(secondDeduct.value)).toBe(5);
    fireEvent.change(secondDeduct, { target: { value: '6' } });
    fireEvent.blur(secondDeduct);
    expect(secondDeduct.getAttribute('aria-invalid')).toBe('true');
    expect(modalQueries.getByText(/không được tăng mức trừ/i)).toBeTruthy();

    // Now lower C2 deduction (5 -> 3) and add a clear TA reason
    fireEvent.change(secondDeduct, { target: { value: '3' } });
    const reasonInput = modalQueries.getByLabelText(/Lý do chỉnh sửa ràng buộc/i);
    fireEvent.change(reasonInput, { target: { value: 'Giảm mức trừ C2 để phù hợp đề bài.' } });

    fireEvent.click(modalQueries.getByRole('button', { name: /Lưu thay đổi ràng buộc/i }));

    await waitFor(() => {
      expect(modalQueries.getByText(/Đã lưu 1 thay đổi ràng buộc theo FAQ-07/i)).toBeTruthy();
    });

    unmount();

    // 2. Student opens the same Lab -> Constraints tab -> sees last-updated date and revision history
    render(
      <App
        apiClient={mockClient}
        initialSession={studentSession}
        initialPath={`/student/labs/${labId}`}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Ràng buộc/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Ràng buộc/i }));

    await waitFor(() => {
      expect(screen.getByText(/Ngày sửa ràng buộc gần nhất/i)).toBeTruthy();
      expect(screen.getByText(/Lịch sử sửa ràng buộc \(1\)/i)).toBeTruthy();
      expect(screen.getByText(/Giảm mức trừ C2 để phù hợp đề bài/i)).toBeTruthy();
    });
  });
});
