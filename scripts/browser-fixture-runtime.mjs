import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRuntime, RuntimeHttpServer } from "../apps/runtime/dist/index.js";
import { MockModelProvider } from "../packages/agent-adapter/dist/index.js";

// T3：fixture 进程侧的启动里程碑，用于区分 F-23 式启动超时发生在哪一阶段。
// 追加写入 NARRATIVE_ACCEPTANCE_RUN_DIR/startup-log.jsonl（与 launcher 同一证据文件）。
function startupMilestone(event, fields = {}) {
  const runDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
  const line = JSON.stringify({ event, at: new Date().toISOString(), pid: process.pid, ...fields });
  console.log(`[Fixture][T3] ${line}`);
  if (!runDir) return;
  try { appendFileSync(resolve(runDir, "startup-log.jsonl"), `${line}\n`); } catch { /* 证据目录不可写时不阻塞 */ }
}

// BROWSER FIXTURE v2 —— T2 修改点：
// 1. 仅替换模型输出，不对真实模型质量作任何结论。
// 2. 绑定规则：在 providerFactory.getProvider() 被调用（即任务 Runtime 创建、
//    任务绑定刚落库为 ACTIVE）的时点捕获当前 taskId/sessionId，而不是在
//    每次模型调用时“查全库最新 ACTIVE”。handler 内对 binding.mode/role 与
//    本次调用（toolChoice/systemPrompt）做交叉校验，绑定错配立即抛错。
// 3. 响应覆盖：WORLD_BUILDING_STRUCTURING（design_propose_change）、
//    OUTLINE_GENERATION/CHAPTER_PLANNING（plan_propose_change，20 章）、
//    MANUSCRIPT_REWRITE（manuscript_patch_propose）、CHAPTER_AUDIT
//    （EXTRACTOR 语义提取 JSON，空数组 + PARTIAL，缺证据宁可留空）、
//    RESEARCHER（研究读取工具调用 + 汇总文本）。
export const FIXTURE_VERSION = "narrative-browser-fixture-v2";

startupMilestone("fixture_process_start", { fixtureVersion: FIXTURE_VERSION });

