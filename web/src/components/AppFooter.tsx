import { formatBuildCommit, formatBuildTime } from '../utils/build-info';
import styles from './AppFooter.module.css';

export interface AppFooterProps {
  commitSha?: string;
  buildTime?: string | null;
}

export function AppFooter({ commitSha, buildTime }: AppFooterProps) {
  const resolvedCommit = formatBuildCommit(
    commitSha !== undefined ? commitSha : import.meta.env.VITE_APP_COMMIT_SHA,
  );
  const resolvedBuildTime = formatBuildTime(
    buildTime !== undefined ? buildTime : import.meta.env.VITE_APP_BUILD_TIME,
  );

  return (
    <footer className={styles.footer} aria-label="Thông tin phiên bản">
      <div className={styles.inner}>
        <span className={styles.brandNote}>LeeTKOB · CSC13114</span>
        <div className={styles.metaGroup}>
          <span
            className={`${styles.buildChip} mono`}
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
            <span className={`${styles.buildTime} mono`} data-testid="build-time">
              {resolvedBuildTime}
            </span>
          )}
        </div>
      </div>
    </footer>
  );
}
