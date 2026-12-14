import { defineStore } from "pinia";
import type {
  StudioSurface,
  WorkingContextSnapshot,
  NarrativeArtifact,
  ArtifactWorkbenchState,
  ArtifactApplyResult
} from "@narrative-os/studio/http";
import { ArtifactApplyService, type ArtifactApplyContext } from "@/services/artifact-apply-service";
import { computeWorkingContentHash, workingContextScopeKey } from "@narrative-os/studio/http";

export interface WorkingContextState {
  projectId: string | null;
  branchId: string | null;
  activeSurface: StudioSurface;
  focusedObjectType: string | null;
  focusedObjectId: string | null;
  localWorkingCopy: Record<string, unknown>;
  workingVersion: number;
  currentSnapshot: WorkingContextSnapshot | null;
  artifacts: NarrativeArtifact[];
  reducers: Record<string, (payload: Record<string, unknown>) => Record<string, unknown> | false>;
  reducerTargetResolvers: Record<string, () => string>;
}

export interface WorkingContextSnapshotGuard {
  readonly scopeKey?: string;
  readonly expectedWorkingVersion?: number;
}

function reducerKey(input: { surface: StudioSurface; projectId?: string | null; branchId?: string | null; focusedObjectType?: string | null; focusedObjectId?: string | null }): string {
  return workingContextScopeKey({
    projectId: input.projectId ?? "",
    branchId: input.branchId ?? "",
    surface: input.surface,
    focusedObjectType: input.focusedObjectType ?? undefined,
    focusedObjectId: input.focusedObjectId ?? undefined
  });
}

