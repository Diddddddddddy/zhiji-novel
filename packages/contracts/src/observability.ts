export type LogLevel = "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL";
export type LogComponent = "STUDIO" | "RUNTIME" | "AGENT" | "MODEL" | "TOOL" | "KERNEL" | "COMPILER" | "STORAGE" | "CONTEXT" | "GRAPH" | "REVIEW" | "SYNC" | "AUTH" | "TAURI";

/** Safe, structured diagnostics event. Secrets, prompts and manuscript bodies are excluded by policy. */
export interface SystemLogEvent {
  readonly id: string;
  readonly timestamp: number;
  readonly level: LogLevel;
  readonly component: LogComponent;
  readonly eventCode: string;
  readonly message: string;
  readonly projectId?: string | undefined;
  readonly branchId?: string | undefined;
  readonly chapterId?: string | undefined;
  readonly operationId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly correlationId?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly safePayload?: Readonly<Record<string, unknown>> | undefined;
}

export interface SystemLogQuery {
  readonly limit?: number | undefined;
  readonly beforeTimestamp?: number | undefined;
  readonly level?: LogLevel | undefined;
  readonly component?: LogComponent | undefined;
  readonly projectId?: string | undefined;
  readonly operationId?: string | undefined;
  readonly correlationId?: string | undefined;
  readonly search?: string | undefined;
}

export interface DiagnosticsSummary {
  readonly databasePath: string;
  readonly logCount: number;
  readonly newestTimestamp: number | null;
  readonly errorCount24h: number;
}
