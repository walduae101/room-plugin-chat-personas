import "./app.css";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  definePluginApp,
  experimental_Icon as HostIcon,
  useComposer,
  useRealtime,
  useRoomContext,
  useRpc,
  useSettings,
  type ExperimentalSidebarNavigationIcon,
  type ExperimentalSidebarNavigationItem,
  type ExperimentalSidebarNavigationProps,
  type PluginComposerApi,
} from "@cloudroom-dev/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./server";
import {
  CHAT_DENSITIES,
  CHAT_FONT_SIZE_DEFAULT,
  CHAT_FONT_SIZE_MAX,
  CHAT_FONT_SIZE_MIN,
  CHAT_PERSONAS,
  CODEX_ACCENTS,
  CODEX_ACCENT_LABELS,
  CODE_FONT_SIZE_DEFAULT,
  CODE_FONT_SIZE_MAX,
  CODE_FONT_SIZE_MIN,
  DEFAULT_PREFERENCES,
  DENSITY_LABELS,
  FOLLOWUPS_MODES,
  FOLLOWUPS_MODE_LABELS,
  FOLLOWUPS_SEND_MODES,
  FOLLOWUPS_SEND_MODE_LABELS,
  PERSONA_LABELS,
  PONYTAIL_MODES,
  PONYTAIL_MODE_LABELS,
  PROMPT_ENHANCER_MODES,
  PROMPT_ENHANCER_MODE_LABELS,
  PROMPT_ENHANCER_STYLES,
  PROMPT_ENHANCER_STYLE_LABELS,
  SIDEBAR_FONT_SIZE_DEFAULT,
  SIDEBAR_FONT_SIZE_MAX,
  SIDEBAR_FONT_SIZE_MIN,
  SOUND_PACKS,
  SOUND_PACK_LABELS,
  SOUND_SCOPES,
  SOUND_SCOPE_LABELS,
  SOUND_VOLUME_MAX,
  deriveBalancedFontSizes,
  hasCustomFontSizes,
  normalizePreferences,
  resolveEffectiveSoundPack,
  soundEventPayloadSchema,
  syncEnhancerModePatch,
  type ChatPersona,
  type ChatPersonaPreferences,
  type PartialChatPersonaPreferences,
  type PromptEnhancerMode,
  type PromptEnhancerStyle,
  type SoundEventKind,
} from "./src/shared/preferences";
import {
  ENHANCE_IDLE,
  cancelEnhanceRequest,
  formatChatModelDisplay,
  getActiveEnhanceCaller,
  getEnhanceState,
  openEnhanceQuickControls,
  registerEnhanceCaller,
  registerEnhancePopoverOpener,
  resolveEffectiveEnhancerMode,
  runEnhanceDraft,
  setEnhanceState,
  shouldInterceptEnterForEnhance,
  subscribeEnhanceState,
  undoEnhancedDraft,
  type EnhanceReviewState,
} from "./src/app/prompt-enhancer-ui";
import { mountChatEnhancer, syncRootAttributes } from "./src/app/chat-enhancer";
import {
  FollowupsBanner,
  triggerGenerateFollowupsForComposer,
} from "./src/app/FollowupsBanner";
import { UpdateReadyBar } from "./src/app/UpdateReadyBar";
import {
  activateSidebarPluginPanel,
  partitionSidebarItems,
  readAutosortState,
  readDirectorState,
  registerSidebarNavBridge,
  triggerAutosortFooter,
  triggerDirectorRow,
  type AutosortState,
  type DirectorState,
} from "./src/app/sidebar-nav-bridge";
import {
  playPersonaSound,
  syncSystemNotificationSilencer,
  unlockAudioContext,
} from "./src/app/sounds";
import { CHAT_SOUND_SAMPLES } from "./src/shared/sound-catalog";
import {
  UI_SCALE_DEFAULT,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  UI_SCALE_PRESETS,
  UI_SCALE_STEP,
  mountDeviceUiScale,
  readUiScalePercent,
  subscribeUiScale,
  writeUiScalePercent,
} from "./src/app/ui-scale";

const CHAT_FONT_PRESETS = [13, 14, 15, 16, 18, 20] as const;

/* ── Shared reactive preference store ─────────────────────────────────────── */

let currentPrefs: ChatPersonaPreferences = { ...DEFAULT_PREFERENCES };
let activeThreadId: string | null = null;
const storeListeners = new Set<() => void>();

function notifyStore() {
  for (const listener of storeListeners) listener();
}

function getPrefsSnapshot(): ChatPersonaPreferences {
  return currentPrefs;
}

function subscribePrefs(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function applyPreferences(next: ChatPersonaPreferences) {
  currentPrefs = next;
  if (typeof document !== "undefined") {
    syncRootAttributes(currentPrefs);
  }
  notifyStore();
}

function useSharedPreferences() {
  return useSyncExternalStore(subscribePrefs, getPrefsSnapshot, getPrefsSnapshot);
}

function usePersistPreferences() {
  const rpc = useRpc<typeof rpcContract>();

  return async (patch: PartialChatPersonaPreferences) => {
    const previous = currentPrefs;
    const syncedPatch = syncEnhancerModePatch(patch, previous);
    const optimistic = normalizePreferences({ ...currentPrefs, ...syncedPatch });
    applyPreferences(optimistic);
    try {
      const response = await rpc.call("setPreferences", syncedPatch);
      applyPreferences(normalizePreferences(response.preferences));
    } catch {
      applyPreferences(previous);
      toast.error("Could not save chat persona preference");
    }
  };
}

function useDebouncedPersistPreferences(delayMs = 160) {
  const rpc = useRpc<typeof rpcContract>();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PartialChatPersonaPreferences>({});
  const rollbackRef = useRef<ChatPersonaPreferences | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return (patch: PartialChatPersonaPreferences) => {
    if (rollbackRef.current === null) rollbackRef.current = currentPrefs;
    pendingRef.current = { ...pendingRef.current, ...patch };
    const optimistic = normalizePreferences({ ...currentPrefs, ...patch });
    applyPreferences(optimistic);

    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const batch = pendingRef.current;
      const rollback = rollbackRef.current;
      pendingRef.current = {};
      rollbackRef.current = null;
      rpc
        .call("setPreferences", batch)
        .then((response) => {
          applyPreferences(normalizePreferences(response.preferences));
        })
        .catch(() => {
          if (rollback) applyPreferences(rollback);
          toast.error("Could not save font size preference");
        });
    }, delayMs);
  };
}

/* ── Invisible runtime bridge (settings + realtime + sound playback) ───────── */

