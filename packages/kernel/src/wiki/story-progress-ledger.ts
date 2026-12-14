import type {
  ActiveDeadlineRecord,
  BookWikiEntityOverviewItem,
  BookWikiOverview,
  BookWikiOverviewOptions,
  ChapterCatalogEntry,
  ChapterContract,
  ChapterDigestRecord,
  ChapterLifecycleState,
  ChapterOpenLoopItem,
  ChapterWikiCard,
  ChapterWikiEntityRef,
  ChapterWikiStateChange,
  LiveCharacterAttrState,
  LiveCharacterLifeStatus,
  LiveDirectedRelationRecord,
  LiveEntityLifecycleStatus,
  LiveEntityStateRecord,
  LiveItemLifecycleStatus,
  LiveItemStateRecord,
  LiveNarrativeStateSnapshot,
  LiveRelationType,
  LiveStateAnomalyRecord,
  LiveTimelineSnapshot,
  NarrativeStatePatch,
  NarrativeStore,
  OpenLoopOverrideRecord,
  PlanRevision,
  ProjectBranch,
  ResolvedOpenLoopRecord,
  StoryLedgerChapterSummary,
  StoryProgressLedger,
  SupersededOpenLoopRecord,
  TemporalWikiEntry,
  VerbatimQuoteRecord,
  VolumeContract,
  VolumeStateChangeItem,
  VolumeWikiOverview,
  WikiCategory,
  WorkingDraft
} from "@narrative-os/contracts";
import { computeWorkingTextHash, NarrativeAuthorityError, WIKI_CATEGORIES } from "@narrative-os/contracts";
import { extractDerivedTriggerTerms } from "./lorebook-trigger-scanner.js";
import type { TemporalWikiService } from "./temporal-wiki-service.js";

export interface StoryLedgerQueryOptions {
  readonly boundaryChapterId?: string | undefined;
  readonly boundaryChapterOrder?: number | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  readonly includeBoundaryState?: boolean | undefined;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function cjkBigrams(text: string): Set<string> {
  const clean = text.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "");
  const grams = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) {
    grams.add(clean.slice(i, i + 2));
  }
  return grams;
}

function isSemanticallyClosedBy(loopText: string, resolvedText: string): boolean {
  const a = normalizeText(loopText);
  const b = normalizeText(resolvedText);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 6 && (b.includes(a) || a.includes(b))) return true;
  const gA = cjkBigrams(a);
  const gB = cjkBigrams(b);
  if (gA.size < 4 || gB.size < 4) return false;
  let shared = 0;
  for (const g of gA) {
    if (gB.has(g)) shared += 1;
  }
  const containment = shared / Math.min(gA.size, gB.size);
  return containment >= 0.85;
}

function normalizeLifeStatus(value: string): LiveCharacterLifeStatus {
  const upper = value.trim().toUpperCase();
  if (upper === "DEAD" || value.includes("死") || value.includes("阵亡") || value.includes("牺牲")) return "DEAD";
  if (upper === "MISSING" || value.includes("失踪") || value.includes("下落不明") || value.includes("被抓")) return "MISSING";
  if (upper === "INJURED" || value.includes("伤") || value.includes("残") || value.includes("病") || value.includes("昏")) return "INJURED";
  if (upper === "ALIVE" || value.includes("活") || value.includes("痊愈") || value.includes("安全")) return "ALIVE";
  return "UNKNOWN";
}

const CN_NUM_MAP: Readonly<Record<string, number>> = {
  零: 0, 〇: 0, 一: 1, 正: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12, 冬: 11, 腊: 12
};

export function parseChineseSmallNumber(raw: string): number | undefined {
  const s = raw.trim().replace(/^初/, "");
  if (!s) return undefined;
  if (/^\d+$/.test(s)) return Number.parseInt(s, 10);
  if (CN_NUM_MAP[s] !== undefined) return CN_NUM_MAP[s];
  if (s.startsWith("十")) {
    const ones = CN_NUM_MAP[s.slice(1)] ?? 0;
    return 10 + ones;
  }
  if (s.startsWith("廿")) {
    const ones = s.length > 1 ? (CN_NUM_MAP[s.slice(1)] ?? 0) : 0;
    return 20 + ones;
  }
  if (s.startsWith("卅")) {
    return 30;
  }
  const tenIdx = s.indexOf("十");
  if (tenIdx > 0) {
    const tens = CN_NUM_MAP[s.slice(0, tenIdx)];
    const ones = tenIdx + 1 < s.length ? (CN_NUM_MAP[s.slice(tenIdx + 1)] ?? 0) : 0;
    if (tens !== undefined) return tens * 10 + ones;
  }
  return undefined;
}

export interface ParsedChineseCalendarDate {
  readonly year?: number | undefined;
  readonly month: number;
  readonly day: number;
  readonly monthDay: number;
}

export function parseChineseCalendarComponents(dateText: string): ParsedChineseCalendarDate | undefined {
  const m = /([正冬腊一二三四五六七八九十\d]{1,2})月(初[一二三四五六七八九十]|[一二三四五六七八九十廿卅]{1,3}|\d{1,2})日?/.exec(
    dateText
  );
  if (!m) return undefined;
  const month = parseChineseSmallNumber(m[1]!);
  const day = parseChineseSmallNumber(m[2]!);
  if (month === undefined || day === undefined || month < 1 || month > 12 || day < 1 || day > 31) {
    return undefined;
  }
  let year: number | undefined;
  const digitYearMatch = /(?:^|[^\d])(\d{1,5})\s*年/.exec(dateText);
  if (digitYearMatch?.[1]) {
    const parsed = Number.parseInt(digitYearMatch[1], 10);
    if (Number.isFinite(parsed)) year = parsed;
  } else {
    const cnYearMatch = /第([一二三四五六七八九十廿卅]{1,3})年/.exec(dateText);
    if (cnYearMatch?.[1]) {
      year = parseChineseSmallNumber(cnYearMatch[1]);
    }
  }
  return {
    ...(year !== undefined ? { year } : {}),
    month,
    day,
    monthDay: month * 100 + day
  };
}

/**
 * Parses a story calendar date (e.g. "青虚历312年·九月十五·清晨" -> dayIndex 915,
 * "九月初三" -> 903, "10月2日" -> 1002) for monotonic timeline invariant checking.
 * Supports optional yearOffset (yearOffset * 10000 + month * 100 + day) for multi-year rollovers.
 */
export function parseChineseCalendarDayIndex(dateText: string, yearOffset = 0): number | undefined {
  const comp = parseChineseCalendarComponents(dateText);
  if (!comp) return undefined;
  return yearOffset * 10000 + comp.monthDay;
}

/**
 * Approximates monotonically increasing calendar days from a (yearOffset * 10000 + month * 100 + day) index,
 * allowing accurate elapsed-day comparisons across month and year boundaries (e.g. 腊月三十 -> 正月初一 = 1 day).
 */
export function approximateCalendarDays(dayIndex: number): number {
  const yearOffset = Math.floor(dayIndex / 10000);
  const md = ((dayIndex % 10000) + 10000) % 10000;
  const month = Math.floor(md / 100);
  const day = md % 100;
  return yearOffset * 360 + Math.max(0, month - 1) * 30 + day;
}

const NEXT_YEAR_CUE_RE = /(?:次年|来年|翌年|第二年|下一年|开年|新年|跨年|大年初一|春节|元旦|过年)/;

/**
 * Resolves a calendar date's monotonic dayIndex relative to the prior timeline state,
 * tracking year rollovers (e.g. 腊月/十二月 -> 正月/一月, or explicit year increments)
 * so long multi-year novels (Ch30-200) never false-positive TIMELINE_REGRESSION.
 */
export function resolveCalendarDayIndexWithRollover(
  dateText: string,
  prev?: { readonly dayIndex?: number | undefined; readonly explicitYear?: number | undefined },
  contextText?: string
): { readonly dayIndex: number; readonly explicitYear?: number | undefined; readonly rolledOver: boolean } | undefined {
  const comp = parseChineseCalendarComponents(dateText);
  if (!comp) return undefined;
  if (!prev || prev.dayIndex === undefined) {
    return {
      dayIndex: comp.monthDay,
      ...(comp.year !== undefined ? { explicitYear: comp.year } : {}),
      rolledOver: false
    };
  }

  const prevYearOffset = Math.floor(prev.dayIndex / 10000);
  const prevMonthDay = ((prev.dayIndex % 10000) + 10000) % 10000;
  const prevMonth = Math.floor(prevMonthDay / 100);

  if (comp.year !== undefined && prev.explicitYear !== undefined) {
    const yearDelta = comp.year - prev.explicitYear;
    const nextYearOffset = prevYearOffset + yearDelta;
    return {
      dayIndex: nextYearOffset * 10000 + comp.monthDay,
      explicitYear: comp.year,
      rolledOver: yearDelta > 0
    };
  }

  const naturalYearWrap = prevMonth >= 11 && comp.month <= 2;
  const explicitCueWrap =
    (NEXT_YEAR_CUE_RE.test(dateText) || (contextText ? NEXT_YEAR_CUE_RE.test(contextText) : false)) &&
    (comp.monthDay < prevMonthDay || (prevMonth >= 10 && comp.month <= 3));
  const rolledOver = naturalYearWrap || explicitCueWrap;
  const nextYearOffset = prevYearOffset + (rolledOver ? 1 : 0);
  const nextExplicitYear =
    comp.year !== undefined
      ? comp.year
      : prev.explicitYear !== undefined
        ? prev.explicitYear + (rolledOver ? 1 : 0)
        : undefined;

  return {
    dayIndex: nextYearOffset * 10000 + comp.monthDay,
    ...(nextExplicitYear !== undefined ? { explicitYear: nextExplicitYear } : {}),
    rolledOver
  };
}

export function parseCultivationRealmTier(value: string): number | undefined {
  if (/渡劫/.test(value)) return 9;
  if (/大乘/.test(value)) return 8;
  if (/合体/.test(value)) return 7;
  if (/炼虚/.test(value)) return 6;
  if (/化神/.test(value)) return 5;
  if (/元婴/.test(value)) return 4;
  if (/金丹|结丹/.test(value)) return 3;
  // "筑基无望" means still Qi Refining (炼气), NOT Foundation Establishment (筑基)!
  if (/筑基无望/.test(value)) return 1;
  if (/筑基/.test(value)) return 2;
  if (/炼气|练气|凝气|引气/.test(value)) return 1;
  if (/凡人|无修为/.test(value)) return 0;
  return undefined;
}

export function canonicalizeItemKey(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^(?:(?:极品|上品|中品|下品|劣质|普通|特制|精制|残破|上古|泛黄|一[枚只瓶颗块把根张套本口件]|两[枚只瓶颗块把根张套本口件]|三[枚只瓶颗块把根张套本口件]|那[枚只瓶颗块把根张套本口件])(?:的)?)+/, "")
    .trim();
  return (cleaned.length >= 2 ? cleaned : raw.trim()).toLowerCase();
}

function normalizeEntityLifecycleStatus(value: string): LiveEntityLifecycleStatus {
  const upper = value.trim().toUpperCase();
  if (upper === "DESTROYED" || /销毁|湮灭|彻底毁灭|碎成渣|彻底摧毁/.test(value)) return "DESTROYED";
  if (upper === "DISABLED" || /烧毁|瘫痪|失效|报废|封印失效|失能|沉睡停机/.test(value)) return "DISABLED";
  if (upper === "CONTAINED_ACTIVE" || /已收容|收容中|关入|封存|压制/.test(value)) return "CONTAINED_ACTIVE";
  if (upper === "UNCONTAINED" || /未收容|失控|活跃|逃逸|游荡/.test(value)) return "UNCONTAINED";
  return "UNKNOWN";
}

function normalizeItemLifecycleStatus(value: string): LiveItemLifecycleStatus {
  const upper = value.trim().toUpperCase();
  if (upper === "DESTROYED" || /销毁|毁坏|碎裂|烧毁|报废/.test(value)) return "DESTROYED";
  if (upper === "CONSUMED" || /已消耗|消耗|吞服|炼化|用尽|用完/.test(value)) return "CONSUMED";
  if (upper === "STORED" || /存放|封存|锁入|入库/.test(value)) return "STORED";
  return "HELD";
}

function normalizeRelationType(raw?: string): LiveRelationType {
  const upper = (raw ?? "").trim().toUpperCase();
  if (upper === "DEBT" || /债|欠/.test(raw ?? "")) return "DEBT";
  if (upper === "WITNESS" || /证人|目击/.test(raw ?? "")) return "WITNESS";
  if (upper === "ALLY" || /盟|友|同盟/.test(raw ?? "")) return "ALLY";
  if (upper === "HOSTILE" || /敌|仇/.test(raw ?? "")) return "HOSTILE";
  return "OTHER";
}

function isClearedValue(value: string): boolean {
  const trimmed = value.trim();
  const upper = trimmed.toUpperCase();
  return (
    upper === "HEALED" ||
    upper === "CLEARED" ||
    upper === "RESOLVED" ||
    upper === "SETTLED" ||
    upper === "NONE" ||
    /^(?:无|已愈|痊愈|已痊愈|已恢复|恢复正常|已清除|已结清|已还清|已销账)$/.test(trimmed)
  );
}

export interface ResolvedWikiSubject {
  readonly canonicalName: string;
  readonly wikiEntryId?: string | undefined;
  readonly category?: WikiCategory | undefined;
  readonly aliases: readonly string[];
}

