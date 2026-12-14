import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "@narrative-os/runtime";

describe("Runtime prompt registry", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()?.(); });

  it("versions prompts, rejects an incomplete runtime injection, and retains active heads after reboot", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-prompts-"));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
    let activeId = "";
    {
      const runtime = await createRuntime({ dataDir });
      cleanups.push(() => runtime.close());
      const definitions = runtime.promptStore.listDefinitions();
      expect(definitions).toHaveLength(15);
      const active = runtime.promptStore.getActive("runtime-injection");
      expect(active?.status).toBe("ACTIVE");
      const invalid = runtime.promptStore.createRevision({ promptKey: "runtime-injection", layerKind: "RUNTIME_INJECTION_TEMPLATE", content: "任务：{{task}}", createdBy: { kind: "user", id: "author" } });
      expect(() => runtime.promptStore.activate(invalid.promptRevisionId)).toThrow(/required variables/);
      const base = runtime.promptStore.getActive("base-system")!;
      const draft = runtime.promptStore.createRevision({ promptKey: "base-system", layerKind: "BASE_SYSTEM", content: `${base.content}\n\n作者偏好：简洁。`, parentRevisionId: base.promptRevisionId, createdBy: { kind: "user", id: "author" } });
      expect(draft.status).toBe("DRAFT");
      activeId = runtime.promptStore.activate(draft.promptRevisionId).promptRevisionId;
      expect(runtime.promptStore.getActive("base-system")?.promptRevisionId).toBe(activeId);
      await runtime.close();
      cleanups.pop();
    }
    const rebooted = await createRuntime({ dataDir });
    cleanups.push(() => rebooted.close());
    expect(rebooted.promptStore.getActive("base-system")?.promptRevisionId).toBe(activeId);
    expect(rebooted.promptStore.resolveBundle("WRITER").ref.baseRevisionId).toBe(activeId);
  });

  it("persists pi session grouping without treating it as story memory", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-pi-session-"));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
    let sessionId = "";
    {
      const runtime = await createRuntime({ dataDir });
      const session = await runtime.piSessionService.createSession({ projectId: "project-a", branchId: "main", title: "Continuity review", defaultRole: "CRITIC" });
      sessionId = session.sessionId;
      expect(runtime.piSessionRegistryStore.listSessions({ projectId: "project-a", branchId: "main" })).toHaveLength(1);
      await runtime.close();
    }
    const rebooted = await createRuntime({ dataDir });
    cleanups.push(() => rebooted.close());
    expect(rebooted.piSessionRegistryStore.getSession(sessionId)).toMatchObject({ title: "Continuity review", defaultRole: "CRITIC" });
    expect(rebooted.piSessionRegistryStore.listSessions({ projectId: "project-a", branchId: "main" })).toHaveLength(1);
  });

  it("keeps observability separate from narrative storage and redacts sensitive payload values", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-observability-"));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(() => runtime.close());
    runtime.logger.info("AUTH", "AUTH_TEST", "Safe diagnostic event", { safePayload: { apiKey: "never-log-me", prompt: "full prompt must not persist", normal: "okay" } });
    const logs = runtime.logger.query({ search: "AUTH_TEST" });
    expect(logs[0]?.safePayload).toMatchObject({ apiKey: "[REDACTED]", prompt: { redacted: true, length: 28 }, normal: "okay" });
    expect(runtime.logger.summary().databasePath).toContain("observability.db");
  });
});
