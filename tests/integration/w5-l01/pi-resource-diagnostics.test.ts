import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "@narrative-os/runtime";
import { MockModelProvider } from "@narrative-os/agent-adapter";
import { previewPiIntent } from "../../../apps/runtime/src/pi/pi-intent-preview.js";

describe("Pi resource policy, native loading and persistence", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
  async function setup() {
    const dataDir = mkdtempSync(join(tmpdir(), "resource-diagnostics-"));
    const runtime = await createRuntime({ dataDir });
    runtime.providerFactory.getProvider = async () => new MockModelProvider();
    cleanups.push(async () => { await runtime.close(); rmSync(dataDir, { recursive: true, force: true }); });
    return { runtime, dataDir, resources: runtime.piResourceService };
  }
  it("reports native loaded paths, rejects a directory-only Skill, and isolates generations/projects", async () => {
    const { runtime, resources } = await setup();
    const own = resources.saveSkill({ name: "specific-style", description: "克制", scope: "project", projectId: "alpha", markdownBody: "保持节奏。" });
    expect(resources.listSkills({ projectId: "alpha" }).find((s) => s.id === own.id)?.diagnostics).toContain("目录已验证，执行加载尚未验证");
    const stale = resources.captureSkillLoad("alpha", "old-generation", [own.pathRef!]);
    resources.reloadResources();
    stale([], [{ path: own.pathRef!, message: "stale error" }]);
    expect(resources.listSkills({ projectId: "alpha" }).find((s) => s.id === own.id)?.loadState).toBe("loaded");
    const record = await runtime.piSessionService.createSession({ projectId: "alpha", branchId: "main", defaultRole: "WRITER" });
    await runtime.piSessionService.send({ sessionId: record.sessionId, role: "WRITER", intent: "DISCUSSION", text: "/skill:specific-style 润色这句" });
    expect(resources.listSkills({ projectId: "alpha" }).find((s) => s.id === own.id)?.diagnostics).toEqual([]);
    expect(resources.listSkills({ projectId: "beta" }).some((s) => s.id === own.id)).toBe(false);
    writeFileSync(own.pathRef!, "---\nname: specific-style\n---\nMissing native description", "utf8");
    resources.reloadResources();
    const invalidSession = await runtime.piSessionService.createSession({ projectId: "alpha", branchId: "main", defaultRole: "WRITER" });
    await expect(runtime.piSessionService.send({ sessionId: invalidSession.sessionId, role: "WRITER", intent: "DISCUSSION", text: "/skill:specific-style 润色" })).rejects.toThrow("SKILL");
    expect(resources.listSkills({ projectId: "alpha" }).find((s) => s.id === own.id)?.loadState).toBe("error");
    const correction = resources.saveSkill({ name: "specific-style", description: "已修复", scope: "project", projectId: "alpha", markdownBody: "保持节奏。" });
    expect(resources.getEnabledSkillPaths("alpha")).toContain(correction.pathRef);
  });
  it("fails closed on malformed configuration, exposes diagnostics, and recovers after explicit repair", async () => {
    const { resources, dataDir } = await setup();
    writeFileSync(join(dataDir, "pi", "disabled-skills.json"), "{BROKEN", "utf8");
    writeFileSync(join(dataDir, "pi", "mcp-servers.json"), "{SECRET_TOKEN_should_not_leak", "utf8");
    resources.reloadResources();
    expect(resources.getEnabledSkillPaths("alpha")).toEqual([]);
    expect(resources.listMcpServers()).toEqual([]);
    expect(resources.listResources().filter((r) => r.id.startsWith("config-")).length).toBe(2);
    expect(JSON.stringify(resources.listResources())).not.toContain("SECRET_TOKEN");
    writeFileSync(join(dataDir, "pi", "disabled-skills.json"), "[]", "utf8");
    writeFileSync(join(dataDir, "pi", "mcp-servers.json"), "[]", "utf8");
    resources.reloadResources();
    expect(resources.getEnabledSkillPaths("alpha").length).toBeGreaterThan(0);
  });
  it("failed rename preserves memory/old files and cleans temporary files for Skill and MCP toggles", async () => {
    const { resources, dataDir } = await setup();
    resources.saveMcpServer({ id: "probe", name: "Probe", transport: "http", url: "https://example.invalid", enabled: true, scope: "global" });
    const mcpPath = join(dataDir, "pi", "mcp-servers.json");
    const old = readFileSync(mcpPath, "utf8");
    rmSync(mcpPath); mkdirSync(mcpPath); // portable deterministic rename failure
    expect(() => resources.toggleMcpServer("probe", false)).toThrow("RESOURCE_CONFIG_WRITE_FAILED");
    expect(resources.listMcpServers()[0]?.enabled).toBe(true);
    expect(readdirSync(join(dataDir, "pi")).filter((p) => p.endsWith(".tmp"))).toEqual([]);
    rmSync(mcpPath, { recursive: true }); writeFileSync(mcpPath, old);
    const disabled = join(dataDir, "pi", "disabled-skills.json");
    mkdirSync(disabled);
    expect(() => resources.toggleSkill({ id: "zhiji-line-edit", enabled: false })).toThrow("RESOURCE_CONFIG_WRITE_FAILED");
    expect(resources.getSkill("zhiji-line-edit")?.enabled).toBe(true);
    expect(readdirSync(join(dataDir, "pi")).filter((p) => p.endsWith(".tmp"))).toEqual([]);
  });
  it("does not choose partial names, description words or ambiguous full names", async () => {
    const { resources } = await setup();
    resources.saveSkill({ name: "my-edit", description: "克制", scope: "project", projectId: "alpha", markdownBody: "克制" });
    resources.saveSkill({ name: "other-edit", description: "克制", scope: "project", projectId: "alpha", markdownBody: "克制" });
    const skills = resources.listSkills({ projectId: "alpha" });
    expect(previewPiIntent("把开头改得更克制", skills).skillName).toBe("zhiji-line-edit");
    expect(previewPiIntent("用 my-editor-extra 润色开头", skills).skillName).toBe("zhiji-line-edit");
    expect(previewPiIntent("用 my-edit 润色开头", skills).skillName).toBe("my-edit");
    expect(previewPiIntent("用 my-edit 和 other-edit 润色开头", skills).intent).toBe("DISCUSSION");
  });
});
