import { existsSync, readFileSync } from "node:fs";
import type { PiBranchView, PiEntryView, PiSessionSummary } from "@narrative-os/contracts/dev-testing";

interface RawEntry {
  readonly type?: string;
  readonly id?: string;
  readonly parentId?: string | null;
  readonly timestamp?: string;
  readonly message?: {
    readonly role?: string;
    readonly content?: unknown;
    readonly isError?: boolean;
  };
  readonly provider?: string;
  readonly modelId?: string;
  readonly [key: string]: unknown;
}

export interface ParsedPiSession {
  readonly summary: PiSessionSummary;
  readonly entries: readonly PiEntryView[];
  readonly header: { readonly id: string; readonly version: number | null; readonly cwd: string | null } | null;
  readonly parseErrors: readonly string[];
}

export function parsePiSessionFile(absolutePath: string, summaryBase: Omit<PiSessionSummary, "entryCount" | "leaves" | "parseStatus" | "version">): ParsedPiSession {
  if (!existsSync(absolutePath)) {
    return {
      summary: { ...summaryBase, entryCount: 0, leaves: [], parseStatus: "UNKNOWN_FORMAT", version: null },
      entries: [],
      header: null,
      parseErrors: ["SESSION_FILE_MISSING"]
    };
  }
  const parseErrors: string[] = [];
  const entries: PiEntryView[] = [];
  let header: ParsedPiSession["header"] = null;
  let version: number | null = null;
  let lineNumber = 0;
  for (const line of readFileSync(absolutePath, "utf8").split(/\r?\n/)) {
    lineNumber += 1;
    if (!line.trim()) continue;
    let raw: RawEntry;
    try { raw = JSON.parse(line) as RawEntry; }
    catch { parseErrors.push(`LINE_${lineNumber}_INVALID_JSON`); continue; }
    if (raw.type === "session") {
      const id = typeof raw.id === "string" ? raw.id : "unknown";
      version = typeof raw.version === "number" ? raw.version : null;
      header = { id, version, cwd: typeof raw.cwd === "string" ? raw.cwd : null };
      continue;
    }
    if (typeof raw.id !== "string") {
      parseErrors.push(`LINE_${lineNumber}_MISSING_ID`);
      continue;
    }
    entries.push(normalizeEntry(raw));
  }
  const leaves = findLeaves(entries);
  const parseStatus = header ? (parseErrors.length > 0 ? "PARTIAL" : "PARSED") : "UNKNOWN_FORMAT";
  return {
    summary: {
      ...summaryBase,
      entryCount: entries.length,
      leaves,
      parseStatus,
      version
    },
    entries,
    header,
    parseErrors
  };
}

export function buildBranch(entries: readonly PiEntryView[], leafId: string): PiBranchView {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const path: PiEntryView[] = [];
  const seen = new Set<string>();
  let current = byId.get(leafId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  path.reverse();
  return { sessionId: "", leafId, entries: path };
}

function normalizeEntry(raw: RawEntry): PiEntryView {
  const message = raw.message;
  const content = message?.content;
  const toolName = extractToolName(content);
  return {
    id: String(raw.id),
    parentId: typeof raw.parentId === "string" ? raw.parentId : null,
    type: typeof raw.type === "string" ? raw.type : "unknown",
    timestamp: typeof raw.timestamp === "string" ? raw.timestamp : null,
    role: typeof message?.role === "string" ? message.role : null,
    text: extractText(content),
    toolName,
    isError: message?.isError === true || raw.isError === true,
    raw
  };
}

function extractToolName(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if (record.type === "toolCall" && typeof record.name === "string") return record.name;
      if (record.type === "tool_use" && typeof record.name === "string") return record.name;
    }
  }
  return null;
}

function extractText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? null : JSON.stringify(content);
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === "string") { parts.push(item); continue; }
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") parts.push(record.text);
    else if (record.type === "toolCall" || record.type === "tool_use") {
      parts.push(`[tool:${String(record.name ?? "unknown")}] ${JSON.stringify(record.arguments ?? record.input ?? {})}`);
    } else if (record.type === "toolResult" || record.type === "tool_result") {
      parts.push(`[tool-result] ${typeof record.content === "string" ? record.content : JSON.stringify(record.content ?? "")}`);
    } else if (record.type === "image") parts.push("[image]");
  }
  return parts.join("\n");
}

function findLeaves(entries: readonly PiEntryView[]): string[] {
  const parents = new Set(entries.map((entry) => entry.parentId).filter((value): value is string => Boolean(value)));
  const leaves = entries.filter((entry) => !parents.has(entry.id)).map((entry) => entry.id);
  return leaves.slice(-20);
}
