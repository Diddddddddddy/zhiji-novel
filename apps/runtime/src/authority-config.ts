import {
  AUTHORITY_KEY_ID,
  TRUSTED_AUTHORITY_PUBLIC_KEY,
  verifyAuthoritySignature
} from "@narrative-os/contracts/attestation";

export interface AuthorityStatus {
  readonly ready: boolean;
  readonly keyId: string;
  readonly publicKeyConfigured: boolean;
  readonly signerConfigured: boolean;
  readonly mode: "PRODUCTION_TRUST" | "DEVELOPMENT";
}

export class AuthorityConfig {
  readonly #keyId: string;
  readonly #publicKey: string;

  constructor() {
    this.#keyId = AUTHORITY_KEY_ID;
    this.#publicKey = TRUSTED_AUTHORITY_PUBLIC_KEY;
  }

  getStatus(): AuthorityStatus {
    const isSignerConfigured = Boolean(
      process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY || process.env.NODE_ENV === "test"
    );

    return {
      ready: Boolean(this.#publicKey && this.#keyId),
      keyId: this.#keyId,
      publicKeyConfigured: Boolean(this.#publicKey),
      signerConfigured: isSignerConfigured,
      mode: process.env.NODE_ENV === "test" ? "DEVELOPMENT" : "PRODUCTION_TRUST"
    };
  }

  isReady(): boolean {
    return this.getStatus().ready;
  }
}
