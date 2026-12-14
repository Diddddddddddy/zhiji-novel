import {
  canonicalizePredicateLabel,
  findPredicateDefinition,
  type PredicateDefinition
} from "@narrative-os/contracts";

export interface CanonicalizePredicateRequest {
  readonly rawPredicate: string;
  readonly subjectKind?: string | undefined;
  readonly objectKind?: string | undefined;
  readonly rawText?: string | undefined;
  readonly qualifiers?: Record<string, unknown> | undefined;
  readonly customPredicates?: readonly PredicateDefinition[] | undefined;
}

export interface CanonicalizePredicateResult {
  readonly predicateId: string | null;
  readonly canonicalLabel: string;
  readonly qualifiers: Record<string, unknown>;
  readonly residualMeaning?: string | undefined;
  readonly isCustom?: boolean | undefined;
  readonly isValid: boolean;
  readonly validationErrors?: readonly string[] | undefined;
}

export class PredicateCanonicalizer {
  readonly #customPredicates: readonly PredicateDefinition[];

  constructor(customPredicates: readonly PredicateDefinition[] = []) {
    this.#customPredicates = customPredicates;
  }

  /**
   * Canonicalize an open-vocabulary predicate label into a standard ontology predicate.
   * Preserves qualifiers (spatialRelation, authorityMode, controlMode, legitimacy) and residual meaning.
   */
  canonicalize(request: CanonicalizePredicateRequest): CanonicalizePredicateResult {
    const rawPredicate = request.rawPredicate.trim();
    const rawText = request.rawText?.trim() ?? "";
    const combinedText = `${rawPredicate} ${rawText}`.trim();

    // 1. Try matching custom predicates first
    const allCustom = [...this.#customPredicates, ...(request.customPredicates ?? [])];
    const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
    const customMatches = allCustom.filter((predicate) => normalize(predicate.id) === normalize(rawPredicate) ||
      predicate.labels.some((label) => normalize(label) === normalize(rawPredicate)));
    if (new Set(customMatches.map((predicate) => predicate.id)).size > 1) {
      return { predicateId: null, canonicalLabel: rawPredicate, qualifiers: { ...(request.qualifiers ?? {}) },
        residualMeaning: rawPredicate, isValid: false, validationErrors: [`Ambiguous custom predicate '${rawPredicate}'`] };
    }
    const customMatch = customMatches[0];

    if (customMatch) {
      const mergedQualifiers: Record<string, unknown> = {
        ...(request.qualifiers ?? {})
      };
      return {
        predicateId: customMatch.id,
        canonicalLabel: customMatch.labels[0] ?? rawPredicate,
        qualifiers: mergedQualifiers,
        isCustom: true,
        isValid: true
      };
    }

    // 2. Try canonicalizing built-in predicate
    const labelResult = canonicalizePredicateLabel(rawPredicate);
    const predicateId = labelResult.predicateId;
    const def = predicateId ? findPredicateDefinition(predicateId) : null;
    const mergedQualifiers: Record<string, unknown> = { ...(labelResult.qualifiers ?? {}) };

    // Extra qualifier inference from sentence text if available
    const lowerCombined = combinedText.toLowerCase();
    if (def?.qualifierKeys.includes("spatialRelation") && (lowerCombined.includes("地下") || lowerCombined.includes("underground"))) {
      mergedQualifiers.spatialRelation = "UNDERGROUND";
    }
    if (def?.qualifierKeys.includes("authorityMode") && (lowerCombined.includes("名义") || lowerCombined.includes("nominal"))) {
      mergedQualifiers.authorityMode = "NOMINAL";
    }
    if (def?.qualifierKeys.includes("controlMode") && (lowerCombined.includes("真正") || lowerCombined.includes("实际") || lowerCombined.includes("de facto"))) {
      mergedQualifiers.controlMode = "DE_FACTO";
    }
    if (def?.qualifierKeys.includes("legitimacy") && (lowerCombined.includes("私生") || lowerCombined.includes("illegitimate"))) {
      mergedQualifiers.legitimacy = "ILLEGITIMATE";
    }

    Object.assign(mergedQualifiers, request.qualifiers ?? {});
    if (!predicateId || !def) {
      return {
        predicateId: null,
        canonicalLabel: rawPredicate,
        qualifiers: mergedQualifiers,
        residualMeaning: rawPredicate,
        isValid: false,
        validationErrors: [`Unknown predicate '${rawPredicate}'`]
      };
    }

    // 3. Validate subjectKind and objectKind if provided
    const errors: string[] = [];
    if (request.subjectKind && def.subjectKinds.length > 0 && !def.subjectKinds.includes(request.subjectKind)) {
      errors.push(`Invalid subjectKind '${request.subjectKind}' for predicate '${predicateId}' (expected one of ${def.subjectKinds.join(", ")})`);
    }
    if (request.objectKind && def.objectKinds.length > 0 && !def.objectKinds.includes(request.objectKind)) {
      errors.push(`Invalid objectKind '${request.objectKind}' for predicate '${predicateId}' (expected one of ${def.objectKinds.join(", ")})`);
    }

    return {
      predicateId,
      canonicalLabel: def.labels[0] ?? rawPredicate,
      qualifiers: mergedQualifiers,
      residualMeaning: labelResult.residualMeaning,
      isValid: errors.length === 0,
      validationErrors: errors.length > 0 ? errors : undefined
    };
  }
}
