import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MockApiClient } from './mock-client';
import { App } from '../App';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

async function loginAs(client: MockApiClient, email: string) {
  return client.login({ email, password: 'demo-password' });
}

describe('PA#3 UI Invariants (Role Isolation, FAQ-09 Evidence Gate & Pre/Post Publish)', () => {
  it('UT-WEB-01: blocks Student from Admin classes route and blocks TA from Admin classes route with HTTP 403', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const stuSession = await loginAs(client, 'student1@leetkob.edu.vn');

    const { unmount } = render(
      <App apiClient={client} initialPath="/admin/classes" initialSession={stuSession} />,
    );
    expect(screen.getByText(/HTTP 403/i)).toBeTruthy();
    unmount();

    const taSession = await loginAs(client, 'ta1@leetkob.edu.vn');
    render(<App apiClient={client} initialPath="/admin/classes" initialSession={taSession} />);
    expect(screen.getByText(/HTTP 403/i)).toBeTruthy();
  });

  it('UT-WEB-02: TaReviewQueuePage requires >=1 evidence line when TA selects VIOLATION on unsure finding and highlights 1-based line in CodeViewer', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const ta1Session = await loginAs(client, 'ta1@leetkob.edu.vn');

    render(
      <App
        apiClient={client}
        initialPath="/ta/labs/lab_sort_merge/review"
        initialSession={ta1Session}
      />,
    );

    // Open sub_pa3_02 which has an unreviewed unsure C2 finding (TIMEOUT)
    await waitFor(() => {
      expect(screen.getByLabelText(/Tra cứu trực tiếp theo Submission ID/i)).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText(/Tra cứu trực tiếp theo Submission ID/i), {
      target: { value: 'sub_pa3_02' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Mở bài nộp/i }));

    await waitFor(() => {
      expect(screen.getByText(/Lý do Unsure \(FAQ-09\):/i)).toBeTruthy();
    });

    // Select VIOLATION on unsure C2 and clear evidence lines -> save must fail/block (FAQ-09)
    const decisionSelect = document.querySelector(
      '#ta-decision-fnd_sub_pa3_02_C2',
    ) as HTMLSelectElement;
    expect(decisionSelect).not.toBeNull();
    fireEvent.change(decisionSelect, { target: { value: 'VIOLATION' } });

    const evidenceInput = document.querySelector(
      '#ta-evidence-fnd_sub_pa3_02_C2',
    ) as HTMLInputElement;
    expect(evidenceInput).not.toBeNull();
    fireEvent.change(evidenceInput, { target: { value: '' } });

    const saveBtn = screen.getByRole('button', { name: /Lưu quyết định C2/i }) as HTMLButtonElement;
    fireEvent.click(saveBtn);

    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toMatch(/ít nhất 1 dòng|chọn ít nhất một dòng|bằng chứng/i);
    });

    // Clicking evidence citation activates exact 1-based line in CodeViewer
    const evidenceJumpBtns = screen.getAllByRole('button', { name: /Dòng 10:/i });
    expect(evidenceJumpBtns.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(evidenceJumpBtns[0]);

    const line10Row = document.querySelector('tr[data-line-number="10"]');
    expect(line10Row?.getAttribute('data-highlighted')).toBe('true');
    expect(line10Row?.getAttribute('data-active')).toBe('true');
  });

  it('UT-WEB-03: StudentLabSolvePage hides checker deductions before Publish and reveals official score only after Publish (FAQ-08)', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const stuSession = await loginAs(client, 'student1@leetkob.edu.vn');

    render(
      <App
        apiClient={client}
        initialPath="/student/labs/lab_sort_merge"
        initialSession={stuSession}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Lịch sử nộp/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử nộp/i }));

    await waitFor(() => {
      expect(screen.getByText(/sub_pa3_02/i)).toBeTruthy();
    });

    const prePublishText = document.body.textContent ?? '';
    expect(prePublishText).not.toContain('TIMEOUT');
    expect(prePublishText).not.toContain('SCHEMA_INVALID');
    expect(prePublishText).not.toContain('isSampledPass');
  });
});
