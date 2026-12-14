import type {
  ActiveDeadlineRecord,
  LiveNarrativeStateSnapshot,
  SceneExitSnapshot,
  TemporalWikiEntry,
  VerbatimQuoteRecord,
  WikiTriggerPreviewResult
} from "@narrative-os/contracts";
import { scanWikiTriggers } from "@narrative-os/kernel";

export interface SceneEventContract {
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly sceneNumber: number;
  readonly totalScenesInChapter: number;
  readonly sceneTitle: string;
  readonly location: string;
  readonly timeLabel: string;
  readonly participants: readonly string[];
  readonly coreGoal: string;
  readonly keyProps?: readonly string[] | undefined;
  /** Optional terms belonging to later scenes/chapters that MUST NOT leak into this scene's Wiki or prose. */
  readonly mustNotLeakTerms?: readonly string[] | undefined;
  /** Target length in Chinese characters for this single event/scene (default [900, 1300]). */
  readonly targetCharRange?: readonly [number, number] | undefined;
  /** When true, this event directly continues the preceding event in the same scene (no environment/costume restart). */
  readonly isContinuousFromPrevious?: boolean | undefined;
  /** Explicit exit state contract for this scene so downstream scenes inherit an unambiguous handoff. */
  readonly exitRequirement: string;
}

export interface BuildSceneScopedContextInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly scene: SceneEventContract;
  readonly wikiEntries: readonly TemporalWikiEntry[];
  readonly liveState?: LiveNarrativeStateSnapshot | undefined;
  readonly previousSceneExit?: SceneExitSnapshot | undefined;
  readonly keyVerbatimQuotes?: readonly VerbatimQuoteRecord[] | undefined;
  readonly tokenBudget?: number | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
}

export interface BuildSceneScopedContextResult {
  readonly triggeredWiki: WikiTriggerPreviewResult;
  readonly triggeredEntryTitles: readonly string[];
  readonly renderedContextBlock: string;
}

/**
 * Builds a tight, event/scene-scoped context package for fine-grained (~900–1300 char) scene drafting.
 * - Triggers Wiki ONLY from the current scene's participants, location, keyProps, and coreGoal
 *   (preventing future-scene characters/props such as Ch3's senior elder/later artifacts from leaking into Ch2).
 * - Injects a lossless <scene_handoff_contract> carrying previousSceneExit, activeDeadlines,
 *   propAppearances, and verified prior verbatim quotes.
 */
