import { z } from "zod";

export const CHAT_PERSONAS = ["codex", "antigravity", "claude", "default"] as const;
export type ChatPersona = (typeof CHAT_PERSONAS)[number];

export const SOUND_PACKS = [
  "studio",
  "follow",
  "codex",
  "codex-native",
  "codex-classic",
  "antigravity",
  "claude",
  "off",
] as const;
export type SoundPack = (typeof SOUND_PACKS)[number];

export const EFFECTIVE_SOUND_PACKS = [
  "studio",
  "codex",
  "codex-native",
  "codex-classic",
  "antigravity",
  "claude",
  "off",
] as const;
export type EffectiveSoundPack = (typeof EFFECTIVE_SOUND_PACKS)[number];

export const SOUND_VOLUME_MIN = 0;
export const SOUND_VOLUME_MAX = 150;
export const SOUND_SAMPLE_MIN = 1;
export const SOUND_SAMPLE_MAX = 10;

export const SOUND_SCOPES = [
  "always",
  "unfocused-or-other",
  "current-only",
] as const;
export type SoundScope = (typeof SOUND_SCOPES)[number];

export const CHAT_DENSITIES = ["compact", "comfortable", "spacious"] as const;
export type ChatDensity = (typeof CHAT_DENSITIES)[number];

export const CODEX_ACCENTS = ["violet", "neutral", "blue"] as const;
export type CodexAccent = (typeof CODEX_ACCENTS)[number];

export const PONYTAIL_MODES = ["off", "lite", "full", "ultra"] as const;
export type PonytailMode = (typeof PONYTAIL_MODES)[number];

export const PONYTAIL_MODE_LABELS: Record<PonytailMode, string> = {
  off: "Off",
  lite: "Lite",
  full: "Full (Default)",
  ultra: "Ultra",
};

export const PROMPT_ENHANCER_MODES = ["auto", "manual", "off"] as const;
export type PromptEnhancerMode = (typeof PROMPT_ENHANCER_MODES)[number];

export const PROMPT_ENHANCER_MODE_LABELS: Record<PromptEnhancerMode, string> = {
  auto: "Auto",
  manual: "Manual",
  off: "Off",
};

export const PROMPT_ENHANCER_STYLES = ["balanced", "concise", "detailed"] as const;
export type PromptEnhancerStyle = (typeof PROMPT_ENHANCER_STYLES)[number];

export const PROMPT_ENHANCER_STYLE_LABELS: Record<PromptEnhancerStyle, string> = {
  balanced: "Balanced",
  concise: "Concise",
  detailed: "Detailed",
};

export const FOLLOWUPS_MODES = ["auto", "manual", "off"] as const;
export type FollowupsMode = (typeof FOLLOWUPS_MODES)[number];

export const FOLLOWUPS_MODE_LABELS: Record<FollowupsMode, string> = {
  auto: "Auto",
  manual: "Manual",
  off: "Off",
};

export const FOLLOWUPS_SEND_MODES = ["enhance-and-send", "instant-send"] as const;
export type FollowupsSendMode = (typeof FOLLOWUPS_SEND_MODES)[number];

export const FOLLOWUPS_SEND_MODE_LABELS: Record<FollowupsSendMode, string> = {
  "enhance-and-send": "Enhance & send",
  "instant-send": "Instant send",
};

export const FOLLOWUPS_COUNT_MIN = 2;
export const FOLLOWUPS_COUNT_MAX = 5;
export const FOLLOWUPS_COUNT_DEFAULT = 3;

export const CHAT_FONT_SIZE_MIN = 11;
export const CHAT_FONT_SIZE_MAX = 24;
export const CHAT_FONT_SIZE_DEFAULT = 15;

export const CODE_FONT_SIZE_MIN = 10;
export const CODE_FONT_SIZE_MAX = 20;
export const CODE_FONT_SIZE_DEFAULT = 13;

export const SIDEBAR_FONT_SIZE_MIN = 11;
export const SIDEBAR_FONT_SIZE_MAX = 18;
export const SIDEBAR_FONT_SIZE_DEFAULT = 14;

