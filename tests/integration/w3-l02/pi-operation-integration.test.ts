import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore, SqliteOperationStore } from "@narrative-os/storage-sqlite";
import {
  NarrativeAuthorityError,
  type OperationEvent,
  type WorkflowDefinition
} from "@narrative-os/contracts";
import {
  OperationManager,
  OperationEventBus,
  CheckpointManager,
  RevisionGuard,
  IdempotentEffectExecutor,
  AgentOperationRunner,
  WorkflowEngine,
  PiAgentAdapter,
  MockModelProvider,
  ToolPermissionGate
} from "@narrative-os/agent-adapter";

const userActor: Actor = { kind: "user", id: "author-1" };
const agentActor: Actor = { kind: "agent", id: "agent-1" };
const scope: ProjectBranch = { projectId: "novel-pi-ops", branchId: "main" };

describe("W3-L02 Pi Agent Runtime & Durable Operation Integration", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function setupEnvironment() {
    const dir = await mkdtemp(join(tmpdir(), "narrative-pi-op-"));
    const dbPath = join(dir, "narrative.db");
    const narrativeStore = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(narrativeStore);

    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");

    // Seed base canon revision
    rawDb.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        source_revision_id, changeset_proposal_id, canon_event_ids_json,
        activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
    `).run(
      "canon-v1",
      scope.projectId,
      scope.branchId,
      1,
      "src-canon-v1",
      "prop-canon-v1",
      "[]",
      Date.now(),
      JSON.stringify(userActor),
      "{}"
    );

    rawDb.prepare(`
      INSERT INTO active_narrative_revisions (
        project_id, branch_id, active_revision_id, activated_at
      ) VALUES (?, ?, ?, ?)
    `).run(scope.projectId, scope.branchId, "canon-v1", Date.now());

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

    const gate = new ToolPermissionGate();
    const adapter = new PiAgentAdapter(kernel, gate);
    const runner = new AgentOperationRunner(manager, adapter);
    const workflowEngine = new WorkflowEngine(manager, runner);

    cleanups.push(async () => {
      kernel.close();
      rawDb.close();
      await rm(dir, { recursive: true, force: true });
    });

    return {
      kernel,
      rawDb,
      operationStore,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor,
      manager,
      adapter,
      runner,
      workflowEngine
    };
  }

  it("executes full trace: manager -> runner -> Pi adapter -> tool side-effects -> event bus -> completion", async () => {
    const env = await setupEnvironment();
    const mockModel = new MockModelProvider();

    // Turn 1: Model calls workspace_create
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "I will create a research note for the setting.",
        toolCalls: [
          {
            id: "call-art-1",
            name: "workspace_create",
            arguments: {
              projectId: scope.projectId,
              branchId: scope.branchId,
              artifactType: "RESEARCH",
              title: "World Setting: Cyberpunk Harbor",
              content: "Harbor with perpetual acid rain and neon towers."
            }
          }
        ]
      }
    });

    // Turn 2: Model finishes with conclusion
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Research completed successfully."
      }
    });

    // Capture published events via event bus
    const capturedEvents: OperationEvent[] = [];
    const unsubscribe = env.eventBus.subscribe("op-trace-1", (e) => capturedEvents.push(e));

    const result = await env.runner.runAgentOperation({
      operationId: "op-trace-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "world_research",
      role: "RESEARCHER",
      actor: agentActor,
      taskDescription: "Research the harbor setting",
      idempotencyKey: "trace-key-1",
      modelProvider: mockModel
    });

    unsubscribe();

    // 1. Verify operation status & final output
    expect(result.operation.status).toBe("COMPLETED");
    expect(result.isReused).toBe(false);
    expect(result.output.kind).toBe("RESEARCH_ARTIFACT");
    if (result.output.kind === "RESEARCH_ARTIFACT") {
      expect(result.output.artifact.title).toBe("World Setting: Cyberpunk Harbor");
    }

    // 2. Verify observable events published on event bus
    expect(capturedEvents.length).toBeGreaterThanOrEqual(4);
    const eventTypes = capturedEvents.map((e) => e.eventType);
    expect(eventTypes).toContain("operation_started");
    expect(eventTypes).toContain("model_started");
    expect(eventTypes).toContain("tool_started");
    expect(eventTypes).toContain("artifact_created");
    expect(eventTypes).toContain("tool_completed");
    expect(eventTypes).toContain("model_completed");
    expect(eventTypes).toContain("completed");

    // Monotonic sequences
    for (let i = 0; i < capturedEvents.length; i++) {
      expect(capturedEvents[i]!.sequence).toBe(i + 1);
    }

    // 3. Verify side-effect recorded in SQLite store
    const effects = env.operationStore.listIdempotentSideEffects("op-trace-1");
    expect(effects.length).toBe(1);
    expect(effects[0]!.toolName).toBe("workspace_create");
    expect(effects[0]!.status).toBe("COMMITTED");
    expect(effects[0]!.artifactId).toBeDefined();

    // 4. Verify checkpoint saved with real tool effects & artifact IDs
    const checkpoint = env.checkpointManager.getLatestCheckpoint("op-trace-1");
    expect(checkpoint).not.toBeNull();
    expect(checkpoint?.stepIndex).toBe(1);
    expect(checkpoint?.currentRole).toBe("RESEARCHER");
    expect(checkpoint?.completedToolEffectIds.length).toBe(1);
    expect(checkpoint?.generatedArtifactIds.length).toBe(1);
    expect(checkpoint?.lastDurableEventSequence).toBeGreaterThan(0);
  });

  it("handles mid-flight cancellation aborting Pi runtime and marking operation CANCELLED", async () => {
    const env = await setupEnvironment();
    const mockModel = new MockModelProvider();

    // Model attempts a tool call, during which we cancel the operation
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Starting research...",
        toolCalls: [
          {
            id: "call-cancel-1",
            name: "workspace_create",
            arguments: {
              projectId: scope.projectId,
              branchId: scope.branchId,
              title: "Draft Note",
              content: "To be cancelled"
            }
          }
        ]
      }
    });

    // Subscribe to tool_started to trigger cancellation mid-flight
    env.eventBus.subscribe("op-cancel-1", (event) => {
      if (event.eventType === "tool_started") {
        void env.manager.cancelOperation("op-cancel-1", "User cancelled mid-execution");
      }
    });

    const result = await env.runner.runAgentOperation({
      operationId: "op-cancel-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "research_cancel",
      role: "RESEARCHER",
      actor: agentActor,
      taskDescription: "Research to be cancelled",
      idempotencyKey: "cancel-key-1",
      modelProvider: mockModel
    });

    // Verify operation is marked CANCELLED
    expect(result.operation.status).toBe("CANCELLED");
    expect(result.operation.failureReason).toContain("User cancelled");

    // Attempting to resume a cancelled operation throws INVALID_STATE
    await expect(env.manager.resumeOperation("op-cancel-1")).rejects.toThrow(NarrativeAuthorityError);
  });

  it("enforces Author Review Gate and prevents agent bypass", async () => {
    const env = await setupEnvironment();
    const mockModel = new MockModelProvider();

    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Creating draft chapter.",
        toolCalls: [
          {
            id: "call-draft-1",
            name: "manuscript_patch_propose",
            arguments: {
              edits: [
                {
                  kind: "REPLACE_WHOLE",
                  content: "Rain fell incessantly on the rusted docks."
                }
              ]
            }
          }
        ]
      }
    });
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Draft completed."
      }
    });

    const result = await env.runner.runAgentOperation({
      operationId: "op-review-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "draft_chapter",
      role: "WRITER",
      actor: agentActor,
      taskDescription: "Draft chapter 1",
      idempotencyKey: "review-key-1",
      modelProvider: mockModel,
      requiresReviewGate: true
    });

    // Operation must be paused at WAITING_FOR_REVIEW
    expect(result.operation.status).toBe("WAITING_FOR_REVIEW");

    const checkpoint = env.checkpointManager.getLatestCheckpoint("op-review-1");
    expect(checkpoint?.pendingReviewState).toBeDefined();

    // Agent actor cannot release or complete review gate
    await expect(
      env.manager.completeFromReview({
        operationId: "op-review-1",
        actor: agentActor,
        decisionOperationId: "agent-dec-1"
      })
    ).rejects.toThrow(NarrativeAuthorityError);

    await expect(
      env.manager.resumeFromReview("op-review-1", agentActor)
    ).rejects.toThrow(NarrativeAuthorityError);

    // Human author successfully completes the review gate
    const completedOp = await env.manager.completeFromReview({
      operationId: "op-review-1",
      actor: userActor,
      decisionOperationId: "author-dec-1"
    });

    expect(completedOp.status).toBe("COMPLETED");
  });

  it("orchestrates multi-step workflow via WorkflowEngine and AgentOperationRunner", async () => {
    const env = await setupEnvironment();
    const mockModel = new MockModelProvider();

    // Turn for step 1 (RESEARCHER)
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Researching lore.",
        toolCalls: [
          {
            id: "wf-art-1",
            name: "workspace_create",
            arguments: {
              projectId: scope.projectId,
              branchId: scope.branchId,
              title: "Lore Artifact",
              content: "Ancient secrets revealed."
            }
          }
        ]
      }
    });
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Research step done."
      }
    });

    // Turn for step 2 (WRITER)
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Writing manuscript.",
        toolCalls: [
          {
            id: "wf-draft-1",
            name: "manuscript_patch_propose",
            arguments: {
              edits: [
                {
                  kind: "REPLACE_WHOLE",
                  content: "The story unfolds."
                }
              ]
            }
          }
        ]
      }
    });
    mockModel.enqueueResponse({
      message: {
        role: "assistant",
        content: "Draft step done."
      }
    });

    const workflowDef: WorkflowDefinition = {
      workflowType: "CUSTOM",
      name: "Two-Step Research and Write",
      steps: [
        {
          stepId: "step-res",
          role: "RESEARCHER",
          taskTemplate: "Research ancient secrets"
        },
        {
          stepId: "step-write",
          role: "WRITER",
          taskTemplate: "Draft chapter 1"
        }
      ]
    };

    // Override adapter default model provider for the workflow execution
    const runnerWithMock = new AgentOperationRunner(
      env.manager,
      new PiAgentAdapter(env.kernel, mockModel)
    );
    const engine = new WorkflowEngine(env.manager, runnerWithMock);

    const wfState = await engine.startWorkflow({
      workflowId: "wf-run-1",
      workflowType: "CUSTOM",
      scope,
      actor: userActor,
      customDefinition: workflowDef
    });

    expect(wfState.status).toBe("COMPLETED");
    expect(wfState.currentStepIndex).toBe(2);
    expect(wfState.stepOperationIds.length).toBe(2);
    expect(wfState.generatedArtifactIds.length).toBeGreaterThanOrEqual(1);

    const rootOp = env.manager.getOperation("wf-run-1");
    expect(rootOp?.status).toBe("COMPLETED");
  });
});