export function buildSceneScopedContext(
  input: BuildSceneScopedContextInput
): BuildSceneScopedContextResult {
  const { scene } = input;
  const mustNotLeak = (scene.mustNotLeakTerms ?? []).map((t) => t.trim()).filter(Boolean);

  // Filter out entries explicitly belonging to future scenes/chapters before trigger scanning
  const eligibleWikiEntries =
    mustNotLeak.length === 0
      ? input.wikiEntries
      : input.wikiEntries.filter((entry) => {
          const hay = [entry.title, ...entry.aliases].join(" ");
          return !mustNotLeak.some((term) => hay.includes(term));
        });

  const sceneScanText = [
    scene.sceneTitle,
    scene.location,
    ...scene.participants,
    ...(scene.keyProps ?? []),
    scene.coreGoal
  ]
    .filter(Boolean)
    .join("\n");

  const triggeredWiki = scanWikiTriggers(eligibleWikiEntries, {
    projectId: input.projectId,
    branchId: input.branchId,
    boundaryChapterOrder: scene.chapterOrder,
    scanText: sceneScanText,
    includeDraftOverlay: input.includeDraftOverlay ?? true,
    tokenBudget: input.tokenBudget ?? 1800,
    revealSpoilers: false,
    includeAuthorOnlyTruth: false
  });

  // Merge active deadlines from liveState + previousSceneExit
  const deadlinesMap = new Map<string, ActiveDeadlineRecord>();
  for (const d of input.liveState?.activeDeadlines ?? []) {
    if (d.status === "ACTIVE") deadlinesMap.set(d.id, d);
  }
  for (const d of input.previousSceneExit?.activeDeadlines ?? []) {
    if (d.status === "ACTIVE") deadlinesMap.set(d.id, d);
  }
  const activeDeadlines = Array.from(deadlinesMap.values());

  // Merge verbatim quotes from input + previousSceneExit
  const quoteSeen = new Set<string>();
  const mergedQuotes: VerbatimQuoteRecord[] = [];
  for (const q of [...(input.keyVerbatimQuotes ?? []), ...(input.previousSceneExit?.keyVerbatimQuotes ?? [])]) {
    const key = `${q.chapterOrder}:${q.speaker}:${q.quote}`;
    if (quoteSeen.has(key)) continue;
    quoteSeen.add(key);
    mergedQuotes.push(q);
  }

  const [minChars, maxChars] = scene.targetCharRange ?? [900, 1300];
  const sections: string[] = [];

  sections.push("<scene_handoff_contract>");
  if (input.previousSceneExit) {
    const prev = input.previousSceneExit;
    sections.push(
      `[上一事件退场硬快照 · Ch${prev.chapterOrder} 事件${prev.sceneNumber}《${prev.sceneTitle}》]`
    );
    sections.push(`- 退场时间：${prev.exitTime}`);
    const locEntries = Object.entries(prev.exitLocationsByCharacter);
    if (locEntries.length > 0) {
      sections.push(
        `- 各角色退场位置：${locEntries.map(([c, loc]) => `${c}@${loc}`).join("；")}`
      );
    }
    const departedEntries = Object.entries(prev.departedFromLocation ?? {});
    if (departedEntries.length > 0) {
      sections.push(
        `- ⚠️ 已离场约束（未写明返回/释放过程严禁瞬移回原处）：${departedEntries
          .map(([c, place]) => `${c} 已离开「${place}」`)
          .join("；")}`
      );
    }
    sections.push(`- 退场时正在进行的动作/状态：${prev.exitOngoingAction}`);
    const propEntries = Object.entries(prev.propAppearances ?? {});
    if (propEntries.length > 0) {
      sections.push(
        `- 物件与服饰外观硬约束（严禁漂移）：${propEntries
          .map(([k, v]) => `${k}=${v}`)
          .join("；")}`
      );
    }
    if (prev.tailText.trim().length > 0) {
      sections.push("- 上一事件末尾原文（最后 2~3 段，本事件必须紧接最后一句动作/对白自然往下写，禁止复演本段已发生内容）：");
      sections.push(prev.tailText.trim().slice(-750));
    }

    const cont = prev.narrativeContinuation;
    const isContinuous = scene.isContinuousFromPrevious ?? cont?.isContinuousScene ?? false;
    if (isContinuous || cont) {
      sections.push("");
      sections.push("<narrative_continuation_contract>");
      if (isContinuous) {
        sections.push(
          "- 【连续叙事硬约束】本事件紧接上一事件同一场景继续推进（事件切分仅是内部规划，不是独立文章！）：严禁重新起头描写天气/夜色/晨光/院落环境，严禁重新介绍已在场人物的服饰外貌，严禁重复解释前文已说明过的异常规则，严禁在本段末尾写总结性拔高收尾。"
        );
      } else {
        sections.push("- 【场景切换说明】本事件存在明确的时间或地点切换，可简短交代新时段/新环境变化，但仍不得重复前文已详述的人物外貌与设定。");
      }
      if (cont?.alreadyIntroducedCharacters && cont.alreadyIntroducedCharacters.length > 0) {
        sections.push(
          `- 已出场并描写过外貌服饰的人物（切勿再次描摹服装外貌）：${cont.alreadyIntroducedCharacters.join("；")}`
        );
      }
      if (cont?.alreadyEstablishedSetting) {
        sections.push(`- 已建立的场景环境（直接沿用，勿重头铺陈）：${cont.alreadyEstablishedSetting}`);
      }
      if (cont?.alreadyExplainedRules && cont.alreadyExplainedRules.length > 0) {
        sections.push(`- 读者已知规则（直接推进新信息，勿重复科普）：${cont.alreadyExplainedRules.join("；")}`);
      }
      if (cont?.openPhysicalStates && cont.openPhysicalStates.length > 0) {
        sections.push(
          `- ⚠️ 当前尚未闭合/仍生效的动态物理状态（必须严格承接，不可违背）：${cont.openPhysicalStates.join("；")}`
        );
      }
      sections.push("</narrative_continuation_contract>");
    }
  } else {
    sections.push("[上一事件退场硬快照] 本事件为开篇首场，无前置退场约束。");
  }

  if (activeDeadlines.length > 0) {
    sections.push("");
    sections.push("[未解决硬期限 / 倒计时（严禁无交代跳过！）]");
    for (const d of activeDeadlines) {
      sections.push(`- [${d.id}|Ch${d.createdChapterOrder}] ${d.deadlineText}：${d.description}`);
    }
  }

  if (mergedQuotes.length > 0) {
    sections.push("");
    sections.push("[前文关键原话核验表（回调前文台词时必须逐字对齐，严禁脑补未说过的话）]");
    for (const q of mergedQuotes.slice(0, 10)) {
      const tag = q.contextTag === "CRITICAL_OR_DYING_LINE" ? "★关键原话" : "原话";
      sections.push(`- [${tag}|Ch${q.chapterOrder}] ${q.speaker}：“${q.quote}”`);
    }
  }

  if (input.liveState) {
    const live = input.liveState;
    const hardBullets: string[] = [];
    if (live.timeline) hardBullets.push(`当前时间=${live.timeline.currentDate}`);
    if (live.characterAttrs && live.characterAttrs.length > 0) {
      hardBullets.push(
        `境界=${live.characterAttrs
          .filter((a) => a.attrKey === "REALM")
          .map((a) => `${a.character}:${a.value}`)
          .join("、")}`
      );
    }
    const dead = live.characterStates.filter((c) => c.status === "DEAD");
    if (dead.length > 0) {
      hardBullets.push(`已死亡=${dead.map((c) => c.name).join("、")}`);
    }
    const debts = (live.relations ?? []).filter((r) => r.active && r.relationType === "DEBT");
    if (debts.length > 0) {
      hardBullets.push(
        `债务=${debts.map((d) => `${d.from}欠${d.to}(${d.value})`).join("、")}`
      );
    }
    if (hardBullets.length > 0) {
      sections.push("");
      sections.push(`[硬状态账本摘要] ${hardBullets.join(" | ")}`);
    }
  }
  sections.push("</scene_handoff_contract>");

  sections.push("");
  sections.push(
    `<scene_scoped_wiki chapter="${scene.chapterOrder}" scene="${scene.sceneNumber}" used_tokens="${triggeredWiki.usedTokens}" budget="${triggeredWiki.tokenBudget}">`
  );
  if (triggeredWiki.triggered.length > 0) {
    for (const item of triggeredWiki.triggered) {
      sections.push(`<!-- trigger=${item.triggerReason} id=${item.entry.id} -->`);
      sections.push(item.renderedMarkdown);
      sections.push("");
    }
  } else {
    sections.push("（本事件未触发特定 Wiki 词条）");
  }
  sections.push("</scene_scoped_wiki>");

  sections.push("");
  sections.push("<scene_event_brief>");
  sections.push(
    `- 所属章节：第${scene.chapterOrder}章《${scene.chapterTitle}》 · 事件 ${scene.sceneNumber}/${scene.totalScenesInChapter}《${scene.sceneTitle}》`
  );
  sections.push(`- 发生时间与地点：${scene.timeLabel} | ${scene.location}`);
  sections.push(`- 本场出场人物：${scene.participants.join("、")}`);
  if (scene.keyProps && scene.keyProps.length > 0) {
    sections.push(`- 本场核心道具：${scene.keyProps.join("、")}`);
  }
  sections.push(`- 本场核心事件目标：${scene.coreGoal}`);
  sections.push(`- 本场收束状态要求（Exit Contract）：${scene.exitRequirement}`);
  sections.push(`- 建议篇幅：${minChars}~${maxChars} 字（专注演好这一个事件，不注水不提前演下一事件）`);
  if (mustNotLeak.length > 0) {
    sections.push(`- 严禁在本场提前提及或剧透：${mustNotLeak.join("、")}`);
  }
  sections.push("</scene_event_brief>");

  return {
    triggeredWiki,
    triggeredEntryTitles: triggeredWiki.triggered.map((t) => t.entry.title),
    renderedContextBlock: sections.join("\n")
  };
}
