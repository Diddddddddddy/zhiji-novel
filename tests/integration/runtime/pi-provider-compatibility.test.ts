import { describe, expect, it } from "vitest";
import { MockModelProvider, createProviderStream, runPiRuntime, toPiAssistantMessage } from "@narrative-os/agent-adapter";
import { normalizeContext } from "@earendil-works/pi-ai";

describe("Pi provider compatibility contract", () => {
  it("replays later system section replacement and removal", async () => {
    const provider = new MockModelProvider().enqueueResponse({ message: { role: "assistant", content: "done" } });
    const context = normalizeContext({ messages: [
      { role: "system", content: "Base rules", sections: { role: "OLD ARCHITECT", secret: "OLD SECRET" }, timestamp: 1 },
      { role: "user", content: "current request", timestamp: 2 },
      { role: "system", content: "Current task", sections: { role: "NEW WRITER", secret: null }, timestamp: 3 }
    ] });
    const stream = createProviderStream(provider, [])({} as any, context);
    await stream.result();
    expect(provider.callHistory[0]?.systemPrompt).toContain("NEW WRITER");
    expect(provider.callHistory[0]?.systemPrompt).toContain("Current task");
    expect(provider.callHistory[0]?.systemPrompt).not.toContain("OLD ARCHITECT");
    expect(provider.callHistory[0]?.systemPrompt).not.toContain("OLD SECRET");
    expect(provider.callHistory[0]?.messages).toEqual([{ role: "user", content: "current request" }]);
  });
  it("replays the system prompt without leaking system transcript into user history", async () => {
    const provider = new MockModelProvider().enqueueResponse({ message: { role: "assistant", content: "done" } });
    const history = await runPiRuntime({ systemPrompt: "Writer role: forbid author-only secrets", userPrompt: "write",
      provider, advertisedTools: [], runtimeTools: [], maxTurns: 1, beforeToolCall: () => undefined,
      executeTool: async () => { throw new Error("Unexpected tool"); } });
    expect(provider.callHistory[0]?.systemPrompt).toContain("Writer role: forbid author-only secrets");
    expect(provider.callHistory[0]?.messages).toEqual([{ role: "user", content: "write" }]);
    expect(history.map(message => message.role)).toEqual(["user", "assistant"]);
  });

  it.each([undefined, NaN, Infinity, 1n, new Date()])("rejects non-JSON tool values (%s)", value => {
    expect(() => toPiAssistantMessage(new MockModelProvider(), { message: { role: "assistant", content: "",
      toolCalls: [{ id: "call", name: "read", arguments: { value } }] } })).toThrow("MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS");
  });

  it("retains nested JSON and rejects cycles", () => {
    const provider = new MockModelProvider();
    const arguments_ = { list: [null, true, { count: 2 }], text: "原文" };
    const response = (args: Record<string, unknown>) => ({ message: { role: "assistant" as const, content: "",
      toolCalls: [{ id: "call", name: "read", arguments: args }] } });
    expect(toPiAssistantMessage(provider, response(arguments_)).content).toContainEqual({ type: "toolCall", id: "call", name: "read", arguments: arguments_ });
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    expect(() => toPiAssistantMessage(provider, response(cycle))).toThrow("MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS");
  });
});
