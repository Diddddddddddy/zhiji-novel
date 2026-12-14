import { randomUUID } from "node:crypto";
import type {
  ChapterAuditFinding,
  ChapterContract,
  NarrativeReadStore,
  PlanAlignment,
  PlanRevision,
  PlanSemanticAtom,
  PlotNode,
  ProjectBranch,
  SemanticInterpretation
} from "@narrative-os/contracts";

export interface ActualSemanticAtom {
  readonly predicateId: string;
  readonly subjectEntityId?: string | undefined;
  readonly objectEntityId?: string | undefined;
  readonly objectValue?: string | undefined;
  readonly qualifiers?: Readonly<Record<string, unknown>> | undefined;
  readonly polarity: "POSITIVE" | "NEGATED";
  readonly modality: string;
}

export function extractActualSemanticAtoms(interpretation: SemanticInterpretation): readonly ActualSemanticAtom[] {
  const atoms: ActualSemanticAtom[] = [];

  for (const claim of interpretation.claims) {
    const predicateId = claim.canonicalization?.predicateId;
    if (!predicateId) continue;

    const subjectEntityId = claim.subjectEntityRef.kind === "ENTITY" ? claim.subjectEntityRef.entityId : undefined;
    const objectEntityId = claim.object.kind === "ENTITY" ? claim.object.entityId : undefined;
    const objectValue = claim.object.kind === "VALUE" ? claim.object.value : undefined;
    const qualifiers = claim.canonicalization.qualifiers ?? (claim.rawQualifiers as Record<string, unknown> | undefined);

    atoms.push({
      predicateId,
      subjectEntityId,
      objectEntityId,
      objectValue,
      qualifiers,
      polarity: claim.assertion.polarity,
      modality: claim.assertion.modality
    });
  }

  for (const event of interpretation.events) {
    for (const change of event.stateChanges) {
      const subjectEntityId = change.entityRef.kind === "ENTITY" ? change.entityRef.entityId : undefined;
      atoms.push({
        predicateId: `state.${change.stateKey}`,
        subjectEntityId,
        objectValue: change.toValue,
        polarity: event.assertion.polarity,
        modality: event.assertion.modality
      });
    }
    atoms.push({
      predicateId: `event.${event.eventType}`,
      polarity: event.assertion.polarity,
      modality: event.assertion.modality
    });
  }

  for (const change of interpretation.knowledgeChanges) {
    atoms.push({
      predicateId: `knowledge.${change.toState}`,
      subjectEntityId: change.characterEntityId,
      objectValue: change.propositionId,
      polarity: "POSITIVE",
      modality: "ASSERTED"
    });
  }

  return atoms;
}

export function typedAtomMatches(expected: PlanSemanticAtom, actual: ActualSemanticAtom): boolean {
  if (expected.predicateId !== actual.predicateId) return false;
  if (expected.subjectEntityId !== undefined && expected.subjectEntityId !== actual.subjectEntityId) return false;
  if (expected.objectEntityId !== undefined && expected.objectEntityId !== actual.objectEntityId) return false;
  if (expected.objectValue !== undefined && expected.objectValue !== actual.objectValue) return false;
  if (expected.qualifiers && typeof expected.qualifiers === "object") {
    if (!actual.qualifiers || typeof actual.qualifiers !== "object") return false;
    for (const [key, val] of Object.entries(expected.qualifiers)) {
      if (actual.qualifiers[key] !== val) return false;
    }
  }
  return true;
}

export interface PlanAlignmentResult {
  readonly alignment: readonly {
    readonly plotNodeId: string;
    readonly status: PlanAlignment;
    readonly determination: ChapterAuditFinding["determination"];
    readonly explanation: string;
  }[];
  readonly findings: readonly ChapterAuditFinding[];
}

export class PlanAlignmentEngine {
  readonly #readStore: NarrativeReadStore;

  constructor(readStore: NarrativeReadStore) {
    this.#readStore = readStore;
  }

