import type {
  ActiveDeadlineRecord,
  LiveNarrativeStateSnapshot,
  SceneExitSnapshot,
  TemporalWikiEntry,
  VerbatimQuoteRecord
} from "@narrative-os/contracts";
import {
  expandNumeralTermVariants,
  extractDerivedTriggerTerms,
  matchesWikiKeyword
} from "../wiki/lorebook-trigger-scanner.js";
import {
  approximateCalendarDays,
  createEntityAliasResolver,
  parseChineseCalendarComponents,
  parseChineseSmallNumber,
  parseCultivationRealmTier,
  resolveCalendarDayIndexWithRollover
} from "../wiki/story-progress-ledger.js";

export type DeterministicGateCode =
  | "TIMELINE_REGRESSION"
  | "RELATIVE_TIME_MISMATCH"
  | "REALM_DRIFT"
  | "DISABLED_ENTITY_REUSED"
  | "ITEM_PROPERTY_DRIFT"
  | "RELATION_POLARITY_FLIP"
  | "SPOILER_LEAK"
  | "LITERAL_COUNT_MISMATCH"
  | "CHAPTER_OPENING_DUPLICATION"
  | "DEAD_CHARACTER_ACTING"
  | "STATE_ANOMALY_CARRIED"
  | "HALLUCINATED_CALLBACK_QUOTE"
  | "UNHANDLED_DEADLINE_SKIP"
  | "SCENE_EXIT_TELEPORT"
  | "PROP_APPEARANCE_DRIFT";

export interface DeterministicGateFinding {
  readonly code: DeterministicGateCode;
  readonly severity: "P0" | "P1";
  readonly message: string;
  readonly evidence?: string | undefined;
}

export type StyleAlertCode =
  | "ADJECTIVE_ADVERB_STACKING"
  | "CLICHE_CHAPTER_ENDING"
  | "MODERN_MEME_INTRUSION"
  | "FAKE_FLIP_SENTENCE"
  | "RECORD_LOG_CLICHE"
  | "SHORT_PARAGRAPH_STACCATO"
  | "SAME_SENTENCE_IDIOM_DUP";

export interface StyleDiagnosticAlert {
  readonly code: StyleAlertCode;
  readonly count: number;
  readonly samples: readonly string[];
  readonly note: string;
}

export interface PriorChapterTextRef {
  readonly chapterOrder: number;
  readonly text: string;
}

export interface DeterministicFixtureAliasRule {
  readonly subjectPattern: RegExp;
  readonly extraTerms: readonly string[];
}

export interface DeterministicGateRuleConfig {
  /** Extra/custom fixture-to-synonym rules for destroyed/relocated physical objects. */
  readonly fixtureAliasRules?: readonly DeterministicFixtureAliasRule[] | undefined;
  /** Extra/custom place synonym groups for scene-exit teleport detection. */
  readonly placeSynonymGroups?: readonly (readonly string[])[] | undefined;
  /** Extra project-specific forbidden spoiler patterns beyond SPOILER_HIDDEN Wiki entries. */
  readonly extraSpoilerPatterns?: readonly RegExp[] | undefined;
  /** Custom procedural record-log cliché patterns overriding defaults. */
  readonly proceduralClichePatterns?: readonly RegExp[] | undefined;
}

export interface DeterministicChapterGateInput {
  readonly chapterOrder: number;
  readonly draftText: string;
  readonly liveState?: LiveNarrativeStateSnapshot | undefined;
  readonly wikiEntries?: readonly TemporalWikiEntry[] | undefined;
  readonly previousChapterTailText?: string | undefined;
  /** Actual prior chapter texts for deterministic verbatim callback-quote verification. */
  readonly priorChapterTexts?: readonly PriorChapterTextRef[] | undefined;
  /** Structured exit snapshot from the immediately preceding scene or chapter. */
  readonly previousSceneExit?: SceneExitSnapshot | undefined;
  /** Physical appearance constraints for props/characters (e.g., { "断剑残片": ["无剑柄"], "陈师兄": ["青袍"] }). */
  readonly propAppearanceSpecs?: Readonly<Record<string, readonly string[]>> | undefined;
  /** Optional configurable pattern rules for project/genre-specific fixtures, places, and style alerts. */
  readonly ruleConfig?: DeterministicGateRuleConfig | undefined;
}

export interface DeterministicChapterGateResult {
  readonly passed: boolean;
  readonly canPromoteCanon: boolean;
  readonly p0Findings: readonly DeterministicGateFinding[];
  readonly p1Findings: readonly DeterministicGateFinding[];
  readonly styleAlerts: readonly StyleDiagnosticAlert[];
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/(?<=[。！？!?][”’」』】）]?)(?![”’」』】）])\s*|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function extractCjkNgrams(text: string, n = 4): Set<string> {
  const clean = text.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "");
  const out = new Set<string>();
  for (let i = 0; i <= clean.length - n; i += 1) {
    out.add(clean.slice(i, i + n));
  }
  return out;
}

