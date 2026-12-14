import type { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import type {
  CreatePiAttachmentInput,
  ListPiAttachmentsQuery,
  PiAttachmentRecord
} from "@narrative-os/contracts";

const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MiB

export class PiAttachmentService {
  readonly #store: SqliteNarrativeStore;

  constructor(store: SqliteNarrativeStore) {
    this.#store = store;
  }

  createAttachment(input: CreatePiAttachmentInput): PiAttachmentRecord {
    const rawContent = input.rawContent ?? "";
    const byteSize = new TextEncoder().encode(rawContent).length;
    if (byteSize > MAX_ATTACHMENT_BYTES) {
      throw new Error(`ATTACHMENT_TOO_LARGE: file '${input.fileName}' (${byteSize} bytes) exceeds 2 MiB limit.`);
    }

    const lowerName = input.fileName.toLowerCase();
    if (!lowerName.endsWith(".md") && !lowerName.endsWith(".markdown") && !lowerName.endsWith(".txt")) {
      throw new Error(`ATTACHMENT_INVALID_TYPE: only Markdown (.md, .markdown) and plain text (.txt) files are supported.`);
    }

    return this.#store.createPiAttachment(input);
  }

  getAttachment(attachmentId: string): PiAttachmentRecord | null {
    return this.#store.getPiAttachment(attachmentId);
  }

  listAttachments(query: ListPiAttachmentsQuery): readonly PiAttachmentRecord[] {
    return this.#store.listPiAttachments(query);
  }

  deleteAttachment(attachmentId: string): boolean {
    this.#store.deletePiAttachment(attachmentId);
    return true;
  }
}
