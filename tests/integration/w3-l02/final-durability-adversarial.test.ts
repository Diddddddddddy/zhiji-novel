import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteNarrativeStore, SqliteOperationStore } from "@narrative-os/storage-sqlite";
import { IdempotentEffectExecutor } from "@narrative-os/agent-adapter";

describe("W3-L02 final durability adversarial review", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("executes one side effect when the same idempotency key arrives concurrently", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-w3-final-idem-"));
    const dbPath = join(directory, "narrative.db");
    const narrativeStore = new SqliteNarrativeStore(dbPath);
    const db = new DatabaseSync(dbPath);
    const executor = new IdempotentEffectExecutor(new SqliteOperationStore(db));
    cleanups.push(async () => {
      narrativeStore.close();
      db.close();
      await rm(directory, { recursive: true, force: true });
    });

    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const effect = async () => {
      const callNumber = ++calls;
      await barrier;
      return { callNumber };
    };

    const first = executor.execute("same-effect", "op-1", "design_propose_change", effect);
    const second = executor.execute("same-effect", "op-1", "design_propose_change", effect);
    await Promise.resolve();
    release();
    const results = await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(results[0]).toEqual(results[1]);
  });
});
