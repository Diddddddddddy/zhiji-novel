import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { existsSync } from "node:fs";

const ROOT = process.cwd();
const NO_OPEN = process.env.DEV_TESTING_NO_OPEN === "1";
const HOST_PORT = Number.parseInt(process.env.DEV_TESTING_PORT ?? "8790", 10);
const UI_PORT_PREFERRED = Number.parseInt(process.env.DEV_TESTING_UI_PORT ?? "6790", 10);

function log(message) { console.log("[dev:testing] " + message); }

function isPortFree(port) {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.once("error", () => resolvePort(false));
    server.once("listening", () => server.close(() => resolvePort(true)));
    server.listen(port, "127.0.0.1");
  });
}

async function pickUiPort() {
  for (let offset = 0; offset < 20; offset += 1) {
    const candidate = UI_PORT_PREFERRED + offset;
    if (await isPortFree(candidate)) return candidate;
  }
  throw new Error("No free UI port near " + String(UI_PORT_PREFERRED));
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
    return;
  }
  try { child.kill(); } catch { /* already gone */ }
}

const build = spawnSync(process.execPath, [
  resolve(ROOT, "node_modules/typescript/bin/tsc"),
  "-b",
  "apps/devtools/tsconfig.json"
], { cwd: ROOT, stdio: "inherit", windowsHide: true, shell: false });
if (build.status !== 0) {
  console.error("[dev:testing] Dev Test Host build failed.");
  process.exit(build.status ?? 1);
}
if (!existsSync(resolve(ROOT, "apps/devtools/dist/main.js"))) {
  console.error("[dev:testing] Dev Test Host build did not produce dist/main.js.");
  process.exit(1);
}

const uiPort = await pickUiPort();
const host = spawn(process.execPath, [
  resolve(ROOT, "apps/devtools/dist/main.js"),
  "--port", String(HOST_PORT),
  "--ui-origin", "http://localhost:" + String(uiPort),
  "--ui-origin", "http://127.0.0.1:" + String(uiPort)
], {
  cwd: ROOT,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
  shell: false,
  env: { ...process.env, DEV_TESTING_AUTO_PORT: "1" }
});

let ready = null;
let hostOutput = "";
host.stdout.on("data", (chunk) => {
  const text = chunk.toString("utf8");
  hostOutput += text;
  process.stdout.write(text);
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("DEV_TESTING_READY ")) continue;
    try { ready = JSON.parse(line.slice("DEV_TESTING_READY ".length)); } catch { /* ignore */ }
  }
});
host.stderr.on("data", (chunk) => process.stderr.write(chunk));
host.on("exit", (code) => {
  if (!ready) console.error("[dev:testing] Dev Test Host exited before ready with code " + String(code));
});

async function waitForReady(timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (ready) return ready;
    if (host.exitCode !== null) throw new Error("Dev Test Host exited with code " + String(host.exitCode) + "\n" + hostOutput.slice(-3000));
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error("Dev Test Host did not become ready within " + String(timeoutMs) + "ms");
}

let studio = null;
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log("Shutting down services...");
  killTree(studio);
  killTree(host);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", () => {
  if (shuttingDown) return;
  killTree(studio);
  killTree(host);
});

try {
  const info = await waitForReady();
  const uiUrl = "http://localhost:" + String(uiPort) + "/devtools.html?token=" + encodeURIComponent(info.token) + "#/testing/catalog";
  log("Dev Test Host: " + info.url);
  log("Dev Test UI:   " + uiUrl);
  log("Evidence root: " + info.root);
  const viteArgs = [
    resolve(ROOT, "apps/studio/node_modules/vite/bin/vite.js"),
    "--port", String(uiPort),
    "--strictPort"
  ];
  if (!NO_OPEN && process.env.CI !== "true") viteArgs.push("--open", uiUrl);
  studio = spawn(process.execPath, viteArgs, {
    cwd: resolve(ROOT, "apps/studio"),
    stdio: "inherit",
    shell: false,
    windowsHide: true,
    env: {
      ...process.env,
      DEV_TESTING_HOST_URL: info.url,
      DEV_TESTING_UI_ORIGIN: "http://localhost:" + String(uiPort),
      VITE_DEV_TESTING_UI_PORT: String(uiPort),
      VITE_DEV_TESTING_UI_URL: "http://localhost:" + String(uiPort) + "/devtools.html#/testing/catalog"
    }
  });
  studio.on("exit", (code) => {
    log("Studio devtools UI exited with code " + String(code));
    shutdown();
  });
} catch (error) {
  console.error("[dev:testing] " + (error instanceof Error ? error.message : String(error)));
  shutdown();
}
