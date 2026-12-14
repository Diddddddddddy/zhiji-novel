import type { NarrativeViewsStore } from "../stores/narrative-views-store.js";
import type { HardNarrativeState, PlotNode } from "@narrative-os/contracts";

export interface StatePanelViewModel {
  readonly characterStates: readonly {
    readonly characterId: string;
    readonly entityId: string;
    readonly locationId?: string;
    readonly status?: string;
    readonly lifeStatus?: string;
  }[];
  readonly itemOwnerships: readonly {
    readonly itemId: string;
    readonly ownerId: string;
    readonly ownerEntityId: string;
  }[];
  readonly factionMemberships: readonly {
    readonly entityId: string;
    readonly factionIds: readonly string[];
  }[];
  readonly activePlotNodes: readonly {
    readonly id: string;
    readonly title: string;
    readonly status: string;
  }[];
  readonly constraints: readonly string[];
}

/**
 * Presenter / View Model for Narrative State Panel.
 * Pulls bounded state strictly from NarrativeViewsStore / Kernel reads.
 */
export class StatePanel {
  #store: NarrativeViewsStore;

  constructor(store: NarrativeViewsStore) {
    this.#store = store;
  }

  async render(): Promise<StatePanelViewModel> {
    await this.#store.refreshFromKernel();
    return this.getViewModel();
  }

  getViewModel(): StatePanelViewModel {
    const hardState = this.#store.state.hardState;
    const plan = this.#store.state.currentPlanRevision;
    const design = this.#store.state.currentDesignRevision;

    const characterStates: {
      characterId: string;
      entityId: string;
      locationId?: string;
      status?: string;
      lifeStatus?: string;
    }[] = [];
    const itemOwnerships: {
      itemId: string;
      ownerId: string;
      ownerEntityId: string;
    }[] = [];
    const factionMemberships: { entityId: string; factionIds: readonly string[] }[] = [];

    if (hardState) {
      for (const [charId, loc] of Object.entries(hardState.characterLocations)) {
        const lifeStatus = hardState.characterLifeStatuses[charId]?.status ?? "ALIVE";
        characterStates.push({
          characterId: charId,
          entityId: charId,
          locationId: loc.locationEntityId,
          status: lifeStatus,
          lifeStatus: lifeStatus
        });
      }

      for (const [itemId, owner] of Object.entries(hardState.itemOwners)) {
        itemOwnerships.push({
          itemId,
          ownerId: owner.ownerEntityId,
          ownerEntityId: owner.ownerEntityId
        });
      }

      for (const [entityId, faction] of Object.entries(hardState.factionMemberships)) {
        factionMemberships.push({
          entityId,
          factionIds: faction.factionEntityIds
        });
      }
    }

    const activePlotNodes = (plan?.plotNodes ?? []).map(pn => {
      const arc = plan?.storyArcs?.find(a => a.id === pn.arcId);
      return {
        id: pn.id,
        title: pn.title,
        status: arc?.status ?? "ACTIVE"
      };
    });

    const constraints = (design?.artifacts ?? [])
      .flatMap(art => art.constraints ?? [])
      .map(c => c.description);

    return Object.freeze({
      characterStates: Object.freeze(characterStates),
      itemOwnerships: Object.freeze(itemOwnerships),
      factionMemberships: Object.freeze(factionMemberships),
      activePlotNodes: Object.freeze(activePlotNodes),
      constraints: Object.freeze(constraints)
    });
  }
}
