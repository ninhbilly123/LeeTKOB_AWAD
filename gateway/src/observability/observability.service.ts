import { Injectable } from '@nestjs/common';
import { ClassesStore } from '../classes/classes.store';
import { SubmissionStore } from '../submissions/submissions.store';
import type {
  ObservabilityLogEntry,
  ObservabilityLogQuery,
  SubmissionTraceView,
} from './log-redactor';
import { type AdminObservabilitySnapshot, formatPrometheusMetrics } from './observability.types';

@Injectable()
export class ObservabilityService {
  constructor(
    private readonly submissionStore: SubmissionStore,
    private readonly classesStore: ClassesStore,
  ) {}

  async getSnapshot(): Promise<AdminObservabilitySnapshot> {
    return this.submissionStore.getObservabilitySnapshotAsync(this.classesStore);
  }

  async getPrometheusText(): Promise<string> {
    const snapshot = await this.getSnapshot();
    return formatPrometheusMetrics(snapshot);
  }

  async getSubmissionLogs(query: ObservabilityLogQuery): Promise<ObservabilityLogEntry[]> {
    return this.submissionStore.getSubmissionLogsAsync(query);
  }

  async getSubmissionTrace(submissionId: string): Promise<SubmissionTraceView> {
    return this.submissionStore.getSubmissionTraceAsync(submissionId);
  }
}
