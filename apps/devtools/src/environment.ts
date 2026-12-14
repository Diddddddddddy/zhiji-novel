import { DatabaseSync } from "node:sqlite";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { EnvironmentRef } from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import type { RunStore } from "./store.js";
import { ensureDir, isInside, nowIso, safeRealpath } from "./util.js";

export interface PreparedEnvironment {
  readonly ref: EnvironmentRef;
  readonly warnings: readonly string[];
}

export class EnvironmentError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function prepareEnvironment(store: RunStore, config: HostConfig, sourceDataDir: string, runId: string): PreparedEnvironment {
  const sourceReal = safeRealpath(sourceDataDir);
  if (!sourceReal) throw new EnvironmentError("DATA_SOURCE_MISSING", `Data source does not exist: ${sourceDataDir}`);
  const allowedRoots = [
    resolve(config.repoRoot, "test-results/acceptance-evidence"),
    ...(config.appDataEvidenceRoot ? [config.appDataEvidenceRoot] : [])
  ];
  if (!allowedRoots.some((root) => isInside(root, sourceReal))) {
    throw new EnvironmentError("DATA_SOURCE_OUTSIDE_EVIDENCE_ROOT", "Test runs may only clone data under acceptance-evidence roots");
  }
  const environmentId = `env-${runId}`;
  const targetRoot = resolve(store.environmentsDir, environmentId);
  const targetData = resolve(targetRoot, "data");
  if (existsSync(targetRoot)) throw new EnvironmentError("ENVIRONMENT_EXISTS", `Environment already exists: ${environmentId}`);
  ensureDir(targetData);
  ensureDir(resolve(targetData, "browser-output"));
  const warnings: string[] = [];

  const sourceDb = resolve(sourceReal, "narrative.db");
  if (existsSync(sourceDb)) {
    const source = new DatabaseSync(sourceDb, { readOnly: true });
    const targetDb = resolve(targetData, "narrative.db");
    try {
      const safeTarget = targetDb.replace(/\\/g, "/").replaceAll("'", "''");
      source.exec(`VACUUM INTO '${safeTarget}'`);
    } finally { source.close(); }
    const check = new DatabaseSync(targetDb, { readOnly: true });
    try {
      const integrity = check.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined;
      if (integrity?.integrity_check !== "ok") throw new EnvironmentError("CLONE_INTEGRITY_FAILED", "Cloned database integrity check failed");
      const fk = check.prepare("PRAGMA foreign_key_check").all();
      if (fk.length > 0) throw new EnvironmentError("CLONE_FOREIGN_KEY_FAILED", `Cloned database has ${fk.length} foreign-key violations`);
    } finally { check.close(); }
  } else {
    warnings.push("SOURCE_DATABASE_ABSENT");
  }

  for (const name of ["settings.json", "credentials.vault", ".vault.key", "optimization-fixture.json", "test-book.json", "backup-manifest.json"]) {
    copyIfPresent(resolve(sourceReal, name), resolve(targetData, name), warnings);
  }
  for (const directory of ["projects", "tasks", "pi"]) {
    const sourceDirectory = resolve(sourceReal, directory);
    if (!existsSync(sourceDirectory)) continue;
    cpSync(sourceDirectory, resolve(targetData, directory), { recursive: true });
  }
  if (existsSync(sourceDb)) relocateSessionReferences(sourceReal, targetData, resolve(targetData, "narrative.db"), warnings);

  return {
    ref: {
      environmentId,
      dataDir: targetData,
      sourceDataDir: sourceReal,
      sharedByCaseIds: [],
      createdAt: nowIso()
    },
    warnings
  };
}

function copyIfPresent(source: string, target: string, warnings: string[]): void {
  if (!existsSync(source)) return;
  try {
    cpSync(source, target, { recursive: false });
  } catch (error) {
    warnings.push(`COPY_FAILED:${target.split(/[\\/]/).pop() ?? target}:${error instanceof Error ? error.message : String(error)}`);
  }
}

function relocateSessionReferences(sourceRoot: string, targetRoot: string, targetDb: string, warnings: string[]): void {
  const db = new DatabaseSync(targetDb);
  try {
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((row) => row.name));
    if (!tables.has("pi_session_registry")) return;
    const rows = db.prepare("SELECT session_id, pi_session_ref, resource_root FROM pi_session_registry").all() as {
      session_id: string; pi_session_ref: string | null; resource_root: string | null;
    }[];
    const update = db.prepare("UPDATE pi_session_registry SET pi_session_ref = ?, resource_root = ? WHERE session_id = ?");
    for (const row of rows) {
      const reference = row.pi_session_ref;
      if (!reference) continue;
      const normalizedSource = sourceRoot.replace(/\\/g, "/");
      const normalizedReference = reference.replace(/\\/g, "/");
      if (!normalizedReference.startsWith(normalizedSource)) {
        warnings.push(`SESSION_REF_OUTSIDE_SOURCE:${row.session_id}`);
        continue;
      }
      const relative = normalizedReference.slice(normalizedSource.length).replace(/^\/+/, "");
      const replacement = resolve(targetRoot, relative);
      if (!existsSync(replacement)) {
        warnings.push(`SESSION_REF_MISSING_IN_CLONE:${row.session_id}`);
        continue;
      }
      const resourceRoot = row.resource_root
        ? (row.resource_root.replace(/\\/g, "/").startsWith(normalizedSource)
          ? resolve(targetRoot, row.resource_root.replace(/\\/g, "/").slice(normalizedSource.length).replace(/^\/+/, ""))
          : null)
        : null;
      update.run(replacement, resourceRoot, row.session_id);
    }
  } finally {
    db.close();
  }
}

export function allocatePort(host = "127.0.0.1"): Promise<number> {
  return new Promise((resolvePort, reject) => {
    import("node:net").then(({ createServer }) => {
      const server = createServer();
      server.on("error", reject);
      server.listen(0, host, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          const port = address.port;
          server.close(() => resolvePort(port));
        } else {
          server.close(() => reject(new Error("Unable to allocate a loopback port")));
        }
      });
    }).catch(reject);
  });
}

export async function allocateDistinctPorts(count: number): Promise<number[]> {
  const ports = new Set<number>();
  while (ports.size < count) ports.add(await allocatePort());
  return Array.from(ports);
}
