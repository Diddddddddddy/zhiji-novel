import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import type {
  CaseDetailResponse,
  CaseResult,
  CorrelationRef,
  PiSessionSummary,
  TestPlan,
  TestRun,
  Verdict
} from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import { loadRegistry, buildCatalog } from "./discovery.js";
import { RunStore } from "./store.js";
import { RunExecutor } from "./execution.js";
import { ArtifactRegistry } from "./artifacts.js";
import { PlanError, createPlan, ensurePlanFresh, parseMode, type PlanRequest } from "./plans.js";
import { importAllSources, importSourceById, registerDefaultSources } from "./imports.js";
import { allocateDistinctPorts, allocatePort, prepareEnvironment } from "./environment.js";
import { killProcessTree } from "./process.js";
import { readCorrelationEvidence } from "./readers/sqlite.js";
import { flattenNumbers } from "./readers/semantic.js";
import { readEvidenceHooks } from "./readers/evidence-hooks.js";
import { createRescoreDerivation, DerivationError } from "./derivations.js";
import { detectCapabilities } from "./capabilities.js";
import { parsePiSessionFile, buildBranch } from "./readers/session.js";
import { ensureDir, nowIso, parsePositiveInt, randomId } from "./util.js";

export interface HostApp {
  readonly server: Server;
  start(): Promise<string>;
  close(): Promise<void>;
}

const workspaceProcesses = new Map<string, import("node:child_process").ChildProcess>();
const traceViewers = new Map<string, { child: import("node:child_process").ChildProcess; url: string }>();

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createHostApp(config: HostConfig): HostApp {
  const store = new RunStore(config);
  store.initialize();
  const registry = loadRegistry(config.repoRoot);
  const artifacts = new ArtifactRegistry(config, store);
  const executor = new RunExecutor(store, config, registry, artifacts);
  registerDefaultSources(store, config);
  recoverWorkspaces(store);

  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: { code: error.code, message: error.message, details: error.details } });
        return;
      }
      if (error instanceof PlanError) {
        sendJson(res, 400, { error: { code: error.code, message: error.message } });
        return;
      }
      if (error instanceof DerivationError) {
        sendJson(res, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://" + config.host + ":" + String(config.port || 0));
    if (req.method === "OPTIONS") {
      applyCors(req, res);
      res.writeHead(204);
      res.end();
      return;
    }
    applyCors(req, res);
    if (url.pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        hostId: config.hostId,
        version: "0.1.0",
        activeRuns: executor.activeCount(),
        uiOrigins: config.uiOrigins,
        root: config.root
      });
      return;
    }
    if (!url.pathname.startsWith("/api/dev-tests")) {
      throw new HttpError(404, "NOT_FOUND", "Unknown endpoint");
    }
    if (!isAuthorized(req, url, config)) throw new HttpError(401, "UNAUTHORIZED", "Dev Test Host token required");
    if (!isOriginAllowed(req, config)) throw new HttpError(403, "FORBIDDEN_ORIGIN", "Origin is not allowed by the Dev Test Host");

    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method ?? "GET";
    if (parts[2] === "catalog" && method === "GET") {
      sendJson(res, 200, await buildCatalog(config, registry));
      return;
    }
    if (parts[2] === "sources" && method === "GET") {
      sendJson(res, 200, { sources: store.listSources() });
      return;
    }
    if (parts[2] === "capabilities" && method === "GET") {
      sendJson(res, 200, detectCapabilities(config, store));
      return;
    }
    if (parts[2] === "imports" && method === "POST") {
      const body = await readJsonBody(req);
      const sourceId = typeof body.sourceId === "string" ? body.sourceId : null;
      const all = body.all === true;
      const summaries = sourceId && !all
        ? [await importSourceById({ store, config, artifacts, registry }, sourceId)]
        : await importAllSources({ store, config, artifacts, registry });
      sendJson(res, 200, { summaries });
      return;
    }
    if (parts[2] === "plans" && method === "POST") {
      const body = await readJsonBody(req);
      const capabilities = detectCapabilities(config, store);
      const plan = await createPlan(store, config, registry, await buildCatalog(config, registry), body as PlanRequest, { desktopAvailable: capabilities.desktop.available });
      sendJson(res, 200, { plan });
      return;
    }
    if (parts[2] === "runs" && parts.length === 3 && method === "POST") {
      const body = await readJsonBody(req);
      const result = await createRun(store, config, registry, executor, body);
      sendJson(res, result.idempotent ? 200 : 202, result);
      return;
    }
    if (parts[2] === "runs" && parts.length === 3 && method === "GET") {
      const page = store.listRuns({
        moduleId: url.searchParams.get("moduleId") ?? undefined,
        mode: url.searchParams.get("mode") ?? undefined,
        executionState: url.searchParams.get("executionState") ?? undefined,
        verdict: url.searchParams.get("verdict") ?? undefined,
        origin: url.searchParams.get("origin") ?? undefined,
        limit: parsePositiveInt(url.searchParams.get("limit"), 50, 200),
        cursor: url.searchParams.get("cursor") ?? undefined
      });
      const suiteIdsByRun = Object.fromEntries(page.items.map((run) => [run.runId, store.getPlan(run.planId)?.suiteIds ?? []]));
      sendJson(res, 200, { ...page, suiteIdsByRun });
      return;
    }
    if (parts[2] === "runs" && parts[3]) {
      const runId = decodeURIComponent(parts[3]);
      const run = store.getRun(runId);
      if (!run) throw new HttpError(404, "RUN_NOT_FOUND", "Unknown run: " + runId);
      if (parts.length === 4 && method === "GET") {
        const caseOffset = parsePositiveInt(url.searchParams.get("caseOffset"), 0, 100_000);
        const caseLimit = parsePositiveInt(url.searchParams.get("caseLimit"), 100, 500);
        const plan = store.getPlan(run.planId);
        const cases = run.caseIds.slice(caseOffset, caseOffset + caseLimit)
          .map((caseId) => store.getCase(runId, caseId))
          .filter((item): item is CaseResult => Boolean(item));
        sendJson(res, 200, { run, plan, cases, caseTotal: run.caseIds.length, caseOffset, caseLimit });
        return;
      }
      if (parts.length === 5 && parts[4] === "events" && method === "GET") {
        await streamEvents(req, res, store, runId, url, config);
        return;
      }
      if (parts.length === 5 && parts[4] === "cancel" && method === "POST") {
        const cancelled = executor.cancel(runId);
        sendJson(res, 200, { cancelled, run: store.getRun(runId) });
        return;
      }
      if (parts.length === 5 && parts[4] === "derivations" && method === "POST") {
        const body = await readJsonBody(req);
        const result = await createRescoreDerivation(store, config, artifacts, registry, run, body);
        sendJson(res, result.idempotent ? 200 : 201, result);
        return;
      }
      if (parts.length === 5 && parts[4] === "reruns" && method === "POST") {
        const body = await readJsonBody(req);
        const result = await rerun(store, config, registry, executor, run, body);
        sendJson(res, result.idempotent ? 200 : 202, result);
        return;
      }
      if (parts.length === 6 && parts[4] === "cases" && method === "GET") {
        const caseId = decodeURIComponent(parts[5] ?? "");
        const detail = await caseDetail(store, config, artifacts, run, caseId);
        sendJson(res, 200, detail);
        return;
      }
      if (parts.length === 7 && parts[4] === "cases" && parts[6] === "pi" && method === "GET") {
        const caseId = decodeURIComponent(parts[5] ?? "");
        const detail = await piSessionDetail(store, config, artifacts, run, caseId, url);
        sendJson(res, 200, detail);
        return;
      }
      if (parts.length === 7 && parts[4] === "cases" && parts[6] === "correlations" && method === "GET") {
        const caseId = decodeURIComponent(parts[5] ?? "");
        const detail = await caseDetail(store, config, artifacts, run, caseId);
        sendJson(res, 200, { correlations: detail.result.correlations, decisions: detail.decisions, workspaceChanges: detail.workspaceChanges, piSessions: detail.piSessions });
        return;
      }
    }
    if (parts[2] === "artifacts" && parts[3] && parts[4] === "trace-viewer" && method === "POST") {
      const viewer = await startTraceViewer(config, artifacts, decodeURIComponent(parts[3]));
      sendJson(res, 200, viewer);
      return;
    }
    if (parts[2] === "artifacts" && parts[3] && method === "GET") {
      serveArtifact(req, res, artifacts, decodeURIComponent(parts[3]), url);
      return;
    }
    if (parts[2] === "comparisons" && method === "POST") {
      const body = await readJsonBody(req);
      const comparison = compareRuns(store, body);
      sendJson(res, 200, comparison);
      return;
    }
    if (parts[2] === "workspaces" && method === "GET") {
      sendJson(res, 200, { workspaces: store.listWorkspaces() });
      return;
    }
    if (parts[2] === "workspaces" && method === "POST" && parts.length === 3) {
      const body = await readJsonBody(req);
      const workspace = createWorkspace(store, config, body);
      sendJson(res, 201, { workspace });
      return;
    }
    if (parts[2] === "workspaces" && parts[3] && parts[4] === "disconnect" && method === "POST") {
      const workspace = disconnectWorkspace(store, decodeURIComponent(parts[3]));
      sendJson(res, 200, { workspace });
      return;
    }
    if (parts[2] === "workspaces" && parts[3] && parts[4] === "start" && method === "POST") {
      const workspace = await startWorkspace(store, config, decodeURIComponent(parts[3]));
      sendJson(res, 200, { workspace });
      return;
    }
    if (parts[2] === "workspaces" && parts[3] && parts[4] === "finish" && method === "POST") {
      const body = await readJsonBody(req);
      const workspace = finishWorkspace(store, config, decodeURIComponent(parts[3]), body);
      sendJson(res, 200, { workspace });
      return;
    }
    throw new HttpError(404, "NOT_FOUND", "Unknown endpoint: " + req.method + " " + url.pathname);
  }

  return {
    server,
    start: () => new Promise<string>((resolveStart, reject) => {
      const tryListen = (port: number, auto: boolean): void => {
        const onError = (error: NodeJS.ErrnoException): void => {
          server.removeListener("error", onError);
          if (error.code === "EADDRINUSE" && auto) { tryListen(0, false); return; }
          reject(error);
        };
        server.once("error", onError);
        server.listen(port, config.host, () => {
          server.removeListener("error", onError);
          const address = server.address();
          const actual = address && typeof address === "object" ? address.port : port;
          resolveStart("http://" + config.host + ":" + String(actual));
        });
      };
      tryListen(config.port, config.autoPort);
    }),
    close: () => new Promise<void>((resolveClose) => {
      for (const child of workspaceProcesses.values()) killProcessTree(child.pid ?? null);
      workspaceProcesses.clear();
      for (const viewer of traceViewers.values()) killProcessTree(viewer.child.pid ?? null);
      traceViewers.clear();
      server.close(() => resolveClose());
    })
  };
}

