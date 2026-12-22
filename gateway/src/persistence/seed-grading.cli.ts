import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Pool } from 'pg';
import { hashPassword } from '../auth/password.util';
import type { UserRole } from '../submissions/submissions.types';
import { assertMigrationsApplied } from './migrations';
import type { PgPoolLike } from './pg.types';

export interface GradingAccountSpec {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: UserRole;
  password: string;
  passwordHash: string;
  classLabel: string;
}

export interface GradingClassSpec {
  id: string;
  code: string;
  name: string;
  term: string;
  inviteCode: string;
  createdBy: string;
}

export interface GradingSeedPlan {
  accounts: GradingAccountSpec[];
  classes: GradingClassSpec[];
  staff: Array<{ classId: string; taId: string }>;
  enrollments: Array<{ id: string; classId: string; studentId: string; status: 'ACTIVE' }>;
}

function loadLocalEnv(): void {
  for (const envPath of ['.env', 'gateway/.env']) {
    if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
      break;
    }
  }
}

function generateStrongPassword(): string {
  return `Lk-${randomBytes(12).toString('base64url')}`;
}

function resolvePassword(env: NodeJS.ProcessEnv, key: string): string {
  const override = env[key]?.trim();
  if (override && override.length >= 12) {
    return override;
  }
  if (override && override.length < 12) {
    throw new Error(`${key} must be at least 12 characters long.`);
  }
  return generateStrongPassword();
}

export function buildGradingSeedPlan(env: NodeJS.ProcessEnv = process.env): GradingSeedPlan {
  const adminPassword = resolvePassword(env, 'MARKING_ADMIN_PASSWORD');
  const ta1Password = resolvePassword(env, 'MARKING_TA1_PASSWORD');
  const ta2Password = resolvePassword(env, 'MARKING_TA2_PASSWORD');
  const student1Password = resolvePassword(env, 'MARKING_STUDENT1_PASSWORD');
  const student2Password = resolvePassword(env, 'MARKING_STUDENT2_PASSWORD');
  const observerPassword = resolvePassword(env, 'MARKING_OBSERVER_PASSWORD');

  const accounts: GradingAccountSpec[] = [
    {
      id: 'usr_pa5_admin',
      username: 'marking_admin',
      email: 'marking.admin@leetkob.edu.vn',
      displayName: 'PA5 Marking Admin',
      role: 'ADMIN',
      password: adminPassword,
      passwordHash: hashPassword(adminPassword),
      classLabel: 'All classes',
    },
    {
      id: 'usr_pa5_ta1',
      username: 'marking_ta1',
      email: 'marking.ta1@leetkob.edu.vn',
      displayName: 'PA5 Marking TA 1',
      role: 'TA',
      password: ta1Password,
      passwordHash: hashPassword(ta1Password),
      classLabel: 'PA5-CS101 (class_pa5_cs101)',
    },
    {
      id: 'usr_pa5_ta2',
      username: 'marking_ta2',
      email: 'marking.ta2@leetkob.edu.vn',
      displayName: 'PA5 Marking TA 2',
      role: 'TA',
      password: ta2Password,
      passwordHash: hashPassword(ta2Password),
      classLabel: 'PA5-CS102 (class_pa5_cs102)',
    },
    {
      id: 'usr_pa5_student1',
      username: 'marking_student1',
      email: 'marking.student1@leetkob.edu.vn',
      displayName: 'PA5 Marking Student 1',
      role: 'STUDENT',
      password: student1Password,
      passwordHash: hashPassword(student1Password),
      classLabel: 'PA5-CS101 (class_pa5_cs101)',
    },
    {
      id: 'usr_pa5_student2',
      username: 'marking_student2',
      email: 'marking.student2@leetkob.edu.vn',
      displayName: 'PA5 Marking Student 2',
      role: 'STUDENT',
      password: student2Password,
      passwordHash: hashPassword(student2Password),
      classLabel: 'PA5-CS101 (class_pa5_cs101)',
    },
    {
      id: 'usr_pa5_observer',
      username: 'marking_observer',
      email: 'marking.observer@leetkob.edu.vn',
      displayName: 'PA5 Marking Observer (Read-Only)',
      role: 'OBSERVER',
      password: observerPassword,
      passwordHash: hashPassword(observerPassword),
      classLabel:
        'Read-only Observability (/admin/observability, /admin/metrics, /admin/logs, /admin/traces, /admin/alerts)',
    },
  ];

  const classes: GradingClassSpec[] = [
    {
      id: 'class_pa5_cs101',
      code: 'PA5-CS101',
      name: 'PA5 Marking Class A',
      term: 'HK1 2026-2027',
      inviteCode: 'PA5-CS101',
      createdBy: 'usr_pa5_admin',
    },
    {
      id: 'class_pa5_cs102',
      code: 'PA5-CS102',
      name: 'PA5 Marking Class B',
      term: 'HK1 2026-2027',
      inviteCode: 'PA5-CS102',
      createdBy: 'usr_pa5_admin',
    },
  ];

  return {
    accounts,
    classes,
    staff: [
      { classId: 'class_pa5_cs101', taId: 'usr_pa5_ta1' },
      { classId: 'class_pa5_cs102', taId: 'usr_pa5_ta2' },
    ],
    enrollments: [
      {
        id: 'mem_pa5_001',
        classId: 'class_pa5_cs101',
        studentId: 'usr_pa5_student1',
        status: 'ACTIVE',
      },
      {
        id: 'mem_pa5_002',
        classId: 'class_pa5_cs101',
        studentId: 'usr_pa5_student2',
        status: 'ACTIVE',
      },
    ],
  };
}