  evaluate(input: {
    readonly plan: PlanRevision;
    readonly contract: ChapterContract;
    readonly interpretation: SemanticInterpretation;
    readonly actualChapterNumber: number;
    readonly scope: ProjectBranch;
  }): PlanAlignmentResult {
    const { plan, contract, interpretation, actualChapterNumber, scope } = input;
    const actualAtoms = extractActualSemanticAtoms(interpretation);
    const positiveAssertedAtoms = actualAtoms.filter(
      (a) => a.polarity === "POSITIVE" && a.modality === "ASSERTED"
    );

    const alignment: Array<{
      readonly plotNodeId: string;
      readonly status: PlanAlignment;
      readonly determination: ChapterAuditFinding["determination"];
      readonly explanation: string;
    }> = [];
    const findings: ChapterAuditFinding[] = [];

    // Optional: check canon hard state for preconditions
    const activeNarrative = this.#readStore.getActiveNarrativeRevision(scope);
    const hardState = activeNarrative ? this.#readStore.getHardStateSnapshot(activeNarrative.activeRevisionId) : null;

    const futureKnowledgeNodes = plan.plotNodes.filter((node) =>
      !contract.plotNodeIds.includes(node.id) &&
      node.chapterPlacement?.exactChapterNumber !== undefined &&
      node.chapterPlacement.exactChapterNumber > actualChapterNumber &&
      node.outcomes?.some((atom) => atom.predicateId.startsWith("knowledge."))
    );
    for (const plotNodeId of [...contract.plotNodeIds, ...futureKnowledgeNodes.map((node) => node.id)]) {
      const node = plan.plotNodes.find((item) => item.id === plotNodeId);
      if (!node) continue;
      const isFutureKnowledgeNode = futureKnowledgeNodes.some((item) => item.id === plotNodeId);

      const requiredLegacy = node.requiredOutcomes ?? [];
      const forbiddenLegacy = node.forbiddenOutcomes ?? [];
      const requiredTyped = node.outcomes ?? [];
      const forbiddenTyped = node.forbiddenOutcomeAtoms ?? [];
      const hasLegacyResidual = requiredLegacy.length > 0 || forbiddenLegacy.length > 0;
      const hasTypedRequirement = requiredTyped.length > 0;

      // 1. Check preconditions against canon if typed conditions exist
      let preconditionViolated = false;
      let preconditionViolationDetail = "";
      if (node.conditions && node.conditions.length > 0 && hardState) {
        for (const cond of node.conditions) {
          if (cond.predicateId === "state.lifeStatus" && cond.subjectEntityId && cond.objectValue) {
            const lifeStatus = hardState.state.characterLifeStatuses[cond.subjectEntityId]?.status;
            if (lifeStatus && lifeStatus !== cond.objectValue) {
              preconditionViolated = true;
              preconditionViolationDetail = `Character ${cond.subjectEntityId} has state ${lifeStatus}, but condition requires ${cond.objectValue}`;
              break;
            }
          }
        }
      }

      if (preconditionViolated) {
        findings.push({
          findingId: randomUUID(),
          category: "DEPENDENCY_VIOLATION",
          severity: "MAJOR",
          determination: "VIOLATED",
          summary: `计划节点 ${plotNodeId} 的前置条件被破坏`,
          explanation: preconditionViolationDetail,
          sourceSpans: [],
          authorityRefs: [{ kind: "PLOT_NODE", id: plotNodeId, revisionId: plan.id }],
          affectedPlotNodeIds: [plotNodeId],
          confidenceBand: "HIGH",
          requiresAuthorResolution: true
        });
      }

      // 2. Check forbidden outcomes
      const forbiddenPresent = forbiddenTyped.some((expected) =>
        positiveAssertedAtoms.some((actual) => typedAtomMatches(expected, actual))
      );

      // 3. Check required outcomes
      const matchedRequiredCount = requiredTyped.filter((expected) =>
        positiveAssertedAtoms.some((actual) => typedAtomMatches(expected, actual))
      ).length;

      const matched = Boolean(hasTypedRequirement && matchedRequiredCount === requiredTyped.length);
      const partial = Boolean(hasTypedRequirement && matchedRequiredCount > 0 && matchedRequiredCount < requiredTyped.length);
      const indeterminateBecauseResidual = hasLegacyResidual && !hasTypedRequirement;

      // Future nodes are inspected only when current asserted evidence actually
      // realizes their knowledge outcome; an absent future outcome is normal.
      if (isFutureKnowledgeNode && !matched) continue;

      // 4. Timing
      const plannedChapterNumber = node.chapterPlacement?.exactChapterNumber;
      const timing: PlanAlignment | null =
        matched && plannedChapterNumber !== undefined && Number.isFinite(actualChapterNumber)
          ? actualChapterNumber < plannedChapterNumber
            ? "EARLY"
            : actualChapterNumber > plannedChapterNumber
              ? "LATE"
              : null
          : null;

      // 5. Determination & Status
      const determination =
        preconditionViolated || forbiddenPresent || timing
          ? "VIOLATED"
          : matched
            ? "PASSED"
            : !hasTypedRequirement && !hasLegacyResidual
              ? "NOT_APPLICABLE"
              : "INDETERMINATE";

      const status: PlanAlignment = forbiddenPresent
        ? "DIVERGED"
        : timing ?? (matched ? "MATCHED" : partial ? "PARTIAL" : "SKIPPED");

      const explanation = forbiddenPresent
        ? "正文的已确认语义触发了计划禁止结果。"
        : timing === "EARLY"
          ? "正文在计划章节之前确认了 typed outcome。"
          : timing === "LATE"
            ? "正文在计划章节之后才确认 typed outcome。"
            : matched
              ? "所有 typed required outcome 都有正文中的 asserted 语义证据。"
              : indeterminateBecauseResidual
                ? "计划仍是自然语言 residual，未生成可执行 typed outcome，不能据此判定通过或冲突。"
                : "当前覆盖不足以判断该计划节点是否实现。";

      alignment.push({ plotNodeId, status, determination, explanation });

      if (forbiddenPresent) {
        findings.push({
          findingId: randomUUID(),
          category: "FORBIDDEN_OUTCOME_PRESENT",
          severity: "MAJOR",
          determination: "VIOLATED",
          summary: `计划节点 ${plotNodeId} 出现 forbidden outcome`,
          explanation: "该结果来自当前正文的 asserted 语义片段。",
          sourceSpans: [...interpretation.events.flatMap((event) => event.sourceSpans), ...interpretation.knowledgeChanges.flatMap((change) => change.sourceSpans)],
          authorityRefs: [{ kind: "PLOT_NODE", id: plotNodeId, revisionId: plan.id }],
          affectedPlotNodeIds: [plotNodeId],
          confidenceBand: "MEDIUM",
          requiresAuthorResolution: true
        });
      } else if (timing === "EARLY" || timing === "LATE") {
        findings.push({
          findingId: randomUUID(),
          category: timing === "EARLY" ? "EARLY_REALIZATION" : "LATE_REALIZATION",
          severity: "MAJOR",
          determination: "VIOLATED",
          summary: `计划节点 ${plotNodeId} 的结果${timing === "EARLY" ? "提前" : "延后"}实现`,
          explanation: timing === "EARLY" ? "正文的 asserted 证据早于计划章节。" : "正文的 asserted 证据晚于计划章节。",
          sourceSpans: [...interpretation.events.flatMap((event) => event.sourceSpans), ...interpretation.knowledgeChanges.flatMap((change) => change.sourceSpans)],
          authorityRefs: [{ kind: "PLOT_NODE", id: plotNodeId, revisionId: plan.id }],
          affectedPlotNodeIds: [plotNodeId],
          confidenceBand: "MEDIUM",
          requiresAuthorResolution: true
        });
      } else if (!matched && hasTypedRequirement) {
        findings.push({
          findingId: randomUUID(),
          category: "REQUIRED_OUTCOME_MISSING",
          severity: "MAJOR",
          determination: "INDETERMINATE",
          summary: `计划节点 ${plotNodeId} 未能从正文明确确认`,
          explanation: "当前语义覆盖不足以判定缺失；需作者或更完整语义解释确认。",
          sourceSpans: [],
          authorityRefs: [{ kind: "PLOT_NODE", id: plotNodeId, revisionId: plan.id }],
          affectedPlotNodeIds: [plotNodeId],
          confidenceBand: "LOW",
          requiresAuthorResolution: true
        });
      }
    }

    return { alignment, findings };
  }
}
