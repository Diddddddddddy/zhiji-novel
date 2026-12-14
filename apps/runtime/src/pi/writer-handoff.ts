import type {
  ChapterBeatCard,
  ChapterHandoffPreviewResult,
  ProjectBranch,
  StoryLedgerChapterSummary,
  StoryProgressLedger,
  WikiAuthorityTier
} from "@narrative-os/contracts";
import type { NarrativeKernel } from "@narrative-os/kernel";

export interface WriterHandoffProjection {
  readonly ledger: StoryProgressLedger;
  readonly predecessorSummary: StoryLedgerChapterSummary | null;
  readonly previousChapterTail: {
    readonly chapterOrder: number;
    readonly chapterTitle: string;
    readonly tailText: string;
    readonly authorityTier: WikiAuthorityTier;
  } | null;
  readonly beatCard: ChapterBeatCard | null;
}

export function buildWriterHandoffProjection(
  kernel: NarrativeKernel,
  scope: ProjectBranch,
  options: {
    readonly targetChapterId?: string | undefined;
    readonly targetChapterOrder?: number | undefined;
    readonly includeDraftOverlay: boolean;
    readonly revealSpoilers: boolean;
  }
): WriterHandoffProjection {
  const ledger = kernel.storyLedger.buildLedger(scope, {
    ...(options.targetChapterId ? { boundaryChapterId: options.targetChapterId } : {}),
    ...(options.targetChapterOrder !== undefined ? { boundaryChapterOrder: options.targetChapterOrder } : {}),
    includeDraftOverlay: options.includeDraftOverlay,
    revealSpoilers: options.revealSpoilers
  });

  // Find immediate predecessor in catalog order (supports non-contiguous chapters like Ch1 -> Ch3)
  let predecessorSummary: StoryLedgerChapterSummary | null = null;
  for (const ch of ledger.allChapters) {
    if (ch.chapterOrder < ledger.boundaryChapterOrder) {
      if (!predecessorSummary || ch.chapterOrder > predecessorSummary.chapterOrder) {
        predecessorSummary = ch;
      }
    }
  }

  let previousChapterTail: WriterHandoffProjection["previousChapterTail"] = null;
  if (predecessorSummary) {
    const prevDraft = options.includeDraftOverlay
      ? kernel.getWorkingDraft({ ...scope, chapterId: predecessorSummary.chapterId })
      : null;
    const prevSource = kernel.getCurrentAcceptedSourceRevision({
      ...scope,
      chapterId: predecessorSummary.chapterId
    });
    const draftContent = prevDraft?.content?.trim() ?? "";
    const acceptedContent = prevSource?.content?.trim() ?? "";
    const useDraft = Boolean(options.includeDraftOverlay && draftContent.length > 0);
    const prevRaw = useDraft ? draftContent : acceptedContent;
    if (prevRaw.length > 0) {
      let tailText = prevRaw;
      const maxTailChars = 1400;
      if (prevRaw.length > maxTailChars) {
        const sliced = prevRaw.slice(-maxTailChars);
        const firstNewline = sliced.indexOf("\n");
        tailText = firstNewline > 0 && firstNewline < 300 ? sliced.slice(firstNewline + 1).trim() : sliced.trim();
      }
      previousChapterTail = {
        chapterOrder: predecessorSummary.chapterOrder,
        chapterTitle: predecessorSummary.title,
        tailText,
        authorityTier: useDraft ? "DRAFT" : "CANON"
      };
    }
  }

  const beatCard = options.targetChapterId
    ? kernel.getChapterBeatCard(scope, options.targetChapterId)
    : null;

  return {
    ledger,
    predecessorSummary,
    previousChapterTail,
    beatCard
  };
}

export function buildChapterHandoffPreview(
  kernel: NarrativeKernel,
  scope: ProjectBranch,
  fromChapterId: string,
  includeDraftOverlay: boolean
): ChapterHandoffPreviewResult {
  const catalog = [...kernel.listChapterCatalog(scope)].sort((a, b) => a.narrativeOrder - b.narrativeOrder);
  const fromChapter = catalog.find((c) => c.chapterId === fromChapterId);
  if (!fromChapter) {
    throw new Error(`[INVALID_NARRATIVE_BOUNDARY] Unknown chapterId '${fromChapterId}' for handoff preview.`);
  }
  const nextChapter = catalog.find((c) => c.narrativeOrder > fromChapter.narrativeOrder);
  if (!nextChapter) {
    return {
      fromChapterId,
      fromChapterOrder: fromChapter.narrativeOrder,
      hasNextChapter: false,
      includeDraftOverlay,
      authorityMode: includeDraftOverlay ? "DRAFT_OVERLAY" : "CANON_ONLY",
      previousChapterDigest: null,
      previousChapterTail: null,
      carriedOpenLoops: [],
      nextBeatCard: null
    };
  }

  const projection = buildWriterHandoffProjection(kernel, scope, {
    targetChapterId: nextChapter.chapterId,
    targetChapterOrder: nextChapter.narrativeOrder,
    includeDraftOverlay,
    revealSpoilers: false
  });

  return {
    fromChapterId,
    fromChapterOrder: fromChapter.narrativeOrder,
    hasNextChapter: true,
    targetChapterId: nextChapter.chapterId,
    targetChapterOrder: nextChapter.narrativeOrder,
    targetChapterTitle: nextChapter.title,
    ...(projection.predecessorSummary
      ? {
          predecessorChapterId: projection.predecessorSummary.chapterId,
          predecessorChapterOrder: projection.predecessorSummary.chapterOrder
        }
      : {}),
    includeDraftOverlay,
    authorityMode: includeDraftOverlay ? "DRAFT_OVERLAY" : "CANON_ONLY",
    previousChapterDigest: projection.predecessorSummary,
    previousChapterTail: projection.previousChapterTail,
    carriedOpenLoops: projection.ledger.activeOpenLoopItems ?? [],
    ...(projection.ledger.liveState ? { liveState: projection.ledger.liveState } : {}),
    nextBeatCard: projection.beatCard
  };
}
