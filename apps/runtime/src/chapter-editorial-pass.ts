import type {
  LiveNarrativeStateSnapshot,
  SceneExitSnapshot,
  TemporalWikiEntry,
  VerbatimQuoteRecord
} from "@narrative-os/contracts";
import {
  runDeterministicChapterGate,
  type DeterministicChapterGateResult,
  type PriorChapterTextRef
} from "@narrative-os/kernel";
import type { ModelProviderFactory } from "./provider-factory.js";

export interface ChapterEditorialPassInput {
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly draftText: string;
  readonly modelProfileId?: string | undefined;
  readonly liveState?: LiveNarrativeStateSnapshot | undefined;
  readonly wikiEntries?: readonly TemporalWikiEntry[] | undefined;
  readonly previousChapterTailText?: string | undefined;
  readonly priorChapterTexts?: readonly PriorChapterTextRef[] | undefined;
  readonly previousSceneExit?: SceneExitSnapshot | undefined;
  readonly propAppearanceSpecs?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly keyVerbatimQuotes?: readonly VerbatimQuoteRecord[] | undefined;
  /** Optional chapter-specific continuity & polish targets (must preserve plot/rules/quotes). */
  readonly chapterEditorialNotes?: readonly string[] | undefined;
  /** Target non-whitespace Chinese character range hint (advisory, never forces cutting valid plot). */
  readonly targetCharHint?: string | undefined;
}

export interface ChapterEditorialPassResult {
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly editedText: string;
  readonly originalChars: number;
  readonly editedChars: number;
  readonly compressionPct: number;
  readonly modelId: string;
  readonly latencyMs: number;
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly cachedTokens?: number | undefined;
  };
  readonly engineeringGateBefore: DeterministicChapterGateResult;
  readonly engineeringGateAfter: DeterministicChapterGateResult;
}

