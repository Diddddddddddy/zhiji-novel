import type {
  ArcRealization,
  BookRealization,
  ChapterContract,
  ChapterRealization,
  ComputeRealizationInput,
  NarrativeStore,
  PlotNode,
  PlotRealization,
  ProjectBranch,
  RealizationProgress,
  RealizationRelation,
  RealizationReport,
  VolumeRealization
} from "@narrative-os/contracts";
import { BoundedQueryHelper } from "../common/bounded-query.js";

export class RealizationEngine {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  computeRealization(input: ComputeRealizationInput): RealizationReport {
    const scope: ProjectBranch = { projectId: input.projectId, branchId: input.branchId };
    BoundedQueryHelper.validateRevisionScope(this.#store, scope, {
      planRevisionId: input.planRevisionId,
      canonRevisionId: input.canonRevisionId
    });

    const plan = this.#store.getPlanRevision(input.planRevisionId) ?? this.#store.getCurrentAcceptedPlanRevision(scope);
    if (!plan) {
      throw new Error(`PlanRevision '${input.planRevisionId}' not found`);
    }

    const canonEvents = this.#store.listEffectiveCanonEvents(scope, input.canonRevisionId, { chapterId: input.chapterId });
    const chapterEvents = canonEvents.filter((e) => e.narrativeBoundary.chapterId === input.chapterId);

    // Extract chapter order
    const chapterCatalog = this.#store.listChapterCatalog(scope);
    const getOrder = (chapterId: string): number => {
      const entry = chapterCatalog.find((c) => c.chapterId === chapterId);
      if (entry) return entry.narrativeOrder;
      const match = chapterId.match(/\d+/);
      return match ? parseInt(match[0], 10) : 1;
    };
    const currentChapterNumber = getOrder(input.chapterId);

    // 1. Chapter Realization
    const chapterContract = plan.chapterContracts.find(
      (c) => c.id === input.chapterId || c.chapterNumber === currentChapterNumber
    );

    const chapterRealizations: ChapterRealization[] = [];
    if (chapterContract) {
      const chapterPlotNodes = plan.plotNodes.filter((node) => chapterContract.plotNodeIds.includes(node.id));
      const explicitChapterEvidence = chapterEvents.filter((event) =>
        chapterPlotNodes.some((node) => (event.payload as Record<string, unknown>).plotNodeId === node.id)
      );
      const hasEvents = chapterEvents.length > 0;
      const hasExplicitEvidence = explicitChapterEvidence.length > 0;
      const hasDivergence = explicitChapterEvidence.some((event) => {
        const payload = event.payload as Record<string, unknown>;
        const node = chapterPlotNodes.find((candidate) => candidate.id === payload.plotNodeId);
        return payload.isForbiddenOutcome === true ||
          payload.status === "FAILED" ||
          (typeof payload.outcome === "string" && !!node?.forbiddenOutcomes.includes(payload.outcome));
      });
      const allRequiredOutcomesObserved = chapterPlotNodes.every((node) =>
        node.requiredOutcomes.every((outcome) => explicitChapterEvidence.some(
          (event) => (event.payload as Record<string, unknown>).outcome === outcome
        ))
      );
      const completionVerified = hasExplicitEvidence && allRequiredOutcomesObserved;
      const progress: RealizationProgress = !hasEvents
        ? "NOT_STARTED"
        : completionVerified || hasDivergence
          ? "COMPLETED"
          : "IN_PROGRESS";
      const relation: RealizationRelation = hasDivergence
        ? "DIVERGED"
        : completionVerified
          ? "MATCHED"
          : "PARTIAL";

      chapterRealizations.push({
        targetLevel: "CHAPTER",
        targetId: chapterContract.id,
        chapterNumber: chapterContract.chapterNumber,
        progress,
        relation,
        explanation: hasDivergence
          ? "Chapter execution diverged from contract"
          : completionVerified
            ? "Chapter completion is supported by explicit required-outcome evidence"
            : hasEvents
              ? "Chapter has Canon activity but its contract outcomes are not yet verified"
            : "Chapter not yet executed",
        evidenceEventIds: explicitChapterEvidence.map((e) => e.id)
      });
    } else if (chapterEvents.length > 0) {
      // Unplanned chapter executed without a contract
      chapterRealizations.push({
        targetLevel: "CHAPTER",
        targetId: input.chapterId,
        chapterNumber: currentChapterNumber,
        progress: "COMPLETED",
        relation: "UNPLANNED",
        explanation: "Chapter executed without a formal chapter contract",
        evidenceEventIds: chapterEvents.map((e) => e.id)
      });
    }

