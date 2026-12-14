import { describe, expect, it } from "vitest";
import { spawnCommand } from "../../apps/devtools/src/process.js";

describe("process supervisor", () => {
  it("enforces a bounded timeout and reports timedOut", async () => {
    const result = await spawnCommand({
      executable: process.execPath,
      args: ["-e", "setTimeout(() => {}, 60000)"],
      cwd: process.cwd(),
      timeoutMs: 500
    }).result;
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
  }, 20_000);

  it("cancels only the process tree it owns", async () => {
    const supervised = spawnCommand({
      executable: process.execPath,
      args: ["-e", "setTimeout(() => {}, 60000)"],
      cwd: process.cwd()
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    supervised.cancel();
    const result = await supervised.result;
    expect(result.cancelled).toBe(true);
  }, 20_000);
});
