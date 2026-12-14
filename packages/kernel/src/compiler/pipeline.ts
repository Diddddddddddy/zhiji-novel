import { createHash, randomUUID } from "node:crypto";
import {
  NarrativeAuthorityError,
  evaluateResolution,
  type CandidateBundle,
  type CompilerAttestation,
  type FormalCompileInput,
  type FindingDecision,
  type FindingDecisionEvaluation,
  type NarrativeStore,
  type PreviewCompileInput,
  type ValidatedChangeSetProposal,
  type ValidationFinding,
  type SemanticInterpretationOverride
  , type SemanticInterpretation
} from "@narrative-os/contracts";
import { computeMaterialDigest } from "@narrative-os/contracts/attestation";
import { computeWorkingTextHash } from "@narrative-os/contracts";
import { segmentText, buildEvidenceAnchorFromSegment } from "./segmentation.js";
import { DeterministicRuleExtractor, type SemanticExtractionAdapter } from "./extraction-adapter.js";
import { CompilerValidator, type ValidationContext } from "./validator.js";
import { IdentityResolver } from "./identity-resolver.js";
import { compileKnowledgeMaterial } from "./knowledge-material.js";
import { canonicalPropositionId } from "../semantic/proposition-identity.js";
import { CompilerAuthoritySigner } from "./authority-signer.js";

export class CompilerPipeline {
  #store: NarrativeStore;
  #extractor: SemanticExtractionAdapter;
  #validator: CompilerValidator;
  #signer: CompilerAuthoritySigner = new CompilerAuthoritySigner();
  #identityResolver: IdentityResolver = new IdentityResolver();

  constructor(
    store: NarrativeStore,
    extractor: SemanticExtractionAdapter = new DeterministicRuleExtractor(),
    validator: CompilerValidator = new CompilerValidator()
  ) {
    this.#store = store;
    this.#extractor = extractor;
    this.#validator = validator;
  }

  get extractor(): SemanticExtractionAdapter {
    return this.#extractor;
  }

  set extractor(extractor: SemanticExtractionAdapter) {
    this.#extractor = extractor;
  }

  get validator(): CompilerValidator {
    return this.#validator;
  }

