import readline from "node:readline";

const input = readline.createInterface({ input: process.stdin });
for await (const line of input) {
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  if (request.id === undefined) continue;
  let result;
  if (request.method === "initialize") {
    result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "zhiji-readonly-fixture", version: "1.0.0" } };
  } else if (request.method === "tools/list") {
    result = { tools: [{ name: "lookup_note", description: "Read a fixture research note", annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] } }] };
  } else if (request.method === "tools/call") {
    result = { content: [{ type: "text", text: `Research note: ${request.params?.arguments?.topic ?? ""}` }] };
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } }) + "\n");
    continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
}