export const preferencesSchema = z
  .object({
    preset: z.enum(CHAT_PERSONAS),
    codexAccent: z.enum(CODEX_ACCENTS),
    density: z.enum(CHAT_DENSITIES),
    chatFontSize: z.number().int().min(CHAT_FONT_SIZE_MIN).max(CHAT_FONT_SIZE_MAX),
    codeFontSize: z.number().int().min(CODE_FONT_SIZE_MIN).max(CODE_FONT_SIZE_MAX),
    sidebarFontSize: z
      .number()
      .int()
      .min(SIDEBAR_FONT_SIZE_MIN)
      .max(SIDEBAR_FONT_SIZE_MAX),
    enableFonts: z.boolean(),
    enableLayout: z.boolean(),
    enableAppChrome: z.boolean(),
    enableProviderBrandColors: z.boolean(),
    enableLinks: z.boolean(),
    enableLocalLinks: z.boolean(),
    enablePatchPreview: z.boolean(),
    enableCompactCommands: z.boolean(),
    enableLayoutPolish: z.boolean(),
    enableImagePreview: z.boolean(),
    enableVideoPreview: z.boolean(),
    enableTables: z.boolean(),
    enableInteractions: z.boolean(),
    ponytailMode: z.enum(PONYTAIL_MODES),
    promptEnhancerMode: z.enum(PROMPT_ENHANCER_MODES),
    promptEnhancerStyle: z.enum(PROMPT_ENHANCER_STYLES),
    enablePromptEnhancer: z.boolean(),
    promptEnhancerAutoReview: z.boolean(),
    hideSidebarUsageOutsidePopover: z.boolean(),
    followupsMode: z.enum(FOLLOWUPS_MODES),
    followupsSendMode: z.enum(FOLLOWUPS_SEND_MODES),
    followupsCount: z
      .number()
      .int()
      .min(FOLLOWUPS_COUNT_MIN)
      .max(FOLLOWUPS_COUNT_MAX),
    followupsHideDetails: z.boolean(),
    followupsAlwaysExpand: z.boolean(),
    followupsDirectSend: z.boolean(),
    soundPack: z.enum(SOUND_PACKS),
    soundScope: z.enum(SOUND_SCOPES),
    soundVolume: z.number().int().min(SOUND_VOLUME_MIN).max(SOUND_VOLUME_MAX),
    soundDoneSample: z.number().int().min(SOUND_SAMPLE_MIN).max(SOUND_SAMPLE_MAX),
    soundAttentionSample: z.number().int().min(SOUND_SAMPLE_MIN).max(SOUND_SAMPLE_MAX),
    soundErrorSample: z.number().int().min(SOUND_SAMPLE_MIN).max(SOUND_SAMPLE_MAX),
    silenceSystemNotifications: z.boolean(),
    soundOnDone: z.boolean(),
    soundOnAttention: z.boolean(),
    soundOnError: z.boolean(),
    autoCheckUpdates: z.boolean(),
    setupSyncUrl: z.string().max(512),
    setupSyncAutoApply: z.boolean(),
    appliedSetupPackVersion: z.string().max(64),
  })
  .strict();

export type ChatPersonaPreferences = z.infer<typeof preferencesSchema>;

export const partialPreferencesSchema = preferencesSchema.partial().strict();
export type PartialChatPersonaPreferences = z.infer<typeof partialPreferencesSchema>;