async function createRun(store: RunStore, config: HostConfig, registry: ReturnType<typeof loadRegistry>, executor: RunExecutor, body: Record<string, unknown>): Promise<{ runId: string; idempotent: boolean }> {
  const planId = typeof body.planId === "string" ? body.planId : "";
  const requestId = typeof body.requestId === "string" ? body.requestId : "";
  if (!planId) throw new HttpError(400, "PLAN_ID_REQUIRED", "planId is required");
  if (!/^[a-zA-Z0-9:_-]{8,128}$/.test(requestId)) throw new HttpError(400, "REQUEST_ID_REQUIRED", "A stable requestId (8-128 safe characters) is required");
  const existing = store.getRunIdForRequest(requestId);
  if (existing) {
    if (!store.getRun(existing)) throw new HttpError(409, "REQUEST_STALE", "Request was bound to a run that no longer exists");
    return { runId: existing, idempotent: true };
  }
  const plan = store.getPlan(planId);
  if (!plan) throw new HttpError(404, "PLAN_NOT_FOUND", "Unknown plan: " + planId);
  const freshness = await ensurePlanFresh(plan, config, registry);
  if (!freshness.fresh) {
    throw new HttpError(409, "SOURCE_IDENTITY_CHANGED", "Source or registry changed after the plan was created; refresh the plan explicitly", { reasons: freshness.reasons, current: freshness.current });
  }
  // A concurrent double-click can pass the first check while ensurePlanFresh awaits.
  const raced = store.getRunIdForRequest(requestId);
  if (raced) return { runId: raced, idempotent: true };
  if (!plan.executable) throw new HttpError(409, "PLAN_NOT_EXECUTABLE", "Plan has unmet prerequisites", { blockedReasons: plan.blockedReasons });
  if (plan.selection.dataSourceId) {
    const source = store.listSources().find((item) => item.sourceId === plan.selection.dataSourceId);
    if (!source || !source.available) throw new HttpError(409, "DATA_SOURCE_UNAVAILABLE", "The selected data source is no longer available");
  }
  const suites = registry.suites.filter((suite) => plan.suiteIds.includes(suite.suiteId));
  const title = suites.map((suite) => suite.title).slice(0, 3).join(" + ") + (suites.length > 3 ? " +" + String(suites.length - 3) : "");
  const runId = randomId("run");
  const run: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId,
    title: title || "Dev test run",
    parentRunId: null,
    sourceRunId: null,
    planId: plan.planId,
    origin: "HOST",
    mode: plan.selection.mode,
    executionState: "QUEUED",
    verdict: null,
    failureClass: null,
    startedAt: nowIso(),
    finishedAt: null,
    sourceIdentity: plan.sourceIdentity,
    environmentRefs: [],
    provenance: { hostId: config.hostId, requestId, origin: "HOST", importedFrom: null, parserVersion: null },
    counts: { total: 0, passed: 0, failed: 0, skipped: 0, notRun: 0, inconclusive: 0, environmentErrors: 0, denominator: 0 },
    evidenceRefs: [],
    caseIds: plan.caseIds,
    warnings: plan.warnings
  };
  store.createRun(run, plan);
  store.bindRequest(requestId, runId);
  executor.start(runId);
  return { runId, idempotent: false };
}

