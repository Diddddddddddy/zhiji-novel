import type {
  HardCanonCandidate,
  SoftSemanticAssertion,
  ValidationFinding,
  CandidateMention
} from "@narrative-os/contracts";

export interface ValidationContext {
  knownHardFacts?: Record<string, unknown>;
  existingEntityDisplayNames?: Map<string, string[]>; // name -> entityIds
}

export class CompilerValidator {
  validate(
    hardCandidates: HardCanonCandidate[],
    softAssertions: SoftSemanticAssertion[],
    mentions: CandidateMention[],
    context: ValidationContext = {}
  ): ValidationFinding[] {
    const findings: ValidationFinding[] = [];
    let findingIdCounter = 1;

    // 1. Check ambiguous mentions
    for (const mention of mentions) {
      if (mention.isAmbiguous) {
        const findingId = `finding-ambiguous-${mention.id}`;
        findings.push({
          id: findingId,
          severity: "REVIEW_REQUIRED",
          code: "AMBIGUOUS_IDENTITY",
          message: `Mention '${mention.text}' is ambiguous and matches multiple entities`,
          candidateId: mention.id,
          resolution: null
        });
      } else if (!mention.resolvedEntityId && mention.role) {
        const findingId = `finding-unresolved-${mention.id}`;
        findings.push({
          id: findingId,
          severity: "REVIEW_REQUIRED",
          code: "UNRESOLVED_IDENTITY",
          message: `Mention '${mention.text}' has no unique identity in this narrative scope`,
          candidateId: mention.id,
          resolution: null
        });
      }
    }

    // 2. Check hard candidate consistency against knownHardFacts
    for (const candidate of hardCandidates) {
      // Evidence check
      if (!candidate.evidenceAnchorId) {
        const findingId = `finding-no-evidence-${candidate.id}`;
        findings.push({
          id: findingId,
          severity: "BLOCKING",
          code: "MISSING_EVIDENCE",
          message: `Candidate ${candidate.id} has no valid evidence anchor`,
          candidateId: candidate.id,
          resolution: null
        });
      }

      // Hard Conflict check against validation context
      if (context.knownHardFacts) {
        if (candidate.eventType === "CharacterLifeStatusChanged") {
          const charId = String(candidate.payload.characterEntityId ?? "");
          const knownStatus = context.knownHardFacts[`lifeStatus:${charId}`];
          if (knownStatus === "DEAD" && candidate.payload.status === "ALIVE") {
            const findingId = `finding-conflict-${candidate.id}`;
            findings.push({
              id: findingId,
              severity: "BLOCKING",
              code: "HARD_FACT_CONTRADICTION",
              message: `Character '${charId}' is already recorded as DEAD in active canon`,
              candidateId: candidate.id,
              resolution: null
            });
          }
        }
      }

      // High risk warning / review required
      if (candidate.riskLevel === "HIGH" && !findings.some((f) => f.candidateId === candidate.id)) {
        const findingId = `finding-risk-${candidate.id}`;
        findings.push({
          id: findingId,
          severity: "WARNING",
          code: "HIGH_RISK_SEMANTIC_EVENT",
          message: `Candidate ${candidate.id} involves high-impact narrative fact (${candidate.eventType})`,
          candidateId: candidate.id,
          resolution: null
        });
      }
    }

    return findings;
  }
}
