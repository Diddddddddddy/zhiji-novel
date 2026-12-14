import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { readVitestObservations } from "../../apps/devtools/src/readers/vitest.js";
import { readPlaywrightObservations } from "../../apps/devtools/src/readers/playwright.js";
import { buildBranch, parsePiSessionFile } from "../../apps/devtools/src/readers/session.js";

describe("evidence readers", () => {
  it("normalizes Vitest structural names and Windows file paths", () => {
    const repo = resolve("C:/repo");
    const observations = readVitestObservations({
      testResults: [{
        name: "C:/repo/tests/a.test.ts",
        assertionResults: [{ ancestorTitles: ["Suite"], title: "case", status: "passed", duration: 4, failureMessages: [] }]
      }]
    }, repo);
    expect(observations[0]?.file).toBe("tests/a.test.ts");
    expect(observations[0]?.name).toBe("Suite > case");
  });

  it("maps Playwright file names relative to testDir and preserves attachments", () => {
    const repo = resolve("C:/repo");
    const observations = readPlaywrightObservations({
      suites: [{
        title: "a.spec.ts",
        specs: [{
          title: "case",
          file: "a.spec.ts",
          tests: [{ title: "case", status: "unexpected", expectedStatus: "passed", results: [{ status: "failed", duration: 10, errors: [{ message: "boom" }], attachments: [{ name: "trace", path: "trace.zip", contentType: "application/zip" }] }] }]
        }]
      }]
    }, repo, "C:/repo/output");
    expect(observations[0]?.file).toBe("tests/browser/a.spec.ts");
    expect(observations[0]?.status).toBe("FAIL");
    expect(observations[0]?.attachments[0]?.path).toContain("output");
  });

  it("rebuilds a Pi branch from id/parentId without inventing entries", () => {
    const directory = mkdtempSync(resolve(tmpdir(), "dev-testing-pi-"));
    const path = resolve(directory, "session.jsonl");
    const lines = [
      { type: "session", version: 3, id: "s", cwd: "x" },
      { type: "message", id: "a", parentId: null, timestamp: "t", message: { role: "user", content: "hello" } },
      { type: "message", id: "b", parentId: "a", timestamp: "t", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
      { type: "message", id: "c", parentId: "a", timestamp: "t", message: { role: "toolResult", content: "err", isError: true } }
    ];
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    const parsed = parsePiSessionFile(path, { sessionId: "s", title: null, sourcePath: path, artifactId: "", projectId: null, branchId: null, taskId: null });
    expect(parsed.summary.parseStatus).toBe("PARSED");
    expect(parsed.summary.leaves.sort()).toEqual(["b", "c"]);
    const branch = buildBranch(parsed.entries, "b");
    expect(branch.entries.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(parsed.entries.find((entry) => entry.id === "c")?.isError).toBe(true);
  });
});
