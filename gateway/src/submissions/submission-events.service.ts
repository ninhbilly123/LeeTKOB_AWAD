import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { Client } from 'pg';
import { PostgresPersistence } from '../persistence/postgres.store';
import type { StudentSubmissionResultView } from './submissions.service';
import { SubmissionStore } from './submissions.store';

export interface StreamSubmissionEventsParams {
  req: Request;
  res: Response;
  submissionId: string;
  fetchSnapshot: () => Promise<StudentSubmissionResultView>;
  heartbeatMs?: number;
}

const DEFAULT_SSE_HEARTBEAT_MS = 15_000;
const PG_RECONNECT_DELAY_MS = 2_000;
const SUBMISSION_UPDATES_CHANNEL = 'submission_updates';

function isTerminalStatus(status: StudentSubmissionResultView['status']): boolean {
  return status === 'COMPLETED' || status === 'JUDGE_ERROR';
}

function formatSseFrame(eventName: 'snapshot' | 'update' | 'done', payload: string): string {
  return `event: ${eventName}\ndata: ${payload}\n\n`;
}

/**
 * Shared realtime verdict pub/sub and SSE stream coordinator (Proposal D4).
 *
 * Uses one dedicated PostgreSQL `LISTEN submission_updates` connection (with automatic reconnect)
 * in PostgreSQL mode, plus in-memory local pub/sub for offline tests and local transitions.
 * Never holds DB transactions open across client streams and always cleans up listeners/timers
 * on client disconnect or server shutdown.
 */
@Injectable()
export class SubmissionEventsService implements OnModuleInit, OnModuleDestroy {
  private readonly emitter = new EventEmitter();
  private readonly activeStreamClosers = new Set<() => void>();
  private readonly watchedSubmissions = new Map<string, number>();
  private unsubscribeLocalStore: (() => void) | null = null;
  private listenClient: Client | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closing = false;

  constructor(
    private readonly store: SubmissionStore,
    @Optional() private readonly postgres?: PostgresPersistence,
  ) {
    this.emitter.setMaxListeners(0);
  }

  async onModuleInit(): Promise<void> {
    this.closing = false;
    this.unsubscribeLocalStore = this.store.subscribeLocalSubmissionUpdates((submissionId) => {
      this.emitUpdate(submissionId);
    });

    const dbUrl = this.postgres?.isEnabled() ? this.postgres.getDatabaseUrl() : undefined;
    if (dbUrl) {
      await this.startPgListener(dbUrl);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.unsubscribeLocalStore) {
      this.unsubscribeLocalStore();
      this.unsubscribeLocalStore = null;
    }
    for (const closeStream of [...this.activeStreamClosers]) {
      closeStream();
    }
    this.activeStreamClosers.clear();
    this.watchedSubmissions.clear();
    this.emitter.removeAllListeners();

    if (this.listenClient) {
      const client = this.listenClient;
      this.listenClient = null;
      try {
        await client.end();
      } catch {
        // Ignore listener shutdown errors
      }
    }
  }

  emitUpdate(submissionId: string): void {
    const trimmed = submissionId.trim();
    if (!trimmed) return;
    this.emitter.emit(`submission:${trimmed}`);
  }

  /** Exposed for automated leak/cleanup verification in contract tests. */
  getActiveListenerCount(submissionId?: string): number {
    if (submissionId) {
      return this.emitter.listenerCount(`submission:${submissionId}`);
    }
    let total = 0;
    for (const eventName of this.emitter.eventNames()) {
      total += this.emitter.listenerCount(eventName);
    }
    return total;
  }

  private async startPgListener(databaseUrl: string, isReconnect = false): Promise<void> {
    if (this.closing) return;
    const client = new Client({ connectionString: databaseUrl });
    client.on('notification', (msg) => {
      if (msg.channel === SUBMISSION_UPDATES_CHANNEL && typeof msg.payload === 'string') {
        this.emitUpdate(msg.payload);
      }
    });
    client.on('error', () => {
      this.scheduleReconnect(databaseUrl);
    });
    client.on('end', () => {
      this.scheduleReconnect(databaseUrl);
    });

    try {
      await client.connect();
      if (this.closing) {
        await client.end().catch(() => undefined);
        return;
      }
      await client.query(`LISTEN ${SUBMISSION_UPDATES_CHANNEL}`);
      this.listenClient = client;
      if (isReconnect) {
        // Re-check all active streams in case a NOTIFY fired during the reconnect window
        for (const submissionId of this.watchedSubmissions.keys()) {
          this.emitUpdate(submissionId);
        }
      }
    } catch {
      try {
        await client.end();
      } catch {
        // Ignore close errors
      }
      this.scheduleReconnect(databaseUrl);
    }
  }