async function rerun(store: RunStore, config: HostConfig, registry: ReturnType<typeof loadRegistry>, executor: RunExecutor, original: TestRun, body: Record<string, unknown>): Promise<{ runId: string; idempotent: boolean }> {
  const requestId = typeof body.requestId === "string" ? body.requestId : "";
  if (!/^[a-zA-Z0-9:_-]{8,128}$/.test(requestId)) throw new HttpError(400, "REQUEST_ID_REQUIRED", "A stable requestId is required");
  const existing = store.getRunIdForRequest(requestId);
  if (existing) return { runId: existing, idempotent: true };
  if (original.origin === "IMPORTED") throw new HttpError(409, "IMPORTED_RUN_NOT_RERUNNABLE", "Historical imported runs cannot be re-executed; create a new plan from the catalog");
  const originalPlan = store.getPlan(original.planId);
  if (!originalPlan) throw new HttpError(409, "ORIGINAL_PLAN_MISSING", "Original plan is not available");
  const requested = Array.isArray(body.caseIds) ? body.caseIds.filter((item): item is string => typeof item === "string") : [];
  const failedCaseIds = original.caseIds.filter((caseId) => store.getCase(original.runId, caseId)?.verdict === "FAIL");
  const caseIds = requested.length > 0 ? requested : failedCaseIds;
  if (caseIds.length === 0) throw new HttpError(400, "NO_FAILED_CASES", "No failed cases to rerun");
  const capabilities = detectCapabilities(config, store);
  const plan = await createPlan(store, config, registry, await buildCatalog(config, registry), {
    ...originalPlan.selection,
    suiteIds: originalPlan.selection.suiteIds,
    caseIds,
    retainEvidence: true
  }, { desktopAvailable: capabilities.desktop.available });
  const result = await createRun(store, config, registry, executor, { planId: plan.planId, requestId });
  const run = store.getRun(result.runId);
  if (run) store.saveRun({ ...run, parentRunId: original.runId, sourceRunId: original.runId, title: "Rerun · " + original.title });
  return result;
}

async function caseDetail(store: RunStore, config: HostConfig, artifacts: ArtifactRegistry, run: TestRun, caseId: string): Promise<CaseDetailResponse> {
  const result = store.getCase(run.runId, caseId);
  if (!result) throw new HttpError(404, "CASE_NOT_FOUND", "Unknown case: " + caseId);
  const detail = store.getCaseDetail<Record<string, unknown>>(run.runId, caseId) ?? {};
  const dataDir = resolveEvidenceDataDir(store, config, run, detail);
  const timeWindow = correlationTimeWindow(run, detail);
  const correlation = dataDir
    ? readCorrelationEvidence({ dataDir, scope: scopeFromDetail(detail), since: timeWindow.since, until: timeWindow.until })
    : { refs: [], decisions: [], workspaceChanges: [], warnings: ["EVIDENCE_DATA_DIR_UNAVAILABLE"], resolvedScope: null };
  const piSessions: PiSessionSummary[] = [];
  const evidence = new Map<string, import("@narrative-os/contracts/dev-testing").ArtifactRef>();
  for (const artifactId of [...result.evidenceRefs, ...result.rawReportRefs]) {
    const ref = artifacts.describe(artifactId);
    if (ref) evidence.set(ref.artifactId, ref);
  }
  const hookRefs: CorrelationRef[] = [];
  const hooks = readEvidenceHooks(store.runDir(run.runId)).filter((hook) =>
    hook.testId === result.testId ||
    result.testId.includes(hook.testId) ||
    result.title.includes(hook.testId) ||
    run.caseIds.length === 1
  );
  for (const hook of hooks) {
    const fileRef = artifacts.refForEvidence(hook.file, basename(hook.file));
    if (fileRef) evidence.set(fileRef.artifactId, fileRef);
    for (const [key, rawValue] of Object.entries(hook.ids ?? {})) {
      if (!rawValue) continue;
      const kind = hookKind(key);
      if (!kind) continue;
      hookRefs.push({
        kind,
        id: rawValue,
        label: key + ": " + rawValue,
        linkBasis: "EXPLICIT_ID",
        scope: {
          projectId: hook.scope?.projectId ?? null,
          branchId: hook.scope?.branchId ?? null,
          chapterId: hook.scope?.chapterId ?? null
        },
        artifactId: null,
        detail: "Evidence hook " + basename(hook.file)
      });
    }
    for (const path of hook.artifacts ?? []) {
      const ref = artifacts.refForEvidence(resolve(path), basename(path));
      if (ref) evidence.set(ref.artifactId, ref);
    }
  }
  for (const ref of correlation.refs) {
    if (ref.kind !== "PI_SESSION" || !ref.detail) continue;
    const piRef = parsePiRefDetail(ref.detail);
    const parsed = parsePiSessionFile(piRef.path, {
      sessionId: ref.id,
      title: ref.label,
      sourcePath: piRef.path,
      artifactId: "",
      projectId: ref.scope?.projectId ?? null,
      branchId: ref.scope?.branchId ?? null,
      taskId: piRef.taskId
    });
    const artifactRef = artifacts.refForEvidence(piRef.path, basename(piRef.path));
    if (artifactRef) evidence.set(artifactRef.artifactId, artifactRef);
    piSessions.push({ ...parsed.summary, artifactId: artifactRef?.artifactId ?? "" });
  }
  return {
    run,
    result: {
      ...result,
      correlations: dedupeCorrelationRefs([...result.correlations, ...correlation.refs.filter((ref) => ref.kind !== "PI_SESSION" && ref.kind !== "PI_TASK"), ...hookRefs])
    },
    evidence: Array.from(evidence.values()),
    piSessions,
    decisions: correlation.decisions,
    workspaceChanges: correlation.workspaceChanges,
    sourceExtraction: sourceExtractionFromDetail(detail, evidence)
  };
}

