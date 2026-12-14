import { computeWorkingTextHash } from "./working-context.js";
import { PLAN_MATURITY_STATES } from "./plan.js";

export interface IdentifiedWorkingItem {
  readonly id: string;
  readonly [key: string]: unknown;
}

export interface PlanWorkingCopy {
  readonly bookContract: Record<string, unknown>;
  readonly volumes: readonly IdentifiedWorkingItem[];
  readonly arcs: readonly IdentifiedWorkingItem[];
  readonly plotNodes: readonly IdentifiedWorkingItem[];
  readonly chapterContracts: readonly IdentifiedWorkingItem[];
  readonly maturity: string;
}

export interface DesignWorkingCopy {
  readonly artifacts: readonly IdentifiedWorkingItem[];
  readonly removedIds: readonly string[];
}

export interface ManuscriptWorkingEdit {
  readonly id?: string;
  readonly kind?: "REPLACE_WHOLE" | "REPLACE_RANGE";
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly offset?: number;
  readonly expectedTextHash?: string;
  readonly content?: string;
  readonly replacement?: string;
  readonly text?: string;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function assertUnique(items: readonly IdentifiedWorkingItem[], label: string): void {
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || item.id.length === 0) {
      throw new Error(`INVALID_CHANGESET: ${label} contains an item without a stable id.`);
    }
    if (ids.has(item.id)) throw new Error(`INVALID_CHANGESET: ${label} contains duplicate id '${item.id}'.`);
    ids.add(item.id);
  }
}

function applyCollection(
  base: readonly IdentifiedWorkingItem[],
  changeSet: Record<string, unknown>,
  addedKey: string,
  updatedKey: string,
  removedKey: string,
  label: string
): IdentifiedWorkingItem[] {
  const current = base.map(clone);
  assertUnique(current, label);
  const byId = new Map(current.map((item) => [item.id, item]));
  const added = Array.isArray(changeSet[addedKey]) ? changeSet[addedKey] : [];
  const updated = Array.isArray(changeSet[updatedKey]) ? changeSet[updatedKey] : [];
  const removed = Array.isArray(changeSet[removedKey]) ? changeSet[removedKey].map(String) : [];

  const addedIdSet = new Set<string>();
  for (const raw of added) {
    if (!raw || typeof raw !== "object" || typeof (raw as { id?: unknown }).id !== "string") {
      throw new Error(`INVALID_CHANGESET: ${label} added item must have an id.`);
    }
    const id = String((raw as { id: unknown }).id);
    if (addedIdSet.has(id)) {
      throw new Error(`CONFLICTING_OPERATIONS: duplicate add operation for ${label} '${id}'.`);
    }
    addedIdSet.add(id);
  }

  const updatedIdSet = new Set<string>();
  for (const raw of updated) {
    if (!raw || typeof raw !== "object" || typeof (raw as { id?: unknown }).id !== "string") {
      throw new Error(`INVALID_CHANGESET: ${label} updated item must have an id.`);
    }
    const id = String((raw as { id: unknown }).id);
    if (updatedIdSet.has(id)) {
      throw new Error(`CONFLICTING_OPERATIONS: duplicate update operation for ${label} '${id}'.`);
    }
    if (addedIdSet.has(id)) {
      throw new Error(`CONFLICTING_OPERATIONS: cannot simultaneously add and update ${label} '${id}'.`);
    }
    updatedIdSet.add(id);
  }

  const removedIdSet = new Set<string>();
  for (const id of removed) {
    if (removedIdSet.has(id)) {
      throw new Error(`CONFLICTING_OPERATIONS: duplicate remove operation for ${label} '${id}'.`);
    }
    if (addedIdSet.has(id)) {
      throw new Error(`CONFLICTING_OPERATIONS: cannot simultaneously add and remove ${label} '${id}'.`);
    }
    if (updatedIdSet.has(id)) {
      throw new Error(`CONFLICTING_OPERATIONS: cannot simultaneously update and remove ${label} '${id}'.`);
    }
    removedIdSet.add(id);
  }

  for (const raw of added) {
    const item = clone(raw as IdentifiedWorkingItem);
    if (byId.has(item.id)) throw new Error(`INVALID_CHANGESET: cannot add existing ${label} '${item.id}'.`);
    byId.set(item.id, item);
  }
  for (const raw of updated) {
    const item = clone(raw as IdentifiedWorkingItem);
    if (!byId.has(item.id)) throw new Error(`INVALID_CHANGESET: cannot update missing ${label} '${item.id}'.`);
    byId.set(item.id, item);
  }
  for (const id of removed) {
    if (!byId.has(id)) throw new Error(`INVALID_CHANGESET: cannot remove missing ${label} '${id}'.`);
    byId.delete(id);
  }
  return current.filter((item) => byId.has(item.id)).map((item) => byId.get(item.id)!)
    .concat([...byId.values()].filter((item) => !current.some((existing) => existing.id === item.id)));
}

