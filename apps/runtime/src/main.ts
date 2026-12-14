import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { createRuntime } from "./bootstrap.js";
import { RuntimeHttpServer } from "./server.js";

function parseArgs(): { dataDir: string; port: number; host: string; allowedOrigins: string[] | undefined } {
  const args = process.argv.slice(2);
  let dataDir = process.env.NARRATIVE_DATA_DIR ?? resolve(process.cwd(), "data");
  let port = parseInt(process.env.PORT ?? "8787", 10);
  let host = process.env.HOST ?? "127.0.0.1";
  const allowedOrigins = new Set<string>(
    (process.env.NARRATIVE_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean)
  );

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--data-dir" && args[i + 1]) {
      dataDir = resolve(args[i + 1]!);
      i++;
    } else if (args[i] === "--port" && args[i + 1]) {
      port = parseInt(args[i + 1]!, 10);
      i++;
    } else if (args[i] === "--host" && args[i + 1]) {
      host = args[i + 1]!;
      i++;
    } else if (args[i] === "--allowed-origin" && args[i + 1]) {
      allowedOrigins.add(args[i + 1]!);
      i++;
    }
  }

  return { dataDir, port, host, allowedOrigins: allowedOrigins.size > 0 ? Array.from(allowedOrigins) : undefined };
}

async function main(): Promise<void> {
  const { dataDir, port, host, allowedOrigins } = parseArgs();
  console.log(`[Narrative OS] Initializing runtime with dataDir: ${dataDir}`);

  const capability = process.env.NARRATIVE_BOOTSTRAP_CAPABILITY || randomBytes(24).toString("base64url");
  const runtime = await createRuntime({
    dataDir,
    bootstrapCapability: capability,
    ...(allowedOrigins ? { allowedOrigins } : {})
  });
  const server = new RuntimeHttpServer({ runtime, port, host });

  const address = await server.start();
  console.log(`[Narrative OS] Runtime server listening at ${address}`);
  const studioPort = process.env.NARRATIVE_UI_PORT ?? "6789";
  console.log(`[Narrative OS] Studio URL: http://localhost:${studioPort}/?bootstrap=${capability}`);

  const shutdown = async () => {
    console.log("\n[Narrative OS] Shutting down runtime...");
    const serverStopped = server.stop();
    await runtime.close();
    await serverStopped;
    console.log("[Narrative OS] Runtime shut down cleanly.");
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Narrative OS] Failed to start runtime:", err);
  process.exit(1);
});
