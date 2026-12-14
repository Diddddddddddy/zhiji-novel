import { createRuntime } from "../apps/runtime/dist/index.js";
const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
if (!dataDir?.includes("acceptance-evidence")) throw new Error("FIXED_ACCEPTANCE_DATA_DIR_REQUIRED");
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const branchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
const title = "验收固定浏览器会话";
const runtime = await createRuntime({ dataDir });
try {
  if (!runtime.directory.getProject(projectId)) throw new Error("FIXED_ACCEPTANCE_BOOK_MISSING");
  const existing = runtime.piSessionService.listSessions({ projectId, branchId }).find((session) => session.title === title);
  const session = existing ?? runtime.piSessionService.createSession({ projectId, branchId, title, defaultRole: "ARCHITECT" });
  console.log(JSON.stringify({ sessionId: session.sessionId, projectId, branchId, created: !existing }));
} finally { await runtime.close(); }
