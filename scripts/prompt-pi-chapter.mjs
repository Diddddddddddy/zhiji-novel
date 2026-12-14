import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
const authFile = existsSync(".tmp/authoring-session4.json") ? ".tmp/authoring-session4.json" : ".tmp/authoring-session2.json";
const auth = JSON.parse(readFileSync(authFile, "utf8"));
const rw = JSON.parse(readFileSync(".tmp/rewrite-session.json", "utf8"));
const chapters = JSON.parse(readFileSync(".tmp/book-chapters.json", "utf8"));
const number = Number(process.argv[process.argv.indexOf("--number") + 1]);
const text = process.argv[process.argv.indexOf("--text") + 1];
if (!number || !text) throw new Error("Usage: --number N --text ...");
const chapter = chapters.find((item) => item.number === number);
if (!chapter) throw new Error("Unknown chapter " + number);
const headers = { Authorization: "Bearer " + auth.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
async function query(payload) {
  const response = await fetch(base + "/api/queries", { method: "POST", headers, body: JSON.stringify({ queryId: crypto.randomUUID(), timestamp: Date.now(), payload }) });
  return await response.json();
}
async function command(payload) {
  const response = await fetch(base + "/api/commands", { method: "POST", headers, body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }) });
  return await response.json();
}
const result = await command({ command: "PI_SESSION_SEND", sessionId: rw.sessionId, text, intent: "DISCUSSION", role: "ARCHITECT" });
if (!result.success) throw new Error(JSON.stringify(result.error));
let content = result.data.text;
content = content.replace(/^#\s*第[^\n]*\n+/, "").replace(/\n*［第[^］]*］\s*$/, "").trim();
if (content.length < 800) throw new Error("Text too short: " + content.length);
mkdirSync(".tmp/chapters-new", { recursive: true });
writeFileSync(".tmp/chapters-new/chapter-" + String(number).padStart(2, "0") + ".txt", content + "\n");
const current = (await query({ query: "DRAFT_GET", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId } })).data;
const saved = await command({ command: "DRAFT_SAVE", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId }, title: chapter.title, content, expectedDraftVersion: current?.draftVersion ?? 0, authoringState: "COMPLETED", origin: "agent" });
if (!saved.success) throw new Error(JSON.stringify(saved.error));
console.log(JSON.stringify({ number, title: chapter.title, chars: content.length, draftVersion: saved.data.draftVersion, first: content.slice(0, 80), last: content.slice(-120) }));
