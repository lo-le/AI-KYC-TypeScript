import { mkdirSync } from "node:fs";
import path from "node:path";

export type Row = Record<string, unknown>;
export type Q = (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;

/**
 * One query interface, two backends:
 * - DATABASE_URL set  -> node-postgres Pool (Neon/any Postgres) for deploys.
 * - DATABASE_URL empty -> embedded PGlite persisted to ./data/pglite so the
 *   demo runs locally with zero database setup.
 * Both are real Postgres, so the SQL is identical.
 */

type Backend = {
  withTransaction<T>(fn: (q: Q) => Promise<T>): Promise<T>;
};

const globalRef = globalThis as typeof globalThis & {
  __conductDb?: Promise<Backend>;
};

async function createBackend(): Promise<Backend> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url, max: 5 });
    return {
      async withTransaction(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn((sql, params) => client.query(sql, params as never[]));
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          client.release();
        }
      },
    };
  }

  if (process.env.VERCEL) {
    throw new Error(
      "DATABASE_URL is required on Vercel. Serverless filesystems are ephemeral, so the embedded local database cannot be used there — create a Neon (or other Postgres) database and set DATABASE_URL."
    );
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const dataDir = path.join(process.cwd(), "data", "pglite");
  mkdirSync(dataDir, { recursive: true });
  const db = new PGlite(dataDir);
  // PGlite is single-connection; serialize transactions through its own API.
  return {
    async withTransaction<T>(fn: (q: Q) => Promise<T>): Promise<T> {
      const result = await db.transaction(async (tx) =>
        fn(async (sql, params) => {
          const res = await tx.query(sql, params as never[]);
          return { rows: res.rows as Row[] };
        })
      );
      return result as T;
    },
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cases (
    id TEXT PRIMARY KEY,
    company_name TEXT NOT NULL,
    company_number TEXT NOT NULL,
    service_requested TEXT NOT NULL,
    use_case TEXT NOT NULL,
    analyst_email TEXT NOT NULL,
    status TEXT NOT NULL,
    portal_token TEXT NOT NULL UNIQUE,
    recommendation TEXT NOT NULL,
    human_decision TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cases_company_product
    ON cases(company_number, service_requested, status);

CREATE TABLE IF NOT EXISTS client_submissions (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    contact_name TEXT,
    contact_email TEXT,
    contact_role TEXT,
    payload_json TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    UNIQUE(case_id, content_hash)
);

CREATE TABLE IF NOT EXISTS inbox_messages (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    recipient_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    portal_link TEXT,
    message_type TEXT NOT NULL,
    status TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(case_id, message_type, content_hash)
);

CREATE TABLE IF NOT EXISTS evidence_records (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL,
    source_name TEXT NOT NULL,
    source_url TEXT,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    raw_payload_json TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(case_id, source_type, source_url, content_hash)
);

CREATE TABLE IF NOT EXISTS checklist_answers (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    criteria_id TEXT NOT NULL,
    answer_code INTEGER NOT NULL CHECK(answer_code IN (1, 2, 3, 4)),
    answer_value TEXT NOT NULL,
    risk_points INTEGER NOT NULL,
    confidence INTEGER NOT NULL CHECK(confidence >= 0 AND confidence <= 100),
    justification TEXT NOT NULL,
    next_action TEXT NOT NULL,
    answered_by TEXT NOT NULL,
    human_locked BOOLEAN NOT NULL DEFAULT FALSE,
    validated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(case_id, criteria_id)
);

CREATE TABLE IF NOT EXISTS checklist_evidence_links (
    checklist_answer_id TEXT NOT NULL REFERENCES checklist_answers(id) ON DELETE CASCADE,
    evidence_id TEXT NOT NULL REFERENCES evidence_records(id) ON DELETE CASCADE,
    PRIMARY KEY(checklist_answer_id, evidence_id)
);

CREATE TABLE IF NOT EXISTS agent_tasks (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    task_type TEXT NOT NULL,
    trigger TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    claimed_by TEXT,
    claimed_at TEXT,
    heartbeat_at TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(case_id, task_type, trigger, input_hash)
);

CREATE TABLE IF NOT EXISTS agent_runs (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    memo TEXT,
    model TEXT,
    started_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE TABLE IF NOT EXISTS timeline_events (
    seq BIGSERIAL PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    event TEXT NOT NULL,
    detail TEXT NOT NULL,
    at TEXT NOT NULL
);

-- Deliberately NO foreign key on case_id: audit entries are hash-chained and
-- immutable, so deleting a case must never mutate them (an FK with SET NULL
-- would silently break the chain).
CREATE TABLE IF NOT EXISTS audit_events (
    seq BIGSERIAL PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    case_id TEXT,
    event TEXT NOT NULL,
    detail TEXT NOT NULL,
    previous_hash TEXT NOT NULL,
    entry_hash TEXT NOT NULL,
    at TEXT NOT NULL
);
`;

async function initBackend(): Promise<Backend> {
  const backend = await createBackend();
  await backend.withTransaction(async (q) => {
    for (const statement of SCHEMA.split(";").map((s) => s.trim()).filter(Boolean)) {
      await q(statement);
    }
  });
  return backend;
}

export async function withDb<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  if (!globalRef.__conductDb) {
    // Clear the cache if init fails so the next request retries instead of
    // replaying a cached rejection forever.
    globalRef.__conductDb = initBackend().catch((error) => {
      globalRef.__conductDb = undefined;
      throw error;
    });
  }
  const backend = await globalRef.__conductDb;
  return backend.withTransaction(fn);
}
