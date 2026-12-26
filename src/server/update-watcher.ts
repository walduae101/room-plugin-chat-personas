import type { RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import type {
  ChatPersonaPreferences,
  PartialChatPersonaPreferences,
} from "../shared/preferences";

export const pluginUpdateEntrySchema = z
  .object({
    id: z.string(),
    fromVersion: z.string(),
    toVersion: z.string(),
    display: z.string(),
  })
  .strict();

export const setupPackUpdateSchema = z
  .object({
    fromVersion: z.string(),
    toVersion: z.string(),
    summary: z.string(),
    repoUrl: z.string(),
  })
  .strict();

export const updateStatusSchema = z
  .object({
    checkedAt: z.number().nullable(),
    plugins: z.array(pluginUpdateEntrySchema),
    setupPack: setupPackUpdateSchema.nullable(),
    applying: z.boolean(),
    waitingApproval: z.boolean(),
    lastError: z.string().nullable(),
    dismissedKey: z.string().nullable(),
    updateKey: z.string(),
    hasUpdates: z.boolean(),
    appliedSetupPackVersion: z.string(),
  })
  .strict();

export type UpdateStatus = z.infer<typeof updateStatusSchema>;

export const applyUpdatesResultSchema = z
  .object({
    ok: z.boolean(),
    pluginResults: z.array(
      z
        .object({
          id: z.string(),
          outcome: z.string(),
          from: z.string(),
          to: z.string().nullable(),
          error: z.string().nullable(),
        })
        .strict(),
    ),
    setupSynced: z.boolean(),
    setupAppliedVersion: z.string().nullable(),
    setupErrors: z.array(z.string()),
    waitingApproval: z.boolean(),
    status: updateStatusSchema,
  })
  .strict();

export type ApplyUpdatesResult = z.infer<typeof applyUpdatesResultSchema>;

/**
 * Compare semantic versions like "v1.0.2" and "1.0.1".
 * Returns 1 when a > b, -1 when a < b, 0 when equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/i, "").split("-")[0] ?? "";
    const parts = clean.split(".").map((p) => {
      const n = Number.parseInt(p, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! > pb[i]!) return 1;
    if (pa[i]! < pb[i]!) return -1;
  }
  return 0;
}

/**
 * Allow only GitHub HTTPS URLs for setup-manifest.json sync.
 */
export function isAllowedSetupSyncUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== "raw.githubusercontent.com" && host !== "github.com") return false;
  if (!parsed.pathname.toLowerCase().endsWith(".json")) return false;
  return true;
}

/**
 * Order outdated plugin IDs so `selfPluginId` is always updated last
 * (updating self reloads this plugin runtime).
 */
export function orderPluginsForUpdate(
  ids: readonly string[],
  selfPluginId: string,
): string[] {
  const unique = [...new Set(ids)];
  const others = unique.filter((id) => id !== selfPluginId);
  const self = unique.includes(selfPluginId) ? [selfPluginId] : [];
  return [...others, ...self];
}

function computeUpdateKey(
  plugins: readonly z.infer<typeof pluginUpdateEntrySchema>[],
  setupPack: z.infer<typeof setupPackUpdateSchema> | null,
): string {
  const p = plugins
    .map((x) => `${x.id}@${x.toVersion}`)
    .sort()
    .join(",");
  const s = setupPack ? `pack@${setupPack.toVersion}` : "";
  return [p, s].filter(Boolean).join("|");
}

type RemoteManifest = {
  meta?: {
    formatVersion?: number;
    packVersion?: string;
    name?: string;
    repoUrl?: string;
    summary?: string;
  };
  plugins?: {
    catalog?: Array<{ id: string; catalogRef?: string; directSource?: string; subdirectory?: string; tagPrefix?: string }>;
    githubCustom?: Array<{ id: string; source: string; repoUrl?: string; version?: string }>;
    builtinEnabled?: string[];
    builtinDisabled?: string[];
  };
  generalSettings?: Record<string, unknown>;
  experiments?: Record<string, boolean>;
  theme?: { themeId?: string; faviconColor?: string };
  uiPreferences?: Record<string, unknown>;
  pluginConfigs?: Record<string, Record<string, unknown>>;
  arabicOptionalPluginKeys?: Array<{ pluginId: string; key: string }>;
};

