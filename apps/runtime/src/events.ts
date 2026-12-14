import type { ServerResponse } from "node:http";
import type { OperationEvent, RuntimeStreamEvent } from "@narrative-os/contracts";
import type { OperationEventBus } from "@narrative-os/agent-adapter";

export class SseStreamManager {
  readonly #eventBus: OperationEventBus;
  readonly #clients = new Map<ServerResponse, string | undefined>();
  #unsubscribeBus: (() => void) | null = null;
  #heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(eventBus: OperationEventBus) {
    this.#eventBus = eventBus;
    this.#initBusSubscription();
  }

  #initBusSubscription(): void {
    this.#unsubscribeBus = this.#eventBus.subscribeAll((ev: OperationEvent) => {
      this.broadcast({
        type: "operation_event",
        event: ev
      });
    });

    this.#heartbeatTimer = setInterval(() => {
      this.broadcast({
        type: "heartbeat",
        timestamp: Date.now()
      });
    }, 15000);
    this.#heartbeatTimer.unref();
  }

  addClient(res: ServerResponse, operationId?: string, afterSequence?: number): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });

    this.#clients.set(res, operationId);

    // Initial connection comment
    res.write(`: connected\n\n`);

    // Replay past events if requested
    if (operationId && afterSequence !== undefined) {
      const past = this.#eventBus.replay(operationId, afterSequence);
      for (const ev of past) {
        this.sendEvent(res, { type: "operation_event", event: ev }, String(ev.sequence));
      }
    }

    res.on("close", () => {
      this.#clients.delete(res);
    });
  }

  broadcast(event: RuntimeStreamEvent): void {
    const id = event.type === "operation_event" ? String(event.event.sequence) : undefined;
    for (const [client, operationId] of this.#clients) {
      if (event.type === "operation_event" && operationId && event.event.operationId !== operationId) continue;
      this.sendEvent(client, event, id);
    }
  }

  sendEvent(res: ServerResponse, event: RuntimeStreamEvent, id?: string): void {
    try {
      if (id) {
        res.write(`id: ${id}\n`);
      }
      res.write(`event: ${event.type}\n`);
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      this.#clients.delete(res);
    }
  }

  close(): void {
    if (this.#unsubscribeBus) {
      this.#unsubscribeBus();
      this.#unsubscribeBus = null;
    }
    if (this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
    for (const client of this.#clients.keys()) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.#clients.clear();
  }
}
