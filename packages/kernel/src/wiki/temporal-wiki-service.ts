import type {
  DesignArtifact,
  ListTemporalWikiQuery,
  ListWikiThreadPagesQuery,
  NarrativeStore,
  ProjectBranch,
  TemporalWikiEntry,
  UpsertTemporalWikiEntryInput,
  UpsertWikiProgressionInput,
  UpsertWikiThreadPageInput,
  WikiLintResult,
  WikiProgressionEntry,
  WikiRelationGraphQuery,
  WikiRelationGraphResult,
  WikiThreadPage,
  WikiTriggerPreviewRequest,
  WikiTriggerPreviewResult
} from "@narrative-os/contracts";
import { mapDesignDomainToWikiCategory, NarrativeAuthorityError } from "@narrative-os/contracts";
import { embedAuthorOnlyMarkdown, lintWikiEntry, scanWikiTriggers } from "./lorebook-trigger-scanner.js";
import { buildWikiRelationGraph } from "./wiki-graph-builder.js";

function extractAliasesFromArtifact(artifact: DesignArtifact): string[] {
  const payload = artifact.structuredPayload ?? {};
  const rawAliases = payload.aliases ?? payload.alias ?? payload.nicknames;
  if (Array.isArray(rawAliases)) {
    return rawAliases.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof rawAliases === "string") {
    return rawAliases
      .split(/[,，、;；]/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function parseChapterDigits(chapterId?: string): number | undefined {
  if (!chapterId) return undefined;
  const digits = chapterId.replace(/\D/g, "");
  if (!digits) return undefined;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatDesignArtifactMarkdown(artifact: DesignArtifact): string {
  const lines: string[] = [];
  if (artifact.naturalLanguageDesc.trim()) {
    lines.push(artifact.naturalLanguageDesc.trim());
  }

  const entries = Object.entries(artifact.structuredPayload ?? {}).filter(([key, value]) => {
    if (key === "aliases" || key === "alias" || key === "nicknames") return false;
    return value !== undefined && value !== null && String(value).trim() !== "";
  });
  if (entries.length > 0) {
    lines.push("");
    lines.push("### 关键设定细节");
    for (const [key, value] of entries) {
      const rendered = typeof value === "string" ? value : JSON.stringify(value);
      lines.push(`- **${key}**：${rendered}`);
    }
  }

  if (artifact.constraints.length > 0) {
    lines.push("");
    lines.push("### 硬性约束");
    for (const constraint of artifact.constraints) {
      lines.push(`- [${constraint.type}] ${constraint.description}`);
    }
  }

  return lines.join("\n").trim() || artifact.name;
}

export interface TemporalWikiEntryLite {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly category: TemporalWikiEntry["category"];
  readonly title: string;
  readonly aliases: readonly string[];
  readonly summaryL0: string;
  readonly visibility: TemporalWikiEntry["visibility"];
  readonly revealChapterOrder?: number | undefined;
  readonly safeSummaryPrompt?: string | undefined;
  readonly authorityTier: TemporalWikiEntry["authorityTier"];
  readonly linkedDesignArtifactId?: string | undefined;
  readonly entityId?: string | undefined;
  readonly outboundLinks: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

type FastTemporalWikiStore = NarrativeStore & {
  hasAnyTemporalWikiEntries?(scope: ProjectBranch): boolean;
  listTemporalWikiEntriesLite?(query: ListTemporalWikiQuery): readonly TemporalWikiEntryLite[];
};

export class TemporalWikiService {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  lintEntry(input: UpsertTemporalWikiEntryInput): WikiLintResult {
    const existing = this.#store.listTemporalWikiEntries
      ? this.#store.listTemporalWikiEntries({
          projectId: input.projectId,
          branchId: input.branchId,
          includeDraftOverlay: true
        })
      : [];
    const preparedMarkdown = embedAuthorOnlyMarkdown(input.contentMarkdown, input.authorOnlyTruth);
    return lintWikiEntry({ ...input, contentMarkdown: preparedMarkdown }, existing);
  }

  upsertEntry(input: UpsertTemporalWikiEntryInput): TemporalWikiEntry {
    if (!this.#store.upsertTemporalWikiEntry) {
      throw new Error("TEMPORAL_WIKI_STORE_UNAVAILABLE");
    }
    const preparedMarkdown = embedAuthorOnlyMarkdown(input.contentMarkdown, input.authorOnlyTruth);
    const strictLint = input.strictLint !== false;
    if (strictLint) {
      const lint = this.lintEntry({ ...input, contentMarkdown: preparedMarkdown });
      if (!lint.ok) {
        const details = lint.issues
          .filter((issue) => issue.severity === "ERROR")
          .map((issue) => `[${issue.code}] ${issue.message}`)
          .join("；");
        throw new NarrativeAuthorityError(
          "WIKI_LINT_BLOCKED",
          `[WIKI_LINT_BLOCKED] 词条「${input.title}」未通过源头洁净门禁：${details}`
        );
      }
    }
    return this.#store.upsertTemporalWikiEntry({
      ...input,
      contentMarkdown: preparedMarkdown
    });
  }

  getEntry(entryId: string): TemporalWikiEntry | null {
    return this.#store.getTemporalWikiEntry?.(entryId) ?? null;
  }

  listEntries(query: ListTemporalWikiQuery): readonly TemporalWikiEntry[] {
    if (!this.#store.listTemporalWikiEntries) return [];
    const scope: ProjectBranch = { projectId: query.projectId, branchId: query.branchId };
    const fastStore = this.#store as FastTemporalWikiStore;

    if (typeof fastStore.hasAnyTemporalWikiEntries === "function") {
      if (!fastStore.hasAnyTemporalWikiEntries(scope)) {
        this.ensureProjectedFromDesignRevision(scope);
      }
      return this.#store.listTemporalWikiEntries(query);
    }

    const entries = this.#store.listTemporalWikiEntries(query);
    if (entries.length > 0) return entries;

    const isFiltered = Boolean(
      query.category ||
      query.authorityTier ||
      query.searchText?.trim() ||
      query.includeDraftOverlay === false
    );
    if (isFiltered) {
      const anyExisting = this.#store.listTemporalWikiEntries({
        ...scope,
        includeDraftOverlay: true
      });
      if (anyExisting.length > 0) return entries;
    }

    const projected = this.ensureProjectedFromDesignRevision(scope);
    if (projected.length === 0) return entries;
    return this.#store.listTemporalWikiEntries(query);
  }

  listEntriesLite(query: ListTemporalWikiQuery): readonly TemporalWikiEntryLite[] {
    const scope: ProjectBranch = { projectId: query.projectId, branchId: query.branchId };
    const fastStore = this.#store as FastTemporalWikiStore;
    if (typeof fastStore.listTemporalWikiEntriesLite === "function") {
      if (typeof fastStore.hasAnyTemporalWikiEntries === "function") {
        if (!fastStore.hasAnyTemporalWikiEntries(scope)) {
          this.ensureProjectedFromDesignRevision(scope);
        }
        return fastStore.listTemporalWikiEntriesLite(query);
      }
      const lite = fastStore.listTemporalWikiEntriesLite(query);
      if (lite.length > 0) return lite;
      const projected = this.ensureProjectedFromDesignRevision(scope);
      if (projected.length === 0) return lite;
      return fastStore.listTemporalWikiEntriesLite(query);
    }
    return this.listEntries(query);
  }

  deleteEntry(entryId: string): void {
    this.#store.deleteTemporalWikiEntry?.(entryId);
  }

  appendProgression(
    entryId: string,
    scope: ProjectBranch,
    input: UpsertWikiProgressionInput
  ): WikiProgressionEntry {
    if (!this.#store.appendWikiProgression) {
      throw new Error("TEMPORAL_WIKI_STORE_UNAVAILABLE");
    }
    return this.#store.appendWikiProgression(entryId, scope, input);
  }

  promoteProgressionsToCanon(scope: ProjectBranch, chapterId: string): number {
    return this.#store.promoteWikiProgressionsToCanon?.(scope, chapterId) ?? 0;
  }

  /**
   * Losslessly project existing Accepted DesignRevision artifacts into Temporal Wiki entries
   * when a workspace branch has no Wiki entries yet.
   */
  ensureProjectedFromDesignRevision(scope: ProjectBranch): readonly TemporalWikiEntry[] {
    if (!this.#store.listTemporalWikiEntries || !this.#store.upsertTemporalWikiEntry) {
      return [];
    }
    const fastStore = this.#store as FastTemporalWikiStore;
    if (typeof fastStore.hasAnyTemporalWikiEntries === "function") {
      if (fastStore.hasAnyTemporalWikiEntries(scope)) {
        return this.#store.listTemporalWikiEntries({
          projectId: scope.projectId,
          branchId: scope.branchId,
          includeDraftOverlay: true
        });
      }
    } else {
      const existing = this.#store.listTemporalWikiEntries({
        projectId: scope.projectId,
        branchId: scope.branchId,
        includeDraftOverlay: true
      });
      if (existing.length > 0) return existing;
    }

    const acceptedDesign = this.#store.getCurrentAcceptedDesignRevision(scope);
    if (!acceptedDesign || acceptedDesign.artifacts.length === 0) {
      return [];
    }

    const catalog = this.#store.listChapterCatalog(scope);
    const created: TemporalWikiEntry[] = [];
    for (const artifact of acceptedDesign.artifacts) {
      const revealChapterId = artifact.secretMetadata?.revealedAtChapterId;
      const catalogMatch = revealChapterId
        ? catalog.find((item) => item.chapterId === revealChapterId)
        : undefined;
      const revealChapterOrder = catalogMatch?.narrativeOrder ?? parseChapterDigits(revealChapterId);
      const isSecret = artifact.secretMetadata?.visibilityLevel === "AUTHOR_ONLY";

      const entry = this.#store.upsertTemporalWikiEntry({
        projectId: scope.projectId,
        branchId: scope.branchId,
        category: mapDesignDomainToWikiCategory(artifact.domain),
        title: artifact.name,
        aliases: extractAliasesFromArtifact(artifact),
        contentMarkdown: formatDesignArtifactMarkdown(artifact),
        visibility: isSecret ? "SPOILER_HIDDEN" : "PUBLIC",
        ...(revealChapterOrder !== undefined ? { revealChapterOrder } : {}),
        ...(artifact.secretMetadata?.safeBehaviorPrompt
          ? { safeSummaryPrompt: artifact.secretMetadata.safeBehaviorPrompt }
          : {}),
        authorityTier: "CANON",
        linkedDesignArtifactId: artifact.id,
        ...(artifact.entityId ? { entityId: artifact.entityId } : {})
      });
      created.push(entry);
    }

    return created;
  }

  previewTriggers(request: WikiTriggerPreviewRequest): WikiTriggerPreviewResult {
    const entries = this.listEntries({
      projectId: request.projectId,
      branchId: request.branchId,
      includeDraftOverlay: request.includeDraftOverlay ?? true
    });
    return scanWikiTriggers(entries, request);
  }

  // --- Wave 7: Novel DeepWiki Thread Pages & Relation Graph ---

  upsertThreadPage(input: UpsertWikiThreadPageInput): WikiThreadPage {
    if (!this.#store.upsertWikiThreadPage) {
      throw new Error("WIKI_THREAD_STORE_UNAVAILABLE");
    }
    return this.#store.upsertWikiThreadPage(input);
  }

  getThreadPage(threadId: string): WikiThreadPage | null {
    return this.#store.getWikiThreadPage?.(threadId) ?? null;
  }

  listThreadPages(query: ListWikiThreadPagesQuery): readonly WikiThreadPage[] {
    return this.#store.listWikiThreadPages?.(query) ?? [];
  }

  deleteThreadPage(threadId: string): void {
    this.#store.deleteWikiThreadPage?.(threadId);
  }

  buildRelationGraph(
    query: WikiRelationGraphQuery,
    liveState?: import("@narrative-os/contracts").LiveNarrativeStateSnapshot
  ): WikiRelationGraphResult {
    const scope: ProjectBranch = { projectId: query.projectId, branchId: query.branchId };
    const entries = this.listEntries({
      ...scope,
      includeDraftOverlay: query.includeDraftOverlay ?? true,
      ...(query.chapterOrderMax !== undefined ? { boundaryChapterOrder: query.chapterOrderMax } : {}),
      ...(query.revealSpoilers !== undefined ? { revealSpoilers: query.revealSpoilers } : {})
    });
    const digests =
      this.#store.listChapterDigests?.(scope, {
        includeDraftOverlay: query.includeDraftOverlay ?? true
      }) ?? [];
    const threads = this.listThreadPages(scope);
    return buildWikiRelationGraph(entries, digests, threads, query, liveState);
  }
}