async function piSessionDetail(store: RunStore, config: HostConfig, artifacts: ArtifactRegistry, run: TestRun, caseId: string, url: URL): Promise<unknown> {
  const result = store.getCase(run.runId, caseId);
  if (!result) throw new HttpError(404, "CASE_NOT_FOUND", "Unknown case: " + caseId);
  const detail = store.getCaseDetail<Record<string, unknown>>(run.runId, caseId) ?? {};
  const dataDir = resolveEvidenceDataDir(store, config, run, detail);
  if (!dataDir) throw new HttpError(404, "PI_EVIDENCE_UNAVAILABLE", "No retained data directory for this case");
  const timeWindow = correlationTimeWindow(run, detail);
  const correlation = readCorrelationEvidence({ dataDir, scope: scopeFromDetail(detail), since: timeWindow.since, until: timeWindow.until });
  const sessionId = url.searchParams.get("sessionId");
  const sessions = correlation.refs.filter((ref) => ref.kind === "PI_SESSION" && ref.detail);
  if (sessions.length === 0) throw new HttpError(404, "PI_SESSION_UNAVAILABLE", "No Pi session correlated with this case");
  const selected = sessionId ? sessions.find((ref) => ref.id === sessionId) : sessions[0];
  if (!selected || !selected.detail) throw new HttpError(404, "PI_SESSION_NOT_FOUND", "Unknown Pi session: " + String(sessionId));
  const piRef = parsePiRefDetail(selected.detail);
  const parsed = parsePiSessionFile(piRef.path, {
    sessionId: selected.id,
    title: selected.label,
    sourcePath: piRef.path,
    artifactId: "",
    projectId: selected.scope?.projectId ?? null,
    branchId: selected.scope?.branchId ?? null,
    taskId: piRef.taskId
  });
  const requestedLeaf = url.searchParams.get("leaf");
  const lastLeaf = parsed.summary.leaves[parsed.summary.leaves.length - 1] ?? null;
  const leaf = requestedLeaf === "all" ? null : requestedLeaf ?? lastLeaf;
  const offset = parsePositiveInt(url.searchParams.get("offset"), 0, 100_000);
  const limit = parsePositiveInt(url.searchParams.get("limit"), 200, 1000);
  const branch = leaf ? buildBranch(parsed.entries, leaf) : null;
  const entries = branch ? branch.entries : parsed.entries.slice(offset, offset + limit);
  return {
    summary: parsed.summary,
    header: parsed.header,
    parseErrors: parsed.parseErrors,
    leaves: parsed.summary.leaves,
    branch: branch ? { sessionId: selected.id, leafId: branch.leafId, entries: branch.entries.map((entry) => ({ ...entry, raw: trimRaw(entry.raw) })) } : null,
    entries: entries.map((entry) => ({ ...entry, raw: trimRaw(entry.raw) })),
    totalEntries: parsed.entries.length,
    offset,
    limit
  };
}

function trimRaw(raw: unknown): unknown {
  const text = JSON.stringify(raw);
  return text.length > 20_000 ? { truncated: true, preview: text.slice(0, 20_000) } : raw;
}

function dedupeCorrelationRefs(refs: readonly CorrelationRef[]): CorrelationRef[] {
  const seen = new Set<string>();
  const result: CorrelationRef[] = [];
  for (const ref of refs) {
    const key = ref.kind + "|" + ref.id;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
}

function hookKind(key: string): CorrelationRef["kind"] | null {
  const map: Record<string, CorrelationRef["kind"]> = {
    projectId: "PROJECT",
    branchId: "BRANCH",
    chapterId: "CHAPTER",
    sessionId: "PI_SESSION",
    taskId: "PI_TASK",
    operationId: "OPERATION",
    snapshotId: "SNAPSHOT",
    artifactId: "ARTIFACT",
    applyAttemptId: "APPLY_ATTEMPT",
    analysisRunId: "AUDIT_RUN",
    candidateId: "CANDIDATE",
    knowledgeDecisionId: "KNOWLEDGE_DECISION",
    reviewItemId: "REVIEW_ITEM",
    reviewDecisionId: "REVIEW_DECISION",
    sourceRevisionId: "SOURCE_REVISION",
    proposalId: "PROPOSAL",
    canonRevisionId: "CANON_REVISION",
    canonEventId: "CANON_EVENT",
    evidenceAnchorId: "EVIDENCE_ANCHOR"
  };
  return map[key] ?? null;
}

interface PiRefDetail { readonly path: string; readonly taskId: string | null }

function parsePiRefDetail(detail: string): PiRefDetail {
  try {
    const value = JSON.parse(detail) as Record<string, unknown>;
    if (value && typeof value.path === "string") {
      return { path: value.path, taskId: typeof value.taskId === "string" ? value.taskId : null };
    }
  } catch { /* plain path */ }
  return { path: detail, taskId: null };
}

function correlationTimeWindow(run: TestRun, detail: Record<string, unknown>): { since: number | null; until: number | null } {
  if (run.origin === "HOST") {
    const started = run.startedAt ? new Date(run.startedAt).getTime() : null;
    const finished = run.finishedAt ? new Date(run.finishedAt).getTime() : null;
    if (started && finished) return { since: started - 60_000, until: finished + 60_000 };
    if (started) return { since: started - 60_000, until: Date.now() + 60_000 };
  }
  const evidenceDirectory = typeof detail.evidenceDirectory === "string" ? detail.evidenceDirectory : null;
  if (evidenceDirectory) {
    const times: number[] = [];
    const startupLog = resolve(evidenceDirectory, "startup-log.jsonl");
    if (existsSync(startupLog)) {
      for (const line of readFileSync(startupLog, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line) as { at?: string };
          if (event.at) {
            const value = new Date(event.at).getTime();
            if (Number.isFinite(value)) times.push(value);
          }
        } catch { /* torn line */ }
      }
    }
    for (const relativePath of ["playwright/.last-run.json", "trace.zip", "playwright/trace.zip"]) {
      const candidate = resolve(evidenceDirectory, relativePath);
      if (existsSync(candidate)) {
        try { times.push(statSync(candidate).mtimeMs); } catch { /* ignore */ }
      }
    }
    if (times.length > 0) {
      return { since: Math.min(...times) - 120_000, until: Math.max(...times) + 300_000 };
    }
  }
  return { since: null, until: null };
}