export interface EntityAliasResolver {
  resolve(raw: string): ResolvedWikiSubject;
  getTermsForSubject(canonicalOrRaw: string): readonly string[];
  areSameEntity(a: string, b: string): boolean;
}

/**
 * Unified Wiki-backed alias resolver shared across LiveNarrativeState folding,
 * DeterministicChapterGate checks, and Consolidation matching.
 */
export function createEntityAliasResolver(wikiEntries?: readonly TemporalWikiEntry[]): EntityAliasResolver {
  interface EntryRecord {
    readonly title: string;
    readonly id: string;
    readonly category: WikiCategory;
    readonly allTerms: readonly string[];
  }

  const termToEntry = new Map<string, EntryRecord>();
  const canonicalItemToEntry = new Map<string, EntryRecord>();
  const recordsByCanonicalLower = new Map<string, EntryRecord>();
  const entries = wikiEntries ?? [];

  // Pass 1: exact titles get highest priority
  const builtRecords: EntryRecord[] = [];
  for (const entry of entries) {
    const title = entry.title.trim();
    if (!title) continue;
    const derived = extractDerivedTriggerTerms(title, entry.aliases);
    const allTerms = Array.from(
      new Set([title, ...entry.aliases.map((a) => a.trim()), ...derived].filter((t) => t.length >= 2))
    ).sort((a, b) => b.length - a.length);
    const rec: EntryRecord = {
      title,
      id: entry.id,
      category: entry.category,
      allTerms: allTerms.length > 0 ? allTerms : [title]
    };
    builtRecords.push(rec);
    const titleLower = title.toLowerCase();
    termToEntry.set(titleLower, rec);
    recordsByCanonicalLower.set(titleLower, rec);
    if (entry.category === "WORLD_RULE") {
      const ck = canonicalizeItemKey(title);
      if (ck.length >= 2 && !canonicalItemToEntry.has(ck)) {
        canonicalItemToEntry.set(ck, rec);
      }
    }
  }

  // Pass 2: explicit aliases & derived trigger tokens fill remaining slots without overriding exact titles
  for (const rec of builtRecords) {
    for (const term of rec.allTerms) {
      const lower = term.toLowerCase();
      if (!termToEntry.has(lower)) {
        termToEntry.set(lower, rec);
      }
    }
  }

  const resolve = (raw: string): ResolvedWikiSubject => {
    const clean = raw.trim();
    if (!clean) return { canonicalName: "", aliases: [] };
    const lower = clean.toLowerCase();
    const matched = termToEntry.get(lower);
    if (matched) {
      return {
        canonicalName: matched.title,
        wikiEntryId: matched.id,
        category: matched.category,
        aliases: matched.allTerms
      };
    }
    const itemKey = canonicalizeItemKey(clean);
    const itemMatch = itemKey !== lower ? canonicalItemToEntry.get(itemKey) : undefined;
    if (itemMatch) {
      return {
        canonicalName: itemMatch.title,
        wikiEntryId: itemMatch.id,
        category: itemMatch.category,
        aliases: itemMatch.allTerms
      };
    }
    return {
      canonicalName: clean,
      aliases: Array.from(new Set([clean, ...extractDerivedTriggerTerms(clean)].filter((t) => t.length >= 2)))
    };
  };

  const getTermsForSubject = (canonicalOrRaw: string): readonly string[] => {
    const clean = canonicalOrRaw.trim();
    if (!clean) return [];
    const direct = recordsByCanonicalLower.get(clean.toLowerCase()) ?? termToEntry.get(clean.toLowerCase());
    if (direct) return direct.allTerms;
    const resolved = resolve(clean);
    const terms = new Set<string>(resolved.aliases);
    if (clean.length >= 2) terms.add(clean);
    return Array.from(terms).sort((a, b) => b.length - a.length);
  };

  const areSameEntity = (a: string, b: string): boolean => {
    const ra = resolve(a);
    const rb = resolve(b);
    if (!ra.canonicalName || !rb.canonicalName) return false;
    if (ra.wikiEntryId && rb.wikiEntryId) return ra.wikiEntryId === rb.wikiEntryId;
    return ra.canonicalName.toLowerCase() === rb.canonicalName.toLowerCase();
  };

  return { resolve, getTermsForSubject, areSameEntity };
}

