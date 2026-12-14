import type {
  DesignArtifact,
  DesignChangeSet,
  DesignConstraint
} from "../workspace-design.js";
import {
  DESIGN_DOMAINS,
  DESIGN_CONSTRAINT_TYPES,
  DESIGN_VISIBILITY_LEVELS
} from "../workspace-design.js";

export interface DesignValidationFinding {
  readonly severity: "ERROR" | "WARNING";
  readonly code: string;
  readonly message: string;
  readonly artifactId?: string;
}

export interface MergeDesignArtifactsResult {
  readonly merged: DesignArtifact[];
  readonly errors: DesignValidationFinding[];
}

/**
 * Pure, IO-free merge of a DesignChangeSet with a base artifact collection.
 */
export function mergeDesignArtifacts(
  baseArtifacts: readonly DesignArtifact[],
  changeSet: DesignChangeSet
): MergeDesignArtifactsResult {
  const errors: DesignValidationFinding[] = [];
  const map = new Map<string, DesignArtifact>();

  for (const art of baseArtifacts) {
    map.set(art.id, art);
  }

  // 1. Process removals
  for (const remId of changeSet.removed) {
    if (!map.has(remId)) {
      errors.push({
        severity: "ERROR",
        code: "REMOVAL_TARGET_NOT_FOUND",
        message: `Cannot remove design artifact '${remId}': not found in base revision`,
        artifactId: remId
      });
    } else {
      map.delete(remId);
    }
  }

  // 2. Process updates
  for (const upd of changeSet.updated) {
    if (!map.has(upd.id)) {
      errors.push({
        severity: "ERROR",
        code: "UPDATE_TARGET_NOT_FOUND",
        message: `Cannot update design artifact '${upd.id}': not found in base revision`,
        artifactId: upd.id
      });
    }
    map.set(upd.id, upd);
  }

  // 3. Process additions
  for (const add of changeSet.added) {
    if (map.has(add.id)) {
      errors.push({
        severity: "ERROR",
        code: "DUPLICATE_ARTIFACT_ID",
        message: `Cannot add design artifact '${add.id}': ID already exists in design graph`,
        artifactId: add.id
      });
    }
    map.set(add.id, add);
  }

  return {
    merged: Array.from(map.values()),
    errors
  };
}

/**
 * Checks whether two constraint expressions or descriptions are contradictory.
 * This check is fully symmetric: swapping c1 and c2 produces the exact same result.
 */
export function areHardConstraintsConflicting(
  c1: DesignConstraint,
  c2: DesignConstraint
): { conflicting: boolean; reason?: string } {
  // Must target the same domain or target entity
  const sameTarget =
    (c1.targetDomain && c2.targetDomain && c1.targetDomain === c2.targetDomain) ||
    (c1.targetEntityId && c2.targetEntityId && c1.targetEntityId === c2.targetEntityId);

  if (!sameTarget) {
    return { conflicting: false };
  }

  // Check structured expressions (symmetric)
  if (c1.expression && c2.expression) {
    const expr1 = c1.expression.trim();
    const expr2 = c2.expression.trim();

    if (expr1 === `NOT ${expr2}` || expr2 === `NOT ${expr1}`) {
      return {
        conflicting: true,
        reason: `Logical negation conflict: '${expr1}' vs '${expr2}'`
      };
    }
  }

  // Check descriptive semantics (symmetric)
  const d1 = c1.description.toLowerCase();
  const d2 = c2.description.toLowerCase();

  const pairs: [string, string][] = [
    ["must be", "cannot be"],
    ["must survive", "must die"],
    ["must survive", "cannot survive"],
    ["required", "forbidden"],
    ["allowed", "prohibited"],
    ["enabled", "disabled"]
  ];

  for (const [pos, neg] of pairs) {
    if ((d1.includes(pos) && d2.includes(neg)) || (d2.includes(pos) && d1.includes(neg))) {
      return {
        conflicting: true,
        reason: `Contradicting semantics: '${c1.description}' vs '${c2.description}'`
      };
    }
  }

  return { conflicting: false };
}

/**
 * Validates a complete merged collection of DesignArtifacts.
 */
