import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"
};
const MAX_COVER_BYTES = 5 * 1024 * 1024;
const REF_PREFIX = "asset://project-cover/";

/** Owns non-authoritative project artwork outside SQLite; the DB holds only its stable ref. */
export class ProjectAssetService {
  readonly #root: string;

  constructor(dataDir: string) { this.#root = join(dataDir, "assets", "project-covers"); }

  async saveCover(projectId: string, bytes: Buffer, mimeType: string): Promise<string> {
    const extension = MIME_EXTENSIONS[mimeType.toLowerCase()];
    if (!extension) throw new NarrativeAuthorityError("VALIDATION_FAILED", "Cover must be a PNG, JPEG, or WebP image");
    if (bytes.length === 0 || bytes.length > MAX_COVER_BYTES) {
      throw new NarrativeAuthorityError("VALIDATION_FAILED", "Cover image must be between 1 byte and 5 MB");
    }
    const filename = `${randomUUID()}.${extension}`;
    const folder = join(this.#root, projectId);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, filename), bytes, { flag: "wx" });
    return `${REF_PREFIX}${projectId}/${filename}`;
  }

  async readCover(projectId: string, ref: string): Promise<{ bytes: Buffer; mimeType: string } | null> {
    const file = this.#fileFor(projectId, ref);
    if (!file) return null;
    try { return { bytes: await readFile(file.path), mimeType: file.mimeType }; }
    catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  assertProjectOwnsCover(projectId: string, ref: string | null): void {
    if (ref !== null && !this.#fileFor(projectId, ref)) {
      throw new NarrativeAuthorityError("VALIDATION_FAILED", "Cover asset reference does not belong to this project");
    }
  }

  #fileFor(projectId: string, ref: string): { path: string; mimeType: string } | null {
    if (!ref.startsWith(`${REF_PREFIX}${projectId}/`)) return null;
    const filename = ref.slice(`${REF_PREFIX}${projectId}/`.length);
    if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(filename)) return null;
    const ext = filename.split(".").at(-1);
    const mimeType = ext === "png" ? "image/png" : ext === "jpg" ? "image/jpeg" : "image/webp";
    return { path: join(this.#root, projectId, filename), mimeType };
  }
}
