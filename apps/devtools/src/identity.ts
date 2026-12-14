import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SourceIdentity } from "@narrative-os/contracts/dev-testing";
import { runCommand } from "./process.js";
import { sha256 } from "./util.js";

export async function readSourceIdentity(repoRoot: string, registryVersion: string, runnerVersions: Readonly<Record<string, string>>): Promise<SourceIdentity> {
  const unknown: string[] = [];
  const head = await runCommand({ executable: "git", args: ["rev-parse", "HEAD"], cwd: repoRoot, timeoutMs: 15_000 });
  const status = await runCommand({ executable: "git", args: ["status", "--porcelain=v1"], cwd: repoRoot, timeoutMs: 15_000 });
  const untracked = await runCommand({
    executable: "git",
    args: ["ls-files", "--others", "--exclude-standard", "-z", "--", "apps", "packages", "tests", "scripts", "docs/agent-guides"],
    cwd: repoRoot,
    timeoutMs: 15_000
  });
  if (head.exitCode !== 0) unknown.push("gitHead");
  if (status.exitCode !== 0) unknown.push("dirty");
  if (untracked.exitCode !== 0) unknown.push("untrackedSourceContents");
  const parts: string[] = [];
  parts.push(head.exitCode === 0 ? head.stdout.trim() : "UNKNOWN_HEAD");
  parts.push(status.exitCode === 0 ? status.stdout : "UNKNOWN_STATUS");
  if (untracked.exitCode === 0) {
    for (const relativePath of untracked.stdout.split("\0").filter(Boolean).sort()) {
      try {
        parts.push(relativePath);
        parts.push(readFileSync(resolve(repoRoot, relativePath), "utf8"));
      } catch {
        unknown.push(`unreadable:${relativePath}`);
      }
    }
  }
  return {
    gitHead: head.exitCode === 0 ? head.stdout.trim() : null,
    dirty: status.exitCode === 0 ? status.stdout.trim().length > 0 : null,
    sourceFingerprint: sha256(parts.join("\0")),
    registryVersion,
    runnerVersions,
    piVersion: readPiVersion(repoRoot),
    recipeVersion: null,
    scorerVersion: null,
    datasetIdentity: null,
    unknown
  };
}

export function historicalSourceIdentity(registryVersion: string, runnerVersions: Readonly<Record<string, string>>): SourceIdentity {
  return {
    gitHead: null,
    dirty: null,
    sourceFingerprint: null,
    registryVersion,
    runnerVersions,
    piVersion: null,
    recipeVersion: null,
    scorerVersion: null,
    datasetIdentity: null,
    unknown: ["gitHead", "dirty", "sourceFingerprint", "piVersion", "recipeVersion", "scorerVersion", "datasetIdentity"]
  };
}

function readPiVersion(repoRoot: string): string | null {
  try {
    const adapterPackage = JSON.parse(readFileSync(resolve(repoRoot, "packages/agent-adapter/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    return adapterPackage.dependencies?.["@earendil-works/pi-coding-agent"] ?? null;
  } catch {
    return null;
  }
}

export function sameSourceIdentity(left: SourceIdentity, right: SourceIdentity): boolean {
  return left.gitHead === right.gitHead &&
    left.dirty === right.dirty &&
    left.sourceFingerprint === right.sourceFingerprint &&
    left.registryVersion === right.registryVersion;
}
