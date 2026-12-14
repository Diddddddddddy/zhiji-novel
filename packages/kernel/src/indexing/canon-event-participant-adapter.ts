import type { CanonEvent } from "@narrative-os/contracts";

export type ParticipantRole =
  | "ACTOR"
  | "PATIENT"
  | "LOCATION"
  | "ITEM"
  | "OWNER_FROM"
  | "OWNER_TO"
  | "PREVIOUS_OWNER"
  | "NEW_OWNER"
  | "MEMBER"
  | "FACTION"
  | "PARTICIPANT"
  | "OTHER";

export interface EventParticipant {
  readonly entityId: string;
  readonly role: ParticipantRole;
  readonly originalKey: string;
}

export class CanonEventParticipantAdapter {
  private static readonly KEY_TO_ROLE: ReadonlyArray<{ key: string; role: ParticipantRole }> = [
    { key: "characterEntityId", role: "ACTOR" },
    { key: "characterId", role: "ACTOR" },
    { key: "actorEntityId", role: "ACTOR" },
    { key: "targetEntityId", role: "PATIENT" },
    { key: "patientEntityId", role: "PATIENT" },
    { key: "locationEntityId", role: "LOCATION" },
    { key: "locationId", role: "LOCATION" },
    { key: "fromLocationEntityId", role: "LOCATION" },
    { key: "toLocationEntityId", role: "LOCATION" },
    { key: "itemEntityId", role: "ITEM" },
    { key: "itemId", role: "ITEM" },
    { key: "fromOwnerEntityId", role: "OWNER_FROM" },
    { key: "toOwnerEntityId", role: "OWNER_TO" },
    { key: "fromOwnerId", role: "OWNER_FROM" },
    { key: "toOwnerId", role: "OWNER_TO" },
    { key: "previousOwnerEntityId", role: "OWNER_FROM" },
    { key: "newOwnerEntityId", role: "OWNER_TO" },
    { key: "ownerEntityId", role: "OWNER_TO" },
    { key: "ownerId", role: "OWNER_TO" },
    { key: "memberEntityId", role: "MEMBER" },
    { key: "leavingMemberEntityId", role: "MEMBER" },
    { key: "joiningMemberEntityId", role: "MEMBER" },
    { key: "factionEntityId", role: "FACTION" },
    { key: "factionId", role: "FACTION" },
    { key: "entityId", role: "PARTICIPANT" }
  ];

  private static readonly ARRAY_KEY_TO_ROLE: ReadonlyArray<{ key: string; role: ParticipantRole }> = [
    { key: "characterEntityIds", role: "ACTOR" },
    { key: "factionEntityIds", role: "FACTION" },
    { key: "entityIds", role: "PARTICIPANT" }
  ];

  static extractParticipants(event: CanonEvent): EventParticipant[] {
    const payload = event.payload as Record<string, unknown> | undefined;
    if (!payload || typeof payload !== "object") {
      return [];
    }

    const participants: EventParticipant[] = [];
    const seen = new Set<string>();

    for (const { key, role } of this.KEY_TO_ROLE) {
      const val = payload[key];
      if (typeof val === "string" && val.trim().length > 0) {
        const entityId = val.trim();
        const dedupeKey = `${entityId}::${role}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          participants.push({ entityId, role, originalKey: key });
        }
      }
    }

    for (const { key, role } of this.ARRAY_KEY_TO_ROLE) {
      const arr = payload[key];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item === "string" && item.trim().length > 0) {
            const entityId = item.trim();
            const dedupeKey = `${entityId}::${role}`;
            if (!seen.has(dedupeKey)) {
              seen.add(dedupeKey);
              participants.push({ entityId, role, originalKey: key });
            }
          }
        }
      }
    }

    return participants;
  }
}

export function extractCanonEventParticipants(event: CanonEvent): EventParticipant[] {
  return CanonEventParticipantAdapter.extractParticipants(event);
}
