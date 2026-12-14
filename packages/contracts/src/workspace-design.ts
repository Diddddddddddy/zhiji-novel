import type { Actor, NarrativeScope, ProjectBranch } from "./index.js";

export const WORKSPACE_ARTIFACT_TYPES = [
  "IDEA",
  "JOURNAL",
  "RESEARCH",
  "HYPOTHESIS",
  "DESIGN_CANDIDATE",
  "PLAN_ALTERNATIVE",
  "SIMULATION",
  "CRITIC_NOTE",
  "AUTHOR_NOTE",
  "REJECTED_IDEA",
  "CUSTOM"
] as const;
export type WorkspaceArtifactType = (typeof WORKSPACE_ARTIFACT_TYPES)[number];

export const WORKSPACE_LIFECYCLE_STATES = [
  "DRAFT",
  "ACTIVE",
  "PROMOTED",
  "REJECTED",
  "ARCHIVED",
  "SUPERSEDED"
] as const;
export type WorkspaceLifecycleState = (typeof WORKSPACE_LIFECYCLE_STATES)[number];

export interface ResearchSourceInfo {
  readonly source: string;
  readonly claim: string;
  readonly reliabilityNote?: string;
  readonly authorAnnotation?: string;
}

export interface WorkspaceArtifact {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly type: WorkspaceArtifactType;
  readonly title: string;
  readonly content: string;
  readonly state: WorkspaceLifecycleState;
  readonly tags: readonly string[];
  readonly entityReferences: readonly string[];
  readonly researchSource?: ResearchSourceInfo;
  readonly rejectionReason?: string;
  readonly origin: Actor;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateWorkspaceArtifactInput {
  readonly id?: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly type: WorkspaceArtifactType;
  readonly title: string;
  readonly content: string;
  readonly state?: WorkspaceLifecycleState;
  readonly tags?: string[];
  readonly entityReferences?: string[];
  readonly researchSource?: ResearchSourceInfo;
  readonly actor: Actor;
  readonly operationId: string;
}

export interface UpdateWorkspaceArtifactInput {
  readonly id: string;
  readonly title?: string;
  readonly content?: string;
  readonly tags?: string[];
  readonly entityReferences?: string[];
  readonly researchSource?: ResearchSourceInfo;
  readonly state?: WorkspaceLifecycleState;
  readonly actor: Actor;
  readonly operationId: string;
}

export interface RejectWorkspaceArtifactInput {
  readonly id: string;
  readonly reason: string;
  readonly actor: Actor;
  readonly operationId: string;
}

export interface ArchiveWorkspaceArtifactInput {
  readonly id: string;
  readonly actor: Actor;
  readonly operationId: string;
}

export interface WorkspaceRelation {
  readonly id: string;
  readonly fromArtifactId: string;
  readonly toArtifactId: string;
  readonly relationType: string;
  readonly createdAt: number;
}

export interface PromotionProposal {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly sourceArtifactIds: readonly string[];
  readonly targetDomain: "DESIGN" | "PLAN";
  readonly proposedPayload: unknown;
  readonly validationStatus: "PENDING" | "VALID" | "INVALID";
  readonly validationFindings?: readonly unknown[];
  readonly authorDecisionId?: string;
  readonly actor: Actor;
  readonly operationId: string;
  readonly createdAt: number;
}

export interface CreatePromotionProposalInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly sourceArtifactIds: string[];
  readonly targetDomain: "DESIGN" | "PLAN";
  readonly proposedPayload: unknown;
  readonly actor: Actor;
  readonly operationId: string;
}

export const DESIGN_DOMAINS = [
  "CHARACTER",
  "WORLD",
  "WORLD_RULE",
  "LOCATION",
  "FACTION_ORGANIZATION",
  "ITEM",
  "SECRET",
  "RELATIONSHIP",
  "POWER_MAGIC_SYSTEM",
  "CULTURE_SOCIETY",
  "CUSTOM"
] as const;
export type DesignDomain = (typeof DESIGN_DOMAINS)[number];

export const DESIGN_CONSTRAINT_TYPES = ["HARD_CONSTRAINT", "SOFT_PREFERENCE"] as const;
export type DesignConstraintType = (typeof DESIGN_CONSTRAINT_TYPES)[number];

export interface DesignConstraint {
  readonly id: string;
  readonly type: DesignConstraintType;
  readonly description: string;
  readonly expression?: string;
  readonly targetDomain: DesignDomain;
  readonly targetEntityId?: string;
}

export const DESIGN_VISIBILITY_LEVELS = ["AUTHOR_ONLY", "ROLE_SCOPED", "PUBLIC_REVEALED"] as const;
export type DesignVisibilityLevel = (typeof DESIGN_VISIBILITY_LEVELS)[number];

export interface DesignSecretMetadata {
  /** Explicit stable proposition association; never inferred from a display name. */
  readonly propositionId?: string;
  readonly secretId: string;
  readonly ownerEntityId?: string;
  readonly visibilityLevel: DesignVisibilityLevel;
  readonly allowedRoles: readonly string[];
  readonly revealedAtChapterId?: string;
  readonly safeBehaviorPrompt?: string;
}

export interface DesignArtifact {
  readonly id: string;
  readonly domain: DesignDomain;
  readonly entityId?: string;
  readonly name: string;
  readonly naturalLanguageDesc: string;
  readonly structuredPayload: Record<string, unknown>;
  readonly constraints: readonly DesignConstraint[];
  readonly secretMetadata?: DesignSecretMetadata;
}

export interface DesignChangeSet {
  readonly baseRevisionId: string | null;
  readonly added: readonly DesignArtifact[];
  readonly updated: readonly DesignArtifact[];
  readonly removed: readonly string[];
}

export interface DesignRevision {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly revisionNumber: number;
  readonly parentRevisionId: string | null;
  readonly artifacts: readonly DesignArtifact[];
  readonly actor: Actor;
  readonly operationId: string;
  readonly createdAt: number;
  readonly isCurrentAccepted: boolean;
}

export interface DesignProposal {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly baseRevisionId: string | null;
  readonly changeSet: DesignChangeSet;
  readonly actor: Actor;
  readonly operationId: string;
  readonly status: "PROPOSED" | "ACCEPTED" | "REJECTED";
  readonly createdAt: number;
}

export interface ProposeDesignChangeInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly baseRevisionId: string | null;
  readonly changeSet: DesignChangeSet;
  readonly actor: Actor;
  readonly operationId: string;
}

export interface AcceptDesignProposalInput {
  readonly proposalId: string;
  readonly actor: Actor;
  readonly operationId: string;
  readonly expectedCurrentRevisionId: string | null;
}