function ChatPersonasBridge() {
  const { values, isLoading } = useSettings();
  const { threadId } = useRoomContext();
  const rpc = useRpc<typeof rpcContract>();

  useEffect(() => {
    activeThreadId = threadId ?? null;
  }, [threadId]);

  useEffect(() => {
    if (!isLoading && values) {
      applyPreferences(normalizePreferences(values));
    }
  }, [isLoading, values]);

  useEffect(() => {
    const syncSilencer = (prefs: ChatPersonaPreferences) => {
      const active =
        prefs.silenceSystemNotifications &&
        resolveEffectiveSoundPack(prefs) !== "off" &&
        prefs.soundVolume > 0;
      syncSystemNotificationSilencer(active);
    };
    syncSilencer(currentPrefs);
    const unsub = subscribePrefs(() => syncSilencer(currentPrefs));
    return () => {
      unsub();
      syncSystemNotificationSilencer(false);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    rpc
      .call("getPreferences", null)
      .then((result) => {
        if (!cancelled) {
          applyPreferences(normalizePreferences(result.preferences));
        }
      })
      .catch(() => {
        // Settings hook already covers baseline hydration.
      });
    return () => {
      cancelled = true;
    };
  }, [rpc]);

  useEffect(() => {
    const onGesture = () => unlockAudioContext();
    window.addEventListener("pointerdown", onGesture, { once: true, passive: true });
    window.addEventListener("keydown", onGesture, { once: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
    };
  }, []);

  useRealtime("preferences-changed", (payload) => {
    applyPreferences(normalizePreferences(payload));
  });

  useRealtime("sound-event", (payload) => {
    const parsed = soundEventPayloadSchema.safeParse(payload);
    if (!parsed.success) return;
    playPersonaSound(currentPrefs, parsed.data.kind, {
      threadId: parsed.data.threadId,
      activeThreadId,
      nativePlayed: parsed.data.nativePlayed,
    });
  });

  return <UpdateReadyBar />;
}

function useTestSound() {
  const rpc = useRpc<typeof rpcContract>();

  return async (prefs: ChatPersonaPreferences, kind: SoundEventKind) => {
    unlockAudioContext();
    const pack = resolveEffectiveSoundPack(prefs);
    if (pack === "off" || prefs.soundVolume <= 0) {
      toast.error("Sound is muted or volume is set to 0%");
      return;
    }
    if (pack === "codex-native") {
      try {
        const res = await rpc.call("testSound", { kind });
        if (res.ok && (res.source === "codex" || res.source === "windows")) {
          toast.success(
            res.source === "codex"
              ? "Played native Codex WAV"
              : "Played Windows notification WAV",
          );
          return;
        }
        if (res.source === "off") {
          toast.error("Sound is muted");
          return;
        }
      } catch {
        // Fallback to Web Audio below.
      }
    }
    const played = playPersonaSound(prefs, kind, { force: true });
    if (!played) {
      toast.error("Sound is muted or volume is set to 0%");
    }
  };
}

/* ── Thread Header Switcher ────────────────────────────────────────────────── */

function PersonaHeaderSwitcher() {
  const prefs = useSharedPreferences();
  const persist = usePersistPreferences();
  const persistDebounced = useDebouncedPersistPreferences();
  const testSound = useTestSound();
  const [open, setOpen] = useState(false);

  const effectiveSound = resolveEffectiveSoundPack(prefs);
  const customSized = hasCustomFontSizes(prefs);

  const resetSizes = () => {
    void persist({
      chatFontSize: CHAT_FONT_SIZE_DEFAULT,
      codeFontSize: CODE_FONT_SIZE_DEFAULT,
      sidebarFontSize: SIDEBAR_FONT_SIZE_DEFAULT,
    });
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="cp-header-trigger"
          aria-label={`Chat style: ${PERSONA_LABELS[prefs.preset]}. Click to change.`}
        >
          <span>{PERSONA_LABELS[prefs.preset]}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="cp-popover"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          data-cp-owned="true"
        >
          <div className="cp-popover-section">
            <span className="cp-popover-label">Chat persona</span>
            <div className="cp-persona-grid" role="group" aria-label="Chat persona">
              {CHAT_PERSONAS.map((persona) => (
                <button
                  key={persona}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.preset === persona}
                  onClick={() => void persist({ preset: persona })}
                >
                  {PERSONA_LABELS[persona]}
                </button>
              ))}
            </div>
          </div>

          {prefs.preset === "codex" ? (
            <div className="cp-popover-section">
              <span className="cp-popover-label">Codex accent</span>
              <div className="cp-accent-row" role="group" aria-label="Codex accent">
                {CODEX_ACCENTS.map((accent) => (
                  <button
                    key={accent}
                    type="button"
                    className="cp-seg-btn"
                    aria-pressed={prefs.codexAccent === accent}
                    onClick={() => void persist({ codexAccent: accent })}
                  >
                    {accent === "violet" ? "Violet" : accent === "neutral" ? "Neutral" : "Blue"}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="cp-popover-section">
            <div className="cp-sizer-head">
              <span className="cp-popover-label">Font size</span>
              <div className="cp-sizer-meta">
                <span className="cp-sizer-value">{prefs.chatFontSize}px</span>
                {customSized ? (
                  <button
                    type="button"
                    className="cp-mini-reset"
                    onClick={resetSizes}
                  >
                    Reset
                  </button>
                ) : null}
              </div>
            </div>
            <div className="cp-sizer-row">
              <button
                type="button"
                className="cp-sizer-btn"
                aria-label="Decrease font size"
                disabled={prefs.chatFontSize <= CHAT_FONT_SIZE_MIN}
                onClick={() =>
                  void persist(deriveBalancedFontSizes(prefs.chatFontSize - 1))
                }
              >
                A-
              </button>
              <input
                type="range"
                className="cp-range"
                aria-label="Chat font size"
                min={CHAT_FONT_SIZE_MIN}
                max={CHAT_FONT_SIZE_MAX}
                step={1}
                value={prefs.chatFontSize}
                onChange={(event) =>
                  persistDebounced(
                    deriveBalancedFontSizes(Number(event.target.value)),
                  )
                }
              />
              <button
                type="button"
                className="cp-sizer-btn"
                aria-label="Increase font size"
                disabled={prefs.chatFontSize >= CHAT_FONT_SIZE_MAX}
                onClick={() =>
                  void persist(deriveBalancedFontSizes(prefs.chatFontSize + 1))
                }
              >
                A+
              </button>
            </div>
          </div>

          <div className="cp-popover-section">
            <span className="cp-popover-label">Density</span>
            <div className="cp-segmented" role="group" aria-label="Message density">
              {CHAT_DENSITIES.map((density) => (
                <button
                  key={density}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.density === density}
                  onClick={() => void persist({ density })}
                >
                  {DENSITY_LABELS[density]}
                </button>
              ))}
            </div>
          </div>

          <div className="cp-popover-section">
            <span className="cp-popover-label">Ponytail (built-in)</span>
            <div className="cp-ponytail-grid" role="group" aria-label="Ponytail mode">
              {PONYTAIL_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.ponytailMode === mode}
                  onClick={() => void persist({ ponytailMode: mode })}
                >
                  {mode === "full" ? "Full" : PONYTAIL_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          </div>

          <div className="cp-popover-section">
            <span className="cp-popover-label">Prompt enhancer</span>
            <div className="cp-enhancer-mode-grid" role="group" aria-label="Prompt enhancer mode">
              {PROMPT_ENHANCER_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={resolveEffectiveEnhancerMode(prefs) === mode}
                  onClick={() => void persist({ promptEnhancerMode: mode })}
                >
                  {PROMPT_ENHANCER_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          </div>

          <div className="cp-popover-section">
            <span className="cp-popover-label">Follow-ups</span>
            <div className="cp-enhancer-mode-grid" role="group" aria-label="Follow-ups mode">
              {FOLLOWUPS_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.followupsMode === mode}
                  onClick={() => void persist({ followupsMode: mode })}
                >
                  {FOLLOWUPS_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          </div>

          <div className="cp-popover-row">
            <span className="cp-popover-label">Full app UI</span>
            <button
              type="button"
              role="switch"
              className="cp-switch"
              aria-checked={prefs.enableAppChrome}
              aria-label="Full app UI"
              onClick={() => void persist({ enableAppChrome: !prefs.enableAppChrome })}
            >
              {prefs.enableAppChrome ? "On" : "Off"}
            </button>
          </div>

          <div className="cp-popover-row">
            <span className="cp-popover-label">
              Sound ({SOUND_PACK_LABELS[prefs.soundPack]})
            </span>
            <div className="cp-video-actions">
              <button
                type="button"
                className="cp-chip-btn"
                aria-pressed={effectiveSound !== "off"}
                onClick={() => {
                  unlockAudioContext();
                  void persist({
                    soundPack: effectiveSound === "off" ? "studio" : "off",
                  });
                }}
              >
                {effectiveSound === "off" ? "Muted" : "On"}
              </button>
              <button
                type="button"
                className="cp-chip-btn"
                onClick={() => void testSound(prefs, "done")}
              >
                Test
              </button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/* ── Settings Studio ───────────────────────────────────────────────────────── */

const FEATURE_TOGGLES: Array<{
  key: keyof Pick<
    ChatPersonaPreferences,
    | "enableFonts"
    | "enableLayout"
    | "enableAppChrome"
    | "enableProviderBrandColors"
    | "enableLinks"
    | "enableLocalLinks"
    | "enablePatchPreview"
    | "enableCompactCommands"
    | "enableLayoutPolish"
    | "enableImagePreview"
    | "enableVideoPreview"
    | "enableTables"
    | "enableInteractions"
    | "hideSidebarUsageOutsidePopover"
  >;
  title: string;
  description: string;
}> = [
  {
    key: "enableFonts",
    title: "Fonts and typography",
    description: "Persona font stacks with Arabic RTL and Western 0-9 numerals.",
  },
  {
    key: "enableLayout",
    title: "Layout and bubbles",
    description: "Column widths, user bubbles, composer, RTL lists, and spacing.",
  },
  {
    key: "enableAppChrome",
    title: "Full app UI (menus, buttons, controls)",
    description: "Sidebar, menus, buttons, inputs, tabs, dialogs, banners, and toasts.",
  },
  {
    key: "enableProviderBrandColors",
    title: "Provider brand colors",
    description: "Tint Claude, Codex, Pi, Hermes, and OpenCode logo marks using palette-fitted OKLCH hues.",
  },
  {
    key: "enableLinks",
    title: "Link styling",
    description: "Preset colors, underlines, and local file link chips.",
  },
  {
    key: "enableLocalLinks",
    title: "Local file links",
    description: "Open or reveal Windows, macOS, and Linux local paths safely.",
  },
  {
    key: "enablePatchPreview",
    title: "Patch, diff, and folder preview",
    description: "Preview .patch/.diff, Git uncommitted diffs, line-numbered text, PDFs, audio, and folders in chat with a right-click menu.",
  },
  {
    key: "enableCompactCommands",
    title: "Compact running commands",
    description: "Keep running command groups folded once while preserving counts and approval requests.",
  },
  {
    key: "enableLayoutPolish",
    title: "Compact Recap & pinned Homepage",
    description: "Single-row collapsible Recap toggle, pinned Homepage composer, and hidden one-click scan cards.",
  },
  {
    key: "enableImagePreview",
    title: "Image preview",
    description: "Inline thumbnails, smart multi-image grids, and Lightbox.",
  },
  {
    key: "enableVideoPreview",
    title: "Video preview",
    description: "Inline video players with HTTP 206 seeking and expand modal.",
  },
  {
    key: "enableTables",
    title: "Enhanced tables",
    description: "Preset tables with Copy MD, Copy CSV, and Expand view.",
  },
  {
    key: "enableInteractions",
    title: "Micro-interactions",
    description: "Tactile hover and press feedback honoring reduced motion.",
  },
  {
    key: "hideSidebarUsageOutsidePopover",
    title: "Hide sidebar credits outside Provider Usage",
    description: "Keep Cloudroom credits and ChatGPT/Codex usage inside the Provider Usage popover only.",
  },
];

const PERSONA_NOTES: Record<ChatPersona, string> = {
  codex: "Charcoal #181818 canvas, #1c1c1c sidebar, violet/neutral accents, flat hairline tables.",
  antigravity: "Deep OLED #070709 canvas, #111115 sidebar and header, 20px bubbles, blue circular send.",
  claude: "Stone surfaces, terracotta actions, serif prose, 760px column, framed tables.",
  default: "Cloudroom native chrome and layout with optional font sizing, media, and sounds.",
};

function DeviceUiScaleControls() {
  const [percent, setPercent] = useState(readUiScalePercent);

  useEffect(() => {
    return subscribeUiScale(() => setPercent(readUiScalePercent()));
  }, []);

  const updateScale = (next: number) => {
    setPercent(writeUiScalePercent(next));
  };

  return (
    <div className="cp-field cp-ui-scale-block">
      <div className="cp-sizer-head">
        <label htmlFor="cp-ui-scale-range">Device UI scale (this device only)</label>
        <div className="cp-sizer-meta">
          <span className="cp-sizer-value">{percent}%</span>
          {percent !== UI_SCALE_DEFAULT ? (
            <button
              type="button"
              className="cp-mini-reset"
              onClick={() => updateScale(UI_SCALE_DEFAULT)}
            >
              Reset
            </button>
          ) : null}
        </div>
      </div>
      <div className="cp-sizer-row">
        <button
          type="button"
          className="cp-sizer-btn"
          aria-label="Decrease UI scale"
          disabled={percent <= UI_SCALE_MIN}
          onClick={() => updateScale(percent - UI_SCALE_STEP)}
        >
          -
        </button>
        <input
          id="cp-ui-scale-range"
          type="range"
          className="cp-range"
          min={UI_SCALE_MIN}
          max={UI_SCALE_MAX}
          step={UI_SCALE_STEP}
          value={percent}
          onChange={(event) => updateScale(Number(event.target.value))}
        />
        <button
          type="button"
          className="cp-sizer-btn"
          aria-label="Increase UI scale"
          disabled={percent >= UI_SCALE_MAX}
          onClick={() => updateScale(percent + UI_SCALE_STEP)}
        >
          +
        </button>
      </div>
      <div className="cp-preset-chips" role="group" aria-label="UI scale presets">
        {UI_SCALE_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className="cp-seg-btn"
            aria-pressed={percent === preset}
            onClick={() => updateScale(preset)}
          >
            {preset}%
          </button>
        ))}
      </div>
      <span className="cp-toggle-desc">
        Saved in localStorage on this browser/device only (key: bb-plugin-ui-scale:percent). Scales all rem-based layout and text.
      </span>
    </div>
  );
}

function PersonaSettingsStudio() {
  const rpc = useRpc<typeof rpcContract>();
  const prefs = useSharedPreferences();
  const persist = usePersistPreferences();
  const persistDebounced = useDebouncedPersistPreferences();
  const testSound = useTestSound();

  const triggerTest = (kind: SoundEventKind) => {
    void testSound(prefs, kind);
  };

  const resetSizes = () => {
    void persist({
      chatFontSize: CHAT_FONT_SIZE_DEFAULT,
      codeFontSize: CODE_FONT_SIZE_DEFAULT,
      sidebarFontSize: SIDEBAR_FONT_SIZE_DEFAULT,
    });
  };

  return (
    <div className="cp-studio">
      <div className="cp-studio-group">
        <h3 className="cp-studio-heading">Chat persona</h3>
        <div className="cp-swatch-grid">
          {CHAT_PERSONAS.map((persona) => {
            const active = prefs.preset === persona;
            return (
              <button
                key={persona}
                type="button"
                className="cp-swatch"
                data-preview-preset={persona}
                aria-pressed={active}
                onClick={() => void persist({ preset: persona })}
              >
                <div className="cp-swatch-head">
                  <span>{PERSONA_LABELS[persona]}</span>
                  <span className="cp-swatch-state">
                    {active ? "Active" : "Select"}
                  </span>
                </div>
                <div className="cp-swatch-preview" aria-hidden="true">
                  <div className="cp-mini-chrome">
                    <span className="cp-mini-menu-pill">Menu</span>
                    <span className="cp-mini-primary-btn">Action</span>
                  </div>
                  <div className="cp-mini-bubble">Preview message</div>
                  <div className="cp-mini-line">
                    <span className="cp-mini-link">file.ts:42</span>
                    <code>const ok = true</code>
                  </div>
                  <div className="cp-mini-table">
                    <span>Column</span>
                    <span>Value</span>
                    <span>Rows</span>
                    <span>12</span>
                  </div>
                </div>
                <span className="cp-toggle-desc">{PERSONA_NOTES[persona]}</span>
              </button>
            );
          })}
        </div>

        <div className="cp-field">
          <span className="cp-popover-label">Codex accent</span>
          <div className="cp-accent-row" role="group" aria-label="Codex accent">
            {CODEX_ACCENTS.map((accent) => (
              <button
                key={accent}
                type="button"
                className="cp-seg-btn"
                aria-pressed={prefs.codexAccent === accent}
                onClick={() => void persist({ codexAccent: accent })}
              >
                {CODEX_ACCENT_LABELS[accent]}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="cp-studio-group">
        <div className="cp-sizer-head">
          <h3 className="cp-studio-heading">Font sizer</h3>
          <button
            type="button"
            className="cp-chip-btn"
            disabled={!hasCustomFontSizes(prefs)}
            onClick={resetSizes}
          >
            Reset font sizes
          </button>
        </div>
        <div className="cp-sound-panel">
          <div className="cp-field">
            <div className="cp-sizer-head">
              <label htmlFor="cp-chat-font-size">Chat text size</label>
              <span className="cp-sizer-value">{prefs.chatFontSize}px</span>
            </div>
            <div className="cp-sizer-row">
              <button
                type="button"
                className="cp-sizer-btn"
                aria-label="Decrease chat font size"
                disabled={prefs.chatFontSize <= CHAT_FONT_SIZE_MIN}
                onClick={() =>
                  void persist({ chatFontSize: prefs.chatFontSize - 1 })
                }
              >
                A-
              </button>
              <input
                id="cp-chat-font-size"
                type="range"
                className="cp-range"
                min={CHAT_FONT_SIZE_MIN}
                max={CHAT_FONT_SIZE_MAX}
                step={1}
                value={prefs.chatFontSize}
                onChange={(event) =>
                  persistDebounced({ chatFontSize: Number(event.target.value) })
                }
              />
              <button
                type="button"
                className="cp-sizer-btn"
                aria-label="Increase chat font size"
                disabled={prefs.chatFontSize >= CHAT_FONT_SIZE_MAX}
                onClick={() =>
                  void persist({ chatFontSize: prefs.chatFontSize + 1 })
                }
              >
                A+
              </button>
            </div>
            <div className="cp-preset-chips" role="group" aria-label="Chat font presets">
              {CHAT_FONT_PRESETS.map((size) => (
                <button
                  key={size}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.chatFontSize === size}
                  onClick={() => void persist(deriveBalancedFontSizes(size))}
                >
                  {size}px
                </button>
              ))}
            </div>
          </div>

          <div className="cp-control-grid">
            <div className="cp-field">
              <div className="cp-sizer-head">
                <label htmlFor="cp-code-font-size">Code text size</label>
                <span className="cp-sizer-value">{prefs.codeFontSize}px</span>
              </div>
              <div className="cp-sizer-row">
                <button
                  type="button"
                  className="cp-sizer-btn"
                  aria-label="Decrease code font size"
                  disabled={prefs.codeFontSize <= CODE_FONT_SIZE_MIN}
                  onClick={() =>
                    void persist({ codeFontSize: prefs.codeFontSize - 1 })
                  }
                >
                  -
                </button>
                <input
                  id="cp-code-font-size"
                  type="range"
                  className="cp-range"
                  min={CODE_FONT_SIZE_MIN}
                  max={CODE_FONT_SIZE_MAX}
                  step={1}
                  value={prefs.codeFontSize}
                  onChange={(event) =>
                    persistDebounced({ codeFontSize: Number(event.target.value) })
                  }
                />
                <button
                  type="button"
                  className="cp-sizer-btn"
                  aria-label="Increase code font size"
                  disabled={prefs.codeFontSize >= CODE_FONT_SIZE_MAX}
                  onClick={() =>
                    void persist({ codeFontSize: prefs.codeFontSize + 1 })
                  }
                >
                  +
                </button>
              </div>
            </div>

            <div className="cp-field">
              <div className="cp-sizer-head">
                <label htmlFor="cp-sidebar-font-size">Sidebar &amp; UI text size</label>
                <span className="cp-sizer-value">{prefs.sidebarFontSize}px</span>
              </div>
              <div className="cp-sizer-row">
                <button
                  type="button"
                  className="cp-sizer-btn"
                  aria-label="Decrease sidebar font size"
                  disabled={prefs.sidebarFontSize <= SIDEBAR_FONT_SIZE_MIN}
                  onClick={() =>
                    void persist({ sidebarFontSize: prefs.sidebarFontSize - 1 })
                  }
                >
                  -
                </button>
                <input
                  id="cp-sidebar-font-size"
                  type="range"
                  className="cp-range"
                  min={SIDEBAR_FONT_SIZE_MIN}
                  max={SIDEBAR_FONT_SIZE_MAX}
                  step={1}
                  value={prefs.sidebarFontSize}
                  onChange={(event) =>
                    persistDebounced({
                      sidebarFontSize: Number(event.target.value),
                    })
                  }
                />
                <button
                  type="button"
                  className="cp-sizer-btn"
                  aria-label="Increase sidebar font size"
                  disabled={prefs.sidebarFontSize >= SIDEBAR_FONT_SIZE_MAX}
                  onClick={() =>
                    void persist({ sidebarFontSize: prefs.sidebarFontSize + 1 })
                  }
                >
                  +
                </button>
              </div>
            </div>
          </div>

          <div className="cp-live-preview" dir="auto">
            <span>
              Preview ({prefs.chatFontSize}px chat / {prefs.codeFontSize}px code /{" "}
              {prefs.sidebarFontSize}px sidebar): <code>const ready = true;</code>
            </span>
            <span dir="rtl">
              معاينة عربية واضحة بأرقام غربية 0123456789 ومحاذاة RTL متقنة.
            </span>
          </div>

          <DeviceUiScaleControls />
        </div>
      </div>

      <div className="cp-studio-group">
        <h3 className="cp-studio-heading">Prompt enhancer</h3>
        <div className="cp-field">
          <span className="cp-popover-label">Mode</span>
          <div className="cp-enhancer-mode-grid" role="group" aria-label="Prompt enhancer mode">
            {PROMPT_ENHANCER_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                className="cp-seg-btn"
                aria-pressed={resolveEffectiveEnhancerMode(prefs) === mode}
                onClick={() => void persist({ promptEnhancerMode: mode })}
              >
                {PROMPT_ENHANCER_MODE_LABELS[mode]}
              </button>
            ))}
          </div>
        </div>
        <div className="cp-field">
          <span className="cp-popover-label">Style</span>
          <div className="cp-enhancer-mode-grid" role="group" aria-label="Prompt enhancer style">
            {PROMPT_ENHANCER_STYLES.map((style) => (
              <button
                key={style}
                type="button"
                className="cp-seg-btn"
                aria-pressed={prefs.promptEnhancerStyle === style}
                onClick={() => void persist({ promptEnhancerStyle: style })}
              >
                {PROMPT_ENHANCER_STYLE_LABELS[style]}
              </button>
            ))}
          </div>
        </div>
        <span className="cp-toggle-desc">
          Always uses the exact model selected in the chat. Auto enhances 3+ word drafts on Enter (Ctrl+Enter sends raw); Manual enhances on sparkle click or Alt+E.
        </span>
      </div>

      <div className="cp-studio-group">
        <h3 className="cp-studio-heading">Follow-ups (built-in)</h3>
        <div className="cp-field">
          <span className="cp-popover-label">Mode</span>
          <div className="cp-enhancer-mode-grid" role="group" aria-label="Follow-ups mode">
            {FOLLOWUPS_MODES.map((m) => (
              <button
                key={m}
                type="button"
                className="cp-seg-btn"
                aria-pressed={prefs.followupsMode === m}
                onClick={() => void persist({ followupsMode: m })}
              >
                {FOLLOWUPS_MODE_LABELS[m]}
              </button>
            ))}
          </div>
        </div>
        <div className="cp-field">
          <span className="cp-popover-label">On click</span>
          <div className="cp-fu-sendmode-grid" role="group" aria-label="Follow-ups click behavior">
            {FOLLOWUPS_SEND_MODES.map((sm) => (
              <button
                key={sm}
                type="button"
                className="cp-seg-btn"
                aria-pressed={prefs.followupsSendMode === sm}
                onClick={() => void persist({ followupsSendMode: sm })}
              >
                {FOLLOWUPS_SEND_MODE_LABELS[sm]}
              </button>
            ))}
          </div>
        </div>
        <div className="cp-field">
          <span className="cp-popover-label">Suggestions count</span>
          <div className="cp-fu-count-grid" role="group" aria-label="Follow-ups count">
            {([2, 3, 4, 5] as const).map((n) => (
              <button
                key={n}
                type="button"
                className="cp-seg-btn"
                aria-pressed={prefs.followupsCount === n}
                onClick={() => void persist({ followupsCount: n })}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
        <span className="cp-toggle-desc">
          Uses the exact model selected in the chat to draft and enhance options, and sends directly to the thread without writing in the chat box (Shift+Click edits first). Shortcut: Alt+F.
        </span>
      </div>

      <div className="cp-studio-group">
        <h3 className="cp-studio-heading">Ponytail mode (built-in)</h3>
        <div className="cp-ponytail-grid" role="group" aria-label="Ponytail mode">
          {PONYTAIL_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className="cp-seg-btn"
              aria-pressed={prefs.ponytailMode === mode}
              onClick={() => void persist({ ponytailMode: mode })}
            >
              {PONYTAIL_MODE_LABELS[mode]}
            </button>
          ))}
        </div>
        <span className="cp-toggle-desc">
          Default is Full. Applied automatically to agent sessions and mirrored to ponytail config.json.
        </span>
      </div>

      <div className="cp-studio-group">
        <h3 className="cp-studio-heading">Modules</h3>
        <div className="cp-toggle-list">
          {FEATURE_TOGGLES.map((item) => {
            const checked = prefs[item.key];
            return (
              <div key={item.key} className="cp-toggle-row">
                <div className="cp-toggle-copy">
                  <span className="cp-toggle-title">{item.title}</span>
                  <span className="cp-toggle-desc">{item.description}</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  className="cp-switch"
                  aria-checked={checked}
                  aria-label={item.title}
                  onClick={() => void persist({ [item.key]: !checked })}
                >
                  {checked ? "On" : "Off"}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="cp-studio-group">
        <h3 className="cp-studio-heading">Notification sounds</h3>
        <div className="cp-sound-panel">
          <div className="cp-control-grid">
            <div className="cp-field">
              <label htmlFor="cp-sound-pack">Sound pack</label>
              <select
                id="cp-sound-pack"
                className="cp-select"
                value={prefs.soundPack}
                onChange={(event) =>
                  void persist({
                    soundPack: event.target.value as ChatPersonaPreferences["soundPack"],
                  })
                }
              >
                {SOUND_PACKS.map((pack) => (
                  <option key={pack} value={pack}>
                    {SOUND_PACK_LABELS[pack]}
                  </option>
                ))}
              </select>
            </div>

            <div className="cp-field">
              <label htmlFor="cp-sound-scope">Play when</label>
              <select
                id="cp-sound-scope"
                className="cp-select"
                value={prefs.soundScope}
                onChange={(event) =>
                  void persist({
                    soundScope: event.target.value as ChatPersonaPreferences["soundScope"],
                  })
                }
              >
                {SOUND_SCOPES.map((scope) => (
                  <option key={scope} value={scope}>
                    {SOUND_SCOPE_LABELS[scope]}
                  </option>
                ))}
              </select>
            </div>

            <div className="cp-field">
              <label htmlFor="cp-sound-volume">Volume ({prefs.soundVolume}%)</label>
              <input
                id="cp-sound-volume"
                type="range"
                className="cp-range"
                min={0}
                max={SOUND_VOLUME_MAX}
                step={5}
                value={prefs.soundVolume}
                onChange={(event) =>
                  void persist({ soundVolume: Number(event.target.value) })
                }
              />
            </div>
          </div>

          <div className="cp-toggle-list">
            <div className="cp-toggle-row">
              <div className="cp-toggle-copy">
                <span className="cp-toggle-title">
                  Silence duplicate Windows/OS notification sound
                </span>
                <span className="cp-toggle-desc">
                  Keeps desktop visual banners and phone push active while forcing silent: true so only one loud chime plays.
                </span>
              </div>
              <button
                type="button"
                role="switch"
                className="cp-switch"
                aria-checked={prefs.silenceSystemNotifications}
                aria-label="Silence duplicate Windows/OS notification sound"
                onClick={() =>
                  void persist({
                    silenceSystemNotifications: !prefs.silenceSystemNotifications,
                  })
                }
              >
                {prefs.silenceSystemNotifications ? "On" : "Off"}
              </button>
            </div>

            {(
              [
                [
                  "soundOnDone",
                  "soundDoneSample",
                  "done",
                  "Turn complete",
                  "Play when a thread becomes idle.",
                ],
                [
                  "soundOnAttention",
                  "soundAttentionSample",
                  "attention",
                  "Attention required",
                  "Play on questions or approvals.",
                ],
                [
                  "soundOnError",
                  "soundErrorSample",
                  "error",
                  "Failure",
                  "Play when a turn or thread fails.",
                ],
              ] as const
            ).map(([toggleKey, sampleKey, eventKind, title, desc]) => (
              <div key={toggleKey} className="cp-sound-event-card">
                <div className="cp-toggle-row">
                  <div className="cp-toggle-copy">
                    <span className="cp-toggle-title">{title}</span>
                    <span className="cp-toggle-desc">{desc}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    className="cp-switch"
                    aria-checked={prefs[toggleKey]}
                    aria-label={title}
                    onClick={() => void persist({ [toggleKey]: !prefs[toggleKey] })}
                  >
                    {prefs[toggleKey] ? "On" : "Off"}
                  </button>
                </div>
                <div className="cp-sound-sample-row">
                  <select
                    className="cp-select"
                    aria-label={`${title} sound sample`}
                    value={prefs[sampleKey]}
                    onChange={(event) => {
                      const nextId = Number(event.target.value);
                      const nextPack =
                        prefs.soundPack === "follow" ? "studio" : prefs.soundPack;
                      const nextPrefs = {
                        ...prefs,
                        soundPack: nextPack,
                        [sampleKey]: nextId,
                      };
                      unlockAudioContext();
                      void persist({
                        soundPack: nextPack,
                        [sampleKey]: nextId,
                      });
                      playPersonaSound(nextPrefs, eventKind, {
                        force: true,
                        sampleId: nextId,
                      });
                    }}
                  >
                    {CHAT_SOUND_SAMPLES[eventKind].map((sample) => (
                      <option key={sample.id} value={sample.id}>
                        #{sample.id} — {sample.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="cp-chip-btn"
                    onClick={() => triggerTest(eventKind)}
                  >
                    ▶ Test
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Auto-Updates & Exact Setup Sync */}
      <div className="cp-studio-section">
        <div className="cp-studio-card">
          <div className="cp-studio-header-row">
            <div>
              <h3 className="cp-studio-heading">Auto-Updates &amp; Setup Sync</h3>
              <p className="cp-studio-sub">
                Checks GitHub releases every 30 minutes and shows a top Update ready bar without removing plugins or data.
              </p>
            </div>
            <button
              type="button"
              className="cp-chip-btn"
              onClick={() => {
                void rpc
                  .call("checkUpdatesNow", null)
                  .then((res) => {
                    if (res.hasUpdates) {
                      toast.success(
                        `Update ready (${res.plugins.length} plugin(s)${res.setupPack ? ` + setup v${res.setupPack.toVersion}` : ""})`,
                      );
                    } else {
                      toast.success("All plugins and setup pack are up to date");
                    }
                  })
                  .catch(() => toast.error("Could not check for updates"));
              }}
            >
              Check for updates
            </button>
          </div>

          <div className="cp-toggle-list">
            <div className="cp-toggle-row">
              <div className="cp-toggle-copy">
                <span className="cp-toggle-title">Auto-check GitHub updates</span>
                <span className="cp-toggle-desc">
                  Periodically check for newer compatible plugin releases and setup pack versions.
                </span>
              </div>
              <button
                type="button"
                role="switch"
                className="cp-switch"
                aria-checked={prefs.autoCheckUpdates}
                aria-label="Auto-check GitHub updates"
                onClick={() => void persist({ autoCheckUpdates: !prefs.autoCheckUpdates })}
              >
                {prefs.autoCheckUpdates ? "On" : "Off"}
              </button>
            </div>

            <div className="cp-toggle-row">
              <div className="cp-toggle-copy">
                <span className="cp-toggle-title">Auto-sync settings from setup pack</span>
                <span className="cp-toggle-desc">
                  When clicking Update now, apply safe non-destructive settings deltas from the manifest URL below.
                </span>
              </div>
              <button
                type="button"
                role="switch"
                className="cp-switch"
                aria-checked={prefs.setupSyncAutoApply}
                aria-label="Auto-sync settings from setup pack"
                onClick={() => void persist({ setupSyncAutoApply: !prefs.setupSyncAutoApply })}
              >
                {prefs.setupSyncAutoApply ? "On" : "Off"}
              </button>
            </div>

            <div className="cp-sync-url-row">
              <label htmlFor="cp-setup-sync-url" className="cp-toggle-title">
                Setup pack manifest URL (GitHub HTTPS)
              </label>
              <input
                id="cp-setup-sync-url"
                type="url"
                className="cp-sync-url-input"
                placeholder="https://raw.githubusercontent.com/walduae101/cloudroom-exact-setup/main/setup-manifest.json"
                value={prefs.setupSyncUrl}
                onChange={(event) => persistDebounced({ setupSyncUrl: event.target.value })}
              />
              {prefs.appliedSetupPackVersion ? (
                <span className="cp-sync-version-badge">
                  Applied pack: v{prefs.appliedSetupPackVersion}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Compact Sidebar Navigation (merged from compact-nav) ───────────────── */

function NavGlyph({ icon }: { icon: ExperimentalSidebarNavigationIcon }) {
  if (icon.kind === "host") {
    switch (icon.name) {
      case "new-thread":
        return (
          <svg
            viewBox="0 0 24 24"
            className="compact-nav-icon"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4Z" />
          </svg>
        );
      case "search":
        return (
          <svg
            viewBox="0 0 24 24"
            className="compact-nav-icon"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
        );
      case "extensions":
        return (
          <svg
            viewBox="0 0 24 24"
            className="compact-nav-icon"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect width="7" height="7" x="3" y="3" rx="1" />
            <rect width="7" height="7" x="14" y="3" rx="1" />
            <rect width="7" height="7" x="14" y="14" rx="1" />
            <rect width="7" height="7" x="3" y="14" rx="1" />
          </svg>
        );
      default:
        return (
          <HostIcon
            name={icon.name}
            fallback="LayoutGrid"
            className="compact-nav-icon"
            aria-hidden="true"
          />
        );
    }
  }

  if (icon.icon && /^(?:\/|https?:|data:)/i.test(icon.icon)) {
    const cssUrl = `url("${icon.icon.replace(/["\\()]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}")`;
    return (
      <span
        className="compact-nav-icon compact-nav-icon-mask"
        style={{ WebkitMaskImage: cssUrl, maskImage: cssUrl }}
        aria-hidden="true"
      />
    );
  }

  return (
    <HostIcon
      name={icon.icon || "Blocks"}
      fallback="Zap"
      className="compact-nav-icon"
      aria-hidden="true"
    />
  );
}

/* ── Antigravity + Codex Inspired Sidebar Navigation ────────────────────── */

function SidebarGlyph({ kind }: { kind: "sort" | "search" | "plus" | "plugins" | "skills" | "command-center" | "director" | "more" }) {
  const base = {
    viewBox: "0 0 24 24",
    className: "cp-side-glyph",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (kind) {
    case "sort":
      return (
        <svg {...base}>
          <path d="M3 6h18" />
          <path d="M6 12h12" />
          <path d="M10 18h4" />
        </svg>
      );
    case "search":
      return (
        <svg {...base}>
          <circle cx="11" cy="11" r="7.5" />
          <path d="m20.5 20.5-4.1-4.1" />
        </svg>
      );
    case "plus":
      return (
        <svg {...base}>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
      );
    case "plugins":
      return (
        <svg {...base}>
          <rect width="7" height="7" x="3" y="3" rx="1.5" />
          <rect width="7" height="7" x="14" y="3" rx="1.5" />
          <rect width="7" height="7" x="3" y="14" rx="1.5" />
          <path d="M17.5 14v7" />
          <path d="M14 17.5h7" />
        </svg>
      );
    case "skills":
      return (
        <svg {...base}>
          <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
        </svg>
      );
    case "command-center":
      return (
        <svg {...base}>
          <circle cx="12" cy="12" r="9" />
          <polygon points="10.2,10.2 15.8,8.2 13.8,13.8 8.2,15.8" fill="currentColor" stroke="none" />
        </svg>
      );
    case "director":
      return (
        <svg {...base}>
          <path d="m12 3 8.5 4.5L12 12 3.5 7.5 12 3Z" />
          <path d="m3.5 12 8.5 4.5 8.5-4.5" />
          <path d="m3.5 16.5 8.5 4.5 8.5-4.5" />
        </svg>
      );
    case "more":
      return (
        <svg {...base}>
          <circle cx="6.5" cy="6.5" r="2" />
          <circle cx="17.5" cy="6.5" r="2" />
          <circle cx="6.5" cy="17.5" r="2" />
          <circle cx="17.5" cy="17.5" r="2" />
        </svg>
      );
  }
}

function SidebarNavRow({
  item,
  iconKind,
  labelOverride,
  active,
  className,
  onActivate,
}: {
  item: ExperimentalSidebarNavigationItem;
  iconKind?: "plus" | "plugins" | "skills" | "command-center";
  labelOverride?: string;
  active: boolean;
  className: string;
  onActivate: ExperimentalSidebarNavigationProps["experimental_activate"];
}) {
  const label = labelOverride ?? item.label;
  return (
    <button
      type="button"
      className={className}
      title={item.shortcut ? `${label} (${item.shortcut.label})` : label}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      aria-keyshortcuts={item.shortcut?.ariaKeyShortcuts}
      disabled={item.isDisabled}
      {...item.experimental_splitProps}
      onClick={(event) =>
        onActivate(item.id, { openInSplit: event.metaKey || event.ctrlKey })
      }
      onAuxClick={(event) => {
        if (event.button === 1 && !item.isDisabled) {
          event.preventDefault();
          onActivate(item.id, { openInSplit: true });
        }
      }}
    >
      {iconKind ? <SidebarGlyph kind={iconKind} /> : <NavGlyph icon={item.icon} />}
      <span className="cp-side-label">{label}</span>
    </button>
  );
}

function CompactNavigation({
  items,
  activeItemId,
  isCompactViewport,
  experimental_activate,
}: ExperimentalSidebarNavigationProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [autosort, setAutosort] = useState<AutosortState>(() => ({
    present: false,
    expanded: false,
  }));
  const [director, setDirector] = useState<DirectorState>(() => ({
    present: false,
    active: false,
    working: false,
    badge: null,
  }));

  useEffect(() => {
    return registerSidebarNavBridge(items, experimental_activate);
  }, [items, experimental_activate]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.setAttribute("data-cp-sidebar-nav", "modern");

    const sync = () => {
      const nextAuto = readAutosortState(document);
      setAutosort((prev) =>
        prev.present === nextAuto.present && prev.expanded === nextAuto.expanded
          ? prev
          : nextAuto,
      );
      const nextDir = readDirectorState(document);
      setDirector((prev) =>
        prev.present === nextDir.present &&
        prev.active === nextDir.active &&
        prev.working === nextDir.working &&
        prev.badge === nextDir.badge
          ? prev
          : nextDir,
      );
    };

    sync();
    const timer = window.setInterval(sync, 900);
    const observer = new MutationObserver(() => sync());
    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-expanded", "aria-current", "class", "data-director-thread-id"],
      });
    }

    return () => {
      window.clearInterval(timer);
      observer.disconnect();
      root.removeAttribute("data-cp-sidebar-nav");
    };
  }, []);

  const groups = partitionSidebarItems(items);
  const moreActive = groups.moreItems.some((item) => item.id === activeItemId);
  const navCls = isCompactViewport ? "cp-side-nav cp-side-compact" : "cp-side-nav";

  return (
    <nav className={navCls} aria-label="Sidebar navigation">
      {/* Top Row: Cloudroom. logo + Project Autosort + Search */}
      <div className="cp-side-top">
        <span className="cp-side-brand" aria-label="Cloudroom">
          <span>Cloudroom</span>
          <span className="cp-side-brand-dot" aria-hidden="true" />
        </span>

        <div className="cp-side-top-actions">
          <button
            type="button"
            className="cp-side-icon-btn"
            aria-label="Project Autosort"
            title="Project Autosort"
            aria-expanded={autosort.present ? autosort.expanded : undefined}
            onClick={() => {
              if (!triggerAutosortFooter(document)) {
                toast.info("Enable Project Autosort to sort projects");
              }
            }}
          >
            <SidebarGlyph kind="sort" />
          </button>

          {groups.search ? (
            <button
              type="button"
              className="cp-side-icon-btn"
              aria-label={groups.search.label}
              title={
                groups.search.shortcut
                  ? `${groups.search.label} (${groups.search.shortcut.label})`
                  : groups.search.label
              }
              aria-current={groups.search.id === activeItemId ? "page" : undefined}
              aria-keyshortcuts={groups.search.shortcut?.ariaKeyShortcuts}
              disabled={groups.search.isDisabled}
              onClick={(event) =>
                experimental_activate(groups.search!.id, {
                  openInSplit: event.metaKey || event.ctrlKey,
                })
              }
            >
              <SidebarGlyph kind="search" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Primary Vertical List (Antigravity + Codex inspired) */}
      <div className="cp-side-list">
        {groups.newThread ? (
          <SidebarNavRow
            item={groups.newThread}
            iconKind="plus"
            labelOverride="New Thread"
            active={groups.newThread.id === activeItemId}
            className="cp-side-new-thread"
            onActivate={experimental_activate}
          />
        ) : null}

        {groups.plugins ? (
          <SidebarNavRow
            item={groups.plugins}
            iconKind="plugins"
            labelOverride="Plugins"
            active={groups.plugins.id === activeItemId}
            className="cp-side-row"
            onActivate={experimental_activate}
          />
        ) : null}

        {groups.skills ? (
          <SidebarNavRow
            item={groups.skills}
            iconKind="skills"
            labelOverride="Skills"
            active={groups.skills.id === activeItemId}
            className="cp-side-row"
            onActivate={experimental_activate}
          />
        ) : null}

        {groups.commandCenter ? (
          <SidebarNavRow
            item={groups.commandCenter}
            iconKind="command-center"
            labelOverride="Command Center"
            active={groups.commandCenter.id === activeItemId}
            className="cp-side-row"
            onActivate={experimental_activate}
          />
        ) : null}

        {director.present ? (
          <button
            type="button"
            className={
              director.active
                ? "cp-side-row cp-side-row-director cp-side-active"
                : "cp-side-row cp-side-row-director"
            }
            aria-label="Director"
            aria-current={director.active ? "page" : undefined}
            onClick={() => {
              if (!triggerDirectorRow(document)) {
                toast.info("Director is not ready yet");
              }
            }}
          >
            <SidebarGlyph kind="director" />
            <span className="cp-side-label">Director</span>
            {director.badge ? (
              <span className="cp-side-badge">{director.badge}</span>
            ) : null}
          </button>
        ) : null}

        <Popover.Root open={moreOpen} onOpenChange={setMoreOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className={moreActive ? "cp-side-row cp-side-active" : "cp-side-row"}
              aria-label="More"
              aria-expanded={moreOpen}
            >
              <SidebarGlyph kind="more" />
              <span className="cp-side-label">More</span>
              {groups.moreItems.length > 0 ? (
                <span className="cp-side-badge">{groups.moreItems.length}</span>
              ) : null}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="cp-more-popover"
              side="right"
              align="start"
              sideOffset={8}
              collisionPadding={12}
            >
              {groups.moreItems.length === 0 ? (
                <div className="cp-more-empty">
                  <span>No extra panels installed</span>
                  {groups.plugins ? (
                    <button
                      type="button"
                      className="cp-more-item"
                      onClick={() => {
                        setMoreOpen(false);
                        experimental_activate(groups.plugins!.id, { openInSplit: false });
                      }}
                    >
                      <SidebarGlyph kind="plugins" />
                      <span>Browse Plugins</span>
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className="cp-more-list">
                  {groups.moreItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={
                        item.id === activeItemId
                          ? "cp-more-item cp-side-active"
                          : "cp-more-item"
                      }
                      disabled={item.isDisabled}
                      onClick={(event) => {
                        setMoreOpen(false);
                        experimental_activate(item.id, {
                          openInSplit: event.metaKey || event.ctrlKey,
                        });
                      }}
                    >
                      <NavGlyph icon={item.icon} />
                      <span className="cp-side-label">{item.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </nav>
  );
}

/* ── Built-in Prompt Enhancer v2 (strictly uses active chat model) ─────────── */

function useEnhanceState(key: string): EnhanceReviewState {
  return useSyncExternalStore(
    subscribeEnhanceState,
    () => getEnhanceState(key),
    () => ENHANCE_IDLE,
  );
}

function triggerEnhanceFromCommand(composer: PluginComposerApi) {
  const mode = resolveEffectiveEnhancerMode(currentPrefs);
  if (mode === "off" || !composer.text.trim()) {
    openEnhanceQuickControls(composer.key);
    return;
  }
  const caller = getActiveEnhanceCaller();
  if (!caller) {
    toast.error("Prompt enhancer is still loading");
    return;
  }
  const st = getEnhanceState(composer.key);
  const sourceText = st.status === "review" ? st.originalText : undefined;
  const sourceMentions = st.status === "review" ? st.originalMentions : undefined;
  void runEnhanceDraft(composer, caller, {
    style: currentPrefs.promptEnhancerStyle,
    sourceText,
    sourceMentions,
    onToastError: (msg) => toast.error(msg),
  });
}

function triggerRawSendFromCommand(composer: PluginComposerApi) {
  if (!composer.text.trim() || composer.isSubmitting) return;
  const st = getEnhanceState(composer.key);
  setEnhanceState(composer.key, {
    ...ENHANCE_IDLE,
    bypassedOriginalText: composer.text.trim(),
  });
  if (st.status === "busy") {
    cancelEnhanceRequest(composer);
  }
  void composer
    .submit({
      experimental_data: { bypassEnhance: true },
    })
    .catch((err) => {
      toast.error(err instanceof Error ? err.message : "Could not send message");
    });
}

function ComposerEnhanceAction() {
  const composer = useComposer();
  const prefs = useSharedPreferences();
  const persist = usePersistPreferences();
  const rpc = useRpc<typeof rpcContract>();
  const state = useEnhanceState(composer.key);
  const [menuOpen, setMenuOpen] = useState(false);

  const mode: PromptEnhancerMode = resolveEffectiveEnhancerMode(prefs);
  const activeModelDisplay = formatChatModelDisplay(composer.selection);

  useEffect(() => {
    const unregisterCaller = registerEnhanceCaller((input) =>
      rpc.call("enhancePrompt", input),
    );
    const unregisterPopover = registerEnhancePopoverOpener(composer.key, () =>
      setMenuOpen(true),
    );
    return () => {
      unregisterCaller();
      unregisterPopover();
    };
  }, [composer.key, rpc]);

  const handlePrimaryClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (mode === "off" || !composer.text.trim()) {
      setMenuOpen((prev) => !prev);
      return;
    }
    const sourceText = state.status === "review" ? state.originalText : undefined;
    const sourceMentions =
      state.status === "review" ? state.originalMentions : undefined;
    void runEnhanceDraft(composer, (input) => rpc.call("enhancePrompt", input), {
      style: prefs.promptEnhancerStyle,
      sourceText,
      sourceMentions,
      onToastError: (msg) => toast.error(msg),
    });
  };

  return (
    <div className="cp-enhance-group">
      <button
        type="button"
        className="cp-enhance-action-btn"
        data-enhance-mode={mode}
        disabled={state.status === "busy" || composer.isSubmitting}
        aria-label={
          mode === "off"
            ? "Prompt enhancer is off — click to configure"
            : composer.text.trim()
              ? `Enhance prompt with ${activeModelDisplay} (Alt+E)`
              : "Prompt enhancer controls"
        }
        title={
          mode === "off"
            ? "Prompt enhancer: Off (click to enable)"
            : `Enhance with ${activeModelDisplay} · ${PROMPT_ENHANCER_MODE_LABELS[mode]} (Alt+E)`
        }
        onClick={handlePrimaryClick}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuOpen(true);
        }}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
          <path d="M19 3v4M21 5h-4" />
        </svg>
        <span className="cp-enhance-mode-dot" aria-hidden="true" />
      </button>

      <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className="cp-enhance-caret-btn"
            aria-label="Prompt enhancer quick controls"
            title="Prompt enhancer settings"
            aria-expanded={menuOpen}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="cp-popover cp-enhance-popover"
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            data-cp-owned="true"
          >
            <div className="cp-popover-section">
              <div className="cp-enhance-model-row">
                <span className="cp-popover-label">Chat model</span>
                <span className="cp-enhance-model-pill" dir="ltr">
                  {activeModelDisplay}
                </span>
              </div>
            </div>

            <div className="cp-popover-section">
              <span className="cp-popover-label">Mode</span>
              <div
                className="cp-enhancer-mode-grid"
                role="group"
                aria-label="Prompt enhancer mode"
              >
                {PROMPT_ENHANCER_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className="cp-seg-btn"
                    aria-pressed={mode === m}
                    onClick={() => void persist({ promptEnhancerMode: m })}
                  >
                    {PROMPT_ENHANCER_MODE_LABELS[m]}
                  </button>
                ))}
              </div>
            </div>

            <div className="cp-popover-section">
              <span className="cp-popover-label">Style</span>
              <div
                className="cp-enhancer-mode-grid"
                role="group"
                aria-label="Prompt enhancer style"
              >
                {PROMPT_ENHANCER_STYLES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="cp-seg-btn"
                    aria-pressed={prefs.promptEnhancerStyle === s}
                    onClick={() => void persist({ promptEnhancerStyle: s })}
                  >
                    {PROMPT_ENHANCER_STYLE_LABELS[s]}
                  </button>
                ))}
              </div>
            </div>

            <div className="cp-enhance-shortcut-hint" dir="ltr">
              Alt+E enhance · Alt+F follow-ups · Esc undo · Ctrl+Enter raw
            </div>

            {composer.scope.kind === "thread" ? (
              <div className="cp-popover-section cp-fu-inline-ctrl">
                <div className="cp-enhance-model-row">
                  <span className="cp-popover-label">Follow-ups</span>
                  <button
                    type="button"
                    className="cp-chip-btn"
                    onClick={() => {
                      setMenuOpen(false);
                      triggerGenerateFollowupsForComposer(composer);
                    }}
                  >
                    Generate now
                  </button>
                </div>
                <div className="cp-enhancer-mode-grid" role="group" aria-label="Follow-ups mode">
                  {FOLLOWUPS_MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="cp-seg-btn"
                      aria-pressed={prefs.followupsMode === m}
                      onClick={() => void persist({ followupsMode: m })}
                    >
                      {FOLLOWUPS_MODE_LABELS[m]}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

function ComposerEnhanceBanner() {
  const composer = useComposer();
  const prefs = useSharedPreferences();
  const persist = usePersistPreferences();
  const rpc = useRpc<typeof rpcContract>();
  const state = useEnhanceState(composer.key);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const styleRef = useRef<PromptEnhancerStyle>(prefs.promptEnhancerStyle);
  styleRef.current = prefs.promptEnhancerStyle;
  const mountedRef = useRef(true);
  const mode = resolveEffectiveEnhancerMode(prefs);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    return registerEnhanceCaller((input) =>
      rpcRef.current.call("enhancePrompt", input),
    );
  }, []);

  // Clear review state after send, and clear bypassedOriginalText once user edits the draft.
  useEffect(() => {
    if (composer.isEmpty && (state.status !== "idle" || state.bypassedOriginalText)) {
      setEnhanceState(composer.key, ENHANCE_IDLE);
      return;
    }
    if (
      state.status === "idle" &&
      state.bypassedOriginalText !== null &&
      composer.text.trim() !== state.bypassedOriginalText
    ) {
      setEnhanceState(composer.key, ENHANCE_IDLE);
    }
  }, [
    composer.isEmpty,
    composer.key,
    composer.text,
    state.status,
    state.bypassedOriginalText,
  ]);

  // Keyboard ergonomics inside composer: Esc cancel/undo, Ctrl+Enter raw send, Enter auto-enhance.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest("[data-app-composer]")) {
        return;
      }
      const current = getEnhanceState(composer.key);

      if (event.key === "Escape") {
        if (current.status === "busy") {
          event.preventDefault();
          event.stopPropagation();
          cancelEnhanceRequest(composer);
          return;
        }
        if (current.status === "review") {
          event.preventDefault();
          event.stopPropagation();
          undoEnhancedDraft(composer);
          return;
        }
        if (current.status === "error") {
          event.preventDefault();
          event.stopPropagation();
          setEnhanceState(composer.key, {
            ...ENHANCE_IDLE,
            bypassedOriginalText: composer.text.trim() || null,
          });
          return;
        }
        return;
      }

      if (event.key !== "Enter" || event.isComposing || event.shiftKey || event.altKey) {
        return;
      }

      // One-shot raw send bypass in Auto mode (Ctrl+Enter / Cmd+Enter).
      if (event.ctrlKey || event.metaKey) {
        if (mode === "auto" && current.status === "idle" && composer.text.trim()) {
          event.preventDefault();
          event.stopPropagation();
          triggerRawSendFromCommand(composer);
        }
        return;
      }

      if (current.status === "busy") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (current.status === "review" || current.status === "error") {
        setEnhanceState(composer.key, ENHANCE_IDLE);
        return;
      }

      if (
        shouldInterceptEnterForEnhance({
          mode,
          text: composer.text,
          state: current,
        })
      ) {
        event.preventDefault();
        event.stopPropagation();
        void runEnhanceDraft(
          composer,
          (input) => rpcRef.current.call("enhancePrompt", input),
          {
            style: styleRef.current,
            onToastError: (msg) => toast.error(msg),
          },
        );
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [composer, mode]);

  if (state.status === "idle") return null;

  const rerunFromOriginal = (
    nextStyle: PromptEnhancerStyle,
    allowFallback = false,
  ) => {
    void runEnhanceDraft(composer, (input) => rpc.call("enhancePrompt", input), {
      style: nextStyle,
      sourceText: state.originalText || composer.draft.text,
      sourceMentions: state.originalMentions,
      allowFallback,
      onToastError: (msg) => toast.error(msg),
    });
  };

  if (state.status === "busy") {
    return (
      <div className="cp-enhance-banner cp-enhance-banner-busy" role="status">
        <div className="cp-enhance-copy">
          <div className="cp-enhance-head-row">
            <span className="cp-enhance-pulse" aria-hidden="true" />
            <span className="cp-enhance-title">Enhancing prompt...</span>
            {state.modelLabel ? (
              <span className="cp-enhance-model-pill" dir="ltr">
                {state.modelLabel}
              </span>
            ) : null}
          </div>
        </div>
        <div className="cp-enhance-actions">
          <button
            type="button"
            className="cp-chip-btn"
            onClick={() => cancelEnhanceRequest(composer)}
          >
            Cancel (Esc)
          </button>
        </div>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="cp-enhance-banner cp-enhance-error-banner" role="status">
        <div className="cp-enhance-copy">
          <div className="cp-enhance-head-row">
            <span className="cp-enhance-title">Could not enhance</span>
            {state.modelLabel ? (
              <span className="cp-enhance-model-pill" dir="ltr">
                {state.modelLabel}
              </span>
            ) : null}
          </div>
          <span className="cp-enhance-note" dir="auto">
            {state.errorReason || "Selected chat model did not respond."} — original draft kept.
          </span>
        </div>
        <div className="cp-enhance-actions">
          <button
            type="button"
            className="cp-chip-btn"
            onClick={() => rerunFromOriginal(state.style, false)}
          >
            Retry
          </button>
          <button
            type="button"
            className="cp-chip-btn cp-enhance-btn-primary"
            onClick={() => rerunFromOriginal(state.style, true)}
          >
            Try fallback
          </button>
          <button
            type="button"
            className="cp-chip-btn"
            onClick={() => triggerRawSendFromCommand(composer)}
          >
            Send original
          </button>
          <button
            type="button"
            className="cp-chip-btn"
            onClick={() =>
              setEnhanceState(composer.key, {
                ...ENHANCE_IDLE,
                bypassedOriginalText: composer.text.trim() || null,
              })
            }
          >
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="cp-enhance-banner" role="status">
      <div className="cp-enhance-main-row">
        <div className="cp-enhance-copy">
          <div className="cp-enhance-head-row">
            <span className="cp-enhance-title">Enhanced</span>
            {state.modelLabel ? (
              <span className="cp-enhance-model-pill" dir="ltr">
                {state.modelLabel}
              </span>
            ) : null}
            {state.source === "fallback" ? (
              <span className="cp-enhance-fallback-tag">Fallback</span>
            ) : null}
          </div>
          {state.summary ? (
            <span className="cp-enhance-note" dir="auto">
              {state.summary}
            </span>
          ) : null}
        </div>
        <div className="cp-enhance-actions">
          <button
            type="button"
            className="cp-chip-btn cp-enhance-btn-primary"
            dir="ltr"
            onClick={() => {
              setEnhanceState(composer.key, ENHANCE_IDLE);
              void composer
                .submit({
                  experimental_data: {
                    enhancedBy: "chat-personas",
                    enhancedModel: state.model,
                    enhancedSource: state.source,
                  },
                })
                .catch((err) => {
                  toast.error(
                    err instanceof Error
                      ? err.message
                      : "Could not submit enhanced prompt",
                  );
                });
            }}
          >
            Send ↵
          </button>
          <button
            type="button"
            className="cp-chip-btn"
            onClick={() => undoEnhancedDraft(composer)}
          >
            Undo (Esc)
          </button>
        </div>
      </div>

      <div className="cp-enhance-utility-row">
        <button
          type="button"
          className="cp-chip-btn"
          aria-pressed={state.style === "concise"}
          onClick={() => rerunFromOriginal("concise")}
        >
          Shorter
        </button>
        <button
          type="button"
          className="cp-chip-btn"
          aria-pressed={state.style === "detailed"}
          onClick={() => rerunFromOriginal("detailed")}
        >
          Detailed
        </button>
        <button
          type="button"
          className="cp-chip-btn"
          onClick={() => rerunFromOriginal(state.style)}
        >
          Retry
        </button>
        <button
          type="button"
          className="cp-chip-btn"
          aria-expanded={state.compareOpen}
          onClick={() =>
            setEnhanceState(composer.key, {
              ...state,
              compareOpen: !state.compareOpen,
            })
          }
        >
          {state.compareOpen ? "Hide original" : "Compare"}
        </button>
        <button
          type="button"
          className="cp-chip-btn cp-enhance-mode-chip"
          title="Switch between Auto and Manual mode"
          onClick={() =>
            void persist({
              promptEnhancerMode: mode === "auto" ? "manual" : "auto",
            })
          }
        >
          {PROMPT_ENHANCER_MODE_LABELS[mode]}
        </button>
      </div>

      {state.compareOpen ? (
        <div className="cp-enhance-compare-box">
          <span className="cp-enhance-compare-label">Original</span>
          <p className="cp-enhance-compare-text" dir="auto">
            {state.originalText}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function NativeFollowupsBannerSlot() {
  const composer = useComposer();
  const prefs = useSharedPreferences();
  const persist = usePersistPreferences();
  if (composer.scope.kind !== "thread") return null;
  return <FollowupsBanner prefs={prefs} onPersist={persist} />;
}

/* ── Plugin entry ──────────────────────────────────────────────────────────── */

export default definePluginApp((app) => {
  app.composer.experimental_registerCommand({
    id: "enhance-draft",
    title: "Enhance current draft",
    defaultShortcut: { key: "e", alt: true },
    run: ({ composer }) => triggerEnhanceFromCommand(composer),
  });

  app.composer.experimental_registerCommand({
    id: "generate-followups",
    title: "Generate follow-ups",
    defaultShortcut: { key: "f", alt: true },
    run: ({ composer }) => {
      if (!triggerGenerateFollowupsForComposer(composer)) {
        toast.info("Open a thread to generate follow-ups");
      }
    },
  });

  app.composer.customize({
    id: "cp-composer-suite",
    actions: [{ id: "cp-enhance-action", component: ComposerEnhanceAction }],
    banners: [
      { id: "cp-followups-banner", chrome: "bare", component: NativeFollowupsBannerSlot },
      { id: "cp-enhance-banner", chrome: "bare", component: ComposerEnhanceBanner },
    ],
    sendMenu: [
      {
        id: "cp-send-enhance",
        label: "Enhance & review",
        description: "Rewrite with the active chat model before sending",
        disabled: (c) => !c.text.trim(),
        run: ({ composer }) => triggerEnhanceFromCommand(composer),
      },
      {
        id: "cp-send-raw",
        label: "Send as-is",
        description: "Send without prompt enhancement",
        disabled: (c) => !c.text.trim(),
        run: ({ composer }) => triggerRawSendFromCommand(composer),
      },
    ],
    plusMenu: [
      {
        id: "cp-enhance-draft",
        label: "Enhance draft (Alt+E)",
        description: "Clarify draft with active chat model without sending yet",
        disabled: (c) => !c.text.trim(),
        run: ({ composer }) => triggerEnhanceFromCommand(composer),
      },
    ],
  });

  app.contentScripts.register({
    id: "chat-personas-runtime",
    mount({ pluginId, signal }) {
      syncRootAttributes(currentPrefs);
      const disposeScale = mountDeviceUiScale(signal);
      const disposeEnhancer = mountChatEnhancer({
        pluginId,
        signal,
        getPreferences: () => currentPrefs,
      });
      return () => {
        disposeEnhancer();
        disposeScale();
      };
    },
  });

  app.slots.experimental_appOverlay({
    id: "chat-personas-bridge",
    component: ChatPersonasBridge,
  });

  app.slots.experimental_sidebarNavigation({
    id: "compact-icons",
    title: "Antigravity + Codex Nav",
    description: "Curated sidebar navigation with Cloudroom. logo, Autosort, Search, primary links, Director, More, and footer Loops/Sites.",
    component: CompactNavigation,
  });

  app.experimental_sidebarFooter.register({
    kind: "action",
    id: "footer-loops",
    label: "Loops",
    icon: "Repeat",
    onActivate() {
      if (!activateSidebarPluginPanel("automations")) {
        toast.info("Enable the Loops plugin to open it");
      }
    },
  });

  app.experimental_sidebarFooter.register({
    kind: "action",
    id: "footer-sites",
    label: "Sites & files",
    icon: "Globe",
    onActivate() {
      if (!activateSidebarPluginPanel("sites")) {
        toast.info("Enable Sites & files to open it");
      }
    },
  });

  app.slots.experimental_threadHeaderAction({
    id: "persona-switcher",
    title: "Chat Style",
    component: PersonaHeaderSwitcher,
  });

  app.slots.settingsSection({
    id: "persona-studio",
    title: "Chat Personas Studio",
    description:
      "Choose Codex, Antigravity, or Claude across app UI and chat, plus font scaling, brand colors, media previews, local links, and notification sounds.",
    component: PersonaSettingsStudio,
  });
});
