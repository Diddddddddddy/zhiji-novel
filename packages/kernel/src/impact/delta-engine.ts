import type { HardNarrativeState, SemanticDelta } from "@narrative-os/contracts";

export function computeSemanticDelta(
  baseState: HardNarrativeState | null,
  targetState: HardNarrativeState,
  baseRevisionId: string | null,
  targetRevisionId: string
): SemanticDelta {
  const additions: SemanticDelta["additions"] = [];
  const removals: SemanticDelta["removals"] = [];
  const stateChanges: SemanticDelta["stateChanges"] = [];
  const bindingChanges: SemanticDelta["bindingChanges"] = [];

  const baseLoc = baseState?.characterLocations ?? {};
  const targetLoc = targetState.characterLocations ?? {};

  // 1. Locations
  for (const [charId, target] of Object.entries(targetLoc)) {
    const base = baseLoc[charId];
    if (!base) {
      additions.push({ domain: "characterLocation", key: charId, payload: target, entityId: charId });
    } else if (base.locationEntityId !== target.locationEntityId) {
      stateChanges.push({
        domain: "characterLocation",
        key: charId,
        from: base.locationEntityId,
        to: target.locationEntityId,
        entityId: charId
      });
    }
  }
  for (const [charId, base] of Object.entries(baseLoc)) {
    if (!targetLoc[charId]) {
      removals.push({ domain: "characterLocation", key: charId, payload: base, entityId: charId });
    }
  }

  // 2. Life statuses
  const baseLife = baseState?.characterLifeStatuses ?? {};
  const targetLife = targetState.characterLifeStatuses ?? {};

  for (const [charId, target] of Object.entries(targetLife)) {
    const base = baseLife[charId];
    if (!base) {
      if (target.status === "DEAD") {
        stateChanges.push({
          domain: "characterLifeStatus",
          key: charId,
          from: "ALIVE",
          to: "DEAD",
          entityId: charId
        });
      } else {
        additions.push({ domain: "characterLifeStatus", key: charId, payload: target, entityId: charId });
      }
    } else if (base.status !== target.status) {
      stateChanges.push({
        domain: "characterLifeStatus",
        key: charId,
        from: base.status,
        to: target.status,
        entityId: charId
      });
    }
  }
  for (const [charId, base] of Object.entries(baseLife)) {
    if (!targetLife[charId]) {
      removals.push({ domain: "characterLifeStatus", key: charId, payload: base, entityId: charId });
    }
  }

  // 3. Item owners
  const baseItems = baseState?.itemOwners ?? {};
  const targetItems = targetState.itemOwners ?? {};

  for (const [itemId, target] of Object.entries(targetItems)) {
    const base = baseItems[itemId];
    if (!base) {
      additions.push({ domain: "itemOwner", key: itemId, payload: target, entityId: itemId });
    } else if (base.ownerEntityId !== target.ownerEntityId) {
      stateChanges.push({
        domain: "itemOwner",
        key: itemId,
        from: base.ownerEntityId,
        to: target.ownerEntityId,
        entityId: itemId
      });
    }
  }
  for (const [itemId, base] of Object.entries(baseItems)) {
    if (!targetItems[itemId]) {
      removals.push({ domain: "itemOwner", key: itemId, payload: base, entityId: itemId });
    }
  }

  // 4. Faction memberships
  const baseFactions = baseState?.factionMemberships ?? {};
  const targetFactions = targetState.factionMemberships ?? {};

  for (const [entityId, target] of Object.entries(targetFactions)) {
    const base = baseFactions[entityId];
    if (!base) {
      additions.push({ domain: "factionMembership", key: entityId, payload: target, entityId });
    } else {
      const baseList = [...(base.factionEntityIds ?? [])].sort();
      const targetList = [...(target.factionEntityIds ?? [])].sort();
      if (JSON.stringify(baseList) !== JSON.stringify(targetList)) {
        stateChanges.push({
          domain: "factionMembership",
          key: entityId,
          from: base.factionEntityIds,
          to: target.factionEntityIds,
          entityId
        });
      }
    }
  }
  for (const [entityId, base] of Object.entries(baseFactions)) {
    if (!targetFactions[entityId]) {
      removals.push({ domain: "factionMembership", key: entityId, payload: base, entityId });
    }
  }

  return {
    baseRevisionId,
    targetRevisionId,
    additions,
    removals,
    stateChanges,
    bindingChanges
  };
}
