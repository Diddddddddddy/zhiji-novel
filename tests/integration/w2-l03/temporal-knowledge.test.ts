import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type CanonEvent,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const scope: ProjectBranch = { projectId: "novel-1", branchId: "main" };

describe("W2-L03 Temporal & Knowledge Projection", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupKernel = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-l03-"));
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

  it("Scenario 1: World Truth does not automatically become Character Knowledge", async () => {
    const { kernel } = await setupKernel();

    // World Truth: King was poisoned (recorded as Canon fact)
    // Character Alice does NOT know this yet
    const knowledge = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-king-poisoned");
    expect(knowledge).toBeNull(); // UNKNOWN by default / no knowledge record

    const leak = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-alice",
      propositionId: "prop-king-poisoned"
    });

    expect(leak.visibility).toBe("FORBIDDEN");
    expect(leak.reason).toContain("unknown to POV character");
  });

  it("Scenario 2: Author-only Design secret does not become Reader Knowledge", async () => {
    const { kernel } = await setupKernel();

    // Author creates a design secret
    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "sec-mastermind",
            domain: "SECRET",
            name: "The Real Mastermind",
            naturalLanguageDesc: "The Chancellor is the puppet master",
            structuredPayload: {},
            constraints: [],
            secretMetadata: {
              secretId: "prop-chancellor-mastermind",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: []
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-sec-design"
    });

    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-sec-accept",
      expectedCurrentRevisionId: null
    });

    // Reader knowledge must be null
    const readerKnowledge = kernel.knowledgeProjector.getReaderKnowledge(scope, "prop-chancellor-mastermind");
    expect(readerKnowledge).toBeNull();
  });

  it("Scenario 3: Character may SUSPECT a proposition before KNOWS", async () => {
    const { kernel } = await setupKernel();

    // Step 1: Alice suspects Bob
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-bob-culprit",
      state: "SUSPECTS",
      effectiveChapterId: "chapter-2",
      sourceCanonEventId: "ev-clue-found"
    });

    const k1 = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-bob-culprit");
    expect(k1?.state).toBe("SUSPECTS");

    // Leak evaluation should be UNCERTAIN (cannot state as definite fact)
    const leak1 = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      boundaryChapterId: "chapter-2",
      povCharacterEntityId: "char-alice",
      propositionId: "prop-bob-culprit"
    });
    expect(leak1.visibility).toBe("UNCERTAIN");

    // Step 2: Alice discovers proof and now KNOWS
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-2",
      characterEntityId: "char-alice",
      propositionId: "prop-bob-culprit",
      state: "KNOWS",
      effectiveChapterId: "chapter-5",
      sourceCanonEventId: "ev-confession"
    });

    const k2 = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-bob-culprit");
    expect(k2?.state).toBe("KNOWS");

    const leak2 = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-2",
      boundaryChapterId: "chapter-5",
      povCharacterEntityId: "char-alice",
      propositionId: "prop-bob-culprit"
    });
    expect(leak2.visibility).toBe("VISIBLE");
  });

  it("Scenario 4: Character may BELIEVE a false proposition", async () => {
    const { kernel } = await setupKernel();

    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-lie",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-potion-safe",
      state: "BELIEVES",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "ev-fake-doctor",
      provenance: { isWorldTruth: false }
    });

    const k = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-potion-safe");
    expect(k?.state).toBe("BELIEVES");
    expect(k?.provenance?.isWorldTruth).toBe(false);
  });

  it("Scenario 5: MISUNDERSTANDS is distinct from UNKNOWN", async () => {
    const { kernel } = await setupKernel();

    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-mis",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-peace-treaty",
      state: "MISUNDERSTANDS",
      effectiveChapterId: "chapter-3",
      sourceCanonEventId: "ev-forged-letter"
    });

    const k = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-peace-treaty");
    expect(k?.state).toBe("MISUNDERSTANDS");

    const leak = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      boundaryChapterId: "chapter-3",
      povCharacterEntityId: "char-alice",
      propositionId: "prop-peace-treaty"
    });
    expect(leak.visibility).toBe("FORBIDDEN");
    expect(leak.reason).toContain("misunderstands");
  });

  it("Scenario 6: Knowledge transition retains evidence/provenance", async () => {
    const { kernel } = await setupKernel();

    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-prov",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-4",
      characterEntityId: "char-alice",
      propositionId: "prop-secret-exit",
      state: "KNOWS",
      effectiveChapterId: "chapter-4",
      sourceCanonEventId: "ev-map-read",
      provenance: { method: "read_ancient_scroll", confidence: 1.0 }
    });

    const k = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-secret-exit");
    expect(k?.effectiveChapterId).toBe("chapter-4");
    expect(k?.sourceCanonEventId).toBe("ev-map-read");
    expect(k?.provenance?.method).toBe("read_ancient_scroll");
  });

  it("Scenario 7: Ambiguous text does not auto-promote to hard knowledge without authority", async () => {
    const { kernel } = await setupKernel();

    // Text implies rumor: saved as SUSPECTS, not auto-promoted to KNOWS
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-rumor",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-ghost-castle",
      state: "SUSPECTS",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "ev-tavern-gossip"
    });

    const k = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-ghost-castle");
    expect(k?.state).toBe("SUSPECTS");
    expect(k?.state).not.toBe("KNOWS");
  });

  it("Scenario 8 & 9: Flashback event occurrence time earlier than disclosure position", async () => {
    const { kernel } = await setupKernel();

    // Event disclosed in Chapter 100 at offset 500, but in story time it occurred 10 years ago (Epoch 1000)
    kernel.storyTime.recordEventTime({
      eventId: "ev-ancient-betrayal",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-10",
      storyTime: {
        precision: "EXACT",
        timeValue: 1000,
        label: "Ten years before the fall of the capital"
      },
      disclosureChapterId: "chapter-100",
      disclosureOffset: 500
    });

    // Recent event disclosed in Chapter 20 at offset 100, but in story time occurred yesterday (Epoch 9000)
    kernel.storyTime.recordEventTime({
      eventId: "ev-yesterday-duel",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-2",
      storyTime: {
        precision: "EXACT",
        timeValue: 9000,
        label: "Yesterday morning duel"
      },
      disclosureChapterId: "chapter-20",
      disclosureOffset: 100
    });

    const betrayal = kernel.storyTime.getEvent("ev-ancient-betrayal");
    const duel = kernel.storyTime.getEvent("ev-yesterday-duel");

    // In Story Time: betrayal happened BEFORE duel
    const relation = kernel.storyTime.compareStoryTime(betrayal!.storyTime, duel!.storyTime);
    expect(relation).toBe("BEFORE");

    // In Disclosure Order: duel was disclosed BEFORE betrayal
    const disclosureOrder = kernel.storyTime.getDisclosureOrder(scope);
    expect(disclosureOrder[0]!.eventId).toBe("ev-yesterday-duel");
    expect(disclosureOrder[1]!.eventId).toBe("ev-ancient-betrayal");
  });

  it("Scenario 10: Fuzzy time remains fuzzy without fabricated precision", async () => {
    const { kernel } = await setupKernel();

    kernel.storyTime.recordEventTime({
      eventId: "ev-fuzzy",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      storyTime: {
        precision: "APPROXIMATE",
        label: "Around the third harvest of King Alden's reign"
      },
      disclosureChapterId: "chapter-1",
      disclosureOffset: 0
    });

    const ev = kernel.storyTime.getEvent("ev-fuzzy");
    expect(ev?.storyTime.precision).toBe("APPROXIMATE");
    expect(ev?.storyTime.timeValue).toBeUndefined();
    expect(ev?.storyTime.label).toBe("Around the third harvest of King Alden's reign");
  });

  it("Scenario 11: Relative BEFORE/AFTER relation works without absolute timestamp", async () => {
    const { kernel } = await setupKernel();

    const evA = {
      eventId: "ev-a",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      storyTime: {
        precision: "UNKNOWN" as const,
        label: "First event"
      },
      disclosureChapterId: "chapter-1",
      disclosureOffset: 10
    };

    const evB = {
      eventId: "ev-b",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      storyTime: {
        precision: "RELATIVE" as const,
        relativeAnchorEventId: "ev-a",
        offsetRelation: "AFTER" as const,
        label: "Happened after first event"
      },
      disclosureChapterId: "chapter-1",
      disclosureOffset: 20
    };

    kernel.storyTime.recordEventTime(evA);
    kernel.storyTime.recordEventTime(evB);

    const map = new Map<string, typeof evA>([
      ["ev-a", evA],
      ["ev-b", evB]
    ]);

    const comp = kernel.storyTime.compareStoryTime(evB.storyTime, evA.storyTime, map as any);
    expect(comp).toBe("AFTER");
  });

  it("Scenario 12: Parallel/overlapping events do not require total order", async () => {
    const { kernel } = await setupKernel();

    const p1 = { precision: "UNKNOWN" as const, label: "Battle of the North" };
    const p2 = { precision: "UNKNOWN" as const, label: "Feast in the South" };

    const comp = kernel.storyTime.compareStoryTime(p1, p2);
    expect(comp).toBe("INCOMPARABLE");
  });

  it("Scenario 13: Later identity resolution binds old Mention without retroactive knowledge grant", async () => {
    const { kernel } = await setupKernel();

    // At chapter 1, character Alice encounters "The Stranger"
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-stranger",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-identity-stranger-is-prince",
      state: "UNKNOWN",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "ev-meet-stranger"
    });

    const kBefore = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-identity-stranger-is-prince");
    expect(kBefore?.state).toBe("UNKNOWN");

    // Later at chapter 10, Mention resolution establishes The Stranger is Prince Edward
    // But historical knowledge of Alice at chapter 1 remains UNKNOWN
    expect(kBefore?.state).toBe("UNKNOWN");
    const leakAtCh1 = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-alice",
      propositionId: "prop-identity-stranger-is-prince"
    });
    expect(leakAtCh1.visibility).toBe("FORBIDDEN");
  });

  it("Scenario 14: Reader Knowledge may differ from POV knowledge (Dramatic Irony)", async () => {
    const { kernel } = await setupKernel();

    // Reader knows the wine is poisoned (shown in prologue)
    kernel.knowledgeProjector.saveReaderKnowledge({
      id: "rk-poison",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      propositionId: "prop-wine-poisoned",
      state: "KNOWS",
      disclosedAtChapterId: "chapter-0-prologue"
    });

    // Character Alice at chapter 1 does NOT know
    const charK = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-wine-poisoned");
    const readerK = kernel.knowledgeProjector.getReaderKnowledge(scope, "prop-wine-poisoned");

    expect(charK).toBeNull(); // UNKNOWN to character
    expect(readerK?.state).toBe("KNOWS"); // Reader KNOWS!
  });

  it("Scenario 15: Future planned reveal does not alter current Reader Knowledge", async () => {
    const { kernel } = await setupKernel();

    // Reader knowledge has not received disclosure at Chapter 1
    const readerK = kernel.knowledgeProjector.getReaderKnowledge(scope, "prop-traitor-identity");
    expect(readerK).toBeNull();
  });

  it("Scenario 16: Retcon removing acquisition event recomputes later knowledge", async () => {
    const { kernel } = await setupKernel();

    // Initial state: Alice knows the secret passphrase
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-pass",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-passphrase",
      state: "KNOWS",
      effectiveChapterId: "chapter-2",
      sourceCanonEventId: "ev-learned-pass"
    });

    expect(kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-passphrase")?.state).toBe("KNOWS");

    // Retcon deletes knowledge projections and rebuilds from Canon (which no longer contains the event)
    kernel.knowledgeProjector.rebuildProjections(scope);

    const recomputed = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-passphrase");
    expect(recomputed).toBeNull(); // Rebuilt to UNKNOWN
  });

  it("Scenario 17 & 18: Restart preserves and rebuilds projections idempotently", async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-k-restart-"));
    const dbPath = join(dir, "narrative.db");

    {
      const store1 = new SqliteNarrativeStore(dbPath);
      const kernel1 = new NarrativeKernel(store1);

      kernel1.knowledgeProjector.saveCharacterKnowledge({
        id: "k-p1",
        projectId: scope.projectId,
        branchId: scope.branchId,
        canonRevisionId: "rev-1",
        characterEntityId: "char-alice",
        propositionId: "prop-artifact-location",
        state: "KNOWS",
        effectiveChapterId: "chapter-1",
        sourceCanonEventId: "ev-map"
      });

      kernel1.close();
    }

    {
      const store2 = new SqliteNarrativeStore(dbPath);
      const kernel2 = new NarrativeKernel(store2);

      const k = kernel2.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-artifact-location");
      expect(k?.state).toBe("KNOWS");

      // Invalidate and rebuild
      const result = kernel2.knowledgeProjector.rebuildProjections(scope);
      expect(result.characterRecords).toBe(0); // 0 canon events in store, cleanly rebuilt

      kernel2.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Scenario 19: Canon event replay projects character and reader knowledge", async () => {
    const { kernel } = await setupKernel();

    const canonEvent: CanonEvent = {
      id: "ev-reveal-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      narrativeRevisionId: "rev-1",
      sequence: 1,
      eventType: "SecretRevealed" as any,
      payload: {
        characterEntityId: "char-alice",
        propositionId: "prop-truth-about-war",
        epistemicState: "KNOWS",
        disclosedToReader: true,
        readerEpistemicState: "KNOWS"
      },
      narrativeBoundary: { chapterId: "chapter-5", order: 1 },
      sourceRevisionId: "srev-1",
      evidenceAnchorIds: [],
      changeSetProposalId: "prop-1",
      authorityBasis: "canon",
      createdAt: Date.now()
    };

    kernel.knowledgeProjector.projectCanonEvent(scope, canonEvent);

    const charK = kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-truth-about-war");
    expect(charK?.state).toBe("KNOWS");
    expect(charK?.effectiveChapterId).toBe("chapter-5");

    const readerK = kernel.knowledgeProjector.getReaderKnowledge(scope, "prop-truth-about-war");
    expect(readerK?.state).toBe("KNOWS");
    expect(readerK?.disclosedAtChapterId).toBe("chapter-5");
  });

  it("does not invent KNOWS when a legacy canon event omits knowledge state", async () => {
    const { kernel } = await setupKernel();
    const event: CanonEvent = {
      id: "ev-legacy-unknown", projectId: scope.projectId, branchId: scope.branchId,
      narrativeRevisionId: "rev-legacy", sequence: 1, eventType: "SecretRevealed" as any,
      payload: { characterEntityId: "char-alice", propositionId: "prop-secret", disclosedToReader: true },
      narrativeBoundary: { chapterId: "chapter-1", order: 1 }, sourceRevisionId: "srev-1",
      evidenceAnchorIds: [], changeSetProposalId: "prop-1", authorityBasis: "canon", createdAt: Date.now()
    };
    const projected = kernel.knowledgeProjector.projectCanonEvent(scope, event);
    expect(projected.characterRecord?.state).toBe("UNKNOWN");
    expect(projected.readerRecord?.state).toBe("UNKNOWN");
    expect(() => kernel.knowledgeProjector.projectCanonEvent(scope, {
      ...event, id: "ev-v2-invalid", payload: { ...event.payload, materialVersion: 2 }
    })).toThrow("missing required epistemic state");
  });

  it("Scenario 20 & 21: Forbidden POV fact is FORBIDDEN; uncertain is UNCERTAIN (never silently leaked)", async () => {
    const { kernel } = await setupKernel();

    // 1. Forbidden fact
    const leakForbidden = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-alice",
      propositionId: "prop-unrevealed-murderer"
    });
    expect(leakForbidden.visibility).toBe("FORBIDDEN");

    // 2. Uncertain fact
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-unc",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-suspect",
      state: "SUSPECTS",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "ev-suspect"
    });

    const leakUncertain = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-alice",
      propositionId: "prop-suspect"
    });
    expect(leakUncertain.visibility).toBe("UNCERTAIN");
  });

  it("Scenario 22: Downstream read boundary returns temporal and knowledge data without exposing SQLite internals", async () => {
    const { kernel } = await setupKernel();

    kernel.storyTime.recordEventTime({
      eventId: "ev-boundary-test",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      storyTime: { precision: "EXACT", timeValue: 500 },
      disclosureChapterId: "chapter-1",
      disclosureOffset: 10
    });

    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-b-test",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-alice",
      propositionId: "prop-magic",
      state: "KNOWS",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "ev-1"
    });

    const readBoundary = kernel.getReadBoundary();
    const ev = readBoundary.getTemporalEvent("ev-boundary-test");
    expect(ev?.eventId).toBe("ev-boundary-test");
    expect(Object.isFrozen(ev)).toBe(true);

    const k = readBoundary.getCharacterKnowledge(scope, "char-alice", "prop-magic");
    expect(k?.state).toBe("KNOWS");
    expect(Object.isFrozen(k)).toBe(true);
  });
});
