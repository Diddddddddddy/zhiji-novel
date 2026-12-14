import type { DatabaseSync } from "node:sqlite";
import {
  NarrativeAuthorityError,
  type CandidateBundle,
  type CompilerAttestation,
  type EvidenceAnchor,
  type ValidatedChangeSetProposal
} from "@narrative-os/contracts";

export function saveCandidateBundle(
  db: DatabaseSync,
  bundle: CandidateBundle,
  options?: { strict?: boolean }
): CandidateBundle {
  const existing = getCandidateBundle(db, bundle.id);
  if (existing) {
    const isSame =
      existing.compileOperationId === bundle.compileOperationId &&
      JSON.stringify(existing.hardCanonCandidates) === JSON.stringify(bundle.hardCanonCandidates) &&
      JSON.stringify(existing.softSemanticAssertions) === JSON.stringify(bundle.softSemanticAssertions);
    if (isSame) {
      return existing;
    }
    if (options?.strict) {
      throw new NarrativeAuthorityError(
        "CANDIDATE_BUNDLE_IMMUTABLE",
        `Candidate bundle '${bundle.id}' is immutable and cannot be overwritten with different content`
      );
    }
    // Append-only invariant: Never overwrite existing candidate bundle in authority store
    return existing;
  }

  const statement = db.prepare(`
    INSERT INTO candidate_bundles (
      id, compile_operation_id, source_revision_id, project_id, branch_id, chapter_id,
      is_preview, lifecycle_state, provenance_json, mentions_json, entities_json,
      hard_canon_candidates_json, soft_semantic_assertions_json, knowledge_candidates_json,
      temporal_candidates_json, findings_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const projectId = bundle.draftScope?.projectId ?? "unknown";
  const branchId = bundle.draftScope?.branchId ?? "main";
  const chapterId = bundle.draftScope?.chapterId ?? null;

  statement.run(
    bundle.id,
    bundle.compileOperationId,
    bundle.sourceRevisionId ?? null,
    projectId,
    branchId,
    chapterId,
    bundle.isPreview ? 1 : 0,
    bundle.lifecycleState,
    JSON.stringify(bundle.provenance),
    JSON.stringify(bundle.mentions),
    JSON.stringify(bundle.entities),
    JSON.stringify(bundle.hardCanonCandidates),
    JSON.stringify(bundle.softSemanticAssertions),
    JSON.stringify(bundle.knowledgeCandidates),
    JSON.stringify(bundle.temporalCandidates),
    JSON.stringify(bundle.findings),
    bundle.createdAt
  );

  return bundle;
}

export function getCandidateBundle(db: DatabaseSync, id: string): CandidateBundle | null {
  const row = db.prepare(`
    SELECT * FROM candidate_bundles WHERE id = ?
  `).get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    compileOperationId: String(row.compile_operation_id),
    sourceRevisionId: row.source_revision_id ? String(row.source_revision_id) : null,
    draftScope: row.chapter_id ? {
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      chapterId: String(row.chapter_id)
    } : null,
    isPreview: Number(row.is_preview) === 1,
    lifecycleState: row.lifecycle_state as CandidateBundle["lifecycleState"],
    provenance: JSON.parse(String(row.provenance_json)),
    mentions: JSON.parse(String(row.mentions_json)),
    entities: JSON.parse(String(row.entities_json)),
    hardCanonCandidates: JSON.parse(String(row.hard_canon_candidates_json)),
    softSemanticAssertions: JSON.parse(String(row.soft_semantic_assertions_json)),
    knowledgeCandidates: JSON.parse(String(row.knowledge_candidates_json)),
    temporalCandidates: JSON.parse(String(row.temporal_candidates_json)),
    findings: JSON.parse(String(row.findings_json)),
    createdAt: Number(row.created_at)
  };
}

export function saveChangeSetProposal(
  db: DatabaseSync,
  proposal: ValidatedChangeSetProposal,
  options?: { strict?: boolean }
): ValidatedChangeSetProposal {
  const existing = getChangeSetProposal(db, proposal.id);
  if (existing) {
    const isSame =
      existing.compileOperationId === proposal.compileOperationId &&
      existing.sourceRevisionId === proposal.sourceRevisionId &&
      JSON.stringify(existing.hardCanonCandidates) === JSON.stringify(proposal.hardCanonCandidates) &&
      JSON.stringify(existing.softSemanticAssertions) === JSON.stringify(proposal.softSemanticAssertions);
    if (isSame) {
      return existing;
    }
    if (options?.strict) {
      throw new NarrativeAuthorityError(
        "PROPOSAL_IMMUTABLE",
        `ChangeSet proposal '${proposal.id}' is immutable and cannot be overwritten with different content`
      );
    }
    // Append-only invariant: Never overwrite existing formal proposal in authority store
    return existing;
  }

  const statement = db.prepare(`
    INSERT INTO changeset_proposals (
      id, compile_operation_id, source_revision_id, project_id, branch_id, chapter_id,
      hard_canon_candidates_json, soft_semantic_assertions_json, identity_bindings_json,
      retained_warnings_json, unresolved_findings_json, is_eligible_for_commit,
      is_preview, provenance_json, created_at, material_version, validation_baseline_json, finding_decision_ids_json,
      finding_decision_evaluations_json, compile_request_fingerprint
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  statement.run(
    proposal.id,
    proposal.compileOperationId,
    proposal.sourceRevisionId,
    proposal.scope.projectId,
    proposal.scope.branchId,
    proposal.chapterId,
    JSON.stringify(proposal.hardCanonCandidates),
    JSON.stringify(proposal.softSemanticAssertions),
    JSON.stringify(proposal.identityBindings),
    JSON.stringify(proposal.retainedWarnings),
    JSON.stringify(proposal.unresolvedFindings),
    proposal.isEligibleForCommit ? 1 : 0,
    proposal.isPreview ? 1 : 0,
    JSON.stringify(proposal.provenance),
    proposal.createdAt ?? Date.now(),
    proposal.materialVersion ?? 1,
    proposal.validationBaseline ? JSON.stringify(proposal.validationBaseline) : null,
    proposal.findingDecisionIds ? JSON.stringify(proposal.findingDecisionIds) : null,
    proposal.findingDecisionEvaluations ? JSON.stringify(proposal.findingDecisionEvaluations) : null,
    proposal.compileRequestFingerprint ?? null
  );

  return proposal;
}

export function getChangeSetProposal(db: DatabaseSync, id: string): ValidatedChangeSetProposal | null {
  const row = db.prepare(`
    SELECT * FROM changeset_proposals WHERE id = ?
  `).get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    compileOperationId: String(row.compile_operation_id),
    sourceRevisionId: String(row.source_revision_id),
    scope: {
      projectId: String(row.project_id),
      branchId: String(row.branch_id)
    },
    chapterId: String(row.chapter_id),
    hardCanonCandidates: JSON.parse(String(row.hard_canon_candidates_json)),
    softSemanticAssertions: JSON.parse(String(row.soft_semantic_assertions_json)),
    identityBindings: JSON.parse(String(row.identity_bindings_json)),
    retainedWarnings: JSON.parse(String(row.retained_warnings_json)),
    unresolvedFindings: JSON.parse(String(row.unresolved_findings_json)),
    isEligibleForCommit: Number(row.is_eligible_for_commit) === 1,
    isPreview: Number(row.is_preview) === 1,
    provenance: JSON.parse(String(row.provenance_json)),
    createdAt: Number(row.created_at),
    materialVersion: Number(row.material_version ?? 1) as 1 | 2 | 3,
    validationBaseline: row.validation_baseline_json ? JSON.parse(String(row.validation_baseline_json)) : undefined,
    findingDecisionIds: row.finding_decision_ids_json ? JSON.parse(String(row.finding_decision_ids_json)) : undefined,
    findingDecisionEvaluations: row.finding_decision_evaluations_json ? JSON.parse(String(row.finding_decision_evaluations_json)) : undefined,
    ...(row.compile_request_fingerprint ? { compileRequestFingerprint: String(row.compile_request_fingerprint) } : {})
  };
}

export interface SaveCompilerMaterialInput {
  anchors?: EvidenceAnchor[];
  bundle: CandidateBundle;
  proposal: ValidatedChangeSetProposal;
  attestation: CompilerAttestation;
}

export function saveCompilerAuthorityMaterialAtomic(
  db: DatabaseSync,
  input: SaveCompilerMaterialInput
): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (input.anchors && input.anchors.length > 0) {
      const anchorStmt = db.prepare(`
        INSERT INTO evidence_anchors (
          id, source_revision_id, start_offset, end_offset,
          quoted_text, quote_hash, origin_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const idemStmt = db.prepare(`
        INSERT INTO idempotency_keys (
          operation_id, operation_kind, request_hash, result_json, created_at
        ) VALUES (?, ?, ?, ?, ?)
      `);
      for (let idx = 0; idx < input.anchors.length; idx++) {
        const anchor = input.anchors[idx]!;
        anchorStmt.run(
          anchor.id,
          anchor.sourceRevisionId,
          anchor.startOffset,
          anchor.endOffset,
          anchor.quotedText,
          anchor.quoteHash,
          JSON.stringify(anchor.origin),
          anchor.createdAt
        );
        idemStmt.run(
          `${input.attestation.compileOperationId}-seg-${idx}`,
          "evidence.create",
          anchor.quoteHash,
          JSON.stringify(anchor),
          anchor.createdAt
        );
      }
    }

    saveCandidateBundle(db, input.bundle, { strict: true });
    saveChangeSetProposal(db, input.proposal, { strict: true });

    const stmt = db.prepare(`
      INSERT INTO compiler_attestations (
        proposal_id, bundle_id, compile_operation_id, source_revision_id,
        material_digest, signature, signer_key_id, issued_at, material_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      input.attestation.proposalId,
      input.attestation.bundleId,
      input.attestation.compileOperationId,
      input.attestation.sourceRevisionId,
      input.attestation.materialDigest,
      input.attestation.signature,
      input.attestation.signerKeyId,
      input.attestation.issuedAt,
      input.attestation.materialVersion ?? 1
    );
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

export function getCompilerAttestation(
  db: DatabaseSync,
  proposalId: string
): CompilerAttestation | null {
  const row = db.prepare(`
    SELECT * FROM compiler_attestations WHERE proposal_id = ?
  `).get(proposalId) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    proposalId: String(row.proposal_id),
    bundleId: String(row.bundle_id),
    compileOperationId: String(row.compile_operation_id),
    sourceRevisionId: String(row.source_revision_id),
    materialDigest: String(row.material_digest),
    signature: String(row.signature),
    signerKeyId: String(row.signer_key_id),
    issuedAt: Number(row.issued_at),
    materialVersion: Number(row.material_version ?? 1) as 1 | 2 | 3
  };
}
