import type { ArtifactKind } from "./artifacts.js";
import { NARRATIVE_BOUNDARY_KINDS, type NarrativeBoundary } from "./canon.js";
import { CONTEXT_PROFILES, type ContextProfile } from "./context.js";
import { LOGICAL_ROLES, type LogicalRole } from "./agent.js";
import type { RevisionVector } from "./runtime.js";

export const NARRATIVE_TASK_MODES = [
  "DISCUSSION",
  "RESEARCH_TO_WORKSPACE",
  "WORLD_BUILDING_STRUCTURING",
  "OUTLINE_GENERATION",
  "CHAPTER_PLANNING",
  "MANUSCRIPT_REWRITE",
  "CHAPTER_AUDIT",
  "REPLAN_AFFECTED_REGION"
] as const;

/** A formal, immutable execution boundary for one Narrative task. */
export type NarrativeTaskMode =
  (typeof NARRATIVE_TASK_MODES)[number];

/** Read-only route advice. A confirmed send still passes the normal Runtime task gates. */
export interface PiIntentPreview {
  readonly intent: "DISCUSSION" | "BOUND_TASK";
  readonly taskMode?: NarrativeTaskMode | undefined;
  readonly role?: LogicalRole | undefined;
  readonly skillName?: string | undefined;
  readonly skillVersion?: string | undefined;
  readonly summary: string;
  readonly requiresConfirmation: boolean;
}

export interface NarrativeTaskInputBinding {
  readonly snapshotIds: readonly string[];
  readonly attachmentIds?: readonly string[];
  readonly primarySnapshotId?: string | null;
  readonly sourceRevisionId?: string | null;
  readonly chapterId?: string | null;
  readonly selection?: {
    readonly snapshotId: string;
    readonly startOffset: number;
    readonly endOffset: number;
    readonly selectedTextHash: string;
  };
}

export interface NarrativeTaskTargetBinding {
  readonly surface: "MANUSCRIPT" | "DESIGN" | "PLAN" | "REVIEW";
  readonly objectType?: string;
  readonly objectId?: string;
  readonly expectedWorkingVersion?: number;
  readonly expectedContentHash?: string;
}

export interface NarrativeVisibilityPolicy {
  readonly contextProfile: ContextProfile;
  readonly narrativeBoundary: NarrativeBoundary;
  readonly povCharacterEntityId?: string | null;
  readonly allowAuthorOnlySecrets: boolean;
  readonly allowedSourceKinds: readonly (
    | "WORKING_CONTEXT"
    | "DESIGN"
    | "PLAN"
    | "CANON"
    | "KNOWLEDGE"
    | "EVIDENCE"
    | "SOURCE"
  )[];
}

export interface NarrativeTaskBinding {
  readonly taskId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly mode: NarrativeTaskMode;
  readonly role: LogicalRole;
  readonly input: NarrativeTaskInputBinding;
  readonly target?: NarrativeTaskTargetBinding | undefined;
  readonly baseRevisions: RevisionVector;
  readonly visibility: NarrativeVisibilityPolicy;
  readonly expectedArtifactKind?: ArtifactKind | undefined;
  readonly selectedSkillId?: string | null | undefined;
  readonly skillVersion?: string | null | undefined;
  readonly createdAt: number;
}

const NARRATIVE_TASK_SURFACES = ["MANUSCRIPT", "DESIGN", "PLAN", "REVIEW"] as const;
const NARRATIVE_SOURCE_KINDS = ["WORKING_CONTEXT", "DESIGN", "PLAN", "CANON", "KNOWLEDGE", "EVIDENCE", "SOURCE"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** Runtime schema guard for bindings restored from SQLite or supplied by an adapter. */
export function isNarrativeTaskBinding(value: unknown): value is NarrativeTaskBinding {
  if (!isRecord(value)) return false;
  if (typeof value.taskId !== "string" || value.taskId.length === 0) return false;
  if (typeof value.projectId !== "string" || value.projectId.length === 0) return false;
  if (typeof value.branchId !== "string" || value.branchId.length === 0) return false;
  if (!(NARRATIVE_TASK_MODES as readonly unknown[]).includes(value.mode)) return false;
  if (!(LOGICAL_ROLES as readonly unknown[]).includes(value.role)) return false;
  if (!isRecord(value.input) || !Array.isArray(value.input.snapshotIds)) return false;
  if (!value.input.snapshotIds.every((id) => typeof id === "string" && id.length > 0)) return false;
  if (value.input.attachmentIds !== undefined && (!Array.isArray(value.input.attachmentIds) ||
    !value.input.attachmentIds.every((id) => typeof id === "string" && id.length > 0))) return false;
  if (value.input.primarySnapshotId !== undefined && !isNullableString(value.input.primarySnapshotId)) return false;
  if (value.input.sourceRevisionId !== undefined && !isNullableString(value.input.sourceRevisionId)) return false;
  if (value.input.chapterId !== undefined && !isNullableString(value.input.chapterId)) return false;
  if (!isRecord(value.baseRevisions)) return false;
  for (const key of ["sourceRevisionId", "designRevisionId", "planRevisionId", "canonRevisionId"] as const) {
    if (!isNullableString(value.baseRevisions[key])) return false;
  }
  if (!isRecord(value.visibility)) return false;
  if (!(CONTEXT_PROFILES as readonly unknown[]).includes(value.visibility.contextProfile)) return false;
  if (!isRecord(value.visibility.narrativeBoundary)) return false;
  const boundaryKind = value.visibility.narrativeBoundary.kind;
  if (boundaryKind !== undefined && !(NARRATIVE_BOUNDARY_KINDS as readonly unknown[]).includes(boundaryKind)) return false;
  if (typeof value.visibility.allowAuthorOnlySecrets !== "boolean") return false;
  if (!Array.isArray(value.visibility.allowedSourceKinds) || !value.visibility.allowedSourceKinds.every((source) => (NARRATIVE_SOURCE_KINDS as readonly unknown[]).includes(source))) return false;
  if (value.target !== undefined) {
    if (!isRecord(value.target)) return false;
    if (!(NARRATIVE_TASK_SURFACES as readonly unknown[]).includes(value.target.surface)) return false;
    if (value.target.objectType !== undefined && typeof value.target.objectType !== "string") return false;
    if (value.target.objectId !== undefined && typeof value.target.objectId !== "string") return false;
    const expectedWorkingVersion = value.target.expectedWorkingVersion;
    if (expectedWorkingVersion !== undefined && (typeof expectedWorkingVersion !== "number" || !Number.isInteger(expectedWorkingVersion) || expectedWorkingVersion < 0)) return false;
    if (value.target.expectedContentHash !== undefined && typeof value.target.expectedContentHash !== "string") return false;
  }
  if (value.selectedSkillId !== undefined && !isNullableString(value.selectedSkillId)) return false;
  if (value.skillVersion !== undefined && !isNullableString(value.skillVersion)) return false;
  return value.expectedArtifactKind === undefined || typeof value.expectedArtifactKind === "string";
}
