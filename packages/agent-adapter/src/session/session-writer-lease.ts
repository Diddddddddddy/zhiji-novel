export interface WriterLeaseAcquisition {
  readonly success: boolean;
  readonly sessionId: string;
  readonly clientId: string;
  readonly holderClientId?: string | undefined;
}

/**
 * Ensures single active writer client per Pi session.
 * Prevents concurrent last-writer-wins mutations.
 * Secondary views on the same session become read-only mirrors or must explicitly fork.
 */
export class SessionWriterLeaseManager {
  readonly #leases = new Map<string, string>(); // sessionId -> clientId

  acquire(sessionId: string, clientId: string): WriterLeaseAcquisition {
    const current = this.#leases.get(sessionId);
    if (!current || current === clientId) {
      this.#leases.set(sessionId, clientId);
      return { success: true, sessionId, clientId };
    }
    return { success: false, sessionId, clientId, holderClientId: current };
  }

  release(sessionId: string, clientId: string): boolean {
    const current = this.#leases.get(sessionId);
    if (current === clientId) {
      this.#leases.delete(sessionId);
      return true;
    }
    return false;
  }

  hasLease(sessionId: string, clientId: string): boolean {
    return this.#leases.get(sessionId) === clientId;
  }

  getHolder(sessionId: string): string | undefined {
    return this.#leases.get(sessionId);
  }

  clear(): void {
    this.#leases.clear();
  }
}
