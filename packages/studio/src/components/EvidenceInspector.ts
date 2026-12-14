import type { NarrativeViewsStore } from "../stores/narrative-views-store.js";
import type { EvidenceTraceItem } from "@narrative-os/contracts";

export interface EvidenceTraceStep {
  readonly stepNumber: number;
  readonly label: string;
  readonly value: string;
  readonly namespace?: string;
  readonly revisionId?: string;
}

export interface FormattedEvidenceTrace {
  readonly factId: string;
  readonly factDescription: string;
  readonly namespace: string;
  readonly provenanceRevisionId: string;
  readonly steps: readonly EvidenceTraceStep[];
  readonly quotedSnippet?: string;
}

/**
 * Evidence Inspector Component.
 * Visualizes the 4-step authority trace:
 * Fact -> Provenance -> Canon Event -> Evidence Anchor -> Immutable Source Text.
 */
export class EvidenceInspector {
  #store: NarrativeViewsStore;

  constructor(store: NarrativeViewsStore) {
    this.#store = store;
  }

  inspectTrace(input: {
    factId: string;
    factDescription: string;
    namespace: "CANON" | "DESIGN" | "PLAN" | "WORKSPACE";
    provenanceRevisionId: string;
    canonEventId?: string;
    evidenceAnchorId?: string;
  }): Promise<FormattedEvidenceTrace> {
    return this.inspectFact(input);
  }

  async inspectFact(input: {
    factId: string;
    factDescription: string;
    namespace: "CANON" | "DESIGN" | "PLAN" | "WORKSPACE";
    provenanceRevisionId: string;
    canonEventId?: string;
    evidenceAnchorId?: string;
  }): Promise<FormattedEvidenceTrace> {
    const trace = await this.#store.traceEvidence(input);

    const steps: EvidenceTraceStep[] = [
      {
        stepNumber: 1,
        label: "Asserted Fact",
        value: trace.factDescription,
        namespace: trace.namespace
      },
      {
        stepNumber: 2,
        label: "Provenance Revision",
        value: trace.provenanceRevisionId,
        revisionId: trace.provenanceRevisionId
      }
    ];

    if (trace.canonEventId) {
      steps.push({
        stepNumber: 3,
        label: "Canon Event",
        value: trace.canonEventId
      });
    }

    if (trace.evidenceAnchorId) {
      steps.push({
        stepNumber: steps.length + 1,
        label: "Evidence Anchor",
        value: trace.evidenceAnchorId
      });
    }

    if (trace.sourceRevisionId) {
      steps.push({
        stepNumber: steps.length + 1,
        label: "Source Revision",
        value: trace.sourceRevisionId,
        revisionId: trace.sourceRevisionId
      });
    }

    const result: FormattedEvidenceTrace = {
      factId: trace.factId,
      factDescription: trace.factDescription,
      namespace: trace.namespace,
      provenanceRevisionId: trace.provenanceRevisionId,
      steps: Object.freeze(steps),
      ...(trace.quotedSnippet !== undefined ? { quotedSnippet: trace.quotedSnippet } : {})
    };

    return Object.freeze(result);
  }
}
