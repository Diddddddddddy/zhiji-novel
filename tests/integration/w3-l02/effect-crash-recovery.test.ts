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
  type WorkflowDefinition
} from "@narrative-os/contracts";
import {
  OperationManager,
  OperationEventBus,
  CheckpointManager,
  RevisionGuard,
  IdempotentEffectExecutor,
  WorkflowEngine
} from "@narrative-os/agent-adapter";

const userActor: Actor = { kind: "user", id: "author-1" };
const agentActor: Actor = { kind: "agent", id: "agent-1" };
const scope: ProjectBranch = { projectId: "crash-recovery-test", branchId: "main" };

describe("W3-L02 Side Effect Crash Recovery & Idempotency Collisions", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function createTestDb() {
    const dir = await mkdtemp(join(tmpdir(), "narrative-crash-"));
    const dbPath = join(dir, "narrative.db");

    // Initialize schema
    const initNarrativeStore = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(initNarrativeStore);
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");

    // Seed canon revision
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

    kernel.close();
    rawDb.close();

    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    return { dir, dbPath };
  }

  it("recovers committed tool side-effect from store without re-executing action after crash", async () => {
    const { dbPath } = await createTestDb();

    // Process A: First run
    const rawDbA = new DatabaseSync(dbPath);
    const storeA = new SqliteOperationStore(rawDbA);
    const executorA = new IdempotentEffectExecutor(storeA);

    const actionFn = vi.fn().mockResolvedValue({ id: "art-123", title: "Original Artifact" });
    const payload = { title: "Original Artifact", content: "Some notes" };

    try {
      const resA = await executorA.execute(
        "effect-key-crash-1",
        "op-crash-1",
        "workspace_create",
        actionFn,
        payload
      );

      expect(actionFn).toHaveBeenCalledTimes(1);
      expect(resA).toEqual({ id: "art-123", title: "Original Artifact" });
    } finally {
      rawDbA.close();
    }

    // Process B: Re-open database connection B (restarted process)
    const rawDbB = new DatabaseSync(dbPath);
    const storeB = new SqliteOperationStore(rawDbB);
    const executorB = new IdempotentEffectExecutor(storeB);

    const actionFnB = vi.fn().mockResolvedValue({ id: "art-123-different", title: "Should not be called" });

    try {
      const resB = await executorB.execute(
        "effect-key-crash-1",
        "op-crash-1",
        "workspace_create",
        actionFnB,
        payload
      );

      // Action function MUST NOT be called again
      expect(actionFnB).not.toHaveBeenCalled();
      // Returned cached result matches first execution
      expect(resB).toEqual({ id: "art-123", title: "Original Artifact" });
    } finally {
      rawDbB.close();
    }
  });

  it("throws IDEMPOTENCY_KEY_COLLISION when same tool idempotency key is reused with different payload", async () => {
    const { dbPath } = await createTestDb();
    const rawDb = new DatabaseSync(dbPath);
    const store = new SqliteOperationStore(rawDb);
    const executor = new IdempotentEffectExecutor(store);

    try {
      await executor.execute(
        "collision-tool-key-1",
        "op-coll-1",
        "workspace_create",
        async () => ({ id: "art-A" }),
        { param: "valueA" }
      );

      // Same key with different payload
      await expect(
        executor.execute(
          "collision-tool-key-1",
          "op-coll-1",
          "workspace_create",
          async () => ({ id: "art-B" }),
          { param: "valueB" }
        )
      ).rejects.toThrow(NarrativeAuthorityError);

      try {
        await executor.execute(
          "collision-tool-key-1",
          "op-coll-1",
          "workspace_create",
          async () => ({ id: "art-B" }),
          { param: "valueB" }
        );
      } catch (err: any) {
        expect(err.code).toBe("IDEMPOTENCY_KEY_COLLISION");
      }
    } finally {
      rawDb.close();
    }
  });

  it("throws IDEMPOTENCY_KEY_COLLISION when same operation idempotency key is reused with mismatched parameters", async () => {
    const { dbPath } = await createTestDb();
    const rawDb = new DatabaseSync(dbPath);
    const store = new SqliteOperationStore(rawDb);
    const narrativeStore = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(narrativeStore);

    const eventBus = new OperationEventBus(store);
    const checkpointManager = new CheckpointManager(store);
    const revisionGuard = new RevisionGuard(kernel);
    const idempotentExecutor = new IdempotentEffectExecutor(store);

    const manager = new OperationManager({
      store,
      kernel,
      eventBus,
      checkpointManager,
      revisionGuard,
      idempotentExecutor
    });

    const binding = revisionGuard.getCurrentBinding(scope);

    try {
      // Create first operation
      manager.createOperation({
        operationId: "op-first",
        projectId: scope.projectId,
        branchId: scope.branchId,
        taskType: "research",
        role: "RESEARCHER",
        actor: agentActor,
        taskDescription: "Original description",
        revisionBinding: binding,
        idempotencyKey: "op-idemp-1"
      });

      // Reusing same idempotency key with identical payload returns existing operation
      const reused = manager.createOperation({
        operationId: "op-first",
        projectId: scope.projectId,
        branchId: scope.branchId,
        taskType: "research",
        role: "RESEARCHER",
        actor: agentActor,
        taskDescription: "Original description",
        revisionBinding: binding,
        idempotencyKey: "op-idemp-1"
      });
      expect(reused.operationId).toBe("op-first");

      // Reusing same idempotency key with DIFFERENT payload throws IDEMPOTENCY_KEY_COLLISION
      expect(() =>
        manager.createOperation({
          operationId: "op-second",
          projectId: scope.projectId,
          branchId: scope.branchId,
          taskType: "research",
          role: "RESEARCHER",
          actor: agentActor,
          taskDescription: "DIFFERENT description",
          revisionBinding: binding,
          idempotencyKey: "op-idemp-1"
        })
      ).toThrow(NarrativeAuthorityError);

      try {
        manager.createOperation({
          operationId: "op-second",
          projectId: scope.projectId,
          branchId: scope.branchId,
          taskType: "research",
          role: "RESEARCHER",
          actor: agentActor,
          taskDescription: "DIFFERENT description",
          revisionBinding: binding,
          idempotencyKey: "op-idemp-1"
        });
      } catch (err: any) {
        expect(err.code).toBe("IDEMPOTENCY_KEY_COLLISION");
      }
    } finally {
      kernel.close();
      rawDb.close();
    }
  });

  it("resumes multi-step workflow after simulated crash by skipping completed child step", async () => {
    const { dbPath } = await createTestDb();

    const workflowDef: WorkflowDefinition = {
      workflowType: "CUSTOM",
      name: "Resilient Two-Step",
      steps: [
        {
          stepId: "step-1-lore",
          role: "RESEARCHER",
          taskTemplate: "Research the history"
        },
        {
          stepId: "step-2-plot",
          role: "PLANNER",
          taskTemplate: "Plan the chapter outline"
        }
      ]
    };

    // Phase 1: Process 1 executes Step 1 and crashes before Step 2
    const rawDb1 = new DatabaseSync(dbPath);
    const narrativeStore1 = new SqliteNarrativeStore(dbPath);
    const kernel1 = new NarrativeKernel(narrativeStore1);
    const store1 = new SqliteOperationStore(rawDb1);
    const manager1 = new OperationManager({
      store: store1,
      kernel: kernel1,
      eventBus: new OperationEventBus(store1),
      checkpointManager: new CheckpointManager(store1),
      revisionGuard: new RevisionGuard(kernel1),
      idempotentExecutor: new IdempotentEffectExecutor(store1)
    });

    const step1Handler = vi.fn().mockImplementation(async () => {
      return {
        output: {
          kind: "RESEARCH_ARTIFACT",
          artifact: {
            id: "art-lore-1",
            projectId: scope.projectId,
            branchId: scope.branchId,
            artifactType: "RESEARCH_NOTE",
            title: "Lore 1",
            content: "Historical notes",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          }
        }
      };
    });

    const engine1 = new WorkflowEngine(manager1);
    // Execute step 1, then simulate crash at step 2
    try {
      await engine1.startWorkflow(
        {
          workflowId: "wf-crash-resume-1",
          workflowType: "CUSTOM",
          scope,
          actor: userActor,
          customDefinition: workflowDef
        },
        async (step, childOp, artifacts) => {
          if (step.stepId === "step-1-lore") {
            return step1Handler(step, childOp, artifacts);
          }
          throw new Error("Simulated crash at step 2");
        }
      );
    } catch {
      // Expected simulated crash
    }

    expect(step1Handler).toHaveBeenCalledTimes(1);

    // Verify child step 1 is marked COMPLETED in database
    const childOp1Id = "wf-crash-resume-1-step-0-step-1-lore";
    const childOp1 = store1.getOperation(childOp1Id);
    expect(childOp1?.status).toBe("COMPLETED");

    // Close process 1 connections
    kernel1.close();
    rawDb1.close();

    // Phase 2: Process 2 restarts and resumes workflow
    const rawDb2 = new DatabaseSync(dbPath);
    const narrativeStore2 = new SqliteNarrativeStore(dbPath);
    const kernel2 = new NarrativeKernel(narrativeStore2);
    const store2 = new SqliteOperationStore(rawDb2);
    const manager2 = new OperationManager({
      store: store2,
      kernel: kernel2,
      eventBus: new OperationEventBus(store2),
      checkpointManager: new CheckpointManager(store2),
      revisionGuard: new RevisionGuard(kernel2),
      idempotentExecutor: new IdempotentEffectExecutor(store2)
    });

    const step2Handler = vi.fn().mockImplementation(async () => {
      return {
        output: {
          kind: "PLAN_PROPOSAL",
          proposal: {
            id: "prop-plan-1",
            operationId: "wf-crash-resume-1-step-1-step-2-plot",
            branchId: scope.branchId,
            projectId: scope.projectId,
            planRevisionId: "plan-v1",
            summary: "Chapter outline plan",
            changes: [],
            author: userActor,
            rationale: "Outline for chapter",
            proposedAt: new Date().toISOString()
          }
        }
      };
    });

    const engine2 = new WorkflowEngine(manager2);

    try {
      // Resume workflow
      const finalState = await engine2.resumeWorkflow(
        "wf-crash-resume-1",
        async (step, childOp, artifacts) => {
          if (step.stepId === "step-1-lore") {
            step1Handler(step, childOp, artifacts);
            return { output: childOp.finalOutput! };
          }
          return step2Handler(step, childOp, artifacts);
        },
        workflowDef
      );

      // Verify step 1 handler was NOT called again in phase 2
      expect(step1Handler).toHaveBeenCalledTimes(1);
      // Verify step 2 handler was called
      expect(step2Handler).toHaveBeenCalledTimes(1);

      // Verify workflow reached COMPLETED
      expect(finalState.status).toBe("COMPLETED");
      expect(finalState.currentStepIndex).toBe(2);
    } finally {
      kernel2.close();
      rawDb2.close();
    }
  });
});
