import MarkdownIt from 'markdown-it'

const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: false,
})

export interface UnwrappedPiPayload {
  readonly displayMarkdown: string
  readonly rawJson?: string
  readonly extractedTitle?: string
}

/**
 * If Pi returns a JSON wrapper (e.g. {"projectId":..., "title":..., "content":"..."}),
 * unwrap its human-readable prose/markdown while preserving rawJson for optional inspection.
 */
export function unwrapPiJsonPayload(raw: string): UnwrappedPiPayload {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return { displayMarkdown: '' }

  let candidate = trimmed
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (fenced && fenced[1]) {
    candidate = fenced[1].trim()
  }

  if (candidate.startsWith('{') && candidate.endsWith('}')) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const body =
          (typeof parsed.content === 'string' && parsed.content) ||
          (typeof parsed.prose === 'string' && parsed.prose) ||
          (typeof parsed.markdown === 'string' && parsed.markdown) ||
          (typeof parsed.text === 'string' && parsed.text) ||
          ''
        if (body.trim().length > 0) {
          return {
            displayMarkdown: body.trim(),
            rawJson: trimmed,
            ...(typeof parsed.title === 'string' && parsed.title.trim()
              ? { extractedTitle: parsed.title.trim() }
              : {}),
          }
        }
      }
    } catch {
      // Not valid JSON; treat as normal Markdown
    }
  }

  return { displayMarkdown: trimmed }
}

export interface ExtractedBeatCardDraft {
  readonly coreGoal?: string
  readonly beats?: readonly string[]
  readonly povChoiceAndEmotion?: string
  readonly mustHonorRules?: readonly string[]
  readonly forbiddenSpoilers?: readonly string[]
  readonly targetLoopIds?: readonly string[]
}

const PREAMBLE_HINT_REGEX =
  /(?:^|\n)\s*(?:已按你的要求|润色完成|精修完成|修改完成|定稿完成|主要改动[:：]|改动要点[:：]|本版改动[:：]|以下(?:是|为)第?\s*\d*\s*章.*?(?:正文|草稿|修订)|修改说明[:：]|修订说明[:：]|本会话写作边界[:：]|边界声明[:：])/

const STRONG_EDITORIAL_START_REGEX =
  /^\s*(?:润色完成|精修完成|修改完成|定稿完成|(?:主要)?改动(?:说明|要点)?[:：]|修订说明[:：]|已按你的要求)/

const POSTSCRIPT_HINT_REGEX =
  /(?:^|\n)\s*(?:注[:：]|字数[:：]|修订说明[:：]|边界声明[:：]|修订对照[:：]|以上(?:为|是).*?(?:说明|修订)|需要你亲自裁决)/

const DIALOGUE_QUOTE_REGEX = /[“”「」『』]/

export interface ExtractedManuscriptWithMeta {
  readonly text: string
  readonly strippedPreamble?: string
  readonly strippedPostscript?: string
  readonly uncertainBoundary: boolean
}

const BEAT_CARD_FENCE_REGEX = /```(?:json)?\s*(\{[\s\S]*?"beatCardDraft"[\s\S]*?\})\s*```/i

export function extractBeatCardDraftFromPi(raw: string): ExtractedBeatCardDraft | null {
  const m = BEAT_CARD_FENCE_REGEX.exec(String(raw ?? ''))
  if (!m || !m[1]) return null
  try {
    const parsed = JSON.parse(m[1]) as { beatCardDraft?: unknown }
    const d = parsed?.beatCardDraft as Record<string, unknown> | undefined
    if (!d || typeof d !== 'object') return null
    return {
      ...(typeof d.coreGoal === 'string' && d.coreGoal.trim() ? { coreGoal: d.coreGoal.trim() } : {}),
      ...(Array.isArray(d.beats)
        ? { beats: d.beats.map((x) => String(x).trim()).filter(Boolean) }
        : {}),
      ...(typeof d.povChoiceAndEmotion === 'string' && d.povChoiceAndEmotion.trim()
        ? { povChoiceAndEmotion: d.povChoiceAndEmotion.trim() }
        : {}),
      ...(Array.isArray(d.mustHonorRules)
        ? { mustHonorRules: d.mustHonorRules.map((x) => String(x).trim()).filter(Boolean) }
        : {}),
      ...(Array.isArray(d.forbiddenSpoilers)
        ? { forbiddenSpoilers: d.forbiddenSpoilers.map((x) => String(x).trim()).filter(Boolean) }
        : {}),
      ...(Array.isArray(d.targetLoopIds)
        ? { targetLoopIds: d.targetLoopIds.map((x) => String(x).trim()).filter(Boolean) }
        : {}),
    }
  } catch {
    return null
  }
}

