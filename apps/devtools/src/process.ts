import { spawn, spawnSync, type ChildProcess } from "node:child_process";

export interface CommandResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly durationMs: number;
}

export interface CommandOptions {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly timeoutMs?: number | undefined;
  readonly onStdout?: ((chunk: string) => void) | undefined;
  readonly onStderr?: ((chunk: string) => void) | undefined;
  readonly maxCapturedBytes?: number | undefined;
}

interface MutableResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  startedAt: number;
}

const MAX_CAPTURE_DEFAULT = 8 * 1024 * 1024;

export interface SupervisedCommand {
  readonly pid: number | null;
  readonly result: Promise<CommandResult>;
  cancel(): void;
}

export function spawnCommand(options: CommandOptions): SupervisedCommand {
  const startedAt = Date.now();
  const maxCaptured = options.maxCapturedBytes ?? MAX_CAPTURE_DEFAULT;
  const state: MutableResult = { exitCode: null, signal: null, timedOut: false, cancelled: false, startedAt };
  let stdout = "";
  let stderr = "";
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let timer: NodeJS.Timeout | null = null;
  let child: ChildProcess;
  try {
    child = spawn(options.executable, [...options.args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    return {
      pid: null,
      result: Promise.resolve({
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false,
        cancelled: false,
        durationMs: Date.now() - startedAt
      }),
      cancel: () => undefined
    };
  }

  const capture = (chunk: Buffer, stream: "stdout" | "stderr"): void => {
    const text = chunk.toString("utf8");
    if (stream === "stdout") {
      options.onStdout?.(text);
      if (!stdoutTruncated) {
        stdout += text;
        if (stdout.length > maxCaptured) {
          stdout = stdout.slice(0, maxCaptured);
          stdoutTruncated = true;
        }
      }
    } else {
      options.onStderr?.(text);
      if (!stderrTruncated) {
        stderr += text;
        if (stderr.length > maxCaptured) {
          stderr = stderr.slice(0, maxCaptured);
          stderrTruncated = true;
        }
      }
    }
  };
  child.stdout?.on("data", (chunk: Buffer) => capture(chunk, "stdout"));
  child.stderr?.on("data", (chunk: Buffer) => capture(chunk, "stderr"));

  const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
    if (timer) { clearTimeout(timer); timer = null; }
    state.exitCode = exitCode;
    state.signal = signal;
  };
  const result = new Promise<CommandResult>((resolveResult) => {
    child.on("error", (error) => {
      finish(null, null);
      stderr += `\n${error.message}`;
      resolveResult({
        exitCode: null,
        signal: null,
        stdout,
        stderr,
        timedOut: state.timedOut,
        cancelled: state.cancelled,
        durationMs: Date.now() - startedAt
      });
    });
    child.on("close", (code, signal) => {
      finish(code, signal);
      resolveResult({
        exitCode: code,
        signal,
        stdout: stdoutTruncated ? `${stdout}\n...[stdout truncated]` : stdout,
        stderr: stderrTruncated ? `${stderr}\n...[stderr truncated]` : stderr,
        timedOut: state.timedOut,
        cancelled: state.cancelled,
        durationMs: Date.now() - startedAt
      });
    });
  });

  if (options.timeoutMs && options.timeoutMs > 0) {
    timer = setTimeout(() => {
      state.timedOut = true;
      killProcessTree(child.pid ?? null);
    }, options.timeoutMs);
  }

  const cancel = (): void => {
    if (state.exitCode !== null || child.killed) return;
    state.cancelled = true;
    killProcessTree(child.pid ?? null);
  };

  return { pid: child.pid ?? null, result, cancel };
}

export async function runCommand(options: CommandOptions): Promise<CommandResult> {
  return spawnCommand(options).result;
}

export function killProcessTree(pid: number | null): void {
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true
      });
    } catch {
      // The process may already be gone.
    }
    return;
  }
  try { process.kill(-pid, "SIGTERM"); } catch { /* not a group leader */ }
  try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
  setTimeout(() => {
    try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  }, 1500).unref();
}

export function commandSummary(executable: string, args: readonly string[]): string {
  return [executable, ...args].map((part) => /\s/.test(part) ? JSON.stringify(part) : part).join(" ");
}