const dataDir = resolve(process.env.NARRATIVE_DATA_DIR ?? "");
if (process.env.NARRATIVE_BROWSER_MODEL_FIXTURE !== "1" ||
    !dataDir.includes("acceptance-evidence") ||
    dataDir !== resolve(process.env.NARRATIVE_ACCEPTANCE_DATA_DIR ?? "")) {
  throw new Error("BROWSER_FIXTURE_REQUIRES_EXPLICIT_ACCEPTANCE_DATA_DIR");
}
const runtimePort = Number.parseInt(process.env.NARRATIVE_RUNTIME_PORT ?? "8787", 10);
const allowedOrigins = (process.env.NARRATIVE_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
const runtime = await createRuntime({
  dataDir,
  bootstrapCapability: process.env.NARRATIVE_BOOTSTRAP_CAPABILITY || randomBytes(24).toString("base64url"),
  ...(allowedOrigins.length > 0 ? { allowedOrigins } : {})
});
startupMilestone("fixture_runtime_created", { dataDir });
const fixture = new MockModelProvider("browser-fixture", FIXTURE_VERSION);
const db = new DatabaseSync(resolve(dataDir, "narrative.db"), { readOnly: true });

// ---- 绑定捕获（getProvider 时点） ----
let currentBinding = null;
function captureActiveBinding() {
  const row = db.prepare("SELECT task_id, binding_json FROM pi_task_bindings WHERE state = 'ACTIVE' ORDER BY created_at DESC LIMIT 1").get();
  if (!row) { currentBinding = null; return; }
  const binding = JSON.parse(row.binding_json);
  // 交叉校验：任务工作目录必须存在，证明该 ACTIVE 绑定属于本次启动的任务执行。
  if (!existsSync(resolve(dataDir, "tasks", row.task_id))) { currentBinding = null; return; }
  currentBinding = binding;
}

const TOOL_FOR_MODE = {
  design_propose_change: "WORLD_BUILDING_STRUCTURING",
  plan_propose_change: "OUTLINE_GENERATION",
  manuscript_patch_propose: "MANUSCRIPT_REWRITE"
};

function requireBinding(expectedMode) {
  if (!currentBinding) throw new Error(`BROWSER_FIXTURE_BINDING_MISSING: expected mode ${expectedMode}`);
  if (currentBinding.mode !== expectedMode) {
    throw new Error(`BROWSER_FIXTURE_BINDING_MISMATCH: captured taskId=${currentBinding.taskId} mode=${currentBinding.mode}, expected ${expectedMode}`);
  }
  return currentBinding;
}

// ---- 确定性响应构造 ----
function designArgs(binding) {
  return {
    projectId: binding.projectId,
    branchId: binding.branchId,
    baseRevisionId: binding.baseRevisions.designRevisionId,
    changeSet: {
      baseRevisionId: binding.baseRevisions.designRevisionId,
      added: [{
        id: `fixture-rule-${binding.taskId}`,
        name: "第一章揭露边界",
        domain: "WORLD_RULE",
        naturalLanguageDesc: "第一章先不揭露幕后原因；这是待作者审阅的设定候选。",
        structuredPayload: binding.input.attachmentIds?.length
          ? { sourceAttachmentId: binding.input.attachmentIds[0], sourceKind: "ATTACHMENT", sourceQuote: "不要第一章解释实验计划" }
          : {},
        constraints: []
      }],
      updated: [], removed: []
    }
  };
}

function planArgs(binding) {
  const arcId = `arc-fixture-${binding.taskId}`;
  const nodeIds = [`pn-fixture-${binding.taskId}-1`, `pn-fixture-${binding.taskId}-2`];
  const contracts = Array.from({ length: 20 }, (_, index) => {
    const chapterNumber = index + 1;
    return {
      id: `fixture-ch-${binding.taskId}-${String(chapterNumber).padStart(2, "0")}`,
      chapterNumber,
      primaryArcId: arcId,
      supportingArcIds: [],
      plotNodeIds: [nodeIds[chapterNumber % 2]],
      chapterGoal: `fixture 第 ${chapterNumber} 章目标：推进而不剧透幕后真相（待作者审阅）`,
      progressionAmount: 0.05,
      stoppingPoint: `fixture 第 ${chapterNumber} 章承接悬念（待作者审阅）`,
      scenes: []
    };
  });
  return {
    projectId: binding.projectId,
    branchId: binding.branchId,
    baseRevisionId: binding.baseRevisions.planRevisionId,
    changeSet: {
      bookContract: { title: "fixture 大纲候选（待作者审阅）", premise: "fixture", theme: "fixture" },
      addedVolumes: [],
      addedArcs: [{
        id: arcId,
        arcType: "MAIN",
        title: "fixture 主线",
        goal: "fixture 主线目标（待作者审阅）",
        entryConditions: [],
        exitConditions: [],
        entityIds: [],
        plotNodeIds: nodeIds,
        status: "PLANNED"
      }],
      addedPlotNodes: nodeIds.map((id, index) => ({
        id,
        arcId,
        title: `fixture 节点 ${index + 1}`,
        intent: "fixture 推进意图（待作者审阅）",
        preconditions: [],
        expectedEffects: [],
        requiredOutcomes: [],
        forbiddenOutcomes: [],
        dependencies: index === 0 ? [] : [nodeIds[0]],
        unlocks: []
      })),
      addedChapterContracts: contracts
    }
  };
}

function manuscriptArgs(binding) {
  const selection = binding.input.selection;
  return {
    targetDraftId: binding.target.objectId,
    baseSnapshotId: binding.input.primarySnapshotId,
    baseWorkingVersion: binding.target.expectedWorkingVersion,
    edits: selection ? [{
      kind: "REPLACE_RANGE", startOffset: selection.startOffset, endOffset: selection.endOffset,
      expectedTextHash: selection.selectedTextHash, replacement: "守灯人抬头望向城门，灯仍未亮。"
    }] : [{
      kind: "REPLACE_WHOLE",
      replacement: "林默推开石门，廊道尽头的风裹着淡淡硫磺味迎面吹来。他握紧腰间短刃。"
    }]
  };
}

// EXTRACTOR 语义提取：空数组 + PARTIAL 是协议允许的确定性输出；
// 引文若能在正文中恰好出现一次，则附一个实体候选用于纠正 UI 展示。
const AUDIT_QUOTE = "守灯人走到了城门前面，抬头看见了一盏没有点亮的灯。";
function auditExtractionJson(binding, lastMessageText) {
  const knowledgeQuote = "知识测试作者角色原先不知自己在哪里，读信后确认自己位于西园。";
  if (lastMessageText.includes(knowledgeQuote)) {
    const holder = runtime.kernel.getReadBoundary().listEntities({ projectId: binding.projectId, branchId: binding.branchId }).find(item => item.displayName === "知识测试作者角色");
    if (!holder) throw new Error("KNOWLEDGE_BROWSER_ENTITY_MISSING");
    return JSON.stringify({ schemaVersion: "semantic-ir-v1", recipeVersion: "model-extractor-v2", coverage: "PARTIAL", entities: [], claims: [], events: [],
      propositions: [{ propositionId: "browser-local-proposition", subject: { kind: "ENTITY", entityId: holder.id }, predicateId: "location.at", object: { kind: "VALUE", value: "西园" }, canonicalText: "知识测试作者角色位于西园" }],
      knowledgeChanges: [{ candidateId: "browser-knowledge", characterEntityId: holder.id, propositionId: "browser-local-proposition", fromState: "UNKNOWN", toState: "KNOWS", channel: "READ",
        boundary: { kind: "CHAPTER", chapterId: binding.target.objectId }, sourceSpans: [{ quotedText: knowledgeQuote }] }] });
  }
  const quoted = lastMessageText.includes(AUDIT_QUOTE) ? AUDIT_QUOTE : null;
  const interpretation = {
    schemaVersion: "semantic-ir-v1",
    recipeVersion: "model-extractor-v2",
    coverage: "PARTIAL",
    entities: quoted ? [{
      candidateId: `fixture-ent-${binding.taskId}`,
      mentionText: "守灯人",
      proposedType: "Character",
      sourceSpan: { quotedText: quoted },
      resolution: { status: "NEW", proposedName: "守灯人" }
    }] : [],
    claims: [], events: [], knowledgeChanges: [], propositions: []
  };
  return JSON.stringify(interpretation, null, 2);
}

fixture.setDynamicHandler((_systemPrompt, messages, tools, toolChoice) => {
  const systemPrompt = _systemPrompt ?? "";
  const lastText = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const content = messages[i]?.content;
      const text = Array.isArray(content)
        ? content.filter((part) => part?.type === "text").map((part) => part.text).join("\n")
        : typeof content === "string" ? content : "";
      if (text.trim()) return text;
    }
    return "";
  })();

  // 1. 强制工具调用路径（正式任务的交付校验重试轮）
  if (toolChoice) {
    const forcedMode = TOOL_FOR_MODE[toolChoice.name];
    if (!forcedMode) throw new Error(`BROWSER_FIXTURE_UNSUPPORTED_TOOL_CHOICE:${toolChoice.name}`);
    const binding = requireBinding(forcedMode);
    const args = toolChoice.name === "design_propose_change" ? designArgs(binding)
      : toolChoice.name === "plan_propose_change" ? planArgs(binding)
      : manuscriptArgs(binding);
    return { message: { role: "assistant", content: "", toolCalls: [{
      id: `fixture-call-${binding.taskId}`,
      name: toolChoice.name,
      arguments: args
    }] } };
  }

  // 2. EXTRACTOR 章节审计（FULL 审计的语义提取调用）
  if (systemPrompt.includes("ActiveRole=EXTRACTOR") || systemPrompt.includes("Narrative OS semantic extraction")) {
    requireBinding("CHAPTER_AUDIT");
    return { message: { role: "assistant", content: auditExtractionJson(currentBinding, lastText) } };
  }

  // 3. RESEARCHER 研究任务：先发起一次读取工具调用，拿到结果后给汇总文本
  if (systemPrompt.includes("ActiveRole=RESEARCHER")) {
    const mcpTool = (tools ?? []).map((tool) => tool?.name ?? tool)
      .find((name) => typeof name === "string" && name.startsWith("mcp_"));
    if (mcpTool) {
      const alreadyRead = messages.some((message) =>
        message?.role === "toolResult" || message?.role === "tool");
      if (!alreadyRead) {
        const binding = currentBinding;
        return { message: { role: "assistant", content: "", toolCalls: [{
          id: `fixture-research-${binding?.taskId ?? "no-task"}`,
          name: mcpTool,
          arguments: { path: process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD ?? "input.md" }
        }] } };
      }
      return { message: { role: "assistant", content: "已读取参考资料并完成整理（fixture 确定性响应）：以上内容仅作引用来源，未写入任何权威层。" } };
    }
    return { message: { role: "assistant", content: "研究汇总（fixture 确定性响应）：未发现可用的外部读取工具，仅基于当前可见上下文整理，不写入权威层。" } };
  }

  // 4. 讨论与其它无契约调用
  return { message: { role: "assistant", content: "我已按当前作品上下文处理；请审阅候选后再应用。" } };
});

