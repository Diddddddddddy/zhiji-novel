import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ArtifactApplyPreparation,
  ArtifactApplyAttemptView,
  ArtifactApplyResultReceipt,
  ArtifactWorkbenchState,
  CreateArtifactInput,
  NarrativeArtifact,
  StudioSurface
} from "@narrative-os/contracts";
import {
  applyDesignWorkingChanges,
  applyManuscriptWorkingChanges,
  applyPlanWorkingChanges,
  computeWorkingContentHash,
  computeWorkingTextHash
} from "@narrative-os/contracts";
import type { WorkingContextService } from "./working-context-service.js";

export function surfaceForArtifactKind(kind: NarrativeArtifact["kind"]): StudioSurface {
  switch (kind) {
    case "DESIGN_PROPOSAL": return "DESIGN";
    case "PLAN_PROPOSAL": return "PLAN";
    case "WORKING_DRAFT_CANDIDATE":
    case "REVISION_PROPOSAL": return "MANUSCRIPT";
    case "REVIEW_FINDING": return "REVIEW";
    case "RESEARCH_ARTIFACT": return "DESIGN";
  }
}

type ArtifactRow = {
  artifact_id: string;
  session_id: string;
  operation_id: string;
  kind: NarrativeArtifact["kind"];
  title: string;
  state: ArtifactWorkbenchState;
  base_snapshot_id?: string | null;
  base_working_version?: number | null;
  base_revisions_json: string;
  payload_json: string;
  created_at: number;
  updated_at: number;
};

type ApplyRow = {
  apply_id: string;
  receipt_id?: string | null;
  artifact_id: string;
  state: string;
  preparation_json: string;
  result_snapshot_id?: string | null;
  result_working_version?: number | null;
  result_content_hash?: string | null;
  result_working_copy_id?: string | null;
  message?: string | null;
  target_surface?: string | null;
  target_object_type?: string | null;
  target_object_id?: string | null;
};

export class ArtifactService {
  readonly #artifacts = new Map<string, NarrativeArtifact>();
  readonly #workingContext: WorkingContextService;
  readonly #db?: DatabaseSync | undefined;

  constructor(workingContext: WorkingContextService, db?: DatabaseSync) {
    this.#workingContext = workingContext;
    this.#db = db;
  }

