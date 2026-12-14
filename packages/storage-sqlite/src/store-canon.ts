import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  NarrativeAuthorityError,
  segmentText,
  evaluateResolution,
  type ActiveNarrativeRevision,
  type CanonEvent,
  type HardNarrativeState,
  type HardStateSnapshot,
  type NarrativeRevision,
  type ProjectBranch,
  type ValidatedChangeSetProposal,
  type ValidationFinding,
  type FindingDecision,
  type ChapterCatalogEntry,
  type ActivateProposalInput,
  type NarrativeBoundary
} from "@narrative-os/contracts";
import { computeMaterialDigest, verifyAuthoritySignature } from "@narrative-os/contracts/attestation";
import { enqueueDerivedWork } from "./store-derived-work.js";

export const DEFAULT_REDUCER_VERSION = "1.0.0";

export function applyCanonEventToState(prevState: HardNarrativeState, event: CanonEvent): HardNarrativeState {
  const nextState: HardNarrativeState = {
    characterLocations: { ...prevState.characterLocations },
    characterLifeStatuses: { ...prevState.characterLifeStatuses },
    itemOwners: { ...prevState.itemOwners },
    factionMemberships: { ...prevState.factionMemberships }
  };

  const payload = event.payload;
  const boundaryOrder = event.narrativeBoundary.orderKey ?? 0;
  const anchorId = event.evidenceAnchorIds[0];

  switch (event.eventType) {
    case "CharacterLocationChanged": {
      const characterId = String(payload.characterEntityId ?? payload.characterId);
      const locationId = String(payload.locationEntityId ?? payload.locationId);
      nextState.characterLocations[characterId] = {
        locationEntityId: locationId,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
    case "CharacterLifeStatusChanged": {
      const characterId = String(payload.characterEntityId ?? payload.characterId);
      const status = (payload.status as "ALIVE" | "DEAD" | "INJURED" | "UNKNOWN") ?? "UNKNOWN";
      nextState.characterLifeStatuses[characterId] = {
        status,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
    case "ItemOwnershipTransferred": {
      const itemId = String(payload.itemEntityId ?? payload.itemId);
      const ownerId = String(payload.newOwnerEntityId ?? payload.ownerEntityId ?? payload.ownerId);
      nextState.itemOwners[itemId] = {
        ownerEntityId: ownerId,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
    case "FactionMembershipChanged": {
      const entityId = String(payload.memberEntityId ?? payload.entityId);
      const factionId = String(payload.factionEntityId ?? payload.factionId);
      const action = payload.action ?? "JOIN"; // JOIN or LEAVE
      const current = nextState.factionMemberships[entityId]?.factionEntityIds ?? [];
      let updated: string[];
      if (action === "LEAVE") {
        updated = current.filter((id) => id !== factionId);
      } else {
        updated = current.includes(factionId) ? current : [...current, factionId];
      }
      nextState.factionMemberships[entityId] = {
        factionEntityIds: updated,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
    default:
      break;
  }

  return nextState;
}

export function createInitialHardState(): HardNarrativeState {
  return {
    characterLocations: {},
    characterLifeStatuses: {},
    itemOwners: {},
    factionMemberships: {}
  };
}

export interface ActivateChangeSetInput {
  proposal: ValidatedChangeSetProposal;
  expectedCurrentRevisionId?: string | null | undefined;
  retconDecisionId?: string | null | undefined;
  restorationDecisionId?: string | null | undefined;
  supersededCanonEventIds?: string[] | undefined;
  operationId: string;
  actor: import("@narrative-os/contracts").Actor;
  origin?: import("@narrative-os/contracts").Provenance | undefined;
}

export function activateChangeSet(
  db: DatabaseSync,
  input: ActivateChangeSetInput,
  now: () => number,
  idGen: () => string
): NarrativeRevision {
  // Check idempotency
  const existingKey = db.prepare("SELECT operation_kind, request_hash, result_json FROM idempotency_keys WHERE operation_id = ?").get(input.operationId) as { operation_kind: string; request_hash: string; result_json: string } | undefined;
  if (existingKey) {
    // Canon activation is command-idempotent, not command-id-ambiguous.  A
    // caller reusing an operation id for another proposal must receive an
    // explicit conflict instead of silently receiving the old revision.
    if (existingKey.operation_kind !== "canon.activate" || existingKey.request_hash !== input.proposal.id) {
      throw new NarrativeAuthorityError(
        "IDEMPOTENCY_CONFLICT",
        "Operation ID was already used for a different Canon activation request",
        { operationId: input.operationId }
      );
    }
    return JSON.parse(existingKey.result_json) as NarrativeRevision;
  }

  if (input.proposal.isPreview) {
    throw new NarrativeAuthorityError("PREVIEW_CANON_MUTATION_PROHIBITED", "Preview proposals cannot activate Canon");
  }

  if (!input.proposal.isEligibleForCommit) {
    throw new NarrativeAuthorityError("INELIGIBLE_PROPOSAL", "Proposal is not eligible for Canon activation");
  }

  if (input.proposal.unresolvedFindings?.some((f: ValidationFinding) => f.severity === "BLOCKING" || f.severity === "REVIEW_REQUIRED")) {
    throw new NarrativeAuthorityError("UNRESOLVED_FINDINGS_EXIST", "Cannot activate proposal with unresolved blocking or review-required findings");
  }

  // L03-J: Verify proposal against persisted store and ensure evidence anchors exist
  const persistedProposalRow = db.prepare("SELECT * FROM changeset_proposals WHERE id = ?").get(input.proposal.id) as Record<string, unknown> | undefined;
  if (!persistedProposalRow) {
    throw new NarrativeAuthorityError("PROPOSAL_NOT_FOUND", `ChangeSet proposal '${input.proposal.id}' not found in authority store`);
  }
  const persistedProposal: ValidatedChangeSetProposal = {
    id: String(persistedProposalRow.id),
    compileOperationId: String(persistedProposalRow.compile_operation_id),
    sourceRevisionId: String(persistedProposalRow.source_revision_id),
    scope: { projectId: String(persistedProposalRow.project_id), branchId: String(persistedProposalRow.branch_id) },
    chapterId: String(persistedProposalRow.chapter_id),
    hardCanonCandidates: JSON.parse(String(persistedProposalRow.hard_canon_candidates_json)),
    softSemanticAssertions: JSON.parse(String(persistedProposalRow.soft_semantic_assertions_json)),
    identityBindings: JSON.parse(String(persistedProposalRow.identity_bindings_json)),
    retainedWarnings: JSON.parse(String(persistedProposalRow.retained_warnings_json)),
    unresolvedFindings: JSON.parse(String(persistedProposalRow.unresolved_findings_json)),
    isEligibleForCommit: Number(persistedProposalRow.is_eligible_for_commit) === 1,
    isPreview: Number(persistedProposalRow.is_preview) === 1,
    provenance: JSON.parse(String(persistedProposalRow.provenance_json)),
    createdAt: Number(persistedProposalRow.created_at),
    materialVersion: Number(persistedProposalRow.material_version ?? 1) as 1 | 2 | 3,
    validationBaseline: persistedProposalRow.validation_baseline_json
      ? JSON.parse(String(persistedProposalRow.validation_baseline_json))
      : undefined,
    findingDecisionIds: persistedProposalRow.finding_decision_ids_json
      ? JSON.parse(String(persistedProposalRow.finding_decision_ids_json))
      : undefined,
    findingDecisionEvaluations: persistedProposalRow.finding_decision_evaluations_json
      ? JSON.parse(String(persistedProposalRow.finding_decision_evaluations_json))
      : undefined,
    ...(persistedProposalRow.compile_request_fingerprint
      ? { compileRequestFingerprint: String(persistedProposalRow.compile_request_fingerprint) }
      : {})
  };

  if (
    persistedProposal.sourceRevisionId !== input.proposal.sourceRevisionId ||
    persistedProposal.scope.projectId !== input.proposal.scope.projectId ||
    persistedProposal.scope.branchId !== input.proposal.scope.branchId ||
    persistedProposal.hardCanonCandidates.length !== input.proposal.hardCanonCandidates.length
  ) {
    throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", "Caller proposal does not match persisted proposal");
  }

  for (let i = 0; i < persistedProposal.hardCanonCandidates.length; i++) {
    const pCand = persistedProposal.hardCanonCandidates[i]!;
    const inCand = input.proposal.hardCanonCandidates[i]!;
    if (
      pCand.id !== inCand.id ||
      pCand.evidenceAnchorId !== inCand.evidenceAnchorId ||
      JSON.stringify(pCand.payload) !== JSON.stringify(inCand.payload)
    ) {
      throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", "Caller proposal does not match persisted proposal");
    }
  }

  if (input.retconDecisionId && input.restorationDecisionId) {
    throw new NarrativeAuthorityError("CONFLICTING_DECISION_INPUT", "Cannot bind both a retcon and restoration decision in a single activation");
  }

  // AUDIT-7 & Fail Closed: Verify proposal candidates against authoritative immutable CandidateBundle
  const bundleRow = db.prepare("SELECT id, hard_canon_candidates_json, soft_semantic_assertions_json, findings_json, mentions_json FROM candidate_bundles WHERE compile_operation_id = ?").get(persistedProposal.compileOperationId) as {
    id: string;
    hard_canon_candidates_json: string;
    soft_semantic_assertions_json?: string;
    findings_json?: string;
    mentions_json: string;
  } | undefined;
  if (!bundleRow) {
    throw new NarrativeAuthorityError("COMPILER_BUNDLE_NOT_FOUND", `Authoritative compiler bundle for proposal '${persistedProposal.id}' not found; activation must fail closed`);
  }

  const bundleCandidates = JSON.parse(bundleRow.hard_canon_candidates_json) as typeof persistedProposal.hardCanonCandidates;
  if (bundleCandidates.length !== persistedProposal.hardCanonCandidates.length) {
    throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", "Proposal candidate count does not match compiled bundle candidates");
  }
  for (let i = 0; i < bundleCandidates.length; i++) {
    const bCand = bundleCandidates[i]!;
    const pCand = persistedProposal.hardCanonCandidates[i]!;
    if (
      bCand.id !== pCand.id ||
      bCand.eventType !== pCand.eventType ||
      bCand.evidenceAnchorId !== pCand.evidenceAnchorId ||
      JSON.stringify(bCand.payload) !== JSON.stringify(pCand.payload)
    ) {
      throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", "Proposal candidate payloads do not match authoritative compiler bundle");
    }
  }

  // AUDIT-19 & AUDIT-20: Enforce compiler authority boundary.
  // Proposals must originate from an authoritative formal compiler run, not unverified raw persistence writes.
  if (
    !persistedProposal.provenance?.compilerVersion ||
    persistedProposal.provenance.compilerVersion === "forged" ||
    persistedProposal.provenance.extractorVersion === "forged"
  ) {
    throw new NarrativeAuthorityError(
      "UNAUTHORIZED_COMPILER_MATERIAL",
      `Proposal '${persistedProposal.id}' has forged or missing compiler provenance`
    );
  }

  // AUDIT-22 & AUDIT-23: Verify unforgeable compiler attestation in authority ledger
  const attestationRow = db.prepare(
    "SELECT * FROM compiler_attestations WHERE proposal_id = ?"
  ).get(persistedProposal.id) as {
    proposal_id: string;
    bundle_id: string;
    compile_operation_id: string;
    source_revision_id: string;
    material_digest: string;
    signature: string;
    signer_key_id: string;
    issued_at: number;
    material_version?: number;
  } | undefined;

  if (!attestationRow) {
    throw new NarrativeAuthorityError(
      "UNAUTHORIZED_COMPILER_MATERIAL",
      `Proposal '${persistedProposal.id}' has no authentic compiler attestation in ledger`
    );
  }

  // Cross-reference checks with persisted bundle and proposal
  if (
    attestationRow.bundle_id !== bundleRow.id ||
    attestationRow.compile_operation_id !== persistedProposal.compileOperationId ||
    attestationRow.source_revision_id !== persistedProposal.sourceRevisionId
  ) {
    throw new NarrativeAuthorityError(
      "PROPOSAL_INTEGRITY_VIOLATION",
      `Compiler attestation bindings do not match persisted proposal or bundle`
    );
  }

  // Recompute material digest from persisted bundle & proposal
  const materialVersion = Number(attestationRow.material_version ?? 1) as 1 | 2 | 3;
  if (![1, 2, 3].includes(materialVersion)) throw new NarrativeAuthorityError("UNSUPPORTED_MATERIAL_VERSION", "Unsupported compiler material version");
  if (materialVersion !== (persistedProposal.materialVersion ?? 1)) {
    throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", "Proposal and attestation material versions do not match");
  }
  const recomputedDigest = computeMaterialDigest({
    materialVersion,
    compileOperationId: persistedProposal.compileOperationId,
    sourceRevisionId: persistedProposal.sourceRevisionId,
    proposalId: persistedProposal.id,
    bundleId: bundleRow.id,
    hardCanonCandidates: persistedProposal.hardCanonCandidates,
    softSemanticAssertions: persistedProposal.softSemanticAssertions,
    findings: JSON.parse(String(bundleRow.findings_json ?? "[]")),
    identityBindings: persistedProposal.identityBindings,
    validationBaseline: persistedProposal.validationBaseline,
    findingDecisionIds: persistedProposal.findingDecisionIds,
    findingDecisionEvaluations: persistedProposal.findingDecisionEvaluations,
    retainedWarnings: persistedProposal.retainedWarnings,
    unresolvedFindings: persistedProposal.unresolvedFindings,
    isEligibleForCommit: persistedProposal.isEligibleForCommit,
    scope: persistedProposal.scope,
    chapterId: persistedProposal.chapterId,
    compileProvenance: (() => {
      const { compilerAttestation: _attestation, ...unsigned } = persistedProposal.provenance;
      return unsigned;
    })(),
    mentions: JSON.parse(bundleRow.mentions_json),
    ...(persistedProposal.compileRequestFingerprint
      ? { compileRequestFingerprint: persistedProposal.compileRequestFingerprint }
      : {})
  });

  if (attestationRow.material_digest !== recomputedDigest) {
    throw new NarrativeAuthorityError(
      "PROPOSAL_INTEGRITY_VIOLATION",
      `Persisted material digest does not match attested digest in ledger`
    );
  }

  // Verify cryptographic signature with Compiler Authority public key
  const isSigValid = verifyAuthoritySignature({
    signerKeyId: attestationRow.signer_key_id,
    materialDigest: attestationRow.material_digest,
    signature: attestationRow.signature
  });

  if (!isSigValid) {
    throw new NarrativeAuthorityError(
      "UNAUTHORIZED_COMPILER_MATERIAL",
      `Compiler attestation signature verification failed for proposal '${persistedProposal.id}'`
    );
  }

  // Load authoritative source revision content to verify deterministic segmentation
  const sourceRevRow = db.prepare(
    "SELECT content FROM source_revisions WHERE id = ?"
  ).get(persistedProposal.sourceRevisionId) as { content: string } | undefined;
  if (!sourceRevRow) {
    throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", `Source revision '${persistedProposal.sourceRevisionId}' not found`);
  }

  const authenticSegments = segmentText(sourceRevRow.content);

  // Verify that an authentic compiler segmentation operation exists in the authority ledger
  const segOpRow = db.prepare(
    "SELECT operation_id FROM idempotency_keys WHERE operation_id LIKE ? AND operation_kind = 'evidence.create'"
  ).get(`${persistedProposal.compileOperationId}-seg-%`) as { operation_id: string } | undefined;
  if (!segOpRow) {
    throw new NarrativeAuthorityError(
      "UNAUTHORIZED_COMPILER_MATERIAL",
      `Compiler segmentation operation for '${persistedProposal.compileOperationId}' was not found in authority ledger`
    );
  }

  for (const cand of persistedProposal.hardCanonCandidates) {
    if (!cand.evidenceAnchorId) {
      throw new NarrativeAuthorityError(
        "UNAUTHORIZED_COMPILER_MATERIAL",
        `Candidate '${cand.id}' is missing required compiler evidence anchor`
      );
    }
    const anchorRow = db.prepare(
      "SELECT id, source_revision_id, start_offset, end_offset, quoted_text, origin_json FROM evidence_anchors WHERE id = ?"
    ).get(cand.evidenceAnchorId) as { id: string; source_revision_id: string; start_offset: number; end_offset: number; quoted_text: string; origin_json: string } | undefined;
    if (!anchorRow) {
      throw new NarrativeAuthorityError("EVIDENCE_ANCHOR_NOT_FOUND", `Evidence anchor '${cand.evidenceAnchorId}' does not exist`);
    }
    if (anchorRow.source_revision_id !== persistedProposal.sourceRevisionId) {
      throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", `Evidence anchor '${cand.evidenceAnchorId}' does not belong to proposal source revision`);
    }
    const origin = JSON.parse(anchorRow.origin_json) as { source?: string; detail?: string };
    if (origin.source !== "segmentation-engine") {
      throw new NarrativeAuthorityError(
        "UNAUTHORIZED_COMPILER_MATERIAL",
        `Evidence anchor '${cand.evidenceAnchorId}' was not produced by compiler segmentation engine`
      );
    }

    // AUDIT-21: Verify evidence anchor against deterministic compiler segmentation of source revision
    const matchingSeg = authenticSegments.find(
      (s) => s.startOffset === Number(anchorRow.start_offset) &&
             s.endOffset === Number(anchorRow.end_offset) &&
             s.text === anchorRow.quoted_text
    );
    if (!matchingSeg) {
      throw new NarrativeAuthorityError(
        "UNAUTHORIZED_COMPILER_MATERIAL",
        `Evidence anchor '${cand.evidenceAnchorId}' does not correspond to any authentic compiler segmentation segment`
      );
    }

    const segIndex = authenticSegments.indexOf(matchingSeg);
    const expectedHash = createHash("sha256").update(matchingSeg.text, "utf8").digest("hex").slice(0, 12);
    const expectedDetail = `offset:[${matchingSeg.startOffset},${matchingSeg.endOffset}],hash:${expectedHash}`;

    if (origin.detail !== expectedDetail) {
      throw new NarrativeAuthorityError(
        "UNAUTHORIZED_COMPILER_MATERIAL",
        `Evidence anchor '${cand.evidenceAnchorId}' origin detail does not match deterministic compiler segmentation output`
      );
    }

    // Verify corresponding compiler segmentation operation in authority ledger
    const expectedOpId = `${persistedProposal.compileOperationId}-seg-${segIndex}`;
    const specificSegOp = db.prepare(
      "SELECT operation_id FROM idempotency_keys WHERE operation_id = ? AND operation_kind = 'evidence.create'"
    ).get(expectedOpId) as { operation_id: string } | undefined;
    if (!specificSegOp) {
      throw new NarrativeAuthorityError(
        "UNAUTHORIZED_COMPILER_MATERIAL",
        `Compiler segmentation operation '${expectedOpId}' was not found in authority ledger`
      );
    }

    if (cand.eventType === "CharacterKnowledgeChanged") {
      if (materialVersion !== 3 || cand.authorityBasis !== "AUTHOR_DECISION") throw new NarrativeAuthorityError("UNAUTHORIZED_KNOWLEDGE_MATERIAL", "Knowledge activation requires v3 author-confirmed material");
      const decision = db.prepare("SELECT record_json FROM knowledge_author_decisions WHERE id = ?").get(String(cand.payload.authorDecisionId)) as { record_json: string } | undefined;
      if (!decision || JSON.stringify(JSON.parse(decision.record_json)) !== JSON.stringify(cand.payload.authorDecision)) throw new NarrativeAuthorityError("KNOWLEDGE_DECISION_MISMATCH", "Signed decision does not match the immutable author record");
      const record = JSON.parse(decision.record_json) as import("@narrative-os/contracts").KnowledgeAuthorDecision;
      const latest = db.prepare("SELECT id FROM knowledge_author_decisions WHERE project_id = ? AND branch_id = ? AND analysis_run_id = ? AND candidate_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(record.projectId, record.branchId, record.analysisRunId, record.candidateId) as { id: string } | undefined;
      if (record.actor.kind !== "user" || record.action !== "CONFIRM" || latest?.id !== record.id || record.projectId !== persistedProposal.scope.projectId || record.branchId !== persistedProposal.scope.branchId || record.chapterId !== persistedProposal.chapterId) throw new NarrativeAuthorityError("STALE_KNOWLEDGE_DECISION", "Knowledge decision is stale or unauthorized");
      const proposition = cand.payload.proposition as { subjectEntityId: string; object: { kind: string; entityId?: string } };
      for (const entityId of [proposition.subjectEntityId, ...(proposition.object.kind === "ENTITY" ? [proposition.object.entityId] : [])]) {
        const entityScope = db.prepare("SELECT project_id, branch_id FROM entities WHERE id = ?").get(entityId!) as { project_id: string; branch_id: string } | undefined;
        if (!entityScope || entityScope.project_id !== persistedProposal.scope.projectId || entityScope.branch_id !== persistedProposal.scope.branchId) throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", "Knowledge proposition entity is outside scope");
      }
    }

    if (cand.payload) {
      for (const [key, val] of Object.entries(cand.payload)) {
        if (typeof val === "string" && (key.toLowerCase().includes("entityid") || key.toLowerCase().includes("ownerid"))) {
          if (materialVersion === 3 && cand.eventType === "CharacterKnowledgeChanged") {
            const entityScope = db.prepare("SELECT project_id, branch_id FROM entities WHERE id = ?").get(val) as { project_id: string; branch_id: string } | undefined;
            if (!entityScope || entityScope.project_id !== persistedProposal.scope.projectId || entityScope.branch_id !== persistedProposal.scope.branchId) throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", "Knowledge entity is outside proposal scope");
          } else if (materialVersion >= 2) {
            const binding = persistedProposal.identityBindings.find((item) =>
              item.candidateId === cand.id &&
              item.payloadKey === key &&
              item.entityId === val &&
              item.evidenceAnchorId === cand.evidenceAnchorId &&
              item.sourceRange.startOffset >= cand.sourceRange.startOffset &&
              item.sourceRange.endOffset <= cand.sourceRange.endOffset
            );
            if (!binding) {
              throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", `Candidate entity '${val}' lacks a resolved mention binding`);
            }
            const relativeStart = binding.sourceRange.startOffset - Number(anchorRow.start_offset);
            const relativeEnd = binding.sourceRange.endOffset - Number(anchorRow.start_offset);
            if (relativeStart < 0 || relativeEnd > anchorRow.quoted_text.length ||
              anchorRow.quoted_text.slice(relativeStart, relativeEnd) !== binding.mentionText) {
              throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", `Candidate entity '${val}' binding does not match source mention text`);
            }
            const entityScope = db.prepare("SELECT project_id, branch_id FROM entities WHERE id = ?").get(val) as { project_id: string; branch_id: string } | undefined;
            if (!entityScope || entityScope.project_id !== persistedProposal.scope.projectId || entityScope.branch_id !== persistedProposal.scope.branchId) {
              throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", `Candidate entity '${val}' is outside proposal scope`);
            }
          } else if (val && !anchorRow.quoted_text.includes(val)) {
            throw new NarrativeAuthorityError("PROPOSAL_INTEGRITY_VIOLATION", `Candidate entity '${val}' is not grounded in evidence anchor text: '${anchorRow.quoted_text}'`);
          }
        }
      }
    }
  }

  const proposal = persistedProposal;

  if (proposal.isPreview) {
    throw new NarrativeAuthorityError("PREVIEW_CANON_MUTATION_PROHIBITED", "Preview proposals cannot activate Canon");
  }

  if (!proposal.isEligibleForCommit) {
    throw new NarrativeAuthorityError("INELIGIBLE_PROPOSAL", "Proposal is not eligible for Canon activation");
  }

  if (proposal.unresolvedFindings.some((f) => f.severity === "BLOCKING" || f.severity === "REVIEW_REQUIRED")) {
    throw new NarrativeAuthorityError("UNRESOLVED_FINDINGS_EXIST", "Cannot activate proposal with unresolved blocking or review-required findings");
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const scope = proposal.scope;

    // Check current active revision
    const currentActiveRow = db.prepare(`
      SELECT active_revision_id, activated_at FROM active_narrative_revisions
      WHERE project_id = ? AND branch_id = ?
    `).get(scope.projectId, scope.branchId) as { active_revision_id: string } | undefined;

    const currentActiveId = currentActiveRow ? currentActiveRow.active_revision_id : null;

    // Resolve decision ownership/consumption before the compile baseline
    // check so retries report the durable decision failure deterministically.
    if (input.retconDecisionId) {
      const decisionRow = db.prepare("SELECT project_id, branch_id, resulting_narrative_revision_id FROM retcon_decisions WHERE id = ?")
        .get(input.retconDecisionId) as { project_id: string; branch_id: string; resulting_narrative_revision_id?: string | null } | undefined;
      if (decisionRow && (decisionRow.project_id !== scope.projectId || decisionRow.branch_id !== scope.branchId)) {
        throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", "Retcon decision belongs to another project or branch");
      }
      if (decisionRow?.resulting_narrative_revision_id) {
        throw new NarrativeAuthorityError("DECISION_ALREADY_COMPLETED", "Retcon decision has already completed");
      }
    }
    if (input.restorationDecisionId) {
      const decisionRow = db.prepare("SELECT project_id, branch_id, resulting_narrative_revision_id FROM restoration_decisions WHERE id = ?")
        .get(input.restorationDecisionId) as { project_id: string; branch_id: string; resulting_narrative_revision_id?: string | null } | undefined;
      if (decisionRow && (decisionRow.project_id !== scope.projectId || decisionRow.branch_id !== scope.branchId)) {
        throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", "Restoration decision belongs to another project or branch");
      }
      if (decisionRow?.resulting_narrative_revision_id) {
        throw new NarrativeAuthorityError("DECISION_ALREADY_COMPLETED", "Restoration decision has already completed");
      }
    }

    if ((proposal.validationBaseline?.canonRevisionId ?? null) !== currentActiveId) {
      throw new NarrativeAuthorityError("STALE_VALIDATION_BASELINE", "Compiler validation baseline is no longer current", {
        expected: proposal.validationBaseline?.canonRevisionId ?? null,
        actual: currentActiveId
      });
    }

    for (const [findingId, decisionId] of Object.entries(proposal.findingDecisionIds ?? {})) {
      const evaluation = proposal.findingDecisionEvaluations?.[findingId];
      if (!evaluation || evaluation.decisionId !== decisionId || evaluation.status !== "VALID") {
        throw new NarrativeAuthorityError("INVALID_FINDING_DECISION", "Finding decision did not pass signed revalidation", { findingId, decisionId });
      }
      const decisionRow = db.prepare(`
        SELECT id, finding_id, bundle_id, proposal_id, source_revision_id, decision_kind, detail,
               actor_kind, actor_id, revalidation_status, selected_entity_id, target_material_digest,
               validation_baseline_json, created_at
        FROM compiler_finding_decisions WHERE id = ?
      `).get(decisionId) as {
        id: string; finding_id: string; bundle_id: string; proposal_id: string; source_revision_id: string;
        decision_kind: FindingDecision["kind"]; detail: string; actor_kind: "user" | "agent"; actor_id: string;
        revalidation_status: FindingDecision["revalidationStatus"]; selected_entity_id: string | null;
        target_material_digest: string; validation_baseline_json: string; created_at: number;
      } | undefined;
      if (!decisionRow || decisionRow.finding_id !== findingId ||
        decisionRow.source_revision_id !== proposal.sourceRevisionId || decisionRow.actor_kind !== "user" ||
        JSON.parse(decisionRow.validation_baseline_json).canonRevisionId !== currentActiveId) {
        throw new NarrativeAuthorityError("INVALID_FINDING_DECISION", "Persisted finding decision is missing, foreign, or stale", { findingId, decisionId });
      }
      const targetDigest = db.prepare(`
        SELECT att.material_digest
        FROM compiler_finding_decisions decision
        JOIN compiler_attestations att ON att.proposal_id = decision.proposal_id
        WHERE decision.id = ?
      `).get(decisionId) as { material_digest: string } | undefined;
      if (!targetDigest || targetDigest.material_digest !== decisionRow.target_material_digest) {
        throw new NarrativeAuthorityError("INVALID_FINDING_DECISION", "Finding decision target material no longer matches its attestation", { findingId, decisionId });
      }
      const bundleFindings = JSON.parse(bundleRow.findings_json ?? "[]") as ValidationFinding[];
      const bundleMentions = JSON.parse(bundleRow.mentions_json) as Array<{
        id: string; resolvedEntityId?: string | null; candidateEntityIds?: string[];
      }>;
      const finding = bundleFindings.find((item) => item.id === findingId);
      const mention = bundleMentions.find((item) => item.id === finding?.candidateId);
      const selectedScope = decisionRow.selected_entity_id
        ? db.prepare("SELECT project_id, branch_id FROM entities WHERE id = ?").get(decisionRow.selected_entity_id) as { project_id: string; branch_id: string } | undefined
        : undefined;
      const decision: FindingDecision = {
        id: decisionRow.id,
        findingId: decisionRow.finding_id,
        bundleId: decisionRow.bundle_id,
        proposalId: decisionRow.proposal_id,
        sourceRevisionId: decisionRow.source_revision_id,
        kind: decisionRow.decision_kind,
        actor: { kind: decisionRow.actor_kind, id: decisionRow.actor_id },
        detail: decisionRow.detail,
        revalidationStatus: decisionRow.revalidation_status,
        ...(decisionRow.selected_entity_id ? { selectedEntityId: decisionRow.selected_entity_id } : {}),
        targetMaterialDigest: decisionRow.target_material_digest,
        validationBaseline: JSON.parse(decisionRow.validation_baseline_json),
        createdAt: Number(decisionRow.created_at)
      };
      const finalEvaluation = finding ? evaluateResolution(finding, decision, {
        sourceRevisionId: proposal.sourceRevisionId,
        selectedEntityInScope: Boolean(selectedScope && selectedScope.project_id === proposal.scope.projectId && selectedScope.branch_id === proposal.scope.branchId),
        selectedEntityAllowed: Boolean(decision.selectedEntityId && mention?.resolvedEntityId === decision.selectedEntityId && mention.candidateEntityIds?.includes(decision.selectedEntityId)),
        allowSoftConversion: false
      }) : { resolved: false };
      if (!finalEvaluation.resolved) {
        throw new NarrativeAuthorityError("INVALID_FINDING_DECISION", "Finding decision failed final deterministic revalidation", { findingId, decisionId });
      }
    }

    if (input.expectedCurrentRevisionId !== undefined && input.expectedCurrentRevisionId !== currentActiveId) {
      throw new NarrativeAuthorityError("STALE_AUTHORITY", "Base narrative revision mismatch", {
        expected: input.expectedCurrentRevisionId,
        actual: currentActiveId
      });
    }

    // Get previous revision number
    let revisionNumber = 1;
    let priorState = createInitialHardState();
    if (currentActiveId) {
      const parentRow = db.prepare("SELECT revision_number FROM narrative_revisions WHERE id = ?").get(currentActiveId) as { revision_number: number } | undefined;
      if (parentRow) {
        revisionNumber = Number(parentRow.revision_number) + 1;
      }
      // Reconstruct or fetch prior snapshot
      const snapshotRow = db.prepare(`
        SELECT state_json FROM hard_state_snapshots
        WHERE project_id = ? AND branch_id = ? AND narrative_revision_id = ?
      `).get(scope.projectId, scope.branchId, currentActiveId) as { state_json: string } | undefined;

      if (snapshotRow) {
        priorState = JSON.parse(snapshotRow.state_json);
      } else {
        // L03-I: Replay all events up to currentActiveId from Canon Event Ledger
        const events = listCanonEventsForBranch(db, scope);
        const parentRev = db.prepare("SELECT revision_number FROM narrative_revisions WHERE id = ?").get(currentActiveId) as { revision_number: number } | undefined;
        const maxSeq = parentRev ? Number(parentRev.revision_number) : 0;
        for (const event of events) {
          const rev = db.prepare("SELECT revision_number FROM narrative_revisions WHERE id = ?").get(event.narrativeRevisionId) as { revision_number: number } | undefined;
          if (rev && Number(rev.revision_number) <= maxSeq) {
            priorState = applyCanonEventToState(priorState, event);
          }
        }
      }
    }

    const narrativeRevisionId = `nr-${idGen()}`;
    const timestamp = now();
    const canonEventIds: string[] = proposal.hardCanonCandidates.map(() => `ce-${idGen()}`);
    let currentState = priorState;

    const revision: NarrativeRevision = {
      id: narrativeRevisionId,
      projectId: scope.projectId,
      branchId: scope.branchId,
      revisionNumber,
      parentRevisionId: currentActiveId,
      sourceRevisionId: proposal.sourceRevisionId,
      changeSetProposalId: proposal.id,
      canonEventIds,
      activatedAt: timestamp,
      actor: input.actor,
      provenance: input.origin ?? { source: "compiler-proposal", detail: proposal.id }
    };

    // 1. Insert narrative_revisions FIRST so canon_events foreign key is satisfied
    db.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id, source_revision_id,
        changeset_proposal_id, canon_event_ids_json, activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      revision.id,
      revision.projectId,
      revision.branchId,
      revision.revisionNumber,
      revision.parentRevisionId,
      revision.sourceRevisionId,
      revision.changeSetProposalId,
      JSON.stringify(revision.canonEventIds),
      revision.activatedAt,
      JSON.stringify(revision.actor),
      JSON.stringify(revision.provenance)
    );

    // 2. Insert canon_events and project state
    for (let i = 0; i < proposal.hardCanonCandidates.length; i++) {
      const candidate = proposal.hardCanonCandidates[i]!;
      const eventId = canonEventIds[i]!;

      const canonEvent: CanonEvent = {
        id: eventId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        narrativeRevisionId,
        sequence: i + 1,
        eventType: candidate.eventType,
        payload: candidate.payload,
        narrativeBoundary: candidate.eventType === "CharacterKnowledgeChanged"
          ? (() => { const boundary = candidate.payload.effectiveBoundary as import("@narrative-os/contracts").NarrativeBoundary; return boundary.kind === "START_OF_STORY" ? { ...boundary, chapterId: "START_OF_STORY", orderKey: 0 } : boundary; })()
          : { chapterId: proposal.chapterId, orderKey: revisionNumber * 1000 + (i + 1) },
        sourceRevisionId: proposal.sourceRevisionId,
        evidenceAnchorIds: candidate.eventType === "CharacterKnowledgeChanged"
          ? candidate.payload.evidenceAnchorIds as string[] : [candidate.evidenceAnchorId],
        changeSetProposalId: proposal.id,
        authorityBasis: candidate.authorityBasis ?? "EXPLICIT_TEXT",
        createdAt: timestamp
      };

      db.prepare(`
        INSERT INTO canon_events (
          id, project_id, branch_id, narrative_revision_id, sequence, event_type,
          payload_json, boundary_chapter_id, boundary_order_key, source_revision_id,
          evidence_anchor_ids_json, changeset_proposal_id, authority_basis, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        canonEvent.id,
        canonEvent.projectId,
        canonEvent.branchId,
        canonEvent.narrativeRevisionId,
        canonEvent.sequence,
        canonEvent.eventType,
        JSON.stringify(canonEvent.payload),
        canonEvent.narrativeBoundary.chapterId ?? "",
        canonEvent.narrativeBoundary.orderKey ?? 0,
        canonEvent.sourceRevisionId,
        JSON.stringify(canonEvent.evidenceAnchorIds),
        canonEvent.changeSetProposalId,
        canonEvent.authorityBasis,
        canonEvent.createdAt
      );

      currentState = applyCanonEventToState(currentState, canonEvent);
    }

    // Auto-register proposal chapter into project_chapters if missing
    const existingChapterOrder = db.prepare("SELECT narrative_order FROM project_chapters WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
      .get(scope.projectId, scope.branchId, proposal.chapterId) as { narrative_order: number } | undefined;
    if (!existingChapterOrder) {
      const parsedOrder = parseInt(proposal.chapterId.replace(/\D/g, "") || "", 10);
      const maxOrderRow = db.prepare("SELECT COALESCE(MAX(narrative_order), 0) AS max_order FROM project_chapters WHERE project_id = ? AND branch_id = ?")
        .get(scope.projectId, scope.branchId) as { max_order: number };
      const nextOrder = !isNaN(parsedOrder) && parsedOrder > 0 ? parsedOrder : Number(maxOrderRow.max_order) + 10;
      registerChapterOrder(db, {
        projectId: scope.projectId,
        branchId: scope.branchId,
        chapterId: proposal.chapterId,
        narrativeOrder: nextOrder,
        createdAt: timestamp
      }, now);
    }

    // Explicit 1-to-1 Decision Binding (No heuristics: chapterId, entity overlap, or origin.detail)
    let hasSupersessions = false;
    if (input.retconDecisionId) {
      const decisionRow = db.prepare("SELECT * FROM retcon_decisions WHERE id = ?").get(input.retconDecisionId) as Record<string, unknown> | undefined;
      if (!decisionRow) {
        throw new NarrativeAuthorityError("RETCON_DECISION_NOT_FOUND", `Retcon decision '${input.retconDecisionId}' not found`);
      }
      if (String(decisionRow.project_id) !== scope.projectId || String(decisionRow.branch_id) !== scope.branchId) {
        throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Retcon decision '${input.retconDecisionId}' belongs to '${decisionRow.project_id}/${decisionRow.branch_id}', not '${scope.projectId}/${scope.branchId}'`);
      }
      if (decisionRow.resulting_narrative_revision_id) {
        throw new NarrativeAuthorityError("DECISION_ALREADY_COMPLETED", `Retcon decision '${input.retconDecisionId}' has already completed with narrative revision '${decisionRow.resulting_narrative_revision_id}'`);
      }
      if (String(decisionRow.base_narrative_revision_id) !== currentActiveId) {
        throw new NarrativeAuthorityError("STALE_RETCON_BASE", `Retcon decision base narrative revision '${decisionRow.base_narrative_revision_id}' is not the current active revision '${currentActiveId ?? "none"}'; rebase required`);
      }
      if (String(decisionRow.initiating_source_revision_id) !== proposal.sourceRevisionId) {
        throw new NarrativeAuthorityError("SOURCE_REVISION_MISMATCH", `Proposal source revision '${proposal.sourceRevisionId}' does not match retcon decision initiating source revision '${decisionRow.initiating_source_revision_id}'`);
      }
      if (decisionRow.preview_impact_report_id) {
        const previewRow = db.prepare("SELECT * FROM impact_reports WHERE id = ?").get(String(decisionRow.preview_impact_report_id)) as Record<string, unknown> | undefined;
        if (!previewRow) {
          throw new NarrativeAuthorityError("IMPACT_REPORT_NOT_FOUND", `Preview impact report '${decisionRow.preview_impact_report_id}' not found`);
        }
        if (Number(previewRow.is_preview) !== 1) {
          throw new NarrativeAuthorityError("INVALID_PREVIEW_REPORT", "Preview impact report must have isPreview = true");
        }
        if (String(previewRow.base_revision_id) !== currentActiveId) {
          throw new NarrativeAuthorityError("STALE_PREVIEW_BASE", `Preview impact report base revision '${previewRow.base_revision_id}' is not the current active revision '${currentActiveId ?? "none"}'; re-preview required`);
        }
        if (String(previewRow.project_id) !== scope.projectId || String(previewRow.branch_id) !== scope.branchId) {
          throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Preview impact report does not belong to '${scope.projectId}/${scope.branchId}'`);
        }
      }

      // Record supersessions for previous events in target chapter up to currentActiveId
      const targetChapter = String(decisionRow.target_scope);
      const priorEventsToSupersede = currentActiveId ? db.prepare(`
        WITH RECURSIVE revision_chain(id, parent_revision_id) AS (
          SELECT id, parent_revision_id FROM narrative_revisions
          WHERE id = ? AND project_id = ? AND branch_id = ?
          UNION ALL
          SELECT nr.id, nr.parent_revision_id FROM narrative_revisions nr
          JOIN revision_chain rc ON nr.id = rc.parent_revision_id
        )
        SELECT ce.id, ce.boundary_chapter_id FROM canon_events ce
        JOIN revision_chain rc ON ce.narrative_revision_id = rc.id
        WHERE ce.project_id = ? AND ce.branch_id = ?
          AND ce.boundary_chapter_id = ?
      `).all(currentActiveId, scope.projectId, scope.branchId, scope.projectId, scope.branchId, targetChapter) as { id: string; boundary_chapter_id: string }[] : [];

      for (const oldEv of priorEventsToSupersede) {
        db.prepare(`
          INSERT INTO canon_event_supersessions (
            id, project_id, branch_id, superseding_narrative_revision_id, superseded_canon_event_id, target_chapter_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT DO NOTHING
        `).run(`ces-${idGen()}`, scope.projectId, scope.branchId, revision.id, oldEv.id, oldEv.boundary_chapter_id, timestamp);
        hasSupersessions = true;
      }

      db.prepare(`
        UPDATE retcon_decisions
        SET resulting_narrative_revision_id = ?
        WHERE id = ?
      `).run(revision.id, input.retconDecisionId);
    }

    if (input.supersededCanonEventIds && input.supersededCanonEventIds.length > 0) {
      for (const evId of input.supersededCanonEventIds) {
        const evRow = db.prepare("SELECT boundary_chapter_id FROM canon_events WHERE id = ?").get(evId) as { boundary_chapter_id: string } | undefined;
        if (evRow) {
          db.prepare(`
            INSERT INTO canon_event_supersessions (
              id, project_id, branch_id, superseding_narrative_revision_id, superseded_canon_event_id, target_chapter_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT DO NOTHING
          `).run(`ces-${idGen()}`, scope.projectId, scope.branchId, revision.id, evId, evRow.boundary_chapter_id, timestamp);
          hasSupersessions = true;
        }
      }
    }

    // Recompute current state from effective events if supersessions occurred
    if (hasSupersessions) {
      currentState = createInitialHardState();
      const effectiveEvents = listEffectiveCanonEvents(db, scope, revision.id);
      for (const ev of effectiveEvents) {
        currentState = applyCanonEventToState(currentState, ev);
      }
    }

    // Update active narrative revision pointer
    db.prepare(`
      INSERT OR REPLACE INTO active_narrative_revisions (
        project_id, branch_id, active_revision_id, activated_at
      ) VALUES (?, ?, ?, ?)
    `).run(scope.projectId, scope.branchId, revision.id, timestamp);

    // Save state snapshot
    db.prepare(`
      INSERT OR REPLACE INTO hard_state_snapshots (
        id, project_id, branch_id, narrative_revision_id, reducer_version, state_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      `snap-${idGen()}`,
      scope.projectId,
      scope.branchId,
      revision.id,
      DEFAULT_REDUCER_VERSION,
      JSON.stringify(currentState),
      timestamp
    );

    if (input.restorationDecisionId) {
      const decisionRow = db.prepare("SELECT * FROM restoration_decisions WHERE id = ?").get(input.restorationDecisionId) as Record<string, unknown> | undefined;
      if (!decisionRow) {
        throw new NarrativeAuthorityError("RESTORATION_DECISION_NOT_FOUND", `Restoration decision '${input.restorationDecisionId}' not found`);
      }
      if (String(decisionRow.project_id) !== scope.projectId || String(decisionRow.branch_id) !== scope.branchId) {
        throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Restoration decision '${input.restorationDecisionId}' belongs to '${decisionRow.project_id}/${decisionRow.branch_id}', not '${scope.projectId}/${scope.branchId}'`);
      }
      if (decisionRow.resulting_narrative_revision_id) {
        throw new NarrativeAuthorityError("DECISION_ALREADY_COMPLETED", `Restoration decision '${input.restorationDecisionId}' has already completed with narrative revision '${decisionRow.resulting_narrative_revision_id}'`);
      }
      if (String(decisionRow.current_revision_id) !== currentActiveId) {
        throw new NarrativeAuthorityError("STALE_RESTORATION_BASE", `Restoration decision current narrative revision '${decisionRow.current_revision_id}' is not the current active revision '${currentActiveId ?? "none"}'; rebase required`);
      }
      if (String(decisionRow.new_source_revision_id) !== proposal.sourceRevisionId) {
        throw new NarrativeAuthorityError("SOURCE_REVISION_MISMATCH", `Proposal source revision '${proposal.sourceRevisionId}' does not match restoration decision new source revision '${decisionRow.new_source_revision_id}'`);
      }

      db.prepare(`
        UPDATE restoration_decisions
        SET resulting_narrative_revision_id = ?
        WHERE id = ?
      `).run(revision.id, input.restorationDecisionId);
    }

    // Atomically enqueue post-activation derived work items
    enqueueDerivedWork(db, {
      projectId: scope.projectId,
      branchId: scope.branchId,
      narrativeRevisionId: revision.id
    }, now, idGen);

    // Save idempotency key
    db.prepare(`
      INSERT INTO idempotency_keys (
        operation_id, operation_kind, request_hash, result_json, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(input.operationId, "canon.activate", proposal.id, JSON.stringify(revision), timestamp);

    db.exec("COMMIT");
    return revision;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* preserve root cause */ }
    throw error;
  }
}

export function getActiveNarrativeRevision(db: DatabaseSync, scope: ProjectBranch): ActiveNarrativeRevision | null {
  const row = db.prepare(`
    SELECT active_revision_id, activated_at FROM active_narrative_revisions
    WHERE project_id = ? AND branch_id = ?
  `).get(scope.projectId, scope.branchId) as { active_revision_id: string; activated_at: number } | undefined;

  if (!row) return null;

  return {
    projectId: scope.projectId,
    branchId: scope.branchId,
    activeRevisionId: String(row.active_revision_id),
    activatedAt: Number(row.activated_at)
  };
}

export function getNarrativeRevision(db: DatabaseSync, id: string): NarrativeRevision | null {
  const row = db.prepare(`
    SELECT * FROM narrative_revisions WHERE id = ?
  `).get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    revisionNumber: Number(row.revision_number),
    parentRevisionId: row.parent_revision_id ? String(row.parent_revision_id) : null,
    sourceRevisionId: String(row.source_revision_id),
    changeSetProposalId: String(row.changeset_proposal_id),
    canonEventIds: JSON.parse(String(row.canon_event_ids_json)),
    activatedAt: Number(row.activated_at),
    actor: JSON.parse(String(row.actor_json)),
    provenance: JSON.parse(String(row.provenance_json))
  };
}

export function listCanonEvents(db: DatabaseSync, narrativeRevisionId: string): CanonEvent[] {
  const rows = db.prepare(`
    SELECT * FROM canon_events WHERE narrative_revision_id = ? ORDER BY sequence ASC
  `).all(narrativeRevisionId) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    narrativeRevisionId: String(row.narrative_revision_id),
    sequence: Number(row.sequence),
    eventType: String(row.event_type),
    payload: JSON.parse(String(row.payload_json)),
    narrativeBoundary: {
      chapterId: String(row.boundary_chapter_id),
      orderKey: Number(row.boundary_order_key)
    },
    sourceRevisionId: String(row.source_revision_id),
    evidenceAnchorIds: JSON.parse(String(row.evidence_anchor_ids_json)),
    changeSetProposalId: String(row.changeset_proposal_id),
    authorityBasis: String(row.authority_basis),
    createdAt: Number(row.created_at)
  }));
}

export function listCanonEventsForBranch(db: DatabaseSync, scope: ProjectBranch): CanonEvent[] {
  const rows = db.prepare(`
    SELECT ce.* FROM canon_events ce
    JOIN narrative_revisions nr ON ce.narrative_revision_id = nr.id
    WHERE ce.project_id = ? AND ce.branch_id = ?
    ORDER BY nr.revision_number ASC, ce.sequence ASC
  `).all(scope.projectId, scope.branchId) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    narrativeRevisionId: String(row.narrative_revision_id),
    sequence: Number(row.sequence),
    eventType: String(row.event_type),
    payload: JSON.parse(String(row.payload_json)),
    narrativeBoundary: {
      chapterId: String(row.boundary_chapter_id),
      orderKey: Number(row.boundary_order_key)
    },
    sourceRevisionId: String(row.source_revision_id),
    evidenceAnchorIds: JSON.parse(String(row.evidence_anchor_ids_json)),
    changeSetProposalId: String(row.changeset_proposal_id),
    authorityBasis: String(row.authority_basis),
    createdAt: Number(row.created_at)
  }));
}

export function listCanonEventsForRevision(
  db: DatabaseSync,
  scope: ProjectBranch,
  canonRevisionId: string,
  boundaryChapterId?: string,
  boundaryOrderKey?: number
): CanonEvent[] {
  return listEffectiveCanonEvents(db, scope, canonRevisionId, {
    ...(boundaryChapterId ? { chapterId: boundaryChapterId } : {}),
    ...(boundaryOrderKey !== undefined ? { orderKey: boundaryOrderKey } : {})
  });
}

export function saveHardStateSnapshot(db: DatabaseSync, snapshot: HardStateSnapshot): void {
  db.prepare(`
    INSERT OR REPLACE INTO hard_state_snapshots (
      id, project_id, branch_id, narrative_revision_id, reducer_version, state_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    snapshot.id,
    snapshot.projectId,
    snapshot.branchId,
    snapshot.narrativeRevisionId,
    snapshot.reducerVersion,
    JSON.stringify(snapshot.state),
    snapshot.createdAt
  );
}

export function getHardStateSnapshot(db: DatabaseSync, revisionId: string): HardStateSnapshot | null {
  if (!revisionId) return null;
  const row = db.prepare(`
    SELECT * FROM hard_state_snapshots WHERE narrative_revision_id = ?
  `).get(revisionId) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    narrativeRevisionId: String(row.narrative_revision_id),
    reducerVersion: String(row.reducer_version),
    state: JSON.parse(String(row.state_json)),
    createdAt: Number(row.created_at)
  };
}

export function deleteHardStateSnapshots(db: DatabaseSync, scope: ProjectBranch): void {
  db.prepare(`
    DELETE FROM hard_state_snapshots WHERE project_id = ? AND branch_id = ?
  `).run(scope.projectId, scope.branchId);
}

export function registerChapterOrder(
  db: DatabaseSync,
  entry: ChapterCatalogEntry,
  now: () => number
): ChapterCatalogEntry {
  const timestamp = entry.createdAt ?? now();
  db.prepare(`
    INSERT INTO project_chapters (
      project_id, branch_id, chapter_id, narrative_order, title, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (project_id, branch_id, chapter_id) DO UPDATE SET
      narrative_order = excluded.narrative_order,
      title = COALESCE(excluded.title, project_chapters.title)
  `).run(entry.projectId, entry.branchId, entry.chapterId, entry.narrativeOrder, entry.title ?? null, timestamp);

  return {
    ...entry,
    createdAt: timestamp
  };
}

export function listChapterCatalog(
  db: DatabaseSync,
  scope: ProjectBranch
): ChapterCatalogEntry[] {
  const rows = db.prepare(`
    SELECT * FROM project_chapters
    WHERE project_id = ? AND branch_id = ?
    ORDER BY narrative_order ASC
  `).all(scope.projectId, scope.branchId) as Record<string, unknown>[];

  return rows.map((row) => ({
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    chapterId: String(row.chapter_id),
    narrativeOrder: Number(row.narrative_order),
    ...(row.title ? { title: String(row.title) } : {}),
    createdAt: Number(row.created_at)
  }));
}

export function getChapterNarrativeOrder(
  db: DatabaseSync,
  scope: ProjectBranch,
  chapterId: string
): number {
  if (chapterId === "START_OF_STORY") return 0;
  const row = db.prepare(`
    SELECT narrative_order FROM project_chapters
    WHERE project_id = ? AND branch_id = ? AND chapter_id = ?
  `).get(scope.projectId, scope.branchId, chapterId) as { narrative_order: number } | undefined;

  if (row) {
    return Number(row.narrative_order);
  }

  const digits = chapterId.replace(/\D/g, "");
  if (digits.length > 0) {
    return parseInt(digits, 10);
  }

  const allChapters = db.prepare(`
    SELECT DISTINCT boundary_chapter_id FROM canon_events
    WHERE project_id = ? AND branch_id = ?
    ORDER BY sequence ASC
  `).all(scope.projectId, scope.branchId) as { boundary_chapter_id: string }[];

  const idx = allChapters.findIndex((c) => c.boundary_chapter_id === chapterId);
  if (idx !== -1) {
    return (idx + 1) * 10;
  }

  return 999999;
}

export function listEffectiveCanonEvents(
  db: DatabaseSync,
  scope: ProjectBranch,
  canonRevisionId: string,
  boundary?: NarrativeBoundary | { chapterId?: string; orderKey?: number; kind?: string; revisionId?: string }
): CanonEvent[] {
  if (!canonRevisionId || canonRevisionId === "none") return [];

  const effectiveRevisionId = (boundary?.kind === "REVISION" && boundary.revisionId)
    ? boundary.revisionId
    : canonRevisionId;

  const rows = db.prepare(`
    WITH RECURSIVE revision_chain(id, parent_revision_id, revision_number) AS (
      SELECT id, parent_revision_id, revision_number FROM narrative_revisions
      WHERE id = ? AND project_id = ? AND branch_id = ?
      UNION ALL
      SELECT nr.id, nr.parent_revision_id, nr.revision_number FROM narrative_revisions nr
      JOIN revision_chain rc ON nr.id = rc.parent_revision_id
    ),
    superseded_events AS (
      SELECT s.superseded_canon_event_id
      FROM canon_event_supersessions s
      JOIN revision_chain rc ON s.superseding_narrative_revision_id = rc.id
      WHERE s.project_id = ? AND s.branch_id = ?
    )
    SELECT ce.* FROM canon_events ce
    JOIN revision_chain rc ON ce.narrative_revision_id = rc.id
    WHERE ce.project_id = ? AND ce.branch_id = ?
      AND ce.id NOT IN (SELECT superseded_canon_event_id FROM superseded_events)
    ORDER BY rc.revision_number ASC, ce.sequence ASC
  `).all(effectiveRevisionId, scope.projectId, scope.branchId, scope.projectId, scope.branchId, scope.projectId, scope.branchId) as Record<string, unknown>[];

  if (boundary?.kind === "LATEST_CANON") {
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      narrativeRevisionId: String(row.narrative_revision_id),
      sequence: Number(row.sequence),
      eventType: String(row.event_type),
      payload: JSON.parse(String(row.payload_json)),
      narrativeBoundary: {
        chapterId: String(row.boundary_chapter_id),
        orderKey: Number(row.boundary_order_key)
      },
      sourceRevisionId: String(row.source_revision_id),
      evidenceAnchorIds: JSON.parse(String(row.evidence_anchor_ids_json)),
      changeSetProposalId: String(row.change_set_proposal_id),
      authorityBasis: String(row.authority_basis),
      createdAt: Number(row.created_at)
    }));
  }

  let targetChapterId = boundary?.chapterId;
  if (boundary?.kind === "PLAN_HEAD" && !targetChapterId) {
    const firstChapter = db.prepare(`
      SELECT chapter_id FROM project_chapters
      WHERE project_id = ? AND branch_id = ?
      ORDER BY narrative_order ASC LIMIT 1
    `).get(scope.projectId, scope.branchId) as { chapter_id: string } | undefined;
    if (!firstChapter) {
      return [];
    }
  }

  const events: CanonEvent[] = [];
  const boundaryChapterOrder = targetChapterId
    ? getChapterNarrativeOrder(db, scope, targetChapterId)
    : undefined;

  for (const row of rows) {
    const chapterId = String(row.boundary_chapter_id);
    if (boundary?.kind === "START_OF_STORY" && chapterId !== "START_OF_STORY") continue;
    const orderKey = Number(row.boundary_order_key);

    if (boundaryChapterOrder !== undefined) {
      const eventChapterOrder = getChapterNarrativeOrder(db, scope, chapterId);
      if (eventChapterOrder > boundaryChapterOrder) {
        continue;
      }
      if (eventChapterOrder === boundaryChapterOrder && boundary?.orderKey !== undefined && orderKey > boundary.orderKey) {
        continue;
      }
    }

    events.push({
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      narrativeRevisionId: String(row.narrative_revision_id),
      sequence: Number(row.sequence),
      eventType: String(row.event_type),
      payload: JSON.parse(String(row.payload_json)),
      narrativeBoundary: {
        chapterId,
        orderKey
      },
      sourceRevisionId: String(row.source_revision_id),
      evidenceAnchorIds: JSON.parse(String(row.evidence_anchor_ids_json)),
      changeSetProposalId: String(row.changeset_proposal_id),
      authorityBasis: String(row.authority_basis),
      createdAt: Number(row.created_at)
    });
  }

  events.sort((a, b) => {
    const orderA = getChapterNarrativeOrder(db, scope, a.narrativeBoundary.chapterId ?? "");
    const orderB = getChapterNarrativeOrder(db, scope, b.narrativeBoundary.chapterId ?? "");
    if (orderA !== orderB) return orderA - orderB;
    const okA = a.narrativeBoundary.orderKey ?? 0;
    const okB = b.narrativeBoundary.orderKey ?? 0;
    if (okA !== okB) {
      return okA - okB;
    }
    return a.sequence - b.sequence;
  });

  return events;
}
