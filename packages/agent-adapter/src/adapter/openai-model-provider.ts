import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import { Readable } from "node:stream";
import type {
  ModelCompletionResponse,
  ModelMessage,
  ModelProvider,
  ModelResponseFormat,
  ModelStreamChunk,
  ModelToolCall,
  ModelToolChoice
} from "./mock-model-provider.js";
import type { NarrativeToolDefinition } from "../tools/narrative-tools.js";
import { computeWorkingContentHash } from "@narrative-os/contracts";

const PROXY_VIRTUAL_ADAPTER_RE =
  /reno|clash|mihomo|sing-?box|wintun|meta|verge|v2ray|nekoray|xray|shadowsocks|wireguard|tailscale|zerotier|vethernet|hyper-v|wsl|docker|vmware|virtualbox|loopback/i;
const CAMPUS_SSL_VPN_ADAPTER_RE =
  /array|motionpro|sangfor|easyconnect|anyconnect|globalprotect|fortissl/i;
const PHYSICAL_ADAPTER_RE = /^(wlan|wi-?fi|ethernet|以太网|en\d|eth\d)/i;
const DIRECT_DNS_FALLBACK_SERVERS = [
  "202.120.190.208",
  "202.120.190.108",
  "223.5.5.5",
  "119.29.29.29"
];

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized === "[::1]";
}

function isProxyTunnelIpv4(address: string): boolean {
  return (
    address.startsWith("198.18.") ||
    address.startsWith("198.19.") ||
    address.startsWith("169.254.") ||
    address.startsWith("172.19.0.")
  );
}

function isFakeDnsIpv4(address: string): boolean {
  return address.startsWith("198.18.") || address.startsWith("198.19.") || address.startsWith("28.0.");
}

export function selectDirectLocalIpv4Address(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string | undefined {
  let campusVpnMatch: string | undefined;
  let physicalMatch: string | undefined;
  let fallbackMatch: string | undefined;

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries || PROXY_VIRTUAL_ADAPTER_RE.test(name)) continue;
    for (const entry of entries) {
      if (entry.family !== "IPv4" || entry.internal || isProxyTunnelIpv4(entry.address)) continue;
      if (CAMPUS_SSL_VPN_ADAPTER_RE.test(name)) {
        campusVpnMatch ??= entry.address;
      } else if (PHYSICAL_ADAPTER_RE.test(name)) {
        physicalMatch ??= entry.address;
      } else {
        fallbackMatch ??= entry.address;
      }
    }
  }

  return campusVpnMatch ?? physicalMatch ?? fallbackMatch;
}

function resolveHostnameDirectIpv4(hostname: string): Promise<string> {
  if (net.isIP(hostname) !== 0) {
    return Promise.resolve(hostname);
  }
  return dns.promises
    .lookup(hostname, { family: 4 })
    .then((res) => {
      if (!isFakeDnsIpv4(res.address)) {
        return res.address;
      }
      throw new Error(`Fake-IP detected: ${res.address}`);
    })
    .catch(
      () =>
        new Promise<string>((resolve, reject) => {
          const resolver = new dns.Resolver();
          resolver.setServers(DIRECT_DNS_FALLBACK_SERVERS);
          resolver.resolve4(hostname, (err, addresses) => {
            if (err || !addresses || addresses.length === 0) {
              reject(err ?? new Error(`Failed to resolve A record for ${hostname}`));
              return;
            }
            resolve(addresses[0]!);
          });
        })
    );
}

interface HttpPostResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

