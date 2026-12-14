/**
 * Development-only test console protocol.
 *
 * This module is an independent subpath export. It is intentionally NOT
 * re-exported from the business contracts index: the dev test host and the
 * devtools UI are the only consumers, and no story command or Canon signature
 * may depend on these types.
 */
export const DEV_TESTING_SCHEMA_VERSION = "dev-testing-v1" as const;

export const TEST_MODES = [
  "FIXTURE",
  "BROWSER_FIXTURE",
  "BROWSER_MODEL",
  "MODEL_EVALUATION",
  "COMPONENT_REPLAY",
  "MANUAL",
  "DESKTOP",
  "STATIC"
] as const;
export type TestMode = (typeof TEST_MODES)[number];

export const RUNNER_KINDS = [
  "VITEST",
  "PLAYWRIGHT",
  "SEMANTIC",
  "REPLAY",
  "MANUAL",
  "DESKTOP",
  "COMMAND"
] as const;
export type RunnerKind = (typeof RUNNER_KINDS)[number];

export const EXECUTION_STATES = [
  "QUEUED",
  "PREPARING",
  "RUNNING",
  "FINALIZING",
  "FINISHED",
  "CANCELLING",
  "CANCELLED",
  "INTERRUPTED"
] as const;
export type ExecutionState = (typeof EXECUTION_STATES)[number];

export const VERDICTS = [
  "PASS",
  "FAIL",
  "PARTIAL",
  "INCONCLUSIVE",
  "ENVIRONMENT_ERROR",
  "NOT_TESTED"
] as const;
export type Verdict = (typeof VERDICTS)[number];

