import {
  type ContextItem,
  type ContextPackage,
  type ContextRequest,
  type HardNarrativeState,
  type NarrativeStore,
  type ProjectBranch,
  type NarrativeBoundary,
  applyCanonEventToState,
  createInitialHardState,
  normalizeNarrativeBoundary
} from "@narrative-os/contracts";
import { NarrativeSpineBuilder } from "./narrative-spine-builder.js";
import { NarrativeStateViewService } from "./narrative-state-view.js";
import { ProfileRules } from "./profile-rules.js";
import { BudgetAllocator } from "./budget-allocator.js";
import { BoundedQueryHelper } from "../common/bounded-query.js";

export class ContextCompiler {
  readonly #store: NarrativeStore;
  readonly #spineBuilder: NarrativeSpineBuilder;
  readonly #profileRules: ProfileRules;
  readonly #budgetAllocator: BudgetAllocator;
  readonly #stateView: NarrativeStateViewService;

  constructor(store: NarrativeStore) {
    this.#store = store;
    this.#spineBuilder = new NarrativeSpineBuilder();
    this.#profileRules = new ProfileRules(store);
    this.#budgetAllocator = new BudgetAllocator();
    this.#stateView = new NarrativeStateViewService(store);
  }

  compile(request: ContextRequest): ContextPackage {
    const scope: ProjectBranch = { projectId: request.projectId, branchId: request.branchId };

    // 0. Validate Revision Scope
    BoundedQueryHelper.validateRevisionScope(this.#store, scope, {
      canonRevisionId: request.canonRevisionId,
      designRevisionId: request.designRevisionId,
      planRevisionId: request.planRevisionId
    });

    const effectiveCanonRevId = request.canonRevisionId ?? this.#store.getActiveNarrativeRevision(scope)?.activeRevisionId ?? "none";
    const effectiveDesignRevId = request.designRevisionId ?? this.#store.getCurrentAcceptedDesignRevision(scope)?.id ?? "none";
    const effectivePlanRevId = request.planRevisionId ?? this.#store.getCurrentAcceptedPlanRevision(scope)?.id ?? "none";
    const knowledgeVersion = this.#store.getKnowledgeVersion(scope);
    const tier = request.budget?.detailTier ?? "FULL";
    const boundary: NarrativeBoundary = normalizeNarrativeBoundary(
      request.boundary ?? request.boundaryChapterId,
      "PLAN_HEAD"
    );
    const boundaryKey = JSON.stringify(boundary);
    const boundaryChapterId = boundary.chapterId ?? (boundary.kind === "START_OF_STORY" ? "START_OF_STORY" : (boundary.kind ?? "PLAN_HEAD"));
    const baseKey = `${request.projectId}:${request.branchId}:${effectiveCanonRevId}:${effectiveDesignRevId}:${effectivePlanRevId}:${boundaryKey}:${request.profile}:${request.povCharacterEntityId ?? "none"}:${tier}`;
    const budgetKey = request.budget ? `:${request.budget.maxTokens ?? "all"}:${request.budget.maxCharacters ?? "all"}` : "";
    const taskKey = request.taskDescription ? `:${request.taskDescription}` : "";
    const wsKey = request.includeWorkspace ? ":ws" : "";
    const kvKey = knowledgeVersion > 1 ? `:kv${knowledgeVersion}` : "";
    // Bump this selection version when authority/visibility selection changes.
    // Old cached packages can otherwise preserve a formerly leaked item after
    // the filtering rule itself has been corrected.
    const cacheKey = `ctx-v8:${baseKey}${budgetKey}${taskKey}${wsKey}${kvKey}`;

    const cached = this.#store.getContextPackage(cacheKey);
    if (cached) {
      return cached;
    }

