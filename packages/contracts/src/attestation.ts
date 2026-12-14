import * as crypto from "node:crypto";

export interface CompilerAttestation {
  readonly compileOperationId: string;
  readonly sourceRevisionId: string;
  readonly proposalId: string;
  readonly bundleId: string;
  readonly materialDigest: string;
  readonly signature: string;
  readonly signerKeyId: string;
  readonly issuedAt: number;
  readonly materialVersion?: 1 | 2 | 3;
}

export const AUTHORITY_KEY_ID = "compiler-authority-ed25519-v1";

// Canonical immutable trust root for compiler-authority-ed25519-v1
export const TRUSTED_AUTHORITY_PUBLIC_KEY = "MCowBQYDK2VwAyEAyDuH/32IiH0ffiJzrAynLyQPKfGCMmotoomE8MTxFFI=";

/**
 * Resolves the compiler trust root without allowing production configuration
 * to replace it. Vitest supplies an ephemeral, process-local test root so
 * formal-compile tests can exercise signature verification without a
 * deployment private key. The production root above remains immutable.
 */
export function getTrustedAuthorityPublicKey(): string {
  const testRoot = process.env.NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY;
  if (process.env.NODE_ENV === "test" && testRoot) {
    return testRoot;
  }
  return TRUSTED_AUTHORITY_PUBLIC_KEY;
}

export function getAuthorityKeyId(): string {
  return AUTHORITY_KEY_ID;
}

export function computeMaterialDigest(input: {
  compileOperationId: string;
  sourceRevisionId: string;
  proposalId: string;
  bundleId: string;
  hardCanonCandidates: unknown[];
  softSemanticAssertions: unknown[];
  findings?: unknown[];
  materialVersion?: 1 | 2 | 3;
  identityBindings?: unknown[];
  validationBaseline?: unknown;
  findingDecisionIds?: unknown;
  findingDecisionEvaluations?: unknown;
  retainedWarnings?: unknown[];
  unresolvedFindings?: unknown[];
  isEligibleForCommit?: boolean;
  scope?: unknown;
  chapterId?: string;
  compileProvenance?: unknown;
  mentions?: unknown[];
  compileRequestFingerprint?: string;
}): string {
  // Preserve the v1 serialization exactly for immutable historical material.
  if (input.materialVersion === undefined || input.materialVersion === 1) {
    const content = JSON.stringify({
      compileOperationId: input.compileOperationId,
      sourceRevisionId: input.sourceRevisionId,
      proposalId: input.proposalId,
      bundleId: input.bundleId,
      hardCanonCandidates: input.hardCanonCandidates ?? [],
      softSemanticAssertions: input.softSemanticAssertions ?? [],
      findings: input.findings ?? []
    });
    return crypto.createHash("sha256").update(content, "utf8").digest("hex");
  }
  const content = stableJson({
    materialVersion: input.materialVersion,
    ...(input.materialVersion === 3 ? {
      knowledgeMaterials: (input.hardCanonCandidates as { eventType?: string; payload?: unknown }[]).filter((item) => item.eventType === "CharacterKnowledgeChanged").map((item) => item.payload),
      knowledgeDecisionReferences: (input.compileProvenance as { knowledgeDecisionReferences?: unknown } | undefined)?.knowledgeDecisionReferences ?? []
    } : {}),
    compileOperationId: input.compileOperationId,
    sourceRevisionId: input.sourceRevisionId,
    proposalId: input.proposalId,
    bundleId: input.bundleId,
    hardCanonCandidates: input.hardCanonCandidates ?? [],
    softSemanticAssertions: input.softSemanticAssertions ?? [],
    findings: input.findings ?? [],
    identityBindings: input.identityBindings ?? [],
    validationBaseline: input.validationBaseline ?? null,
    findingDecisionIds: input.findingDecisionIds ?? {},
    findingDecisionEvaluations: input.findingDecisionEvaluations ?? {},
    retainedWarnings: input.retainedWarnings ?? [],
    unresolvedFindings: input.unresolvedFindings ?? [],
    isEligibleForCommit: input.isEligibleForCommit ?? false,
    scope: input.scope ?? null,
    chapterId: input.chapterId ?? null,
    compileProvenance: input.compileProvenance ?? null,
    mentions: input.mentions ?? [],
    compileRequestFingerprint: input.compileRequestFingerprint ?? null
  });
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
    .join(",")}}`;
}

export function verifyAuthoritySignature(input: {
  signerKeyId: string;
  materialDigest: string;
  signature: string;
}): boolean {
  if (!input.signature || input.signerKeyId !== AUTHORITY_KEY_ID) {
    return false;
  }
  try {
    const keyDer = Buffer.from(getTrustedAuthorityPublicKey(), "base64");
    return crypto.verify(
      null,
      Buffer.from(input.materialDigest, "utf8"),
      { key: keyDer, format: "der", type: "spki" },
      Buffer.from(input.signature, "base64")
    );
  } catch {
    return false;
  }
}
