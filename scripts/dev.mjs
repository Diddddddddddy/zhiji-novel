import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync
} from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

const ROOT = process.cwd();
const WORKSPACE_SYNC_PACKAGES = ["contracts", "storage-sqlite", "kernel", "agent-adapter", "studio"];
const dataDir = process.env.NARRATIVE_DATA_DIR
  ? resolve(process.env.NARRATIVE_DATA_DIR)
  : resolve(ROOT, "data");
if (!existsSync(dataDir)) {
  console.error(`[Launcher] Runtime data directory does not exist: ${dataDir}`);
  process.exit(1);
}
const bootstrapCapability = process.env.NARRATIVE_BOOTSTRAP_CAPABILITY || randomBytes(32).toString("base64url");
const uiHost = process.env.NARRATIVE_UI_HOST ?? "127.0.0.1";
const uiPort = Number.parseInt(process.env.NARRATIVE_UI_PORT ?? "6789", 10);
const runtimePort = Number.parseInt(process.env.NARRATIVE_RUNTIME_PORT ?? "8787", 10);
const uiOrigin = process.env.NARRATIVE_UI_ORIGIN ?? `http://${uiHost}:${uiPort}`;
const runtimeUrl = `http://127.0.0.1:${runtimePort}`;
const allowedOrigins = Array.from(new Set([uiOrigin, `http://127.0.0.1:${uiPort}`, `http://localhost:${uiPort}`]));

// T3 启动与证据：三点（launcher 启动 / Runtime ready / Vite ready）时间戳、
// PID、端口、实际 dataDir 与子进程退出码。日志优先追加到
// NARRATIVE_ACCEPTANCE_RUN_DIR/startup-log.jsonl，异常中断仍能留证。
const startupLogPath = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR
  ? resolve(process.env.NARRATIVE_ACCEPTANCE_RUN_DIR, "startup-log.jsonl")
  : null;
const launcherStartedAt = new Date().toISOString();
function record(event, fields = {}) {
  const entry = { event, at: new Date().toISOString(), ...fields };
  const line = JSON.stringify(entry);
  console.log(`[Launcher][T3] ${line}`);
  if (startupLogPath) {
    try { appendFileSync(startupLogPath, `${line}\n`); } catch { /* 证据目录不可写时不阻塞启动 */ }
  }
}
record("launcher_start", { pid: process.pid, dataDir, bootstrapCapabilitySet: Boolean(process.env.NARRATIVE_BOOTSTRAP_CAPABILITY) });

console.log("==================================================");
console.log("  Narrative OS Services Launcher");
console.log("==================================================");

const buildStartedAt = new Date().toISOString();
const build = spawnSync(process.execPath, [resolve(ROOT, "node_modules/typescript/bin/tsc"), "-b",
  "packages/contracts/tsconfig.json", "packages/storage-sqlite/tsconfig.json",
  "packages/kernel/tsconfig.json", "packages/agent-adapter/tsconfig.json",
  "packages/studio/tsconfig.json", "apps/runtime/tsconfig.json"], {
  cwd: ROOT,
  stdio: "inherit"
});
if (build.status !== 0) {
  record("runtime_build_failed", { exitCode: build.status, startedAt: buildStartedAt });
  console.error("[Launcher] Runtime build failed.");
  process.exit(build.status ?? 1);
}
record("runtime_build_ok", { startedAt: buildStartedAt });

// Windows exFAT / non-symlink fix: incrementally mirror packages/*/dist -> node_modules/@narrative-os/*/dist
function syncDirIncremental(srcDir, dstDir, stats) {
  mkdirSync(dstDir, { recursive: true });
  const srcEntries = readdirSync(srcDir, { withFileTypes: true });
  const srcNames = new Set(srcEntries.map((entry) => entry.name));

  for (const entry of srcEntries) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      syncDirIncremental(srcPath, dstPath, stats);
      continue;
    }
    if (!entry.isFile()) continue;

    const srcStat = statSync(srcPath);
    let shouldCopy = true;
    if (existsSync(dstPath)) {
      const dstStat = statSync(dstPath);
      if (
        dstStat.isFile() &&
        dstStat.size === srcStat.size &&
        srcStat.mtimeMs <= dstStat.mtimeMs &&
        dstStat.mtimeMs - srcStat.mtimeMs <= 2000
      ) {
        shouldCopy = false;
      }
    }
    if (shouldCopy) {
      copyFileSync(srcPath, dstPath);
      try {
        utimesSync(dstPath, srcStat.atime, srcStat.mtime);
      } catch {
        // Ignore utimes errors on filesystems that disallow timestamp updates
      }
      stats.copied += 1;
    }
  }

  for (const dstEntry of readdirSync(dstDir, { withFileTypes: true })) {
    if (!srcNames.has(dstEntry.name)) {
      rmSync(join(dstDir, dstEntry.name), { recursive: true, force: true });
      stats.removed += 1;
    }
  }
}