function countCjkChars(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

function cleanEditorialOutput(raw: string): string {
  let s = String(raw ?? "").replace(/\r\n/g, "\n").trim();
  const fenced = /^```(?:markdown|md|text)?\n([\s\S]*?)```$/i.exec(s);
  if (fenced?.[1]) s = fenced[1].trim();
  const firstBreak = s.indexOf("\n\n");
  if (firstBreak > 0 && firstBreak < 220) {
    const firstPara = s.slice(0, firstBreak).trim();
    if (/^(?:好的|没问题|明白|以下|修改后|整合编辑|精修|第[一二三\d]+章)/.test(firstPara)) {
      s = s.slice(firstBreak + 2).trim();
    }
  }
  s = s.replace(/^#{1,4}\s*第[一二三四五六七八九十百零\d]+章[^\n]*\n+/, "").trim();
  const endSep = s.lastIndexOf("\n---\n");
  if (endSep > s.length * 0.72) {
    const tail = s.slice(endSep + 5).trim();
    if (/^(?:（|\(|注[:：]|本回|本章|修改说明|编辑说明|总结|字数)/.test(tail) || tail.length < 180) {
      s = s.slice(0, endSep).trim();
    }
  }
  return s.replace(/「/g, "“").replace(/」/g, "”").replace(/『/g, "‘").replace(/』/g, "’");
}

/**
 * Chapter-Level Consolidation Editor Pass.
 * Operates on an assembled multi-event chapter draft without mutating stored Canon or overwriting originals:
 * - Smooths inter-event seams (removes repeated scene setups, repeated costume descriptions, repeated rule explanations)
 * - Trims redundant emotion/panic choreography, empty intensifiers, and narrator meta-summaries
 * - Repairs verified dynamic physical-state & continuity defects flagged by the engineering gate
 * - Strictly preserves all established rules, character decisions, plot outcomes, and verbatim callback quotes
 * - Re-runs deterministic engineering verification on the edited output and reports exact token usage.
 */
export async function runChapterEditorialPass(
  providerFactory: ModelProviderFactory,
  input: ChapterEditorialPassInput
): Promise<ChapterEditorialPassResult> {
  const engineeringGateBefore = runDeterministicChapterGate({
    chapterOrder: input.chapterOrder,
    draftText: input.draftText,
    liveState: input.liveState,
    wikiEntries: input.wikiEntries,
    previousChapterTailText: input.previousChapterTailText,
    priorChapterTexts: input.priorChapterTexts,
    previousSceneExit: input.previousSceneExit,
    propAppearanceSpecs: input.propAppearanceSpecs
  });

  const provider = await providerFactory.getProviderForRole("WRITER", input.modelProfileId);

  const systemPrompt = [
    "你是资深中文商业类型小说责编（兼主笔精修编辑），负责对多场事件拼接而成的整章草稿执行「章节级整合编辑」。",
    "你的核心职责是把多段分别生成的事件整理成一章浑然一体、叙事高效、有活人感的连载小说。",
    "",
    "【必须完成的 7 项整章编辑任务】",
    "1. 消除场景接缝：删掉相邻事件交界处重复描写天气/光线/环境、重复交代站位、重复描写同一人物已交代过的外貌服饰或随身特征的段落，让前后动作无缝衔接。",
    "2. 消除重复解释：前文已经呈现过的世界规则、机制线索与背景信息，后文人物行动直接推进新信息，不再反复科普。",
    "3. 压实人物表演：删掉廉价模板化的连续生理反应堆砌（如连写多段脸色发白/双腿发软/大口喘气/牙齿打颤），改用人物掌握的信息、停顿、具体动作与克制对白传递张力与情绪。",
    "4. 删掉叙述者总结与工作流痕迹：删掉替读者拔高或总结场景意义的议论句；化掉条目报告体（如‘第一点、第二点、第三点’）；删掉内部提示痕迹词。",
    "5. 精简空洞修饰与修正病句：把空洞的程度形容词堆叠、高频套词（如泛滥的‘瞬间/死死/仿佛’与廉价修饰）换成准确、干净的动词和具体细节；修正错别字与逻辑小疵。",
    "6. 落实全部动态物理状态修复：严格修正本轮指出的全部动态状态与连续性矛盾（例如已损毁或开启的门窗器物不可再完好闭合，已失效或消耗的道具不可再度生效，器具材质、容器外观与摆放位置须前后一致）。",
    "7. 提升叙事效率：在不删除任何有效剧情节点、人物动机、线索递进与情感落点的前提下，自然挤掉 20%~30% 的水分与重复叙述，使整章节奏紧凑有力。",
    "",
    "【绝对禁止（红线）】",
    "- 严禁擅自更改已建立的世界规则、角色关键决策、生死结果、持有物品、人物关系与时间线。",
    "- 严禁篡改【必须逐字保留的关键原话】中的任何一字。",
    "- 严禁为了凑字数或强行压缩而删掉核心事件、关键试探步骤、推理因果链、关键对白回响或伏笔落点。",
    "- 只输出整章编辑后的纯正文（中文全角弯引号“”与‘’，不要输出章标题、修改说明、字数统计或 markdown 代码块）。"
  ].join("\n");

  const gateFindingsText =
    engineeringGateBefore.p0Findings.length > 0
      ? engineeringGateBefore.p0Findings.map((f) => `- [${f.code}] ${f.message}`).join("\n")
      : "- （当前工程预检未报 P0，仍须严格落实下方核查清单中的动态状态修正）";

  const quotesText =
    input.keyVerbatimQuotes && input.keyVerbatimQuotes.length > 0
      ? input.keyVerbatimQuotes
          .map((q) => `- [Ch${q.chapterOrder}] ${q.speaker}：“${q.quote}”`)
          .join("\n")
      : "- （无特殊锁定原话）";

  const notesText =
    input.chapterEditorialNotes && input.chapterEditorialNotes.length > 0
      ? input.chapterEditorialNotes.map((n, i) => `${i + 1}. ${n}`).join("\n")
      : "（无额外定向说明，按 7 项通用编辑任务执行）";

  const userPrompt = [
    `请对第${input.chapterOrder}章《${input.chapterTitle}》执行章节级整合编辑。`,
    input.targetCharHint ? `【参考篇幅目标】${input.targetCharHint}（仅作压缩水分参考，绝不删减有效剧情与因果）。` : "",
    "",
    "【一、必须逐字保留的关键原话（不可改字）】",
    quotesText,
    "",
    "【二、程序确定性工程预检发现（必须100%修净）】",
    gateFindingsText,
    "",
    "【三、本章定向连续性与文学精修清单】",
    notesText,
    "",
    input.previousChapterTailText?.trim()
      ? `【四、上一章实际结尾（仅作衔接参考，严禁重复演出）】\n${input.previousChapterTailText.trim().slice(-500)}\n`
      : "",
    `【五、待编辑的第${input.chapterOrder}章原始拼接正文（当前约 ${countCjkChars(input.draftText)} 汉字）】`,
    input.draftText
  ]
    .filter(Boolean)
    .join("\n");

  const startedAt = Date.now();
  const response = await provider.generate(
    systemPrompt,
    [{ role: "user", content: userPrompt }],
    []
  );
  const latencyMs = Date.now() - startedAt;

  const editedText = cleanEditorialOutput(response.message?.content ?? "");
  const engineeringGateAfter = runDeterministicChapterGate({
    chapterOrder: input.chapterOrder,
    draftText: editedText,
    liveState: input.liveState,
    wikiEntries: input.wikiEntries,
    previousChapterTailText: input.previousChapterTailText,
    priorChapterTexts: input.priorChapterTexts,
    previousSceneExit: input.previousSceneExit,
    propAppearanceSpecs: input.propAppearanceSpecs
  });

  const originalChars = countCjkChars(input.draftText);
  const editedChars = countCjkChars(editedText);
  const compressionPct =
    originalChars > 0 ? Number((((originalChars - editedChars) / originalChars) * 100).toFixed(1)) : 0;

  const inputTokens = response.usage?.inputTokens ?? 0;
  const outputTokens = response.usage?.outputTokens ?? 0;
  const cachedTokens = response.usage?.cachedTokens;

  return {
    chapterOrder: input.chapterOrder,
    chapterTitle: input.chapterTitle,
    editedText,
    originalChars,
    editedChars,
    compressionPct,
    modelId: provider.modelId,
    latencyMs,
    usage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      ...(cachedTokens !== undefined ? { cachedTokens } : {})
    },
    engineeringGateBefore,
    engineeringGateAfter
  };
}
