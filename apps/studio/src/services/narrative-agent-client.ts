import { narrativeOsClient } from './narrative-os-client'
import type { NarrativeAgentOperationType, ProjectBranch } from '@narrative-os/studio/http'

type AgentInput = { scope: ProjectBranch; chapterId: string; task: string; modelProfileId?: string }
const execute = (operationType: NarrativeAgentOperationType, role: 'WRITER' | 'ARCHITECT' | 'PLANNER' | 'CRITIC' | 'REVISION_ANALYST' | 'RESEARCHER', executionMode: 'TEXT_DRAFT' | 'STRUCTURED_PROPOSAL' | 'REVIEW' | 'ANALYSIS', input: AgentInput) =>
  narrativeOsClient.runTypedAgentOperation({ operationType, role, executionMode, ...input })

/** Typed product façade: user interfaces select an intent, never a scene-name heuristic. */
export const narrativeAgentClient = {
  writer: {
    continueChapter: (input: AgentInput) => execute('WRITER_CONTINUE_CHAPTER', 'WRITER', 'TEXT_DRAFT', input),
    rewriteSelection: (input: AgentInput) => execute('WRITER_REWRITE_SELECTION', 'WRITER', 'TEXT_DRAFT', input),
    expandBeat: (input: AgentInput) => execute('WRITER_EXPAND_BEAT', 'WRITER', 'TEXT_DRAFT', input),
  },
  architect: { proposeDesignChange: (input: AgentInput) => execute('ARCHITECT_PROPOSE_DESIGN_CHANGE', 'ARCHITECT', 'STRUCTURED_PROPOSAL', input), analyzeDesignConflict: (input: AgentInput) => execute('ARCHITECT_ANALYZE_DESIGN_CONFLICT', 'ARCHITECT', 'ANALYSIS', input) },
  planner: { proposePlanChange: (input: AgentInput) => execute('PLANNER_PROPOSE_PLAN_CHANGE', 'PLANNER', 'STRUCTURED_PROPOSAL', input), proposeChapterContract: (input: AgentInput) => execute('PLANNER_PROPOSE_CHAPTER_CONTRACT', 'PLANNER', 'STRUCTURED_PROPOSAL', input), replanAffectedRegion: (input: AgentInput) => execute('PLANNER_REPLAN_AFFECTED_REGION', 'PLANNER', 'STRUCTURED_PROPOSAL', input) },
  critic: { reviewChapter: (input: AgentInput) => execute('CRITIC_REVIEW_CHAPTER', 'CRITIC', 'REVIEW', input) },
  revisionAnalyst: { analyzeRetcon: (input: AgentInput) => execute('REVISION_ANALYST_RETCON_ANALYSIS', 'REVISION_ANALYST', 'ANALYSIS', input), proposeRepair: (input: AgentInput) => execute('REVISION_ANALYST_PROPOSE_REPAIR', 'REVISION_ANALYST', 'STRUCTURED_PROPOSAL', input) },
  researcher: { researchToWorkspace: (input: AgentInput) => execute('RESEARCHER_RESEARCH_TO_WORKSPACE', 'RESEARCHER', 'ANALYSIS', input) },
}