function syncWorkspacePackageDists() {
  const startedMs = Date.now();
  const stats = { copied: 0, removed: 0, syncedPackages: [], skippedPackages: [] };
  for (const pkg of WORKSPACE_SYNC_PACKAGES) {
    const pkgSrcDir = resolve(ROOT, "packages", pkg);
    const srcDist = join(pkgSrcDir, "dist");
    const pkgLinkDir = resolve(ROOT, "node_modules", "@narrative-os", pkg);
    const dstDist = join(pkgLinkDir, "dist");
    if (!existsSync(srcDist) || !existsSync(pkgLinkDir)) {
      stats.skippedPackages.push(pkg);
      continue;
    }
    let isLinked = false;
    try {
      const linkStat = lstatSync(pkgLinkDir);
      if (linkStat.isSymbolicLink() || realpathSync(pkgLinkDir) === realpathSync(pkgSrcDir)) {
        isLinked = true;
      }
    } catch {
      isLinked = false;
    }
    if (isLinked) {
      stats.skippedPackages.push(pkg);
      continue;
    }
    syncDirIncremental(srcDist, dstDist, stats);
    stats.syncedPackages.push(pkg);
  }
  const durationMs = Date.now() - startedMs;
  record("dist_sync", { ...stats, durationMs });
  if (stats.copied > 0 || stats.removed > 0) {
    console.log(
      `[Launcher] Synced non-symlinked workspace dists (${stats.copied} copied, ${stats.removed} removed in ${durationMs}ms).`
    );
  }
}

syncWorkspacePackageDists();

// 1. Start Runtime Backend Daemon and Studio Vite Dev Server in parallel
console.log(`[Launcher] Starting Narrative OS Runtime Daemon (port ${runtimePort})...`);
const backendStartedAt = new Date().toISOString();
const backend = spawn(process.execPath, [
  resolve(ROOT, process.env.NARRATIVE_BROWSER_MODEL_FIXTURE === "1"
    ? "scripts/browser-fixture-runtime.mjs"
    : "apps/runtime/dist/main.js"),
  "--port", String(runtimePort),
  "--data-dir", dataDir
], {
  stdio: "inherit",
  cwd: ROOT,
  env: {
    ...process.env,
    NARRATIVE_BOOTSTRAP_CAPABILITY: bootstrapCapability,
    NARRATIVE_ALLOWED_ORIGINS: allowedOrigins.join(","),
    NARRATIVE_RUNTIME_PORT: String(runtimePort),
    NARRATIVE_UI_PORT: String(uiPort),
    NARRATIVE_UI_ORIGIN: uiOrigin
  }
});
record("runtime_spawn", { pid: backend.pid ?? null, port: runtimePort, dataDir, startedAt: backendStartedAt,
  fixture: process.env.NARRATIVE_BROWSER_MODEL_FIXTURE === "1" });

let backendExited = false;
let backendExitCode = null;
let backendSignal = null;
backend.on("exit", (code, signal) => {
  backendExited = true;
  backendExitCode = code;
  backendSignal = signal ?? null;
  record("runtime_exit", { pid: backend.pid ?? null, exitCode: code, signal: signal ?? null });
  if (code !== 0 && code !== null) {
    console.error(`[Launcher] Backend exited with code ${code}`);
  }
});

