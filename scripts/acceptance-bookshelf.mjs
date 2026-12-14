import { DatabaseSync } from "node:sqlite";
import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { createRuntime } from "../apps/runtime/dist/index.js";

const [mode, requestedDir, biblePath, backupDir] = process.argv.slice(2);
if (!(["probe", "create"].includes(mode)) || !requestedDir) {
  throw new Error("Usage: node scripts/acceptance-bookshelf.mjs probe DATA_DIR | create FORMAL_DATA_DIR BIBLE_PATH BACKUP_DIR");
}
const dataDir = path.resolve(requestedDir);
const dbPath = path.join(dataDir, "narrative.db");
await access(dbPath);
if (mode === "create") {
  const formalDir = path.resolve(process.env.APPDATA ?? "", "io.narrativeos.studio");
  if (!process.env.APPDATA || dataDir !== formalDir) throw new Error("FORMAL_BOOKSHELF_PATH_MISMATCH");
  if (!biblePath || !backupDir) throw new Error("BIBLE_AND_BACKUP_REQUIRED");
  const backup = JSON.parse(await readFile(path.join(backupDir, "backup-manifest.json"), "utf8"));
  if (path.resolve(backup.sourceDir) !== dataDir || backup.integrity !== "ok" || backup.foreignKeys !== "ok") {
    throw new Error("FORMAL_BOOKSHELF_BACKUP_MISMATCH");
  }
  await access(path.join(backupDir, "narrative.db"));
}

const inspect = () => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get()?.integrity_check;
    const foreignKeys = db.prepare("PRAGMA foreign_key_check").all().length;
    const migration = Number(db.prepare("SELECT COALESCE(MAX(version),0) AS version FROM schema_migrations").get()?.version ?? 0);
    const projects = Number(db.prepare("SELECT COUNT(*) AS count FROM narrative_projects").get()?.count ?? 0);
    return { integrity, foreignKeys, migration, projects };
  } finally { db.close(); }
};
const before = inspect();
if (before.integrity !== "ok" || before.foreignKeys !== 0) throw new Error("SOURCE_DATABASE_INTEGRITY_FAILED");
let created = null;
const runtime = await createRuntime({ dataDir });
try {
  if (runtime.dataDir !== dataDir) throw new Error("RUNTIME_DATA_DIR_MISMATCH");
  if (mode === "create") {
    const title = "织机验收｜AI伪无限流设定圣经";
    const { project, branch } = runtime.directory.createProject("zhiji-acceptance-bible-project-20260925", title, "主线");
    runtime.directory.updateProjectMetadata({
      projectId: project.projectId, displayTitle: title, coverAssetRef: null,
      genre: "长篇小说", tags: ["验收样本", "AI伪无限流", "2026-09-25"],
      synopsis: "织机全链路验收专用作品；保留章节、附件、Pi 会话与失败证据。",
      targetWordCount: null, lifecycleStatus: "DRAFTING", lastOpenedAt: null
    });
    const chapter = runtime.directory.createChapter("zhiji-acceptance-bible-chapter-01-20260925", {
      projectId: project.projectId, branchId: branch.branchId,
      title: "第一章｜验收草稿", narrativeOrder: 1
    });
    const session = runtime.piSessionService.listSessions({ projectId: project.projectId, branchId: branch.branchId })
      .find((item) => item.title === "验收主创作会话") ?? runtime.piSessionService.createSession({
        projectId: project.projectId, branchId: branch.branchId,
        title: "验收主创作会话", defaultRole: "ARCHITECT"
      });
    const attachmentId = "zhiji-acceptance-bible-md-20260925";
    let attachment = runtime.piAttachmentService.getAttachment(attachmentId);
    const rawContent = await readFile(biblePath, "utf8");
    if (!attachment) attachment = runtime.piAttachmentService.createAttachment({
      attachmentId, projectId: project.projectId, branchId: branch.branchId,
      sessionId: session.sessionId,
      fileName: "AI伪无限流_项目设定圣经_v0.1.md", rawContent
    });
    const normalized = rawContent.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (attachment.projectId !== project.projectId || attachment.branchId !== branch.branchId ||
        attachment.sessionId !== session.sessionId || attachment.normalizedContent !== normalized) {
      throw new Error("ACCEPTANCE_ATTACHMENT_IDEMPOTENCY_MISMATCH");
    }
    created = { projectId: project.projectId, branchId: branch.branchId,
      chapterId: chapter.chapterId, sessionId: session.sessionId, attachmentId,
      attachmentTextHash: attachment.canonicalTextHash };
  }
} finally { await runtime.close(); }
const after = inspect();
if (after.integrity !== "ok" || after.foreignKeys !== 0) throw new Error("RESULT_DATABASE_INTEGRITY_FAILED");
console.log(JSON.stringify({ mode, dataDir, before, after, created }));
