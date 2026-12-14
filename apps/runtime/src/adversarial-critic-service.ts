import type {
  InjectedSkillReceipt,
  LiveNarrativeStateSnapshot,
  ProjectBranch,
  SceneExitSnapshot,
  TemporalWikiEntry
} from "@narrative-os/contracts";
import {
  runDeterministicChapterGate,
  scanWikiTriggers,
  type DeterministicChapterGateResult,
  type NarrativeKernel,
  type PriorChapterTextRef
} from "@narrative-os/kernel";
import type { ModelProviderFactory } from "./provider-factory.js";
import type { PiResourceService } from "./pi/pi-resource-service.js";
import { buildWriterHandoffProjection } from "./pi/writer-handoff.js";

export interface AdversarialCriticReviewInput {
  readonly scope: ProjectBranch;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly chapterId?: string | undefined;
  readonly draftText: string;
  /** Optional explicit overrides for standalone/benchmark evaluations */
  readonly liveStateOverride?: LiveNarrativeStateSnapshot | undefined;
  readonly wikiEntriesOverride?: readonly TemporalWikiEntry[] | undefined;
  readonly previousChapterTailOverride?: string | undefined;
  /** Actual prior chapter texts for deterministic verbatim callback quote checking. */
  readonly priorChapterTexts?: readonly PriorChapterTextRef[] | undefined;
  /** Structured exit snapshot from the immediately preceding scene/chapter. */
  readonly previousSceneExit?: SceneExitSnapshot | undefined;
  /** Physical appearance constraints for props/characters (e.g. { "断剑残片": ["无剑柄"] }). */
  readonly propAppearanceSpecs?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly criticModelProfileId?: string | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  /** When true, skips LLM call and runs deterministic preflight gate only. */
  readonly deterministicOnly?: boolean | undefined;
}

export interface LiteraryQualityReview {
  readonly literaryScore: number;
  readonly literaryVerdict: "STRONG" | "ACCEPTABLE" | "NEEDS_POLISH";
  readonly characterCharmAndVoice: string;
  readonly proseAndPacingNote: string;
  readonly seamAndRedundancyIssues: readonly string[];
}

export interface AdversarialCriticModelOutput {
  readonly rawScore: number;
  readonly rawVerdict: "PASS" | "REVISE";
  readonly dimensionScores?: {
    readonly logicAndCausality?: number;
    readonly characterAndAgency?: number;
    readonly genrePayoff?: number;
    readonly proseNaturalness?: number;
    readonly continuityAndState?: number;
  } | undefined;
  readonly literaryReview?: LiteraryQualityReview | undefined;
  readonly strengthsToKeep: readonly string[];
  readonly p0Issues: readonly string[];
  readonly p1Issues: readonly string[];
  readonly p2Issues: readonly string[];
  readonly minimalFixPlan: string;
}

export interface AdversarialCriticReport {
  /** Final score after deterministic P0 veto cap (<= 59 if any P0 exists). */
  readonly score: number;
  readonly rawModelScore: number | null;
  /** Final verdict after deterministic P0 hard veto. */
  readonly verdict: "PASS" | "REVISE";
  readonly canPromoteCanon: boolean;
  readonly vetoedByP0: boolean;
  /** Strictly separated Engineering Gate status (deterministic verifiable facts/rules/state). */
  readonly engineeringPassed: boolean;
  readonly deterministicGate: DeterministicChapterGateResult;
  /** Strictly separated Literary Evaluation layer (readable craft, charm, seams, pacing — never conflated with regex pass rate). */
  readonly literaryReview: LiteraryQualityReview | null;
  readonly modelReview: AdversarialCriticModelOutput | null;
  readonly mergedP0Issues: readonly string[];
  readonly injectedSkills: readonly InjectedSkillReceipt[];
  readonly criticModelId: string | null;
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedTokens?: number | undefined;
  } | undefined;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(raw) || /```\s*([\s\S]*?)```/.exec(raw);
  const candidate = (fenced?.[1] ?? raw).trim();
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const m = /\{[\s\S]*\}/.exec(candidate);
    if (!m) return null;
    try {
      const parsed = JSON.parse(m[0]);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
}

