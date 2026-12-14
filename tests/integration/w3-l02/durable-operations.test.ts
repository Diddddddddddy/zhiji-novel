import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, afterEach, vi } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore, SqliteOperationStore } from "@narrative-os/storage-sqlite";
import {
  NarrativeAuthorityError,
  type AgentRevisionBinding,
  type DesignProposal,
  type PlanProposal,
  type ReviewFinding,
  type WorkflowDefinition
} from "@narrative-os/contracts";
import {
  OperationManager,
  OperationEventBus,
  CheckpointManager,
  RevisionGuard,
  IdempotentEffectExecutor,
  WorkflowEngine,
  DirectorRouter,
  computeRevisionFingerprint,
  BUILTIN_WORKFLOWS
} from "@narrative-os/agent-adapter";

const userActor: Actor = { kind: "user", id: "author-1" };
const agentActor: Actor = { kind: "agent", id: "agent-1" };
const scope: ProjectBranch = { projectId: "novel-ops", branchId: "main" };

describe("W3-L02 Durable Operations & Workflow Orchestration", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupTestEnvironment = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w3-l02-"));
    const dbPath = join(dir, "narrative.db");
    const narrativeStore = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(narrativeStore);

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

    rawDb.prepare(`
      INSERT INTO active_narrative_revisions (
        project_id, branch_id, active_revision_id, activated_at
      ) VALUES (?, ?, ?, ?)
    `).run(scope.projectId, scope.branchId, "canon-v1", Date.now());

    // Create Operation Store using the same rawDb connection
    const operationStore = new SqliteOperationStore(rawDb);

    const eventBus = new OperationEventBus(operationStore);
    const checkpointManager = new CheckpointManager(operationStore);
    const revisionGuard = new RevisionGuard(kernel);
    const idempotentExecutor = new IdempotentEffectExecutor(operationStore);

    const manager = new OperationManager({
      store: operationStore,
      kernel,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor
    });

    const workflowEngine = new WorkflowEngine(manager);
    const directorRouter = new DirectorRouter(manager);

    cleanups.push(async () => {
      kernel.close();
      rawDb.close();
      await rm(dir, { recursive: true, force: true });
    });

    return {
      kernel,
      narrativeStore,
      rawDb,
      dbPath,
      operationStore,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor,
      manager,
      workflowEngine,
      directorRouter
    };
  };

  afterEach(async () => {
    while (cleanups.length > 0) {
      const clean = cleanups.pop();
      if (clean) await clean();
    }
  });

  // Scenario 1: operation 创建后可从磁盘恢复
  it("Scenario 1: operation created can be recovered from disk", async () => {
    const { manager, dbPath, rawDb, kernel } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = manager.createOperation({
      operationId: "op-disk-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "research_lore",
      role: "RESEARCHER",
      actor: agentActor,
      taskDescription: "Research Eldoria ancient mythology",
      chapterId: "chapter-7",
      revisionBinding: binding,
      contextFingerprint: "ctx:canon-v1:chapter-7:research",
      idempotencyKey: "idemp-op-1"
    });

    expect(op.status).toBe("QUEUED");

    // Close and open a fresh store from disk
    const freshDb = new DatabaseSync(dbPath);
    const freshStore = new SqliteOperationStore(freshDb);
    const recovered = freshStore.getOperation("op-disk-1");

    expect(recovered).not.toBeNull();
    expect(recovered?.operationId).toBe("op-disk-1");
    expect(recovered?.role).toBe("RESEARCHER");
    expect(recovered?.taskDescription).toBe("Research Eldoria ancient mythology");
    expect(recovered?.chapterId).toBe("chapter-7");
    expect(recovered?.contextFingerprint).toBe("ctx:canon-v1:chapter-7:research");
    expect(recovered?.revisionBinding.canonRevisionId).toBe("canon-v1");
    expect(recovered?.status).toBe("QUEUED");
    freshDb.close();
  });

  // Scenario 2: pause 后不再调用模型/工具
  it("Scenario 2: pause halts model and tool invocations", async () => {
    const { manager } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    manager.createOperation({
      operationId: "op-pause-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "draft_chapter",
      role: "WRITER",
      actor: agentActor,
      taskDescription: "Drafting chapter 1 scene",
      revisionBinding: binding,
      idempotencyKey: "idemp-pause-1"
    });
    await manager.startOperation("op-pause-1");

    const signal = manager.createAbortController("op-pause-1");
    expect(signal.aborted).toBe(false);

    let toolCallCount = 0;
    const executeMockTool = () => {
      if (signal.aborted) {
        throw new Error("Tool invocation aborted");
      }
      toolCallCount++;
    };

    executeMockTool();
    expect(toolCallCount).toBe(1);

    // Pause operation
    const paused = await manager.pauseOperation("op-pause-1");
    expect(paused.status).toBe("PAUSED");
    expect(signal.aborted).toBe(true);

    // Further tool calls must be halted
    expect(() => executeMockTool()).toThrow("Tool invocation aborted");
    expect(toolCallCount).toBe(1);
  });

  // Scenario 3: resume 不重复已完成 side effect
  it("Scenario 3: resume does not repeat completed side effects", async () => {
    const { manager, idempotentExecutor, checkpointManager } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = manager.createOperation({
      operationId: "op-resume-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "world_design",
      role: "ARCHITECT",
      actor: agentActor,
      taskDescription: "Design magic system rules",
      revisionBinding: binding,
      idempotencyKey: "idemp-resume-1"
    });
    await manager.startOperation(op.operationId);

    let effectExecutionCount = 0;
    const sideEffectKey = "effect-magic-artifact-1";

    const runEffect = async () => {
      return idempotentExecutor.execute(sideEffectKey, op.operationId, "create_workspace_artifact", async () => {
        effectExecutionCount++;
        return { artifactId: "art-magic-1", name: "Mana Principles" };
      });
    };

    // First execution
    const res1 = await runEffect();
    expect(effectExecutionCount).toBe(1);
    expect(res1.artifactId).toBe("art-magic-1");

    // Save checkpoint recording completion of effect
    checkpointManager.saveCheckpoint({
      operationId: op.operationId,
      stepIndex: 1,
      currentRole: "ARCHITECT",
      boundRevisionFingerprint: computeRevisionFingerprint(binding),
      completedEffects: [sideEffectKey]
    });

    // Pause and Resume
    await manager.pauseOperation(op.operationId);
    const resumed = await manager.resumeOperation(op.operationId);
    expect(resumed.status).toBe("RUNNING");

    // Re-run effect after resume - must be idempotent and not re-executed
    const res2 = await runEffect();
    expect(effectExecutionCount).toBe(1); // STILL 1
    expect(res2.artifactId).toBe("art-magic-1");
  });

  // Scenario 4: cancel 保留已持久化 provenance
  it("Scenario 4: cancel preserves already persisted provenance", async () => {
    const { manager, checkpointManager, eventBus } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = manager.createOperation({
      operationId: "op-cancel-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "drafting",
      role: "WRITER",
      actor: agentActor,
      taskDescription: "Write opening scene",
      revisionBinding: binding,
      idempotencyKey: "idemp-cancel-1"
    });
    await manager.startOperation(op.operationId);

    // Publish some progress events and checkpoint
    eventBus.publish(op.operationId, "progress", { percent: 40 });
    checkpointManager.saveCheckpoint({
      operationId: op.operationId,
      stepIndex: 1,
      currentRole: "WRITER",
      boundRevisionFingerprint: computeRevisionFingerprint(binding),
      artifacts: ["art-draft-1"]
    });

    // Cancel operation
    const cancelled = await manager.cancelOperation(op.operationId, "Author requested termination");
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.failureReason).toBe("Author requested termination");

    // Verify all history, checkpoints and events remain queryable
    const events = eventBus.replay(op.operationId);
    expect(events.length).toBeGreaterThanOrEqual(3); // started, progress, cancelled
    expect(events.some(e => e.eventType === "cancelled")).toBe(true);

    const checkpoint = checkpointManager.getLatestCheckpoint(op.operationId);
    expect(checkpoint).not.toBeNull();
    expect(checkpoint?.generatedArtifactIds).toContain("art-draft-1");
  });

  // Scenario 5: stale revision 被检测并阻止继续提交
  it("Scenario 5: stale revision is detected and blocks continuing proposals", async () => {
    const { manager, kernel, rawDb } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = manager.createOperation({
      operationId: "op-stale-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "replan",
      role: "PLANNER",
      actor: agentActor,
      taskDescription: "Adjust volume plot arc",
      revisionBinding: binding,
      idempotencyKey: "idemp-stale-1"
    });
    await manager.startOperation(op.operationId);

    // Initially fresh
    let check = manager.verifyRevisionBinding(op.operationId);
    expect(check.isStale).toBe(false);

    // Switch active narrative revision to canon-v2
    rawDb.prepare(`
      UPDATE active_narrative_revisions
      SET active_revision_id = 'canon-v2'
      WHERE project_id = ? AND branch_id = ?
    `).run(scope.projectId, scope.branchId);

    // Verify staleness is detected
    check = manager.verifyRevisionBinding(op.operationId);
    expect(check.isStale).toBe(true);
    expect(check.reason).toContain("Canon revision changed");

    // A running operation becomes durably STALE as soon as drift is verified.
    expect(manager.getOperation(op.operationId)?.status).toBe("STALE");
  });

  // Scenario 6: context revalidation 使用当前 revision
  it("Scenario 6: context revalidation retrieves current revision binding", async () => {
    const { manager, revisionGuard, rawDb } = await setupTestEnvironment();

    // Advance active narrative revision
    rawDb.prepare(`
      UPDATE active_narrative_revisions
      SET active_revision_id = 'canon-v2'
      WHERE project_id = ? AND branch_id = ?
    `).run(scope.projectId, scope.branchId);

    const revalidatedBinding = revisionGuard.getCurrentBinding(scope);
    expect(revalidatedBinding.canonRevisionId).toBe("canon-v2");
    expect(revalidatedBinding.projectId).toBe(scope.projectId);
  });

  // Scenario 7: retry 不重复 DesignProposal
  it("Scenario 7: retry does not duplicate DesignProposal", async () => {
    const { idempotentExecutor, manager } = await setupTestEnvironment();
    let proposalCreationCalls = 0;

    const opId = "op-retry-design";
    const idempotencyKey = "key-design-proposal-42";

    const createProposalAction = async (): Promise<DesignProposal> => {
      proposalCreationCalls++;
      return {
        id: "prop-design-42",
        projectId: scope.projectId,
        branchId: scope.branchId,
        proposalNumber: 1,
        baseRevisionId: null,
        actor: agentActor,
        operationId: opId,
        status: "DRAFT",
        changeSet: { baseRevisionId: null, added: [], updated: [], removed: [] },
        createdAt: Date.now()
      };
    };

    // First attempt
    const p1 = await idempotentExecutor.execute(idempotencyKey, opId, "propose_design_change", createProposalAction);
    expect(proposalCreationCalls).toBe(1);
    expect(p1.id).toBe("prop-design-42");

    // Retry with identical idempotencyKey
    const p2 = await idempotentExecutor.execute(idempotencyKey, opId, "propose_design_change", createProposalAction);
    expect(proposalCreationCalls).toBe(1); // NO extra call
    expect(p2.id).toBe(p1.id);
  });

  // Scenario 8: retry 不重复 PlanProposal
  it("Scenario 8: retry does not duplicate PlanProposal", async () => {
    const { idempotentExecutor } = await setupTestEnvironment();
    let planCalls = 0;

    const opId = "op-retry-plan";
    const idempotencyKey = "key-plan-prop-99";

    const createPlanAction = async (): Promise<PlanProposal> => {
      planCalls++;
      return {
        id: "prop-plan-99",
        projectId: scope.projectId,
        branchId: scope.branchId,
        proposalNumber: 1,
        baseRevisionId: null,
        actor: agentActor,
        operationId: opId,
        status: "DRAFT",
        changeSet: {
          baseRevisionId: null,
          addedVolumes: [],
          updatedVolumes: [],
          removedVolumeIds: [],
          addedArcs: [],
          updatedArcs: [],
          removedArcIds: [],
          addedChapterContracts: [],
          updatedChapterContracts: [],
          removedChapterIds: [],
          addedPlotNodes: [],
          updatedPlotNodes: [],
          removedPlotNodeIds: []
        },
        createdAt: Date.now()
      };
    };

    const p1 = await idempotentExecutor.execute(idempotencyKey, opId, "propose_plan_change", createPlanAction);
    expect(planCalls).toBe(1);
    expect(p1.id).toBe("prop-plan-99");

    // Retry
    const p2 = await idempotentExecutor.execute(idempotencyKey, opId, "propose_plan_change", createPlanAction);
    expect(planCalls).toBe(1);
    expect(p2.id).toBe(p1.id);
  });

  // Scenario 9: retry 不重复 Finding
  it("Scenario 9: retry does not duplicate Finding", async () => {
    const { idempotentExecutor } = await setupTestEnvironment();
    let findingCalls = 0;

    const opId = "op-retry-finding";
    const idempotencyKey = "key-finding-101";

    const createFindingAction = async (): Promise<ReviewFinding> => {
      findingCalls++;
      return {
        id: "finding-101",
        role: "CRITIC",
        severity: "WARNING",
        category: "CONTINUITY",
        message: "Character sword was in armory but used in courtyard",
        createdAt: Date.now()
      };
    };

    const f1 = await idempotentExecutor.execute(idempotencyKey, opId, "report_finding", createFindingAction);
    expect(findingCalls).toBe(1);
    expect(f1.id).toBe("finding-101");

    // Retry
    const f2 = await idempotentExecutor.execute(idempotencyKey, opId, "report_finding", createFindingAction);
    expect(findingCalls).toBe(1);
    expect(f2.id).toBe("finding-101");
  });

  // Scenario 10: checkpoint 恢复从正确 workflow step 开始
  it("Scenario 10: checkpoint recovery resumes from the correct workflow step", async () => {
    const { checkpointManager, manager } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const wfId = "wf-checkpoint-rec";
    manager.createOperation({
      operationId: wfId,
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "PLAN_WRITE_CRITIQUE",
      role: "PLANNER",
      actor: agentActor,
      taskDescription: "Multi-step pipeline",
      revisionBinding: binding,
      idempotencyKey: "idemp-chk-wf"
    });

    // Save checkpoint at step 2
    checkpointManager.saveCheckpoint({
      operationId: wfId,
      stepIndex: 2,
      currentRole: "WRITER",
      boundRevisionFingerprint: computeRevisionFingerprint(binding),
      artifacts: ["art-plan-ch1", "art-draft-ch1"],
      completedEffects: ["step-0-done", "step-1-done"]
    });

    const checkpoint = checkpointManager.getLatestCheckpoint(wfId);
    expect(checkpoint).not.toBeNull();
    expect(checkpoint?.stepIndex).toBe(2);
    expect(checkpoint?.currentRole).toBe("WRITER");
    expect(checkpoint?.completedToolEffectIds).toContain("step-1-done");
    expect(checkpoint?.generatedArtifactIds).toContain("art-draft-ch1");
  });

  // Scenario 11: crash 后 operation 可恢复或明确失败
  it("Scenario 11: operation is recoverable or explicitly fails after process crash", async () => {
    const { manager, dbPath, rawDb, kernel } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    manager.createOperation({
      operationId: "op-crash-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "analysis",
      role: "REVISION_ANALYST",
      actor: agentActor,
      taskDescription: "Analyzing canon continuity",
      revisionBinding: binding,
      idempotencyKey: "idemp-crash-1"
    });

    // Simulate crash and fresh start
    const freshDb = new DatabaseSync(dbPath);
    const freshStore = new SqliteOperationStore(freshDb);
    const freshManager = new OperationManager({
      store: freshStore,
      kernel
    });

    const op = freshManager.getOperation("op-crash-1");
    expect(op).not.toBeNull();
    expect(op?.status).toBe("QUEUED");

    // Can be cleanly failed or resumed
    const failed = await freshManager.failOperation("op-crash-1", "PROCESS_CRASH_RECOVERY_REQUIRED");
    expect(failed.status).toBe("FAILED");
    expect(failed.failureReason).toBe("PROCESS_CRASH_RECOVERY_REQUIRED");
    freshDb.close();
  });

  // Scenario 12: Operation Event sequence 单调
  it("Scenario 12: Operation Event sequence numbers are strictly monotonic", async () => {
    const { eventBus } = await setupTestEnvironment();
    const opId = "op-seq-test";

    const ev1 = eventBus.publish(opId, "operation_started");
    const ev2 = eventBus.publish(opId, "model_started");
    const ev3 = eventBus.publish(opId, "tool_started");
    const ev4 = eventBus.publish(opId, "tool_completed");
    const ev5 = eventBus.publish(opId, "completed");

    expect(ev1.sequence).toBe(1);
    expect(ev2.sequence).toBe(2);
    expect(ev3.sequence).toBe(3);
    expect(ev4.sequence).toBe(4);
    expect(ev5.sequence).toBe(5);

    const replayed = eventBus.replay(opId);
    expect(replayed.map(e => e.sequence)).toEqual([1, 2, 3, 4, 5]);
  });

  // Scenario 13: 断线后可按 sequence 补读事件
  it("Scenario 13: client can catch up events by sequence after disconnect", async () => {
    const { eventBus } = await setupTestEnvironment();
    const opId = "op-disconnect-test";

    for (let i = 1; i <= 6; i++) {
      eventBus.publish(opId, "progress", { step: i });
    }

    // Client received up to sequence 3 before disconnect, now catches up after sequence 3
    const catchupEvents = eventBus.replay(opId, 3);
    expect(catchupEvents).toHaveLength(3);
    expect(catchupEvents[0]?.sequence).toBe(4);
    expect(catchupEvents[1]?.sequence).toBe(5);
    expect(catchupEvents[2]?.sequence).toBe(6);
  });

  // Scenario 14: Director 只能路由，不能接受 Authority
  it("Scenario 14: Director can only route and cannot accept Story Authority", async () => {
    const { directorRouter } = await setupTestEnvironment();

    // 1. Director correctly routes tasks
    const routeResearch = directorRouter.route("Inquire about ancient dragon lore");
    expect(routeResearch.targetRole).toBe("RESEARCHER");

    const routeDraft = directorRouter.route("Write dialogue for chapter 2");
    expect(routeDraft.targetRole).toBe("WRITER");

    const routeDrift = directorRouter.route("Assess realization drift in arc 1");
    expect(routeDrift.targetRole).toBe("REVISION_ANALYST");

    // 2. Director cannot accept authority
    expect(() => directorRouter.acceptAuthority()).toThrow(NarrativeAuthorityError);
    expect(() => directorRouter.acceptAuthority()).toThrow("cannot accept story authority");
  });

  // Scenario 15: child operation provenance 正确
  it("Scenario 15: child operation maintains correct parent provenance", async () => {
    const { directorRouter, manager } = await setupTestEnvironment();

    const { parentOperation, childOperation } = directorRouter.dispatch({
      operationId: "op-parent-dir",
      scope,
      actor: userActor,
      taskDescription: "Draft protagonist meeting in tavern"
    });

    expect(parentOperation.role).toBe("DIRECTOR_ROUTER");
    expect(childOperation.parentOperationId).toBe("op-parent-dir");
    expect(childOperation.role).toBe("WRITER");

    const savedChild = manager.getOperation(childOperation.operationId);
    expect(savedChild?.parentOperationId).toBe("op-parent-dir");
  });

  // Scenario 16: 同 branch 多只读任务可并行
  it("Scenario 16: multiple read-only tasks on the same branch can run in parallel", async () => {
    const { manager } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op1 = manager.createOperation({
      operationId: "op-ro-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "research",
      role: "RESEARCHER",
      actor: agentActor,
      taskDescription: "Analyze factions",
      revisionBinding: binding,
      idempotencyKey: "idemp-ro-1"
    });

    const op2 = manager.createOperation({
      operationId: "op-ro-2",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "continuity_check",
      role: "CRITIC",
      actor: agentActor,
      taskDescription: "Inspect character timeline",
      revisionBinding: binding,
      idempotencyKey: "idemp-ro-2"
    });
    await Promise.all([
      manager.startOperation(op1.operationId),
      manager.startOperation(op2.operationId)
    ]);

    // Execute concurrently
    const [res1, res2] = await Promise.all([
      manager.completeOperation(op1.operationId, {
        kind: "RESEARCH_ARTIFACT",
        artifact: {
          id: "art-1",
          name: "Faction Survey",
          category: "LORE",
          content: "Rebels active in North",
          createdAt: Date.now()
        }
      }),
      manager.completeOperation(op2.operationId, {
        kind: "REVIEW_FINDING",
        finding: {
          id: "f-1",
          role: "CRITIC",
          severity: "INFO",
          category: "TIMELINE",
          message: "Timeline consistent",
          createdAt: Date.now()
        }
      })
    ]);

    expect(res1.status).toBe("COMPLETED");
    expect(res2.status).toBe("COMPLETED");
  });

  // Scenario 17: 同 branch Authority acceptance 仍由 Kernel 串行保护
  it("Scenario 17: authority acceptance on branch is strictly serialized by Kernel", async () => {
    const { kernel } = await setupTestEnvironment();

    // Kernel accepts source revision only with proper serial authorization
    expect(() => {
      kernel.acceptSourceRevision({
        sourceRevisionId: "non-existent-src",
        actor: agentActor, // Agent cannot accept source revision
        operationId: "op-accept-fail"
      });
    }).toThrow();
  });

  // Scenario 18: Operation Lane 不被误当 Narrative Branch
  it("Scenario 18: Operation Lane is a runtime construct and never treated as a narrative branch", async () => {
    const { manager, kernel } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = manager.createOperation({
      operationId: "lane-fast-track-99",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "lane_task",
      role: "WRITER",
      actor: agentActor,
      taskDescription: "Fast track writing lane",
      revisionBinding: binding,
      idempotencyKey: "idemp-lane-99"
    });

    // Narrative branch remains 'main'
    expect(op.branchId).toBe("main");
    expect(op.operationId).toBe("lane-fast-track-99");

    // The kernel branch is not modified or polluted by operation id
    const activeNarrative = kernel.getActiveNarrativeRevision(scope);
    expect(activeNarrative?.branchId).toBe("main");
  });

  // Scenario 19: WAITING_FOR_REVIEW reload 后仍存在
  it("Scenario 19: WAITING_FOR_REVIEW status and review state survive reload", async () => {
    const { manager, dbPath, rawDb, kernel } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };

    const op = manager.createOperation({
      operationId: "op-review-persist",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "chapter_review",
      role: "REVISION_ANALYST",
      actor: agentActor,
      taskDescription: "Review proposed chapter 3 draft",
      revisionBinding: binding,
      idempotencyKey: "idemp-rev-p"
    });
    await manager.startOperation(op.operationId);

    await manager.setWaitingForReview(op.operationId, {
      proposalId: "prop-review-3",
      requiresAuthorDecision: true
    });

    // Reload from fresh database handle
    const freshDb = new DatabaseSync(dbPath);
    const freshStore = new SqliteOperationStore(freshDb);
    const reloaded = freshStore.getOperation(op.operationId);
    expect(reloaded?.status).toBe("WAITING_FOR_REVIEW");

    const checkpoint = freshStore.getLatestCheckpoint(op.operationId);
    expect(checkpoint?.pendingReviewState).toEqual({
      proposalId: "prop-review-3",
      requiresAuthorDecision: true
    });
    freshDb.close();
  });

  // Scenario 20: 完整 workflow 不绕过 Author Gate
  it("Scenario 20: complete workflow cannot bypass Author Review Gate", async () => {
    const { workflowEngine } = await setupTestEnvironment();

    const wfState = await workflowEngine.startWorkflow(
      {
        workflowId: "wf-author-gate",
        workflowType: "RESEARCH_TO_ARCHITECT",
        scope,
        actor: userActor
      },
      async (step, stepOp, prevArtifacts) => {
        if (step.role === "RESEARCHER") {
          return {
            output: {
              kind: "RESEARCH_ARTIFACT",
              artifact: {
                id: "art-research-output",
                name: "Ancient Magic System",
                category: "LORE",
                content: "Mana flows from celestial leylines",
                createdAt: Date.now()
              }
            },
            artifactIds: ["art-research-output"]
          };
        } else {
          return {
            output: {
              kind: "DESIGN_PROPOSAL",
              proposal: {
                id: "prop-arch-output",
                projectId: scope.projectId,
                branchId: scope.branchId,
                proposalNumber: 1,
                baseRevisionId: null,
                actor: agentActor,
                operationId: stepOp.operationId,
                status: "DRAFT",
                changeSet: { baseRevisionId: null, added: [], updated: [], removed: [] },
                createdAt: Date.now()
              }
            },
            artifactIds: ["prop-arch-output"]
          };
        }
      }
    );

    // Step 2 has requiresReviewGate: true -> Workflow stops at WAITING_FOR_REVIEW
    expect(wfState.status).toBe("WAITING_FOR_REVIEW");
    expect(wfState.waitingForReviewGate).toBe(true);

    // Agent actor cannot resolve or bypass Author Gate
    await expect(
      workflowEngine.resolveReviewGate(wfState.workflowId, agentActor, "ACCEPT")
    ).rejects.toThrow("human author approval required");

    // Author (user actor) accepts
    const resolved = await workflowEngine.resolveReviewGate(
      wfState.workflowId,
      userActor,
      "ACCEPT",
      "Design proposal looks great, proceed."
    );

    expect(resolved.status).toBe("COMPLETED");
    expect(resolved.waitingForReviewGate).toBe(false);
  });

  it("Regression: pausing a running workflow prevents the next step", async () => {
    const { manager, workflowEngine } = await setupTestEnvironment();
    const executed: string[] = [];
    const state = await workflowEngine.startWorkflow({
      workflowId: "wf-pause-boundary", workflowType: "RESEARCH_TO_ARCHITECT", scope, actor: userActor
    }, async (step) => {
      executed.push(step.stepId);
      if (executed.length === 1) {
        expect(manager.getOperation("wf-pause-boundary")?.status).toBe("RUNNING");
        await manager.pauseOperation("wf-pause-boundary");
      }
      return { output: { kind: "ROUTING_DECISION", decision: { decisionId: step.stepId, operationId: "wf-pause-boundary", chosenRole: "ARCHITECT", nextTask: "Review research", rationale: "Continue after resume" } } };
    });
    expect(executed).toEqual(["step-research"]);
    expect(state.status).toBe("PAUSED");
    expect(manager.getOperation(state.workflowId)?.status).toBe("PAUSED");
  });

  it("Regression: revision change between workflow steps blocks continuation", async () => {
    const { rawDb, manager, workflowEngine } = await setupTestEnvironment();
    const executed: string[] = [];
    const state = await workflowEngine.startWorkflow({
      workflowId: "wf-revision-boundary", workflowType: "RESEARCH_TO_ARCHITECT", scope, actor: userActor
    }, async (step) => {
      executed.push(step.stepId);
      rawDb.prepare("UPDATE active_narrative_revisions SET active_revision_id = ? WHERE project_id = ? AND branch_id = ?")
        .run("canon-v2", scope.projectId, scope.branchId);
      return { output: { kind: "ROUTING_DECISION", decision: { decisionId: step.stepId, operationId: "wf-revision-boundary", chosenRole: "ARCHITECT", nextTask: "Review research", rationale: "Based on canon-v1" } } };
    });
    expect(executed).toEqual(["step-research"]);
    expect(state.status).toBe("STALE");
    expect(manager.getOperation(state.workflowId)?.status).toBe("STALE");
  });

  it("Regression: ordinary resume cannot bypass a persisted author gate", async () => {
    const { manager, workflowEngine } = await setupTestEnvironment();
    const state = await workflowEngine.startWorkflow({
      workflowId: "wf-resume-gate", workflowType: "RESEARCH_TO_ARCHITECT", scope, actor: userActor
    }, async (step) => ({ output: { kind: "ROUTING_DECISION", decision: { decisionId: step.stepId, operationId: "wf-resume-gate", chosenRole: "ARCHITECT", nextTask: "Review research", rationale: "Review required" } } }));
    const recovered = new WorkflowEngine(manager);
    let called = false;
    await expect(recovered.resumeWorkflow(state.workflowId, async () => {
      called = true;
      return { output: { kind: "BLOCKED", reason: "Unexpected execution", requirements: "Author approval" } };
    })).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(called).toBe(false);
    expect(manager.getOperation(state.workflowId)?.status).toBe("WAITING_FOR_REVIEW");
  });

  it("Regression: persisted root status is RUNNING while a workflow step executes", async () => {
    const { manager, workflowEngine } = await setupTestEnvironment();
    let observedStatus: string | undefined;
    await workflowEngine.startWorkflow({
      workflowId: "wf-running-truth", workflowType: "RESEARCH_TO_ARCHITECT", scope, actor: userActor
    }, async (step) => {
      observedStatus ??= manager.getOperation("wf-running-truth")?.status;
      return { output: { kind: "ROUTING_DECISION", decision: { decisionId: step.stepId, operationId: "wf-running-truth", chosenRole: "ARCHITECT", nextTask: "Continue", rationale: "Observe durable status" } } };
    });
    expect(observedStatus).toBe("RUNNING");
  });

  it("Regression: pausing during a step does not commit that child as completed", async () => {
    const { manager, checkpointManager, workflowEngine } = await setupTestEnvironment();
    const state = await workflowEngine.startWorkflow({
      workflowId: "wf-pause-in-flight", workflowType: "RESEARCH_TO_ARCHITECT", scope, actor: userActor
    }, async (step) => {
      await manager.pauseOperation("wf-pause-in-flight");
      return { output: { kind: "ROUTING_DECISION", decision: { decisionId: step.stepId, operationId: "wf-pause-in-flight", chosenRole: "ARCHITECT", nextTask: "Must not commit", rationale: "Root paused" } } };
    });
    expect(state.status).toBe("PAUSED");
    expect(manager.getOperation("wf-pause-in-flight-step-0-step-research")?.status).not.toBe("COMPLETED");
    expect(checkpointManager.getLatestCheckpoint("wf-pause-in-flight")).toBeNull();
  });

  it("Regression: revision drift during a step does not commit stale child output", async () => {
    const { rawDb, manager, checkpointManager, workflowEngine } = await setupTestEnvironment();
    const state = await workflowEngine.startWorkflow({
      workflowId: "wf-stale-in-flight", workflowType: "RESEARCH_TO_ARCHITECT", scope, actor: userActor
    }, async (step) => {
      rawDb.prepare("UPDATE active_narrative_revisions SET active_revision_id = ? WHERE project_id = ? AND branch_id = ?")
        .run("canon-v2", scope.projectId, scope.branchId);
      return { output: { kind: "ROUTING_DECISION", decision: { decisionId: step.stepId, operationId: "wf-stale-in-flight", chosenRole: "ARCHITECT", nextTask: "Must not commit", rationale: "Old canon" } } };
    });
    expect(state.status).toBe("STALE");
    expect(manager.getOperation("wf-stale-in-flight-step-0-step-research")?.status).not.toBe("COMPLETED");
    expect(checkpointManager.getLatestCheckpoint("wf-stale-in-flight")).toBeNull();
  });

  it("Regression: only an author can release a persisted review gate", async () => {
    const { manager } = await setupTestEnvironment();
    const op = manager.createOperation({
      operationId: "op-direct-review-resume", ...scope, taskType: "review", role: "CRITIC", actor: agentActor,
      taskDescription: "Await author", revisionBinding: manager.revisionGuard.getCurrentBinding(scope), idempotencyKey: "idemp-direct-review-resume"
    });
    await manager.startOperation(op.operationId);
    await manager.setWaitingForReview(op.operationId, { requiresAuthorDecision: true });
    await expect((manager.resumeFromReview as any)(op.operationId, agentActor)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(manager.getOperation(op.operationId)?.status).toBe("WAITING_FOR_REVIEW");
  });

  it.each([
    ["QUEUED", "completeOperation"],
    ["PAUSED", "completeOperation"],
    ["STALE", "completeOperation"],
    ["COMPLETED", "markOperationStale"],
    ["CANCELLED", "setWaitingForReview"],
    ["FAILED", "pauseOperation"],
    ["WAITING_FOR_REVIEW", "resumeOperation"]
  ] as const)("rejects illegal %s transition through %s without changing state", async (sourceStatus, method) => {
    const { manager } = await setupTestEnvironment();
    const operationId = `op-illegal-${sourceStatus}-${method}`;
    manager.createOperation({
      operationId, ...scope, taskType: "state-test", role: "CRITIC", actor: agentActor,
      taskDescription: "Validate state transition", revisionBinding: manager.revisionGuard.getCurrentBinding(scope),
      idempotencyKey: `idemp-${operationId}`
    });

    if (sourceStatus !== "QUEUED") {
      await manager.startOperation(operationId);
    }
    if (sourceStatus === "PAUSED") await manager.pauseOperation(operationId);
    if (sourceStatus === "STALE") await manager.markOperationStale(operationId, "test");
    if (sourceStatus === "COMPLETED") await manager.completeOperation(operationId);
    if (sourceStatus === "CANCELLED") await manager.cancelOperation(operationId);
    if (sourceStatus === "FAILED") await manager.failOperation(operationId, "test");
    if (sourceStatus === "WAITING_FOR_REVIEW") await manager.setWaitingForReview(operationId);

    const action = method === "completeOperation"
      ? manager.completeOperation(operationId)
      : method === "markOperationStale"
        ? manager.markOperationStale(operationId, "illegal")
        : method === "setWaitingForReview"
          ? manager.setWaitingForReview(operationId)
          : method === "pauseOperation"
            ? manager.pauseOperation(operationId)
            : manager.resumeOperation(operationId);
    await expect(action).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(manager.getOperation(operationId)?.status).toBe(sourceStatus);
  });

  it("publishes operation_started only for the durable QUEUED to RUNNING transition", async () => {
    const { manager, eventBus } = await setupTestEnvironment();
    const operationId = "op-single-started-event";
    manager.createOperation({
      operationId, ...scope, taskType: "event-test", role: "CRITIC", actor: agentActor,
      taskDescription: "Validate event semantics", revisionBinding: manager.revisionGuard.getCurrentBinding(scope),
      idempotencyKey: `idemp-${operationId}`
    });
    expect(eventBus.replay(operationId).filter(event => event.eventType === "operation_started")).toHaveLength(0);
    await manager.startOperation(operationId);
    await manager.startOperation(operationId);
    expect(eventBus.replay(operationId).filter(event => event.eventType === "operation_started")).toHaveLength(1);
  });

  it("executes workflow handlers only while root and child operations are RUNNING", async () => {
    const { manager, workflowEngine, eventBus } = await setupTestEnvironment();
    let observedRoot: string | undefined;
    let observedChild: string | undefined;
    const result = await workflowEngine.startWorkflow({
      workflowId: "wf-running-root-child", workflowType: "CUSTOM", scope, actor: userActor,
      customDefinition: { workflowType: "CUSTOM", name: "One step", steps: [{ stepId: "only", role: "CRITIC", taskTemplate: "Inspect" }] }
    }, async (_step, child) => {
      observedRoot = manager.getOperation("wf-running-root-child")?.status;
      observedChild = manager.getOperation(child.operationId)?.status;
      return { output: { kind: "BLOCKED", reason: "none", requirements: "none" } };
    });
    expect(result.status).toBe("COMPLETED");
    expect(observedRoot).toBe("RUNNING");
    expect(observedChild).toBe("RUNNING");
    for (const id of ["wf-running-root-child", "wf-running-root-child-step-0-only"]) {
      expect(eventBus.replay(id).filter(event => event.eventType === "operation_started")).toHaveLength(1);
    }
  });

  // Regression: terminal operations are immutable runtime facts. A later cancel
  // request must be rejected instead of rewriting COMPLETED to CANCELLED.
  it("Scenario 21: a completed operation cannot be cancelled", async () => {
    const { manager } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };
    const op = manager.createOperation({
      operationId: "op-terminal-cancel",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "research",
      role: "RESEARCHER",
      actor: agentActor,
      taskDescription: "Create research artifact",
      revisionBinding: binding,
      idempotencyKey: "idemp-terminal-cancel"
    });

    await manager.startOperation(op.operationId);
    await manager.completeOperation(op.operationId);
    await expect(manager.cancelOperation(op.operationId)).rejects.toThrow("INVALID_STATE");
    expect(manager.getOperation(op.operationId)?.status).toBe("COMPLETED");
  });

  // Regression: resolveReviewGate(ACCEPT) must NOT bypass remaining workflow steps
  // If steps remain, a stepHandler must be provided to continue execution; otherwise reject with INVALID_STATE
  it("Scenario 22: resolveReviewGate(ACCEPT) requires stepHandler and cannot bypass remaining workflow steps", async () => {
    const { manager, workflowEngine, eventBus } = await setupTestEnvironment();
    const executedSteps: string[] = [];
    const customDef: WorkflowDefinition = {
      workflowType: "TWO_STEP_WITH_MID_GATE",
      name: "Two-step workflow with intermediate review gate",
      steps: [
        {
          stepId: "step-1",
          role: "RESEARCHER",
          taskTemplate: "Initial investigation",
          requiresReviewGate: true
        },
        {
          stepId: "step-2",
          role: "ARCHITECT",
          taskTemplate: "Follow-up architecture"
        }
      ]
    };

    const initialResult = await workflowEngine.startWorkflow(
      {
        workflowId: "wf-mid-gate-bypass-check",
        workflowType: "TWO_STEP_WITH_MID_GATE",
        scope,
        actor: userActor,
        customDefinition: customDef
      },
      async (step) => {
        executedSteps.push(step.stepId);
        return { output: {
          kind: "ROUTING_DECISION",
          decision: {
            decisionId: step.stepId,
            operationId: "wf-mid-gate-bypass-check",
            chosenRole: "ARCHITECT",
            nextTask: "Analyze mid-step",
            rationale: "Requires review gate"
          }
        } };
      }
    );

    expect(initialResult.status).toBe("WAITING_FOR_REVIEW");
    expect(initialResult.currentStepIndex).toBe(1);
    expect(manager.getOperation("wf-mid-gate-bypass-check")?.status).toBe("WAITING_FOR_REVIEW");
    const stateBeforeInvalidAccept = workflowEngine.getWorkflowState("wf-mid-gate-bypass-check");
    const eventsBeforeInvalidAccept = eventBus.replay("wf-mid-gate-bypass-check");

    // Attempt to accept review gate without providing stepHandler
    await expect(
      workflowEngine.resolveReviewGate(
        "wf-mid-gate-bypass-check",
        userActor,
        "ACCEPT",
        "Author blindly accepting mid-gate without step handler",
        { customDefinition: customDef }
      )
    ).rejects.toMatchObject({
      code: "INVALID_INPUT"
    });

    // Root operation must still be WAITING_FOR_REVIEW, not prematurely COMPLETED
    expect(manager.getOperation("wf-mid-gate-bypass-check")?.status).toBe("WAITING_FOR_REVIEW");
    expect(workflowEngine.getWorkflowState("wf-mid-gate-bypass-check")).toEqual(stateBeforeInvalidAccept);
    expect(executedSteps).toEqual(["step-1"]);
    expect(eventBus.replay("wf-mid-gate-bypass-check")).toEqual(eventsBeforeInvalidAccept);
    expect(eventsBeforeInvalidAccept.filter(event => event.eventType === "resumed" || event.eventType === "completed")).toHaveLength(0);

    // Now accept with stepHandler, allowing the workflow to execute the second step to completion
    const finalResult = await workflowEngine.resolveReviewGate(
      "wf-mid-gate-bypass-check",
      userActor,
      "ACCEPT",
      "Author accepted with handler",
      {
        customDefinition: customDef,
        stepHandler: async (step) => {
          executedSteps.push(step.stepId);
          return {
            output: {
              kind: "ROUTING_DECISION",
              decision: {
                decisionId: step.stepId,
                operationId: "wf-mid-gate-bypass-check",
                chosenRole: "ARCHITECT",
                nextTask: "Done",
                rationale: "Completed second step"
              }
            }
          };
        }
      }
    );

    expect(executedSteps).toEqual(["step-1", "step-2"]);
    expect(finalResult.status).toBe("COMPLETED");
    expect(finalResult.currentStepIndex).toBe(2);
    expect(manager.getOperation("wf-mid-gate-bypass-check")?.status).toBe("COMPLETED");
  });

  // Regression: status and recovery checkpoint are committed atomically.
  it("Scenario 23: setWaitingForReview fails atomically if checkpoint persistence fails", async () => {
    const { manager, checkpointManager, eventBus, dbPath } = await setupTestEnvironment();
    const binding: AgentRevisionBinding = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: null,
      planRevisionId: null
    };
    const op = manager.createOperation({
      operationId: "op-checkpoint-fail",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "research",
      role: "RESEARCHER",
      actor: agentActor,
      taskDescription: "Create research artifact",
      revisionBinding: binding,
      idempotencyKey: "idemp-checkpoint-fail"
    });

    await manager.startOperation(op.operationId);
    expect(manager.getOperation(op.operationId)?.status).toBe("RUNNING");

    const checkpointBefore = checkpointManager.getLatestCheckpoint(op.operationId);
    const spy = vi.spyOn(checkpointManager, "saveCheckpointRecord").mockImplementationOnce(() => {
      throw new Error("Disk I/O error during checkpoint saving");
    });

    await expect(
      manager.setWaitingForReview(op.operationId, { step: 1 })
    ).rejects.toThrow("Disk I/O error during checkpoint saving");

    // The operation must NOT have transitioned to WAITING_FOR_REVIEW
    expect(manager.getOperation(op.operationId)?.status).toBe("RUNNING");
    expect(checkpointManager.getLatestCheckpoint(op.operationId)).toEqual(checkpointBefore);
    expect(eventBus.replay(op.operationId).filter(event => event.eventType === "waiting_for_review")).toHaveLength(0);
    const freshDb = new DatabaseSync(dbPath);
    const freshStore = new SqliteOperationStore(freshDb);
    expect(freshStore.getOperation(op.operationId)?.status).toBe("RUNNING");
    expect(freshStore.getLatestCheckpoint(op.operationId)).toEqual(checkpointBefore);
    freshDb.close();

    spy.mockRestore();

    // With checkpoint saving restored, setWaitingForReview succeeds and status transitions
    const waitingOp = await manager.setWaitingForReview(op.operationId, { step: 1 });
    expect(waitingOp.status).toBe("WAITING_FOR_REVIEW");
    expect(manager.getOperation(op.operationId)?.status).toBe("WAITING_FOR_REVIEW");
  });

  it("Scenario 24: setWaitingForReview rolls back checkpoint when status persistence fails", async () => {
    const { manager, operationStore, checkpointManager, eventBus } = await setupTestEnvironment();
    const op = manager.createOperation({
      operationId: "op-status-fail", ...scope, taskType: "review", role: "CRITIC", actor: agentActor,
      taskDescription: "Inject status failure", revisionBinding: manager.revisionGuard.getCurrentBinding(scope),
      idempotencyKey: "idemp-status-fail"
    });
    await manager.startOperation(op.operationId);
    vi.spyOn(operationStore, "updateOperationStatus").mockImplementationOnce(() => {
      throw new Error("status persistence failed");
    });

    await expect(manager.setWaitingForReview(op.operationId, { gate: "author" })).rejects.toThrow("status persistence failed");
    expect(manager.getOperation(op.operationId)?.status).toBe("RUNNING");
    expect(checkpointManager.getLatestCheckpoint(op.operationId)).toBeNull();
    expect(eventBus.replay(op.operationId).filter(event => event.eventType === "waiting_for_review")).toHaveLength(0);
  });

  it("Scenario 25: a later review checkpoint preserves workflow progress and resumes only remaining steps", async () => {
    const { manager, workflowEngine, operationStore, kernel } = await setupTestEnvironment();
    const definition: WorkflowDefinition = {
      workflowType: "THREE_STEP_CHECKPOINT",
      name: "Three step checkpoint workflow",
      steps: [
        { stepId: "step-1", role: "RESEARCHER", taskTemplate: "First" },
        { stepId: "step-2", role: "ARCHITECT", taskTemplate: "Second", requiresReviewGate: true },
        { stepId: "step-3", role: "WRITER", taskTemplate: "Third" }
      ]
    };
    const initialSteps: string[] = [];
    const waiting = await workflowEngine.startWorkflow({
      workflowId: "wf-review-checkpoint-progress", workflowType: definition.workflowType, scope, actor: userActor,
      customDefinition: definition
    }, async (step) => {
      initialSteps.push(step.stepId);
      return {
        output: { kind: "BLOCKED", reason: step.stepId, requirements: "author" },
        artifactIds: [`artifact-${step.stepId}`]
      };
    });
    expect(waiting.currentStepIndex).toBe(2);
    const checkpoint = manager.checkpointManager.getLatestCheckpoint(waiting.workflowId);
    expect(checkpoint?.stepIndex).toBe(2);
    expect(checkpoint?.completedToolEffectIds).toEqual([
      "wf-review-checkpoint-progress-step-0-step-1",
      "wf-review-checkpoint-progress-step-1-step-2"
    ]);
    expect(checkpoint?.generatedArtifactIds).toEqual(["artifact-step-1", "artifact-step-2"]);
    expect(checkpoint?.pendingReviewState).toMatchObject({ completedStepId: "step-2" });

    const recoveredManager = new OperationManager({ store: operationStore, kernel });
    const recoveredEngine = new WorkflowEngine(recoveredManager);
    expect(recoveredEngine.getWorkflowState(waiting.workflowId)?.currentStepIndex).toBe(2);
    const resumedSteps: string[] = [];
    const completed = await recoveredEngine.resolveReviewGate(waiting.workflowId, userActor, "ACCEPT", "Continue", {
      customDefinition: definition,
      stepHandler: async (step) => {
        resumedSteps.push(step.stepId);
        return { output: { kind: "BLOCKED", reason: step.stepId, requirements: "done" } };
      }
    });
    expect(initialSteps).toEqual(["step-1", "step-2"]);
    expect(resumedSteps).toEqual(["step-3"]);
    expect(completed.status).toBe("COMPLETED");
  });

  it("Scenario 26: checkpoint created at fixed timestamp deterministically replaces earlier same-step checkpoint via INSERT OR REPLACE", async () => {
    const { checkpointManager, rawDb } = await setupTestEnvironment();
    const fixedNow = 1700000000000;
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(fixedNow);

    try {
      // 1. First checkpoint at step 0 without review state
      const cp1 = checkpointManager.saveCheckpoint({
        operationId: "op-fixed-time",
        stepIndex: 0,
        currentRole: "RESEARCHER",
        boundRevisionFingerprint: "fp-1",
        reviewState: undefined
      });

      expect(cp1.checkpointId).toBe(`chk-op-fixed-time-0-${fixedNow}`);
      expect(cp1.createdAt).toBe(fixedNow);
      expect(dateSpy).toHaveBeenCalledTimes(1);

      // 2. Second checkpoint in the exact same millisecond at step 0 with review state
      const cp2 = checkpointManager.saveCheckpoint({
        operationId: "op-fixed-time",
        stepIndex: 0,
        currentRole: "RESEARCHER",
        boundRevisionFingerprint: "fp-1",
        reviewState: { pendingDecision: "AUTHOR_APPROVAL_REQUIRED" }
      });

      expect(cp2.checkpointId).toBe(cp1.checkpointId);
      expect(cp2.createdAt).toBe(fixedNow);
      expect(dateSpy).toHaveBeenCalledTimes(2);

      // 3. getLatestCheckpoint deterministically returns the updated checkpoint with pendingReviewState
      const latest = checkpointManager.getLatestCheckpoint("op-fixed-time");
      expect(latest).not.toBeNull();
      expect(latest?.checkpointId).toBe(`chk-op-fixed-time-0-${fixedNow}`);
      expect(latest?.createdAt).toBe(fixedNow);
      expect(latest?.pendingReviewState).toEqual({ pendingDecision: "AUTHOR_APPROVAL_REQUIRED" });

      // 4. In SQLite, INSERT OR REPLACE ensured exactly 1 row exists, eliminating tie-break ambiguity
      const rows = rawDb.prepare(
        "SELECT count(*) as count FROM operation_checkpoints WHERE operation_id = ?"
      ).get("op-fixed-time") as { count: number };
      expect(rows.count).toBe(1);
    } finally {
      dateSpy.mockRestore();
    }
  });
});