    // 1. Fetch Plan & Chapter Contract
    const plan = request.planRevisionId !== undefined
      ? (request.planRevisionId === "none" ? null : this.#store.getPlanRevision(request.planRevisionId))
      : this.#store.getCurrentAcceptedPlanRevision(scope);
    // Boundary chapter IDs are runtime UUIDs, while Plan contracts historically
    // use stable `ch-01`-style IDs. Resolve the narrative order first; otherwise
    // chapter contracts silently disappear from every Writer context.
    const chapterCatalog = boundary.chapterId ? this.#store.listChapterCatalog(scope) : [];
    const boundaryChapter = boundary.chapterId
      ? chapterCatalog.find((chapter) => chapter.chapterId === boundary.chapterId)
      : undefined;
    const chapterContract = (boundary.chapterId && plan?.chapterContracts)
      ? plan.chapterContracts.find(
          (c) => c.id === boundary.chapterId ||
            `chapter-${c.chapterNumber}` === boundary.chapterId ||
            c.chapterNumber === boundaryChapter?.narrativeOrder
        )
      : undefined;

    // 2. Fetch Canon once, bounded to the requested revision ancestry and
    // narrative boundary. Do not use an end-of-revision snapshot here: it
    // can contain future chapter state.
    const canonEvents = (effectiveCanonRevId && effectiveCanonRevId !== "none")
      ? this.#store.listEffectiveCanonEvents(scope, effectiveCanonRevId, boundary)
      : [];
    const hardState: HardNarrativeState | null = effectiveCanonRevId !== "none"
      ? canonEvents.reduce((state, event) => applyCanonEventToState(state, event), createInitialHardState())
      : null;

    // 3. Collect Candidate Items
    const candidates: ContextItem[] = [];

    for (const ev of canonEvents) {
      const p = ev.payload as Record<string, unknown>;
      const phrase = p.rawPhrase
        ? `: ${String(p.rawPhrase)}`
        : p.propositionId
          ? `: ${String(p.propositionId)}`
          : ` (${ev.id})`;
      candidates.push({
        id: `ctx-canon-${ev.id}`,
        sourceNamespace: "CANON",
        tier: "FULL",
        summary: `Canon event: ${ev.eventType}${phrase}`,
        detail: JSON.stringify(ev.payload),
        ...(ev.evidenceAnchorIds[0] ? { evidenceAnchorId: ev.evidenceAnchorIds[0] } : {}),
        provenance: {
          eventId: ev.id,
          revisionId: ev.narrativeRevisionId,
          chapterId: ev.narrativeBoundary.chapterId,
          orderKey: ev.narrativeBoundary.orderKey,
          ...(p.propositionId ? { propositionId: p.propositionId } : {}),
          ...(ev.eventType.startsWith("Claim:") || ev.eventType === "CharacterKnowledgeChanged" ? { requiresPovKnowledge: true } : {})
        }
      });
    }

    // From Design:
    const design = request.designRevisionId !== undefined
      ? (request.designRevisionId === "none" ? null : this.#store.getDesignRevision(request.designRevisionId))
      : this.#store.getCurrentAcceptedDesignRevision(scope);
    if (design) {
      for (const art of design.artifacts) {
        const isSecret = art.domain === "SECRET" || !!art.secretMetadata;
        candidates.push({
          id: `ctx-design-${art.id}`,
          sourceNamespace: "DESIGN",
          tier: "FULL",
          summary: `[DESIGN] ${art.name}: ${art.naturalLanguageDesc}`,
          detail: JSON.stringify(art.structuredPayload),
          ...(isSecret ? { isSecretConstraint: true } : {}),
          provenance: {
            artifactId: art.id,
            domain: art.domain,
            visibilityLevel: art.secretMetadata?.visibilityLevel ?? "PUBLIC_REVEALED",
            allowedRoles: art.secretMetadata?.allowedRoles ?? []
          }
        });
        for (const constraint of art.constraints) {
          candidates.push({
            id: `ctx-design-constraint-${art.id}-${constraint.id}`,
            sourceNamespace: "DESIGN",
            tier: "FULL",
            summary: `[DESIGN CONSTRAINT] ${constraint.type}: ${constraint.description}`,
            ...(isSecret ? { isSecretConstraint: true } : {}),
            provenance: {
              artifactId: art.id,
              constraintId: constraint.id,
              domain: art.domain,
              visibilityLevel: art.secretMetadata?.visibilityLevel ?? "PUBLIC_REVEALED",
              allowedRoles: art.secretMetadata?.allowedRoles ?? []
            }
          });
        }
      }
    }

    // From Plan: the current ChapterContract is the planning handoff to Writer.
    // Without this item Writer only sees PlotNode intent and has to invent the
    // scene beats it was supposed to execute.
    if (chapterContract) {
      candidates.push({
        id: `ctx-plan-chapter-${chapterContract.id}`,
        sourceNamespace: "PLAN",
        tier: "FULL",
        summary: `[CHAPTER CONTRACT] ch-${chapterContract.chapterNumber}: ${chapterContract.chapterGoal}`,
        detail: JSON.stringify({
          id: chapterContract.id,
          chapterNumber: chapterContract.chapterNumber,
          chapterGoal: chapterContract.chapterGoal,
          progressionAmount: chapterContract.progressionAmount,
          stoppingPoint: chapterContract.stoppingPoint,
          povCharacterEntityId: chapterContract.povCharacterEntityId,
          primaryArcId: chapterContract.primaryArcId,
          supportingArcIds: chapterContract.supportingArcIds,
          plotNodeIds: chapterContract.plotNodeIds,
          scenes: chapterContract.scenes ?? []
        }),
        provenance: {
          planRevisionId: effectivePlanRevId,
          chapterId: boundary.chapterId,
          chapterNumber: chapterContract.chapterNumber
        }
      });
    }

    // From Plan:
    if (plan) {
      for (const node of plan.plotNodes) {
        candidates.push({
          id: `ctx-plan-${node.id}`,
          sourceNamespace: "PLAN",
          tier: "FULL",
          summary: `[PLAN] PlotNode: ${node.title} - ${node.intent}`,
          detail: JSON.stringify({ preconditions: node.preconditions, outcomes: node.requiredOutcomes }),
          provenance: {
            plotNodeId: node.id,
            arcId: node.arcId,
            chapterNumber: node.chapterPlacement?.exactChapterNumber
          }
        });
      }
    }

    // From Derived State: a bounded Narrative State slice. This is the primary
    // continuity source for Pi/Writer; we intentionally do NOT inject the
    // previous chapter as a proxy for state.
    const stateView = this.#stateView.get(scope, {
      ...(boundary.chapterId ? { boundaryChapterId: boundary.chapterId } : {})
    });
    candidates.push({
      id: `ctx-state-${boundaryChapterId}`,
      sourceNamespace: "DERIVED_STATE",
      tier: "COMPACT",
      summary: `[NARRATIVE STATE] boundary=${stateView.boundaryChapterId} contract=${stateView.chapterContractId ?? "none"} characters=${stateView.characters.length} activeArcs=${stateView.activeArcs.length} openThreads=${stateView.openThreads.length} graph=${stateView.graphStats?.nodes ?? 0}/${stateView.graphStats?.edges ?? 0}`,
      detail: JSON.stringify(stateView),
      provenance: {
        authority: "DERIVED_REBUILDABLE",
        boundaryChapterId: stateView.boundaryChapterId,
        graphNodes: stateView.graphStats?.nodes ?? 0,
        graphEdges: stateView.graphStats?.edges ?? 0,
        warnings: stateView.warnings
      }
    });

