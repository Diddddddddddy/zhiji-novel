import type {
  ChapterContract,
  HardNarrativeState,
  NarrativeSpine,
  ProjectBranch
} from "@narrative-os/contracts";

export class NarrativeSpineBuilder {
  buildSpine(
    _scope: ProjectBranch,
    chapterContract: ChapterContract | undefined,
    hardState: HardNarrativeState | null,
    povEntityId?: string,
    constraints: readonly string[] = []
  ): NarrativeSpine {
    const pov = povEntityId ?? chapterContract?.povCharacterEntityId;

    let povState: Record<string, unknown> | undefined;
    let locationEntityId: string | undefined;
    let locationState: Record<string, unknown> | undefined;

    if (hardState && pov) {
      const loc = hardState.characterLocations[pov];
      if (loc) {
        locationEntityId = loc.locationEntityId;
        locationState = { locationId: loc.locationEntityId, eventId: loc.eventId };
      }
      const life = hardState.characterLifeStatuses[pov];
      povState = {
        // Absence of a life-status event is not evidence that the character
        // is alive.  Context must preserve that uncertainty.
        lifeStatus: life?.status ?? "UNKNOWN",
        location: locationEntityId
      };
    }

    const activePlotNodeIds = chapterContract?.plotNodeIds ? [...chapterContract.plotNodeIds] : [];
    const activeArcIds: string[] = [];
    if (chapterContract?.primaryArcId) activeArcIds.push(chapterContract.primaryArcId);
    if (chapterContract?.supportingArcIds) activeArcIds.push(...chapterContract.supportingArcIds);

    const involvedEntityIds: string[] = [];
    if (pov) involvedEntityIds.push(pov);
    if (locationEntityId && !involvedEntityIds.includes(locationEntityId)) involvedEntityIds.push(locationEntityId);

    const spine: NarrativeSpine = {
      ...(pov ? { povEntityId: pov } : {}),
      ...(povState ? { povState } : {}),
      ...(locationEntityId ? { locationEntityId } : {}),
      ...(locationState ? { locationState } : {}),
      involvedEntityIds,
      activePlotNodeIds,
      activeArcIds,
      ...(chapterContract ? { chapterContractId: chapterContract.id } : {}),
      openThreads: chapterContract ? [`Advance chapter goal: ${chapterContract.chapterGoal}`] : [],
      constraints: [...constraints]
    };

    return spine;
  }
}
