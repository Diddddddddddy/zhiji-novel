import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (...parts: string[]) => readFileSync(join(root, ...parts), "utf8");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? sourceFiles(path)
      : /\.(?:ts|tsx|vue)$/.test(entry.name)
        ? [path]
        : [];
  });
}

describe("W4-L01 owned Studio boundary", () => {
  it("boots the owned Studio rather than the reference checkout", () => {
    const launcher = read("scripts", "dev.mjs");
    expect(launcher).toContain('"apps/studio/node_modules/vite/bin/vite.js"');
    expect(launcher).toContain('cwd: resolve(ROOT, "apps/studio")');
    expect(launcher).not.toContain("references/easy-writing");
    expect(read("apps", "studio", "index.html")).toMatch(/(?:织机 Studio|Narrative OS Studio)/);
  });

  it("exposes one shared typed HTTP client facade", () => {
    const facade = read("apps", "studio", "src", "services", "narrative-os-client.ts");
    expect(facade).toContain("@narrative-os/studio/http");
    expect(facade).toContain("HttpStudioTransport");
    expect(facade).not.toMatch(/interface\s+(RuntimeCommand|RuntimeQuery)/);
  });

  it("keeps Vue production code away from Narrative OS storage implementations", () => {
    const src = join(root, "apps", "studio", "src");
    const forbidden = /from\s+['"]@narrative-os\/(?:storage-sqlite|kernel)['"]/;
    const offenders = sourceFiles(src)
      .filter((path) => forbidden.test(readFileSync(path, "utf8")))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });

  it("retains explicit adoption provenance and the upstream license", () => {
    const provenance = read("third_party", "provenance", "w4-l01.md");
    expect(provenance).toContain("74ebfe496f792dba61f2001581023bee766ef89d");
    expect(provenance).toContain("dirty at adoption time");
    expect(read("apps", "studio", "LICENSE")).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
  });

  it("keeps production branding and prompt writes independent from Easy-writing", () => {
    const tauri = read("apps", "studio", "src-tauri", "tauri.conf.json");
    const desktop = read("apps", "studio", "src-tauri", "src", "lib.rs");
    const links = read("apps", "studio", "src", "config", "opensource.ts");
    expect(tauri).toMatch(/"productName":\s*"(?:织机 Studio|Narrative OS)"/);
    expect(tauri).toContain('"createUpdaterArtifacts": false');
    expect(desktop).toContain('"Narrative OS 提示词"');
    expect(desktop).not.toContain('join("易创提示词")');
    expect(links).not.toContain("yichuang.xyz");
    expect(links).not.toContain("yilujian/easy-writing");
  });

  it("makes Narrative project routes the Studio entry and keeps legacy routes out of navigation", () => {
    const router = read("apps", "studio", "src", "router", "index.ts");
    const sidebar = read("apps", "studio", "src", "layouts", "components", "Sidebar.vue");
    expect(router).toContain("redirect: '/projects'");
    expect(router).toContain("/project/:projectId/:branchId/design");
    expect(router).toContain("/project/:projectId/:branchId/write/:chapterId?");
    expect(router).toContain("/settings/models");
    expect(router).toContain("/diagnostics");
    expect(sidebar).toContain("当前作品");
    expect(sidebar).toContain("Agent Console");
    expect(sidebar).not.toContain('to="/novelRank"');
    expect(sidebar).not.toContain('to="/bookBreakdown"');
  });

  it("keeps native Working Draft orchestration outside the project workspace shell", () => {
    const workspace = read("apps", "studio", "src", "views", "NarrativeWorkspace", "index.vue");
    const writingStage = read("apps", "studio", "src", "views", "NarrativeWorkspace", "components", "NarrativeWritingStage.vue");
    expect(workspace).toContain("NarrativeWritingStage");
    expect(workspace).not.toContain("const saveDraft =");
    expect(writingStage).toContain("narrativeOsClient.saveDraft");
    expect(writingStage).toContain("narrativeOsClient.submitSource");
    expect(writingStage).toContain("WritingEditorCore");
  });

  it("uses typed agent operations instead of renderer-side role heuristics", () => {
    const typedClient = read("apps", "studio", "src", "services", "narrative-agent-client.ts");
    const policy = read("apps", "runtime", "src", "agent-operation-policy.ts");
    expect(typedClient).toContain("WRITER_CONTINUE_CHAPTER");
    expect(typedClient).toContain("CRITIC_REVIEW_CHAPTER");
    expect(policy).toContain('WRITER_CONTINUE_CHAPTER: { role: "WRITER", executionMode: "TEXT_DRAFT" }');
    expect(read("apps", "studio", "src", "utils", "runtime-ai-client.ts")).toContain("LEGACY ONLY");
  });

  it("requires bootstrap auth and preserves native identity plus rich draft retries", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-w4-l01-"));
    const capability = "w4-l01-bootstrap-capability";
    let runtime = await createRuntime({ dataDir, bootstrapCapability: capability });
    let server = new RuntimeHttpServer({ runtime, port: 0 });
    let baseUrl = await server.start();

    try {
      const unauthorized = await fetch(`${baseUrl}/api/queries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payload: { query: "PROJECTS_LIST" } })
      });
      expect(unauthorized.status).toBe(401);

      const transport = new HttpStudioTransport({ baseUrl });
      const session = await transport.exchangeBootstrapCapability(capability);
      expect(session.sessionId).toBeTruthy();
      await expect(transport.exchangeBootstrapCapability(capability)).rejects.toThrow("UNAUTHORIZED");

      const requestId = "request-create-project-1";
      const created = await transport.command({ command: "PROJECT_CREATE", name: "银河纪事" }, { requestId });
      const retried = await transport.command({ command: "PROJECT_CREATE", name: "银河纪事" }, { requestId });
      expect(retried).toEqual(created);
      await expect(
        transport.command({ command: "PROJECT_CREATE", name: "不同作品" }, { requestId })
      ).rejects.toThrow("IDEMPOTENCY_CONFLICT");

      const scope = {
        projectId: created.project.projectId,
        branchId: created.branch.branchId,
        chapterId: "chapter-opening"
      };
      await transport.command({ command: "CHAPTER_REGISTER", scope, title: "序章" });
      const document = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "星海初见" }] }] };
      const saved = await transport.command({
        command: "DRAFT_SAVE",
        scope,
        title: "序章",
        content: "星海初见",
        editorDocument: document,
        documentFormatVersion: "tiptap-json-v1",
        expectedDraftVersion: 0
      }, { requestId: "request-draft-save-1" });
      const saveRetry = await transport.command({
        command: "DRAFT_SAVE",
        scope,
        title: "序章",
        content: "星海初见",
        editorDocument: document,
        documentFormatVersion: "tiptap-json-v1",
        expectedDraftVersion: 0
      }, { requestId: "request-draft-save-1" });
      expect(saveRetry).toEqual(saved);
      expect(saved.editorDocument).toEqual(document);

      const formatted = await transport.command({
        command: "DRAFT_SAVE",
        scope,
        title: "序章",
        content: "星海初见",
        editorDocument: { ...document, attrs: { formatOnly: true } },
        documentFormatVersion: "tiptap-json-v1",
        expectedDraftVersion: 1
      }, { requestId: "request-draft-format-2" });
      expect(formatted.draftVersion).toBe(2);

      // A branch owns a distinct narrative scope even when its imported editor
      // catalog still refers to the same legacy chapter number.
      const alternateBranch = await transport.command({
        command: "BRANCH_REGISTER",
        projectId: created.project.projectId,
        branchId: "br-w4-l01-alternate",
        name: "alternate"
      });
      const alternateScope = { ...scope, branchId: alternateBranch.branchId };
      await transport.command({ command: "CHAPTER_REGISTER", scope: alternateScope, title: "序章" });
      const alternateDraft = await transport.command({
        command: "DRAFT_SAVE",
        scope: alternateScope,
        title: "序章（分支）",
        content: "另一条叙事线",
        expectedDraftVersion: 0
      }, { requestId: "request-alternate-draft-1" });
      expect(alternateDraft.content).toBe("另一条叙事线");
      expect((await transport.query({ query: "DRAFT_GET", scope }))?.content).toBe("星海初见");

      const summary = await transport.query({ query: "PROJECT_SUMMARY_GET", projectId: created.project.projectId });
      expect(summary?.defaultBranchId).toBe(created.branch.branchId);
      expect(summary?.chapterCount).toBe(1);
      expect(summary?.workingWordCount).toBe("星海初见".length);
      expect(summary?.acceptedWordCount).toBe(0);
      expect(summary?.pendingReviewCount).toBe(0);
      expect(summary?.blockingFindingCount).toBe(0);
      expect(summary?.driftCount).toBe(0);
      expect(summary?.currentRevisions).toEqual({
        sourceRevisionId: null,
        designRevisionId: null,
        planRevisionId: null,
        canonRevisionId: null
      });

      const metadata = await transport.command({
        command: "PROJECT_METADATA_UPDATE",
        metadata: {
          projectId: created.project.projectId,
          displayTitle: "银河纪事：重启版",
          coverAssetRef: null,
          genre: "科幻",
          tags: ["太空", "史诗"],
          synopsis: "一段跨越星海的文明史。",
          targetWordCount: 500_000,
          lifecycleStatus: "DRAFTING",
          lastOpenedAt: null
        }
      });
      expect(metadata.displayTitle).toBe("银河纪事：重启版");

      const uploadedCover = await fetch(`${baseUrl}/api/projects/${created.project.projectId}/cover`, {
        method: "POST",
        headers: { "Content-Type": "image/png", "X-Session-ID": session.sessionId },
        body: new Uint8Array([137, 80, 78, 71])
      });
      expect(uploadedCover.status).toBe(201);
      const { coverAssetRef } = await uploadedCover.json() as { coverAssetRef: string };
      const storedMetadata = await transport.command({
        command: "PROJECT_METADATA_UPDATE",
        metadata: { ...metadata, coverAssetRef }
      });
      expect(storedMetadata.coverAssetRef).toBe(coverAssetRef);
      await expect(transport.command({
        command: "PROJECT_METADATA_UPDATE",
        metadata: { ...metadata, coverAssetRef: "asset://project-cover/some-other-project/00000000-0000-0000-0000-000000000000.png" }
      })).rejects.toThrow("VALIDATION_FAILED");
      const loadedCover = await fetch(`${baseUrl}/api/projects/${created.project.projectId}/cover?ref=${encodeURIComponent(coverAssetRef)}`, {
        headers: { "X-Session-ID": session.sessionId }
      });
      expect(loadedCover.status).toBe(200);
      expect(loadedCover.headers.get("content-type")).toBe("image/png");

      await server.stop();
      await runtime.close();
      runtime = await createRuntime({ dataDir, bootstrapCapability: "restart-capability" });
      server = new RuntimeHttpServer({ runtime, port: 0 });
      baseUrl = await server.start();
      const reopened = new HttpStudioTransport({ baseUrl });
      await reopened.exchangeBootstrapCapability("restart-capability");
      expect(await reopened.query({ query: "PROJECTS_LIST" })).toContainEqual(expect.objectContaining({
        projectId: created.project.projectId,
        name: created.project.name
      }));
      expect((await reopened.query({ query: "PROJECT_SUMMARY_GET", projectId: created.project.projectId }))?.metadata).toMatchObject({
        displayTitle: "银河纪事：重启版", genre: "科幻", tags: ["太空", "史诗"], targetWordCount: 500_000, coverAssetRef
      });
      expect((await reopened.query({ query: "DRAFT_GET", scope }))?.editorDocument).toEqual({
        ...document,
        attrs: { formatOnly: true }
      });
    } finally {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
