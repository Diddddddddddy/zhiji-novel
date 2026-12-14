import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type CreatePiAttachmentInput,
  type ListPiAttachmentsQuery,
  type PiAttachmentRecord,
  normalizeAttachmentText,
  sanitizeAttachmentFileName,
  computeWorkingTextHash
} from "@narrative-os/contracts";

export class SqlitePiAttachmentsStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  createAttachment(input: CreatePiAttachmentInput): PiAttachmentRecord {
    const attachmentId = input.attachmentId ?? randomUUID();
    const fileName = sanitizeAttachmentFileName(input.fileName);
    const mediaType = input.mediaType ?? (fileName.endsWith(".md") || fileName.endsWith(".markdown") ? "text/markdown" : "text/plain");
    const encoding = input.encoding ?? "utf-8";

    const { normalizedContent, canonicalTextHash, byteSize } = normalizeAttachmentText(input.rawContent);
    const rawBytesHash = computeWorkingTextHash(input.rawContent);
    const createdAt = Date.now();

    this.#db.prepare(`
      INSERT INTO pi_attachments (
        attachment_id, project_id, branch_id, session_id, file_name,
        media_type, byte_size, encoding, raw_bytes_hash, canonical_text_hash,
        normalized_content, created_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      attachmentId,
      input.projectId ?? null,
      input.branchId ?? null,
      input.sessionId ?? null,
      fileName,
      mediaType,
      byteSize,
      encoding,
      rawBytesHash,
      canonicalTextHash,
      normalizedContent,
      createdAt
    );

    return {
      attachmentId,
      projectId: input.projectId ?? null,
      branchId: input.branchId ?? null,
      sessionId: input.sessionId ?? null,
      fileName,
      mediaType,
      byteSize,
      encoding,
      rawBytesHash,
      canonicalTextHash,
      normalizedContent,
      createdAt: new Date(createdAt).toISOString(),
      deletedAt: null
    };
  }

  getAttachment(attachmentId: string): PiAttachmentRecord | null {
    const row = this.#db.prepare(`
      SELECT * FROM pi_attachments WHERE attachment_id = ?
    `).get(attachmentId) as any;

    if (!row) return null;
    return this.#mapRow(row);
  }

  listAttachments(query: ListPiAttachmentsQuery): readonly PiAttachmentRecord[] {
    const clauses: string[] = [];
    const params: any[] = [];

    if (!query.includeDeleted) {
      clauses.push("deleted_at IS NULL");
    }
    if (query.sessionId !== undefined) {
      if (query.sessionId === null) {
        clauses.push("session_id IS NULL");
      } else {
        clauses.push("session_id = ?");
        params.push(query.sessionId);
      }
    }
    if (query.projectId !== undefined) {
      if (query.projectId === null) {
        clauses.push("project_id IS NULL");
      } else {
        clauses.push("project_id = ?");
        params.push(query.projectId);
      }
    }
    if (query.branchId !== undefined && query.branchId !== null) {
      clauses.push("branch_id = ?");
      params.push(query.branchId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.#db.prepare(`
      SELECT * FROM pi_attachments ${where} ORDER BY created_at DESC
    `).all(...params) as any[];

    return rows.map((row) => this.#mapRow(row));
  }

  deleteAttachment(attachmentId: string): void {
    this.#db.prepare(`
      UPDATE pi_attachments SET deleted_at = ? WHERE attachment_id = ?
    `).run(Date.now(), attachmentId);
  }

  #mapRow(row: any): PiAttachmentRecord {
    return {
      attachmentId: row.attachment_id,
      projectId: row.project_id ?? null,
      branchId: row.branch_id ?? null,
      sessionId: row.session_id ?? null,
      fileName: row.file_name,
      mediaType: row.media_type,
      byteSize: Number(row.byte_size),
      encoding: row.encoding,
      rawBytesHash: row.raw_bytes_hash,
      canonicalTextHash: row.canonical_text_hash,
      normalizedContent: row.normalized_content,
      createdAt: new Date(Number(row.created_at)).toISOString(),
      deletedAt: row.deleted_at ? new Date(Number(row.deleted_at)).toISOString() : null
    };
  }
}