export function foldLiveNarrativeState(
  chapters: readonly {
    chapterOrder: number;
    statePatches: readonly NarrativeStatePatch[];
    manualStateOverrides: readonly NarrativeStatePatch[];
  }[],
  wikiEntries?: readonly TemporalWikiEntry[]
): LiveNarrativeStateSnapshot {
  const aliasResolver = createEntityAliasResolver(wikiEntries);

  const resolveSubject = (
    raw: string
  ): { name: string; wikiEntryId?: string | undefined; category?: string | undefined } => {
    const resolved = aliasResolver.resolve(raw);
    return {
      name: resolved.canonicalName,
      ...(resolved.wikiEntryId ? { wikiEntryId: resolved.wikiEntryId } : {}),
      ...(resolved.category ? { category: resolved.category } : {})
    };
  };

  const charMap = new Map<
    string,
    {
      name: string;
      status: LiveCharacterLifeStatus;
      location?: string | undefined;
      note?: string | undefined;
      wikiEntryId?: string | undefined;
      updatedChapterOrder: number;
    }
  >();
  const itemMap = new Map<
    string,
    {
      item: string;
      owner: string;
      note?: string | undefined;
      wikiEntryId?: string | undefined;
      updatedChapterOrder: number;
    }
  >();
  const itemStateMap = new Map<string, LiveItemStateRecord>();
  const resourceMap = new Map<
    string,
    {
      label: string;
      value: string;
      updatedChapterOrder: number;
    }
  >();
  const charAttrMap = new Map<string, LiveCharacterAttrState>();
  const entityStateMap = new Map<string, LiveEntityStateRecord>();
  const relationMap = new Map<string, LiveDirectedRelationRecord>();
  const deadlineMap = new Map<string, ActiveDeadlineRecord>();
  const verbatimQuoteMap = new Map<string, VerbatimQuoteRecord>();
  const stateAnomalies: LiveStateAnomalyRecord[] = [];
  const timelineHistory: Array<{ chapterOrder: number; dateText: string; dayIndex?: number | undefined }> = [];
  let currentTimeline:
    | {
        currentDate: string;
        dayIndex?: number | undefined;
        explicitYear?: number | undefined;
        timeOfDay?: string | undefined;
        updatedChapterOrder: number;
      }
    | undefined;

  const applyPatch = (patch: NarrativeStatePatch, order: number) => {
    const rawSubject = patch.subject?.trim();
    const value = patch.value?.trim();
    if (!rawSubject || !value) return;

    if (patch.kind === "LOCATION") {
      const { name: subject, wikiEntryId, category } = resolveSubject(rawSubject);
      if (category && category !== "CHARACTER") return;
      const prev = charMap.get(subject);
      charMap.set(subject, {
        name: subject,
        status: prev?.status ?? "ALIVE",
        location: value,
        note: patch.note?.trim() || prev?.note,
        ...(wikiEntryId || prev?.wikiEntryId ? { wikiEntryId: wikiEntryId ?? prev?.wikiEntryId } : {}),
        updatedChapterOrder: order
      });
    } else if (patch.kind === "LIFE_STATUS") {
      const { name: subject, wikiEntryId, category } = resolveSubject(rawSubject);
      if (category && category !== "CHARACTER") return;
      const prev = charMap.get(subject);
      const nextStatus = normalizeLifeStatus(value);
      charMap.set(subject, {
        name: subject,
        status: nextStatus,
        ...(nextStatus === "DEAD" || nextStatus === "MISSING"
          ? { location: undefined }
          : prev?.location
            ? { location: prev.location }
            : {}),
        note: patch.note?.trim() || (value !== nextStatus ? value : prev?.note),
        ...(wikiEntryId || prev?.wikiEntryId ? { wikiEntryId: wikiEntryId ?? prev?.wikiEntryId } : {}),
        updatedChapterOrder: order
      });
    } else if (patch.kind === "ITEM_OWNER") {
      const { name: item, wikiEntryId } = resolveSubject(rawSubject);
      const canonicalKey = canonicalizeItemKey(item);
      const consumedOrDestroyed = /^(?:已消耗|消耗|用尽|吞服|炼化|销毁|已销毁|CONSUMED|DESTROYED)$/i.test(value);
      const existingItemState = itemStateMap.get(canonicalKey);

      if (consumedOrDestroyed) {
        const nextStatus: LiveItemLifecycleStatus = /销毁|DESTROYED/i.test(value) ? "DESTROYED" : "CONSUMED";
        // Clear any split keys matching canonicalKey from active itemOwners
        for (const [k, v] of itemMap.entries()) {
          if (canonicalizeItemKey(k) === canonicalKey || canonicalizeItemKey(v.item) === canonicalKey) {
            itemMap.delete(k);
          }
        }
        itemStateMap.set(canonicalKey, {
          item: existingItemState?.item ?? item,
          canonicalKey,
          status: nextStatus,
          ...(existingItemState?.owner ? { owner: existingItemState.owner } : {}),
          ...(existingItemState?.material ? { material: existingItemState.material } : {}),
          ...(existingItemState?.container ? { container: existingItemState.container } : {}),
          ...(patch.note?.trim() ? { note: patch.note.trim() } : existingItemState?.note ? { note: existingItemState.note } : {}),
          updatedChapterOrder: order
        });
      } else {
        const { name: owner } = resolveSubject(value);
        // Normalize existing alias keys for the same canonical item
        for (const k of Array.from(itemMap.keys())) {
          if (k !== item && canonicalizeItemKey(k) === canonicalKey) {
            itemMap.delete(k);
          }
        }
        itemMap.set(item, {
          item,
          owner,
          ...(patch.note?.trim() ? { note: patch.note.trim() } : {}),
          ...(wikiEntryId ? { wikiEntryId } : {}),
          updatedChapterOrder: order
        });
        itemStateMap.set(canonicalKey, {
          item: existingItemState?.item ?? item,
          canonicalKey,
          status: "HELD",
          owner,
          ...(existingItemState?.material ? { material: existingItemState.material } : {}),
          ...(existingItemState?.container ? { container: existingItemState.container } : {}),
          ...(existingItemState?.quantity ? { quantity: existingItemState.quantity } : {}),
          ...(patch.note?.trim() ? { note: patch.note.trim() } : existingItemState?.note ? { note: existingItemState.note } : {}),
          updatedChapterOrder: order
        });
      }
    } else if (patch.kind === "INJURY_OR_RESOURCE") {
      const { name: resolvedName } = resolveSubject(rawSubject);
      if (isClearedValue(value)) {
        resourceMap.delete(rawSubject);
        resourceMap.delete(resolvedName);
        const char = charMap.get(resolvedName);
        if (char && char.status === "INJURED") {
          charMap.set(resolvedName, {
            ...char,
            status: "ALIVE",
            note: patch.note?.trim() || "伤势已愈",
            updatedChapterOrder: order
          });
        }
      } else {
        const resourceKey = resolvedName || rawSubject;
        resourceMap.set(resourceKey, {
          label: resourceKey,
          value: patch.note?.trim() ? `${value}（${patch.note.trim()}）` : value,
          updatedChapterOrder: order
        });
      }
    } else if (patch.kind === "TIMELINE") {
      const metaDay =
        typeof patch.meta?.dayIndex === "number" && Number.isFinite(patch.meta.dayIndex)
          ? patch.meta.dayIndex
          : undefined;
      const resolvedCal =
        metaDay === undefined
          ? resolveCalendarDayIndexWithRollover(
              value,
              currentTimeline
                ? { dayIndex: currentTimeline.dayIndex, explicitYear: currentTimeline.explicitYear }
                : undefined,
              patch.note
            )
          : undefined;
      const dayIndex = metaDay ?? resolvedCal?.dayIndex;
      const explicitYear = resolvedCal?.explicitYear ?? currentTimeline?.explicitYear;
      const timeOfDay =
        typeof patch.meta?.timeOfDay === "string" && patch.meta.timeOfDay.trim()
          ? patch.meta.timeOfDay.trim()
          : /(?:清晨|黎明|上午|正午|午后|傍晚|黄昏|深夜|半夜|子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时)/.exec(value)?.[0];

      if (
        currentTimeline?.dayIndex !== undefined &&
        dayIndex !== undefined &&
        dayIndex < currentTimeline.dayIndex
      ) {
        stateAnomalies.push({
          code: "TIMELINE_REGRESSION",
          severity: "P0",
          chapterOrder: order,
          subject: rawSubject,
          message: `第${order}章时间「${value}」(dayIndex=${dayIndex}) 早于前文时间「${currentTimeline.currentDate}」(dayIndex=${currentTimeline.dayIndex})，存在时间倒退。`
        });
      }
      timelineHistory.push({ chapterOrder: order, dateText: value, ...(dayIndex !== undefined ? { dayIndex } : {}) });
      currentTimeline = {
        currentDate: value,
        ...(dayIndex !== undefined ? { dayIndex } : currentTimeline?.dayIndex !== undefined ? { dayIndex: currentTimeline.dayIndex } : {}),
        ...(explicitYear !== undefined ? { explicitYear } : {}),
        ...(timeOfDay ? { timeOfDay } : {}),
        updatedChapterOrder: order
      };
    } else if (patch.kind === "CHARACTER_ATTR") {
      const { name: character } = resolveSubject(rawSubject);
      const attrKey = (patch.attrKey?.trim() || "REALM").toUpperCase();
      const mapKey = `${character.toLowerCase()}::${attrKey}`;
      const prev = charAttrMap.get(mapKey);
      if (attrKey === "REALM" && prev) {
        const prevTier = parseCultivationRealmTier(prev.value);
        const nextTier = parseCultivationRealmTier(value);
        const explained = /(?:突破|破境|晋升|凝结|结丹|成功筑基|跌境|散功|废除|伪装)/.test(
          `${value} ${patch.note ?? ""}`
        );
        if (prevTier !== undefined && nextTier !== undefined && prevTier !== nextTier && !explained) {
          stateAnomalies.push({
            code: "REALM_DRIFT",
            severity: "P0",
            chapterOrder: order,
            subject: character,
            message: `角色「${character}」在第${order}章境界由「${prev.value}」(Ch${prev.updatedChapterOrder}) 跳变为「${value}」，未见突破/跌境事件依据。`
          });
        }
      }
      charAttrMap.set(mapKey, {
        character,
        attrKey,
        value,
        ...(patch.note?.trim() ? { note: patch.note.trim() } : {}),
        updatedChapterOrder: order
      });
    } else if (patch.kind === "ENTITY_STATE") {
      const { name: entity } = resolveSubject(rawSubject);
      const key = entity.toLowerCase();
      const prev = entityStateMap.get(key);
      const nextStatus = normalizeEntityLifecycleStatus(value);
      const triggerSummary =
        typeof patch.meta?.triggerSummary === "string" && patch.meta.triggerSummary.trim()
          ? patch.meta.triggerSummary.trim()
          : prev?.triggerSummary;
      const conditionNote =
        patch.note?.trim() ||
        (typeof patch.meta?.conditionNote === "string" ? patch.meta.conditionNote.trim() : undefined) ||
        prev?.conditionNote;

      if (
        prev &&
        (prev.status === "DISABLED" || prev.status === "DESTROYED") &&
        (nextStatus === "CONTAINED_ACTIVE" || nextStatus === "UNCONTAINED")
      ) {
        const repaired = /(?:修复|恢复|重启|复苏|重铸|替代)/.test(`${value} ${patch.note ?? ""}`);
        if (!repaired) {
          stateAnomalies.push({
            code: "DISABLED_ENTITY_REUSED",
            severity: "P0",
            chapterOrder: order,
            subject: entity,
            message: `异常/关键实体「${entity}」已于 Ch${prev.updatedChapterOrder} 标记为 ${prev.status}（${prev.conditionNote ?? "不可用"}），第${order}章未经修复又恢复为 ${nextStatus}。`
          });
        }
      }

      entityStateMap.set(key, {
        entity,
        status: nextStatus,
        ...(triggerSummary ? { triggerSummary } : {}),
        ...(conditionNote ? { conditionNote } : {}),
        firstRecordedChapterOrder: prev?.firstRecordedChapterOrder ?? order,
        ...(prev?.firstRecordedDayIndex !== undefined
          ? { firstRecordedDayIndex: prev.firstRecordedDayIndex }
          : currentTimeline?.dayIndex !== undefined
            ? { firstRecordedDayIndex: currentTimeline.dayIndex }
            : {}),
        updatedChapterOrder: order
      });
    } else if (patch.kind === "RELATION_DEBT") {
      let fromRaw = rawSubject;
      let toRaw = patch.target?.trim() ?? "";
      if (!toRaw && /(?:->|→)/.test(rawSubject)) {
        const [f, t] = rawSubject.split(/(?:->|→)/).map((s) => s.trim());
        if (f && t) {
          fromRaw = f;
          toRaw = t;
        }
      }
      const { name: from } = resolveSubject(fromRaw);
      const { name: to } = resolveSubject(toRaw || "未知对象");
      const relationType = normalizeRelationType(patch.attrKey ?? patch.note ?? value);
      const key = `${from.toLowerCase()}->${to.toLowerCase()}::${relationType}`;
      const reverseKey = `${to.toLowerCase()}->${from.toLowerCase()}::${relationType}`;
      const active = !isClearedValue(value);

      if (active && relationType === "DEBT") {
        const rev = relationMap.get(reverseKey);
        const explained = /(?:反欠|互欠|新借|抵消|转债)/.test(`${value} ${patch.note ?? ""}`);
        if (rev && rev.active && !explained) {
          stateAnomalies.push({
            code: "RELATION_POLARITY_FLIP",
            severity: "P0",
            chapterOrder: order,
            subject: `${from}->${to}`,
            message: `债务方向反转冲突：前文 Ch${rev.updatedChapterOrder} 记录「${rev.from} 欠 ${rev.to}」（${rev.value}），第${order}章却变为「${from} 欠 ${to}」（${value}）。`
          });
        }
      }

      relationMap.set(key, {
        from,
        to,
        relationType,
        value,
        active,
        ...(patch.note?.trim() ? { note: patch.note.trim() } : {}),
        updatedChapterOrder: order
      });
    } else if (patch.kind === "ITEM_STATE") {
      const { name: item } = resolveSubject(rawSubject);
      const canonicalKey = canonicalizeItemKey(item);
      const prev = itemStateMap.get(canonicalKey);
      const nextStatus = normalizeItemLifecycleStatus(value);
      const ownerRaw = typeof patch.meta?.owner === "string" ? patch.meta.owner.trim() : undefined;
      const owner = ownerRaw ? resolveSubject(ownerRaw).name : prev?.owner;
      const material =
        typeof patch.meta?.material === "string" && patch.meta.material.trim()
          ? patch.meta.material.trim()
          : prev?.material;
      const container =
        typeof patch.meta?.container === "string" && patch.meta.container.trim()
          ? patch.meta.container.trim()
          : prev?.container;
      const location =
        typeof patch.meta?.location === "string" && patch.meta.location.trim()
          ? patch.meta.location.trim()
          : prev?.location;
      const quantity =
        typeof patch.meta?.quantity === "string" && patch.meta.quantity.trim()
          ? patch.meta.quantity.trim()
          : prev?.quantity;

      const explainedChange = /(?:换瓶|换装|转装|重铸|改造|更换)/.test(`${patch.note ?? ""}`);
      if (prev?.material && typeof patch.meta?.material === "string" && patch.meta.material.trim() && prev.material !== patch.meta.material.trim() && !explainedChange) {
        stateAnomalies.push({
          code: "ITEM_PROPERTY_DRIFT",
          severity: "P0",
          chapterOrder: order,
          subject: item,
          message: `物品「${item}」材质由「${prev.material}」(Ch${prev.updatedChapterOrder}) 漂移为「${patch.meta.material.trim()}」。`
        });
      }
      if (prev?.container && typeof patch.meta?.container === "string" && patch.meta.container.trim() && prev.container !== patch.meta.container.trim() && !explainedChange) {
        stateAnomalies.push({
          code: "ITEM_PROPERTY_DRIFT",
          severity: "P0",
          chapterOrder: order,
          subject: item,
          message: `物品「${item}」容器由「${prev.container}」(Ch${prev.updatedChapterOrder}) 漂移为「${patch.meta.container.trim()}」。`
        });
      }

      if (nextStatus === "CONSUMED" || nextStatus === "DESTROYED") {
        for (const [k, v] of itemMap.entries()) {
          if (canonicalizeItemKey(k) === canonicalKey || canonicalizeItemKey(v.item) === canonicalKey) {
            itemMap.delete(k);
          }
        }
      } else if (owner) {
        for (const k of Array.from(itemMap.keys())) {
          if (k !== item && canonicalizeItemKey(k) === canonicalKey) {
            itemMap.delete(k);
          }
        }
        itemMap.set(item, {
          item,
          owner,
          ...(patch.note?.trim() ? { note: patch.note.trim() } : {}),
          updatedChapterOrder: order
        });
      }

      itemStateMap.set(canonicalKey, {
        item: prev?.item ?? item,
        canonicalKey,
        status: nextStatus,
        ...(owner ? { owner } : {}),
        ...(material ? { material } : {}),
        ...(container ? { container } : {}),
        ...(location ? { location } : {}),
        ...(quantity ? { quantity } : {}),
        ...(patch.note?.trim() ? { note: patch.note.trim() } : prev?.note ? { note: prev.note } : {}),
        updatedChapterOrder: order
      });
    } else if (patch.kind === "DEADLINE") {
      const key = rawSubject.toLowerCase();
      const prev = deadlineMap.get(key);
      const resolved = isClearedValue(value);
      const metaDay =
        typeof patch.meta?.deadlineDayIndex === "number" && Number.isFinite(patch.meta.deadlineDayIndex)
          ? patch.meta.deadlineDayIndex
          : undefined;
      const deadlineText =
        typeof patch.meta?.deadlineText === "string" && patch.meta.deadlineText.trim()
          ? patch.meta.deadlineText.trim()
          : value;
      const deadlineDayIndex =
        metaDay ??
        resolveCalendarDayIndexWithRollover(
          deadlineText,
          currentTimeline
            ? { dayIndex: currentTimeline.dayIndex, explicitYear: currentTimeline.explicitYear }
            : undefined,
          patch.note
        )?.dayIndex ??
        currentTimeline?.dayIndex;
      const deadlineTimeOfDay =
        typeof patch.meta?.deadlineTimeOfDay === "string" && patch.meta.deadlineTimeOfDay.trim()
          ? patch.meta.deadlineTimeOfDay.trim()
          : /(?:子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时|清晨|天亮|黎明|正午|傍晚|深夜|半夜)/.exec(
              deadlineText
            )?.[0];
      deadlineMap.set(key, {
        id: prev?.id ?? `dl-ch${order}-${rawSubject}`,
        description: rawSubject,
        deadlineText: prev?.deadlineText ?? deadlineText,
        ...(deadlineDayIndex !== undefined ? { deadlineDayIndex } : {}),
        ...(deadlineTimeOfDay ? { deadlineTimeOfDay } : {}),
        createdChapterOrder: prev?.createdChapterOrder ?? order,
        status: resolved ? "RESOLVED" : "ACTIVE",
        ...(resolved ? { resolutionNote: patch.note?.trim() || value } : {})
      });
    } else if (patch.kind === "VERBATIM_QUOTE") {
      const { name: speaker } = resolveSubject(rawSubject);
      const quoteText = value;
      const sceneNumber =
        typeof patch.meta?.sceneNumber === "number" && Number.isFinite(patch.meta.sceneNumber)
          ? patch.meta.sceneNumber
          : undefined;
      const contextTag =
        patch.attrKey?.trim() ||
        (typeof patch.meta?.contextTag === "string" && patch.meta.contextTag.trim()
          ? patch.meta.contextTag.trim()
          : undefined);
      const qKey = `${speaker}::${quoteText}`;
      if (!verbatimQuoteMap.has(qKey)) {
        verbatimQuoteMap.set(qKey, {
          speaker,
          quote: quoteText,
          chapterOrder: order,
          ...(sceneNumber !== undefined ? { sceneNumber } : {}),
          ...(contextTag ? { contextTag } : {})
        });
      }
    }
  };

  const ordered = [...chapters].sort((a, b) => a.chapterOrder - b.chapterOrder);
  for (const ch of ordered) {
    for (const patch of ch.statePatches) {
      applyPatch(patch, ch.chapterOrder);
    }
    for (const overridePatch of ch.manualStateOverrides) {
      applyPatch(overridePatch, ch.chapterOrder);
    }
  }

  const locationsByPlace: Record<string, string[]> = {};
  for (const c of charMap.values()) {
    if (!c.location) continue;
    if (c.status === "DEAD" || c.status === "MISSING") continue;
    const bucket = (locationsByPlace[c.location] ??= []);
    bucket.push(c.name);
  }
  for (const key of Object.keys(locationsByPlace)) {
    locationsByPlace[key]!.sort((a, b) => a.localeCompare(b, "zh-CN"));
  }

  const timeline: LiveTimelineSnapshot | undefined = currentTimeline
    ? {
        currentDate: currentTimeline.currentDate,
        ...(currentTimeline.dayIndex !== undefined ? { dayIndex: currentTimeline.dayIndex } : {}),
        ...(currentTimeline.timeOfDay ? { timeOfDay: currentTimeline.timeOfDay } : {}),
        updatedChapterOrder: currentTimeline.updatedChapterOrder,
        history: timelineHistory
      }
    : undefined;

  return {
    locationsByPlace,
    characterStates: Array.from(charMap.values()).sort((a, b) => b.updatedChapterOrder - a.updatedChapterOrder),
    itemOwners: Array.from(itemMap.values()).sort((a, b) => b.updatedChapterOrder - a.updatedChapterOrder),
    resources: Array.from(resourceMap.values()).sort((a, b) => b.updatedChapterOrder - a.updatedChapterOrder),
    ...(timeline ? { timeline } : {}),
    ...(charAttrMap.size > 0
      ? { characterAttrs: Array.from(charAttrMap.values()).sort((a, b) => b.updatedChapterOrder - a.updatedChapterOrder) }
      : {}),
    ...(entityStateMap.size > 0
      ? { entityStates: Array.from(entityStateMap.values()).sort((a, b) => b.updatedChapterOrder - a.updatedChapterOrder) }
      : {}),
    ...(relationMap.size > 0
      ? { relations: Array.from(relationMap.values()).sort((a, b) => b.updatedChapterOrder - a.updatedChapterOrder) }
      : {}),
    ...(itemStateMap.size > 0
      ? { itemStates: Array.from(itemStateMap.values()).sort((a, b) => b.updatedChapterOrder - a.updatedChapterOrder) }
      : {}),
    ...(deadlineMap.size > 0
      ? { activeDeadlines: Array.from(deadlineMap.values()).filter((d) => d.status === "ACTIVE") }
      : {}),
    ...(stateAnomalies.length > 0 ? { stateAnomalies } : {}),
    ...(verbatimQuoteMap.size > 0
      ? {
          verbatimQuotes: Array.from(verbatimQuoteMap.values())
            .sort((a, b) => {
              const aCrit = a.contextTag === "CRITICAL_OR_DYING_LINE" ? 0 : 1;
              const bCrit = b.contextTag === "CRITICAL_OR_DYING_LINE" ? 0 : 1;
              if (aCrit !== bCrit) return aCrit - bCrit;
              return b.chapterOrder - a.chapterOrder;
            })
            .slice(0, 24)
        }
      : {})
  };
}

