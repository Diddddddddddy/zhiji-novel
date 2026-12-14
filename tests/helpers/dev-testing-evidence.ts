import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export interface DevTestingEvidencePayload {
  readonly testId: string;
  readonly tag?: string;
  readonly phase: "start" | "finish";
  readonly scope?: { readonly projectId?: string | null; readonly branchId?: string | null; readonly chapterId?: string | null };
  readonly ids?: Readonly<Record<string, string | null | undefined>>;
  readonly artifacts?: readonly string[];
  readonly baseline?: Readonly<Record<string, unknown>>;
  readonly observed?: Readonly<Record<string, unknown>>;
  readonly notes?: readonly string[];
}

/**
 * Optional evidence hook for high-value full-flow tests. It is a no-op unless the
 * Dev Test Host sets DEV_TESTING_RUN_DIR, so normal test runs are unchanged.
 */
export function recordDevTestingEvidence(payload: DevTestingEvidencePayload): string | null {
  const runDir = process.env.DEV_TESTING_RUN_DIR;
  if (!runDir) return null;
  const directory = resolve(runDir, "evidence-hooks");
  mkdirSync(directory, { recursive: true });
  const safeTestId = payload.testId.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 80);
  const path = resolve(directory, `${Date.now()}-${process.pid}-${safeTestId}-${payload.phase}.json`);
  writeFileSync(path, `${JSON.stringify({
    runId: process.env.DEV_TESTING_RUN_ID ?? null,
    at: new Date().toISOString(),
    ...payload
  }, null, 2)}\n`, "utf8");
  return path;
}
