import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type {
  CatalogModule,
  CatalogPreset,
  CatalogResponse,
  DiscoveredCase,
  DiscoveredFile,
  DiscoveryStatus,
  RunnerIdentity,
  TestDefinition
} from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import { runCommand } from "./process.js";
import { nowIso, sha256, toPosix } from "./util.js";

export interface RegistryFile {
  readonly schemaVersion: string;
  readonly registryVersion: string;
  readonly runners: readonly RunnerIdentity[];
  readonly modules: readonly CatalogModule[];
  readonly suites: readonly TestDefinition[];
  readonly presets: readonly CatalogPreset[];
}

interface VitestListItem {
  readonly name: string;
  readonly file: string;
  readonly projectName?: string;
}

interface PlaywrightSpec {
  readonly title: string;
  readonly file: string;
  readonly tests?: readonly { readonly title: string; readonly projectName?: string }[];
}

interface PlaywrightSuite {
  readonly title: string;
  readonly file?: string;
  readonly specs?: readonly PlaywrightSpec[];
  readonly suites?: readonly PlaywrightSuite[];
}

interface PlaywrightReport {
  readonly suites?: readonly PlaywrightSuite[];
}

interface DiscoveryCache {
  readonly at: number;
  readonly value: CatalogResponse;
}

const CACHE_TTL_MS = 5 * 60_000;
let cache: DiscoveryCache | null = null;

export function invalidateCatalog(): void {
  cache = null;
}

export function loadRegistry(repoRoot: string): RegistryFile {
  const path = resolve(repoRoot, "tests/dev-testing/catalog.json");
  const registry = JSON.parse(readFileSync(path, "utf8")) as RegistryFile;
  const suiteIds = new Set<string>();
  for (const suite of registry.suites) {
    if (suiteIds.has(suite.suiteId)) throw new Error(`Duplicate suiteId in registry: ${suite.suiteId}`);
    suiteIds.add(suite.suiteId);
  }
  return registry;
}

