import type { NarrativeKernel } from "@narrative-os/kernel";
import type { Actor, NarrativeScope, WorkingDraft } from "@narrative-os/contracts";

export interface ImportChapterInput {
  readonly bookId: string | number;
  readonly chapterId: string | number;
  readonly title: string;
  readonly textContent: string;
  readonly contentJson?: unknown | undefined;
  readonly actor: Actor;
  readonly branchId?: string | undefined;
}

export interface ImportBookResult {
  readonly projectId: string;
  readonly branchId: string;
  readonly bookId: string;
  readonly title: string;
}

export interface ImportChapterResult {
  readonly scope: NarrativeScope;
  readonly draft: WorkingDraft;
  readonly isNew: boolean;
  readonly hasRichContent: boolean;
}

/**
 * Easy-Writing Importer & Identity Mapping (Section P6.2 of Project Surgical Repair Plan).
 * Manages deterministic translation between Easy-writing external Book/Chapter IDs and
 * Narrative OS Project/Branch/Chapter scopes.
 * Guarantees:
 * - Deterministic, idempotent import: re-importing returns existing WorkingDraft.
 * - TipTap rich text JSON is preserved alongside canonical plain text.
 * - Imported text is strictly WorkingDraft; never automatically accepted or promoted to Canon.
 */
export class EasyWritingImporter {
  readonly #kernel: NarrativeKernel;

  constructor(kernel: NarrativeKernel) {
    this.#kernel = kernel;
  }

  /**
   * Deterministically map upstream Book and Chapter IDs to a NarrativeScope.
   */
  mapScope(
    bookId: string | number,
    chapterId: string | number,
    branchId: string = "main"
  ): NarrativeScope {
    const pId = typeof bookId === "string" && bookId.startsWith("prj-") ? bookId : `prj-ew-${bookId}`;
    const cId = typeof chapterId === "string" && chapterId.startsWith("ch-") ? chapterId : `ch-${chapterId}`;
    return {
      projectId: pId,
      branchId,
      chapterId: cId
    };
  }

  /**
   * Imports a single chapter draft from Easy-writing into the Narrative Kernel.
   */
  async importChapter(input: ImportChapterInput): Promise<ImportChapterResult> {
    const scope = this.mapScope(input.bookId, input.chapterId, input.branchId);
    const existing = this.#kernel.getWorkingDraft(scope);
    const opId = `import-ew-${input.bookId}-${input.chapterId}`;

    let draft: WorkingDraft;
    let isNew = false;

    if (existing) {
      if (existing.title !== input.title || existing.content !== input.textContent) {
        draft = this.#kernel.updateWorkingDraft({
          ...scope,
          title: input.title,
          content: input.textContent,
          authoringState: existing.authoringState,
          expectedDraftVersion: existing.draftVersion,
          actor: input.actor,
          operationId: `${opId}-update`
        });
      } else {
        draft = existing;
      }
    } else {
      isNew = true;
      draft = this.#kernel.createWorkingDraft({
        ...scope,
        title: input.title,
        content: input.textContent,
        authoringState: "IN_PROGRESS",
        origin: "import",
        actor: input.actor,
        operationId: `${opId}-create`
      });
    }

    // Preserve rich text TipTap JSON in a workspace artifact if provided
    let hasRichContent = false;
    if (input.contentJson) {
      hasRichContent = true;
      const artifactId = `tiptap-doc-${scope.projectId}-${scope.chapterId}`;
      const existingArtifact = this.#kernel.getWorkspaceArtifact(artifactId);
      const jsonContent = JSON.stringify(input.contentJson);

      if (existingArtifact) {
        this.#kernel.updateWorkspaceArtifact({
          id: artifactId,
          content: jsonContent,
          title: `TipTap Editor Document: ${input.title}`,
          tags: ["tiptap_doc", "editor_payload", `chapter:${scope.chapterId}`],
          operationId: `${opId}-doc-update`,
          actor: input.actor
        });
      } else {
        this.#kernel.createWorkspaceArtifact({
          id: artifactId,
          projectId: scope.projectId,
          branchId: scope.branchId,
          type: "AUTHOR_NOTE",
          title: `TipTap Editor Document: ${input.title}`,
          content: jsonContent,
          actor: input.actor,
          tags: ["tiptap_doc", "editor_payload", `chapter:${scope.chapterId}`],
          state: "ACTIVE",
          operationId: `${opId}-doc-create`
        });
      }
    }

    return {
      scope,
      draft,
      isNew,
      hasRichContent
    };
  }

  /**
   * Retrieve preserved TipTap rich-text JSON for a given scope, if available.
   */
  getEditorDocJson(scope: NarrativeScope): unknown | null {
    const artifactId = `tiptap-doc-${scope.projectId}-${scope.chapterId}`;
    const artifact = this.#kernel.getWorkspaceArtifact(artifactId);
    if (!artifact) return null;
    try {
      return JSON.parse(artifact.content);
    } catch {
      return null;
    }
  }
}
