import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, realpathSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { Client, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ExternalReadTool } from "@narrative-os/agent-adapter";
import {
  listOfficialCommands,
  type NarrativeCommandDefinition
} from "@narrative-os/agent-adapter";
import {
  type InjectedSkillReceipt,
  type LogicalRole,
  type NormalizedResource,
  type NormalizedSkillResource,
  type SkillDetail,
  type SkillLayer,
  type SaveSkillInput,
  type DeleteSkillInput,
  type ToggleSkillInput,
  type McpServerConfig,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  validateSkillIdentifier,
  type ResourceScope,
  type ResourceSource
} from "@narrative-os/contracts";
import type { NarrativeResourceRoots } from "./narrative-resource-roots.js";

export class PiResourceService {
  readonly #roots: NarrativeResourceRoots;
  readonly #dataDir: string | undefined;
  private _cachedSkills: NormalizedSkillResource[] = [];
  private _cachedExtensions: NormalizedResource[] = [];
  private _disabledSkillIds = new Set<string>();
  private _resourceGeneration = 0;
  private _configErrors = new Map<string, string>();
  private _skillLoads = new Map<string, { hash: string; loaded: boolean; diagnostics: readonly string[]; executionId: string }>();
  get resourceGeneration(): number { return this._resourceGeneration; }
  captureSkillLoad(projectId: string, executionId: string, paths: readonly string[], frozen?: { name: string; hash: string }):
    (loadedPaths: readonly string[], diagnostics: readonly { path?: string | undefined; message: string }[]) => void {
    const resourceGeneration = this._resourceGeneration;
    const available = this.listSkills({ projectId });
    const allowedSkills = paths.flatMap((path) => {
      const resource = frozen ? available.find((skill) => skill.name === frozen.name && skill.source === "project") ??
        available.find((skill) => skill.name === frozen.name) : available.find((skill) => skill.pathRef && resolve(skill.pathRef) === resolve(path));
      if (!resource?.pathRef || !resource.enabled) return [];
      return [{ path, resourceId: resource.id, contentHash: frozen?.hash ?? createHash("sha256").update(readFileSync(resource.pathRef, "utf-8")).digest("hex") }];
    });
    return (loadedPaths, diagnostics) => this.recordSkillLoad({ projectId, executionId, resourceGeneration, paths: loadedPaths, diagnostics, allowedSkills });
  }
  private _mcpServers: McpServerConfig[] = [];
  private _mcpConnections = new Map<string, { client: Client; tools: Tool[]; configKey: string }>();

  constructor(roots: NarrativeResourceRoots, dataDir?: string | undefined) {
    this.#roots = roots;
    this.#dataDir = dataDir;
    this.reloadResources();
  }