export async function buildCatalog(config: HostConfig, registry: RegistryFile, force = false): Promise<CatalogResponse> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  const scannedFiles = scanTestFiles(config.repoRoot);
  const ignored = findIgnoredFiles(config.repoRoot, scannedFiles);
  const discoveryErrors: { runnerId: string; message: string }[] = [];
  const discoveredCases: DiscoveredCase[] = [];
  const discoveredByFile = new Map<string, DiscoveredCase[]>();
  const runnerVersions = Object.fromEntries(registry.runners.map((runner) => [runner.runnerId, runner.version]));

  const vitest = await discoverVitestRoot(config, registry);
  if (vitest.error) discoveryErrors.push({ runnerId: "vitest-root", message: vitest.error });
  for (const item of vitest.cases) {
    const relativeFile = relativePosix(config.repoRoot, item.file);
    const suite = findSuiteForFile(registry, relativeFile, "vitest-root");
    const testId = `${item.projectName ?? "root"}|${relativeFile}|${item.name}`;
    const discovered: DiscoveredCase = {
      testId,
      caseId: `case-${sha256(testId).slice(0, 16)}`,
      suiteId: suite?.suiteId ?? null,
      runnerId: "vitest-root",
      project: item.projectName ?? "root",
      file: relativeFile,
      name: item.name
    };
    discoveredCases.push(discovered);
    appendToMap(discoveredByFile, relativeFile, discovered);
  }

  const playwright = await discoverPlaywright(config, registry);
  if (playwright.error) discoveryErrors.push({ runnerId: "playwright", message: playwright.error });
  for (const item of playwright.cases) {
    const relativeFile = relativePosix(config.repoRoot, item.file);
    const suite = findSuiteForFile(registry, relativeFile, "playwright");
    const testId = `browser|${relativeFile}|${item.name}`;
    const discovered: DiscoveredCase = {
      testId,
      caseId: `case-${sha256(testId).slice(0, 16)}`,
      suiteId: suite?.suiteId ?? null,
      runnerId: "playwright",
      project: "browser",
      file: relativeFile,
      name: item.name
    };
    discoveredCases.push(discovered);
    appendToMap(discoveredByFile, relativeFile, discovered);
  }

  const studio = discoverStudio(config, registry, scannedFiles, ignored);
  for (const error of studio.errors) discoveryErrors.push(error);

  const files = new Map<string, DiscoveredFile>();
  for (const suite of registry.suites) {
    for (const selector of suite.selectors) {
      if (selector.kind !== "FILE") continue;
      if (files.has(selector.value)) continue;
      const ignoredByGit = ignored.has(selector.value);
      const exists = scannedFiles.includes(selector.value);
      if (!exists) {
        files.set(selector.value, {
          runnerId: suite.runnerId,
          file: selector.value,
          status: "UNAVAILABLE",
          suiteIds: [suite.suiteId],
          ignoredByGit,
          caseCount: 0,
          caseDiscovery: "UNAVAILABLE",
          reason: "FILE_MISSING"
        });
        continue;
      }
      const cases = discoveredByFile.get(selector.value) ?? [];
      let status: DiscoveryStatus = "REGISTERED";
      let caseDiscovery: "RUNNER" | "UNAVAILABLE" = "RUNNER";
      let reason: string | null = null;
      if (suite.runnerId === "vitest-studio") {
        status = ignoredByGit ? "IGNORED_LOCAL_SOURCE" : "REGISTERED";
        caseDiscovery = "UNAVAILABLE";
        reason = "STUDIO_VITEST_1_6_1_NO_LIST_JSON";
      } else if (suite.runnerId === "vitest-root" && vitest.error) {
        status = "DISCOVERY_ERROR";
        caseDiscovery = "UNAVAILABLE";
        reason = vitest.error;
      } else if (suite.runnerId === "playwright" && playwright.error) {
        status = "DISCOVERY_ERROR";
        caseDiscovery = "UNAVAILABLE";
        reason = playwright.error;
      } else if (cases.length === 0) {
        reason = "ZERO_COLLECTED_CASES";
      }
      files.set(selector.value, {
        runnerId: suite.runnerId,
        file: selector.value,
        status,
        suiteIds: registry.suites.filter((candidate) =>
          candidate.runnerId === suite.runnerId &&
          candidate.selectors.some((item) => item.kind === "FILE" && item.value === selector.value)
        ).map((candidate) => candidate.suiteId),
        ignoredByGit,
        caseCount: cases.length,
        caseDiscovery,
        reason
      });
    }
  }
  for (const file of scannedFiles) {
    if (files.has(file)) continue;
    files.set(file, {
      runnerId: "unknown",
      file,
      status: "UNREGISTERED",
      suiteIds: [],
      ignoredByGit: ignored.has(file),
      caseCount: (discoveredByFile.get(file) ?? []).length,
      caseDiscovery: "UNAVAILABLE",
      reason: "NOT_IN_REGISTRY"
    });
  }

  const discoveredFiles = Array.from(files.values()).sort((left, right) => left.file.localeCompare(right.file));
  const counts = {
    suites: registry.suites.length,
    discoveredFiles: discoveredFiles.length,
    discoveredCases: discoveredCases.length,
    registeredFiles: discoveredFiles.filter((file) => file.status === "REGISTERED").length,
    unregisteredFiles: discoveredFiles.filter((file) => file.status === "UNREGISTERED").length,
    unavailableFiles: discoveredFiles.filter((file) => file.status === "UNAVAILABLE").length,
    ignoredLocalFiles: discoveredFiles.filter((file) => file.status === "IGNORED_LOCAL_SOURCE").length
  };
  const value: CatalogResponse = {
    schemaVersion: registry.schemaVersion,
    generatedAt: nowIso(),
    registryVersion: registry.registryVersion,
    modules: registry.modules,
    suites: registry.suites,
    presets: registry.presets,
    runners: registry.runners.map((runner) => {
      if (runner.runnerId === "vitest-studio") {
        return { ...runner, version: readStudioVitestVersion(config.repoRoot) ?? runner.version };
      }
      return runner;
    }),
    discoveredFiles,
    discoveredCases,
    discoveryErrors,
    counts
  };
  cache = { at: Date.now(), value };
  return value;
}

