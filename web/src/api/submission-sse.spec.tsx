import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { HttpApiClient } from './http-client';
import { MockApiClient } from './mock-client';
import type { LeeTkobApiClient } from './client.interface';
import type {
  StudentSubmissionView,
  SubmissionEventHandlers,
  SubmissionSseEventType,
} from '../types/submission';
import { App } from '../App';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

function createChunkedSseStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

describe('Task D4: Web SSE Streaming Client & Automatic Polling Fallback', () => {
  it('HttpApiClient.subscribeSubmissionEvents parses chunked multi-byte UTF-8 SSE frames and retries on 401 refresh', async () => {
    const encoder = new TextEncoder();
    const snapshotFrame = `event: snapshot\ndata: ${JSON.stringify({
      id: 'sub_sse_1',
      labId: 'lab_1',
      studentId: 'std_1',
      status: 'QUEUED',
      overallVerdict: null,
      passedTests: 0,
      totalTests: 2,
      isCounting: true,
      isPublished: false,
      submittedAt: '2026-11-29T10:00:00.000Z',
      testVerdicts: [],
    })}\n\n`;
    const keepAlive = ': keep-alive\n\n';
    const donePayload = JSON.stringify({
      id: 'sub_sse_1',
      labId: 'lab_1',
      studentId: 'std_1',
      status: 'COMPLETED',
      overallVerdict: 'AC',
      passedTests: 2,
      totalTests: 2,
      maxTimeMs: 14,
      maxMemoryKb: 3100,
      isCounting: true,
      isPublished: true,
      publishedAt: '2026-11-29T11:00:00.000Z',
      submittedAt: '2026-11-29T10:00:00.000Z',
      finalScore: 10,
      manualScore: 9.5,
      manualScoreReason: 'Điểm chỉnh tay tiếng Việt hợp lệ',
      deductions: [],
      testVerdicts: [
        { ordinal: 1, verdict: 'AC', timeMs: 10 },
        { ordinal: 2, verdict: 'AC', timeMs: 14 },
      ],
    });
    const finalFrames = `event: update\ndata: ${donePayload}\n\nevent: done\ndata: ${donePayload}\n\n`;

    // Split right in the middle of a multi-byte Vietnamese UTF-8 character to verify TextDecoder({ stream: true })
    const allBytes = encoder.encode(snapshotFrame + keepAlive + finalFrames);
    const splitAt =
      allBytes.indexOf(0xc4) >= 0 ? allBytes.indexOf(0xc4) + 1 : Math.floor(allBytes.length / 2);
    const chunk1 = allBytes.slice(0, splitAt);
    const chunk2 = allBytes.slice(splitAt);

    const fetchMock = vi
      .fn()
      // First attempt returns 401 -> client must invoke tokenRefreshHandler and retry once
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: 'https://leetkob.edu.vn/errors/unauthorized',
            title: 'Unauthorized',
            status: 401,
            detail: 'Expired token',
            instance: '/submissions/sub_sse_1/events',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(createChunkedSseStream([chunk1, chunk2]), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new HttpApiClient('http://localhost:3000');
    const refreshSpy = vi.fn().mockResolvedValue('fresh-jwt-token');
    client.setTokenRefreshHandler(refreshSpy);

    const received: Array<{
      type: SubmissionSseEventType;
      status: string;
      reason?: string | null;
    }> = [];
    const donePromise = new Promise<StudentSubmissionView>((resolve, reject) => {
      client.subscribeSubmissionEvents('stale-jwt', 'sub_sse_1', {
        onUpdate: (sub, eventType) => {
          received.push({
            type: eventType,
            status: sub.status,
            reason: sub.publishedGrade?.manualScoreReason,
          });
        },
        onDone: (sub) => resolve(sub),
        onError: (err) => reject(err),
      });
    });

    const finalView = await donePromise;
    expect(refreshSpy).toHaveBeenCalledWith('stale-jwt');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Token sent ONLY in Authorization header, never in URL query string
    expect(fetchMock.mock.calls[1][0]).toBe('http://localhost:3000/submissions/sub_sse_1/events');
    const secondHeaders = (fetchMock.mock.calls[1][1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(secondHeaders.Authorization).toBe('Bearer fresh-jwt-token');

    expect(received.map((r) => `${r.type}:${r.status}`)).toEqual([
      'snapshot:QUEUED',
      'update:COMPLETED',
      'done:COMPLETED',
    ]);
    expect(finalView.overallVerdict).toBe('AC');
    expect(finalView.publishedGrade?.manualScoreReason).toBe('Điểm chỉnh tay tiếng Việt hợp lệ');
  });

  it('StudentLabSolvePage updates verdict in realtime via SSE and falls back automatically to polling if SSE errors', async () => {
    const baseMock = new MockApiClient({ judgeStepDelayMs: 0 });
    const stu1 = await baseMock.login({
      email: 'student1@leetkob.edu.vn',
      password: 'demo-password',
    });

    const queuedView: StudentSubmissionView = {
      id: 'sub_live_sse',
      labId: 'lab_sort_merge',
      studentId: stu1.user.id,
      submittedAt: '2026-11-29T10:00:00.000Z',
      status: 'QUEUED',
      overallVerdict: null,
      passedTests: 0,
      totalTests: 2,
      maxTimeMs: null,
      maxMemoryKb: null,
      isCountedForGrade: true,
      code: 'int main() { return 0; }',
      compileOutput: null,
      testVerdicts: [],
      publishedGrade: null,
    };
    const completedView: StudentSubmissionView = {
      ...queuedView,
      status: 'COMPLETED',
      overallVerdict: 'AC',
      passedTests: 2,
      maxTimeMs: 12,
      maxMemoryKb: 2560,
      testVerdicts: [
        { ordinal: 1, verdict: 'AC', timeMs: 6 },
        { ordinal: 2, verdict: 'AC', timeMs: 12 },
      ],
    };

    // --- Part A: Live SSE path (zero extra polling getStudentSubmission calls after initial load) ---
    let capturedHandlers: SubmissionEventHandlers | null = null;
    const sseGetSubSpy = vi.fn().mockResolvedValue(queuedView);
    const sseClient: LeeTkobApiClient = {
      mode: 'mock',
      login: baseMock.login.bind(baseMock),
      getCurrentUser: baseMock.getCurrentUser.bind(baseMock),
      listUsers: baseMock.listUsers.bind(baseMock),
      listClasses: baseMock.listClasses.bind(baseMock),
      createClass: baseMock.createClass.bind(baseMock),
      listClassLabs: baseMock.listClassLabs.bind(baseMock),
      createLab: baseMock.createLab.bind(baseMock),
      getStudentLab: baseMock.getStudentLab.bind(baseMock),
      getTaLab: baseMock.getTaLab.bind(baseMock),
      createSubmission: baseMock.createSubmission.bind(baseMock),
      listMySubmissions: vi.fn().mockResolvedValue({
        items: [
          {
            id: queuedView.id,
            labId: queuedView.labId,
            submittedAt: queuedView.submittedAt,
            status: queuedView.status,
            overallVerdict: null,
            passedTests: 0,
            totalTests: 2,
            maxTimeMs: null,
            maxMemoryKb: null,
            isCountedForGrade: true,
          },
        ],
        nextCursor: null,
      }),
      getStudentSubmission: sseGetSubSpy,
      subscribeSubmissionEvents: vi.fn((_token, _subId, handlers) => {
        capturedHandlers = handlers;
        return { close: vi.fn() };
      }),
      listLabSubmissions: baseMock.listLabSubmissions.bind(baseMock),
      listReviewQueue: baseMock.listReviewQueue.bind(baseMock),
      getTaSubmissionReview: baseMock.getTaSubmissionReview.bind(baseMock),
      reviewFinding: baseMock.reviewFinding.bind(baseMock),
      publishLab: baseMock.publishLab.bind(baseMock),
    };

    const viewA = render(
      <App
        apiClient={sseClient}
        initialPath="/student/labs/lab_sort_merge"
        initialSession={stu1}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Đang nhận trạng thái & verdict trực tiếp qua SSE/i)).toBeTruthy();
      expect(capturedHandlers).not.toBeNull();
    });

    capturedHandlers!.onUpdate({ ...queuedView, status: 'JUDGING' }, 'update');
    await waitFor(() => {
      expect(screen.getByText(/Đang chấm test/i)).toBeTruthy();
    });

    capturedHandlers!.onUpdate(completedView, 'update');
    capturedHandlers!.onDone?.(completedView);
    await waitFor(() => {
      expect(screen.getByText(/AC \(2\/2\)/i)).toBeTruthy();
    });
    expect(sseGetSubSpy).toHaveBeenCalledTimes(1);
    viewA.unmount();

    // --- Part B: SSE error triggers automatic polling fallback seamlessly ---
    let pollCalls = 0;
    const fallbackClient: LeeTkobApiClient = {
      ...sseClient,
      getStudentSubmission: vi.fn(async () => {
        pollCalls += 1;
        return pollCalls >= 2 ? completedView : queuedView;
      }),
      subscribeSubmissionEvents: vi.fn((_token, _subId, handlers) => {
        setTimeout(() => handlers.onError?.(new Error('SSE stream dropped')), 10);
        return { close: vi.fn() };
      }),
    };

    render(
      <App
        apiClient={fallbackClient}
        initialPath="/student/labs/lab_sort_merge"
        initialSession={stu1}
      />,
    );

    await waitFor(
      () => {
        expect(screen.getByText(/AC \(2\/2\)/i)).toBeTruthy();
      },
      { timeout: 3000 },
    );
    expect(pollCalls).toBeGreaterThanOrEqual(2);
  });
});
