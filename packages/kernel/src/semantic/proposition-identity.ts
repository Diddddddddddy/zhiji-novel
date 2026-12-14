import { createHash } from "node:crypto";
import { findPredicateDefinition, NarrativeAuthorityError, type ProjectBranch, type SemanticObjectRef } from "@narrative-os/contracts";

export interface ResolvedPropositionKey extends ProjectBranch {
  subjectEntityId: string;
  predicateId: string;
  object: SemanticObjectRef;
}

export function normalizePropositionValue(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ");
}

export function knowledgeCandidateFingerprint(candidate: unknown, proposition: unknown): string {
  return createHash("sha256").update(JSON.stringify({ candidate, proposition }), "utf8").digest("hex");
}

/** Identity is semantic content in a scope, independent of model IDs and names. */
export function canonicalPropositionId(key: ResolvedPropositionKey): string {
  if (!key.projectId || !key.branchId || !key.subjectEntityId || !findPredicateDefinition(key.predicateId)) {
    throw new NarrativeAuthorityError("INVALID_PROPOSITION_IDENTITY", "Resolved scope, subject and registered predicate are required");
  }
  const object = key.object.kind === "ENTITY"
    ? { kind: "ENTITY", entityId: key.object.entityId }
    : { kind: "VALUE", value: normalizePropositionValue(key.object.value) };
  if (!(object.kind === "ENTITY" ? object.entityId : object.value)) {
    throw new NarrativeAuthorityError("INVALID_PROPOSITION_IDENTITY", "A non-empty typed proposition object is required");
  }
  const material = JSON.stringify({ version: 1, projectId: key.projectId, branchId: key.branchId,
    subjectEntityId: key.subjectEntityId, predicateId: key.predicateId, object });
  return `prop-v1-${createHash("sha256").update(material, "utf8").digest("hex")}`;
}
