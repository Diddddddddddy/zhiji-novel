import { createHash, randomUUID } from "node:crypto";
import {
  type Actor,
  type CreateEvidenceAnchorInput,
  type EvidenceAnchor,
  type NarrativeStore,
  type Segment,
  segmentText
} from "@narrative-os/contracts";

export { type Segment, segmentText };

export function buildEvidenceAnchorFromSegment(
  sourceRevisionId: string,
  segment: Segment,
  _operationId: string,
  _actor: Actor
): EvidenceAnchor {
  const hash = createHash("sha256").update(segment.text, "utf8").digest("hex");
  return {
    id: randomUUID(),
    sourceRevisionId,
    startOffset: segment.startOffset,
    endOffset: segment.endOffset,
    quotedText: segment.text,
    quoteHash: hash,
    origin: {
      source: "segmentation-engine",
      detail: `offset:[${segment.startOffset},${segment.endOffset}],hash:${hash.slice(0, 12)}`
    },
    createdAt: Date.now()
  };
}

export function createEvidenceAnchorFromSegment(
  store: NarrativeStore,
  sourceRevisionId: string,
  segment: Segment,
  operationId: string,
  actor: Actor
): EvidenceAnchor {
  const hash = createHash("sha256").update(segment.text, "utf8").digest("hex");
  const input: CreateEvidenceAnchorInput = {
    sourceRevisionId,
    startOffset: segment.startOffset,
    endOffset: segment.endOffset,
    quotedText: segment.text,
    operationId,
    actor,
    origin: {
      source: "segmentation-engine",
      detail: `offset:[${segment.startOffset},${segment.endOffset}],hash:${hash.slice(0, 12)}`
    }
  };
  return store.createEvidenceAnchor(input);
}
