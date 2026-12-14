import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { readJsonFile } from "../util.js";

export interface EvidenceHook {
  readonly file: string;
  readonly testId: string;
  readonly phase: string;
  readonly scope?: { readonly projectId?: string | null; readonly branchId?: string | null; readonly chapterId?: string | null };
  readonly ids?: Readonly<Record<string, string | null>>;
  readonly artifacts?: readonly string[];
  readonly baseline?: Readonly<Record<string, unknown>>;
  readonly observed?: Readonly<Record<string, unknown>>;
  readonly notes?: readonly string[];
  readonly at?: string;
}

export function readEvidenceHooks(runDir: string): EvidenceHook[] {
  const directory = resolve(runDir, "evidence-hooks");
  let files: string[];
  try { files = readdirSync(directory).filter((name) => name.endsWith(".json")); }
  catch { return []; }
  const hooks: EvidenceHook[] = [];
  for (const name of files) {
    const file = resolve(directory, name);
    try {
      const value = readJsonFile<Record<string, unknown>>(file);
      if (typeof value.testId !== "string") continue;
      hooks.push({ file, ...(value as Omit<EvidenceHook, "file">) });
    } catch {
      // Keep a malformed hook visible only as a missing correlation, not as a fake fact.
    }
  }
  return hooks;
}
