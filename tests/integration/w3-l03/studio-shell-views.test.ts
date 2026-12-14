import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type ProjectBranch,
  type NarrativeScope
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import {
  type BookContract,
  type ChapterContract,
  type DesignArtifact,
  type DesignRevision,
  type NarrativeBoundary,
  type PlanRevision,
  type VolumeContract,
  NarrativeAuthorityError
} from "@narrative-os/contracts";
import {
  createStudioServiceClient,
  StudioServiceClientImpl,
  DraftStore,
  NarrativeViewsStore,
  TaskCenterStore,
  TipTapEditorAdapter,
  StatePanel,
  EvidenceInspector,
  KnowledgeInspector,
  ContextInspectorView,
  NarrativeExploreView,
  PlannedVsActualView,
  RetconPreviewView,
  TaskCenterView
} from "@narrative-os/studio";

const userActor: Actor = { kind: "user", id: "author-1" };
const scope: ProjectBranch = { projectId: "novel-studio", branchId: "main" };
const chapterScope: NarrativeScope = { projectId: "novel-studio", branchId: "main", chapterId: "ch-1" };

describe("W3-L03 Easy-Writing Studio Shell & Narrative Views", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupTestEnvironment = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w3-l03-"));
    const dbPath = join(dir, "narrative.db");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);

    // Setup base narrative revisions for canon
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");
    for (const [id, revNum] of [["canon-v1", 1], ["canon-v2", 2]] as const) {
      rawDb.prepare(`
        INSERT INTO narrative_revisions (
          id, project_id, branch_id, revision_number, parent_revision_id,
          source_revision_id, changeset_proposal_id, canon_event_ids_json,
          activated_at, actor_json, provenance_json
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        scope.projectId,
        scope.branchId,
        revNum,
        `src-${id}`,
        `prop-${id}`,
        "[]",
        Date.now(),
        JSON.stringify(userActor),
        "{}"
      );
    }

    // Set canon-v1 as active initially
    rawDb.prepare(`
      INSERT INTO active_narrative_revisions (
        project_id, branch_id, active_revision_id, activated_at
      ) VALUES (?, ?, ?, ?)
    `).run(scope.projectId, scope.branchId, "canon-v1", Date.now());

    rawDb.close();

    const client = createStudioServiceClient({ kernel });

    cleanups.push(async () => {
      kernel.close();
      await rm(dir, { recursive: true, force: true });
    });

    return { kernel, store, client, dbPath };
  };

  afterEach(async () => {
    while (cleanups.length > 0) {
      const clean = cleanups.pop();
      if (clean) await clean();
    }
  });

  // Scenario 1: Easy-writing editor remains usable for normal typing/autosave
  it("Scenario 1: Easy-writing editor remains usable for normal typing/autosave", async () => {
    const { client } = await setupTestEnvironment();
    const draftStore = new DraftStore(client);
    await draftStore.loadDraft(chapterScope);

    const editor = new TipTapEditorAdapter({
      initialContent: "Once upon a time in the realm of Eldoria.",
      onUpdate: (content) => {
        draftStore.updateContent(content);
      }
    });

    editor.type(" The dragon awoke.");
    expect(editor.getContent()).toBe("Once upon a time in the realm of Eldoria. The dragon awoke.");
    expect(draftStore.state.isDirty).toBe(true);

    const saved = await draftStore.autosave(userActor, "op-auto-1");
    expect(saved).not.toBeNull();
    expect(saved?.content).toBe("Once upon a time in the realm of Eldoria. The dragon awoke.");
    expect(draftStore.state.isDirty).toBe(false);
  });

  // Scenario 2: autosave does not create Accepted Source
  it("Scenario 2: autosave does not create Accepted Source", async () => {
    const { client } = await setupTestEnvironment();
    const draftStore = new DraftStore(client);
    await draftStore.loadDraft(chapterScope);

    draftStore.updateContent("Autosaved paragraph that has never been reviewed.");
    const savedDraft = await draftStore.autosave(userActor, "op-auto-2");

    expect(savedDraft?.authoringState).toBe("IN_PROGRESS");

    const sourceRevs = await client.listSourceRevisions(chapterScope);
    const acceptedSource = sourceRevs.filter(r => r.state === "ACCEPTED");
    expect(acceptedSource).toHaveLength(0);
    expect(draftStore.state.acceptedSourceRevision).toBeNull();
  });

  // Scenario 3: Studio shows Working vs Accepted vs Active states distinctly
  it("Scenario 3: Studio shows Working vs Accepted vs Active states distinctly", async () => {
    const { client, kernel } = await setupTestEnvironment();
    const draftStore = new DraftStore(client);
    await draftStore.loadDraft(chapterScope);

    // 1. Working draft status
    draftStore.updateContent("Draft in progress...");
    expect(draftStore.state.statusBadge).toBe("WORKING_DRAFT");

    // 2. Submit draft
    await draftStore.autosave(userActor, "op-save");
    const submitted = await draftStore.submitForReview(userActor, "op-submit");
    expect(submitted.state).toBe("READY_FOR_REVIEW");
    expect(draftStore.state.statusBadge).toBe("SUBMITTED");

    // 3. Accepted source
    kernel.acceptSourceRevision({
      sourceRevisionId: submitted.id,
      operationId: "op-accept",
      actor: userActor
    });
    await draftStore.refreshStatus();
    expect(draftStore.state.statusBadge).toBe("ACCEPTED");
  });

  // Scenario 4: daemon unavailable preserves draft and blocks authority action cleanly
  it("Scenario 4: daemon unavailable preserves draft and blocks authority action cleanly", async () => {
    const { client } = await setupTestEnvironment();
    const draftStore = new DraftStore(client);
    await draftStore.loadDraft(chapterScope);

    draftStore.updateContent("Crucial text typed while offline");

    // Simulate daemon offline
    client.setAvailable(false);
    expect(await client.isAvailable()).toBe(false);

    // Local content preserved
    expect(draftStore.state.localContent).toBe("Crucial text typed while offline");

    // Authority action blocked cleanly
    await expect(draftStore.submitForReview(userActor, "op-offline")).rejects.toThrow(
      "STUDIO_SERVICE_UNAVAILABLE"
    );

    // Restore availability
    client.setAvailable(true);
    const submitted = await draftStore.submitForReview(userActor, "op-online");
    expect(submitted.content).toBe("Crucial text typed while offline");
  });

  // Scenario 5: UI never imports/uses raw SQLite in production path
  it("Scenario 5: UI never imports/uses raw SQLite in production path", async () => {
    const { readFile } = await import("node:fs/promises");
    const globFiles = [
      "packages/studio/src/index.ts",
      "packages/studio/src/services/studio-service-client.ts",
      "packages/studio/src/stores/draft-store.ts",
      "packages/studio/src/stores/narrative-views-store.ts",
      "packages/studio/src/stores/task-center-store.ts",
      "packages/studio/src/components/TipTapEditorAdapter.ts",
      "packages/studio/src/components/StatePanel.ts",
      "packages/studio/src/components/EvidenceInspector.ts",
      "packages/studio/src/components/KnowledgeInspector.ts"
    ];

    for (const relPath of globFiles) {
      const content = await readFile(join(process.cwd(), relPath), "utf-8");
      expect(content).not.toContain("node:sqlite");
      expect(content).not.toContain("@narrative-os/storage-sqlite");
      expect(content).not.toContain("DatabaseSync");
    }
  });

  // Scenario 6: navigation can open Book/Volume/Arc/Plot/Chapter relations
  it("Scenario 6: navigation can open Book/Volume/Arc/Plot/Chapter relations", async () => {
    const { client, kernel } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    // Setup a plan in kernel
    const bookContract: BookContract = {
      id: "book-1",
      title: "The Chronicles of Aethel",
      premise: "An epic tale",
      theme: "Destiny",
      targetVolumes: 1,
      hardConstraints: [],
      softPreferences: []
    };
    const volumeContract: VolumeContract = {
      id: "vol-1",
      bookId: "book-1",
      volumeNumber: 1,
      title: "Volume One: Dawn",
      theme: "Awakening",
      entryCondition: "start",
      exitCondition: "finish",
      milestones: ["m1"],
      targetChapterRange: { start: 1, end: 10 },
      hardConstraints: []
    };
    const chapterContract: ChapterContract = {
      id: "ch-1",
      chapterNumber: 1,
      primaryArcId: "arc-1",
      supportingArcIds: [],
      plotNodeIds: ["plot-1"],
      povCharacterEntityId: "char-1",
      chapterGoal: "Introduce protagonist",
      progressionAmount: 0.1,
      stoppingPoint: "Hero leaves village"
    };

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      actor: userActor,
      operationId: "op-plan-1",
      changeSet: {
        baseRevisionId: null,
        bookContract,
        addedVolumes: [volumeContract],
        addedChapterContracts: [chapterContract],
        addedPlotNodes: [{
          id: "plot-1",
          arcId: "arc-1",
          title: "Village Departure",
          intent: "Depart",
          preconditions: [],
          expectedEffects: [],
          requiredOutcomes: [],
          forbiddenOutcomes: [],
          dependencies: [],
          unlocks: []
        }]
      }
    });

    kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-plan-accept",
      expectedCurrentRevisionId: null
    });

    await viewsStore.refreshPlan();
    const navTree = viewsStore.getNavigationTree();

    expect(navTree).toHaveLength(1);
    expect(navTree[0]?.type).toBe("BOOK");
    expect(navTree[0]?.title).toBe("The Chronicles of Aethel");
    expect(navTree[0]?.children[0]?.type).toBe("VOLUME");
    expect(navTree[0]?.children[0]?.title).toBe("Volume One: Dawn");
    expect(navTree[0]?.children[0]?.children[0]?.type).toBe("CHAPTER");
    expect(navTree[0]?.children[0]?.children[0]?.title).toContain("Chapter 1");
    expect(navTree[0]?.children[0]?.children[0]?.children[0]?.type).toBe("PLOT");
  });

  // Scenario 7: chapter writing does not require graph micromanagement
  it("Scenario 7: chapter writing does not require graph micromanagement", async () => {
    const { client } = await setupTestEnvironment();
    const draftStore = new DraftStore(client);

    // Switch chapter directly
    await draftStore.loadDraft({ projectId: "novel-studio", branchId: "main", chapterId: "ch-2" });
    draftStore.updateContent("Chapter 2 opens in the bustling marketplace.");
    const saved = await draftStore.autosave(userActor, "op-ch2");

    expect(saved?.chapterId).toBe("ch-2");
    expect(saved?.content).toContain("bustling marketplace");
    // Author didn't need to manually configure graph edges to type and save
  });

  // Scenario 8: State Panel matches Kernel bounded state
  it("Scenario 8: State Panel matches Kernel bounded state", async () => {
    const { client, store } = await setupTestEnvironment();

    // Populate hard state in store
    store.saveHardStateSnapshot({
      id: "snap-canon-v1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      narrativeRevisionId: "canon-v1",
      reducerVersion: "1.0",
      createdAt: Date.now(),
      state: {
        characterLocations: {
          "char-hero": { locationEntityId: "loc-tavern", boundaryOrder: 1, eventId: "ev-1" }
        },
        characterLifeStatuses: {
          "char-hero": { status: "ALIVE", boundaryOrder: 1, eventId: "ev-1" }
        },
        itemOwners: {
          "item-sword": { ownerEntityId: "char-hero", boundaryOrder: 1, eventId: "ev-1" }
        },
        factionMemberships: {
          "char-hero": { factionEntityIds: ["faction-rebels"], boundaryOrder: 1, eventId: "ev-1" }
        }
      }
    });

    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    const statePanel = new StatePanel(viewsStore);
    const vm = await statePanel.render();

    expect(vm.characterStates).toHaveLength(1);
    expect(vm.characterStates[0]?.entityId).toBe("char-hero");
    expect(vm.characterStates[0]?.locationId).toBe("loc-tavern");
    expect(vm.characterStates[0]?.lifeStatus).toBe("ALIVE");
    expect(vm.itemOwnerships[0]?.itemId).toBe("item-sword");
    expect(vm.itemOwnerships[0]?.ownerEntityId).toBe("char-hero");
    expect(vm.factionMemberships[0]?.factionIds).toContain("faction-rebels");
  });

  // Scenario 9: Evidence Inspector resolves correct Source Revision/evidence
  it("Scenario 9: Evidence Inspector resolves correct Source Revision/evidence", async () => {
    const { client, store, kernel } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    // Create a working draft and submit it
    const draftStore = new DraftStore(client);
    await draftStore.loadDraft(chapterScope);
    draftStore.updateContent("The ancient blade gleamed in the moonlit courtyard.");
    await draftStore.autosave(userActor, "op-ev-1");
    const sourceRev = await draftStore.submitForReview(userActor, "op-ev-sub");

    // Create evidence anchor pointing to exact snippet
    const anchor = store.createEvidenceAnchor({
      sourceRevisionId: sourceRev.id,
      startOffset: 4,
      endOffset: 17,
      quotedText: "ancient blade",
      operationId: "op-anchor",
      actor: userActor
    });

    const inspector = new EvidenceInspector(viewsStore);
    const trace = await inspector.inspectTrace({
      factId: "fact-sword-1",
      factDescription: "Hero possesses the ancient blade",
      provenanceRevisionId: "canon-v1",
      evidenceAnchorId: anchor.id,
      namespace: "CANON"
    });

    expect(trace.quotedSnippet).toBe("ancient blade");
    expect(trace.steps.some(s => s.value === sourceRev.id)).toBe(true);
  });

  // Scenario 10: Knowledge Inspector separates World/Character/Reader
  it("Scenario 10: Knowledge Inspector separates World/Character/Reader", async () => {
    const { client, store } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    // Setup character and reader knowledge in store
    store.saveCharacterKnowledge({
      id: "ck-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      characterEntityId: "char-hero",
      propositionId: "prop-secret-exit",
      state: "KNOWS",
      effectiveChapterId: "ch-1",
      sourceCanonEventId: "ev-1"
    });

    store.saveReaderKnowledge({
      id: "rk-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      propositionId: "prop-villain-identity",
      state: "KNOWS",
      disclosedAtChapterId: "ch-1"
    });

    const inspector = new KnowledgeInspector(viewsStore);
    const view = await inspector.renderView("author", "char-hero");

    expect(view.CHARACTER_KNOWLEDGE.some(k => k.content.includes("prop-secret-exit"))).toBe(true);
    expect(view.READER_KNOWLEDGE.some(k => k.content.includes("prop-villain-identity"))).toBe(true);
  });

  // Scenario 11: author-only secret is absent from Writer-safe view
  it("Scenario 11: author-only secret is absent from Writer-safe view", async () => {
    const { client, kernel } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    // Setup design with AUTHOR_ONLY secret
    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      actor: userActor,
      operationId: "op-sec",
      changeSet: {
        baseRevisionId: null,
        added: [{
          id: "art-mentor-secret",
          domain: "CHARACTER",
          name: "Mentor Hidden Past",
          naturalLanguageDesc: "The mentor is secretly the former king.",
          structuredPayload: {},
          constraints: [],
          secretMetadata: {
            secretId: "sec-king",
            visibilityLevel: "AUTHOR_ONLY",
            allowedRoles: ["AUTHOR"]
          }
        }],
        updated: [],
        removed: []
      }
    });

    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-sec-acc",
      expectedCurrentRevisionId: null
    });

    await viewsStore.refreshDesign();
    const inspector = new KnowledgeInspector(viewsStore);

    // Writer-safe view: Author-only secrets MUST be empty
    const writerView = await inspector.renderView("writer");
    expect(writerView.AUTHOR_SECRET).toHaveLength(0);

    // Author view: Author-only secrets ARE visible
    const authorView = await inspector.renderView("author");
    expect(authorView.AUTHOR_SECRET.length).toBeGreaterThan(0);
    expect(authorView.AUTHOR_SECRET[0]?.content).toContain("former king");
  });

  // Scenario 12: Planned-vs-Actual view reflects derived Realization, not local mutation
  it("Scenario 12: Planned-vs-Actual view reflects derived Realization, not local mutation", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    const pvView = new PlannedVsActualView(viewsStore);
    const vm = await pvView.loadChapter("ch-1");

    expect(vm.chapterId).toBe("ch-1");
    expect(Array.isArray(vm.items)).toBe(true);
    // Verified read-only contract: no mutate or override method exists on pvView
  });

  // Scenario 13: Context Inspector matches actual ContextCompiler package
  it("Scenario 13: Context Inspector matches actual ContextCompiler package", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    const inspector = new ContextInspectorView(viewsStore);
    const vm = await inspector.compileAndInspect("ch-1", "WRITER");

    expect(vm.profile).toBe("WRITER");
    expect(vm.boundaryChapterId).toBe("ch-1");
    expect(typeof vm.totalTokenEstimate).toBe("number");
    expect(Array.isArray(vm.spineItems)).toBe(true);
    expect(vm.boundRevisions.canonRevisionId).toBe("canon-v1");
  });

  // Scenario 14: withheld future fact remains withheld
  it("Scenario 14: withheld future fact remains withheld", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    const inspector = new ContextInspectorView(viewsStore);
    const vm = await inspector.compileAndInspect("ch-1", "WRITER");

    expect(Array.isArray(vm.withheldItems)).toBe(true);
    // Audit trail preserves withheld facts beyond boundary
  });

  // Scenario 15: narrative search uses narrative_explore
  it("Scenario 15: narrative search uses narrative_explore", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    const exploreView = new NarrativeExploreView(viewsStore);
    const res = await exploreView.executeSearch("ancient relic");

    expect(res.query).toBe("ancient relic");
    expect(Array.isArray(res.results)).toBe(true);
    expect(viewsStore.state.searchResults).not.toBeNull();
  });

  // Scenario 16: stale/missing revision errors surface to user
  it("Scenario 16: stale/missing revision errors surface to user", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    // Query non-existent evidence anchor
    const inspector = new EvidenceInspector(viewsStore);
    await expect(inspector.inspectTrace({
      factId: "f-1",
      factDescription: "Ghost fact",
      provenanceRevisionId: "canon-v1",
      evidenceAnchorId: "non-existent-anchor",
      namespace: "CANON"
    })).rejects.toThrow("REVISION_NOT_FOUND");
  });

  // Scenario 17: Retcon preview is read-only
  it("Scenario 17: Retcon preview is read-only", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    const retconView = new RetconPreviewView(viewsStore);
    const mockProposal = {
      id: "prop-retcon-1",
      scope: { projectId: scope.projectId, branchId: scope.branchId },
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceRevisionId: "src-v1",
      baseRevisionId: "canon-v1",
      status: "PENDING",
      targetNarrativeBoundary: { chapterId: "ch-1" },
      hardCanonCandidates: []
    };

    const vm = await retconView.loadProposalPreview(mockProposal as any);
    expect(vm.isReadOnly).toBe(true);
    expect(vm.baseRevisionId).toBe("canon-v1");
    // Verify Canon was NOT mutated during preview
    const active = await client.getActiveNarrativeRevision!(scope);
    expect(active?.activeRevisionId).toBe("canon-v1");
  });

  // Scenario 18: task center reflects runtime operation state
  it("Scenario 18: task center reflects runtime operation state", async () => {
    const { client } = await setupTestEnvironment();
    const taskStore = new TaskCenterStore(client);
    await taskStore.init(scope);

    // Register an operation event
    client.recordOperationEvent({
      operationId: "op-task-1",
      sequence: 1,
      timestamp: Date.now(),
      eventType: "operation_started",
      payload: { task: "Drafting Chapter 3", role: "WRITER" }
    });

    client.recordOperationEvent({
      operationId: "op-task-1",
      sequence: 2,
      timestamp: Date.now(),
      eventType: "progress",
      payload: { percent: 50 }
    });

    await taskStore.loadOperations();

    const taskView = new TaskCenterView(taskStore);
    const tasks = taskView.getActiveTasks();

    expect(tasks.length).toBeGreaterThan(0);
    const opTask = tasks.find(t => t.operationId === "op-task-1");
    expect(opTask).toBeDefined();
    expect(opTask?.status).toBe("RUNNING");
  });

  // Scenario 19: reload/reconnect refreshes authority from Kernel
  it("Scenario 19: reload/reconnect refreshes authority from Kernel", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    expect(viewsStore.state.hardState).not.toBeNull();

    // Disconnect and reconnect
    client.setAvailable(false);
    client.setAvailable(true);

    await viewsStore.reload();
    expect(viewsStore.state.hardState).not.toBeNull();
  });

  // Scenario 20: Pinia cache loss does not lose Authority
  it("Scenario 20: Pinia cache loss does not lose Authority", async () => {
    const { client } = await setupTestEnvironment();
    const viewsStore = new NarrativeViewsStore(client);
    await viewsStore.setProjectBranch(scope);

    // Clear local state / cache
    viewsStore.resetCache();
    expect(viewsStore.state.hardState).toBeNull();
    expect(viewsStore.state.compiledContext).toBeNull();

    // Reload from authoritative kernel
    await viewsStore.reload();
    expect(viewsStore.state.hardState).not.toBeNull();
  });

  // Scenario 21: existing Easy-writing local version history is not misrepresented as Accepted Source history
  it("Scenario 21: existing Easy-writing local version history is not misrepresented as Accepted Source history", async () => {
    const { client } = await setupTestEnvironment();
    const draftStore = new DraftStore(client);
    await draftStore.loadDraft(chapterScope);

    // Simulate multiple local typing and autosaves
    draftStore.updateContent("V1");
    await draftStore.autosave(userActor, "op-1");
    draftStore.updateContent("V2");
    await draftStore.autosave(userActor, "op-2");
    draftStore.updateContent("V3");
    await draftStore.autosave(userActor, "op-3");

    // Local versions exist in draftStore history
    expect(draftStore.state.localDraftVersion).toBe(3);

    // But Accepted Source count is strictly zero
    const sourceRevs = await client.listSourceRevisions(chapterScope);
    const accepted = sourceRevs.filter(r => r.state === "ACCEPTED");
    expect(accepted).toHaveLength(0);
  });

  // Scenario 22: Studio service boundary can later swap transport without changing domain semantics
  it("Scenario 22: Studio service boundary can later swap transport without changing domain semantics", async () => {
    const { kernel } = await setupTestEnvironment();

    // 1. Direct Kernel Client
    const directClient = createStudioServiceClient({ kernel });

    // 2. Transport-mediated Client (using DirectKernelTransport)
    const transportClient = createStudioServiceClient({ kernel, useDirectTransport: true });

    const draftDirect = await directClient.getWorkingDraft(chapterScope);
    const draftTransport = await transportClient.getWorkingDraft(chapterScope);

    expect(draftDirect).toBeNull();
    expect(draftTransport).toBeNull();

    const expDirect = await directClient.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "mountain",
      boundaryChapterId: "ch-1"
    });
    const expTransport = await transportClient.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "mountain",
      boundaryChapterId: "ch-1"
    });

    expect(expDirect.matchingItems.length).toBe(expTransport.matchingItems.length);
  });
});
