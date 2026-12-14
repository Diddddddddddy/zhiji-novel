import type { NarrativeKernel } from "@narrative-os/kernel";
import {
  buildStructuredSourceRecipe,
  computeWorkingTextHash,
  type DiscussionTurnInput,
  type ProjectBranch,
  type StructuredSourceRecipe,
  type SemanticInterpretation
} from "@narrative-os/contracts";

export interface StructureSourceResult {
  readonly recipe: StructuredSourceRecipe;
  readonly contentHash: string;
  readonly interpretation?: SemanticInterpretation | undefined;
  readonly outlinePreview?: readonly { readonly chapterNumber: number; readonly text: string; readonly sourceChunkId: string }[] | undefined;
  readonly chunksCount: number;
  readonly residuals: readonly { readonly chunkId: string; readonly text: string; readonly reason: string }[];
}

export class SourceStructuringService {
  readonly #kernel: NarrativeKernel;

  constructor(kernel: NarrativeKernel) {
    this.#kernel = kernel;
  }

  structureSource(input: {
    readonly scope: ProjectBranch;
    readonly recipe: StructuredSourceRecipe;
    readonly sourceId: string;
    readonly content: string;
    readonly discussionTurns?: readonly DiscussionTurnInput[] | undefined;
  }): StructureSourceResult {
    const { scope, recipe, sourceId, content, discussionTurns } = input;
    const contentHash = computeWorkingTextHash(content);

    const batch = buildStructuredSourceRecipe({
      recipe,
      sourceId,
      sourceKind: recipe === "DISCUSSION" ? "PI_MESSAGE" : "WORKSPACE_DOCUMENT",
      content,
      contentHash,
      ...(discussionTurns ? { discussionTurns } : {}),
      includeHeadingsAsChunks: recipe === "OUTLINE_MARKDOWN" || recipe === "WORLD_MARKDOWN"
    });

    if (recipe === "WORLD_MARKDOWN" || recipe === "DISCUSSION") {
      const interpretation = this.#kernel.semantic.interpret({
        scope,
        sourceId,
        content,
        contentHash,
        sourceKind: recipe === "DISCUSSION" ? "PI_MESSAGE" : "WORKSPACE_DOCUMENT"
      });

      return {
        recipe,
        contentHash,
        interpretation,
        chunksCount: batch.chunks.length,
        residuals: batch.residuals
      };
    }

    if (recipe === "OUTLINE_MARKDOWN") {
      const outlinePreview: Array<{ chapterNumber: number; text: string; sourceChunkId: string }> = [];
      let chapterNumber = 0;

      for (const chunk of batch.chunks) {
        if (chunk.isHeading || /^第[一二三四五六七八九十百0-9]+章/i.test(chunk.text) || /^Chapter\s+\d+/i.test(chunk.text)) {
          chapterNumber += 1;
          outlinePreview.push({ chapterNumber, text: chunk.text.trim(), sourceChunkId: chunk.chunkId });
        }
      }

      return {
        recipe,
        contentHash,
        outlinePreview,
        chunksCount: batch.chunks.length,
        residuals: batch.residuals
      };
    }

    // Default / CHAPTER_AUDIT
    const interpretation = this.#kernel.semantic.interpret({
      scope,
      sourceId,
      content,
      contentHash
    });

    return {
      recipe,
      contentHash,
      interpretation,
      chunksCount: batch.chunks.length,
      residuals: batch.residuals
    };
  }
}
