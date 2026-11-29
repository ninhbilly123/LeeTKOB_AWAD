import { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { SubmissionEventsService } from '../src/submissions/submission-events.service';
import { createTestApp } from './support/test-app';
import { submissionStore } from './support/submissions.fixtures';

interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
}

async function readSseEventsUntilEnd(
  url: string,
  token: string,
  onEvent?: (ev: ParsedSseEvent, all: ParsedSseEvent[]) => Promise<void> | void,
): Promise<{ headers: Headers; events: ParsedSseEvent[] }> {
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'text/event-stream',
      Authorization: `Bearer ${token}`,
    },
  });
  expect(res.status).toBe(200);
  expect(res.body).toBeTruthy();

  const reader = res.body!.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const events: ParsedSseEvent[] = [];

  const flushFrames = async (finalFlush: boolean) => {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n\n');
    buffer = finalFlush ? '' : (parts.pop() ?? '');

    for (const raw of parts) {
      const lines = raw.split('\n');
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length === 0) continue;
      const parsed: ParsedSseEvent = {
        event: eventName,
        data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>,
      };
      events.push(parsed);
      if (onEvent) {
        await onEvent(parsed, events);
      }
    }
  };

  let reading = true;
  while (reading) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      await flushFrames(true);
      reading = false;
    } else if (value) {
      buffer += decoder.decode(value, { stream: true });
      await flushFrames(false);
    }
  }

  return { headers: res.headers, events };
}