    // The current chapter's working copy is a task operand, not story state.
    if (request.profile === "WRITER" && boundary.chapterId) {
      const currentDraft = this.#store.getWorkingDraft({ ...scope, chapterId: boundary.chapterId });
      if (currentDraft?.content) {
        candidates.push({
          id: `ctx-working-current-${boundary.chapterId}`,
          sourceNamespace: "WORKING_CONTEXT",
          tier: "FULL",
          summary: `[WORKING DRAFT] chapter ${boundary.chapterId} draft v${currentDraft.draftVersion}`,
          detail: currentDraft.content,
          provenance: {
            chapterId: boundary.chapterId,
            draftVersion: currentDraft.draftVersion,
            authority: "WORKING_COPY"
          }
        });
      }
    }

    // From Workspace: strictly excluded for non-architects and only when explicitly requested
    if (request.profile === "ARCHITECT" && request.includeWorkspace) {
      const workspaceArtifacts = this.#store.listWorkspaceArtifacts(scope);
      for (const ws of workspaceArtifacts) {
        candidates.push({
          id: `ctx-ws-${ws.id}`,
          sourceNamespace: ws.type === "RESEARCH" ? "RESEARCH" : "WORKSPACE",
          tier: "FULL",
          summary: `[${ws.type}] ${ws.title}: ${ws.content}`,
          detail: ws.content,
          provenance: { artifactId: ws.id, type: ws.type }
        });
      }
    }