  #mcpConfigPath(): string | null {
    if (!this.#dataDir) return null;
    const dir = join(this.#dataDir, "pi");
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    return join(dir, "mcp-servers.json");
  }

  #disabledSkillsConfigPath(): string | null {
    if (!this.#dataDir) return null;
    const dir = join(this.#dataDir, "pi");
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    return join(dir, "disabled-skills.json");
  }

  #loadConfig(): void {
    this._configErrors.clear();
    this._disabledSkillIds = new Set();
    const disabledPath = this.#disabledSkillsConfigPath();
    if (disabledPath && existsSync(disabledPath)) {
      try {
        const list: unknown = JSON.parse(readFileSync(disabledPath, "utf-8"));
        if (!Array.isArray(list) || !list.every((id) => typeof id === "string")) throw new Error("invalid shape");
        this._disabledSkillIds = new Set(list);
      } catch {
        this._configErrors.set("disabled-skills", "RESOURCE_CONFIG_INVALID: disabled-skills.json 无法读取或结构错误，已阻止 Skill 执行加载。");
      }
    }
    const mcpPath = this.#mcpConfigPath();
    if (!mcpPath || !existsSync(mcpPath)) this._mcpServers = [];
    if (mcpPath && existsSync(mcpPath)) {
      try {
        const list: unknown = JSON.parse(readFileSync(mcpPath, "utf-8"));
        if (!Array.isArray(list) || !list.every((item) => item && typeof item.id === "string" &&
          typeof item.name === "string" && typeof item.enabled === "boolean" &&
          ["stdio", "http"].includes(item.transport) && ["global", "project"].includes(item.scope) &&
          (item.scope !== "project" || typeof item.projectId === "string"))) throw new Error("invalid shape");
        const previous = new Map(this._mcpServers.map((server) => [server.id, server]));
        this._mcpServers = list.map((item: McpServerConfig) => {
          const old = previous.get(item.id);
          const live = this._mcpConnections.has(item.id) && old && this.#connectionKey(old) === this.#connectionKey(item);
          return { ...item, lastStatus: live ? old.lastStatus : "disconnected",
            toolsCount: live ? old.toolsCount : undefined, discoveredReadTools: live ? old.discoveredReadTools : undefined,
            errorMessage: live ? old.errorMessage : undefined };
        });
      } catch {
        this._mcpServers = [];
        this._configErrors.set("mcp-servers", "RESOURCE_CONFIG_INVALID: mcp-servers.json 无法读取或结构错误，已阻止该配置的 server 启动。");
      }
    }
  }

  #writeConfig(path: string | null, value: unknown): void {
    if (!path) throw new Error("RESOURCE_CONFIG_WRITE_FAILED: 未配置持久化目录");
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: "utf-8", flag: "wx" });
      renameSync(temporary, path);
    } catch {
      throw new Error(`RESOURCE_CONFIG_WRITE_FAILED: ${path.endsWith("disabled-skills.json") ? "disabled-skills.json" : "mcp-servers.json"} 保存失败`);
    } finally {
      if (existsSync(temporary)) rmSync(temporary);
    }
  }

  #saveDisabledSkills(next = this._disabledSkillIds): void {
    this.#writeConfig(this.#disabledSkillsConfigPath(), [...next]);
    this._configErrors.delete("disabled-skills");
  }

  #saveMcpServers(next = this._mcpServers): void {
    this.#writeConfig(this.#mcpConfigPath(), next);
    this._configErrors.delete("mcp-servers");
  }

  #connectionKey(server: McpServerConfig): string {
    return JSON.stringify([server.transport, server.command, server.args, server.url, server.env]);
  }

  recordSkillLoad(input: {
    projectId: string; executionId: string; resourceGeneration: number; paths: readonly string[];
    diagnostics: readonly { path?: string | undefined; message: string }[];
    allowedSkills: readonly { path: string; resourceId: string; contentHash: string }[];
  }): void {
    if (input.resourceGeneration !== this._resourceGeneration) return;
    const available = this.listSkills({ projectId: input.projectId });
    const loaded = new Set(input.paths.map((path) => resolve(path)));
    for (const allowed of input.allowedSkills) {
      const resource = available.find((skill) => skill.id === allowed.resourceId);
      if (!resource?.pathRef || !resource.enabled) continue;
      const hash = createHash("sha256").update(readFileSync(resource.pathRef, "utf-8")).digest("hex");
      if (hash !== allowed.contentHash) continue; // frozen execution must not replace a newer resource's diagnostics
      const diagnostics = input.diagnostics.filter((entry) => entry.path && resolve(entry.path) === resolve(allowed.path)).map((entry) => entry.message);
      const isLoaded = loaded.has(resolve(allowed.path));
      this._skillLoads.set(`${input.projectId}:${resource.id}`, { hash, loaded: isLoaded,
        diagnostics: isLoaded ? diagnostics : diagnostics.length ? diagnostics : ["Pi loader 未加载该 Skill"], executionId: input.executionId });
    }
  }

  #skillState(skill: NormalizedSkillResource, projectId = ""): NormalizedSkillResource {
    const error = this._configErrors.get("disabled-skills");
    if (error) return { ...skill, enabled: false, loadState: "error", diagnostics: [error] };
    if (!skill.enabled || !skill.pathRef) return skill;
    const load = this._skillLoads.get(`${projectId}:${skill.id}`);
    const hash = createHash("sha256").update(readFileSync(skill.pathRef, "utf-8")).digest("hex");
    if (load?.hash === hash) return { ...skill, loadState: load.loaded ? "loaded" : "error", diagnostics: load.diagnostics };
    return { ...skill, diagnostics: [...skill.diagnostics, "目录已验证，执行加载尚未验证"] };
  }

  listCommands(): readonly NarrativeCommandDefinition[] {
    return listOfficialCommands();
  }

  listResources(): readonly NormalizedResource[] {
    const commandResources: NormalizedResource[] = this.listCommands().map((cmd) => ({
      id: `cmd-${cmd.name}`,
      name: cmd.name,
      kind: "command",
      source: "bundled",
      scope: "global",
      version: "1.0.0",
      description: cmd.description,
      enabled: true,
      loadState: "loaded",
      diagnostics: []
    }));

    const mcpResources: NormalizedResource[] = this._mcpServers.map((srv) => ({
      id: `mcp-${srv.id}`,
      name: srv.name,
      kind: "mcp",
      source: "mcp",
      scope: srv.scope,
      version: "1.0.0",
      description: `MCP Server (${srv.transport}): ${srv.command || srv.url || ""}`,
      enabled: srv.enabled,
      loadState: srv.enabled ? (srv.lastStatus === "connected" ? "loaded" : srv.lastStatus === "error" ? "error" : "pending") : "disabled",
      diagnostics: srv.errorMessage ? [srv.errorMessage] : []
    }));

    const configResources: NormalizedResource[] = [...this._configErrors].map(([id, diagnostic]) => ({
      id: `config-${id}`, name: `${id}.json`, kind: id === "mcp-servers" ? "mcp" : "skill", source: "global",
      scope: "global", version: "1.0.0", description: "资源配置诊断", enabled: false, loadState: "error", diagnostics: [diagnostic]
    }));
    return [...this.listSkills(), ...this._cachedExtensions, ...mcpResources, ...commandResources, ...configResources];
  }

  listSkills(filter?: { scope?: ResourceScope; projectId?: string }): readonly NormalizedSkillResource[] {
    // Cached project roots are not an authority for another project's task.
    let result = [
      ...this._cachedSkills.filter((skill) => skill.scope !== "project"),
      ...(filter?.projectId ? this.#scanProjectSkills(filter.projectId) : [])
    ];
    if (filter?.scope) {
      result = result.filter((s) => s.scope === filter.scope);
    }
    return result.map((skill) => this.#skillState(skill, filter?.projectId));
  }

  #projectSkillsRoot(projectId: string): string {
    if (!this.#dataDir || !/^[A-Za-z0-9_-]+$/.test(projectId)) {
      throw new Error("RESOURCE_PROJECT_SCOPE_INVALID");
    }
    const projectsRoot = resolve(this.#dataDir, "projects");
    const workspace = resolve(projectsRoot, projectId, "pi-workspace");
    if (!workspace.startsWith(projectsRoot + sep)) throw new Error("RESOURCE_PROJECT_SCOPE_INVALID");
    return join(workspace, "skills");
  }

  #scanProjectSkills(projectId: string): NormalizedSkillResource[] {
    const root = this.#projectSkillsRoot(projectId);
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap<NormalizedSkillResource>((entry) => {
      const skillFile = join(root, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) return [];
      try {
        const { frontmatter, body } = parseSkillMarkdown(readFileSync(skillFile, "utf-8"));
        const name = String(frontmatter.name || entry.name);
        const disabled = this._disabledSkillIds.has(`skill-project-${projectId}-${name}`) ||
          this._disabledSkillIds.has(`project:${projectId}:${name}`);
        return [{
          id: `skill-project-${projectId}-${name}`, name, kind: "skill" as const,
          description: String(frontmatter.description || "Pi 技能"), source: "project" as const,
          scope: "project" as const, version: String(frontmatter.version || "1.0.0"),
          pathRef: skillFile, enabled: !disabled, loadState: disabled ? "disabled" as const : "loaded" as const,
          diagnostics: [], frontmatter, content: body, isReadOnly: false
        }];
      } catch (error) {
        return [{
          id: `skill-project-${projectId}-${entry.name}`, name: entry.name, kind: "skill" as const,
          description: "解析失败的技能", source: "project" as const, scope: "project" as const,
          version: "0.0.0", pathRef: skillFile, enabled: false, loadState: "error" as const,
          diagnostics: [error instanceof Error ? error.message : String(error)]
        }];
      }
    });
  }

  getEnabledSkillPaths(projectId?: string | null): string[] {
    return this.listSkills(projectId ? { projectId } : undefined)
      .filter((skill) => skill.enabled && skill.pathRef)
      .map((skill) => skill.pathRef!);
  }

  resolveAutoInjectSkills(options: {
    readonly projectId?: string | null | undefined;
    readonly role: LogicalRole;
    readonly selectedSkillId?: string | undefined;
    readonly maxTotalChars?: number | undefined;
  }): {
    readonly renderedBlock: string;
    readonly receipts: readonly InjectedSkillReceipt[];
  } {
    const available = this.listSkills(options.projectId ? { projectId: options.projectId } : undefined);
    // Project-scoped skills override global/bundled skills of the same name.
    const byName = new Map<string, NormalizedSkillResource>();
    for (const skill of available) {
      const existing = byName.get(skill.name);
      if (!existing || (skill.scope === "project" && existing.scope !== "project")) {
        byName.set(skill.name, skill);
      }
    }

    const layerOrder: Record<SkillLayer, number> = { UNIVERSAL: 0, GENRE: 1, PROJECT: 2 };
    const resolveLayer = (skill: NormalizedSkillResource): SkillLayer => {
      const raw = String(skill.frontmatter?.layer ?? "").toUpperCase();
      if (raw === "UNIVERSAL" || raw === "GENRE" || raw === "PROJECT") return raw;
      return skill.scope === "project" ? "PROJECT" : "UNIVERSAL";
    };

    const roleUpper = options.role.toUpperCase();
    const candidates: Array<{ skill: NormalizedSkillResource; layer: SkillLayer; body: string; hash: string }> = [];

    for (const skill of byName.values()) {
      if (!skill.enabled) continue;
      const isSelected = Boolean(
        options.selectedSkillId &&
          (skill.id === options.selectedSkillId || skill.name === options.selectedSkillId)
      );
      const fm = skill.frontmatter ?? {};
      const autoInject = String(fm.autoInject ?? "").toUpperCase();
      const rawRoles = Array.isArray(fm.roles)
        ? fm.roles.map((r) => String(r).trim().toUpperCase()).filter(Boolean)
        : [];
      const roleMatched = rawRoles.length > 0 && rawRoles.includes(roleUpper);

      const shouldInject =
        isSelected ||
        autoInject === "ALWAYS" ||
        (autoInject === "ROLE_MATCH" && roleMatched) ||
        (autoInject === "" && roleMatched);

      if (!shouldInject) continue;

      let body = skill.content?.trim() ?? "";
      let rawForHash = body;
      if (!body && skill.pathRef && existsSync(skill.pathRef)) {
        try {
          rawForHash = readFileSync(skill.pathRef, "utf-8");
          body = parseSkillMarkdown(rawForHash).body.trim();
        } catch {
          continue;
        }
      }
      if (!body) continue;

      const hash = createHash("sha256").update(rawForHash, "utf-8").digest("hex").slice(0, 16);
      candidates.push({ skill, layer: resolveLayer(skill), body, hash });
    }

    candidates.sort((a, b) => {
      const diff = layerOrder[a.layer] - layerOrder[b.layer];
      return diff !== 0 ? diff : a.skill.name.localeCompare(b.skill.name);
    });

    const maxTotalChars = Math.max(1000, options.maxTotalChars ?? 24000);
    let remaining = maxTotalChars;
    const sections: string[] = [];
    const receipts: InjectedSkillReceipt[] = [];

    for (const item of candidates) {
      if (remaining <= 120) break;
      const perSkillBudget =
        typeof item.skill.frontmatter?.injectBudgetChars === "number" && item.skill.frontmatter.injectBudgetChars > 0
          ? Math.min(item.skill.frontmatter.injectBudgetChars, remaining)
          : remaining;
      const truncated = item.body.length > perSkillBudget;
      const slice = truncated ? `${item.body.slice(0, Math.max(100, perSkillBudget - 24)).trim()}\n[...已按预算截断]` : item.body;
      remaining -= slice.length;

      sections.push(
        `<skill name="${item.skill.name}" version="${item.skill.version}" layer="${item.layer}" scope="${item.skill.scope}" hash="${item.hash}">\n${slice}\n</skill>`
      );
      receipts.push({
        id: item.skill.id,
        name: item.skill.name,
        version: item.skill.version,
        layer: item.layer,
        scope: item.skill.scope,
        source: item.skill.source,
        contentHash: item.hash,
        injectedChars: slice.length,
        truncated
      });
    }

    if (sections.length === 0) {
      return { renderedBlock: "", receipts: [] };
    }

    const renderedBlock = [
      "<active_skills>",
      "以下为系统按当前项目与角色自动注入的创作与审稿规范（按 UNIVERSAL → GENRE → PROJECT 分层生效，严禁忽略）：",
      ...sections,
      "</active_skills>"
    ].join("\n\n");

    return { renderedBlock, receipts };
  }

  getSkill(id: string, scope?: ResourceScope | "bundled", projectId?: string): SkillDetail | null {
    const available = this.listSkills(projectId ? { projectId } : undefined);
    const skill = available.find((s) => s.id === id) ??
      available.find((s) => s.name === id && s.source === "project") ??
      available.find((s) => s.name === id);
    if (!skill || !skill.pathRef || !existsSync(skill.pathRef)) {
      return null;
    }

    try {
      const raw = readFileSync(skill.pathRef, "utf-8");
      const { frontmatter, body } = parseSkillMarkdown(raw);
      return {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        scope: skill.scope,
        source: skill.source,
        version: skill.version,
        pathRef: skill.pathRef,
        enabled: skill.enabled,
        frontmatter,
        markdownBody: body,
        rawContent: raw,
        isReadOnly: skill.source === "bundled",
        diagnostics: skill.diagnostics
      };
    } catch (e: any) {
      return null;
    }
  }

  saveSkill(input: SaveSkillInput): NormalizedSkillResource {
    const rawName = input.name.trim();
    if (!validateSkillIdentifier(rawName)) {
      throw new Error(`INVALID_SKILL_NAME: 技能名称 '${rawName}' 格式不合法，须为 2-64 位小写字母、数字或连字符。`);
    }

    const existing = this.listSkills(input.projectId ? { projectId: input.projectId } : undefined).find((s) => s.name === rawName);
    if (existing && existing.source === "bundled") {
      throw new Error("BUILTIN_SKILL_READONLY: 内置技能为只读模板，不可直接覆盖。请使用“复制为自定义”功能创建项目或全局专属副本。");
    }

    let targetDir: string;
    let source: ResourceSource;
    if (input.scope === "project") {
      if (!input.projectId) {
        throw new Error("PROJECT_ID_REQUIRED: 保存项目专属技能必须提供 projectId。");
      }
      targetDir = join(this.#projectSkillsRoot(input.projectId), rawName);
      source = "project";
    } else {
      targetDir = join(this.#roots.globalRoot, "skills", rawName);
      source = "global";
    }

    if (!existsSync(targetDir)) {
      mkdirSync(targetDir, { recursive: true });
    }

    const skillFilePath = join(targetDir, "SKILL.md");
    const frontmatter = {
      ...(input.frontmatter || {}),
      name: rawName,
      description: input.description.trim(),
      scope: input.scope,
      version: String(input.frontmatter?.version || "1.0.0")
    };

    const fullContent = serializeSkillMarkdown(frontmatter, input.markdownBody);
    writeFileSync(skillFilePath, fullContent, "utf-8");

    this.reloadResources();

    const created = this.listSkills(input.projectId ? { projectId: input.projectId } : undefined).find((s) => s.name === rawName);
    if (!created) {
      throw new Error("SKILL_SAVE_FAILED: 技能保存后未能成功发现。");
    }
    return created;
  }

  deleteSkill(input: DeleteSkillInput): { success: boolean } {
    const skill = this.listSkills(input.projectId ? { projectId: input.projectId } : undefined).find((s) => s.id === input.id || s.name === input.id);
    if (!skill) {
      throw new Error(`SKILL_NOT_FOUND: 未找到 ID 为 '${input.id}' 的技能。`);
    }

    if (skill.source === "bundled") {
      throw new Error("BUILTIN_SKILL_READONLY: 内置技能不可删除。");
    }

    if (skill.pathRef && existsSync(skill.pathRef)) {
      const skillDir = resolve(skill.pathRef, "..");
      const allowedRoot = skill.source === "project"
        ? this.#projectSkillsRoot(input.projectId!) : join(this.#roots.globalRoot, "skills");
      if (!realpathSync(skillDir).startsWith(realpathSync(allowedRoot) + sep)) throw new Error("RESOURCE_DELETE_PATH_DENIED");
      rmSync(skillDir, { recursive: true, force: true });
    }

    const next = new Set(this._disabledSkillIds);
    next.delete(skill.id);
    next.delete(skill.name);
    if (skill.source === "project") next.delete(`project:${input.projectId}:${skill.name}`);
    try { this.#saveDisabledSkills(next); } catch { throw new Error("RESOURCE_DELETE_PARTIAL: Skill 文件已删除，但禁用状态保存失败"); }
    this._disabledSkillIds = next;
    this.reloadResources();
    return { success: true };
  }

  toggleSkill(input: ToggleSkillInput): { success: boolean } {
    const skill = this.listSkills(input.projectId ? { projectId: input.projectId } : undefined).find((s) => s.id === input.id || s.name === input.id);
    if (!skill) {
      throw new Error(`SKILL_NOT_FOUND: 未找到 ID 为 '${input.id}' 的技能。`);
    }

    const next = new Set(this._disabledSkillIds);
    if (input.enabled) {
      next.delete(skill.id);
      next.delete(skill.name);
      if (skill.source === "project") next.delete(`project:${input.projectId}:${skill.name}`);
    } else {
      next.add(skill.id);
      next.add(skill.source === "project" ? `project:${input.projectId}:${skill.name}` : skill.name);
    }

    this.#saveDisabledSkills(next);
    this._disabledSkillIds = next;
    this.reloadResources();
    return { success: true };
  }

  listExtensions(): readonly NormalizedResource[] {
    return [...this._cachedExtensions];
  }

  getReviewedExtensionPaths(): string[] {
    const bundled = this._cachedExtensions.find((resource) =>
      resource.source === "bundled" && resource.name === "narrative-domain-extension" && resource.pathRef
    );
    return bundled?.pathRef ? [bundled.pathRef] : [];
  }

  recordExtensionLoad(loadedPaths: readonly string[], errors: readonly { path: string; error: string }[]): void {
    const loaded = new Set(loadedPaths.map((path) => resolve(path)));
    this._cachedExtensions = this._cachedExtensions.map((resource) => {
      if (!resource.pathRef || resource.source !== "bundled") return resource;
      const failure = errors.find((error) => resolve(error.path) === resolve(resource.pathRef!));
      if (failure) return { ...resource, loadState: "error", diagnostics: [failure.error] };
      if (loaded.has(resolve(resource.pathRef))) return { ...resource, loadState: "loaded", diagnostics: [] };
      return resource;
    });
  }

  listMcpServers(): readonly McpServerConfig[] {
    return [...this._mcpServers];
  }

  saveMcpServer(server: McpServerConfig): McpServerConfig {
    if (!server.name || !server.name.trim()) {
      throw new Error("INVALID_MCP_CONFIG: MCP 服务名称不能为空。");
    }
    const idx = this._mcpServers.findIndex((s) => s.id === server.id);
    const updated: McpServerConfig = {
      ...server,
      id: server.id || `mcp-${Date.now()}`,
      lastStatus: "disconnected",
      toolsCount: undefined,
      discoveredReadTools: undefined,
      errorMessage: undefined
    };

    const next = [...this._mcpServers];
    if (idx >= 0) next[idx] = updated; else next.push(updated);
    this.#saveMcpServers(next);
    this._mcpServers = next;
    if (idx >= 0) void this.#disconnect(server.id);
    return updated;
  }

  deleteMcpServer(id: string): { success: boolean } {
    const next = this._mcpServers.filter((s) => s.id !== id);
    this.#saveMcpServers(next);
    this._mcpServers = next;
    void this.#disconnect(id);
    return { success: true };
  }

  toggleMcpServer(id: string, enabled: boolean): { success: boolean } {
    const idx = this._mcpServers.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new Error(`MCP_SERVER_NOT_FOUND: 未找到 ID 为 '${id}' 的 MCP 服务。`);
    }
    const current = this._mcpServers[idx]!;
    const next = [...this._mcpServers];
    next[idx] = { ...current, enabled };
    this.#saveMcpServers(next);
    this._mcpServers = next;
    if (!enabled) void this.#disconnect(id);
    return { success: true };
  }

  async testMcpServer(id: string): Promise<{ success: boolean; message: string; toolsCount?: number; readToolNames?: string[] }> {
    const srv = this._mcpServers.find((s) => s.id === id);
    if (!srv) {
      throw new Error(`MCP_SERVER_NOT_FOUND: 未找到 ID 为 '${id}' 的 MCP 服务。`);
    }
    // Configuration validation is not a protocol handshake.
    if (srv.transport === "http" && !srv.url) {
      return { success: false, message: "HTTP 传输模式必须提供有效的 URL" };
    }
    if (srv.transport === "stdio" && !srv.command) {
      return { success: false, message: "stdio 传输模式必须提供执行命令" };
    }
    try {
      const connection = await this.#connect(srv);
      const readToolNames = connection.tools.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name);
      this.#setMcpStatus(id, { lastStatus: "connected", toolsCount: connection.tools.length,
        discoveredReadTools: readToolNames, errorMessage: undefined });
      return { success: true, message: `已完成 MCP 握手并发现 ${connection.tools.length} 个工具`,
        toolsCount: connection.tools.length, readToolNames };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#setMcpStatus(id, { lastStatus: "error", toolsCount: undefined, errorMessage: message });
      return { success: false, message };
    }
  }

  async getResearchTools(projectId: string): Promise<ExternalReadTool[]> {
    const result: ExternalReadTool[] = [];
    for (const server of this._mcpServers) {
      if (!server.enabled || (server.scope === "project" && server.projectId !== projectId)) continue;
      try {
        const { client, tools } = await this.#connect(server);
        this.#setMcpStatus(server.id, { lastStatus: "connected", toolsCount: tools.length, errorMessage: undefined });
        for (const tool of tools) {
          // Annotation is not proof of safety, but no unannotated/write tool is model-callable.
          if (tool.annotations?.readOnlyHint !== true || !server.approvedReadTools?.includes(tool.name)) continue;
          const name = `mcp_${server.id.replace(/[^a-zA-Z0-9_]/g, "_")}_${tool.name.replace(/[^a-zA-Z0-9_]/g, "_")}`;
          result.push({
            name, description: tool.description ?? `Read ${tool.name} from ${server.name}`,
            inputSchema: tool.inputSchema as Record<string, unknown>, projectId,
            execute: async (args, signal) => {
              if (!this._mcpServers.some((current) => current.id === server.id && current.enabled &&
                (current.scope !== "project" || current.projectId === projectId))) throw new Error("MCP_SERVER_DISABLED");
              const response = await client.callTool({ name: tool.name, arguments: args }, { ...(signal ? { signal } : {}), timeout: 15000 });
              if (response.isError) throw new Error(`MCP_TOOL_FAILED: ${JSON.stringify(response.content)}`);
              return { serverId: server.id, tool: tool.name, content: response.content };
            }
          });
        }
      } catch (error) {
        this.#setMcpStatus(server.id, { lastStatus: "error", toolsCount: undefined,
          errorMessage: error instanceof Error ? error.message : String(error) });
      }
    }
    return result;
  }

  async close(): Promise<void> {
    await Promise.all([...this._mcpConnections.keys()].map((id) => this.#disconnect(id)));
  }

  async #disconnect(id: string): Promise<void> {
    const connection = this._mcpConnections.get(id);
    this._mcpConnections.delete(id);
    if (connection) await connection.client.close();
  }

  #setMcpStatus(id: string, status: Pick<McpServerConfig, "lastStatus" | "toolsCount" | "errorMessage"> & { discoveredReadTools?: readonly string[] }): void {
    // Handshake status is process-local, never a persisted proof of connection.
    this._mcpServers = this._mcpServers.map((server) => server.id === id ? { ...server, ...status } : server);
  }

  async #connect(server: McpServerConfig): Promise<{ client: Client; tools: Tool[] }> {
    const configKey = this.#connectionKey(server);
    const existing = this._mcpConnections.get(server.id);
    if (existing?.configKey === configKey) return existing;
    if (existing) await this.#disconnect(server.id);
    const client = new Client({ name: "zhiji-studio", version: "0.1.0" });
    try {
      const transport = server.transport === "stdio"
        ? new StdioClientTransport({ command: server.command!, args: [...(server.args ?? [])],
          ...(server.env ? { env: { ...process.env as Record<string, string>, ...server.env } } : {}),
          stderr: "ignore" })
        : new StreamableHTTPClientTransport(new URL(server.url!));
      await client.connect(transport, { timeout: 10000 });
      const { tools } = await client.listTools(undefined, { timeout: 10000 });
      const connection = { client, tools, configKey };
      this._mcpConnections.set(server.id, connection);
      return connection;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  reloadResources(): void {
    this.#loadConfig();
    this._resourceGeneration++;
    this._skillLoads.clear();
    const skills: NormalizedSkillResource[] = [];
    const skillRoots: Array<{ path: string; source: ResourceSource; scope: ResourceScope }> = [
      { path: join(this.#roots.bundledRoot, "skills"), source: "bundled", scope: "global" },
      { path: join(this.#roots.globalRoot, "skills"), source: "global", scope: "global" },
      ...this.#roots.projectRoots.map((path) => ({
        path: join(path, "skills"),
        source: "project" as const,
        scope: "project" as const
      }))
    ];

    for (const root of skillRoots) {
      if (!existsSync(root.path)) continue;
      const entries = readdirSync(root.path, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillFile = join(root.path, entry.name, "SKILL.md");
        if (!existsSync(skillFile)) continue;
        try {
          const content = readFileSync(skillFile, "utf-8");
          const { frontmatter, body } = parseSkillMarkdown(content);
          const name = String(frontmatter.name || entry.name);
          const description = String(frontmatter.description || "Pi 技能");
          const version = String(frontmatter.version || "1.0.0");
          const isDisabled = this._disabledSkillIds.has(entry.name) || this._disabledSkillIds.has(name);

          skills.push({
            id: `skill-${root.source}-${name}`,
            name,
            kind: "skill",
            description,
            source: root.source,
            scope: root.scope,
            version,
            pathRef: skillFile,
            enabled: !isDisabled,
            loadState: isDisabled ? "disabled" : "loaded",
            diagnostics: [],
            frontmatter,
            content: body,
            isReadOnly: root.source === "bundled"
          });
        } catch (err: any) {
          skills.push({
            id: `skill-${root.source}-${entry.name}`,
            name: entry.name,
            kind: "skill",
            description: "解析失败的技能",
            source: root.source,
            scope: root.scope,
            version: "0.0.0",
            pathRef: skillFile,
            enabled: false,
            loadState: "error",
            diagnostics: [err?.message || "SKILL.md 读取或解析失败"]
          });
        }
      }
    }

    this._cachedSkills = skills;

    const extensions: NormalizedResource[] = [];
    const extensionRoots = [
      { path: join(this.#roots.bundledRoot, "extensions"), source: "bundled" as const, scope: "global" as const },
      { path: join(this.#roots.globalRoot, "extensions"), source: "global" as const, scope: "global" as const },
      ...this.#roots.projectRoots.map((path) => ({
        path: join(path, "extensions"),
        source: "project" as const,
        scope: "project" as const
      }))
    ];

    for (const root of extensionRoots) {
      if (!existsSync(root.path)) continue;
      for (const entry of readdirSync(root.path, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.(m?js|ts)$/.test(entry.name)) continue;
        const name = entry.name.replace(/\.(m?js|ts)$/, "");
        extensions.push({
          id: `ext-${root.source}-${name}`,
          name,
          kind: "extension",
          source: root.source,
          scope: root.scope,
          version: "1.0.0",
          description: `Pi extension (${root.source}): ${entry.name}`,
          pathRef: join(root.path, entry.name),
          enabled: true,
          loadState: "pending",
          diagnostics: ["当前 Pi 执行环境禁用 Extension（noExtensions）；文件已发现但未加载执行。"]
        });
      }
    }
    this._cachedExtensions = extensions;
  }
}
