import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomUUID } from 'node:crypto';
import { JWT_VERIFICATION_SECRET } from '../common/auth.constants';
import { problemException } from '../common/http-problems';
import { encodeKeysetCursor, parseKeysetPagination } from '../common/pagination';
import { AuthStore } from './auth.store';
import {
  RefreshTokenRecord,
  StoredUser,
  UserProfile,
  UserRole,
} from '../submissions/submissions.types';
import { hashPassword, verifyPassword } from './password.util';

export const ACCESS_TOKEN_TTL_SEC = 3600; // 1 hour
export const REFRESH_TOKEN_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: UserProfile;
}

export interface RegisterStudentInput {
  displayName: string;
  email: string;
  password: string;
  username?: string;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function deriveBaseUsernameFromEmail(email: string): string {
  const localPart = email.split('@')[0] ?? '';
  const cleaned = localPart
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '')
    .slice(0, 32);
  return cleaned.length >= 3 ? cleaned : `student_${randomUUID().slice(0, 6)}`;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly authStore: AuthStore,
    @Inject(JWT_VERIFICATION_SECRET) private readonly secret: string,
  ) {}

  private signAccessToken(user: StoredUser, classIds: string[]): string {
    return this.jwtService.sign(
      { sub: user.id, role: user.role, classIds, typ: 'access' },
      { secret: this.secret, algorithm: 'HS256', expiresIn: ACCESS_TOKEN_TTL_SEC },
    );
  }

  private buildRefreshToken(
    userId: string,
    nowMs: number = Date.now(),
  ): { token: string; record: RefreshTokenRecord } {
    const id = `rt_${randomUUID()}`;
    const token = this.jwtService.sign(
      { sub: userId, jti: id, typ: 'refresh' },
      { secret: this.secret, algorithm: 'HS256', expiresIn: REFRESH_TOKEN_TTL_SEC },
    );
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + REFRESH_TOKEN_TTL_SEC * 1000).toISOString();
    return {
      token,
      record: {
        id,
        userId,
        tokenHash: sha256Hex(token),
        expiresAt,
        revokedAt: null,
        replacedBy: null,
        createdAt,
      },
    };
  }

  async login(identifier: string, password: string): Promise<LoginResponse> {
    const user = await this.authStore.findUserByIdentifierAsync(identifier);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw problemException(HttpStatus.UNAUTHORIZED, 'Invalid username or password.');
    }

    const classIds =
      user.role === 'STUDENT'
        ? await this.authStore.activeClassesAsync(user.id)
        : [...user.classIds];

    const accessToken = this.signAccessToken(user, classIds);
    const refresh = this.buildRefreshToken(user.id);
    await this.authStore.saveRefreshTokenAsync(refresh.record);

    return {
      accessToken,
      refreshToken: refresh.token,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        classIds,
      },
    };
  }

  async register(input: RegisterStudentInput): Promise<LoginResponse> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const existingByEmail = await this.authStore.findUserByIdentifierAsync(normalizedEmail);
    if (existingByEmail && existingByEmail.email.toLowerCase() === normalizedEmail) {
      throw problemException(
        HttpStatus.CONFLICT,
        'An account with this email already exists.',
        'account-already-exists',
      );
    }

    let resolvedUsername: string;
    if (input.username && input.username.trim().length > 0) {
      resolvedUsername = input.username.trim();
    } else {
      const base = deriveBaseUsernameFromEmail(normalizedEmail);
      const existingByUsername = await this.authStore.findUserByUsernameAsync(base);
      resolvedUsername = existingByUsername ? `${base}_${randomUUID().slice(0, 6)}` : base;
    }

    const created = await this.authStore.createStudentUserAsync({
      id: `std_${randomUUID()}`,
      username: resolvedUsername,
      email: normalizedEmail,
      displayName: input.displayName.trim(),
      passwordHash: hashPassword(input.password),
    });

    const accessToken = this.signAccessToken(created, []);
    const refresh = this.buildRefreshToken(created.id);
    await this.authStore.saveRefreshTokenAsync(refresh.record);

    return {
      accessToken,
      refreshToken: refresh.token,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: {
        id: created.id,
        username: created.username,
        email: created.email,
        displayName: created.displayName,
        role: created.role,
        classIds: [],
      },
    };
  }

  async refresh(refreshToken: string): Promise<LoginResponse> {
    let userId: string;
    try {
      const claims = this.jwtService.verify<Record<string, unknown>>(refreshToken, {
        secret: this.secret,
        algorithms: ['HS256'],
      });
      if (
        claims.typ !== 'refresh' ||
        typeof claims.sub !== 'string' ||
        !claims.sub.trim() ||
        typeof claims.exp !== 'number'
      ) {
        throw new Error('Invalid refresh token claims');
      }
      userId = claims.sub;
    } catch {
      throw problemException(
        HttpStatus.UNAUTHORIZED,
        'Refresh token is missing, invalid, or has expired.',
      );
    }

    const oldHash = sha256Hex(refreshToken);
    const next = this.buildRefreshToken(userId);
    const rotation = await this.authStore.rotateRefreshTokenAsync(oldHash, next.record);
    if (rotation.status !== 'ROTATED') {
      throw problemException(
        HttpStatus.UNAUTHORIZED,
        'Refresh token is invalid, expired, or has been revoked.',
      );
    }

    const user = await this.authStore.findUserByIdAsync(rotation.userId);
    if (!user) {
      throw problemException(
        HttpStatus.UNAUTHORIZED,
        'Authentication token is missing, invalid, or has expired.',
      );
    }

    const classIds =
      user.role === 'STUDENT'
        ? await this.authStore.activeClassesAsync(user.id)
        : [...user.classIds];
    const accessToken = this.signAccessToken(user, classIds);

    return {
      accessToken,
      refreshToken: next.token,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        classIds,
      },
    };
  }

  async logout(refreshToken: string): Promise<{ revoked: true }> {
    const hash = sha256Hex(refreshToken);
    await this.authStore.revokeRefreshTokenByHashAsync(hash);
    return { revoked: true };
  }

  async getCurrentUser(userId: string): Promise<UserProfile> {
    const user = await this.authStore.findUserByIdAsync(userId);
    if (!user) {
      throw problemException(
        HttpStatus.UNAUTHORIZED,
        'Authentication token is missing, invalid, or has expired.',
      );
    }
    const classIds =
      user.role === 'STUDENT'
        ? await this.authStore.activeClassesAsync(user.id)
        : [...user.classIds];

    return {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      classIds,
    };
  }

  async listUsers(
    rawRole?: string,
    rawCursor?: string,
    rawLimit?: string,
  ): Promise<{ items: UserProfile[]; nextCursor: string | null }> {
    let role: UserRole | null = null;
    if (rawRole !== undefined && rawRole.trim() !== '') {
      const normalized = rawRole.trim().toUpperCase();
      if (
        normalized !== 'STUDENT' &&
        normalized !== 'TA' &&
        normalized !== 'ADMIN' &&
        normalized !== 'OBSERVER'
      ) {
        throw problemException(
          HttpStatus.BAD_REQUEST,
          "Query parameter 'role' must be one of 'STUDENT', 'TA', 'ADMIN', or 'OBSERVER'.",
        );
      }
      role = normalized;
    }

    const scope = `users:${role ?? 'all'}`;
    const { cursor, limit } = parseKeysetPagination(rawCursor, rawLimit, scope, {
      defaultLimit: 50,
    });
    const rows = await this.authStore.listUsersPageAsync(role, cursor, limit);
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1];

    return {
      items: pageRows.map((u) => ({
        id: u.id,
        username: u.username,
        email: u.email,
        displayName: u.displayName,
        role: u.role,
        classIds: u.classIds,
      })),
      nextCursor:
        hasMore && last ? encodeKeysetCursor({ s: scope, t: last.createdAt, id: last.id }) : null,
    };
  }
}
