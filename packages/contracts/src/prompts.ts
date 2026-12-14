import type { Actor, LogicalRole } from "./index.js";

/** Runtime-owned prompt configuration. It is deliberately not Narrative Authority. */
export type PromptLayerKind =
  | "BASE_SYSTEM"
  | "ROLE_OVERLAY"
  | "RUNTIME_INJECTION_TEMPLATE"
  | "TASK_TEMPLATE"
  | "STYLE_PRESET";

export type PromptRevisionStatus = "DRAFT" | "ACTIVE" | "ARCHIVED";

export interface PromptDefinition {
  readonly promptKey: string;
  readonly layerKind: PromptLayerKind;
  readonly role?: LogicalRole | null | undefined;
  readonly displayName: string;
  readonly requiredVariables: readonly string[];
}

export interface PromptRevision {
  readonly promptRevisionId: string;
  readonly promptKey: string;
  readonly layerKind: PromptLayerKind;
  readonly role?: LogicalRole | null | undefined;
  readonly version: number;
  readonly content: string;
  readonly status: PromptRevisionStatus;
  readonly parentRevisionId?: string | null | undefined;
  readonly digest: string;
  readonly requiredVariables: readonly string[];
  readonly createdBy: Actor;
  readonly createdAt: number;
}

export interface PromptBundleRef {
  readonly baseRevisionId: string;
  readonly roleRevisionId: string;
  readonly runtimeTemplateRevisionId: string;
  readonly taskTemplateRevisionId?: string | null | undefined;
  readonly stylePresetRevisionId?: string | null | undefined;
}

export interface OperationProvenanceView {
  readonly operationId: string;
  readonly modelProfileId: string | null;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly promptBundle: PromptBundleRef | null;
  readonly promptDigest: string | null;
  readonly contextFingerprint: string | null;
  readonly createdAt: number;
}

export interface ResolvedPromptBundle {
  readonly ref: PromptBundleRef;
  readonly base: PromptRevision;
  readonly role: PromptRevision;
  readonly runtimeTemplate: PromptRevision;
  readonly taskTemplate?: PromptRevision | null | undefined;
  readonly stylePreset?: PromptRevision | null | undefined;
  readonly digest: string;
}

