import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeAuthorityError,
  NarrativeKernel,
  type Actor,
  type DesignArtifact,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const agent: Actor = { kind: "agent", id: "agent-1" };
const scope: ProjectBranch = { projectId: "novel-1", branchId: "main" };

describe("W2-L01 Creative Workspace & Design Authority", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupKernel = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-l01-"));
    const dbPath = join(dir, "narrative.db");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
    cleanups.push(async () => {
      kernel.close();
      await rm(dir, { recursive: true, force: true });
    });
    return { kernel, store, dbPath };
  };

  afterEach(async () => {
    while (cleanups.length > 0) {
      const clean = cleanups.pop();
      if (clean) await clean();
    }
  });

  it("Scenario 1: Workspace artifact creation/editing does not change Design authority", async () => {
    const { kernel } = await setupKernel();

    const artifact = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "IDEA",
      title: "Ancient Artifact Theory",
      content: "The sword contains an elemental spirit.",
      actor: user,
      operationId: "op-create-idea-1"
    });

    expect(artifact.id).toBeDefined();
    expect(artifact.state).toBe("DRAFT");

    // Edit artifact
    const updated = kernel.workspace.updateArtifact({
      id: artifact.id,
      content: "The sword contains a dragon spirit instead.",
      actor: user,
      operationId: "op-update-idea-1"
    });
    expect(updated.content).toBe("The sword contains a dragon spirit instead.");

    // Design authority must be completely empty / untouched
    const currentDesign = kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(currentDesign).toBeNull();
    const allRevisions = kernel.design.listDesignRevisions(scope);
    expect(allRevisions).toHaveLength(0);
  });

  it("Scenario 2: Two contradictory IDEA/HYPOTHESIS artifacts may coexist in Workspace", async () => {
    const { kernel } = await setupKernel();

    const ideaA = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "HYPOTHESIS",
      title: "Hero lineage A",
      content: "Hero is secretly the lost prince of the Sun Kingdom.",
      actor: user,
      operationId: "op-idea-a"
    });

    const ideaB = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "HYPOTHESIS",
      title: "Hero lineage B",
      content: "Hero is purely a peasant orphan with no royal blood.",
      actor: user,
      operationId: "op-idea-b"
    });

    const artifacts = kernel.workspace.listArtifacts(scope, { type: "HYPOTHESIS" });
    expect(artifacts).toHaveLength(2);
    expect(artifacts.map((a) => a.id)).toContain(ideaA.id);
    expect(artifacts.map((a) => a.id)).toContain(ideaB.id);
  });

  it("Scenario 3: Research reliability metadata does not make research authoritative", async () => {
    const { kernel } = await setupKernel();

    const research = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "RESEARCH",
      title: "Medieval Metallurgy",
      content: "Crucible steel could not be produced without specific clay crucibles.",
      researchSource: {
        source: "Historical Metallurgy Journal 2020",
        claim: "Crucible steel requires 1400C temperature",
        reliabilityNote: "PEER_REVIEWED_HIGH_CONFIDENCE",
        authorAnnotation: "Crucial constraint for magic blacksmithing"
      },
      actor: user,
      operationId: "op-research-1"
    });

    expect(research.researchSource?.reliabilityNote).toBe("PEER_REVIEWED_HIGH_CONFIDENCE");
    // Authority must still be null
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)).toBeNull();
  });

  it("Scenario 4: Rejected artifact remains queryable with reason/history", async () => {
    const { kernel } = await setupKernel();

    const artifact = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "IDEA",
      title: "Talking Sword",
      content: "The sword talks with a sarcastic tone.",
      actor: user,
      operationId: "op-sword-idea"
    });

    const rejected = kernel.workspace.rejectArtifact({
      id: artifact.id,
      reason: "Too cliché for a dark fantasy setting",
      actor: user,
      operationId: "op-reject-sword"
    });

    expect(rejected.state).toBe("REJECTED");
    expect(rejected.rejectionReason).toBe("Too cliché for a dark fantasy setting");

    // Queryable later
    const queried = kernel.workspace.getArtifact(artifact.id);
    expect(queried?.state).toBe("REJECTED");
    expect(queried?.rejectionReason).toBe("Too cliché for a dark fantasy setting");
  });

  it("Scenario 5: Promotion proposal retains provenance to source Workspace artifacts", async () => {
    const { kernel } = await setupKernel();

    const a1 = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "IDEA",
      title: "Magic System Core",
      content: "Mana flows like groundwater.",
      actor: user,
      operationId: "op-m1"
    });

    const a2 = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "RESEARCH",
      title: "Hydrology analogue",
      content: "Aquifers and artesian wells.",
      actor: user,
      operationId: "op-m2"
    });

    const promo = kernel.promotion.proposePromotion({
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceArtifactIds: [a1.id, a2.id],
      targetDomain: "DESIGN",
      proposedPayload: { system: "Groundwater Mana" },
      actor: user,
      operationId: "op-promo-1"
    });

    expect(promo.sourceArtifactIds).toEqual([a1.id, a2.id]);
    expect(promo.targetDomain).toBe("DESIGN");
    expect(promo.validationStatus).toBe("PENDING");
  });

  it("Scenario 6: Agent can create/propose but cannot accept Design", async () => {
    const { kernel } = await setupKernel();

    // Agent proposes design
    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "char-elena",
            domain: "CHARACTER",
            name: "Elena Vance",
            naturalLanguageDesc: "Master alchemist of the Silver Guild",
            structuredPayload: { role: "mentor", elementalAffinity: "mercury" },
            constraints: [
              {
                id: "c-1",
                type: "HARD_CONSTRAINT",
                description: "Elena cannot use fire magic",
                targetDomain: "CHARACTER"
              }
            ]
          }
        ],
        updated: [],
        removed: []
      },
      actor: agent,
      operationId: "op-agent-propose"
    });

    expect(proposal.id).toBeDefined();

    // Agent attempts to accept: MUST throw PERMISSION_DENIED
    expect(() =>
      kernel.design.acceptDesignProposal({
        proposalId: proposal.id,
        actor: agent,
        operationId: "op-agent-accept",
        expectedCurrentRevisionId: null
      })
    ).toThrowError(/human author|Agent cannot accept/);
  });

  it("Scenario 7: User acceptance creates DesignRevision v1 atomically", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "char-elena",
            domain: "CHARACTER",
            name: "Elena Vance",
            naturalLanguageDesc: "Master alchemist",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-propose-v1"
    });

    const revision = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-accept-v1",
      expectedCurrentRevisionId: null
    });

    expect(revision.revisionNumber).toBe(1);
    expect(revision.parentRevisionId).toBeNull();
    expect(revision.isCurrentAccepted).toBe(true);
    expect(revision.artifacts).toHaveLength(1);
    expect(revision.artifacts[0]!.id).toBe("char-elena");

    const current = kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(current?.id).toBe(revision.id);
  });

  it("Scenario 8: Second accepted change creates v2; v1 remains unchanged", async () => {
    const { kernel } = await setupKernel();

    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "rule-gravity",
            domain: "WORLD_RULE",
            name: "Inverted Gravity Wells",
            naturalLanguageDesc: "Certain valleys invert gravity at night",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-p1"
    });

    const v1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-acc-1",
      expectedCurrentRevisionId: null
    });

    const { proposal: p2 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: {
        baseRevisionId: v1.id,
        added: [
          {
            id: "loc-floating-spire",
            domain: "LOCATION",
            name: "The Floating Spire",
            naturalLanguageDesc: "Tower sustained by inverted gravity",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-p2"
    });

    const v2 = kernel.design.acceptDesignProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-acc-2",
      expectedCurrentRevisionId: v1.id
    });

    expect(v2.revisionNumber).toBe(2);
    expect(v2.parentRevisionId).toBe(v1.id);
    expect(v2.artifacts).toHaveLength(2);

    // Verify v1 is immutable
    const v1Reloaded = kernel.design.getDesignRevision(v1.id);
    expect(v1Reloaded?.artifacts).toHaveLength(1);
    expect(v1Reloaded?.isCurrentAccepted).toBe(false);
  });

  it("Scenario 9: Current accepted DesignRevision is deterministic", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{ id: "item-1", domain: "ITEM", name: "Amulet", naturalLanguageDesc: "Glows", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-amulet"
    });

    const rev = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-acc-amulet",
      expectedCurrentRevisionId: null
    });

    for (let i = 0; i < 5; i++) {
      const current = kernel.design.getCurrentAcceptedDesignRevision(scope);
      expect(current?.id).toBe(rev.id);
    }
  });

  it("Scenario 10: Local ChangeSet produces a new global DesignRevision with correct additions and updates", async () => {
    const { kernel } = await setupKernel();

    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          { id: "char-1", domain: "CHARACTER", name: "Bob", naturalLanguageDesc: "Smith", structuredPayload: { rank: 1 }, constraints: [] },
          { id: "char-2", domain: "CHARACTER", name: "Alice", naturalLanguageDesc: "Knight", structuredPayload: { rank: 2 }, constraints: [] }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-cs-1"
    });

    const v1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-cs-acc-1",
      expectedCurrentRevisionId: null
    });

    // Now update Bob, remove Alice, add Charlie
    const { proposal: p2 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: {
        baseRevisionId: v1.id,
        added: [{ id: "char-3", domain: "CHARACTER", name: "Charlie", naturalLanguageDesc: "Mage", structuredPayload: {}, constraints: [] }],
        updated: [{ id: "char-1", domain: "CHARACTER", name: "Bob the Master", naturalLanguageDesc: "Master Smith", structuredPayload: { rank: 5 }, constraints: [] }],
        removed: ["char-2"]
      },
      actor: user,
      operationId: "op-cs-2"
    });

    const v2 = kernel.design.acceptDesignProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-cs-acc-2",
      expectedCurrentRevisionId: v1.id
    });

    expect(v2.artifacts).toHaveLength(2);
    const char1 = v2.artifacts.find((a) => a.id === "char-1");
    expect(char1?.name).toBe("Bob the Master");
    const char2 = v2.artifacts.find((a) => a.id === "char-2");
    expect(char2).toBeUndefined();
    const char3 = v2.artifacts.find((a) => a.id === "char-3");
    expect(char3?.name).toBe("Charlie");
  });

  it("Scenario 11: Stale-base proposal cannot silently overwrite newer Design", async () => {
    const { kernel } = await setupKernel();

    // Step 1: Create v1
    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{ id: "art-1", domain: "WORLD", name: "World A", naturalLanguageDesc: "Desc", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-stale-p1"
    });
    const v1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-stale-acc-1",
      expectedCurrentRevisionId: null
    });

    // Step 2: Create v2
    const { proposal: p2 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: {
        baseRevisionId: v1.id,
        added: [{ id: "art-2", domain: "WORLD", name: "World B", naturalLanguageDesc: "Desc", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-stale-p2"
    });
    const v2 = kernel.design.acceptDesignProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-stale-acc-2",
      expectedCurrentRevisionId: v1.id
    });

    // Step 3: Attempt to create/accept a proposal whose baseRevisionId was v1 (stale)
    const { proposal: staleProposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: {
        baseRevisionId: v1.id,
        added: [{ id: "art-stale", domain: "WORLD", name: "Stale World", naturalLanguageDesc: "Desc", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-stale-p3"
    });

    // Attempting to accept with expectedCurrentRevisionId = v1 should fail with STALE_BASE_REVISION
    try {
      kernel.design.acceptDesignProposal({
        proposalId: staleProposal.id,
        actor: user,
        operationId: "op-stale-acc-3",
        expectedCurrentRevisionId: v1.id
      });
      expect.unreachable("Should have failed with STALE_BASE_REVISION");
    } catch (err: any) {
      expect(err).toBeInstanceOf(NarrativeAuthorityError);
      expect(err.code).toBe("STALE_BASE_REVISION");
    }
  });

  it("Scenario 12: Retry of the same accept operation does not duplicate DesignRevision", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{ id: "art-dup", domain: "WORLD", name: "Dup", naturalLanguageDesc: "Desc", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-dup-p"
    });

    const rev1 = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-idempotent-accept",
      expectedCurrentRevisionId: null
    });

    // Retry with the exact same operationId
    const rev2 = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-idempotent-accept",
      expectedCurrentRevisionId: null
    });

    expect(rev1.id).toBe(rev2.id);
    const all = kernel.design.listDesignRevisions(scope);
    expect(all).toHaveLength(1);
  });

  it("Scenario 13: Transaction failure leaves no partial accepted revision/current pointer", async () => {
    const { kernel } = await setupKernel();

    // Trigger validation error on proposal creation
    try {
      kernel.design.proposeDesignChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          added: [
            {
              id: "bad-art",
              domain: "NON_EXISTENT_DOMAIN" as any,
              name: "Bad",
              naturalLanguageDesc: "Bad",
              structuredPayload: {},
              constraints: []
            }
          ],
          updated: [],
          removed: []
        },
        actor: user,
        operationId: "op-invalid-proposal"
      });
      expect.unreachable("Should have failed with VALIDATION_FAILED");
    } catch (err: any) {
      expect(err).toBeInstanceOf(NarrativeAuthorityError);
      expect(err.code).toBe("VALIDATION_FAILED");
    }

    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)).toBeNull();
  });

  it("Scenario 14: Restart preserves Workspace, proposals and Design revision history", async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-restart-"));
    const dbPath = join(dir, "narrative.db");

    // Phase 1: create workspace artifact and accept design
    {
      const store1 = new SqliteNarrativeStore(dbPath);
      const kernel1 = new NarrativeKernel(store1);

      kernel1.workspace.createArtifact({
        projectId: scope.projectId,
        branchId: scope.branchId,
        type: "IDEA",
        title: "Persistent Idea",
        content: "Content",
        actor: user,
        operationId: "op-rest-1"
      });

      const { proposal } = kernel1.design.proposeDesignChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          added: [{ id: "pers-art", domain: "CUSTOM", name: "Loss & Redemption", naturalLanguageDesc: "Theme", structuredPayload: {}, constraints: [] }],
          updated: [],
          removed: []
        },
        actor: user,
        operationId: "op-rest-prop"
      });

      kernel1.design.acceptDesignProposal({
        proposalId: proposal.id,
        actor: user,
        operationId: "op-rest-acc",
        expectedCurrentRevisionId: null
      });

      kernel1.close();
    }

    // Phase 2: reopen database and verify data is fully intact
    {
      const store2 = new SqliteNarrativeStore(dbPath);
      const kernel2 = new NarrativeKernel(store2);

      const artifacts = kernel2.workspace.listArtifacts(scope);
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]!.title).toBe("Persistent Idea");

      const current = kernel2.design.getCurrentAcceptedDesignRevision(scope);
      expect(current).not.toBeNull();
      expect(current?.artifacts[0]!.name).toBe("Loss & Redemption");

      kernel2.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Scenario 15 & 16: Design artifact binding to M05 Entity ID & description changes do not change entity identity", async () => {
    const { kernel } = await setupKernel();

    // Create formal M05 Entity
    const entity = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "Arthur Pendragon",
      actor: user,
      operationId: "op-create-m05-entity",
      origin: { kind: "workspace", source: "author" }
    });

    // Create Design Artifact bound to that Entity ID
    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "design-arthur",
            domain: "CHARACTER",
            entityId: entity.id,
            name: "Arthur Pendragon",
            naturalLanguageDesc: "A young king bearing Excalibur",
            structuredPayload: { weapon: "Excalibur" },
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-design-arthur-1"
    });

    const v1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-acc-arthur-1",
      expectedCurrentRevisionId: null
    });

    expect(v1.artifacts[0]!.entityId).toBe(entity.id);

    // Update the description in Design
    const { proposal: p2 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: {
        baseRevisionId: v1.id,
        added: [],
        updated: [
          {
            id: "design-arthur",
            domain: "CHARACTER",
            entityId: entity.id,
            name: "Arthur the Once and Future King",
            naturalLanguageDesc: "An experienced, war-weary king",
            structuredPayload: { weapon: "Excalibur", status: "veteran" },
            constraints: []
          }
        ],
        removed: []
      },
      actor: user,
      operationId: "op-design-arthur-2"
    });

    const v2 = kernel.design.acceptDesignProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-acc-arthur-2",
      expectedCurrentRevisionId: v1.id
    });

    // Entity identity in M05 is unaffected and remains stable
    const m05Entity = kernel.getEntity(entity.id);
    expect(m05Entity?.id).toBe(entity.id);
    expect(m05Entity?.displayName).toBe("Arthur Pendragon");

    // Design artifact reflects updated description while preserving entity binding
    expect(v2.artifacts[0]!.name).toBe("Arthur the Once and Future King");
    expect(v2.artifacts[0]!.entityId).toBe(entity.id);
  });

  it("Scenario 17: Design secret metadata does not create Character/Reader Knowledge state", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "secret-poison",
            domain: "SECRET",
            name: "The Poisoned Goblet",
            naturalLanguageDesc: "The wine at the banquet was laced with nightshade.",
            structuredPayload: {},
            constraints: [],
            secretMetadata: {
              secretId: "sec-goblet-1",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: [],
              safeBehaviorPrompt: "Do not mention the poison until chapter 5 revelation."
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-sec-p"
    });

    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-sec-acc",
      expectedCurrentRevisionId: null
    });

    // Confirm that character and reader knowledge stores are empty
    const charKnowledge = kernel.listCharacterKnowledge(scope, "any-char");
    expect(charKnowledge).toHaveLength(0);
    const readerKnowledge = kernel.listReaderKnowledge(scope);
    expect(readerKnowledge).toHaveLength(0);
  });

  it("Scenario 18: Plan/Canon data is not mutated by Design acceptance", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{ id: "rule-1", domain: "WORLD_RULE", name: "Rule", naturalLanguageDesc: "Rule", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-rule-p"
    });

    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-rule-acc",
      expectedCurrentRevisionId: null
    });

    // Active Narrative Revision (Canon) must be null
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
    // Canon events must be empty
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);
    // Plan revisions must be empty
    expect(kernel.getCurrentAcceptedPlanRevision(scope)).toBeNull();
  });

  it("Scenario 19: Rollback creates a new forward DesignRevision; history remains immutable", async () => {
    const { kernel } = await setupKernel();

    // Create v1
    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{ id: "rule-1", domain: "WORLD_RULE", name: "Original Rule", naturalLanguageDesc: "Orig", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-rb-1"
    });
    const v1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-rb-acc-1",
      expectedCurrentRevisionId: null
    });

    // Create v2 with modified rule
    const { proposal: p2 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: {
        baseRevisionId: v1.id,
        added: [],
        updated: [{ id: "rule-1", domain: "WORLD_RULE", name: "Bad Modified Rule", naturalLanguageDesc: "Bad", structuredPayload: {}, constraints: [] }],
        removed: []
      },
      actor: user,
      operationId: "op-rb-2"
    });
    const v2 = kernel.design.acceptDesignProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-rb-acc-2",
      expectedCurrentRevisionId: v1.id
    });

    expect(v2.revisionNumber).toBe(2);

    // Rollback to v1
    const v3 = kernel.design.rollbackDesignRevision(scope, v1.id, user, "op-rb-rollback");
    expect(v3.revisionNumber).toBe(3);
    expect(v3.parentRevisionId).toBe(v2.id);
    expect(v3.artifacts[0]!.name).toBe("Original Rule");

    // History check: 3 revisions exist
    const history = kernel.design.listDesignRevisions(scope);
    expect(history).toHaveLength(3);
  });

  it("Scenario 20: Downstream read boundary returns accepted Design without exposing SQLite internals", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "faction-1",
            domain: "FACTION_ORGANIZATION",
            name: "The Iron Watch",
            naturalLanguageDesc: "Sentinels of the Northern Gate",
            structuredPayload: { members: 500 },
            constraints: [
              {
                id: "c-iron",
                type: "HARD_CONSTRAINT",
                description: "The Iron Watch must remain neutral in civil wars",
                targetDomain: "FACTION_ORGANIZATION"
              }
            ]
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-read-boundary"
    });

    const rev = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-read-acc",
      expectedCurrentRevisionId: null
    });

    const readBoundary = kernel.getReadBoundary();
    const acceptedFromReadBoundary = readBoundary.getCurrentAcceptedDesignRevision(scope);

    expect(acceptedFromReadBoundary).not.toBeNull();
    expect(acceptedFromReadBoundary?.id).toBe(rev.id);
    expect(acceptedFromReadBoundary?.artifacts[0]!.name).toBe("The Iron Watch");
    expect(Object.isFrozen(acceptedFromReadBoundary)).toBe(true);

    // Verify it is immutable (frozen)
    expect(() => {
      (acceptedFromReadBoundary as any).revisionNumber = 999;
    }).toThrow();
  });
});