    // 4. Apply Profile Rules & Visibility Filter.  Spine constraints are
    // derived only from this already-filtered set, so a secret or a historical
    // Design request cannot re-enter context through a side channel.
    const { allowedItems, withheldItems } = this.#profileRules.filterByProfile(
      scope,
      request.profile,
      candidates,
      request.povCharacterEntityId,
      boundaryChapterId,
      effectiveCanonRevId !== "none" ? effectiveCanonRevId : undefined,
      boundary.orderKey,
      effectiveDesignRevId
    );

    const spineConstraints = allowedItems
      .filter((item) => item.id.startsWith("ctx-design-constraint-"))
      .map((item) => item.summary.replace("[DESIGN CONSTRAINT] ", ""));
    const spine = this.#spineBuilder.buildSpine(
      scope,
      chapterContract,
      hardState,
      request.povCharacterEntityId,
      spineConstraints
    );

    // 5. Semantic Deduplication
    const deduplicated = this.#deduplicate(allowedItems);

    // 6. Relevance Ranking by taskDescription (if provided)
    const ranked = this.#rankByRelevance(deduplicated, scope, request.taskDescription);

    // 7. Budget Allocation
    const { items, tokensEstimated } = this.#budgetAllocator.allocate(ranked, request.budget);

    // 8. Assemble Context Package
    const pkg: ContextPackage = {
      requestId: cacheKey,
      projectId: request.projectId,
      branchId: request.branchId,
      revisionsUsed: {
        canonRevisionId: effectiveCanonRevId,
        designRevisionId: effectiveDesignRevId,
        planRevisionId: effectivePlanRevId,
        knowledgeVersion
      },
      profile: request.profile,
      boundary,
      boundaryChapterId,
      spine,
      items,
      tokensEstimated,
      auditTrail: {
        includedCount: items.length,
        withheldCount: withheldItems.length,
        withheldReasons: withheldItems.map((w) => w.reason)
      },
      createdAt: Date.now()
    };

    // Cache with cacheKey
    this.#store.saveContextPackage(pkg);

    return pkg;
  }

  #rankByRelevance(items: ContextItem[], scope: ProjectBranch, taskDescription?: string): ContextItem[] {
    if (!taskDescription || taskDescription.trim().length === 0) {
      return items;
    }

    const hitDocIds = new Map<string, number>();
    try {
      const searchResults = this.#store.search({
        projectId: scope.projectId,
        branchId: scope.branchId,
        query: taskDescription,
        limit: 30
      });
      for (const hit of searchResults) {
        hitDocIds.set(hit.document.authorityId, hit.score);
      }
    } catch {
      // Degraded search - fallback to token scoring
    }

    const tokens = taskDescription
      .toLowerCase()
      .split(/[\s,.;:!?()[\]{}"']+/)
      .filter((w) => w.length > 2);

    if (tokens.length === 0 && hitDocIds.size === 0) {
      return items;
    }

    const scored = items.map((item, index) => {
      let score = 0;
      const authId = (item.provenance.artifactId ||
        item.provenance.plotNodeId ||
        item.provenance.eventId ||
        item.provenance.entityId ||
        item.provenance.sourceRevisionId) as string | undefined;
      if (authId && hitDocIds.has(authId)) {
        score += (hitDocIds.get(authId) ?? 1) * 10;
      }
      const text = `${item.summary} ${item.detail ?? ""}`.toLowerCase();
      for (const t of tokens) {
        if (text.includes(t)) {
          score += 1;
        }
      }
      return { item, score, index };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.index - b.index;
    });

    return scored.map((s) => s.item);
  }

  #deduplicate(items: readonly ContextItem[]): ContextItem[] {
    const seenSummaries = new Set<string>();
    const result: ContextItem[] = [];

    for (const item of items) {
      const normalized = item.summary.trim().toLowerCase();
      if (!seenSummaries.has(normalized)) {
        seenSummaries.add(normalized);
        result.push(item);
      }
    }
    return result;
  }
}