function postDirectWithoutProxy(
  endpoint: string,
  headers: Record<string, string>,
  bodyText: string,
  signal?: AbortSignal | undefined
): Promise<HttpPostResponse> {
  const url = new URL(endpoint);
  const isHttps = url.protocol === "https:";
  const isLoopback = isLoopbackHostname(url.hostname);
  const localAddress = isLoopback ? undefined : selectDirectLocalIpv4Address();
  const transport = isHttps ? https : http;

  return new Promise<HttpPostResponse>((resolve, reject) => {
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        ...(localAddress ? { localAddress } : {}),
        ...(isLoopback
          ? {}
          : {
              lookup: (
                hostname: string,
                options: dns.LookupOptions,
                callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
              ) => {
                resolveHostnameDirectIpv4(hostname)
                  .then((address) => {
                    if (options && options.all) {
                      callback(null, [{ address, family: 4 }]);
                    } else {
                      callback(null, address, 4);
                    }
                  })
                  .catch((err) => callback(err as NodeJS.ErrnoException, ""));
              }
            }),
        headers: {
          ...headers,
          "Content-Length": String(Buffer.byteLength(bodyText, "utf8"))
        },
        ...(signal ? { signal } : {})
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const statusText = res.statusMessage ?? "";
        const ok = status >= 200 && status < 300;
        const webBody = Readable.toWeb(res) as ReadableStream<Uint8Array>;
        const readText = async (): Promise<string> => {
          const reader = webBody.getReader();
          const decoder = new TextDecoder();
          let out = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            out += decoder.decode(value, { stream: true });
          }
          out += decoder.decode();
          return out;
        };
        resolve({
          ok,
          status,
          statusText,
          body: webBody,
          text: readText,
          json: async () => JSON.parse(await readText())
        });
      }
    );

    req.on("error", reject);
    req.write(bodyText, "utf8");
    req.end();
  });
}

export interface OpenAiModelProviderOptions {
  readonly providerId?: string | undefined;
  readonly modelId?: string | undefined;
  readonly apiKey?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly temperature?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly bypassVpn?: boolean | undefined;
  /** Explicit opt-in for trusted local endpoints without a bearer token. */
  readonly allowUnauthenticated?: boolean | undefined;
}