export async function seedGradingDatabase(pool: PgPoolLike, plan: GradingSeedPlan): Promise<void> {
  await assertMigrationsApplied(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    for (const user of plan.accounts) {
      await client.query(
        `INSERT INTO users (id, username, email, display_name, password_hash, role, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE)
         ON CONFLICT (id) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           password_hash = EXCLUDED.password_hash,
           role = EXCLUDED.role,
           is_active = TRUE`,
        [user.id, user.username, user.email, user.displayName, user.passwordHash, user.role],
      );
    }

    for (const cls of plan.classes) {
      await client.query(
        `INSERT INTO classes (id, code, name, term, invite_code, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           invite_code = EXCLUDED.invite_code`,
        [cls.id, cls.code, cls.name, cls.term, cls.inviteCode, cls.createdBy],
      );
    }

    for (const staff of plan.staff) {
      await client.query(
        `INSERT INTO class_staff (class_id, ta_id)
         VALUES ($1, $2)
         ON CONFLICT (class_id, ta_id) DO NOTHING`,
        [staff.classId, staff.taId],
      );
    }

    for (const mem of plan.enrollments) {
      await client.query(
        `INSERT INTO class_enrollments (id, class_id, student_id, status)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (class_id, student_id) DO UPDATE SET status = 'ACTIVE'`,
        [mem.id, mem.classId, mem.studentId, mem.status],
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

export function renderAccessMarkdown(plan: GradingSeedPlan, publicUrl: string): string {
  const normalizedUrl = publicUrl.replace(/\/+$/, '');
  const rows = plan.accounts
    .map(
      (a) =>
        `| ${a.role} | \`${a.username}\` | \`${a.email}\` | \`${a.password}\` | ${a.classLabel} |`,
    )
    .join('\n');

  return [
    '# LeeTKOB PA#5 Marking Access (`ACCESS.md` — NEVER COMMIT TO GIT)',
    '',
    `- **Public URL:** ${normalizedUrl}`,
    `- **Version Endpoint:** ${normalizedUrl}/api/version`,
    `- **Health Endpoint:** ${normalizedUrl}/api/health`,
    `- **Marking Class A Invite Code (for load test / new students):** \`${plan.classes[0].inviteCode}\` (classId: \`${plan.classes[0].id}\`)`,
    '',
    '## Dedicated Marking Accounts (Generated with Random Passwords)',
    '',
    '| Role | Username | Email | Password | Scope |',
    '| --- | --- | --- | --- | --- |',
    rows,
    '',
    '## Walkthrough Notes',
    '',
    '- Per FAQ-12, labs can only be published after their deadline passes. When testing Criterion 2 Step 1, set a short deadline (e.g. +2 minutes) before publishing.',
    '- Use `marking_observer` (`OBSERVER` role) for Criterion 3 read-only verification of dashboard KPIs, structured logs, 7-span trace waterfalls, and SLO alert history; all non-observability and mutation endpoints return `403 Forbidden`.',
    '',
  ].join('\n');
}

function parsePublicUrlArg(argv: string[]): string {
  const idx = argv.indexOf('--public-url');
  if (idx >= 0 && argv[idx + 1]?.trim()) {
    return argv[idx + 1].trim();
  }
  const envDomain = process.env.PUBLIC_DOMAIN?.trim();
  if (envDomain) {
    return `https://${envDomain}`;
  }
  return 'http://localhost:8080';
}

async function main(): Promise<void> {
  loadLocalEnv();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to provision dedicated PA#5 marking accounts.');
  }

  const plan = buildGradingSeedPlan(process.env);
  const publicUrl = parsePublicUrlArg(process.argv.slice(2));

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
  });

  try {
    await seedGradingDatabase(pool as unknown as PgPoolLike, plan);
    process.stdout.write(renderAccessMarkdown(plan, publicUrl));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[db:seed:grading] Failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
