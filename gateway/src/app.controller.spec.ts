import { HttpException, HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PostgresPersistence } from './persistence/postgres.store';

describe('AppController', () => {
  let controller: AppController;
  const originalCommitSha = process.env.APP_COMMIT_SHA;
  const originalBuildTime = process.env.APP_BUILD_TIME;

  beforeEach(async () => {
    delete process.env.APP_COMMIT_SHA;
    delete process.env.APP_BUILD_TIME;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    controller = module.get<AppController>(AppController);
  });

  afterEach(() => {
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
  });

  it('returns ok with default dev commit when running in memory mode', async () => {
    await expect(controller.getHealth()).resolves.toEqual({
      status: 'ok',
      persistence: 'memory',
      commit: 'dev',
    });
  });

  it('returns ok with postgres persistence and configured APP_COMMIT_SHA when SELECT 1 succeeds', async () => {
    process.env.APP_COMMIT_SHA = '4b37c06a1234';
    const mockPg = {
      isEnabled: () => true,
      checkHealth: jest.fn().mockResolvedValue(true),
    } as unknown as PostgresPersistence;
    const service = new AppService(mockPg);
    await expect(service.getHealth()).resolves.toEqual({
      status: 'ok',
      persistence: 'postgres',
      commit: '4b37c06a1234',
    });
  });

  it('returns default version metadata when APP_COMMIT_SHA and APP_BUILD_TIME are unset', () => {
    expect(controller.getVersion()).toEqual({
      commit: 'dev',
      buildTime: null,
      service: 'leetkob-gateway',
    });
  });

  it('returns trimmed commit and buildTime when APP_COMMIT_SHA and APP_BUILD_TIME are configured', () => {
    process.env.APP_COMMIT_SHA = '  a1b2c3d4e5f6  ';
    process.env.APP_BUILD_TIME = '  2026-12-15T12:00:00Z  ';

    expect(controller.getVersion()).toEqual({
      commit: 'a1b2c3d4e5f6',
      buildTime: '2026-12-15T12:00:00Z',
      service: 'leetkob-gateway',
    });
  });

  it('throws 503 Service Unavailable when PostgreSQL connectivity check fails', async () => {
    const mockPg = {
      isEnabled: () => true,
      checkHealth: jest.fn().mockResolvedValue(false),
    } as unknown as PostgresPersistence;
    const service = new AppService(mockPg);
    try {
      await service.getHealth();
      fail('Expected 503 HttpException');
    } catch (err) {
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    }
  });
});
