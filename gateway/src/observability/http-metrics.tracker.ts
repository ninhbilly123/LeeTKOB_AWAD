import {
  computeAverage,
  computePercentile,
  type HttpMetrics,
  type HttpWindowMetrics,
} from './observability.types';

interface HttpMetricSample {
  tsMs: number;
  statusCode: number;
  durationMs: number;
}

const MAX_WINDOW_MS = 15 * 60 * 1000;
const MAX_RECENT_SAMPLES = 50_000;
const MAX_TOTAL_LATENCY_RESERVOIR = 5_000;

/**
 * Memory-bounded sliding-window HTTP request & error-rate tracker (PA#5 Task D4).
 * Records every Gateway HTTP response (1m / 5m / 15m sliding windows + cumulative total).
 */
export class HttpMetricsTracker {
  private samples: HttpMetricSample[] = [];
  private startedAtMs: number = Date.now();
  private totalCount = 0;
  private total4xx = 0;
  private total5xx = 0;
  private totalLatencySumMs = 0;
  private recentLatencies: number[] = [];

  record(statusCode: number, durationMs: number, nowMs: number = Date.now()): void {
    const safeDuration = Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0;
    const safeStatus = Number.isFinite(statusCode) ? Math.floor(statusCode) : 500;

    this.totalCount += 1;
    if (safeStatus >= 400 && safeStatus < 500) {
      this.total4xx += 1;
    } else if (safeStatus >= 500) {
      this.total5xx += 1;
    }
    this.totalLatencySumMs += safeDuration;

    this.recentLatencies.push(safeDuration);
    if (this.recentLatencies.length > MAX_TOTAL_LATENCY_RESERVOIR) {
      this.recentLatencies.splice(0, this.recentLatencies.length - MAX_TOTAL_LATENCY_RESERVOIR);
    }

    this.samples.push({ tsMs: nowMs, statusCode: safeStatus, durationMs: safeDuration });
    if (this.samples.length > MAX_RECENT_SAMPLES) {
      this.prune(nowMs);
      if (this.samples.length > MAX_RECENT_SAMPLES) {
        this.samples.splice(0, this.samples.length - MAX_RECENT_SAMPLES);
      }
    }
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - MAX_WINDOW_MS;
    let firstValidIdx = 0;
    while (firstValidIdx < this.samples.length && this.samples[firstValidIdx].tsMs < cutoff) {
      firstValidIdx += 1;
    }
    if (firstValidIdx > 0) {
      this.samples.splice(0, firstValidIdx);
    }
  }

  private computeWindow(windowSec: number, nowMs: number): HttpWindowMetrics {
    const cutoff = nowMs - windowSec * 1000;
    let count = 0;
    let status4xx = 0;
    let status5xx = 0;
    const latencies: number[] = [];

    for (let i = this.samples.length - 1; i >= 0; i -= 1) {
      const s = this.samples[i];
      if (s.tsMs < cutoff) {
        break;
      }
      count += 1;
      if (s.statusCode >= 400 && s.statusCode < 500) {
        status4xx += 1;
      } else if (s.statusCode >= 500) {
        status5xx += 1;
      }
      latencies.push(s.durationMs);
    }

    latencies.sort((a, b) => a - b);
    const windowMinutes = windowSec / 60;
    return {
      windowSec,
      requestCount: count,
      reqPerMin: Number((count / windowMinutes).toFixed(2)),
      status4xx,
      status5xx,
      error4xxRatePct: count > 0 ? Number(((status4xx / count) * 100).toFixed(2)) : 0,
      error5xxRatePct: count > 0 ? Number(((status5xx / count) * 100).toFixed(2)) : 0,
      latencyAvgMs: computeAverage(latencies),
      latencyP50Ms: computePercentile(latencies, 0.5),
      latencyP95Ms: computePercentile(latencies, 0.95),
    };
  }

  snapshot(nowMs: number = Date.now()): HttpMetrics {
    this.prune(nowMs);
    const sortedRecent = [...this.recentLatencies].sort((a, b) => a - b);
    const elapsedMin = Math.max(1 / 60, (nowMs - this.startedAtMs) / 60_000);
    const total: HttpWindowMetrics = {
      windowSec: null,
      requestCount: this.totalCount,
      reqPerMin: Number((this.totalCount / elapsedMin).toFixed(2)),
      status4xx: this.total4xx,
      status5xx: this.total5xx,
      error4xxRatePct:
        this.totalCount > 0 ? Number(((this.total4xx / this.totalCount) * 100).toFixed(2)) : 0,
      error5xxRatePct:
        this.totalCount > 0 ? Number(((this.total5xx / this.totalCount) * 100).toFixed(2)) : 0,
      latencyAvgMs:
        this.totalCount > 0 ? Math.round(this.totalLatencySumMs / this.totalCount) : null,
      latencyP50Ms: computePercentile(sortedRecent, 0.5),
      latencyP95Ms: computePercentile(sortedRecent, 0.95),
    };

    return {
      window1m: this.computeWindow(60, nowMs),
      window5m: this.computeWindow(300, nowMs),
      window15m: this.computeWindow(900, nowMs),
      total,
    };
  }

  reset(nowMs: number = Date.now()): void {
    this.samples = [];
    this.startedAtMs = nowMs;
    this.totalCount = 0;
    this.total4xx = 0;
    this.total5xx = 0;
    this.totalLatencySumMs = 0;
    this.recentLatencies = [];
  }
}

const globalHttpMetricsTracker = new HttpMetricsTracker();

export function recordHttpRequestMetric(
  statusCode: number,
  durationMs: number,
  nowMs?: number,
): void {
  globalHttpMetricsTracker.record(statusCode, durationMs, nowMs);
}

export function getHttpMetricsSnapshot(nowMs?: number): HttpMetrics {
  return globalHttpMetricsTracker.snapshot(nowMs);
}

export function resetHttpMetrics(nowMs?: number): void {
  globalHttpMetricsTracker.reset(nowMs);
}
