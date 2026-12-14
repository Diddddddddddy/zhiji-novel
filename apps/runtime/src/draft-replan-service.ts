import { randomUUID } from "node:crypto";
import type {
  Actor,
  DraftReplanResult,
  NarrativeStore,
  PlanProposal,
  ProjectBranch,
  ResolvedPromptBundle
} from "@narrative-os/contracts";
import type { AgentOperationRunner, ModelProvider } from "@narrative-os/agent-adapter";
import type { ModelProviderFactory } from "./provider-factory.js";
import type { SqlitePromptStore } from "@narrative-os/storage-sqlite";
import type { ReviewService } from "./review-service.js";
import type { PiSessionService } from "./pi/pi-session-service.js";
import type { WorkingContextService } from "./working-context-service.js";
import type { ArtifactService } from "./artifact-service.js";
import { DriftClassifier } from "@narrative-os/kernel";

export interface DraftReplanInput {
  readonly auditId: string;
  readonly sessionId: string;
  readonly actor: Actor;
  readonly modelProfileId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
}

export class DraftReplanService {
  readonly #store: NarrativeStore;
  readonly #workingContext: WorkingContextService;
  readonly #artifactService: ArtifactService;
  readonly #runner: AgentOperationRunner;
  readonly #providerFactory: ModelProviderFactory;
  readonly #promptStore: SqlitePromptStore;
  readonly #reviewService: ReviewService;
  readonly #piSessionService: PiSessionService;

  constructor(input: {
    store: NarrativeStore;
    workingContext: WorkingContextService;
    artifactService: ArtifactService;
    runner: AgentOperationRunner;
    providerFactory: ModelProviderFactory;
    promptStore: SqlitePromptStore;
    reviewService: ReviewService;
    piSessionService: PiSessionService;
  }) {
    this.#store = input.store;
    this.#workingContext = input.workingContext;
    this.#artifactService = input.artifactService;
    this.#runner = input.runner;
    this.#providerFactory = input.providerFactory;
    this.#promptStore = input.promptStore;
    this.#reviewService = input.reviewService;
    this.#piSessionService = input.piSessionService;
  }

