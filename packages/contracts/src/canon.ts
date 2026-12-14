import type { Actor, ProjectBranch, Provenance } from "./index.js";

export const CANON_EVENT_TYPES = [
  "CharacterLocationChanged",
  "CharacterLifeStatusChanged",
  "ItemOwnershipTransferred",
  "FactionMembershipChanged"
] as const;
export type CanonEventType = (typeof CANON_EVENT_TYPES)[number] | string;

export const NARRATIVE_BOUNDARY_KINDS = [
  "START_OF_STORY",
  "PLAN_HEAD",
  "CHAPTER",
  "CHAPTER_ORDER",
  "LATEST_CANON",
  "REVISION"
] as const;
export type NarrativeBoundaryKind = (typeof NARRATIVE_BOUNDARY_KINDS)[number];

export interface NarrativeBoundary {
  kind?: NarrativeBoundaryKind | undefined;
  chapterId?: string | undefined;
  orderKey?: number | undefined;
  revisionId?: string | undefined;
}

export function normalizeNarrativeBoundary(
  boundary?: NarrativeBoundary | string | null,
  defaultKind: NarrativeBoundaryKind = "PLAN_HEAD"
): NarrativeBoundary {
  if (!boundary) {
    return { kind: defaultKind };
  }
  if (typeof boundary === "string") {
    const upper = boundary.toUpperCase();
    if (NARRATIVE_BOUNDARY_KINDS.includes(upper as NarrativeBoundaryKind)) {
      return { kind: upper as NarrativeBoundaryKind };
    }
    return { kind: "CHAPTER", chapterId: boundary };
  }
  if (boundary.kind) {
    return boundary;
  }
  if (boundary.chapterId) {
    return {
      kind: "CHAPTER",
      chapterId: boundary.chapterId,
      ...(boundary.orderKey !== undefined ? { orderKey: boundary.orderKey } : {})
    };
  }
  if (boundary.revisionId) {
    return { kind: "REVISION", revisionId: boundary.revisionId };
  }
  return { kind: defaultKind };
}

export interface CanonEvent {
  id: string;
  projectId: string;
  branchId: string;
  narrativeRevisionId: string;
  sequence: number;
  eventType: CanonEventType;
  payload: Record<string, unknown>;
  narrativeBoundary: NarrativeBoundary;
  sourceRevisionId: string;
  evidenceAnchorIds: string[];
  changeSetProposalId: string;
  authorityBasis: string;
  createdAt: number;
}

export interface NarrativeRevision {
  id: string;
  projectId: string;
  branchId: string;
  revisionNumber: number;
  parentRevisionId: string | null;
  sourceRevisionId: string;
  changeSetProposalId: string;
  canonEventIds: string[];
  activatedAt: number;
  actor: Actor;
  provenance: Provenance;
}

export interface ActiveNarrativeRevision {
  projectId: string;
  branchId: string;
  activeRevisionId: string;
  activatedAt: number;
}

export interface HardNarrativeState {
  characterLocations: Record<string, { locationEntityId: string; boundaryOrder: number; eventId: string; evidenceAnchorId?: string }>;
  characterLifeStatuses: Record<string, { status: "ALIVE" | "DEAD" | "INJURED" | "UNKNOWN"; boundaryOrder: number; eventId: string; evidenceAnchorId?: string }>;
  itemOwners: Record<string, { ownerEntityId: string; boundaryOrder: number; eventId: string; evidenceAnchorId?: string }>;
  factionMemberships: Record<string, { factionEntityIds: string[]; boundaryOrder: number; eventId: string; evidenceAnchorId?: string }>;
}

export function createInitialHardState(): HardNarrativeState {
  return {
    characterLocations: {},
    characterLifeStatuses: {},
    itemOwners: {},
    factionMemberships: {}
  };
}

export function applyCanonEventToState(prevState: HardNarrativeState, event: CanonEvent): HardNarrativeState {
  const nextState: HardNarrativeState = {
    characterLocations: { ...prevState.characterLocations },
    characterLifeStatuses: { ...prevState.characterLifeStatuses },
    itemOwners: { ...prevState.itemOwners },
    factionMemberships: { ...prevState.factionMemberships }
  };

  const payload = event.payload;
  const boundaryOrder = event.narrativeBoundary.orderKey ?? 0;
  const anchorId = event.evidenceAnchorIds[0];

  switch (event.eventType) {
    case "CharacterLocationChanged": {
      const characterId = String(payload.characterEntityId ?? payload.characterId);
      const locationId = String(payload.locationEntityId ?? payload.locationId);
      nextState.characterLocations[characterId] = {
        locationEntityId: locationId,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
    case "CharacterLifeStatusChanged": {
      const characterId = String(payload.characterEntityId ?? payload.characterId);
      const status = (payload.status as "ALIVE" | "DEAD" | "INJURED" | "UNKNOWN") ?? "UNKNOWN";
      nextState.characterLifeStatuses[characterId] = {
        status,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
    case "ItemOwnershipTransferred": {
      const itemId = String(payload.itemEntityId ?? payload.itemId);
      const ownerId = String(payload.newOwnerEntityId ?? payload.ownerEntityId ?? payload.ownerId);
      nextState.itemOwners[itemId] = {
        ownerEntityId: ownerId,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
    case "FactionMembershipChanged": {
      const characterId = String(payload.characterEntityId ?? payload.characterId);
      const factionIds = Array.isArray(payload.factionEntityIds) ? (payload.factionEntityIds as string[]) : [];
      nextState.factionMemberships[characterId] = {
        factionEntityIds: factionIds,
        boundaryOrder,
        eventId: event.id,
        ...(anchorId ? { evidenceAnchorId: anchorId } : {})
      };
      break;
    }
  }

  return nextState;
}

export interface HardStateSnapshot {
  id: string;
  projectId: string;
  branchId: string;
  narrativeRevisionId: string;
  reducerVersion: string;
  state: HardNarrativeState;
  createdAt: number;
}

export interface CanonEventSupersession {
  id: string;
  projectId: string;
  branchId: string;
  supersedingNarrativeRevisionId: string;
  supersededCanonEventId: string;
  targetChapterId: string;
  createdAt: number;
}

export interface ChapterCatalogEntry {
  projectId: string;
  branchId: string;
  chapterId: string;
  narrativeOrder: number;
  title?: string | undefined;
  createdAt: number;
}

export interface ActivateProposalInput {
  proposalId: string;
  expectedCurrentRevisionId?: string | null | undefined;
  retconDecisionId?: string | null | undefined;
  restorationDecisionId?: string | null | undefined;
  supersededCanonEventIds?: string[] | undefined;
  operationId: string;
  actor: Actor;
  origin?: Provenance | undefined;
}

export interface StateQueryInput {
  projectId: string;
  branchId: string;
  targetRevisionId?: string;
  boundary?: NarrativeBoundary;
}

export interface CanonProvenanceTrace {
  factKey: string;
  factValue: unknown;
  canonEvent: CanonEvent;
  sourceRevisionId: string;
  evidenceAnchorIds: string[];
}