/**
 * Pure P0 veto gate merger: guarantees that NO high model score or PASS verdict
 * can ever bypass an unresolved P0 continuity/rule/logic defect.
 */
export function applyCriticP0VetoGate(
  deterministicGate: DeterministicChapterGateResult,
  modelReview: AdversarialCriticModelOutput | null
): {
  readonly score: number;
  readonly verdict: "PASS" | "REVISE";
  readonly canPromoteCanon: boolean;
  readonly vetoedByP0: boolean;
  readonly mergedP0Issues: readonly string[];
} {
  const detP0 = deterministicGate.p0Findings.map((f) => `[程序硬检:${f.code}] ${f.message}`);
  const modelP0 = (modelReview?.p0Issues ?? []).map((s) => s.trim()).filter(Boolean);
  const mergedP0Issues = Array.from(new Set([...detP0, ...modelP0]));

  const hasP0 = mergedP0Issues.length > 0;
  const baseScore = modelReview ? Math.max(0, Math.min(100, Math.round(modelReview.rawScore))) : hasP0 ? 45 : 80;
  const effectiveScore = hasP0 ? Math.min(baseScore, 59) : baseScore;
  const verdict: "PASS" | "REVISE" =
    hasP0 || effectiveScore < 75 || (modelReview?.rawVerdict ?? "PASS") !== "PASS" ? "REVISE" : "PASS";
  const vetoedByP0 =
    hasP0 && (modelReview?.rawVerdict === "PASS" || (modelReview?.rawScore ?? 0) >= 75);

  return {
    score: effectiveScore,
    verdict,
    canPromoteCanon: !hasP0 && verdict === "PASS",
    vetoedByP0,
    mergedP0Issues
  };
}

/**
 * Evidence-grounded, independent Adversarial Critic Service.
 * - Never receives generator self-scores or self-praise.
 * - Always runs DeterministicChapterGate first.
 * - Feeds full LiveNarrativeState v2 + triggered Wiki WITH AUTHOR_ONLY truth + predecessor tail + active CRITIC Skills.
 * - Supports cross-model routing via Settings roleModelOverrides["CRITIC"].
 * - Enforces Hard P0 Veto Gate.
 */
export class AdversarialCriticService {
  readonly #kernel: NarrativeKernel;
  readonly #providerFactory: ModelProviderFactory;
  readonly #resourceService?: PiResourceService | undefined;

  constructor(
    kernel: NarrativeKernel,
    providerFactory: ModelProviderFactory,
    resourceService?: PiResourceService | undefined
  ) {
    this.#kernel = kernel;
    this.#providerFactory = providerFactory;
    this.#resourceService = resourceService;
  }

  async reviewChapter(input: AdversarialCriticReviewInput): Promise<AdversarialCriticReport> {
    const includeDraftOverlay = input.includeDraftOverlay ?? true;

    let liveState = input.liveStateOverride;
    let previousTailText = input.previousChapterTailOverride;
    if (!liveState || previousTailText === undefined) {
      const handoff = buildWriterHandoffProjection(this.#kernel, input.scope, {
        ...(input.chapterId ? { targetChapterId: input.chapterId } : {}),
        targetChapterOrder: input.chapterOrder,
        includeDraftOverlay,
        revealSpoilers: true
      });
      if (!liveState) liveState = handoff.ledger.liveState;
      if (previousTailText === undefined) previousTailText = handoff.previousChapterTail?.tailText ?? "";
    }