function validatePlanReferences(state: PlanWorkingCopy): void {
  assertUnique(state.volumes, "volumes");
  assertUnique(state.arcs, "arcs");
  assertUnique(state.plotNodes, "plotNodes");
  assertUnique(state.chapterContracts, "chapterContracts");

  if (state.maturity && !(PLAN_MATURITY_STATES as readonly string[]).includes(state.maturity)) {
    throw new Error(`INVALID_CHANGESET: unknown plan maturity state '${state.maturity}'.`);
  }

  const volumeIds = new Set(state.volumes.map((item) => item.id));
  const arcIds = new Set(state.arcs.map((item) => item.id));
  const plotNodeIds = new Set(state.plotNodes.map((item) => item.id));

  for (const arc of state.arcs) {
    if (typeof arc.volumeId === "string" && arc.volumeId && !volumeIds.has(arc.volumeId)) {
      throw new Error(`INVALID_CHANGESET: arc '${arc.id}' references missing volume '${arc.volumeId}'.`);
    }
  }

  for (const node of state.plotNodes) {
    if (typeof node.arcId === "string" && node.arcId && !arcIds.has(node.arcId)) {
      throw new Error(`INVALID_CHANGESET: plot node '${node.id}' references missing arc '${node.arcId}'.`);
    }
    for (const dependency of Array.isArray(node.dependencies) ? node.dependencies : []) {
      if (typeof dependency === "string" && !plotNodeIds.has(dependency)) {
        throw new Error(`INVALID_CHANGESET: plot node '${node.id}' references missing dependency '${dependency}'.`);
      }
    }
    for (const unlock of Array.isArray(node.unlocks) ? node.unlocks : []) {
      if (typeof unlock === "string" && !plotNodeIds.has(unlock)) {
        throw new Error(`INVALID_CHANGESET: plot node '${node.id}' references missing unlocked node '${unlock}'.`);
      }
    }
  }

  for (const chapter of state.chapterContracts) {
    if (typeof chapter.primaryArcId === "string" && chapter.primaryArcId && !arcIds.has(chapter.primaryArcId)) {
      throw new Error(`INVALID_CHANGESET: chapter '${chapter.id}' references missing primary arc '${chapter.primaryArcId}'.`);
    }
    for (const supportingArcId of Array.isArray(chapter.supportingArcIds) ? chapter.supportingArcIds : []) {
      if (typeof supportingArcId === "string" && !arcIds.has(supportingArcId)) {
        throw new Error(`INVALID_CHANGESET: chapter '${chapter.id}' references missing supporting arc '${supportingArcId}'.`);
      }
    }
    for (const plotNodeId of Array.isArray(chapter.plotNodeIds) ? chapter.plotNodeIds : []) {
      if (typeof plotNodeId === "string" && !plotNodeIds.has(plotNodeId)) {
        throw new Error(`INVALID_CHANGESET: chapter '${chapter.id}' references missing plot node '${plotNodeId}'.`);
      }
    }
  }
}

