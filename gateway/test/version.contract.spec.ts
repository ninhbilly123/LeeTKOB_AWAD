import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './support/test-app';

describe('Version & Health Commit Contract (PA#5 Task D1)', () => {
  let app: INestApplication;
  const originalCommitSha = process.env.APP_COMMIT_SHA;
  const originalBuildTime = process.env.APP_BUILD_TIME;

  beforeEach(async () => {
    delete process.env.APP_COMMIT_SHA;
    delete process.env.APP_BUILD_TIME;
    app = await createTestApp();
  });

  afterEach(async () => {
    if (originalCommitSha === undefined) {
      delete process.env.APP_COMMIT_SHA;
    } else {
      process.env.APP_COMMIT_SHA = originalCommitSha;
    }
    if (originalBuildTime === undefined) {
      delete process.env.APP_BUILD_TIME;
    } else {
      process.env.APP_BUILD_TIME = originalBuildTime;
    }
    await app.close();
  });

  it('GET /version and GET /v1/version return public release metadata without authentication', async () => {
    process.env.APP_COMMIT_SHA = 'pa5c0mm1t123';
    process.env.APP_BUILD_TIME = '2026-12-15T05:00:00Z';

    for (const path of ['/version', '/v1/version']) {
      const res = await request(app.getHttpServer())
        .get(path)
        .set('X-Request-Id', 'req-d1-version-check')
        .expect(200);

      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.headers['x-request-id']).toBe('req-d1-version-check');
      expect(res.body).toEqual({
        commit: 'pa5c0mm1t123',
        buildTime: '2026-12-15T05:00:00Z',
        service: 'leetkob-gateway',
      });
      // Never leak secrets or env internals on public version endpoint
      expect(JSON.stringify(res.body)).not.toContain('JWT_SECRET');
      expect(JSON.stringify(res.body)).not.toContain('DATABASE_URL');
    }
  });

  it('GET /health and GET /v1/health include commit matching GET /version', async () => {
    process.env.APP_COMMIT_SHA = '9f8e7d6c5b4a';

    const versionRes = await request(app.getHttpServer()).get('/version').expect(200);
    for (const healthPath of ['/health', '/v1/health']) {
      const healthRes = await request(app.getHttpServer()).get(healthPath).expect(200);
      expect(healthRes.body).toEqual({
        status: 'ok',
        persistence: 'memory',
        commit: '9f8e7d6c5b4a',
      });
      expect(healthRes.body.commit).toBe(versionRes.body.commit);
    }
  });

  it('falls back cleanly to commit="dev" and buildTime=null when env vars are blank', async () => {
    process.env.APP_COMMIT_SHA = '   ';
    process.env.APP_BUILD_TIME = '';

    const res = await request(app.getHttpServer()).get('/version').expect(200);
    expect(res.body).toEqual({
      commit: 'dev',
      buildTime: null,
      service: 'leetkob-gateway',
    });
  });
});
