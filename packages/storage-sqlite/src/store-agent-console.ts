import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AgentConsoleSession, AgentConsoleTurn, LogicalRole } from "@narrative-os/contracts";

export class SqliteAgentConsoleStore {
  #db: DatabaseSync;
  constructor(db: DatabaseSync) { this.#db = db; }
  createSession(input: { projectId?: string | null | undefined; branchId?: string | null | undefined; title?: string | undefined; activeRole?: LogicalRole | undefined; modelProfileId?: string | null | undefined }): AgentConsoleSession {
    const now = Date.now();
    const session: AgentConsoleSession = { sessionId: randomUUID(), projectId: input.projectId ?? null, branchId: input.branchId ?? null, title: input.title?.trim() || "New Agent Session", activeRole: input.activeRole ?? "CRITIC", modelProfileId: input.modelProfileId ?? null, createdAt: now, updatedAt: now };
    this.#db.prepare("INSERT INTO agent_console_sessions(session_id,project_id,branch_id,title,active_role,model_profile_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").run(session.sessionId, session.projectId, session.branchId, session.title, session.activeRole, session.modelProfileId, now, now);
    return session;
  }
  getSession(sessionId: string): AgentConsoleSession | null {
    const row = this.#db.prepare("SELECT * FROM agent_console_sessions WHERE session_id = ?").get(sessionId) as any;
    return row ? this.#mapSession(row) : null;
  }
  listSessions(scope?: { projectId?: string | undefined; branchId?: string | undefined }): readonly AgentConsoleSession[] {
    const where: string[] = []; const params: unknown[] = [];
    if (scope?.projectId) { where.push("project_id = ?"); params.push(scope.projectId); }
    if (scope?.branchId) { where.push("branch_id = ?"); params.push(scope.branchId); }
    const sql = `SELECT * FROM agent_console_sessions${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC`;
    return ((this.#db.prepare(sql).all as any)(...params) as any[]).map((row) => this.#mapSession(row));
  }
  recordTurn(input: { sessionId: string; operationId: string; userText: string }): AgentConsoleTurn {
    if (!this.getSession(input.sessionId)) throw new Error(`Agent console session ${input.sessionId} not found`);
    const turn: AgentConsoleTurn = { turnId: randomUUID(), sessionId: input.sessionId, operationId: input.operationId, userText: input.userText, createdAt: Date.now() };
    this.#db.prepare("INSERT INTO agent_console_turns(turn_id,session_id,operation_id,user_text,created_at) VALUES(?,?,?,?,?)").run(turn.turnId, turn.sessionId, turn.operationId, turn.userText, turn.createdAt);
    this.#db.prepare("UPDATE agent_console_sessions SET updated_at = ? WHERE session_id = ?").run(turn.createdAt, turn.sessionId);
    return turn;
  }
  listTurns(sessionId: string): readonly AgentConsoleTurn[] {
    return (this.#db.prepare("SELECT * FROM agent_console_turns WHERE session_id = ? ORDER BY created_at").all(sessionId) as any[]).map((row) => ({ turnId: row.turn_id, sessionId: row.session_id, operationId: row.operation_id, userText: row.user_text, createdAt: Number(row.created_at) }));
  }
  #mapSession(row: any): AgentConsoleSession { return { sessionId: row.session_id, projectId: row.project_id ?? null, branchId: row.branch_id ?? null, title: row.title, activeRole: row.active_role as LogicalRole, modelProfileId: row.model_profile_id ?? null, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) }; }
}