export function applyPlanWorkingChanges(
  base: PlanWorkingCopy,
  rawChangeSet: Record<string, unknown>
): PlanWorkingCopy {
  const changeSet = rawChangeSet.changeSet && typeof rawChangeSet.changeSet === "object"
    ? rawChangeSet.changeSet as Record<string, unknown>
    : rawChangeSet;
  const next: PlanWorkingCopy = {
    bookContract: changeSet.bookContract && typeof changeSet.bookContract === "object"
      ? clone(changeSet.bookContract as Record<string, unknown>)
      : clone(base.bookContract),
    volumes: applyCollection(base.volumes, changeSet, "addedVolumes", "updatedVolumes", "removedVolumeIds", "volume"),
    arcs: applyCollection(base.arcs, changeSet, "addedArcs", "updatedArcs", "removedArcIds", "arc"),
    plotNodes: applyCollection(base.plotNodes, changeSet, "addedPlotNodes", "updatedPlotNodes", "removedPlotNodeIds", "plot node"),
    chapterContracts: applyCollection(base.chapterContracts, changeSet, "addedChapterContracts", "updatedChapterContracts", "removedChapterContractIds", "chapter contract"),
    maturity: typeof changeSet.maturity === "string" ? changeSet.maturity : base.maturity
  };
  validatePlanReferences(next);
  return clone(next);
}

export function applyDesignWorkingChanges(
  base: DesignWorkingCopy,
  rawChangeSet: Record<string, unknown>
): DesignWorkingCopy {
  const changeSet = rawChangeSet.changeSet && typeof rawChangeSet.changeSet === "object"
    ? rawChangeSet.changeSet as Record<string, unknown>
    : rawChangeSet;
  const baseArtifactIds = new Set(base.artifacts.map((item) => item.id));
  const artifacts = applyCollection(base.artifacts, changeSet, "added", "updated", "removed", "design artifact");
  const removedIds = new Set((base.removedIds ?? []).map(String));
  for (const id of Array.isArray(changeSet.removed) ? changeSet.removed.map(String) : []) {
    // Only persist as historically removed if it actually existed in base artifacts
    if (baseArtifactIds.has(id)) {
      removedIds.add(id);
    }
  }
  for (const item of artifacts) removedIds.delete(item.id);
  return clone({ artifacts, removedIds: [...removedIds] });
}

export function applyManuscriptWorkingChanges(
  baseText: string,
  edits: readonly ManuscriptWorkingEdit[]
): string {
  if (edits.length === 0) throw new Error("EMPTY_PROPOSAL: no manuscript edits were selected.");
  const whole = edits.filter((edit) => edit.kind === "REPLACE_WHOLE");
  const ranged = edits.filter((edit) => edit.kind !== "REPLACE_WHOLE");
  if (whole.length > 0 && ranged.length > 0) {
    throw new Error("INVALID_EDIT_SET: whole-document and range edits cannot be mixed.");
  }
  if (whole.length > 1) throw new Error("INVALID_EDIT_SET: only one whole-document edit is allowed.");
  if (whole.length === 1) {
    const edit = whole[0]!;
    if (edit.expectedTextHash && edit.expectedTextHash !== computeWorkingTextHash(baseText)) {
      throw new Error("STALE_EDIT: whole-document edit base hash does not match the current text.");
    }
    return String(edit.content ?? edit.replacement ?? edit.text ?? "");
  }

  const normalized = ranged.map((edit, index) => {
    const start = Number(edit.startOffset ?? edit.offset);
    const end = Number(edit.endOffset ?? start);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > baseText.length) {
      throw new Error(`INVALID_EDIT: edit ${edit.id ?? index} has an invalid range.`);
    }
    if (!edit.expectedTextHash || computeWorkingTextHash(baseText.slice(start, end)) !== edit.expectedTextHash) {
      throw new Error(`STALE_EDIT: edit ${edit.id ?? index} does not match the current text range.`);
    }
    return { start, end, replacement: String(edit.replacement ?? edit.content ?? edit.text ?? ""), id: edit.id ?? String(index) };
  }).sort((a, b) => b.start - a.start || b.end - a.end);
  for (let index = 1; index < normalized.length; index += 1) {
    const newer = normalized[index - 1]!;
    const older = normalized[index]!;
    if (older.end > newer.start) throw new Error("INVALID_EDIT_SET: manuscript edit ranges overlap.");
  }
  let result = baseText;
  for (const edit of normalized) result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  return result;
}