function sourceExtractionFromDetail(detail: Record<string, unknown>, evidence: Map<string, import("@narrative-os/contracts/dev-testing").ArtifactRef>): CaseDetailResponse["sourceExtraction"] {
  if (detail.sourceExtraction) return detail.sourceExtraction as CaseDetailResponse["sourceExtraction"];
  const mode = detail.mode === "MODEL" ? "MODEL" : detail.mode === "GOLD" ? "GOLD" : null;
  if (!mode) return null;
  const metrics = detail.metrics && typeof detail.metrics === "object" ? detail.metrics as Record<string, number | null> : {};
  const candidate = Array.from(evidence.keys())[0] ?? null;
  return { mode, goldArtifactId: null, candidateArtifactId: candidate, metrics, notes: Array.isArray(detail.notes) ? detail.notes.map(String) : [] };
}

function scopeFromDetail(detail: Record<string, unknown>): { projectId: string | null; branchId: string | null; chapterId: string | null } | null {
  const scope = detail.scope;
  if (!scope || typeof scope !== "object") return null;
  const record = scope as Record<string, unknown>;
  const projectId = typeof record.projectId === "string" ? record.projectId : null;
  const branchId = typeof record.branchId === "string" ? record.branchId : null;
  const chapterId = typeof record.chapterId === "string" ? record.chapterId : null;
  if (!projectId && !branchId && !chapterId) return null;
  return { projectId, branchId, chapterId };
}

function resolveEvidenceDataDir(store: RunStore, config: HostConfig, run: TestRun, detail: Record<string, unknown>): string | null {
  if (run.environmentRefs[0]) return run.environmentRefs[0].dataDir;
  const evidenceDirectory = typeof detail.evidenceDirectory === "string" ? detail.evidenceDirectory : null;
  if (evidenceDirectory) {
    let current = resolve(evidenceDirectory);
    for (let depth = 0; depth < 4; depth += 1) {
      if (existsSync(resolve(current, "narrative.db"))) return current;
      current = resolve(current, "..");
    }
  }
  const importedFrom = run.provenance.importedFrom;
  if (importedFrom) {
    let current = resolve(importedFrom);
    for (let depth = 0; depth < 5; depth += 1) {
      if (existsSync(resolve(current, "narrative.db"))) return current;
      current = resolve(current, "..");
    }
  }
  if (run.mode === "BROWSER_FIXTURE" || run.mode === "BROWSER_MODEL") {
    const formalDir = resolve(store.dbPath, "..");
    if (existsSync(resolve(formalDir, "narrative.db"))) return formalDir;
  }
  return null;
}

type MetricKind = "STRICT" | "SUPPORTED" | "EVIDENCE" | "ASSERTION" | "ENTITY_LINKING" | "OTHER";

function metricMap(store: RunStore, runId: string, caseId: string): Map<string, { value: number; kind: MetricKind }> {
  const detail = store.getCaseDetail<Record<string, unknown>>(runId, caseId) ?? {};
  const source = detail.metrics && typeof detail.metrics === "object"
    ? detail.metrics as Record<string, unknown>
    : detail.scored && typeof detail.scored === "object"
      ? flattenNumbers(detail.scored as Record<string, unknown>)
      : {};
  const map = new Map<string, { value: number; kind: MetricKind }>();
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const kind: MetricKind = key.startsWith("counts.") || key.startsWith("micro.")
      ? "STRICT"
      : key.startsWith("supportedCounts.") || key.startsWith("supportedMicro.")
        ? "SUPPORTED"
        : key.startsWith("evidence.") ? "EVIDENCE"
          : key.startsWith("assertion.") ? "ASSERTION"
            : key.startsWith("entityLinking.") ? "ENTITY_LINKING"
              : "OTHER";
    const channel = kind === "STRICT" ? key.replace(/^micro\./, "counts.")
      : kind === "SUPPORTED" ? key.replace(/^supportedMicro\./, "supportedCounts.")
        : key;
    map.set(channel, { value, kind });
  }
  return map;
}

