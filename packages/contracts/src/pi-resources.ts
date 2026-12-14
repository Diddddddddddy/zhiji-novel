/**
 * contracts/src/pi-resources.ts
 *
 * Normalized contract for Pi-native and Narrative OS resources:
 * Skills, Extensions, MCP Server configurations, and Commands.
 *
 * Design invariant:
 * - Skills are plain Markdown (SKILL.md) with YAML frontmatter.
 * - Resources are strictly scoped (bundled / global / project).
 * - Third-party or user resources cannot escalate privileges or write directly to Canon.
 */

export type ResourceKind = "skill" | "extension" | "mcp" | "command";
export type ResourceSource = "bundled" | "global" | "project" | "inline" | "mcp";
export type ResourceScope = "global" | "project";
export type ResourceLoadState = "loaded" | "error" | "disabled" | "pending";
export type SkillLayer = "UNIVERSAL" | "GENRE" | "PROJECT";
export type SkillAutoInjectPolicy = "ALWAYS" | "ROLE_MATCH" | "EXPLICIT";

export interface NormalizedResource {
  readonly id: string;
  readonly name: string;
  readonly kind: ResourceKind;
  readonly source: ResourceSource;
  readonly scope: ResourceScope;
  readonly version: string;
  readonly description: string;
  readonly pathRef?: string | undefined;
  readonly enabled: boolean;
  readonly loadState: ResourceLoadState;
  readonly diagnostics: readonly string[];
  readonly capabilities?: readonly string[] | undefined;
}

export interface SkillFrontmatter {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly scope?: ResourceScope | "bundled" | undefined;
  readonly version?: string | undefined;
  readonly layer?: SkillLayer | undefined;
  readonly autoInject?: SkillAutoInjectPolicy | undefined;
  readonly roles?: readonly string[] | undefined;
  readonly injectBudgetChars?: number | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly applicableContext?: string | undefined;
  readonly invariants?: readonly string[] | undefined;
  readonly [key: string]: unknown;
}

export interface InjectedSkillReceipt {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly layer: SkillLayer;
  readonly scope: ResourceScope | "bundled";
  readonly source: ResourceSource;
  readonly contentHash: string;
  readonly injectedChars: number;
  readonly truncated: boolean;
}

export interface NormalizedSkillResource extends NormalizedResource {
  readonly kind: "skill";
  readonly frontmatter?: SkillFrontmatter | undefined;
  readonly content?: string | undefined;
  readonly isReadOnly?: boolean | undefined;
}

export interface SkillDetail {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly scope: ResourceScope | "bundled";
  readonly source: ResourceSource;
  readonly version: string;
  readonly pathRef?: string | undefined;
  readonly enabled: boolean;
  readonly frontmatter: SkillFrontmatter;
  readonly markdownBody: string;
  readonly rawContent: string;
  readonly isReadOnly: boolean;
  readonly diagnostics: readonly string[];
}

export interface SaveSkillInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly description: string;
  readonly scope: ResourceScope;
  readonly projectId?: string | null | undefined;
  readonly markdownBody: string;
  readonly frontmatter?: Record<string, unknown> | undefined;
  readonly enabled?: boolean | undefined;
}

export interface DeleteSkillInput {
  readonly id: string;
  readonly scope: ResourceScope;
  readonly projectId?: string | null | undefined;
}

export interface ToggleSkillInput {
  readonly id: string;
  readonly enabled: boolean;
  readonly scope?: ResourceScope | undefined;
  readonly projectId?: string | null | undefined;
}

export interface McpServerConfig {
  readonly id: string;
  readonly name: string;
  readonly transport: "stdio" | "http";
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly url?: string | undefined;
  readonly env?: Record<string, string> | undefined;
  readonly enabled: boolean;
  readonly scope: ResourceScope;
  readonly projectId?: string | null | undefined;
  /** Author-reviewed read-only tool names. An MCP annotation alone never grants model access. */
  readonly approvedReadTools?: readonly string[] | undefined;
  readonly discoveredReadTools?: readonly string[] | undefined;
  readonly toolsCount?: number | undefined;
  readonly lastStatus?: "connected" | "disconnected" | "error" | undefined;
  readonly errorMessage?: string | undefined;
}

export interface McpToolInfo {
  readonly name: string;
  readonly description: string;
  readonly serverId: string;
  readonly inputSchema?: Record<string, unknown> | undefined;
  readonly readOnlyHint?: boolean | undefined;
}

/**
 * Parses SKILL.md containing YAML frontmatter and markdown body.
 */
export function parseSkillMarkdown(raw: string): {
  frontmatter: SkillFrontmatter;
  body: string;
} {
  const normalized = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);

  if (!match) {
    return {
      frontmatter: {},
      body: normalized.trim()
    };
  }

  const rawYaml = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  const frontmatter: Record<string, unknown> = {};

  const parseScalar = (rawVal: string): unknown => {
    const val = rawVal.trim();
    if (val === "true") return true;
    if (val === "false") return false;
    if (/^\d+$/.test(val)) return parseInt(val, 10);
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      return val.slice(1, -1);
    }
    return val;
  };

  let activeArrayKey: string | null = null;
  for (const rawLine of rawYaml.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    // Multi-line YAML sequence item under activeArrayKey: "  - ITEM"
    if (activeArrayKey && /^-\s+/.test(trimmed)) {
      const itemVal = parseScalar(trimmed.replace(/^-\s+/, ""));
      const arr = frontmatter[activeArrayKey];
      if (Array.isArray(arr)) {
        arr.push(itemVal);
      }
      continue;
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) {
      activeArrayKey = null;
      continue;
    }

    const key = trimmed.slice(0, colonIdx).trim();
    const valStr = trimmed.slice(colonIdx + 1).trim();

    if (valStr === "") {
      // Potentially followed by block-style YAML list lines
      frontmatter[key] = [];
      activeArrayKey = key;
      continue;
    }

    activeArrayKey = null;
    if (valStr.startsWith("[") && valStr.endsWith("]")) {
      const inner = valStr.slice(1, -1).trim();
      frontmatter[key] = inner
        ? inner.split(",").map((part) => parseScalar(part)).filter((item) => item !== "")
        : [];
      continue;
    }

    frontmatter[key] = parseScalar(valStr);
  }

  return {
    frontmatter,
    body
  };
}

/**
 * Serializes frontmatter and markdown body into SKILL.md content.
 */
export function serializeSkillMarkdown(
  frontmatter: Record<string, unknown>,
  body: string
): string {
  const lines: string[] = ["---"];
  for (const [key, val] of Object.entries(frontmatter)) {
    if (val === undefined || val === null) continue;
    if (typeof val === "string") {
      lines.push(`${key}: ${val}`);
    } else if (typeof val === "boolean" || typeof val === "number") {
      lines.push(`${key}: ${val}`);
    } else if (Array.isArray(val)) {
      lines.push(`${key}:`);
      for (const item of val) {
        lines.push(`  - ${item}`);
      }
    } else {
      lines.push(`${key}: ${JSON.stringify(val)}`);
    }
  }
  lines.push("---");
  lines.push("");
  lines.push(body.trim());
  lines.push("");
  return lines.join("\n");
}

export function validateSkillIdentifier(name: string): boolean {
  return /^[a-z0-9][a-z0-9-_]{1,63}$/i.test(name);
}
