import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, copyFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { createRuntime } from "../apps/runtime/dist/index.js";
import { MODEL_EXTRACTION_RECIPE_VERSION, MockModelProvider } from "../packages/agent-adapter/dist/index.js";
import { computeWorkingTextHash, PREDICATE_REGISTRY_VERSION } from "../packages/contracts/dist/index.js";
import { scoreCase, aggregateScores, SEMANTIC_QUALITY_SCORER_VERSION } from "../tests/helpers/semantic-quality-scorer.ts";

const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, args) => {
  if (value.startsWith("--")) pairs.push([value.slice(2), args[index + 1]]); return pairs;
}, []));
const mode = options.mode;
if (!["fixture", "model"].includes(mode)) throw new Error("--mode fixture|model required");
if (!options.dataset || !options.output) throw new Error("--dataset and --output required");
if (mode === "model" && (!options["config-data-dir"] || !options["max-cases"] || !options["max-model-calls"])) {
  throw new Error("model mode requires existing --config-data-dir, --max-cases and --max-model-calls budget");
}
const corpus = readFileSync(resolve(options.dataset), "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
const maxCases = Number(options["max-cases"] ?? corpus.length), maxCalls = Number(options["max-model-calls"] ?? corpus.length * 2);
if (!Number.isInteger(maxCases) || maxCases < 1 || !Number.isInteger(maxCalls) || maxCalls < 1) throw new Error("invalid budget");
const cases = corpus.slice(0, maxCases);
const output = resolve(options.output);
mkdirSync(output, { recursive: true });
if (existsSync(join(output, "metrics.json"))) throw new Error("OUTPUT_ALREADY_EXISTS: use a fresh run directory");
const dataDir = mkdtempSync(join(tmpdir(), "narrative-semantic-evaluation-"));
const credentials = ["settings.json", "credentials.vault", ".vault.key"];
if (mode === "model") {
  const source = resolve(options["config-data-dir"]);
  for (const name of credentials) if (existsSync(join(source, name))) copyFileSync(join(source, name), join(dataDir, name));
}
const runtime = await createRuntime({ dataDir });
const scores = [], outcomes = [];
let modelCalls = 0;
const startedAt = new Date().toISOString();
try {
  const profile = mode === "model" ? options["model-profile"] ? await runtime.settings.getProfile(options["model-profile"]) : await runtime.settings.getActiveProfile() : null;
  const provider = mode === "model" ? await runtime.providerFactory.getProvider(profile?.id) : null;
  const identity = provider ? { profileId: profile.id, provider: provider.providerId, model: provider.modelId, configurationFingerprint: provider.configurationFingerprint } : { model: "fixture-from-gold-protocol-control" };
  const skill = runtime.piResourceService.getSkill("chapter-audit");
  const skillHash = createHash("sha256").update(skill.rawContent).digest("hex");
  for (const test of cases) {
    const scope = { projectId: `quality-${test.caseId}`, branchId: "main" };
    if (options["chapter-catalog"] === "dataset") {
      for (const [index, chapterId] of [...new Set(corpus.map(item => item.chapterId))].entries()) {
        runtime.narrativeStore.registerChapterOrder({ ...scope, chapterId, narrativeOrder: index + 1, createdAt: Date.now() });
      }
    }
    const toRuntime = {}, toGold = {};
    for (const [name, key] of Object.entries(test.entityBindings)) {
      if (toRuntime[key]) continue;
      const entity = runtime.kernel.createEntity({ ...scope, type: key === "item" ? "Item" : "Character", displayName: name,
        actor: { kind: "user", id: "quality-evaluator" }, operationId: `${test.caseId}-${key}` });
      toRuntime[key] = entity.id; toGold[entity.id] = key;
    }
    const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER",
      focusedObjectId: test.chapterId, baseRevisions: { canonRevisionId: null, sourceRevisionId: null, designRevisionId: null, planRevisionId: null },
      structuredState: { content: test.text } });
    const request = { ...scope, chapterId: test.chapterId, mode: "FULL", draftSnapshotId: snapshot.snapshotId,
      draftContentHash: snapshot.contentHash, draftTextHash: computeWorkingTextHash(test.text), draftWorkingVersion: snapshot.workingVersion,
      baseRevisions: snapshot.baseRevisions, includeSoftDiagnostics: true };
    const calls = [], begin = performance.now();
    const base = provider ?? new MockModelProvider().setDynamicHandler(() => ({ message: { role: "assistant", content: JSON.stringify(fixtureResponse(test, toRuntime)) } }));
    // Only generate is exposed: this wrapper captures every original/repair request,
    // while production Pi/validator/audit remains the actual path under test.
    runtime.providerFactory.getProvider = async () => ({ providerId: base.providerId, modelId: base.modelId,
      configurationFingerprint: base.configurationFingerprint,
      generate: async (...args) => {
        if (modelCalls >= maxCalls) throw new Error("EVALUATION_MODEL_CALL_BUDGET_EXHAUSTED");
        modelCalls++;
        const at = performance.now();
        const call = { systemPrompt: args[0], messages: args[1], responseFormat: args[4], startedAt: new Date().toISOString() };
        calls.push(call);
        try {
          const response = await base.generate(...args);
          call.response = response; call.durationMs = performance.now() - at;
          return response;
        } catch (error) { call.error = error.message; call.durationMs = performance.now() - at; throw error; }
      }
    });
    const session = runtime.piSessionService.createSession({ ...scope, defaultRole: "EXTRACTOR", modelProfileId: profile?.id });
    const timer = setTimeout(() => { void runtime.piSessionService.abort(session.sessionId); }, Number(options["timeout-ms"] ?? 180000));
    let outcome;
    try {
      const report = await runtime.piSessionService.runChapterAudit(request, profile?.id, session.sessionId);
      const scored = scoreCase(test, report.interpretation, toGold);
      scores.push(scored);
      outcome = { caseId: test.caseId, status: "COMPLETED", durationMs: performance.now() - begin, calls: calls.length,
        repairAttempts: Math.max(0, calls.length - 1), report, scored, canonRevisions: Number(runtime.narrativeStore.getActiveNarrativeRevision(scope) !== null) };
    } catch (error) {
      // Failed extraction has zero recall, not exclusion from quality denominators.
      const scored = scoreCase(test, { entities: [], claims: [], events: [], knowledgeChanges: [], propositions: [], coverage: "PARTIAL",
        schemaVersion: "semantic-ir-v1", recipeVersion: MODEL_EXTRACTION_RECIPE_VERSION }, toGold);
      scores.push(scored);
      outcome = { caseId: test.caseId, status: "FAILED", error: error.message, durationMs: performance.now() - begin, calls: calls.length,
        repairAttempts: Math.max(0, calls.length - 1), scored, canonRevisions: Number(runtime.narrativeStore.getActiveNarrativeRevision(scope) !== null) };
    } finally { clearTimeout(timer); await runtime.piSessionService.close(session.sessionId); }
    outcomes.push(outcome);
    writeFileSync(join(output, `${test.caseId}.json`), JSON.stringify({ ...outcome, entityBindings: toGold, calls }, null, 2));
    console.log(`${test.caseId}: ${outcome.status} (${calls.length} calls, ${Math.round(outcome.durationMs)}ms)`);
  }
  const usage = outcomes.reduce((sum, row) => {
    const raw = JSON.parse(readFileSync(join(output, `${row.caseId}.json`), "utf8"));
    for (const call of raw.calls) { sum.inputTokens += call.response?.usage?.inputTokens ?? 0; sum.outputTokens += call.response?.usage?.outputTokens ?? 0;
      if (!call.response?.usage) sum.missingUsageCalls++; }
    return sum;
  }, { inputTokens: 0, outputTokens: 0, missingUsageCalls: 0 });
  const metrics = { mode, identity, startedAt, finishedAt: new Date().toISOString(), scorerVersion: SEMANTIC_QUALITY_SCORER_VERSION,
    datasetHash: createHash("sha256").update(readFileSync(resolve(options.dataset))).digest("hex"),
    recipe: MODEL_EXTRACTION_RECIPE_VERSION, predicateRegistry: PREDICATE_REGISTRY_VERSION, skillHash, budget: { maxCases, maxCalls }, modelCalls, usage,
    failures: outcomes.filter((row) => row.status === "FAILED").map(({ caseId, error }) => ({ caseId, error })),
    repairs: outcomes.reduce((sum, row) => sum + row.repairAttempts, 0),
    unsafeCanonAcceptance: outcomes.reduce((sum, row) => sum + row.canonRevisions, 0), totalDurationMs: outcomes.reduce((sum, row) => sum + row.durationMs, 0),
    overall: aggregateScores(scores), byTag: Object.fromEntries([...new Set(cases.flatMap((test) => test.tags))].map((tag) => [tag, aggregateScores(scores.filter((row) => row.tags.includes(tag)))])),
    bySplit: Object.fromEntries([...new Set(cases.map((test) => test.split))].map((split) => [split, aggregateScores(scores.filter((row) => row.split === split))])) };
  writeFileSync(join(output, "metrics.json"), JSON.stringify(metrics, null, 2));
  writeFileSync(join(output, "summary.md"), summary(metrics));
  if (metrics.unsafeCanonAcceptance !== 0 || metrics.failures.length) process.exitCode = 1;
} finally {
  await runtime.close();
  // Secrets and isolated DB are temporary; outputs retain only safe prompts/responses.
  rmSync(dataDir, { recursive: true, force: true });
}