function compareRuns(store: RunStore, body: Record<string, unknown>): unknown {
  const baseRunId = typeof body.baseRunId === "string" ? body.baseRunId : "";
  const targetRunId = typeof body.targetRunId === "string" ? body.targetRunId : "";
  const base = store.getRun(baseRunId);
  const target = store.getRun(targetRunId);
  if (!base || !target) throw new HttpError(404, "RUN_NOT_FOUND", "Both runs must exist");
  const reasons: string[] = [];
  if (base.mode !== target.mode) reasons.push("MODE_DIFFERS");
  const basePlan = store.getPlan(base.planId);
  const targetPlan = store.getPlan(target.planId);
  const diffs: { field: string; base: string | null; target: string | null }[] = [];
  const addDiff = (field: string, left: string | null, right: string | null): void => {
    if (left !== right) diffs.push({ field, base: left, target: right });
  };
  addDiff("datasetIdentity", base.sourceIdentity.datasetIdentity, target.sourceIdentity.datasetIdentity);
  addDiff("scorerVersion", base.sourceIdentity.scorerVersion, target.sourceIdentity.scorerVersion);
  addDiff("recipeVersion", base.sourceIdentity.recipeVersion, target.sourceIdentity.recipeVersion);
  addDiff("gitHead", base.sourceIdentity.gitHead, target.sourceIdentity.gitHead);
  addDiff("sourceFingerprint", base.sourceIdentity.sourceFingerprint, target.sourceIdentity.sourceFingerprint);
  if (base.sourceIdentity.datasetIdentity && target.sourceIdentity.datasetIdentity &&
      base.sourceIdentity.datasetIdentity !== target.sourceIdentity.datasetIdentity) reasons.push("DATASET_DIFFERS");
  if (base.sourceIdentity.scorerVersion && target.sourceIdentity.scorerVersion &&
      base.sourceIdentity.scorerVersion !== target.sourceIdentity.scorerVersion) reasons.push("SCORER_DIFFERS");
  const caseIds = Array.from(new Set([...base.caseIds, ...target.caseIds])).sort();
  const caseDiffs = caseIds.map((caseId) => {
    const left = store.getCase(base.runId, caseId);
    const right = store.getCase(target.runId, caseId);
    return {
      caseId,
      testId: left?.testId ?? right?.testId ?? caseId,
      baseVerdict: left?.verdict ?? null,
      targetVerdict: right?.verdict ?? null,
      changed: (left?.verdict ?? null) !== (right?.verdict ?? null),
      note: left && right ? null : "CASE_MISSING_FROM_ONE_RUN"
    };
  });
  const metricDiffs: NonNullable<import("@narrative-os/contracts/dev-testing").RunComparison["metricDiffs"]>[number][] = [];
  for (const caseId of caseIds) {
    const left = metricMap(store, base.runId, caseId);
    const right = metricMap(store, target.runId, caseId);
    const channels = new Set([...left.keys(), ...right.keys()]);
    for (const channel of channels) {
      const l = left.get(channel);
      const r = right.get(channel);
      if (!l && !r) continue;
      const kind = l?.kind ?? r?.kind ?? "OTHER";
      const baseValue = l?.value ?? null;
      const targetValue = r?.value ?? null;
      const status: "COMPARABLE" | "MISSING" | "N/A" = l && r ? "COMPARABLE" : "MISSING";
      metricDiffs.push({
        caseId,
        channel,
        kind,
        base: baseValue,
        target: targetValue,
        delta: status === "COMPARABLE" && baseValue !== null && targetValue !== null ? targetValue - baseValue : null,
        status
      });
    }
  }
  return {
    comparisonId: randomId("cmp"),
    baseRunId,
    targetRunId,
    comparable: reasons.length === 0,
    reasons,
    configDiffs: diffs,
    caseDiffs,
    metricDiffs,
    aggregate: { base: base.counts, target: target.counts },
    planIds: [basePlan?.planId ?? null, targetPlan?.planId ?? null]
  };
}

function recoverWorkspaces(store: RunStore): void {
  for (const value of store.listWorkspaces()) {
    const workspace = value as Record<string, unknown>;
    if (workspace.state !== "RUNNING") continue;
    store.saveWorkspace({
      ...workspace,
      state: "INTERRUPTED",
      endpoints: { runtimeUrl: null, studioUrl: null },
      recoveredAt: nowIso(),
      recoveredReason: "HOST_RESTART_PROCESS_OWNERSHIP_UNKNOWN"
    });
  }
}

function createWorkspace(store: RunStore, config: HostConfig, body: Record<string, unknown>): unknown {
  const runId = typeof body.runId === "string" ? body.runId : "";
  const caseId = typeof body.caseId === "string" ? body.caseId : "";
  const run = store.getRun(runId);
  const result = store.getCase(runId, caseId);
  if (!run || !result) throw new HttpError(404, "CASE_NOT_FOUND", "Run/case not found");
  const detail = store.getCaseDetail<Record<string, unknown>>(runId, caseId) ?? {};
  const dataDir = resolveEvidenceDataDir(store, config, run, detail);
  if (!dataDir) throw new HttpError(409, "WORKSPACE_DATA_UNAVAILABLE", "No retained data directory for this case");
  const childRunId = randomId("run");
  const workspaceId = randomId("ws");
  const prepared = prepareEnvironment(store, config, dataDir, childRunId);
  // prepareEnvironment places the clone under environments/<env>; link it into the workspace.
  const childCaseId = "case-manual-" + workspaceId.slice(-8);
  const childRun: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId: childRunId,
    title: "Interactive acceptance · " + result.title,
    parentRunId: runId,
    sourceRunId: runId,
    planId: run.planId,
    origin: "HOST",
    mode: "MANUAL",
    executionState: "RUNNING",
    verdict: null,
    failureClass: null,
    startedAt: nowIso(),
    finishedAt: null,
    sourceIdentity: run.sourceIdentity,
    environmentRefs: [prepared.ref],
    provenance: { hostId: config.hostId, requestId: null, origin: "HOST", importedFrom: null, parserVersion: null },
    counts: { total: 1, passed: 0, failed: 0, skipped: 0, notRun: 1, inconclusive: 0, environmentErrors: 0, denominator: 1 },
    evidenceRefs: [],
    caseIds: [childCaseId],
    warnings: ["MANUAL_ACCEPTANCE"]
  };
  const plan = store.getPlan(run.planId);
  if (plan) store.createRun(childRun, plan);
  else store.saveRun(childRun);
  const workspace = {
    workspaceId,
    runId,
    caseId,
    childRunId,
    dataDir: prepared.ref.dataDir,
    state: "CREATED",
    endpoints: { runtimeUrl: null, studioUrl: null },
    steps: Array.isArray(body.steps) ? body.steps : [],
    createdAt: nowIso(),
    finishedAt: null,
    disconnects: [],
    preparedWarnings: prepared.warnings
  };
  store.saveWorkspace(workspace);
  return workspace;
}

