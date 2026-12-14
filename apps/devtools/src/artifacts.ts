import { createReadStream, readFileSync, statSync } from "node:fs";
import { basename, extname, relative, resolve } from "node:path";
import type { ArtifactRef } from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import type { RunStore } from "./store.js";
import { clamp, fileExists, isInside, parsePositiveInt, safeRealpath, toPosix } from "./util.js";

interface ArtifactRoot {
  readonly key: string;
  readonly path: string;
  readonly label: string;
}

const MIME_TYPES: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".html": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".css": "text/css; charset=utf-8",
  ".js": "text/plain; charset=utf-8",
  ".ts": "text/plain; charset=utf-8"
};

const SENSITIVE_SEGMENTS = new Set([
  "credentials.vault",
  ".vault.key",
  ".env",
  "id_rsa",
  "id_ed25519",
  "settings.json"
]);

export class ArtifactRegistry {
  readonly #config: HostConfig;
  readonly #store: RunStore;

  constructor(config: HostConfig, store: RunStore) {
    this.#config = config;
    this.#store = store;
  }

  roots(): ArtifactRoot[] {
    const roots: ArtifactRoot[] = [
      { key: "repo", path: this.#config.repoRoot, label: "Repository" },
      { key: "evidence", path: this.#config.root, label: "Dev testing evidence" }
    ];
    if (this.#config.appDataEvidenceRoot) {
      roots.push({ key: "appdata", path: this.#config.appDataEvidenceRoot, label: "Desktop acceptance evidence" });
    }
    for (const source of this.#store.listSources()) {
      if (source.kind !== "HISTORY") continue;
      roots.push({ key: `source:${source.sourceId}`, path: source.path, label: source.title });
    }
    return roots;
  }

  encode(rootKey: string, relativePath: string): string {
    return Buffer.from(`${rootKey}\n${toPosix(relativePath)}`, "utf8").toString("base64url");
  }

  ref(rootKey: string, absoluteOrRelativePath: string, label?: string, rootPath?: string): ArtifactRef | null {
    const root = rootPath
      ? { key: rootKey, path: rootPath, label: rootPath }
      : this.roots().find((candidate) => candidate.key === rootKey);
    if (!root) return null;
    const absolute = resolve(absoluteOrRelativePath);
    if (!isInside(root.path, absolute)) return null;
    const real = safeRealpath(absolute);
    if (!real) return null;
    const realRoot = safeRealpath(root.path);
    if (!realRoot || !isInside(realRoot, real)) return null;
    if (!fileExists(real)) return null;
    if (isSensitive(real)) return null;
    const relativePath = toPosix(relative(root.path, absolute));
    return {
      artifactId: this.encode(root.key, relativePath),
      label: label ?? basename(absolute),
      mimeType: mimeFor(absolute),
      bytes: statSync(real).size,
      root: root.key,
      relativePath,
      redacted: false
    };
  }

  refForEvidence(absolutePath: string, label?: string): ArtifactRef | null {
    const direct = this.ref("evidence", absolutePath, label);
    if (direct) return direct;
    for (const root of this.roots()) {
      const ref = this.ref(root.key, absolutePath, label);
      if (ref) return ref;
    }
    return null;
  }

  resolveArtifact(artifactId: string): { readonly absolutePath: string; readonly mimeType: string; readonly size: number; readonly root: ArtifactRoot; readonly relativePath: string } | null {
    if (artifactId.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(artifactId)) return null;
    let decoded: string;
    try { decoded = Buffer.from(artifactId, "base64url").toString("utf8"); }
    catch { return null; }
    const separator = decoded.indexOf("\n");
    if (separator <= 0) return null;
    const rootKey = decoded.slice(0, separator);
    const relativePath = decoded.slice(separator + 1);
    if (!relativePath || relativePath.includes("\0")) return null;
    const root = this.roots().find((candidate) => candidate.key === rootKey);
    if (!root) return null;
    const absolutePath = resolve(root.path, relativePath);
    if (!isInside(root.path, absolutePath)) return null;
    const real = safeRealpath(absolutePath);
    const realRoot = safeRealpath(root.path);
    if (!real || !realRoot || !isInside(realRoot, real)) return null;
    if (!fileExists(real) || isSensitive(real)) return null;
    const stat = statSync(real);
    return { absolutePath: real, mimeType: mimeFor(real), size: stat.size, root, relativePath };
  }

  stream(artifactId: string): ReturnType<typeof createReadStream> | null {
    const resolved = this.resolveArtifact(artifactId);
    return resolved ? createReadStream(resolved.absolutePath) : null;
  }

  describe(artifactId: string): ArtifactRef | null {
    const resolved = this.resolveArtifact(artifactId);
    if (!resolved) return null;
    return {
      artifactId,
      label: basename(resolved.absolutePath),
      mimeType: resolved.mimeType,
      bytes: resolved.size,
      root: resolved.root.key,
      relativePath: resolved.relativePath,
      redacted: false
    };
  }

  summary(artifactId: string): unknown {
    const resolved = this.resolveArtifact(artifactId);
    if (!resolved) return null;
    if (!/\.(json|jsonl)$/i.test(resolved.absolutePath)) {
      return { kind: "binary", bytes: resolved.size, mimeType: resolved.mimeType };
    }
    if (resolved.absolutePath.endsWith(".jsonl")) {
      const lines = readFileSync(resolved.absolutePath, "utf8").split(/\r?\n/);
      return { kind: "jsonl", totalLines: lines.length, firstLine: lines.find((line) => line.trim())?.slice(0, 1000) ?? null };
    }
    const value = JSON.parse(readFileSync(resolved.absolutePath, "utf8")) as unknown;
    if (Array.isArray(value)) return { kind: "array", total: value.length, preview: value.slice(0, 3) };
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      return {
        kind: "object",
        keys: Object.keys(record).map((key) => {
          const item = record[key];
          return { key, type: Array.isArray(item) ? "array" : item === null ? "null" : typeof item, size: Array.isArray(item) ? item.length : null };
        })
      };
    }
    return { kind: "scalar", value };
  }

  jsonSlice(artifactId: string, offsetRaw: unknown, limitRaw: unknown): unknown {
    const resolved = this.resolveArtifact(artifactId);
    if (!resolved || !/\.json$/i.test(resolved.absolutePath)) return null;
    const offset = parsePositiveInt(offsetRaw, 0, 1_000_000);
    const limit = clamp(parsePositiveInt(limitRaw, 50, 500), 1, 500);
    const value = JSON.parse(readFileSync(resolved.absolutePath, "utf8")) as unknown;
    if (Array.isArray(value)) {
      return { kind: "array", total: value.length, offset, limit, items: value.slice(offset, offset + limit) };
    }
    if (value && typeof value === "object") {
      const entries = Object.entries(value as Record<string, unknown>);
      return {
        kind: "object",
        total: entries.length,
        offset,
        limit,
        items: entries.slice(offset, offset + limit).map(([key, item]) => ({
          key,
          preview: JSON.stringify(item).slice(0, 20_000)
        }))
      };
    }
    return { kind: "scalar", value };
  }

  lines(artifactId: string, offsetRaw: unknown, limitRaw: unknown): unknown {
    const resolved = this.resolveArtifact(artifactId);
    if (!resolved) return null;
    const offset = parsePositiveInt(offsetRaw, 0, 10_000_000);
    const limit = clamp(parsePositiveInt(limitRaw, 200, 2000), 1, 2000);
    const text = readFileSync(resolved.absolutePath, "utf8");
    const allLines = text.split(/\r?\n/);
    return {
      totalLines: allLines.length,
      offset,
      limit,
      lines: allLines.slice(offset, offset + limit).map((line, index) => ({ number: offset + index + 1, text: line.slice(0, 100_000) }))
    };
  }
}

function mimeFor(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

function isSensitive(path: string): boolean {
  const normalized = toPosix(path).toLowerCase();
  if (normalized.includes("/.git/")) return true;
  const parts = normalized.split("/");
  return parts.some((part) => SENSITIVE_SEGMENTS.has(part)) || /\.(pem|key)$/.test(normalized);
}
