import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  OperationProvenanceView,
  Actor,
  LogicalRole,
  PromptDefinition,
  PromptLayerKind,
  PromptRevision,
  PromptRevisionStatus,
  ResolvedPromptBundle
} from "@narrative-os/contracts";

export const RUNTIME_INJECTION_REQUIRED_VARIABLES = [
  "role", "task", "projectId", "branchId", "boundary", "canonRevisionId",
  "designRevisionId", "planRevisionId", "pov", "contextProfile", "allowedCapabilities", "expectedOutput"
] as const;

const ROLES: readonly LogicalRole[] = ["RESEARCHER", "ARCHITECT", "PLANNER", "WRITER", "EXTRACTOR", "CRITIC", "REVISION_ANALYST", "DIRECTOR_ROUTER"];

export const DEFAULT_TASK_TEMPLATES: readonly DefaultPromptSeed[] = [
  {
    promptKey: "planner.propose_plan_change",
    layerKind: "TASK_TEMPLATE",
    role: "PLANNER",
    content: "根据上下文规划全书大纲、分卷和剧情线。必须通过 plan_propose_change 提交结构化变动，不得输出空变动或仅有自然语言描述的假提案。"
  },
  {
    promptKey: "planner.propose_chapter_contract",
    layerKind: "TASK_TEMPLATE",
    role: "PLANNER",
    content: "为指定章节设计明确的 ChapterContract（包含目标、POV、活跃情节点与前置依赖）。必须调用 plan_propose_change 提交新增或更新的章节契约。"
  },
  {
    promptKey: "planner.replan_affected_region",
    layerKind: "TASK_TEMPLATE",
    role: "PLANNER",
    content: "针对叙事偏离或 Retcon 影响区域进行局部重规划，保持未受影响区域不变。通过 plan_propose_change 提交最小必要修改集。"
  },
  {
    promptKey: "architect.propose_design_change",
    layerKind: "TASK_TEMPLATE",
    role: "ARCHITECT",
    content: "负责世界观、人物设定或秘密的结构化设计变更。必须通过 design_propose_change 提交包含新增、修改或移除条目的 DesignChangeSet。"
  },
  {
    promptKey: "architect.analyze_design_conflict",
    layerKind: "TASK_TEMPLATE",
    role: "ARCHITECT",
    content: "分析现有设定与正典事实之间的潜在冲突或逻辑矛盾，指出受影响设定工件并提供消解冲突的设计备选方案。"
  }
];

export function promptDefinitions(): readonly PromptDefinition[] {
  return [
    { promptKey: "base-system", layerKind: "BASE_SYSTEM", displayName: "Base System", requiredVariables: [] },
    ...ROLES.map((role) => ({ promptKey: `role-${role.toLowerCase()}`, layerKind: "ROLE_OVERLAY" as const, role, displayName: role, requiredVariables: [] })),
    { promptKey: "runtime-injection", layerKind: "RUNTIME_INJECTION_TEMPLATE", displayName: "Runtime Injection", requiredVariables: RUNTIME_INJECTION_REQUIRED_VARIABLES },
    ...DEFAULT_TASK_TEMPLATES.map((t) => ({ promptKey: t.promptKey, layerKind: "TASK_TEMPLATE" as const, role: t.role, displayName: t.promptKey, requiredVariables: [] }))
  ];
}

export interface DefaultPromptSeed {
  readonly promptKey: string;
  readonly layerKind: PromptLayerKind;
  readonly role?: LogicalRole | null | undefined;
  readonly content: string;
  readonly requiredVariables?: readonly string[] | undefined;
}

function digest(content: string): string { return createHash("sha256").update(content, "utf8").digest("hex"); }
function hasPlaceholders(content: string, required: readonly string[]): boolean {
  return required.every((name) => content.includes(`{{${name}}}`));
}