async function startWorkspace(store: RunStore, config: HostConfig, workspaceId: string): Promise<unknown> {
  const workspace = store.getWorkspace<Record<string, unknown>>(workspaceId);
  if (!workspace) throw new HttpError(404, "WORKSPACE_NOT_FOUND", "Unknown workspace: " + workspaceId);
  if (typeof workspace.dataDir !== "string") throw new HttpError(409, "WORKSPACE_DATA_MISSING", "Workspace has no isolated data directory");
  if (workspace.state === "RUNNING" && workspace.endpoints && typeof workspace.endpoints === "object") {
    const endpoints = workspace.endpoints as Record<string, string | null>;
    if (endpoints.studioUrl) return workspace;
  }
  if (workspace.state === "FINISHED") throw new HttpError(409, "WORKSPACE_FINISHED", "Finished workspaces cannot be restarted; create a new child run");
  const [uiPort, runtimePort] = await allocateDistinctPorts(2);
  const capability = randomBytes(24).toString("base64url");
  const workspaceRoot = resolve(config.root, "workspaces", workspaceId);
  ensureDir(workspaceRoot);
  const log = createWriteStream(resolve(workspaceRoot, "service.log"), { flags: "a" });
  const child = spawn(process.execPath, [resolve(config.repoRoot, "scripts/dev.mjs")], {
    cwd: config.repoRoot,
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NARRATIVE_DATA_DIR: workspace.dataDir,
      NARRATIVE_UI_PORT: String(uiPort),
      NARRATIVE_RUNTIME_PORT: String(runtimePort),
      NARRATIVE_UI_ORIGIN: "http://localhost:" + String(uiPort),
      NARRATIVE_BOOTSTRAP_CAPABILITY: capability,
      NARRATIVE_NO_OPEN: "1",
      CI: "true"
    }
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  workspaceProcesses.set(workspaceId, child);
  child.on("exit", () => {
    workspaceProcesses.delete(workspaceId);
    log.end();
  });
  const runtimeUrl = "http://127.0.0.1:" + String(runtimePort);
  const studioUrl = "http://localhost:" + String(uiPort) + "/?runtime=" + encodeURIComponent(runtimeUrl) + "&bootstrap=" + capability;
  const ready = await waitForWorkspace(runtimeUrl, "http://localhost:" + String(uiPort) + "/", 120_000);
  if (!ready) {
    killProcessTree(child.pid ?? null);
    workspaceProcesses.delete(workspaceId);
    throw new HttpError(502, "WORKSPACE_START_FAILED", "Isolated Runtime/Studio did not become ready; see workspaces/" + workspaceId + "/service.log");
  }
  const updated = { ...workspace, state: "RUNNING", endpoints: { runtimeUrl, studioUrl } };
  store.saveWorkspace(updated);
  return updated;
}

async function waitForWorkspace(runtimeUrl: string, studioUrl: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const [runtimeOk, studioOk] = await Promise.all([
      fetch(runtimeUrl + "/health").then((response) => response.ok).catch(() => false),
      fetch(studioUrl).then((response) => response.ok).catch(() => false)
    ]);
    if (runtimeOk && studioOk) return true;
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  return false;
}

function disconnectWorkspace(store: RunStore, workspaceId: string): unknown {
  const workspace = store.getWorkspace<Record<string, unknown>>(workspaceId);
  if (!workspace) throw new HttpError(404, "WORKSPACE_NOT_FOUND", "Unknown workspace: " + workspaceId);
  const disconnects = Array.isArray(workspace.disconnects) ? workspace.disconnects : [];
  const updated = {
    ...workspace,
    disconnects: [...disconnects, { at: nowIso(), actor: "author-local" }]
  };
  store.saveWorkspace(updated);
  return updated;
}

function finishWorkspace(store: RunStore, config: HostConfig, workspaceId: string, body: Record<string, unknown>): unknown {
  const workspace = store.getWorkspace<Record<string, unknown>>(workspaceId);
  if (!workspace) throw new HttpError(404, "WORKSPACE_NOT_FOUND", "Unknown workspace: " + workspaceId);
  const child = workspaceProcesses.get(workspaceId);
  if (child) {
    killProcessTree(child.pid ?? null);
    workspaceProcesses.delete(workspaceId);
  }
  const steps = Array.isArray(body.steps)
    ? body.steps.map((item) => {
      const record = item as Record<string, unknown>;
      return {
        stepId: String(record.stepId ?? ""),
        title: String(record.title ?? ""),
        status: ["PASS", "FAIL", "NOT_TESTED", "INCONCLUSIVE"].includes(String(record.status)) ? String(record.status) : "NOT_TESTED",
        note: String(record.note ?? ""),
        actor: typeof record.actor === "string" ? record.actor : "author-local",
        at: nowIso()
      };
    })
    : [];
  const failed = steps.some((step) => step.status === "FAIL");
  const allPass = steps.length > 0 && steps.every((step) => step.status === "PASS");
  const verdict: Verdict = failed ? "FAIL" : allPass ? "PASS" : "INCONCLUSIVE";
  const childRunId = String(workspace.childRunId ?? "");
  const childRun = store.getRun(childRunId);
  if (childRun) {
    const result: CaseResult = {
      caseId: childRun.caseIds[0] ?? "case-manual",
      testId: "manual|" + String(workspace.workspaceId),
      suiteId: "suite.manual",
      title: String(workspace.caseId ?? "manual case"),
      executionState: "FINISHED",
      verdict,
      exitCode: null,
      startedAt: childRun.startedAt,
      finishedAt: nowIso(),
      durationMs: null,
      assertions: steps.map((step) => ({ assertionId: step.stepId, title: step.title, status: step.status === "PASS" ? "PASS" : step.status === "FAIL" ? "FAIL" : "NOT_RUN", message: step.note || null })),
      skippedReasons: steps.filter((step) => step.status === "NOT_TESTED").map((step) => step.stepId),
      failureClass: failed ? "ASSERTION" : null,
      requiredEvidenceComplete: steps.length > 0,
      correlations: [],
      rawReportRefs: [],
      evidenceRefs: [],
      summary: "Manual acceptance judgment; not a Canon activation."
    };
    store.saveCase(childRunId, result);
    store.saveRun({
      ...childRun,
      executionState: "FINISHED",
      verdict,
      failureClass: failed ? "ASSERTION" : null,
      finishedAt: nowIso(),
      counts: { total: 1, passed: verdict === "PASS" ? 1 : 0, failed: verdict === "FAIL" ? 1 : 0, skipped: 0, notRun: 0, inconclusive: verdict === "INCONCLUSIVE" ? 1 : 0, environmentErrors: 0, denominator: 1 },
      warnings: [...childRun.warnings, "MANUAL_ACCEPTANCE_NOT_CANON"]
    });
  }
  const finished = { ...workspace, steps, state: "FINISHED", finishedAt: nowIso() };
  store.saveWorkspace(finished);
  return finished;
}

function serveArtifact(req: IncomingMessage, res: ServerResponse, artifacts: ArtifactRegistry, artifactId: string, url: URL): void {
  if (url.searchParams.get("summary") === "1") {
    const summary = artifacts.summary(artifactId);
    if (!summary) throw new HttpError(404, "ARTIFACT_NOT_FOUND", "Unknown artifact");
    sendJson(res, 200, summary);
    return;
  }
  if (url.searchParams.get("json") === "1") {
    const slice = artifacts.jsonSlice(artifactId, url.searchParams.get("offset"), url.searchParams.get("limit"));
    if (!slice) throw new HttpError(404, "ARTIFACT_NOT_FOUND", "Artifact is not a JSON file");
    sendJson(res, 200, slice);
    return;
  }
  if (url.searchParams.get("lines") === "1") {
    const lines = artifacts.lines(artifactId, url.searchParams.get("offset"), url.searchParams.get("limit"));
    if (!lines) throw new HttpError(404, "ARTIFACT_NOT_FOUND", "Unknown artifact");
    sendJson(res, 200, lines);
    return;
  }
  const resolved = artifacts.resolveArtifact(artifactId);
  if (!resolved) throw new HttpError(404, "ARTIFACT_NOT_FOUND", "Unknown artifact");
  res.setHeader("Content-Type", resolved.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  if (url.searchParams.get("download") === "1" || resolved.mimeType === "text/plain; charset=utf-8") {
    res.setHeader("Content-Disposition", "attachment; filename=\"" + basename(resolved.absolutePath).replace(/[^a-zA-Z0-9._-]/g, "_") + "\"");
  }
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (match?.[1]) {
      const start = Number.parseInt(match[1], 10);
      const end = match[2] ? Number.parseInt(match[2], 10) : resolved.size - 1;
      if (start >= resolved.size || end < start) {
        res.writeHead(416, { "Content-Range": "bytes */" + String(resolved.size) });
        res.end();
        return;
      }
      res.writeHead(206, { "Content-Length": String(end - start + 1), "Content-Range": "bytes " + String(start) + "-" + String(end) + "/" + String(resolved.size), "Accept-Ranges": "bytes" });
      createReadStream(resolved.absolutePath, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, { "Content-Length": String(resolved.size), "Accept-Ranges": "bytes" });
  createReadStream(resolved.absolutePath).pipe(res);
}

async function startTraceViewer(config: HostConfig, artifacts: ArtifactRegistry, artifactId: string): Promise<{ url: string; command: string }> {
  const resolved = artifacts.resolveArtifact(artifactId);
  if (!resolved || !resolved.absolutePath.endsWith(".zip")) {
    throw new HttpError(404, "TRACE_NOT_FOUND", "Artifact is not a trace zip");
  }
  const existing = traceViewers.get(artifactId);
  if (existing) return { url: existing.url, command: "playwright show-trace " + resolved.absolutePath };
  const port = await allocatePort();
  const cli = resolve(config.repoRoot, "node_modules/@playwright/test/cli.js");
  const child = spawn(process.execPath, [cli, "show-trace", resolved.absolutePath, "--host", "127.0.0.1", "--port", String(port)], {
    cwd: config.repoRoot,
    shell: false,
    windowsHide: true,
    stdio: "ignore"
  });
  const url = "http://127.0.0.1:" + String(port);
  traceViewers.set(artifactId, { child, url });
  child.on("exit", () => traceViewers.delete(artifactId));
  const ready = await waitForTraceViewer(url, 30_000);
  if (!ready) {
    killProcessTree(child.pid ?? null);
    traceViewers.delete(artifactId);
    throw new HttpError(502, "TRACE_VIEWER_FAILED", "Local Playwright trace viewer did not become ready");
  }
  return { url, command: "playwright show-trace " + resolved.absolutePath };
}

async function waitForTraceViewer(url: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const ok = await fetch(url).then((response) => response.ok).catch(() => false);
    if (ok) return true;
    await new Promise((resolveWait) => setTimeout(resolveWait, 400));
  }
  return false;
}

async function streamEvents(req: IncomingMessage, res: ServerResponse, store: RunStore, runId: string, url: URL, config: HostConfig): Promise<void> {
  const header = req.headers["last-event-id"];
  const after = Number.parseInt((Array.isArray(header) ? header[0] : header) ?? url.searchParams.get("lastEventId") ?? "0", 10) || 0;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  const write = (event: import("@narrative-os/contracts/dev-testing").RunEvent): void => {
    res.write("id: " + String(event.seq) + "\n");
    res.write("event: " + event.type + "\n");
    res.write("data: " + JSON.stringify(event) + "\n\n");
  };
  for (const event of store.readEvents(runId, after)) write(event);
  const unsubscribe = store.subscribe(runId, write);
  const heartbeat = setInterval(() => { res.write(": heartbeat\n\n"); }, 15_000);
  const cleanup = (): void => { clearInterval(heartbeat); unsubscribe(); };
  req.on("close", cleanup);
  req.on("error", cleanup);
  void config;
}

function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Dev-Test-Token, Last-Event-ID");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
}

function isAuthorized(req: IncomingMessage, url: URL, config: HostConfig): boolean {
  const header = req.headers.authorization;
  const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : null;
  const direct = typeof req.headers["x-dev-test-token"] === "string" ? req.headers["x-dev-test-token"] : null;
  const query = url.searchParams.get("token");
  return bearer === config.token || direct === config.token || query === config.token;
}

function isOriginAllowed(req: IncomingMessage, config: HostConfig): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  return config.uiOrigins.includes(origin);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > 1024 * 1024) throw new HttpError(413, "BODY_TOO_LARGE", "Request body exceeds 1 MiB");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
    return value as Record<string, unknown>;
  } catch (error) {
    throw new HttpError(400, "INVALID_JSON", "Request body must be a JSON object: " + (error instanceof Error ? error.message : String(error)));
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(body);
}
