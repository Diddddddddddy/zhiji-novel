import { describe, expect, it } from "vitest";
import { buildStructuredSourceRecipe, computeWorkingTextHash } from "@narrative-os/contracts";

describe("structured source recipes", () => {
  it("preserves Markdown hierarchy, exact offsets, and residual provenance", () => {
    const content = "# 世界\n\n## 地下\n王城在地下。\n\n## 管理\n名义上由甲管理，实际由乙控制。";
    const batch = buildStructuredSourceRecipe({ recipe: "WORLD_MARKDOWN", sourceId: "world-md", sourceKind: "WORKSPACE_DOCUMENT", content });
    expect(batch.contentHash).toBe(computeWorkingTextHash(content));
    expect(batch.chunks.map((chunk) => chunk.headingPath)).toEqual([["世界", "地下"], ["世界", "管理"]]);
    for (const chunk of batch.chunks) expect(content.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
    expect(batch.residuals.every((residual) => residual.reason.length > 0)).toBe(true);
  });

  it("binds discussion chunks to turn identity and keeps duplicate text deterministic", () => {
    const content = "作者：保留这个方案。\n作者：保留这个方案。";
    const batch = buildStructuredSourceRecipe({
      recipe: "DISCUSSION",
      sourceId: "discussion-1",
      sourceKind: "PI_MESSAGE",
      content,
      discussionTurns: [
        { turnId: "turn-1", speaker: "作者", text: "保留这个方案。" },
        { turnId: "turn-2", speaker: "作者", text: "保留这个方案。" }
      ]
    });
    expect(batch.chunks.map((chunk) => chunk.sourceTurnId)).toEqual(["turn-1", "turn-2"]);
    expect(new Set(batch.chunks.map((chunk) => chunk.chunkId)).size).toBe(2);
    expect(batch.chunks[0]?.startOffset).toBeLessThan(batch.chunks[1]?.startOffset ?? 0);
  });
});
