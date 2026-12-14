import type {
  Actor,
  ManuscriptSemanticDiff,
  ReviewFinding,
  SourceRevision,
  StudioServiceClient,
  WorkingDraft
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export interface ManuscriptReviewViewModel {
  readonly chapterId: string;
  readonly draftContent: string;
  readonly acceptedSourceContent: string;
  readonly wordCountDiff: number;
  readonly findings: readonly ReviewFinding[];
  readonly hasBlockingFindings: boolean;
  readonly canAccept: boolean;
}

/**
 * Manuscript Review View Presenter (Section 4 of SPEC-W3-L04).
 * Presents Working Draft vs Accepted Source, computes length differential,
 * lists Critic findings, and guards human-author acceptance gate (Scenario 4 & 5).
 */
export class ManuscriptReviewView {
  #client: StudioServiceClient;

  constructor(client: StudioServiceClient) {
    this.#client = client;
  }

  getViewModel(
    draft: WorkingDraft,
    acceptedSource: SourceRevision | null,
    findings: readonly ReviewFinding[] = []
  ): ManuscriptReviewViewModel {
    const acceptedContent = acceptedSource?.content ?? "";
    const wordCountDiff = draft.content.length - acceptedContent.length;
    const hasBlocking = findings.some(f => f.severity === "BLOCKING");

    return Object.freeze({
      chapterId: draft.chapterId,
      draftContent: draft.content,
      acceptedSourceContent: acceptedContent,
      wordCountDiff,
      findings: Object.freeze([...findings]),
      hasBlockingFindings: hasBlocking,
      canAccept: !hasBlocking
    });
  }

  renderDiff(
    chapterId: string,
    draftContent: string,
    acceptedContent: string,
    findings: readonly ReviewFinding[] = []
  ): ManuscriptSemanticDiff {
    const wordCountDiff = draftContent.length - acceptedContent.length;
    const summary = wordCountDiff >= 0
      ? `Draft expands chapter by ${wordCountDiff} characters.`
      : `Draft reduces chapter by ${Math.abs(wordCountDiff)} characters.`;

    return Object.freeze({
      chapterId,
      previousContent: acceptedContent,
      proposedContent: draftContent,
      wordCountDiff,
      criticFindings: Object.freeze([...findings]),
      summary
    });
  }

  // --- Author Acceptance Gate ---
  async acceptManuscript(input: {
    sourceRevisionId: string;
    actor: Actor;
    operationId: string;
  }): Promise<void> {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "AI agents cannot accept their own manuscript; human author acceptance required."
      );
    }

    if (this.#client.acceptReviewItem) {
      await this.#client.acceptReviewItem({
        itemId: input.sourceRevisionId,
        actor: input.actor,
        operationId: input.operationId
      });
    }
  }
}
