import { createHmac, randomBytes } from 'node:crypto';
import type { ConstraintFindingRecord, ReviewStatus } from './submissions.types';

export interface PassSamplingCandidate {
  id: string;
  isSampledPass: boolean;
  taDecision: ConstraintFindingRecord['taDecision'];
  reviewStatus: ReviewStatus;
}

export interface PassSamplingUpdate {
  id: string;
  isSampledPass: boolean;
  reviewStatus: ReviewStatus;
}

export function generateLabSampleSeed(): string {
  return randomBytes(16).toString('hex');
}

export function computePassSampleRank(sampleSeed: string, findingId: string): string {
  return createHmac('sha256', sampleSeed).update(findingId).digest('hex');
}

/**
 * Computes deterministic 10% (rounded up) pass sampling updates using HMAC-SHA256(sampleSeed, findingId).
 * Already-reviewed findings keep their current sampled flag; unreviewed findings are ranked uniformly so
 * sequential submissions never bias earlier submissions (FAQ-10, PA#4 Criterion 4).
 */
export function computeSeededPassSampleUpdates(
  passFindings: PassSamplingCandidate[],
  sampleSeed: string,
): PassSamplingUpdate[] {
  if (passFindings.length === 0) {
    return [];
  }

  const requiredTotal = Math.ceil(0.1 * passFindings.length);
  const preservedSampled = passFindings.filter(
    (f) => f.taDecision !== null && f.isSampledPass,
  ).length;
  const targetUnreviewedSamples = Math.max(0, requiredTotal - preservedSampled);

  const unreviewed = passFindings
    .filter((f) => f.taDecision === null)
    .map((f) => ({
      finding: f,
      rank: computePassSampleRank(sampleSeed, f.id),
    }))
    .sort((a, b) =>
      a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.finding.id.localeCompare(b.finding.id),
    );

  const selectedIds = new Set(
    unreviewed.slice(0, targetUnreviewedSamples).map((item) => item.finding.id),
  );

  const updates: PassSamplingUpdate[] = [];
  for (const { finding } of unreviewed) {
    const shouldSample = selectedIds.has(finding.id);
    let nextStatus = finding.reviewStatus;
    if (shouldSample && finding.reviewStatus === 'NOT_QUEUED') {
      nextStatus = 'PENDING_REVIEW';
    } else if (!shouldSample && finding.reviewStatus === 'PENDING_REVIEW') {
      nextStatus = 'NOT_QUEUED';
    }

    if (shouldSample !== finding.isSampledPass || nextStatus !== finding.reviewStatus) {
      updates.push({
        id: finding.id,
        isSampledPass: shouldSample,
        reviewStatus: nextStatus,
      });
    }
  }

  return updates;
}