  async propose(input: DraftReplanInput): Promise<DraftReplanResult> {
    const record = this.#store.getChapterAuditRun?.(input.auditId);
    if (!record) throw new Error(`AUDIT_NOT_FOUND: '${input.auditId}' is not persisted.`);
    const scope: ProjectBranch = { projectId: record.projectId, branchId: record.branchId };
    const session = this.#piSessionService.getSession(input.sessionId);
    if (!session || session.projectId !== scope.projectId || session.branchId !== scope.branchId) {
      throw new Error("REPLAN_SESSION_SCOPE_MISMATCH: the Pi session is not bound to the audited project and branch.");
    }
    const report = record.report;
    const basePlan = this.#store.getCurrentAcceptedPlanRevision(scope);
    if (!basePlan || report.request.baseRevisions.planRevisionId !== basePlan.id) {
      throw new Error("STALE_REPLAN_BASE: audit is not bound to the current accepted Plan revision.");
    }
    const snapshot = this.#workingContext.getSnapshot(report.request.draftSnapshotId, scope.projectId);
    if (!snapshot || snapshot.branchId !== scope.branchId || snapshot.contentHash !== report.request.draftContentHash || snapshot.workingVersion !== report.request.draftWorkingVersion) {
      throw new Error("STALE_REPLAN_DRAFT: audit draft snapshot is no longer the current Working Context.");
    }
    const classification = DriftClassifier.classifyDrift(report);
    if (!classification.hasDrift) throw new Error("NO_REPLAN_REQUIRED: audit contains no determined plan drift.");

    // Replan output is a PLAN artifact. Its apply base must therefore be a
    // durable PLAN working snapshot, never the chapter's manuscript snapshot.
    // Create a non-authoritative baseline lazily when the author has not opened
    // the Plan surface in this session yet.
    const planSnapshot = this.#workingContext.getCurrentSnapshot(scope.projectId, scope.branchId, "PLAN") ?? this.#workingContext.putSnapshot({
      projectId: scope.projectId,
      branchId: scope.branchId,
      surface: "PLAN",
      baseRevisions: {
        ...report.request.baseRevisions,
        planRevisionId: basePlan.id
      },
      structuredState: {
        planDraft: {
          bookContract: basePlan.bookContract,
          volumes: basePlan.volumeContracts,
          arcs: basePlan.storyArcs,
          plotNodes: basePlan.plotNodes,
          chapterContracts: basePlan.chapterContracts,
          maturity: basePlan.maturity
        }
      },
      summary: `Replan baseline for ${report.request.chapterId}`
    });

    const operationId = input.idempotencyKey ?? `replan-${randomUUID()}`;
    const provider: ModelProvider = await this.#providerFactory.getProvider(input.modelProfileId);
    const promptBundle: ResolvedPromptBundle = this.#promptStore.resolveBundle("PLANNER", "planner.replan_affected_region");
    const task = JSON.stringify({
      instruction: "Produce a typed PlanProposal for only the affected plot nodes. Do not accept the proposal and do not modify Canon.",
      scope,
      auditId: input.auditId,
      chapterId: report.request.chapterId,
      affectedPlotNodeIds: classification.driftedPlotNodeIds,
      findings: report.findings.filter((finding) => finding.affectedPlotNodeIds?.some((id) => classification.driftedPlotNodeIds.includes(id))),
      currentPlan: {
        revisionId: basePlan.id,
        plotNodes: basePlan.plotNodes.filter((node) => classification.driftedPlotNodeIds.includes(node.id)),
        chapterContracts: basePlan.chapterContracts.filter((chapter) => chapter.plotNodeIds.some((id) => classification.driftedPlotNodeIds.includes(id)))
      }
    });

    const result = await this.#runner.runAgentOperation({
      operationId,
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "draft_replan",
      role: "PLANNER",
      operationType: "PLANNER_REPLAN_AFFECTED_REGION",
      executionMode: "STRUCTURED_PROPOSAL",
      actor: input.actor,
      taskDescription: task,
      boundaryChapterId: report.request.chapterId,
      idempotencyKey: operationId,
      requiresReviewGate: true,
      candidateOnly: true,
      resolvedPromptBundle: promptBundle,
      modelProvider: provider
    });
    if (result.output.kind !== "PLAN_PROPOSAL") throw new Error(`INVALID_REPLAN_OUTPUT: expected PLAN_PROPOSAL, received '${result.output.kind}'.`);
    if (!("changeSet" in result.output.proposal)) {
      throw new Error("INVALID_REPLAN_OUTPUT: alternative plans are not accepted by the local replan path.");
    }
    const proposal = result.output.proposal as PlanProposal;
    this.#validateProposal(proposal, scope, basePlan, classification.driftedPlotNodeIds, report.request.chapterId);
    const existingArtifact = this.#artifactService.listArtifacts({ sessionId: input.sessionId }).find((item) => item.operationId === operationId);
    if (existingArtifact) {
      return { operationId: result.operation.operationId, proposal, artifact: existingArtifact, affectedPlotNodeIds: classification.driftedPlotNodeIds };
    }
    const artifact = this.#artifactService.createArtifact({
      sessionId: input.sessionId,
      operationId,
      kind: "PLAN_PROPOSAL",
      title: `局部重规划 · ${report.request.chapterId}`,
      baseSnapshotId: planSnapshot.snapshotId,
      baseWorkingVersion: planSnapshot.workingVersion,
      baseRevisions: planSnapshot.baseRevisions,
      payload: {
        proposalId: proposal.id,
        changeSet: proposal.changeSet,
        replan: {
          auditId: input.auditId,
          draftSnapshotId: snapshot.snapshotId,
          planSnapshotId: planSnapshot.snapshotId,
          affectedPlotNodeIds: classification.driftedPlotNodeIds,
          provenance: { auditId: input.auditId, planRevisionId: basePlan.id, draftContentHash: snapshot.contentHash, planSnapshotId: planSnapshot.snapshotId }
        }
      }
    });
    this.#reviewService.registerReviewItem({
      id: artifact.artifactId,
      type: "PLAN_PROPOSAL",
      targetId: artifact.artifactId,
      scope: { projectId: scope.projectId, branchId: scope.branchId, chapterId: report.request.chapterId },
      baseRevisionId: basePlan.id,
      operationId,
      sourceActor: input.actor,
      sourceRole: "PLANNER",
      title: artifact.title,
      semanticSummary: `局部重规划候选，来自章节审计 ${input.auditId}`,
      isBlocking: true,
      availableActions: ["ACCEPT", "REJECT", "DEFER"],
      payload: { artifactId: artifact.artifactId, proposalId: proposal.id, auditId: input.auditId },
      status: "PENDING",
      createdAt: artifact.createdAt,
      updatedAt: artifact.updatedAt
    });
    return { operationId: result.operation.operationId, proposal, artifact, affectedPlotNodeIds: classification.driftedPlotNodeIds };
  }

  #validateProposal(proposal: PlanProposal, scope: ProjectBranch, basePlan: NonNullable<ReturnType<NarrativeStore["getCurrentAcceptedPlanRevision"]>>, affectedPlotNodeIds: readonly string[], chapterId: string): void {
    if (proposal.projectId !== scope.projectId || proposal.branchId !== scope.branchId) throw new Error("REPLAN_SCOPE_VIOLATION: proposal scope differs from the audited project and branch.");
    if (proposal.baseRevisionId !== basePlan.id) throw new Error("INVALID_REPLAN_OUTPUT: proposal base revision is stale.");
    const cs = proposal.changeSet;
    const changedIds = [
      ...(cs.updatedPlotNodes ?? []).map((item) => item.id),
      ...(cs.removedPlotNodeIds ?? []),
      ...(cs.addedPlotNodes ?? []).map((item) => item.id)
    ];
    if (changedIds.length === 0 && !(cs.updatedChapterContracts?.length ?? 0) && !(cs.addedChapterContracts?.length ?? 0)) throw new Error("EMPTY_REPLAN_PROPOSAL: no affected Plan operation was produced.");
    if (changedIds.some((id) => !affectedPlotNodeIds.includes(id))) throw new Error("REPLAN_SCOPE_VIOLATION: proposal changes a plot node outside the audited affected region.");
    if ((cs as any).updatedBookContract || (cs as any).bookContract) {
      throw new Error("REPLAN_SCOPE_VIOLATION: local replan cannot change book contract.");
    }
    if ((cs as any).maturity) {
      throw new Error("REPLAN_SCOPE_VIOLATION: local replan cannot change plan maturity.");
    }
    if ((cs.removedChapterContractIds?.length ?? 0) > 0) {
      throw new Error("REPLAN_SCOPE_VIOLATION: local replan cannot remove chapter contracts.");
    }
    if ((cs.addedVolumes?.length ?? 0) || (cs.updatedVolumes?.length ?? 0) || (cs.removedVolumeIds?.length ?? 0) || (cs.addedArcs?.length ?? 0) || (cs.updatedArcs?.length ?? 0) || (cs.removedArcIds?.length ?? 0)) {
      throw new Error("REPLAN_SCOPE_VIOLATION: local replan cannot change volumes or arcs.");
    }
    if ((cs.updatedChapterContracts ?? []).some((chapter) => !chapter.plotNodeIds.some((id) => affectedPlotNodeIds.includes(id)))) {
      throw new Error(`REPLAN_SCOPE_VIOLATION: chapter contract changes are not linked to '${chapterId}'.`);
    }
    if ((cs.addedChapterContracts ?? []).some((chapter) => !chapter.plotNodeIds.some((id) => affectedPlotNodeIds.includes(id)))) {
      throw new Error(`REPLAN_SCOPE_VIOLATION: added chapter changes are not linked to '${chapterId}'.`);
    }
    const hasSubstantivePlotChange = (cs.updatedPlotNodes ?? []).some((candidate) => {
      const original = basePlan.plotNodes.find((node) => node.id === candidate.id);
      if (!original) return true;
      return (
        JSON.stringify(original.conditions ?? []) !== JSON.stringify(candidate.conditions ?? []) ||
        JSON.stringify(original.effects ?? []) !== JSON.stringify(candidate.effects ?? []) ||
        JSON.stringify(original.outcomes ?? []) !== JSON.stringify(candidate.outcomes ?? []) ||
        JSON.stringify(original.requiredOutcomes ?? []) !== JSON.stringify(candidate.requiredOutcomes ?? []) ||
        JSON.stringify(original.forbiddenOutcomes ?? []) !== JSON.stringify(candidate.forbiddenOutcomes ?? []) ||
        JSON.stringify(original.forbiddenOutcomeAtoms ?? []) !== JSON.stringify(candidate.forbiddenOutcomeAtoms ?? []) ||
        JSON.stringify(original.dependencies ?? []) !== JSON.stringify(candidate.dependencies ?? []) ||
        JSON.stringify(original.chapterPlacement ?? {}) !== JSON.stringify(candidate.chapterPlacement ?? {})
      );
    });
    const hasSubstantiveChapterChange = (cs.updatedChapterContracts ?? []).some((candidate) => {
      const original = basePlan.chapterContracts.find((chapter) => chapter.id === candidate.id);
      if (!original) return true;
      return (
        original.chapterNumber !== candidate.chapterNumber ||
        original.primaryArcId !== candidate.primaryArcId ||
        JSON.stringify(original.plotNodeIds) !== JSON.stringify(candidate.plotNodeIds) ||
        original.chapterGoal !== candidate.chapterGoal ||
        original.stoppingPoint !== candidate.stoppingPoint
      );
    });
    const hasAddedOrRemoved = (cs.addedPlotNodes?.length ?? 0) > 0 || (cs.removedPlotNodeIds?.length ?? 0) > 0 || (cs.addedChapterContracts?.length ?? 0) > 0;
    if (!hasSubstantivePlotChange && !hasSubstantiveChapterChange && !hasAddedOrRemoved) {
      throw new Error("INSUBSTANTIVE_REPLAN_PROPOSAL: proposal modifies only superficial titles/intents without changing conditions, effects, outcomes, timing, or dependencies.");
    }
  }
}