    // 2. Plot Realizations
    const plotRealizations: PlotRealization[] = [];
    for (const plotNode of plan.plotNodes) {
      const plannedChapter = plotNode.chapterPlacement?.exactChapterNumber ?? currentChapterNumber;
      const plotEvents = canonEvents.filter((e) => {
        const p = e.payload as Record<string, unknown>;
        return p.plotNodeId === plotNode.id;
      });

      if (plotEvents.length > 0) {
        // A Canon event is evidence only when it explicitly names the Plot
        // Node; when required outcomes exist, each must be observed before a
        // successful completion is reported.
        const actualChapter = getOrder(plotEvents[0]!.narrativeBoundary.chapterId ?? input.chapterId);
        let relation: RealizationRelation = "PARTIAL";

        const hasForbidden = plotEvents.some((e) => {
          const p = e.payload as Record<string, unknown>;
          return plotNode.forbiddenOutcomes.includes(String(p.outcome ?? ""));
        });

        if (hasForbidden) {
          relation = "DIVERGED";
        } else if (actualChapter < plannedChapter) {
          relation = "EARLY";
        } else if (actualChapter > plannedChapter) {
          relation = "LATE";
        } else if (plotNode.requiredOutcomes.length === 0 || plotNode.requiredOutcomes.every((outcome) =>
          plotEvents.some((event) => String((event.payload as Record<string, unknown>).outcome ?? "") === outcome)
        )) {
          relation = "MATCHED";
        }

        const completionVerified = hasForbidden || plotNode.requiredOutcomes.length === 0 ||
          plotNode.requiredOutcomes.every((outcome) =>
            plotEvents.some((event) => String((event.payload as Record<string, unknown>).outcome ?? "") === outcome)
          );

        plotRealizations.push({
          targetLevel: "PLOT",
          targetId: plotNode.id,
          progress: completionVerified ? "COMPLETED" : "IN_PROGRESS",
          relation,
          explanation: completionVerified
            ? `Plot node realization is supported by Canon evidence in chapter ${actualChapter}`
            : `Plot node has Canon evidence in chapter ${actualChapter}, but required outcomes are not yet verified`,
          evidenceEventIds: plotEvents.map((e) => e.id)
        });
      } else {
        // Not executed yet
        if (currentChapterNumber < plannedChapter) {
          // Future plot: window has NOT passed -> NOT_STARTED
          plotRealizations.push({
            targetLevel: "PLOT",
            targetId: plotNode.id,
            progress: "NOT_STARTED",
            relation: "MATCHED",
            explanation: "Future plot node awaiting execution window",
            evidenceEventIds: []
          });
        } else {
          // Window has passed without execution -> SKIPPED
          plotRealizations.push({
            targetLevel: "PLOT",
            targetId: plotNode.id,
            progress: "NOT_STARTED",
            relation: "SKIPPED",
            explanation: "Plot node execution window passed without execution",
            evidenceEventIds: []
          });
        }
      }
    }

    // 3. Arc Realizations
    const arcRealizations: ArcRealization[] = plan.storyArcs.map((arc) => {
      const arcPlots = plotRealizations.filter((p) => arc.plotNodeIds.includes(p.targetId));
      const completedCount = arcPlots.filter((p) => p.progress === "COMPLETED").length;
      const hasDiverged = arcPlots.some((p) => p.relation === "DIVERGED");

      const progress: RealizationProgress =
        completedCount === 0
          ? "NOT_STARTED"
          : completedCount === arcPlots.length && arcPlots.length > 0
            ? "COMPLETED"
            : "IN_PROGRESS";

      const relation: RealizationRelation = hasDiverged
        ? "DIVERGED"
        : progress === "COMPLETED"
          ? "MATCHED"
          : "PARTIAL";

      return {
        targetLevel: "ARC",
        targetId: arc.id,
        progress,
        relation,
        explanation: `Arc progress: ${completedCount}/${arcPlots.length} plot nodes`,
        evidenceEventIds: arcPlots.flatMap((p) => p.evidenceEventIds)
      };
    });

    // 4. Volume Realizations
    const volumeRealizations: VolumeRealization[] = plan.volumeContracts.map((vol) => {
      const isPast = currentChapterNumber > vol.targetChapterRange.end;
      const isIn = currentChapterNumber >= vol.targetChapterRange.start && currentChapterNumber <= vol.targetChapterRange.end;

      return {
        targetLevel: "VOLUME",
        targetId: vol.id,
        volumeNumber: vol.volumeNumber,
        progress: isPast ? "COMPLETED" : isIn ? "IN_PROGRESS" : "NOT_STARTED",
        relation: "MATCHED",
        explanation: `Volume ${vol.volumeNumber} progress`,
        evidenceEventIds: []
      };
    });

    // 5. Book Realization
    const bookRealization: BookRealization = {
      targetLevel: "BOOK",
      targetId: plan.bookContract.id,
      progress: "IN_PROGRESS",
      relation: arcRealizations.some((a) => a.relation === "DIVERGED") ? "DIVERGED" : "MATCHED",
      explanation: `Book overall status`,
      evidenceEventIds: []
    };

    const report: RealizationReport = {
      id: `realize-${input.planRevisionId}-${input.canonRevisionId}-${input.chapterId}`,
      projectId: input.projectId,
      branchId: input.branchId,
      planRevisionId: input.planRevisionId,
      canonRevisionId: input.canonRevisionId,
      chapterId: input.chapterId,
      chapterNumber: currentChapterNumber,
      chapterRealizations,
      plotRealizations,
      arcRealizations,
      volumeRealizations,
      bookRealization,
      computedAt: Date.now()
    };

    this.#store.saveRealizationReport(report);
    return report;
  }

  getRealizationReport(scope: ProjectBranch, chapterId: string, revisions?: { planRevisionId?: string; canonRevisionId?: string }): RealizationReport | null {
    return this.#store.getRealizationReport(scope, chapterId, revisions);
  }
}
