import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { DEMO_ENROLLMENTS, DEMO_OBSERVER_USER, DEMO_USERS } from './password.util';
import { problemException } from '../common/http-problems';
import { compareDescTimestampId, isAfterDescKeyset, KeysetCursor } from '../common/pagination';
import { PostgresPersistence } from '../persistence/postgres.store';
import {
  ClassMembership,
  CreateStudentUserInput,
  RefreshRotationResult,
  RefreshTokenRecord,
  StoredUser,
  UserProfile,
  UserRole,
} from '../submissions/submissions.types';

interface InMemoryUserEntry {
  user: StoredUser;
  createdAt: string;
}

/** Dual-mode user store: PostgreSQL when enabled, in-memory for offline tests. */
@Injectable()
export class AuthStore {
  private readonly users = new Map<string, InMemoryUserEntry>();
  private readonly refreshTokens = new Map<string, RefreshTokenRecord>();
  private memberships: ClassMembership[] = [];

  constructor(@Optional() private readonly postgres?: PostgresPersistence) {
    this.seedDefaults();
  }

  seedDefaults(memberships: ReadonlyArray<ClassMembership> = DEMO_ENROLLMENTS): void {
    this.users.clear();
    this.refreshTokens.clear();
    const baseMs = Date.parse('2026-11-01T00:00:00.000Z');
    DEMO_USERS.forEach((user, idx) => {
      this.users.set(user.username, {
        user: { ...user, classIds: [...user.classIds] },
        createdAt: new Date(baseMs + idx * 1000).toISOString(),
      });
    });
    this.users.set(DEMO_OBSERVER_USER.username, {
      user: { ...DEMO_OBSERVER_USER, classIds: [] },
      createdAt: new Date(baseMs + DEMO_USERS.length * 1000).toISOString(),
    });
    this.memberships = memberships.map((m) => ({ ...m }));
  }

  private get usePostgres(): boolean {
    return Boolean(this.postgres?.isEnabled());
  }

  // --- User Lookups ---

  findUserByUsername(username: string): StoredUser | undefined {
    const exact = this.users.get(username);
    if (exact) {
      return { ...exact.user, classIds: [...exact.user.classIds] };
    }
    const normalized = username.trim().toLowerCase();
    for (const entry of this.users.values()) {
      if (entry.user.username.toLowerCase() === normalized) {
        return { ...entry.user, classIds: [...entry.user.classIds] };
      }
    }
    return undefined;
  }

  findUserByEmail(email: string): StoredUser | undefined {
    const normalized = email.trim().toLowerCase();
    for (const entry of this.users.values()) {
      if (entry.user.email.toLowerCase() === normalized) {
        return { ...entry.user, classIds: [...entry.user.classIds] };
      }
    }
    return undefined;
  }

  async findUserByUsernameAsync(username: string): Promise<StoredUser | undefined> {
    if (this.usePostgres) {
      return this.postgres!.findUserByUsername(username);
    }
    return this.findUserByUsername(username);
  }

  async findUserByIdentifierAsync(identifier: string): Promise<StoredUser | undefined> {
    const trimmed = identifier.trim();
    if (this.usePostgres) {
      const byUsername = await this.postgres!.findUserByUsername(trimmed);
      if (byUsername) {
        return byUsername;
      }
      return this.postgres!.findUserByEmail(trimmed);
    }
    return this.findUserByUsername(trimmed) ?? this.findUserByEmail(trimmed);
  }

  findUserById(id: string): StoredUser | undefined {
    for (const entry of this.users.values()) {
      if (entry.user.id === id) {
        return { ...entry.user, classIds: [...entry.user.classIds] };
      }
    }
    return undefined;
  }

  async findUserByIdAsync(id: string): Promise<StoredUser | undefined> {
    if (this.usePostgres) {
      return this.postgres!.findUserById(id);
    }
    return this.findUserById(id);
  }

