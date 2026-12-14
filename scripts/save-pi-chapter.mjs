import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const auth = JSON.parse(readFileSync(".tmp/authoring-session2.json", "utf8"));
const rw = JSON.parse(readFileSync(".tmp/rewrite-session.json", "utf8"));
const chapters = JSON.parse(readFileSync(".tmp/book-chapters.json", "utf8"));
const number = Number(process.argv[process.argv.indexOf("--number") + 1]);
if (!number) throw new Error("Missing --number");
const chapter = chapters.find((item) => item.number === number);
if (!chapter) throw new Error("Unknown chapter " + number);
const headers = { Authorization: "Bearer " + auth.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
const query = async (payload) => {
  const response = await fetch(base + "/api/queries", { method: "POST", headers, body: JSON.stringify({ queryId: crypto.randomUUID(), timestamp: Date.now(), payload }) });
  return await response.json();
};
const command = async (payload) => {
  const response = await fetch(base + "/api/commands", { method: "POST", headers, body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }) });
  return await response.json();
};
const history = await query({ query: "PI_SESSION_HISTORY", sessionId: rw.sessionId });
const entries = Array.isArray(history.data) ? history.data : [];
const last = [...entries].reverse().find((entry) => entry.role === "assistant" || entry.role === "model");
if (!last || typeof last.content !== "string") throw new Error("No assistant message");
let text = last.content
  .replace(/^#\s*第[^\n]*\n+/, "")
  .replace(/\n*［第[^］]*］\s*$/, "")
  .trim();
if (text.length < 800) throw new Error("Text too short: " + text.length);
mkdirSync(".tmp/chapters-new", { recursive: true });
writeFileSync(".tmp/chapters-new/chapter-" + String(number).padStart(2, "0") + ".txt", text + "\n");
const current = (await query({ query: "DRAFT_GET", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId } })).data;
const saved = await command({ command: "DRAFT_SAVE", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId }, title: chapter.title, content: text, expectedDraftVersion: current?.draftVersion ?? 0, authoringState: "COMPLETED", origin: "agent" });
if (!saved.success) throw new Error("DRAFT_SAVE failed: " + JSON.stringify(saved.error));
console.log(JSON.stringify({ number, title: chapter.title, chars: text.length, draftVersion: saved.data.draftVersion, origin: saved.data.origin }));
