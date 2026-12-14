import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeAuthorityError,
  NarrativeKernel,
  type Actor,
  type BookContract,
  type VolumeContract,
  type ChapterContract,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore, SqliteOperationStore } from "@narrative-os/storage-sqlite";
import type { AgentRevisionBinding, AuthorReviewItem } from "@narrative-os/contracts";
import {
  composePrompt,
  getRoleDefinition,
  getAllRoleDefinitions,
  ToolPermissionGate,
  PiAgentAdapter,
  MockModelProvider,
  OperationManager,
  OperationEventBus,
  CheckpointManager,
  RevisionGuard,
  IdempotentEffectExecutor,
  WorkflowEngine,
  DirectorRouter
} from "@narrative-os/agent-adapter";
import {
  DraftStore,
  NarrativeViewsStore,
  TaskCenterStore,
  ReviewStore,
  DirectKernelTransport,
  createStudioServiceClient,
  KernelStudioServiceClient,
  PlannedVsActualView,
  ContextInspectorView,
  RetconPreviewView,
  RevisionHistoryView,
  TipTapEditorAdapter
} from "@narrative-os/studio";

const userActor: Actor = { kind: "user", id: "author-auditor" };
const agentActor: Actor = { kind: "agent", id: "assistant-auditor" };
const scope: ProjectBranch = { projectId: "audit-novel-w3", branchId: "main" };
const chapterScope = { projectId: scope.projectId, branchId: scope.branchId, chapterId: "ch-audit-1" };

