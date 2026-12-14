import { computeWorkingTextHash } from "./working-context.js";

export type PiAttachmentIntent =
  | "DISCUSS"
  | "EXTRACT_WORLD"
  | "IMPORT_OUTLINE"
  | "SAVE_AS_WORKSPACE_DOCUMENT";

export interface PiAttachmentScope {
  readonly projectId?: string | null;
  readonly branchId?: string | null;
  readonly sessionId?: string | null;
}

export interface PiAttachmentRecord {
  readonly attachmentId: string;
  readonly projectId?: string | null;
  readonly branchId?: string | null;
  readonly sessionId?: string | null;
  readonly fileName: string;
  readonly mediaType: string;
  readonly byteSize: number;
  readonly encoding: string;
  readonly rawBytesHash: string;
  readonly canonicalTextHash: string;
  readonly normalizedContent: string;
  readonly createdAt: string;
  readonly deletedAt?: string | null;
}

export interface CreatePiAttachmentInput {
  readonly attachmentId?: string;
  readonly projectId?: string | null;
  readonly branchId?: string | null;
  readonly sessionId?: string | null;
  readonly fileName: string;
  readonly mediaType?: string;
  readonly rawContent: string;
  readonly encoding?: string;
}

export interface ListPiAttachmentsQuery {
  readonly projectId?: string | null;
  readonly branchId?: string | null;
  readonly sessionId?: string | null;
  readonly includeDeleted?: boolean;
}

export function sanitizeAttachmentFileName(fileName: string): string {
  // Strip paths, control characters, null bytes
  const base = fileName.split(/[/\\]/).pop() ?? "attachment.md";
  const sanitized = base.replace(/[\x00-\x1f\x7f]/g, "").trim();
  return sanitized.length > 0 ? sanitized : "attachment.md";
}

export function normalizeAttachmentText(rawContent: string): {
  normalizedContent: string;
  canonicalTextHash: string;
  byteSize: number;
} {
  // Strip BOM if present
  let text = rawContent.charCodeAt(0) === 0xfeff ? rawContent.slice(1) : rawContent;
  // Normalize CRLF / CR to LF
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const byteSize = new TextEncoder().encode(text).length;
  const canonicalTextHash = computeWorkingTextHash(text);
  return {
    normalizedContent: text,
    canonicalTextHash,
    byteSize
  };
}