export const useWorkingContextStore = defineStore("workingContext", {
  state: (): WorkingContextState => ({
    projectId: null,
    branchId: null,
    activeSurface: "MANUSCRIPT",
    focusedObjectType: null,
    focusedObjectId: null,
    localWorkingCopy: {},
    workingVersion: 0,
    currentSnapshot: null,
    artifacts: [],
    reducers: {},
    reducerTargetResolvers: {}
  }),

  getters: {
    openArtifacts: (state) => state.artifacts.filter((a) => a.state === "OPEN"),
    hasUnsavedEdits: (state) => {
      if (Object.keys(state.localWorkingCopy).length === 0) return false;
      if (!state.currentSnapshot) return true;
      return computeWorkingContentHash(state.localWorkingCopy) !== state.currentSnapshot.contentHash;
    },
    scopeKey: (state) => workingContextScopeKey({
      projectId: state.projectId ?? "",
      branchId: state.branchId ?? "",
      surface: state.activeSurface,
      focusedObjectType: state.focusedObjectType ?? undefined,
      focusedObjectId: state.focusedObjectId ?? undefined
    })
  },

  actions: {
    resetContextState() {
      this.localWorkingCopy = {};
      this.workingVersion = 0;
      this.currentSnapshot = null;
      this.artifacts = [];
    },

    setSurface(surface: StudioSurface) {
      if (this.activeSurface === surface) return;
      this.activeSurface = surface;
      this.localWorkingCopy = {};
      this.workingVersion = 0;
      this.currentSnapshot = null;
    },

    setScope(projectId: string, branchId: string) {
      if (this.projectId === projectId && this.branchId === branchId) return;
      this.projectId = projectId;
      this.branchId = branchId;
      this.focusedObjectType = null;
      this.focusedObjectId = null;
      this.resetContextState();
    },

    registerReducer(surface: StudioSurface, reducer: (payload: Record<string, unknown>) => Record<string, unknown> | false, targetKey?: string | (() => string)) {
      const dynamicTarget = typeof targetKey === 'function' ? targetKey : undefined;
      const staticTarget = typeof targetKey === 'string' ? targetKey : undefined;
      const key: string = dynamicTarget ? `dynamic:${surface}:${Date.now()}:${Math.random().toString(36).slice(2)}` : staticTarget ?? reducerKey({
        surface,
        projectId: this.projectId,
        branchId: this.branchId,
        focusedObjectType: this.focusedObjectType,
        focusedObjectId: this.focusedObjectId
      });
      this.reducers[key] = reducer;
      if (dynamicTarget) this.reducerTargetResolvers[key] = dynamicTarget;
      return () => {
        if (this.reducers[key] === reducer) {
          delete this.reducers[key];
          delete this.reducerTargetResolvers[key];
        }
      };
    },

    setFocusedObject(type: string | null, id: string | null) {
      if (this.focusedObjectType === type && this.focusedObjectId === id) return;
      this.focusedObjectType = type;
      this.focusedObjectId = id;
      this.localWorkingCopy = {};
      this.workingVersion = 0;
      this.currentSnapshot = null;
    },

    updateWorkingCopy(patch: Record<string, unknown>) {
      const nextWorkingCopy = {
        ...this.localWorkingCopy,
        ...patch
      };
      if (computeWorkingContentHash(nextWorkingCopy) === computeWorkingContentHash(this.localWorkingCopy)) return;
      this.localWorkingCopy = nextWorkingCopy;
      this.workingVersion += 1;
    },

    clearWorkingCopy() {
      this.localWorkingCopy = {};
    },

    setSnapshot(snapshot: WorkingContextSnapshot, guard?: WorkingContextSnapshotGuard): boolean {
      const snapshotKey = workingContextScopeKey(snapshot);
      const currentKey = reducerKey({
        surface: this.activeSurface,
        projectId: this.projectId,
        branchId: this.branchId,
        focusedObjectType: this.focusedObjectType,
        focusedObjectId: this.focusedObjectId
      });
      if (guard?.scopeKey && guard.scopeKey !== snapshotKey) return false;
      if (currentKey !== snapshotKey) return false;
      if (guard?.expectedWorkingVersion !== undefined && this.workingVersion !== guard.expectedWorkingVersion) return false;
      this.projectId = snapshot.projectId;
      this.branchId = snapshot.branchId;
      this.activeSurface = snapshot.surface;
      this.focusedObjectType = snapshot.focusedObjectType ?? null;
      this.focusedObjectId = snapshot.focusedObjectId ?? null;
      this.currentSnapshot = snapshot;
      this.workingVersion = snapshot.workingVersion;
      this.localWorkingCopy = structuredClone(snapshot.structuredState);
      return true;
    },

    restoreSnapshot(snapshot: WorkingContextSnapshot): boolean {
      // Only the active page may hydrate its own persisted, non-authoritative
      // draft. Do not let a late page load switch project/branch/surface.
      if (this.projectId !== snapshot.projectId || this.branchId !== snapshot.branchId ||
          this.activeSurface !== snapshot.surface) return false;
      if (this.currentSnapshot || this.workingVersion > 0 ||
          Object.keys(this.localWorkingCopy).length > 0) return false;
      this.setFocusedObject(snapshot.focusedObjectType ?? null, snapshot.focusedObjectId ?? null);
      return this.setSnapshot(snapshot);
    },

    addArtifact(artifact: NarrativeArtifact) {
      const idx = this.artifacts.findIndex((a) => a.artifactId === artifact.artifactId);
      if (idx >= 0) {
        this.artifacts[idx] = artifact;
      } else {
        this.artifacts.unshift(artifact);
      }
    },

    setArtifacts(artifacts: readonly NarrativeArtifact[]) {
      this.artifacts = [...artifacts];
    },

    applyPreparedArtifact(preparation: { targetSurface: StudioSurface; targetObjectType?: string; targetObjectId?: string; expectedWorkingVersion?: number; appliedPayload: Record<string, unknown> }): boolean {
      if (preparation.expectedWorkingVersion !== undefined && this.workingVersion !== preparation.expectedWorkingVersion) return false;
      const targetIsWorkingCopy = !preparation.targetObjectType || preparation.targetObjectType === "WORKING_COPY";
      const key = reducerKey({
        surface: preparation.targetSurface,
        projectId: this.projectId,
        branchId: this.branchId,
        focusedObjectType: targetIsWorkingCopy ? this.focusedObjectType : preparation.targetObjectType,
        focusedObjectId: targetIsWorkingCopy ? this.focusedObjectId : preparation.targetObjectId
      });
      // Working-copy-level proposals (PLAN_PROPOSAL / DESIGN_PROPOSAL) carry a
      // Runtime-side fallback target (surface name + "project:branch") that does
      // not necessarily equal the scope key the surface reducer registered under
      // (the resolver returns the current working-copy scope key). When the
      // precise key has no reducer, fall back to the reducer registered for the
      // active surface's working-copy scope. Without this, apply is rejected as
      // APPLY_REDUCER_REQUIRED whenever the snapshot focus id is absent.
      const reducer = this.reducers[key]
        ?? Object.entries(this.reducers).find(([registeredKey]) => this.reducerTargetResolvers[registeredKey]?.() === key)?.[1]
        ?? Object.entries(this.reducers).find(([registeredKey]) => this.reducerTargetResolvers[registeredKey]?.() === this.scopeKey)?.[1];
      if (!reducer) return false;
      const nextState = reducer(preparation.appliedPayload);
      if (nextState === false) return false;
      // Reducers own domain state. This copy is only the next non-authoritative
      // Working Context that will be published with the apply receipt.
      this.localWorkingCopy = { ...this.localWorkingCopy, ...nextState };
      this.workingVersion += 1;
      return true;
    },

    updateArtifactState(artifactId: string, state: ArtifactWorkbenchState) {
      const art = this.artifacts.find((a) => a.artifactId === artifactId);
      if (art) {
        (art as any).state = state;
      }
    },

    applyArtifact(artifact: NarrativeArtifact, context: ArtifactApplyContext): ArtifactApplyResult {
      const applyService = new ArtifactApplyService();
      const result = applyService.apply(artifact, {
        ...context,
        currentWorkingVersion: this.workingVersion
      });

      if (result.isStale) {
        this.updateArtifactState(artifact.artifactId, "STALE");
      }

      return result;
    }
  }
});