console.log(`[Launcher] Starting Narrative OS owned Studio (${uiHost}:${uiPort}) in parallel...`);
const studioUrl = `${uiOrigin.replace(/\/$/, "")}/?runtime=${encodeURIComponent(runtimeUrl)}&bootstrap=${bootstrapCapability}`;
console.log(`[Launcher] Studio Web URL: ${studioUrl}`);
const studioStartedAt = new Date().toISOString();
const studioArgs = [
  resolve(ROOT, "apps/studio/node_modules/vite/bin/vite.js"),
  "--host", uiHost,
  "--port", String(uiPort),
  "--strictPort"
];
if (process.env.CI !== "true" && process.env.NARRATIVE_NO_OPEN !== "1") {
  studioArgs.push("--open", studioUrl);
}
const frontend = spawn(process.execPath, studioArgs, {
  cwd: resolve(ROOT, "apps/studio"),
  stdio: "inherit",
  shell: false,
  env: {
    ...process.env,
    VITE_DEV_TESTING_UI_URL: process.env.VITE_DEV_TESTING_UI_URL ?? "http://127.0.0.1:6790/devtools.html#/testing/catalog"
  }
});
record("vite_spawn", { pid: frontend.pid ?? null, host: uiHost, port: uiPort, startedAt: studioStartedAt });

frontend.on("exit", (code) => {
  record("vite_exit", { pid: frontend.pid ?? null, exitCode: code });
  console.log(`[Launcher] Studio exited with code ${code}`);
});

// 2. Poll for backend readiness（有界窗口；子进程退出立即失败，不用重试掩盖）
async function waitForBackend(maxAttempts = 300) {
  // Give a just-spawned Runtime a chance to report EADDRINUSE before probing
  // the port. Otherwise an old Runtime can make this launcher appear healthy.
  await new Promise((r) => setTimeout(r, 250));
  if (backendExited) {
    console.error(`[Launcher] Port ${runtimePort} is already occupied by another Runtime. Stop it, then restart the development launcher.`);
    record("runtime_port_conflict_early_exit");
    return false;
  }
  for (let i = 0; i < maxAttempts; i++) {
    // A healthy response from an older process on the runtime port must not be paired
    // with this launcher's fresh capability.
    if (backendExited) {
      console.error(`[Launcher] Runtime child exited before readiness (code ${backendExitCode ?? "unknown"}, signal ${backendSignal ?? "none"}).`);
      return false;
    }
    try {
      const res = await fetch(`http://127.0.0.1:${runtimePort}/health`);
      if (res.ok) {
        record("runtime_ready", { pid: backend.pid ?? null, port: runtimePort, attempts: i + 1 });
        console.log(`[Launcher] Backend is HEALTHY and listening at ${runtimeUrl}`);
        return true;
      }
    } catch {
      // connecting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  record("runtime_ready_timeout", { pid: backend.pid ?? null, exited: backendExited, exitCode: backendExitCode });
  return false;
}

// Vite ready 探测（有界窗口；只记证据，不替代 Playwright 的 webServer 等待）
async function waitForFrontend(maxAttempts = 300) {
  for (let i = 0; i < maxAttempts; i++) {
    if (frontend.exitCode !== null || frontend.signalCode !== null) return false;
    try {
      const res = await fetch(`http://${uiHost}:${uiPort}/`);
      if (res.ok) {
        record("vite_ready", { pid: frontend.pid ?? null, host: uiHost, port: uiPort, attempts: i + 1 });
        return true;
      }
    } catch {
      // connecting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  record("vite_ready_timeout", { pid: frontend.pid ?? null });
  return false;
}

async function main() {
  console.log(`[Launcher] Runtime data directory: ${dataDir}`);
  const backendCheck = waitForBackend().then((ready) => {
    if (!ready) {
      console.error("[Launcher] Backend failed to start within timeout.");
      shutdown();
    }
    return ready;
  });
  const frontendCheck = waitForFrontend();
  await Promise.all([backendCheck, frontendCheck]);
}

// 子进程树回收：Windows 上 child.kill() 只结束直接子进程，Runtime/Vite 若再派生
// 子进程就会残留并占住 8787／6789，导致下一次 `reuseExistingServer: false` 启动
// 直接报“端口已被占用”（同 F-20260926-09 的现象）。用 taskkill /T 回收整棵树。
function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    try {
      spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
      return;
    } catch { /* 回退到 child.kill */ }
  }
  try { child.kill(); } catch { /* already gone */ }
}

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n[Launcher] Shutting down services...");
  record("launcher_shutdown", { runtimeExitCode: backendExitCode });
  killTree(frontend);
  killTree(backend);
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);
process.on("exit", () => {
  // 同步路径：进程即将退出时不再打印，只回收子进程树，避免残留端口占用。
  if (shuttingDown) return;
  killTree(frontend);
  killTree(backend);
});

main().catch((err) => {
  console.error("[Launcher] Error:", err);
  record("launcher_error", { error: err instanceof Error ? err.message : String(err) });
  shutdown();
});