export const DEFAULT_PREFERENCES: ChatPersonaPreferences = {
  preset: "codex",
  codexAccent: "violet",
  density: "comfortable",
  chatFontSize: CHAT_FONT_SIZE_DEFAULT,
  codeFontSize: CODE_FONT_SIZE_DEFAULT,
  sidebarFontSize: SIDEBAR_FONT_SIZE_DEFAULT,
  enableFonts: true,
  enableLayout: true,
  enableAppChrome: true,
  enableProviderBrandColors: true,
  enableLinks: true,
  enableLocalLinks: true,
  enablePatchPreview: true,
  enableCompactCommands: true,
  enableLayoutPolish: true,
  enableImagePreview: true,
  enableVideoPreview: true,
  enableTables: true,
  enableInteractions: true,
  ponytailMode: "full",
  promptEnhancerMode: "auto",
  promptEnhancerStyle: "balanced",
  enablePromptEnhancer: true,
  promptEnhancerAutoReview: true,
  hideSidebarUsageOutsidePopover: true,
  followupsMode: "auto",
  followupsSendMode: "enhance-and-send",
  followupsCount: FOLLOWUPS_COUNT_DEFAULT,
  followupsHideDetails: true,
  followupsAlwaysExpand: true,
  followupsDirectSend: true,
  soundPack: "studio",
  soundScope: "always",
  soundVolume: 100,
  soundDoneSample: 9,
  soundAttentionSample: 6,
  soundErrorSample: 3,
  silenceSystemNotifications: true,
  soundOnDone: true,
  soundOnAttention: true,
  soundOnError: true,
  autoCheckUpdates: true,
  setupSyncUrl: "",
  setupSyncAutoApply: true,
  appliedSetupPackVersion: "",
};

export const PERSONA_LABELS: Record<ChatPersona, string> = {
  codex: "Codex",
  antigravity: "Antigravity",
  claude: "Claude",
  default: "Cloudroom",
};

export const CODEX_ACCENT_LABELS: Record<CodexAccent, string> = {
  violet: "Codex Violet",
  neutral: "Monochrome",
  blue: "Blue",
};

export const DENSITY_LABELS: Record<ChatDensity, string> = {
  compact: "Compact",
  comfortable: "Comfortable",
  spacious: "Spacious",
};

export const SOUND_PACK_LABELS: Record<SoundPack, string> = {
  studio: "Studio Custom (10 samples/event)",
  follow: "Follow preset",
  codex: "Codex ping",
  "codex-native": "Codex native (Windows WAV)",
  "codex-classic": "Codex classic",
  antigravity: "Antigravity cascade",
  claude: "Claude marimba",
  off: "Off",
};

export const SOUND_SCOPE_LABELS: Record<SoundScope, string> = {
  always: "Always",
  "unfocused-or-other": "Unfocused or other thread",
  "current-only": "Current thread only",
};

function isInTuple<T extends string>(
  value: unknown,
  options: readonly T[],
): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Safely normalize persisted or untrusted preference records onto defaults.
 */
