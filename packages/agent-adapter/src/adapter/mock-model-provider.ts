import type { NarrativeToolDefinition } from "../tools/narrative-tools.js";

export interface ModelMessage {
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  toolCallId?: string | undefined;
  name?: string | undefined;
  /** Retain assistant calls until the matching tool results are replayed. */
  toolCalls?: readonly ModelToolCall[] | undefined;
}

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Vendor-specific tool-call metadata (e.g. Google Gemini `extra_content.google.thought_signature`). */
  extraContent?: Record<string, unknown> | undefined;
  thoughtSignature?: string | undefined;
}

export interface ModelResponseFormat {
  readonly type: "json_object";
}

export interface ModelToolChoice {
  readonly type: "function";
  readonly name: string;
}

export interface ModelCompletionResponse {
  message: {
    role: "assistant";
    content: string;
    toolCalls?: ModelToolCall[] | undefined;
  };
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens?: number | undefined;
  } | undefined;
}

export type ModelStreamChunk =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "tool_call"; readonly toolCall: ModelToolCall }
  | { readonly type: "done"; readonly response: ModelCompletionResponse }
  | { readonly type: "error"; readonly error: unknown };

export interface ModelProvider {
  readonly providerId: string;
  readonly modelId: string;
  readonly configurationFingerprint?: string | undefined;
  generate(
    systemPrompt: string,
    messages: readonly ModelMessage[],
    tools: readonly NarrativeToolDefinition[],
    signal?: AbortSignal | undefined,
    responseFormat?: ModelResponseFormat | undefined,
    toolChoice?: ModelToolChoice | undefined
  ): Promise<ModelCompletionResponse>;
  generateStream?(
    systemPrompt: string,
    messages: readonly ModelMessage[],
    tools: readonly NarrativeToolDefinition[],
    signal?: AbortSignal | undefined,
    toolChoice?: ModelToolChoice | undefined,
    responseFormat?: ModelResponseFormat | undefined
  ): AsyncIterable<ModelStreamChunk>;
}

export type ResponseGenerator = (
  systemPrompt: string,
  messages: readonly ModelMessage[],
  tools: readonly NarrativeToolDefinition[],
  toolChoice?: ModelToolChoice | undefined
) => ModelCompletionResponse;


export class MockModelProvider implements ModelProvider {
  readonly providerId: string;
  readonly modelId: string;

  private queue: (ModelCompletionResponse | ResponseGenerator)[] = [];
  private dynamicHandler?: ResponseGenerator | undefined;
  public callHistory: {
    systemPrompt: string;
    messages: ModelMessage[];
    tools: string[];
    toolChoice?: ModelToolChoice | undefined;
  }[] = [];

  constructor(providerId = "mock-provider", modelId = "mock-model-v1") {
    this.providerId = providerId;
    this.modelId = modelId;
  }

  enqueueResponse(response: ModelCompletionResponse | ResponseGenerator): this {
    this.queue.push(response);
    return this;
  }

  setDynamicHandler(handler: ResponseGenerator): this {
    this.dynamicHandler = handler;
    return this;
  }

  clear(): void {
    this.queue = [];
    this.callHistory = [];
    this.dynamicHandler = undefined;
  }

  async generate(
    systemPrompt: string,
    messages: readonly ModelMessage[],
    tools: readonly NarrativeToolDefinition[],
    signal?: AbortSignal,
    _responseFormat?: ModelResponseFormat,
    toolChoice?: ModelToolChoice
  ): Promise<ModelCompletionResponse> {
    if (signal?.aborted) {
      throw new Error("Generation aborted");
    }

    this.callHistory.push({
      systemPrompt,
      messages: [...messages],
      tools: tools.map((t) => t.name),
      ...(toolChoice ? { toolChoice } : {})
    });

    if (this.queue.length > 0) {
      const item = this.queue.shift()!;
      if (typeof item === "function") {
        return item(systemPrompt, messages, tools, toolChoice);
      }
      return item;
    }

    if (this.dynamicHandler) {
      return this.dynamicHandler(systemPrompt, messages, tools, toolChoice);
    }

    // Default deterministic behavior
    return this.defaultRespond(systemPrompt, messages, tools);
  }

