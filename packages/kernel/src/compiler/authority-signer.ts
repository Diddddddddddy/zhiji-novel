import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  AUTHORITY_KEY_ID,
  getTrustedAuthorityPublicKey
} from "@narrative-os/contracts/attestation";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export function validateAuthorityPrivateKey(privateKey: KeyObject): KeyObject {
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new NarrativeAuthorityError(
      "INVALID_AUTHORITY_KEY",
      `INVALID_AUTHORITY_KEY: Authority private key must be an Ed25519 key, got ${privateKey.asymmetricKeyType ?? "unknown"}`
    );
  }

  const publicKeyDer = createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .toString("base64");

  if (publicKeyDer !== getTrustedAuthorityPublicKey()) {
    throw new NarrativeAuthorityError(
      "AUTHORITY_KEY_MISMATCH",
      "AUTHORITY_KEY_MISMATCH: Configured authority private key does not match trusted public key root"
    );
  }

  return privateKey;
}

function resolveDeploymentPrivateKey(): KeyObject {
  const envKey = process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
  const envPath = process.env.NARRATIVE_AUTHORITY_KEY_PATH;

  if (!envKey && !envPath) {
    throw new NarrativeAuthorityError(
      "COMPILER_AUTHORITY_KEY_MISSING",
      "COMPILER_AUTHORITY_KEY_MISSING: Authority signing private key is missing from deployment configuration. " +
      "Formal compilation requires a configured authority private key via NARRATIVE_AUTHORITY_PRIVATE_KEY " +
      "or NARRATIVE_AUTHORITY_KEY_PATH."
    );
  }

  // 1. Environment variable: raw PEM or Base64 DER
  if (envKey) {
    try {
      const privateKey = createPrivateKey(envKey);
      return validateAuthorityPrivateKey(privateKey);
    } catch (err: unknown) {
      if (err instanceof NarrativeAuthorityError) throw err;
      throw new NarrativeAuthorityError(
        "INVALID_AUTHORITY_KEY",
        `Failed to parse NARRATIVE_AUTHORITY_PRIVATE_KEY: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 2. Explicit key file path from environment
  if (envPath) {
    if (!isAbsolute(envPath)) {
      throw new NarrativeAuthorityError(
        "INVALID_AUTHORITY_KEY_PATH",
        `NARRATIVE_AUTHORITY_KEY_PATH must be an absolute path: got '${envPath}'`
      );
    }
    if (!existsSync(envPath)) {
      throw new NarrativeAuthorityError(
        "AUTHORITY_KEY_NOT_FOUND",
        `Authority key file not found at: ${envPath}`
      );
    }
    try {
      const content = readFileSync(envPath, "utf8");
      const privateKey = createPrivateKey(content);
      return validateAuthorityPrivateKey(privateKey);
    } catch (err: unknown) {
      if (err instanceof NarrativeAuthorityError) throw err;
      throw new NarrativeAuthorityError(
        "INVALID_AUTHORITY_KEY",
        `INVALID_AUTHORITY_KEY: Failed to parse authority private key from '${envPath}': ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  throw new NarrativeAuthorityError(
    "COMPILER_AUTHORITY_KEY_MISSING",
    "COMPILER_AUTHORITY_KEY_MISSING: Authority signing private key is missing."
  );
}

export class CompilerAuthoritySigner {
  #privateKey: KeyObject | null = null;

  constructor(customPrivateKey?: KeyObject) {
    if (customPrivateKey) {
      this.#privateKey = validateAuthorityPrivateKey(customPrivateKey);
    }
  }

  sign(materialDigest: string): { signature: string; signerKeyId: string } {
    if (!this.#privateKey) {
      this.#privateKey = resolveDeploymentPrivateKey();
    }
    const signature = sign(
      null,
      Buffer.from(materialDigest, "utf8"),
      this.#privateKey
    ).toString("base64");
    return { signature, signerKeyId: AUTHORITY_KEY_ID };
  }
}
