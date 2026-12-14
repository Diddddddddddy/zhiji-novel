import { computeWorkingTextHash } from "./working-context.js";
import type { SemanticSourceSpan } from "./semantic.js";

export type StructuredSourceRecipe = "WORLD_MARKDOWN" | "OUTLINE_MARKDOWN" | "DISCUSSION" | "CHAPTER_AUDIT";

export interface DiscussionTurnInput {
  readonly turnId: string;
  readonly speaker: string;
  readonly text: string;
}

export interface StructuredSourceInput {
  readonly recipe: StructuredSourceRecipe;
  readonly sourceId: string;
  readonly sourceKind: SemanticSourceSpan["sourceKind"];
  readonly content: string;
  readonly contentHash?: string;
  readonly discussionTurns?: readonly DiscussionTurnInput[];
  readonly includeHeadingsAsChunks?: boolean;
}

export interface StructuredSourceChunk {
  readonly chunkId: string;
  readonly sourceId: string;
  readonly sourceKind: SemanticSourceSpan["sourceKind"];
  readonly contentHash: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly text: string;
  readonly headingPath: readonly string[];
  readonly sourceTurnId?: string;
  readonly speaker?: string;
  readonly isHeading?: boolean;
  readonly headingLevel?: number;
}

export interface ExtractionBatch {
  readonly batchId: string;
  readonly recipe: StructuredSourceRecipe;
  readonly recipeVersion: string;
  readonly sourceId: string;
  readonly sourceKind: SemanticSourceSpan["sourceKind"];
  readonly contentHash: string;
  readonly chunks: readonly StructuredSourceChunk[];
  /** The batch is input/provenance only; semantic candidates are produced later. */
  readonly residuals: readonly { readonly chunkId: string; readonly text: string; readonly reason: string }[];
}

function stableId(value: string): string {
  return `chunk-${computeWorkingTextHash(value)}`;
}

function markdownChunks(input: StructuredSourceInput, contentHash: string): StructuredSourceChunk[] {
  const lines = input.content.split(/\n/);
  const chunks: StructuredSourceChunk[] = [];
  const headingStack: string[] = [];
  let cursor = 0;
  let paragraphStart = -1;
  let paragraphEnd = -1;

  const flushParagraph = () => {
    if (paragraphStart < 0 || paragraphEnd <= paragraphStart) return;
    const text = input.content.slice(paragraphStart, paragraphEnd);
    if (text.trim()) {
      chunks.push({
        chunkId: stableId(`${input.sourceId}:${paragraphStart}:${paragraphEnd}:${text}`),
        sourceId: input.sourceId,
        sourceKind: input.sourceKind,
        contentHash,
        startOffset: paragraphStart,
        endOffset: paragraphEnd,
        text,
        headingPath: [...headingStack]
      });
    }
    paragraphStart = -1;
    paragraphEnd = -1;
  };

  for (const line of lines) {
    const lineStart = cursor;
    const lineEnd = lineStart + line.length;
    cursor = lineEnd + 1;
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flushParagraph();
      const level = heading[1]!.length;
      headingStack.splice(level - 1);
      headingStack[level - 1] = heading[2]!;
      if (input.includeHeadingsAsChunks ?? (input.recipe === "OUTLINE_MARKDOWN")) {
        chunks.push({
          chunkId: stableId(`${input.sourceId}:${lineStart}:${lineEnd}:${line}`),
          sourceId: input.sourceId,
          sourceKind: input.sourceKind,
          contentHash,
          startOffset: lineStart,
          endOffset: lineEnd,
          text: heading[2]!,
          headingPath: [...headingStack],
          isHeading: true,
          headingLevel: level
        });
      }
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    if (paragraphStart < 0) paragraphStart = lineStart;
    paragraphEnd = lineEnd;
  }
  flushParagraph();
  return chunks;
}

function discussionChunks(input: StructuredSourceInput, contentHash: string): StructuredSourceChunk[] {
  const turns = input.discussionTurns ?? [];
  if (turns.length === 0) return markdownChunks(input, contentHash);
  let searchFrom = 0;
  return turns.map((turn) => {
    const found = input.content.indexOf(turn.text, searchFrom);
    const startOffset = found >= 0 ? found : searchFrom;
    const endOffset = Math.min(input.content.length, startOffset + turn.text.length);
    searchFrom = endOffset;
    return {
      chunkId: stableId(`${input.sourceId}:${turn.turnId}:${startOffset}:${endOffset}`),
      sourceId: input.sourceId,
      sourceKind: input.sourceKind,
      contentHash,
      startOffset,
      endOffset,
      text: input.content.slice(startOffset, endOffset),
      headingPath: [],
      sourceTurnId: turn.turnId,
      speaker: turn.speaker
    };
  });
}

export function buildStructuredSourceRecipe(input: StructuredSourceInput): ExtractionBatch {
  const contentHash = input.contentHash ?? computeWorkingTextHash(input.content);
  const chunks = input.recipe === "DISCUSSION"
    ? discussionChunks(input, contentHash)
    : markdownChunks(input, contentHash);
  const safeChunks = chunks.length > 0 ? chunks : [{
    chunkId: stableId(`${input.sourceId}:empty`),
    sourceId: input.sourceId,
    sourceKind: input.sourceKind,
    contentHash,
    startOffset: 0,
    endOffset: input.content.length,
    text: input.content,
    headingPath: []
  }];
  return {
    batchId: `batch-${computeWorkingTextHash(`${input.sourceId}:${contentHash}:${input.recipe}`)}`,
    recipe: input.recipe,
    recipeVersion: "structured-source-v1",
    sourceId: input.sourceId,
    sourceKind: input.sourceKind,
    contentHash,
    chunks: safeChunks,
    residuals: safeChunks.map((chunk) => ({ chunkId: chunk.chunkId, text: chunk.text, reason: "Awaiting semantic candidate extraction and author review." }))
  };
}

export function recipeInstruction(recipe: StructuredSourceRecipe): string {
  switch (recipe) {
    case "WORLD_MARKDOWN":
      return "先按 Markdown 标题/段落保留来源和 offset，再先提取实体、后提取关系；否定、假设、作者限定和撤回方案只能保留为 Candidate/Residual，最终通过 Design Proposal。";
    case "OUTLINE_MARKDOWN":
      return "保留 Markdown 大纲原有章节顺序、层级、来源和无法表达的 residual，直接生成带引用的 PlanProposal Candidate，不提前创建 Source 或 Canon。";
    case "DISCUSSION":
      return "只使用绑定的讨论 turn、说话者和原文；把讨论中的方案、假设和被撤回内容分开标记，生成 Candidate/Proposal，不把对话直接当作故事事实。";
    case "CHAPTER_AUDIT":
      return "独立解释正文，再以 evidence、assertion、polarity、modality、narrative time 和 epistemic state 对齐 Plan/Canon/Knowledge；证据不足返回 INDETERMINATE。";
  }
}