export const FAILURE_CLASSES = [
  "PRECONDITION",
  "ENVIRONMENT",
  "ASSERTION",
  "PROTOCOL",
  "TIMEOUT",
  "PARSER",
  "INTERRUPTION"
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export const DISCOVERY_STATUSES = [
  "REGISTERED",
  "UNREGISTERED",
  "UNAVAILABLE",
  "IGNORED_LOCAL_SOURCE",
  "DISCOVERY_ERROR"
] as const;
export type DiscoveryStatus = (typeof DISCOVERY_STATUSES)[number];

export const LINK_BASES = ["EXPLICIT_ID", "SCOPED_QUERY", "UNAVAILABLE"] as const;
export type LinkBasis = (typeof LINK_BASES)[number];

export interface TestSelector {
  readonly kind: "FILE" | "TEST_ID" | "PROJECT";
  readonly value: string;
}

export interface Prerequisite {
  readonly kind:
    | "DATASET"
    | "DATA_DIR"
    | "MODEL_PROFILE"
    | "CREDENTIAL"
    | "PORT"
    | "EXECUTABLE"
    | "ENVIRONMENT"
    | "MANUAL"
    | "DESKTOP";
  readonly description: string;
  readonly required: boolean;
}

export interface ParameterField {
  readonly name: string;
  readonly type: "string" | "number" | "boolean" | "enum";
  readonly required: boolean;
  readonly description: string;
  readonly values?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
}

export interface ParameterSchema {
  readonly fields: readonly ParameterField[];
}

export interface EvidenceRequirement {
  readonly kind:
    | "RESULT_JSON"
    | "ASSERTION"
    | "SCREENSHOT"
    | "TRACE"
    | "LOG"
    | "REQUEST_RESPONSE"
    | "PI_SESSION"
    | "SNAPSHOT"
    | "DECISION"
    | "MANUAL_NOTE";
  readonly description: string;
  readonly required: boolean;
}

export interface CoverageStep {
  readonly stepId: string;
  readonly description: string;
  readonly asserted: boolean;
}

export interface TestCommand {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string | null;
}

export interface TestDefinition {
  readonly suiteId: string;
  readonly version: string;
  readonly title: string;
  readonly purpose: string;
  readonly moduleIds: readonly string[];
  readonly flowId: string | null;
  readonly leafRefs: readonly string[];
  readonly runner: RunnerKind;
  readonly runnerId: string;
  readonly supportedModes: readonly TestMode[];
  readonly selectors: readonly TestSelector[];
  readonly prerequisites: readonly Prerequisite[];
  readonly parameterSchema: ParameterSchema;
  readonly expectedEvidence: readonly EvidenceRequirement[];
  readonly coverageSteps: readonly CoverageStep[];
  readonly command: TestCommand | null;
  readonly adapterOptions: Readonly<Record<string, string | number | boolean | null>>;
}

export interface CatalogModule {
  readonly moduleId: string;
  readonly title: string;
  readonly leafRefs: readonly string[];
  readonly dimensions: readonly string[];
  readonly flowIds: readonly string[];
  readonly gaps: readonly string[];
}

export interface CatalogPreset {
  readonly presetId: string;
  readonly title: string;
  readonly description: string;
  readonly suiteIds: readonly string[];
  readonly mode: TestMode;
  readonly excludesRealModel: boolean;
}

export interface RunnerIdentity {
  readonly runnerId: string;
  readonly kind: RunnerKind;
  readonly label: string;
  readonly version: string;
  readonly configPath: string;
  readonly project: string;
}

export interface DiscoveredCase {
  readonly testId: string;
  readonly caseId: string;
  readonly suiteId: string | null;
  readonly runnerId: string;
  readonly project: string;
  readonly file: string;
  readonly name: string;
}

export interface DiscoveredFile {
  readonly runnerId: string;
  readonly file: string;
  readonly status: DiscoveryStatus;
  readonly suiteIds: readonly string[];
  readonly ignoredByGit: boolean;
  readonly caseCount: number;
  readonly caseDiscovery: "RUNNER" | "UNAVAILABLE";
  readonly reason: string | null;
}

export interface CatalogResponse {
  readonly schemaVersion: string;
  readonly generatedAt: string;
  readonly registryVersion: string;
  readonly modules: readonly CatalogModule[];
  readonly suites: readonly TestDefinition[];
  readonly presets: readonly CatalogPreset[];
  readonly runners: readonly RunnerIdentity[];
  readonly discoveredFiles: readonly DiscoveredFile[];
  readonly discoveredCases: readonly DiscoveredCase[];
  readonly discoveryErrors: readonly { readonly runnerId: string; readonly message: string }[];
  readonly counts: {
    readonly suites: number;
    readonly discoveredFiles: number;
    readonly discoveredCases: number;
    readonly registeredFiles: number;
    readonly unregisteredFiles: number;
    readonly unavailableFiles: number;
    readonly ignoredLocalFiles: number;
  };
}

export interface SourceIdentity {
  readonly gitHead: string | null;
  readonly dirty: boolean | null;
  readonly sourceFingerprint: string | null;
  readonly registryVersion: string;
  readonly runnerVersions: Readonly<Record<string, string>>;
  readonly piVersion: string | null;
  readonly recipeVersion: string | null;
  readonly scorerVersion: string | null;
  readonly datasetIdentity: string | null;
  readonly unknown: readonly string[];
}

export interface PlanSelection {
  readonly suiteIds: readonly string[];
  readonly caseIds?: readonly string[];
  readonly mode: TestMode;
  readonly sourceId?: string;
  readonly dataSourceId?: string;
  readonly modelProfileId?: string;
  readonly datasetId?: string;
  readonly maxCases?: number;
  readonly maxCalls?: number;
  readonly timeoutMs?: number;
  readonly retainEvidence?: boolean;
}

export interface PlanBudget {
  readonly maxCases: number;
  readonly maxCalls: number;
  readonly estimatedTokens: number | null;
  readonly estimatedCost: { readonly status: "KNOWN" | "UNKNOWN"; readonly amount: number | null; readonly currency: string | null };
}

export interface PlanStep {
  readonly stepId: string;
  readonly title: string;
  readonly runner: RunnerKind;
  readonly realModel: boolean;
  readonly expectedArtifacts: readonly string[];
  readonly prerequisites: readonly Prerequisite[];
}

export interface TestPlan {
  readonly schemaVersion: string;
  readonly planId: string;
  readonly createdAt: string;
  readonly selection: PlanSelection;
  readonly sourceIdentity: SourceIdentity;
  readonly suiteIds: readonly string[];
  readonly caseIds: readonly string[];
  readonly steps: readonly PlanStep[];
  readonly prerequisites: readonly Prerequisite[];
  readonly budget: PlanBudget;
  readonly expectedEvidence: readonly string[];
  readonly warnings: readonly string[];
  readonly executable: boolean;
  readonly blockedReasons: readonly string[];
}

export interface RunProvenance {
  readonly hostId: string;
  readonly requestId: string | null;
  readonly origin: "HOST" | "IMPORTED";
  readonly importedFrom: string | null;
  readonly parserVersion: string | null;
}

export interface ResultCounts {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly notRun: number;
  readonly inconclusive: number;
  readonly environmentErrors: number;
  readonly denominator: number;
}

export interface EnvironmentRef {
  readonly environmentId: string;
  readonly dataDir: string;
  readonly sourceDataDir: string | null;
  readonly sharedByCaseIds: readonly string[];
  readonly createdAt: string;
}

export interface TestRun {
  readonly schemaVersion: string;
  readonly runId: string;
  readonly title: string;
  readonly parentRunId: string | null;
  readonly sourceRunId: string | null;
  readonly planId: string;
  readonly origin: "HOST" | "IMPORTED";
  readonly mode: TestMode;
  readonly executionState: ExecutionState;
  readonly verdict: Verdict | null;
  readonly failureClass: FailureClass | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly sourceIdentity: SourceIdentity;
  readonly environmentRefs: readonly EnvironmentRef[];
  readonly provenance: RunProvenance;
  readonly counts: ResultCounts;
  readonly evidenceRefs: readonly string[];
  readonly caseIds: readonly string[];
  readonly warnings: readonly string[];
}

export interface AssertionResult {
  readonly assertionId: string;
  readonly title: string;
  readonly status: "PASS" | "FAIL" | "SKIP" | "NOT_RUN";
  readonly message: string | null;
}

export interface CorrelationRef {
  readonly kind:
    | "PROJECT"
    | "BRANCH"
    | "CHAPTER"
    | "PI_SESSION"
    | "PI_TASK"
    | "OPERATION"
    | "SNAPSHOT"
    | "ARTIFACT"
    | "APPLY_ATTEMPT"
    | "AUDIT_RUN"
    | "CANDIDATE"
    | "KNOWLEDGE_DECISION"
    | "REVIEW_ITEM"
    | "REVIEW_DECISION"
    | "SOURCE_REVISION"
    | "PROPOSAL"
    | "CANON_REVISION"
    | "CANON_EVENT"
    | "EVIDENCE_ANCHOR";
  readonly id: string;
  readonly label: string;
  readonly linkBasis: LinkBasis;
  readonly scope: { readonly projectId: string | null; readonly branchId: string | null; readonly chapterId: string | null } | null;
  readonly artifactId: string | null;
  readonly detail: string | null;
}

export interface CaseResult {
  readonly caseId: string;
  readonly testId: string;
  readonly suiteId: string;
  readonly title: string;
  readonly executionState: ExecutionState;
  readonly verdict: Verdict;
  readonly exitCode: number | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly durationMs: number | null;
  readonly assertions: readonly AssertionResult[];
  readonly skippedReasons: readonly string[];
  readonly failureClass: FailureClass | null;
  readonly requiredEvidenceComplete: boolean;
  readonly correlations: readonly CorrelationRef[];
  readonly rawReportRefs: readonly string[];
  readonly evidenceRefs: readonly string[];
  readonly summary: string | null;
}

export interface CaseDetailResponse {
  readonly run: TestRun;
  readonly result: CaseResult;
  readonly evidence: readonly ArtifactRef[];
  readonly piSessions: readonly PiSessionSummary[];
  readonly decisions: readonly DecisionSummary[];
  readonly workspaceChanges: readonly WorkspaceChange[];
  readonly sourceExtraction: SourceExtractionView | null;
}

export interface ArtifactRef {
  readonly artifactId: string;
  readonly label: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly root: string;
  readonly relativePath: string;
  readonly redacted: boolean;
}

export interface PiSessionSummary {
  readonly sessionId: string;
  readonly title: string | null;
  readonly sourcePath: string;
  readonly artifactId: string;
  readonly projectId: string | null;
  readonly branchId: string | null;
  readonly taskId: string | null;
  readonly entryCount: number;
  readonly leaves: readonly string[];
  readonly parseStatus: "PARSED" | "PARTIAL" | "UNKNOWN_FORMAT";
  readonly version: number | null;
}

export interface PiEntryView {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly timestamp: string | null;
  readonly role: string | null;
  readonly text: string | null;
  readonly toolName: string | null;
  readonly isError: boolean;
  readonly raw: unknown;
}

export interface PiBranchView {
  readonly sessionId: string;
  readonly leafId: string;
  readonly entries: readonly PiEntryView[];
}

export interface DecisionSummary {
  readonly decisionId: string;
  readonly candidateId: string | null;
  readonly outcome: string;
  readonly projectId: string | null;
  readonly branchId: string | null;
  readonly actor: string | null;
  readonly createdAt: string | null;
  readonly linkBasis: LinkBasis;
  readonly summary: string;
}

export interface WorkspaceChange {
  readonly snapshotId: string;
  readonly surface: string;
  readonly workingVersion: number | null;
  readonly contentHash: string | null;
  readonly createdAt: string;
  readonly summary: string;
}

export interface SourceExtractionView {
  readonly mode: "GOLD" | "MODEL" | "FIXTURE";
  readonly goldArtifactId: string | null;
  readonly candidateArtifactId: string | null;
  readonly metrics: Readonly<Record<string, number | null>>;
  readonly notes: readonly string[];
}

export interface RunEvent {
  readonly seq: number;
  readonly runId: string;
  readonly type:
    | "RUN_CREATED"
    | "STAGE_STARTED"
    | "STAGE_FINISHED"
    | "CASE_RESULT"
    | "OUTPUT"
    | "MODEL_USAGE"
    | "CORRELATION"
    | "SOURCE_CHANGED"
    | "CANCEL_REQUESTED"
    | "RUN_FINISHED";
  readonly at: string;
  readonly stage: string | null;
  readonly caseId: string | null;
  readonly message: string | null;
  readonly payload: Readonly<Record<string, unknown>> | null;
}

export interface RegisteredSource {
  readonly sourceId: string;
  readonly kind: "HISTORY" | "FIXTURE" | "DATASET" | "MODEL_PROFILE";
  readonly title: string;
  readonly path: string;
  readonly readOnly: boolean;
  readonly format: string;
  readonly parserVersion: string;
  readonly importedAt: string | null;
  readonly runIds: readonly string[];
  readonly available: boolean;
  readonly unavailableReason: string | null;
}

export interface RunComparison {
  readonly comparisonId: string;
  readonly baseRunId: string;
  readonly targetRunId: string;
  readonly comparable: boolean;
  readonly reasons: readonly string[];
  readonly configDiffs: readonly { readonly field: string; readonly base: string | null; readonly target: string | null }[];
  readonly caseDiffs: readonly {
    readonly caseId: string;
    readonly testId: string;
    readonly baseVerdict: Verdict | null;
    readonly targetVerdict: Verdict | null;
    readonly changed: boolean;
    readonly note: string | null;
  }[];
  readonly metricDiffs: readonly {
    readonly caseId: string;
    readonly channel: string;
    readonly kind: "STRICT" | "SUPPORTED" | "EVIDENCE" | "ASSERTION" | "ENTITY_LINKING" | "OTHER";
    readonly base: number | null;
    readonly target: number | null;
    readonly delta: number | null;
    readonly status: "COMPARABLE" | "MISSING" | "N/A";
  }[];
  readonly aggregate: { readonly base: ResultCounts; readonly target: ResultCounts };
}

export interface DevTestWorkspace {
  readonly workspaceId: string;
  readonly runId: string;
  readonly caseId: string;
  readonly childRunId: string;
  readonly dataDir: string;
  readonly state: "CREATED" | "RUNNING" | "INTERRUPTED" | "FINISHED" | "FAILED";
  readonly endpoints: { readonly runtimeUrl: string | null; readonly studioUrl: string | null };
  readonly steps: readonly { readonly stepId: string; readonly title: string; readonly status: "PASS" | "FAIL" | "NOT_TESTED" | "INCONCLUSIVE"; readonly note: string; readonly actor: string | null; readonly at: string | null }[];
  readonly createdAt: string;
  readonly finishedAt: string | null;
  readonly disconnects: readonly { readonly at: string; readonly actor: string }[];
}

export interface ApiError {
  readonly error: { readonly code: string; readonly message: string; readonly details?: unknown };
}
