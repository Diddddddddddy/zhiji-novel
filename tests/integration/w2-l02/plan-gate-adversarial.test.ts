import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  detectPlanCycles,
  evaluatePlanConstraint,
  type Actor,
  type BookContract,
  type ChapterContract,
  type PlanConstraint,
  type PlotNode,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const scope: ProjectBranch = { projectId: "novel-plan-gate", branchId: "main" };

const baseBook: BookContract = {
  id: "book-test",
  title: "The Chronicles of Logic",
  premise: "A rigorous test of structured plot gates",
  theme: "Determinism",
  targetVolumes: 1,
  hardConstraints: [],
  softPreferences: []
};

describe("W2-L02 / P3: Plan Gate Adversarial & Structured Constraint Verification", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((p) => rm(p, { recursive: true, force: true })));
  });

  const setupTestEnvironment = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-plan-gate-"));
    paths.push(directory);
    const dbPath = join(directory, "authority.sqlite");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    return { kernel, store, dbPath };
  };

  describe("Structured Constraint Evaluation (Pure)", () => {
    const makeNode = (id: string, chapterNumber: number, dependencies: string[] = []): PlotNode => ({
      id,
      arcId: "arc-main",
      title: `Node ${id}`,
      intent: `Intent for ${id}`,
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: [],
      dependencies,
      unlocks: [],
      chapterPlacement: { exactChapterNumber: chapterNumber }
    });

    it("evaluates REQUIRES constraints accurately", () => {
      const constraint: PlanConstraint = {
        id: "c-req-1",
        kind: "HARD_CONSTRAINT",
        constraintType: "REQUIRES",
        description: "Node B requires Node A",
        sourceArtifactId: "node-B",
        targetArtifactId: "node-A"
      };

      const nodeA = makeNode("node-A", 1);
      const nodeB = makeNode("node-B", 2, ["node-A"]);

      // Target Node A is present in the plan and placed before node B
      const valid = evaluatePlanConstraint(constraint, [nodeA, nodeB], [], []);
      expect(valid.status).toBe("PASS");

      // Target Node A is missing from plan
      const missingTarget = evaluatePlanConstraint(constraint, [nodeB], [], []);
      expect(missingTarget.status).toBe("FAIL");
      expect(missingTarget.reason).toContain("node-A");

      // Target Node A is placed in chapter 3, AFTER node B in chapter 2
      const nodeALate = makeNode("node-A", 3);
      const invalidOrder = evaluatePlanConstraint(constraint, [nodeALate, nodeB], [], []);
      expect(invalidOrder.status).toBe("FAIL");
      expect(invalidOrder.reason).toContain("after dependent");
    });

    it("evaluates BEFORE and AFTER temporal constraints accurately", () => {
      const beforeConstraint: PlanConstraint = {
        id: "c-before-1",
        kind: "HARD_CONSTRAINT",
        constraintType: "BEFORE",
        description: "Node A must occur before Node B",
        sourceArtifactId: "node-A",
        targetArtifactId: "node-B"
      };

      const nodeA = makeNode("node-A", 1);
      const nodeB = makeNode("node-B", 2);

      // In-order: Node A in ch 1, Node B in ch 2
      const validBefore = evaluatePlanConstraint(beforeConstraint, [nodeA, nodeB], [], []);
      expect(validBefore.status).toBe("PASS");

      // Out-of-order: Node A in ch 2, Node B in ch 1
      const reversedBefore = evaluatePlanConstraint(beforeConstraint, [makeNode("node-A", 2), makeNode("node-B", 1)], [], []);
      expect(reversedBefore.status).toBe("FAIL");
      expect(reversedBefore.reason).toContain("must occur strictly before");
    });

    it("evaluates MUTUALLY_EXCLUSIVE constraints accurately", () => {
      const mutexConstraint: PlanConstraint = {
        id: "c-mutex-1",
        kind: "HARD_CONSTRAINT",
        constraintType: "MUTUALLY_EXCLUSIVE",
        description: "Node Peace cannot co-exist with Node War",
        sourceArtifactId: "node-peace",
        targetArtifactId: "node-war"
      };

      const nodePeace = makeNode("node-peace", 1);
      const nodeWar = makeNode("node-war", 1);

      // Only Peace is present
      const valid = evaluatePlanConstraint(mutexConstraint, [nodePeace], [], []);
      expect(valid.status).toBe("PASS");

      // Both Peace and War are present in plan
      const invalid = evaluatePlanConstraint(mutexConstraint, [nodePeace, nodeWar], [], []);
      expect(invalid.status).toBe("FAIL");
      expect(invalid.reason).toContain("mutually exclusive");
    });
  });

  describe("Plot Graph Cycle Detection", () => {
    const makeGraphNode = (id: string, dependencies: string[]): PlotNode => ({
      id,
      arcId: "arc-1",
      title: id,
      intent: id,
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: [],
      dependencies,
      unlocks: []
    });

    it("detects direct self-loops and complex cycles", () => {
      // Direct self-loop
      const selfLoop = [makeGraphNode("node-1", ["node-1"])];
      const cycle1 = detectPlanCycles(selfLoop);
      expect(cycle1).not.toBeNull();
      expect(cycle1).toContain("node-1");

      // 3-node cycle: A -> B -> C -> A
      const triangular = [
        makeGraphNode("node-A", ["node-C"]),
        makeGraphNode("node-B", ["node-A"]),
        makeGraphNode("node-C", ["node-B"])
      ];
      const cycle2 = detectPlanCycles(triangular);
      expect(cycle2).not.toBeNull();
      expect(cycle2?.length).toBeGreaterThanOrEqual(3);
    });

    it("accepts valid DAGs including forks and joins without false positives", () => {
      // Diamond DAG: Root -> Left, Right; Left, Right -> Merge
      const diamond = [
        makeGraphNode("root", []),
        makeGraphNode("left", ["root"]),
        makeGraphNode("right", ["root"]),
        makeGraphNode("merge", ["left", "right"])
      ];
      const result = detectPlanCycles(diamond);
      expect(result).toBeNull();
    });
  });

  describe("Integration: Cross-Revision Drift & Atomic Acceptance", () => {
    it("rejects plan proposal when plot nodes violate Design hard constraints", async () => {
      const { kernel } = await setupTestEnvironment();

      // Establish Design Rev 1 with a hard rule: Hero must survive
      const { proposal: dp1 } = kernel.design.proposeDesignChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          added: [
            {
              id: "art-hero-survival",
              domain: "CHARACTER",
              name: "Hero Survival Rule",
              naturalLanguageDesc: "Protagonist cannot perish",
              structuredPayload: {},
              constraints: [
                {
                  id: "c-hero-alive",
                  type: "HARD_CONSTRAINT",
                  description: "Hero must survive the ordeal",
                  targetDomain: "CHARACTER",
                  targetEntityId: "char-hero"
                }
              ]
            }
          ],
          updated: [],
          removed: []
        },
        actor: user,
        operationId: "op-design-survival"
      });

      kernel.design.acceptDesignProposal({
        proposalId: dp1.id,
        actor: user,
        operationId: "op-accept-survival",
        expectedCurrentRevisionId: null
      });

      // Propose Plan containing a plot node whose intent explicitly kills hero
      const lethalPlotNode: PlotNode = {
        id: "plot-climax-execution",
        arcId: "arc-main",
        title: "The Climax",
        intent: "Villain kills hero at the altar",
        preconditions: [],
        expectedEffects: [],
        requiredOutcomes: ["Hero dies in despair"],
        forbiddenOutcomes: [],
        dependencies: [],
        unlocks: []
      };

      expect(() => {
        kernel.plan.proposePlanChange({
          projectId: scope.projectId,
          branchId: scope.branchId,
          baseRevisionId: null,
          changeSet: {
            baseRevisionId: null,
            bookContract: baseBook,
            addedPlotNodes: [lethalPlotNode]
          },
          actor: user,
          operationId: "op-plan-lethal"
        });
      }).toThrowError(/failed validation/i);
    });

    it("enforces transactional drift check: rejecting plan acceptance when concurrent plan breaks assumptions", async () => {
      const { kernel } = await setupTestEnvironment();

      // 1. Initial accepted plan v1
      const { proposal: initialPlanProp } = kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          bookContract: baseBook
        },
        actor: user,
        operationId: "op-plan-init"
      });

      const planV1 = kernel.plan.acceptPlanProposal({
        proposalId: initialPlanProp.id,
        actor: user,
        operationId: "op-accept-plan-init",
        expectedCurrentRevisionId: null
      });
      expect(planV1.revisionNumber).toBe(1);

      // 2. Proposal prepared for plan v2
      const { proposal: planPropV2 } = kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: planV1.id,
        changeSet: {
          baseRevisionId: planV1.id,
          bookContract: {
            ...baseBook,
            title: "The Chronicles of Logic - Vol 2"
          }
        },
        actor: user,
        operationId: "op-plan-v2"
      });

      // 3. Stale base rejection: if another plan revision was accepted first
      const { proposal: concurrentPlanProp } = kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: planV1.id,
        changeSet: {
          baseRevisionId: planV1.id,
          bookContract: {
            ...baseBook,
            title: "Concurrent Branch Winner"
          }
        },
        actor: user,
        operationId: "op-plan-concurrent"
      });

      const concurrentV2 = kernel.plan.acceptPlanProposal({
        proposalId: concurrentPlanProp.id,
        actor: user,
        operationId: "op-accept-concurrent",
        expectedCurrentRevisionId: planV1.id
      });
      expect(concurrentV2.revisionNumber).toBe(2);

      // Attempting to accept planPropV2 with expectedCurrentRevisionId = planV1.id MUST fail
      expect(() => {
        kernel.plan.acceptPlanProposal({
          proposalId: planPropV2.id,
          actor: user,
          operationId: "op-stale-plan-accept",
          expectedCurrentRevisionId: planV1.id
        });
      }).toThrowError(/Current accepted PlanRevision is/i);

      // Current accepted plan remains concurrentV2
      const currentPlan = kernel.plan.getCurrentAcceptedPlanRevision(scope);
      expect(currentPlan?.id).toBe(concurrentV2.id);
      expect(currentPlan?.bookContract.title).toBe("Concurrent Branch Winner");
    });

    it("enqueues REALIZATION and CONTEXT_INVALIDATION derived work items upon atomic plan acceptance", async () => {
      const { kernel, store } = await setupTestEnvironment();

      const { proposal } = kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          bookContract: baseBook
        },
        actor: user,
        operationId: "op-plan-derived-check"
      });

      const accepted = kernel.plan.acceptPlanProposal({
        proposalId: proposal.id,
        actor: user,
        operationId: "op-accept-derived-check",
        expectedCurrentRevisionId: null
      });

      expect(accepted.revisionNumber).toBe(1);

      // Inspect derived work queue in storage
      const derivedItems = store.listDerivedWork(scope);
      const kinds = derivedItems.map((w) => w.kind);
      expect(kinds).toContain("REALIZATION");
      expect(kinds).toContain("CONTEXT_INVALIDATION");
    });
  });
});
