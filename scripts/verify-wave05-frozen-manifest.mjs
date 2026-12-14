import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(repositoryRoot, "docs", "specs", "FREEZE_MANIFEST_2026-09-17.md");
const manifest = await readFile(manifestPath, "utf8");
const rows = [...manifest.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([a-f0-9]{64})`\s*\|\s*$/gm)];
if (rows.length === 0) throw new Error(`No frozen-file entries found in ${manifestPath}`);

const failures = [];
for (const [, relativePath, expectedHash] of rows) {
  const absolutePath = path.resolve(repositoryRoot, "docs", "specs", relativePath);
  const specsRoot = path.resolve(repositoryRoot, "docs", "specs") + path.sep;
  if (!absolutePath.startsWith(specsRoot)) {
    failures.push({ relativePath, expectedHash, actualHash: null, reason: "path escapes docs/specs" });
    continue;
  }
  try {
    const actualHash = createHash("sha256").update(await readFile(absolutePath)).digest("hex");
    if (actualHash !== expectedHash) failures.push({ relativePath, expectedHash, actualHash, reason: "hash mismatch" });
  } catch (error) {
    failures.push({ relativePath, expectedHash, actualHash: null, reason: error instanceof Error ? error.message : String(error) });
  }
}

if (failures.length > 0) {
  console.error(JSON.stringify({ result: "FAIL", manifestPath, checked: rows.length, failures }, null, 2));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ result: "PASS", manifestPath, checked: rows.length }, null, 2));
}
