import { describe, expect, it } from "vitest";
import { buildWikiRelationGraph } from "@narrative-os/kernel";
import type { LiveNarrativeStateSnapshot, TemporalWikiEntry } from "@narrative-os/contracts";

function makeEntry(partial: Partial<TemporalWikiEntry> & { id: string; title: string; category: TemporalWikiEntry["category"] }): TemporalWikiEntry {
  return {
    projectId: "p1",
    branchId: "b1",
    aliases: [],
    summaryL0: `${partial.title}摘要`,
    contentMarkdown: "",
    visibility: "PUBLIC",
    authorityTier: "CANON",
    outboundLinks: [],
    progressions: [],
    createdAt: 1,
    updatedAt: 1,
    ...partial
  };
}

describe("Semantic Narrative Relation Graph (buildWikiRelationGraph)", () => {
  it("projects directed semantic relations from liveState and explicit Wiki Markdown while enforcing spoiler firewall", () => {
    const entries: TemporalWikiEntry[] = [
      makeEntry({
        id: "w-chen",
        title: "陈青",
        category: "CHARACTER",
        contentMarkdown: "- 关系：[[赵师兄]]｜领路师兄\n- 隶属：[[青石宗]]\n- 敌对：[[隐藏幕后]]｜暗中盯防"
      }),
      makeEntry({ id: "w-zhao", title: "赵师兄", category: "CHARACTER" }),
      makeEntry({ id: "w-sect", title: "青石宗", category: "LOCATION_FACTION" }),
      makeEntry({ id: "w-garden", title: "荒药园", category: "LOCATION_FACTION" }),
      makeEntry({ id: "w-ruler", title: "测灵尺", category: "WORLD_RULE" }),
      makeEntry({
        id: "w-secret",
        title: "隐藏幕后",
        category: "SECRET_FORESHADOW",
        visibility: "SPOILER_HIDDEN",
        revealChapterOrder: 40
      })
    ];

    const liveState: LiveNarrativeStateSnapshot = {
      locationsByPlace: { 荒药园: ["陈青"] },
      characterStates: [
        { name: "陈青", status: "ALIVE", location: "荒药园", wikiEntryId: "w-chen", updatedChapterOrder: 2 }
      ],
      itemOwners: [
        { item: "测灵尺", owner: "陈青", wikiEntryId: "w-ruler", updatedChapterOrder: 1 }
      ],
      resources: [],
      relations: [
        {
          from: "赵师兄",
          to: "陈青",
          relationType: "ALLY",
          value: "旧交照拂",
          active: true,
          updatedChapterOrder: 1
        }
      ]
    };

    const result = buildWikiRelationGraph(
      entries,
      [],
      [],
      { projectId: "p1", branchId: "b1", chapterOrderMax: 3, revealSpoilers: false },
      liveState
    );

    expect(result.stats.semanticEdgeCount).toBeGreaterThanOrEqual(5);
    const semEdges = result.edges.filter((e) => e.kind !== "CO_OCCURRENCE" && e.kind !== "WIKILINK");
    expect(semEdges.some((e) => e.sourceId === "w-chen" && e.targetId === "w-zhao" && e.label === "领路师兄" && e.polarity === "FRIENDLY")).toBe(true);
    expect(semEdges.some((e) => e.sourceId === "w-chen" && e.targetId === "w-sect" && e.kind === "AFFILIATION")).toBe(true);
    expect(semEdges.some((e) => e.sourceId === "w-chen" && e.targetId === "w-ruler" && e.kind === "POSSESSION" && e.label === "持有")).toBe(true);
    expect(semEdges.some((e) => e.sourceId === "w-chen" && e.targetId === "w-garden" && e.kind === "LOCATION" && e.label === "位于")).toBe(true);
    expect(semEdges.some((e) => e.sourceId === "w-zhao" && e.targetId === "w-chen" && e.label === "旧交照拂" && e.polarity === "FRIENDLY")).toBe(true);
    // Spoiler firewall: edge to hidden secret (revealChapterOrder=40) MUST NOT leak at chapter 3
    expect(result.edges.some((e) => e.targetId === "w-secret" || e.sourceId === "w-secret")).toBe(false);
  });
});