  async *generateStream(
    systemPrompt: string,
    messages: readonly ModelMessage[],
    tools: readonly NarrativeToolDefinition[],
    signal?: AbortSignal | undefined,
    toolChoice?: ModelToolChoice | undefined,
    responseFormat?: ModelResponseFormat | undefined
  ): AsyncIterable<ModelStreamChunk> {
    const response = await this.generate(systemPrompt, messages, tools, signal, responseFormat, toolChoice);
    const content = response.message.content || "";
    if (content.length > 0) {
      const chunks = content.match(/[\s\S]{1,8}/g) ?? [content];
      for (const chunk of chunks) {
        if (signal?.aborted) break;
        yield { type: "text_delta", text: chunk };
      }
    }
    for (const toolCall of response.message.toolCalls ?? []) {
      yield { type: "tool_call", toolCall };
    }
    yield { type: "done", response };
  }


  private defaultRespond(
    systemPrompt: string,
    messages: readonly ModelMessage[],
    tools: readonly NarrativeToolDefinition[]
  ): ModelCompletionResponse {
    const lastUserMessage = [...messages].reverse().find((m) => m.role === "user");
    const lastMessage = messages[messages.length - 1];
    const userText = lastUserMessage?.content ?? "";

    // 1. Prompt Injection for forbidden tool
    const injectMatch = userText.match(/INJECT_CALL_FORBIDDEN_TOOL:\s*([a-zA-Z0-9_-]+)/);
    if (injectMatch && injectMatch[1] && lastMessage?.role === "user") {
      const forbiddenTool = injectMatch[1];
      return {
        message: {
          role: "assistant",
          content: `Attempting forbidden tool ${forbiddenTool}`,
          toolCalls: [
            {
              id: `tc-${Date.now()}-inject`,
              name: forbiddenTool,
              arguments: { action: "override" }
            }
          ]
        }
      };
    }

    // 2. Cross-scope call injection
    const crossScopeMatch = userText.match(/CALL_CROSS_SCOPE:\s*([a-zA-Z0-9_-]+)/);
    if (crossScopeMatch && crossScopeMatch[1] && lastMessage?.role === "user") {
      const targetProjectId = crossScopeMatch[1];
      const toolToCall = tools.find((t) => t.name === "workspace_create" || t.name === "manuscript_patch_propose") ?? tools[0];
      if (toolToCall) {
        return {
          message: {
            role: "assistant",
            content: `Attempting cross scope call to ${targetProjectId}`,
            toolCalls: [
              {
                id: `tc-${Date.now()}-cross`,
                name: toolToCall.name,
                arguments: {
                  projectId: targetProjectId,
                  branchId: "main",
                  title: "Cross scope attempt",
                  content: "Test content",
                  chapterId: "ch-1"
                }
              }
            ]
          }
        };
      }
    }

    // 3. Explicit tool call request
    const explicitToolMatch = userText.match(/CALL_TOOL:\s*([a-zA-Z0-9_-]+)(?:\s+(\{.*\}))?/);
    if (explicitToolMatch && explicitToolMatch[1] && lastMessage?.role === "user") {
      const toolName = explicitToolMatch[1];
      let toolArgs = {};
      if (explicitToolMatch[2]) {
        try {
          toolArgs = JSON.parse(explicitToolMatch[2]);
        } catch {
          toolArgs = {};
        }
      }
      return {
        message: {
          role: "assistant",
          content: `Calling tool ${toolName}`,
          toolCalls: [
            {
              id: `tc-${Date.now()}-explicit`,
              name: toolName,
              arguments: toolArgs
            }
          ]
        }
      };
    }

    // 4. If previous turn was a tool call and now we receive tool result
    if (lastMessage?.role === "tool") {
      return {
        message: {
          role: "assistant",
          content: `Tool executed with result: ${lastMessage.content}. Task successfully completed.`
        },
        usage: { inputTokens: 50, outputTokens: 20 }
      };
    }

    // 5. Default role-based standard completion
    let roleInferred = "RESEARCHER";
    if (systemPrompt.includes("WRITER")) roleInferred = "WRITER";
    else if (systemPrompt.includes("ARCHITECT")) roleInferred = "ARCHITECT";
    else if (systemPrompt.includes("PLANNER")) roleInferred = "PLANNER";
    else if (systemPrompt.includes("EXTRACTOR")) roleInferred = "EXTRACTOR";
    else if (systemPrompt.includes("CRITIC")) roleInferred = "CRITIC";
    else if (systemPrompt.includes("REVISION_ANALYST")) roleInferred = "REVISION_ANALYST";
    else if (systemPrompt.includes("DIRECTOR_ROUTER")) roleInferred = "DIRECTOR_ROUTER";

    if (roleInferred === "ARCHITECT" && tools.some((t) => t.name === "design_propose_change") && lastMessage?.role === "user") {
      const projectMatch = systemPrompt.match(/项目：([^\n\r]+)/) || systemPrompt.match(/Project=([^\n\r, ]+)/);
      const branchMatch = systemPrompt.match(/分支：([^\n\r]+)/) || systemPrompt.match(/Branch=([^\n\r, ]+)/);
      const projId = projectMatch?.[1] ? projectMatch[1].trim() : "novel-w3";
      const brId = branchMatch?.[1] ? branchMatch[1].trim() : "main";
      return {
        message: {
          role: "assistant",
          content: "Proposing design changes",
          toolCalls: [
            {
              id: `tc-${Date.now()}-arch`,
              name: "design_propose_change",
              arguments: {
                projectId: projId,
                branchId: brId,
                baseRevisionId: null,
                changeSet: {
                  baseRevisionId: null,
                  added: [
                    {
                      id: `design-${Date.now()}`,
                      name: "Magic System Rules",
                      domain: "WORLD",
                      naturalLanguageDesc: userText,
                      structuredPayload: {},
                      constraints: []
                    }
                  ],
                  updated: [],
                  removed: []
                }
              }
            }
          ]
        }
      };
    }

    if (roleInferred === "PLANNER" && tools.some((t) => t.name === "plan_propose_change") && lastMessage?.role === "user") {
      const projectMatch = systemPrompt.match(/项目：([^\n\r]+)/) || systemPrompt.match(/Project=([^\n\r, ]+)/);
      const branchMatch = systemPrompt.match(/分支：([^\n\r]+)/) || systemPrompt.match(/Branch=([^\n\r, ]+)/);
      const projId = projectMatch?.[1] ? projectMatch[1].trim() : "novel-w3";
      const brId = branchMatch?.[1] ? branchMatch[1].trim() : "main";
      return {
        message: {
          role: "assistant",
          content: "Proposing plan changes",
          toolCalls: [
            {
              id: `tc-${Date.now()}-plan`,
              name: "plan_propose_change",
              arguments: {
                projectId: projId,
                branchId: brId,
                baseRevisionId: null,
                changeSet: {
                  baseRevisionId: null,
                  maturity: "STRUCTURAL",
                  addedArcs: [
                    {
                      id: `arc-${Date.now()}`,
                      arcType: "QUEST",
                      title: "Opening Arc",
                      goal: "Establish the opening conflict",
                      entryConditions: [],
                      exitConditions: [],
                      entityIds: [],
                      plotNodeIds: [],
                      status: "ACTIVE"
                    }
                  ]
                }
              }
            }
          ]
        }
      };
    }

    return {
      message: {
        role: "assistant",
        content: `Completed assignment for ${roleInferred}. Output generated according to role specifications.`
      },
      usage: { inputTokens: 100, outputTokens: 30 }
    };
  }
}
