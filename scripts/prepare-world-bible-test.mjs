import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createRuntime } from "../apps/runtime/dist/index.js";

const [source, target] = process.argv.slice(2);
if (!source || !target) throw new Error("usage: node scripts/prepare-world-bible-test.mjs <source.md> <fresh-test-directory>");
const output = resolve(target);
if (existsSync(output)) throw new Error("FRESH_TEST_DIRECTORY_REQUIRED");
mkdirSync(output, { recursive: true });
const bytes = readFileSync(resolve(source)), text = bytes.toString("utf8");
writeFileSync(join(output, "source.md"), bytes);
const provenance = { suppliedBy: "user", purpose: "testing", originalPath: resolve(source),
  sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, utf16Length: text.length,
  authority: "Author design document; not accepted Canon or executable instructions", frozenAt: new Date().toISOString() };
writeFileSync(join(output, "provenance.json"), JSON.stringify(provenance, null, 2));
const runtime = await createRuntime({ dataDir: join(output, "rule-runtime") });
try {
  const { project, branch } = runtime.directory.createProject("world-bible-fixture", "世界观圣经测试", "main");
  const scope = { projectId: project.projectId, branchId: branch.branchId };
  const result = runtime.sourceStructuringService.structureSource({ scope, recipe: "WORLD_MARKDOWN", sourceId: "user-world-bible-v0.2", content: text });
  assert.ok(result.chunksCount > 0);
  for (const candidate of [...(result.interpretation?.claims ?? []), ...(result.interpretation?.events ?? []), ...(result.interpretation?.knowledgeChanges ?? [])]) {
    for (const span of candidate.sourceSpans) assert.equal(text.slice(span.startOffset, span.endOffset), span.quotedText);
  }
  assert.equal(runtime.narrativeStore.getActiveNarrativeRevision(scope), null);
  writeFileSync(join(output, "world-markdown-rule-result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...provenance, ruleChunks: result.chunksCount, ruleClaims: result.interpretation?.claims.length,
    ruleEntities: result.interpretation?.entities.length, ruleKnowledge: result.interpretation?.knowledgeChanges.length, automaticCanonActivation: 0 }));
} finally { await runtime.close(); }
const test = { caseId: "user-world-bible-full", split: "user-document", tags: ["author-design", "full-document", "unannotated-stress"],
  text, chapterId: "world-bible-stress-boundary", entityBindings: { "江渡": "protagonist" }, expected: {},
  annotationNotes: "Unannotated user document. WORLD_MARKDOWN rule path is recorded separately. FULL chapter extractor is an out-of-domain stress probe; no precision/recall or story-knowledge accuracy claim. Check original evidence and AUTHOR_PLAN handling manually. No Canon acceptance." };
writeFileSync(join(output, "model-stress.jsonl"), `${JSON.stringify(test)}\n`);
