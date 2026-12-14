import type { ChapterAuditReport, ChapterAuditRequest, WorkingContextSnapshot, NarrativeTaskBinding } from "@narrative-os/contracts";
import { SemanticExtractionProvider, MODEL_EXTRACTION_SCHEMA_VERSION, MODEL_EXTRACTION_RECIPE_VERSION, type ModelMessage, type ModelProvider } from "@narrative-os/agent-adapter";
import type { NarrativeKernel } from "@narrative-os/kernel";
import { buildStructuredSourceRecipe, computeWorkingTextHash, PREDICATE_REGISTRY_VERSION, type SemanticAnalysisCacheRecord } from "@narrative-os/contracts";
import type { WorkingContextService } from "./working-context-service.js";
import type { ModelProviderFactory } from "./provider-factory.js";
export type ChapterAuditModelRunner = (input: {
  readonly provider: ModelProvider;
  readonly systemPrompt: string;
  readonly messages: readonly ModelMessage[];
  readonly signal?: AbortSignal | undefined;
  readonly responseFormat?: Parameters<ModelProvider["generate"]>[4];
}) => ReturnType<ModelProvider["generate"]>;

export interface ChapterAuditExecutionOptions {
  readonly signal?: AbortSignal | undefined;
  readonly runModel?: ChapterAuditModelRunner | undefined;
  readonly skillVersion?: string | null | undefined;
}

function revisionsEqual(left: WorkingContextSnapshot["baseRevisions"], right: WorkingContextSnapshot["baseRevisions"]): boolean {
  return (["sourceRevisionId", "canonRevisionId", "designRevisionId", "planRevisionId"] as const)
    .every((key) => (left[key] ?? null) === (right[key] ?? null));
}

export function chapterText(snapshot: WorkingContextSnapshot): string {
  const draft = snapshot.structuredState.chapterDraft as { content?: unknown } | undefined;
  const text = snapshot.structuredState.content ?? draft?.content;
  if (typeof text !== "string") throw new Error("CHAPTER_AUDIT_TEXT_REQUIRED");
  return text;
}

export function toChapterAuditRequest(snapshot: WorkingContextSnapshot, binding?: NarrativeTaskBinding, explicit?: ChapterAuditRequest): ChapterAuditRequest {
  if (snapshot.surface !== "MANUSCRIPT" || snapshot.focusedObjectType !== "CHAPTER" || !snapshot.focusedObjectId) {
    throw new Error("CHAPTER_AUDIT_CHAPTER_REQUIRED: audit requires a manuscript chapter snapshot.");
  }
  const textHash = computeWorkingTextHash(chapterText(snapshot));
  if (binding && (binding.projectId !== snapshot.projectId || binding.branchId !== snapshot.branchId ||
      binding.input.chapterId !== snapshot.focusedObjectId || binding.input.primarySnapshotId !== snapshot.snapshotId ||
      !revisionsEqual(binding.baseRevisions, snapshot.baseRevisions))) throw new Error("TASK_BINDING_SCOPE_MISMATCH");
  if (explicit && (explicit.projectId !== snapshot.projectId || explicit.branchId !== snapshot.branchId ||
      explicit.chapterId !== snapshot.focusedObjectId || explicit.draftSnapshotId !== snapshot.snapshotId ||
      explicit.draftContentHash !== snapshot.contentHash || explicit.draftWorkingVersion !== snapshot.workingVersion ||
      (explicit.draftTextHash !== undefined && explicit.draftTextHash !== textHash) ||
      !revisionsEqual(explicit.baseRevisions, snapshot.baseRevisions))) throw new Error("STALE_REVISION: audit request differs from bound chapter snapshot.");
  return { projectId: snapshot.projectId, branchId: snapshot.branchId, chapterId: snapshot.focusedObjectId,
    draftSnapshotId: snapshot.snapshotId, draftContentHash: snapshot.contentHash, draftTextHash: textHash,
    draftWorkingVersion: snapshot.workingVersion,
    baseRevisions: { ...snapshot.baseRevisions, sourceRevisionId: snapshot.baseRevisions.sourceRevisionId ?? null },
    mode: explicit?.mode ?? "FULL", includeSoftDiagnostics: explicit?.includeSoftDiagnostics ?? true };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
}

class PiExtractorModelProvider implements ModelProvider {
  readonly providerId: string;
  readonly modelId: string;
  constructor(readonly provider: ModelProvider, readonly runModel: ChapterAuditModelRunner) {
    this.providerId = provider.providerId;
    this.modelId = provider.modelId;
  }
  generate(systemPrompt: string, messages: readonly ModelMessage[], _tools: Parameters<ModelProvider["generate"]>[2],
      signal?: AbortSignal, responseFormat?: Parameters<ModelProvider["generate"]>[4]) {
    signal?.throwIfAborted();
    return this.runModel({ provider: this.provider, systemPrompt, messages, signal, responseFormat });
  }
}

/** Production audit orchestration: FAST is deterministic; FULL is model-backed and fail-closed. */
export class ChapterAuditService {
  readonly #kernel: NarrativeKernel;
  readonly #workingContext: WorkingContextService;
  readonly #providerFactory: ModelProviderFactory;

  constructor(kernel: NarrativeKernel, workingContext: WorkingContextService, providerFactory: ModelProviderFactory) {
    this.#kernel = kernel;
    this.#workingContext = workingContext;
    this.#providerFactory = providerFactory;
  }

