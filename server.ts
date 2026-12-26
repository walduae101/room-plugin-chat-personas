import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  CHAT_DENSITIES,
  CHAT_FONT_SIZE_DEFAULT,
  CHAT_FONT_SIZE_MAX,
  CHAT_FONT_SIZE_MIN,
  CHAT_PERSONAS,
  CODEX_ACCENTS,
  CODE_FONT_SIZE_DEFAULT,
  CODE_FONT_SIZE_MAX,
  CODE_FONT_SIZE_MIN,
  DEFAULT_PREFERENCES,
  FOLLOWUPS_COUNT_DEFAULT,
  FOLLOWUPS_COUNT_MAX,
  FOLLOWUPS_COUNT_MIN,
  FOLLOWUPS_MODES,
  FOLLOWUPS_SEND_MODES,
  PONYTAIL_MODES,
  PROMPT_ENHANCER_MODES,
  PROMPT_ENHANCER_STYLES,
  SIDEBAR_FONT_SIZE_DEFAULT,
  SIDEBAR_FONT_SIZE_MAX,
  SIDEBAR_FONT_SIZE_MIN,
  SOUND_EVENTS,
  SOUND_PACKS,
  SOUND_SAMPLE_MAX,
  SOUND_SAMPLE_MIN,
  SOUND_SCOPES,
  SOUND_VOLUME_MAX,
  SOUND_VOLUME_MIN,
  normalizePreferences,
  partialPreferencesSchema,
  preferencesSchema,
  resolveEffectiveSoundPack,
  syncEnhancerModePatch,
  type ChatPersonaPreferences,
  type SoundEventKind,
} from "./src/shared/preferences";
import {
  buildGitDiffResponse,
  buildLocalMediaResponse,
  buildLocalPreviewResponse,
  decideLocalAction,
  executeLocalAction,
} from "./src/server/local-files";
import { playNativeCodexOrWindowsSound } from "./src/server/native-sound";
import {
  buildPonytailInstructions,
  enhancePromptText,
  syncPonytailConfigFile,
} from "./src/server/prompt-enhancer";
import {
  createFollowupsEngine,
  sendFollowupOptionOutputSchema,
  threadFollowupsStateSchema,
} from "./src/server/followups-engine";
import {
  applyUpdatesResultSchema,
  createUpdateWatcher,
  updateStatusSchema,
} from "./src/server/update-watcher";

