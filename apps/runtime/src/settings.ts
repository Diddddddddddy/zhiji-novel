import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  LogicalRole,
  ModelProfileView,
  RoleModelOverrides,
  SaveModelProfileInput,
  ModelGenerationSettings
} from "@narrative-os/contracts";
import type { CredentialStore } from "./credentials.js";

const SETTINGS_FILE = "settings.json";

export interface StoredModelProfile {
  readonly id: string;
  readonly name: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly baseUrl?: string | undefined;
  readonly generation?: ModelGenerationSettings | undefined;
  readonly isDefault: boolean;
  readonly isEnabled: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface RuntimeSettingsData {
  readonly version: number;
  readonly activeProfileId: string | null;
  readonly profiles: Record<string, StoredModelProfile>;
  readonly roleModelOverrides?: Partial<Record<LogicalRole, string>> | undefined;
}

export class SettingsManager {
  readonly #dataDir: string;
  readonly #settingsPath: string;
  readonly #credentialStore: CredentialStore;
  #cachedSettingsMtimeMs: number | null = null;
  #cachedSettings: RuntimeSettingsData | null = null;

  constructor(dataDir: string, credentialStore: CredentialStore) {
    this.#dataDir = dataDir;
    this.#settingsPath = join(dataDir, SETTINGS_FILE);
    this.#credentialStore = credentialStore;
  }

  async #readSettings(): Promise<RuntimeSettingsData> {
    if (!existsSync(this.#settingsPath)) {
      this.#cachedSettingsMtimeMs = null;
      this.#cachedSettings = null;
      return { version: 1, activeProfileId: null, profiles: {} };
    }
    try {
      const fileStat = await stat(this.#settingsPath);
      if (this.#cachedSettings && this.#cachedSettingsMtimeMs === fileStat.mtimeMs) {
        return this.#cachedSettings;
      }
      const content = await readFile(this.#settingsPath, "utf-8");
      const parsed = JSON.parse(content) as RuntimeSettingsData;
      this.#cachedSettingsMtimeMs = fileStat.mtimeMs;
      this.#cachedSettings = parsed;
      return parsed;
    } catch {
      return { version: 1, activeProfileId: null, profiles: {} };
    }
  }

  async #writeSettings(data: RuntimeSettingsData): Promise<void> {
    await mkdir(this.#dataDir, { recursive: true });
    await writeFile(this.#settingsPath, JSON.stringify(data, null, 2), "utf-8");
    this.#cachedSettings = data;
    try {
      const fileStat = await stat(this.#settingsPath);
      this.#cachedSettingsMtimeMs = fileStat.mtimeMs;
    } catch {
      this.#cachedSettingsMtimeMs = null;
    }
  }

  async listProfiles(): Promise<ModelProfileView[]> {
    const settings = await this.#readSettings();
    const views: ModelProfileView[] = [];

    for (const profile of Object.values(settings.profiles)) {
      const hasCred = await this.#credentialStore.hasCredential(profile.id);
      views.push({
        id: profile.id,
        name: profile.name,
        providerId: profile.providerId,
        modelId: profile.modelId,
        baseUrl: profile.baseUrl,
        generation: profile.generation,
        isDefault: settings.activeProfileId ? profile.id === settings.activeProfileId : profile.isDefault,
        isEnabled: profile.isEnabled,
        hasCredential: hasCred,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt
      });
    }

    return views;
  }

  async getProfile(profileId: string): Promise<ModelProfileView | null> {
    const settings = await this.#readSettings();
    const profile = settings.profiles[profileId];
    if (!profile) return null;

    const hasCred = await this.#credentialStore.hasCredential(profileId);
    return {
      id: profile.id,
      name: profile.name,
      providerId: profile.providerId,
      modelId: profile.modelId,
      baseUrl: profile.baseUrl,
      generation: profile.generation,
      isDefault: profile.id === settings.activeProfileId || profile.isDefault,
      isEnabled: profile.isEnabled,
      hasCredential: hasCred,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt
    };
  }

  async getActiveProfile(): Promise<ModelProfileView | null> {
    const settings = await this.#readSettings();
    if (settings.activeProfileId) {
      // An explicitly selected profile is authoritative for health reporting.
      // If it was disabled or deleted, report that state instead of silently
      // falling back to another profile that the user did not select.
      return await this.getProfile(settings.activeProfileId);
    }
    const profiles = await this.listProfiles();
    return profiles.find((p) => p.isDefault && p.isEnabled)
      ?? profiles.find((p) => p.isEnabled)
      ?? null;
  }

  async saveProfile(input: SaveModelProfileInput): Promise<ModelProfileView> {
    const settings = await this.#readSettings();
    const now = Date.now();
    const profileId = input.id ?? `prof-${now}`;

    if (input.apiKey) {
      await this.#credentialStore.setCredential(profileId, input.apiKey);
    }

    const existing = settings.profiles[profileId];
    const isDefault = Boolean(input.isDefault || Object.keys(settings.profiles).length === 0);

    const stored: StoredModelProfile = {
      id: profileId,
      name: input.name,
      providerId: input.providerId,
      modelId: input.modelId,
      baseUrl: input.baseUrl,
      generation: input.generation,
      isDefault,
      isEnabled: input.isEnabled ?? existing?.isEnabled ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };

    let activeProfileId = settings.activeProfileId;
    if (isDefault || !activeProfileId) {
      activeProfileId = profileId;
    }

    // If marked default, unset default on others
    const updatedProfiles: Record<string, StoredModelProfile> = {};
    for (const [id, p] of Object.entries(settings.profiles)) {
      updatedProfiles[id] = isDefault && id !== profileId ? { ...p, isDefault: false } : p;
    }
    updatedProfiles[profileId] = stored;

    await this.#writeSettings({
      version: 1,
      activeProfileId,
      profiles: updatedProfiles,
      ...(settings.roleModelOverrides ? { roleModelOverrides: settings.roleModelOverrides } : {})
    });

    const hasCred = await this.#credentialStore.hasCredential(profileId);
    return {
      id: stored.id,
      name: stored.name,
      providerId: stored.providerId,
      modelId: stored.modelId,
      baseUrl: stored.baseUrl,
      generation: stored.generation,
      isDefault: stored.id === activeProfileId,
      isEnabled: stored.isEnabled,
      hasCredential: hasCred,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt
    };
  }

  async setActiveProfile(profileId: string): Promise<void> {
    const settings = await this.#readSettings();
    const profile = settings.profiles[profileId];
    if (!profile) {
      throw new Error(`Profile ${profileId} does not exist`);
    }
    if (!profile.isEnabled) {
      throw new Error(`Profile ${profile.name} is disabled; enable it before making it active`);
    }

    await this.#writeSettings({
      ...settings,
      activeProfileId: profileId
    });
  }

