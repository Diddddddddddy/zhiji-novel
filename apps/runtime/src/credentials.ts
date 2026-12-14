import { readFile, writeFile, mkdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv } from "node:crypto";

const VAULT_FILE = "credentials.vault";
const LEGACY_KEY_FILE = ".vault.key";

interface DpapiVaultEntry {
  readonly protectedData: string;
}

interface LegacyVaultEntry {
  readonly iv: string;
  readonly tag: string;
  readonly cipherText: string;
}

interface VaultData {
  readonly version: 2;
  readonly entries: Record<string, DpapiVaultEntry>;
}

interface LegacyVaultData {
  readonly version: 1;
  readonly entries: Record<string, LegacyVaultEntry>;
}

const DPAPI_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Security",
  "$inputData = [Console]::In.ReadToEnd().Trim()",
  "$bytes = [Convert]::FromBase64String($inputData)",
  "if ($operation -eq 'protect') {",
  "  $protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "  [Console]::Out.Write([Convert]::ToBase64String($protected))",
  "} elseif ($operation -eq 'unprotect') {",
  "  $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "  [Console]::Out.Write([Convert]::ToBase64String($plain))",
  "} else { throw 'Unknown DPAPI operation' }"
].join("; ");

function isLegacyVault(data: unknown): data is LegacyVaultData {
  return Boolean(data && typeof data === "object" && (data as { version?: unknown }).version === 1);
}

/**
 * Runtime-owned Windows credential store.
 *
 * Credentials are protected by DPAPI CurrentUser in a separate vault, never in
 * narrative.db, settings.json, renderer storage, logs, or process arguments.
 */
export class CredentialStore {
  readonly #dataDir: string;
  readonly #vaultPath: string;
  readonly #legacyKeyPath: string;
  #cachedVaultMtimeMs: number | null = null;
  #cachedVault: VaultData | null = null;
  #decryptedCache = new Map<string, string>();
  #inflightDecrypt = new Map<string, Promise<string | null>>();

  constructor(dataDir: string) {
    this.#dataDir = dataDir;
    this.#vaultPath = join(dataDir, VAULT_FILE);
    this.#legacyKeyPath = join(dataDir, LEGACY_KEY_FILE);
  }

