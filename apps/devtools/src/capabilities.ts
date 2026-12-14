import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HostConfig } from "./config.js";
import type { RunStore } from "./store.js";

export interface DesktopCapability {
  readonly available: boolean;
  readonly platform: string;
  readonly tauriCli: boolean;
  readonly tauriConfig: boolean;
  readonly sidecar: boolean;
  readonly edge: boolean;
  readonly fixedBookSources: readonly string[];
  readonly reasons: readonly string[];
}

export interface HostCapabilities {
  readonly desktop: DesktopCapability;
  readonly traceViewer: boolean;
  readonly modelProfiles: readonly { readonly sourceId: string; readonly activeProfileId: string | null; readonly profiles: readonly string[] }[];
}

export function detectCapabilities(config: HostConfig, store: RunStore): HostCapabilities {
  const reasons: string[] = [];
  const platform = process.platform;
  if (platform !== "win32") reasons.push("WINDOWS_REQUIRED");
  const tauriCli = existsSync(resolve(config.repoRoot, "apps/studio/node_modules/@tauri-apps/cli/tauri.js"));
  if (!tauriCli) reasons.push("TAURI_CLI_MISSING");
  const tauriConfig = existsSync(resolve(config.repoRoot, "apps/studio/src-tauri/tauri.dev.conf.json"));
  if (!tauriConfig) reasons.push("TAURI_DEV_CONFIG_MISSING");
  const sidecar = existsSync(resolve(config.repoRoot, "apps/studio/src-tauri/runtime-sidecar"));
  if (!sidecar) reasons.push("RUNTIME_SIDECAR_MISSING");
  const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"]
    .some((path) => existsSync(path));
  if (!edge) reasons.push("MSEDGE_MISSING");
  const fixedBookSources: string[] = [];
  for (const source of store.listSources()) {
    if (!source.available) continue;
    try {
      const db = new DatabaseSync(resolve(source.path, "narrative.db"), { readOnly: true });
      try {
        const row = db.prepare("SELECT project_id FROM narrative_projects WHERE project_id = ?").get("prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306") as { project_id?: string } | undefined;
        if (row?.project_id) fixedBookSources.push(source.sourceId);
      } finally { db.close(); }
    } catch {
      // Not every source is a data clone.
    }
  }
  if (fixedBookSources.length === 0) reasons.push("FIXED_ACCEPTANCE_BOOK_SOURCE_MISSING");
  const modelProfiles: { sourceId: string; activeProfileId: string | null; profiles: string[] }[] = [];
  for (const source of store.listSources()) {
    if (!source.available) continue;
    try {
      const settings = JSON.parse(readFileSync(resolve(source.path, "settings.json"), "utf8")) as {
        activeProfileId?: string;
        profiles?: Record<string, { id?: string }>;
      };
      modelProfiles.push({
        sourceId: source.sourceId,
        activeProfileId: settings.activeProfileId ?? null,
        profiles: Object.keys(settings.profiles ?? {})
      });
    } catch { /* no model settings */ }
  }
  return {
    desktop: {
      available: reasons.length === 0,
      platform,
      tauriCli,
      tauriConfig,
      sidecar,
      edge,
      fixedBookSources,
      reasons
    },
    traceViewer: true,
    modelProfiles
  };
}
