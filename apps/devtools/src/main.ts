import { loadConfig } from "./config.js";
import { createHostApp } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig(process.argv.slice(2));
  const app = createHostApp(config);
  const url = await app.start();
  console.log("DEV_TESTING_READY " + JSON.stringify({
    url,
    token: config.token,
    root: config.root,
    hostId: config.hostId,
    uiOrigins: config.uiOrigins
  }));
  console.log("[devtools] Local Development Test Host listening at " + url);
  console.log("[devtools] Evidence root: " + config.root);
  const shutdown = async (): Promise<void> => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => { void shutdown(); });
  process.on("SIGTERM", () => { void shutdown(); });
}

main().catch((error) => {
  if (error instanceof Error && error.message === "DEV_TESTING_HELP") {
    console.log("Usage: node apps/devtools/dist/main.js [--port 8790] [--root PATH] [--token TOKEN] [--ui-origin ORIGIN] [--no-auto-port]");
    return;
  }
  console.error("[devtools] Failed to start:", error);
  process.exit(1);
});
