const FULL_HEX_SHA_RE = /^[0-9a-f]{13,40}$/i;

export function formatBuildCommit(rawCommit?: string): string {
  const trimmed = rawCommit?.trim();
  if (!trimmed) {
    return 'dev';
  }
  if (FULL_HEX_SHA_RE.test(trimmed)) {
    return trimmed.slice(0, 12);
  }
  return trimmed;
}

export function formatBuildTime(rawBuildTime?: string | null): string | null {
  const trimmed = rawBuildTime?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}