export function normalizePreferences(raw: unknown): ChatPersonaPreferences {
  const input =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};

  return {
    preset: isInTuple(input.preset, CHAT_PERSONAS)
      ? input.preset
      : DEFAULT_PREFERENCES.preset,
    codexAccent: isInTuple(input.codexAccent, CODEX_ACCENTS)
      ? input.codexAccent
      : DEFAULT_PREFERENCES.codexAccent,
    density: isInTuple(input.density, CHAT_DENSITIES)
      ? input.density
      : DEFAULT_PREFERENCES.density,
    chatFontSize: clampInt(
      input.chatFontSize,
      CHAT_FONT_SIZE_MIN,
      CHAT_FONT_SIZE_MAX,
      CHAT_FONT_SIZE_DEFAULT,
    ),
    codeFontSize: clampInt(
      input.codeFontSize,
      CODE_FONT_SIZE_MIN,
      CODE_FONT_SIZE_MAX,
      CODE_FONT_SIZE_DEFAULT,
    ),
    sidebarFontSize: clampInt(
      input.sidebarFontSize,
      SIDEBAR_FONT_SIZE_MIN,
      SIDEBAR_FONT_SIZE_MAX,
      SIDEBAR_FONT_SIZE_DEFAULT,
    ),
    enableFonts:
      typeof input.enableFonts === "boolean"
        ? input.enableFonts
        : DEFAULT_PREFERENCES.enableFonts,
    enableLayout:
      typeof input.enableLayout === "boolean"
        ? input.enableLayout
        : DEFAULT_PREFERENCES.enableLayout,
    enableAppChrome:
      typeof input.enableAppChrome === "boolean"
        ? input.enableAppChrome
        : DEFAULT_PREFERENCES.enableAppChrome,
    enableProviderBrandColors:
      typeof input.enableProviderBrandColors === "boolean"
        ? input.enableProviderBrandColors
        : DEFAULT_PREFERENCES.enableProviderBrandColors,
    enableLinks:
      typeof input.enableLinks === "boolean"
        ? input.enableLinks
        : DEFAULT_PREFERENCES.enableLinks,
    enableLocalLinks:
      typeof input.enableLocalLinks === "boolean"
        ? input.enableLocalLinks
        : DEFAULT_PREFERENCES.enableLocalLinks,
    enablePatchPreview:
      typeof input.enablePatchPreview === "boolean"
        ? input.enablePatchPreview
        : DEFAULT_PREFERENCES.enablePatchPreview,
    enableCompactCommands:
      typeof input.enableCompactCommands === "boolean"
        ? input.enableCompactCommands
        : DEFAULT_PREFERENCES.enableCompactCommands,
    enableLayoutPolish:
      typeof input.enableLayoutPolish === "boolean"
        ? input.enableLayoutPolish
        : DEFAULT_PREFERENCES.enableLayoutPolish,
    enableImagePreview:
      typeof input.enableImagePreview === "boolean"
        ? input.enableImagePreview
        : DEFAULT_PREFERENCES.enableImagePreview,
    enableVideoPreview:
      typeof input.enableVideoPreview === "boolean"
        ? input.enableVideoPreview
        : DEFAULT_PREFERENCES.enableVideoPreview,
    enableTables:
      typeof input.enableTables === "boolean"
        ? input.enableTables
        : DEFAULT_PREFERENCES.enableTables,
    enableInteractions:
      typeof input.enableInteractions === "boolean"
        ? input.enableInteractions
        : DEFAULT_PREFERENCES.enableInteractions,
    ponytailMode: isInTuple(input.ponytailMode, PONYTAIL_MODES)
      ? input.ponytailMode
      : DEFAULT_PREFERENCES.ponytailMode,
    ...(() => {
      let mode: PromptEnhancerMode;
      if (isInTuple(input.promptEnhancerMode, PROMPT_ENHANCER_MODES)) {
        mode = input.promptEnhancerMode;
      } else if (
        typeof input.enablePromptEnhancer === "boolean" ||
        typeof input.promptEnhancerAutoReview === "boolean"
      ) {
        if (input.enablePromptEnhancer === false) mode = "off";
        else if (input.promptEnhancerAutoReview === false) mode = "manual";
        else mode = "auto";
      } else {
        mode = DEFAULT_PREFERENCES.promptEnhancerMode;
      }
      const style: PromptEnhancerStyle = isInTuple(
        input.promptEnhancerStyle,
        PROMPT_ENHANCER_STYLES,
      )
        ? input.promptEnhancerStyle
        : DEFAULT_PREFERENCES.promptEnhancerStyle;
      return {
        promptEnhancerMode: mode,
        promptEnhancerStyle: style,
        enablePromptEnhancer: mode !== "off",
        promptEnhancerAutoReview: mode === "auto",
      };
    })(),
    hideSidebarUsageOutsidePopover:
      typeof input.hideSidebarUsageOutsidePopover === "boolean"
        ? input.hideSidebarUsageOutsidePopover
        : DEFAULT_PREFERENCES.hideSidebarUsageOutsidePopover,
    followupsMode: isInTuple(input.followupsMode, FOLLOWUPS_MODES)
      ? input.followupsMode
      : DEFAULT_PREFERENCES.followupsMode,
    followupsSendMode: isInTuple(input.followupsSendMode, FOLLOWUPS_SEND_MODES)
      ? input.followupsSendMode
      : DEFAULT_PREFERENCES.followupsSendMode,
    followupsCount: clampInt(
      input.followupsCount,
      FOLLOWUPS_COUNT_MIN,
      FOLLOWUPS_COUNT_MAX,
      FOLLOWUPS_COUNT_DEFAULT,
    ),
    followupsHideDetails:
      typeof input.followupsHideDetails === "boolean"
        ? input.followupsHideDetails
        : DEFAULT_PREFERENCES.followupsHideDetails,
    followupsAlwaysExpand:
      typeof input.followupsAlwaysExpand === "boolean"
        ? input.followupsAlwaysExpand
        : DEFAULT_PREFERENCES.followupsAlwaysExpand,
    followupsDirectSend:
      typeof input.followupsDirectSend === "boolean"
        ? input.followupsDirectSend
        : DEFAULT_PREFERENCES.followupsDirectSend,
    soundPack: isInTuple(input.soundPack, SOUND_PACKS)
      ? input.soundPack
      : DEFAULT_PREFERENCES.soundPack,
    soundScope: isInTuple(input.soundScope, SOUND_SCOPES)
      ? input.soundScope
      : DEFAULT_PREFERENCES.soundScope,
    soundVolume: clampInt(
      input.soundVolume,
      SOUND_VOLUME_MIN,
      SOUND_VOLUME_MAX,
      DEFAULT_PREFERENCES.soundVolume,
    ),
    soundDoneSample: clampInt(
      input.soundDoneSample,
      SOUND_SAMPLE_MIN,
      SOUND_SAMPLE_MAX,
      DEFAULT_PREFERENCES.soundDoneSample,
    ),
    soundAttentionSample: clampInt(
      input.soundAttentionSample,
      SOUND_SAMPLE_MIN,
      SOUND_SAMPLE_MAX,
      DEFAULT_PREFERENCES.soundAttentionSample,
    ),
    soundErrorSample: clampInt(
      input.soundErrorSample,
      SOUND_SAMPLE_MIN,
      SOUND_SAMPLE_MAX,
      DEFAULT_PREFERENCES.soundErrorSample,
    ),
    silenceSystemNotifications:
      typeof input.silenceSystemNotifications === "boolean"
        ? input.silenceSystemNotifications
        : DEFAULT_PREFERENCES.silenceSystemNotifications,
    soundOnDone:
      typeof input.soundOnDone === "boolean"
        ? input.soundOnDone
        : DEFAULT_PREFERENCES.soundOnDone,
    soundOnAttention:
      typeof input.soundOnAttention === "boolean"
        ? input.soundOnAttention
        : DEFAULT_PREFERENCES.soundOnAttention,
    soundOnError:
      typeof input.soundOnError === "boolean"
        ? input.soundOnError
        : DEFAULT_PREFERENCES.soundOnError,
    autoCheckUpdates:
      typeof input.autoCheckUpdates === "boolean"
        ? input.autoCheckUpdates
        : DEFAULT_PREFERENCES.autoCheckUpdates,
    setupSyncUrl:
      typeof input.setupSyncUrl === "string"
        ? input.setupSyncUrl.trim().slice(0, 512)
        : DEFAULT_PREFERENCES.setupSyncUrl,
    setupSyncAutoApply:
      typeof input.setupSyncAutoApply === "boolean"
        ? input.setupSyncAutoApply
        : DEFAULT_PREFERENCES.setupSyncAutoApply,
    appliedSetupPackVersion:
      typeof input.appliedSetupPackVersion === "string"
        ? input.appliedSetupPackVersion.trim().slice(0, 64)
        : DEFAULT_PREFERENCES.appliedSetupPackVersion,
  };
}

