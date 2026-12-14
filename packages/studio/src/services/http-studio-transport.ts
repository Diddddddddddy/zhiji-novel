import type { StudioTransport } from "./studio-service-client.js";
import type {
  CommandEnvelope,
  CommandResponse,
  QueryEnvelope,
  QueryResponse,
  SessionInfo,
  OperationEvent,
  RuntimeCommand,
  RuntimeQuery,
  RuntimeCommandResult,
  RuntimeQueryResult
} from "@narrative-os/contracts";

export interface HttpStudioTransportOptions {
  readonly baseUrl: string;
  readonly sessionId?: string;
  readonly fetchFn?: typeof fetch;
}

export class HttpStudioTransport implements StudioTransport {
  readonly #baseUrl: string;
  #sessionId: string | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: HttpStudioTransportOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    let storedSession: string | undefined;
    if (typeof window !== "undefined") {
      try {
        storedSession =
          window.sessionStorage?.getItem("narrative_session_id") ??
          window.localStorage?.getItem("narrative_session_id") ??
          undefined;
      } catch {}
    }
    this.#sessionId = options.sessionId ?? storedSession;
    // `window.fetch` is an IDL method and must retain its Window receiver.
    // Storing the unbound method and invoking it as `this.#fetch(...)` throws
    // "Illegal invocation" in Chromium before the session request reaches Runtime.
    this.#fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  setSessionId(sessionId: string): void {
    this.#sessionId = sessionId;
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage?.setItem("narrative_session_id", sessionId);
        window.localStorage?.setItem("narrative_session_id", sessionId);
      } catch {}
    }
  }

  clearSession(): void {
    this.#sessionId = undefined;
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage?.removeItem("narrative_session_id");
        window.localStorage?.removeItem("narrative_session_id");
      } catch {}
    }
  }

  async exchangeBootstrapCapability(capability: string): Promise<SessionInfo> {
    const res = await this.#fetch(`${this.#baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ capability })
    });
    const body = (await res.json()) as SessionInfo | { error?: { code?: string; message?: string } };
    if (!res.ok || !("sessionId" in body)) {
      const error = "error" in body ? body.error : undefined;
      throw new Error(`[${error?.code ?? "UNAUTHORIZED"}] ${error?.message ?? "Session bootstrap failed"}`);
    }
    this.setSessionId(body.sessionId);
    return body;
  }

  get sessionId(): string | undefined {
    return this.#sessionId;
  }

  get baseUrl(): string {
    return this.#baseUrl;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const res = await this.#fetch(`${this.#baseUrl}/health`);
      if (!res.ok) return false;
      const data = (await res.json()) as any;
      return data?.status === "HEALTHY" || data?.status === "DEGRADED";
    } catch {
      return false;
    }
  }

  async invoke<T>(method: string, params: unknown): Promise<T> {
    if (method === "command" || (params && typeof params === "object" && "command" in params)) {
      const cmd = ("command" in (params as any) ? params : (params as any).payload) as RuntimeCommand;
      return this.sendCommand(cmd) as Promise<T>;
    }
    if (method === "query" || (params && typeof params === "object" && "query" in params)) {
      const q = ("query" in (params as any) ? params : (params as any).payload) as RuntimeQuery;
      return this.sendQuery(q) as Promise<T>;
    }

    const p = params as any;
    switch (method) {
      case "updateWorkingDraft":
        return this.sendCommand<T>({
          command: "DRAFT_SAVE",
          scope: { projectId: p.projectId, branchId: p.branchId, chapterId: p.chapterId },
          title: p.title ?? "",
          content: p.content ?? "",
          expectedDraftVersion: p.expectedDraftVersion
        });

      case "submitSourceRevision":
        return this.sendCommand<T>({
          command: "SOURCE_SUBMIT",
          scope: p
        });

      case "getWorkingDraft":
        return this.sendQuery<T>({
          query: "DRAFT_GET",
          scope: p
        });

      case "listSourceRevisions":
        return this.sendQuery<T>({
          query: "SOURCE_REVISIONS_LIST",
          scope: p
        });

      case "getHardState":
        return this.sendQuery<T>({
          query: "HARD_STATE_GET",
          scope: p
        });

      case "getStateAtBoundary":
        return this.sendQuery<T>({
          query: "HARD_STATE_GET",
          scope: p.scope,
          ...(p.boundary ? { boundary: p.boundary } : {})
        });

      case "compileContext":
        return this.sendQuery<T>({
          query: "CONTEXT_COMPILE",
          scope: p.scope,
          profile: p.profile,
          boundaryChapterId: p.boundaryChapterId,
          ...(p.povCharacterEntityId ? { povCharacterEntityId: p.povCharacterEntityId } : {})
        });

      case "getCurrentDesignRevision":
        return this.sendQuery<T>({
          query: "DESIGN_CURRENT_GET",
          scope: p
        });

      case "getCurrentPlanRevision":
        return this.sendQuery<T>({
          query: "PLAN_CURRENT_GET",
          scope: p
        });

      case "getRealizationReport":
        return this.sendQuery<T>({
          query: "REALIZATION_REPORT_GET",
          scope: p.scope,
          chapterId: p.chapterId
        });

      case "listPlanDriftReports":
        return this.sendQuery<T>({
          query: "PLAN_DRIFT_LIST",
          scope: p
        });

      case "listReviewItems":
        return this.sendQuery<T>({
          query: "REVIEWS_LIST",
          scope: p
        });

      case "acceptReviewItem":
        return this.sendCommand<T>({
          command: "REVIEW_ACCEPT",
          itemId: p.itemId,
          ...(p.operationId ? { decisionOperationId: p.operationId } : {})
        });

      case "rejectReviewItem":
        return this.sendCommand<T>({
          command: "REVIEW_REJECT",
          itemId: p.itemId,
          reason: p.reason
        });

      case "resolveFinding":
        return this.sendCommand<T>({
          command: "REVIEW_RESOLVE_FINDING",
          resolution: p
        });

      case "getRevisionHistory":
        return this.sendQuery<T>({
          query: "REVISION_HISTORY_GET",
          scope: p
        });

      default:
        throw new Error(`Unsupported method in HttpStudioTransport: ${method}`);
    }
  }

  command<C extends RuntimeCommand>(cmd: C, options?: { readonly requestId?: string }): Promise<RuntimeCommandResult<C>> {
    return this.sendCommand<RuntimeCommandResult<C>>(cmd, options);
  }

  query<Q extends RuntimeQuery>(query: Q): Promise<RuntimeQueryResult<Q>> {
    return this.sendQuery<RuntimeQueryResult<Q>>(query);
  }

  async sendCommand<T>(
    cmd: RuntimeCommand,
    options?: { readonly requestId?: string }
  ): Promise<T> {
    const envelope: CommandEnvelope = {
      commandId: options?.requestId ?? `cmd-${Date.now()}-${crypto.randomUUID()}`,
      timestamp: Date.now(),
      payload: cmd
    };

    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    };
    if (this.#sessionId) {
      headers["X-Session-ID"] = this.#sessionId;
    }

    const res = await this.#fetch(`${this.#baseUrl}/api/commands`, {
      method: "POST",
      headers,
      body: JSON.stringify(envelope)
    });

    const body = (await res.json()) as CommandResponse<T>;
    if (!res.ok || !body.success) {
      if (res.status === 401) this.clearSession();
      const err = body.error ?? { code: "HTTP_ERROR", message: `HTTP ${res.status}: ${res.statusText}` };
      throw new Error(`[${err.code}] ${err.message}`);
    }
    return body.data as T;
  }

  async sendQuery<T>(q: RuntimeQuery): Promise<T> {
    const envelope: QueryEnvelope = {
      queryId: `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      payload: q
    };

    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    };
    if (this.#sessionId) {
      headers["X-Session-ID"] = this.#sessionId;
    }

    const res = await this.#fetch(`${this.#baseUrl}/api/queries`, {
      method: "POST",
      headers,
      body: JSON.stringify(envelope)
    });

    const body = (await res.json()) as QueryResponse<T>;
    if (!res.ok || !body.success) {
      if (res.status === 401) this.clearSession();
      const err = body.error ?? { code: "HTTP_ERROR", message: `HTTP ${res.status}: ${res.statusText}` };
      throw new Error(`[${err.code}] ${err.message}`);
    }
    return body.data as T;
  }

  subscribeEvents(operationId: string, listener: (event: OperationEvent) => void): () => void {
    let active = true;
    let lastSequence = 0;
    const controller = new AbortController();

    const connect = async () => {
      while (active) {
        try {
        const query = new URLSearchParams({ operationId, afterSequence: String(lastSequence) });
        const url = `${this.#baseUrl}/api/events?${query.toString()}`;
        const headers: Record<string, string> = { Accept: "text/event-stream" };
        if (this.#sessionId) headers["X-Session-ID"] = this.#sessionId;
        const res = await this.#fetch(url, {
          signal: controller.signal,
          headers
        });
        if (!res.ok || !res.body) {
          if (res.status === 401) this.clearSession();
          return;
        }

        const reader = (res.body as any).getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() ?? "";

          for (const block of blocks) {
            for (const line of block.split("\n")) {
              if (line.startsWith("data: ")) {
                try {
                  const data = JSON.parse(line.slice(6));
                  if (data?.type === "operation_event" && data.event) {
                    if (!operationId || data.event.operationId === operationId) {
                      if (data.event.sequence > lastSequence) {
                        lastSequence = data.event.sequence;
                        listener(data.event);
                      }
                    }
                  }
                } catch {
                  // ignore non-json SSE lines
                }
              }
            }
          }
        }
        } catch {
          // SSE closed or aborted
        }
        if (active) await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };

    connect().catch(() => {});

    return () => {
      active = false;
      controller.abort();
    };
  }
}
