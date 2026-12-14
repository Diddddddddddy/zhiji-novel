import { narrativeOsClient, type NarrativeScope } from './narrative-os-client'
import type { ProjectBranch } from '@narrative-os/studio/http'

const scopePromises = new Map<string, Promise<NarrativeScope>>()
const projectPromises = new Map<string, Promise<ProjectBranch>>()
const activeBranchOverrides = new Map<string, string>()
let latestResolvedScope: NarrativeScope | null = null

export function setActiveNarrativeBranch(bookId: string | number, branchId: string): void {
  const bookExternalId = String(bookId || 'default')
  activeBranchOverrides.set(bookExternalId, branchId)
  projectPromises.delete(bookExternalId)
  for (const key of scopePromises.keys()) {
    if (key.startsWith(`${bookExternalId}:`)) scopePromises.delete(key)
  }
}

export function resolveLegacyProjectBranch(bookId: string | number): Promise<ProjectBranch> {
  const bookExternalId = String(bookId || 'default')
  const existing = projectPromises.get(bookExternalId)
  if (existing) return existing
  const resolving = (async () => {
    let mapping = await narrativeOsClient.getLegacyMapping('book', bookExternalId)
    if (!mapping) {
      const created = await narrativeOsClient.createProject(
        `导入作品 ${bookExternalId}`, `legacy-easy-writing-book-${bookExternalId}`,
      )
      mapping = await narrativeOsClient.putLegacyMapping({
        sourceSystem: 'easy-writing', externalType: 'book', externalId: bookExternalId,
        sourceVersion: '', targetType: 'PROJECT', targetId: created.project.projectId,
        metadata: { branchId: created.branch.branchId },
      })
    }
    const projectId = mapping.targetId
    const branchId = typeof mapping.metadata.branchId === 'string'
      ? mapping.metadata.branchId
      : (await narrativeOsClient.listBranches(projectId)).find(item => item.isDefault)?.branchId
    if (!branchId) throw new Error('Narrative OS 项目没有可用分支')
    return { projectId, branchId: activeBranchOverrides.get(bookExternalId) ?? branchId }
  })()
  projectPromises.set(bookExternalId, resolving)
  resolving.catch(() => projectPromises.delete(bookExternalId))
  return resolving
}

/** Resolve legacy UI identities through the durable Runtime mapping directory. */
export function resolveLegacyNarrativeScope(bookId: string | number, chapterId: number): Promise<NarrativeScope> {
  const bookExternalId = String(bookId || 'default')
  const cacheKey = `${bookExternalId}:${chapterId}`
  const existing = scopePromises.get(cacheKey)
  if (existing) return existing

  const resolving = (async () => {
    const { projectId, branchId } = await resolveLegacyProjectBranch(bookExternalId)

    const chapterExternalId = `${bookExternalId}:${chapterId}`
    // A chapter's Easy-writing ID is provenance, not its Narrative OS identity.  A
    // branch can intentionally have a different chapter object for that same legacy
    // source, so persist the branch as the mapping source version rather than
    // reusing a chapter ID from a different branch.
    const branchSourceVersion = `branch:${branchId}`
    let chapterMapping = await narrativeOsClient.getLegacyMapping(
      'chapter', chapterExternalId, branchSourceVersion,
    )
    if (!chapterMapping) {
      // Migrate mappings created by the first W4-L01 build without duplicating the
      // default-branch chapter.  They did not yet record a source version.
      const originalMapping = await narrativeOsClient.getLegacyMapping('chapter', chapterExternalId)
      const chapters = await narrativeOsClient.listChapters({ projectId, branchId })
      if (originalMapping && chapters.some(chapter => chapter.chapterId === originalMapping.targetId)) {
        chapterMapping = originalMapping
      } else {
        const created = await narrativeOsClient.createChapter(
          { projectId, branchId }, `章节 ${chapterId}`,
          `legacy-easy-writing-chapter-${chapterExternalId}-${branchId}`,
        )
        chapterMapping = await narrativeOsClient.putLegacyMapping({
          sourceSystem: 'easy-writing', externalType: 'chapter', externalId: chapterExternalId,
          sourceVersion: branchSourceVersion, targetType: 'CHAPTER', targetId: created.chapterId,
          metadata: { projectId, branchId },
        })
      }
    }
    const scope = { projectId, branchId, chapterId: chapterMapping.targetId }
    latestResolvedScope = scope
    return scope
  })()
  scopePromises.set(cacheKey, resolving)
  resolving.catch(() => scopePromises.delete(cacheKey))
  return resolving
}

/** The renderer never invents a cross-project AI scope.  Writing screens set
 * this through their existing durable chapter resolution; non-writing assists
 * deliberately fall back to the default project with an explicit boundary. */
export async function getActiveNarrativeScope(): Promise<NarrativeScope> {
  if (latestResolvedScope) return latestResolvedScope
  const branch = await resolveLegacyProjectBranch('default')
  return { ...branch, chapterId: 'studio-assist' }
}
