import { verifyPassword } from '../src/auth/password.util';
import type { PgPoolLike, PgQueryResult } from '../src/persistence/pg.types';
import {
  buildGradingSeedPlan,
  renderAccessMarkdown,
  seedGradingDatabase,
} from '../src/persistence/seed-grading.cli';

describe('Dedicated PA#5 Grading Account Provisioning (Task D1)', () => {
  it('generates distinct strong random passwords with verifiable scrypt hashes when env overrides are absent', () => {
    const plan = buildGradingSeedPlan({});

    expect(plan.accounts).toHaveLength(6);
    const passwords = new Set(plan.accounts.map((a) => a.password));
    expect(passwords.size).toBe(6);
    expect(
      plan.accounts.some((a) => a.username === 'marking_observer' && a.role === 'OBSERVER'),
    ).toBe(true);

    for (const acc of plan.accounts) {
      expect(acc.password.length).toBeGreaterThanOrEqual(16);
      expect(verifyPassword(acc.password, acc.passwordHash)).toBe(true);
      // Never reuse weak PA#3 demo passwords
      expect(['admin123', 'ta123', 'student123']).not.toContain(acc.password);
    }
  });

  it('rejects weak env password overrides shorter than 12 characters', () => {
    expect(() => buildGradingSeedPlan({ MARKING_ADMIN_PASSWORD: 'short' })).toThrow(
      /at least 12 characters/i,
    );
  });

  it('upserts accounts, classes, staff, and enrollments inside a transaction and renders ACCESS.md', async () => {
    const queries: string[] = [];
    const mockClient = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql.trim());
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    };
    const mockPool: PgPoolLike = {
      query: async <R extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
      ): Promise<PgQueryResult<R>> => {
        if (sql.includes('schema_migrations')) {
          return {
            rows: [
              { version: '0001_init_pa3_schema' },
              { version: '0002_harden_schema_and_indexes' },
              { version: '0003_add_refresh_tokens' },
              { version: '0004_harden_constraint_revisions' },
              { version: '0005_add_lab_sample_seed' },
              { version: '0006_add_observability_traces_and_alerts' },
              { version: '0007_add_observer_role' },
            ] as unknown as R[],
            rowCount: 7,
          };
        }
        return { rows: [] as R[], rowCount: 0 };
      },
      connect: jest.fn(async () => mockClient),
      end: jest.fn(async () => undefined),
    };

    const plan = buildGradingSeedPlan({
      MARKING_ADMIN_PASSWORD: 'AdminMarkingPassword!2026',
    });
    await seedGradingDatabase(mockPool, plan);

    expect(queries[0]).toBe('BEGIN');
    expect(queries[queries.length - 1]).toBe('COMMIT');
    expect(mockClient.release).toHaveBeenCalledTimes(1);

    const md = renderAccessMarkdown(plan, 'https://leetkob.mangament.io.vn/');
    expect(md).toContain('https://leetkob.mangament.io.vn/api/version');
    expect(md).toContain('marking_admin');
    expect(md).toContain('marking_observer');
    expect(md).toContain('| OBSERVER |');
    expect(md).toContain('AdminMarkingPassword!2026');
    expect(md).toContain('PA5-CS101');
  });
});