const UPDATE_CHECK_CRON = "*/30 * * * *";
const INITIAL_DELAY_MS = 15_000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isArabicOptional(
  manifest: RemoteManifest,
  pluginId: string,
  key: string,
): boolean {
  return (manifest.arabicOptionalPluginKeys ?? []).some(
    (entry) => entry.pluginId === pluginId && entry.key === key,
  );
}

function looksLikeApprovalError(errText: string): boolean {
  return /approv|confirm|permission|prompt|desktop/i.test(errText);
}

export function createUpdateWatcher(
  room: RoomPluginApi,
  getPrefs: () => ChatPersonaPreferences,
  savePrefs: (patch: PartialChatPersonaPreferences) => Promise<void>,
) {
  let disposed = false;
  let applying = false;
  let initTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStatus: UpdateStatus = {
    checkedAt: null,
    plugins: [],
    setupPack: null,
    applying: false,
    waitingApproval: false,
    lastError: null,
    dismissedKey: null,
    updateKey: "",
    hasUpdates: false,
    appliedSetupPackVersion: getPrefs().appliedSetupPackVersion,
  };

  const emitStatus = () => {
    room.realtime.publish("updates-ready", lastStatus);
  };

  const fetchManifest = async (url: string): Promise<RemoteManifest | null> => {
    if (!isAllowedSetupSyncUrl(url)) return null;
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = (await res.json()) as unknown;
    if (!isRecord(parsed)) throw new Error("Invalid setup manifest JSON");
    return parsed as RemoteManifest;
  };

  const hasArabicCustomInstructions = async (): Promise<boolean> => {
    try {
      const cfg = await room.sdk.plugins.getSettings({
        pluginId: "custom-instructions",
      });
      const vals = (cfg as { values?: Record<string, unknown> })?.values ?? {};
      return JSON.stringify(vals).match(/[\u0600-\u06FF]/) !== null;
    } catch {
      return false;
    }
  };

  const checkNow = async (): Promise<UpdateStatus> => {
    const prefs = getPrefs();
    const pluginsOut: z.infer<typeof pluginUpdateEntrySchema>[] = [];
    let setupPackOut: z.infer<typeof setupPackUpdateSchema> | null = null;
    let lastError: string | null = null;

    if (typeof room.sdk?.plugins?.checkUpdates === "function") {
      try {
        const entries = await room.sdk.plugins.checkUpdates();
        for (const entry of entries ?? []) {
          if (entry.outcome === "update-available" && entry.candidate) {
            pluginsOut.push({
              id: entry.id,
              fromVersion: entry.installed?.version ?? "unknown",
              toVersion: entry.candidate.version,
              display: entry.candidate.display || entry.candidate.version,
            });
          }
        }
      } catch (err) {
        lastError = String(err instanceof Error ? err.message : err).slice(0, 200);
        room.log.warn(`update-watcher checkUpdates failed: ${lastError}`);
      }
    }

    if (prefs.setupSyncUrl && isAllowedSetupSyncUrl(prefs.setupSyncUrl)) {
      try {
        const manifest = await fetchManifest(prefs.setupSyncUrl);
        const remoteVer = manifest?.meta?.packVersion?.trim() ?? "";
        const localVer = prefs.appliedSetupPackVersion?.trim() || "0.0.0";
        if (remoteVer && compareSemver(remoteVer, localVer) > 0) {
          setupPackOut = {
            fromVersion: prefs.appliedSetupPackVersion || "0.0.0",
            toVersion: remoteVer,
            summary:
              manifest?.meta?.summary?.trim() ||
              "Updated Cloudroom exact setup & plugin defaults",
            repoUrl:
              manifest?.meta?.repoUrl?.trim() ||
              "https://github.com/walduae101/cloudroom-exact-setup",
          };
        }
      } catch (err) {
        const msg = String(err instanceof Error ? err.message : err).slice(0, 200);
        if (!lastError) lastError = `Setup sync check: ${msg}`;
        room.log.warn(`update-watcher manifest check failed: ${msg}`);
      }
    }

    const updateKey = computeUpdateKey(pluginsOut, setupPackOut);
    lastStatus = {
      checkedAt: Date.now(),
      plugins: pluginsOut,
      setupPack: setupPackOut,
      applying,
      waitingApproval: false,
      lastError,
      dismissedKey:
        lastStatus.dismissedKey && lastStatus.dismissedKey === updateKey
          ? lastStatus.dismissedKey
          : null,
      updateKey,
      hasUpdates: pluginsOut.length > 0 || setupPackOut !== null,
      appliedSetupPackVersion: prefs.appliedSetupPackVersion,
    };

    if (!disposed) emitStatus();
    return lastStatus;
  };

  const applySafeSetupSync = async (
    manifest: RemoteManifest,
    prefs: ChatPersonaPreferences,
  ): Promise<{ synced: boolean; errors: string[]; appliedVersion: string | null }> => {
    const errors: string[] = [];
    const formatVer = manifest.meta?.formatVersion ?? 0;
    const remoteVer = manifest.meta?.packVersion?.trim() ?? "";
    if (formatVer < 2 || !remoteVer) {
      return { synced: false, errors: ["Invalid setup-manifest format or packVersion"], appliedVersion: null };
    }

    // 1. Install any NEW plugins listed in manifest (NEVER remove user plugins on sync)
    try {
      const liveList = await room.sdk.plugins.list();
      const installedArr = Array.isArray(liveList)
        ? liveList
        : ((liveList as { plugins?: Array<{ id: string; enabled?: boolean }> })?.plugins ?? []);
      const installedIds = new Set(installedArr.map((p) => p.id));

      for (const gh of manifest.plugins?.githubCustom ?? []) {
        if (!installedIds.has(gh.id) && typeof room.sdk.plugins.install === "function") {
          try {
            await room.sdk.plugins.install({ source: gh.source });
            installedIds.add(gh.id);
          } catch (err) {
            errors.push(`install ${gh.id}: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`);
          }
        }
      }
      for (const cp of manifest.plugins?.catalog ?? []) {
        const src = cp.catalogRef || cp.directSource;
        if (src && !installedIds.has(cp.id) && typeof room.sdk.plugins.install === "function") {
          try {
            await room.sdk.plugins.install({
              source: src,
              ...(cp.subdirectory ? { subdirectory: cp.subdirectory } : {}),
            });
            installedIds.add(cp.id);
          } catch (err) {
            errors.push(`install ${cp.id}: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`);
          }
        }
      }

      // 2. Builtin plugin enable/disable parity
      for (const bp of manifest.plugins?.builtinEnabled ?? []) {
        const cur = installedArr.find((p) => p.id === bp);
        if (cur && cur.enabled === false) {
          await room.sdk.plugins.enable({ pluginId: bp }).catch((err) => {
            errors.push(`enable ${bp}: ${String(err instanceof Error ? err.message : err).slice(0, 80)}`);
          });
        }
      }
      for (const bp of manifest.plugins?.builtinDisabled ?? []) {
        const cur = installedArr.find((p) => p.id === bp);
        if (cur && cur.enabled === true) {
          await room.sdk.plugins.disable({ pluginId: bp }).catch((err) => {
            errors.push(`disable ${bp}: ${String(err instanceof Error ? err.message : err).slice(0, 80)}`);
          });
        }
      }
    } catch (err) {
      errors.push(`plugins sync: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`);
    }

    // 3. General settings, experiments, theme
    if (manifest.generalSettings && typeof room.sdk.system?.updateGeneralSettings === "function") {
      try {
        await room.sdk.system.updateGeneralSettings(
          manifest.generalSettings as Parameters<typeof room.sdk.system.updateGeneralSettings>[0],
        );
      } catch (err) {
        errors.push(`generalSettings: ${String(err instanceof Error ? err.message : err).slice(0, 100)}`);
      }
    }
    if (manifest.experiments && typeof room.sdk.system?.updateExperiments === "function") {
      try {
        await room.sdk.system.updateExperiments(
          manifest.experiments as Parameters<typeof room.sdk.system.updateExperiments>[0],
        );
      } catch (err) {
        errors.push(`experiments: ${String(err instanceof Error ? err.message : err).slice(0, 100)}`);
      }
    }
    if (manifest.theme?.themeId && typeof room.sdk.theme?.set === "function") {
      try {
        await room.sdk.theme.set({
          themeId: manifest.theme.themeId,
          ...(manifest.theme.faviconColor ? { faviconColor: manifest.theme.faviconColor } : {}),
        } as unknown as Parameters<typeof room.sdk.theme.set>[0]);
      } catch (err) {
        errors.push(`theme: ${String(err instanceof Error ? err.message : err).slice(0, 100)}`);
      }
    }

    // 4. Non-personal UI preferences (respect expectedRevision)
    if (
      manifest.uiPreferences &&
      typeof room.sdk.system?.uiPreferences?.list === "function" &&
      typeof room.sdk.system?.uiPreferences?.set === "function"
    ) {
      try {
        const listed = await room.sdk.system.uiPreferences.list();
        const revMap = new Map<string, number>();
        const prefObj = (listed as { preferences?: Record<string, { revision?: number }> })?.preferences;
        if (prefObj && typeof prefObj === "object" && !Array.isArray(prefObj)) {
          for (const [k, v] of Object.entries(prefObj)) {
            if (typeof v?.revision === "number") revMap.set(k, v.revision);
          }
        } else if (Array.isArray(listed)) {
          for (const item of listed as Array<{ key?: string; revision?: number }>) {
            if (item.key && typeof item.revision === "number") revMap.set(item.key, item.revision);
          }
        }
        for (const [key, value] of Object.entries(manifest.uiPreferences)) {
          try {
            await room.sdk.system.uiPreferences.set({
              key: key as never,
              value: value as never,
              expectedRevision: revMap.get(key) ?? 0,
            });
          } catch {
            // Skip keys unknown or pinned on older/newer Cloudroom versions.
          }
        }
      } catch (err) {
        errors.push(`uiPreferences: ${String(err instanceof Error ? err.message : err).slice(0, 100)}`);
      }
    }

    // 5. Plugin configs (never overwrite user's setupSyncUrl / setupSyncAutoApply)
    if (manifest.pluginConfigs && typeof room.sdk.plugins?.updateSettings === "function") {
      const keepArabic = await hasArabicCustomInstructions();
      for (const [pluginId, rawValues] of Object.entries(manifest.pluginConfigs)) {
        const filtered: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawValues)) {
          if (!keepArabic && isArabicOptional(manifest, pluginId, k)) continue;
          if (pluginId === room.pluginId) {
            if (k === "setupSyncUrl" || k === "setupSyncAutoApply" || k === "appliedSetupPackVersion") {
              continue;
            }
          }
          filtered[k] = v;
        }
        if (Object.keys(filtered).length === 0) continue;
        try {
          await room.sdk.plugins.updateSettings({
            pluginId,
            values: filtered as Record<string, never>,
          });
        } catch (err) {
          errors.push(`pluginConfig ${pluginId}: ${String(err instanceof Error ? err.message : err).slice(0, 80)}`);
        }
      }
    }

    if (errors.length === 0 || remoteVer !== prefs.appliedSetupPackVersion) {
      await savePrefs({ appliedSetupPackVersion: remoteVer });
    }
    return { synced: true, errors, appliedVersion: remoteVer };
  };

  const applyUpdates = async (opts?: {
    applyPlugins?: boolean;
    applySetupSync?: boolean;
  }): Promise<ApplyUpdatesResult> => {
    if (applying) {
      return {
        ok: false,
        pluginResults: [],
        setupSynced: false,
        setupAppliedVersion: null,
        setupErrors: ["Update already in progress"],
        waitingApproval: lastStatus.waitingApproval,
        status: lastStatus,
      };
    }

    applying = true;
    lastStatus = { ...lastStatus, applying: true, lastError: null, waitingApproval: false };
    emitStatus();

    const pluginResults: ApplyUpdatesResult["pluginResults"] = [];
    let setupSynced = false;
    let setupAppliedVersion: string | null = null;
    let setupErrors: string[] = [];
    let waitingApproval = false;

    try {
      const prefs = getPrefs();
      const shouldPlugins = opts?.applyPlugins !== false;
      const shouldSync = opts?.applySetupSync !== false && prefs.setupSyncAutoApply;

      if (shouldPlugins && lastStatus.plugins.length > 0 && typeof room.sdk?.plugins?.applyUpdate === "function") {
        const orderedIds = orderPluginsForUpdate(
          lastStatus.plugins.map((p) => p.id),
          room.pluginId,
        );
        for (const id of orderedIds) {
          try {
            const res = await room.sdk.plugins.applyUpdate({ pluginId: id });
            pluginResults.push({
              id,
              outcome: res.outcome,
              from: res.from?.version ?? "unknown",
              to: res.to?.version ?? null,
              error: res.outcome === "rolled-back" ? (res.detail ?? "Rolled back") : null,
            });
          } catch (err) {
            const msg = String(err instanceof Error ? err.message : err).slice(0, 200);
            if (looksLikeApprovalError(msg)) waitingApproval = true;
            pluginResults.push({
              id,
              outcome: "error",
              from: lastStatus.plugins.find((p) => p.id === id)?.fromVersion ?? "unknown",
              to: lastStatus.plugins.find((p) => p.id === id)?.toVersion ?? null,
              error: msg,
            });
          }
        }
      }

      if (shouldSync && lastStatus.setupPack && isAllowedSetupSyncUrl(prefs.setupSyncUrl)) {
        try {
          const manifest = await fetchManifest(prefs.setupSyncUrl);
          if (manifest) {
            const syncRes = await applySafeSetupSync(manifest, prefs);
            setupSynced = syncRes.synced;
            setupAppliedVersion = syncRes.appliedVersion;
            setupErrors = syncRes.errors;
          }
        } catch (err) {
          const msg = String(err instanceof Error ? err.message : err).slice(0, 200);
          if (looksLikeApprovalError(msg)) waitingApproval = true;
          setupErrors.push(msg);
        }
      }
    } finally {
      applying = false;
    }

    const refreshed = await checkNow();
    lastStatus = { ...refreshed, applying: false, waitingApproval };
    emitStatus();

    const anyPluginError = pluginResults.some((r) => r.outcome === "error" || r.outcome === "rolled-back");
    return {
      ok: !anyPluginError && setupErrors.length === 0,
      pluginResults,
      setupSynced,
      setupAppliedVersion,
      setupErrors,
      waitingApproval,
      status: lastStatus,
    };
  };

  const dismiss = (updateKey?: string): UpdateStatus => {
    lastStatus = {
      ...lastStatus,
      dismissedKey: updateKey ?? (lastStatus.updateKey || null),
    };
    emitStatus();
    return lastStatus;
  };

  const start = () => {
    if (typeof room.background?.schedule === "function") {
      room.background.schedule("chat-personas-update-check", UPDATE_CHECK_CRON, async () => {
        if (!disposed && getPrefs().autoCheckUpdates) {
          await checkNow();
        }
      });
    }
    if (getPrefs().autoCheckUpdates) {
      initTimer = setTimeout(() => {
        initTimer = null;
        if (!disposed && getPrefs().autoCheckUpdates) {
          void checkNow();
        }
      }, INITIAL_DELAY_MS);
    }
  };

  const dispose = () => {
    disposed = true;
    if (initTimer !== null) {
      clearTimeout(initTimer);
      initTimer = null;
    }
  };

  return {
    getStatus: () => ({
      ...lastStatus,
      appliedSetupPackVersion: getPrefs().appliedSetupPackVersion,
    }),
    checkNow,
    applyUpdates,
    dismiss,
    start,
    dispose,
  };
}
