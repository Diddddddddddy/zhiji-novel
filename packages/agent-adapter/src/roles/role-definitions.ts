import type {
  ContextProfile,
  LogicalRole,
  AgentExecutionMode,
  NarrativeAgentOperationType,
  RoleOutput,
  ToolCapability
} from "@narrative-os/contracts";
import { ROLE_OVERLAYS } from "../prompts/prompt-composer.js";

export interface RoleDefinition {
  readonly role: LogicalRole;
  readonly defaultContextProfile: ContextProfile;
  readonly capabilities: readonly ToolCapability[];
  readonly toolAllowlist: readonly string[];
  readonly expectedOutputType: string;
  readonly outputKind: RoleOutput["kind"];
  readonly overlayText: string;
  readonly supportedExecutionModes: readonly AgentExecutionMode[];
  readonly supportedOperationTypes: readonly NarrativeAgentOperationType[];
}

export const ROLE_DEFINITIONS: Record<LogicalRole, RoleDefinition> = {
  RESEARCHER: {
    role: "RESEARCHER",
    defaultContextProfile: "RESEARCH",
    capabilities: ["common:read", "workspace:read", "workspace:write"],
    toolAllowlist: [
      "narrative_current",
      "narrative_explore",
      "source_read",
      "entity_read",
      "evidence_read",
      "workspace_read",
      "workspace_create",
      "wiki_search",
      "wiki_read",
      "chapter_digest_read",
      "wiki_thread_read",
      "chapter_blast_radius"
    ],
    expectedOutputType: "WorkspaceArtifact / ResearchArtifact",
    outputKind: "RESEARCH_ARTIFACT",
    overlayText: ROLE_OVERLAYS.RESEARCHER
    , supportedExecutionModes: ["ANALYSIS"], supportedOperationTypes: ["RESEARCHER_RESEARCH_TO_WORKSPACE"]
  },

  ARCHITECT: {
    role: "ARCHITECT",
    defaultContextProfile: "ARCHITECT",
    capabilities: ["common:read", "workspace:read", "design:read", "design:propose", "review:read"],
    toolAllowlist: [
      "narrative_current",
      "narrative_explore",
      "source_read",
      "entity_read",
      "evidence_read",
      "workspace_read",
      "design_read",
      "design_propose_change",
      "impact_preview",
      "wiki_search",
      "wiki_read",
      "chapter_digest_read",
      "wiki_thread_read",
      "chapter_blast_radius"
    ],
    expectedOutputType: "DesignProposal",
    outputKind: "DESIGN_PROPOSAL",
    overlayText: ROLE_OVERLAYS.ARCHITECT
    , supportedExecutionModes: ["STRUCTURED_PROPOSAL", "ANALYSIS"], supportedOperationTypes: ["ARCHITECT_PROPOSE_DESIGN_CHANGE", "ARCHITECT_ANALYZE_DESIGN_CONFLICT"]
  },

  PLANNER: {
    role: "PLANNER",
    defaultContextProfile: "PLANNER",
    capabilities: ["common:read", "plan:read", "plan:propose"],
    toolAllowlist: [
      "narrative_current",
      "narrative_explore",
      "source_read",
      "entity_read",
      "evidence_read",
      "plan_read",
      "plan_propose_change",
      "alternative_replan_propose",
      "wiki_search",
      "wiki_read",
      "chapter_digest_read",
      "wiki_thread_read",
      "chapter_blast_radius"
    ],
    expectedOutputType: "PlanProposal / ReplanProposal",
    outputKind: "PLAN_PROPOSAL",
    overlayText: ROLE_OVERLAYS.PLANNER
    , supportedExecutionModes: ["STRUCTURED_PROPOSAL"], supportedOperationTypes: ["PLANNER_PROPOSE_PLAN_CHANGE", "PLANNER_PROPOSE_CHAPTER_CONTRACT", "PLANNER_REPLAN_AFFECTED_REGION"]
  },

  WRITER: {
    role: "WRITER",
    defaultContextProfile: "WRITER",
    capabilities: ["common:read", "manuscript:read", "manuscript:write"],
    toolAllowlist: [
      "narrative_current",
      "narrative_explore",
      "source_read",
      "entity_read",
      "evidence_read",
      "manuscript_read",
      "manuscript_patch_propose",
      "wiki_search",
      "wiki_read",
      "chapter_digest_read",
      "wiki_thread_read"
    ],
    expectedOutputType: "TextCandidate",
    outputKind: "TEXT_CANDIDATE",
    overlayText: ROLE_OVERLAYS.WRITER
    , supportedExecutionModes: ["TEXT_DRAFT"], supportedOperationTypes: ["WRITER_CONTINUE_CHAPTER", "WRITER_REWRITE_SELECTION", "WRITER_EXPAND_BEAT"]
  },

  EXTRACTOR: {
    role: "EXTRACTOR",
    defaultContextProfile: "EXTRACTOR",
    capabilities: ["common:read", "manuscript:read", "review:read", "review:propose"],
    toolAllowlist: [
      "narrative_current",
      "narrative_explore",
      "source_read",
      "entity_read",
      "evidence_read",
      "manuscript_read",
      "candidate_bundle_create",
      "finding_create",
      "wiki_search",
      "wiki_read",
      "chapter_digest_read",
      "wiki_thread_read"
    ],
    expectedOutputType: "Candidate / Finding",
    outputKind: "EXTRACTION_CANDIDATE",
    overlayText: ROLE_OVERLAYS.EXTRACTOR
    , supportedExecutionModes: ["ANALYSIS"], supportedOperationTypes: []
  },

  CRITIC: {
    role: "CRITIC",
    defaultContextProfile: "CRITIC",
    capabilities: ["common:read", "review:read", "review:propose", "manuscript:read", "design:read", "plan:read"],
    toolAllowlist: [
      "narrative_current",
      "narrative_explore",
      "source_read",
      "entity_read",
      "evidence_read",
      "manuscript_read",
      "leak_evaluate",
      "finding_create",
      "impact_preview",
      "wiki_search",
      "wiki_read",
      "chapter_digest_read",
      "wiki_thread_read",
      "chapter_blast_radius"
    ],
    expectedOutputType: "ReviewFinding",
    outputKind: "REVIEW_FINDING",
    overlayText: ROLE_OVERLAYS.CRITIC
    , supportedExecutionModes: ["REVIEW"], supportedOperationTypes: ["CRITIC_REVIEW_CHAPTER"]
  },

  REVISION_ANALYST: {
    role: "REVISION_ANALYST",
    defaultContextProfile: "REVISION",
    capabilities: ["common:read", "review:read", "review:propose", "manuscript:read", "design:read", "plan:read"],
    toolAllowlist: [
      "narrative_current",
      "narrative_explore",
      "source_read",
      "entity_read",
      "evidence_read",
      "leak_evaluate",
      "impact_preview",
      "revision_proposal_create",
      "wiki_search",
      "wiki_read",
      "chapter_digest_read",
      "wiki_thread_read",
      "chapter_blast_radius"
    ],
    expectedOutputType: "RevisionProposal",
    outputKind: "REVISION_PROPOSAL",
    overlayText: ROLE_OVERLAYS.REVISION_ANALYST
    , supportedExecutionModes: ["ANALYSIS", "STRUCTURED_PROPOSAL"], supportedOperationTypes: ["REVISION_ANALYST_RETCON_ANALYSIS", "REVISION_ANALYST_PROPOSE_REPAIR"]
  },

  DIRECTOR_ROUTER: {
    role: "DIRECTOR_ROUTER",
    defaultContextProfile: "RESEARCH",
    capabilities: ["common:read", "director:route"],
    toolAllowlist: [
      "narrative_explore",
      "routing_decision_create"
    ],
    expectedOutputType: "RoutingDecision / NextTask",
    outputKind: "ROUTING_DECISION",
    overlayText: ROLE_OVERLAYS.DIRECTOR_ROUTER
    , supportedExecutionModes: ["ROUTING"], supportedOperationTypes: []
  }
};

export function getRoleDefinition(role: LogicalRole): RoleDefinition {
  const def = ROLE_DEFINITIONS[role];
  if (!def) {
    throw new Error(`Unknown logical role: ${role}`);
  }
  return def;
}

export function getAllRoleDefinitions(): readonly RoleDefinition[] {
  return Object.values(ROLE_DEFINITIONS);
}
