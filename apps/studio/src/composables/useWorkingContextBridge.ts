import { computed, nextTick, toRaw } from "vue";
import { useWorkingContextStore } from "@/stores/working-context";
import { narrativeOsClient } from "@/services/narrative-os-client";
import type {
  StudioSurface,
  WorkingContextCaptureInput,
  WorkingContextBaseRevisions,
  WorkingContextSnapshot
} from "@narrative-os/studio/http";

interface BridgeScope {
  projectId: string;
  branchId: string;
  baseRevisions: WorkingContextBaseRevisions;
  summary?: string;
}

interface BridgeState {
  timers: Map<string, ReturnType<typeof setTimeout>>;
  scopes: Map<string, BridgeScope>;
  generations: Map<string, number>;
  captures: Map<string, () => Record<string, unknown>>;
}

const bridgeStates = new WeakMap<object, BridgeState>();

export function clonePlain<T>(value: T): T {
  const raw = toRaw(value as any) as any;
  if (raw === null || typeof raw !== "object") return raw as T;
  if (Array.isArray(raw)) return raw.map((item) => clonePlain(item)) as T;

  // Vue's ref setter makes nested JSON objects reactive.  A shallow toRaw()
  // therefore still leaves editorDocument and other nested fields as Proxy
  // instances, which browsers reject at the structured-clone boundary.
  const prototype = Object.getPrototypeOf(raw);
  if (prototype === Object.prototype || prototype === null) {
    const plain: Record<string, unknown> = {};
    for (const key of Object.keys(raw)) plain[key] = clonePlain(raw[key]);
    return plain as T;
  }
  return structuredClone(raw) as T;
}

function scopeKey(store: ReturnType<typeof useWorkingContextStore>, scope: BridgeScope): string {
  return `${scope.projectId}:${scope.branchId}:${store.activeSurface}:${store.focusedObjectType ?? ""}:${store.focusedObjectId ?? ""}`;
}

function getBridgeState(store: ReturnType<typeof useWorkingContextStore>): BridgeState {
  const existing = bridgeStates.get(store as object);
  if (existing) return existing;
  const state: BridgeState = { timers: new Map(), scopes: new Map(), generations: new Map(), captures: new Map() };
  bridgeStates.set(store as object, state);
  return state;
}