  async run(request: ChapterAuditRequest, modelProfileId?: string, options: ChapterAuditExecutionOptions = {}): Promise<ChapterAuditReport> {
    options.signal?.throwIfAborted();
    const snapshot = this.#workingContext.getSnapshot(request.draftSnapshotId, request.projectId);
    if (!snapshot) throw new Error("STALE_REVISION: chapter audit snapshot is missing.");
    request = toChapterAuditRequest(snapshot, undefined, request);
    const content = chapterText(snapshot);
    const textHash = computeWorkingTextHash(content);
    if (request.mode === "FAST") return this.#kernel.chapterAudit.auditChapter(request, content);
    if (!options.runModel) throw new Error("CHAPTER_AUDIT_MODEL_RUNNER_REQUIRED");
    const configuredProvider: ModelProvider = await this.#providerFactory.getProvider(modelProfileId);
    options.signal?.throwIfAborted();
    const scope = { projectId: request.projectId, branchId: request.branchId };
    const overrides = this.#kernel.semantic.listOverrides(textHash)
      .filter((item) => item.projectId === request.projectId && item.branchId === request.branchId)
      .map((item) => ({ candidateFingerprint: item.candidateFingerprint, candidateId: item.candidateId ?? null, interpretationVersion: item.interpretationVersion ?? null, overrideId: item.overrideId, correction: item.correction, sourceSpan: item.sourceSpan }))
      .sort((left, right) => left.candidateFingerprint.localeCompare(right.candidateFingerprint));
    const correctionVersion = computeWorkingTextHash(stableJson(overrides));
    const cacheKey = computeWorkingTextHash(JSON.stringify({
      projectId: request.projectId,
      branchId: request.branchId,
      sourceContentHash: textHash,
      draftSnapshotId: request.draftSnapshotId,
      skillVersion: options.skillVersion ?? null,
      providerConfiguration: configuredProvider.configurationFingerprint ?? null,
      draftSnapshotHash: request.draftContentHash,
      schemaVersion: MODEL_EXTRACTION_SCHEMA_VERSION,
      recipeVersion: MODEL_EXTRACTION_RECIPE_VERSION,
      modelProfileId: modelProfileId ?? "active",
      model: `${configuredProvider.providerId}:${configuredProvider.modelId}`,
      correctionVersion,
      entityResolutionVersion: "entity-resolution-v1",
      predicateRegistryVersion: PREDICATE_REGISTRY_VERSION
    }));
    const cached = this.#kernel.getReadBoundary().getSemanticAnalysisCache?.(cacheKey);
    let extraction = cached?.state === "READY" && cached.interpretation ? cached.interpretation : null;
    if (!extraction) {
      try {
        const sourceBatch = buildStructuredSourceRecipe({
          recipe: "CHAPTER_AUDIT",
          sourceId: request.draftSnapshotId,
          sourceKind: "WORKING_CONTEXT",
          content,
          contentHash: textHash
        });
        extraction = await new SemanticExtractionProvider(new PiExtractorModelProvider(
          configuredProvider,
          options.runModel
        )).extract({
          signal: options.signal,
          scope,
          sourceId: request.draftSnapshotId,
          chapterId: request.chapterId,
          content,
          contentHash: textHash,
          readStore: this.#kernel.getReadBoundary(),
          sourceChunks: sourceBatch.chunks
        });
        const record: SemanticAnalysisCacheRecord = {
          cacheKey,
          ...scope,
          sourceContentHash: textHash,
          schemaVersion: extraction.schemaVersion,
          recipeVersion: extraction.recipeVersion,
          modelProfileId: modelProfileId ?? "active",
          modelName: `${configuredProvider.providerId}:${configuredProvider.modelId}`,
          correctionVersion,
          entityResolutionVersion: "entity-resolution-v1",
          predicateRegistryVersion: PREDICATE_REGISTRY_VERSION,
          interpretation: extraction,
          state: "READY",
          createdAt: Date.now(),
          updatedAt: Date.now()
        };
        options.signal?.throwIfAborted();
        this.#kernel.saveSemanticAnalysisCache(record);
      } catch (error) {
        options.signal?.throwIfAborted();
        const now = Date.now();
        this.#kernel.saveSemanticAnalysisCache({
          cacheKey,
          ...scope,
          sourceContentHash: textHash,
          schemaVersion: MODEL_EXTRACTION_SCHEMA_VERSION,
          recipeVersion: MODEL_EXTRACTION_RECIPE_VERSION,
          modelProfileId: modelProfileId ?? "active",
          modelName: `${configuredProvider.providerId}:${configuredProvider.modelId}`,
          correctionVersion,
          entityResolutionVersion: "entity-resolution-v1",
          predicateRegistryVersion: PREDICATE_REGISTRY_VERSION,
          interpretation: null,
          state: "FAILED",
          error: error instanceof Error ? error.message : String(error),
          createdAt: now,
          updatedAt: now
        });
        throw error;
      }
    }
    options.signal?.throwIfAborted();
    return this.#kernel.chapterAudit.auditChapter(
      request,
      content,
      this.#kernel.semantic.applyStoredOverrides(
        { projectId: request.projectId, branchId: request.branchId },
        extraction
      )
    );
  }
}
