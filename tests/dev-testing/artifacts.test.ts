import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { loadConfig } from "../../apps/devtools/src/config.js";
import { RunStore } from "../../apps/devtools/src/store.js";
import { ArtifactRegistry } from "../../apps/devtools/src/artifacts.js";

describe("artifact containment", () => {
  let root: string;
  let store: RunStore;
  let artifacts: ArtifactRegistry;
  beforeEach(() => {
    root = mkdtempSync(resolve(tmpdir(), "dev-testing-artifacts-"));
    mkdirSync(resolve(root, "nested"), { recursive: true });
    writeFileSync(resolve(root, "nested", "data.json"), JSON.stringify([1, 2, 3, 4]));
    writeFileSync(resolve(root, "nested", "lines.jsonl"), "a\nb\nc\n");
    writeFileSync(resolve(root, "credentials.vault"), "secret");
    store = new RunStore(loadConfig(["--root", root, "--db", resolve(root, "test.db"), "--token", "t"]));
    store.initialize();
    artifacts = new ArtifactRegistry(store.config, store);
  });
  afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

  it("resolves only files inside a registered root", () => {
    const ref = artifacts.ref("evidence", resolve(root, "nested", "data.json"));
    expect(ref?.mimeType).toContain("application/json");
    const escaped = artifacts.encode("evidence", "../outside.txt");
    expect(artifacts.resolveArtifact(escaped)).toBeNull();
  });

  it("denies credential-like files even inside the evidence root", () => {
    const ref = artifacts.ref("evidence", resolve(root, "credentials.vault"));
    expect(ref).toBeNull();
    const encoded = artifacts.encode("evidence", "credentials.vault");
    expect(artifacts.resolveArtifact(encoded)).toBeNull();
  });

  it("paginates JSON arrays and JSONL lines without returning the whole file", () => {
    const jsonRef = artifacts.ref("evidence", resolve(root, "nested", "data.json"));
    expect(jsonRef).not.toBeNull();
    const slice = artifacts.jsonSlice(jsonRef!.artifactId, "1", "2") as { items: number[]; total: number };
    expect(slice.total).toBe(4);
    expect(slice.items).toEqual([2, 3]);
    const linesRef = artifacts.ref("evidence", resolve(root, "nested", "lines.jsonl"));
    const lines = artifacts.lines(linesRef!.artifactId, "1", "1") as { lines: { text: string }[] };
    expect(lines.lines[0]?.text).toBe("b");
  });
});