export const rpcContract = defineRpcContract({
  getPreferences: {
    input: z.null(),
    output: z
      .object({
        preferences: preferencesSchema,
        platform: z.string(),
        pluginId: z.string(),
      })
      .strict(),
  },
  setPreferences: {
    input: partialPreferencesSchema,
    output: z
      .object({
        preferences: preferencesSchema,
      })
      .strict(),
  },
  testSound: {
    input: z
      .object({
        kind: z.enum(SOUND_EVENTS),
      })
      .strict(),
    output: z
      .object({
        ok: z.boolean(),
        source: z.enum(["codex", "windows", "web-audio", "off"]),
      })
      .strict(),
  },
  enhancePrompt: {
    input: z
      .object({
        text: z.string().min(1).max(16_000),
        style: z.enum(PROMPT_ENHANCER_STYLES).optional(),
        providerId: z.string().nullable().optional(),
        model: z.string().nullable().optional(),
        reasoningLevel: z.string().nullable().optional(),
        threadId: z.string().nullable().optional(),
        projectId: z.string().nullable().optional(),
        allowFallback: z.boolean().optional(),
      })
      .strict(),
    output: z
      .object({
        ok: z.boolean(),
        enhanced: z.string(),
        providerId: z.string(),
        model: z.string(),
        modelLabel: z.string(),
        summary: z.string(),
        source: z.enum(["ai-service", "hidden-thread", "fallback", "error"]),
        fallbackReason: z.string().optional(),
      })
      .strict(),
  },
  getThreadFollowups: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: threadFollowupsStateSchema,
  },
  generateThreadFollowups: {
    input: z
      .object({
        threadId: z.string().min(1),
        providerId: z.string().nullable().optional(),
        model: z.string().nullable().optional(),
        reasoningLevel: z.string().nullable().optional(),
        count: z.number().int().min(FOLLOWUPS_COUNT_MIN).max(FOLLOWUPS_COUNT_MAX).optional(),
        allowFallback: z.boolean().optional(),
      })
      .strict(),
    output: threadFollowupsStateSchema,
  },
  sendFollowupOption: {
    input: z
      .object({
        threadId: z.string().min(1),
        optionId: z.string().min(1),
        sendMode: z.enum(FOLLOWUPS_SEND_MODES).optional(),
        providerId: z.string().nullable().optional(),
        model: z.string().nullable().optional(),
        reasoningLevel: z.string().nullable().optional(),
        permissionMode: z.string().nullable().optional(),
        serviceTier: z.string().nullable().optional(),
        allowFallback: z.boolean().optional(),
        dryRunDraftOnly: z.boolean().optional(),
      })
      .strict(),
    output: sendFollowupOptionOutputSchema,
  },
  dismissThreadFollowups: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: threadFollowupsStateSchema,
  },
  setThreadFollowupsEnabled: {
    input: z
      .object({
        threadId: z.string().min(1),
        enabled: z.boolean(),
      })
      .strict(),
    output: threadFollowupsStateSchema,
  },
  getUpdateStatus: {
    input: z.null(),
    output: updateStatusSchema,
  },
  checkUpdatesNow: {
    input: z.null(),
    output: updateStatusSchema,
  },
  applyAvailableUpdates: {
    input: z
      .object({
        applyPlugins: z.boolean().optional(),
        applySetupSync: z.boolean().optional(),
      })
      .strict()
      .optional(),
    output: applyUpdatesResultSchema,
  },
  dismissUpdateBanner: {
    input: z
      .object({
        updateKey: z.string().max(512).optional(),
      })
      .strict()
      .optional(),
    output: updateStatusSchema,
  },
});

const openLocalSchema = z
  .object({
    path: z.string().min(2).max(4096),
    reveal: z.boolean().optional(),
  })
  .strict();