  async listUsersPageAsync(
    role: UserRole | null,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<Array<UserProfile & { createdAt: string }>> {
    if (this.usePostgres) {
      return this.postgres!.listUsersPage(role, cursor, limit);
    }
    const all = [...this.users.values()]
      .filter((entry) => (role ? entry.user.role === role : true))
      .sort((a, b) => compareDescTimestampId(a.createdAt, a.user.id, b.createdAt, b.user.id))
      .map((entry) => ({
        id: entry.user.id,
        username: entry.user.username,
        email: entry.user.email,
        displayName: entry.user.displayName,
        role: entry.user.role,
        classIds:
          entry.user.role === 'STUDENT'
            ? this.activeClasses(entry.user.id)
            : [...entry.user.classIds],
        createdAt: entry.createdAt,
      }));
    const filtered = cursor
      ? all.filter((item) => isAfterDescKeyset(item.createdAt, item.id, cursor))
      : all;
    return filtered.slice(0, limit + 1);
  }

  // --- Class Membership & Staff ---

  /** Keeps in-memory TA staff assignments synchronized after POST /classes (parity with Postgres class_staff). */
  assignTasToClass(classId: string, taIds: ReadonlyArray<string>): void {
    if (this.usePostgres) {
      return;
    }
    for (const taId of taIds) {
      for (const entry of this.users.values()) {
        if (entry.user.id === taId && entry.user.role === 'TA') {
          if (!entry.user.classIds.includes(classId)) {
            entry.user.classIds.push(classId);
          }
        }
      }
    }
  }

  taClasses(userId: string): string[] {
    const user = this.findUserById(userId);
    if (!user || user.role !== 'TA') {
      return [];
    }
    return [...user.classIds];
  }

  async taClassesAsync(userId: string): Promise<string[]> {
    if (this.usePostgres) {
      return this.postgres!.taClasses(userId);
    }
    return this.taClasses(userId);
  }

  activeClasses(studentId: string): string[] {
    return this.memberships
      .filter((m) => m.studentId === studentId && m.status === 'ACTIVE')
      .map((m) => m.classId);
  }

  /** Keeps in-memory student enrollments synchronized after POST /classes/join or /enrollments (FAQ-01). */
  enrollStudent(classId: string, studentId: string): void {
    if (this.usePostgres) {
      return;
    }
    const existing = this.memberships.find(
      (m) => m.classId === classId && m.studentId === studentId,
    );
    if (existing) {
      existing.status = 'ACTIVE';
    } else {
      this.memberships.push({
        id: `mem_${classId}_${studentId}`,
        classId,
        studentId,
        status: 'ACTIVE',
      });
    }
    for (const entry of this.users.values()) {
      if (entry.user.id === studentId && !entry.user.classIds.includes(classId)) {
        entry.user.classIds.push(classId);
      }
    }
  }

  countClassStudents(classId: string): number {
    return this.memberships.filter((m) => m.classId === classId && m.status === 'ACTIVE').length;
  }

  async activeClassesAsync(studentId: string): Promise<string[]> {
    if (this.usePostgres) {
      return this.postgres!.activeClasses(studentId);
    }
    return this.activeClasses(studentId);
  }

  // --- Self-Registration & Refresh Tokens (Proposal A1) ---

  async createStudentUserAsync(input: CreateStudentUserInput): Promise<StoredUser> {
    if (this.usePostgres) {
      return this.postgres!.createStudentUser(input);
    }
    const normalizedEmail = input.email.trim().toLowerCase();
    const normalizedUsername = input.username.trim().toLowerCase();
    for (const entry of this.users.values()) {
      if (
        entry.user.email.toLowerCase() === normalizedEmail ||
        entry.user.username.toLowerCase() === normalizedUsername
      ) {
        throw problemException(
          HttpStatus.CONFLICT,
          'An account with this email or username already exists.',
          'account-already-exists',
        );
      }
    }
    const created: StoredUser = {
      id: input.id,
      username: input.username.trim(),
      email: normalizedEmail,
      displayName: input.displayName.trim(),
      passwordHash: input.passwordHash,
      role: 'STUDENT',
      classIds: [],
    };
    this.users.set(created.username, {
      user: { ...created, classIds: [] },
      createdAt: new Date().toISOString(),
    });
    return { ...created, classIds: [] };
  }

  async saveRefreshTokenAsync(record: RefreshTokenRecord): Promise<void> {
    if (this.usePostgres) {
      await this.postgres!.saveRefreshToken(record);
      return;
    }
    this.refreshTokens.set(record.tokenHash, { ...record });
  }

  async rotateRefreshTokenAsync(
    oldTokenHash: string,
    next: RefreshTokenRecord,
    nowIso: string = new Date().toISOString(),
  ): Promise<RefreshRotationResult> {
    if (this.usePostgres) {
      return this.postgres!.rotateRefreshToken(oldTokenHash, next, nowIso);
    }
    const existing = this.refreshTokens.get(oldTokenHash);
    if (!existing) {
      return { status: 'INVALID' };
    }
    if (existing.revokedAt) {
      for (const token of this.refreshTokens.values()) {
        if (token.userId === existing.userId && token.revokedAt === null) {
          token.revokedAt = nowIso;
        }
      }
      return { status: 'REUSED', userId: existing.userId };
    }
    if (Date.parse(existing.expiresAt) <= Date.parse(nowIso)) {
      return { status: 'INVALID' };
    }
    existing.revokedAt = nowIso;
    existing.replacedBy = next.id;
    this.refreshTokens.set(next.tokenHash, {
      ...next,
      userId: existing.userId,
      revokedAt: null,
      replacedBy: null,
    });
    return { status: 'ROTATED', userId: existing.userId };
  }

  async revokeRefreshTokenByHashAsync(
    tokenHash: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<void> {
    if (this.usePostgres) {
      await this.postgres!.revokeRefreshTokenByHash(tokenHash, nowIso);
      return;
    }
    const existing = this.refreshTokens.get(tokenHash);
    if (existing && !existing.revokedAt) {
      existing.revokedAt = nowIso;
    }
  }
}
