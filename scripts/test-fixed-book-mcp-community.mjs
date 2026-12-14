import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createRuntime } from "../apps/runtime/dist/index.js";

const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
const evidenceDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
const biblePath = process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD;
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
if (!dataDir || !evidenceDir || !biblePath || !resolve(dataDir).includes("acceptance-evidence")) {
  throw new Error("FIXED_BOOK_MCP_INPUT_REQUIRED");
}
const target = join(evidenceDir, basename(biblePath));
await copyFile(biblePath, target);
const source = await readFile(biblePath, "utf8");
const hash = createHash("sha256").update(source).digest("hex");
const runtime = await createRuntime({ dataDir });
const evidence = { projectId, bibleSha256: hash, serverPackage: "@modelcontextprotocol/server-filesystem@2026.8.31",
  clientPackage: "@modelcontextprotocol/client@2.1.0", prompt: "帮我查一下这份设定里城门和守灯人的参考资料，给我来源，先别改正文。",
  status: "ACTIVE" };
try {
  const id = "acceptance-filesystem";
  runtime.piResourceService.saveMcpServer({ id, name: "固定书资料只读验收", transport: "stdio",
    command: process.execPath,
    args: [resolve("apps/runtime/node_modules/@modelcontextprotocol/server-filesystem/dist/index.js"), evidenceDir],
    enabled: true, scope: "project", projectId, approvedReadTools: ["read_text_file"] });
  const connection = await runtime.piResourceService.testMcpServer(id);
  evidence.connection = connection;
  if (!connection.success || !connection.readToolNames?.includes("read_text_file")) {
    throw new Error(`COMMUNITY_MCP_READ_TOOL_UNAVAILABLE: ${connection.message}`);
  }
  const tools = await runtime.piResourceService.getResearchTools(projectId);
  const read = tools.find((tool) => tool.name.endsWith("read_text_file"));
  if (!read) throw new Error("COMMUNITY_MCP_TOOL_NOT_ADVERTISED");
  const result = await read.execute({ path: target });
  const content = result?.content?.find((item) => item.type === "text")?.text;
  if (typeof content !== "string" || !content.includes(source.slice(0, Math.min(64, source.length)))) {
    throw new Error("COMMUNITY_MCP_READ_CONTENT_MISMATCH");
  }
  evidence.status = "通过";
  evidence.toolName = read.name;
  evidence.resultChars = content.length;
  runtime.piResourceService.toggleMcpServer(id, false);
  evidence.disabledAfterTest = true;
} catch (error) {
  evidence.status = "失败";
  evidence.error = error instanceof Error ? { message: error.message, stack: error.stack } : String(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(evidenceDir, "community-mcp-result.json"), JSON.stringify(evidence, null, 2), { flag: "wx" });
  await runtime.close();
}
console.log(JSON.stringify({ status: evidence.status, projectId, bibleSha256: hash,
  readToolNames: evidence.connection?.readToolNames, resultChars: evidence.resultChars }));