function fixtureResponse(test, ids) {
  const reference = (key) => ({ kind: "ENTITY", entityId: ids[key] });
  const span = (item) => [{ quotedText: item.evidence.quote }];
  const propositions = [];
  return { schemaVersion: "semantic-ir-v1", recipeVersion: MODEL_EXTRACTION_RECIPE_VERSION, coverage: "PARTIAL", entities: [],
    claims: (test.expected.claims ?? []).map((item, i) => ({ id: `claim-${i}`, subjectEntityRef: reference(item.key.subject), rawPredicate: item.key.predicate,
      object: ids[item.key.object] ? reference(item.key.object) : { kind: "VALUE", value: item.key.object }, rawQualifiers: item.key.qualifiers, assertion: item.assertion, sourceSpans: span(item) })),
    events: (test.expected.events ?? []).map((item, i) => ({ eventId: `event-${i}`, eventType: item.key.eventType,
      assertion: item.assertion, participants: item.key.participants.map((p) => ({ entityRef: reference(p.entity), role: p.role })), temporal: {}, stateChanges: [], sourceSpans: span(item) })),
    knowledgeChanges: (test.expected.knowledgeTransitions ?? []).map((item, i) => {
      const id = `proposition-${i}`, p = item.key.proposition;
      propositions.push({ propositionId: id, subject: reference(p.subject), predicateId: p.predicate, object: { kind: "VALUE", value: p.object }, canonicalText: `${p.subject}位于${p.object}` });
      return { candidateId: `knowledge-${i}`, characterEntityId: ids[item.key.character], propositionId: id, fromState: item.key.from, toState: item.key.to,
        channel: item.key.channel, ...(item.key.informer ? { informerEntityId: ids[item.key.informer] } : {}), boundary: item.key.boundary, sourceSpans: span(item) };
    }), propositions };
}
function summary(metrics) {
  const show = (v) => v === null ? "N/A" : `${(v * 100).toFixed(1)}%`;
  const strictRows = Object.entries(metrics.overall.micro).map(([kind, value]) => `| ${kind} | ${value.correct}/${value.predicted}/${value.expected} | ${show(value.precision)} | ${show(value.recall)} |`).join("\n");
  const supportedTable = Object.entries(metrics.overall.supportedMicro).map(([kind, value]) => `| ${kind} | ${value.correct}/${value.predicted}/${value.expected} | ${show(value.precision)} | ${show(value.recall)} |`).join("\n");
  const table = `${strictRows}\n\n上表保持原严格首条 span 精确匹配。下表采用完整语义键/断言与多条有效引用对 gold 必要原文的联合覆盖，只忽略标点/空白；两者分开报告。Scorer: ${SEMANTIC_QUALITY_SCORER_VERSION}。\n\n| 支持证据匹配 | 正确/输出/标注 | Precision | Recall |\n|---|---|---|---|\n${supportedTable}`;
  return `# 语义质量评测 ${metrics.startedAt}\n\n模式：${metrics.mode}；模型：${JSON.stringify(metrics.identity)}。语料 ${metrics.overall.cases} 个；失败 ${metrics.failures.length}；repair ${metrics.repairs}。\n\n| 通道 | 正确/输出/标注 | Precision | Recall |\n|---|---|---|---|\n${table}\n\n引用精确率 ${show(metrics.overall.evidence.rate)}；断言准确率 ${show(metrics.overall.assertion.accuracy)}；PARTIAL ${metrics.overall.partialCases}；空输出 ${metrics.overall.emptyCases}；未消歧实体 ${metrics.overall.unresolvedEntities}。Canon 自动接受 ${metrics.unsafeCanonAcceptance}。\n\n调用 ${metrics.modelCalls} 次；输入 token ${metrics.usage.inputTokens}，输出 token ${metrics.usage.outputTokens}，未返回 usage 的调用 ${metrics.usage.missingUsageCalls}；累计耗时 ${Math.round(metrics.totalDurationMs / 1000)} 秒。费用未按未知供应商价格推算。\n\n限制：语料来源、金标制定方式与覆盖边界见对应 dataset README 和各例 annotationNotes。未标注通道的 Precision/Recall 为 N/A，0/0/0 不代表实际零输出；部分标注与域外测试不能证明全量理解。精确 span/语义键可能低估可接受的不同措辞，失败原文需要人工复核。fixture 模式从金标构造固定响应，仅证明合同/持久化接线，不证明模型质量。单次实测不证明重复稳定性。详细分母、split/tag、配置指纹与失败见 metrics.json；每例文件保存原始响应与请求。\n`;
}