  async compileFormal(
    input: FormalCompileInput,
    validationContext: ValidationContext = {}
  ): Promise<ValidatedChangeSetProposal> {
    if (input.resolutions && Object.keys(input.resolutions).length > 0) {
      throw new NarrativeAuthorityError(
        "INLINE_RESOLUTION_NOT_AUTHORITY",
        "Formal compile accepts only persisted Finding Decision references"
      );
    }
    const revision = this.#store.getSourceRevision(input.sourceRevisionId);
    if (!revision) {
      throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", "Source revision does not exist", {
        sourceRevisionId: input.sourceRevisionId
      });
    }

    if (revision.state !== "ACCEPTED") {
      throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_ACCEPTED", "Formal compile requires an accepted source revision", {
        sourceRevisionId: input.sourceRevisionId,
        state: revision.state
      });
    }

    // Formal compilation is an authority-bound operation.  Test fixtures may
    // add facts, but a caller must never be able to replace the active Canon
    // baseline used by validation.
    const canonicalValidationContext = this.#buildCanonicalValidationContext(
      { projectId: revision.projectId, branchId: revision.branchId }
    );
    const effectiveValidationContext: ValidationContext = {
      ...validationContext,
      knownHardFacts: {
        ...(validationContext.knownHardFacts ?? {}),
        ...canonicalValidationContext.knownHardFacts
      }
    };

    const validationBaseline = {
      canonRevisionId: this.#store.getActiveNarrativeRevision({ projectId: revision.projectId, branchId: revision.branchId })?.activeRevisionId ?? null
    };
    const allSemanticOverrides = this.#store.listSemanticInterpretationOverrides?.(
      { projectId: revision.projectId, branchId: revision.branchId },
      revision.contentHash
    ) ?? [];
    let semanticOverrides = allSemanticOverrides;
    let confirmedInterpretation: SemanticInterpretation | undefined;
    let confirmedInterpretationRunId: string | undefined;
    if (input.semanticAnalysisRunId) {
      const analysis = this.#store.getChapterAuditRun?.(input.semanticAnalysisRunId);
      if (!analysis || analysis.projectId !== revision.projectId || analysis.branchId !== revision.branchId || analysis.chapterId !== revision.chapterId || analysis.report.sourceTextHash !== computeWorkingTextHash(revision.content)) {
        throw new NarrativeAuthorityError("STALE_REVISION", "[STALE_REVISION] Formal compile requires a persisted semantic analysis bound to the same Source content and scope.");
      }
      const expectedInterpretationVersion = `${analysis.report.interpretation.schemaVersion}:${analysis.report.interpretation.recipeVersion}`;
      if (!input.semanticInterpretationVersion || input.semanticInterpretationVersion !== expectedInterpretationVersion) {
        throw new NarrativeAuthorityError("STALE_REVISION", "[STALE_REVISION] The referenced semantic interpretation version is no longer compatible; re-run author confirmation.");
      }
      confirmedInterpretation = analysis.report.interpretation;
      confirmedInterpretationRunId = input.semanticAnalysisRunId;
      // A re-evaluation writes a new audit run but preserves the corrected
      // candidates' IDs. Corrections still point to the original validated
      // run, so bind them by candidate identity and exact text span here.
      const candidateSpan = (override: SemanticInterpretationOverride) => {
        const candidateId = override.candidateId;
        if (!candidateId) return undefined;
        if (override.candidateKind === "ENTITY") return confirmedInterpretation?.entities.find((item) => item.candidateId === candidateId)?.sourceSpan;
        if (override.candidateKind === "CLAIM") return confirmedInterpretation?.claims.find((item) => item.id === candidateId)?.sourceSpans[0];
        if (override.candidateKind === "EVENT") return confirmedInterpretation?.events.find((item) => item.eventId === candidateId)?.sourceSpans[0];
        return confirmedInterpretation?.knowledgeChanges.find((item) => item.candidateId === candidateId)?.sourceSpans[0];
      };
      semanticOverrides = allSemanticOverrides.filter((override) => {
        const origin = this.#store.getChapterAuditRun?.(override.analysisRunId ?? "");
        const span = candidateSpan(override);
        return origin?.projectId === revision.projectId && origin.branchId === revision.branchId &&
          origin.report.sourceTextHash === analysis.report.sourceTextHash &&
          span?.startOffset === override.sourceSpan.startOffset && span?.endOffset === override.sourceSpan.endOffset &&
          span?.quoteHash === override.sourceSpan.quoteHash;
      });
      if (semanticOverrides.some((override) => override.interpretationVersion !== expectedInterpretationVersion)) {
        throw new NarrativeAuthorityError("STALE_REVISION", "A semantic correction belongs to a different interpretation version; re-run author confirmation.");
      }
    }
    const knowledgeDecisions = input.semanticAnalysisRunId ? (this.#store.listKnowledgeAuthorDecisions?.({ projectId: revision.projectId, branchId: revision.branchId }, input.semanticAnalysisRunId) ?? []) : [];
    const compileRequestFingerprint = this.#compileRequestFingerprint(
      input,
      [...semanticOverrides.map((override) => override.overrideId), ...knowledgeDecisions.map((decision) => decision.id)]
    );

    // A compile operation identity is bound to its source and decision references.
    const existingProposal = this.#store.getChangeSetProposal(`proposal-${input.operationId}`);
    if (existingProposal) {
      if (
        existingProposal.sourceRevisionId !== input.sourceRevisionId ||
        existingProposal.compileRequestFingerprint !== compileRequestFingerprint
      ) {
        throw new NarrativeAuthorityError("COMPILE_OPERATION_ID_REUSE", "Compile operation identity was reused with different material");
      }
      return existingProposal;
    }

    const decisions = this.#loadFindingDecisions(input.findingDecisionIds ?? {}, revision.id, validationBaseline);

    const segments = segmentText(revision.content);

    // Build durable evidence anchors in-memory (atomically persisted with material)
    const segmentAnchors = segments.map((seg, idx) => {
      return buildEvidenceAnchorFromSegment(
        revision.id,
        seg,
        `${input.operationId}-seg-${idx}`,
        input.actor
      );
    });

    const readStore = (this.#store as { getReadBoundary?: () => unknown }).getReadBoundary
      ? (this.#store as unknown as { getReadBoundary: () => unknown }).getReadBoundary()
      : (this.#store as unknown);

    const deterministicExtracted = await this.#extractor.extract(
      revision.content,
      segments,
      { projectId: revision.projectId, branchId: revision.branchId },
      readStore as any
    );
    // Deterministic extraction remains the safety net for compiler candidates,
    // but a compatible, author-confirmed Chapter Audit is merged as semantic
    // supplement. The compiler never calls a fresh model to reinterpret a
    // confirmed source; incompatible text/version was rejected above.
    const extracted = confirmedInterpretation
      ? this.#mergeSemanticInterpretation(deterministicExtracted, confirmedInterpretation, segmentAnchors, confirmedInterpretationRunId ?? input.semanticAnalysisRunId ?? "")
      : deterministicExtracted;
    const semanticMaterial = this.#applySemanticMaterial(extracted, semanticOverrides);

    // Map extracted candidates to valid segment anchors before binding the
    // binding record to evidence provenance.
    for (const candidate of semanticMaterial.hardCanonCandidates) {
      const matchingAnchor = segmentAnchors.find((a) =>
        a.startOffset <= candidate.sourceRange.startOffset && a.endOffset >= candidate.sourceRange.endOffset
      ) ?? segmentAnchors.find((a) =>
        Math.max(a.startOffset, candidate.sourceRange.startOffset) < Math.min(a.endOffset, candidate.sourceRange.endOffset)
      );
      if (matchingAnchor) {
        candidate.evidenceAnchorId = matchingAnchor.id;
      }
    }

    for (const assertion of semanticMaterial.softSemanticAssertions) {
      const matchingAnchor = segmentAnchors.find((a) =>
        a.startOffset <= assertion.sourceRange.startOffset && a.endOffset >= assertion.sourceRange.endOffset
      ) ?? segmentAnchors.find((a) =>
        Math.max(a.startOffset, assertion.sourceRange.startOffset) < Math.min(a.endOffset, assertion.sourceRange.endOffset)
      );
      if (matchingAnchor) {
        assertion.evidenceAnchorId = matchingAnchor.id;
      }
    }

    const authorSelections: Record<string, string> = { ...semanticMaterial.entitySelections };
    for (const decision of Object.values(decisions)) {
      if (decision.kind !== "AUTHOR_DECISION" || !decision.selectedEntityId) continue;
      const targetBundle = this.#store.getCandidateBundle(decision.bundleId);
      const targetFinding = targetBundle?.findings.find((finding) => finding.id === decision.findingId);
      if (targetFinding?.candidateId) authorSelections[targetFinding.candidateId] = decision.selectedEntityId;
    }

    const extraction = this.#identityResolver.resolve(
      { projectId: revision.projectId, branchId: revision.branchId },
      revision.id,
      {
        ...extracted,
        hardCanonCandidates: semanticMaterial.hardCanonCandidates,
        softSemanticAssertions: semanticMaterial.softSemanticAssertions,
        knowledgeCandidates: semanticMaterial.knowledgeCandidates
      },
      readStore as import("@narrative-os/contracts").NarrativeReadStore,
      authorSelections
    );

    const knowledgeMaterial = confirmedInterpretation && confirmedInterpretationRunId
      ? compileKnowledgeMaterial(this.#store, revision, confirmedInterpretationRunId, confirmedInterpretation, segmentAnchors, knowledgeDecisions)
      : { candidates: [], findings: [], references: [] };
    extraction.hardCanonCandidates.push(...knowledgeMaterial.candidates);
    const findings = this.#validator.validate(
      extraction.hardCanonCandidates,
      extraction.softSemanticAssertions,
      extraction.mentions,
      effectiveValidationContext
    );

    findings.push(...knowledgeMaterial.findings);
    const findingDecisionEvaluations: Record<string, FindingDecisionEvaluation> = {};
    for (const finding of findings) {
      const decision = decisions[finding.id];
      if (!decision) continue;
      const mention = extraction.mentions.find((item) => item.id === finding.candidateId);
      const selected = decision.selectedEntityId
        ? (readStore as import("@narrative-os/contracts").NarrativeReadStore).getEntity(decision.selectedEntityId)
        : null;
      const evaluation = evaluateResolution(finding, decision, {
        sourceRevisionId: revision.id,
        selectedEntityInScope: Boolean(selected && selected.projectId === revision.projectId && selected.branchId === revision.branchId),
        selectedEntityAllowed: Boolean(
          decision.selectedEntityId &&
          mention?.resolvedEntityId === decision.selectedEntityId &&
          mention.candidateEntityIds?.includes(decision.selectedEntityId)
        ),
        allowSoftConversion: false
      });
      findingDecisionEvaluations[finding.id] = {
        decisionId: decision.id,
        status: evaluation.resolved ? "VALID" : "INVALID",
        reason: evaluation.reason,
        ...(decision.selectedEntityId ? { selectedEntityId: decision.selectedEntityId } : {})
      };
      if (evaluation.resolved) {
        finding.resolution = {
          kind: decision.kind,
          actor: decision.actor,
          detail: decision.detail,
          decisionId: decision.id,
          persistedDecisionId: decision.id,
          resolvedAt: decision.createdAt
        };
      }
    }
    for (const findingId of Object.keys(decisions)) {
      if (!findings.some((finding) => finding.id === findingId)) {
        throw new NarrativeAuthorityError("DECISION_REVALIDATION_TARGET_MISSING", "Decision target is absent from recompiled material", { findingId });
      }
    }

    const unresolvedFindings = findings.filter(
      (f) => !f.resolution && (f.severity === "BLOCKING" || f.severity === "REVIEW_REQUIRED")
    );
    const retainedWarnings = findings.filter((f) => f.severity === "WARNING");
    const isEligibleForCommit = unresolvedFindings.length === 0;

    const bundleId = `bundle-${input.operationId}`;
    const proposalId = `proposal-${input.operationId}`;

    const provenance: import("@narrative-os/contracts").CompileProvenance = {
      ...(confirmedInterpretation ? { knowledgeDecisionReferences: knowledgeMaterial.references } : {}),
      compilerVersion: input.compilerVersion ?? "1.0.0",
      extractorVersion: input.extractorVersion ?? this.#extractor.version,
      ...(semanticOverrides.length > 0 ? {
        semanticSourceContentHash: revision.contentHash,
        semanticOverrideIds: semanticOverrides.map((override) => override.overrideId)
      } : {}),
      ...(input.modelProvider ? { modelProvider: input.modelProvider } : {}),
      ...(input.modelName ? { modelName: input.modelName } : {}),
      ...(input.promptVersion ? { promptVersion: input.promptVersion } : {}),
      createdAt: Date.now()
    };

    const bundle: CandidateBundle = {
      id: bundleId,
      compileOperationId: input.operationId,
      sourceRevisionId: revision.id,
      draftScope: {
        projectId: revision.projectId,
        branchId: revision.branchId,
        chapterId: revision.chapterId
      },
      isPreview: false,
      lifecycleState: unresolvedFindings.length > 0 ? "REVIEW_REQUIRED" : "COMPLETE",
      provenance,
      mentions: extraction.mentions,
      entities: extraction.entities,
      hardCanonCandidates: extraction.hardCanonCandidates,
      softSemanticAssertions: extraction.softSemanticAssertions,
      knowledgeCandidates: extraction.knowledgeCandidates,
      temporalCandidates: extraction.temporalCandidates,
      findings,
      createdAt: Date.now()
    };

    const proposal: ValidatedChangeSetProposal = {
      id: proposalId,
      compileOperationId: input.operationId,
      sourceRevisionId: revision.id,
      scope: { projectId: revision.projectId, branchId: revision.branchId },
      chapterId: revision.chapterId,
      hardCanonCandidates: extraction.hardCanonCandidates,
      softSemanticAssertions: extraction.softSemanticAssertions,
      identityBindings: [],
      retainedWarnings,
      unresolvedFindings,
      isEligibleForCommit,
      isPreview: false,
      provenance,
      materialVersion: confirmedInterpretation ? 3 : 2,
      validationBaseline,
      findingDecisionIds: input.findingDecisionIds ?? {},
      findingDecisionEvaluations,
      compileRequestFingerprint,
      createdAt: Date.now()
    };

    proposal.identityBindings = extraction.identityBindings;
    const materialDigest = computeMaterialDigest({
      materialVersion: confirmedInterpretation ? 3 : 2,
      compileOperationId: input.operationId,
      sourceRevisionId: revision.id,
      proposalId,
      bundleId,
      hardCanonCandidates: proposal.hardCanonCandidates,
      softSemanticAssertions: proposal.softSemanticAssertions,
      findings,
      identityBindings: proposal.identityBindings,
      validationBaseline: proposal.validationBaseline,
      findingDecisionIds: proposal.findingDecisionIds,
      findingDecisionEvaluations: proposal.findingDecisionEvaluations,
      retainedWarnings: proposal.retainedWarnings,
      unresolvedFindings: proposal.unresolvedFindings,
      isEligibleForCommit: proposal.isEligibleForCommit,
      scope: proposal.scope,
      chapterId: proposal.chapterId,
      compileProvenance: this.#unsignedProvenance(proposal.provenance),
      mentions: bundle.mentions,
      compileRequestFingerprint
    });
    const { signature, signerKeyId } = this.#signer.sign(materialDigest);
    const attestation: CompilerAttestation = {
      compileOperationId: input.operationId,
      sourceRevisionId: revision.id,
      proposalId,
      bundleId,
      materialDigest,
      signature,
      signerKeyId,
      issuedAt: Date.now(),
      materialVersion: confirmedInterpretation ? 3 : 2
    };
    proposal.provenance.compilerAttestation = attestation;

    if (typeof (this.#store as { saveCompilerAuthorityMaterialAtomic?: unknown }).saveCompilerAuthorityMaterialAtomic === "function") {
      (this.#store as unknown as { saveCompilerAuthorityMaterialAtomic: (arg: unknown) => void }).saveCompilerAuthorityMaterialAtomic({
        anchors: segmentAnchors,
        bundle,
        proposal,
        attestation
      });
    }

    return proposal;
  }

  #loadFindingDecisions(
    references: Record<string, string>,
    sourceRevisionId: string,
    validationBaseline: { canonRevisionId: string | null }
  ): Record<string, FindingDecision> {
    const decisions: Record<string, FindingDecision> = {};
    for (const [findingId, decisionId] of Object.entries(references)) {
      const decision = this.#store.getFindingDecision(decisionId);
      if (!decision) {
        throw new NarrativeAuthorityError("FINDING_DECISION_NOT_FOUND", "Finding decision reference does not exist", { findingId, decisionId });
      }
      if (decision.findingId !== findingId || decision.sourceRevisionId !== sourceRevisionId) {
        throw new NarrativeAuthorityError("FINDING_DECISION_TARGET_MISMATCH", "Finding decision does not target this source and finding", { findingId, decisionId });
      }
      if (decision.validationBaseline.canonRevisionId !== validationBaseline.canonRevisionId) {
        throw new NarrativeAuthorityError("STALE_FINDING_DECISION", "Finding decision validation baseline is stale", { findingId, decisionId });
      }
      const targetAttestation = this.#store.getCompilerAttestation(decision.proposalId);
      if (!targetAttestation || targetAttestation.materialDigest !== decision.targetMaterialDigest) {
        throw new NarrativeAuthorityError("FINDING_DECISION_TARGET_MISMATCH", "Finding decision target material no longer matches its attestation", { findingId, decisionId });
      }
      decisions[findingId] = decision;
    }
    return decisions;
  }

  #compileRequestFingerprint(input: FormalCompileInput, semanticOverrideIds: readonly string[] = []): string {
    const material = JSON.stringify({
      sourceRevisionId: input.sourceRevisionId,
      actor: input.actor,
      compilerVersion: input.compilerVersion ?? "1.0.0",
      extractorVersion: input.extractorVersion ?? this.#extractor.version,
      modelProvider: input.modelProvider ?? null,
      modelName: input.modelName ?? null,
      promptVersion: input.promptVersion ?? null,
      semanticAnalysisRunId: input.semanticAnalysisRunId ?? null,
      semanticInterpretationVersion: input.semanticInterpretationVersion ?? null,
      semanticOverrideIds: [...semanticOverrideIds].sort(),
      findingDecisionIds: Object.fromEntries(Object.entries(input.findingDecisionIds ?? {}).sort(([left], [right]) => left.localeCompare(right)))
    });
    return createHash("sha256").update(material, "utf8").digest("hex");
  }

  /** Reuse only scope/content-bound author semantic corrections during formal compile. */
  #applySemanticMaterial(
    extracted: Awaited<ReturnType<SemanticExtractionAdapter["extract"]>>,
    overrides: readonly SemanticInterpretationOverride[]
  ): {
    hardCanonCandidates: typeof extracted.hardCanonCandidates;
    softSemanticAssertions: typeof extracted.softSemanticAssertions;
    knowledgeCandidates: typeof extracted.knowledgeCandidates;
    entitySelections: Record<string, string>;
  } {
    const entitySelections: Record<string, string> = {};
    const sameSpan = (left: { startOffset: number; endOffset: number }, right: { startOffset: number; endOffset: number }) =>
      left.startOffset === right.startOffset && left.endOffset === right.endOffset;
    const correctionFor = (kind: SemanticInterpretationOverride["candidateKind"], span: { startOffset: number; endOffset: number }, candidateId?: string) =>
      overrides.find((override) => {
        if (override.candidateKind !== kind) return false;
        if (candidateId && override.candidateId) {
          return override.candidateId === candidateId;
        }
        return sameSpan(override.sourceSpan, span);
      });

    const hardCanonCandidates = extracted.hardCanonCandidates.filter((candidate) => {
      const rawId = candidate.id.replace(/^semantic-(claim|event)-/, "");
      const override = correctionFor("EVENT", candidate.sourceRange, rawId) ?? correctionFor("CLAIM", candidate.sourceRange, rawId);
      const assertion = override ? (override.correction as Record<string, unknown>).assertion : undefined;
      if (!assertion || typeof assertion !== "object") return true;
      const record = assertion as Record<string, unknown>;
      return record.polarity !== "NEGATED" && (!record.modality || record.modality === "ASSERTED") &&
        (!record.narrativeLayer || record.narrativeLayer === "CURRENT_SCENE");
    });

    for (const candidate of hardCanonCandidates) {
      for (const [index, reference] of (candidate.identityReferences ?? []).entries()) {
        const override = correctionFor("ENTITY", reference.sourceRange);
        const correction = (override?.correction ?? {}) as Record<string, unknown>;
        const resolution = correction.resolution;
        const entityId = typeof correction.entityId === "string"
          ? correction.entityId
          : resolution && typeof resolution === "object" && (resolution as Record<string, unknown>).status === "EXISTING"
            ? (resolution as Record<string, unknown>).entityId
            : undefined;
        if (typeof entityId === "string" && entityId.length > 0) {
          entitySelections[`compiler-mention-${candidate.id}-${reference.payloadKey}-${index}`] = entityId;
        }
      }
    }

    const knowledgeCandidates = (extracted.knowledgeCandidates ?? []).map((candidate) => {
      const span = (candidate as any).sourceRange ?? (candidate as any).sourceSpan;
      const override = span ? correctionFor("KNOWLEDGE", span, candidate.propositionId) : undefined;
      if (!override || typeof override.correction !== "object") return candidate;
      const corr = override.correction as Record<string, unknown>;
      return {
        ...candidate,
        ...(typeof corr.toState === "string" ? { epistemicState: corr.toState as import("@narrative-os/contracts").EpistemicState } : {}),
        ...(typeof corr.channel === "string" ? { acquisitionChannel: corr.channel as import("@narrative-os/contracts").KnowledgeAcquisition["channel"] } : {}),
        ...(typeof corr.propositionId === "string" ? { propositionId: corr.propositionId } : {}),
        ...(typeof corr.holderEntityId === "string" ? { holderEntityId: corr.holderEntityId } : {}),
        ...(override.analysisRunId ? { sourceInterpretationId: override.analysisRunId } : {})
      };
    });

    return {
      hardCanonCandidates,
      softSemanticAssertions: extracted.softSemanticAssertions,
      knowledgeCandidates,
      entitySelections
    };
  }

  #mergeSemanticInterpretation(
    base: Awaited<ReturnType<SemanticExtractionAdapter["extract"]>>,
    interpretation: SemanticInterpretation,
    anchors: readonly { readonly id: string; readonly startOffset: number; readonly endOffset: number }[],
    analysisRunId: string
  ): Awaited<ReturnType<SemanticExtractionAdapter["extract"]>> {
    const anchorFor = (span: { startOffset: number; endOffset: number }): string => {
      const exact = anchors.find((anchor) => anchor.startOffset <= span.startOffset && anchor.endOffset >= span.endOffset);
      if (exact) return exact.id;
      const overlap = anchors.find((anchor) => Math.max(anchor.startOffset, span.startOffset) < Math.min(anchor.endOffset, span.endOffset));
      if (overlap) return overlap.id;
      throw new NarrativeAuthorityError("EVIDENCE_ANCHOR_OUT_OF_BOUNDS", `No evidence anchor covers semantic span [${span.startOffset}, ${span.endOffset}]`);
    };
    const rangeFor = (span: { startOffset: number; endOffset: number }) => ({ startOffset: span.startOffset, endOffset: span.endOffset });
    const candidateEntityId = (ref: { kind: string; entityId?: string; candidateId?: string }): string | undefined => {
      if (ref.kind === "ENTITY" && ref.entityId) return ref.entityId;
      if (ref.kind === "MENTION" && ref.candidateId) {
        return interpretation.entities.find((entity) => entity.candidateId === ref.candidateId)?.resolution.status === "EXISTING"
          ? (interpretation.entities.find((entity) => entity.candidateId === ref.candidateId)?.resolution as { entityId: string }).entityId
          : undefined;
      }
      return undefined;
    };
    const identityReferences = (refs: readonly { ref: any; payloadKey: string }[], span: { startOffset: number; endOffset: number }) => refs
      .filter(({ ref }) => ref?.kind === "MENTION" && typeof ref.text === "string")
      .map(({ ref, payloadKey }) => ({ payloadKey, mentionText: ref.text, sourceRange: rangeFor(span) }));
    // An author-bound interpretation may classify an otherwise matching rule
    // as planning, dream or historical material. A deterministic fallback must
    // not silently restore that material as a current-scene hard candidate.
    const nonCurrentSpans = [...interpretation.claims, ...interpretation.events]
      .filter((item) => item.assertion.narrativeLayer !== "CURRENT_SCENE")
      .flatMap((item) => item.sourceSpans);
    const excludedRuleCandidates = base.hardCanonCandidates.filter((candidate) => nonCurrentSpans.some((span) =>
      span.startOffset <= candidate.sourceRange.startOffset && span.endOffset >= candidate.sourceRange.endOffset));
    const hardCanonCandidates = base.hardCanonCandidates.filter((candidate) => !excludedRuleCandidates.includes(candidate));
    const softSemanticAssertions = [...base.softSemanticAssertions];
    for (const candidate of excludedRuleCandidates) {
      softSemanticAssertions.push({ id: `semantic-layer-soft-${candidate.id}`, assertionType: "EVENT", payload: candidate.payload,
        authorityBasis: "LLM_INFERENCE", evidenceAnchorId: candidate.evidenceAnchorId, sourceRange: candidate.sourceRange,
        confidence: candidate.confidence, interpretiveNotes: "Author-bound analysis places this rule candidate outside the current scene; retain as Soft until its authority/time is resolved." });
    }
    const knowledgeCandidates = [...base.knowledgeCandidates];
    const sameRange = (range: { startOffset: number; endOffset: number }, item: { sourceRange: { startOffset: number; endOffset: number } }) => range.startOffset === item.sourceRange.startOffset && range.endOffset === item.sourceRange.endOffset;

    for (const claim of interpretation.claims) {
      const span = claim.sourceSpans[0];
      if (!span) continue;
      const range = rangeFor(span);
      const refs = [{ ref: claim.subjectEntityRef, payloadKey: "subjectEntityId" }];
      if (claim.object.kind === "ENTITY") refs.push({ ref: claim.object, payloadKey: "objectEntityId" });
      const payload = {
        rawPredicate: claim.rawPredicate,
        predicateId: claim.canonicalization?.predicateId ?? null,
        object: claim.object,
        assertion: claim.assertion,
        ...(candidateEntityId(claim.subjectEntityRef) ? { subjectEntityId: candidateEntityId(claim.subjectEntityRef) } : {})
      };
      const stableSubjectId = candidateEntityId(claim.subjectEntityRef);
      if (stableSubjectId && claim.canonicalization?.predicateId) {
        try { Object.assign(payload, { propositionId: canonicalPropositionId({ ...baseScopeForInterpretation(this.#store, stableSubjectId), subjectEntityId: stableSubjectId, predicateId: claim.canonicalization.predicateId, object: claim.object }) }); }
        catch { /* Unresolved/open material stays a review candidate. */ }
      }
      const duplicateClaim = hardCanonCandidates.some((item) =>
        item.id === `semantic-claim-${claim.id}` ||
        (item.eventType === `Claim:${claim.canonicalization?.predicateId}` && sameRange(range, item) && (item.payload as any)?.rawPredicate === claim.rawPredicate)
      );
      if (claim.assertion.polarity === "POSITIVE" && claim.assertion.modality === "ASSERTED" &&
        claim.assertion.narrativeLayer === "CURRENT_SCENE" && claim.canonicalization?.predicateId && !duplicateClaim) {
        hardCanonCandidates.push({
          id: `semantic-claim-${claim.id}`,
          eventType: `Claim:${claim.canonicalization.predicateId}`,
          payload,
          identityReferences: identityReferences(refs, span),
          authorityBasis: "EXPLICIT_TEXT",
          evidenceAnchorId: anchorFor(span),
          sourceRange: range,
          confidence: claim.assertion.certainty === "EXPLICIT" ? 1 : 0.7,
          riskLevel: "HIGH"
        });
      } else if (!softSemanticAssertions.some((item) => item.id === `semantic-claim-soft-${claim.id}` || (item.assertionType === "CLAIM" && sameRange(range, item) && (item.payload as any)?.rawPredicate === claim.rawPredicate))) {
        softSemanticAssertions.push({
          id: `semantic-claim-soft-${claim.id}`,
          assertionType: "CLAIM",
          payload,
          authorityBasis: "LLM_INFERENCE",
          evidenceAnchorId: anchorFor(span),
          sourceRange: range,
          confidence: 0.6,
          interpretiveNotes: "Reused from the author-confirmed semantic analysis; not a hard Canon candidate."
        });
      }
    }

    for (const event of interpretation.events) {
      const span = event.sourceSpans[0];
      if (!span) continue;
      const range = rangeFor(span);
      const refs = event.participants.map((participant) => ({ ref: participant.entityRef, payloadKey: participant.role.toLowerCase() }));
      const payload = { eventType: event.eventType, participants: event.participants, stateChanges: event.stateChanges, assertion: event.assertion };
      const duplicateEvent = hardCanonCandidates.some((item) =>
        item.id === `semantic-event-${event.eventId}` ||
        (item.eventType === event.eventType && sameRange(range, item) && JSON.stringify((item.payload as any)?.participants) === JSON.stringify(event.participants))
      );
      if (event.assertion.polarity === "POSITIVE" && event.assertion.modality === "ASSERTED" &&
        event.assertion.narrativeLayer === "CURRENT_SCENE" && !duplicateEvent) {
        hardCanonCandidates.push({
          id: `semantic-event-${event.eventId}`,
          eventType: event.eventType,
          payload,
          identityReferences: identityReferences(refs, span),
          authorityBasis: "EXPLICIT_TEXT",
          evidenceAnchorId: anchorFor(span),
          sourceRange: range,
          confidence: event.assertion.certainty === "EXPLICIT" ? 1 : 0.7,
          riskLevel: "HIGH"
        });
      } else if (!softSemanticAssertions.some((item) => item.id === `semantic-event-soft-${event.eventId}` || (item.assertionType === "EVENT" && sameRange(range, item) && (item.payload as any)?.eventType === event.eventType))) {
        softSemanticAssertions.push({
          id: `semantic-event-soft-${event.eventId}`,
          assertionType: "EVENT",
          payload,
          authorityBasis: "LLM_INFERENCE",
          evidenceAnchorId: anchorFor(span),
          sourceRange: range,
          confidence: 0.6,
          interpretiveNotes: "Negated, hypothetical, quoted, remembered or otherwise non-asserted event."
        });
      }
    }

    for (const knowledge of interpretation.knowledgeChanges) {
      const span = knowledge.sourceSpans[0];
      if (!span) continue;
      knowledgeCandidates.push({
        id: `semantic-knowledge-${knowledge.propositionId}-${span.startOffset}`,
        holderEntityId: knowledge.characterEntityId,
        knownFactKey: knowledge.propositionId,
        propositionId: knowledge.propositionId,
        epistemicState: knowledge.toState,
        acquisitionChannel: knowledge.channel,
        sourceInterpretationId: analysisRunId,
        confidence: 0.8,
        evidenceAnchorId: anchorFor(span)
      });
    }

    return { ...base, hardCanonCandidates, softSemanticAssertions, knowledgeCandidates };
  }

  #unsignedProvenance(provenance: import("@narrative-os/contracts").CompileProvenance) {
    const { compilerAttestation: _attestation, ...unsigned } = provenance;
    return unsigned;
  }

  #buildCanonicalValidationContext(scope: { projectId: string; branchId: string }): ValidationContext {
    const activeRevision = this.#store.getActiveNarrativeRevision(scope);
    if (!activeRevision) {
      return {};
    }

    const knownHardFacts: Record<string, unknown> = {};
    const snapshot = this.#store.getHardStateSnapshot(activeRevision.activeRevisionId);
    if (snapshot) {
      for (const [entityId, life] of Object.entries(snapshot.state.characterLifeStatuses)) {
        knownHardFacts[`lifeStatus:${entityId}`] = life.status;
      }
    } else {
      // Snapshots are derived state and may be intentionally deleted before a
      // rebuild.  Recover the validation facts from immutable Canon rather
      // than falling back to caller-selected state.
      for (const event of this.#store.listCanonEventsForRevision(scope, activeRevision.activeRevisionId)) {
        if (event.eventType !== "CharacterLifeStatusChanged") continue;
        const entityId = String(event.payload.characterEntityId ?? "");
        const status = event.payload.status;
        if (entityId && typeof status === "string") {
          knownHardFacts[`lifeStatus:${entityId}`] = status;
        }
      }
    }
    return { knownHardFacts };
  }

  async compilePreview(
    input: PreviewCompileInput,
    validationContext: ValidationContext = {}
  ): Promise<CandidateBundle> {
    const segments = segmentText(input.content);

    const readStore = (this.#store as { getReadBoundary?: () => unknown }).getReadBoundary
      ? (this.#store as unknown as { getReadBoundary: () => unknown }).getReadBoundary()
      : (this.#store as unknown);

    const extracted = await this.#extractor.extract(
      input.content,
      segments,
      { projectId: input.scope.projectId, branchId: input.scope.branchId },
      readStore as any
    );

    const extraction = this.#identityResolver.resolve(
      { projectId: input.scope.projectId, branchId: input.scope.branchId },
      `preview-${input.operationId}`,
      extracted,
      readStore as import("@narrative-os/contracts").NarrativeReadStore
    );

    const findings = this.#validator.validate(
      extraction.hardCanonCandidates,
      extraction.softSemanticAssertions,
      extraction.mentions,
      validationContext
    );

    const provenance = {
      compilerVersion: input.compilerVersion ?? "1.0.0",
      extractorVersion: input.extractorVersion ?? this.#extractor.version,
      ...(input.modelProvider ? { modelProvider: input.modelProvider } : {}),
      ...(input.modelName ? { modelName: input.modelName } : {}),
      ...(input.promptVersion ? { promptVersion: input.promptVersion } : {}),
      createdAt: Date.now()
    };

    const bundle: CandidateBundle = {
      id: `preview-${input.operationId}`,
      compileOperationId: input.operationId,
      sourceRevisionId: null,
      draftScope: input.scope,
      isPreview: true,
      lifecycleState: findings.some((f) => f.severity === "BLOCKING") ? "FAILED" : "COMPLETE",
      provenance,
      mentions: extraction.mentions,
      entities: extraction.entities,
      hardCanonCandidates: extraction.hardCanonCandidates,
      softSemanticAssertions: extraction.softSemanticAssertions,
      knowledgeCandidates: extraction.knowledgeCandidates,
      temporalCandidates: extraction.temporalCandidates,
      findings,
      createdAt: Date.now()
    };

    if (typeof (this.#store as { saveCandidateBundle?: unknown }).saveCandidateBundle === "function") {
      (this.#store as unknown as { saveCandidateBundle: (b: CandidateBundle) => void }).saveCandidateBundle(bundle);
    }
    return bundle;
  }
}

function baseScopeForInterpretation(store: NarrativeStore, subjectEntityId: string) {
  const entity = store.getEntity(subjectEntityId);
  if (!entity) throw new NarrativeAuthorityError("UNRESOLVED_IDENTITY", "Canonical proposition requires an existing subject");
  return { projectId: entity.projectId, branchId: entity.branchId };
}
