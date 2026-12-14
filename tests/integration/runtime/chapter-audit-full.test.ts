import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockModelProvider, SemanticExtractionProvider, MODEL_EXTRACTION_RECIPE_VERSION } from "@narrative-os/agent-adapter";
import { computeWorkingTextHash, type ChapterAuditRequest } from "@narrative-os/contracts";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";

describe("FULL chapter audit model boundary", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it("supplies complete resolution/registry guidance on the first turn and repairs a cross-scope informer", async () => {
    const scope = { projectId: "informer-test", branchId: "main" };
    const entities = [
      { id: "holder-id", ...scope, displayName: "宁禾", type: "Character", aliases: [] },
      { id: "informer-id", ...scope, displayName: "使者", type: "Character", aliases: [] },
      { id: "foreign-informer", projectId: "another-book", branchId: "main", displayName: "使者", type: "Character", aliases: [] }
    ];
    const content = "宁禾原先不知道自己的去向。使者告诉宁禾，她位于西园。宁禾相信了。";
    const response = (informerEntityId: string) => ({ message: { role: "assistant" as const, content: JSON.stringify({
      entities: [], claims: [], events: [], propositions: [{ propositionId: "p", subject: { kind: "ENTITY", entityId: "holder-id" },
        predicateId: "location.at", object: { kind: "VALUE", value: "西园" }, canonicalText: "宁禾位于西园" }],
      knowledgeChanges: [{ candidateId: "k", characterEntityId: "holder-id", propositionId: "p", fromState: "UNKNOWN",
        toState: "BELIEVES", channel: "TOLD_BY", informerEntityId, boundary: { kind: "CHAPTER", chapterId: "ch-1" },
        sourceSpans: [{ quotedText: content }] }], coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "model-owned" }) } });
    const model = new MockModelProvider().enqueueResponse(response("foreign-informer")).enqueueResponse(response("informer-id"));
    const result = await new SemanticExtractionProvider(model).extract({ ...scope, scope, sourceId: "snap", chapterId: "ch-1", content,
      contentHash: computeWorkingTextHash(content), readStore: { getEntity: (id: string) => entities.find(e => e.id === id),
        listEntities: () => entities.filter(e => e.projectId === scope.projectId) } as any });
    expect(result.knowledgeChanges[0]?.informerEntityId).toBe("informer-id");
    expect(result.recipeVersion).toBe(MODEL_EXTRACTION_RECIPE_VERSION);
    expect(model.callHistory).toHaveLength(2);
    const input = JSON.parse(model.callHistory[0]!.messages[0]!.content);
    expect(input.predicateRegistry).toContainEqual(expect.objectContaining({ id: "location.at" }));
    expect(input.output.entities).toContain("proposedName");
    expect(input.output.knowledgeChanges).toContain("informerEntityId");
    expect(input.output.events).toContain("temporal is always an object");
    expect(model.callHistory[1]!.messages.at(-1)!.content).toContain("outside the bound scope");
  });

  it("preserves validated acquisition context including intervening uncertainty without hiding an invalid span", async () => {
    const scope = { projectId: "evidence-join", branchId: "main" };
    const holder = { id: "holder", ...scope, displayName: "宁禾", type: "Character", aliases: [] };
    const old = "宁禾原先不知道。", current = "宁禾读信确认灯已关闭。";
    const extract = async (gap: string, forged = false) => {
      const content = `${old}${gap}${current}`;
      const payload = { entities: [], claims: [], events: [], propositions: [{ propositionId: "p", predicateId: "lamp.closed",
        subject: { kind: "ENTITY", entityId: holder.id }, object: { kind: "VALUE", value: "灯已关闭" }, canonicalText: "灯已关闭" }],
        knowledgeChanges: [{ candidateId: "k", characterEntityId: holder.id, propositionId: "p", fromState: "UNKNOWN", toState: "KNOWS",
          channel: "READ", boundary: { kind: "CHAPTER", chapterId: "ch" }, sourceSpans: [
            { quotedText: current }, { quotedText: old, ...(forged ? { sourceId: "foreign-source" } : {}) }] }],
        coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture" };
      const model = new MockModelProvider().setDynamicHandler(() => ({ message: { role: "assistant", content: JSON.stringify(payload) } }));
      return new SemanticExtractionProvider(model).extract({ scope, sourceId: "snap", chapterId: "ch", content,
        contentHash: computeWorkingTextHash(content), readStore: { getEntity: () => holder } as any });
    };
    const joined = await extract(" ");
    expect(joined.knowledgeChanges[0]?.sourceSpans).toHaveLength(1);
    expect(joined.knowledgeChanges[0]?.sourceSpans[0]?.quotedText).toBe(`${old} ${current}`);
    expect(joined.knowledgeChanges[0]?.sourceSpans[0]?.quoteHash).toBe(computeWorkingTextHash(`${old} ${current}`));
    const separate = await extract("但她仍只是猜测。");
    expect(separate.knowledgeChanges[0]?.sourceSpans).toHaveLength(1);
    expect(separate.knowledgeChanges[0]?.sourceSpans[0]?.quotedText).toBe(`${old}但她仍只是猜测。${current}`);
    expect(separate.knowledgeChanges[0]?.toState).toBe("KNOWS"); // evidence context never rewrites model semantics
    await expect(extract("", true)).rejects.toThrow("SEMANTIC_MODEL_INVALID_EVIDENCE");
  });

  it("uses the configured model result through the Runtime command and fails closed on invalid JSON", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-full-audit-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    const transport = new HttpStudioTransport({ baseUrl });
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const content = "这里只保留模型可验证的原文。";
    const snapshot = runtime.workingContextService.putSnapshot({
      projectId: "full-audit-project", branchId: "main", surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      structuredState: { content }, summary: "full audit fixture"
    });
    const request: ChapterAuditRequest = {
      projectId: "full-audit-project", branchId: "main", chapterId: "chapter-1",
      draftSnapshotId: snapshot.snapshotId, draftContentHash: snapshot.contentHash, draftTextHash: computeWorkingTextHash(content), draftWorkingVersion: snapshot.workingVersion,
      baseRevisions: snapshot.baseRevisions, mode: "FULL", includeSoftDiagnostics: true
    };
    const validModel = new MockModelProvider("fixture-provider", "fixture-model").enqueueResponse({
      message: {
        role: "assistant",
        content: JSON.stringify({ entities: [], claims: [], events: [], knowledgeChanges: [], coverage: "FULL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1" })
      },
      usage: { inputTokens: 17, outputTokens: 11 }
    });
    vi.spyOn(runtime.providerFactory, "getProvider").mockResolvedValue(validModel);

    const report = await transport.sendCommand<any>({ command: "CHAPTER_AUDIT_RUN", request });
    expect(report.interpretation.recipeVersion).toBe(MODEL_EXTRACTION_RECIPE_VERSION);
    expect(runtime.narrativeStore.getChapterAuditRun(report.auditId)?.report.interpretation.recipeVersion).toBe(MODEL_EXTRACTION_RECIPE_VERSION);
    const extractorSession = runtime.piSessionService.listSessions({ projectId: request.projectId, branchId: request.branchId })
      .find((session) => session.title === `FULL 章节审计｜${request.chapterId}`);
    expect(extractorSession).toBeTruthy();
    const taskIds = [...new Set(runtime.piSessionService.getHistory(extractorSession!.sessionId)
      .map((entry: any) => entry.metadata?.taskId)
      .filter((id: unknown): id is string => typeof id === "string"))];
    expect(taskIds.length).toBeGreaterThan(0);
    const taskRecord = runtime.piSessionService.taskExecutionService?.getTaskRecord(taskIds[0]!);
    expect(taskRecord).toMatchObject({ state: "COMPLETED", binding: {
      projectId: request.projectId, branchId: request.branchId, role: "EXTRACTOR", mode: "CHAPTER_AUDIT",
      input: { primarySnapshotId: request.draftSnapshotId }
    } });
    expect(JSON.parse(taskRecord!.checkpointJson!).usage).toEqual({ inputTokens: 17, outputTokens: 11 });
    await expect(transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request: { ...request, draftTextHash: computeWorkingTextHash("different text"), mode: "FAST" } }))
      .rejects.toThrow("STALE_REVISION");

    const invalidModel = new MockModelProvider("fixture-provider", "fixture-model").enqueueResponse({ message: { role: "assistant", content: "not-json" } });
    vi.spyOn(runtime.providerFactory, "getProvider").mockResolvedValue(invalidModel);
    await expect(transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request, modelProfileId: "invalid-fixture-profile" })).rejects.toThrow("SEMANTIC_MODEL_INVALID_JSON");
  });

  it("binds a Runtime knowledge correction to text so Source acceptance can rebind it", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-audit-correction-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const scope = { projectId: "correction-project", branchId: "main" };
    const actor = { kind: "user" as const, id: "author" };
    runtime.kernel.createEntity({ ...scope, type: "Character", displayName: "萧炎", actor, operationId: "correction-entity" });
    const content = "萧炎确认天门已开启。";
    const textHash = computeWorkingTextHash(content);
    const snapshot = runtime.workingContextService.putSnapshot({
      ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      structuredState: { chapterDraft: { content } }
    });
    const request: ChapterAuditRequest = {
      ...scope, chapterId: "chapter-1", draftSnapshotId: snapshot.snapshotId,
      draftContentHash: snapshot.contentHash, draftTextHash: textHash, draftWorkingVersion: snapshot.workingVersion,
      baseRevisions: snapshot.baseRevisions, mode: "FAST", includeSoftDiagnostics: true
    };
    const report = await transport.sendCommand<any>({ command: "CHAPTER_AUDIT_RUN", request });
    expect(report.sourceTextHash).toBe(textHash);
    const candidate = report.interpretation.knowledgeChanges[0];
    expect(candidate?.toState).toBe("KNOWS");
    const span = candidate.sourceSpans[0];
    expect(span.contentHash).toBe(textHash);
    await transport.sendCommand({ command: "SEMANTIC_OVERRIDE_PUT", override: {
      overrideId: "client-placeholder", ...scope, sourceContentHash: textHash, sourceSpan: span,
      candidateKind: "KNOWLEDGE", candidateFingerprint: runtime.kernel.semantic.candidateFingerprint("KNOWLEDGE", span, candidate.candidateId),
      analysisRunId: report.auditId, candidateId: candidate.candidateId,
      interpretationVersion: `${report.interpretation.schemaVersion}:${report.interpretation.recipeVersion}`,
      correction: { toState: "SUSPECTS" }, createdAt: Date.now()
    } });
    const reevaluated = await transport.sendCommand<any>({ command: "SEMANTIC_REEVALUATE", scope, chapterId: "chapter-1" });
    expect(reevaluated.interpretation.knowledgeChanges[0]?.toState).toBe("SUSPECTS");
    runtime.kernel.createWorkingDraft({ ...scope, chapterId: "chapter-1", title: "第一章", content, authoringState: "COMPLETED", origin: "user", actor, operationId: "correction-draft" });
    const source = runtime.kernel.submitSourceRevision({ ...scope, chapterId: "chapter-1", actor, operationId: "correction-submit" });
    runtime.kernel.acceptSourceRevision({ sourceRevisionId: source.id, actor, operationId: "correction-accept" });
    expect(runtime.kernel.semantic.listOverrides(source.contentHash).some((item) => item.sourceRevisionId === source.id)).toBe(true);
    const compiled = await runtime.kernel.compileFormal({
      sourceRevisionId: source.id, operationId: "correction-compile", actor,
      semanticAnalysisRunId: reevaluated.auditId,
      semanticInterpretationVersion: `${reevaluated.interpretation.schemaVersion}:${reevaluated.interpretation.recipeVersion}`
    });
    expect(compiled.provenance.semanticOverrideIds?.length).toBeGreaterThan(0);
  });

  it("requests one contract-preserving regeneration when the model duplicates entity candidate IDs", async () => {
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse({
        message: {
          role: "assistant",
          content: JSON.stringify({
            entities: [
              { candidateId: "duplicate", mentionText: "甲", proposedType: "Character", sourceSpan: { sourceKind: "WORKING_CONTEXT", sourceId: "snapshot-1", contentHash: "hash-1", startOffset: 0, endOffset: 1, quotedText: "甲", quoteHash: "quote-1" }, resolution: { status: "UNRESOLVED" } },
              { candidateId: "duplicate", mentionText: "乙", proposedType: "Character", sourceSpan: { sourceKind: "WORKING_CONTEXT", sourceId: "snapshot-1", contentHash: "hash-1", startOffset: 1, endOffset: 2, quotedText: "乙", quoteHash: "quote-2" }, resolution: { status: "UNRESOLVED" } }
            ],
            claims: [], events: [], knowledgeChanges: [], coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
          })
        }
      })
      .enqueueResponse({
        message: {
          role: "assistant",
          content: JSON.stringify({ entities: [], claims: [], events: [], knowledgeChanges: [], coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1" })
        }
      });

    const extraction = await new SemanticExtractionProvider(model).extract({
      scope: { projectId: "project-1", branchId: "main" },
      sourceId: "snapshot-1",
      chapterId: "chapter-1",
      content: "甲乙",
      contentHash: "hash-1",
      readStore: { getEntity: () => undefined } as any
    });

    expect(extraction.entities).toEqual([]);
    expect(model.callHistory).toHaveLength(2);
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("entity candidate IDs must be unique");
  });

  it("regenerates an incomplete knowledge transition with exact required fields", async () => {
    const content = "守灯人看见城门开启。";
    const scope = { projectId: "project-knowledge-repair", branchId: "main" };
    const entity = {
      id: "entity-keeper",
      ...scope,
      type: "Character",
      displayName: "守灯人",
      aliases: []
    };
    const knowledge = {
      candidateId: "knowledge-gate-open",
      characterEntityId: entity.id,
      propositionId: "proposition-gate-open",
      fromState: "UNKNOWN",
      toState: "KNOWS",
      channel: "DIRECT_OBSERVATION",
      boundary: { kind: "CHAPTER", chapterId: "chapter-1" },
      sourceSpans: ["城门开启"]
    };
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse({
        message: {
          role: "assistant",
          content: JSON.stringify({
            entities: [], claims: [], events: [],
            knowledgeChanges: [{ ...knowledge, sourceSpans: undefined }],
            propositions: [{
              propositionId: knowledge.propositionId,
              subject: { kind: "ENTITY", entityId: entity.id },
              predicateId: "gate.opens",
              object: { kind: "VALUE", value: "城门开启" },
              canonicalText: "城门开启"
            }],
            coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
          })
        }
      })
      .enqueueResponse({
        message: {
          role: "assistant",
          content: JSON.stringify({
            entities: [], claims: [], events: [], knowledgeChanges: [knowledge],
            propositions: [{
              propositionId: knowledge.propositionId,
              subject: { kind: "ENTITY", entityId: entity.id },
              predicateId: "gate.opens",
              object: { kind: "VALUE", value: "城门开启" },
              canonicalText: "城门开启"
            }],
            coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
          })
        }
      });

    const result = await new SemanticExtractionProvider(model).extract({
      scope,
      sourceId: "snapshot-knowledge-repair",
      chapterId: "chapter-1",
      content,
      contentHash: computeWorkingTextHash(content),
      readStore: {
        getEntity: (entityId: string) => entityId === entity.id ? entity : undefined
      } as any
    });

    expect(result.knowledgeChanges[0]?.characterEntityId).toBe(entity.id);
    expect(result.knowledgeChanges[0]?.sourceSpans[0]?.quotedText).toBe(content);
    expect(model.callHistory).toHaveLength(2);
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("knowledgeChanges[0] is missing required fields: sourceSpans");
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("characterEntityId must be an exact existing Entity ID");
  });

  it("regenerates claims with rawQualifiers as an object, using an empty object when absent", async () => {
    const content = "守灯人看见城门开启。";
    const scope = { projectId: "project-claim-qualifiers", branchId: "main" };
    const entity = { id: "entity-qualifier-keeper", ...scope, type: "Character", displayName: "守灯人", aliases: [] };
    const claim = {
      id: "claim-gate-open",
      subjectEntityRef: { kind: "ENTITY", entityId: entity.id },
      rawPredicate: "看见",
      object: { kind: "VALUE", value: "城门开启" },
      rawQualifiers: [],
      assertion: { polarity: "POSITIVE", modality: "ASSERTED", narrativeLayer: "CURRENT_SCENE", certainty: "EXPLICIT" },
      sourceSpans: ["守灯人看见城门开启"]
    };
    const response = (rawQualifiers: unknown) => ({
      message: {
        role: "assistant" as const,
        content: JSON.stringify({
          entities: [], claims: [{ ...claim, rawQualifiers }], events: [], knowledgeChanges: [], propositions: [],
          coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    });
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse(response([]))
      .enqueueResponse(response({}));

    const result = await new SemanticExtractionProvider(model).extract({
      scope,
      sourceId: "snapshot-claim-qualifiers",
      chapterId: "chapter-1",
      content,
      contentHash: computeWorkingTextHash(content),
      readStore: { getEntity: (entityId: string) => entityId === entity.id ? entity : undefined } as any
    });

    expect(result.claims[0]?.rawQualifiers).toEqual({});
    expect(model.callHistory).toHaveLength(2);
    expect(model.callHistory[0]?.systemPrompt).toContain("rawQualifiers is always a JSON object/map");
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("Every claim rawQualifiers must be a JSON object/map; use {} when there are no qualifiers");
  });

  it("regenerates an entity candidate with an allowed proposed type", async () => {
    const content = "守灯人走到城门前。";
    const candidate = {
      candidateId: "keeper-mention",
      mentionText: "守灯人",
      proposedType: "Character",
      sourceSpan: "守灯人",
      resolution: { status: "UNRESOLVED" }
    };
    const response = (proposedType: string) => ({
      message: {
        role: "assistant" as const,
        content: JSON.stringify({
          entities: [{ ...candidate, proposedType }],
          claims: [], events: [], knowledgeChanges: [], propositions: [],
          coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    });
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse(response("Person"))
      .enqueueResponse(response("Character"));

    const result = await new SemanticExtractionProvider(model).extract({
      scope: { projectId: "project-entity-type-repair", branchId: "main" },
      sourceId: "snapshot-entity-type-repair",
      chapterId: "chapter-1",
      content,
      contentHash: computeWorkingTextHash(content),
      readStore: { getEntity: () => undefined } as any
    });

    expect(result.entities[0]?.proposedType).toBe("Character");
    expect(model.callHistory).toHaveLength(2);
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("entities[0].proposedType is invalid");
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("Character, Location, Item, Faction, Organization, Secret, Event, Custom");
  });

  it("regenerates proposition references instead of accepting display text", async () => {
    const content = "守灯人看见城门开启。";
    const scope = { projectId: "project-proposition-repair", branchId: "main" };
    const entity = { id: "entity-proposition-keeper", ...scope, type: "Character", displayName: "守灯人", aliases: [] };
    const proposition = {
      propositionId: "proposition-gate-open",
      predicateId: "gate.opens",
      object: { kind: "VALUE", value: "城门开启" },
      canonicalText: "城门开启"
    };
    const response = (subject: unknown) => ({
      message: {
        role: "assistant" as const,
        content: JSON.stringify({
          entities: [], claims: [], events: [], knowledgeChanges: [],
          propositions: [{ ...proposition, subject }],
          coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    });
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse(response("守灯人"))
      .enqueueResponse(response({ kind: "ENTITY", entityId: entity.id }));

    const result = await new SemanticExtractionProvider(model).extract({
      scope,
      sourceId: "snapshot-proposition-repair",
      chapterId: "chapter-1",
      content,
      contentHash: computeWorkingTextHash(content),
      readStore: {
        getEntity: (entityId: string) => entityId === entity.id ? entity : undefined
      } as any
    });

    expect(result.propositions?.[0]?.subject).toEqual({ kind: "ENTITY", entityId: entity.id });
    expect(model.callHistory).toHaveLength(2);
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("propositions[0].subject must be an object");
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("Every proposition subject must be {kind:ENTITY,entityId:<bound existing ID>}");
  });

  it("regenerates knowledge transitions with a valid acquisition channel", async () => {
    const content = "守灯人听闻城门已经开启。";
    const scope = { projectId: "project-channel-repair", branchId: "main" };
    const entity = { id: "entity-channel-keeper", ...scope, type: "Character", displayName: "守灯人", aliases: [] };
    const knowledge = {
      candidateId: "knowledge-gate-open",
      characterEntityId: entity.id,
      propositionId: "proposition-gate-open",
      fromState: "UNKNOWN",
      toState: "KNOWS",
      channel: "TOLD_BY",
      boundary: { kind: "CHAPTER", chapterId: "chapter-1" },
      sourceSpans: ["城门已经开启"]
    };
    const proposition = {
      propositionId: knowledge.propositionId,
      subject: { kind: "ENTITY", entityId: entity.id },
      predicateId: "gate.opens",
      object: { kind: "VALUE", value: "城门开启" },
      canonicalText: "城门开启"
    };
    const response = (channel: string) => ({
      message: {
        role: "assistant" as const,
        content: JSON.stringify({
          entities: [], claims: [], events: [], knowledgeChanges: [{ ...knowledge, channel }],
          propositions: [proposition],
          coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    });
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse(response("OBSERVATION"))
      .enqueueResponse(response("TOLD_BY"));

    const result = await new SemanticExtractionProvider(model).extract({
      scope,
      sourceId: "snapshot-channel-repair",
      chapterId: "chapter-1",
      content,
      contentHash: computeWorkingTextHash(content),
      readStore: {
        getEntity: (entityId: string) => entityId === entity.id ? entity : undefined
      } as any
    });

    expect(result.knowledgeChanges[0]?.channel).toBe("TOLD_BY");
    expect(model.callHistory).toHaveLength(2);
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("knowledgeChanges[0].channel is invalid");
    expect(model.callHistory[1]?.messages.at(-1)?.content).toContain("DIRECT_OBSERVATION, TOLD_BY, READ, INFERRED, MEMORY, AUTHOR_INITIAL_STATE, OTHER");
  });

  it("normalizes a unique exact quoted span into the formal evidence object", async () => {
    const model = new MockModelProvider("fixture-provider", "fixture-model").enqueueResponse({
      message: {
        role: "assistant",
        content: JSON.stringify({
          entities: [
            { candidateId: "entity-1", mentionText: "甲", proposedType: "Character", sourceSpan: "甲", resolution: { status: "UNRESOLVED" } }
          ],
          claims: [], events: [], knowledgeChanges: [], coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    });

    const extraction = await new SemanticExtractionProvider(model).extract({
      scope: { projectId: "project-1", branchId: "main" },
      sourceId: "snapshot-1",
      chapterId: "chapter-1",
      content: "甲乙",
      contentHash: "hash-1",
      readStore: { getEntity: () => undefined } as any
    });

    expect(extraction.entities[0]?.sourceSpan).toMatchObject({
      sourceKind: "WORKING_CONTEXT",
      sourceId: "snapshot-1",
      contentHash: "hash-1",
      startOffset: 0,
      endOffset: 1,
      quotedText: "甲"
    });
    expect(extraction.entities[0]?.sourceSpan.quoteHash).toBeTruthy();
  });

  it("rejects a supplied offset that points to different text instead of silently realigning the quote", async () => {
    const response = {
      message: {
        role: "assistant" as const,
        content: JSON.stringify({
          entities: [{
            candidateId: "wrong-offset",
            mentionText: "乙",
            proposedType: "Character",
            sourceSpan: { quotedText: "乙", startOffset: 0, endOffset: 1 },
            resolution: { status: "UNRESOLVED" }
          }],
          claims: [], events: [], knowledgeChanges: [], propositions: [],
          coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    };
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse(response)
      .enqueueResponse(response);

    await expect(new SemanticExtractionProvider(model).extract({
      scope: { projectId: "project-wrong-offset", branchId: "main" },
      sourceId: "snapshot-wrong-offset",
      chapterId: "chapter-1",
      content: "甲乙",
      contentHash: computeWorkingTextHash("甲乙"),
      readStore: { getEntity: () => undefined } as any
    })).rejects.toThrow("provided offsets do not match the exact quoted source slice");
    expect(model.callHistory).toHaveLength(2);
  });

  it("derives quoteHash from the verified source slice instead of trusting model metadata", async () => {
    const content = "甲乙";
    const model = new MockModelProvider("fixture-provider", "fixture-model").enqueueResponse({
      message: {
        role: "assistant",
        content: JSON.stringify({
          entities: [{
            candidateId: "entity-1", mentionText: "甲", proposedType: "Character",
            sourceSpan: { quotedText: "甲", startOffset: 0, endOffset: 1, quoteHash: "model-supplied-wrong-hash" },
            resolution: { status: "UNRESOLVED" }
          }],
          claims: [], events: [], knowledgeChanges: [], propositions: [],
          coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    });

    const extraction = await new SemanticExtractionProvider(model).extract({
      scope: { projectId: "project-quote-hash", branchId: "main" },
      sourceId: "snapshot-quote-hash",
      chapterId: "chapter-1",
      content,
      contentHash: computeWorkingTextHash(content),
      readStore: { getEntity: () => undefined } as any
    });

    expect(extraction.entities[0]?.sourceSpan.quoteHash).toBe(computeWorkingTextHash("甲"));
    expect(model.callHistory).toHaveLength(1);
  });

  it("rejects an ambiguous quoted span instead of guessing its location", async () => {
    const response = {
      message: {
        role: "assistant" as const,
        content: JSON.stringify({
          entities: [
            { candidateId: "entity-1", mentionText: "甲", proposedType: "Character", sourceSpan: "甲", resolution: { status: "UNRESOLVED" } }
          ],
          claims: [], events: [], knowledgeChanges: [], coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
        })
      }
    };
    const model = new MockModelProvider("fixture-provider", "fixture-model")
      .enqueueResponse(response)
      .enqueueResponse(response);

    await expect(new SemanticExtractionProvider(model).extract({
      scope: { projectId: "project-1", branchId: "main" },
      sourceId: "snapshot-1",
      chapterId: "chapter-1",
      content: "甲甲",
      contentHash: "hash-1",
      readStore: { getEntity: () => undefined } as any
    })).rejects.toThrow("quoted span is ambiguous");
  });

  it("accepts a repeated quote only when explicit offsets identify the exact occurrence", async () => {
    const response = {
      message: { role: "assistant", content: JSON.stringify({
        entities: [{ candidateId: "second-mention", mentionText: "甲乙", proposedType: "Character",
          sourceSpan: { sourceKind: "WORKING_CONTEXT", sourceId: "snapshot-1", contentHash: "hash-1", startOffset: 2, endOffset: 4, quotedText: "甲乙", quoteHash: computeWorkingTextHash("甲乙") },
          resolution: { status: "UNRESOLVED" } }],
        claims: [], events: [], knowledgeChanges: [], coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-model-v1"
      }) }
    } as const;
    const model = new MockModelProvider("fixture-provider", "fixture-model").enqueueResponse(response);
    const result = await new SemanticExtractionProvider(model).extract({
      scope: { projectId: "project-1", branchId: "main" }, sourceId: "snapshot-1", chapterId: "chapter-1",
      content: "甲乙甲乙", contentHash: "hash-1", readStore: { getEntity: () => undefined } as any
    });
    expect(result.entities[0]?.sourceSpan).toMatchObject({ startOffset: 2, endOffset: 4, quotedText: "甲乙" });
  });
});
