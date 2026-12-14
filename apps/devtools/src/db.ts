import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import { ensureDir } from "./util.js";

export const DEV_TEST_SCHEMA_VERSION = 1;

/**
 * Opens the single active SQLite file and ensures only the dev_test_* namespace
 * exists. It never runs Narrative Authority migrations and never writes story
 * tables; callers use explicit prepared statements in RunStore.
 */
export function openDevTestDatabase(path: string): DatabaseSync {
  ensureDir(dirname(path));
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  ensureDevTestSchema(db);
  return db;
}

export function ensureDevTestSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dev_test_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dev_test_plans (
      plan_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      plan_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dev_test_runs (
      run_id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      parent_run_id TEXT,
      source_run_id TEXT,
      title TEXT NOT NULL,
      origin TEXT NOT NULL,
      mode TEXT NOT NULL,
      execution_state TEXT NOT NULL,
      verdict TEXT,
      failure_class TEXT,
      started_at TEXT,
      finished_at TEXT,
      run_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dev_test_runs_started ON dev_test_runs(started_at DESC);
    CREATE INDEX IF NOT EXISTS dev_test_runs_state ON dev_test_runs(execution_state);
    CREATE INDEX IF NOT EXISTS dev_test_runs_verdict ON dev_test_runs(verdict);
    CREATE INDEX IF NOT EXISTS dev_test_runs_mode ON dev_test_runs(mode);
    CREATE TABLE IF NOT EXISTS dev_test_cases (
      run_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      result_json TEXT NOT NULL,
      PRIMARY KEY (run_id, case_id)
    );
    CREATE TABLE IF NOT EXISTS dev_test_case_details (
      run_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      PRIMARY KEY (run_id, case_id)
    );
    CREATE TABLE IF NOT EXISTS dev_test_events (
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_json TEXT NOT NULL,
      PRIMARY KEY (run_id, seq)
    );
    CREATE TABLE IF NOT EXISTS dev_test_requests (
      request_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dev_test_sources (
      source_id TEXT PRIMARY KEY,
      source_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dev_test_workspaces (
      workspace_id TEXT PRIMARY KEY,
      workspace_json TEXT NOT NULL
    );
  `);
  db.prepare("INSERT INTO dev_test_meta(key, value) VALUES('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(DEV_TEST_SCHEMA_VERSION));
  db.prepare("INSERT INTO dev_test_meta(key, value) VALUES('authority_write_policy', 'deny') ON CONFLICT(key) DO NOTHING").run();
}
