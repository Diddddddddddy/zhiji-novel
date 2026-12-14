import type {
  TemporalWikiEntry,
  TriggeredWikiItem,
  UpsertTemporalWikiEntryInput,
  WikiLintIssue,
  WikiLintResult,
  WikiProgressionEntry,
  WikiTriggerPreviewRequest,
  WikiTriggerPreviewResult,
  WikiTriggerReason
} from "@narrative-os/contracts";

export const AUTHOR_ONLY_OPEN = "<!-- NARRATIVE_OS:AUTHOR_ONLY -->";
export const AUTHOR_ONLY_CLOSE = "<!-- /NARRATIVE_OS:AUTHOR_ONLY -->";

export function splitAuthorOnlyMarkdown(markdown: string): {
  readonly publicMarkdown: string;
  readonly authorOnlyMarkdown: string;
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const openIdx = normalized.indexOf(AUTHOR_ONLY_OPEN);
  if (openIdx !== -1) {
    const closeIdx = normalized.indexOf(AUTHOR_ONLY_CLOSE, openIdx + AUTHOR_ONLY_OPEN.length);
    const before = normalized.slice(0, openIdx).trim();
    const inside =
      closeIdx !== -1
        ? normalized.slice(openIdx + AUTHOR_ONLY_OPEN.length, closeIdx).trim()
        : normalized.slice(openIdx + AUTHOR_ONLY_OPEN.length).trim();
    const after = closeIdx !== -1 ? normalized.slice(closeIdx + AUTHOR_ONLY_CLOSE.length).trim() : "";
    return {
      publicMarkdown: [before, after].filter(Boolean).join("\n\n").trim(),
      authorOnlyMarkdown: inside
    };
  }
  const headingMatch = /(?:^|\n)(#{2,4}\s*\[AUTHOR_ONLY\][^\n]*\n[\s\S]*)$/i.exec(normalized);
  if (headingMatch && headingMatch.index !== undefined) {
    return {
      publicMarkdown: normalized.slice(0, headingMatch.index).trim(),
      authorOnlyMarkdown: headingMatch[1]!.replace(/^#{2,4}\s*\[AUTHOR_ONLY\][^\n]*\n?/i, "").trim()
    };
  }
  return { publicMarkdown: normalized.trim(), authorOnlyMarkdown: "" };
}

export function embedAuthorOnlyMarkdown(publicMarkdown: string, authorOnlyTruth?: string): string {
  const { publicMarkdown: cleanPublic, authorOnlyMarkdown: existingAuthorOnly } = splitAuthorOnlyMarkdown(publicMarkdown);
  const truth = (authorOnlyTruth ?? existingAuthorOnly).trim();
  if (!truth) return cleanPublic;
  return `${cleanPublic}\n\n${AUTHOR_ONLY_OPEN}\n${truth}\n${AUTHOR_ONLY_CLOSE}`.trim();
}

const DERIVED_TRIGGER_STOP_TERMS = new Set([
  "异常档案",
  "异常等级",
  "核心世界观",
  "世界观",
  "核心设定",
  "终局真相",
  "修仙收容分级",
  "收容分级",
  "第一卷",
  "第一卷核心异常",
  "魔道势力",
  "正道势力",
  "后称",
  "暂定",
  "设定",
  "背景",
  "人物",
  "角色",
  "地点",
  "组织",
  "势力",
  "规则"
]);

/**
 * Deterministically derives core searchable tokens from decorative Wiki titles and aliases.
 * Examples:
 * - "异常档案：【编目-017·复读鸟】" -> ["编目-017·复读鸟", "编目-017", "复读鸟"]
 * - "魔绝（莫不凡）" -> ["魔绝", "莫不凡"]
 * - "天漏（The Leak）" -> ["天漏", "The Leak"]
 * - "青虚宗废器库" -> ["废器库"]
 * - "修仙收容分级：四灾编目" -> ["四灾编目"]
 */
export function extractDerivedTriggerTerms(title: string, aliases: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const rawSources = [title, ...aliases].map((s) => s.trim()).filter(Boolean);
  const exactExisting = new Set(rawSources.map((s) => s.toLowerCase()));

  const addCandidate = (raw: string) => {
    const cleaned = raw
      .replace(/^[\s【】\[\]（）()《》“”"'‘’：:·\-—]+|[\s【】\[\]（）()《》“”"'‘’：:·\-—]+$/g, "")
      .trim();
    if (!cleaned || cleaned.length < 2) return;
    if (DERIVED_TRIGGER_STOP_TERMS.has(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (exactExisting.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };

  for (const src of rawSources) {
    // 1. Strip decorative prefix before Chinese/ASCII colon
    const colonParts = src.split(/[：:]/).map((p) => p.trim()).filter(Boolean);
    const workList = colonParts.length > 1 ? [src, ...colonParts] : [src];

    for (const part of workList) {
      // 2. Extract parenthetical & bracketed inner + outer segments
      const withoutParens = part
        .replace(/[（(][^）)]+[）)]/g, " ")
        .replace(/[【\[][^】\]]+[】\]]/g, (m) => ` ${m.slice(1, -1)} `)
        .replace(/\s+/g, " ")
        .trim();
      if (withoutParens && withoutParens !== part) {
        addCandidate(withoutParens);
      }

      for (const m of part.matchAll(/[（(]([^）)]+)[）)]/g)) {
        if (m[1]) addCandidate(m[1]);
      }
      for (const m of part.matchAll(/[【\[]([^】\]]+)[】\]]/g)) {
        if (m[1]) addCandidate(m[1]);
      }

      // 3. Split on middot / slash / pipe (e.g. "编目-017·复读鸟")
      const unbracketed = part.replace(/[【】\[\]（）()]/g, "");
      if (/[·•\/|｜]/.test(unbracketed)) {
        for (const seg of unbracketed.split(/[·•\/|｜]/)) {
          addCandidate(seg);
        }
      }

      // 4. Compound CJK sect/city + place noun (e.g. "青虚宗废器库" -> "废器库")
      const placeMatch = /^[\u4e00-\u9fff]{2,4}(?:宗|派|教|门|城|府|郡|县|村|镇|山|峰)([\u4e00-\u9fff]{2,4}(?:库|阁|殿|堂|峰|院|楼|街|坊|市|洞|塔|谷|阵|会|司|局))$/.exec(
        unbracketed.trim()
      );
      if (placeMatch?.[1]) {
        addCandidate(placeMatch[1]);
      }

      if (colonParts.length > 1) {
        addCandidate(part);
      }
    }
  }

  return out;
}

const PUBLIC_META_LABEL_PATTERNS: readonly { label: string; regex: RegExp }[] = [
  { label: "数值怪", regex: /数值怪/ },
  { label: "工具人/工具化", regex: /工具人|工具化(?:武力|角色|配角)?/ },
  { label: "武力/反派/搞笑担当", regex: /(?:武力|反派|搞笑|女主|吐槽)担当/ },
  { label: "不合时宜的槽点", regex: /不合时宜的槽点|专门负责吐槽|负责提供槽点/ },
  { label: "降智/打脸标签", regex: /降智反派|负责被打脸|专门被打脸|炮灰反派/ }
];

const BUILTIN_PUBLIC_SPOILER_PATTERNS: readonly RegExp[] = [
  /终局真相[:：]/,
  /大结局真相[:：]/,
  /剧透底牌[:：]/
];

const DIGIT_TO_CN: Readonly<Record<string, string>> = {
  "0": "零",
  "1": "一",
  "2": "二",
  "3": "三",
  "4": "四",
  "5": "五",
  "6": "六",
  "7": "七",
  "8": "八",
  "9": "九"
};

const CN_TO_DIGIT: Readonly<Record<string, string>> = {
  零: "0",
  〇: "0",
  一: "1",
  二: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9"
};

/**
 * Expands generic Arabic <-> Chinese single-digit numeral variants for spoiler/trigger matching
 * (e.g. "0号观测锚点" <-> "零号观测锚点", "7号实验舱" <-> "七号实验舱") without any book-specific hardcoding.
 */
export function expandNumeralTermVariants(term: string): string[] {
  const trimmed = term.trim();
  if (trimmed.length < 3) return trimmed ? [trimmed] : [];
  const variants = new Set<string>([trimmed]);
  if (/[0-9]/.test(trimmed)) {
    variants.add(trimmed.replace(/[0-9]/g, (d) => DIGIT_TO_CN[d] ?? d));
  }
  if (/[零〇一二三四五六七八九]/.test(trimmed)) {
    variants.add(trimmed.replace(/[零〇一二三四五六七八九]/g, (c) => CN_TO_DIGIT[c] ?? c));
  }
  return Array.from(variants);
}

/**
 * Lints a TemporalWikiEntry before persistence to prevent source-level memory pollution:
 * - Blocks SPOILER_HIDDEN term leaks into PUBLIC entries
 * - Blocks meta-narrative flattening labels ("数值怪", "武力担当", "工具人", etc.) in PUBLIC entries
 * - Warns when decorative titles lack short trigger aliases
 */
export function lintWikiEntry(
  input: Pick<UpsertTemporalWikiEntryInput, "id" | "title" | "aliases" | "contentMarkdown" | "visibility" | "summaryL0">,
  existingEntries: readonly TemporalWikiEntry[] = []
): WikiLintResult {
  const issues: WikiLintIssue[] = [];
  const visibility = input.visibility ?? "PUBLIC";
  const aliases = (input.aliases ?? []).map((a) => a.trim()).filter(Boolean);
  const { publicMarkdown } = splitAuthorOnlyMarkdown(input.contentMarkdown ?? "");
  // Explicit [[WikiLink]] graph references in body are redacted at render time;
  // strip [[...]] targets before scanning for unlinked spoiler leaks, while keeping aliases & plain text strict.
  const publicPlainWithoutWikiLinks = publicMarkdown.replace(WIKILINK_REGEX, "");
  const publicHaystack = [input.title, ...aliases, input.summaryL0 ?? "", publicPlainWithoutWikiLinks]
    .filter(Boolean)
    .join("\n");

  if (visibility === "PUBLIC") {
    // 1. Cross-check against existing SPOILER_HIDDEN entries
    for (const secret of existingEntries) {
      if (secret.visibility !== "SPOILER_HIDDEN") continue;
      if (input.id && secret.id === input.id) continue;
      const baseSecretTerms = Array.from(
        new Set([
          secret.title.trim(),
          ...secret.aliases.map((a) => a.trim()),
          ...extractDerivedTriggerTerms(secret.title, secret.aliases)
        ])
      ).filter((t) => t.length >= 3 && !DERIVED_TRIGGER_STOP_TERMS.has(t));
      const secretTerms = Array.from(
        new Set(baseSecretTerms.flatMap((t) => expandNumeralTermVariants(t)))
      );

      for (const term of secretTerms) {
        if (matchesWikiKeyword(publicHaystack, term)) {
          issues.push({
            code: "SPOILER_LEAK_IN_PUBLIC",
            severity: "ERROR",
            matchedTerm: term,
            message: `PUBLIC 词条「${input.title}」泄漏了隐藏暗线词条「${secret.title}」的关键术语「${term}」。请移至 SPOILER_HIDDEN 或 AUTHOR_ONLY 区块。`
          });
          break;
        }
      }
    }

    // 2. Built-in meta-spoiler guard in PUBLIC text/aliases
    for (const pat of BUILTIN_PUBLIC_SPOILER_PATTERNS) {
      const m = pat.exec(publicHaystack);
      if (m) {
        issues.push({
          code: "SPOILER_LEAK_IN_PUBLIC",
          severity: "ERROR",
          matchedTerm: m[0],
          message: `PUBLIC 词条「${input.title}」包含终局剧透标识「${m[0]}」，严禁写入写手可见的 PUBLIC 设定。`
        });
      }
    }

    // 3. Meta-narrative flattening labels in PUBLIC text
    for (const rule of PUBLIC_META_LABEL_PATTERNS) {
      const m = rule.regex.exec(publicHaystack);
      if (m) {
        issues.push({
          code: "META_LABEL_IN_PUBLIC",
          severity: "ERROR",
          matchedTerm: m[0],
          message: `PUBLIC 词条「${input.title}」包含元叙事降智/工具人标签「${m[0]}」，会持续污染写手对人物的塑造；请改写为世界内真实性格、动机与专业背景。`
        });
      }
    }
  }

  // 4. Decorative title trigger-alias completeness warning
  const suggestedAliases = extractDerivedTriggerTerms(input.title, aliases);
  if (suggestedAliases.length > 0 && /[：:（）()【】\[\]·]/.test(input.title)) {
    issues.push({
      code: "MISSING_SHORT_TRIGGER_ALIAS",
      severity: "WARNING",
      suggestedAliases,
      message: `词条标题「${input.title}」带有前缀或括号装饰，建议将简称加入别名以提升精准命中：${suggestedAliases.join("、")}`
    });
  }

  return {
    ok: !issues.some((i) => i.severity === "ERROR"),
    issues,
    suggestedAliases
  };
}

export interface ParsedWikiLink {
  readonly raw: string;
  readonly target: string;
  readonly heading?: string | undefined;
  readonly alias?: string | undefined;
}

const WIKILINK_REGEX = /\[\[([^[\]|#\\]+?)(?:#([^[\]|\\]+))?(?:\|([^[\]]+?))?\]\]/g;

export function parseWikiLinks(markdown: string): readonly ParsedWikiLink[] {
  const results: ParsedWikiLink[] = [];
  for (const match of markdown.matchAll(WIKILINK_REGEX)) {
    const target = (match[1] ?? "").trim();
    if (!target) continue;
    const heading = match[2]?.trim();
    const alias = match[3]?.trim();
    results.push({
      raw: match[0],
      target,
      ...(heading ? { heading } : {}),
      ...(alias ? { alias } : {})
    });
  }
  return results;
}

export function estimateWikiTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherChars = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
      cjkCount += 1;
    } else if (!/\s/.test(text[i] ?? "")) {
      otherChars += 1;
    }
  }
  return Math.max(1, Math.ceil(cjkCount * 0.8 + otherChars / 3.5));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPureAsciiWord(value: string): boolean {
  return /^[a-zA-Z0-9_\-\s]+$/.test(value);
}

export function matchesWikiKeyword(haystack: string, keyword: string): boolean {
  const trimmed = keyword.trim();
  if (!trimmed || !haystack) return false;
  if (isPureAsciiWord(trimmed)) {
    const pattern = new RegExp(`(?<![a-zA-Z0-9_])${escapeRegExp(trimmed)}(?![a-zA-Z0-9_])`, "i");
    return pattern.test(haystack);
  }
  // Ignore single-character generic tokens unless explicitly referenced as [[X]]
  if (trimmed.length < 2) {
    return haystack.includes(`[[${trimmed}]]`);
  }
  return haystack.toLowerCase().includes(trimmed.toLowerCase());
}

function selectVisibleProgressions(
  entry: TemporalWikiEntry,
  boundaryChapterOrder: number,
  includeDraftOverlay: boolean
): readonly WikiProgressionEntry[] {
  const withinBoundary = entry.progressions.filter((prog) => {
    if (prog.chapterOrder > boundaryChapterOrder) return false;
    if (!includeDraftOverlay && prog.authorityTier !== "CANON") return false;
    return true;
  });

  // Deduplicate per chapterId: if DRAFT overlay is included and both CANON & DRAFT exist for same chapter, keep both?
  // Wait: show latest/override (DRAFT supersedes stale CANON for prompt clarity) sorted by chapterOrder.
  const byChapter = new Map<string, WikiProgressionEntry>();
  for (const item of withinBoundary) {
    const existing = byChapter.get(item.chapterId);
    if (!existing) {
      byChapter.set(item.chapterId, item);
      continue;
    }
    if (includeDraftOverlay && item.authorityTier === "DRAFT") {
      byChapter.set(item.chapterId, item);
    } else if (!includeDraftOverlay && item.authorityTier === "CANON") {
      byChapter.set(item.chapterId, item);
    }
  }

  return Array.from(byChapter.values()).sort((a, b) => a.chapterOrder - b.chapterOrder);
}

function isEntrySpoilerRedacted(entry: TemporalWikiEntry, request: WikiTriggerPreviewRequest): boolean {
  if (request.revealSpoilers) return false;
  if (entry.visibility !== "SPOILER_HIDDEN") return false;
  if (entry.revealChapterOrder !== undefined && entry.revealChapterOrder <= request.boundaryChapterOrder) {
    return false;
  }
  return true;
}

export const DEFAULT_MAX_RENDERED_PROGRESSIONS = 3;

export function formatTriggeredWikiMarkdown(
  entry: TemporalWikiEntry,
  visibleProgressions: readonly WikiProgressionEntry[],
  redacted: boolean,
  includeAuthorOnlyTruth = false,
  maxDetailedProgressions = DEFAULT_MAX_RENDERED_PROGRESSIONS
): string {
  if (redacted) {
    const safeHint =
      entry.safeSummaryPrompt?.trim() ||
      `此设定属于后期隐藏伏笔（预计第 ${entry.revealChapterOrder ?? "?"} 章后揭晓），当前章禁止剧透真实底细，仅可按表面线索描摹。`;
    return `### [${entry.category}] ${entry.title} (SPOILER_HIDDEN)\n- 表层行为约束：${safeHint}`;
  }

  const lines: string[] = [
    `### [${entry.category}] ${entry.title}${entry.aliases.length ? `（别名：${entry.aliases.join("、")}）` : ""} [${entry.authorityTier === "CANON" ? "已入典" : "初稿暂定"}]`
  ];
  const { publicMarkdown, authorOnlyMarkdown } = splitAuthorOnlyMarkdown(entry.contentMarkdown);
  if (publicMarkdown) {
    lines.push(publicMarkdown);
  } else if (entry.summaryL0.trim()) {
    lines.push(entry.summaryL0.trim());
  }

  if (authorOnlyMarkdown) {
    if (includeAuthorOnlyTruth) {
      lines.push("#### [AUTHOR_ONLY] 作者/审稿内部真相与规则卡（仅供推理核查，严禁直接念说明书或提前剧透）");
      lines.push(authorOnlyMarkdown);
    } else {
      lines.push(
        "> [规则边界提示] 该词条存在作者内部机制底牌（已按角色可见性隔离）：正文严禁违背既定触发/限制条件，禁止借角色之口直接宣读完整规则说明书。"
      );
    }
  }

  if (visibleProgressions.length > 0) {
    lines.push("#### 剧情演变时间线（截至当前章节）");
    const cap = Math.max(1, maxDetailedProgressions);
    const recentProgressions =
      visibleProgressions.length > cap ? visibleProgressions.slice(-cap) : visibleProgressions;
    if (visibleProgressions.length > cap) {
      const older = visibleProgressions.slice(0, visibleProgressions.length - cap);
      const olderRange =
        older.length === 1
          ? `第${older[0]!.chapterOrder}章`
          : `第${older[0]!.chapterOrder}~${older[older.length - 1]!.chapterOrder}章`;
      const sampleIndices = Array.from(
        new Set([0, Math.floor(older.length / 2), older.length - 1])
      ).sort((a, b) => a - b);
      const sampleLine = sampleIndices
        .map((idx) => {
          const prog = older[idx]!;
          const clean = prog.summary.replace(/\s+/g, " ").trim();
          const clipped = clean.length <= 28 ? clean : `${clean.slice(0, 26)}…`;
          return `Ch${prog.chapterOrder}:${clipped}`;
        })
        .join("；");
      lines.push(`- [早期演进压缩 · ${olderRange} 共${older.length}条] ${sampleLine}`);
    }
    for (const prog of recentProgressions) {
      const tierTag = prog.authorityTier === "CANON" ? "定稿" : "初稿";
      const quote = prog.evidenceQuote ? `（依据：“${prog.evidenceQuote}”）` : "";
      lines.push(`- [第${prog.chapterOrder}章 · ${tierTag}] ${prog.summary}${quote}`);
    }
  }

  return lines.join("\n");
}

function buildItem(
  entry: TemporalWikiEntry,
  triggerReason: WikiTriggerReason,
  hop: number,
  request: WikiTriggerPreviewRequest,
  matchedKeyword?: string
): TriggeredWikiItem {
  const includeDraftOverlay = request.includeDraftOverlay ?? true;
  const redacted = isEntrySpoilerRedacted(entry, request);
  const includeAuthorOnlyTruth = request.includeAuthorOnlyTruth ?? Boolean(request.revealSpoilers);
  const visibleProgressions = redacted
    ? []
    : selectVisibleProgressions(entry, request.boundaryChapterOrder, includeDraftOverlay);
  const effectiveReason: WikiTriggerReason =
    redacted && triggerReason !== "PINNED" ? "SPOILER_REDACTED" : triggerReason;
  const renderedMarkdown = formatTriggeredWikiMarkdown(
    entry,
    visibleProgressions,
    redacted,
    includeAuthorOnlyTruth
  );
  const estimatedTokens = estimateWikiTokens(renderedMarkdown);
  return {
    entry,
    triggerReason: effectiveReason,
    ...(matchedKeyword ? { matchedKeyword } : {}),
    hop,
    redacted,
    visibleProgressions,
    renderedMarkdown,
    estimatedTokens
  };
}

function countKeywordOccurrences(haystack: string, keyword: string): number {
  const trimmed = keyword.trim();
  if (!trimmed || !haystack) return 0;
  if (isPureAsciiWord(trimmed)) {
    const pattern = new RegExp(`(?<![a-zA-Z0-9_])${escapeRegExp(trimmed)}(?![a-zA-Z0-9_])`, "gi");
    return [...haystack.matchAll(pattern)].length;
  }
  const lowerHay = haystack.toLowerCase();
  const lowerKey = trimmed.toLowerCase();
  let count = 0;
  let idx = lowerHay.indexOf(lowerKey);
  while (idx !== -1 && count < 12) {
    count += 1;
    idx = lowerHay.indexOf(lowerKey, idx + lowerKey.length);
  }
  return count;
}

function computeCandidateRelevanceScore(
  item: TriggeredWikiItem,
  rawTriggerReason: WikiTriggerReason,
  baseBuffer: string,
  parsedLinksInBuffer: ReadonlySet<string>,
  boundaryChapterOrder: number
): number {
  let score = 0;
  if (rawTriggerReason === "PINNED") {
    score = 10000;
  } else if (rawTriggerReason === "KEYWORD_EXACT") {
    score = 1000;
  } else if (rawTriggerReason === "ALIAS_MATCH") {
    score = 700;
  } else if (rawTriggerReason === "DERIVED_TITLE_TOKEN") {
    score = 500;
  } else {
    // WIKILINK_RECURSIVE
    score = Math.max(50, 300 - item.hop * 100);
  }

  if (item.hop === 0 && rawTriggerReason !== "PINNED") {
    const matchedKey = item.matchedKeyword ?? item.entry.title;
    if (parsedLinksInBuffer.has(matchedKey.toLowerCase())) {
      score += 80;
    }
    const freq = countKeywordOccurrences(baseBuffer, matchedKey);
    score += Math.min(10, freq) * 20;
  }

  // Recency bonus: entries active near the boundary chapter rank slightly higher on ties
  const latestProg = item.visibleProgressions.at(-1);
  if (latestProg) {
    const gap = Math.max(0, boundaryChapterOrder - latestProg.chapterOrder);
    if (gap <= 5) score += 30;
    else if (gap <= 15) score += 15;
  }

  if (item.redacted && rawTriggerReason !== "PINNED") {
    score -= 10;
  }
  return score;
}

export function scanWikiTriggers(
  entries: readonly TemporalWikiEntry[],
  request: WikiTriggerPreviewRequest
): WikiTriggerPreviewResult {
  const includeDraftOverlay = request.includeDraftOverlay ?? true;
  const tokenBudget = request.tokenBudget ?? 2400;
  const maxRecursionHops = Math.max(0, Math.min(3, request.maxRecursionHops ?? 2));
  const pinnedSet = new Set(request.pinnedWikiIds ?? []);

  const eligibleEntries = entries.filter((entry) => includeDraftOverlay || entry.authorityTier === "CANON");
  const baseBuffer = [request.scanText ?? "", ...(request.extraScanTexts ?? [])].filter(Boolean).join("\n\n");
  const parsedLinksInBuffer = new Set(parseWikiLinks(baseBuffer).map((l) => l.target.toLowerCase()));

  const triggeredMap = new Map<string, TriggeredWikiItem>();
  const scoredCandidates: Array<{
    readonly item: TriggeredWikiItem;
    readonly score: number;
    readonly seq: number;
  }> = [];
  let seqCounter = 0;

  const pushCandidate = (item: TriggeredWikiItem, rawReason: WikiTriggerReason) => {
    triggeredMap.set(item.entry.id, item);
    scoredCandidates.push({
      item,
      score: computeCandidateRelevanceScore(
        item,
        rawReason,
        baseBuffer,
        parsedLinksInBuffer,
        request.boundaryChapterOrder
      ),
      seq: seqCounter++
    });
  };

  // Pass 0a: Explicitly pinned entries always get highest priority.
  for (const entry of eligibleEntries) {
    if (!pinnedSet.has(entry.id)) continue;
    const item = buildItem(entry, "PINNED", 0, request, entry.title);
    pushCandidate(item, "PINNED");
  }

  // Pass 0b: Direct keyword/alias/derived-token scan on main buffer (SillyTavern WorldInfo style).
  if (baseBuffer.trim().length > 0) {
    for (const entry of eligibleEntries) {
      if (triggeredMap.has(entry.id)) continue;
      if (parsedLinksInBuffer.has(entry.title.toLowerCase()) || matchesWikiKeyword(baseBuffer, entry.title)) {
        const item = buildItem(entry, "KEYWORD_EXACT", 0, request, entry.title);
        pushCandidate(item, "KEYWORD_EXACT");
        continue;
      }
      const matchedAlias = entry.aliases.find(
        (alias) => parsedLinksInBuffer.has(alias.toLowerCase()) || matchesWikiKeyword(baseBuffer, alias)
      );
      if (matchedAlias) {
        const item = buildItem(entry, "ALIAS_MATCH", 0, request, matchedAlias);
        pushCandidate(item, "ALIAS_MATCH");
        continue;
      }
      const derivedTerms = extractDerivedTriggerTerms(entry.title, entry.aliases);
      const matchedDerived = derivedTerms.find(
        (term) => parsedLinksInBuffer.has(term.toLowerCase()) || matchesWikiKeyword(baseBuffer, term)
      );
      if (matchedDerived) {
        const item = buildItem(entry, "DERIVED_TITLE_TOKEN", 0, request, matchedDerived);
        pushCandidate(item, "DERIVED_TITLE_TOKEN");
      }
    }
  }

  // Pass 1..maxRecursionHops: Bounded recursive discovery via [[WikiLink]] & body text
  let frontier = scoredCandidates.map((c) => c.item).filter((item) => !item.redacted);
  for (let hop = 1; hop <= maxRecursionHops && frontier.length > 0; hop += 1) {
    const hopText = frontier.map((item) => item.renderedMarkdown).join("\n\n");
    const hopLinkTargets = new Set(
      frontier.flatMap((item) => [
        ...item.entry.outboundLinks.map((t) => t.toLowerCase()),
        ...parseWikiLinks(item.renderedMarkdown).map((l) => l.target.toLowerCase())
      ])
    );

    const nextFrontier: TriggeredWikiItem[] = [];
    for (const entry of eligibleEntries) {
      if (triggeredMap.has(entry.id)) continue;
      const derivedTerms = extractDerivedTriggerTerms(entry.title, entry.aliases);
      const keyMatch = [entry.title, ...entry.aliases, ...derivedTerms].find(
        (token) => hopLinkTargets.has(token.toLowerCase()) || matchesWikiKeyword(hopText, token)
      );
      if (!keyMatch) continue;
      const item = buildItem(entry, "WIKILINK_RECURSIVE", hop, request, keyMatch);
      pushCandidate(item, "WIKILINK_RECURSIVE");
      if (!item.redacted) {
        nextFrontier.push(item);
      }
    }
    frontier = nextFrontier;
  }

  // Rank candidates by relevance (PINNED > direct title hit > alias hit > derived token > hop-1 link > hop-2 link)
  // instead of raw database insertion order, preserving deterministic tie-breaking via seq.
  scoredCandidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.seq - b.seq;
  });

  // Token budget enforcement: pinned items enter first (at least first pinned item even if dense),
  // followed by highest-relevance direct hits, then recursive links.
  const accepted: TriggeredWikiItem[] = [];
  const omittedIds: string[] = [];
  let usedTokens = 0;

  for (const { item } of scoredCandidates) {
    const isPinned = item.triggerReason === "PINNED" && item.hop === 0;
    if (usedTokens + item.estimatedTokens <= tokenBudget || (isPinned && accepted.length === 0)) {
      accepted.push(item);
      usedTokens += item.estimatedTokens;
    } else {
      omittedIds.push(item.entry.id);
    }
  }

  return {
    boundaryChapterOrder: request.boundaryChapterOrder,
    includeDraftOverlay,
    tokenBudget,
    usedTokens,
    triggered: accepted,
    omittedIds
  };
}
