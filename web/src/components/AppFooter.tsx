import { cn } from '../lib/cn';
import { formatBuildCommit, formatBuildTime } from '../utils/build-info';

export interface AppFooterProps {
  commitSha?: string;
  buildTime?: string | null;
  compact?: boolean;
}

export function AppFooter({ commitSha, buildTime, compact = false }: AppFooterProps) {
  const resolvedCommit = formatBuildCommit(
    commitSha !== undefined ? commitSha : import.meta.env.VITE_APP_COMMIT_SHA,
  );
  const resolvedBuildTime = formatBuildTime(
    buildTime !== undefined ? buildTime : import.meta.env.VITE_APP_BUILD_TIME,
  );

  return (
    <footer
      aria-label="Thông tin phiên bản"
      className={cn(
        'border-t border-line-subtle text-xs text-ink-muted',
        compact ? 'mt-6 bg-transparent pt-4' : 'mt-auto bg-surface',
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2',
          compact ? 'px-0 py-0' : 'mx-auto max-w-[1600px] px-4 py-3 lg:px-6',
        )}
      >
        <span className="font-medium">LeeTKOB · CSC13114</span>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="mono rounded-full border border-line-subtle bg-subtle px-2.5 py-0.5 text-[11px] font-semibold text-ink-secondary"
            data-testid="build-commit"
            title={
              resolvedBuildTime
                ? `Commit ${resolvedCommit} · Built at ${resolvedBuildTime}`
                : `Commit ${resolvedCommit}`
            }
          >
            Build: {resolvedCommit}
          </span>
          {resolvedBuildTime && (
            <span className="mono text-[11px] text-ink-muted" data-testid="build-time">
              {resolvedBuildTime}
            </span>
          )}
        </div>
      </div>
    </footer>
  );
}
