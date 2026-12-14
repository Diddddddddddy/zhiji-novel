import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8')

describe('Plan Domain Studio Boundary & Authority Integration', () => {
  it('implements NarrativePlanStudio with Book, Volume, Arc, Plot DAG, Chapter Contracts and Drift', () => {
    const studio = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'components', 'NarrativePlanStudio.vue')

    // Authority integration
    expect(studio).toContain('narrativeOsClient.getCurrentPlan')
    expect(studio).toContain('narrativeOsClient.commitPlanChangeSet')
    expect(studio).toContain("piDock.focusWithRole('PLANNER', aiTaskPrompt.value.trim())")
    expect(studio).not.toContain('narrativeAgentClient.planner.proposePlanChange')
    expect(studio).toContain('narrativeOsClient.listPlanDrift')
    expect(studio).toContain('useNarrativeStatus')

    // Sub tabs & models
    expect(studio).toContain('book_volumes')
    expect(studio).toContain('arcs_nodes')
    expect(studio).toContain('chapters')
    expect(studio).toContain('drift')

    // Contracts fields
    expect(studio).toContain('draftBookContract')
    expect(studio).toContain('draftVolumes')
    expect(studio).toContain('draftArcs')
    expect(studio).toContain('draftPlotNodes')
    expect(studio).toContain('draftChapters')

    // DAG Cycle Detection
    expect(studio).toContain('dagCycleError')
    expect(studio).toContain('dependencies')

    // Chapter contract POV & Scenes
    expect(studio).toContain('povCharacterEntityId')
    expect(studio).toContain('chapterGoal')
    expect(studio).toContain('stoppingPoint')
    expect(studio).toContain('scenes')

    // Legacy import
    expect(studio).toContain('openImportModal')
    expect(studio).toContain('getLocalOutlineTree')
    expect(studio).toContain('getLocalStorylineBundle')
  })

  it('embeds NarrativePlanStudio in NarrativeWorkspace with stage 2 and chapter contract guide banner', () => {
    const workspace = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'index.vue')

    expect(workspace).toContain("import NarrativePlanStudio from '@/views/NarrativeWorkspace/components/NarrativePlanStudio.vue'")
    expect(workspace).toContain("activeStage === 'PLAN'")
    expect(workspace).toContain('<NarrativePlanStudio')
    expect(workspace).toContain(':scope-override="projectBranch"')

    // Writing stage integration
    expect(workspace).toContain('activeChapterContract')
    expect(workspace).toContain('chapter-contract-guide-banner')
  })

  it('embeds NarrativePlanStudio in the scoped plan stage', () => {
    const domainPanel = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'index.vue')

    expect(domainPanel).toContain("import NarrativePlanStudio from '@/views/NarrativeWorkspace/components/NarrativePlanStudio.vue'")
    expect(domainPanel).toContain('<NarrativePlanStudio')
    expect(domainPanel).toContain("activeStage === 'PLAN'")
    expect(domainPanel).toContain(':scope-override="projectBranch"')
  })

  it('routes the plan page to the owned workspace', () => {
    const router = read('apps', 'studio', 'src', 'router', 'index.ts')
    expect(router).toContain("path: '/project/:projectId/:branchId/plan'")
    expect(router).toContain("workspaceStage: 'PLAN'")
    expect(router).not.toContain("@/views/Writing/")
  })
})

