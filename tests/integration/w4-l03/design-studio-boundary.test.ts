import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8')

describe('Design Domain Studio Boundary & Authority Integration', () => {
  it('implements NarrativeDesignStudio with 7 core domains and authority commits', () => {
    const studio = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'components', 'NarrativeDesignStudio.vue')

    // Authority integration
    expect(studio).toContain('narrativeOsClient.getCurrentDesign')
    expect(studio).toContain('narrativeOsClient.commitDesignChangeSet')
    expect(studio).toContain("piDock.focusWithRole('ARCHITECT', aiPrompt.value.trim())")
    expect(studio).not.toContain('narrativeAgentClient.architect.proposeDesignChange')
    expect(studio).toContain('useNarrativeStatus')

    // 7 Core domains
    expect(studio).toContain('CHARACTER')
    expect(studio).toContain('WORLD')
    expect(studio).toContain('WORLD_RULE')
    expect(studio).toContain('POWER_MAGIC_SYSTEM')
    expect(studio).toContain('FACTION_ORGANIZATION')
    expect(studio).toContain('LOCATION')
    expect(studio).toContain('SECRET')

    // Core character fields
    expect(studio).toContain('coreDesire')
    expect(studio).toContain('fatalFlaw')
    expect(studio).toContain('personality')
    expect(studio).toContain('appearance')

    // Secret visibility protection
    expect(studio).toContain('AUTHOR_ONLY')
    expect(studio).toContain('safeBehaviorPrompt')

    // Legacy import
    expect(studio).toContain('importLegacyData')
    expect(studio).toContain('listLocalCharacters')
    expect(studio).toContain('getLocalWorldSettingTree')
  })

  it('embeds NarrativeDesignStudio in the scoped design stage', () => {
    const domainPanel = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'index.vue')

    expect(domainPanel).toContain("import NarrativeDesignStudio from '@/views/NarrativeWorkspace/components/NarrativeDesignStudio.vue'")
    expect(domainPanel).toContain('<NarrativeDesignStudio')
    expect(domainPanel).toContain("activeStage === 'DESIGN'")
    expect(domainPanel).toContain(':scope-override="projectBranch"')
  })

  it('routes the design page to the owned workspace', () => {
    const router = read('apps', 'studio', 'src', 'router', 'index.ts')
    expect(router).toContain("path: '/project/:projectId/:branchId/design'")
    expect(router).toContain("workspaceStage: 'DESIGN'")
    expect(router).not.toContain("@/views/Writing/")
  })

  it('embeds NarrativeDesignStudio in NarrativeWorkspace with 3-stage lifecycle', () => {
    const workspace = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'index.vue')

    expect(workspace).toContain("import NarrativeDesignStudio from '@/views/NarrativeWorkspace/components/NarrativeDesignStudio.vue'")
    expect(workspace).toContain("activeStage === 'DESIGN'")
    expect(workspace).toContain("activeStage === 'PLAN'")
    expect(workspace).toContain("activeStage === 'WRITING'")
    expect(workspace).toContain('<NarrativeDesignStudio')
    expect(workspace).toContain(':scope-override="projectBranch"')
  })
})

