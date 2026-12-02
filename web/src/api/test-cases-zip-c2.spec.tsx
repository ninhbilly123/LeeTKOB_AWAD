import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { buildSampleTestCasesZipBlob, buildStoredZipUint8Array } from '../utils/test-cases-zip';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';

function makeZipFile(
  entries: ReadonlyArray<{ name: string; content: string | Uint8Array }>,
  fileName = 'tests.zip',
): File {
  const bytes = buildStoredZipUint8Array(entries);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], fileName, { type: 'application/zip' });
}

describe('C2 Test-Case ZIP Upload (HttpApiClient, MockApiClient & TaCreateLabPage UI)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('HttpApiClient.parseTestCasesZip sends raw ZIP bytes with Content-Type application/zip and Bearer token', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          testCases: [
            {
              ordinal: 1,
              name: 'sample1',
              inputFile: 'sample1.in',
              outputFile: 'sample1.out',
              isSample: true,
              isHidden: false,
              input: '5\n4 1 3 9 7\n',
              expectedOutput: '1 3 4 7 9\n',
              inputBytes: 12,
              outputBytes: 10,
            },
          ],
          summary: {
            totalTests: 1,
            sampleCount: 1,
            hiddenCount: 0,
            compressedBytes: 256,
            uncompressedBytes: 22,
          },
          warnings: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new HttpApiClient('/api');
    const sampleBlob = buildSampleTestCasesZipBlob();
    const res = await client.parseTestCasesZip('jwt-ta-token', sampleBlob);

    expect(res.summary.totalTests).toBe(1);
    expect(res.testCases[0].isSample).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/labs/test-cases/parse-zip');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer jwt-ta-token',
      'Content-Type': 'application/zip',
    });
    expect(init?.body).toBeInstanceOf(ArrayBuffer);
    const sentBytes = new Uint8Array(init?.body as ArrayBuffer);
    // PKZIP Local File Header signature: 50 4B 03 04
    expect(Array.from(sentBytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it('MockApiClient.parseTestCasesZip enforces RBAC (403 STUDENT), Zip-Slip defense, and pair validation', async () => {
    const mockClient = new MockApiClient({ judgeStepDelayMs: 0 });
    const taSession = await mockClient.login({
      email: 'ta1@leetkob.edu.vn',
      password: 'demo-password',
    });
    const studentSession = await mockClient.login({
      email: 'student1@leetkob.edu.vn',
      password: 'demo-password',
    });

    const sampleBlob = buildSampleTestCasesZipBlob();

    // STUDENT forbidden
    await expect(
      mockClient.parseTestCasesZip(studentSession.accessToken, sampleBlob),
    ).rejects.toMatchObject({
      problem: { status: 403, type: 'https://leetkob.edu.vn/errors/forbidden' },
    });

    // TA parses sample ZIP cleanly (1 sample, 2 hidden)
    const parsed = await mockClient.parseTestCasesZip(taSession.accessToken, sampleBlob);
    expect(parsed.summary.totalTests).toBe(3);
    expect(parsed.summary.sampleCount).toBe(1);
    expect(parsed.summary.hiddenCount).toBe(2);

    // Zip-Slip rejected
    const zipSlipFile = makeZipFile([
      { name: '../evil.in', content: '1\n' },
      { name: '01.out', content: '1\n' },
    ]);
    await expect(
      mockClient.parseTestCasesZip(taSession.accessToken, zipSlipFile),
    ).rejects.toMatchObject({
      problem: { status: 400, type: 'https://leetkob.edu.vn/errors/zip-slip-detected' },
    });

    // Missing pair rejected with errors[]
    const mismatchFile = makeZipFile([{ name: 'only_input.in', content: '1\n' }]);
    await expect(
      mockClient.parseTestCasesZip(taSession.accessToken, mismatchFile),
    ).rejects.toMatchObject({
      problem: {
        status: 400,
        type: 'https://leetkob.edu.vn/errors/test-case-pair-mismatch',
      },
    });
  });

  it('TA uploads .zip in Create Lab Step 2, previews & toggles Sample/Hidden, replaces & appends tests, and sees accessible errors on malicious ZIP', async () => {
    const mockClient = new MockApiClient({ judgeStepDelayMs: 0 });
    const taSession = await mockClient.login({
      email: 'ta1@leetkob.edu.vn',
      password: 'demo-password',
    });

    render(
      <App
        apiClient={mockClient}
        initialSession={taSession}
        initialPath="/ta/classes/cls_1/labs/new"
      />,
    );

    // Wait for class ownership check to finish, then switch to Step 2
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /2\. Bộ Test/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('tab', { name: /2\. Bộ Test/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/Chọn file \.zip chứa các cặp test/i)).toBeTruthy();
    });

    // 1. Upload a valid ZIP with wrapper folder, 1 sample, 2 hidden (.out & .ans), and README.txt warning
    const validZip = makeZipFile(
      [
        { name: 'suite/README.txt', content: 'Test suite notes' },
        { name: 'suite/sample1.in', content: '3\n3 1 2\n' },
        { name: 'suite/sample1.out', content: '1 2 3\n' },
        { name: 'suite/01.in', content: '2\n9 4\n' },
        { name: 'suite/01.out', content: '4 9\n' },
        { name: 'suite/02.in', content: '4\n8 2 6 1\n' },
        { name: 'suite/02.ans', content: '1 2 6 8\n' },
      ],
      'merge-sort-tests.zip',
    );

    const fileInput = screen.getByLabelText(
      /Chọn file \.zip chứa các cặp test/i,
    ) as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [validZip] } });

    await waitFor(() => {
      expect(screen.getByText(/Xem trước bộ test từ merge-sort-tests\.zip/i)).toBeTruthy();
    });

    // Warning for README.txt is displayed
    expect(screen.getByText(/Ignored non-test file 'README\.txt'\./i)).toBeTruthy();

    // Preview table lists 3 rows: sample1 (Sample), 01 (Hidden), 02 (Hidden)
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4); // 1 header + 3 data rows
    expect(within(rows[1]).getByText('sample1.in')).toBeTruthy();
    expect(within(rows[2]).getByText('01.in')).toBeTruthy();
    expect(within(rows[3]).getByText('02.ans')).toBeTruthy();

    // Toggle 01 from Hidden -> Sample directly inside preview table
    const row2Checkbox = within(rows[2]).getByRole('checkbox') as HTMLInputElement;
    expect(row2Checkbox.checked).toBe(false);
    fireEvent.click(row2Checkbox);
    expect(row2Checkbox.checked).toBe(true);
    expect(within(rows[2]).getByText('Sample')).toBeTruthy();

    // Apply (default mode = Replace) -> Step 2 now shows 3 test cases
    fireEvent.click(screen.getByRole('button', { name: /Áp dụng 3 test vào bài Lab/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Bước 2: Bộ Test Case \(3\)/i })).toBeTruthy();
    });
    expect(
      (screen.getByLabelText('Input (stdin)', { selector: '#tc-in-0' }) as HTMLTextAreaElement)
        .value,
    ).toBe('3\n3 1 2\n');
    expect(
      (
        screen.getByLabelText('Expected Output (stdout)', {
          selector: '#tc-out-2',
        }) as HTMLTextAreaElement
      ).value,
    ).toBe('1 2 6 8\n');

    // 2. Switch to Append mode via visible radio group and upload 1 more test
    const appendRadio = screen.getByLabelText(/Thêm vào cuối danh sách/i) as HTMLInputElement;
    fireEvent.click(appendRadio);
    expect(appendRadio.checked).toBe(true);

    const extraZip = makeZipFile(
      [
        { name: '03.in', content: '1\n99\n' },
        { name: '03.out', content: '99\n' },
      ],
      'extra.zip',
    );
    fireEvent.change(fileInput, { target: { files: [extraZip] } });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Áp dụng 1 test vào bài Lab/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Áp dụng 1 test vào bài Lab/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Bước 2: Bộ Test Case \(4\)/i })).toBeTruthy();
    });

    // 3. Upload malicious Zip-Slip archive -> accessible role="alert" shown, aria-invalid="true", existing 4 tests untouched
    const evilZip = makeZipFile(
      [
        { name: '../../etc/passwd.in', content: 'x\n' },
        { name: '01.out', content: 'x\n' },
      ],
      'evil.zip',
    );
    fireEvent.change(fileInput, { target: { files: [evilZip] } });

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toMatch(/Zip-Slip/i);
    });
    expect(fileInput.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('heading', { name: /Bước 2: Bộ Test Case \(4\)/i })).toBeTruthy();
  });
});
