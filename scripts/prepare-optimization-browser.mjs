import { resolve, join } from "node:path";
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { createRuntime } from "../apps/runtime/dist/index.js";
const output = process.argv[2];
if (!output || !resolve(output).includes("acceptance-evidence") || existsSync(join(output, "narrative.db"))) throw new Error("FRESH_ISOLATED_ACCEPTANCE_DIRECTORY_REQUIRED");
mkdirSync(output, { recursive: true });
const runtime = await createRuntime({ dataDir: resolve(output) });
try {
  const { project, branch } = runtime.directory.createProject("optimization-browser", "优化隔离验收", "main");
  const scope = { projectId: project.projectId, branchId: branch.branchId };
  if (process.argv.includes("--knowledge")) {
    runtime.kernel.createEntity({ ...scope, type: "Character", displayName: "知识测试作者角色", actor: { kind: "user", id: "fixture-author" }, operationId: "knowledge-fixture-holder" });
  }
  const chapter = runtime.directory.createChapter("optimization-chapter", { ...scope, title: "测试开场", narrativeOrder: 1 });
  runtime.kernel.createWorkingDraft({ ...scope, chapterId: chapter.chapterId, title: chapter.title,
    content: "守灯人走到了城门前面，抬头看见了一盏没有点亮的灯。",
    actor: { kind: "user", id: "fixture-author" }, operationId: "optimization-draft" });
  const session = runtime.piSessionService.createSession({ ...scope, title: "优化隔离会话", defaultRole: "WRITER" });
  await runtime.settings.saveProfile({ id: "browser-fixture", name: "Browser fixture", providerId: "local", modelId: "fixture",
    baseUrl: "http://127.0.0.1:9999", isDefault: true, isEnabled: true });
  writeFileSync(join(output, "optimization-fixture.json"), JSON.stringify({ ...scope, chapterId: chapter.chapterId, sessionId: session.sessionId }, null, 2));
  console.log(JSON.stringify({ dataDir: resolve(output), ...scope, chapterId: chapter.chapterId }));
} finally { await runtime.close(); }
