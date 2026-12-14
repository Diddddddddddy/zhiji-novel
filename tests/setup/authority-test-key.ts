import { createPublicKey, generateKeyPairSync } from "node:crypto";

// This key pair exists only in the Vitest worker process. It is deliberately
// not read from the repository, a machine-specific path, or deployment
// configuration. Tests that clear NARRATIVE_AUTHORITY_PRIVATE_KEY still verify
// the production failure mode for a missing signer.
const pair = generateKeyPairSync("ed25519");
process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = pair.privateKey.export({
  type: "pkcs8",
  format: "pem"
}).toString();
process.env.NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY = createPublicKey(pair.privateKey)
  .export({ type: "spki", format: "der" })
  .toString("base64");