function readStudioVitestVersion(repoRoot: string): string | null {
  try {
    const studio = JSON.parse(readFileSync(resolve(repoRoot, "apps/studio/package.json"), "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    return studio.devDependencies?.vitest?.replace(/^[~^]/, "") ?? null;
  } catch {
    return null;
  }
}

function appendToMap(map: Map<string, DiscoveredCase[]>, key: string, value: DiscoveredCase): void {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}

function findSuiteForFile(registry: RegistryFile, file: string, runnerId: string): TestDefinition | undefined {
  return registry.suites.find((suite) =>
    suite.runnerId === runnerId && suite.selectors.some((selector) => selector.kind === "FILE" && selector.value === file)
  );
}

function relativePosix(repoRoot: string, file: string): string {
  return toPosix(isAbsolute(file) ? relative(repoRoot, file) : file);
}

export function scanTestFiles(repoRoot: string): string[] {
  const results: string[] = [];
  const walk = (directory: string): void => {
    let entries;
    try { entries = readdirSync(resolve(repoRoot, directory), { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const relativePath = toPosix(`${directory}/${entry.name}`);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
        walk(relativePath);
      } else if (/\.(test|spec)\.(ts|tsx|js|mjs)$/.test(entry.name)) {
        results.push(relativePath);
      }
    }
  };
  walk("tests");
  walk("apps/studio/tests");
  walk("apps/studio/src");
  return results.sort();
}

function findIgnoredFiles(repoRoot: string, files: readonly string[]): Set<string> {
  if (files.length === 0) return new Set();
  const result = spawnSync("git", ["check-ignore", "--stdin"], {
    cwd: repoRoot,
    input: files.join("\n"),
    encoding: "utf8",
    windowsHide: true
  });
  return new Set((result.stdout ?? "").split(/\r?\n/).map((line) => toPosix(line.trim())).filter(Boolean));
}

async function discoverVitestRoot(config: HostConfig, registry: RegistryFile): Promise<{ cases: VitestListItem[]; error: string | null }> {
  const vitest = registry.runners.find((runner) => runner.runnerId === "vitest-root");
  if (!vitest) return { cases: [], error: "VITEST_ROOT_RUNNER_MISSING" };
  const result = await runCommand({
    executable: process.execPath,
    args: ["node_modules/vitest/vitest.mjs", "list", "--workspace", vitest.configPath, "--json"],
    cwd: config.repoRoot,
    timeoutMs: 180_000,
    maxCapturedBytes: 32 * 1024 * 1024
  });
  if (result.exitCode !== 0) {
    return { cases: [], error: `VITEST_LIST_FAILED exit=${String(result.exitCode)} ${result.stderr.slice(-1200)}` };
  }
  try {
    const parsed = extractJson(result.stdout) as VitestListItem[];
    if (!Array.isArray(parsed)) throw new Error("Vitest list output is not an array");
    return { cases: parsed.filter((item) => typeof item.name === "string" && typeof item.file === "string"), error: null };
  } catch (error) {
    return { cases: [], error: `VITEST_LIST_PARSE_FAILED: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function discoverPlaywright(config: HostConfig, registry: RegistryFile): Promise<{ cases: { file: string; name: string }[]; error: string | null }> {
  const playwright = registry.runners.find((runner) => runner.runnerId === "playwright");
  if (!playwright) return { cases: [], error: "PLAYWRIGHT_RUNNER_MISSING" };
  if (!config.playwrightDataDir) return { cases: [], error: "PLAYWRIGHT_DISCOVERY_REQUIRES_ACCEPTANCE_DATA_DIR" };
  const result = await runCommand({
    executable: process.execPath,
    args: ["node_modules/@playwright/test/cli.js", "test", "--list", "--reporter=json", "--config", playwright.configPath],
    cwd: config.repoRoot,
    env: { ...process.env, NARRATIVE_ACCEPTANCE_DATA_DIR: config.playwrightDataDir },
    timeoutMs: 180_000,
    maxCapturedBytes: 32 * 1024 * 1024
  });
  if (result.exitCode !== 0) {
    return { cases: [], error: `PLAYWRIGHT_LIST_FAILED exit=${String(result.exitCode)} ${result.stderr.slice(-1200)}` };
  }
  try {
    const report = extractJson(result.stdout) as PlaywrightReport;
    const cases: { file: string; name: string }[] = [];
    const visit = (suite: PlaywrightSuite, titles: string[]): void => {
      const nextTitles = suite.title && !/\.spec\.ts$/.test(suite.title) ? [...titles, suite.title] : titles;
      for (const spec of suite.specs ?? []) {
        const fullTitle = [...nextTitles, spec.title].filter(Boolean).join(" > ");
        const resolvedFile = spec.file ? resolve(config.repoRoot, "tests/browser", spec.file) : "";
        const tests = spec.tests ?? [];
        if (tests.length === 0) cases.push({ file: resolvedFile, name: fullTitle });
        else for (const test of tests) {
          const name = test.title && test.title !== spec.title ? `${fullTitle} > ${test.title}` : fullTitle;
          cases.push({ file: resolvedFile, name });
        }
      }
      for (const child of suite.suites ?? []) visit(child, nextTitles);
    };
    for (const suite of report.suites ?? []) visit(suite, []);
    return { cases, error: null };
  } catch (error) {
    return { cases: [], error: `PLAYWRIGHT_LIST_PARSE_FAILED: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function discoverStudio(config: HostConfig, registry: RegistryFile, scannedFiles: readonly string[], ignored: Set<string>): { errors: { runnerId: string; message: string }[] } {
  const studioRunner = registry.runners.find((runner) => runner.runnerId === "vitest-studio");
  if (!studioRunner) return { errors: [{ runnerId: "vitest-studio", message: "STUDIO_RUNNER_MISSING" }] };
  const studioFiles = scannedFiles.filter((file) => file.startsWith("apps/studio/tests/"));
  if (studioFiles.length === 0) {
    return { errors: [{ runnerId: "vitest-studio", message: "STUDIO_TEST_FILES_NOT_FOUND" }] };
  }
  return { errors: [] };
}

function extractJson(text: string): unknown {
  const arrayStart = text.indexOf("[");
  const objectStart = text.indexOf("{");
  const starts = [arrayStart, objectStart].filter((index) => index >= 0);
  if (starts.length === 0) throw new Error("No JSON payload in runner output");
  const start = Math.min(...starts);
  const end = text[start] === "[" ? text.lastIndexOf("]") : text.lastIndexOf("}");
  if (end <= start) throw new Error("Unterminated JSON payload in runner output");
  return JSON.parse(text.slice(start, end + 1));
}
