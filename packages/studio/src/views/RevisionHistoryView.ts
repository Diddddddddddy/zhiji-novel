import type { ProjectBranch, RevisionHistoryItem, StudioServiceClient } from "@narrative-os/contracts";

export interface RevisionTimelineCard {
  readonly revisionId: string;
  readonly revisionType: "CANON" | "DESIGN" | "PLAN" | "SOURCE";
  readonly revisionNumber?: number | undefined;
  readonly actorLabel: string;
  readonly provenanceBadge: "HUMAN" | "AGENT" | "HUMAN_EDITED_AGENT_OUTPUT" | "MIXED";
  readonly provenanceDetail: string;
  readonly formattedTime: string;
  readonly summary: string;
  readonly isActive: boolean;
}

export interface RevisionHistoryViewModel {
  readonly totalRevisions: number;
  readonly revisions: readonly RevisionTimelineCard[];
}

/**
 * Unified Revision History View Presenter (Section 9 & 10 of SPEC-W3-L04).
 * Surfaces chronological revisions across Canon, Design, Plan, and Source
 * with explicit Human/Agent provenance tagging (Scenario 19).
 */
export class RevisionHistoryView {
  #client: StudioServiceClient;

  constructor(client: StudioServiceClient) {
    this.#client = client;
  }

  async getViewModel(scope: ProjectBranch): Promise<RevisionHistoryViewModel> {
    const rawHistory = this.#client.getRevisionHistory ? await this.#client.getRevisionHistory(scope) : [];

    const cards: RevisionTimelineCard[] = rawHistory.map(item => ({
      revisionId: item.revisionId,
      revisionType: item.revisionType,
      revisionNumber: item.revisionNumber,
      actorLabel: `${item.actor.kind}:${item.actor.id}`,
      provenanceBadge: item.provenanceKind,
      provenanceDetail: item.provenanceDetail,
      formattedTime: new Date(item.timestamp).toISOString(),
      summary: item.summary,
      isActive: item.isActive
    }));

    return Object.freeze({
      totalRevisions: cards.length,
      revisions: Object.freeze(cards)
    });
  }
}