function inferOrderFromId(chapterId: string): number {
  const digits = chapterId.replace(/\D/g, "");
  return digits ? Number.parseInt(digits, 10) : 999999;
}

function summarizeWorkingDraft(content: string, chapterTitle: string): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  if (!normalized) return `${chapterTitle}（尚未撰写正文）`;
  return normalized.length <= 120 ? normalized : `${normalized.slice(0, 117).trim()}...`;
}

function labelLifeStatus(status: string): string {
  switch (normalizeLifeStatus(status)) {
    case "DEAD":
      return "死亡";
    case "INJURED":
      return "受伤";
    case "MISSING":
      return "失踪";
    case "ALIVE":
      return "存活";
    default:
      return status;
  }
}

function labelEntityStatus(status: string): string {
  switch (normalizeEntityLifecycleStatus(status)) {
    case "DESTROYED":
      return "已销毁";
    case "DISABLED":
      return "已停用/瘫痪";
    case "CONTAINED_ACTIVE":
      return "已收容";
    case "UNCONTAINED":
      return "活跃/未收容";
    default:
      return status;
  }
}

function labelItemStatus(status: string): string {
  switch (normalizeItemLifecycleStatus(status)) {
    case "DESTROYED":
      return "已损毁";
    case "CONSUMED":
      return "已消耗";
    case "STORED":
      return "存放中";
    case "HELD":
      return "持有中";
    default:
      return status;
  }
}

function describeItemState(item: LiveItemStateRecord): string {
  const parts: string[] = [labelItemStatus(item.status)];
  if (item.owner) parts.push(`持有:${item.owner}`);
  if (item.location) parts.push(`位置:${item.location}`);
  if (item.material) parts.push(`材质:${item.material}`);
  if (item.container) parts.push(`容器:${item.container}`);
  if (item.quantity) parts.push(`数量:${item.quantity}`);
  return parts.join(" · ");
}

function formatPatchDisplayText(patch: NarrativeStatePatch): string {
  const subject = patch.subject.trim();
  const value = patch.value.trim();
  const noteSuffix = patch.note?.trim() ? `（${patch.note.trim()}）` : "";
  switch (patch.kind) {
    case "LOCATION":
      return `位置：${subject} → ${value}${noteSuffix}`;
    case "LIFE_STATUS":
      return `生死：${subject} → ${labelLifeStatus(value)}${noteSuffix}`;
    case "ITEM_OWNER":
      return `物品归属：${subject} → ${value}${noteSuffix}`;
    case "INJURY_OR_RESOURCE":
      return `状态/资源：${subject}：${value}${noteSuffix}`;
    case "TIMELINE":
      return `时间线：${value}${noteSuffix}`;
    case "CHARACTER_ATTR": {
      const label = (patch.attrKey ?? "REALM").toUpperCase() === "REALM" ? "境界" : (patch.attrKey ?? "属性");
      return `${label}：${subject} → ${value}${noteSuffix}`;
    }
    case "ENTITY_STATE":
      return `实体状态：${subject} → ${labelEntityStatus(value)}${noteSuffix}`;
    case "RELATION_DEBT":
      return `关系：${subject} → ${patch.target?.trim() || "对象"}：${value}${noteSuffix}`;
    case "ITEM_STATE": {
      const metaParts: string[] = [labelItemStatus(value)];
      if (typeof patch.meta?.owner === "string" && patch.meta.owner.trim()) metaParts.push(`持有:${patch.meta.owner.trim()}`);
      if (typeof patch.meta?.location === "string" && patch.meta.location.trim()) metaParts.push(`位置:${patch.meta.location.trim()}`);
      if (typeof patch.meta?.material === "string" && patch.meta.material.trim()) metaParts.push(`材质:${patch.meta.material.trim()}`);
      if (typeof patch.meta?.container === "string" && patch.meta.container.trim()) metaParts.push(`容器:${patch.meta.container.trim()}`);
      return `物件：${subject}（${metaParts.join(" · ")}）${noteSuffix}`;
    }
    case "DEADLINE":
      return `倒计时/期限：${subject}（${value}）${noteSuffix}`;
    case "VERBATIM_QUOTE":
      return `原话：${subject}「${value}」`;
  }
}

function extractInlineFallbackQuotes(
  chapterOrder: number,
  text: string,
  speakerNames: readonly string[]
): VerbatimQuoteRecord[] {
  if (!text.trim() || speakerNames.length === 0) return [];
  const quotes: VerbatimQuoteRecord[] = [];
  const seen = new Set<string>();
  const paragraphs = text
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const quoteRe = /[“‘「]([^”’」\n]{4,72})[”’」]/g;
  const criticalRe = /(?:咽气|断气|干尸|临终|临死|死前|遗言|嘶声|惨叫|警告|发誓|发疯|胡话|念叨|原话)/;

  for (let i = 0; i < paragraphs.length; i += 1) {
    const para = paragraphs[i]!;
    const matches = [...para.matchAll(quoteRe)];
    if (matches.length === 0) continue;
    let matchedSpeakers = speakerNames.filter((n) => n.length >= 2 && para.includes(n));
    let isCritical = criticalRe.test(para);
    if (matchedSpeakers.length === 0 && i > 0) {
      const prev = paragraphs[i - 1]!;
      const prevSpeakers = speakerNames.filter((n) => n.length >= 2 && prev.includes(n));
      if (prevSpeakers.length > 0 && (/[：:]$/.test(prev) || /(?:说道|喊道|道|原话|遗言|挤出|嘶声|念叨)/.test(prev))) {
        matchedSpeakers = prevSpeakers;
        if (criticalRe.test(prev)) isCritical = true;
      }
    }
    if (matchedSpeakers.length === 0) continue;
    for (const m of matches) {
      const q = (m[1] ?? "").trim();
      if (q.length < 4) continue;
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
        ...(isCritical ? { contextTag: "CRITICAL_OR_DYING_LINE" } : {})
      });
    }
  }
  quotes.sort((a, b) => (a.contextTag === "CRITICAL_OR_DYING_LINE" ? 0 : 1) - (b.contextTag === "CRITICAL_OR_DYING_LINE" ? 0 : 1));
  return quotes.slice(0, 4);
}

function diffVolumeLiveStates(
  before: LiveNarrativeStateSnapshot,
  after: LiveNarrativeStateSnapshot,
  volStart: number,
  volEnd: number
): VolumeStateChangeItem[] {
  const items: VolumeStateChangeItem[] = [];
  const inRange = (order: number) => order >= volStart && order <= volEnd;

  // 1. Character attributes (REALM, etc.)
  const beforeAttrs = new Map<string, LiveCharacterAttrState>(
    (before.characterAttrs ?? []).map((a) => [`${a.character.toLowerCase()}::${a.attrKey}`, a])
  );
  for (const attr of after.characterAttrs ?? []) {
    if (!inRange(attr.updatedChapterOrder)) continue;
    const prev = beforeAttrs.get(`${attr.character.toLowerCase()}::${attr.attrKey}`);
    if (prev && prev.value === attr.value) continue;
    const isRealm = attr.attrKey === "REALM";
    items.push({
      category: isRealm ? "REALM" : "ENTITY_STATE",
      subject: attr.character,
      ...(prev ? { before: prev.value } : {}),
      after: attr.value,
      chapterOrder: attr.updatedChapterOrder,
      displayText: prev
        ? `${attr.character}：${prev.value} → ${attr.value}（第${attr.updatedChapterOrder}章）`
        : `${attr.character}：${isRealm ? "境界" : attr.attrKey}「${attr.value}」（第${attr.updatedChapterOrder}章）`
    });
  }

  // 2. Character life status & location
  const beforeChars = new Map(before.characterStates.map((c) => [c.name.toLowerCase(), c]));
  for (const ch of after.characterStates) {
    if (!inRange(ch.updatedChapterOrder)) continue;
    const prev = beforeChars.get(ch.name.toLowerCase());
    if ((prev && prev.status !== ch.status) || (!prev && ch.status !== "ALIVE" && ch.status !== "UNKNOWN")) {
      const beforeLabel = prev ? labelLifeStatus(prev.status) : "存活";
      const afterLabel = labelLifeStatus(ch.status);
      items.push({
        category: "LIFE_STATUS",
        subject: ch.name,
        before: beforeLabel,
        after: afterLabel,
        chapterOrder: ch.updatedChapterOrder,
        displayText: `${ch.name}：${beforeLabel} → ${afterLabel}（第${ch.updatedChapterOrder}章）`
      });
    }
    if (ch.location && ch.location !== prev?.location && ch.status !== "DEAD" && ch.status !== "MISSING") {
      items.push({
        category: "LOCATION",
        subject: ch.name,
        ...(prev?.location ? { before: prev.location } : {}),
        after: ch.location,
        chapterOrder: ch.updatedChapterOrder,
        displayText: prev?.location
          ? `${ch.name}位置：${prev.location} → ${ch.location}（第${ch.updatedChapterOrder}章）`
          : `${ch.name}位置：${ch.location}（第${ch.updatedChapterOrder}章）`
      });
    }
  }

  // 3. Item & physical fixture states
  const beforeItems = new Map((before.itemStates ?? []).map((i) => [i.canonicalKey, i]));
  const coveredItemKeys = new Set<string>();
  for (const item of after.itemStates ?? []) {
    coveredItemKeys.add(item.canonicalKey);
    if (!inRange(item.updatedChapterOrder)) continue;
    const prev = beforeItems.get(item.canonicalKey);
    const afterDesc = describeItemState(item);
    const beforeDesc = prev ? describeItemState(prev) : undefined;
    if (beforeDesc === afterDesc) continue;
    const isFixture =
      /[门炉墙窗阵桌桶架碑桥房屋亭塔闸锁]/.test(item.item) &&
      (item.status === "DESTROYED" || Boolean(item.location) || /(?:冷透|损毁|破损|熄|碎裂)/.test(item.note ?? ""));
    items.push({
      category: isFixture ? "FIXTURE" : "ITEM",
      subject: item.item,
      ...(beforeDesc ? { before: beforeDesc } : {}),
      after: afterDesc,
      chapterOrder: item.updatedChapterOrder,
      displayText: beforeDesc
        ? `${item.item}：${beforeDesc} → ${afterDesc}（第${item.updatedChapterOrder}章）`
        : `${item.item}：${afterDesc}（第${item.updatedChapterOrder}章）`
    });
  }
  const beforeOwners = new Map(before.itemOwners.map((i) => [canonicalizeItemKey(i.item), i]));
  for (const own of after.itemOwners) {
    const ck = canonicalizeItemKey(own.item);
    if (coveredItemKeys.has(ck) || !inRange(own.updatedChapterOrder)) continue;
    const prev = beforeOwners.get(ck);
    if (prev?.owner === own.owner) continue;
    items.push({
      category: "ITEM",
      subject: own.item,
      ...(prev?.owner ? { before: prev.owner } : {}),
      after: own.owner,
      chapterOrder: own.updatedChapterOrder,
      displayText: prev?.owner
        ? `${own.item}归属：${prev.owner} → ${own.owner}（第${own.updatedChapterOrder}章）`
        : `${own.item}归属：${own.owner}（第${own.updatedChapterOrder}章）`
    });
  }

  // 4. Anomaly / entity states
  const beforeEntities = new Map((before.entityStates ?? []).map((e) => [e.entity.toLowerCase(), e]));
  for (const ent of after.entityStates ?? []) {
    if (!inRange(ent.updatedChapterOrder)) continue;
    const prev = beforeEntities.get(ent.entity.toLowerCase());
    if (prev && prev.status === ent.status) continue;
    const beforeLabel = prev ? labelEntityStatus(prev.status) : undefined;
    const afterLabel = labelEntityStatus(ent.status);
    items.push({
      category: "ENTITY_STATE",
      subject: ent.entity,
      ...(beforeLabel ? { before: beforeLabel } : {}),
      after: afterLabel,
      chapterOrder: ent.updatedChapterOrder,
      displayText: beforeLabel
        ? `${ent.entity}：${beforeLabel} → ${afterLabel}（第${ent.updatedChapterOrder}章）`
        : `${ent.entity}：${afterLabel}（第${ent.updatedChapterOrder}章）`
    });
  }

  // 5. Directed relations / debts
  const beforeRels = new Map(
    (before.relations ?? []).map((r) => [`${r.from.toLowerCase()}->${r.to.toLowerCase()}::${r.relationType}`, r])
  );
  for (const rel of after.relations ?? []) {
    if (!inRange(rel.updatedChapterOrder)) continue;
    const key = `${rel.from.toLowerCase()}->${rel.to.toLowerCase()}::${rel.relationType}`;
    const prev = beforeRels.get(key);
    if (prev && prev.active === rel.active && prev.value === rel.value) continue;
    const subject = `${rel.from} → ${rel.to}`;
    const beforeLabel = prev ? (prev.active ? prev.value : "已结清") : undefined;
    const afterLabel = rel.active ? rel.value : "已结清/解除";
    items.push({
      category: "RELATION",
      subject,
      ...(beforeLabel ? { before: beforeLabel } : {}),
      after: afterLabel,
      chapterOrder: rel.updatedChapterOrder,
      displayText: beforeLabel
        ? `关系 ${subject}：${beforeLabel} → ${afterLabel}（第${rel.updatedChapterOrder}章）`
        : `关系 ${subject}：${afterLabel}（第${rel.updatedChapterOrder}章）`
    });
  }

  // 6. Deadlines opened or resolved
  const beforeDlIds = new Set((before.activeDeadlines ?? []).map((d) => d.id));
  const afterDlIds = new Set((after.activeDeadlines ?? []).map((d) => d.id));
  for (const dl of after.activeDeadlines ?? []) {
    if (!beforeDlIds.has(dl.id) && inRange(dl.createdChapterOrder)) {
      items.push({
        category: "DEADLINE",
        subject: dl.description,
        after: dl.deadlineText,
        chapterOrder: dl.createdChapterOrder,
        displayText: `期限开启：${dl.description}（${dl.deadlineText} · 第${dl.createdChapterOrder}章）`
      });
    }
  }
  for (const dl of before.activeDeadlines ?? []) {
    if (!afterDlIds.has(dl.id)) {
      items.push({
        category: "DEADLINE",
        subject: dl.description,
        before: dl.deadlineText,
        after: "已解决/度过",
        chapterOrder: volEnd,
        displayText: `期限已解：${dl.description}（原限 ${dl.deadlineText}）`
      });
    }
  }

  const priorityOrder: Readonly<Record<VolumeStateChangeItem["category"], number>> = {
    LIFE_STATUS: 0,
    REALM: 1,
    FIXTURE: 2,
    ENTITY_STATE: 3,
    ITEM: 4,
    RELATION: 5,
    DEADLINE: 6,
    LOCATION: 7
  };
  items.sort((a, b) => {
    const pDiff = (priorityOrder[a.category] ?? 99) - (priorityOrder[b.category] ?? 99);
    if (pDiff !== 0) return pDiff;
    return a.chapterOrder - b.chapterOrder;
  });
  return items;
}

