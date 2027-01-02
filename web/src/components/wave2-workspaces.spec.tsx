import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MockApiClient } from '../api/mock-client';
import { App } from '../App';
import { CodeEditor } from './CodeEditor';
import { CopyButton } from './ui/CopyButton';
import { ToastProvider } from './ui/Toast';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

function ControlledEditorHarness({ onSubmit }: { onSubmit?: () => void }) {
  const [code, setCode] = useState('int main() {\nreturn 0;\n}');
  return (
    <ToastProvider>
      <CodeEditor
        id="test-cpp-editor"
        label="Mã nguồn C++17 (g++ -std=c++17 -O2)"
        value={code}
        onChange={setCode}
        onShortcutSubmit={onSubmit}
        byteCount={new TextEncoder().encode(code).length}
        maxBytes={65536}
        isOverLimit={false}
      />
    </ToastProvider>
  );
}

describe('UI/UX Wave 2: CodeEditor, CopyButton & Workspaces', () => {
  it('CodeEditor supports Tab indent, Shift+Tab outdent, Ctrl+Enter submit, and Ln/Col status', () => {
    const onSubmit = vi.fn();
    render(<ControlledEditorHarness onSubmit={onSubmit} />);

    const textarea = screen.getByRole('textbox', {
      name: /Mã nguồn C\+\+17/i,
    }) as HTMLTextAreaElement;
    expect(screen.getByText('main.cpp')).toBeTruthy();
    expect(screen.getByText(/Ln 1, Col 1/i)).toBeTruthy();

    // Place caret at start of line 2 ("return 0;") and press Tab -> inserts 2 spaces
    const line2Start = 'int main() {\n'.length;
    textarea.setSelectionRange(line2Start, line2Start);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe('int main() {\n  return 0;\n}');

    // Shift+Tab outdents the 2 spaces back cleanly
    textarea.setSelectionRange(line2Start + 2, line2Start + 2);
    fireEvent.keyDown(textarea, { key: 'Tab', shiftKey: true });
    expect(textarea.value).toBe('int main() {\nreturn 0;\n}');

    // Ctrl+Enter triggers submit shortcut callback
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('CopyButton copies text via clipboard API, stays enabled, and shows toast feedback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(
      <ToastProvider>
        <CopyButton
          value="sub_05571160"
          ariaLabel="Sao chép mã bài nộp sub_05571160"
          toastMessage="Đã sao chép sub_05571160"
        />
      </ToastProvider>,
    );

    const btn = screen.getByRole('button', {
      name: /Sao chép mã bài nộp sub_05571160/i,
    }) as HTMLButtonElement;
    fireEvent.click(btn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('sub_05571160');
      expect(btn.hasAttribute('data-copied')).toBe(true);
      expect(btn.disabled).toBe(false);
      expect(screen.getByText('Đã sao chép sub_05571160')).toBeTruthy();
    });
  });

  it('TaReviewQueuePage shows CopyButton + evidence summary in dark CodeViewer header and hides quick V/P on unreviewed unsure findings (FAQ-09)', async () => {
    const client = new MockApiClient({ judgeStepDelayMs: 0 });
    const ta1 = await client.login({ email: 'ta1@leetkob.edu.vn', password: 'demo-password' });

    render(
      <App apiClient={client} initialPath="/ta/labs/lab_sort_merge/review" initialSession={ta1} />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Danh sách bài \(3\)/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Sao chép mã bài nộp sub_pa3_02/i })).toBeTruthy();
      expect(screen.getByText(/Bằng chứng: Dòng/i)).toBeTruthy();
    });

    // sub_pa3_02 has C1 (HARD_RULE violation -> quick V/P shown) and C2 (unreviewed unsure -> quick V/P withheld per FAQ-09)
    expect(screen.getAllByRole('button', { name: /Xác nhận Vi phạm \(V\)/i })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Bác \/ Đạt \(P\)/i })).toHaveLength(1);

    // Quick P then quick V on C1 must collapse detail form after decision AND keep deduction synced (never stale 0)
    fireEvent.click(screen.getByRole('button', { name: /Bác \/ Đạt \(P\)/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Chỉnh sửa chi tiết C1/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Xác nhận Vi phạm \(V\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/đã lưu quyết định đơn lẻ cho C1 \(VIOLATION -10đ\)/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Chỉnh sửa chi tiết C1/i }));
    const c1DeductionInput = document.querySelector(
      '#ta-deduction-fnd_sub_pa3_02_C1',
    ) as HTMLInputElement | null;
    expect(c1DeductionInput).not.toBeNull();
    expect(c1DeductionInput?.value).toBe('10');
  });
});