export function useWorkingContextBridge() {
  const store = useWorkingContextStore();
  const bridgeState = getBridgeState(store);

  const activeSurface = computed(() => store.activeSurface);
  const workingVersion = computed(() => store.workingVersion);
  const currentSnapshot = computed(() => store.currentSnapshot);
  const openArtifacts = computed(() => store.openArtifacts);

  function setSurface(surface: StudioSurface) {
    for (const timer of bridgeState.timers.values()) clearTimeout(timer);
    bridgeState.timers.clear();
    bridgeState.scopes.clear();
    bridgeState.generations.clear();
    store.setSurface(surface);
  }

  function setFocusedObject(type: string | null, id: string | null) {
    for (const timer of bridgeState.timers.values()) clearTimeout(timer);
    bridgeState.timers.clear();
    store.setFocusedObject(type, id);
  }

  function updateWorkingCopy(patch: Record<string, unknown>) {
    store.updateWorkingCopy(clonePlain(patch));
  }

  function registerCapture(capture: () => Record<string, unknown>): () => void {
    const key = `${store.projectId ?? ""}:${store.branchId ?? ""}:${store.activeSurface}:${store.focusedObjectType ?? ""}:${store.focusedObjectId ?? ""}`;
    const surfaceKey = `${store.projectId ?? ""}:${store.branchId ?? ""}:${store.activeSurface}::`;
    bridgeState.captures.set(key, capture);
    bridgeState.captures.set(surfaceKey, capture);
    return () => {
      if (bridgeState.captures.get(key) === capture) bridgeState.captures.delete(key);
      if (bridgeState.captures.get(surfaceKey) === capture) bridgeState.captures.delete(surfaceKey);
    };
  }

  function buildCaptureInput(scope: BridgeScope): WorkingContextCaptureInput {
    const key = scopeKey(store, scope);
    const surfaceKey = `${scope.projectId}:${scope.branchId}:${store.activeSurface}::`;
    const capture = bridgeState.captures.get(key) ?? bridgeState.captures.get(surfaceKey);
    if (!capture) throw new Error("WORKING_CONTEXT_CAPTURE_MISSING: the active editor is not mounted for this target.");
    const captured = capture();
    if (captured) store.updateWorkingCopy(clonePlain(captured));
    return {
      projectId: scope.projectId,
      branchId: scope.branchId,
      surface: store.activeSurface,
      ...(store.focusedObjectType ? { focusedObjectType: store.focusedObjectType } : {}),
      ...(store.focusedObjectId ? { focusedObjectId: store.focusedObjectId } : {}),
      baseRevisions: clonePlain(scope.baseRevisions),
      structuredState: clonePlain(store.localWorkingCopy),
      ...(scope.summary ? { summary: scope.summary } : {})
    };
  }

  function defaultScope(scope?: BridgeScope): BridgeScope | null {
    if (scope) return scope;
    const key = `${store.projectId ?? ""}:${store.branchId ?? ""}:${store.activeSurface}:${store.focusedObjectType ?? ""}:${store.focusedObjectId ?? ""}`;
    const remembered = bridgeState.scopes.get(key);
    if (remembered) return remembered;
    if (!store.projectId || !store.branchId) return null;
    return {
      projectId: store.projectId,
      branchId: store.branchId,
      baseRevisions: store.currentSnapshot?.baseRevisions ?? { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
      summary: `Snapshot v${store.workingVersion}`
    };
  }

  async function publishNow(scope?: BridgeScope): Promise<WorkingContextSnapshot> {
    await nextTick();
    const resolvedScope = defaultScope(scope);
    if (!resolvedScope) throw new Error("CANNOT_PUBLISH_WORKING_CONTEXT: Missing projectId or branchId");
    const key = scopeKey(store, resolvedScope);
    const generation = (bridgeState.generations.get(key) ?? 0) + 1;
    bridgeState.generations.set(key, generation);
    // Capture once, then keep the editor version that produced this request.
    // A later keystroke or scope switch must not be overwritten by an older
    // server response.
    const capture = buildCaptureInput(resolvedScope);
    const frozenWorkingVersion = store.workingVersion;
    const snapshot = await narrativeOsClient.putWorkingContextSnapshot(capture);
    const stillCurrent = bridgeState.generations.get(key) === generation &&
      store.projectId === resolvedScope.projectId && store.branchId === resolvedScope.branchId && scopeKey(store, resolvedScope) === key;
    if (stillCurrent) {
      store.setSnapshot(snapshot, { scopeKey: key, expectedWorkingVersion: frozenWorkingVersion });
    }
    return snapshot;
  }

  function schedulePublish(scope: BridgeScope, debounceMs = 300): void {
    const key = scopeKey(store, scope);
    bridgeState.scopes.set(key, scope);
    const prior = bridgeState.timers.get(key);
    if (prior) clearTimeout(prior);
    const timer = setTimeout(() => {
      bridgeState.timers.delete(key);
      if (scopeKey(store, scope) !== key || store.projectId !== scope.projectId || store.branchId !== scope.branchId) return;
      void publishNow(scope).catch((err) => console.warn("Scheduled WorkingContext publish failed:", err));
    }, debounceMs);
    bridgeState.timers.set(key, timer);
  }

  async function flushPublish(scope?: BridgeScope): Promise<WorkingContextSnapshot> {
    await nextTick();
    const resolvedScope = defaultScope(scope);
    if (!resolvedScope) throw new Error("CANNOT_PUBLISH_WORKING_CONTEXT: Missing projectId or branchId");
    const key = scopeKey(store, resolvedScope);
    const timer = bridgeState.timers.get(key);
    if (timer) { clearTimeout(timer); bridgeState.timers.delete(key); }
    const surfaceKey = `${resolvedScope.projectId}:${resolvedScope.branchId}:${store.activeSurface}::`;
    const captureFn = bridgeState.captures.get(key) ?? bridgeState.captures.get(surfaceKey);
    if (!captureFn) throw new Error("WORKING_CONTEXT_CAPTURE_MISSING: the active editor is not mounted for this target.");
    const captured = captureFn();
    if (captured) {
      store.updateWorkingCopy(clonePlain(captured));
    }
    const snapshot = store.currentSnapshot;
    const snapshotKey = snapshot && `${snapshot.projectId}:${snapshot.branchId}:${snapshot.surface}:${snapshot.focusedObjectType ?? ""}:${snapshot.focusedObjectId ?? ""}`;
    // STALE_BASE_REVISIONS 修复：调用方显式传入 baseRevisions（如 Pi 任务发送前
    // 通过 REVISION_VECTOR_GET 取得的当前权威向量）时，缓存快照的 baseRevisions
    // 若与之一致才可复用；不一致必须重新发布，绝不能把挂载早期（权威数据未加载）
    // 发布的过期修订向量当作任务绑定基线 —— 权威门禁会以 STALE_OPERATION 拒绝。
    const staleBaseRevisions = Boolean(
      snapshot &&
      resolvedScope.baseRevisions &&
      JSON.stringify(snapshot.baseRevisions) !== JSON.stringify(resolvedScope.baseRevisions)
    );
    if (
      snapshot &&
      !store.hasUnsavedEdits &&
      !staleBaseRevisions &&
      snapshotKey === key &&
      JSON.stringify(snapshot.structuredState) === JSON.stringify(store.localWorkingCopy)
    ) {
      return snapshot;
    }
    return publishNow(resolvedScope);
  }

  return { activeSurface, workingVersion, currentSnapshot, openArtifacts, setSurface, setFocusedObject, updateWorkingCopy, registerCapture, buildCaptureInput, publishNow, schedulePublish, flushPublish, applyArtifact: store.applyArtifact };
}