export class SqlitePromptStore {
  #db: DatabaseSync;
  constructor(db: DatabaseSync) { this.#db = db; }

  seedDefaults(seeds: readonly DefaultPromptSeed[]): void {
    const actor: Actor = { kind: "agent", id: "narrative-os-defaults" };
    const allSeeds = [...seeds];
    for (const def of DEFAULT_TASK_TEMPLATES) {
      if (!allSeeds.some((s) => s.promptKey === def.promptKey)) {
        allSeeds.push(def);
      }
    }
    for (const seed of allSeeds) {
      const found = this.#db.prepare("SELECT prompt_revision_id FROM prompt_revisions WHERE prompt_key = ? LIMIT 1").get(seed.promptKey) as { prompt_revision_id?: string } | undefined;
      if (found) continue;
      const revision = this.createRevision({ ...seed, createdBy: actor });
      this.activate(revision.promptRevisionId);
    }
  }

  listDefinitions(): readonly PromptDefinition[] { return promptDefinitions(); }
  listRevisions(promptKey?: string): readonly PromptRevision[] {
    const rows = promptKey
      ? this.#db.prepare("SELECT * FROM prompt_revisions WHERE prompt_key = ? ORDER BY version DESC").all(promptKey)
      : this.#db.prepare("SELECT * FROM prompt_revisions ORDER BY prompt_key, version DESC").all();
    return (rows as any[]).map((row) => this.#map(row));
  }
  getRevision(id: string): PromptRevision | null {
    const row = this.#db.prepare("SELECT * FROM prompt_revisions WHERE prompt_revision_id = ?").get(id) as any;
    return row ? this.#map(row) : null;
  }
  getActive(promptKey: string): PromptRevision | null {
    const row = this.#db.prepare(`SELECT r.* FROM prompt_active_heads h JOIN prompt_revisions r ON r.prompt_revision_id = h.active_revision_id WHERE h.prompt_key = ?`).get(promptKey) as any;
    return row ? this.#map(row) : null;
  }
  createRevision(input: { promptKey: string; layerKind: PromptLayerKind; role?: LogicalRole | null | undefined; content: string; parentRevisionId?: string | null | undefined; requiredVariables?: readonly string[] | undefined; createdBy: Actor }): PromptRevision {
    const required = input.requiredVariables ?? (input.layerKind === "RUNTIME_INJECTION_TEMPLATE" ? RUNTIME_INJECTION_REQUIRED_VARIABLES : []);
    const versionRow = this.#db.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM prompt_revisions WHERE prompt_key = ?").get(input.promptKey) as { version: number };
    const revision: PromptRevision = { promptRevisionId: randomUUID(), promptKey: input.promptKey, layerKind: input.layerKind, ...(input.role !== undefined ? { role: input.role } : {}), version: Number(versionRow.version) + 1, content: input.content, status: "DRAFT", ...(input.parentRevisionId !== undefined ? { parentRevisionId: input.parentRevisionId } : {}), digest: digest(input.content), requiredVariables: [...required], createdBy: input.createdBy, createdAt: Date.now() };
    this.#db.prepare(`INSERT INTO prompt_revisions(prompt_revision_id,prompt_key,layer_kind,role,version,content,digest,required_variables_json,status,parent_revision_id,created_by_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(revision.promptRevisionId, revision.promptKey, revision.layerKind, revision.role ?? null, revision.version, revision.content, revision.digest, JSON.stringify(revision.requiredVariables), revision.status, revision.parentRevisionId ?? null, JSON.stringify(revision.createdBy), revision.createdAt);
    return revision;
  }
  activate(id: string): PromptRevision {
    const revision = this.getRevision(id);
    if (!revision) throw new Error(`Prompt revision ${id} not found`);
    if (revision.layerKind === "RUNTIME_INJECTION_TEMPLATE" && !hasPlaceholders(revision.content, revision.requiredVariables)) throw new Error(`Runtime injection prompt must retain required variables: ${revision.requiredVariables.join(", ")}`);
    const now = Date.now();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db.prepare("UPDATE prompt_revisions SET status = 'ARCHIVED' WHERE prompt_key = ? AND status = 'ACTIVE' AND prompt_revision_id <> ?").run(revision.promptKey, id);
      this.#db.prepare("UPDATE prompt_revisions SET status = 'ACTIVE' WHERE prompt_revision_id = ?").run(id);
      this.#db.prepare("INSERT INTO prompt_active_heads(prompt_key,active_revision_id,updated_at) VALUES(?,?,?) ON CONFLICT(prompt_key) DO UPDATE SET active_revision_id=excluded.active_revision_id, updated_at=excluded.updated_at").run(revision.promptKey, id, now);
      this.#db.exec("COMMIT");
    } catch (error) { try { this.#db.exec("ROLLBACK"); } catch {} throw error; }
    return this.getRevision(id)!;
  }
  archive(id: string): PromptRevision {
    const revision = this.getRevision(id); if (!revision) throw new Error(`Prompt revision ${id} not found`);
    if (this.getActive(revision.promptKey)?.promptRevisionId === id) throw new Error("Active prompt revision cannot be archived; activate another revision first");
    this.#db.prepare("UPDATE prompt_revisions SET status = 'ARCHIVED' WHERE prompt_revision_id = ?").run(id);
    return this.getRevision(id)!;
  }
  restoreDefault(promptKey: string): PromptRevision {
    const row = this.#db.prepare("SELECT prompt_revision_id FROM prompt_revisions WHERE prompt_key = ? ORDER BY version ASC LIMIT 1").get(promptKey) as { prompt_revision_id?: string } | undefined;
    if (!row?.prompt_revision_id) throw new Error(`No default prompt for ${promptKey}`);
    return this.activate(row.prompt_revision_id);
  }
  resolveBundle(role: LogicalRole, taskTemplateKey?: string): ResolvedPromptBundle {
    const base = this.getActive("base-system");
    const overlay = this.getActive(`role-${role.toLowerCase()}`);
    const runtimeTemplate = this.getActive("runtime-injection");
    if (!base || !overlay || !runtimeTemplate) throw new Error(`Prompt registry is incomplete for role ${role}`);

    let taskTemplate: PromptRevision | null = null;
    if (taskTemplateKey) {
      taskTemplate = this.getActive(taskTemplateKey) ?? this.getActive(`task-${taskTemplateKey}`);
    }

    const ref = {
      baseRevisionId: base.promptRevisionId,
      roleRevisionId: overlay.promptRevisionId,
      runtimeTemplateRevisionId: runtimeTemplate.promptRevisionId,
      ...(taskTemplate ? { taskTemplateRevisionId: taskTemplate.promptRevisionId } : {})
    };
    const digests = [base.digest, overlay.digest, runtimeTemplate.digest];
    if (taskTemplate) {
      digests.push(taskTemplate.digest);
    }
    return {
      ref,
      base,
      role: overlay,
      runtimeTemplate,
      ...(taskTemplate ? { taskTemplate } : {}),
      digest: digest(digests.join(":"))
    };
  }
  getOperationProvenance(operationId: string): OperationProvenanceView | null {
    const row = this.#db.prepare("SELECT * FROM agent_run_provenance WHERE operation_id = ?").get(operationId) as any;
    if (!row) return null;
    let promptBundle: OperationProvenanceView["promptBundle"] = null;
    if (row.prompt_bundle_json) {
      try { promptBundle = JSON.parse(row.prompt_bundle_json); } catch { promptBundle = null; }
    }
    return {
      operationId: row.operation_id,
      modelProfileId: row.model_profile_id ?? null,
      providerId: row.provider_id ?? null,
      modelId: row.model_id ?? null,
      promptBundle,
      promptDigest: row.prompt_digest ?? null,
      contextFingerprint: row.context_fingerprint ?? null,
      createdAt: Number(row.created_at)
    };
  }
  saveOperationProvenance(input: { operationId: string; modelProfileId?: string | null | undefined; providerId?: string | null | undefined; modelId?: string | null | undefined; bundle: ResolvedPromptBundle; contextFingerprint?: string | null | undefined }): void {
    this.#db.prepare("INSERT OR REPLACE INTO agent_run_provenance(operation_id,model_profile_id,provider_id,model_id,prompt_bundle_json,prompt_digest,context_fingerprint,created_at) VALUES(?,?,?,?,?,?,?,?)").run(input.operationId, input.modelProfileId ?? null, input.providerId ?? null, input.modelId ?? null, JSON.stringify(input.bundle.ref), input.bundle.digest, input.contextFingerprint ?? null, Date.now());
  }
  #map(row: any): PromptRevision { return { promptRevisionId: row.prompt_revision_id, promptKey: row.prompt_key, layerKind: row.layer_kind, ...(row.role ? { role: row.role as LogicalRole } : {}), version: Number(row.version), content: row.content, status: row.status as PromptRevisionStatus, ...(row.parent_revision_id ? { parentRevisionId: row.parent_revision_id } : {}), digest: row.digest, requiredVariables: JSON.parse(row.required_variables_json), createdBy: JSON.parse(row.created_by_json), createdAt: Number(row.created_at) }; }
}

