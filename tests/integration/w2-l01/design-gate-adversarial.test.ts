import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  areHardConstraintsConflicting,
  type Actor,
  type DesignArtifact,
  type DesignChangeSet,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const agent: Actor = { kind: "agent", id: "assistant-1" };
const scope: ProjectBranch = { projectId: "novel-design-gate", branchId: "main" };

describe("W2-L01 / P3: Design Gate Adversarial & Order-Independent Verification", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((p) => rm(p, { recursive: true, force: true })));
  });

  const setupTestEnvironment = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-design-gate-"));
    paths.push(directory);
    const dbPath = join(directory, "authority.sqlite");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    return { kernel, dbPath };
  };

  it("Scenario 1: Symmetric conflict detection (input order invariance)", () => {
    const constraintA = {
      id: "c-1",
      type: "HARD_CONSTRAINT" as const,
      description: "Protagonist must be a human mortal",
      targetDomain: "CHARACTER" as const,
      targetEntityId: "char-hero"
    };

    const constraintB = {
      id: "c-2",
      type: "HARD_CONSTRAINT" as const,
      description: "Protagonist cannot be a human mortal",
      targetDomain: "CHARACTER" as const,
      targetEntityId: "char-hero"
    };

    // Forward order
    const result1 = areHardConstraintsConflicting(constraintA, constraintB);
    expect(result1.conflicting).toBe(true);

    // Reversed order MUST produce the exact same conflict result
    const result2 = areHardConstraintsConflicting(constraintB, constraintA);
    expect(result2.conflicting).toBe(true);
    expect(result1.reason).toContain("Protagonist");
    expect(result2.reason).toContain("Protagonist");

    // Logical negation expressions: "hero_alive" vs "NOT hero_alive"
    const cLogicalA = {
      id: "c-3",
      type: "HARD_CONSTRAINT" as const,
      description: "Hero survival condition",
      expression: "hero_alive",
      targetDomain: "CHARACTER" as const,
      targetEntityId: "char-hero"
    };
    const cLogicalB = {
      id: "c-4",
      type: "HARD_CONSTRAINT" as const,
      description: "Hero death condition",
      expression: "NOT hero_alive",
      targetDomain: "CHARACTER" as const,
      targetEntityId: "char-hero"
    };

    expect(areHardConstraintsConflicting(cLogicalA, cLogicalB).conflicting).toBe(true);
    expect(areHardConstraintsConflicting(cLogicalB, cLogicalA).conflicting).toBe(true);
  });

  it("Scenario 2: Cross-revision conflict detection (new ChangeSet conflicts with existing base revision artifact)", async () => {
    const { kernel } = await setupTestEnvironment();

    // 1. Initial revision establishing hard rule: hero must survive
    const { proposal: p1 } = kernel.design.proposeDesignChange({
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
            naturalLanguageDesc: "Core protagonist premise",
            structuredPayload: {},
            constraints: [
              {
                id: "c-survive",
                type: "HARD_CONSTRAINT",
                description: "Hero must survive the journey",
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
      operationId: "op-design-rev1"
    });

    const rev1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-accept-rev1",
      expectedCurrentRevisionId: null
    });
    expect(rev1.revisionNumber).toBe(1);

    // 2. Proposal attempting to introduce contradicting constraint on same entity
    expect(() => {
      kernel.design.proposeDesignChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: rev1.id,
        changeSet: {
          baseRevisionId: rev1.id,
          added: [
            {
              id: "art-tragic-ending",
              domain: "PLOT",
              name: "Tragic Climax",
              naturalLanguageDesc: "Hero dies in climax",
              structuredPayload: {},
              constraints: [
                {
                  id: "c-death",
                  type: "HARD_CONSTRAINT",
                  description: "Hero must die at the gates",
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
        operationId: "op-design-conflict"
      });
    }).toThrowError(/failed validation/i);
  });

  it("Scenario 3: Atomic acceptance inside transaction rejects stale base without partial mutation", async () => {
    const { kernel } = await setupTestEnvironment();

    // Establish Rev 1
    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-world-1",
            domain: "WORLD",
            name: "World Rules",
            naturalLanguageDesc: "Magic system baseline",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-design-base1"
    });

    const rev1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-accept-base1",
      expectedCurrentRevisionId: null
    });

    // Advance to Rev 2 with another proposal
    const { proposal: p2 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: rev1.id,
      changeSet: {
        baseRevisionId: rev1.id,
        added: [
          {
            id: "art-world-2",
            domain: "WORLD",
            name: "Geography Rules",
            naturalLanguageDesc: "Continents",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-design-base2"
    });

    const rev2 = kernel.design.acceptDesignProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-accept-base2",
      expectedCurrentRevisionId: rev1.id
    });
    expect(rev2.revisionNumber).toBe(2);

    // Concurrent/stale writer trying to accept with expectedCurrentRevisionId: rev1
    expect(() => {
      kernel.design.acceptDesignProposal({
        proposalId: p2.id,
        actor: user,
        operationId: "op-stale-accept",
        expectedCurrentRevisionId: rev1.id // Stale: current is rev2
      });
    }).toThrowError(/Current accepted DesignRevision is/i);

    // Active design remains rev2
    const current = kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(current?.id).toBe(rev2.id);
  });
});
