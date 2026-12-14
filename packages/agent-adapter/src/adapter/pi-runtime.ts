import {
  Agent,
  type AgentTool,
  type BeforeToolCallResult,
  type StreamFn
} from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getSystemMessageText,
  type AssistantMessage,
  type JsonObject,
  type JsonValue,
  type Message,
  type Model
} from "@earendil-works/pi-ai";
import type { NarrativeToolDefinition } from "../tools/narrative-tools.js";
import type {
  ModelMessage,
  ModelProvider,
  ModelToolChoice
} from "./mock-model-provider.js";

export const PI_RUNTIME_NAME = "@earendil-works/pi-agent-core";
export const PI_RUNTIME_VERSION = "1.6.0";

const EMPTY_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};

function contentText(content: Message["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((block): block is Extract<(typeof content)[number], { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("");
}

export function toModelMessage(message: Message): ModelMessage {
  if (message.role === "system") return { role: "system", content: getSystemMessageText(message) };
  if (message.role === "toolResult") {
    return {
      role: "tool",
      content: contentText(message.content),
      toolCallId: message.toolCallId,
      name: message.toolName
    };
  }
  if (message.role === "assistant") {
    const toolCalls = message.content
      .filter((block): block is Extract<(typeof message.content)[number], { type: "toolCall" }> => block.type === "toolCall")
      .map((block) => {
        const extra = block as unknown as { extraContent?: Record<string, unknown>; thoughtSignature?: string };
        return {
          id: block.id,
          name: block.name,
          arguments: block.arguments,
          ...(extra.extraContent ? { extraContent: extra.extraContent } : {}),
          ...(extra.thoughtSignature ? { thoughtSignature: extra.thoughtSignature } : {})
        };
      });
    return {
      role: "assistant",
      content: contentText(message.content),
      ...(toolCalls.length > 0 ? { toolCalls } : {})
    };
  }
  return { role: "user", content: contentText(message.content) };
}

function isJsonValue(value: unknown, ancestors = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || ancestors.has(value)) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  ancestors.add(value);
  const valid = Object.values(value).every((entry) => isJsonValue(entry, ancestors));
  ancestors.delete(value);
  return valid;
}

function jsonToolArguments(value: Record<string, unknown>): JsonObject {
  if (!value || Array.isArray(value) || !isJsonValue(value)) throw new Error("MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS: tool arguments must contain only JSON values.");
  return value as JsonObject;
}

export function toPiAssistantMessage(
  provider: ModelProvider,
  response: Awaited<ReturnType<ModelProvider["generate"]>>
): AssistantMessage {
  const content: AssistantMessage["content"] = [];
  if (response.message.content || !response.message.toolCalls?.length) {
    content.push({ type: "text", text: response.message.content });
  }
  for (const call of response.message.toolCalls ?? []) {
    content.push({
      type: "toolCall",
      id: call.id,
      name: call.name,
      arguments: jsonToolArguments(call.arguments),
      ...(call.extraContent ? { extraContent: call.extraContent } : {}),
      ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
    } as AssistantMessage["content"][number]);
  }
  const input = response.usage?.inputTokens ?? 0;
  const output = response.usage?.outputTokens ?? 0;
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: provider.providerId,
    model: provider.modelId,
    usage: {
      ...EMPTY_USAGE,
      input,
      output,
      totalTokens: input + output
    },
    stopReason: response.message.toolCalls?.length ? "toolUse" : "stop",
    timestamp: Date.now()
  };
}

export function createErrorMessage(provider: ModelProvider, error: unknown, aborted: boolean): AssistantMessage {
  const message = error instanceof Error ? error.message : String(error);
  return {
    role: "assistant",
    content: [{ type: "text", text: message }],
    api: "openai-completions",
    provider: provider.providerId,
    model: provider.modelId,
    usage: EMPTY_USAGE,
    stopReason: aborted ? "aborted" : "error",
    errorMessage: message,
    timestamp: Date.now()
  };
}

