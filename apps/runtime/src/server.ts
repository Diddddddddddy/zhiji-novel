import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { RuntimeInstance } from "./bootstrap.js";
import type { CommandEnvelope, QueryEnvelope, SessionBootstrapRequest } from "@narrative-os/contracts";

export interface ServerOptions {
  readonly runtime: RuntimeInstance;
  readonly port?: number | undefined;
  readonly host?: string | undefined;
  /** Explicit compatibility switch for pre-W4 in-process tests only. */
  readonly allowUnauthenticatedRequests?: boolean | undefined;
}

export class RuntimeHttpServer {
  readonly #runtime: RuntimeInstance;
  #port: number;
  readonly #host: string;
  readonly #allowUnauthenticatedRequests: boolean;
  #server: Server | null = null;

  constructor(options: ServerOptions) {
    this.#runtime = options.runtime;
    this.#port = options.port ?? 8787;
    this.#host = options.host ?? "127.0.0.1";
    if (!isLoopbackHost(this.#host)) {
      throw new Error(`Runtime must bind to a loopback host; received '${this.#host}'`);
    }
    this.#allowUnauthenticatedRequests = options.allowUnauthenticatedRequests ?? false;
  }

  get port(): number {
    return this.#port;
  }

  get host(): string {
    return this.#host;
  }

  async start(): Promise<string> {
    return new Promise((resolve, reject) => {
      const server = createServer(async (req, res) => {
        await this.#handleRequest(req, res);
      });

      server.on("error", reject);

      server.listen(this.#port, this.#host, () => {
        this.#server = server;
        const addr = server.address();
        if (addr && typeof addr === "object") {
          this.#port = addr.port;
        }
        const address = `http://${this.#host}:${this.#port}`;
        resolve(address);
      });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.#server) {
        this.#server.close(() => {
          this.#server = null;
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  async #handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;

    // Validate origin
    if (!this.#runtime.sessionManager.validateOrigin(origin)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "FORBIDDEN", message: "Origin not allowed" } }));
      return;
    }

    // CORS headers
    if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Session-ID, Last-Event-ID");
    res.setHeader("Vary", "Origin");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${this.#host}:${this.#port}`);
    const pathname = url.pathname;

    // 1. Health check
    if (req.method === "GET" && pathname === "/health") {
      const health = await this.#runtime.dispatcher.getHealth();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(health));
      return;
    }

    // 2. Session creation / handshake
    if (req.method === "POST" && pathname === "/api/sessions") {
      const body = await this.#readJsonBody<SessionBootstrapRequest>(req).catch(() => null);
      const session = this.#runtime.sessionManager.exchangeBootstrapCapability(body?.capability);
      if (!session) {
        console.warn(`[Runtime] Bootstrap capability rejected for origin ${origin ?? "local"}`);
        this.#sendError(res, 401, "UNAUTHORIZED", "Invalid, expired, or already used bootstrap capability");
        return;
      }
      console.log(`[Runtime] Browser session bootstrapped for origin ${origin ?? "local"}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(session));
      return;
    }

    // Extract auth token
    const token =
      url.searchParams.get("sessionId") ??
      url.searchParams.get("token") ??
      (req.headers["x-session-id"] as string) ??
      req.headers.authorization?.replace(/^Bearer\s+/i, "");

    const session = this.#runtime.sessionManager.validateToken(token);
    if (!session && !this.#allowUnauthenticatedRequests) {
      this.#sendError(res, 401, "UNAUTHORIZED", "A valid Narrative OS session is required");
      return;
    }
    if (origin && session && !session.allowedOrigins.includes(origin)) {
      this.#sendError(res, 403, "FORBIDDEN", "Session is not valid for this origin");
      return;
    }
    const actor = session?.actor ?? this.#runtime.sessionManager.defaultActor;

    const coverMatch = /^\/api\/projects\/([^/]+)\/cover$/.exec(pathname);
    if (coverMatch) {
      const projectId = decodeURIComponent(coverMatch[1]!);
      if (!this.#runtime.directory.getProject(projectId)) {
        this.#sendError(res, 404, "RESOURCE_NOT_FOUND", "Project was not found");
        return;
      }
      if (req.method === "POST") {
        try {
          const bytes = await this.#readBinaryBody(req, 5 * 1024 * 1024);
          const rawMime = String(req.headers["content-type"] ?? "").split(";", 1)[0]!.trim();
          const ref = await this.#runtime.projectAssets.saveCover(projectId, bytes, rawMime);
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ coverAssetRef: ref }));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.#sendError(res, 400, "VALIDATION_FAILED", message);
        }
        return;
      }
      if (req.method === "GET") {
        const ref = url.searchParams.get("ref");
        if (!ref) { this.#sendError(res, 400, "VALIDATION_FAILED", "Cover reference is required"); return; }
        const asset = await this.#runtime.projectAssets.readCover(projectId, ref);
        if (!asset) { this.#sendError(res, 404, "RESOURCE_NOT_FOUND", "Cover asset was not found"); return; }
        res.writeHead(200, { "Content-Type": asset.mimeType, "Cache-Control": "private, max-age=300" });
        res.end(asset.bytes);
        return;
      }
    }

    // 3. SSE events stream
    if (req.method === "GET" && pathname === "/api/events") {
      const opId = url.searchParams.get("operationId") ?? undefined;
      const afterSeqStr = url.searchParams.get("afterSequence") ?? req.headers["last-event-id"];
      const afterSeq = afterSeqStr ? parseInt(String(afterSeqStr), 10) : undefined;

      this.#runtime.sseStreamManager.addClient(res, opId, Number.isNaN(afterSeq) ? undefined : afterSeq);
      return;
    }

    // 3b. Pi session SSE events stream
    const piStreamMatch = /^\/(?:api\/)?pi\/sessions\/([^/]+)\/events$/.exec(pathname);
    if (req.method === "GET" && piStreamMatch) {
      const sessionId = decodeURIComponent(piStreamMatch[1]!);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
      });
      res.write(": connected\n\n");
      const unsubscribe = this.#runtime.piSessionService.subscribe(sessionId, (event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      });
      req.on("close", () => {
        unsubscribe();
      });
      return;
    }

    // 4. Command execution
    if (req.method === "POST" && pathname === "/api/commands") {
      try {
        const body = await this.#readJsonBody<CommandEnvelope>(req);
        if (!body || !body.commandId || !body.payload) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "INVALID_COMMAND", message: "Malformed command envelope" } }));
          return;
        }

        const response = await this.#runtime.dispatcher.executeCommand(body, actor);
        res.writeHead(response.success ? 200 : 400, { "Content-Type": "application/json" });
        res.end(JSON.stringify(response));
        return;
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "INVALID_BODY", message: "Invalid JSON body" } }));
        return;
      }
    }

    // 5. Query execution
    if (req.method === "POST" && pathname === "/api/queries") {
      try {
        const body = await this.#readJsonBody<QueryEnvelope>(req);
        if (!body || !body.payload) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "INVALID_QUERY", message: "Malformed query envelope" } }));
          return;
        }

        const response = await this.#runtime.dispatcher.executeQuery(body);
        res.writeHead(response.success ? 200 : 400, { "Content-Type": "application/json" });
        res.end(JSON.stringify(response));
        return;
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "INVALID_BODY", message: "Invalid JSON body" } }));
        return;
      }
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: `Not found: ${pathname}` } }));
  }

  #sendError(res: ServerResponse, status: number, code: string, message: string): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: false, error: { code, message } }));
  }

  async #readJsonBody<T>(req: IncomingMessage): Promise<T | null> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        if (chunks.length === 0) return resolve(null);
        try {
          const text = Buffer.concat(chunks).toString("utf-8");
          resolve(JSON.parse(text) as T);
        } catch (err) {
          reject(err);
        }
      });
      req.on("error", reject);
    });
  }

  async #readBinaryBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []; let total = 0;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) { reject(new Error("Cover image must be at most 5 MB")); req.destroy(); return; }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}