function synthesizeVolumeActualSummary(chapters: readonly StoryLedgerChapterSummary[]): string {
  const written = chapters.filter((c) => (c.wordCount ?? 0) > 0 || Boolean(c.digestL1) || c.lifecycleState !== "PLANNED");
  if (written.length === 0) {
    return "本卷尚未开始撰写正文。";
  }
  const picked: StoryLedgerChapterSummary[] =
    written.length <= 5
      ? written
      : [
          written[0]!,
          written[Math.floor(written.length * 0.25)]!,
          written[Math.floor(written.length * 0.5)]!,
          written[Math.floor(written.length * 0.75)]!,
          written[written.length - 1]!
        ].filter((item, idx, arr) => arr.findIndex((x) => x.chapterId === item.chapterId) === idx);
  const parts = picked.map((ch) => {
    const snippet = ch.summaryL0.replace(/^规划：/, "").trim();
    const shortSnippet = snippet.length <= 54 ? snippet : `${snippet.slice(0, 51)}...`;
    return `第${ch.chapterOrder}章：${shortSnippet}`;
  });
  const combined = parts.join("；");
  return combined.length <= 280 ? combined : `${combined.slice(0, 277)}...`;
}

export interface ComposeBookWikiOverviewInput {
  readonly scope: ProjectBranch;
  readonly ledger: StoryProgressLedger;
  readonly wikiEntries: readonly TemporalWikiEntry[];
  readonly plan?: PlanRevision | null | undefined;
  readonly revealSpoilers?: boolean | undefined;
  readonly chapterTextsById?: ReadonlyMap<string, string> | undefined;
}

/**
 * Pure hierarchical Book -> Volume -> Chapter Wiki Overview composer.
 * Respects boundaryChapterOrder and revealSpoilers for spoiler-safe time slicing,
 * automatically falls back to "默认第一卷" when no volume plan exists, and computes
 * per-volume start->end state diffs and newly introduced Wiki entries.
 */