export function validateMergedDesignArtifacts(
  artifacts: readonly DesignArtifact[]
): DesignValidationFinding[] {
  const findings: DesignValidationFinding[] = [];
  const seenIds = new Set<string>();

  for (const artifact of artifacts) {
    // ID check
    if (!artifact.id || artifact.id.trim().length === 0) {
      findings.push({
        severity: "ERROR",
        code: "INVALID_ARTIFACT_ID",
        message: "Design artifact must have a valid non-empty ID"
      });
    } else if (seenIds.has(artifact.id)) {
      findings.push({
        severity: "ERROR",
        code: "DUPLICATE_ARTIFACT_ID",
        message: `Duplicate artifact ID '${artifact.id}' found in design graph`,
        artifactId: artifact.id
      });
    } else {
      seenIds.add(artifact.id);
    }

    // Domain check
    if (!DESIGN_DOMAINS.includes(artifact.domain as any)) {
      findings.push({
        severity: "ERROR",
        code: "INVALID_DOMAIN",
        message: `Invalid domain '${artifact.domain}'. Must be one of: ${DESIGN_DOMAINS.join(", ")}`,
        artifactId: artifact.id
      });
    }

    // Name check
    if (!artifact.name || artifact.name.trim().length === 0) {
      findings.push({
        severity: "ERROR",
        code: "EMPTY_NAME",
        message: `Design artifact '${artifact.id}' has empty name`,
        artifactId: artifact.id
      });
    }

    // Constraints check
    for (const constraint of artifact.constraints ?? []) {
      if (!DESIGN_CONSTRAINT_TYPES.includes(constraint.type as any)) {
        findings.push({
          severity: "ERROR",
          code: "INVALID_CONSTRAINT_TYPE",
          message: `Constraint in artifact '${artifact.id}' has invalid type '${constraint.type}'`,
          artifactId: artifact.id
        });
      }
      if (!constraint.description || constraint.description.trim().length === 0) {
        findings.push({
          severity: "ERROR",
          code: "EMPTY_CONSTRAINT_DESC",
          message: `Constraint in artifact '${artifact.id}' has empty description`,
          artifactId: artifact.id
        });
      }
    }

    // Secret metadata check
    if (artifact.secretMetadata) {
      const secret = artifact.secretMetadata;
      if (!DESIGN_VISIBILITY_LEVELS.includes(secret.visibilityLevel as any)) {
        findings.push({
          severity: "ERROR",
          code: "INVALID_VISIBILITY_LEVEL",
          message: `Secret metadata in artifact '${artifact.id}' has invalid visibilityLevel '${secret.visibilityLevel}'`,
          artifactId: artifact.id
        });
      }
      if (secret.visibilityLevel === "ROLE_SCOPED" && (!secret.allowedRoles || secret.allowedRoles.length === 0)) {
        findings.push({
          severity: "ERROR",
          code: "MISSING_ALLOWED_ROLES",
          message: `Secret with ROLE_SCOPED visibility in artifact '${artifact.id}' must specify at least one allowed role`,
          artifactId: artifact.id
        });
      }
    }
  }

  // Cross-artifact hard constraint conflict detection (order-independent)
  const hardConstraints: { artifactId: string; constraint: DesignConstraint }[] = [];
  for (const a of artifacts) {
    for (const c of a.constraints ?? []) {
      if (c.type === "HARD_CONSTRAINT") {
        hardConstraints.push({ artifactId: a.id, constraint: c });
      }
    }
  }

  for (let i = 0; i < hardConstraints.length; i++) {
    for (let j = i + 1; j < hardConstraints.length; j++) {
      const c1 = hardConstraints[i]!;
      const c2 = hardConstraints[j]!;
      const check = areHardConstraintsConflicting(c1.constraint, c2.constraint);
      if (check.conflicting) {
        findings.push({
          severity: "ERROR",
          code: "CONTRADICTING_HARD_CONSTRAINTS",
          message: `Conflicting hard constraints found: ${check.reason}`,
          artifactId: c1.artifactId
        });
      }
    }
  }

  return findings;
}