describe('Task D4: Realtime Submission SSE Events Contract', () => {
  let app: NestExpressApplication;
  let baseUrl: string;

  async function login(username: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username, password })
      .expect(200);
    return res.body.accessToken as string;
  }

  async function createLab(taToken: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${taToken}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'Realtime SSE Sorting Lab',
        statement: 'Sort numbers without std::sort.',
        openedAt: '2020-01-01T00:00:00.000Z',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [
          { id: 'tc_1', input: '3\n3 1 2\n', expectedOutput: '1 2 3\n', isHidden: false },
          { id: 'tc_2', input: '2\n9 4\n', expectedOutput: '4 9\n', isHidden: true },
        ],
        constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
      })
      .expect(201);
    return res.body.id as string;
  }

  async function submitCode(labId: string, studentToken: string, code: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code })
      .expect(201);
    return res.body.id as string;
  }

  beforeEach(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await app.close();
  });

  it('streams snapshot -> update (JUDGING) -> update (COMPLETED) -> done while enforcing Syllabus Rule redaction and cleaning up listeners', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labId = await createLab(ta1Token);
    const subId = await submitCode(labId, student1Token, 'int main() { return 0; }');

    const eventsService = app.get(SubmissionEventsService);

    let triggeredJudging = false;
    let triggeredComplete = false;

    const { headers, events } = await readSseEventsUntilEnd(
      `${baseUrl}/submissions/${subId}/events`,
      student1Token,
      async (ev) => {
        if (ev.event === 'snapshot' && !triggeredJudging) {
          triggeredJudging = true;
          // Simulate Judge worker claiming job -> QUEUED to JUDGING
          await submissionStore.claimNextJobAsync('worker-sse-1', 'JUDGE');
        } else if (ev.event === 'update' && ev.data.status === 'JUDGING' && !triggeredComplete) {
          triggeredComplete = true;
          // Simulate Judge finishing AC + Checker finding violation (must remain hidden pre-Publish!)
          await submissionStore.recordJudgeResultAsync({
            submissionId: subId,
            overallVerdict: 'AC',
            compileOutput: null,
            testResults: [
              { ordinal: 1, verdict: 'AC', timeMs: 7, memoryKb: 2048 },
              { ordinal: 2, verdict: 'AC', timeMs: 9, memoryKb: 2100 },
            ],
            maxTimeMs: 9,
            maxMemoryKb: 2100,
            judgedAt: new Date().toISOString(),
          });
          await submissionStore.recordCheckerResultAsync({
            submissionId: subId,
            labId,
            findings: [
              {
                constraintCode: 'C1',
                source: 'HARD_RULE',
                verdict: 'violation',
                unsureReason: null,
                evidence: [{ line: 1, text: 'int main() { return 0; }' }],
                reason: 'Secret pre-publish finding.',
              },
            ],
            callLogs: [],
          });
        }
      },
    );

    expect(headers.get('content-type')).toContain('text/event-stream');
    expect(headers.get('cache-control')).toContain('no-cache');
    expect(headers.get('x-accel-buffering')).toBe('no');

    expect(events.map((e) => e.event)).toEqual(['snapshot', 'update', 'update', 'done']);
    expect(events[0].data.status).toBe('QUEUED');
    expect(events[1].data.status).toBe('JUDGING');
    expect(events[2].data.status).toBe('COMPLETED');
    expect(events[2].data.overallVerdict).toBe('AC');
    expect(events[2].data.passedTests).toBe(2);
    expect(events[2].data.testVerdicts).toEqual([
      { ordinal: 1, verdict: 'AC', timeMs: 7, memoryKb: 2048 },
      { ordinal: 2, verdict: 'AC', timeMs: 9, memoryKb: 2100 },
    ]);
    expect(events[3].data.status).toBe('COMPLETED');

    // Strict Syllabus Rule / FAQ-02 / FAQ-08 redaction across EVERY SSE frame
    for (const ev of events) {
      expect(ev.data.code).toBeUndefined();
      expect(ev.data.findings).toBeUndefined();
      expect(ev.data.evidence).toBeUndefined();
      expect(ev.data.unsureReason).toBeUndefined();
      expect(ev.data.deductions).toBeUndefined();
      expect(ev.data.finalScore).toBeUndefined();
      expect(ev.data.manualScore).toBeUndefined();
      expect(ev.data.scoreAdjustments).toBeUndefined();
      const tvs = (ev.data.testVerdicts ?? []) as Array<Record<string, unknown>>;
      for (const tv of tvs) {
        expect(tv.input).toBeUndefined();
        expect(tv.expectedOutput).toBeUndefined();
      }
    }

    // Zero lingering listeners after terminal close
    expect(eventsService.getActiveListenerCount(subId)).toBe(0);

    // Connecting to an already-COMPLETED submission via /v1 lab route emits snapshot + done immediately
    const replay = await readSseEventsUntilEnd(
      `${baseUrl}/v1/labs/${labId}/submissions/${subId}/events`,
      student1Token,
    );
    expect(replay.events.map((e) => e.event)).toEqual(['snapshot', 'done']);
    expect(replay.events[0].data.overallVerdict).toBe('AC');
    expect(eventsService.getActiveListenerCount(subId)).toBe(0);
  });

  it('enforces 401 (no query-token auth), 403 IDOR/cross-class TA, 404, and cleans up listener on abrupt disconnect', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const ta2Token = await login('ta2', 'ta123');
    const student1Token = await login('student1', 'student123');
    const student2Token = await login('student2', 'student123');

    const labId = await createLab(ta1Token);
    const subId = await submitCode(labId, student1Token, 'int main() { return 0; }');

    // 401 without Authorization header (query-string token MUST NOT authenticate)
    const noAuth = await fetch(
      `${baseUrl}/submissions/${subId}/events?token=${encodeURIComponent(student1Token)}`,
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get('content-type')).toContain('application/problem+json');

    // 403 for Student 2 (IDOR) and TA 2 (other class)
    for (const token of [student2Token, ta2Token]) {
      const denied = await fetch(`${baseUrl}/labs/${labId}/submissions/${subId}/events`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(denied.status).toBe(403);
      expect(denied.headers.get('content-type')).toContain('application/problem+json');
      const body = (await denied.json()) as { type: string };
      expect(body.type).toBe('https://leetkob.edu.vn/errors/forbidden');
    }

    // 404 for unknown submissionId
    const missing = await fetch(`${baseUrl}/submissions/sub_does_not_exist/events`, {
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('application/problem+json');

    // Abrupt disconnect mid-stream MUST clean up emitter listener promptly
    const eventsService = app.get(SubmissionEventsService);
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/submissions/${subId}/events`, {
      headers: { Authorization: `Bearer ${student1Token}` },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    expect(eventsService.getActiveListenerCount(subId)).toBe(1);

    controller.abort();
    await reader.cancel().catch(() => undefined);

    // Wait briefly for Node socket close event to fire cleanup
    for (let i = 0; i < 20; i += 1) {
      if (eventsService.getActiveListenerCount(subId) === 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(eventsService.getActiveListenerCount(subId)).toBe(0);
  });
});
