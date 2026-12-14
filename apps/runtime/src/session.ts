import { randomBytes } from "node:crypto";
import type { Actor, SessionInfo } from "@narrative-os/contracts";

export interface SessionConfig {
  readonly actor?: Actor | undefined;
  readonly allowedOrigins?: readonly string[] | undefined;
  readonly bootstrapCapability?: string | undefined;
  readonly bootstrapTtlMs?: number | undefined;
  readonly sessionTtlMs?: number | undefined;
  readonly reusableBootstrap?: boolean | undefined;
}

export class SessionManager {
  readonly #activeSessions = new Map<string, SessionInfo>();
  readonly #defaultActor: Actor;
  readonly #allowedOrigins: Set<string>;
  readonly #bootstrapCapabilities = new Map<string, number>();
  readonly #sessionTtlMs: number;
  readonly #reusableBootstrap: boolean;

  constructor(config: SessionConfig = {}) {
    this.#defaultActor = config.actor ?? { kind: "user", id: "author-local" };
    this.#reusableBootstrap = config.reusableBootstrap ?? false;
    this.#allowedOrigins = new Set(
      config.allowedOrigins ?? [
        "http://localhost:6789",
        "http://127.0.0.1:6789",
        // Tauri's development shell uses the dedicated Vite dev URL configured
        // in apps/studio/src-tauri/tauri.conf.json. It is still loopback-only;
        // excluding it prevents the one-time desktop bootstrap from creating a
        // session and leaves Studio permanently unauthenticated.
        "http://localhost:4414",
        "http://127.0.0.1:4414",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost"
      ]
    );
    this.#sessionTtlMs = config.sessionTtlMs ?? 8 * 60 * 60 * 1000;
    if (config.bootstrapCapability) {
      const defaultBootstrapTtlMs = this.#reusableBootstrap ? this.#sessionTtlMs : 5 * 60 * 1000;
      this.#bootstrapCapabilities.set(
        config.bootstrapCapability,
        Date.now() + (config.bootstrapTtlMs ?? defaultBootstrapTtlMs)
      );
    }
  }

  get defaultActor(): Actor {
    return this.#defaultActor;
  }

  createSession(actor?: Actor, allowedOrigins?: readonly string[]): SessionInfo {
    const now = Date.now();
    const sessionId = randomBytes(24).toString("hex");
    const session: SessionInfo = {
      sessionId,
      actor: actor ?? this.#defaultActor,
      allowedOrigins: allowedOrigins ? Array.from(allowedOrigins) : Array.from(this.#allowedOrigins),
      createdAt: now,
      expiresAt: now + this.#sessionTtlMs
    };
    this.#activeSessions.set(sessionId, session);
    return session;
  }

  validateToken(token: string | undefined): SessionInfo | null {
    if (!token) return null;
    const session = this.#activeSessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.#activeSessions.delete(token);
      return null;
    }
    return session;
  }

  exchangeBootstrapCapability(capability: string | undefined): SessionInfo | null {
    if (!capability) return null;
    const expiresAt = this.#bootstrapCapabilities.get(capability);
    if (!this.#reusableBootstrap) {
      this.#bootstrapCapabilities.delete(capability);
    }
    if (!expiresAt || expiresAt <= Date.now()) return null;
    return this.createSession();
  }

  validateOrigin(origin: string | undefined): boolean {
    if (!origin) return true; // Local non-browser clients
    if (this.#allowedOrigins.has(origin)) return true;
    return false;
  }
}
