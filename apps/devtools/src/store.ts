import { rmSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  CaseResult,
  RegisteredSource,
  RunEvent,
  TestPlan,
  TestRun,
  Verdict
} from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import { openDevTestDatabase } from "./db.js";
import { ensureDir, nowIso, tryReadJsonFile } from "./util.js";

export interface RunFilters {
  readonly moduleId?: string | undefined;
  readonly mode?: string | undefined;
  readonly executionState?: string | undefined;
  readonly verdict?: string | undefined;
  readonly origin?: string | undefined;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

export interface RunListPage {
  readonly items: readonly TestRun[];
  readonly nextCursor: string | null;
  readonly total: number;
}

export interface SourceIndex {
  readonly schemaVersion: string;
  readonly sources: readonly RegisteredSource[];
}

type EventListener = (event: RunEvent) => void;

export class RunStore {
  readonly #config: HostConfig;
  readonly #runs = new Map<string, TestRun>();
  readonly #events = new Map<string, RunEvent[]>();
  readonly #listeners = new Map<string, Set<EventListener>>();
  #db: DatabaseSync | null = null;
  #initialized = false;

  constructor(config: HostConfig) {
    this.#config = config;
  }

  get config(): HostConfig { return this.#config; }
  get runsDir(): string { return resolve(this.#config.root, "runs"); }
  get plansDir(): string { return resolve(this.#config.root, "plans"); }
  get environmentsDir(): string { return resolve(this.#config.root, "environments"); }
  get workspacesDir(): string { return resolve(this.#config.root, "workspaces"); }
  get sourcesPath(): string { return resolve(this.#config.root, "sources.json"); }
  get requestsPath(): string { return resolve(this.#config.root, "requests.json"); }
  get dbPath(): string { return this.#config.devTestDbPath; }

  #database(): DatabaseSync {
    if (!this.#db) throw new Error("Dev test database is not initialized");
    return this.#db;
  }

  initialize(): void {
    if (this.#initialized) return;
    ensureDir(this.#config.root);
    ensureDir(this.runsDir);
    ensureDir(this.plansDir);
    ensureDir(this.environmentsDir);
    ensureDir(this.workspacesDir);
    this.#db = openDevTestDatabase(this.#config.devTestDbPath);
    this.recoverInterruptedRuns();
    this.#initialized = true;
  }

  close(): void {
    this.#db?.close();
    this.#db = null;
    this.#initialized = false;
    this.#events.clear();
    this.#listeners.clear();
  }

  scanRuns(): void {
    this.#runs.clear();
    const rows = this.#database().prepare("SELECT run_json FROM dev_test_runs").all() as { run_json: string }[];
    for (const row of rows) {
      const run = JSON.parse(row.run_json) as TestRun;
      this.#runs.set(run.runId, run);
    }
  }

  recoverInterruptedRuns(): void {
    const rows = this.#database().prepare("SELECT run_json FROM dev_test_runs WHERE execution_state IN ('QUEUED','PREPARING','RUNNING','FINALIZING','CANCELLING')").all() as { run_json: string }[];
    for (const row of rows) {
      const run = JSON.parse(row.run_json) as TestRun;
      const recovered: TestRun = {
        ...run,
        executionState: "INTERRUPTED",
        verdict: run.verdict ?? "INCONCLUSIVE",
        failureClass: run.failureClass ?? "INTERRUPTION",
        finishedAt: run.finishedAt ?? nowIso(),
        warnings: [...run.warnings, run.origin === "IMPORTED" ? "UNKNOWN_TERMINATION" : "HOST_RESTART_INTERRUPTED"]
      };
      this.saveRun(recovered);
      this.appendEvent(run.runId, {
        type: "RUN_FINISHED",
        stage: "RECOVERY",
        message: "Host restart: ownership of the previous process cannot be proven; run marked INTERRUPTED and will not be re-executed."
      });
    }
  }

  saveRun(run: TestRun): void {
    this.#database().prepare(`
      INSERT INTO dev_test_runs (run_id, plan_id, parent_run_id, source_run_id, title, origin, mode, execution_state, verdict, failure_class, started_at, finished_at, run_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        plan_id=excluded.plan_id, parent_run_id=excluded.parent_run_id, source_run_id=excluded.source_run_id,
        title=excluded.title, origin=excluded.origin, mode=excluded.mode, execution_state=excluded.execution_state,
        verdict=excluded.verdict, failure_class=excluded.failure_class, started_at=excluded.started_at,
        finished_at=excluded.finished_at, run_json=excluded.run_json
    `).run(
      run.runId, run.planId, run.parentRunId, run.sourceRunId, run.title, run.origin, run.mode,
      run.executionState, run.verdict, run.failureClass, run.startedAt, run.finishedAt, JSON.stringify(run)
    );
    this.#runs.set(run.runId, run);
  }

  createRun(run: TestRun, plan: TestPlan): void {
    const normalized: TestRun = run.planId === plan.planId ? run : { ...run, planId: plan.planId };
    const runDir = resolve(this.runsDir, normalized.runId);
    ensureDir(resolve(runDir, "cases"));
    ensureDir(resolve(runDir, "reports"));
    ensureDir(resolve(runDir, "logs"));
    this.savePlan(plan);
    this.saveRun(normalized);
    this.#events.set(normalized.runId, []);
    this.appendEvent(normalized.runId, { type: "RUN_CREATED", stage: null, message: `Run created for plan ${normalized.planId}` });
  }

  getRun(runId: string): TestRun | null {
    const cached = this.#runs.get(runId);
    if (cached) return cached;
    const row = this.#database().prepare("SELECT run_json FROM dev_test_runs WHERE run_id = ?").get(runId) as { run_json: string } | undefined;
    if (!row) return null;
    const run = JSON.parse(row.run_json) as TestRun;
    this.#runs.set(runId, run);
    return run;
  }

  listRuns(filters: RunFilters): RunListPage {
    const rows = this.#database().prepare("SELECT run_json FROM dev_test_runs ORDER BY started_at DESC").all() as { run_json: string }[];
    let runs = rows.map((row) => JSON.parse(row.run_json) as TestRun);
    if (filters.moduleId) {
      const moduleSuiteIds = this.#suiteIdsForModule(filters.moduleId);
      runs = runs.filter((run) => (this.getPlan(run.planId)?.suiteIds ?? []).some((id) => moduleSuiteIds.has(id)));
    }
    if (filters.mode) runs = runs.filter((run) => run.mode === filters.mode);
    if (filters.executionState) runs = runs.filter((run) => run.executionState === filters.executionState);
    if (filters.verdict) runs = runs.filter((run) => run.verdict === filters.verdict);
    if (filters.origin) runs = runs.filter((run) => run.origin === filters.origin);
    const start = filters.cursor ? Math.max(0, runs.findIndex((run) => run.runId === filters.cursor) + 1) : 0;
    const items = runs.slice(start, start + filters.limit);
    const nextCursor = start + filters.limit < runs.length ? items[items.length - 1]?.runId ?? null : null;
    return { items, nextCursor, total: runs.length };
  }

  #suiteIdsForModule(moduleId: string): Set<string> {
    const registry = tryReadJsonFile<{ suites?: { suiteId: string; moduleIds: string[] }[] }>(
      resolve(this.#config.repoRoot, "tests/dev-testing/catalog.json")
    );
    return new Set((registry?.suites ?? []).filter((suite) => suite.moduleIds.includes(moduleId)).map((suite) => suite.suiteId));
  }

  savePlan(plan: TestPlan): void {
    this.#database().prepare(`
      INSERT INTO dev_test_plans (plan_id, created_at, plan_json) VALUES (?, ?, ?)
      ON CONFLICT(plan_id) DO UPDATE SET created_at=excluded.created_at, plan_json=excluded.plan_json
    `).run(plan.planId, plan.createdAt, JSON.stringify(plan));
  }

  getPlan(planId: string): TestPlan | null {
    if (!/^plan-[a-zA-Z0-9-]+$/.test(planId)) return null;
    const row = this.#database().prepare("SELECT plan_json FROM dev_test_plans WHERE plan_id = ?").get(planId) as { plan_json: string } | undefined;
    return row ? JSON.parse(row.plan_json) as TestPlan : null;
  }

  saveCase(runId: string, result: CaseResult): void {
    this.#database().prepare(`
      INSERT INTO dev_test_cases (run_id, case_id, result_json) VALUES (?, ?, ?)
      ON CONFLICT(run_id, case_id) DO UPDATE SET result_json=excluded.result_json
    `).run(runId, result.caseId, JSON.stringify(result));
  }

  saveCaseDetail(runId: string, caseId: string, detail: unknown): void {
    this.#database().prepare(`
      INSERT INTO dev_test_case_details (run_id, case_id, detail_json) VALUES (?, ?, ?)
      ON CONFLICT(run_id, case_id) DO UPDATE SET detail_json=excluded.detail_json
    `).run(runId, caseId, JSON.stringify(detail));
  }

  getCase(runId: string, caseId: string): CaseResult | null {
    if (!/^[a-zA-Z0-9_-]+$/.test(caseId)) return null;
    const row = this.#database().prepare("SELECT result_json FROM dev_test_cases WHERE run_id = ? AND case_id = ?").get(runId, caseId) as { result_json: string } | undefined;
    return row ? JSON.parse(row.result_json) as CaseResult : null;
  }

  getCaseDetail<T>(runId: string, caseId: string): T | null {
    const row = this.#database().prepare("SELECT detail_json FROM dev_test_case_details WHERE run_id = ? AND case_id = ?").get(runId, caseId) as { detail_json: string } | undefined;
    return row ? JSON.parse(row.detail_json) as T : null;
  }

  caseDir(runId: string, caseId: string): string {
    return resolve(this.runsDir, runId, "cases", caseId);
  }

  runDir(runId: string): string {
    return resolve(this.runsDir, runId);
  }

  appendEvent(runId: string, event: {
    readonly type: RunEvent["type"];
    readonly stage?: string | null;
    readonly caseId?: string | null;
    readonly message?: string | null;
    readonly payload?: Readonly<Record<string, unknown>> | null;
    readonly at?: string;
  }): RunEvent {
    const existing = this.#events.get(runId) ?? this.readEvents(runId, 0);
    const previous = existing[existing.length - 1];
    const next: RunEvent = {
      seq: (previous?.seq ?? 0) + 1,
      runId,
      type: event.type,
      at: event.at ?? nowIso(),
      stage: event.stage ?? null,
      caseId: event.caseId ?? null,
      message: event.message ?? null,
      payload: event.payload ?? null
    };
    const db = this.#database();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO dev_test_events (run_id, seq, event_json) VALUES (?, ?, ?)").run(runId, next.seq, JSON.stringify(next));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const list = this.#events.get(runId) ?? [];
    list.push(next);
    if (list.length > 5000) list.splice(0, list.length - 5000);
    this.#events.set(runId, list);
    for (const listener of this.#listeners.get(runId) ?? []) {
      try { listener(next); } catch { /* a broken SSE client must not break the run */ }
    }
    return next;
  }

  readEvents(runId: string, afterSeq: number): RunEvent[] {
    const cached = this.#events.get(runId);
    if (cached && cached.length > 0 && (afterSeq === 0 || cached[0]!.seq <= afterSeq + 1)) {
      return cached.filter((event) => event.seq > afterSeq);
    }
    const rows = this.#database().prepare("SELECT event_json FROM dev_test_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC").all(runId, afterSeq) as { event_json: string }[];
    const events = rows.map((row) => JSON.parse(row.event_json) as RunEvent);
    this.#events.set(runId, events);
    return events;
  }

  subscribe(runId: string, listener: EventListener): () => void {
    const set = this.#listeners.get(runId) ?? new Set<EventListener>();
    set.add(listener);
    this.#listeners.set(runId, set);
    return () => { set.delete(listener); };
  }

  getRunIdForRequest(requestId: string): string | null {
    const row = this.#database().prepare("SELECT run_id FROM dev_test_requests WHERE request_id = ?").get(requestId) as { run_id: string } | undefined;
    return row?.run_id ?? null;
  }

  bindRequest(requestId: string, runId: string): void {
    this.#database().prepare("INSERT INTO dev_test_requests (request_id, run_id) VALUES (?, ?) ON CONFLICT(request_id) DO UPDATE SET run_id=excluded.run_id").run(requestId, runId);
  }

  listSources(): readonly RegisteredSource[] {
    const rows = this.#database().prepare("SELECT source_json FROM dev_test_sources ORDER BY source_id").all() as { source_json: string }[];
    return rows.map((row) => JSON.parse(row.source_json) as RegisteredSource);
  }

  saveSources(sources: readonly RegisteredSource[]): void {
    const db = this.#database();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM dev_test_sources").run();
      const insert = db.prepare("INSERT INTO dev_test_sources (source_id, source_json) VALUES (?, ?)");
      for (const source of sources) insert.run(source.sourceId, JSON.stringify(source));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  upsertSource(source: RegisteredSource): void {
    this.#database().prepare(`
      INSERT INTO dev_test_sources (source_id, source_json) VALUES (?, ?)
      ON CONFLICT(source_id) DO UPDATE SET source_json=excluded.source_json
    `).run(source.sourceId, JSON.stringify(source));
  }

  listWorkspaces(): unknown[] {
    const rows = this.#database().prepare("SELECT workspace_json FROM dev_test_workspaces ORDER BY workspace_id").all() as { workspace_json: string }[];
    return rows.map((row) => JSON.parse(row.workspace_json) as unknown);
  }

  getWorkspace<T>(workspaceId: string): T | null {
    const row = this.#database().prepare("SELECT workspace_json FROM dev_test_workspaces WHERE workspace_id = ?").get(workspaceId) as { workspace_json: string } | undefined;
    return row ? JSON.parse(row.workspace_json) as T : null;
  }

  saveWorkspace(workspace: unknown): void {
    const record = workspace as Record<string, unknown>;
    const id = String(record.workspaceId ?? "");
    if (!id) throw new Error("WORKSPACE_ID_REQUIRED");
    this.#database().prepare(`
      INSERT INTO dev_test_workspaces (workspace_id, workspace_json) VALUES (?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET workspace_json=excluded.workspace_json
    `).run(id, JSON.stringify(workspace));
  }

  deleteRun(runId: string): void {
    const db = this.#database();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM dev_test_events WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM dev_test_cases WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM dev_test_case_details WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM dev_test_runs WHERE run_id = ?").run(runId);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    this.#runs.delete(runId);
    rmSync(resolve(this.runsDir, runId), { recursive: true, force: true });
  }

  countsForRun(results: readonly CaseResult[]): {
    total: number; passed: number; failed: number; skipped: number; notRun: number;
    inconclusive: number; environmentErrors: number; denominator: number;
  } {
    const verdicts = new Map<Verdict, number>();
    for (const result of results) verdicts.set(result.verdict, (verdicts.get(result.verdict) ?? 0) + 1);
    const passed = verdicts.get("PASS") ?? 0;
    const failed = verdicts.get("FAIL") ?? 0;
    const skipped = verdicts.get("NOT_TESTED") ?? 0;
    const notRun = results.filter((result) => result.executionState === "FINISHED" && result.verdict === "NOT_TESTED").length;
    const inconclusive = verdicts.get("INCONCLUSIVE") ?? 0;
    const environmentErrors = verdicts.get("ENVIRONMENT_ERROR") ?? 0;
    return { total: results.length, passed, failed, skipped, notRun, inconclusive, environmentErrors, denominator: results.length };
  }
}

export function combineVerdicts(results: readonly CaseResult[]): Verdict {
  if (results.length === 0) return "NOT_TESTED";
  if (results.some((result) => result.verdict === "FAIL")) return "FAIL";
  if (results.some((result) => result.verdict === "ENVIRONMENT_ERROR")) return "ENVIRONMENT_ERROR";
  if (results.some((result) => result.verdict === "PARTIAL")) return "PARTIAL";
  if (results.some((result) => result.verdict === "INCONCLUSIVE")) return "INCONCLUSIVE";
  if (results.some((result) => result.verdict === "NOT_TESTED")) return "PARTIAL";
  return "PASS";
}

export function parseCaseResults(runId: string, store: RunStore): CaseResult[] {
  const run = store.getRun(runId);
  if (!run) return [];
  const results: CaseResult[] = [];
  for (const caseId of run.caseIds) {
    const result = store.getCase(runId, caseId);
    if (result) results.push(result);
  }
  return results;
}
