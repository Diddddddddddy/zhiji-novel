import {
  NarrativeAuthorityError,
  type ChapterCatalogEntry,
  type LogicalRole,
  type NarrativeTaskBinding
} from "@narrative-os/contracts";

export interface DiscussionBoundaryInput {
  readonly chapterId?: string | undefined;
  readonly chapterOrder?: number | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
}

export interface NormalizeNarrativeReadPolicyInput {
  readonly catalog: readonly ChapterCatalogEntry[];
  readonly role?: LogicalRole | undefined;
  readonly taskBinding?: NarrativeTaskBinding | null | undefined;
  readonly discussionBoundary?: DiscussionBoundaryInput | null | undefined;
  readonly requestedBoundaryChapterId?: string | undefined;
  readonly requestedBoundaryChapterOrder?: number | undefined;
  readonly requestedIncludeDraftOverlay?: boolean | undefined;
  readonly requestedRevealSpoilers?: boolean | undefined;
}

export interface NormalizedNarrativeReadPolicy {
  readonly role: LogicalRole;
  readonly allowSpoilers: boolean;
  readonly revealSpoilers: boolean;
  readonly sessionMaxOrder: number;
  readonly effectiveBoundary: number;
  readonly effectiveChapterId?: string | undefined;
  readonly sessionAllowDraft: boolean;
  readonly includeDraftOverlay: boolean;
  readonly sortedCatalog: readonly ChapterCatalogEntry[];
}

export function normalizeNarrativeReadPolicy(
  input: NormalizeNarrativeReadPolicyInput
): NormalizedNarrativeReadPolicy {
  const sortedCatalog = [...input.catalog].sort((a, b) => a.narrativeOrder - b.narrativeOrder);
  const task = input.taskBinding ?? null;
  const role: LogicalRole = task?.role ?? input.role ?? "WRITER";

  const allowSpoilers =
    task?.visibility?.allowAuthorOnlySecrets !== undefined
      ? Boolean(task.visibility.allowAuthorOnlySecrets)
      : role === "ARCHITECT" || role === "RESEARCHER";

  const resolveOrderById = (cid?: string | null): number | undefined => {
    if (!cid) return undefined;
    return sortedCatalog.find((c) => c.chapterId === cid)?.narrativeOrder;
  };

  const taskChapterId = task?.visibility?.narrativeBoundary?.chapterId ?? task?.input?.chapterId;
  const taskMaxOrder = task ? resolveOrderById(taskChapterId) : undefined;
  if (task && taskChapterId && taskMaxOrder === undefined) {
    throw new NarrativeAuthorityError(
      "INVALID_NARRATIVE_BOUNDARY",
      `[INVALID_NARRATIVE_BOUNDARY] Task narrative boundary chapter '${taskChapterId}' does not exist in catalog.`
    );
  }

  const disc = input.discussionBoundary ?? null;
  const discIdOrder = disc?.chapterId ? resolveOrderById(disc.chapterId) : undefined;
  if (disc?.chapterId && discIdOrder === undefined) {
    throw new NarrativeAuthorityError(
      "INVALID_NARRATIVE_BOUNDARY",
      `[INVALID_NARRATIVE_BOUNDARY] Discussion boundary chapter '${disc.chapterId}' does not exist in catalog.`
    );
  }
  if (
    discIdOrder !== undefined &&
    disc?.chapterOrder !== undefined &&
    discIdOrder !== disc.chapterOrder
  ) {
    throw new NarrativeAuthorityError(
      "BOUNDARY_SELECTOR_CONFLICT",
      `[BOUNDARY_SELECTOR_CONFLICT] Discussion boundary chapterId '${disc.chapterId}' (#${discIdOrder}) conflicts with chapterOrder #${disc.chapterOrder}.`
    );
  }
  const discMaxOrder = discIdOrder ?? disc?.chapterOrder;

  const defaultCap =
    sortedCatalog.length === 0
      ? 0
      : allowSpoilers
        ? (sortedCatalog[sortedCatalog.length - 1]?.narrativeOrder ?? 0)
        : (sortedCatalog[0]?.narrativeOrder ?? 1);
  const sessionMaxOrder = taskMaxOrder ?? discMaxOrder ?? defaultCap;

  const reqIdOrder = input.requestedBoundaryChapterId
    ? resolveOrderById(input.requestedBoundaryChapterId)
    : undefined;
  if (input.requestedBoundaryChapterId && reqIdOrder === undefined) {
    throw new NarrativeAuthorityError(
      "INVALID_NARRATIVE_BOUNDARY",
      `[INVALID_NARRATIVE_BOUNDARY] Requested boundary chapter '${input.requestedBoundaryChapterId}' does not exist in catalog.`
    );
  }
  if (
    reqIdOrder !== undefined &&
    input.requestedBoundaryChapterOrder !== undefined &&
    reqIdOrder !== input.requestedBoundaryChapterOrder
  ) {
    throw new NarrativeAuthorityError(
      "BOUNDARY_SELECTOR_CONFLICT",
      `[BOUNDARY_SELECTOR_CONFLICT] Requested boundaryChapterId '${input.requestedBoundaryChapterId}' (#${reqIdOrder}) conflicts with boundaryChapterOrder #${input.requestedBoundaryChapterOrder}.`
    );
  }

  const requestedOrder = reqIdOrder ?? input.requestedBoundaryChapterOrder;
  const effectiveBoundary =
    sortedCatalog.length === 0 && requestedOrder === undefined
      ? 0
      : requestedOrder !== undefined && Number.isFinite(requestedOrder)
        ? Math.max(sortedCatalog.length === 0 ? 0 : 1, Math.min(sessionMaxOrder, requestedOrder))
        : sessionMaxOrder;

  const effectiveChapterId = sortedCatalog.find((c) => c.narrativeOrder === effectiveBoundary)?.chapterId;

  const sessionAllowDraft = disc?.includeDraftOverlay !== false;
  const includeDraftOverlay =
    sessionAllowDraft && input.requestedIncludeDraftOverlay !== false;
  const revealSpoilers =
    allowSpoilers && input.requestedRevealSpoilers !== false;

  return {
    role,
    allowSpoilers,
    revealSpoilers,
    sessionMaxOrder,
    effectiveBoundary,
    ...(effectiveChapterId ? { effectiveChapterId } : {}),
    sessionAllowDraft,
    includeDraftOverlay,
    sortedCatalog
  };
}
