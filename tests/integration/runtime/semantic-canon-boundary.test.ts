import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRuntime } from "@narrative-os/runtime";
import { computeWorkingTextHash, type AssertionContext, type SemanticInterpretation } from "@narrative-os/contracts";

describe("author-confirmed semantic material at the Canon boundary", () => {
  it.each(["AUTHOR_PLAN", "DREAM", "STORY_WITHIN_STORY", "FLASHBACK", "CURRENT_SCENE"] as const)(
    "does not turn %s into a current-scene hard fact", async narrativeLayer => {
      const dataDir = await mkdtemp(join(tmpdir(), "semantic-canon-boundary-"));
      const runtime = await createRuntime({ dataDir });
      try {
        const scope = { projectId: "semantic-canon", branchId: "main" };
        const actor = { kind: "user" as const, id: "author" };
        const character = runtime.kernel.createEntity({ ...scope, type: "Character", displayName: "江渡", actor, operationId: "entity" });
        runtime.kernel.createEntity({ ...scope, type: "Location", displayName: "黑塔", actor, operationId: "location" });
        const content = "江渡来到了黑塔。";
        const hash = computeWorkingTextHash(content);
        const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
          baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null }, structuredState: { content } });
        const span = { sourceKind: "WORKING_CONTEXT" as const, sourceId: snapshot.snapshotId, contentHash: hash,
          startOffset: 0, endOffset: content.length, quotedText: content, quoteHash: hash };
        const assertion: AssertionContext = { polarity: "POSITIVE", modality: "ASSERTED", narrativeLayer, certainty: "EXPLICIT" };
        const interpretation: SemanticInterpretation = { entities: [], knowledgeChanges: [], propositions: [], schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-boundary", coverage: "PARTIAL",
          claims: [{ id: "location", subjectEntityRef: { kind: "ENTITY", entityId: character.id }, rawPredicate: "位于", object: { kind: "VALUE", value: "黑塔" }, rawQualifiers: {},
            assertion, sourceSpans: [span], canonicalization: { predicateId: "location.at", semanticCoverage: "FULL" } }],
          events: [{ eventId: "arrival", eventType: "Arrival", assertion, participants: [{ entityRef: { kind: "ENTITY", entityId: character.id }, role: "ACTOR" }], temporal: {}, stateChanges: [], sourceSpans: [span] }] };
        const report = runtime.kernel.semantic.auditChapter({ ...scope, chapterId: "chapter-1", mode: "FULL", draftSnapshotId: snapshot.snapshotId,
          draftContentHash: snapshot.contentHash, draftWorkingVersion: snapshot.workingVersion, draftTextHash: hash, baseRevisions: snapshot.baseRevisions, includeSoftDiagnostics: true }, content, interpretation);
        runtime.kernel.createWorkingDraft({ ...scope, chapterId: "chapter-1", title: "第一章", content, authoringState: "COMPLETED", origin: "user", actor, operationId: "draft" });
        const source = runtime.kernel.submitSourceRevision({ ...scope, chapterId: "chapter-1", actor, operationId: "submit" });
        runtime.kernel.acceptSourceRevision({ sourceRevisionId: source.id, actor, operationId: "accept" });
        const proposal = await runtime.kernel.compileFormal({ sourceRevisionId: source.id, actor, operationId: "compile",
          semanticAnalysisRunId: report.auditId, semanticInterpretationVersion: "semantic-ir-v1:fixture-boundary" });
        const ids = proposal.hardCanonCandidates.map(candidate => candidate.id);
        if (narrativeLayer === "CURRENT_SCENE") expect(ids).toEqual(expect.arrayContaining(["semantic-claim-location", "semantic-event-arrival"]));
        else {
          expect(proposal.hardCanonCandidates).toHaveLength(0);
          expect(ids).not.toContain("semantic-claim-location");
          expect(ids).not.toContain("semantic-event-arrival");
          expect(proposal.softSemanticAssertions).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: "semantic-claim-soft-location" }), expect.objectContaining({ id: "semantic-event-soft-arrival" })]));
        }
        expect(runtime.narrativeStore.getActiveNarrativeRevision(scope)).toBeNull();
      } finally { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); }
    });
});
