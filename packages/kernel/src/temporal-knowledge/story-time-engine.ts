import type {
  NarrativeStore,
  ProjectBranch,
  StoryTimePoint,
  TemporalEvent,
  TemporalRelation
} from "@narrative-os/contracts";

export class StoryTimeEngine {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  recordEventTime(event: TemporalEvent): void {
    this.#store.saveTemporalEvent(event);
  }

  getEvent(eventId: string): TemporalEvent | null {
    return this.#store.getTemporalEvent(eventId);
  }

  listEvents(scope: ProjectBranch): TemporalEvent[] {
    return this.#store.listTemporalEvents(scope);
  }

  compareStoryTime(
    a: StoryTimePoint,
    b: StoryTimePoint,
    eventsMap?: Map<string, TemporalEvent>
  ): TemporalRelation | "INCOMPARABLE" | "SAME" {
    // If both have numeric time values
    if (a.timeValue !== undefined && b.timeValue !== undefined) {
      const numA = Number(a.timeValue);
      const numB = Number(b.timeValue);
      if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
        if (numA < numB) return "BEFORE";
        if (numA > numB) return "AFTER";
        return "SAME";
      }
      if (a.timeValue === b.timeValue) return "SAME";
    }

    // Relative anchor comparison
    if (a.relativeAnchorEventId && eventsMap) {
      const anchor = eventsMap.get(a.relativeAnchorEventId);
      if (anchor) {
        if (a.offsetRelation === "BEFORE") {
          const compAnchor = this.compareStoryTime(anchor.storyTime, b, eventsMap);
          if (compAnchor === "BEFORE" || compAnchor === "SAME") return "BEFORE";
        } else if (a.offsetRelation === "AFTER") {
          const compAnchor = this.compareStoryTime(anchor.storyTime, b, eventsMap);
          if (compAnchor === "AFTER" || compAnchor === "SAME") return "AFTER";
        }
      }
    }

    if (b.relativeAnchorEventId && eventsMap) {
      const anchor = eventsMap.get(b.relativeAnchorEventId);
      if (anchor) {
        if (b.offsetRelation === "BEFORE") {
          const compAnchor = this.compareStoryTime(a, anchor.storyTime, eventsMap);
          if (compAnchor === "AFTER" || compAnchor === "SAME") return "AFTER";
        } else if (b.offsetRelation === "AFTER") {
          const compAnchor = this.compareStoryTime(a, anchor.storyTime, eventsMap);
          if (compAnchor === "BEFORE" || compAnchor === "SAME") return "BEFORE";
        }
      }
    }

    // Explicit relative relation
    if (a.relativeAnchorEventId && b.relativeAnchorEventId === undefined && a.offsetRelation) {
      return a.offsetRelation;
    }

    return "INCOMPARABLE";
  }

  getDisclosureOrder(scope: ProjectBranch): TemporalEvent[] {
    const events = this.#store.listTemporalEvents(scope);
    return [...events].sort((a, b) => {
      if (a.disclosureChapterId !== b.disclosureChapterId) {
        return a.disclosureChapterId.localeCompare(b.disclosureChapterId, undefined, { numeric: true });
      }
      return a.disclosureOffset - b.disclosureOffset;
    });
  }
}
