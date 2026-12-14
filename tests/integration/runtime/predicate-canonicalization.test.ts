import { describe, expect, it } from "vitest";
import { canonicalizePredicateLabel } from "@narrative-os/contracts";
import { PredicateCanonicalizer } from "../../../packages/kernel/src/semantic/predicate-canonicalizer.js";

describe("predicate identity is selected from the label", () => {
  const canonicalizer = new PredicateCanonicalizer();
  it.each(["在", "位于", "located in", "location.at", " LOCATED  IN "])("recognizes exact location alias %s", label => {
    expect(canonicalizePredicateLabel(label).predicateId).toBe("location.at");
  });
  it.each(["在意", "不存在", "islet", "unowned"])("keeps unknown label %s", label => {
    expect(canonicalizePredicateLabel(label)).toEqual({ predicateId: null, residualMeaning: label });
  });
  it("keeps management distinct from location and extracts only allowed qualifiers", () => {
    expect(canonicalizer.canonicalize({ rawPredicate: "管理", rawText: "甲在黑塔地下名义管理黑塔" })).toMatchObject({
      predicateId: "relation.manages", qualifiers: { authorityMode: "NOMINAL" }, isValid: true });
    expect(canonicalizer.canonicalize({ rawPredicate: "管理", rawText: "甲在黑塔地下名义管理黑塔" }).qualifiers).not.toHaveProperty("spatialRelation");
    expect(canonicalizer.canonicalize({ rawPredicate: "控制", rawText: "乙在城中实际控制黑塔" })).toMatchObject({
      predicateId: "relation.controls", qualifiers: { controlMode: "DE_FACTO" } });
  });
  it("does not select a location predicate from another sentence word", () => {
    expect(canonicalizer.canonicalize({ rawPredicate: "喜欢", rawText: "甲在黑塔地下" })).toMatchObject({
      predicateId: null, residualMeaning: "喜欢", qualifiers: {}, isValid: false });
  });
  it("preserves explicit qualifiers over contextual guesses", () => {
    expect(canonicalizer.canonicalize({ rawPredicate: "位于", rawText: "黑塔在地下", qualifiers: { spatialRelation: "ABOVE" } }).qualifiers)
      .toEqual({ spatialRelation: "ABOVE" });
  });
  it("rejects an ambiguous custom label and does not match a custom substring", () => {
    const custom = new PredicateCanonicalizer(["one", "two"].map(id => ({ id, labels: ["照顾"], subjectKinds: [], objectKinds: [], qualifierKeys: [] })));
    expect(custom.canonicalize({ rawPredicate: "照顾" })).toMatchObject({ predicateId: null, isValid: false });
    expect(custom.canonicalize({ rawPredicate: "喜欢", rawText: "他照顾她" })).toMatchObject({ predicateId: null, isValid: false });
  });
  it("retains subject and object kind validation", () => {
    expect(canonicalizer.canonicalize({ rawPredicate: "位于", subjectKind: "VALUE", objectKind: "INVALID" }).validationErrors).toHaveLength(2);
  });
});
