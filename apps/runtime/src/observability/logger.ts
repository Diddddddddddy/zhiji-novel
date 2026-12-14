import { mkdir, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { DiagnosticsSummary, LogComponent, LogLevel, SystemLogEvent, SystemLogQuery } from "@narrative-os/contracts";

const SECRET_KEY = /api[_-]?key|authorization|token|secret|credential|password|bootstrap/i;
const BODY_KEY = /prompt|content|manuscript|draft|context/i;

function sanitize(value: unknown, key = ""): unknown {
  if (SECRET_KEY.test(key)) return "[REDACTED]";
  if (BODY_KEY.test(key) && typeof value === "string") return { redacted: true, length: value.length };
  if (Array.isArray(value)) return value.map((item) => sanitize(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, child]) => [childKey, sanitize(child, childKey)]));
  return value;
}

/** Separate, bounded observability database; never a Narrative Authority store. */
export class RuntimeLogger {
  readonly #db: DatabaseSync;
  readonly #path: string;
  readonly #textLogPath: string;
  private constructor(path: string, db: DatabaseSync, textLogPath: string) { this.#path = path; this.#db = db; this.#textLogPath = textLogPath; }
  static async open(dataDir: string): Promise<RuntimeLogger> {
    const logsDir = join(dataDir, "logs"); await mkdir(logsDir, { recursive: true });
    const path = join(dataDir, "observability.db"); const db = new DatabaseSync(path);
    db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS system_logs (id TEXT PRIMARY KEY,timestamp INTEGER NOT NULL,level TEXT NOT NULL,component TEXT NOT NULL,event_code TEXT NOT NULL,message TEXT NOT NULL,project_id TEXT,branch_id TEXT,chapter_id TEXT,operation_id TEXT,request_id TEXT,correlation_id TEXT,duration_ms INTEGER,payload_json TEXT); CREATE INDEX IF NOT EXISTS system_logs_timestamp ON system_logs(timestamp DESC); CREATE INDEX IF NOT EXISTS system_logs_level_timestamp ON system_logs(level,timestamp DESC); CREATE INDEX IF NOT EXISTS system_logs_component_timestamp ON system_logs(component,timestamp DESC); CREATE INDEX IF NOT EXISTS system_logs_operation ON system_logs(operation_id); CREATE INDEX IF NOT EXISTS system_logs_correlation ON system_logs(correlation_id);`);
    return new RuntimeLogger(path, db, join(logsDir, "runtime.log"));
  }
  log(level: LogLevel, component: LogComponent, eventCode: string, message: string, context: Omit<SystemLogEvent, "id" | "timestamp" | "level" | "component" | "eventCode" | "message"> = {}): SystemLogEvent {
    const event: SystemLogEvent = { id: randomUUID(), timestamp: Date.now(), level, component, eventCode, message, ...context, ...(context.safePayload ? { safePayload: sanitize(context.safePayload) as Record<string, unknown> } : {}) };
    this.#db.prepare("INSERT INTO system_logs(id,timestamp,level,component,event_code,message,project_id,branch_id,chapter_id,operation_id,request_id,correlation_id,duration_ms,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(event.id,event.timestamp,event.level,event.component,event.eventCode,event.message,event.projectId??null,event.branchId??null,event.chapterId??null,event.operationId??null,event.requestId??null,event.correlationId??null,event.durationMs??null,event.safePayload?JSON.stringify(event.safePayload):null);
    if (level === "ERROR" || level === "FATAL") void appendFile(this.#textLogPath, `${new Date(event.timestamp).toISOString()} ${level} ${component} ${eventCode} ${message}\n`).catch(() => undefined);
    return event;
  }
  info(component: LogComponent, eventCode: string, message: string, context?: Parameters<RuntimeLogger["log"]>[4]) { return this.log("INFO", component, eventCode, message, context); }
  error(component: LogComponent, eventCode: string, message: string, context?: Parameters<RuntimeLogger["log"]>[4]) { return this.log("ERROR", component, eventCode, message, context); }
  query(filter: SystemLogQuery = {}): readonly SystemLogEvent[] { const where:string[]=[];const params:unknown[]=[]; if(filter.beforeTimestamp){where.push("timestamp < ?");params.push(filter.beforeTimestamp)} if(filter.level){where.push("level = ?");params.push(filter.level)} if(filter.component){where.push("component = ?");params.push(filter.component)} if(filter.projectId){where.push("project_id = ?");params.push(filter.projectId)} if(filter.operationId){where.push("operation_id = ?");params.push(filter.operationId)} if(filter.correlationId){where.push("correlation_id = ?");params.push(filter.correlationId)} if(filter.search){where.push("(message LIKE ? OR event_code LIKE ?)");params.push(`%${filter.search}%`,`%${filter.search}%`)} const sql=`SELECT * FROM system_logs${where.length?` WHERE ${where.join(" AND ")}`:""} ORDER BY timestamp DESC LIMIT ?`;params.push(Math.min(Math.max(filter.limit??200,1),1000));return ((this.#db.prepare(sql).all as any)(...params)as any[]).map(row=>({id:row.id,timestamp:Number(row.timestamp),level:row.level,component:row.component,eventCode:row.event_code,message:row.message,...(row.project_id?{projectId:row.project_id}:{}),...(row.branch_id?{branchId:row.branch_id}:{}),...(row.chapter_id?{chapterId:row.chapter_id}:{}),...(row.operation_id?{operationId:row.operation_id}:{}),...(row.request_id?{requestId:row.request_id}:{}),...(row.correlation_id?{correlationId:row.correlation_id}:{}),...(row.duration_ms!==null?{durationMs:Number(row.duration_ms)}:{}),...(row.payload_json?{safePayload:JSON.parse(row.payload_json)}:{})})); }
  summary(): DiagnosticsSummary { const total=this.#db.prepare("SELECT COUNT(*) AS count, MAX(timestamp) AS newest FROM system_logs").get() as any;const errors=this.#db.prepare("SELECT COUNT(*) AS count FROM system_logs WHERE level IN ('ERROR','FATAL') AND timestamp >= ?").get(Date.now()-86_400_000)as any;return{databasePath:this.#path,logCount:Number(total.count),newestTimestamp:total.newest===null?null:Number(total.newest),errorCount24h:Number(errors.count)}; }
  close():void{this.#db.close();}
}
