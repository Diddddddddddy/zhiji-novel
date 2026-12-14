import { createRuntime } from "../apps/runtime/dist/index.js";

const [dataDir, rawScope, rawEntityIds] = process.argv.slice(2);
if (!dataDir || !rawScope || !rawEntityIds) throw new Error("isolated dataDir, scope and entity IDs required");
const scope = JSON.parse(rawScope);
const ids = JSON.parse(rawEntityIds);
const runtime = await createRuntime({ dataDir });
try {
  const before = ids.flatMap(id => runtime.kernel.listCharacterKnowledge(scope, id));
  runtime.kernel.rebuildTemporalKnowledge(scope);
  const records = ids.flatMap(id => runtime.kernel.listCharacterKnowledge(scope, id));
  process.stdout.write(JSON.stringify({ records, rebuildEqual: JSON.stringify(before) === JSON.stringify(records) }));
} finally {
  await runtime.close();
}