function clipEvidence(text: string, maxLen = 100): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 3)}...`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findEarliestTermMatch(
  text: string,
  terms: readonly string[]
): { readonly term: string; readonly index: number } | null {
  let best: { term: string; index: number } | null = null;
  for (const term of terms) {
    if (!term) continue;
    const idx = text.indexOf(term);
    if (idx === -1) continue;
    if (!best || idx < best.index || (idx === best.index && term.length > best.term.length)) {
      best = { term, index: idx };
    }
  }
  return best;
}

const DEFAULT_FIXTURE_ALIAS_RULES: readonly DeterministicFixtureAliasRule[] = [
  { subjectPattern: /门$/, extraTerms: ["院门", "木门", "大门"] },
  { subjectPattern: /酒壶|酒葫芦|酒囊|酒坛/, extraTerms: ["酒壶", "酒葫芦", "酒囊", "酒坛"] },
  { subjectPattern: /(?:木|铁|石)?桶|缸|瓮/, extraTerms: ["木桶", "土墩", "泥墩"] },
  { subjectPattern: /炉|灶|火盆|炭盆/, extraTerms: ["炉", "炉子", "炭火", "炉灰"] }
];

const DEFAULT_PLACE_SYNONYM_RULES: readonly DeterministicFixtureAliasRule[] = [
  { subjectPattern: /库(?:房)?$/, extraTerms: ["库房", "院子里", "院内"] },
  { subjectPattern: /院(?:子|落)?$/, extraTerms: ["院子里", "院内"] },
  { subjectPattern: /(?:大)?厅|(?:正|偏)?堂$/, extraTerms: ["厅内", "堂内"] },
  { subjectPattern: /阁|楼|塔$/, extraTerms: ["楼内", "阁内"] }
];

const DEFAULT_PROCEDURAL_CLICHE_PATTERNS: readonly RegExp[] = [
  /(?:折成[二三四]折|压平纸角|揣回(?:内袋|怀里|袖中)|又(?:数|清点|检查)了一遍|几样东西都还在|核对(?:了)?一遍(?:账目|清单|物件)|(?:把|用)[^。！？\n]{0,4}纸(?:包好|包进|展开|裹好))/g
];

const MEMORY_OR_HYPOTHETICAL_RE = /(?:回忆|想起|当年|生前|十年前|三十年前|梦里|梦中|如果|若是|假如|幻想|幻化|幻觉|尸体|干尸|遗体|灵位|牌位|传闻|据说)/;

const MATERIAL_CONFLICT_GROUPS: readonly (readonly string[])[] = [
  ["青瓷", "白玉", "羊脂玉", "粗瓷", "黑铁", "紫檀", "青铜", "玄铁", "铅盒", "木盒", "陶瓶"],
  ["瓷瓶", "玉瓶", "铁罐", "木匣", "剑匣", "铅盒", "布袋"],
  ["酒壶", "酒葫芦", "酒囊", "酒坛"]
];

function findOpposingMaterialInText(expectedSpec: string, text: string): string | null {
  for (const group of MATERIAL_CONFLICT_GROUPS) {
    const expectedToken = group.find((token) => expectedSpec.includes(token));
    if (!expectedToken) continue;
    for (const other of group) {
      if (other === expectedToken) continue;
      if (text.includes(other) && !text.includes(expectedToken)) {
        return `${expectedToken} -> ${other}`;
      }
    }
  }
  // Common Chinese container material shorthand (e.g. "青瓷药瓶" vs "白玉小瓶")
  if (expectedSpec.includes("青瓷") && /白玉(?:小)?瓶|玉瓶/.test(text) && !text.includes("青瓷")) {
    return "青瓷药瓶 -> 白玉小瓶";
  }
  if (expectedSpec.includes("白玉") && /青瓷(?:药)?瓶|粗瓷瓶/.test(text) && !text.includes("白玉")) {
    return "白玉瓶 -> 青瓷瓶";
  }
  return null;
}

/**
 * Deterministic, zero-LLM Chapter Verification Gate.
 * Catches verifiable P0 continuity/invariant violations and produces non-blocking P2 style diagnostics.
 */
export function runDeterministicChapterGate(
  input: DeterministicChapterGateInput
): DeterministicChapterGateResult {
  const p0Findings: DeterministicGateFinding[] = [];
  const p1Findings: DeterministicGateFinding[] = [];
  const styleAlerts: StyleDiagnosticAlert[] = [];

  const text = (input.draftText ?? "").replace(/\r\n/g, "\n");
  const sentences = splitSentences(text);
  const paragraphs = splitParagraphs(text);
  const live = input.liveState;
  const aliasResolver = createEntityAliasResolver(input.wikiEntries);
  const fixtureAliasRules = [
    ...DEFAULT_FIXTURE_ALIAS_RULES,
    ...(input.ruleConfig?.fixtureAliasRules ?? [])
  ];

  // 0. Carry forward any P0 state anomalies recorded on the current chapter in LiveNarrativeState
  if (live?.stateAnomalies) {
    for (const anomaly of live.stateAnomalies) {
      if (anomaly.chapterOrder === input.chapterOrder) {
        p0Findings.push({
          code: "STATE_ANOMALY_CARRIED",
          severity: anomaly.severity,
          message: anomaly.message
        });
      }
    }
  }

  // 1. Timeline monotonicity & relative elapsed-time checks (year-rollover aware)
  const priorDayIndex = live?.timeline?.dayIndex;
  const priorDateLabel = live?.timeline?.currentDate ?? "";
  const priorExplicitYear = parseChineseCalendarComponents(priorDateLabel)?.year;
  let runningDayIndex = priorDayIndex;
  let runningExplicitYear = priorExplicitYear;
  let lastDatePos = -1;

  const dateRegex = /(?:(?:第\s*)?\d{1,5}\s*年[·・\s\-]*)?([正冬腊一二三四五六七八九十\d]{1,2}月(?:初[一二三四五六七八九十]|[一二三四五六七八九十廿卅]{1,3}|\d{1,2})日?)/g;
  const dateMentions: Array<{ dateStr: string; dayIndex: number; pos: number; context: string }> = [];
  for (const match of text.matchAll(dateRegex)) {
    const rawMatch = match[0]!;
    const dateStr = match[1]!;
    const pos = match.index ?? 0;
    const context = text.slice(Math.max(0, pos - 35), Math.min(text.length, pos + 45));
    if (MEMORY_OR_HYPOTHETICAL_RE.test(context)) continue;
    const preContext = text.slice(Math.max(0, pos - 16), pos);
    const resolved = resolveCalendarDayIndexWithRollover(
      rawMatch,
      { dayIndex: runningDayIndex, explicitYear: runningExplicitYear },
      preContext
    );
    if (!resolved) continue;
    dateMentions.push({ dateStr, dayIndex: resolved.dayIndex, pos, context });

    if (runningDayIndex !== undefined) {
      if (resolved.dayIndex < runningDayIndex) {
        p0Findings.push({
          code: "TIMELINE_REGRESSION",
          severity: "P0",
          message: `正文出现日期「${dateStr}」(dayIndex=${resolved.dayIndex})，早于前文既定时间（${priorDateLabel || `dayIndex=${runningDayIndex}`}），存在时间线倒退。`,
          evidence: clipEvidence(context)
        });
      } else {
        const between = text.slice(Math.max(0, lastDatePos), pos);
        if (/(?:数日之后|数日后|几天之后|几天后|过了数日|过了几天)/.test(between)) {
          const dayDiff = approximateCalendarDays(resolved.dayIndex) - approximateCalendarDays(runningDayIndex);
          if (dayDiff <= 1) {
            p0Findings.push({
              code: "TIMELINE_REGRESSION",
              severity: "P0",
              message: `正文写明「数日之后/几天后」，但日期从 dayIndex=${runningDayIndex} 仅推进到「${dateStr}」(dayIndex=${resolved.dayIndex}，差值 ${dayDiff} 天)，时间线自相矛盾。`,
              evidence: clipEvidence(context)
            });
          }
        }
      }
    }
    runningDayIndex = resolved.dayIndex;
    if (resolved.explicitYear !== undefined) {
      runningExplicitYear = resolved.explicitYear;
    }
    lastDatePos = pos;
  }

  // Relative elapsed-time mismatch (e.g. Ch20 calling a Ch4-5 anomaly "昨儿个刚收容")
  if (live?.entityStates && live.entityStates.length > 0) {
    const effectiveCurrentDay = dateMentions.at(-1)?.dayIndex ?? priorDayIndex;
    for (const entity of live.entityStates) {
      const entityTerms = Array.from(
        new Set([entity.entity, ...aliasResolver.getTermsForSubject(entity.entity), ...extractDerivedTriggerTerms(entity.entity)])
      ).filter((t) => t.length >= 2);
      for (const s of sentences) {
        if (!/(?:昨儿个|昨儿|昨天|昨日)(?:才|刚)/.test(s)) continue;
        if (!entityTerms.some((term) => s.includes(term))) continue;
        const chapterGap = input.chapterOrder - entity.firstRecordedChapterOrder;
        const dayGap =
          effectiveCurrentDay !== undefined && entity.firstRecordedDayIndex !== undefined
            ? approximateCalendarDays(effectiveCurrentDay) - approximateCalendarDays(entity.firstRecordedDayIndex)
            : undefined;
        if (chapterGap >= 4 || (dayGap !== undefined && dayGap >= 3)) {
          p0Findings.push({
            code: "RELATIVE_TIME_MISMATCH",
            severity: "P0",
            message: `实体「${entity.entity}」早于第${entity.firstRecordedChapterOrder}章即已收容/登记，但第${input.chapterOrder}章正文仍称其为「昨儿/昨日刚…」，相对时间表述错误。`,
            evidence: clipEvidence(s)
          });
          break;
        }
      }
    }
  }

  // 2. Character cultivation realm drift check (alias-aware & clause-scoped subject attribution)
  if (live?.characterAttrs && live.characterAttrs.length > 0) {
    const realmAttrs = live.characterAttrs.filter((a) => a.attrKey === "REALM");
    const knownCharEntities = new Map<string, readonly string[]>();
    const registerChar = (raw: string) => {
      const canonical = aliasResolver.resolve(raw).canonicalName || raw.trim();
      if (canonical.length < 2) return;
      const key = canonical.toLowerCase();
      if (!knownCharEntities.has(key)) {
        const terms = Array.from(new Set([canonical, raw.trim(), ...aliasResolver.getTermsForSubject(canonical)])).filter(
          (t) => t.length >= 2
        );
        knownCharEntities.set(key, terms);
      }
    };
    for (const a of realmAttrs) registerChar(a.character);
    for (const c of live.characterStates ?? []) registerChar(c.name);
    for (const e of input.wikiEntries ?? []) {
      if (e.category === "CHARACTER") registerChar(e.title);
    }

    const realmMentionRegex = /(渡劫|大乘|合体|炼虚|化神|元婴|金丹|筑基|炼气|练气)(?:期|初期|中期|后期|圆满|真元|修士|威压|[一二三四五六七八九十\d]+层)?/;
    for (const attr of realmAttrs) {
      const expectedTier = parseCultivationRealmTier(attr.value);
      if (expectedTier === undefined) continue;
      const canonicalChar = aliasResolver.resolve(attr.character).canonicalName || attr.character;
      const canonicalKey = canonicalChar.toLowerCase();
      const subjectTerms = knownCharEntities.get(canonicalKey) ?? aliasResolver.getTermsForSubject(attr.character);
      const otherCharTerms: string[] = [];
      for (const [k, terms] of knownCharEntities.entries()) {
        if (k === canonicalKey) continue;
        otherCharTerms.push(...terms);
      }

      for (const s of sentences) {
        const hit = findEarliestTermMatch(s, subjectTerms);
        if (!hit) continue;
        if (/(?:突破|破境|晋升|凝结|结丹|成功筑基|筑基无望|不是|并非|远不如|比不上|面对|对抗|遭遇|看向|望着|身旁的|身侧|身旁|迎着|多看)/.test(s)) {
          continue;
        }
        if (MEMORY_OR_HYPOTHETICAL_RE.test(s)) continue;
        // Stay within the same narrative/dialogue segment (do not cross opening quote "“" into dialogue about someone else)
        const beforeName = s.slice(0, hit.index);
        if (otherCharTerms.some((other) => beforeName.includes(other))) {
          continue;
        }
        let localWindow = s.slice(hit.index, Math.min(s.length, hit.index + 48));
        const quotePos = localWindow.indexOf("“");
        if (quotePos > 0) {
          localWindow = localWindow.slice(0, quotePos);
        }
        const m = realmMentionRegex.exec(localWindow);
        if (!m) continue;
        const mentionedTier = parseCultivationRealmTier(m[0]);
        if (mentionedTier !== undefined && mentionedTier !== expectedTier) {
          const between = localWindow.slice(hit.term.length, m.index);
          if (
            /(?:师姐|师兄|长老|掌门|圣子|修士|弟子|魔修|敌人|你一个|他一个|那名|这位|这个|那个|眼前|只有|不过)/.test(between) ||
            otherCharTerms.some((other) => between.includes(other))
          ) {
            continue;
          }
          p0Findings.push({
            code: "REALM_DRIFT",
            severity: "P0",
            message: `角色「${attr.character}」${hit.term !== attr.character ? `（别名「${hit.term}」）` : ""}既定境界为「${attr.value}」(Ch${attr.updatedChapterOrder})，本章未见突破事件却描写为「${m[0]}」。`,
            evidence: clipEvidence(s)
          });
          break;
        }
      }
    }
  }

  // 3. Disabled / destroyed entity or physical fixture reused as intact/active check
  const fixtureIntactUseRe =
    /(?:重新被合拢|合拢|关上|推开|撞开|踹开|木栓撞|重重拍在[^。！？\n]{0,12}门上|贴在[^。！？\n]{0,12}门上)/;
  if (live?.entityStates && live.entityStates.length > 0) {
    for (const entity of live.entityStates) {
      if (entity.status !== "DISABLED" && entity.status !== "DESTROYED") continue;
      const terms = Array.from(new Set([entity.entity, ...extractDerivedTriggerTerms(entity.entity)])).filter(
        (t) => t.length >= 2
      );
      const isDoorFixture = /门/.test(entity.entity);
      const matchTerms = isDoorFixture ? Array.from(new Set([...terms, "院门", "木门"])) : terms;
      for (const para of paragraphs) {
        if (!matchTerms.some((term) => para.includes(term))) continue;
        if (/(?:修复|修好|换了新|重装|恢复|重启|复苏|重铸|已经失效|无法使用|彻底报废|不能再|早已瘫痪|门框|门柱|门墩|残破|碎裂|只剩门框)/.test(para)) continue;
        const activeReuse =
          /(?:释放|散发.*(?:模因|波动|声波|精神|气息|威压)|发动|模仿.*杀意|大声复读|冲向|对撞|对冲|触发规则)/.test(para) ||
          (isDoorFixture && fixtureIntactUseRe.test(para));
        if (activeReuse) {
          p0Findings.push({
            code: "DISABLED_ENTITY_REUSED",
            severity: "P0",
            message: `异常/实体/设施「${entity.entity}」已于 Ch${entity.updatedChapterOrder} 处于 ${entity.status} 状态（${entity.conditionNote ?? "不可用/已损毁"}），本章未交代修复却按完好/可用状态继续使用。`,
            evidence: clipEvidence(para)
          });
          break;
        }
      }
    }
  }

  // 4. Item material / container / location / thermal / owner / destroyed-fixture continuity checks
  if (live?.itemStates && live.itemStates.length > 0) {
    const knownCharPool = new Map<string, { readonly canonical: string; readonly terms: readonly string[] }>();
    const addKnownChar = (raw: string) => {
      const canonical = aliasResolver.resolve(raw).canonicalName || raw.trim();
      if (canonical.length < 2) return;
      const key = canonical.toLowerCase();
      if (!knownCharPool.has(key)) {
        const terms = Array.from(new Set([canonical, raw.trim(), ...aliasResolver.getTermsForSubject(canonical)])).filter(
          (t) => t.length >= 2
        );
        knownCharPool.set(key, { canonical, terms });
      }
    };
    for (const c of live.characterStates ?? []) addKnownChar(c.name);
    for (const a of live.characterAttrs ?? []) addKnownChar(a.character);
    for (const e of input.wikiEntries ?? []) {
      if (e.category === "CHARACTER") addKnownChar(e.title);
    }

    for (const item of live.itemStates) {
      const baseTerms = Array.from(
        new Set([
          item.item,
          item.canonicalKey,
          ...aliasResolver.getTermsForSubject(item.item),
          ...extractDerivedTriggerTerms(item.item)
        ])
      ).filter((t) => t.length >= 2);
      const isDoorItem = /门/.test(item.item);
      const cleanItemName = item.item.trim();
      const cleanContainer = item.container?.trim() ?? "";
      const subjectProbe = cleanContainer ? `${cleanItemName} ${cleanContainer}` : cleanItemName;
      const matchedRuleTerms = fixtureAliasRules
        .filter(
          (rule) =>
            rule.subjectPattern.test(cleanItemName) ||
            (cleanContainer.length > 0 && rule.subjectPattern.test(cleanContainer)) ||
            rule.subjectPattern.test(subjectProbe)
        )
        .flatMap((rule) => rule.extraTerms);
      const itemTerms = Array.from(new Set([...baseTerms, ...matchedRuleTerms])).filter((t) => t.length >= 1);

      // 4a. Destroyed physical fixture / item reused as intact (e.g. broken gate closed/bolted/posted on)
      if (item.status === "DESTROYED" && isDoorItem) {
        for (const para of paragraphs) {
          if (!itemTerms.some((t) => para.includes(t))) continue;
          if (/(?:修好|换了新|重装|门框|门柱|门墩|碎裂|残木|缺口|空荡荡的门洞)/.test(para)) continue;
          if (fixtureIntactUseRe.test(para)) {
            p0Findings.push({
              code: "DISABLED_ENTITY_REUSED",
              severity: "P0",
              message: `场景设施「${item.item}」已于 Ch${item.updatedChapterOrder} 损毁（${item.note ?? "DESTROYED"}），本章未交代修复却当作完好院门开关/贴符/撞门栓。`,
              evidence: clipEvidence(para)
            });
            break;
          }
        }
      }

      // 4b. Material / container property drift (including 青瓷酒壶 -> 青铜酒葫芦)
      const expectedSpec = [item.material ?? "", item.container ?? ""].filter(Boolean).join(" ");
      if (expectedSpec) {
        for (const para of paragraphs) {
          if (!itemTerms.some((t) => para.toLowerCase().includes(t.toLowerCase()))) continue;
          if (/(?:换瓶|换装|转装|重铸|重新装入|另找|换了个)/.test(para)) continue;
          const mismatch = findOpposingMaterialInText(expectedSpec, para);
          if (mismatch) {
            p0Findings.push({
              code: "ITEM_PROPERTY_DRIFT",
              severity: "P0",
              message: `物品「${item.item}」既定材质/容器为「${expectedSpec}」(Ch${item.updatedChapterOrder})，本章正文却出现冲突描写（${mismatch}）。`,
              evidence: clipEvidence(para)
            });
            break;
          }
        }
      }

      // 4c. Thermal / physical state polarity drift (e.g. cold furnace vs "未熄的余温")
      if (item.note && /(?:冷透|早已冷透|已熄|熄冷|无余温)/.test(item.note)) {
        for (const para of paragraphs) {
          if (!itemTerms.some((t) => para.includes(t))) continue;
          if (/(?:重新生火|点燃|生起火|重新燃起|并无余温|没有余温|连一丝余温都没有)/.test(para)) continue;
          if (/(?:未熄的余温|炭火未熄|炉火正旺|余温尚存|温热的炭火)/.test(para)) {
            p0Findings.push({
              code: "ITEM_PROPERTY_DRIFT",
              severity: "P0",
              message: `设施「${item.item}」既定状态为「${item.note}」(Ch${item.updatedChapterOrder})，本章未交代重新生火却出现「未熄的余温」等矛盾描写。`,
              evidence: clipEvidence(para)
            });
            break;
          }
        }
      }

      // 4d. Fixture location drift (e.g. barrel at 西墙角 vs 院中央 without relocation)
      if (item.location && /(?:墙角|西墙角|东墙角|角落)/.test(item.location)) {
        for (const para of paragraphs) {
          if (!itemTerms.some((t) => para.includes(t))) continue;
          if (/(?:搬到|移到|拖到|抬到|挪到|搬至|移至)/.test(para)) continue;
          if (/(?:院中央|院子正中|院子中央|院落中央|大院正中)/.test(para)) {
            p0Findings.push({
              code: "ITEM_PROPERTY_DRIFT",
              severity: "P0",
              message: `物件「${item.item}」既定位置为「${item.location}」(Ch${item.updatedChapterOrder})，本章未交代搬动却写成了「院中央」。`,
              evidence: clipEvidence(para)
            });
            break;
          }
        }
      }

      // 4e. Silent item owner transfer check (alias-aware)
      if (item.status === "HELD" && item.owner && item.item.length >= 2) {
        const handoffCueRe = /(?:递给|交给|接过|拿去|借给|顺手递|递过去|交予|塞给|从[^。！？\n]{0,8}手里接)/;
        const holdingRe = /(?:手中那块|手里那块|托在掌心|拿在手里|攥在手里|从怀里摸出|从袖里掏出)/;
        const ownerCanonical = aliasResolver.resolve(item.owner).canonicalName || item.owner;
        const ownerKey = ownerCanonical.toLowerCase();
        const ownerTerms = Array.from(
          new Set([item.owner, ownerCanonical, ...aliasResolver.getTermsForSubject(ownerCanonical)])
        ).filter((t) => t.length >= 2);
        const ownerItemTerms = Array.from(
          new Set([item.item, item.canonicalKey, ...aliasResolver.getTermsForSubject(item.item)])
        ).filter((t) => t.length >= 2);

        for (const para of paragraphs) {
          if (!ownerItemTerms.some((t) => para.includes(t))) continue;
          const idxInText = text.indexOf(para);
          const beforeAndHere = text.slice(0, Math.max(0, idxInText) + para.length);
          if (handoffCueRe.test(beforeAndHere)) break;
          if (ownerTerms.some((t) => para.includes(t))) continue;
          const otherHolders: string[] = [];
          for (const [key, charInfo] of knownCharPool.entries()) {
            if (key === ownerKey) continue;
            const matchedAlias = charInfo.terms.find((term) => para.includes(term));
            if (matchedAlias) {
              otherHolders.push(
                matchedAlias !== charInfo.canonical ? `${charInfo.canonical}（${matchedAlias}）` : charInfo.canonical
              );
            }
          }
          if (otherHolders.length > 0 && holdingRe.test(para)) {
            p0Findings.push({
              code: "ITEM_PROPERTY_DRIFT",
              severity: "P0",
              message: `物品「${item.item}」既定持有人为「${item.owner}」(Ch${item.updatedChapterOrder})，但本章未交代交接过程便写成了由「${otherHolders[0]}」直接持有。`,
              evidence: clipEvidence(para)
            });
            break;
          }
        }
      }
    }
  }

  // 4f. Unsealed open physical breach check from previousSceneExit.narrativeContinuation.openPhysicalStates
  const openStates = input.previousSceneExit?.narrativeContinuation?.openPhysicalStates ?? [];
  for (const stateDesc of openStates) {
    if (!/(?:撬开|缺口|破口)/.test(stateDesc)) continue;
    const isTopBreach = /(?:上部|顶盖|桶盖|上层|上方)/.test(stateDesc);
    const declaresSealed = /(?:封好了|封死|封固|彻底稳固|滴水不漏)/.test(text);
    if (isTopBreach && declaresSealed) {
      const addressesTopClosure = /(?:上部|顶部|顶盖|桶盖|撬开.*缺口|缺口.*填|缺口.*封|内外缝隙|盖缝|顶上)/.test(text);
      if (!addressesTopClosure) {
        p0Findings.push({
          code: "ITEM_PROPERTY_DRIFT",
          severity: "P0",
          message: `前文存在未闭合的物理缺口状态「${stateDesc}」，本章宣告封存完成却仅描写底座封堵、未交代如何封死此前撬开的上部缺口。`,
          evidence: stateDesc
        });
      }
    }
  }

  // 5. Directed debt polarity flip check (alias-aware)
  if (live?.relations && live.relations.length > 0) {
    const activeDebts = live.relations.filter((r) => r.active && r.relationType === "DEBT");
    for (const debt of activeDebts) {
      const fromTerms = Array.from(
        new Set([debt.from, ...aliasResolver.getTermsForSubject(debt.from)])
      ).filter((t) => t.length >= 2);
      const toTerms = Array.from(
        new Set([debt.to, ...aliasResolver.getTermsForSubject(debt.to)])
      ).filter((t) => t.length >= 2);
      const directFlipRe =
        fromTerms.length > 0 && toTerms.length > 0
          ? new RegExp(
              `(?:${toTerms.map(escapeRegExp).join("|")})[^。！？\\n]{0,8}欠[^。！？\\n]{0,8}(?:${fromTerms.map(escapeRegExp).join("|")})`
            )
          : null;

      for (const para of paragraphs) {
        const fromHit = findEarliestTermMatch(para, fromTerms);
        const toHit = findEarliestTermMatch(para, toTerms);
        if (!fromHit || !toHit) continue;
        // Pattern A: debtor (or alias) speaking to creditor (or alias) saying "你欠我(的)"
        const quoteIdx = para.indexOf("“");
        const fromSpeaks = quoteIdx !== -1 && fromHit.index < quoteIdx && /你欠我/.test(para.slice(quoteIdx));
        // Pattern B: direct narration "${to}欠${from}"
        const directFlip = directFlipRe ? directFlipRe.test(para) : false;
        if ((fromSpeaks || directFlip) && !/(?:反欠|互欠|新借|抵消)/.test(para)) {
          p0Findings.push({
            code: "RELATION_POLARITY_FLIP",
            severity: "P0",
            message: `债务方向反转：既定状态为「${debt.from} 欠 ${debt.to}」（${debt.value}），但本章写成「${debt.to} 欠 ${debt.from}」。`,
            evidence: clipEvidence(para)
          });
          break;
        }
      }
    }
  }

  // 6. Hidden spoiler leak check (100% Wiki-driven + numeral-variant expansion + optional custom patterns)
  const spoilerEntries = (input.wikiEntries ?? []).filter(
    (entry) =>
      entry.visibility === "SPOILER_HIDDEN" &&
      (entry.revealChapterOrder === undefined || entry.revealChapterOrder > input.chapterOrder)
  );
  const checkedSpoilerTerms = new Set<string>();
  for (const secret of spoilerEntries) {
    const baseTerms = Array.from(
      new Set([
        secret.title.trim(),
        ...secret.aliases.map((a) => a.trim()),
        ...extractDerivedTriggerTerms(secret.title, secret.aliases)
      ])
    ).filter((t) => t.length >= 3);
    const expandedTerms = Array.from(new Set(baseTerms.flatMap((t) => expandNumeralTermVariants(t))));
    for (const term of expandedTerms) {
      if (checkedSpoilerTerms.has(term)) continue;
      checkedSpoilerTerms.add(term);
      if (matchesWikiKeyword(text, term)) {
        const idx = text.toLowerCase().indexOf(term.toLowerCase());
        p0Findings.push({
          code: "SPOILER_LEAK",
          severity: "P0",
          message: `本章(Ch${input.chapterOrder})提前泄漏了隐藏暗线词条「${secret.title}」的未解锁关键术语「${term}」（解锁章：${secret.revealChapterOrder ?? "后期未定"}）。`,
          evidence: idx >= 0 ? clipEvidence(text.slice(Math.max(0, idx - 30), idx + 60)) : term
        });
        break;
      }
    }
  }
  for (const extraSpoilerRe of input.ruleConfig?.extraSpoilerPatterns ?? []) {
    const m = extraSpoilerRe.exec(text);
    if (m && !p0Findings.some((f) => f.code === "SPOILER_LEAK")) {
      p0Findings.push({
        code: "SPOILER_LEAK",
        severity: "P0",
        message: `本章(Ch${input.chapterOrder})正文命中禁止提前释放的剧透模式「${m[0]}」。`,
        evidence: clipEvidence(text.slice(Math.max(0, m.index - 30), m.index + 60))
      });
    }
  }

  // 7. Literal plaque / title character-count mismatch check (e.g. "四个...大字——【镇异阁】")
  const countBeforeTitle = /([一二两三四五六七八九十\d])个[^。！？\n]{0,36}大字[^。！？\n]{0,36}[\s\*]*[【\[「“《]([\u4e00-\u9fff]{1,12})[】\]」”》]/g;
  for (const m of text.matchAll(countBeforeTitle)) {
    const claimed = parseChineseSmallNumber(m[1]!);
    const titleStr = m[2]!;
    if (claimed !== undefined && claimed !== titleStr.length) {
      p0Findings.push({
        code: "LITERAL_COUNT_MISMATCH",
        severity: "P0",
        message: `牌匾/专名字数低级错误：正文声称「${m[1]}个大字」，但实际内容「${titleStr}」为 ${titleStr.length} 个字。`,
        evidence: clipEvidence(m[0])
      });
    }
  }
  const titleBeforeCount = /[【\[「“《]([\u4e00-\u9fff]{1,12})[】\]」”》][^。！？\n]{0,24}([一二两三四五六七八九十\d])个[^。！？\n]{0,16}大字/g;
  for (const m of text.matchAll(titleBeforeCount)) {
    const titleStr = m[1]!;
    const claimed = parseChineseSmallNumber(m[2]!);
    if (claimed !== undefined && claimed !== titleStr.length) {
      p0Findings.push({
        code: "LITERAL_COUNT_MISMATCH",
        severity: "P0",
        message: `牌匾/专名字数低级错误：「${titleStr}」为 ${titleStr.length} 个字，正文却写成「${m[2]}个大字」。`,
        evidence: clipEvidence(m[0])
      });
    }
  }

  // 8. Cross-chapter opening duplication check (general book-agnostic CJK 2/3/4-gram containment)
  if (input.previousChapterTailText && input.previousChapterTailText.trim().length >= 40 && text.length >= 40) {
    const prevTail = input.previousChapterTailText.trim().slice(-1200);
    const curHead = text.slice(0, 1200);
    const computeContainment = (n: number): number => {
      const prevSet = extractCjkNgrams(prevTail, n);
      const curSet = extractCjkNgrams(curHead, n);
      if (prevSet.size === 0 || curSet.size === 0) return 0;
      let shared = 0;
      for (const g of curSet) {
        if (prevSet.has(g)) shared += 1;
      }
      return shared / Math.min(prevSet.size, curSet.size);
    };
    const containment2 = computeContainment(2);
    const containment3 = computeContainment(3);
    const containment4 = computeContainment(4);

    if (containment4 >= 0.10 || (containment3 >= 0.14 && containment2 >= 0.25)) {
      p0Findings.push({
        code: "CHAPTER_OPENING_DUPLICATION",
        severity: "P0",
        message: `本章开头与上一章收尾高度重复（4-gram 重叠 ${(containment4 * 100).toFixed(1)}%，3-gram 重叠 ${(containment3 * 100).toFixed(1)}%，2-gram 重叠 ${(containment2 * 100).toFixed(1)}%），疑似重复演出了上章已发生的收尾场景。`,
        evidence: clipEvidence(curHead, 120)
      });
    }
  }

  // 9. Dead character acting check (alias-aware)
  if (live?.characterStates && live.characterStates.length > 0) {
    const deadChars = live.characterStates.filter((c) => c.status === "DEAD");
    for (const dead of deadChars) {
      const deadTerms = Array.from(
        new Set([dead.name, ...aliasResolver.getTermsForSubject(dead.name)])
      ).filter((t) => t.length >= 2);
      if (deadTerms.length === 0) continue;
      const deadAlt = deadTerms.map(escapeRegExp).join("|");
      const activeActionRe = new RegExp(
        `(?:${deadAlt})(?:\\s*(?:冷冷|缓缓|猛地|突然|笑着|怒声|低声|厉声|沉声)(?:地)?)?(?:说道|笑道|冷笑道|冷哼|站起身|迈步|推开门|抬手|拔剑|喊道|走过来|开口道|大喝|喝道)`
      );
      for (const s of sentences) {
        const hit = findEarliestTermMatch(s, deadTerms);
        if (!hit) continue;
        if (MEMORY_OR_HYPOTHETICAL_RE.test(s)) continue;
        if (activeActionRe.test(s)) {
          p0Findings.push({
            code: "DEAD_CHARACTER_ACTING",
            severity: "P0",
            message: `已阵亡角色「${dead.name}」${hit.term !== dead.name ? `（别名「${hit.term}」）` : ""}(Ch${dead.updatedChapterOrder})在非回忆语境下重新主动行动/发言。`,
            evidence: clipEvidence(s)
          });
          break;
        }
      }
    }
  }

  // 10. Hallucinated verbatim callback quote check (verifies claimed prior quotes against actual prior chapter texts)
  if (input.priorChapterTexts && input.priorChapterTexts.length > 0) {
    const priorTexts = input.priorChapterTexts.filter((p) => p.chapterOrder < input.chapterOrder);
    if (priorTexts.length > 0) {
      const priorNorm = priorTexts
        .map((p) => p.text.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, ""))
        .join("\n");
      const callbackCueRe =
        /(?:(?:死前|生前|临死前|临终前|之前|上回|方才|此前|曾经|当时|那会儿|昨天|昨夜)[^。！？\n]{0,28}(?:说过|念叨过|喊过|叫过|骂过|嚷过|嘀咕过|最后一句话|原话|遗言|那句话|那句)|(?:最后一句话|临终遗言|原话)[^。！？\n]{0,16}(?:是|就是|好像是|似乎是|分明是)|那(?:正是|就是|分明是|竟然是)[^。！？\n]{0,18}(?:死前|生前|临死前|之前|当时)[^。！？\n]{0,16}(?:话|句))/;
      const quoteExtractRe = /[“‘「]([^”’」\n]{4,64})[”’」]/g;

      for (let i = 0; i < sentences.length; i += 1) {
        const s = sentences[i]!;
        if (!callbackCueRe.test(s)) continue;
        const candidateQuotes: string[] = [];
        for (const m of s.matchAll(quoteExtractRe)) {
          if (m[1]) candidateQuotes.push(m[1]);
        }
        // If the callback attribution is in the sentence immediately after the quoted dialogue
        if (candidateQuotes.length === 0 && i > 0) {
          const prevS = sentences[i - 1]!;
          for (const m of prevS.matchAll(quoteExtractRe)) {
            if (m[1]) candidateQuotes.push(m[1]);
          }
        }
        for (const rawQuote of candidateQuotes) {
          const normQuote = rawQuote.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "");
          if (normQuote.length < 4) continue;
          if (priorNorm.includes(normQuote)) continue;
          const qGrams = extractCjkNgrams(normQuote, 4);
          let matchedGrams = 0;
          for (const g of qGrams) {
            if (priorNorm.includes(g)) matchedGrams += 1;
          }
          const matchRatio = qGrams.size > 0 ? matchedGrams / qGrams.size : 0;
          if (matchRatio < 0.35) {
            p0Findings.push({
              code: "HALLUCINATED_CALLBACK_QUOTE",
              severity: "P0",
              message: `正文声称回调前文原话「${rawQuote}」，但在第 1~${input.chapterOrder - 1} 章实际正文中从未出现该台词（4-gram 命中率 ${(matchRatio * 100).toFixed(0)}%），属于脑补虚构台词回调。`,
              evidence: clipEvidence(s)
            });
            break;
          }
        }
      }
    }
  }

  // 11. Unhandled deadline skip check (catches skipping past an active ticking deadline like "今夜子时")
  const activeDeadlinesMap = new Map<string, ActiveDeadlineRecord>();
  for (const d of live?.activeDeadlines ?? []) {
    if (d.status === "ACTIVE") activeDeadlinesMap.set(d.id, d);
  }
  for (const d of input.previousSceneExit?.activeDeadlines ?? []) {
    if (d.status === "ACTIVE") activeDeadlinesMap.set(d.id, d);
  }
  if (activeDeadlinesMap.size > 0) {
    const openingChunk = text.slice(0, 1200);
    const openingDateMention = dateMentions.find((m) => m.pos < 1200);
    const deadlineResolvedCueRe =
      /(?:撑过|熬过|渡过|扛过|挺过|守过|熬到天亮|熬到天明|守到天亮|守了一夜|彻夜|一夜未眠|后半夜|子时一到|子时前后|子时三刻|三更时分|半夜时分|没被吃透|没透|没裂|没破|顶住了|稳住了|化解|撑到天明|熬过子时|渡过子时|炉灰.*撑|铁板.*挡)/;
    for (const deadline of activeDeadlinesMap.values()) {
      if (deadline.createdChapterOrder > input.chapterOrder) continue;
      const jumpedByDay =
        deadline.deadlineDayIndex !== undefined &&
        openingDateMention !== undefined &&
        openingDateMention.dayIndex > deadline.deadlineDayIndex;
      const isNightDeadline = /(?:子时|午夜|半夜|三更|今夜|今宵|入夜|亥时)/.test(
        `${deadline.deadlineTimeOfDay ?? ""} ${deadline.deadlineText}`
      );
      const jumpedPastNight =
        isNightDeadline &&
        /(?:清晨|天亮|天明|次日|翌日|第二天|晨光|鸡鸣|卯时|辰时|朝阳|初升|天刚亮|天色大亮)/.test(
          openingChunk.slice(0, 500)
        );
      if ((jumpedByDay || jumpedPastNight) && !deadlineResolvedCueRe.test(openingChunk)) {
        p0Findings.push({
          code: "UNHANDLED_DEADLINE_SKIP",
          severity: "P0",
          message: `前文存在未解决的硬性倒计时期限「${deadline.deadlineText}：${deadline.description}」(Ch${deadline.createdChapterOrder})，但本章开篇直接跳过该期限进入后续时段且未交代如何度过/化解。`,
          evidence: clipEvidence(openingChunk, 120)
        });
      }
    }
  }

  // 12. Scene exit teleport check (general place-synonym & alias-aware)
  if (input.previousSceneExit?.departedFromLocation) {
    const openingHead = text.slice(0, 750);
    const returnCueRe =
      /(?:回到|返回|押回|放回|释放|折返|带回|重回|走回|赶回|押解回|放了回来|重返|从[^。！？\n]{0,12}回来|离开[^。！？\n]{0,6}(?:堂|牢|狱|营|府|宫|殿)|解开枷锁)/;
    for (const [charName, departedPlace] of Object.entries(input.previousSceneExit.departedFromLocation)) {
      if (!charName || !departedPlace) continue;
      const charTerms = Array.from(new Set([charName, ...aliasResolver.getTermsForSubject(charName)])).filter(
        (t) => t.length >= 2
      );
      const rulePlaceTerms = DEFAULT_PLACE_SYNONYM_RULES.filter((r) => r.subjectPattern.test(departedPlace)).flatMap(
        (r) => r.extraTerms
      );
      const customPlaceTerms = (input.ruleConfig?.placeSynonymGroups ?? [])
        .filter((group) => group.some((tok) => departedPlace.includes(tok)))
        .flat();
      const placeTokens = Array.from(
        new Set([
          departedPlace,
          ...extractDerivedTriggerTerms(departedPlace),
          ...aliasResolver.getTermsForSubject(departedPlace),
          ...rulePlaceTerms,
          ...customPlaceTerms
        ])
      ).filter((t) => t.length >= 2);
      const hasChar = charTerms.some((tok) => openingHead.includes(tok));
      const hasPlace = placeTokens.some((tok) => openingHead.includes(tok));
      if (hasChar && hasPlace && !returnCueRe.test(openingHead)) {
        const exitLoc = input.previousSceneExit.exitLocationsByCharacter[charName] ?? "已离开原场景";
        p0Findings.push({
          code: "SCENE_EXIT_TELEPORT",
          severity: "P0",
          message: `上一场景结束时「${charName}」已离开「${departedPlace}」（退场位置：${exitLoc}），但本章开篇未交代返回/释放过程便直接将其写回「${departedPlace}」，属于空间瞬移断层。`,
          evidence: clipEvidence(openingHead, 120)
        });
      }
    }
  }

  // 13. Physical prop / garment appearance drift check (e.g. "无剑柄" vs "剑柄", "锦袍" vs "灰袍")
  const mergedAppearanceSpecs = new Map<string, string[]>();
  const addSpec = (subject: string, rawTraits: readonly string[]) => {
    const list = mergedAppearanceSpecs.get(subject) ?? [];
    for (const t of rawTraits) {
      const trimmed = t.trim();
      if (trimmed && !list.includes(trimmed)) list.push(trimmed);
    }
    mergedAppearanceSpecs.set(subject, list);
  };
  for (const [k, v] of Object.entries(input.propAppearanceSpecs ?? {})) {
    addSpec(k, v);
  }
  for (const [k, v] of Object.entries(input.previousSceneExit?.propAppearances ?? {})) {
    addSpec(k, v.split(/[,，;；、\s]+/));
  }
  if (mergedAppearanceSpecs.size > 0) {
    const garmentConflictPairs: readonly [string, RegExp][] = [
      ["锦袍", /(?:灰袍|粗布袍|麻衣|青布长衫|灰布衣)/],
      ["灰袍", /(?:锦袍|云纹锦袍|华服)/],
      ["粗布", /(?:锦袍|华服|云锦)/]
    ];
    for (const [subject, traits] of mergedAppearanceSpecs.entries()) {
      const subjectTerms = Array.from(
        new Set([subject, ...extractDerivedTriggerTerms(subject)])
      ).filter((t) => t.length >= 2);
      for (const trait of traits) {
        // Case A: Negated feature (e.g. "无剑柄", "没有剑柄")
        if (/^(?:没有|无)/.test(trait)) {
          const forbiddenFeature = trait.replace(/^(?:没有|无)/, "").trim();
          if (forbiddenFeature.length >= 2) {
            for (const para of paragraphs) {
              if (!subjectTerms.some((term) => para.includes(term))) continue;
              let idx = para.indexOf(forbiddenFeature);
              let foundConflict = false;
              while (idx !== -1) {
                const prefix = para.slice(Math.max(0, idx - 8), idx);
                if (!/(?:无|没有|不见|断了|缺了|少了|并无|并非|失了|本该是|原本的)/.test(prefix)) {
                  foundConflict = true;
                  break;
                }
                idx = para.indexOf(forbiddenFeature, idx + forbiddenFeature.length);
              }
              if (foundConflict) {
                p0Findings.push({
                  code: "PROP_APPEARANCE_DRIFT",
                  severity: "P0",
                  message: `物件/人物「${subject}」既定外观约束为「${trait}」，但本章正文却出现矛盾描写「${forbiddenFeature}」。`,
                  evidence: clipEvidence(para)
                });
                break;
              }
            }
          }
          continue;
        }
        // Case B: Garment conflict (sentence-scoped to avoid cross-character false positives)
        for (const [expectedGarment, opposingRe] of garmentConflictPairs) {
          if (!trait.includes(expectedGarment)) continue;
          for (const s of sentences) {
            if (!subjectTerms.some((term) => s.includes(term))) continue;
            if (/(?:换了|换上|披上|脱下)/.test(s)) continue;
            const m = opposingRe.exec(s);
            if (!m) continue;
            // Ensure the opposing garment is near our subject (not describing a different named character)
            const subIdx = Math.min(
              ...subjectTerms.map((t) => s.indexOf(t)).filter((idx) => idx >= 0)
            );
            if (Math.abs(m.index - subIdx) <= 28) {
              p0Findings.push({
                code: "PROP_APPEARANCE_DRIFT",
                severity: "P0",
                message: `人物/物件「${subject}」既定服饰外观为「${trait}」，但本章正文写成了「${m[0]}」。`,
                evidence: clipEvidence(s)
              });
              break;
            }
          }
        }
      }
    }
  }

  // --- Non-blocking P2 Style & AI-slop diagnostics (triggers for review, never zeroing dogma) ---

  // A. Adjective/adverb intensifier stacking
  const stackingRe = /(?:沉闷至极|惨烈绝伦|极其[\u4e00-\u9fff]{2,4}[、，]极其[\u4e00-\u9fff]{2,4}|极其狂暴|宛如实质般的|惊天动地的|令人牙酸的|难以言喻的|不可思议的|既酸且腻|垂死挣扎的蝇虫|一抹极其)/g;
  const stackingMatches = [...text.matchAll(stackingRe)].map((m) => m[0]);
  if (stackingMatches.length >= 2) {
    styleAlerts.push({
      code: "ADJECTIVE_ADVERB_STACKING",
      count: stackingMatches.length,
      samples: stackingMatches.slice(0, 5),
      note: "程度副词/修饰语堆叠或强行通感密度偏高，建议精简为准确名词与动词。"
    });
  }

  // B. Empty foreshadowing cliché chapter ending (check only last 320 chars)
  const endingTail = text.slice(-320);
  const endingClicheRe = /(?:风暴才刚刚开始|好日子还在后头|正式拉开了帷幕|暴风雨前短暂的喘息|暴风雨真正来临的那一天|掀开[^。\n]{0,12}第一层幕布|一切才刚刚开始|这只是个开始|才刚刚翻开第一页|好戏才刚刚开场|更大的风暴正在酝酿|真正的时代才刚刚)/g;
  const endingMatches = [...endingTail.matchAll(endingClicheRe)].map((m) => m[0]);
  if (endingMatches.length > 0) {
    styleAlerts.push({
      code: "CLICHE_CHAPTER_ENDING",
      count: endingMatches.length,
      samples: endingMatches,
      note: "章末命中空泛预告套话，建议改为具体事实变化、未解冲突或人物选择收尾。"
    });
  }

  // C. Modern internet slang & pseudo-CS buzzword intrusion
  const memeRe = /(?:社死|全村吃席|白嫖党|小卡拉米|薅羊毛|骚扰短信|物理超度|降维打击|底层代码|算法宕机|系统补丁|纯纯的有病|高危化工厂|售后服务|逻辑防弹衣)/g;
  const memeMatches = [...text.matchAll(memeRe)].map((m) => m[0]);
  if (memeMatches.length >= 2) {
    styleAlerts.push({
      code: "MODERN_MEME_INTRUSION",
      count: memeMatches.length,
      samples: memeMatches.slice(0, 6),
      note: "现代网络流行语或伪计算机术语密度偏高，注意勿破坏叙事质感与危机压迫感。"
    });
  }

  // D. Fake flip sentences ("不是A，是B")
  const fakeFlipRe = /不是[^。！？\n]{1,18}[，。]\s*(?:而是|是)[^。！？\n]{1,20}[。！？]?/g;
  const fakeFlips = [...text.matchAll(fakeFlipRe)].map((m) => m[0]);
  if (fakeFlips.length >= 3) {
    styleAlerts.push({
      code: "FAKE_FLIP_SENTENCE",
      count: fakeFlips.length,
      samples: fakeFlips.slice(0, 5),
      note: "疑似假翻案句偏多，请复查是否确有认知纠错必要。"
    });
  }

  // E. Procedural record-log clichés (generalizable & configurable)
  const proceduralPatterns = input.ruleConfig?.proceduralClichePatterns ?? DEFAULT_PROCEDURAL_CLICHE_PATTERNS;
  const recordLogs: string[] = [];
  for (const pat of proceduralPatterns) {
    const flags = pat.flags.includes("g") ? pat.flags : `${pat.flags}g`;
    const gPat = new RegExp(pat.source, flags);
    for (const m of text.matchAll(gPat)) {
      recordLogs.push(m[0]);
    }
  }
  if (recordLogs.length >= 2) {
    styleAlerts.push({
      code: "RECORD_LOG_CLICHE",
      count: recordLogs.length,
      samples: recordLogs.slice(0, 5),
      note: "疑似记录腔/操作手册式冗余动作链，如不改变因果请精简概述。"
    });
  }

  // F. Staccato consecutive short non-dialogue paragraphs
  let maxConsecShort = 0;
  let curConsec = 0;
  for (const p of paragraphs) {
    const isDialogue = /^[“"‘']/.test(p);
    if (!isDialogue && p.length <= 25) {
      curConsec += 1;
      if (curConsec > maxConsecShort) maxConsecShort = curConsec;
    } else {
      curConsec = 0;
    }
  }
  if (maxConsecShort >= 5) {
    styleAlerts.push({
      code: "SHORT_PARAGRAPH_STACCATO",
      count: maxConsecShort,
      samples: [`连续 ${maxConsecShort} 段 <=25 字非对白短段`],
      note: "连续非对白短段鼓点过密，请检查是否可按语义自然成段。"
    });
  }

  // G. Same-sentence repeated 4-char idiom / adverbial phrase (e.g. "连滚带爬……连滚带爬")
  const dupIdiomSamples: string[] = [];
  for (const s of sentences) {
    // Check repeated 4-character CJK phrases separated by at least 2 characters in the same sentence
    const m = /([\u4e00-\u9fff]{4})[^。！？\n]{2,40}\1/.exec(s);
    if (!m) continue;
    const phrase = m[1]!;
    // Ignore structural/pronoun fragments or ABAB/AABB natural repeats
    if (/[的了着是在我有他她它这那一个个把被]/.test(phrase)) continue;
    if (phrase.slice(0, 2) === phrase.slice(2, 4)) continue;
    dupIdiomSamples.push(`${phrase} (${clipEvidence(s, 44)})`);
  }
  if (dupIdiomSamples.length > 0) {
    styleAlerts.push({
      code: "SAME_SENTENCE_IDIOM_DUP",
      count: dupIdiomSamples.length,
      samples: dupIdiomSamples.slice(0, 4),
      note: "单句内出现同一四字词/成语重复（如‘连滚带爬地……连滚带爬地……’），属于生成失误，须删除冗余重复。"
    });
  }

  return {
    passed: p0Findings.length === 0,
    canPromoteCanon: p0Findings.length === 0,
    p0Findings,
    p1Findings,
    styleAlerts
  };
}

/**
 * Deterministically extracts verbatim dialogue quotes spoken by named characters
 * from actual written prose, so downstream scenes can cite them accurately without hallucination.
 */
export function extractKeyVerbatimQuotes(
  chapterOrder: number,
  text: string,
  speakerNames: readonly string[],
  sceneNumber?: number | undefined
): VerbatimQuoteRecord[] {
  const quotes: VerbatimQuoteRecord[] = [];
  const seen = new Set<string>();
  const paragraphs = splitParagraphs(text);
  const quoteRe = /[“‘「]([^”’」\n]{4,72})[”’」]/g;

  const criticalRe = /(?:咽气|断气|干尸|临终|临死|死前|遗言|嘶声|惨叫|警告|发誓|发疯|胡话|念叨|原话)/;
  for (let i = 0; i < paragraphs.length; i += 1) {
    const para = paragraphs[i]!;
    const matches = [...para.matchAll(quoteRe)];
    if (matches.length === 0) continue;

    let matchedSpeakers = speakerNames.filter((name) => name.length >= 2 && para.includes(name));
    let isCritical = criticalRe.test(para);

    // Handle standalone dialogue paragraphs introduced by the immediately preceding paragraph
    // e.g. "在咽下最后一口气前，陈师兄挤出一句原话：\n\n“……这东西在抽灵力……停不下来……”"
    if (matchedSpeakers.length === 0 && i > 0) {
      const prevPara = paragraphs[i - 1]!;
      const prevSpeakers = speakerNames.filter((name) => name.length >= 2 && prevPara.includes(name));
      if (prevSpeakers.length > 0 && (/[：:]$/.test(prevPara) || /(?:说道|喊道|道|原话|遗言|挤出|嘶声|念叨)/.test(prevPara))) {
        matchedSpeakers = prevSpeakers;
        if (criticalRe.test(prevPara)) isCritical = true;
      }
    }
    if (matchedSpeakers.length === 0) continue;

    for (const m of matches) {
      const q = (m[1] ?? "").trim();
      if (q.length < 4) continue;
      // Pick the speaker appearing closest before the quote (or last matched speaker from preceding intro paragraph)
      const qPos = m.index ?? 0;
      let speaker = matchedSpeakers[0]!;
      let bestDist = Infinity;
      for (const s of matchedSpeakers) {
        const sPos = para.lastIndexOf(s, qPos);
        if (sPos !== -1 && qPos - sPos < bestDist) {
          bestDist = qPos - sPos;
          speaker = s;
        }
      }
      const key = `${speaker}::${q}`;
      if (seen.has(key)) continue;
      seen.add(key);
      quotes.push({
        speaker,
        quote: q,
        chapterOrder,
        ...(sceneNumber !== undefined ? { sceneNumber } : {}),
        ...(isCritical ? { contextTag: "CRITICAL_OR_DYING_LINE" } : {})
      });
    }
  }

  // Sort critical/dying quotes first so they are never truncated out of scene handoff packets
  quotes.sort((a, b) => {
    const aCrit = a.contextTag === "CRITICAL_OR_DYING_LINE" ? 0 : 1;
    const bCrit = b.contextTag === "CRITICAL_OR_DYING_LINE" ? 0 : 1;
    return aCrit - bCrit;
  });

  return quotes;
}
