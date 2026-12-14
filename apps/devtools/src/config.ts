import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export interface HostConfig {
  readonly repoRoot: string;
  readonly root: string;
  readonly devTestDbPath: string;
  readonly host: string;
  readonly port: number;
  readonly autoPort: boolean;
  readonly uiOrigins: readonly string[];
  readonly token: string;
  readonly hostId: string;
  readonly maxConcurrentRuns: number;
  readonly playwrightDataDir: string | null;
  readonly appDataEvidenceRoot: string | null;
  readonly jsonLogs: boolean;
}

function splitList(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(/[;,]/).map((item) => item.trim()).filter(Boolean);
}

export function loadConfig(argv: readonly string[]): HostConfig {
  let root = process.env.DEV_TESTING_ROOT
    ? resolve(process.env.DEV_TESTING_ROOT)
    : resolve(process.cwd(), "test-results/acceptance-evidence/dev-testing");
  let devTestDbPath = process.env.DEV_TESTING_DB_PATH
    ? resolve(process.env.DEV_TESTING_DB_PATH)
    : resolve(process.cwd(), "data/narrative.db");
  let port = Number.parseInt(process.env.DEV_TESTING_PORT ?? "8790", 10);
  let host = process.env.DEV_TESTING_HOST ?? "127.0.0.1";
  let autoPort = process.env.DEV_TESTING_AUTO_PORT !== "0";
  let token = process.env.DEV_TESTING_TOKEN ?? randomBytes(24).toString("base64url");
  let playwrightDataDir = process.env.DEV_TESTING_PLAYWRIGHT_DATA_DIR ?? null;
  let jsonLogs = false;
  const uiOrigins = new Set<string>([
    "http://localhost:6790",
    "http://127.0.0.1:6790",
    "http://localhost:6789",
    "http://127.0.0.1:6789"
  ]);
  for (const origin of splitList(process.env.DEV_TESTING_UI_ORIGIN)) uiOrigins.add(origin);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const value = argv[i + 1];
    if ((arg === "--root" || arg === "--db" || arg === "--port" || arg === "--host" || arg === "--token" ||
         arg === "--ui-origin" || arg === "--playwright-data-dir") && value === undefined) {
      throw new Error(`Missing value for ${arg}`);
    }
    if (arg === "--root" && value) { root = resolve(value); i += 1; }
    else if (arg === "--db" && value) { devTestDbPath = resolve(value); i += 1; }
    else if (arg === "--port" && value) { port = Number.parseInt(value, 10); i += 1; }
    else if (arg === "--host" && value) { host = value; i += 1; }
    else if (arg === "--token" && value) { token = value; i += 1; }
    else if (arg === "--ui-origin" && value) { uiOrigins.add(value); i += 1; }
    else if (arg === "--playwright-data-dir" && value) { playwrightDataDir = resolve(value); i += 1; }
    else if (arg === "--no-auto-port") { autoPort = false; }
    else if (arg === "--json-logs") { jsonLogs = true; }
    else if (arg === "--help") { throw new Error("DEV_TESTING_HELP"); }
    else if (arg.startsWith("--")) { throw new Error(`Unknown option: ${arg}`); }
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid port: ${String(port)}`);
  if (host !== "127.0.0.1" && host !== "localhost") throw new Error("Dev Test Host must bind to a loopback host");

  const appData = process.env.APPDATA;
  const appDataEvidenceRoot = appData ? resolve(appData, "io.narrativeos.studio", "acceptance-evidence") : null;
  const resolvedPlaywrightDataDir = playwrightDataDir && existsSync(playwrightDataDir)
    ? playwrightDataDir
    : findExistingAcceptanceDataDir();

  return {
    repoRoot: process.cwd(),
    root,
    devTestDbPath,
    host,
    port,
    autoPort,
    uiOrigins: Array.from(uiOrigins),
    token,
    hostId: `devtest-${randomBytes(6).toString("hex")}`,
    maxConcurrentRuns: 1,
    playwrightDataDir: resolvedPlaywrightDataDir,
    appDataEvidenceRoot: appDataEvidenceRoot && existsSync(appDataEvidenceRoot) ? appDataEvidenceRoot : null,
    jsonLogs
  };
}

function findExistingAcceptanceDataDir(): string | null {
  const candidates = [
    resolve(process.cwd(), "test-results/acceptance-evidence/knowledge-closure-20261013"),
    resolve(process.cwd(), "test-results/acceptance-evidence/optimization-20261013")
  ];
  for (const candidate of candidates) if (existsSync(resolve(candidate, "narrative.db"))) return candidate;
  return null;
}