  #invalidateCache(): void {
    this.#cachedVaultMtimeMs = null;
    this.#cachedVault = null;
    this.#decryptedCache.clear();
    this.#inflightDecrypt.clear();
  }

  async #runDpapi(operation: "protect" | "unprotect", value: Buffer): Promise<Buffer> {
    if (process.platform !== "win32") {
      throw new Error("DPAPI_CURRENT_USER_UNAVAILABLE: Windows DPAPI is required for production credentials");
    }
    const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn(executable, [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
        `$operation = '${operation}'; ${DPAPI_SCRIPT}`
      ], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.on("data", (chunk: string) => { stderr += chunk; });
      child.once("error", reject);
      child.once("close", (code) => {
        if (code !== 0) {
          reject(new Error(`DPAPI helper failed (${code ?? "unknown"}): ${stderr.trim().slice(0, 200)}`));
          return;
        }
        try {
          resolve(Buffer.from(stdout.trim(), "base64"));
        } catch (error) {
          reject(error);
        }
      });
      // The secret travels only on the helper stdin pipe, never in its command line.
      child.stdin.end(value.toString("base64"), "utf8");
    });
  }

  async #readVault(): Promise<VaultData> {
    if (!existsSync(this.#vaultPath)) {
      this.#invalidateCache();
      return { version: 2, entries: {} };
    }
    try {
      const fileStat = await stat(this.#vaultPath);
      if (this.#cachedVault && this.#cachedVaultMtimeMs === fileStat.mtimeMs) {
        return this.#cachedVault;
      }
      const raw = JSON.parse(await readFile(this.#vaultPath, "utf8")) as unknown;
      if (isLegacyVault(raw)) {
        const migrated = await this.#migrateLegacyVault(raw);
        return migrated;
      }
      if (raw && typeof raw === "object" && (raw as { version?: unknown }).version === 2) {
        const entries = (raw as { entries?: unknown }).entries;
        const parsed: VaultData = {
          version: 2,
          entries: entries && typeof entries === "object" ? (entries as Record<string, DpapiVaultEntry>) : {}
        };
        if (this.#cachedVaultMtimeMs !== fileStat.mtimeMs) {
          this.#decryptedCache.clear();
        }
        this.#cachedVaultMtimeMs = fileStat.mtimeMs;
        this.#cachedVault = parsed;
        return parsed;
      }
    } catch {
      // A corrupt vault is treated as no configured credential. It must never
      // degrade into an unauthenticated remote provider request.
    }
    this.#invalidateCache();
    return { version: 2, entries: {} };
  }

  async #migrateLegacyVault(legacy: LegacyVaultData): Promise<VaultData> {
    // Previous W4 development builds used AES with a sibling key file. Convert
    // once in-process and erase that key only after the DPAPI rewrite succeeds.
    if (!existsSync(this.#legacyKeyPath)) return { version: 2, entries: {} };
    const masterKey = await readFile(this.#legacyKeyPath);
    const entries: Record<string, DpapiVaultEntry> = {};
    for (const [profileId, encrypted] of Object.entries(legacy.entries)) {
      try {
        const decipher = createDecipheriv("aes-256-gcm", masterKey, Buffer.from(encrypted.iv, "hex"));
        decipher.setAuthTag(Buffer.from(encrypted.tag, "hex"));
        const plain = Buffer.concat([decipher.update(Buffer.from(encrypted.cipherText, "hex")), decipher.final()]);
        entries[profileId] = { protectedData: (await this.#runDpapi("protect", plain)).toString("base64") };
      } catch {
        // Preserve unaffected profiles; a damaged legacy entry needs re-entry.
      }
    }
    const migrated: VaultData = { version: 2, entries };
    await this.#writeVault(migrated);
    await rm(this.#legacyKeyPath, { force: true });
    return migrated;
  }

  async #writeVault(vault: VaultData): Promise<void> {
    await mkdir(this.#dataDir, { recursive: true });
    await writeFile(this.#vaultPath, JSON.stringify(vault, null, 2), { mode: 0o600, encoding: "utf8" });
    this.#invalidateCache();
    try {
      const fileStat = await stat(this.#vaultPath);
      this.#cachedVaultMtimeMs = fileStat.mtimeMs;
      this.#cachedVault = vault;
    } catch {
      // Keep invalidated so next read refreshes cleanly.
    }
  }

  async setCredential(profileId: string, secret: string): Promise<void> {
    const vault = await this.#readVault();
    const protectedData = await this.#runDpapi("protect", Buffer.from(secret, "utf8"));
    await this.#writeVault({
      version: 2,
      entries: { ...vault.entries, [profileId]: { protectedData: protectedData.toString("base64") } }
    });
    this.#decryptedCache.set(profileId, secret);
  }

  async getCredential(profileId: string): Promise<string | null> {
    const vault = await this.#readVault();
    const entry = vault.entries[profileId];
    if (!entry?.protectedData) return null;
    const cached = this.#decryptedCache.get(profileId);
    if (cached !== undefined) return cached;
    const inflight = this.#inflightDecrypt.get(profileId);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const plain = (await this.#runDpapi("unprotect", Buffer.from(entry.protectedData, "base64"))).toString("utf8");
        this.#decryptedCache.set(profileId, plain);
        return plain;
      } catch {
        return null;
      } finally {
        this.#inflightDecrypt.delete(profileId);
      }
    })();
    this.#inflightDecrypt.set(profileId, promise);
    return promise;
  }

  async hasCredential(profileId: string): Promise<boolean> {
    const vault = await this.#readVault();
    return Boolean(vault.entries[profileId]?.protectedData);
  }

  async deleteCredential(profileId: string): Promise<void> {
    const vault = await this.#readVault();
    if (!vault.entries[profileId]) return;
    const { [profileId]: _, ...entries } = vault.entries;
    await this.#writeVault({ version: 2, entries });
  }
}
