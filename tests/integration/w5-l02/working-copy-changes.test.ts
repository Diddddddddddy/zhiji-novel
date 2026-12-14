import { describe, expect, it } from "vitest";
import { applyDesignWorkingChanges, applyManuscriptWorkingChanges, applyPlanWorkingChanges, computeWorkingTextHash } from "@narrative-os/contracts";

describe("working-copy selective changes", () => {
  it("preserves untouched Plan objects while updating and deleting selected objects", () => {
    const base = {
      bookContract: null,
      volumes: [{ id: "vol-1", title: "卷一" }, { id: "vol-2", title: "卷二" }],
      arcs: [{ id: "arc-1", title: "主线" }],
      plotNodes: [{ id: "plot-1", arcId: "arc-1", title: "旧节点" }, { id: "plot-2", arcId: "arc-1", title: "保留节点" }],
      chapterContracts: []
    };
    const next = applyPlanWorkingChanges(base, {
      updatedPlotNodes: [{ id: "plot-1", arcId: "arc-1", title: "已更新" }],
      removedPlotNodeIds: ["plot-2"]
    });
    expect(next.plotNodes).toEqual([{ id: "plot-1", arcId: "arc-1", title: "已更新" }]);
    expect(next.volumes).toEqual(base.volumes);
    expect(next.arcs).toEqual(base.arcs);
  });

  it("rejects missing dependencies and applies Design changes atomically", () => {
    expect(() => applyPlanWorkingChanges({ bookContract: null, volumes: [], arcs: [{ id: "arc-1" }], plotNodes: [], chapterContracts: [] }, {
      addedPlotNodes: [{ id: "plot-1", arcId: "arc-missing" }]
    })).toThrow(/arc-missing/);

    const design = applyDesignWorkingChanges({ artifacts: [{ id: "a-1", kind: "CHARACTER" }], removedIds: [] }, {
      updated: [{ id: "a-1", kind: "CHARACTER", name: "新名" }],
      removedIds: []
    });
    expect(design.artifacts).toEqual([{ id: "a-1", kind: "CHARACTER", name: "新名" }]);
  });

  it("rejects mixed whole-document and range edits and verifies range hashes", () => {
    const content = "甲乙丙丁";
    expect(() => applyManuscriptWorkingChanges(content, [
      { kind: "REPLACE_WHOLE", startOffset: 0, endOffset: content.length, replacement: "整章" },
      { startOffset: 0, endOffset: 1, replacement: "X", expectedTextHash: computeWorkingTextHash("甲") }
    ])).toThrow(/cannot be mixed/);
    expect(() => applyManuscriptWorkingChanges(content, [
      { startOffset: 0, endOffset: 1, replacement: "X", expectedTextHash: computeWorkingTextHash("错") }
    ])).toThrow(/STALE_EDIT/);
    expect(applyManuscriptWorkingChanges(content, [
      { startOffset: 2, endOffset: 3, replacement: "C", expectedTextHash: computeWorkingTextHash("丙") }
    ])).toBe("甲乙C丁");
  });
});
