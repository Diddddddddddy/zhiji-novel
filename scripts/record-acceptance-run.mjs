import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const separator = process.argv.indexOf("--");
const flags = separator < 0 ? [] : process.argv.slice(2, separator);
const command = separator < 0 ? [] : process.argv.slice(separator + 1);
const valueOf = (name) => {
  const index = flags.indexOf(name);
  return index < 0 ? undefined : flags[index + 1];
};
const caseId = valueOf("--case");
if (!caseId || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(caseId) || command.length === 0) {
  throw new Error("Usage: node scripts/record-acceptance-run.mjs --case CASE_ID [--expected TEXT] [--steps TEXT] -- executable [args...]");
}

const appData = process.env.APPDATA;
if (!appData) throw new Error("APPDATA is required: evidence must remain in the installed desktop app-data directory.");
const evidenceRoot = path.join(appData, "io.narrativeos.studio", "acceptance-evidence");
const runId = `${new Date().toISOString().replace(/[-:.]/g, "")}-${randomUUID()}`;
const runDir = path.join(evidenceRoot, runId, caseId);
await fs.mkdir(runDir, { recursive: true });

// T3 证据修正：`echo`（实时回显）与 `evidence`（写入本 run 的 stdout/stderr 日志）
// 必须分开。源码指纹用的 `git diff --binary` 输出体量极大，之前被无条件 append 进
// stdout.log，把被测命令的真实输出挤到文件尾部、并让日志变成二进制噪声。
// 只有被测命令本身才进证据日志。
const run = (executable, args, options = {}, { echo = true, evidence = true } = {}) => new Promise((resolve) => {
  const child = spawn(executable, args, { cwd: process.cwd(), shell: false, windowsHide: true, ...options });
  const stdout = [];
  const stderr = [];
  // T3：流式追加日志 —— 子进程异常中断时已完成部分仍留在磁盘上。
  // 逐块 appendFile（顺序队列 + 容错），避免新建目录上打开写流被瞬时 EPERM 阻断。
  let tail = Promise.resolve();
  const appendLog = (file, chunk) => {
    if (!evidence) return;
    tail = tail.then(() => fs.appendFile(path.join(runDir, file), chunk)).catch(() => {});
  };
  child.stdout?.on("data", (chunk) => {
    stdout.push(chunk);
    appendLog("stdout.log", chunk);
    if (echo) process.stdout.write(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr.push(chunk);
    appendLog("stderr.log", chunk);
    if (echo) process.stderr.write(chunk);
  });
  child.on("error", async (error) => {
    await tail;
    resolve({ code: null, signal: null, stdout: Buffer.concat(stdout).toString("utf8"), stderr: `${Buffer.concat(stderr).toString("utf8")}\n${error.stack ?? error}` });
  });
  child.on("close", async (code, signal) => {
    await tail;
    resolve({ code, signal, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
  });
});

const redact = (text) => text
  .replace(/(authorization\s*:\s*bearer\s+)\S+/gi, "$1[REDACTED]")
  .replace(/(api[_-]?key\s*[=:]\s*)\S+/gi, "$1[REDACTED]")
  .replace(/(?<![A-Za-z0-9_])sk-[A-Za-z0-9_-]{12,}/g, "[REDACTED_API_KEY]");

const [head, status, diff, untrackedSources] = await Promise.all([
  run("git", ["rev-parse", "HEAD"], {}, { echo: false, evidence: false }),
  run("git", ["status", "--porcelain=v1"], {}, { echo: false, evidence: false }),
  run("git", ["diff", "--binary"], {}, { echo: false, evidence: false }),
  run("git", ["ls-files", "--others", "--exclude-standard", "-z", "--", "apps", "packages", "tests", "scripts"], {}, { echo: false, evidence: false })
]);
if ([head, status, diff, untrackedSources].some((item) => item.code !== 0)) {
  throw new Error("Cannot fingerprint the current source tree; git inspection failed.");
}
const sourceHash = createHash("sha256")
  .update(head.stdout).update(status.stdout).update(diff.stdout);
let untrackedSourceFileCount = 0;
for (const relativePath of untrackedSources.stdout.split("\0").filter(Boolean).sort()) {
  const absolutePath = path.resolve(process.cwd(), relativePath);
  const stat = await fs.lstat(absolutePath);
  if (!stat.isFile()) continue;
  sourceHash.update(relativePath).update("\0").update(await fs.readFile(absolutePath));
  untrackedSourceFileCount += 1;
}
const sourceFingerprint = sourceHash.digest("hex");
const startedAt = new Date().toISOString();
const started = performance.now();

// T3：进程启动阶段即写 manifest（RUNNING）——被测命令若挂起或被打断，
// runDir 中仍有可定位的 manifest、sourceFingerprint 与流式日志。
const manifestBase = {
  runId, caseId, startedAt,
  command, cwd: process.cwd(), platform: process.platform, node: process.version,
  gitHead: head.stdout.trim(), sourceFingerprint, untrackedSourceFileCount,
  dirtyPathCount: status.stdout.split(/\r?\n/).filter(Boolean).length,
  expected: valueOf("--expected") ?? null, reproductionSteps: valueOf("--steps") ?? null,
  fixedBookProjectId: process.env.NARRATIVE_ACCEPTANCE_DATA_DIR
    ? "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306" : null,
  stdoutFile: "stdout.log", stderrFile: "stderr.log"
};
await fs.writeFile(path.join(runDir, "manifest.json"),
  `${JSON.stringify({ ...manifestBase, status: "RUNNING" }, null, 2)}\n`, { flag: "wx" });

const result = await run(command[0], command.slice(1), {
  shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(command[0]),
  env: { ...process.env, NARRATIVE_ACCEPTANCE_RUN_DIR: runDir }
}, { echo: false, evidence: true });
const finishedAt = new Date().toISOString();
process.stdout.write(redact(result.stdout));
process.stderr.write(redact(result.stderr));
const manifest = {
  ...manifestBase,
  finishedAt,
  durationMs: Math.round(performance.now() - started),
  exitCode: result.code, signal: result.signal,
  result: result.code === 0 ? "PASS" : "FAIL",
  status: "FINISHED"
};
// 完成后覆盖 RUNNING manifest（同一路径，证据目录内允许更新自己的 manifest）。
await fs.writeFile(path.join(runDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
if (process.env.NARRATIVE_ACCEPTANCE_DATA_DIR) {
  const manifestPath = process.env.NARRATIVE_ACCEPTANCE_BOOK_MANIFEST || path.join(evidenceRoot, "test-book.json");
  const bookManifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const expectedFixedDataDir = process.env.NARRATIVE_ACCEPTANCE_CLONE_OF || process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
  if (path.resolve(bookManifest.fixedDataDir) !== path.resolve(expectedFixedDataDir) ||
      bookManifest.projectId !== manifest.fixedBookProjectId) {
    throw new Error("ACCEPTANCE_FIXED_BOOK_IDENTITY_MISMATCH");
  }
  await fs.appendFile(path.join(evidenceRoot, "test-book-history.jsonl"), `${JSON.stringify({
    runId, caseId, startedAt, finishedAt, result: manifest.result,
    projectId: bookManifest.projectId,
    branchId: bookManifest.branchId,
    evidence: path.relative(evidenceRoot, runDir).replaceAll("\\", "/"),
    sourceFingerprint
  })}\n`, "utf8");
}
if (manifest.result === "FAIL") {
  const failure = [
    `# Failure ${caseId} / ${runId}`,
    "", `- Expected: ${manifest.expected ?? "not supplied"}`,
    `- Actual: exit ${String(result.code)}, signal ${String(result.signal)}`,
    `- Reproduction: ${manifest.reproductionSteps ?? command.join(" ")}`,
    `- Git: ${manifest.gitHead}, source fingerprint ${sourceFingerprint}`,
    "- Related task/audit/apply/receipt/revision IDs: fill after investigation",
    "- Input and resource versions: fill after investigation",
    "- Database before/after assertions: fill after investigation",
    "- Correlation ID and trace/screenshot: fill after investigation",
    "- Root cause and fix reference: pending investigation",
    "- Rerun runId: pending",
    "", "See stdout.log and stderr.log in this directory."
  ].join("\n");
  await fs.writeFile(path.join(runDir, "failure.md"), `${failure}\n`, { flag: "wx" });
}
process.stderr.write(`\nAcceptance evidence: ${runDir}\n`);
process.exitCode = result.code === 0 ? 0 : 1;