export function composeBookWikiOverview(input: ComposeBookWikiOverviewInput): BookWikiOverview {
  const { scope, ledger, wikiEntries, plan, chapterTextsById } = input;
  const revealSpoilers = input.revealSpoilers ?? true;
  const boundaryOrder = ledger.boundaryChapterOrder;
  const includeDraftOverlay = ledger.includeDraftOverlay;

  const allChaptersSorted = [...ledger.allChapters].sort((a, b) => a.chapterOrder - b.chapterOrder);
  const maxChapterOrder = allChaptersSorted.length > 0 ? allChaptersSorted[allChaptersSorted.length - 1]!.chapterOrder : 0;
  const visibleChapters = allChaptersSorted.filter((c) => c.chapterOrder <= boundaryOrder);

  const isHiddenAtBoundary = (entry: TemporalWikiEntry): boolean =>
    !revealSpoilers &&
    entry.visibility === "SPOILER_HIDDEN" &&
    (entry.revealChapterOrder === undefined || entry.revealChapterOrder > boundaryOrder);

  const wikiById = new Map<string, TemporalWikiEntry>(wikiEntries.map((e) => [e.id, e]));
  const aliasResolver = createEntityAliasResolver(wikiEntries);

  // Track first-seen chapter order and mention counts strictly within visibleChapters (<= boundaryOrder)
  const firstSeenByEntryId = new Map<string, number>();
  const mentionCountByEntryId = new Map<string, number>();
  const recordFirstSeen = (id: string, order: number) => {
    const prev = firstSeenByEntryId.get(id);
    if (prev === undefined || order < prev) {
      firstSeenByEntryId.set(id, order);
    }
  };
  const draftMentionIdsByChapterId = new Map<string, Set<string>>();
  for (const ch of visibleChapters) {
    const effectiveMentionIds = new Set<string>(ch.mentionedWikiIds);
    // When viewing drafts (includeDraftOverlay), perform fast alias/title matching against draft text
    // so authors immediately see live appearances & co-occurrence before clicking Confirm Finalize.
    if (includeDraftOverlay && effectiveMentionIds.size === 0) {
      const chText = `${chapterTextsById?.get(ch.chapterId) ?? ""}\n${ch.summaryL0 ?? ""}`;
      if (chText.trim().length > 0) {
        for (const entry of wikiEntries) {
          if (isHiddenAtBoundary(entry)) continue;
          const terms = [entry.title, ...entry.aliases]
            .map((s) => s.trim())
            .filter((s) => s.length >= 2);
          if (terms.some((term) => chText.includes(term))) {
            effectiveMentionIds.add(entry.id);
          }
        }
      }
    }
    draftMentionIdsByChapterId.set(ch.chapterId, effectiveMentionIds);
    for (const wikiId of effectiveMentionIds) {
      if (!wikiById.has(wikiId)) continue;
      mentionCountByEntryId.set(wikiId, (mentionCountByEntryId.get(wikiId) ?? 0) + 1);
      recordFirstSeen(wikiId, ch.chapterOrder);
    }
  }
  for (const entry of wikiEntries) {
    for (const prog of entry.progressions) {
      if (prog.chapterOrder > boundaryOrder) continue;
      if (!includeDraftOverlay && prog.authorityTier !== "CANON") continue;
      recordFirstSeen(entry.id, prog.chapterOrder);
    }
  }

  const toEntityRef = (entry: TemporalWikiEntry): ChapterWikiEntityRef => {
    const hidden = isHiddenAtBoundary(entry);
    return {
      id: entry.id,
      title: hidden ? "[未揭示设定]" : entry.title,
      category: entry.category,
      authorityTier: entry.authorityTier,
      visibility: entry.visibility,
      ...(hidden ? { redacted: true } : {})
    };
  };

  // Bucket visible chapters into Plan volumes (with automatic fallback "默认第一卷")
  interface VolumeBucket {
    readonly volumeId: string;
    readonly volumeNumber: number;
    readonly title: string;
    readonly isFallbackVolume: boolean;
    readonly contract?: VolumeContract | undefined;
    readonly chapters: StoryLedgerChapterSummary[];
  }

  const planVolumes = [...(plan?.volumeContracts ?? [])].sort((a, b) => a.volumeNumber - b.volumeNumber);
  const buckets: VolumeBucket[] = [];

  if (planVolumes.length === 0) {
    buckets.push({
      volumeId: "vol-default-1",
      volumeNumber: 1,
      title: "默认第一卷",
      isFallbackVolume: true,
      chapters: [...visibleChapters]
    });
  } else {
    const assignedChapterIds = new Set<string>();
    for (const vc of planVolumes) {
      const chs = visibleChapters.filter(
        (c) => c.chapterOrder >= vc.targetChapterRange.start && c.chapterOrder <= vc.targetChapterRange.end
      );
      for (const c of chs) assignedChapterIds.add(c.chapterId);
      // Always keep all planned volumes visible in Book Wiki Overview so empty future volumes
      // do not vanish once Chapter 1 is created.
      buckets.push({
        volumeId: vc.id,
        volumeNumber: vc.volumeNumber,
        title: vc.title?.trim() || `第${vc.volumeNumber}卷`,
        isFallbackVolume: false,
        contract: vc,
        chapters: chs
      });
    }
    const unassigned = visibleChapters.filter((c) => !assignedChapterIds.has(c.chapterId));
    if (unassigned.length > 0) {
      const nextNum = planVolumes.reduce((max, v) => Math.max(max, v.volumeNumber), 0) + 1;
      buckets.push({
        volumeId: `vol-unassigned-${nextNum}`,
        volumeNumber: nextNum,
        title: buckets.length === 0 ? "默认第一卷" : "未分卷章节",
        isFallbackVolume: true,
        chapters: unassigned
      });
    }
    if (buckets.length === 0) {
      buckets.push({
        volumeId: "vol-default-1",
        volumeNumber: 1,
        title: "默认第一卷",
        isFallbackVolume: true,
        chapters: []
      });
    }
  }

  const speakerCandidates = Array.from(
    new Set(
      wikiEntries
        .filter((e) => e.category === "CHARACTER" && !isHiddenAtBoundary(e))
        .flatMap((e) => [e.title, ...e.aliases])
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  );

  const activeLoops = ledger.activeOpenLoopItems ?? [];
  const resolvedLoopsAll = ledger.resolvedOpenLoopItems ?? [];
  const emptyLiveState: LiveNarrativeStateSnapshot = {
    locationsByPlace: {},
    characterStates: [],
    itemOwners: [],
    resources: []
  };

  const stateInputsByOrder = visibleChapters.map((ch) => ({
    chapterOrder: ch.chapterOrder,
    statePatches: ch.statePatches ?? [],
    manualStateOverrides: [] as readonly NarrativeStatePatch[]
  }));

  const volumes: VolumeWikiOverview[] = [];
  let prevVolumeEndState: LiveNarrativeStateSnapshot = emptyLiveState;

  for (const bucket of buckets) {
    const chs = bucket.chapters;
    const startOrder =
      chs.length > 0
        ? chs[0]!.chapterOrder
        : bucket.contract?.targetChapterRange.start ?? 1;
    const endOrder =
      chs.length > 0
        ? chs[chs.length - 1]!.chapterOrder
        : Math.min(boundaryOrder || bucket.contract?.targetChapterRange.end || 1, bucket.contract?.targetChapterRange.end ?? 1);
    const volOrderSet = new Set(chs.map((c) => c.chapterOrder));

    const chapterCards: ChapterWikiCard[] = chs.map((ch) => {
      const mentionedEntities: ChapterWikiEntityRef[] = [];
      const seenEntIds = new Set<string>();
      const effectiveMentionIds = draftMentionIdsByChapterId.get(ch.chapterId) ?? ch.mentionedWikiIds;
      for (const id of effectiveMentionIds) {
        if (seenEntIds.has(id)) continue;
        const entry = wikiById.get(id);
        if (!entry || isHiddenAtBoundary(entry)) continue;
        seenEntIds.add(id);
        mentionedEntities.push(toEntityRef(entry));
      }

      const stateChanges: ChapterWikiStateChange[] = [];
      const verbatimQuotes: VerbatimQuoteRecord[] = [];
      for (const patch of ch.statePatches ?? []) {
        if (patch.kind === "VERBATIM_QUOTE") {
          const sceneNumber =
            typeof patch.meta?.sceneNumber === "number" && Number.isFinite(patch.meta.sceneNumber)
              ? patch.meta.sceneNumber
              : undefined;
          const contextTag =
            patch.attrKey?.trim() ||
            (typeof patch.meta?.contextTag === "string" && patch.meta.contextTag.trim()
              ? patch.meta.contextTag.trim()
              : undefined);
          verbatimQuotes.push({
            speaker: aliasResolver.resolve(patch.subject).canonicalName || patch.subject,
            quote: patch.value,
            chapterOrder: ch.chapterOrder,
            ...(sceneNumber !== undefined ? { sceneNumber } : {}),
            ...(contextTag ? { contextTag } : {})
          });
        } else {
          stateChanges.push({
            kind: patch.kind,
            subject: patch.subject,
            value: patch.value,
            displayText: formatPatchDisplayText(patch),
            ...(patch.note ? { note: patch.note } : {})
          });
        }
      }

      if (verbatimQuotes.length === 0 && chapterTextsById?.has(ch.chapterId)) {
        const rawText = chapterTextsById.get(ch.chapterId) ?? "";
        const fallbackQuotes = extractInlineFallbackQuotes(ch.chapterOrder, rawText, speakerCandidates);
        for (const q of fallbackQuotes) {
          verbatimQuotes.push({
            ...q,
            speaker: aliasResolver.resolve(q.speaker).canonicalName || q.speaker
          });
        }
      }

      const openedLoops: readonly ChapterOpenLoopItem[] =
        ch.openLoopItems && ch.openLoopItems.length > 0
          ? ch.openLoopItems
          : ch.openLoops.map((text, idx) => ({
              id: `L${String(ch.chapterOrder).padStart(3, "0")}-${idx + 1}`,
              text,
              openedChapterOrder: ch.chapterOrder,
              priority: "NORMAL" as const
            }));

      return {
        chapterId: ch.chapterId,
        chapterOrder: ch.chapterOrder,
        title: ch.title,
        volumeId: bucket.volumeId,
        lifecycleState: ch.lifecycleState,
        authorityTier: ch.authorityTier,
        isStale: ch.isStale,
        wordCount: ch.wordCount ?? 0,
        summaryL0: ch.summaryL0,
        ...(ch.digestL1 ? { digestL1: ch.digestL1 } : {}),
        ...(ch.cliffhanger ? { cliffhanger: ch.cliffhanger } : {}),
        ...(ch.plannedGoal ? { plannedGoal: ch.plannedGoal } : {}),
        mentionedEntities,
        stateChanges,
        verbatimQuotes,
        openedLoops,
        resolvedLoops: ch.resolvedLoops,
        ...(ch.resolvedLoopIds ? { resolvedLoopIds: ch.resolvedLoopIds } : {})
      };
    });

    const newlyIntroducedEntries: ChapterWikiEntityRef[] = wikiEntries
      .filter((entry) => {
        if (isHiddenAtBoundary(entry)) return false;
        const firstOrder = firstSeenByEntryId.get(entry.id);
        return firstOrder !== undefined && volOrderSet.has(firstOrder);
      })
      .sort((a, b) => (firstSeenByEntryId.get(a.id) ?? 0) - (firstSeenByEntryId.get(b.id) ?? 0))
      .map(toEntityRef);

    let volumeEndState = prevVolumeEndState;
    let stateChanges: VolumeStateChangeItem[] = [];
    if (chs.length > 0) {
      const upToEndInputs = stateInputsByOrder.filter((inp) => inp.chapterOrder <= endOrder);
      volumeEndState = foldLiveNarrativeState(upToEndInputs, wikiEntries);
      stateChanges = diffVolumeLiveStates(prevVolumeEndState, volumeEndState, startOrder, endOrder);
      prevVolumeEndState = volumeEndState;
    }

    const openedLoopCount = chapterCards.reduce((sum, c) => sum + c.openedLoops.length, 0);
    const resolvedLoopsInVolume = resolvedLoopsAll.filter((r) => volOrderSet.has(r.resolvedChapterOrder));
    const carriedOutLoops = activeLoops.filter((l) => l.openedChapterOrder <= endOrder);

    const writtenChapterCount = chs.filter((c) => (c.wordCount ?? 0) > 0 || c.lifecycleState !== "PLANNED").length;
    const canonChapterCount = chs.filter((c) => c.authorityTier === "CANON" && c.lifecycleState === "CANON_LOCKED").length;
    const totalWordCount = chs.reduce((sum, c) => sum + (c.wordCount ?? 0), 0);

    volumes.push({
      volumeId: bucket.volumeId,
      volumeNumber: bucket.volumeNumber,
      title: bucket.title,
      isFallbackVolume: bucket.isFallbackVolume,
      ...(bucket.contract?.theme ? { plannedTheme: bucket.contract.theme } : {}),
      ...(bucket.contract?.entryCondition ? { plannedEntryCondition: bucket.contract.entryCondition } : {}),
      ...(bucket.contract?.exitCondition ? { plannedExitCondition: bucket.contract.exitCondition } : {}),
      plannedMilestones: bucket.contract?.milestones ?? [],
      startChapterOrder: startOrder,
      endChapterOrder: endOrder,
      chapterCount: chs.length,
      writtenChapterCount,
      canonChapterCount,
      totalWordCount,
      actualSummary: synthesizeVolumeActualSummary(chs),
      newlyIntroducedEntries,
      stateChanges,
      openedLoopCount,
      resolvedLoopCount: resolvedLoopsInVolume.length,
      carriedOutLoops,
      resolvedLoopsInVolume,
      chapters: chapterCards
    });
  }

  const liveState = ledger.liveState ?? emptyLiveState;
  const charStateByLower = new Map(liveState.characterStates.map((c) => [c.name.toLowerCase(), c]));
  const realmByLower = new Map(
    (liveState.characterAttrs ?? [])
      .filter((a) => a.attrKey === "REALM")
      .map((a) => [a.character.toLowerCase(), a.value])
  );

  const entitiesByCategory: Record<WikiCategory, BookWikiEntityOverviewItem[]> = {
    CHARACTER: [],
    WORLD_RULE: [],
    LOCATION_FACTION: [],
    SECRET_FORESHADOW: []
  };

  for (const entry of wikiEntries) {
    const hidden = isHiddenAtBoundary(entry);
    const visibleProgs = hidden
      ? []
      : entry.progressions
          .filter((p) => p.chapterOrder <= boundaryOrder && (includeDraftOverlay || p.authorityTier === "CANON"))
          .sort((a, b) => a.chapterOrder - b.chapterOrder);
    const latestProg = visibleProgs.at(-1);
    const titleLower = entry.title.trim().toLowerCase();
    const charState = hidden ? undefined : charStateByLower.get(titleLower);
    const realm = hidden ? undefined : realmByLower.get(titleLower);
    const firstSeen = hidden ? undefined : firstSeenByEntryId.get(entry.id);
    const mentionCount = hidden ? 0 : (mentionCountByEntryId.get(entry.id) ?? 0);

    const item: BookWikiEntityOverviewItem = {
      id: entry.id,
      title: hidden ? "[未揭示设定]" : entry.title,
      aliases: hidden ? [] : entry.aliases,
      category: entry.category,
      summaryL0: hidden ? entry.safeSummaryPrompt?.trim() || "（隐藏伏笔设定，尚未到达揭晓章节）" : entry.summaryL0,
      authorityTier: entry.authorityTier,
      visibility: entry.visibility,
      redacted: hidden,
      ...(firstSeen !== undefined ? { firstSeenChapterOrder: firstSeen } : {}),
      mentionCount,
      ...(latestProg ? { latestProgressionSummary: latestProg.summary, latestProgressionChapterOrder: latestProg.chapterOrder } : {}),
      ...(charState ? { lifeStatus: charState.status } : {}),
      ...(charState?.location ? { currentLocation: charState.location } : {}),
      ...(realm ? { currentRealm: realm } : {})
    };
    const bucket = entitiesByCategory[entry.category] ?? entitiesByCategory.WORLD_RULE;
    bucket.push(item);
  }

  for (const cat of WIKI_CATEGORIES) {
    entitiesByCategory[cat].sort((a, b) => {
      if (a.redacted !== b.redacted) return a.redacted ? 1 : -1;
      if (b.mentionCount !== a.mentionCount) return b.mentionCount - a.mentionCount;
      return (a.firstSeenChapterOrder ?? 999999) - (b.firstSeenChapterOrder ?? 999999);
    });
  }

  const writtenChapters = visibleChapters.filter((c) => (c.wordCount ?? 0) > 0 || c.lifecycleState !== "PLANNED").length;
  const canonChapters = visibleChapters.filter((c) => c.authorityTier === "CANON" && c.lifecycleState === "CANON_LOCKED").length;
  const totalWordCount = visibleChapters.reduce((sum, c) => sum + (c.wordCount ?? 0), 0);

  return {
    projectId: scope.projectId,
    branchId: scope.branchId,
    bookTitle: plan?.bookContract?.title?.trim() || "未命名作品",
    ...(plan?.bookContract?.premise ? { premise: plan.bookContract.premise } : {}),
    ...(plan?.bookContract?.theme ? { theme: plan.bookContract.theme } : {}),
    boundaryChapterId: ledger.boundaryChapterId,
    boundaryChapterOrder: ledger.boundaryChapterOrder,
    maxChapterOrder,
    includeDraftOverlay,
    revealSpoilers,
    stats: {
      volumeCount: volumes.length,
      totalChapters: allChaptersSorted.length,
      visibleChapters: visibleChapters.length,
      writtenChapters,
      canonChapters,
      totalWordCount,
      wikiEntryCount: wikiEntries.length,
      activeOpenLoopCount: activeLoops.length,
      resolvedOpenLoopCount: resolvedLoopsAll.length,
      ...(liveState.timeline?.currentDate ? { currentStoryDate: liveState.timeline.currentDate } : {})
    },
    liveState,
    entitiesByCategory,
    activeOpenLoops: activeLoops,
    resolvedOpenLoops: resolvedLoopsAll,
    volumes
  };
}

interface ChapterDraftSourceMetaHint {
  readonly chapterId: string;
  readonly draftVersion?: number | null | undefined;
  readonly draftTitle?: string | null | undefined;
  readonly draftCharCount?: number | null | undefined;
  readonly draftHash?: string | null | undefined;
  readonly draftContentHash?: string | null | undefined;
  readonly draftAuthoringState?: string | null | undefined;
  readonly draftUpdatedAt?: number | null | undefined;
  readonly authoringState?: string | null | undefined;
  readonly acceptedRevisionId?: string | null | undefined;
  readonly acceptedCharCount?: number | null | undefined;
  readonly acceptedHash?: string | null | undefined;
  readonly acceptedContentHash?: string | null | undefined;
  readonly acceptedAt?: number | null | undefined;
}

interface TemporalWikiEntryLiteHint {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly category: WikiCategory;
  readonly title: string;
  readonly aliases: readonly string[];
  readonly summaryL0: string;
  readonly visibility: TemporalWikiEntry["visibility"];
  readonly revealChapterOrder?: number | undefined;
  readonly safeSummaryPrompt?: string | undefined;
  readonly authorityTier: TemporalWikiEntry["authorityTier"];
  readonly linkedDesignArtifactId?: string | undefined;
  readonly entityId?: string | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

type BatchMetaCapableStore = NarrativeStore & {
  listChapterDraftAndSourceMeta?: (scope: ProjectBranch) => readonly ChapterDraftSourceMetaHint[];
  hasAnyTemporalWikiEntries?: (scope: ProjectBranch) => boolean;
  listTemporalWikiEntriesLite?: (
    query: import("@narrative-os/contracts").ListTemporalWikiQuery
  ) => readonly TemporalWikiEntryLiteHint[];
};

const LEDGER_CACHE_MAX_ENTRIES = 32;

export class StoryProgressLedgerService {
  readonly #store: NarrativeStore;
  readonly #wiki: TemporalWikiService;
  readonly #ledgerCache = new Map<string, { readonly stamp: string; readonly ledger: StoryProgressLedger }>();

  constructor(store: NarrativeStore, wiki: TemporalWikiService) {
    this.#store = store;
    this.#wiki = wiki;
  }

  buildBookWikiOverview(
    scope: ProjectBranch,
    options: BookWikiOverviewOptions = {}
  ): BookWikiOverview {
    const includeDraftOverlay = options.includeDraftOverlay ?? true;
    const revealSpoilers = options.revealSpoilers ?? true;
    const ledger = this.buildLedger(scope, {
      ...(options.boundaryChapterId !== undefined ? { boundaryChapterId: options.boundaryChapterId } : {}),
      ...(options.boundaryChapterOrder !== undefined ? { boundaryChapterOrder: options.boundaryChapterOrder } : {}),
      includeDraftOverlay,
      includeBoundaryState: true,
      revealSpoilers
    });
    const plan = this.#store.getCurrentAcceptedPlanRevision(scope);
    const wikiEntries = this.#wiki.listEntries({
      projectId: scope.projectId,
      branchId: scope.branchId,
      includeDraftOverlay
    });

    // Only load prose fallback for verbatim quotes on chapters lacking persisted VERBATIM_QUOTE patches
    // when book size is moderate (<= 40 visible chapters) to keep overview latency < 20ms on 200-chapter books.
    const visibleChapters = ledger.allChapters.filter((c) => c.chapterOrder <= ledger.boundaryChapterOrder);
    const chapterTextsById = new Map<string, string>();
    const chaptersNeedingQuoteFallback = visibleChapters.filter(
      (c) =>
        (c.wordCount ?? 0) > 0 &&
        !(c.statePatches ?? []).some((p) => p.kind === "VERBATIM_QUOTE")
    );
    const fallbackTargets =
      chaptersNeedingQuoteFallback.length <= 40
        ? chaptersNeedingQuoteFallback
        : chaptersNeedingQuoteFallback.slice(-10);
    for (const ch of fallbackTargets) {
      const text = includeDraftOverlay
        ? (this.#store.getWorkingDraft({ ...scope, chapterId: ch.chapterId })?.content ??
          this.#store.getCurrentAcceptedSourceRevision({ ...scope, chapterId: ch.chapterId })?.content ??
          "")
        : (this.#store.getCurrentAcceptedSourceRevision({ ...scope, chapterId: ch.chapterId })?.content ?? "");
      if (text) {
        chapterTextsById.set(ch.chapterId, text);
      }
    }

    return composeBookWikiOverview({
      scope,
      ledger,
      wikiEntries,
      plan,
      revealSpoilers,
      chapterTextsById
    });
  }

  buildLedger(
    scope: ProjectBranch,
    options: StoryLedgerQueryOptions & { readonly revealSpoilers?: boolean | undefined } = {}
  ): StoryProgressLedger {
    const includeDraftOverlay = options.includeDraftOverlay ?? true;
    const revealSpoilers = options.revealSpoilers ?? true;
    const catalog = [...this.#store.listChapterCatalog(scope)].sort(
      (a, b) => a.narrativeOrder - b.narrativeOrder
    );
    const activePlan = this.#store.getCurrentAcceptedPlanRevision(scope);
    const contractsByOrder = new Map<number, ChapterContract>();
    for (const c of activePlan?.chapterContracts ?? []) {
      contractsByOrder.set(c.chapterNumber, c);
    }

    const canonDigests = this.#store.listChapterDigests?.(scope, { authorityTier: "CANON" }) ?? [];
    const draftDigests = this.#store.listChapterDigests?.(scope, { authorityTier: "DRAFT" }) ?? [];
    const canonByChapter = new Map<string, ChapterDigestRecord>(canonDigests.map((d) => [d.chapterId, d]));
    const draftByChapter = new Map<string, ChapterDigestRecord>(draftDigests.map((d) => [d.chapterId, d]));

    const overrideEvents = this.#store.listOpenLoopOverrideEvents?.(scope) ?? [];
    const overridesFallback = overrideEvents.length === 0 ? (this.#store.listOpenLoopOverrides?.(scope) ?? []) : [];

    const batchStore = this.#store as BatchMetaCapableStore;
    const hasExistingWiki = batchStore.hasAnyTemporalWikiEntries?.(scope);
    const liteWikiRows =
      hasExistingWiki === true
        ? batchStore.listTemporalWikiEntriesLite?.({
            projectId: scope.projectId,
            branchId: scope.branchId,
            includeDraftOverlay
          })
        : undefined;
    const wikiEntries: readonly TemporalWikiEntry[] =
      liteWikiRows !== undefined
        ? liteWikiRows.map((row) => ({
            ...row,
            contentMarkdown: "",
            outboundLinks: [],
            progressions: []
          }))
        : this.#wiki.listEntries({
            projectId: scope.projectId,
            branchId: scope.branchId,
            includeDraftOverlay
          });

    const batchMetaRows = batchStore.listChapterDraftAndSourceMeta?.(scope);
    const batchMetaByChapter = batchMetaRows
      ? new Map<string, ChapterDraftSourceMetaHint>(batchMetaRows.map((row) => [row.chapterId, row]))
      : null;

    // Ensure planned chapters in chapterContracts that aren't in chapter_catalog yet are still surfaced
    const mergedOrders = new Map<number, ChapterCatalogEntry>();
    for (const item of catalog) {
      mergedOrders.set(item.narrativeOrder, item);
    }
    for (const contract of activePlan?.chapterContracts ?? []) {
      if (!mergedOrders.has(contract.chapterNumber)) {
        mergedOrders.set(contract.chapterNumber, {
          projectId: scope.projectId,
          branchId: scope.branchId,
          chapterId: `chapter-${contract.chapterNumber}`,
          narrativeOrder: contract.chapterNumber,
          title: `第${contract.chapterNumber}章`,
          createdAt: 0
        });
      }
    }

    const sortedEntries = Array.from(mergedOrders.values()).sort(
      (a, b) => a.narrativeOrder - b.narrativeOrder
    );

    let boundaryChapterOrder = options.boundaryChapterOrder ?? 1;
    let boundaryChapterId = options.boundaryChapterId ?? "";
    if (options.boundaryChapterId) {
      const found = sortedEntries.find((item) => item.chapterId === options.boundaryChapterId);
      if (found && options.boundaryChapterOrder !== undefined && found.narrativeOrder !== options.boundaryChapterOrder) {
        throw new NarrativeAuthorityError(
          "BOUNDARY_SELECTOR_CONFLICT",
          `boundaryChapterId '${options.boundaryChapterId}' (#${found.narrativeOrder}) conflicts with boundaryChapterOrder #${options.boundaryChapterOrder}.`
        );
      }
      boundaryChapterOrder = found?.narrativeOrder ?? options.boundaryChapterOrder ?? inferOrderFromId(options.boundaryChapterId);
      boundaryChapterId = options.boundaryChapterId;
    } else if (options.boundaryChapterOrder !== undefined) {
      const found = sortedEntries.find((item) => item.narrativeOrder === options.boundaryChapterOrder);
      boundaryChapterId = found?.chapterId ?? sortedEntries[sortedEntries.length - 1]?.chapterId ?? "START_OF_STORY";
    } else if (sortedEntries.length > 0) {
      const last = sortedEntries[sortedEntries.length - 1]!;
      boundaryChapterOrder = last.narrativeOrder;
      boundaryChapterId = last.chapterId;
    } else {
      boundaryChapterId = "START_OF_STORY";
      boundaryChapterOrder = 0;
    }

    const cacheKey = `${scope.projectId}::${scope.branchId}::${boundaryChapterId}::${boundaryChapterOrder}::${includeDraftOverlay ? 1 : 0}::${options.includeBoundaryState ? 1 : 0}::${revealSpoilers ? 1 : 0}`;
    if (batchMetaByChapter) {
      const stampParts = [
        activePlan?.id ?? "",
        String(activePlan?.chapterContracts?.length ?? 0),
        sortedEntries.map((e) => `${e.chapterId}:${e.narrativeOrder}:${e.title}`).join("|"),
        canonDigests.map((d) => `${d.chapterId}:${d.updatedAt}:${d.contentHash}:${d.provenanceStatus ?? ""}:${d.manualStateOverrides?.length ?? 0}`).join("|"),
        draftDigests.map((d) => `${d.chapterId}:${d.updatedAt}:${d.contentHash}:${d.manualStateOverrides?.length ?? 0}`).join("|"),
        overrideEvents.length > 0
          ? overrideEvents.map((e) => `${e.id}:${e.updatedAt}:${e.status}:${e.reviewStatus ?? ""}`).join("|")
          : overridesFallback.map((o) => `${o.loopId}:${o.updatedAt}:${o.status}:${o.reviewStatus ?? ""}`).join("|"),
        wikiEntries.map((w) => `${w.id}:${w.updatedAt}:${w.authorityTier}:${w.visibility}:${w.title}:${w.aliases.join(",")}`).join("|"),
        batchMetaRows!
          .map(
            (m) =>
              `${m.chapterId}:${m.draftVersion ?? 0}:${m.draftUpdatedAt ?? 0}:${m.draftHash ?? m.draftContentHash ?? ""}:${m.draftCharCount ?? 0}:${m.acceptedRevisionId ?? ""}:${m.acceptedAt ?? 0}:${m.acceptedHash ?? m.acceptedContentHash ?? ""}:${m.acceptedCharCount ?? 0}:${m.draftAuthoringState ?? m.authoringState ?? ""}`
          )
          .join("|")
      ];
      const stamp = stampParts.join("||");
      const cached = this.#ledgerCache.get(cacheKey);
      if (cached && cached.stamp === stamp) {
        return cached.ledger;
      }
      const built = this.#buildLedgerInternal(
        scope,
        sortedEntries,
        contractsByOrder,
        canonByChapter,
        draftByChapter,
        overrideEvents,
        overridesFallback,
        wikiEntries,
        batchMetaByChapter,
        boundaryChapterId,
        boundaryChapterOrder,
        includeDraftOverlay,
        Boolean(options.includeBoundaryState),
        revealSpoilers
      );
      if (this.#ledgerCache.size >= LEDGER_CACHE_MAX_ENTRIES) {
        const oldestKey = this.#ledgerCache.keys().next().value;
        if (oldestKey !== undefined) this.#ledgerCache.delete(oldestKey);
      }
      this.#ledgerCache.set(cacheKey, { stamp, ledger: built });
      return built;
    }

    return this.#buildLedgerInternal(
      scope,
      sortedEntries,
      contractsByOrder,
      canonByChapter,
      draftByChapter,
      overrideEvents,
      overridesFallback,
      wikiEntries,
      null,
      boundaryChapterId,
      boundaryChapterOrder,
      includeDraftOverlay,
      Boolean(options.includeBoundaryState),
      revealSpoilers
    );
  }

  #buildLedgerInternal(
    scope: ProjectBranch,
    sortedEntries: readonly ChapterCatalogEntry[],
    contractsByOrder: ReadonlyMap<number, ChapterContract>,
    canonByChapter: ReadonlyMap<string, ChapterDigestRecord>,
    draftByChapter: ReadonlyMap<string, ChapterDigestRecord>,
    overrideEvents: readonly import("@narrative-os/contracts").OpenLoopOverrideEventRecord[],
    overridesFallback: readonly OpenLoopOverrideRecord[],
    wikiEntries: readonly TemporalWikiEntry[],
    batchMetaByChapter: ReadonlyMap<string, ChapterDraftSourceMetaHint> | null,
    boundaryChapterId: string,
    boundaryChapterOrder: number,
    includeDraftOverlay: boolean,
    includeBoundaryState: boolean,
    revealSpoilers: boolean
  ): StoryProgressLedger {
    const canonChapters: StoryLedgerChapterSummary[] = [];
    const draftOverlayChapters: StoryLedgerChapterSummary[] = [];
    const futureChapters: StoryLedgerChapterSummary[] = [];
    const allChapters: StoryLedgerChapterSummary[] = [];
    let currentChapter: StoryLedgerChapterSummary | null = null;

    const openLoopItemsList: ChapterOpenLoopItem[] = [];
    const openLoopSeenIds = new Set<string>();
    const resolvedItemsByChapter: { order: number; ids: string[]; texts: string[] }[] = [];
    const stateFoldingInputs: {
      chapterOrder: number;
      statePatches: readonly NarrativeStatePatch[];
      manualStateOverrides: readonly NarrativeStatePatch[];
    }[] = [];

    const maxStateOrder = includeBoundaryState ? boundaryChapterOrder : boundaryChapterOrder - 1;

    for (const entry of sortedEntries) {
      const chapterId = entry.chapterId;
      const order = entry.narrativeOrder;
      const title = entry.title?.trim() || `第${order}章`;
      const rawCanonDigest = canonByChapter.get(chapterId);
      const canonDigest =
        !revealSpoilers && rawCanonDigest?.provenanceStatus === "UNVERIFIED_LEGACY"
          ? undefined
          : rawCanonDigest;
      const draftDigest = draftByChapter.get(chapterId);
      const contract = contractsByOrder.get(order);

      const meta = batchMetaByChapter?.get(chapterId);
      const metaDraftHash = meta?.draftHash ?? meta?.draftContentHash ?? undefined;
      const metaAcceptedHash = meta?.acceptedHash ?? meta?.acceptedContentHash ?? undefined;
      const metaHasDraft = Boolean(meta && ((meta.draftVersion ?? 0) > 0 || metaDraftHash || (meta.draftCharCount ?? 0) > 0));
      const metaHasAccepted = Boolean(meta?.acceptedRevisionId);
      const hasAnyDigestSummary = Boolean(canonDigest?.summaryL0 || draftDigest?.summaryL0);
      const canUseBatchMetaOnly = Boolean(
        batchMetaByChapter &&
          (!metaHasDraft || Boolean(metaDraftHash)) &&
          (!metaHasAccepted || Boolean(metaAcceptedHash)) &&
          (hasAnyDigestSummary || Boolean(contract?.chapterGoal) || (!metaHasDraft && !metaHasAccepted))
      );

      let workingText = "";
      let currentHash = "";
      let wordCount: number | undefined;
      let workingAuthoringState: string | undefined;
      let acceptedRevisionId: string | undefined;
      let acceptedContentHash: string | undefined;

      if (canUseBatchMetaOnly) {
        workingAuthoringState = (meta?.draftAuthoringState ?? meta?.authoringState) ?? undefined;
        acceptedRevisionId = meta?.acceptedRevisionId ?? undefined;
        acceptedContentHash = metaAcceptedHash;
        if (includeDraftOverlay) {
          if (metaHasDraft) {
            currentHash = metaDraftHash ?? "";
            wordCount = meta?.draftCharCount ? meta.draftCharCount : undefined;
          } else if (metaHasAccepted) {
            currentHash = metaAcceptedHash ?? "";
            wordCount = meta?.acceptedCharCount ? meta.acceptedCharCount : undefined;
          }
        } else if (metaHasAccepted) {
          currentHash = metaAcceptedHash ?? "";
          wordCount = meta?.acceptedCharCount ? meta.acceptedCharCount : undefined;
        }
      } else {
        const workingDraft: WorkingDraft | null = this.#store.getWorkingDraft({ ...scope, chapterId });
        const acceptedSource = this.#store.getCurrentAcceptedSourceRevision({ ...scope, chapterId });
        workingAuthoringState = workingDraft?.authoringState;
        acceptedRevisionId = acceptedSource?.id;
        acceptedContentHash = acceptedSource?.contentHash;
        workingText = includeDraftOverlay
          ? (workingDraft?.content ?? acceptedSource?.content ?? "")
          : (acceptedSource?.content ?? "");
        currentHash = workingText ? computeWorkingTextHash(workingText) : "";
        wordCount = workingText ? workingText.replace(/\s+/g, "").length : undefined;
      }

      const hasWorkingContent = Boolean(currentHash || (wordCount !== undefined && wordCount > 0) || workingText.trim().length > 0);

      // Determine active track based on boundary + includeDraftOverlay:
      // If a CANON digest exists and either matches current content or no unpromoted DRAFT diverges from it,
      // the chapter belongs to Locked Canon Base rather than Draft Provisional Overlay.
      const hasDivergentDraft = Boolean(
        draftDigest && (!canonDigest || draftDigest.contentHash !== canonDigest.contentHash)
      );
      const effectiveDigest =
        includeDraftOverlay && hasDivergentDraft ? draftDigest : (canonDigest ?? (includeDraftOverlay ? draftDigest : undefined));
      const draftIsStale = Boolean(
        includeDraftOverlay &&
          draftDigest &&
          currentHash &&
          /^[0-9a-f]{16,}$/i.test(draftDigest.contentHash) &&
          draftDigest.contentHash !== currentHash
      );
      const canonIsValid = Boolean(
        canonDigest && (!acceptedContentHash || canonDigest.contentHash === acceptedContentHash)
      );
      const activeDigestForState = draftIsStale ? (canonIsValid ? canonDigest : undefined) : effectiveDigest;
      const isCanonLocked = Boolean(canonDigest) && !hasDivergentDraft && (!currentHash || canonDigest!.contentHash === currentHash);
      const canonMismatchAccepted = Boolean(
        canonDigest &&
          acceptedRevisionId &&
          ((canonDigest.revisionId && canonDigest.revisionId !== acceptedRevisionId) ||
            (canonDigest.contentHash && acceptedContentHash && canonDigest.contentHash !== acceptedContentHash))
      );
      const isStale = Boolean(
        draftIsStale ||
          (effectiveDigest &&
            currentHash &&
            effectiveDigest.contentHash &&
            effectiveDigest.contentHash !== currentHash) ||
          (!includeDraftOverlay && canonMismatchAccepted)
      );

      let lifecycleState: ChapterLifecycleState = "PLANNED";
      if (effectiveDigest) {
        lifecycleState = isStale ? "NEEDS_RECONCILE" : effectiveDigest.lifecycleState;
      } else if (canonDigest) {
        lifecycleState = "CANON_LOCKED";
      } else if (hasWorkingContent) {
        lifecycleState = workingAuthoringState === "COMPLETED" ? "WORKING_COMPLETE" : "DRAFTING";
      }

      const authorityTier = activeDigestForState?.authorityTier ?? effectiveDigest?.authorityTier ?? (isCanonLocked ? "CANON" : "DRAFT");
      const summaryL0 =
        activeDigestForState?.summaryL0 ||
        (contract?.chapterGoal ? `规划：${contract.chapterGoal}` : summarizeWorkingDraft(workingText, title));

      const rawLoops = activeDigestForState?.openLoops ?? [];
      const normalizedLoopItems: ChapterOpenLoopItem[] =
        activeDigestForState?.openLoopItems && activeDigestForState.openLoopItems.length > 0
          ? activeDigestForState.openLoopItems.map((item, idx) => ({
              id: item.id || `L${String(order).padStart(3, "0")}-${idx + 1}`,
              text: item.text,
              openedChapterOrder: item.openedChapterOrder || order,
              ...(item.priority ? { priority: item.priority } : {})
            }))
          : rawLoops.map((text, idx) => ({
              id: `L${String(order).padStart(3, "0")}-${idx + 1}`,
              text,
              openedChapterOrder: order,
              priority: "NORMAL" as const
            }));

      const summary: StoryLedgerChapterSummary = {
        chapterId,
        chapterOrder: order,
        title: activeDigestForState?.chapterTitle || effectiveDigest?.chapterTitle || title,
        lifecycleState,
        authorityTier,
        isStale,
        summaryL0,
        ...(activeDigestForState?.digestL1 ? { digestL1: activeDigestForState.digestL1 } : {}),
        ...(activeDigestForState?.cliffhanger ? { cliffhanger: activeDigestForState.cliffhanger } : {}),
        openLoops: rawLoops,
        ...(normalizedLoopItems.length > 0 ? { openLoopItems: normalizedLoopItems } : {}),
        resolvedLoops: activeDigestForState?.resolvedLoops ?? [],
        ...(activeDigestForState?.resolvedLoopIds ? { resolvedLoopIds: activeDigestForState.resolvedLoopIds } : {}),
        ...(activeDigestForState?.statePatches ? { statePatches: activeDigestForState.statePatches } : {}),
        ...(contract?.chapterGoal ? { plannedGoal: contract.chapterGoal } : {}),
        ...(contract?.stoppingPoint ? { plannedStoppingPoint: contract.stoppingPoint } : {}),
        mentionedWikiIds: activeDigestForState?.mentionedWikiIds ?? [],
        ...(activeDigestForState?.contentHash
          ? { contentHash: activeDigestForState.contentHash }
          : currentHash
            ? { contentHash: currentHash }
            : {}),
        ...(wordCount !== undefined ? { wordCount } : {})
      };

      allChapters.push(summary);

      const manualOverridesForChapter =
        activeDigestForState?.manualStateOverrides ??
        effectiveDigest?.manualStateOverrides ??
        canonDigest?.manualStateOverrides ??
        [];
      if (order <= maxStateOrder && (activeDigestForState || manualOverridesForChapter.length > 0)) {
        stateFoldingInputs.push({
          chapterOrder: order,
          statePatches: activeDigestForState?.statePatches ?? [],
          manualStateOverrides: manualOverridesForChapter
        });
        for (const item of normalizedLoopItems) {
          if (!openLoopSeenIds.has(item.id) && item.text.trim()) {
            openLoopSeenIds.add(item.id);
            openLoopItemsList.push(item);
          }
        }
        if (activeDigestForState) {
          resolvedItemsByChapter.push({
            order,
            ids: [...(activeDigestForState.resolvedLoopIds ?? [])],
            texts: [...(activeDigestForState.resolvedLoops ?? [])]
          });
        }
      }

      if (order < boundaryChapterOrder) {
        if (authorityTier === "CANON" && canonDigest) {
          canonChapters.push(summary);
        } else if (includeDraftOverlay && (draftDigest || hasWorkingContent)) {
          draftOverlayChapters.push(summary);
        }
      } else if (order === boundaryChapterOrder) {
        currentChapter = summary;
      } else {
        futureChapters.push(summary);
      }
    }

    const overrideByLoopId = new Map<
      string,
      {
        status: OpenLoopOverrideRecord["status"];
        effectiveChapterOrder: number;
        resolvedChapterOrder?: number | undefined;
        reviewStatus?: "CONFIRMED" | "NEEDS_REVIEW" | undefined;
        sourceEventId?: string | undefined;
        note?: string | undefined;
        updatedAt: number;
      }
    >();
    const pendingReviewOverrides: import("@narrative-os/contracts").PendingReviewOpenLoopOverride[] = [];
    if (overrideEvents.length > 0) {
      for (const ev of overrideEvents) {
        if (ev.effectiveChapterOrder <= maxStateOrder) {
          overrideByLoopId.set(ev.loopId, {
            status: ev.status,
            effectiveChapterOrder: ev.effectiveChapterOrder,
            resolvedChapterOrder: ev.resolvedChapterOrder,
            reviewStatus: ev.reviewStatus,
            sourceEventId: ev.id,
            note: ev.note,
            updatedAt: ev.updatedAt
          });
        }
      }
    } else {
      for (const ov of overridesFallback) {
        const effectiveOrder = ov.effectiveChapterOrder ?? ov.resolvedChapterOrder ?? 1;
        if (effectiveOrder <= maxStateOrder) {
          overrideByLoopId.set(ov.loopId, {
            status: ov.status,
            effectiveChapterOrder: effectiveOrder,
            resolvedChapterOrder: ov.resolvedChapterOrder,
            reviewStatus: ov.reviewStatus,
            sourceEventId: `ov:${ov.loopId}`,
            note: ov.note,
            updatedAt: ov.updatedAt
          });
        }
      }
    }

    for (const [loopId, ov] of overrideByLoopId.entries()) {
      if (ov.reviewStatus === "NEEDS_REVIEW") {
        pendingReviewOverrides.push({
          projectId: scope.projectId,
          branchId: scope.branchId,
          loopId,
          effectiveChapterOrder: ov.effectiveChapterOrder,
          ...(ov.resolvedChapterOrder !== undefined ? { resolvedChapterOrder: ov.resolvedChapterOrder } : {}),
          status: ov.status,
          sourceEventId: ov.sourceEventId ?? `mig47:${scope.projectId}:${scope.branchId}:${loopId}`,
          ...(ov.note ? { note: ov.note } : {}),
          reason: "v47 自动回填的历史生效章来源不明确，请作者确认实际生效章节。"
        });
      }
    }

    const activeOpenLoopItems: ChapterOpenLoopItem[] = [];
    const resolvedOpenLoopItems: ResolvedOpenLoopRecord[] = [];
    const supersededOpenLoopItems: SupersededOpenLoopRecord[] = [];
    for (const item of openLoopItemsList) {
      const rawOverride = overrideByLoopId.get(item.id);
      const override =
        rawOverride?.reviewStatus === "NEEDS_REVIEW" && !revealSpoilers
          ? undefined
          : rawOverride;
      if (override?.status === "SUPERSEDED") {
        supersededOpenLoopItems.push({
          id: item.id,
          text: item.text,
          ...(item.priority ? { priority: item.priority } : {}),
          openedChapterOrder: item.openedChapterOrder,
          ...(override.note ? { note: override.note } : {}),
          updatedAt: override.updatedAt
        });
        continue;
      }

      if (override?.status === "RESOLVED") {
        resolvedOpenLoopItems.push({
          id: item.id,
          text: item.text,
          ...(item.priority ? { priority: item.priority } : {}),
          openedChapterOrder: item.openedChapterOrder,
          resolvedChapterOrder: override.resolvedChapterOrder ?? override.effectiveChapterOrder ?? boundaryChapterOrder,
          resolvedByText: override.note?.trim() || "作者标记已回收"
        });
        continue;
      }

      let resolvedMatch: { order: number; text?: string | undefined } | null = null;
      if (override?.status !== "ACTIVE") {
        for (const res of resolvedItemsByChapter) {
          if (res.order < item.openedChapterOrder) continue;
          if (res.ids.includes(item.id)) {
            resolvedMatch = { order: res.order, text: res.texts[0] };
            break;
          }
          if (res.ids.length === 0) {
            const matchedText = res.texts.find((t) => isSemanticallyClosedBy(item.text, t));
            if (matchedText) {
              resolvedMatch = { order: res.order, text: matchedText };
              break;
            }
          }
        }
      }
      if (resolvedMatch) {
        resolvedOpenLoopItems.push({
          id: item.id,
          text: item.text,
          ...(item.priority ? { priority: item.priority } : {}),
          openedChapterOrder: item.openedChapterOrder,
          resolvedChapterOrder: resolvedMatch.order,
          ...(resolvedMatch.text ? { resolvedByText: resolvedMatch.text } : {})
        });
      } else {
        activeOpenLoopItems.push(item);
      }
    }

    activeOpenLoopItems.sort((a, b) => {
      const pA = a.priority === "HIGH" ? 0 : 1;
      const pB = b.priority === "HIGH" ? 0 : 1;
      if (pA !== pB) return pA - pB;
      if (b.openedChapterOrder !== a.openedChapterOrder) {
        return b.openedChapterOrder - a.openedChapterOrder;
      }
      return a.id.localeCompare(b.id);
    });
    resolvedOpenLoopItems.sort((a, b) => {
      if (b.resolvedChapterOrder !== a.resolvedChapterOrder) {
        return b.resolvedChapterOrder - a.resolvedChapterOrder;
      }
      return b.openedChapterOrder - a.openedChapterOrder;
    });

    const activeOpenLoops = activeOpenLoopItems.map((item) => item.text);
    const liveState = foldLiveNarrativeState(stateFoldingInputs, wikiEntries);

    const wikiIndexL0 = wikiEntries.map((entry) => {
      const isHiddenFuture =
        !revealSpoilers &&
        entry.visibility === "SPOILER_HIDDEN" &&
        (entry.revealChapterOrder === undefined || entry.revealChapterOrder > boundaryChapterOrder);
      return {
        id: entry.id,
        category: entry.category,
        title: isHiddenFuture ? "[未揭示设定]" : entry.title,
        summaryL0: isHiddenFuture
          ? entry.safeSummaryPrompt?.trim() || "（隐藏剧透设定）"
          : entry.summaryL0,
        visibility: entry.visibility,
        authorityTier: entry.authorityTier
      };
    });

    return {
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundaryChapterId,
      boundaryChapterOrder,
      includeDraftOverlay,
      canonChapters,
      draftOverlayChapters,
      currentChapter,
      futureChapters,
      allChapters,
      activeOpenLoops,
      activeOpenLoopItems,
      resolvedOpenLoopItems,
      supersededOpenLoopItems,
      ...(pendingReviewOverrides.length > 0 ? { pendingReviewOverrides } : {}),
      liveState,
      wikiIndexL0
    };
  }
}
