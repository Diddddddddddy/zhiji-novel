import { NarrativeAuthorityError, type LogicalRole } from "@narrative-os/contracts";
import { OpenAiCompatibleModelProvider, type ModelProvider } from "@narrative-os/agent-adapter";
import type { SettingsManager } from "./settings.js";
import type { CredentialStore } from "./credentials.js";

export function isLoopbackModelEndpoint(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return false;
  }
}

export class ModelProviderFactory {
  readonly #settings: SettingsManager;
  readonly #credentials: CredentialStore;

  constructor(settings: SettingsManager, credentials: CredentialStore) {
    this.#settings = settings;
    this.#credentials = credentials;
  }

  async #resolveConfiguredProfile(profileId?: string): Promise<{
    profile: NonNullable<Awaited<ReturnType<SettingsManager["getProfile"]>>>;
    apiKey: string | null;
    isLocal: boolean;
  }> {
    const profile = profileId
      ? await this.#settings.getProfile(profileId)
      : await this.#settings.getActiveProfile();

    if (!profile) {
      throw new NarrativeAuthorityError(
        "MODEL_NOT_CONFIGURED",
        "No AI model profile has been configured. Configure a model in Settings to execute agent tasks."
      );
    }
    if (!profile.isEnabled) {
      throw new NarrativeAuthorityError("MODEL_NOT_CONFIGURED", `Profile '${profile.name}' is disabled.`);
    }

    const apiKey = await this.#credentials.getCredential(profile.id);
    const isLocal = isLoopbackModelEndpoint(profile.baseUrl);
    if (!apiKey && !isLocal) {
      throw new NarrativeAuthorityError(
        "MODEL_NOT_CONFIGURED",
        `Profile '${profile.name}' (${profile.id}) is missing an API key. Update profile credentials in Settings.`
      );
    }
    return { profile, apiKey, isLocal };
  }

  async #resolveFallbackProviders(primaryProfileId: string, primaryBaseUrl?: string): Promise<ModelProvider[]> {
    const allProfiles = await this.#settings.listProfiles();
    const candidates = allProfiles.filter((p) => {
      if (p.id === primaryProfileId || !p.isEnabled) return false;
      const isLocal = isLoopbackModelEndpoint(p.baseUrl);
      if (!p.hasCredential && !isLocal) return false;
      // Prefer same provider/baseUrl family (e.g., other Gemini profiles when primary is Gemini)
      if (primaryBaseUrl && p.baseUrl && p.baseUrl.replace(/\/+$/, "") === primaryBaseUrl.replace(/\/+$/, "")) {
        return true;
      }
      return false;
    });
    const out: ModelProvider[] = [];
    for (const c of candidates) {
      try {
        const apiKey = await this.#credentials.getCredential(c.id);
        const isLocal = isLoopbackModelEndpoint(c.baseUrl);
        if (!apiKey && !isLocal) continue;
        out.push(
          new OpenAiCompatibleModelProvider({
            providerId: c.providerId,
            modelId: c.modelId,
            baseUrl: c.baseUrl,
            temperature: c.generation?.temperature,
            maxOutputTokens: c.generation?.maxOutputTokens,
            bypassVpn: c.generation?.bypassVpn,
            apiKey: apiKey ?? "",
            allowUnauthenticated: isLocal
          })
        );
      } catch {
        // skip unusable fallback candidate
      }
    }
    return out;
  }

  #isRetryableRateLimitOrUnavailable(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    return /HTTP\s+(429|503|502|504)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|high demand|Too Many Requests|Service Unavailable|fetch failed|ETIMEDOUT|ECONNRESET|UND_ERR_|socket hang up|TimeoutError|timed out/i.test(msg);
  }

  #combineAttemptSignal(callerSignal?: AbortSignal, timeoutMs = 45_000): AbortSignal {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    if (!callerSignal) return timeoutSignal;
    if (typeof AbortSignal.any === "function") {
      return AbortSignal.any([callerSignal, timeoutSignal]);
    }
    return callerSignal;
  }

  #wrapWithFallback(primary: ModelProvider, profileId: string, baseUrl?: string): ModelProvider {
    const resolveFallbacks = () => this.#resolveFallbackProviders(profileId, baseUrl);
    const isRetryable = (err: unknown) => this.#isRetryableRateLimitOrUnavailable(err);
    const combineSignal = (callerSignal?: AbortSignal) => this.#combineAttemptSignal(callerSignal);

    return {
      providerId: primary.providerId,
      modelId: primary.modelId,
      configurationFingerprint: primary.configurationFingerprint,
      generate: async (systemPrompt, messages, tools, signal, responseFormat, toolChoice) => {
        try {
          return await primary.generate(systemPrompt, messages, tools, combineSignal(signal), responseFormat, toolChoice);
        } catch (primaryErr) {
          if (signal?.aborted || !isRetryable(primaryErr)) throw primaryErr;
          const fallbacks = await resolveFallbacks();
          let lastErr: unknown = primaryErr;
          for (const fb of fallbacks) {
            if (signal?.aborted) throw lastErr;
            try {
              return await fb.generate(systemPrompt, messages, tools, combineSignal(signal), responseFormat, toolChoice);
            } catch (fbErr) {
              lastErr = fbErr;
              if (!isRetryable(fbErr)) throw fbErr;
            }
          }
          throw lastErr;
        }
      },
      ...(primary.generateStream
        ? {
            generateStream: async function* (systemPrompt, messages, tools, signal, toolChoice, responseFormat) {
              let yieldedAny = false;
              try {
                for await (const chunk of primary.generateStream!(systemPrompt, messages, tools, combineSignal(signal), toolChoice, responseFormat)) {
                  yieldedAny = true;
                  yield chunk;
                }
                return;
              } catch (primaryErr) {
                if (signal?.aborted || yieldedAny || !isRetryable(primaryErr)) throw primaryErr;
                const fallbacks = await resolveFallbacks();
                let lastErr: unknown = primaryErr;
                for (const fb of fallbacks) {
                  if (signal?.aborted) throw lastErr;
                  let fbYielded = false;
                  try {
                    if (fb.generateStream) {
                      for await (const chunk of fb.generateStream(systemPrompt, messages, tools, combineSignal(signal), toolChoice, responseFormat)) {
                        fbYielded = true;
                        yield chunk;
                      }
                      return;
                    }
                    const res = await fb.generate(systemPrompt, messages, tools, combineSignal(signal), responseFormat, toolChoice);
                    if (res.message.content) yield { type: "text_delta", text: res.message.content };
                    for (const tc of res.message.toolCalls ?? []) yield { type: "tool_call", toolCall: tc };
                    yield { type: "done", response: res };
                    return;
                  } catch (fbErr) {
                    lastErr = fbErr;
                    if (fbYielded || !isRetryable(fbErr)) throw fbErr;
                  }
                }
                throw lastErr;
              }
            }
          }
        : {})
    };
  }

  async getProvider(profileId?: string): Promise<ModelProvider> {
    const { profile, apiKey, isLocal } = await this.#resolveConfiguredProfile(profileId);

    const rawProvider = new OpenAiCompatibleModelProvider({
      providerId: profile.providerId,
      modelId: profile.modelId,
      baseUrl: profile.baseUrl,
      temperature: profile.generation?.temperature,
      maxOutputTokens: profile.generation?.maxOutputTokens,
      bypassVpn: profile.generation?.bypassVpn,
      apiKey: apiKey ?? "",
      allowUnauthenticated: isLocal
    });
    const provider = this.#wrapWithFallback(rawProvider, profile.id, profile.baseUrl);
    const rawBudget = process.env.NARRATIVE_MODEL_CALL_BUDGET;
    if (!rawBudget) return provider;
    const limit = Number.parseInt(rawBudget, 10);
    if (!Number.isFinite(limit) || limit < 0) return provider;
    let calls = 0;
    return new Proxy(provider, {
      get: (target, property, receiver) => {
        if (property !== "generate") return Reflect.get(target, property, receiver);
        return async (...args: Parameters<ModelProvider["generate"]>) => {
          if (calls >= limit) {
            throw new NarrativeAuthorityError(
              "MODEL_CALL_BUDGET_EXHAUSTED",
              `Dev test model call budget exhausted after ${calls} call(s).`
            );
          }
          calls += 1;
          return target.generate(...args);
        };
      }
    });
  }

  async getActiveProvider(): Promise<ModelProvider> {
    return this.getProvider();
  }

  async getProviderForRole(role: LogicalRole, explicitProfileId?: string): Promise<ModelProvider> {
    if (explicitProfileId) {
      return this.getProvider(explicitProfileId);
    }
    const roleProfileId = await this.#settings.getEffectiveProfileIdForRole(role);
    return this.getProvider(roleProfileId);
  }

  async testConnection(profileId: string): Promise<{ success: boolean; latencyMs?: number; error?: string }> {
    const start = Date.now();
    try {
      const provider = await this.getProvider(profileId);
      const res = await provider.generate("You are a test ping agent.", [{ role: "user", content: "Ping" }], []);
      const latencyMs = Date.now() - start;
      if (res.message) {
        return { success: true, latencyMs };
      }
      return { success: false, error: "Empty response from provider" };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  async generateImage(input: { profileId?: string; prompt: string; size?: string; quality?: string }): Promise<{ b64Json?: string; remoteUrl?: string }> {
    const { profile, apiKey } = await this.#resolveConfiguredProfile(input.profileId);
    if (!profile.baseUrl) throw new NarrativeAuthorityError("MODEL_NOT_CONFIGURED", "No image-capable Runtime model profile is configured.");
    const endpoint = `${profile.baseUrl.replace(/\/+$/, "")}/images/generations`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model: profile.modelId, prompt: input.prompt, n: 1, response_format: "b64_json", ...(input.size ? { size: input.size } : {}), ...(input.quality ? { quality: input.quality } : {}) })
    });
    if (!response.ok) throw new Error(`Image request failed with HTTP ${response.status}`);
    const body = await response.json() as { data?: Array<{ b64_json?: unknown; url?: unknown }> };
    const result = body.data?.[0];
    if (typeof result?.b64_json === "string" && result.b64_json) return { b64Json: result.b64_json };
    if (typeof result?.url === "string" && result.url) return { remoteUrl: result.url };
    throw new Error("Image provider returned no image data");
  }
}