  private scheduleReconnect(databaseUrl: string): void {
    if (this.closing || this.reconnectTimer) {
      return;
    }
    this.listenClient = null;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.startPgListener(databaseUrl, true);
    }, PG_RECONNECT_DELAY_MS);
    this.reconnectTimer.unref?.();
  }

  private trackWatch(submissionId: string): void {
    this.watchedSubmissions.set(submissionId, (this.watchedSubmissions.get(submissionId) ?? 0) + 1);
  }

  private untrackWatch(submissionId: string): void {
    const next = (this.watchedSubmissions.get(submissionId) ?? 0) - 1;
    if (next <= 0) {
      this.watchedSubmissions.delete(submissionId);
    } else {
      this.watchedSubmissions.set(submissionId, next);
    }
  }

  async streamSubmissionEvents(params: StreamSubmissionEventsParams): Promise<void> {
    const {
      req,
      res,
      submissionId,
      fetchSnapshot,
      heartbeatMs = DEFAULT_SSE_HEARTBEAT_MS,
    } = params;
    const eventKey = `submission:${submissionId}`;

    // Attach temporary trigger before initial read so transitions during fetch are never missed.
    let pendingBeforeFlush = false;
    let streamReady = false;
    let closed = false;
    let inFlight = false;
    let queuedRefresh = false;
    let lastSentJson = '';
    let heartbeatTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      this.emitter.off(eventKey, onNotify);
      this.untrackWatch(submissionId);
      this.activeStreamClosers.delete(closeAndEnd);
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      req.off('close', cleanup);
      res.off('close', cleanup);
    };

    const closeAndEnd = () => {
      cleanup();
      if (!res.writableEnded) {
        res.end();
      }
    };

    const pushUpdate = async (): Promise<void> => {
      if (closed || res.writableEnded) return;
      if (inFlight) {
        queuedRefresh = true;
        return;
      }
      inFlight = true;
      try {
        do {
          queuedRefresh = false;
          const latest = await fetchSnapshot();
          if (closed || res.writableEnded) {
            return;
          }
          const latestJson = JSON.stringify(latest);
          if (latestJson !== lastSentJson) {
            lastSentJson = latestJson;
            res.write(formatSseFrame('update', latestJson));
          }
          if (isTerminalStatus(latest.status)) {
            res.write(formatSseFrame('done', latestJson));
            closeAndEnd();
            return;
          }
        } while (queuedRefresh && !closed && !res.writableEnded);
      } catch {
        closeAndEnd();
      } finally {
        inFlight = false;
      }
    };

    const onNotify = () => {
      if (closed) return;
      if (!streamReady) {
        pendingBeforeFlush = true;
        return;
      }
      void pushUpdate();
    };

    this.emitter.on(eventKey, onNotify);
    this.trackWatch(submissionId);

    // Auth / ownership / existence check happens BEFORE flushing SSE headers (401/403/404 as RFC 9457)
    let initialSnapshot: StudentSubmissionResultView;
    try {
      initialSnapshot = await fetchSnapshot();
    } catch (err) {
      cleanup();
      throw err;
    }

    if (this.closing || res.writableEnded || req.destroyed) {
      cleanup();
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const initialJson = JSON.stringify(initialSnapshot);
    lastSentJson = initialJson;
    res.write(formatSseFrame('snapshot', initialJson));

    if (isTerminalStatus(initialSnapshot.status)) {
      res.write(formatSseFrame('done', initialJson));
      closeAndEnd();
      return;
    }

    streamReady = true;
    this.activeStreamClosers.add(closeAndEnd);
    req.on('close', cleanup);
    res.on('close', cleanup);

    if (heartbeatMs > 0) {
      heartbeatTimer = setInterval(() => {
        if (!closed && !res.writableEnded) {
          res.write(': keep-alive\n\n');
        }
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }

    if (pendingBeforeFlush) {
      pendingBeforeFlush = false;
      void pushUpdate();
    }
  }
}
