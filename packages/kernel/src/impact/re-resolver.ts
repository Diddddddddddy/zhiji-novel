import type {
  Actor,
  ImpactReport,
  NarrativeStore,
  ProjectBranch,
  ReResolveResult,
  SemanticDelta
} from "@narrative-os/contracts";
import { DependencyTraverser } from "./traversal.js";
import { ImpactClassifier } from "./classifier.js";

export function reResolveMentions(
  store: NarrativeStore,
  scope: ProjectBranch,
  entityId: string,
  actor: Actor,
  operationId: string
): ReResolveResult {
  const entity = store.getEntity(entityId);
  const active = store.getActiveNarrativeRevision(scope);
  if (!entity) {
    const emptyDelta: SemanticDelta = {
      baseRevisionId: active?.activeRevisionId ?? null,
      targetRevisionId: active?.activeRevisionId ?? "re-resolve",
      additions: [],
      removals: [],
      stateChanges: [],
      bindingChanges: []
    };
    const emptyReport: ImpactReport = {
      id: `re-resolve-impact-${operationId}`,
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: active?.activeRevisionId ?? null,
      targetRevisionId: active?.activeRevisionId ?? "re-resolve",
      isPreview: false,
      delta: emptyDelta,
      items: [],
      createdAt: Date.now()
    };
    return { reboundCount: 0, newBindings: [], delta: emptyDelta, impactReport: emptyReport };
  }

  const unresolved = store.listUnresolvedMentions(scope);
  const targetNames = new Set<string>([
    entity.displayName,
    ...entity.aliases.map((a) => a.alias)
  ]);

  const newBindings: Array<{ mentionId: string; entityId: string; alias: string }> = [];
  let counter = 1;

  for (const mention of unresolved) {
    if (targetNames.has(mention.text)) {
      // Find or create anchor for the mention range
      const anchor = store.createEvidenceAnchor({
        sourceRevisionId: mention.sourceRevisionId,
        startOffset: mention.startOffset,
        endOffset: mention.endOffset,
        quotedText: mention.text,
        operationId: `${operationId}-anchor-${counter}`,
        actor,
        origin: { source: "re-resolver", detail: `rebound-to:${entity.id}` }
      });

      store.bindMention({
        mentionId: mention.id,
        entityId: entity.id,
        evidenceAnchorId: anchor.id,
        operationId: `${operationId}-bind-${counter++}`,
        actor,
        origin: { source: "re-resolver", detail: `matched-alias:${mention.text}` }
      });

      newBindings.push({
        mentionId: mention.id,
        entityId: entity.id,
        alias: mention.text
      });
    }
  }

  const bindingChanges: SemanticDelta["bindingChanges"] = newBindings.map((b) => ({
    mentionId: b.mentionId,
    fromEntityId: null,
    toEntityId: b.entityId,
    text: b.alias
  }));

  const delta: SemanticDelta = {
    baseRevisionId: active?.activeRevisionId ?? null,
    targetRevisionId: active?.activeRevisionId ?? "re-resolve",
    additions: [],
    removals: [],
    stateChanges: [],
    bindingChanges
  };

  const changedNodeIds = [entity.id, ...newBindings.map((b) => b.mentionId)];
  const traverser = new DependencyTraverser({ store, scope });
  const steps = traverser.traverseReverse(changedNodeIds);
  const classifier = new ImpactClassifier();
  const items = classifier.classify(delta, steps);

  const report: ImpactReport = {
    id: `re-resolve-impact-${operationId}`,
    projectId: scope.projectId,
    branchId: scope.branchId,
    baseRevisionId: active?.activeRevisionId ?? null,
    targetRevisionId: active?.activeRevisionId ?? "re-resolve",
    isPreview: false,
    delta,
    items,
    createdAt: Date.now()
  };

  const savedReport = store.saveImpactReport(report);

  return {
    reboundCount: newBindings.length,
    newBindings,
    delta,
    impactReport: savedReport
  };
}