  #fromRow(row: ArtifactRow): NarrativeArtifact {
    return {
      artifactId: row.artifact_id,
      sessionId: row.session_id,
      ...(row.operation_id ? { operationId: row.operation_id } : {}),
      kind: row.kind,
      title: row.title,
      state: row.state,
      ...(row.base_snapshot_id ? { baseSnapshotId: row.base_snapshot_id } : {}),
      ...(row.base_working_version !== null && row.base_working_version !== undefined ? { baseWorkingVersion: Number(row.base_working_version) } : {}),
      baseRevisions: JSON.parse(row.base_revisions_json),
      payload: JSON.parse(row.payload_json),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  #persist(artifact: NarrativeArtifact): void {
    if (!this.#db) return;
    this.#db.prepare(`
      INSERT INTO narrative_artifacts
        (artifact_id, session_id, operation_id, kind, title, state, base_snapshot_id,
         base_working_version, base_revisions_json, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(artifact_id) DO UPDATE SET
        session_id = excluded.session_id,
        operation_id = excluded.operation_id,
        kind = excluded.kind,
        title = excluded.title,
        state = excluded.state,
        base_snapshot_id = excluded.base_snapshot_id,
        base_working_version = excluded.base_working_version,
        base_revisions_json = excluded.base_revisions_json,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `).run(
      artifact.artifactId,
      artifact.sessionId,
      artifact.operationId ?? artifact.artifactId,
      artifact.kind,
      artifact.title,
      artifact.state,
      artifact.baseSnapshotId ?? null,
      artifact.baseWorkingVersion ?? null,
      JSON.stringify(artifact.baseRevisions),
      JSON.stringify(artifact.payload),
      artifact.createdAt,
      artifact.updatedAt
    );
  }

  #cache(artifact: NarrativeArtifact): NarrativeArtifact {
    this.#artifacts.set(artifact.artifactId, artifact);
    return artifact;
  }

  createArtifact(input: CreateArtifactInput): NarrativeArtifact {
    const now = Date.now();
    const artifact: NarrativeArtifact = {
      artifactId: randomUUID(),
      sessionId: input.sessionId,
      ...(input.operationId ? { operationId: input.operationId } : {}),
      kind: input.kind,
      title: input.title,
      state: "OPEN",
      ...(input.baseSnapshotId ? { baseSnapshotId: input.baseSnapshotId } : {}),
      ...(input.baseWorkingVersion !== undefined ? { baseWorkingVersion: input.baseWorkingVersion } : {}),
      baseRevisions: input.baseRevisions,
      payload: input.payload,
      createdAt: now,
      updatedAt: now
    };
    this.#persist(artifact);
    return this.#cache(artifact);
  }

  getArtifact(artifactId: string): NarrativeArtifact | null {
    const cached = this.#artifacts.get(artifactId);
    if (cached) return cached;
    const row = this.#db?.prepare("SELECT * FROM narrative_artifacts WHERE artifact_id = ?").get(artifactId) as ArtifactRow | undefined;
    return row ? this.#cache(this.#fromRow(row)) : null;
  }

  listArtifacts(filter?: { sessionId?: string | undefined; projectId?: string | undefined; state?: ArtifactWorkbenchState | undefined }): readonly NarrativeArtifact[] {
    let result: NarrativeArtifact[];
    if (this.#db) {
      const rows = this.#db.prepare(`
        SELECT a.* FROM narrative_artifacts a
        LEFT JOIN pi_session_registry s ON s.session_id = a.session_id
        WHERE (? IS NULL OR a.session_id = ?)
          AND (? IS NULL OR s.project_id = ?)
          AND (? IS NULL OR a.state = ?)
        ORDER BY a.created_at DESC
      `).all(
        filter?.sessionId ?? null, filter?.sessionId ?? null,
        filter?.projectId ?? null, filter?.projectId ?? null,
        filter?.state ?? null, filter?.state ?? null
      ) as ArtifactRow[];
      result = rows.map((row) => this.#cache(this.#fromRow(row)));
    } else {
      result = [...this.#artifacts.values()];
    }
    return result.filter((artifact) => !filter?.sessionId || artifact.sessionId === filter.sessionId)
      .filter((artifact) => !filter?.state || artifact.state === filter.state)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  #attemptView(row: ApplyRow): ArtifactApplyAttemptView {
    let preparation: ArtifactApplyPreparation | null = null;
    try {
      preparation = row.preparation_json ? JSON.parse(row.preparation_json) as ArtifactApplyPreparation : null;
    } catch {
      preparation = null;
    }
    const state = preparation && row.target_surface && row.target_object_type && row.target_object_id
      ? row.state : "NEEDS_REPREPARE";
    return {
      applyId: row.apply_id,
      receiptId: row.result_snapshot_id ? row.receipt_id ?? null : null,
      artifactId: row.artifact_id,
      state: state as ArtifactApplyAttemptView["state"],
      preparation,
      resultSnapshotId: row.result_snapshot_id ?? null,
      resultWorkingVersion: row.result_working_version === null || row.result_working_version === undefined ? null : Number(row.result_working_version),
      resultContentHash: row.result_content_hash ?? null,
      message: row.message ?? null
    };
  }

  getApplyAttempt(applyId: string): ArtifactApplyAttemptView | null {
    const row = this.#db?.prepare("SELECT * FROM artifact_apply_attempts WHERE apply_id = ?").get(applyId) as ApplyRow | undefined;
    return row ? this.#attemptView(row) : null;
  }

  listApplyAttempts(artifactId: string): readonly ArtifactApplyAttemptView[] {
    if (!this.#db) return [];
    const rows = this.#db.prepare("SELECT * FROM artifact_apply_attempts WHERE artifact_id = ? ORDER BY created_at DESC").all(artifactId) as ApplyRow[];
    return rows.map((row) => this.#attemptView(row));
  }

  updateArtifactState(artifactId: string, state: ArtifactWorkbenchState): NarrativeArtifact {
    const artifact = this.getArtifact(artifactId);
    if (!artifact) throw new Error(`Artifact '${artifactId}' not found.`);
    if (!["OPEN", "DISMISSED", "STALE"].includes(state)) {
      throw new Error(`ARTIFACT_STATE_CONTROLLED: '${state}' is only reachable through the apply protocol.`);
    }
    if (artifact.state === "APPLIED" && state !== "APPLIED") {
      throw new Error("ARTIFACT_STATE_FINAL: an applied artifact cannot be changed by a generic state update.");
    }
    const updated = { ...artifact, state, updatedAt: Date.now() };
    this.#persist(updated);
    return this.#cache(updated);
  }

  #setProtocolState(artifact: NarrativeArtifact, state: ArtifactWorkbenchState): NarrativeArtifact {
    const updated = { ...artifact, state, updatedAt: Date.now() };
    this.#persist(updated);
    return this.#cache(updated);
  }

  #isStale(artifact: NarrativeArtifact, expectedWorkingVersion?: number): boolean {
    if (artifact.baseSnapshotId) {
      const baseSnapshot = this.#workingContext.getSnapshot(artifact.baseSnapshotId);
      if (baseSnapshot && artifact.baseWorkingVersion !== undefined) {
        const currentVersion = this.#workingContext.getWorkingVersion(
          baseSnapshot.projectId,
          baseSnapshot.branchId,
          surfaceForArtifactKind(artifact.kind),
          baseSnapshot.focusedObjectType,
          baseSnapshot.focusedObjectId
        );
        if (currentVersion !== artifact.baseWorkingVersion) return true;
        const currentSnapshot = this.#workingContext.getCurrentSnapshot(
          baseSnapshot.projectId,
          baseSnapshot.branchId,
          surfaceForArtifactKind(artifact.kind),
          baseSnapshot.focusedObjectType,
          baseSnapshot.focusedObjectId
        );
        if (currentSnapshot && currentSnapshot.contentHash !== baseSnapshot.contentHash) return true;
      }
    }
    return expectedWorkingVersion !== undefined && artifact.baseWorkingVersion !== undefined && expectedWorkingVersion !== artifact.baseWorkingVersion;
  }

  #selectPayload(artifact: NarrativeArtifact, selectedChanges?: Record<string, boolean>): Record<string, unknown> {
    if (!selectedChanges || !artifact.payload || typeof artifact.payload !== "object") return artifact.payload;
    const payload = artifact.payload as any;
    if (artifact.kind === "DESIGN_PROPOSAL") {
      const cs = payload.changeSet ?? payload;
      return {
        ...payload,
        changeSet: {
          ...cs,
          added: Array.isArray(cs.added) ? cs.added.filter((item: any) => selectedChanges[`added:${item.id || item.name}`] !== false) : [],
          updated: Array.isArray(cs.updated) ? cs.updated.filter((item: any) => selectedChanges[`updated:${item.id || item.name}`] !== false) : [],
          removed: Array.isArray(cs.removed) ? cs.removed.filter((id: string) => selectedChanges[`removed:${id}`] !== false) : []
        }
      };
    }
    if (artifact.kind === "PLAN_PROPOSAL") {
      const cs = payload.changeSet ?? payload;
      const filtered = { ...cs };
      for (const [key, value] of Object.entries(cs)) {
        if (Array.isArray(value)) {
          filtered[key] = value.filter((item: any) => selectedChanges[`${key}:${item?.id ?? item}`] !== false);
        }
      }
      if (selectedChanges.bookContract === false) delete filtered.bookContract;
      if (selectedChanges.maturity === false) delete filtered.maturity;
      return { ...payload, changeSet: filtered };
    }
    if (artifact.kind === "WORKING_DRAFT_CANDIDATE" || artifact.kind === "REVISION_PROPOSAL") {
      if (typeof payload.content === "string" && selectedChanges?.content === false) {
        const { content: _content, ...withoutContent } = payload;
        return withoutContent;
      }
      const edits = Array.isArray(payload.edits) ? payload.edits : [];
      const filteredEdits = edits.filter((edit: any, idx: number) => {
        const key = edit.id ? `edit:${edit.id}` : `edit:${idx}`;
        return selectedChanges[key] !== false;
      });
      return { ...payload, edits: filteredEdits };
    }
    return artifact.payload;
  }

  #validateSelection(artifact: NarrativeArtifact, selectedChanges: Record<string, boolean> | undefined, appliedPayload: Record<string, unknown>): void {
    const allowed = new Set<string>();
    const payload = artifact.payload as Record<string, any>;
    const cs = (payload.changeSet ?? payload) as Record<string, any>;
    if (artifact.kind === "DESIGN_PROPOSAL") {
      for (const item of [...(Array.isArray(cs.added) ? cs.added : []), ...(Array.isArray(cs.updated) ? cs.updated : [])]) allowed.add(`${Array.isArray(cs.added) && cs.added.includes(item) ? "added" : "updated"}:${item?.id ?? item?.name}`);
      for (const id of Array.isArray(cs.removed) ? cs.removed : []) allowed.add(`removed:${id}`);
    } else if (artifact.kind === "PLAN_PROPOSAL") {
      for (const [key, value] of Object.entries(cs)) if (Array.isArray(value)) for (const item of value) allowed.add(`${key}:${(item as any)?.id ?? item}`);
      if (cs.bookContract && typeof cs.bookContract === "object") allowed.add("bookContract");
      if (typeof cs.maturity === "string") allowed.add("maturity");
    } else if (artifact.kind === "WORKING_DRAFT_CANDIDATE" || artifact.kind === "REVISION_PROPOSAL") {
      for (const [index, edit] of (Array.isArray(payload.edits) ? payload.edits : []).entries()) allowed.add(`edit:${(edit as any)?.id ?? index}`);
      if (typeof payload.content === "string") allowed.add("content");
    }
    if (selectedChanges) {
      if (Object.keys(selectedChanges).length === 0) {
        throw new Error("EMPTY_SELECTION: the selected operation set is empty.");
      }
      for (const key of Object.keys(selectedChanges)) {
        if (!allowed.has(key)) throw new Error(`UNKNOWN_SELECTION: '${key}' is not a selectable operation for this artifact.`);
      }
    }
    let selectedCount = 0;
    if (artifact.kind === "DESIGN_PROPOSAL") {
      const next = (appliedPayload.changeSet ?? appliedPayload) as any;
      selectedCount = [next.added, next.updated, next.removed].reduce((count, value) => count + (Array.isArray(value) ? value.length : 0), 0);
    } else if (artifact.kind === "PLAN_PROPOSAL") {
      const next = (appliedPayload.changeSet ?? appliedPayload) as Record<string, unknown>;
      selectedCount = Object.values(next).reduce<number>((count, value) => count + (Array.isArray(value) ? value.length : 0), 0);
      if (next.bookContract && typeof next.bookContract === "object") selectedCount += 1;
      if (typeof next.maturity === "string") selectedCount += 1;
    } else if (artifact.kind === "WORKING_DRAFT_CANDIDATE" || artifact.kind === "REVISION_PROPOSAL") {
      selectedCount = Array.isArray(appliedPayload.edits) ? appliedPayload.edits.length : typeof appliedPayload.content === "string" ? 1 : 0;
    }
    if (selectedCount === 0) throw new Error("EMPTY_SELECTION: the selected operation set is empty.");
  }

  #expectedResult(baseSnapshot: ReturnType<WorkingContextService["getSnapshot"]>, artifact: NarrativeArtifact, appliedPayload: Record<string, unknown>): { contentHash?: string; textHash?: string } {
    if (!baseSnapshot) {
      throw new Error("CANNOT_COMPUTE_EXPECTED_RESULT: base snapshot is required to compute expected apply result.");
    }
    const baseState = baseSnapshot.structuredState;
    if (!baseState || typeof baseState !== "object") {
      throw new Error("CANNOT_COMPUTE_EXPECTED_RESULT: base snapshot structuredState is missing or invalid.");
    }
    const nextState = structuredClone(baseState) as Record<string, unknown>;
    try {
      if (artifact.kind === "DESIGN_PROPOSAL") {
        if (!baseState.designDraft || typeof baseState.designDraft !== "object") {
          throw new Error("CANNOT_COMPUTE_EXPECTED_RESULT: base snapshot does not contain designDraft for DESIGN_PROPOSAL.");
        }
        nextState.designDraft = applyDesignWorkingChanges(baseState.designDraft as any, appliedPayload as Record<string, unknown>);
        return { contentHash: computeWorkingContentHash(nextState) };
      }
      if (artifact.kind === "PLAN_PROPOSAL") {
        if (!baseState.planDraft || typeof baseState.planDraft !== "object") {
          throw new Error("CANNOT_COMPUTE_EXPECTED_RESULT: base snapshot does not contain planDraft for PLAN_PROPOSAL.");
        }
        nextState.planDraft = applyPlanWorkingChanges(baseState.planDraft as any, appliedPayload as Record<string, unknown>);
        return { contentHash: computeWorkingContentHash(nextState) };
      }
      if (artifact.kind === "WORKING_DRAFT_CANDIDATE" || artifact.kind === "REVISION_PROPOSAL") {
        const payload = appliedPayload as Record<string, unknown>;
        const baseText = typeof baseState.content === "string"
          ? baseState.content
          : baseState.chapterDraft && typeof baseState.chapterDraft === "object" && typeof (baseState.chapterDraft as any).content === "string"
            ? String((baseState.chapterDraft as any).content)
          : baseState.manuscript && typeof baseState.manuscript === "object" && typeof (baseState.manuscript as any).content === "string"
            ? String((baseState.manuscript as any).content)
            : null;
        if (baseText === null) {
          throw new Error("CANNOT_COMPUTE_EXPECTED_RESULT: base snapshot does not contain manuscript text content.");
        }
        const edits = Array.isArray(payload.edits) ? payload.edits as any[] : [];
        const text = edits.length > 0
          ? applyManuscriptWorkingChanges(baseText, edits)
          : typeof payload.content === "string" ? payload.content : null;
        if (text === null) {
          throw new Error("CANNOT_COMPUTE_EXPECTED_RESULT: no text result generated by manuscript edits.");
        }
        return { textHash: computeWorkingTextHash(text) };
      }
    } catch (error) {
      throw new Error(`INVALID_EXPECTED_RESULT: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    throw new Error(`CANNOT_COMPUTE_EXPECTED_RESULT: unsupported artifact kind '${artifact.kind}'.`);
  }

  prepareArtifactApply(artifactId: string, requestedWorkingVersion?: number, selectedChanges?: Record<string, boolean>): ArtifactApplyPreparation {
    const artifact = this.getArtifact(artifactId);
    if (!artifact) throw new Error(`Artifact '${artifactId}' not found.`);
    const existingAttempt = this.#db?.prepare(`
      SELECT preparation_json FROM artifact_apply_attempts
      WHERE artifact_id = ? AND state IN ('PREPARED', 'APPLYING', 'APPLIED')
      ORDER BY created_at DESC LIMIT 1
    `).get(artifactId) as { preparation_json?: string } | undefined;
    if (existingAttempt?.preparation_json) {
      const existing = JSON.parse(existingAttempt.preparation_json) as ArtifactApplyPreparation;
      const requestedSelectionHash = selectedChanges ? this.#selectionHash(selectedChanges) : undefined;
      if (existing.selectionHash !== requestedSelectionHash) {
        throw new Error("APPLY_ATTEMPT_EXISTS: this artifact already has an apply attempt for a different selection.");
      }
      const normalized = { ...existing } as ArtifactApplyPreparation & { receiptId?: string };
      delete normalized.receiptId;
      return normalized;
    }
    if (!this.#db) throw new Error("APPLY_PERSISTENCE_REQUIRED: apply attempts require durable storage.");
    if (this.#isStale(artifact, requestedWorkingVersion)) {
      this.#setProtocolState(artifact, "STALE");
      throw new Error("STALE_ARTIFACT: Working copy has newer unsaved edits since this proposal was generated. Merge or regenerate.");
    }
    const targetSurface = surfaceForArtifactKind(artifact.kind);
    const baseSnapshot = artifact.baseSnapshotId ? this.#workingContext.getSnapshot(artifact.baseSnapshotId) : null;
    if (!baseSnapshot) throw new Error("MISSING_APPLY_BASE: artifact apply requires a durable Working Context base snapshot.");
    if (artifact.payload.projectId && baseSnapshot.projectId !== artifact.payload.projectId) throw new Error("APPLY_SCOPE_MISMATCH: artifact payload scope does not match its base snapshot.");
    if (artifact.payload.branchId && baseSnapshot.branchId !== artifact.payload.branchId) throw new Error("APPLY_SCOPE_MISMATCH: artifact payload branch does not match its base snapshot.");
    const appliedPayload = this.#selectPayload(artifact, selectedChanges);
    this.#validateSelection(artifact, selectedChanges, appliedPayload);
    const dependencies: string[] = [baseSnapshot.snapshotId];

    if (artifact.kind === "PLAN_PROPOSAL") {
      const original = ((artifact.payload as any).changeSet ?? artifact.payload) as Record<string, any>;
      const next = ((appliedPayload as any).changeSet ?? appliedPayload) as Record<string, any>;
      const selectedAddedIds = new Set<string>((Array.isArray(next.addedPlotNodes) ? next.addedPlotNodes : []).map((item: any) => item?.id).filter(Boolean));
      const selectedAddedArcIds = new Set<string>((Array.isArray(next.addedArcs) ? next.addedArcs : []).map((item: any) => item?.id).filter(Boolean));

      for (const item of Array.isArray(next.addedPlotNodes) ? next.addedPlotNodes : []) {
        if (typeof item?.arcId === "string" && item.arcId) {
          const wasArcAddedByArtifact = (Array.isArray(original.addedArcs) ? original.addedArcs : []).some((candidate: any) => candidate?.id === item.arcId);
          if (wasArcAddedByArtifact && !selectedAddedArcIds.has(item.arcId)) {
            throw new Error(`MISSING_DEPENDENCY: Plot node '${item.id}' depends on unselected arc '${item.arcId}'.`);
          }
        }
        for (const dependency of Array.isArray(item?.dependencies) ? item.dependencies : []) {
          const wasAddedByArtifact = (Array.isArray(original.addedPlotNodes) ? original.addedPlotNodes : []).some((candidate: any) => candidate?.id === dependency);
          if (wasAddedByArtifact && !selectedAddedIds.has(dependency)) {
            throw new Error(`MISSING_DEPENDENCY: Plot node '${item.id}' depends on unselected plot node '${dependency}'.`);
          }
          dependencies.push(dependency);
        }
      }

      for (const chapter of Array.isArray(next.addedChapterContracts) ? next.addedChapterContracts : []) {
        if (typeof chapter?.primaryArcId === "string" && chapter.primaryArcId) {
          const wasArcAddedByArtifact = (Array.isArray(original.addedArcs) ? original.addedArcs : []).some((candidate: any) => candidate?.id === chapter.primaryArcId);
          if (wasArcAddedByArtifact && !selectedAddedArcIds.has(chapter.primaryArcId)) {
            throw new Error(`MISSING_DEPENDENCY: Chapter '${chapter.id}' references unselected primary arc '${chapter.primaryArcId}'.`);
          }
        }
        for (const plotNodeId of Array.isArray(chapter?.plotNodeIds) ? chapter.plotNodeIds : []) {
          const wasNodeAddedByArtifact = (Array.isArray(original.addedPlotNodes) ? original.addedPlotNodes : []).some((candidate: any) => candidate?.id === plotNodeId);
          if (wasNodeAddedByArtifact && !selectedAddedIds.has(plotNodeId)) {
            throw new Error(`MISSING_DEPENDENCY: Chapter '${chapter.id}' references unselected plot node '${plotNodeId}'.`);
          }
        }
      }
    } else if (artifact.kind === "DESIGN_PROPOSAL") {
      const original = ((artifact.payload as any).changeSet ?? artifact.payload) as Record<string, any>;
      const next = ((appliedPayload as any).changeSet ?? appliedPayload) as Record<string, any>;
      const selectedAddedEntityIds = new Set<string>((Array.isArray(next.added) ? next.added : [])
        .filter((item: any) => item?.type === "ENTITY" || item?.entityId || item?.name)
        .map((item: any) => item?.id).filter(Boolean));

      for (const item of Array.isArray(next.added) ? next.added : []) {
        if (item?.type === "RELATION" || item?.relationType) {
          const subjectId = item.subjectEntityId ?? item.sourceId;
          const targetId = item.targetEntityId ?? item.targetId;
          const wasSubAdded = (Array.isArray(original.added) ? original.added : []).some((cand: any) => cand?.id === subjectId);
          const wasTarAdded = (Array.isArray(original.added) ? original.added : []).some((cand: any) => cand?.id === targetId);
          if (wasSubAdded && !selectedAddedEntityIds.has(subjectId)) {
            throw new Error(`MISSING_DEPENDENCY: Relation '${item.id}' references unselected subject entity '${subjectId}'.`);
          }
          if (wasTarAdded && !selectedAddedEntityIds.has(targetId)) {
            throw new Error(`MISSING_DEPENDENCY: Relation '${item.id}' references unselected target entity '${targetId}'.`);
          }
        }
      }
    }

    const expected = this.#expectedResult(baseSnapshot, artifact, appliedPayload);
    if (!expected.contentHash && !expected.textHash) {
      throw new Error("CANNOT_COMPUTE_EXPECTED_RESULT: expected apply result could not be determined.");
    }

    const targetObjectType = baseSnapshot.focusedObjectType || (artifact.kind === "WORKING_DRAFT_CANDIDATE" ? "MANUSCRIPT" : artifact.kind === "PLAN_PROPOSAL" ? "PLAN" : "DESIGN");
    const targetObjectId = baseSnapshot.focusedObjectId || (artifact.kind === "WORKING_DRAFT_CANDIDATE" && artifact.payload.chapterId ? String(artifact.payload.chapterId) : `${baseSnapshot.projectId}:${baseSnapshot.branchId}`);
    if (!targetObjectType || !targetObjectId) {
      throw new Error("MISSING_TARGET_OBJECT: artifact apply requires a specific target object type and id.");
    }

    const baseWorkingVersion = artifact.baseWorkingVersion ?? baseSnapshot.workingVersion;
    const preparation: ArtifactApplyPreparation = {
      applyId: randomUUID(),
      artifactId,
      targetSurface,
      targetObjectType,
      targetObjectId,
      expectedWorkingVersion: baseWorkingVersion,
      ...(baseSnapshot?.contentHash ? { expectedContentHash: baseSnapshot.contentHash } : {}),
      baseSnapshotId: baseSnapshot.snapshotId,
      scope: { projectId: baseSnapshot.projectId, branchId: baseSnapshot.branchId },
      ...(selectedChanges ? { selectionHash: this.#selectionHash(selectedChanges) } : {}),
      appliedPayload,
      dependencies,
      ...(expected.contentHash ? { expectedResultContentHash: expected.contentHash } : {}),
      ...(expected.textHash ? { expectedResultTextHash: expected.textHash } : {}),
      expectedResultWorkingVersion: baseWorkingVersion + 1
    };
    if (Object.keys(preparation.appliedPayload).length === 0) {
      throw new Error("EMPTY_PROPOSAL: artifact payload is empty and cannot be applied.");
    }
    const now = Date.now();
    {
      this.#db.exec("BEGIN IMMEDIATE");
      try {
        this.#db.prepare(`
          INSERT INTO artifact_apply_attempts
            (apply_id, receipt_id, artifact_id, state, preparation_json,
             target_surface, target_object_type, target_object_id, selection_hash,
             expected_result_content_hash, expected_result_working_version,
             created_at, updated_at)
          VALUES (?, ?, ?, 'PREPARED', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          preparation.applyId,
          null,
          artifactId,
          JSON.stringify(preparation),
          preparation.targetSurface,
          preparation.targetObjectType,
          preparation.targetObjectId,
          preparation.selectionHash ?? null,
          preparation.expectedResultContentHash ?? null,
          preparation.expectedResultWorkingVersion ?? null,
          now,
          now
        );
        this.#db.prepare("UPDATE narrative_artifacts SET state = 'PREPARED', updated_at = ? WHERE artifact_id = ?")
          .run(now, artifact.artifactId);
        this.#db.exec("COMMIT");
      } catch (err) {
        try { this.#db.exec("ROLLBACK"); } catch { /* ignore */ }
        throw err;
      }
    }
    this.#setProtocolState(artifact, "PREPARED");
    return preparation;
  }

  saveApplyResult(applyId: string, resultDTO: Record<string, unknown>, expectedWorkingVersion?: number): ArtifactApplyResultReceipt {
    const attempt = this.#db?.prepare("SELECT * FROM artifact_apply_attempts WHERE apply_id = ?").get(applyId) as ApplyRow | undefined;
    if (!attempt) throw new Error(`APPLY_ATTEMPT_NOT_FOUND: '${applyId}' is not durable.`);
    const artifact = this.getArtifact(attempt.artifact_id);
    if (!artifact) throw new Error(`Artifact '${attempt.artifact_id}' not found.`);
    const storedPreparation = JSON.parse(attempt.preparation_json) as ArtifactApplyPreparation;

    if (attempt.state !== "PREPARED" && attempt.state !== "APPLYING" && attempt.state !== "APPLIED") {
      throw new Error(`APPLY_ATTEMPT_INVALID_STATE: '${attempt.state}'.`);
    }

    if (expectedWorkingVersion !== undefined && expectedWorkingVersion !== storedPreparation.expectedWorkingVersion) {
      throw new Error("APPLY_VERSION_MISMATCH: expected working version does not match preparation.");
    }

    const nextWorkingVersion = (storedPreparation.expectedResultWorkingVersion ?? storedPreparation.expectedWorkingVersion + 1);
    let resultContentHash = "";
    const nextStructuredState: Record<string, unknown> = structuredClone(resultDTO);

    if (storedPreparation.targetSurface === "DESIGN") {
      resultContentHash = computeWorkingContentHash(nextStructuredState);
      if (storedPreparation.expectedResultContentHash && resultContentHash !== storedPreparation.expectedResultContentHash) {
        throw new Error("APPLY_EXPECTED_RESULT_MISMATCH: persisted result does not match expected result hash.");
      }
    } else if (storedPreparation.targetSurface === "PLAN") {
      resultContentHash = computeWorkingContentHash(nextStructuredState);
      if (storedPreparation.expectedResultContentHash && resultContentHash !== storedPreparation.expectedResultContentHash) {
        throw new Error("APPLY_EXPECTED_RESULT_MISMATCH: persisted result does not match expected result hash.");
      }
    } else if (storedPreparation.targetSurface === "MANUSCRIPT") {
      const text = typeof nextStructuredState.content === "string"
        ? nextStructuredState.content
        : nextStructuredState.chapterDraft && typeof nextStructuredState.chapterDraft === "object" && typeof (nextStructuredState.chapterDraft as any).content === "string"
          ? String((nextStructuredState.chapterDraft as any).content)
        : nextStructuredState.manuscript && typeof nextStructuredState.manuscript === "object" && typeof (nextStructuredState.manuscript as any).content === "string"
          ? String((nextStructuredState.manuscript as any).content)
          : "";
      resultContentHash = computeWorkingTextHash(text);
      if (storedPreparation.expectedResultTextHash && resultContentHash !== storedPreparation.expectedResultTextHash) {
        throw new Error("APPLY_EXPECTED_RESULT_MISMATCH: persisted manuscript text does not match expected text hash.");
      }
    }

    if (attempt.result_snapshot_id && attempt.receipt_id && attempt.result_working_version !== null && attempt.result_working_version !== undefined) {
      const saved = this.#workingContext.getSnapshot(attempt.result_snapshot_id, storedPreparation.scope.projectId);
      if (!saved || computeWorkingContentHash(saved.structuredState) !== computeWorkingContentHash(nextStructuredState)) {
        throw new Error("APPLY_RESULT_ALREADY_SAVED: a different result is already durable for this attempt.");
      }
      return {
        applyId, receiptId: attempt.receipt_id, resultSnapshotId: attempt.result_snapshot_id,
        resultWorkingVersion: attempt.result_working_version,
        resultContentHash: attempt.result_content_hash || saved.contentHash,
        workingCopyId: attempt.result_working_copy_id || undefined
      };
    }
    if (attempt.state === "APPLIED") {
      throw new Error("APPLY_RESULT_MISSING: applied attempt has no durable result receipt.");
    }

    const receiptId = `receipt-${randomUUID()}`;
    const workingCopyId = `wc-${randomUUID()}`;
    const now = Date.now();

    let insertedSnapshotId: string | null = null;
    this.#db!.exec("BEGIN IMMEDIATE");
    try {
      const priorResult = this.#db!.prepare("SELECT receipt_id, result_snapshot_id, result_working_version, result_content_hash FROM artifact_apply_attempts WHERE apply_id = ?")
        .get(applyId) as Pick<ApplyRow, "receipt_id" | "result_snapshot_id" | "result_working_version" | "result_content_hash">;
      if (priorResult.result_snapshot_id) {
        throw new Error("APPLY_RESULT_ALREADY_SAVED: recover the persisted receipt instead of saving or applying the result twice.");
      }
      // The working copy being advanced is the one its BASE SNAPSHOT belongs to,
      // identified by that snapshot's own scope (focusedObjectType/focusedObjectId).
      // `preparation.targetObjectType/targetObjectId` are only the *logical* target
      // name recorded in the working-copy ledger; for working-copy-level proposals
      // (PLAN/DESIGN with no focused object) prepare() synthesises
      // `${projectId}:${branchId}`, which is NOT a real working-context scope. Looking
      // the current snapshot up by that synthesised id always missed, so every apply
      // on a focus-less PLAN/DESIGN surface failed with STALE_ARTIFACT. This mirrors
      // the lookup #isStale() already performs.
      const baseSnapshot = this.#workingContext.getSnapshot(storedPreparation.baseSnapshotId, storedPreparation.scope.projectId);
      if (!baseSnapshot) {
        throw new Error("MISSING_APPLY_BASE: the prepared base working context snapshot is no longer available.");
      }
      const current = this.#workingContext.getCurrentSnapshot(
        storedPreparation.scope.projectId, storedPreparation.scope.branchId,
        storedPreparation.targetSurface, baseSnapshot.focusedObjectType, baseSnapshot.focusedObjectId
      );
      if (!current || current.snapshotId !== storedPreparation.baseSnapshotId || current.workingVersion !== storedPreparation.expectedWorkingVersion) {
        throw new Error("STALE_ARTIFACT: the target working copy changed before result persistence.");
      }
      const resultSnapshot = this.#workingContext.putSnapshot({
        projectId: storedPreparation.scope.projectId,
        branchId: storedPreparation.scope.branchId,
        surface: storedPreparation.targetSurface,
        ...(baseSnapshot.focusedObjectType ? { focusedObjectType: baseSnapshot.focusedObjectType } : {}),
        ...(baseSnapshot.focusedObjectId ? { focusedObjectId: baseSnapshot.focusedObjectId } : {}),
        baseRevisions: current.baseRevisions,
        structuredState: nextStructuredState,
        workingVersion: nextWorkingVersion,
        summary: `Applied artifact ${artifact.artifactId}`
      });
      if (resultSnapshot.snapshotId === current.snapshotId || resultSnapshot.workingVersion !== nextWorkingVersion) {
        throw new Error("EMPTY_APPLY_RESULT: selected operations did not produce a new target version.");
      }
      insertedSnapshotId = resultSnapshot.snapshotId;
      this.#db!.prepare(`
        INSERT INTO artifact_working_copies (
          working_copy_id, project_id, branch_id, surface, target_object_type,
          target_object_id, working_version, content_hash, state_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, branch_id, surface, target_object_type, target_object_id, working_version)
        DO UPDATE SET
          working_copy_id = excluded.working_copy_id,
          content_hash = excluded.content_hash,
          state_json = excluded.state_json,
          updated_at = excluded.updated_at
      `).run(
        workingCopyId,
        storedPreparation.scope.projectId,
        storedPreparation.scope.branchId,
        storedPreparation.targetSurface,
        storedPreparation.targetObjectType,
        storedPreparation.targetObjectId,
        nextWorkingVersion,
        resultSnapshot.contentHash,
        JSON.stringify(nextStructuredState),
        now,
        now
      );

      this.#db!.prepare(`
        UPDATE artifact_apply_attempts
        SET state = 'APPLYING',
            receipt_id = ?,
            result_snapshot_id = ?,
            result_working_version = ?,
            result_content_hash = ?,
            result_working_copy_id = ?,
            updated_at = ?
        WHERE apply_id = ?
      `).run(
        receiptId,
        resultSnapshot.snapshotId,
        nextWorkingVersion,
        resultSnapshot.contentHash,
        workingCopyId,
        now,
        applyId
      );

      this.#db!.exec("COMMIT");
      return {
        applyId, receiptId, resultSnapshotId: resultSnapshot.snapshotId,
        resultWorkingVersion: nextWorkingVersion, resultContentHash: resultSnapshot.contentHash, workingCopyId
      };
    } catch (err) {
      try { this.#db!.exec("ROLLBACK"); } catch { /* ignore */ }
      if (insertedSnapshotId) this.#workingContext.forgetRolledBackSnapshot(insertedSnapshotId);
      throw err;
    }

  }

  ackArtifactApply(applyId: string, receiptId: string, resultSnapshotId?: string, resultWorkingVersion?: number, resultContentHash?: string): NarrativeArtifact {
    const attempt = this.#db?.prepare("SELECT * FROM artifact_apply_attempts WHERE apply_id = ?").get(applyId) as ApplyRow | undefined;
    if (!attempt) throw new Error(`APPLY_ATTEMPT_NOT_FOUND: '${applyId}' is not durable.`);
    if (!attempt.result_snapshot_id) throw new Error("APPLY_RESULT_MISSING: result must be saved before ACK.");
    if (attempt.receipt_id !== receiptId) throw new Error("APPLY_RECEIPT_MISMATCH: receipt does not belong to the persisted attempt.");
    const artifact = this.getArtifact(attempt.artifact_id);
    if (!artifact) throw new Error(`Artifact '${attempt.artifact_id}' not found.`);

    if (attempt.state === "APPLIED") {
      if (resultSnapshotId && attempt.result_snapshot_id && attempt.result_snapshot_id !== resultSnapshotId) {
        throw new Error("APPLY_IDEMPOTENCY_MISMATCH: result differs from prior ACK.");
      }
      if ((resultWorkingVersion !== undefined && attempt.result_working_version !== resultWorkingVersion) ||
        (resultContentHash && attempt.result_content_hash !== resultContentHash)) {
        throw new Error("APPLY_IDEMPOTENCY_MISMATCH: prior result version or content differs.");
      }
      return artifact;
    }

    if (attempt.state !== "APPLYING") throw new Error("APPLY_RESULT_MISSING: result must be saved with a matching durable receipt before ACK.");

    const finalSnapshotId = attempt.result_snapshot_id;
    const finalVersion = attempt.result_working_version;
    const finalHash = attempt.result_content_hash;
    if (!finalSnapshotId || finalVersion === null || finalVersion === undefined || !finalHash) {
      throw new Error("APPLY_RESULT_MISSING: apply result has not been saved before ACK.");
    }
    if ((resultSnapshotId && resultSnapshotId !== finalSnapshotId) ||
      (resultWorkingVersion !== undefined && resultWorkingVersion !== finalVersion) ||
      (resultContentHash && resultContentHash !== finalHash)) {
      throw new Error("APPLY_RECEIPT_MISMATCH: client result differs from the persisted apply result.");
    }
    const preparation = JSON.parse(attempt.preparation_json) as ArtifactApplyPreparation;
    // The result must live in the same working-copy scope as its base snapshot
    // (see saveApplyResult). `preparation.targetObjectType/targetObjectId` may be a
    // synthesised ledger-only name, so compare against the base snapshot's scope.
    const baseSnapshot = this.#workingContext.getSnapshot(preparation.baseSnapshotId, preparation.scope.projectId);
    if (!baseSnapshot) {
      throw new Error("MISSING_APPLY_BASE: the prepared base working context snapshot is no longer available.");
    }
    const savedSnapshot = this.#workingContext.getSnapshot(finalSnapshotId, preparation.scope.projectId);
    if (!savedSnapshot || savedSnapshot.branchId !== preparation.scope.branchId ||
      savedSnapshot.surface !== preparation.targetSurface ||
      savedSnapshot.focusedObjectType !== baseSnapshot.focusedObjectType ||
      savedSnapshot.focusedObjectId !== baseSnapshot.focusedObjectId ||
      savedSnapshot.workingVersion !== finalVersion || savedSnapshot.contentHash !== finalHash ||
      (preparation.expectedResultContentHash && savedSnapshot.contentHash !== preparation.expectedResultContentHash)) {
      throw new Error("APPLY_RECEIPT_MISMATCH: persisted result does not match the prepared target and content.");
    }

    const now = Date.now();
    this.#db!.exec("BEGIN IMMEDIATE");
    try {
      this.#db!.prepare("UPDATE artifact_apply_attempts SET state = 'APPLIED', result_snapshot_id = ?, result_working_version = ?, result_content_hash = ?, updated_at = ? WHERE apply_id = ?")
        .run(finalSnapshotId, finalVersion, finalHash, now, applyId);
      this.#db!.prepare("UPDATE narrative_artifacts SET state = 'APPLIED', updated_at = ? WHERE artifact_id = ?")
        .run(now, artifact.artifactId);
      this.#db!.exec("COMMIT");
    } catch (error) {
      try { this.#db!.exec("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
    return this.#cache({ ...artifact, state: "APPLIED", updatedAt: now });
  }

  failArtifactApply(applyId: string, message: string): NarrativeArtifact {
    const attempt = this.#db?.prepare("SELECT * FROM artifact_apply_attempts WHERE apply_id = ?").get(applyId) as ApplyRow | undefined;
    if (!attempt) throw new Error(`Apply attempt '${applyId}' not found.`);
    if (attempt.state === "APPLIED") throw new Error("APPLY_ATTEMPT_FINAL: an applied attempt cannot be failed.");
    if (attempt.result_snapshot_id) {
      throw new Error("APPLY_RESULT_DURABLE: recover ACK for the saved result instead of failing this attempt.");
    }
    this.#db?.prepare("UPDATE artifact_apply_attempts SET state = 'FAILED', message = ?, updated_at = ? WHERE apply_id = ? AND state IN ('PREPARED', 'APPLYING')")
      .run(message, Date.now(), applyId);
    const artifact = this.getArtifact(attempt.artifact_id);
    if (!artifact) throw new Error(`Artifact '${attempt.artifact_id}' not found.`);
    return this.#setProtocolState(artifact, "FAILED");
  }

  #selectionHash(selectedChanges: Record<string, boolean>): string {
    return JSON.stringify(Object.keys(selectedChanges).sort().map((key) => [key, selectedChanges[key]]));
  }

}