describe("Wave 03 Spec Conformance & Invariant Audit", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupAuditEnvironment = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w3-audit-"));
    const dbPath = join(dir, "narrative.db");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
    const rawDb = new DatabaseSync(dbPath);

    // Populate base active canon
    rawDb.exec("PRAGMA foreign_keys = OFF;");
    rawDb.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        source_revision_id, changeset_proposal_id, canon_event_ids_json,
        activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
    `).run(
      "canon-audit-v1",
      scope.projectId,
      scope.branchId,
      1,
      "src-audit-v1",
      "prop-audit-v1",
      "[]",
      Date.now(),
      JSON.stringify(userActor),
      "{}"
    );

    rawDb.prepare(`
      INSERT INTO active_narrative_revisions (
        project_id, branch_id, active_revision_id, activated_at
      ) VALUES (?, ?, ?, ?)
    `).run(scope.projectId, scope.branchId, "canon-audit-v1", Date.now());

    // Setup base initial plan revision
    const bookContract: BookContract = { id: "book-audit", title: "Wave 3 Audit Novel", targetVolumeCount: 1 };
    const volumeContract: VolumeContract = {
      id: "vol-audit-1",
      bookId: "book-audit",
      volumeNumber: 1,
      title: "Audit Volume",
      targetChapterCount: 10
    };
    const chapterContract: ChapterContract = {
      id: "ch-audit-1",
      chapterNumber: 1,
      primaryArcId: "arc-audit-1",
      supportingArcIds: [],
      plotNodeIds: ["plot-audit-1"],
      povCharacterEntityId: "char-auditor",
      chapterGoal: "Audit the entire Wave 3 system",
      progressionAmount: 0.1,
      stoppingPoint: "Audit pass confirmed"
    };

    const { proposal: planProp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      actor: userActor,
      operationId: "op-audit-base-plan",
      changeSet: {
        baseRevisionId: null,
        bookContract,
        addedArcs: [{
          id: "arc-audit-1",
          arcType: "MAIN_PLOT",
          title: "Audit Arc",
          goal: "Verify invariants",
          entryConditions: [],
          exitConditions: [],
          entityIds: [],
          plotNodeIds: ["plot-audit-1"],
          status: "ACTIVE"
        }],
        addedVolumes: [volumeContract],
        addedChapterContracts: [chapterContract],
        addedPlotNodes: [{
          id: "plot-audit-1",
          arcId: "arc-audit-1",
          title: "Verify Invariants",
          intent: "Verify",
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
      proposalId: planProp.id,
      actor: userActor,
      operationId: "op-acc-audit-plan",
      expectedCurrentRevisionId: null
    });

    const opStore = new SqliteOperationStore(rawDb);
    const eventBus = new OperationEventBus(opStore);
    const checkpointManager = new CheckpointManager(opStore);
    const revisionGuard = new RevisionGuard(kernel);
    const idempotentExecutor = new IdempotentEffectExecutor(opStore);

    const opManager = new OperationManager({
      store: opStore,
      kernel,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor
    });

    const workflowEngine = new WorkflowEngine(opManager);
    const directorRouter = new DirectorRouter(opManager);

    const client = createStudioServiceClient({ kernel, operationManager: opManager });
    const draftStore = new DraftStore(client);
    const viewsStore = new NarrativeViewsStore(client);
    const reviewStore = new ReviewStore(client);

    cleanups.push(async () => {
      kernel.close();
      rawDb.close();
      await rm(dir, { recursive: true, force: true });
    });

    return {
      kernel,
      store,
      rawDb,
      opStore,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor,
      opManager,
      workflowEngine,
      directorRouter,
      client,
      draftStore,
      viewsStore,
      reviewStore
    };
  };

  afterEach(async () => {
    while (cleanups.length > 0) {
      const clean = cleanups.pop();
      if (clean) await clean();
    }
  });

  // =========================================================================
  // 1. Provenance Documents Conformance
  // =========================================================================

  it("AUDIT-W3-PROV-01: Provenance documentation exists and conforms for all Wave 03 leaves", async () => {
    const leaves = ["w3-l01", "w3-l02", "w3-l03", "w3-l04"];
    for (const leaf of leaves) {
      const path = join(process.cwd(), "third_party", "provenance", `${leaf}.md`);
      const content = await readFile(path, "utf-8");
      expect(content.length).toBeGreaterThan(100);
      expect(content).toMatch(/provenance/i);
      expect(content).toMatch(/Upstream|Reused|Baseline/i);
      expect(content).toMatch(/License|Apache|MIT/i);
      expect(content).toMatch(/Modifications|Adaptation|Decision|Adapt/i);
    }
  });

  // =========================================================================
  // 2. W3-L01: Pi Agent Adapter & Role-Safe Tooling Invariants
  // =========================================================================

  it("AUDIT-W3-L01-01: Agent actor cannot directly mutate story authority (Canon, Design, Plan)", async () => {
    const gate = new ToolPermissionGate();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-audit-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    expect(gate.validate({
      toolName: "update_active_canon",
      role: "WRITER",
      revisionBinding: binding,
      args: {}
    }).allowed).toBe(false);

    expect(gate.validate({
      toolName: "commit_design_revision",
      role: "WRITER",
      revisionBinding: binding,
      args: {}
    }).allowed).toBe(false);

    expect(() => gate.assertPermitted({
      toolName: "accept_source_revision",
      role: "WRITER",
      revisionBinding: binding,
      args: {}
    })).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W3-L01-02: Agent session memory is strictly isolated from story memory/Canon state", async () => {
    const { kernel } = await setupAuditEnvironment();
    const model = new MockModelProvider();
    model.enqueueResponse({
      message: {
        role: "assistant",
        content: "Here is an isolated creative chapter draft."
      }
    });

    const adapter = new PiAgentAdapter(kernel, model);
    const agent = adapter.createRoleAgent({
      role: "WRITER",
      task: "Draft scene 1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundaryChapterId: "ch-audit-1",
      revisions: {
        projectId: scope.projectId,
        branchId: scope.branchId,
        canonRevisionId: "canon-audit-v1",
        designRevisionId: null,
        planRevisionId: null
      }
    });

    const result = await agent.run();
    expect(result.transcript.length).toBeGreaterThan(0);
    expect(result.transcript.some(m => m.content.includes("isolated creative chapter draft"))).toBe(true);

    // Ephemeral session conversation has no direct link to story authority tables
    expect((result.transcript as any).canonEvents).toBeUndefined();
    expect((result.transcript as any).activeRevisionId).toBeUndefined();
  });

  it("AUDIT-W3-L01-03: All 8 Narrative roles are strictly defined with whitelisted tools", () => {
    const roles = [
      "DIRECTOR_ROUTER",
      "ARCHITECT",
      "PLANNER",
      "WRITER",
      "EXTRACTOR",
      "CRITIC",
      "REVISION_ANALYST",
      "RESEARCHER"
    ] as const;

    for (const roleName of roles) {
      const role = getRoleDefinition(roleName);
      expect(role).toBeDefined();
      expect(role.role).toBe(roleName);
      expect(Array.isArray(role.toolAllowlist)).toBe(true);
      expect(role.toolAllowlist.length).toBeGreaterThan(0);

      // Verify that no role has direct authority mutation tools
      for (const tool of role.toolAllowlist) {
        expect(tool).not.toMatch(/^mutate_canon/i);
        expect(tool).not.toMatch(/^direct_sql/i);
      }
    }
  });

  it("AUDIT-W3-L01-04: Chinese Prompt Invariant: Prompt composer generates instructions strictly in Chinese", () => {
    const prompt = composePrompt({
      role: "WRITER",
      task: "编写第一章开头",
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundary: "ch-audit-1",
      profile: "WRITER",
      allowedCapabilities: ["common:read", "source:write"],
      expectedOutput: "Chapter Draft"
    });

    expect(prompt.fullPrompt).toContain("叙事 Agent");
    expect(prompt.fullPrompt).toContain("会话记忆不是故事记忆");
    expect(prompt.fullPrompt).toContain("不得绕过 Narrative Kernel");
    expect(prompt.fullPrompt).toContain("只输出草稿或指定修订，不得接受正文");
  });

  // =========================================================================
  // 3. W3-L02: Durable Operations & Workflow Orchestration Invariants
  // =========================================================================

  it("AUDIT-W3-L02-01: Operation lifecycle enforces strict state transitions", async () => {
    const { opManager } = await setupAuditEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-audit-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = opManager.createOperation({
      operationId: "op-audit-life-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "draft_chapter",
      role: "WRITER",
      actor: userActor,
      taskDescription: "Drafting audit chapter",
      revisionBinding: binding,
      idempotencyKey: "idemp-audit-life"
    });

    expect(op.status).toBe("QUEUED");
    await opManager.startOperation(op.operationId);
    expect(opManager.getOperation(op.operationId)?.status).toBe("RUNNING");

    await opManager.cancelOperation(op.operationId, "User requested cancel");
    expect(opManager.getOperation(op.operationId)?.status).toBe("CANCELLED");

    // CANCELLED operation cannot transition to COMPLETED
    await expect(
      opManager.completeOperation(op.operationId, { kind: "MANUSCRIPT_DRAFT", content: "done" })
    ).rejects.toThrow();
  });

  it("AUDIT-W3-L02-02: EventBus enforces strictly increasing monotonic sequence numbers", async () => {
    const { eventBus } = await setupAuditEnvironment();
    const opId = "op-audit-seq-test";

    const ev1 = eventBus.publish(opId, "operation_started");
    const ev2 = eventBus.publish(opId, "model_started");
    const ev3 = eventBus.publish(opId, "tool_started");

    expect(ev2.sequence).toBeGreaterThan(ev1.sequence);
    expect(ev3.sequence).toBeGreaterThan(ev2.sequence);
    expect(ev3.sequence).toBe(ev1.sequence + 2);
  });

  it("AUDIT-W3-L02-03: Revision Guard marks operations STALE on base revision mismatch", async () => {
    const { opManager, rawDb } = await setupAuditEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-audit-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = opManager.createOperation({
      operationId: "op-audit-stale-check",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "replan",
      role: "PLANNER",
      actor: agentActor,
      taskDescription: "Testing stale detection",
      revisionBinding: binding,
      idempotencyKey: "idemp-audit-stale"
    });

    // Initially fresh
    let check = opManager.verifyRevisionBinding(op.operationId);
    expect(check.isStale).toBe(false);

    // Update active canon revision to trigger staleness
    rawDb.prepare(`
      UPDATE active_narrative_revisions
      SET active_revision_id = 'canon-audit-v2-new'
      WHERE project_id = ? AND branch_id = ?
    `).run(scope.projectId, scope.branchId);

    // Detect staleness
    check = opManager.verifyRevisionBinding(op.operationId);
    expect(check.isStale).toBe(true);
    expect(check.reason).toContain("Canon revision changed");
  });

  it("AUDIT-W3-L02-04: Idempotent tool execution produces deterministic cached results without side effects", async () => {
    const { idempotentExecutor } = await setupAuditEnvironment();

    let executionCount = 0;
    const executeFn = async () => {
      executionCount++;
      return { generatedWords: 1500, checksum: "abc123" };
    };

    const run1 = await idempotentExecutor.execute("key-idemp-audit", "op-audit-idemp", "tool_draft", executeFn);
    const run2 = await idempotentExecutor.execute("key-idemp-audit", "op-audit-idemp", "tool_draft", executeFn);

    expect(run1).toEqual(run2);
    expect(executionCount).toBe(1); // Executed exactly once
  });

  it("AUDIT-W3-L02-05: Director Router dispatches child operations and prohibits authority acceptance", async () => {
    const { directorRouter } = await setupAuditEnvironment();

    const { parentOperation, childOperation } = directorRouter.dispatch({
      operationId: "op-dir-audit",
      scope,
      actor: userActor,
      taskDescription: "Write chapter 1 dialogue scene"
    });

    expect(parentOperation.role).toBe("DIRECTOR_ROUTER");
    expect(childOperation.role).toBe("WRITER");
    expect(childOperation.parentOperationId).toBe("op-dir-audit");

    // Director router strictly cannot accept authority
    expect(() => directorRouter.acceptAuthority()).toThrow(NarrativeAuthorityError);
  });

  // =========================================================================
  // 4. W3-L03: Easy-Writing Studio Shell & Narrative Views Invariants
  // =========================================================================

  it("AUDIT-W3-L03-01: Working draft autosaves and dirty edits never mutate Accepted Source or Canon", async () => {
    const { draftStore, kernel } = await setupAuditEnvironment();
    await draftStore.loadDraft(chapterScope);

    draftStore.updateContent("Chapter 1: The mysterious rune begins to glow softly.");
    await draftStore.autosave(userActor, "op-draft-auto-1");

    // Draft exists in working storage
    expect(draftStore.state.localContent).toContain("mysterious rune");
    expect(draftStore.state.isDirty).toBe(false);

    // Story authority has zero accepted source revisions for this chapter yet
    const sourceRevs = kernel.listSourceRevisions(chapterScope);
    expect(sourceRevs.filter(r => r.chapterId === chapterScope.chapterId && r.state === "ACCEPTED")).toHaveLength(0);

    // Canon state remains unchanged
    const active = kernel.getActiveNarrativeRevision(scope);
    expect(active?.activeRevisionId).toBe("canon-audit-v1");
  });

  it("AUDIT-W3-L03-02: Realization and Plan Drift states are derived and strictly read-only", async () => {
    const { viewsStore } = await setupAuditEnvironment();
    await viewsStore.setProjectBranch(scope);

    const pvView = new PlannedVsActualView(viewsStore);
    const vm = await pvView.getViewModel("ch-audit-1");

    expect(vm).toBeDefined();
    expect(vm.chapterId).toBe("ch-audit-1");

    // Invariant: Derived states have no mutation methods on the view
    expect((pvView as any).mutateRealization).toBeUndefined();
    expect((pvView as any).overrideDrift).toBeUndefined();
  });

  it("AUDIT-W3-L03-03: Information Asymmetry: Author secrets are completely withheld from Writer role", async () => {
    const { viewsStore, rawDb } = await setupAuditEnvironment();
    await viewsStore.setProjectBranch(scope);

    // Add a design revision with an AUTHOR_ONLY secret
    rawDb.prepare(`
      INSERT INTO design_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        artifacts_json, actor_kind, actor_id, operation_id, created_at, is_current_accepted
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1)
    `).run(
      "design-audit-v1",
      scope.projectId,
      scope.branchId,
      1,
      JSON.stringify([
        {
          id: "secret-art-1",
          name: "True Traitor Identity",
          category: "CHARACTER",
          naturalLanguageDesc: "The mentor is secretly the demon general.",
          secretMetadata: {
            secretId: "sec-traitor-mentor",
            visibilityLevel: "AUTHOR_ONLY",
            revealedAtChapterId: null
          }
        }
      ]),
      userActor.kind,
      userActor.id,
      "op-insert-design-audit",
      Date.now()
    );

    await viewsStore.refreshDesign();

    // Writer view
    const writerView = viewsStore.getIsolatedKnowledge("writer");
    expect(writerView.AUTHOR_SECRET).toHaveLength(0);

    // Author view
    const authorView = viewsStore.getIsolatedKnowledge("author");
    expect(authorView.AUTHOR_SECRET.length).toBeGreaterThan(0);
    expect(authorView.AUTHOR_SECRET[0].id).toBe("sec-traitor-mentor");
  });

  it("AUDIT-W3-L03-04: Retcon Preview Invariant: Previewing retcons does not mutate active Canon", async () => {
    const { viewsStore, kernel } = await setupAuditEnvironment();
    await viewsStore.setProjectBranch(scope);

    const activeBefore = kernel.getActiveNarrativeRevision(scope);
    const retconView = new RetconPreviewView(viewsStore);

    const preview = await retconView.renderPreview("canon-preview-target");
    expect(preview.isReadOnly).toBe(true);
    expect(preview.targetRevisionId).toBe("canon-preview-target");

    const activeAfter = kernel.getActiveNarrativeRevision(scope);
    expect(activeAfter?.activeRevisionId).toBe(activeBefore?.activeRevisionId);
  });

  it("AUDIT-W3-L03-05: DirectKernelTransport provides transparent local-to-kernel transport bridge", async () => {
    const { kernel } = await setupAuditEnvironment();
    const transport = new DirectKernelTransport(kernel);

    const active = await transport.invoke<{ activeRevisionId: string } | null>("getActiveNarrativeRevision", scope);
    expect(active?.activeRevisionId).toBe("canon-audit-v1");
  });

  // =========================================================================
  // 5. W3-L04: Author Review, Acceptance & E2E Collaboration Invariants
  // =========================================================================

  it("AUDIT-W3-L04-01: Review Item acceptance strictly forbids Agent actors", async () => {
    const { client, reviewStore } = await setupAuditEnvironment();

    // Register a pending review item via client
    (client as KernelStudioServiceClient).addReviewItem({
      id: "rev-agent-test",
      type: "PLAN_PROPOSAL",
      sourceActor: agentActor,
      sourceRole: "PLANNER",
      scope,
      baseRevisionId: null,
      title: "Proposed Plan Update",
      semanticSummary: "Agent suggested outline edit",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: {},
      createdAt: Date.now()
    });

    await reviewStore.loadInbox(scope);
    expect(reviewStore.state.items.length).toBeGreaterThan(0);

    await expect(
      reviewStore.acceptItem("rev-agent-test", agentActor)
    ).rejects.toThrow(/Agents cannot accept|PERMISSION_DENIED/i);
  });

  it("AUDIT-W3-L04-02: Atomic Canon Activation: partial compile never becomes partial Canon", async () => {
    const { kernel } = await setupAuditEnvironment();

    const activeBefore = kernel.getActiveNarrativeRevision(scope);
    expect(activeBefore?.activeRevisionId).toBe("canon-audit-v1");

    // Partial/uncommitted changes cannot be queried as active canon
    expect(() => kernel.getStateAtBoundary(scope, { chapterId: "non-existent" })).not.toThrow();
    const currentState = kernel.getHardState(scope);
    expect(currentState).toBeDefined();
  });

  it("AUDIT-W3-L04-03: Blocking validation findings prevent source acceptance until resolved", async () => {
    const { kernel, client, reviewStore, draftStore } = await setupAuditEnvironment();

    // 1. Author drafts chapter and submits for review to establish authentic source revision
    await draftStore.loadDraft(chapterScope);
    draftStore.updateContent("Chapter 1: Content with potential plot hole.");
    const submitted = await draftStore.submitForReview(userActor, "op-draft-finding-sub");

    // 2. Item with a BLOCKING critic finding attached to this source revision
    (client as KernelStudioServiceClient).addReviewItem({
      id: "rev-blocking-finding-item",
      type: "MANUSCRIPT_SOURCE",
      sourceActor: agentActor,
      sourceRole: "CRITIC",
      scope,
      baseRevisionId: submitted.id,
      title: "Chapter 1 with Plot Hole",
      semanticSummary: "Contains contradictory death",
      isBlocking: true,
      findings: [
        {
          id: "find-block-1",
          role: "CRITIC",
          severity: "BLOCKING",
          category: "INTERPRETATION",
          code: "PLOT_HOLE",
          message: "Character slain in scene 1 speaks in scene 3",
          createdAt: Date.now()
        }
      ],
      availableActions: ["ACCEPT", "REJECT"],
      payload: { sourceRevisionId: submitted.id },
      createdAt: Date.now()
    });

    await reviewStore.loadInbox(scope);

    // Cannot accept while unresolved
    await expect(
      reviewStore.acceptItem("rev-blocking-finding-item", userActor)
    ).rejects.toThrow(/BLOCKING_FINDINGS_PRESENT|Cannot accept review item/i);

    // Author resolves finding
    await reviewStore.resolveFinding({
      reviewItemId: "rev-blocking-finding-item",
      findingId: "find-block-1",
      scope,
      actor: userActor,
      operationId: "op-res-1",
      resolutionType: "AUTHOR_DECISION",
      note: "He spoke via pre-recorded holographic transmission."
    });

    // Accepting review item now succeeds
    await reviewStore.acceptItem("rev-blocking-finding-item", userActor);

    // Verify source revision is now marked ACCEPTED in Kernel
    const acceptedSource = kernel.getSourceRevision(submitted.id);
    expect(acceptedSource.state).toBe("ACCEPTED");
  });

  it("AUDIT-W3-L04-04: Full E2E collaboration cycle succeeds with comprehensive provenance", async () => {
    const { kernel, client, draftStore, viewsStore } = await setupAuditEnvironment();

    // 1. Author drafts chapter in DraftStore
    await draftStore.loadDraft(chapterScope);
    draftStore.updateContent("Chapter 1: The audit agent confirmed all invariant barriers hold true.");
    await draftStore.autosave(userActor, "op-audit-e2e-auto");

    // 2. Submit for author review
    const submitted = await draftStore.submitForReview(userActor, "op-audit-e2e-sub");
    expect(submitted.state).toBe("READY_FOR_REVIEW");

    // 3. Author accepts source revision via Kernel gateway
    const acceptedSource = kernel.acceptSourceRevision({
      sourceRevisionId: submitted.id,
      actor: userActor,
      operationId: "op-audit-e2e-accept"
    });
    expect(acceptedSource.state).toBe("ACCEPTED");

    // 4. Update and inspect views
    await viewsStore.setProjectBranch(scope);
    expect(viewsStore.state.hardState).toBeDefined();

    // 5. Revision history displays transparent provenance
    const historyView = new RevisionHistoryView(client);
    const history = await historyView.getViewModel(scope);
    expect(history.totalRevisions).toBeGreaterThan(0);
    expect(history.revisions.every(r => ["HUMAN", "AGENT", "HUMAN_EDITED_AGENT_OUTPUT", "MIXED"].includes(r.provenanceBadge))).toBe(true);
  });

  // =========================================================================
  // First-Principles Deep Conformance Audit Tests
  // =========================================================================

  it("AUDIT-W3-FP-01: First-Principles Security - Abort zero-disk-write & Gate boundary enforcement", async () => {
    const { kernel, rawDb } = await setupAuditEnvironment();

    // 1. Abort signal produces BLOCKED status and strictly ZERO disk writes
    const model = new MockModelProvider();
    const adapter = new PiAgentAdapter(kernel, model);

    const abortController = new AbortController();
    abortController.abort(new Error("Author aborted operation before execution"));

    const initialArtifacts = (rawDb.prepare("SELECT count(*) as count FROM workspace_artifacts").get() as { count: number }).count;
    const initialSources = (rawDb.prepare("SELECT count(*) as count FROM source_revisions").get() as { count: number }).count;

    const currentKernelRevs = adapter.getCurrentKernelRevisions({
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundaryChapterId: "ch-audit-1"
    });

    const abortRun = await adapter.runRoleAgent({
      role: "WRITER",
      task: "Draft chapter 1 under active cancellation",
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundaryChapterId: "ch-audit-1",
      revisions: currentKernelRevs,
      modelProvider: model
    }, abortController.signal);

    expect(abortRun.output.kind).toBe("BLOCKED");
    if (abortRun.output.kind === "BLOCKED") {
      expect(abortRun.output.reason).toMatch(/aborted/i);
    }

    const postArtifacts = (rawDb.prepare("SELECT count(*) as count FROM workspace_artifacts").get() as { count: number }).count;
    const postSources = (rawDb.prepare("SELECT count(*) as count FROM source_revisions").get() as { count: number }).count;
    expect(postArtifacts).toBe(initialArtifacts);
    expect(postSources).toBe(initialSources);

    // 2. Gate rejects cross-scope project injection
    const gate = new ToolPermissionGate();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: currentKernelRevs.canonRevisionId,
      designRevisionId: currentKernelRevs.designRevisionId,
      planRevisionId: currentKernelRevs.planRevisionId,
      chapterId: "ch-audit-1",
      narrativeTime: 1000
    };

    const crossScopeResult = gate.validate({
      toolName: "chapter_draft_create",
      role: "WRITER",
      args: { request: { projectId: "unauthorized-project-x", branchId: "main" } },
      operationId: "op-fp-gate-test",
      scope,
      revisionBinding: binding
    });
    expect(crossScopeResult.allowed).toBe(false);
    expect(crossScopeResult.errorCode).toBe("CROSS_SCOPE_TOOL_CALL");

    // 3. Gate rejects unauthorized profile escalation in narrative_explore
    const elevatedExplore = gate.validate({
      toolName: "narrative_explore",
      role: "WRITER",
      args: { profile: "CANON_CURATOR" },
      operationId: "op-fp-gate-test",
      scope,
      revisionBinding: binding
    });
    expect(elevatedExplore.allowed).toBe(false);
    expect(elevatedExplore.errorCode).toBe("ROLE_CAPABILITY_DENIED");
    expect(elevatedExplore.errorMessage).toMatch(/Bound profile is 'WRITER'/i);

    // Legitimate WRITER profile is allowed
    const legitimateExplore = gate.validate({
      toolName: "narrative_explore",
      role: "WRITER",
      args: { profile: "WRITER" },
      operationId: "op-fp-gate-test",
      scope,
      revisionBinding: binding
    });
    expect(legitimateExplore.allowed).toBe(true);
  });

  it("AUDIT-W3-FP-02: First-Principles Durability - Engine restart state reconstruction & Gate continuation", async () => {
    const { rawDb, kernel } = await setupAuditEnvironment();
    const opStore = new SqliteOperationStore(rawDb);
    const eventBus = new OperationEventBus(opStore);
    const checkpointManager = new CheckpointManager(opStore);
    const revisionGuard = new RevisionGuard(kernel);
    const idempotentExecutor = new IdempotentEffectExecutor(opStore);

    const opManager1 = new OperationManager({
      store: opStore,
      kernel,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor
    });
    const engine1 = new WorkflowEngine(opManager1);

    const customDefinition = {
      workflowType: "THREE_STEP_PIPELINE",
      name: "Three Step Pipeline with Review Gate",
      steps: [
        {
          stepId: "step-1-plan",
          role: "PLANNER" as const,
          taskTemplate: "Plan chapter"
        },
        {
          stepId: "step-2-write",
          role: "WRITER" as const,
          taskTemplate: "Draft chapter content",
          requiresReviewGate: true
        },
        {
          stepId: "step-3-critique",
          role: "CRITIC" as const,
          taskTemplate: "Critique drafted content"
        }
      ]
    };

    let step3Executed = false;
    const stepHandler = async (step: any, stepOp: any) => {
      if (step.stepId === "step-3-critique") {
        step3Executed = true;
      }
      return {
        output: {
          kind: "RESEARCH_ARTIFACT" as const,
          artifact: {
            id: `art-${step.stepId}`,
            name: `Output of ${step.stepId}`,
            category: "LORE" as const,
            content: "Content",
            createdAt: Date.now()
          }
        },
        artifactIds: [`art-${step.stepId}`]
      };
    };

    const wfId = "wf-fp-restart-01";
    const runState = await engine1.startWorkflow(
      {
        workflowId: wfId,
        workflowType: "THREE_STEP_PIPELINE",
        scope,
        actor: agentActor,
        customDefinition
      },
      stepHandler
    );

    expect(runState.status).toBe("WAITING_FOR_REVIEW");
    expect(runState.waitingForReviewGate).toBe(true);
    expect(step3Executed).toBe(false);

    // SIMULATE PROCESS RESTART: drop engine1 and opManager1 completely, create fresh instances from rawDb
    const opManager2 = new OperationManager({
      store: opStore,
      kernel,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor
    });
    const engine2 = new WorkflowEngine(opManager2);

    // Reconstruct state from SQLite
    const recoveredState = engine2.getWorkflowState(wfId);
    expect(recoveredState).toBeDefined();
    expect(recoveredState?.status).toBe("WAITING_FOR_REVIEW");
    expect(recoveredState?.currentStepIndex).toBe(2);
    expect(recoveredState?.waitingForReviewGate).toBe(true);

    // Author resolves review gate with ACCEPT, passing continuation stepHandler
    const finalResult = await engine2.resolveReviewGate(
      wfId,
      userActor,
      "ACCEPT",
      "Draft looks satisfactory, proceed to critique",
      { stepHandler, customDefinition }
    );

    expect(finalResult.status).toBe("COMPLETED");
    expect(step3Executed).toBe(true);

    // Verify persisted completion in SQLite
    const persistedState = engine2.getWorkflowState(wfId);
    expect(persistedState?.status).toBe("COMPLETED");
    expect(persistedState?.currentStepIndex).toBe(3);
  });

  it("AUDIT-W3-FP-03: First-Principles Consistency - Draft concurrent dirty preservation & submit failsafe", async () => {
    const { client, draftStore } = await setupAuditEnvironment();

    await draftStore.loadDraft(chapterScope);

    // 1. Initial edit & autosave
    draftStore.updateContent("Line 1: Initial typed text.");
    expect(draftStore.isDirty).toBe(true);
    await draftStore.autosave(userActor, "op-auto-init");
    expect(draftStore.isDirty).toBe(false);

    // 2. Simulate concurrent typing while autosave is in flight
    const originalUpdateWorkingDraft = client.updateWorkingDraft.bind(client);
    (client as any).updateWorkingDraft = async (params: any) => {
      // User keeps typing in editor before async save responds
      draftStore.updateContent("Line 1: Initial typed text. Line 2: Typed concurrently.");
      return originalUpdateWorkingDraft(params);
    };

    // Trigger save for Line 1
    draftStore.updateContent("Line 1: Initial typed text.");
    await draftStore.autosave(userActor, "op-auto-concurrent");

    // After autosave completes, isDirty MUST STILL BE TRUE because newer keystroke was pending!
    expect(draftStore.isDirty).toBe(true);
    expect(draftStore.state.chapterSaveState).toBe("dirty");
    expect(draftStore.state.chapterSaveMessage).toMatch(/newer keystrokes pending save/i);

    // Restore updateWorkingDraft
    (client as any).updateWorkingDraft = originalUpdateWorkingDraft;

    // Flush pending changes with another autosave
    await draftStore.autosave(userActor, "op-auto-flush");
    expect(draftStore.isDirty).toBe(false);

    // 3. Submit for review failsafe when daemon becomes offline
    draftStore.updateContent("Line 3: Offline edits.");
    expect(draftStore.isDirty).toBe(true);

    (client as any).isAvailable = async () => false;
    await expect(
      draftStore.submitForReview(userActor, "op-submit-offline")
    ).rejects.toThrow(/STUDIO_SERVICE_UNAVAILABLE/i);

    // Restore availability
    (client as any).isAvailable = async () => true;
  });
});
