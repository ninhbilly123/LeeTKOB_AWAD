import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { problemException } from './common/http-problems';
import { PostgresPersistence } from './persistence/postgres.store';

export interface HealthResponse {
  status: 'ok';
  persistence: 'postgres' | 'memory';
  commit: string;
}

export interface VersionResponse {
  commit: string;
  buildTime: string | null;
  service: 'leetkob-gateway';
}

export function resolveAppCommitSha(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.APP_COMMIT_SHA?.trim();
  return raw && raw.length > 0 ? raw : 'dev';
}

export function resolveAppBuildTime(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.APP_BUILD_TIME?.trim();
  return raw && raw.length > 0 ? raw : null;
}

@Injectable()
export class AppService {
  constructor(@Optional() private readonly postgres?: PostgresPersistence) {}

  getVersion(): VersionResponse {
    return {
      commit: resolveAppCommitSha(),
      buildTime: resolveAppBuildTime(),
      service: 'leetkob-gateway',
    };
  }

  async getHealth(): Promise<HealthResponse> {
    const commit = resolveAppCommitSha();
    if (this.postgres?.isEnabled()) {
      const ok = await this.postgres.checkHealth();
      if (!ok) {
        throw problemException(
          HttpStatus.SERVICE_UNAVAILABLE,
          'Database connectivity check failed.',
          'service-unavailable',
        );
      }
      return { status: 'ok', persistence: 'postgres', commit };
    }
    return { status: 'ok', persistence: 'memory', commit };
  }
}
