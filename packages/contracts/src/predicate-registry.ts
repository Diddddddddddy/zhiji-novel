export const PREDICATE_REGISTRY_VERSION = "predicate-registry-v2";

export interface PredicateDefinition {
  readonly id: string;
  readonly labels: readonly string[];
  readonly subjectKinds: readonly string[];
  readonly objectKinds: readonly string[];
  readonly qualifierKeys: readonly string[];
}

/** Small, explicit registry used by semantic validation and typed Plan atoms. */
export const BUILT_IN_PREDICATES: readonly PredicateDefinition[] = [
  { id: "identity.is", labels: ["是", "不是", "is", "is not"], subjectKinds: ["ENTITY"], objectKinds: ["VALUE", "ENTITY"], qualifierKeys: ["polarity", "modality"] },
  { id: "location.at", labels: ["在", "抵达", "来到", "建立在", "位于", "arrived at", "located in"], subjectKinds: ["ENTITY"], objectKinds: ["VALUE", "ENTITY"], qualifierKeys: ["spatialRelation", "time", "boundary"] },
  { id: "relation.controls", labels: ["控制", "实际控制", "真正控制", "controls"], subjectKinds: ["ENTITY"], objectKinds: ["ENTITY", "VALUE"], qualifierKeys: ["controlMode", "scope", "time"] },
  { id: "relation.manages", labels: ["管理", "名义管理", "拥有名义管理权", "名义管理权", "manages"], subjectKinds: ["ENTITY"], objectKinds: ["ENTITY", "VALUE"], qualifierKeys: ["authorityMode", "scope", "time"] },
  { id: "relation.parentOf", labels: ["父亲", "母亲", "亲生", "parent of"], subjectKinds: ["ENTITY"], objectKinds: ["ENTITY"], qualifierKeys: ["certainty", "time"] },
  { id: "relation.childOf", labels: ["私生子", "私生女", "儿子", "女儿", "子嗣", "child of", "biological child of"], subjectKinds: ["ENTITY"], objectKinds: ["ENTITY"], qualifierKeys: ["legitimacy", "certainty", "time"] },
  { id: "relation.owns", labels: ["拥有", "持有", "owns"], subjectKinds: ["ENTITY"], objectKinds: ["ENTITY", "VALUE"], qualifierKeys: ["time"] },
  { id: "state.lifeStatus", labels: ["死亡", "身亡", "去世", "died"], subjectKinds: ["ENTITY"], objectKinds: ["VALUE"], qualifierKeys: ["polarity", "time"] },
  { id: "state.membership", labels: ["属于", "加入", "member of"], subjectKinds: ["ENTITY"], objectKinds: ["ENTITY", "VALUE"], qualifierKeys: ["time"] },
  { id: "event.discover", labels: ["发现", "找到", "discovered", "found"], subjectKinds: ["ENTITY"], objectKinds: ["ENTITY", "VALUE"], qualifierKeys: ["time", "channel"] }
];

export function findPredicateDefinition(predicateId: string): PredicateDefinition | null {
  return BUILT_IN_PREDICATES.find((predicate) => predicate.id === predicateId) ?? null;
}

export function canonicalizePredicateLabel(label: string): { predicateId: string | null; residualMeaning?: string; qualifiers?: Record<string, unknown> } {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const normalized = normalize(label);
  const matches = BUILT_IN_PREDICATES.filter((predicate) => normalize(predicate.id) === normalized ||
    predicate.labels.some((candidate) => normalize(candidate) === normalized));
  if (matches.length !== 1) {
    return { predicateId: null, residualMeaning: label };
  }

  const match = matches[0]!;
  const qualifiers: Record<string, unknown> = {};
  if (normalized.includes("地下") || normalized.includes("underground")) {
    qualifiers.spatialRelation = "UNDERGROUND";
  }
  if (normalized.includes("名义") || normalized.includes("nominal")) {
    qualifiers.authorityMode = "NOMINAL";
  }
  if (normalized.includes("真正") || normalized.includes("实际") || normalized.includes("de facto")) {
    qualifiers.controlMode = "DE_FACTO";
  }
  if (normalized.includes("私生") || normalized.includes("illegitimate")) {
    qualifiers.legitimacy = "ILLEGITIMATE";
  }

  return {
    predicateId: match.id,
    ...(Object.keys(qualifiers).length > 0 ? { qualifiers } : {})
  };
}