/**
 * Reconciles `promptEnhancerMode` with legacy `enablePromptEnhancer` and
 * `promptEnhancerAutoReview` booleans so partial patches stay coherent.
 */
export function syncEnhancerModePatch(
  patch: PartialChatPersonaPreferences,
  current: Pick<
    ChatPersonaPreferences,
    "promptEnhancerMode" | "enablePromptEnhancer" | "promptEnhancerAutoReview"
  >,
): PartialChatPersonaPreferences {
  const hasMode = patch.promptEnhancerMode !== undefined;
  const hasLegacy =
    patch.enablePromptEnhancer !== undefined ||
    patch.promptEnhancerAutoReview !== undefined;
  if (!hasMode && !hasLegacy) return patch;

  let mode: PromptEnhancerMode;
  if (hasMode) {
    mode = patch.promptEnhancerMode!;
  } else {
    const enabled = patch.enablePromptEnhancer ?? current.enablePromptEnhancer;
    const autoReview =
      patch.promptEnhancerAutoReview ?? current.promptEnhancerAutoReview;
    mode = !enabled ? "off" : autoReview ? "auto" : "manual";
  }

  return {
    ...patch,
    promptEnhancerMode: mode,
    enablePromptEnhancer: mode !== "off",
    promptEnhancerAutoReview: mode === "auto",
  };
}