export default async function plugin(room: RoomPluginApi) {
  const settings = room.settings.define({
    preset: {
      type: "select",
      label: "Chat persona",
      description: "Active chat UI/UX style across threads.",
      options: [...CHAT_PERSONAS],
      default: DEFAULT_PREFERENCES.preset,
    },
    codexAccent: {
      type: "select",
      label: "Codex accent",
      description: "Accent color for Codex bubbles, links, and send button.",
      options: [...CODEX_ACCENTS],
      default: DEFAULT_PREFERENCES.codexAccent,
    },
    density: {
      type: "select",
      label: "Message density",
      description: "Spacing and line-height scale for conversations.",
      options: [...CHAT_DENSITIES],
      default: DEFAULT_PREFERENCES.density,
    },
    chatFontSize: {
      type: "number",
      label: "Chat font size",
      description: "Chat message, heading, table, and composer font size in pixels (11 to 24).",
      experimental_schema: z.number().int().min(CHAT_FONT_SIZE_MIN).max(CHAT_FONT_SIZE_MAX),
      default: CHAT_FONT_SIZE_DEFAULT,
    },
    codeFontSize: {
      type: "number",
      label: "Code font size",
      description: "Inline code and code block font size in pixels (10 to 20).",
      experimental_schema: z.number().int().min(CODE_FONT_SIZE_MIN).max(CODE_FONT_SIZE_MAX),
      default: CODE_FONT_SIZE_DEFAULT,
    },
    sidebarFontSize: {
      type: "number",
      label: "Sidebar font size",
      description: "Sidebar navigation and thread row font size in pixels (11 to 18).",
      experimental_schema: z
        .number()
        .int()
        .min(SIDEBAR_FONT_SIZE_MIN)
        .max(SIDEBAR_FONT_SIZE_MAX),
      default: SIDEBAR_FONT_SIZE_DEFAULT,
    },
    enableFonts: {
      type: "boolean",
      label: "Persona fonts",
      description: "Apply preset font stacks with Arabic RTL and Western 0-9 numerals.",
      default: DEFAULT_PREFERENCES.enableFonts,
    },
    enableLayout: {
      type: "boolean",
      label: "Persona layout",
      description: "Apply column widths, message bubbles, composer, RTL lists, and action spacing.",
      default: DEFAULT_PREFERENCES.enableLayout,
    },
    enableAppChrome: {
      type: "boolean",
      label: "Full app UI (menus, buttons, controls)",
      description: "Apply the selected persona across sidebar, menus, buttons, inputs, tabs, dialogs, and toasts.",
      default: DEFAULT_PREFERENCES.enableAppChrome,
    },
    enableProviderBrandColors: {
      type: "boolean",
      label: "Provider brand colors",
      description: "Tint Claude, Codex, Pi, Hermes, and OpenCode logo marks using palette-fitted OKLCH hues.",
      default: DEFAULT_PREFERENCES.enableProviderBrandColors,
    },
    enableLinks: {
      type: "boolean",
      label: "Link styling",
      description: "Apply Codex or Antigravity link colors, underlines, and hover states.",
      default: DEFAULT_PREFERENCES.enableLinks,
    },
    enableLocalLinks: {
      type: "boolean",
      label: "Local links",
      description: "Open or reveal local Windows, macOS, and Linux file links safely.",
      default: DEFAULT_PREFERENCES.enableLocalLinks,
    },
    enablePatchPreview: {
      type: "boolean",
      label: "Patch, diff, and folder preview",
      description: "Preview .patch/.diff, Git uncommitted diffs, line-numbered text, PDFs, audio, and folders in chat with a right-click menu.",
      default: DEFAULT_PREFERENCES.enablePatchPreview,
    },
    enableCompactCommands: {
      type: "boolean",
      label: "Compact running commands",
      description: "Keep running command groups folded once while keeping counts and approval requests visible.",
      default: DEFAULT_PREFERENCES.enableCompactCommands,
    },
    enableLayoutPolish: {
      type: "boolean",
      label: "Compact Recap & pinned Homepage",
      description: "Single-row collapsible Recap header, pinned Homepage composer, and hidden one-click scan shortcuts.",
      default: DEFAULT_PREFERENCES.enableLayoutPolish,
    },
    enableImagePreview: {
      type: "boolean",
      label: "Image preview",
      description: "Render inline image previews, grids, and a keyboard-accessible Lightbox.",
      default: DEFAULT_PREFERENCES.enableImagePreview,
    },
    enableVideoPreview: {
      type: "boolean",
      label: "Video preview",
      description: "Render inline video players with HTTP 206 byte-range seeking and expand modal.",
      default: DEFAULT_PREFERENCES.enableVideoPreview,
    },
    enableTables: {
      type: "boolean",
      label: "Enhanced tables",
      description: "Style markdown tables with Copy Markdown, Copy CSV, and Expand actions.",
      default: DEFAULT_PREFERENCES.enableTables,
    },
    enableInteractions: {
      type: "boolean",
      label: "Micro-interactions",
      description: "Enable preset transitions and hover feedback with reduced-motion support.",
      default: DEFAULT_PREFERENCES.enableInteractions,
    },
    ponytailMode: {
      type: "select",
      label: "Ponytail mode (built-in)",
      description: "Injects Ponytail engineering discipline into agent sessions by default (off, lite, full, ultra).",
      options: [...PONYTAIL_MODES],
      default: DEFAULT_PREFERENCES.ponytailMode,
    },
    promptEnhancerMode: {
      type: "select",
      label: "Prompt enhancer mode",
      description: "Auto enhances 3+ word drafts on Enter; Manual enhances on click or Alt+E; Off disables it.",
      options: [...PROMPT_ENHANCER_MODES],
      default: DEFAULT_PREFERENCES.promptEnhancerMode,
    },
    promptEnhancerStyle: {
      type: "select",
      label: "Prompt enhancer style",
      description: "Default rewrite style: Balanced, Concise, or Detailed.",
      options: [...PROMPT_ENHANCER_STYLES],
      default: DEFAULT_PREFERENCES.promptEnhancerStyle,
    },
    enablePromptEnhancer: {
      type: "boolean",
      label: "Prompt enhancer",
      description: "Legacy sync flag for Prompt enhancer mode (true when mode is Auto or Manual).",
      default: DEFAULT_PREFERENCES.enablePromptEnhancer,
    },
    promptEnhancerAutoReview: {
      type: "boolean",
      label: "Review enhanced prompt before send",
      description: "Legacy sync flag for Auto mode (true when mode is Auto).",
      default: DEFAULT_PREFERENCES.promptEnhancerAutoReview,
    },
    hideSidebarUsageOutsidePopover: {
      type: "boolean",
      label: "Hide sidebar credits outside Provider Usage",
      description: "Keep Cloudroom credits and ChatGPT/Codex usage inside the Provider Usage popover only.",
      default: DEFAULT_PREFERENCES.hideSidebarUsageOutsidePopover,
    },
    followupsMode: {
      type: "select",
      label: "Follow-ups mode",
      description: "Auto generates follow-ups after a thread finishes; Manual runs on Alt+F or click; Off disables it.",
      options: [...FOLLOWUPS_MODES],
      default: DEFAULT_PREFERENCES.followupsMode,
    },
    followupsSendMode: {
      type: "select",
      label: "Follow-ups click behavior",
      description: "Enhance & send sharpens the chosen option with the active chat model before sending directly; Instant send dispatches immediately.",
      options: [...FOLLOWUPS_SEND_MODES],
      default: DEFAULT_PREFERENCES.followupsSendMode,
    },
    followupsCount: {
      type: "number",
      label: "Follow-ups count",
      description: "Number of suggested follow-up options to generate (2 to 5).",
      experimental_schema: z
        .number()
        .int()
        .min(FOLLOWUPS_COUNT_MIN)
        .max(FOLLOWUPS_COUNT_MAX),
      default: FOLLOWUPS_COUNT_DEFAULT,
    },
    followupsHideDetails: {
      type: "boolean",
      label: "Always hide Follow-ups details",
      description: "Hide the Follow-ups stats summary and token breakdown table.",
      default: DEFAULT_PREFERENCES.followupsHideDetails,
    },
    followupsAlwaysExpand: {
      type: "boolean",
      label: "Always expand Follow-ups options",
      description: "Automatically keep Follow-ups suggestion rows expanded instead of collapsed.",
      default: DEFAULT_PREFERENCES.followupsAlwaysExpand,
    },
    followupsDirectSend: {
      type: "boolean",
      label: "Send Follow-ups directly on click",
      description: "Submit a clicked Follow-ups option directly to the chat after it finishes drafting.",
      default: DEFAULT_PREFERENCES.followupsDirectSend,
    },
    soundPack: {
      type: "select",
      label: "Notification sound pack",
      description: "Original Web Audio chimes inspired by Codex and Antigravity acoustics.",
      options: [...SOUND_PACKS],
      default: DEFAULT_PREFERENCES.soundPack,
    },
    soundScope: {
      type: "select",
      label: "Sound scope",
      description: "Control when chimes play relative to window focus and active thread.",
      options: [...SOUND_SCOPES],
      default: DEFAULT_PREFERENCES.soundScope,
    },
    soundVolume: {
      type: "number",
      label: "Sound volume",
      description: "Notification chime volume from 0 to 150 (Soft Limiter active above 100%).",
      experimental_schema: z.number().int().min(SOUND_VOLUME_MIN).max(SOUND_VOLUME_MAX),
      default: DEFAULT_PREFERENCES.soundVolume,
    },
    soundDoneSample: {
      type: "number",
      label: "Turn complete sound sample",
      description: "Selected studio sound sample (1 to 10) for turn complete notifications.",
      experimental_schema: z.number().int().min(SOUND_SAMPLE_MIN).max(SOUND_SAMPLE_MAX),
      default: DEFAULT_PREFERENCES.soundDoneSample,
    },
    soundAttentionSample: {
      type: "number",
      label: "Attention required sound sample",
      description: "Selected studio sound sample (1 to 10) for attention required notifications.",
      experimental_schema: z.number().int().min(SOUND_SAMPLE_MIN).max(SOUND_SAMPLE_MAX),
      default: DEFAULT_PREFERENCES.soundAttentionSample,
    },
    soundErrorSample: {
      type: "number",
      label: "Failure sound sample",
      description: "Selected studio sound sample (1 to 10) for error/failure notifications.",
      experimental_schema: z.number().int().min(SOUND_SAMPLE_MIN).max(SOUND_SAMPLE_MAX),
      default: DEFAULT_PREFERENCES.soundErrorSample,
    },
    silenceSystemNotifications: {
      type: "boolean",
      label: "Silence duplicate Windows/OS notification sound",
      description: "Keep desktop visual banners and mobile push active while setting silent: true to prevent double sound.",
      default: DEFAULT_PREFERENCES.silenceSystemNotifications,
    },
    soundOnDone: {
      type: "boolean",
      label: "Sound on turn complete",
      description: "Play a chime when a thread finishes and becomes idle.",
      default: DEFAULT_PREFERENCES.soundOnDone,
    },
    soundOnAttention: {
      type: "boolean",
      label: "Sound on attention required",
      description: "Play a chime when a thread awaits user input or approval.",
      default: DEFAULT_PREFERENCES.soundOnAttention,
    },
    soundOnError: {
      type: "boolean",
      label: "Sound on failure",
      description: "Play a chime when a turn or thread fails.",
      default: DEFAULT_PREFERENCES.soundOnError,
    },
    autoCheckUpdates: {
      type: "boolean",
      label: "Auto-check GitHub updates",
      description: "Check installed plugins and setup manifest every 30 minutes and show the top Update ready bar.",
      default: DEFAULT_PREFERENCES.autoCheckUpdates,
    },
    setupSyncUrl: {
      type: "string",
      label: "Setup pack manifest URL",
      description: "Optional HTTPS GitHub raw URL to setup-manifest.json for non-destructive settings sync.",
      default: DEFAULT_PREFERENCES.setupSyncUrl,
    },
    setupSyncAutoApply: {
      type: "boolean",
      label: "Auto-sync settings from setup pack",
      description: "Apply safe non-destructive settings deltas from the setup manifest when clicking Update now.",
      default: DEFAULT_PREFERENCES.setupSyncAutoApply,
    },
    appliedSetupPackVersion: {
      type: "string",
      label: "Applied setup pack version",
      description: "Tracks the latest setup-manifest.json packVersion already synced onto this Cloudroom.",
      default: DEFAULT_PREFERENCES.appliedSetupPackVersion,
    },
  });

  let cachedPrefs: ChatPersonaPreferences = { ...DEFAULT_PREFERENCES };
  try {
    const rawSettings = await settings.get();
    const rawRecord =
      rawSettings && typeof rawSettings === "object"
        ? (rawSettings as Record<string, unknown>)
        : {};
    // One-time non-destructive upgrade to the user's approved studio sound picks.
    // Note: settings.get() merges schema defaults, so we track completion via KV.
    const migratedStudio = await room.storage.kv
      .get<boolean>("sound_migration:studio_v1")
      .catch(() => false);
    if (!migratedStudio && rawRecord.soundPack !== "off") {
      const upgraded = await settings.experimental_set({
        soundPack: "studio",
        soundVolume: 100,
        soundDoneSample: 9,
        soundAttentionSample: 6,
        soundErrorSample: 3,
        silenceSystemNotifications: true,
      });
      cachedPrefs = normalizePreferences(upgraded);
      await room.storage.kv
        .set("sound_migration:studio_v1", true)
        .catch(() => undefined);
    } else {
      cachedPrefs = normalizePreferences(rawSettings);
    }
    void syncPonytailConfigFile(cachedPrefs.ponytailMode);
  } catch {
    cachedPrefs = { ...DEFAULT_PREFERENCES };
  }

  room.agents.configure((context) => {
    if (
      (context.origin?.kind === "fork" && context.origin?.pluginId === "side-chat") ||
      context.pluginMetadata?.role === "prompt-enhancer-helper"
    ) {
      return { tools: [], skills: [] };
    }
    const instructions = buildPonytailInstructions(cachedPrefs.ponytailMode);
    return {
      tools: [],
      skills: [],
      ...(instructions ? { instructions } : {}),
    };
  });

  const followupsEngine = createFollowupsEngine(room, () => cachedPrefs);

  const publishPreferences = (prefs: ChatPersonaPreferences) => {
    cachedPrefs = prefs;
    void syncPonytailConfigFile(prefs.ponytailMode);
    room.realtime.publish("preferences-changed", prefs);
  };

  const updateWatcher = createUpdateWatcher(
    room,
    () => cachedPrefs,
    async (patch) => {
      const updated = await settings.experimental_set(patch);
      publishPreferences(normalizePreferences(updated));
    },
  );
  updateWatcher.start();

  const recentSounds = new Map<string, { kind: SoundEventKind; at: number }>();

  const isEventKindEnabled = (prefs: ChatPersonaPreferences, kind: SoundEventKind) => {
    if (kind === "done") return prefs.soundOnDone;
    if (kind === "attention") return prefs.soundOnAttention;
    return prefs.soundOnError;
  };

  const shouldSuppressThread = (
    thread: Record<string, unknown> | undefined,
    notify: unknown,
    kind: SoundEventKind,
  ): boolean => {
    if (notify === false) return true;
    if (!thread) return false;
    if (typeof thread.visibility === "string" && thread.visibility !== "visible") {
      return true;
    }
    if (thread.archivedAt != null || thread.deletedAt != null) return true;
    if (thread.parentThreadId) return true;
    const origin = thread.origin as { pluginId?: unknown } | undefined;
    if (origin && origin.pluginId === "command-center") return true;
    if (kind === "done") {
      if (thread.dispatchingMessageCount) return true;
      if ("hasPendingInteraction" in thread && thread.hasPendingInteraction) {
        return true;
      }
    }
    return false;
  };

  const SOUND_SERVER_DEDUPE_MS = 3000;

  const publishSoundEvent = async (
    kind: SoundEventKind,
    threadId: string,
    threadTitle: string,
    thread?: Record<string, unknown>,
    notify?: unknown,
  ) => {
    if (shouldSuppressThread(thread, notify, kind)) return;

    const now = Date.now();
    for (const [id, entry] of recentSounds) {
      if (now < entry.at || now - entry.at >= SOUND_SERVER_DEDUPE_MS) recentSounds.delete(id);
    }
    const prev = recentSounds.get(threadId);
    if (prev && now - prev.at < SOUND_SERVER_DEDUPE_MS) {
      if (prev.kind === kind) return;
      if (prev.kind === "attention" && kind === "done") return;
    }
    recentSounds.set(threadId, { kind, at: now });

    let nativePlayed = false;
    try {
      const prefs = normalizePreferences(await settings.get());
      if (
        resolveEffectiveSoundPack(prefs) === "codex-native" &&
        isEventKindEnabled(prefs, kind) &&
        prefs.soundVolume > 0 &&
        process.platform === "win32"
      ) {
        const result = await playNativeCodexOrWindowsSound();
        nativePlayed = result.ok;
      }
    } catch {
      nativePlayed = false;
    }

    room.realtime.publish("sound-event", {
      kind,
      threadId,
      threadTitle,
      at: now,
      ...(nativePlayed ? { nativePlayed: true } : {}),
    });
  };

  settings.onChange((next) => {
    publishPreferences(normalizePreferences(next));
  });

  room.rpc.register(rpcContract, {
    async getPreferences() {
      const current = await settings.get();
      return {
        preferences: normalizePreferences(current),
        platform: process.platform,
        pluginId: room.pluginId,
      };
    },
    async setPreferences(patch) {
      const current = normalizePreferences(await settings.get());
      const syncedPatch = syncEnhancerModePatch(patch, current);
      const updated = await settings.experimental_set(syncedPatch);
      const normalized = normalizePreferences(updated);
      publishPreferences(normalized);
      return { preferences: normalized };
    },
    async testSound({ kind }) {
      const prefs = normalizePreferences(await settings.get());
      const pack = resolveEffectiveSoundPack(prefs);
      if (pack === "off") return { ok: false, source: "off" as const };
      if (!isEventKindEnabled(prefs, kind) && pack === "codex-native") {
        // Explicit test always plays regardless of per-event toggle.
      }
      if (pack === "codex-native" && process.platform === "win32") {
        const res = await playNativeCodexOrWindowsSound();
        if (res.ok && (res.source === "codex" || res.source === "windows")) {
          return { ok: true, source: res.source };
        }
        return { ok: true, source: "web-audio" as const };
      }
      return { ok: true, source: "web-audio" as const };
    },
    async enhancePrompt(input) {
      return enhancePromptText(room, input);
    },
    async getThreadFollowups({ threadId }) {
      return followupsEngine.getThreadFollowups(threadId);
    },
    async generateThreadFollowups(input) {
      return followupsEngine.generateThreadFollowups({
        ...input,
        manual: true,
      });
    },
    async sendFollowupOption(input) {
      return followupsEngine.sendFollowupOption(input);
    },
    async dismissThreadFollowups({ threadId }) {
      return followupsEngine.dismissThreadFollowups(threadId);
    },
    async setThreadFollowupsEnabled({ threadId, enabled }) {
      return followupsEngine.setThreadFollowupsEnabled(threadId, enabled);
    },
    async getUpdateStatus() {
      return updateWatcher.getStatus();
    },
    async checkUpdatesNow() {
      return updateWatcher.checkNow();
    },
    async applyAvailableUpdates(input) {
      return updateWatcher.applyUpdates(input);
    },
    async dismissUpdateBanner(input) {
      return updateWatcher.dismiss(input?.updateKey);
    },
  });

  room.http.route(
    "POST",
    "/open-local",
    async (c) => {
      const rawBody = await c.req.json().catch(() => null);
      const parsed = openLocalSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ ok: false, error: "Invalid request payload" }, 400);
      }

      let decision;
      try {
        decision = await decideLocalAction(
          parsed.data.path,
          parsed.data.reveal === true,
        );
      } catch (error) {
        if (error instanceof Error && error.name === "InvalidPathError") {
          return c.json({ ok: false, error: error.message }, 400);
        }
        return c.json(
          { ok: false, error: "Local path not found", path: parsed.data.path },
          404,
        );
      }

      try {
        await executeLocalAction(decision.path, decision.action);
      } catch (error) {
        room.log.warn(`open-local failed for ${decision.path}: ${String(error)}`);
        return c.json(
          { ok: false, error: "Could not open local target", path: decision.path },
          500,
        );
      }

      return c.json({
        ok: true,
        action: decision.action,
        path: decision.path,
      });
    },
    { auth: "local" },
  );

  room.http.route(
    "GET",
    "/media",
    async (c) => buildLocalMediaResponse(c.req.raw, c.req.query("path")),
    { auth: "local" },
  );

  room.http.route(
    "HEAD",
    "/media",
    async (c) => buildLocalMediaResponse(c.req.raw, c.req.query("path")),
    { auth: "local" },
  );

  room.http.route(
    "GET",
    "/preview",
    async (c) => buildLocalPreviewResponse(c.req.query("path")),
    { auth: "local" },
  );

  room.http.route(
    "GET",
    "/git-diff",
    async (c) => buildGitDiffResponse(c.req.query("path")),
    { auth: "local" },
  );

  room.events.on("thread.idle", (event) => {
    const raw = event as unknown as {
      thread: Record<string, unknown> & {
        id: string;
        title?: string | null;
        parentThreadId?: string | null;
      };
      lastAssistantText?: string | null;
      notify?: boolean;
    };
    void followupsEngine
      .handleThreadIdle(raw.thread, raw.lastAssistantText ?? null)
      .catch((err) => room.log.warn(`followups idle error: ${String(err)}`));
    void followupsEngine
      .handleChildSettled(raw.thread)
      .catch((err) => room.log.warn(`followups child error: ${String(err)}`));
    return publishSoundEvent(
      "done",
      raw.thread.id,
      raw.thread.title ?? "",
      raw.thread,
      raw.notify,
    );
  });

  room.events.on("thread.active", (event) => {
    const raw = event as unknown as { thread: { id: string; visibility?: string } };
    if (raw.thread.visibility === "hidden") return;
    void followupsEngine.handleThreadCleared(raw.thread.id).catch(() => undefined);
  });

  room.events.on("message.queued", (event) => {
    const raw = event as unknown as { entry: { threadId: string } };
    void followupsEngine.handleThreadCleared(raw.entry.threadId).catch(() => undefined);
  });

  room.events.on("message.dispatched", (event) => {
    const raw = event as unknown as { entry: { threadId: string } };
    void followupsEngine.handleThreadCleared(raw.entry.threadId).catch(() => undefined);
  });

  room.events.on("thread.archived", (event) => {
    const raw = event as unknown as {
      thread: Record<string, unknown> & { id: string; parentThreadId?: string | null };
    };
    void followupsEngine.handleThreadCleared(raw.thread.id).catch(() => undefined);
    void followupsEngine.handleChildSettled(raw.thread).catch(() => undefined);
  });

  room.events.on("thread.deleted", (event) => {
    const raw = event as unknown as {
      thread: Record<string, unknown> & { id: string; parentThreadId?: string | null };
    };
    void followupsEngine.handleThreadCleared(raw.thread.id).catch(() => undefined);
    void followupsEngine.handleChildSettled(raw.thread).catch(() => undefined);
  });

  room.events.on("interaction.pending", (event) => {
    const raw = event as unknown as {
      thread: Record<string, unknown> & { id: string; title?: string | null };
    };
    return publishSoundEvent("attention", raw.thread.id, raw.thread.title ?? "", raw.thread);
  });

  room.events.on("thread.failed", (event) => {
    const raw = event as unknown as {
      thread: Record<string, unknown> & {
        id: string;
        title?: string | null;
        parentThreadId?: string | null;
      };
      notify?: boolean;
    };
    void followupsEngine.handleChildSettled(raw.thread).catch(() => undefined);
    return publishSoundEvent(
      "error",
      raw.thread.id,
      raw.thread.title ?? "",
      raw.thread,
      raw.notify,
    );
  });

  room.events.on("turn.failed", async (event) => {
    const raw = event as unknown as {
      threadId: string;
      thread?: Record<string, unknown> & { title?: string | null };
      notify?: boolean;
    };
    let thread: (Record<string, unknown> & { title?: string | null }) | undefined =
      raw.thread;
    if (!thread && typeof room.sdk?.threads?.get === "function") {
      const fetched = await room.sdk.threads
        .get({ threadId: raw.threadId })
        .catch(() => null);
      if (fetched && typeof fetched === "object") {
        thread = fetched as unknown as Record<string, unknown> & { title?: string | null };
      }
    }
    if (!thread) return;
    return publishSoundEvent(
      "error",
      raw.threadId,
      thread.title ?? "",
      thread,
      raw.notify,
    );
  });

  room.log.info("chat-personas loaded");
  room.onDispose(() => {
    updateWatcher.dispose();
    followupsEngine.dispose();
    room.log.info("chat-personas disposed");
  });
}
