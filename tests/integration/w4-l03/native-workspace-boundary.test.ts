import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8')

describe('W4-L03 native Narrative workspace boundary', () => {
  it('routes from native Project/Branch identity into the owned workspace', () => {
    const projects = read('apps', 'studio', 'src', 'views', 'NarrativeProjects', 'index.vue')
    const router = read('apps', 'studio', 'src', 'router', 'index.ts')
    const workspace = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'index.vue')

    expect(projects).toContain("router.push({ name: 'NarrativeWorkspace'")
    expect(projects).not.toContain('prj-ew-')
    expect(router).toContain("path: '/narrative/:projectId/:branchId'")
    expect(workspace).toContain("listChapters(projectBranch.value)")
    expect(workspace).toContain('narrativeOsClient.saveDraft')
    expect(workspace).toContain('narrativeOsClient.submitSource')
    expect(workspace).toContain('NarrativeDomainPanel')
    expect(workspace).toContain('scope-override')
  })

  it('renders Runtime connectivity and revision identity in the production surface', () => {
    const workspace = read('apps', 'studio', 'src', 'views', 'NarrativeWorkspace', 'index.vue')
    expect(workspace).toContain('useNarrativeStatus')
    expect(workspace).toContain('getRevisionVector')
    expect(workspace).toContain('Source {{ shortId(revisionVector?.sourceRevisionId) }}')
    expect(workspace).toContain('Canon {{ shortId(revisionVector?.canonRevisionId) }}')
  })
})