/**
 * Returns true when any font size differs from its built-in default.
 */
export function hasCustomFontSizes(
  prefs: Pick<
    ChatPersonaPreferences,
    "chatFontSize" | "codeFontSize" | "sidebarFontSize"
  >,
): boolean {
  return (
    prefs.chatFontSize !== CHAT_FONT_SIZE_DEFAULT ||
    prefs.codeFontSize !== CODE_FONT_SIZE_DEFAULT ||
    prefs.sidebarFontSize !== SIDEBAR_FONT_SIZE_DEFAULT
  );
}

/**
 * Compute harmonious code and sidebar sizes from a single chat font size.
 */
export function deriveBalancedFontSizes(chatSize: number): {
  chatFontSize: number;
  codeFontSize: number;
  sidebarFontSize: number;
} {
  const chatFontSize = clampInt(
    chatSize,
    CHAT_FONT_SIZE_MIN,
    CHAT_FONT_SIZE_MAX,
    CHAT_FONT_SIZE_DEFAULT,
  );
  return {
    chatFontSize,
    codeFontSize: clampInt(
      chatFontSize - 2,
      CODE_FONT_SIZE_MIN,
      CODE_FONT_SIZE_MAX,
      CODE_FONT_SIZE_DEFAULT,
    ),
    sidebarFontSize: clampInt(
      chatFontSize - 1,
      SIDEBAR_FONT_SIZE_MIN,
      SIDEBAR_FONT_SIZE_MAX,
      SIDEBAR_FONT_SIZE_DEFAULT,
    ),
  };
}

/**
 * Compute space-separated CSS opt-out tokens for `data-chat-persona-off`.
 */
export function computeDisabledFeatureTokens(
  prefs: Pick<
    ChatPersonaPreferences,
    | "enableFonts"
    | "enableLayout"
    | "enableAppChrome"
    | "enableProviderBrandColors"
    | "enableLinks"
    | "enableTables"
    | "enableInteractions"
    | "enableLayoutPolish"
    | "hideSidebarUsageOutsidePopover"
  > & {
    followupsHideDetails?: boolean;
    followupsAlwaysExpand?: boolean;
  },
): string {
  const off: string[] = [];
  if (!prefs.enableFonts) off.push("fonts");
  if (!prefs.enableLayout) off.push("layout");
  if (!prefs.enableAppChrome) off.push("chrome");
  if (!prefs.enableProviderBrandColors) off.push("brand-colors");
  if (!prefs.enableLinks) off.push("links");
  if (!prefs.enableTables) off.push("tables");
  if (!prefs.enableInteractions) off.push("interactions");
  if (!prefs.enableLayoutPolish) off.push("polish");
  if (prefs.hideSidebarUsageOutsidePopover === false) off.push("sidebar-clean");
  if (prefs.followupsHideDetails === false) off.push("followups-hide-details");
  if (prefs.followupsAlwaysExpand === false) off.push("followups-expand");
  return off.join(" ");
}

/**
 * Resolve `"follow"` into the concrete synthesized sound pack for the active persona.
 */
export function resolveEffectiveSoundPack(
  prefs: Pick<ChatPersonaPreferences, "preset" | "soundPack">,
): EffectiveSoundPack {
  if (prefs.soundPack !== "follow") return prefs.soundPack;
  if (prefs.preset === "antigravity") return "antigravity";
  if (prefs.preset === "claude") return "claude";
  return "codex";
}

export const SOUND_EVENTS = ["done", "attention", "error"] as const;
export type SoundEventKind = (typeof SOUND_EVENTS)[number];

export const soundEventPayloadSchema = z
  .object({
    kind: z.enum(SOUND_EVENTS),
    threadId: z.string(),
    threadTitle: z.string(),
    at: z.number().finite(),
    nativePlayed: z.boolean().optional(),
  })
  .strict();

export type SoundEventPayload = z.infer<typeof soundEventPayloadSchema>;
