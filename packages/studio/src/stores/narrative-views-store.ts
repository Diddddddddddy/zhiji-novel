import type {
  CharacterKnowledge,
  ContextPackage,
  ContextProfile,
  DesignRevision,
  EvidenceAnchor,
  EvidenceTraceItem,
  HardNarrativeState,
  ImpactReport,
  KnowledgeViewCategory,
  KnowledgeViewItem,
  NarrativeBoundary,
  NarrativeExploreQuery,
  NarrativeExploreResult,
  PlanDriftReport,
  PlanRevision,
  PlotNode,
  ProjectBranch,
  ReaderKnowledge,
  RealizationReport,
  SourceRevision,
  StudioServiceClient,
  TemporalEvent,
  ValidatedChangeSetProposal
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export interface NavigationNode {
  readonly id: string;
  readonly type: "BOOK" | "VOLUME" | "ARC" | "PLOT" | "CHAPTER" | "SCENE";
  readonly title: string;
  readonly orderKey: number;
  readonly chapterId?: string;
  readonly plotNodeIds?: readonly string[];
  readonly children: readonly NavigationNode[];
}

export interface NarrativeViewsStoreState {
  projectBranch: ProjectBranch | null;
  currentBoundary: NarrativeBoundary | null;
  hardState: HardNarrativeState | null;
  currentDesignRevision: DesignRevision | null;
  currentPlanRevision: PlanRevision | null;
  realizationReport: RealizationReport | null;
  planDriftReports: PlanDriftReport[];
  compiledContext: ContextPackage | null;
  searchResults: NarrativeExploreResult | null;
  retconImpactPreview: ImpactReport | null;
  temporalEvents: TemporalEvent[];
  characterKnowledgeList: CharacterKnowledge[];
  readerKnowledgeList: ReaderKnowledge[];
  viewerRole: "writer" | "author" | "continuity";
  selectedEntityId: string | null;
  isLoading: boolean;
  errorMessage: string | null;
}

/**
 * Pinia-compatible Narrative Views Store for Narrative OS Easy-Writing Studio.
 * Exposes bounded narrative state, evidence tracing, isolated knowledge layers,
 * planned-vs-actual comparison, context inspection, and narrative explore.
 * Strictly read-only to the Kernel; UI state is non-authoritative.
 */
export class NarrativeViewsStore {
  #client: StudioServiceClient;
  #state: NarrativeViewsStoreState;
  #listeners = new Set<(state: NarrativeViewsStoreState) => void>();

  constructor(client: StudioServiceClient) {
    this.#client = client;
    this.#state = this.#createInitialState();
  }

  #createInitialState(): NarrativeViewsStoreState {
    return {
      projectBranch: null,
      currentBoundary: null,
      hardState: null,
      currentDesignRevision: null,
      currentPlanRevision: null,
      realizationReport: null,
      planDriftReports: [],
      compiledContext: null,
      searchResults: null,
      retconImpactPreview: null,
      temporalEvents: [],
      characterKnowledgeList: [],
      readerKnowledgeList: [],
      viewerRole: "author",
      selectedEntityId: null,
      isLoading: false,
      errorMessage: null
    };
  }

  get state(): Readonly<NarrativeViewsStoreState> {
    return this.#state;
  }

  subscribe(listener: (state: NarrativeViewsStoreState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const listener of this.#listeners) {
      listener(this.#state);
    }
  }

  setViewerRole(role: "writer" | "author" | "continuity"): void {
    this.#state.viewerRole = role;
    this.#notify();
  }

  setBranch(scope: ProjectBranch): void {
    this.#state.projectBranch = scope;
    this.#notify();
  }

  // --- 1. Refresh from Kernel (Scenario 19) ---
  async refreshFromKernel(scope?: ProjectBranch): Promise<void> {
    const targetScope = scope ?? this.#state.projectBranch;
    if (!targetScope) return;
    this.#state.projectBranch = targetScope;
    this.#state.isLoading = true;
    this.#state.errorMessage = null;
    this.#notify();

    try {
      const [hardState, design, plan, driftReports, events, readerKnowledges] = await Promise.all([
        this.#client.getHardState(targetScope),
        this.#client.getCurrentDesignRevision(targetScope),
        this.#client.getCurrentPlanRevision(targetScope),
        this.#client.listPlanDriftReports(targetScope),
        this.#client.listTemporalEvents(targetScope),
        this.#client.listReaderKnowledge(targetScope)
      ]);

      this.#state.hardState = hardState;
      this.#state.currentDesignRevision = design;
      this.#state.currentPlanRevision = plan;
      this.#state.planDriftReports = [...driftReports];
      this.#state.temporalEvents = [...events];
      this.#state.readerKnowledgeList = [...readerKnowledges];
      this.#state.isLoading = false;
    } catch (err: unknown) {
      this.#state.isLoading = false;
      this.#state.errorMessage = err instanceof Error ? err.message : String(err);
    }
    this.#notify();
  }

  setProjectBranch(scope: ProjectBranch): Promise<void> {
    return this.refreshFromKernel(scope);
  }

  refreshPlan(): Promise<void> {
    return this.refreshFromKernel();
  }

  refreshDesign(): Promise<void> {
    return this.refreshFromKernel();
  }

  reload(): Promise<void> {
    return this.refreshFromKernel();
  }

  // --- 2. Navigation Hierarchy (Book -> Volume -> Arc -> Plot -> Chapter) (Scenario 6 & 7) ---
  getNavigationTree(): readonly NavigationNode[] {
    const plan = this.#state.currentPlanRevision;
    if (!plan || !plan.bookContract) {
      return [];
    }

    const bookNode: NavigationNode = {
      id: plan.bookContract.id,
      type: "BOOK",
      title: plan.bookContract.title,
      orderKey: 1,
      children: plan.volumeContracts.map(vol => {
        const volChapters = plan.chapterContracts.filter(ch =>
          ch.chapterNumber >= vol.targetChapterRange.start && ch.chapterNumber <= vol.targetChapterRange.end
        );

        return {
          id: vol.id,
          type: "VOLUME",
          title: vol.title,
          orderKey: vol.volumeNumber,
          children: volChapters.map(ch => {
            const chPlots = plan.plotNodes.filter(pn => ch.plotNodeIds.includes(pn.id));
            return {
              id: ch.id,
              type: "CHAPTER",
              title: `Chapter ${ch.chapterNumber}: ${ch.chapterGoal}`,
              orderKey: ch.chapterNumber,
              chapterId: ch.id,
              plotNodeIds: ch.plotNodeIds,
              children: chPlots.map((p, idx) => ({
                id: p.id,
                type: "PLOT",
                title: p.title,
                orderKey: idx + 1,
                chapterId: ch.id,
                children: []
              }))
            };
          })
        };
      })
    };

    return Object.freeze([bookNode]);
  }

  // --- 3. Narrative State Panel (Scenario 8) ---
  async fetchStateAtBoundary(boundary: NarrativeBoundary): Promise<HardNarrativeState> {
    if (!this.#state.projectBranch) throw new Error("No branch selected");
    this.#state.currentBoundary = boundary;
    const state = await this.#client.getStateAtBoundary(this.#state.projectBranch, boundary);
    this.#state.hardState = state;
    this.#notify();
    return state;
  }

  // --- 4. Evidence Inspector (Scenario 9 & 16) ---
  async traceEvidence(input: {
    factId: string;
    factDescription: string;
    namespace: "CANON" | "DESIGN" | "PLAN" | "WORKSPACE";
    provenanceRevisionId: string;
    canonEventId?: string;
    evidenceAnchorId?: string;
  }): Promise<EvidenceTraceItem> {
    let quotedSnippet: string | undefined = undefined;
    let sourceRevisionId: string | undefined = undefined;

    if (input.evidenceAnchorId) {
      const anchor = await this.#client.getEvidenceAnchor(input.evidenceAnchorId);
      if (!anchor) {
        throw new NarrativeAuthorityError(
          "REVISION_NOT_FOUND",
          `[REVISION_NOT_FOUND] Evidence anchor '${input.evidenceAnchorId}' was not found in authority records.`
        );
      }
      sourceRevisionId = anchor.sourceRevisionId;
      const sourceRev = await this.#client.getSourceRevision(anchor.sourceRevisionId);
      if (!sourceRev) {
        throw new NarrativeAuthorityError(
          "REVISION_NOT_FOUND",
          `[REVISION_NOT_FOUND] Source revision '${anchor.sourceRevisionId}' referenced by anchor was not found.`
        );
      }
      quotedSnippet = anchor.quotedText ?? sourceRev.content.slice(anchor.startOffset, anchor.endOffset);
    }

    const result: EvidenceTraceItem = {
      factId: input.factId,
      factDescription: input.factDescription,
      provenanceRevisionId: input.provenanceRevisionId,
      namespace: input.namespace,
      ...(input.canonEventId !== undefined ? { canonEventId: input.canonEventId } : {}),
      ...(input.evidenceAnchorId !== undefined ? { evidenceAnchorId: input.evidenceAnchorId } : {}),
      ...(sourceRevisionId !== undefined ? { sourceRevisionId } : {}),
      ...(quotedSnippet !== undefined ? { quotedSnippet } : {})
    };
    return Object.freeze(result);
  }

  // --- 5. Knowledge & Secret Inspector (Scenario 10, 11, 14) ---
  async loadCharacterKnowledge(characterEntityId: string): Promise<void> {
    if (!this.#state.projectBranch) return;
    const records = await this.#client.listCharacterKnowledge(this.#state.projectBranch, characterEntityId);
    this.#state.characterKnowledgeList = [...records];
    this.#notify();
  }

  getIsolatedKnowledge(
    viewRole: "writer" | "author" | "continuity" = this.#state.viewerRole,
    povCharacterEntityId?: string
  ): Record<KnowledgeViewCategory, readonly KnowledgeViewItem[]> {
    const result: Record<KnowledgeViewCategory, KnowledgeViewItem[]> = {
      WORLD_TRUTH: [],
      CHARACTER_KNOWLEDGE: [],
      READER_KNOWLEDGE: [],
      AUTHOR_SECRET: []
    };

    // 1. World Truth (from hard state or temporal events)
    if (this.#state.hardState) {
      for (const [charId, loc] of Object.entries(this.#state.hardState.characterLocations)) {
        result.WORLD_TRUTH.push({
          id: `world-loc-${charId}`,
          category: "WORLD_TRUTH",
          subject: charId,
          content: `Location is '${loc.locationEntityId}'`
        });
      }
      for (const [itemId, owner] of Object.entries(this.#state.hardState.itemOwners)) {
        result.WORLD_TRUTH.push({
          id: `world-owner-${itemId}`,
          category: "WORLD_TRUTH",
          subject: itemId,
          content: `Owned by '${owner.ownerEntityId}'`
        });
      }
    }

    // 2. Character Knowledge
    for (const ck of this.#state.characterKnowledgeList) {
      if (!povCharacterEntityId || ck.characterEntityId === povCharacterEntityId) {
        result.CHARACTER_KNOWLEDGE.push({
          id: `ck-${ck.characterEntityId}-${ck.propositionId}`,
          category: "CHARACTER_KNOWLEDGE",
          subject: ck.characterEntityId,
          content: `Knows proposition '${ck.propositionId}' (effective at chapter ${ck.effectiveChapterId})`
        });
      }
    }

    // 3. Reader Knowledge
    for (const rk of this.#state.readerKnowledgeList) {
      result.READER_KNOWLEDGE.push({
        id: `rk-${rk.propositionId}`,
        category: "READER_KNOWLEDGE",
        subject: "Reader",
        content: `Reader knows '${rk.propositionId}' (disclosed at chapter ${rk.disclosedAtChapterId})`
      });
    }

    // 4. Author-Only Secrets (Scenario 11)
    // STRICT RULE: If viewing in "writer" role, author secrets are completely omitted!
    if (viewRole === "author") {
      if (this.#state.currentDesignRevision) {
        for (const art of this.#state.currentDesignRevision.artifacts) {
          if (art.secretMetadata && art.secretMetadata.visibilityLevel === "AUTHOR_ONLY") {
            result.AUTHOR_SECRET.push({
              id: art.secretMetadata.secretId,
              category: "AUTHOR_SECRET",
              subject: art.name,
              content: art.naturalLanguageDesc,
              withholdingReason: "Author-only design secret hidden from Writer"
            });
          }
        }
      }
    }

    return Object.freeze({
      WORLD_TRUTH: Object.freeze(result.WORLD_TRUTH),
      CHARACTER_KNOWLEDGE: Object.freeze(result.CHARACTER_KNOWLEDGE),
      READER_KNOWLEDGE: Object.freeze(result.READER_KNOWLEDGE),
      AUTHOR_SECRET: Object.freeze(result.AUTHOR_SECRET)
    });
  }

  // --- 6. Planned-vs-Actual View (Scenario 12) ---
  getRealizationReport(chapterId?: string): RealizationReport | null {
    return this.#state.realizationReport;
  }

  async fetchRealization(chapterId: string): Promise<RealizationReport | null> {
    if (!this.#state.projectBranch) throw new Error("No branch selected");
    const report = await this.#client.getRealizationReport(this.#state.projectBranch, chapterId);
    this.#state.realizationReport = report;
    this.#notify();
    return report;
  }

  // --- 7. Context Inspector (Scenario 13 & 14) ---
  async inspectContext(
    boundaryChapterId: string,
    profile: ContextProfile = "WRITER",
    povCharacterEntityId?: string
  ): Promise<ContextPackage> {
    if (!this.#state.projectBranch) throw new Error("No branch selected");
    this.#state.isLoading = true;
    try {
      const pkg = await this.#client.compileContext({
        scope: this.#state.projectBranch,
        profile,
        boundaryChapterId,
        ...(povCharacterEntityId ? { povCharacterEntityId } : {})
      });
      this.#state.compiledContext = pkg;
      this.#state.isLoading = false;
      this.#notify();
      return pkg;
    } catch (err: unknown) {
      this.#state.isLoading = false;
      this.#state.errorMessage = err instanceof Error ? err.message : String(err);
      this.#notify();
      throw err;
    }
  }

  // --- 8. Narrative Explore / Global Search (Scenario 15) ---
  async search(query: string, options?: Partial<NarrativeExploreQuery>): Promise<NarrativeExploreResult> {
    if (!this.#state.projectBranch) throw new Error("No branch selected");
    const fullQuery: NarrativeExploreQuery = {
      projectId: this.#state.projectBranch.projectId,
      branchId: this.#state.projectBranch.branchId,
      query,
      boundaryChapterId: options?.boundaryChapterId ?? "ch_1",
      ...(options?.povCharacterEntityId ? { povCharacterEntityId: options.povCharacterEntityId } : {}),
      ...(options?.profile ? { profile: options.profile } : {}),
      ...(options?.mode ? { mode: options.mode } : {}),
      ...(options?.budget ? { budget: options.budget } : {})
    };

    const result = await this.#client.explore(fullQuery);
    this.#state.searchResults = result;
    this.#notify();
    return result;
  }

  // --- 9. Retcon Preview (Scenario 17: Read-Only) ---
  async previewRetcon(proposal: ValidatedChangeSetProposal): Promise<ImpactReport> {
    if (!this.#client.previewImpact) {
      throw new Error("previewImpact not supported by client");
    }
    const report = await this.#client.previewImpact(proposal);
    this.#state.retconImpactPreview = report;
    this.#notify();
    return report;
  }

  // --- 10. Cache reset (Scenario 20) ---
  resetCache(): void {
    const branch = this.#state.projectBranch;
    this.#state = this.#createInitialState();
    this.#state.projectBranch = branch;
    this.#notify();
  }
}

export function useNarrativeViewsStore(client: StudioServiceClient): NarrativeViewsStore {
  return new NarrativeViewsStore(client);
}
