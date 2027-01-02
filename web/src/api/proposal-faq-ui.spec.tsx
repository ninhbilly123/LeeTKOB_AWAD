import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MockApiClient } from './mock-client';
import { BANNED_STD_SORT_CPP } from './mock-seed';
import { App } from '../App';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

async function loginAs(client: MockApiClient, email: string) {
  return client.login({ email, password: 'demo-password' });
}

describe('Proposal / FAQ / PA#2 UI Alignment (AC6)', () => {
  it('StudentLabSolvePage shows all 3 FAQ-06 statements inside submission section and locks labs before openedAt', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const ta1Session = await loginAs(client, 'ta1@leetkob.edu.vn');
    const stuSession = await loginAs(client, 'student1@leetkob.edu.vn');

    const futureLab = await client.createLab(ta1Session.accessToken, 'cls_1', {
      title: 'Future Lab Window Check',
      statement: '# Future Lab',
      openedAt: '2099-01-01T00:00:00.000Z',
      deadline: '2099-12-31T23:59:59.000Z',
      cpuTimeLimitSec: 1,
      memoryLimitMb: 256,
      testCases: [{ ordinal: 1, isSample: true, input: '1\n', expectedOutput: '1\n' }],
      constraints: [],
    });

    render(
      <App
        apiClient={client}
        initialPath={`/student/labs/${futureLab.id}`}
        initialSession={stuSession}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Thông báo minh bạch kiểm tra/i)).toBeTruthy();
    });

    // Switch left pane away from statement tab -> FAQ-06 notice MUST remain visible in submit box
    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử nộp/i }));
    const body = document.body.textContent ?? '';
    expect(body).toContain('quy tắc cứng (AST)');
    expect(body).toContain('mô hình ngôn ngữ (LLM)');
    expect(body).toContain('lược bỏ toàn bộ comment, tên sinh viên và MSSV');
    expect(body).toContain('không quyết định điểm số');

    // Submit button is locked before openedAt
    const submitBtn = screen.getByRole('button', {
      name: /Chưa tới giờ mở bài/i,
    }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
  });

  it('TaReviewQueuePage leaves unreviewed unsure unselected (FAQ-09), enforces FAQ-11 custom deduction reason, and bulk-approves ONLY HARD_RULE violations', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const ta1Session = await loginAs(client, 'ta1@leetkob.edu.vn');
    const stu2Session = await loginAs(client, 'student2@leetkob.edu.vn');

    // Student 2 submits code triggering HARD_RULE C1 violation + LLM C2 violation (counted submission)
    await client.createSubmission(
      stu2Session.accessToken,
      'lab_sort_merge',
      { code: BANNED_STD_SORT_CPP },
      '44444444-4444-4444-8444-444444444444',
    );

    render(
      <App
        apiClient={client}
        initialPath="/ta/labs/lab_sort_merge/review"
        initialSession={ta1Session}
      />,
    );

    // Wait for queue + bulk HARD_RULE button
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Xác nhận nhóm quy tắc cứng \(HARD_RULE:/i }),
      ).toBeTruthy();
    });

    // Never show "Approve All" / "Duyệt tất cả"
    expect(screen.queryByRole('button', { name: /Duyệt tất cả|Approve All/i })).toBeNull();

    // Open sub_pa3_02 which has an unreviewed 'unsure' C2 finding -> FAQ-09 requires NO default decision
    const lookup = screen.getByLabelText(/Tra cứu trực tiếp theo Submission ID/i);
    fireEvent.change(lookup, { target: { value: 'sub_pa3_02' } });
    fireEvent.click(screen.getByRole('button', { name: /Mở bài nộp/i }));

    await waitFor(() => {
      const unsureSelect = document.querySelector(
        '#ta-decision-fnd_sub_pa3_02_C2',
      ) as HTMLSelectElement | null;
      expect(unsureSelect).not.toBeNull();
      expect(unsureSelect?.value).toBe('');
    });

    // Save button for unreviewed unsure C2 MUST be disabled until TA picks PASS or VIOLATION
    const saveC2Btn = screen.getByRole('button', {
      name: /Lưu quyết định C2/i,
    }) as HTMLButtonElement;
    expect(saveC2Btn.disabled).toBe(true);

    // Bulk-approve HARD_RULE violations -> approves student2's counted C1 violation, leaves C2 LLM untouched
    fireEvent.click(
      screen.getByRole('button', { name: /Xác nhận nhóm quy tắc cứng \(HARD_RULE:/i }),
    );
    await waitFor(() => {
      expect(
        screen.getByText(/Đã xác nhận nhóm 1 vi phạm quy tắc cứng \(HARD_RULE\)/i),
      ).toBeTruthy();
    });

    // Verify FAQ-11: changing deduction on sub_pa3_03 C2 without reason shows inline 400 error
    fireEvent.change(lookup, { target: { value: 'sub_pa3_03' } });
    fireEvent.click(screen.getByRole('button', { name: /Mở bài nộp/i }));
    await waitFor(() => {
      expect(document.querySelector('#ta-deduction-fnd_sub_pa3_03_C2')).not.toBeNull();
    });
    fireEvent.change(
      screen.getByLabelText(/Mức trừ \(0–10\)/i, { selector: '#ta-deduction-fnd_sub_pa3_03_C2' }),
      { target: { value: '3' } },
    );
    fireEvent.click(screen.getByRole('button', { name: /Lưu quyết định C2/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('lý do ghi chú');
    });
  });

  it('StudentLabsPage joins a class via inviteCode (FAQ-01) and TaClassLabsPage enrolls students via CSV/email dialog', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const stu1Session = await loginAs(client, 'student1@leetkob.edu.vn');

    const { unmount } = render(
      <App apiClient={client} initialPath="/student/labs" initialSession={stu1Session} />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Tham gia lớp bằng mã mời/i)).toBeTruthy();
    });

    // Before joining cls_2, BFS lab is not shown
    expect(screen.queryByText(/Duyệt đồ thị theo chiều rộng \(BFS\)/i)).toBeNull();

    fireEvent.change(screen.getByLabelText(/Tham gia lớp bằng mã mời/i), {
      target: { value: 'lk-24clc2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Tham gia lớp$/i }));

    await waitFor(() => {
      expect(screen.getByText(/Đã tham gia lớp CSC10002-24CLC2/i)).toBeTruthy();
      expect(screen.getByText(/Duyệt đồ thị theo chiều rộng \(BFS\)/i)).toBeTruthy();
    });
    unmount();

    // TA 2 views class cls_2 inviteCode and enrolls student2 via CSV/email dialog
    const ta2Session = await loginAs(client, 'ta2@leetkob.edu.vn');
    render(<App apiClient={client} initialPath="/ta/classes/cls_2" initialSession={ta2Session} />);

    await waitFor(() => {
      expect(screen.getByText(/LK-24CLC2/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /\+ Thêm sinh viên \/ CSV/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /\+ Thêm sinh viên \/ CSV/i }));
    fireEvent.change(screen.getByLabelText(/Danh sách email \/ tên đăng nhập sinh viên/i), {
      target: { value: 'email\nstudent2@leetkob.edu.vn\nunknown@leetkob.edu.vn' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Ghi danh sinh viên$/i, hidden: true }));

    await waitFor(() => {
      expect(screen.getByText(/Đã ghi danh 1 sinh viên vào lớp thành công/i)).toBeTruthy();
      expect(screen.getByText(/unknown@leetkob.edu.vn/i)).toBeTruthy();
    });
  });

  it('TaCreateLabPage validates BAN_LIST format (Do not use/call + backtick symbol) and inserts C7 presets', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const ta1Session = await loginAs(client, 'ta1@leetkob.edu.vn');

    render(
      <App
        apiClient={client}
        initialPath="/ta/classes/cls_1/labs/new"
        initialSession={ta1Session}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Tạo bài Lab mới/i })).toBeTruthy();
    });

    // Jump to Step 3 (Constraints)
    fireEvent.click(screen.getByRole('tab', { name: /3\. Ràng buộc & Mức trừ/i }));

    // Manual ban-pattern input is removed; AST symbols are auto-parsed from backticks in description
    expect(screen.queryByLabelText(/Danh sách từ khóa \/ header cấm/i)).toBeNull();
    expect(screen.getByText(/AST tự động chặn \(4\):/i)).toBeTruthy();
    expect(screen.getByText('std::sort')).toBeTruthy();

    // Insert C7 preset for banning loops
    fireEvent.click(screen.getByRole('button', { name: /\+ Mẫu: Cấm vòng lặp for/i }));
    expect(
      screen.getByDisplayValue(/Do not use loop statements: `for`, `while`, `do`\./i),
    ).toBeTruthy();
    expect(screen.getByText(/AST tự động chặn \(3\):/i)).toBeTruthy();

    // Corrupt C1 description (remove Do not call & backticks) -> clicking Next blocks with clear format error
    const c1Desc = document.querySelector('#con-desc-0') as HTMLInputElement;
    fireEvent.change(c1Desc, { target: { value: 'Không dùng hàm sắp xếp thư viện' } });
    fireEvent.click(screen.getByRole('button', { name: /Tiếp theo/i }));

    expect(
      screen.getByText(
        /Quy tắc cứng \(BAN_LIST\) cần bắt đầu bằng "Do not use" hoặc "Do not call"/i,
      ),
    ).toBeTruthy();
  });

  it('AdminClassesPage displays inviteCode and allows assigning multiple TAs (FAQ-01)', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const adminSession = await loginAs(client, 'admin@leetkob.edu.vn');

    render(<App apiClient={client} initialPath="/admin/classes" initialSession={adminSession} />);

    await waitFor(() => {
      expect(screen.getByText('LK-24CLC1')).toBeTruthy();
      expect(screen.getByText('LK-24CLC2')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /\+ Tạo lớp học mới/i }));
    fireEvent.change(screen.getByLabelText(/Mã lớp/i), { target: { value: 'CSC10002-24CLC9' } });
    fireEvent.change(screen.getByLabelText(/Tên môn học/i), { target: { value: 'Nhóm 9' } });

    // Primary TA is usr_ta_1; check co-TA usr_ta_2 checkbox
    const coTaCheckbox = document.querySelector(
      '#cls-extra-ta-usr_ta_2',
    ) as HTMLInputElement | null;
    expect(coTaCheckbox).not.toBeNull();
    fireEvent.click(coTaCheckbox!);
    fireEvent.click(screen.getByRole('button', { name: /^Tạo lớp$/i, hidden: true }));

    await waitFor(() => {
      const createdRow = screen.getByText('CSC10002-24CLC9').closest('tr');
      expect(createdRow).not.toBeNull();
      expect(createdRow?.textContent).toContain('TA Nguyễn Minh Tuấn');
      expect(createdRow?.textContent).toContain('usr_ta_1');
      expect(createdRow?.textContent).toContain('TA Trần Bảo Ngọc');
      expect(createdRow?.textContent).toContain('usr_ta_2');
    });
  });
});