export function createProviderStream(
  provider: ModelProvider,
  advertisedTools: readonly NarrativeToolDefinition[],
  onRequest?: () => void,
  onModelStart?: () => void,
  onModelEnd?: (usage?: { inputTokens: number; outputTokens: number }) => void,
  getToolChoice?: (() => ModelToolChoice | undefined) | undefined,
  responseFormat?: Parameters<ModelProvider["generate"]>[4]
): StreamFn {
  return (_model, context, options) => {
    const stream = createAssistantMessageEventStream();
    const systemPrompt = getCurrentSystemPrompt(context.messages);
    const modelMessages = context.messages.filter((message) => message.role !== "system").map(toModelMessage);
    onRequest?.();
    onModelStart?.();
    const toolChoice = getToolChoice?.();

    queueMicrotask(async () => {
      try {
        if (provider.generateStream) {
          let accumulatedText = "";
          const initialMessage: AssistantMessage = {
            role: "assistant",
            content: [{ type: "text", text: "" }],
            api: "openai-completions",
            provider: provider.providerId,
            model: provider.modelId,
            usage: EMPTY_USAGE,
            stopReason: "stop",
            timestamp: Date.now()
          };
          stream.push({ type: "start", partial: initialMessage });
          stream.push({ type: "text_start", contentIndex: 0, partial: initialMessage });

          let finalResponse: any = null;
          for await (const chunk of provider.generateStream(
            systemPrompt,
            modelMessages,
            advertisedTools,
            options?.signal,
            toolChoice,
            responseFormat
          )) {
            if (chunk.type === "error") throw chunk.error;
            if (chunk.type === "text_delta") {
              accumulatedText += chunk.text;
              const currentMsg: AssistantMessage = {
                ...initialMessage,
                content: [{ type: "text", text: accumulatedText }]
              };
              stream.push({
                type: "text_delta",
                contentIndex: 0,
                delta: chunk.text,
                partial: currentMsg
              });
            } else if (chunk.type === "done") {
              finalResponse = chunk.response;
            }
          }

          const response = finalResponse ?? {
            message: { role: "assistant", content: accumulatedText },
            usage: { inputTokens: 0, outputTokens: 0 }
          };
          if (toolChoice && !response.message.toolCalls?.some((call: { name: string }) => call.name === toolChoice.name)) {
            throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: response omitted required tool '${toolChoice.name}'`);
          }
          onModelEnd?.({
            inputTokens: response.usage?.inputTokens ?? 0,
            outputTokens: response.usage?.outputTokens ?? 0
          });
          const message = toPiAssistantMessage(provider, response);
          stream.push({
            type: "text_end",
            contentIndex: 0,
            content: accumulatedText,
            partial: message
          });
          stream.push({
            type: "done",
            reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
            message
          });
        } else {
          const response = await provider.generate(
            systemPrompt,
            modelMessages,
            advertisedTools,
            options?.signal,
            responseFormat,
            toolChoice
          );
          if (toolChoice && !response.message.toolCalls?.some((call) => call.name === toolChoice.name)) {
            throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: response omitted required tool '${toolChoice.name}'`);
          }
          onModelEnd?.({ inputTokens: response.usage?.inputTokens ?? 0, outputTokens: response.usage?.outputTokens ?? 0 });
          const message = toPiAssistantMessage(provider, response);
          stream.push({ type: "start", partial: message });
          stream.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
        }
      } catch (error) {
        onModelEnd?.();
        const message = createErrorMessage(provider, error, options?.signal?.aborted === true);
        stream.push({ type: "error", reason: message.stopReason === "aborted" ? "aborted" : "error", error: message });
      }
    });
    return stream;
  };
}


export interface PiRuntimeToolResult {
  readonly data: unknown;
  readonly text: string;
}

export interface RunPiRuntimeInput {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly provider: ModelProvider;
  readonly advertisedTools: readonly NarrativeToolDefinition[];
  readonly runtimeTools: readonly NarrativeToolDefinition[];
  readonly maxTurns: number;
  readonly signal?: AbortSignal | undefined;
  readonly beforeToolCall: (
    toolName: string,
    args: Record<string, unknown>,
    toolCallId?: string
  ) => BeforeToolCallResult | Promise<BeforeToolCallResult | undefined> | undefined;
  readonly executeTool: (
    tool: NarrativeToolDefinition,
    args: Record<string, unknown>,
    toolCallId?: string
  ) => Promise<PiRuntimeToolResult>;
  readonly onModelStart?: () => void;
  readonly onModelEnd?: (usage?: { inputTokens: number; outputTokens: number }) => void;
  readonly onToolStart?: (toolName: string, toolCallId: string, args: Record<string, unknown>) => void;
  readonly onToolEnd?: (toolName: string, toolCallId: string, success: boolean, resultOrError?: unknown) => void;
}

export async function runPiRuntime(input: RunPiRuntimeInput): Promise<readonly ModelMessage[]> {
  let requestCount = 0;
  const tools: AgentTool<any, unknown>[] = input.runtimeTools.map((tool) => ({
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: tool.schema as any,
    executionMode: "sequential",
    execute: async (toolCallId, args) => {
      input.onToolStart?.(tool.name, toolCallId, args as Record<string, unknown>);
      try {
        const result = await input.executeTool(tool, args as Record<string, unknown>, toolCallId);
        input.onToolEnd?.(tool.name, toolCallId, true, result.data);
        return {
          content: [{ type: "text", text: result.text }],
          details: result.data
        };
      } catch (error) {
        input.onToolEnd?.(tool.name, toolCallId, false, error);
        throw error;
      }
    }
  }));

  const model: Model<"openai-completions"> = {
    id: input.provider.modelId,
    name: input.provider.modelId,
    api: "openai-completions",
    provider: input.provider.providerId,
    baseUrl: "",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1_000_000,
    maxTokens: 64_000
  };

  const agent = new Agent({
    streamFn: createProviderStream(
      input.provider,
      input.advertisedTools,
      () => { requestCount++; },
      input.onModelStart,
      input.onModelEnd
    ),
    initialState: {
      systemPrompt: input.systemPrompt,
      model,
      thinkingLevel: "off",
      tools
    },
    toolExecution: "sequential",
    beforeToolCall: async ({ toolCall, args }) => input.beforeToolCall(
      toolCall.name,
      args as Record<string, unknown>,
      toolCall.id
    ),
    finishTurn: () => requestCount >= input.maxTurns ? { action: "end" } : undefined
  });

  const abort = () => agent.abort();
  input.signal?.addEventListener("abort", abort, { once: true });
  try {
    await agent.prompt(input.userPrompt);
  } finally {
    input.signal?.removeEventListener("abort", abort);
  }

  if (agent.state.errorMessage && input.signal?.aborted !== true) {
    throw new Error(agent.state.errorMessage);
  }

  return agent.state.messages
    .filter((message): message is Message => message.role !== "custom" && message.role !== "system")
    .map(toModelMessage);
}