  async getRoleModelOverrides(): Promise<RoleModelOverrides> {
    const settings = await this.#readSettings();
    return { ...(settings.roleModelOverrides ?? {}) };
  }

  async setRoleModelOverride(role: LogicalRole, profileId: string | null): Promise<RoleModelOverrides> {
    const settings = await this.#readSettings();
    const nextOverrides: Partial<Record<LogicalRole, string>> = { ...(settings.roleModelOverrides ?? {}) };
    if (profileId === null || profileId.trim() === "") {
      delete nextOverrides[role];
    } else {
      const profile = settings.profiles[profileId];
      if (!profile) {
        throw new Error(`Profile ${profileId} does not exist`);
      }
      if (!profile.isEnabled) {
        throw new Error(`Profile ${profile.name} is disabled; enable it before assigning to role ${role}`);
      }
      nextOverrides[role] = profileId;
    }

    await this.#writeSettings({
      ...settings,
      roleModelOverrides: nextOverrides
    });
    return nextOverrides;
  }

  async getEffectiveProfileIdForRole(role: LogicalRole): Promise<string | undefined> {
    const settings = await this.#readSettings();
    const overrideId = settings.roleModelOverrides?.[role];
    if (overrideId && settings.profiles[overrideId]?.isEnabled) {
      return overrideId;
    }
    return undefined;
  }

  async deleteProfile(profileId: string): Promise<void> {
    const settings = await this.#readSettings();
    if (!settings.profiles[profileId]) return;

    await this.#credentialStore.deleteCredential(profileId);
    const { [profileId]: _, ...remaining } = settings.profiles;

    let newActiveId = settings.activeProfileId;
    if (newActiveId === profileId) {
      const first = Object.keys(remaining)[0];
      newActiveId = first ?? null;
    }

    await this.#writeSettings({
      version: 1,
      activeProfileId: newActiveId,
      profiles: remaining,
      ...(settings.roleModelOverrides ? { roleModelOverrides: settings.roleModelOverrides } : {})
    });
  }
}