// 在每次 provider 解析（任务 Runtime 创建）时捕获当前 ACTIVE 绑定。
// 关键：无论原 factory 返回什么，浏览器 fixture 模式一律返回 fixture 实例；
// 绝不能透传 originalGetProvider 的结果（那会命中真实 DeepSeek profile）。
const originalGetProvider = runtime.providerFactory.getProvider.bind(runtime.providerFactory);
runtime.providerFactory.getProvider = async (...args) => {
  void originalGetProvider; // 保留引用仅为兼容签名；结果不被使用
  captureActiveBinding();
  if (process.env.NARRATIVE_OPTIMIZATION_BROWSER === "1") {
    const binding = currentBinding;
    return { providerId: fixture.providerId, modelId: fixture.modelId, generate: async (...input) => {
      if (binding?.mode === "CHAPTER_AUDIT" && input[1].some((message) => message.content.includes("CANCEL_FIXTURE"))) {
        if (process.env.NARRATIVE_ACCEPTANCE_RUN_DIR) writeFileSync(resolve(process.env.NARRATIVE_ACCEPTANCE_RUN_DIR, `${binding.taskId}.model-ready`), "ready");
        const signal = input[3];
        await new Promise((resolveWait, reject) => {
          const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolveWait(); }, 30000);
          const onAbort = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); reject(new Error("fixture model aborted")); };
          signal?.addEventListener("abort", onAbort, { once: true });
          if (signal?.aborted) onAbort();
        });
      }
      return fixture.generate(...input);
    } };
  }
  return fixture;
};

const server = new RuntimeHttpServer({ runtime, port: runtimePort, host: "127.0.0.1" });
await server.start();
startupMilestone("fixture_server_started", { port: runtimePort });
console.log(`BROWSER_MODEL_FIXTURE_ACTIVE:${FIXTURE_VERSION}:${dataDir}`);
const shutdown = async () => { await server.stop(); db.close(); await runtime.close(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