function extractCachedTokens(usageObj: any): number | undefined {
  const raw = usageObj?.prompt_tokens_details?.cached_tokens ?? usageObj?.prompt_cache_hit_tokens;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

/**
 * Production-ready OpenAI-compatible ModelProvider.
 * Supports DeepSeek, OpenAI, SiliconFlow, DashScope (Qwen), Ollama, and any
 * standard /v1/chat/completions endpoint using Node.js native fetch (or direct NIC socket when bypassVpn is enabled).
 */
export class OpenAiCompatibleModelProvider implements ModelProvider {
  readonly providerId: string;
  readonly modelId: string;
  readonly configurationFingerprint: string;
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #temperature: number;
  readonly #maxOutputTokens: number | undefined;
  readonly #bypassVpn: boolean;
  readonly #allowUnauthenticated: boolean;

  constructor(options: OpenAiModelProviderOptions = {}) {
    this.providerId = options.providerId ?? "openai-compatible";
    const environment = this.#resolveProviderEnvironment(this.providerId);
    this.modelId = options.modelId ?? environment.modelId ?? "";
    this.#apiKey = options.apiKey ?? environment.apiKey ?? "";
    const rawBase = options.baseUrl ?? environment.baseUrl ?? "";
    this.#baseUrl = rawBase.replace(/\/+$/, "");
    this.#temperature = options.temperature ?? 0.7;
    this.#maxOutputTokens = options.maxOutputTokens;
    this.#bypassVpn = options.bypassVpn ?? false;
    this.#allowUnauthenticated = options.allowUnauthenticated ?? false;
    this.configurationFingerprint = computeWorkingContentHash({
      providerId: this.providerId,
      modelId: this.modelId,
      baseUrl: this.#baseUrl,
      temperature: this.#temperature,
      maxOutputTokens: this.#maxOutputTokens ?? null,
      ...(this.#bypassVpn ? { bypassVpn: true } : {})
    });
  }

  async generate(
    systemPrompt: string,
    messages: readonly ModelMessage[],
    tools: readonly NarrativeToolDefinition[],
    signal?: AbortSignal | undefined,
    responseFormat?: ModelResponseFormat | undefined,
    toolChoice?: ModelToolChoice | undefined
  ): Promise<ModelCompletionResponse> {
    if (!this.modelId || !this.#baseUrl) {
      throw new Error(
        "MODEL_CONFIGURATION_MISSING: OpenAiCompatibleModelProvider requires modelId and baseUrl, " +
        "or one complete provider-specific environment profile."
      );
    }
    if (!this.#apiKey && !this.#allowUnauthenticated) {
      throw new Error(
        "MODEL_CREDENTIAL_MISSING: Provide apiKey, configure a provider-specific environment profile, " +
        "or explicitly set allowUnauthenticated for a trusted local endpoint."
      );
    }

    const formattedMessages: Array<Record<string, unknown>> = [];

    if (systemPrompt.trim()) {
      formattedMessages.push({
        role: "system",
        content: systemPrompt
      });
    }

    for (const msg of messages) {
      if (msg.role === "tool") {
        formattedMessages.push({
          role: "tool",
          content: msg.content,
          tool_call_id: msg.toolCallId ?? "call_unknown"
        });
      } else if (msg.role === "assistant") {
        formattedMessages.push({
          role: msg.role,
          content: msg.content,
          ...(msg.toolCalls && msg.toolCalls.length > 0
            ? {
                tool_calls: msg.toolCalls.map((toolCall) => ({
                  id: toolCall.id,
                  type: "function",
                  function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments) },
                  ...(toolCall.extraContent
                    ? { extra_content: toolCall.extraContent }
                    : toolCall.thoughtSignature
                      ? { extra_content: { google: { thought_signature: toolCall.thoughtSignature } } }
                      : {})
                }))
              }
            : {})
        });
      } else {
        formattedMessages.push({
          role: msg.role,
          content: msg.content
        });
      }
    }

    const payload: Record<string, unknown> = {
      model: this.modelId,
      messages: formattedMessages,
      temperature: this.#temperature,
      ...(toolChoice && this.providerId === "deepseek" ? { thinking: { type: "disabled" } } : {}),
      ...(this.#maxOutputTokens !== undefined ? { max_tokens: this.#maxOutputTokens } : {}),
      ...(responseFormat ? { response_format: responseFormat } : {})
    };

    if (toolChoice && !tools.some((tool) => tool.name === toolChoice.name)) {
      throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: required tool '${toolChoice.name}' is not advertised`);
    }
    if (toolChoice && tools.length === 0) {
      throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: required tool '${toolChoice.name}' has no advertised tools`);
    }
    if (tools.length > 0) {
      payload.tools = tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.schema
        }
      }));
      payload.tool_choice = toolChoice
        ? { type: "function", function: { name: toolChoice.name } }
        : "auto";
    }

    const endpoint = `${this.#baseUrl}/chat/completions`;
    const response = await this.#sendHttpPost(
      endpoint,
      {
        "Content-Type": "application/json",
        ...(this.#apiKey ? { Authorization: `Bearer ${this.#apiKey}` } : {})
      },
      JSON.stringify(payload),
      signal
    );

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      throw new Error(
        `LLM request failed with HTTP ${response.status} ${response.statusText}: ${errorBody}`
      );
    }

    const data = (await response.json()) as any;
    if (!Array.isArray(data.choices) || data.choices.length === 0) {
      throw new Error("MODEL_PROTOCOL_INVALID_RESPONSE: completion response has no choices");
    }
    const choice = data.choices[0];
    const message = choice?.message;
    if (!message || message.role !== "assistant") {
      throw new Error("MODEL_PROTOCOL_INVALID_RESPONSE: first choice has no assistant message");
    }
    if (message.content !== null && message.content !== undefined && typeof message.content !== "string") {
      throw new Error("MODEL_PROTOCOL_INVALID_RESPONSE: assistant content must be a string or null");
    }

    let toolCalls: ModelToolCall[] | undefined;
    if (message.tool_calls && Array.isArray(message.tool_calls)) {
      toolCalls = message.tool_calls.map((tc: unknown, index: number) => {
        const rawCall = tc as {
          id?: unknown;
          type?: unknown;
          function?: { name?: unknown; arguments?: unknown };
          extra_content?: Record<string, unknown>;
          thought_signature?: unknown;
        };
        if (typeof rawCall.id !== "string" || rawCall.type !== "function" ||
          !rawCall.function || typeof rawCall.function.name !== "string") {
          throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CALL: tool call ${index} is malformed`);
        }
        let args: unknown = rawCall.function.arguments;
        if (typeof args === "string") {
          try {
            args = JSON.parse(args);
          } catch {
            throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS: tool call '${rawCall.function.name}' has invalid JSON`);
          }
        }
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS: tool call '${rawCall.function.name}' arguments must be an object`);
        }
        const extraContent =
          rawCall.extra_content && typeof rawCall.extra_content === "object"
            ? rawCall.extra_content
            : undefined;
        const googleSig = (extraContent as { google?: { thought_signature?: unknown } } | undefined)?.google?.thought_signature;
        const thoughtSignature =
          typeof googleSig === "string"
            ? googleSig
            : typeof rawCall.thought_signature === "string"
              ? rawCall.thought_signature
              : undefined;
        return {
          id: rawCall.id,
          name: rawCall.function.name,
          arguments: args as Record<string, unknown>,
          ...(extraContent ? { extraContent } : {}),
          ...(thoughtSignature ? { thoughtSignature } : {})
        };
      });
    }
    if (choice.finish_reason === "tool_calls" && (!toolCalls || toolCalls.length === 0)) {
      throw new Error("MODEL_PROTOCOL_INVALID_RESPONSE: tool_calls finish reason has no valid tool calls");
    }
    if (toolChoice && !toolCalls?.some((call) => call.name === toolChoice.name)) {
      throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: response omitted required tool '${toolChoice.name}'`);
    }
    if (
      !(message.content ?? "").trim() &&
      (!toolCalls || toolCalls.length === 0) &&
      (data.usage?.completion_tokens ?? 0) > 0
    ) {
      throw new Error(
        `MODEL_EMPTY_RESPONSE: completion consumed ${data.usage?.completion_tokens} output tokens without visible content or tool calls`
      );
    }

    return {
      message: {
        role: "assistant",
        content: message.content ?? "",
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {})
      },
      ...(data.usage
        ? (() => {
            const cachedTokens = extractCachedTokens(data.usage);
            return {
              usage: {
                inputTokens: data.usage.prompt_tokens ?? 0,
                outputTokens: data.usage.completion_tokens ?? 0,
                ...(cachedTokens !== undefined ? { cachedTokens } : {})
              }
            };
          })()
        : {})
    };
  }

  async *generateStream(
    systemPrompt: string,
    messages: readonly ModelMessage[],
    tools: readonly NarrativeToolDefinition[],
    signal?: AbortSignal | undefined,
    toolChoice?: ModelToolChoice | undefined,
    responseFormat?: ModelResponseFormat | undefined
  ): AsyncIterable<ModelStreamChunk> {
    try {
      const formattedMessages = this.#formatMessages(systemPrompt, messages);
      const payload: Record<string, unknown> = {
        model: this.modelId,
        messages: formattedMessages,
        temperature: this.#temperature,
        ...(responseFormat ? { response_format: responseFormat } : {}),
        ...(toolChoice && this.providerId === "deepseek" ? { thinking: { type: "disabled" } } : {}),
        ...(this.#maxOutputTokens !== undefined ? { max_tokens: this.#maxOutputTokens } : {}),
        stream_options: { include_usage: true },
        stream: true
      };
      if (toolChoice && !tools.some((tool) => tool.name === toolChoice.name)) {
        throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: required tool '${toolChoice.name}' is not advertised`);
      }
      if (toolChoice && tools.length === 0) {
        throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: required tool '${toolChoice.name}' has no advertised tools`);
      }
      if (tools.length > 0) {
        payload.tools = tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description, parameters: t.schema }
        }));
        payload.tool_choice = toolChoice
          ? { type: "function", function: { name: toolChoice.name } }
          : "auto";
      }

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (this.#apiKey) headers.Authorization = `Bearer ${this.#apiKey}`;

      const res = await this.#sendHttpPost(
        `${this.#baseUrl}/chat/completions`,
        headers,
        JSON.stringify(payload),
        signal
      );


      if (!res.ok || !res.body) {
        const fallback = await this.generate(systemPrompt, messages, tools, signal, responseFormat, toolChoice);
        if (fallback.message.content) {
          yield { type: "text_delta", text: fallback.message.content };
        }
        for (const tc of fallback.message.toolCalls ?? []) {
          yield { type: "tool_call", toolCall: tc };
        }
        yield { type: "done", response: fallback };
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let accumulatedText = "";
      let usage: ModelCompletionResponse["usage"];
      const accumulatedToolCalls = new Map<
        number,
        { id: string; name: string; args: string; extraContent?: Record<string, unknown>; thoughtSignature?: string }
      >();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === "[DONE]") continue;
          try {
            const parsed = JSON.parse(dataStr);
            if (parsed.usage && typeof parsed.usage === "object") {
              const cachedTokens = extractCachedTokens(parsed.usage);
              usage = {
                inputTokens: Number(parsed.usage.prompt_tokens ?? 0),
                outputTokens: Number(parsed.usage.completion_tokens ?? 0),
                ...(cachedTokens !== undefined ? { cachedTokens } : {})
              };
            }
            const delta = parsed.choices?.[0]?.delta;
            if (delta?.content) {
              accumulatedText += delta.content;
              yield { type: "text_delta", text: delta.content };
            }
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                const existing: {
                  id: string;
                  name: string;
                  args: string;
                  extraContent?: Record<string, unknown>;
                  thoughtSignature?: string;
                } = accumulatedToolCalls.get(idx) ?? {
                  id: tc.id ?? `call_${idx}`,
                  name: tc.function?.name ?? "",
                  args: ""
                };
                if (tc.id) existing.id = tc.id;
                if (tc.function?.name) existing.name = tc.function.name;
                if (tc.function?.arguments) existing.args += tc.function.arguments;
                if (tc.extra_content && typeof tc.extra_content === "object") {
                  existing.extraContent = tc.extra_content;
                  const gSig = (tc.extra_content as { google?: { thought_signature?: unknown } })?.google?.thought_signature;
                  if (typeof gSig === "string") existing.thoughtSignature = gSig;
                }
                if (typeof tc.thought_signature === "string") {
                  existing.thoughtSignature = tc.thought_signature;
                }
                accumulatedToolCalls.set(idx, existing);
              }
            }
          } catch {
            // continue
          }
        }
      }

      const finalToolCalls: ModelToolCall[] = [];
      for (const [, tc] of accumulatedToolCalls) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.args || "{}");
        } catch {
          throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS: tool call '${tc.name}' has invalid JSON`);
        }
        if (!parsedArgs || typeof parsedArgs !== "object" || Array.isArray(parsedArgs)) {
          throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_ARGUMENTS: tool call '${tc.name}' arguments must be an object`);
        }
        const toolCall: ModelToolCall = {
          id: tc.id,
          name: tc.name,
          arguments: parsedArgs,
          ...(tc.extraContent ? { extraContent: tc.extraContent } : {}),
          ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {})
        };
        finalToolCalls.push(toolCall);
        yield { type: "tool_call", toolCall };
      }
      if (toolChoice && !finalToolCalls.some((call) => call.name === toolChoice.name)) {
        throw new Error(`MODEL_PROTOCOL_INVALID_TOOL_CHOICE: response omitted required tool '${toolChoice.name}'`);
      }
      if (
        accumulatedText.trim().length === 0 &&
        finalToolCalls.length === 0 &&
        (usage?.outputTokens ?? 0) > 0
      ) {
        throw new Error(
          `MODEL_EMPTY_RESPONSE: stream consumed ${usage?.outputTokens} output tokens without visible content or tool calls`
        );
      }

      yield {
        type: "done",
        response: {
          message: {
            role: "assistant",
            content: accumulatedText,
            ...(finalToolCalls.length > 0 ? { toolCalls: finalToolCalls } : {})
          },
          ...(usage ? { usage } : {})
        }
      };
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof Error && error.message.startsWith("MODEL_PROTOCOL_INVALID_")) throw error;
      const fallback = await this.generate(systemPrompt, messages, tools, signal, undefined, toolChoice);
      if (fallback.message.content) {
        yield { type: "text_delta", text: fallback.message.content };
      }
      for (const tc of fallback.message.toolCalls ?? []) {
        yield { type: "tool_call", toolCall: tc };
      }
      yield { type: "done", response: fallback };
    }
  }

  async #sendHttpPost(
    endpoint: string,
    headers: Record<string, string>,
    bodyText: string,
    signal?: AbortSignal | undefined
  ): Promise<HttpPostResponse> {
    if (this.#bypassVpn) {
      return postDirectWithoutProxy(endpoint, headers, bodyText, signal);
    }
    return fetch(endpoint, {
      method: "POST",
      headers,
      body: bodyText,
      ...(signal ? { signal } : {})
    });
  }

  #formatMessages(systemPrompt: string, messages: readonly ModelMessage[]): Array<Record<string, unknown>> {
    const formattedMessages: Array<Record<string, unknown>> = [];
    if (systemPrompt.trim()) {
      formattedMessages.push({ role: "system", content: systemPrompt });
    }
    for (const msg of messages) {
      if (msg.role === "tool") {
        formattedMessages.push({
          role: "tool",
          content: msg.content,
          tool_call_id: msg.toolCallId ?? "call_unknown"
        });
      } else if (msg.role === "assistant") {
        formattedMessages.push({
          role: msg.role,
          content: msg.content,
          ...(msg.toolCalls && msg.toolCalls.length > 0
            ? {
                tool_calls: msg.toolCalls.map((tc) => ({
                  id: tc.id,
                  type: "function",
                  function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
                  ...(tc.extraContent
                    ? { extra_content: tc.extraContent }
                    : tc.thoughtSignature
                      ? { extra_content: { google: { thought_signature: tc.thoughtSignature } } }
                      : {})
                }))
              }
            : {})
        });
      } else {
        formattedMessages.push({ role: msg.role, content: msg.content });
      }
    }
    return formattedMessages;
  }


  #resolveProviderEnvironment(providerId: string): {
    modelId?: string | undefined;
    apiKey?: string | undefined;
    baseUrl?: string | undefined;
  } {
    // A profile must be internally consistent. Do not combine a key from one
    // provider with another provider's endpoint or model merely because both
    // environment-variable families happen to be present.
    switch (providerId) {
      case "openai":
        return {
          modelId: process.env.OPENAI_MODEL,
          apiKey: process.env.OPENAI_API_KEY,
          baseUrl: process.env.OPENAI_BASE_URL
        };
      case "deepseek":
        return {
          modelId: process.env.DEEPSEEK_MODEL,
          apiKey: process.env.DEEPSEEK_API_KEY,
          baseUrl: process.env.DEEPSEEK_BASE_URL
        };
      default:
        return {
          modelId: process.env.NARRATIVE_MODEL_ID,
          apiKey: process.env.NARRATIVE_MODEL_API_KEY,
          baseUrl: process.env.NARRATIVE_MODEL_BASE_URL
        };
    }
  }
}
