import { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { createTestApp } from './support/test-app';

describe('Auth Registration, Refresh Token Rotation & Logout Revocation (A1 Contract)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('POST /auth/register creates a STUDENT account (ignoring client-supplied role) and allows joining a class', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .set('Content-Type', 'application/json')
      .send({
        displayName: 'Nguyễn Minh Quân',
        email: 'Quan.Nguyen@leetkob.edu.vn',
        password: 'StrongPassword2026!',
        role: 'ADMIN',
      })
      .expect(201);

    expect(typeof res.body.accessToken).toBe('string');
    expect(typeof res.body.refreshToken).toBe('string');
    expect(res.body.accessToken).not.toBe(res.body.refreshToken);
    expect(res.body.expiresIn).toBe(3600);
    expect(res.body.user).toMatchObject({
      email: 'quan.nguyen@leetkob.edu.vn',
      displayName: 'Nguyễn Minh Quân',
      role: 'STUDENT',
      classIds: [],
    });
    expect(res.body.user.id).toMatch(/^std_/);
    expect(res.body.user).not.toHaveProperty('passwordHash');

    // Access token authenticates GET /auth/me
    const meRes = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .expect(200);
    expect(meRes.body.id).toBe(res.body.user.id);
    expect(meRes.body.role).toBe('STUDENT');

    // Newly registered student can join class by invite code and login again with email + password
    const joinRes = await request(app.getHttpServer())
      .post('/classes/join')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .set('Content-Type', 'application/json')
      .send({ inviteCode: 'LK-24CLC1' })
      .expect(200);
    expect(joinRes.body.id).toBe('class_cs101');

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ email: 'quan.nguyen@leetkob.edu.vn', password: 'StrongPassword2026!' })
      .expect(200);
    expect(loginRes.body.user.id).toBe(res.body.user.id);
    expect(loginRes.body.user.classIds).toContain('class_cs101');
    expect(typeof loginRes.body.refreshToken).toBe('string');
  });

  it('POST /auth/register validates multi-field input and returns 409 on duplicate email or username', async () => {
    const badRes = await request(app.getHttpServer())
      .post('/auth/register')
      .set('Content-Type', 'application/json')
      .send({
        displayName: '   ',
        email: 'not-an-email',
        password: '123',
        username: 'bad space!',
      })
      .expect(400);

    expect(badRes.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(badRes.body.status).toBe(400);
    const fields = (badRes.body.errors as Array<{ field: string }>).map((e) => e.field);
    expect(fields).toEqual(
      expect.arrayContaining(['displayName', 'email', 'password', 'username']),
    );

    // Duplicate seeded email -> 409 account-already-exists
    const dupEmailRes = await request(app.getHttpServer())
      .post('/auth/register')
      .set('Content-Type', 'application/json')
      .send({
        displayName: 'Duplicate Student',
        email: 'STUDENT1@leetkob.edu.vn',
        password: 'ValidPassword123',
      })
      .expect(409);
    expect(dupEmailRes.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(dupEmailRes.body.type).toBe('https://leetkob.edu.vn/errors/account-already-exists');

    // Duplicate seeded username -> 409 account-already-exists
    const dupUsernameRes = await request(app.getHttpServer())
      .post('/auth/register')
      .set('Content-Type', 'application/json')
      .send({
        displayName: 'Duplicate Username',
        email: 'unique.student@leetkob.edu.vn',
        username: 'student1',
        password: 'ValidPassword123',
      })
      .expect(409);
    expect(dupUsernameRes.body.type).toBe('https://leetkob.edu.vn/errors/account-already-exists');
  });

  it('enforces token type separation: refresh token rejected on /auth/me, access token rejected on /auth/refresh', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username: 'student1', password: 'student123' })
      .expect(200);

    const { accessToken, refreshToken } = loginRes.body as {
      accessToken: string;
      refreshToken: string;
    };

    // Refresh token must NEVER authenticate protected routes
    const meWithRefresh = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${refreshToken}`)
      .expect(401);
    expect(meWithRefresh.headers['content-type']).toMatch(/application\/problem\+json/);

    // Access token must NEVER work as a refresh token
    const refreshWithAccess = await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Content-Type', 'application/json')
      .send({ refreshToken: accessToken })
      .expect(401);
    expect(refreshWithAccess.headers['content-type']).toMatch(/application\/problem\+json/);
  });

  it('POST /auth/refresh rotates refresh tokens and revokes active family upon replay reuse', async () => {
    const regRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .set('Content-Type', 'application/json')
      .send({
        displayName: 'Trần Gia Bảo',
        email: 'bao.tran@leetkob.edu.vn',
        password: 'RotatePassword2026',
      })
      .expect(201);

    const rt1 = regRes.body.refreshToken as string;
    const at1 = regRes.body.accessToken as string;

    // Enroll student into class so refreshed access token picks up updated classIds
    await request(app.getHttpServer())
      .post('/classes/join')
      .set('Authorization', `Bearer ${at1}`)
      .set('Content-Type', 'application/json')
      .send({ inviteCode: 'LK-24CLC1' })
      .expect(200);

    // Rotate rt1 -> rt2 via /v1/auth/refresh
    const refreshRes = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .set('Content-Type', 'application/json')
      .send({ refreshToken: rt1 })
      .expect(200);

    const rt2 = refreshRes.body.refreshToken as string;
    const at2 = refreshRes.body.accessToken as string;
    expect(rt2).not.toBe(rt1);
    expect(refreshRes.body.user.classIds).toContain('class_cs101');

    // Fresh access token works on protected endpoint
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${at2}`)
      .expect(200);

    // Replay attack: reusing rotated rt1 MUST fail with 401 AND revoke rt2!
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Content-Type', 'application/json')
      .send({ refreshToken: rt1 })
      .expect(401);

    // Because rt1 was replayed, active token rt2 is also revoked
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Content-Type', 'application/json')
      .send({ refreshToken: rt2 })
      .expect(401);
  });

  it('POST /auth/logout revokes the refresh token idempotently and rejects subsequent refresh', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ email: 'student1@leetkob.edu.vn', password: 'student123' })
      .expect(200);

    const refreshToken = loginRes.body.refreshToken as string;

    const logoutRes1 = await request(app.getHttpServer())
      .post('/v1/auth/logout')
      .set('Content-Type', 'application/json')
      .send({ refreshToken })
      .expect(200);
    expect(logoutRes1.body).toEqual({ revoked: true });

    // Idempotent second logout also succeeds
    const logoutRes2 = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Content-Type', 'application/json')
      .send({ refreshToken })
      .expect(200);
    expect(logoutRes2.body).toEqual({ revoked: true });

    // Refreshing with revoked token fails with 401
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Content-Type', 'application/json')
      .send({ refreshToken })
      .expect(401);
  });

  it('Migration 0003_add_refresh_tokens up/down SQL enforces lock_timeout, token_hash uniqueness, and partial active index', () => {
    const migrationsDir = path.resolve(__dirname, '../migrations');
    const upSql = readFileSync(path.join(migrationsDir, '0003_add_refresh_tokens.up.sql'), 'utf8');
    const downSql = readFileSync(
      path.join(migrationsDir, '0003_add_refresh_tokens.down.sql'),
      'utf8',
    );

    expect(upSql).toMatch(/SET\s+lock_timeout\s*=\s*'2s'/i);
    expect(upSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+refresh_tokens/i);
    expect(upSql).toMatch(/token_hash\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i);
    expect(upSql).toMatch(/REFERENCES\s+users\(id\)\s+ON\s+DELETE\s+CASCADE/i);
    expect(upSql).toMatch(/idx_refresh_tokens_user_active/i);
    expect(downSql).toMatch(/DROP\s+TABLE\s+IF\s+EXISTS\s+refresh_tokens/i);
  });
});