    // Fetch Wiki entries once and reuse across both deterministic gate and trigger scan.
    // Note: when deterministicOnly=true and wikiEntriesOverride is provided, zero DB Wiki queries occur.
    const wikiEntries =
      input.wikiEntriesOverride ??
      this.#kernel.temporalWiki.listEntries({
        ...input.scope,
        includeDraftOverlay,
        revealSpoilers: true
      });

    // Step 1: Zero-LLM Deterministic Preflight Gate
    const deterministicGate = runDeterministicChapterGate({
      chapterOrder: input.chapterOrder,
      draftText: input.draftText,
      liveState,
      wikiEntries,
      previousChapterTailText: previousTailText,
      ...(input.priorChapterTexts ? { priorChapterTexts: input.priorChapterTexts } : {}),
      ...(input.previousSceneExit ? { previousSceneExit: input.previousSceneExit } : {}),
      ...(input.propAppearanceSpecs ? { propAppearanceSpecs: input.propAppearanceSpecs } : {})
    });

    // Step 2: Resolve CRITIC Skills (Layer 1 universal + Layer 2 genre + Layer 3 project)
    const skillBundle = this.#resourceService
      ? this.#resourceService.resolveAutoInjectSkills({
          projectId: input.scope.projectId,
          role: "CRITIC"
        })
      : { renderedBlock: "", receipts: [] as const };

    if (input.deterministicOnly) {
      const gated = applyCriticP0VetoGate(deterministicGate, null);
      return {
        score: gated.score,
        rawModelScore: null,
        verdict: gated.verdict,
        canPromoteCanon: gated.canPromoteCanon,
        vetoedByP0: gated.vetoedByP0,
        engineeringPassed: deterministicGate.passed,
        deterministicGate,
        literaryReview: null,
        modelReview: null,
        mergedP0Issues: gated.mergedP0Issues,
        injectedSkills: skillBundle.receipts,
        criticModelId: null
      };
    }

    // Step 3: Trigger relevant Wiki WITH full AUTHOR_ONLY rules/truth for adversarial verification
    const triggeredWiki = scanWikiTriggers(wikiEntries, {
      projectId: input.scope.projectId,
      branchId: input.scope.branchId,
      boundaryChapterOrder: input.chapterOrder,
      scanText: [input.chapterTitle, input.draftText, previousTailText ?? ""].join("\n\n"),
      includeDraftOverlay,
      tokenBudget: 3200,
      revealSpoilers: true,
      includeAuthorOnlyTruth: true
    });

    const provider = await this.#providerFactory.getProviderForRole("CRITIC", input.criticModelProfileId);

    const systemPrompt = [
      "你是完全独立的严格网文主编与规则逻辑审计员，负责冷读盲审单章草稿。你严禁客套、严禁给虚高分（切忌默认打 80-90 分）。",
      "打分尺度参照成熟商业连载网文：存在核心逻辑/规则矛盾、伪智斗、严重设定/时间/境界/空间瞬移/脑补前文原话/无交代跳过倒计时错误或反派明显降智的章节，必须打在 60 分以下并判 REVISE；只有逻辑成立、人物活人感强、无 P0 硬伤且节奏自然才可上 75+ 分。",
      "必须逐项核查以下 10 个硬问题（覆盖匿名盲测全部致命伤）：",
      "1. 【退场-入场空间与动作衔接】上一章/上一场景结尾人物在哪里、处于什么状态（如被押走、在守夜、在院中对峙），本章开头是否无缝承接？严抓空间瞬移（上章被押去山道，本章凭空在院中）或重复演出上章结尾！",
      "2. 【前文原话回调核验】若本章角色引用或回忆了前文某人的原话/临终遗言，核对《前文原话核验表》，是否与前文真实说过的台词一致？严禁脑补未曾出现过的台词！",
      "3. 【期限与倒计时兑现】前文是否立下过硬性时间节点或危机倒计时，本章时间推进过去时是否正面交代了如何度过或化解？严禁跳过危机直接切到下一时间段！",
      "4. 【推理证据与行动安全】主角的推理结论与破局手段是否真有现场证据支撑？主角或配角进行危险试探时，是否有合理的工具/防备/退出机制，而不是空口自称受控却违背常识拿命硬碰？严抓工作流式‘第一处、第二处、第三处’报告体与空洞术语敷衍！",
      "5. 【每次试探的新信息增量】同一矛盾、谜题或异常在不同章节再次登场时，关键角色是否提供了新的层级信息或不同手段，而不是重复前文已经失败或付出过代价的同一种试探？",
      "6. 【配角与反派智力】配角与反派是否具备符合身份与立场的正常智力、独立目标与止损能力？世界观核心力量或社会规则体系是否真正参与了冲突？",
      "7. 【硬状态与物件外观一致性】时间线、人物等级/属性、生死状态、债权债务方向、道具材质/容器/服饰/形态是否全部前后自洽？",
      "8. 【防剧透与防道具提前泄露】是否提前泄漏了未解锁的终局剧透真相，或在尚未出场的关键人物/后续章节道具处提前抢跑？",
      "9. 【语言自然度与活人感】严抓程度形容词堆叠、牵强通感伪文采、同句成语重复（如‘连滚带爬……连滚带爬’）、空泛章末套话、严肃场景滥用网络烂梗、假翻案句、以及记录腔操作手册。",
      "10. 【客观保留优点】若本章写得好（例如真实人物动机、有活人感的对白、扎实恐怖氛围、干净的规则推进），须客观肯定并列入 strengthsToKeep，绝不无中生有乱扣 P0。",
      skillBundle.renderedBlock
    ]
      .filter(Boolean)
      .join("\n\n");

    const wikiContextText =
      triggeredWiki.triggered.length > 0
        ? triggeredWiki.triggered.map((t) => t.renderedMarkdown).join("\n\n")
        : "（未命中特定 Wiki 词条）";

    const sceneExitBlock = input.previousSceneExit
      ? JSON.stringify({
          exitTime: input.previousSceneExit.exitTime,
          exitLocationsByCharacter: input.previousSceneExit.exitLocationsByCharacter,
          departedFromLocation: input.previousSceneExit.departedFromLocation,
          exitOngoingAction: input.previousSceneExit.exitOngoingAction,
          propAppearances: input.previousSceneExit.propAppearances,
          activeDeadlines: input.previousSceneExit.activeDeadlines,
          keyVerbatimQuotes: input.previousSceneExit.keyVerbatimQuotes
        })
      : "（未提供结构化退场快照）";

    const userPrompt = [
      `请严格冷读审稿：第${input.chapterOrder}章《${input.chapterTitle}》`,
      "",
      "【一、程序确定性硬状态快照（权威真相源，正文不得违背）】",
      JSON.stringify(liveState ?? {}),
      "",
      "【一（续）、上一场景退场硬快照与前文关键原话核验表】",
      sceneExitBlock,
      "",
      "【二、相关 Wiki 与 AUTHOR_ONLY 内部规则底牌】",
      wikiContextText,
      "",
      "【三、上一章实际结尾（核查衔接与防重复演出）】",
      previousTailText?.trim() || "（无，开篇或未提供）",
      "",
      "【四、程序确定性预检结果（P0 硬伤与 P2 文风预警）】",
      JSON.stringify({
        p0Findings: deterministicGate.p0Findings,
        styleAlerts: deterministicGate.styleAlerts
      }),
      "",
      "【五、待审第" + input.chapterOrder + "章正文】",
      input.draftText,
      "",
      "【工程验收与文学评价严格分离声明】",
      "- 程序预检零 P0 只代表工程事实未撞车，绝不等于小说好看！",
      "- 请在 literaryReview 字段中完全独立地按成熟商业连载读者的真实阅读体验评价：人物魅力、对白自然度、情绪克制与感染力、叙事密度与场景接缝（严抓相邻场景重复写环境/服装、反复表演恐慌、叙述者自我总结）。",
      "",
      "请输出严格 JSON（不要输出 JSON 以外的文字）：",
      `{
  "rawScore": 0到100的整数（严格区分优劣：有核心逻辑/规则/连续性硬伤或严重AI套路不得超过60；良作72-82；精品83+）,
  "rawVerdict": "PASS" | "REVISE",
  "dimensionScores": {
    "logicAndCausality": 0到25,
    "characterAndAgency": 0到20,
    "genrePayoff": 0到20,
    "proseNaturalness": 0到20,
    "continuityAndState": 0到15
  },
  "literaryReview": {
    "literaryScore": 0到100的独立文学阅读评分（不与程序门禁通过率挂钩）,
    "literaryVerdict": "STRONG" | "ACCEPTABLE" | "NEEDS_POLISH",
    "characterCharmAndVoice": "人物声音、魅力与区分度简评",
    "proseAndPacingNote": "中文自然度、情绪克制与叙事效率简评",
    "seamAndRedundancyIssues": ["列出相邻场景接缝、重复出场描写、过度恐慌表演或多余总结，无则 []"]
  },
  "strengthsToKeep": ["引用原文具体值得保留的优点"],
  "p0Issues": ["列出全部规则矛盾、伪智斗/伪科学因果断裂、时间/境界/材质/动态物理状态/债务/字数/剧透/重复开场等硬伤（必须引用原文证据），无则 []"],
  "p1Issues": ["列出人物降智/工具化、节奏拖沓、记录腔操作手册、商业套路同构等问题"],
  "p2Issues": ["列出形容词堆叠、牵强比喻、空泛章末套话、网络烂梗侵入、假翻案句等原句"],
  "minimalFixPlan": "精准最小改法建议"
}`
    ].join("\n");

    const response = await provider.generate(
      systemPrompt,
      [{ role: "user", content: userPrompt }],
      [],
      undefined,
      { type: "json_object" }
    );
    const parsed = parseJsonObject(response.message?.content ?? "");
    const rawLit =
      parsed?.literaryReview && typeof parsed.literaryReview === "object"
        ? (parsed.literaryReview as Record<string, unknown>)
        : null;
    const literaryReview: LiteraryQualityReview | null = rawLit
      ? {
          literaryScore: Number.isFinite(Number(rawLit.literaryScore))
            ? Math.max(0, Math.min(100, Math.round(Number(rawLit.literaryScore))))
            : 65,
          literaryVerdict:
            String(rawLit.literaryVerdict).toUpperCase() === "STRONG"
              ? "STRONG"
              : String(rawLit.literaryVerdict).toUpperCase() === "ACCEPTABLE"
                ? "ACCEPTABLE"
                : "NEEDS_POLISH",
          characterCharmAndVoice: String(rawLit.characterCharmAndVoice ?? ""),
          proseAndPacingNote: String(rawLit.proseAndPacingNote ?? ""),
          seamAndRedundancyIssues: Array.isArray(rawLit.seamAndRedundancyIssues)
            ? rawLit.seamAndRedundancyIssues.map(String)
            : []
        }
      : null;

    const modelReview: AdversarialCriticModelOutput = parsed
      ? {
          rawScore: Number.isFinite(Number(parsed.rawScore)) ? Number(parsed.rawScore) : 55,
          rawVerdict: String(parsed.rawVerdict).toUpperCase() === "PASS" ? "PASS" : "REVISE",
          ...(parsed.dimensionScores && typeof parsed.dimensionScores === "object"
            ? { dimensionScores: parsed.dimensionScores as AdversarialCriticModelOutput["dimensionScores"] }
            : {}),
          ...(literaryReview ? { literaryReview } : {}),
          strengthsToKeep: Array.isArray(parsed.strengthsToKeep) ? parsed.strengthsToKeep.map(String) : [],
          p0Issues: Array.isArray(parsed.p0Issues) ? parsed.p0Issues.map(String) : [],
          p1Issues: Array.isArray(parsed.p1Issues) ? parsed.p1Issues.map(String) : [],
          p2Issues: Array.isArray(parsed.p2Issues) ? parsed.p2Issues.map(String) : [],
          minimalFixPlan: String(parsed.minimalFixPlan ?? "")
        }
      : {
          rawScore: 55,
          rawVerdict: "REVISE",
          strengthsToKeep: [],
          p0Issues: ["[CRITIC_PARSE_FALLBACK] 审稿响应未按严格 JSON 返回，保守判为 REVISE。"],
          p1Issues: [],
          p2Issues: [],
          minimalFixPlan: response.message?.content ?? ""
        };

    const gated = applyCriticP0VetoGate(deterministicGate, modelReview);
    return {
      score: gated.score,
      rawModelScore: modelReview.rawScore,
      verdict: gated.verdict,
      canPromoteCanon: gated.canPromoteCanon,
      vetoedByP0: gated.vetoedByP0,
      engineeringPassed: deterministicGate.passed,
      deterministicGate,
      literaryReview,
      modelReview,
      mergedP0Issues: gated.mergedP0Issues,
      injectedSkills: skillBundle.receipts,
      criticModelId: `${provider.providerId}:${provider.modelId}`,
      ...(response.usage
        ? {
            usage: {
              inputTokens: response.usage.inputTokens,
              outputTokens: response.usage.outputTokens,
              ...(response.usage.cachedTokens !== undefined ? { cachedTokens: response.usage.cachedTokens } : {})
            }
          }
        : {})
    };
  }
}
