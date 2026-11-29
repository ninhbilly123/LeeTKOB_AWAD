import { buildSubmissionJob } from '../src/persistence/postgres.store';
import type { Lab, Submission } from '../src/submissions/submissions.types';

describe('FAQ-05 Wall Time Limit Derivation', () => {
  it('sets wallTimeSec = 3 * cpuTimeSec for all allowed cpuTimeLimitSec values (1..5)', () => {
    const baseSubmission: Submission = {
      id: 'sub_faq05_1',
      labId: 'lab_faq05_1',
      studentId: 'std_1',
      code: 'int main() { return 0; }',
      status: 'QUEUED',
      submittedAt: '2026-11-29T00:00:00.000Z',
      idempotencyKey: '00000000-0000-4000-8000-000000000001',
    };

    for (const cpuTimeLimitSec of [1, 2, 3, 4, 5]) {
      const lab: Lab = {
        id: 'lab_faq05_1',
        classId: 'class_cs101',
        title: `Lab CPU ${cpuTimeLimitSec}s`,
        deadline: '2099-12-31T23:59:59.000Z',
        cpuTimeLimitSec,
        memoryLimitMb: 256,
        maxPayloadSize: 65536,
        isActive: true,
        testCases: [{ id: 'tc1', input: '', expectedOutput: '', isHidden: false }],
        constraints: [],
      };
      const job = buildSubmissionJob(baseSubmission, lab, '2026-11-29T00:00:00.000Z');
      expect(job.limits.cpuTimeSec).toBe(cpuTimeLimitSec);
      expect(job.limits.wallTimeSec).toBe(cpuTimeLimitSec * 3);
    }
  });
});