/**
 * Extracts clean novel prose from a Pi reply:
 * - Unwraps JSON payloads if present
 * - Strips Pi's editorial preamble before `---` ONLY when the preamble looks like AI meta notes
 * - Strips trailing meta notes after final `---`
 * - Strips raw Markdown heading/bold markers so the editor holds clean prose
 */
export function extractCleanManuscriptWithMeta(raw: string): ExtractedManuscriptWithMeta {
  const { displayMarkdown } = unwrapPiJsonPayload(raw)
  let s = displayMarkdown.replace(/\r\n/g, '\n').replace(BEAT_CARD_FENCE_REGEX, '').trim()
  let strippedPreamble: string | undefined
  let strippedPostscript: string | undefined
  let uncertainBoundary = false

  const sep = s.indexOf('\n---\n')
  if (sep > 0 && sep < 2500) {
    const head = s.slice(0, sep)
    const afterSep = s.slice(sep + 5)
    const hasHeadingAfter = /^\s*#{1,3}\s*第[一二三四五六七八九十百零\d]+章/m.test(afterSep)
    if (
      STRONG_EDITORIAL_START_REGEX.test(head) ||
      (PREAMBLE_HINT_REGEX.test(head) && (!DIALOGUE_QUOTE_REGEX.test(head) || hasHeadingAfter))
    ) {
      strippedPreamble = head.trim()
      s = afterSep.trim()
    } else if (PREAMBLE_HINT_REGEX.test(head) && DIALOGUE_QUOTE_REGEX.test(head)) {
      uncertainBoundary = true
    }
  } else {
    const chHeadingIdx = s.search(/^#{1,3}\s*第[一二三四五六七八九十百零\d]+章/m)
    if (
      chHeadingIdx > 0 &&
      chHeadingIdx < 2500 &&
      (STRONG_EDITORIAL_START_REGEX.test(s.slice(0, chHeadingIdx)) ||
        (PREAMBLE_HINT_REGEX.test(s.slice(0, chHeadingIdx)) && !DIALOGUE_QUOTE_REGEX.test(s.slice(0, chHeadingIdx))))
    ) {
      strippedPreamble = s.slice(0, chHeadingIdx).trim()
      s = s.slice(chHeadingIdx).trim()
    }
  }

  const endSep = s.lastIndexOf('\n---\n')
  if (endSep > s.length * 0.65) {
    const tail = s.slice(endSep + 5)
    if (POSTSCRIPT_HINT_REGEX.test(tail) && !DIALOGUE_QUOTE_REGEX.test(tail)) {
      strippedPostscript = tail.trim()
      s = s.slice(0, endSep).trim()
    }
  }

  const lines = s
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim()
      if (!t) return ''
      if (/^#{1,4}\s*第\s*\d+\s*章/.test(t)) return ''
      return t
        .replace(/^#{1,4}\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
    })
    .filter((line) => line.length > 0)

  return {
    text: lines.join('\n\n'),
    ...(strippedPreamble ? { strippedPreamble } : {}),
    ...(strippedPostscript ? { strippedPostscript } : {}),
    uncertainBoundary,
  }
}

export function extractCleanManuscript(raw: string): string {
  return extractCleanManuscriptWithMeta(raw).text
}

export interface ExtractedWikiMaterializeItem {
  readonly title: string
  readonly category: 'CHARACTER' | 'WORLD_RULE' | 'LOCATION_FACTION' | 'SECRET_FORESHADOW'
  readonly aliases: readonly string[]
  readonly tags: readonly string[]
  readonly summaryL0: string
  readonly body: string
  readonly hidden: boolean
  readonly revealChapter?: number
  readonly safeSummary?: string
}

const WIKI_MATERIALIZE_FENCE_REGEX = /```(?:json)?\s*(\{[\s\S]*?"wikiMaterializeDraft"[\s\S]*?\})\s*```/i

export function extractWikiMaterializeDraftFromPi(raw: string): ExtractedWikiMaterializeItem[] {
  const m = WIKI_MATERIALIZE_FENCE_REGEX.exec(String(raw ?? ''))
  if (!m || !m[1]) return []
  try {
    const parsed = JSON.parse(m[1]) as { wikiMaterializeDraft?: unknown }
    if (!Array.isArray(parsed?.wikiMaterializeDraft)) return []
    const validCats = new Set(['CHARACTER', 'WORLD_RULE', 'LOCATION_FACTION', 'SECRET_FORESHADOW'])
    const out: ExtractedWikiMaterializeItem[] = []
    for (const item of parsed.wikiMaterializeDraft) {
      if (!item || typeof item !== 'object') continue
      const r = item as Record<string, unknown>
      const title = typeof r.title === 'string' ? r.title.trim() : ''
      if (!title) continue
      const rawCat = typeof r.category === 'string' ? r.category.trim().toUpperCase() : 'WORLD_RULE'
      const category = (validCats.has(rawCat) ? rawCat : 'WORLD_RULE') as ExtractedWikiMaterializeItem['category']
      const aliases = Array.isArray(r.aliases) ? r.aliases.map((x) => String(x).trim()).filter(Boolean) : []
      const tags = Array.isArray(r.tags) ? r.tags.map((x) => String(x).trim()).filter(Boolean) : []
      const summaryL0 = typeof r.summaryL0 === 'string' ? r.summaryL0.trim() : ''
      const body = typeof r.body === 'string' ? r.body.trim() : summaryL0
      const hidden = Boolean(r.hidden) || category === 'SECRET_FORESHADOW'
      const revealChapter = typeof r.revealChapter === 'number' && Number.isFinite(r.revealChapter) ? r.revealChapter : undefined
      const safeSummary = typeof r.safeSummary === 'string' && r.safeSummary.trim() ? r.safeSummary.trim() : undefined
      out.push({
        title,
        category,
        aliases,
        tags,
        summaryL0: summaryL0 || body.slice(0, 80),
        body: body || summaryL0,
        hidden,
        ...(revealChapter !== undefined ? { revealChapter } : {}),
        ...(safeSummary ? { safeSummary } : {}),
      })
    }
    return out
  } catch {
    return []
  }
}

export function isPiErrorOrRawToolBubble(raw: string): boolean {
  const t = String(raw ?? '').trim()
  if (!t) return true
  if (t === '[]' || t === '{}' || t === 'null') return true
  return /^(?:⚠️\s*任务执行失败|\[INTERNAL_ERROR\]|LLM request failed with HTTP\s+\d+|WRITER_LEASE_CONFLICT)/i.test(t)
}

export function renderPiMarkdown(raw: string): { html: string; rawJson?: string } {
  const { displayMarkdown, rawJson } = unwrapPiJsonPayload(raw)
  const cleaned = displayMarkdown
    .replace(BEAT_CARD_FENCE_REGEX, '')
    .replace(WIKI_MATERIALIZE_FENCE_REGEX, '')
    .trim()
  // CommonMark flanking rules fail when ** wraps CJK punctuation like **“...”** or **《...》**.
  // Render Markdown first, then cleanly promote any remaining literal **...** pairs to <strong>.
  let html = md.render(cleaned)
  html = html.replace(/\*\*([^*\n<>][^*\n]*?)\*\*/g, '<strong>$1</strong>')
  return {
    html,
    ...(rawJson ? { rawJson } : {}),
  }
}
