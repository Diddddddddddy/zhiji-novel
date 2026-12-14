import { mkdtemp, rm, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";

describe("Phase P5 Bridge & Runtime Integration — Startup, Health & Credentials", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  }, 30000);

  it("performs cold start and reports DEGRADED health when model is not configured", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p5-startup-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const health = await transport.sendQuery<any>({ query: "HEALTH_GET" });

    expect(health.status).toBe("DEGRADED");
    expect(health.modelConfigured).toBe(false);
    expect(health.dbConnected).toBe(true);
    expect(health.authorityReady).toBe(true);
    expect(health.activeProfileId).toBeNull();
  });

  it("fails closed on agent tasks without falling back to mock models", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p5-nomock-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });

    // Attempting to run agent task without configured model profile must fail closed
    await expect(
      transport.sendCommand<any>({
        command: "AGENT_RUN_TASK",
        scope: { projectId: "p-nomock", branchId: "main", chapterId: "ch-1" },
        role: "WRITER",
        task: "Draft the scene"
      })
    ).rejects.toThrow(/MODEL_NOT_CONFIGURED/);
  });

  it("protects API credentials with DPAPI CurrentUser and transitions health to HEALTHY", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p5-creds-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const secretApiKey = "sk-super-secret-production-key-987654";

    // 1. Save model profile
    await transport.sendCommand<any>({
      command: "PROFILE_SAVE",
      profile: {
        id: "prod-deepseek",
        name: "DeepSeek V3",
        providerId: "openai-compatible",
        modelId: "deepseek-chat",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: secretApiKey,
        isDefault: true
      }
    });

    // 2. Query profiles: secret apiKey must NOT be present in view
    const profiles = await transport.sendQuery<any[]>({ query: "PROFILES_LIST" });
    expect(profiles.length).toBe(1);
    expect(profiles[0].id).toBe("prod-deepseek");
    expect(profiles[0].hasCredential).toBe(true);
    expect((profiles[0] as any).apiKey).toBeUndefined();

    // 3. Inspect settings.json on disk: must NOT contain plaintext secret
    const settingsRaw = await readFile(join(dataDir, "settings.json"), "utf-8");
    expect(settingsRaw).not.toContain(secretApiKey);

    // 4. Inspect the DPAPI vault: it contains an opaque protected blob, not a
    // plaintext secret or the legacy sibling AES key file.
    const credsRaw = await readFile(join(dataDir, "credentials.vault"), "utf-8");
    expect(credsRaw).not.toContain(secretApiKey);
    const credsParsed = JSON.parse(credsRaw);
    expect(credsParsed.version).toBe(2);
    expect(credsParsed.entries["prod-deepseek"]).toBeDefined();
    expect(credsParsed.entries["prod-deepseek"].protectedData).toBeDefined();
    await expect(access(join(dataDir, ".vault.key"))).rejects.toThrow();

    // 5. Health check must now be HEALTHY
    const health = await transport.sendQuery<any>({ query: "HEALTH_GET" });
    expect(health.status).toBe("HEALTHY");
    expect(health.modelConfigured).toBe(true);
    expect(health.activeProfileId).toBe("prod-deepseek");
  }, 60000);

  it("persists configuration and state across server reboots", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p5-reboot-"));
    const secretApiKey = "sk-reboot-secret-token-xyz";

    // Session 1: configure profile and save draft
    {
      const runtime = await createRuntime({ dataDir });
      const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      const baseUrl = await server.start();

      const transport = new HttpStudioTransport({ baseUrl });
      await transport.sendCommand<any>({
        command: "PROFILE_SAVE",
        profile: {
          id: "persisted-profile",
          name: "Persisted Qwen",
          providerId: "openai-compatible",
          modelId: "qwen-max",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          apiKey: secretApiKey,
          isDefault: true
        }
      });

      await transport.sendCommand<any>({
        command: "DRAFT_SAVE",
        scope: { projectId: "reboot-novel", branchId: "main", chapterId: "ch-1" },
        title: "Reboot Prologue",
        content: "Draft that survives system restart.",
        expectedDraftVersion: 0
      });

      await server.stop();
      await runtime.close();
    }

    // Session 2: start new runtime and server pointing to same dataDir
    {
      const runtime = await createRuntime({ dataDir });
      const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      const baseUrl = await server.start();

      cleanups.push(async () => {
        await server.stop();
        await runtime.close();
        await rm(dataDir, { recursive: true, force: true });
      });

      const transport = new HttpStudioTransport({ baseUrl });

      // Verify health is HEALTHY
      const health = await transport.sendQuery<any>({ query: "HEALTH_GET" });
      expect(health.status).toBe("HEALTHY");
      expect(health.modelConfigured).toBe(true);
      expect(health.activeProfileId).toBe("persisted-profile");

      // Verify draft persisted
      const draft = await transport.sendQuery<any>({
        query: "DRAFT_GET",
        scope: { projectId: "reboot-novel", branchId: "main", chapterId: "ch-1" }
      });
      expect(draft).not.toBeNull();
      expect(draft.title).toBe("Reboot Prologue");
      expect(draft.content).toContain("Draft that survives");

      // Verify decrypted API key can be recovered by provider factory
      const provider = await runtime.providerFactory.getActiveProvider();
      expect(provider).toBeDefined();
    }
  }, 60000);
});
