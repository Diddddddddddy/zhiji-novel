import { createServer, type Server } from "node:http";
import { describe, expect, it } from "vitest";
import { OpenAiCompatibleModelProvider, type ModelMessage } from "@narrative-os/agent-adapter";

async function startFakeProvider(
  responder: (request: Record<string, unknown>, index: number) => Record<string, unknown>
): Promise<{
  baseUrl: string;
  requests: Record<string, unknown>[];
  headers: Array<Record<string, string | string[] | undefined>>;
  close: () => Promise<void>;
}> {
  const requests: Record<string, unknown>[] = [];
  const headers: Array<Record<string, string | string[] | undefined>> = [];
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    requests.push(payload);
    headers.push({ ...request.headers });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(responder(payload, requests.length - 1)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fake provider did not bind a TCP port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    headers,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  };
}

describe("OpenAI-compatible provider protocol boundary", () => {
  it.each([false, true])("sends actual JSON response_format with cancellation signal (stream=%s)", async (stream) => {
    const requests: any[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      response.writeHead(200, { "Content-Type": body.stream ? "text/event-stream" : "application/json" });
      response.end(body.stream ? `data: ${JSON.stringify({ choices: [{ delta: { content: "{}" } }] })}\n\ndata: [DONE]\n\n`
        : JSON.stringify({ choices: [{ message: { role: "assistant", content: "{}" } }] }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    const provider = new OpenAiCompatibleModelProvider({ modelId: "fixture", baseUrl: `http://127.0.0.1:${address.port}`, allowUnauthenticated: true });
    const signal = new AbortController().signal;
    try {
      if (stream) {
        const results = [];
        for await (const chunk of provider.generateStream("JSON", [], [], signal, undefined, { type: "json_object" })) results.push(chunk);
        expect(results.at(-1)).toMatchObject({ type: "done", response: { message: { content: "{}" } } });
      } else expect((await provider.generate("JSON", [], [], signal, { type: "json_object" })).message.content).toBe("{}");
      expect(requests[0].response_format).toEqual({ type: "json_object" });
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it.each([false, true])("disables DeepSeek thinking only for a required tool (stream=%s)", async (stream) => {
    const requests: any[] = [];
    const toolCall = { id: "forced-1", type: "function", function: { name: "design_propose_change", arguments: "{}" } };
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      response.writeHead(200, { "Content-Type": body.stream ? "text/event-stream" : "application/json" });
      response.end(body.stream
        ? `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] } }] })}\n\ndata: [DONE]\n\n`
        : JSON.stringify({ choices: [{ message: { role: "assistant", content: "", tool_calls: [toolCall] } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    try {
      const provider = new OpenAiCompatibleModelProvider({ providerId: "deepseek", modelId: "deepseek-flash",
        baseUrl: `http://127.0.0.1:${address.port}`, allowUnauthenticated: true });
      const tool = { name: "design_propose_change", description: "proposal", schema: { type: "object" } } as any;
      const choice = { type: "function", name: tool.name } as const;
      if (stream) {
        for await (const _chunk of provider.generateStream("", [], [tool], undefined, choice)) { /* drain */ }
      } else await provider.generate("", [], [tool], undefined, undefined, choice);
      await provider.generate("", [], [tool]);
      expect(requests[0].thinking).toEqual({ type: "disabled" });
      expect(requests[0].tool_choice.function.name).toBe(tool.name);
      expect(requests[1].thinking).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("preserves assistant tool_calls and matching tool_call_id across turns", async () => {
    const fake = await startFakeProvider((_request, index) => index === 0
      ? {
          choices: [{
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "call-lookup-1",
                type: "function",
                function: { name: "entity_read", arguments: "{\"entityId\":\"e-1\"}" }
              }]
            }
          }]
        }
      : { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "done" } }] });

    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test",
        modelId: "fake-model",
        baseUrl: fake.baseUrl,
        allowUnauthenticated: true
      });
      const first = await provider.generate("system", [{ role: "user", content: "look it up" }], []);
      const transcript: ModelMessage[] = [
        { role: "user", content: "look it up" },
        first.message,
        { role: "tool", toolCallId: "call-lookup-1", name: "entity_read", content: "{\"name\":\"Lin\"}" }
      ];
      const second = await provider.generate("system", transcript, []);

      expect(second.message.content).toBe("done");
      expect(fake.requests).toHaveLength(2);
      const messages = fake.requests[1]?.messages as Array<Record<string, unknown>>;
      expect(messages.some((message) =>
        message.role === "assistant" && Array.isArray(message.tool_calls) &&
        (message.tool_calls[0] as Record<string, unknown>)?.id === "call-lookup-1"
      )).toBe(true);
      expect(messages.some((message) =>
        message.role === "tool" && message.tool_call_id === "call-lookup-1"
      )).toBe(true);
    } finally {
      await fake.close();
    }
  });

  it("allows an explicitly configured local endpoint without sending a fake bearer token", async () => {
    const fake = await startFakeProvider(() => ({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "local response" } }]
    }));
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test",
        modelId: "local-model",
        baseUrl: fake.baseUrl,
        allowUnauthenticated: true
      });
      await provider.generate("", [{ role: "user", content: "hello" }], []);
      expect(fake.requests).toHaveLength(1);
      expect(fake.headers[0]?.authorization).toBeUndefined();
    } finally {
      await fake.close();
    }
  });

  it("forwards the JSON object response format used by semantic extraction", async () => {
    const fake = await startFakeProvider(() => ({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "{}" } }]
    }));
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test",
        modelId: "local-model",
        baseUrl: fake.baseUrl,
        allowUnauthenticated: true
      });
      await provider.generate("", [{ role: "user", content: "return JSON" }], [], undefined, { type: "json_object" });
      expect(fake.requests[0]?.response_format).toEqual({ type: "json_object" });
    } finally {
      await fake.close();
    }
  });

  it("forwards the configured output token ceiling", async () => {
    const fake = await startFakeProvider(() => ({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "bounded response" } }]
    }));
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test",
        modelId: "local-model",
        baseUrl: fake.baseUrl,
        allowUnauthenticated: true,
        maxOutputTokens: 512
      });
      await provider.generate("", [{ role: "user", content: "hello" }], []);
      expect(fake.requests[0]?.max_tokens).toBe(512);
    } finally {
      await fake.close();
    }
  });

  it("honors a one-turn required function choice on non-streaming calls", async () => {
    const fake = await startFakeProvider(() => ({
      choices: [{
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call-required-design",
            type: "function",
            function: { name: "design_propose_change", arguments: "{\"projectId\":\"p\",\"branchId\":\"b\",\"changeSet\":{\"baseRevisionId\":null,\"added\":[{\"id\":\"a\"}],\"updated\":[],\"removed\":[]}}" }
          }]
        }
      }]
    }));
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test", modelId: "fake-model", baseUrl: fake.baseUrl, allowUnauthenticated: true
      });
      const tool = { name: "design_propose_change", description: "create design proposal", schema: { type: "object" } } as any;
      const result = await provider.generate("", [{ role: "user", content: "make a proposal" }], [tool], undefined, undefined,
        { type: "function", name: "design_propose_change" });
      expect(result.message.toolCalls?.[0]?.name).toBe("design_propose_change");
      expect(fake.requests[0]?.tool_choice).toEqual({ type: "function", function: { name: "design_propose_change" } });
    } finally {
      await fake.close();
    }
  });

  it("requests and returns usage from a streamed completion", async () => {
    let requestBody: Record<string, unknown> | undefined;
    const server: Server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requestBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 17, completion_tokens: 11 } })}\n\n`,
        "data: [DONE]\n\n"
      ].join(""));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fake provider did not bind a TCP port");
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test", modelId: "fake-model", baseUrl: `http://127.0.0.1:${address.port}/v1`, allowUnauthenticated: true
      });
      let finalUsage: { inputTokens: number; outputTokens: number } | undefined;
      for await (const chunk of provider.generateStream!("", [{ role: "user", content: "hello" }], [])) {
        if (chunk.type === "done") finalUsage = chunk.response.usage;
      }
      expect(requestBody?.stream_options).toEqual({ include_usage: true });
      expect(finalUsage).toEqual({ inputTokens: 17, outputTokens: 11 });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("rejects malformed tool-call JSON before it can reach a gated tool", async () => {
    const fake = await startFakeProvider(() => ({
      choices: [{
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call-invalid-json",
            type: "function",
            function: { name: "workspace_create", arguments: "{bad json" }
          }]
        }
      }]
    }));
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test",
        modelId: "fake-model",
        baseUrl: fake.baseUrl,
        allowUnauthenticated: true
      });
      await expect(provider.generate("", [{ role: "user", content: "hello" }], []))
        .rejects.toThrow("MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS");
    } finally {
      await fake.close();
    }
  });

  it("rejects malformed streamed tool-call JSON instead of wrapping it as raw", async () => {
    const server = createServer(async (_request, response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-bad", function: { name: "design_propose_change", arguments: "{bad json" } }] } }] })}\n\n`,
        "data: [DONE]\n\n"
      ].join(""));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fake provider did not bind a TCP port");
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test", modelId: "fake-model", baseUrl: `http://127.0.0.1:${address.port}/v1`, allowUnauthenticated: true
      });
      const consume = async () => {
        for await (const _chunk of provider.generateStream!("", [{ role: "user", content: "draft" }], [])) { /* consume */ }
      };
      await expect(consume()).rejects.toThrow("MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("forwards and enforces a required tool choice for a streamed turn", async () => {
    let requestBody: Record<string, unknown> | undefined;
    const server: Server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requestBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-required", function: { name: "design_propose_change", arguments: JSON.stringify({ projectId: "p", branchId: "b", changeSet: { baseRevisionId: null, added: [{ id: "a" }], updated: [], removed: [] } }) } }] } }] })}\n\n`,
        "data: [DONE]\n\n"
      ].join(""));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fake provider did not bind a TCP port");
    try {
      const provider = new OpenAiCompatibleModelProvider({
        providerId: "local-test", modelId: "fake-model", baseUrl: `http://127.0.0.1:${address.port}/v1`, allowUnauthenticated: true
      });
      const tool = { name: "design_propose_change", description: "create design proposal", schema: { type: "object" } } as any;
      let result: unknown;
      for await (const chunk of provider.generateStream!("", [{ role: "user", content: "make a proposal" }], [tool], undefined,
        { type: "function", name: "design_propose_change" })) {
        if (chunk.type === "done") result = chunk.response;
      }
      expect(requestBody?.tool_choice).toEqual({ type: "function", function: { name: "design_propose_change" } });
      expect((result as any).message.toolCalls[0].name).toBe("design_propose_change");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
