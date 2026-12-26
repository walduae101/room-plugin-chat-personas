import type {
  ChatPersonaPreferences,
  EffectiveSoundPack,
  SoundEventKind,
} from "../shared/preferences";
import { resolveEffectiveSoundPack } from "../shared/preferences";
import {
  DEFAULT_CHAT_SOUND_SAMPLES,
  SOUND_VOLUME_MAX,
  getChatSoundSample,
  resetCrossPluginSoundLock,
  scheduleLoudRecipe,
  tryAcquireCrossPluginSoundLock,
  type SoundNote,
} from "../shared/sound-catalog";

type NoteSpec = SoundNote;

/**
 * Original loud Web Audio synthesis recipes inspired by crisp Codex pings and
 * ascending Antigravity chimes. Zero copyrighted audio samples are used.
 */
const SOUND_RECIPES: Record<
  Exclude<EffectiveSoundPack, "off" | "codex-native" | "studio">,
  Record<SoundEventKind, NoteSpec[]>
> = {
  codex: {
    done: [
      { freq: 523.25, delay: 0, duration: 0.22, gain: 0.78, type: "sine", harmonicFreq: 1046.5, harmonicGain: 0.24 },
      { freq: 1046.5, delay: 0.075, duration: 0.34, gain: 0.74, type: "triangle", lowpassHz: 3600 },
    ],
    attention: [
      { freq: 783.99, delay: 0, duration: 0.18, gain: 0.78, type: "sine", harmonicFreq: 1567.98, harmonicGain: 0.22 },
      { freq: 987.77, delay: 0.095, duration: 0.26, gain: 0.8, type: "sine", harmonicFreq: 1975.53, harmonicGain: 0.22 },
    ],
    error: [
      { freq: 329.63, delay: 0, duration: 0.2, gain: 0.78, type: "triangle", lowpassHz: 1500, harmonicFreq: 659.25, harmonicGain: 0.24 },
      { freq: 261.63, delay: 0.105, duration: 0.28, gain: 0.82, type: "triangle", lowpassHz: 1350, harmonicFreq: 523.25, harmonicGain: 0.22 },
    ],
  },
  "codex-classic": {
    done: [
      {
        freq: 369.99,
        delay: 0,
        duration: 0.52,
        gain: 0.8,
        type: "sine",
        harmonicFreq: 739.99,
        harmonicGain: 0.28,
        lowpassHz: 2600,
      },
    ],
    attention: [
      { freq: 440.0, delay: 0, duration: 0.26, gain: 0.78, type: "sine", harmonicFreq: 659.25, harmonicGain: 0.24 },
      { freq: 554.37, delay: 0.11, duration: 0.32, gain: 0.78, type: "sine", harmonicFreq: 1108.73, harmonicGain: 0.2 },
    ],
    error: [
      { freq: 311.13, delay: 0, duration: 0.24, gain: 0.78, type: "triangle", lowpassHz: 1350, harmonicFreq: 622.25, harmonicGain: 0.24 },
      { freq: 233.08, delay: 0.12, duration: 0.34, gain: 0.82, type: "triangle", lowpassHz: 1200, harmonicFreq: 466.16, harmonicGain: 0.22 },
    ],
  },
  antigravity: {
    done: [
      { freq: 277.18, delay: 0, duration: 0.34, gain: 0.65, type: "sine", lowpassHz: 2600, harmonicFreq: 554.37, harmonicGain: 0.18 },
      { freq: 349.23, delay: 0.09, duration: 0.34, gain: 0.68, type: "sine", lowpassHz: 2800 },
      { freq: 415.3, delay: 0.18, duration: 0.38, gain: 0.72, type: "sine", lowpassHz: 3000 },
      { freq: 554.37, delay: 0.27, duration: 0.42, gain: 0.74, type: "triangle", lowpassHz: 3200 },
      { freq: 1108.73, delay: 0.36, duration: 0.52, gain: 0.78, type: "sine", harmonicFreq: 554.37, harmonicGain: 0.24 },
    ],
    attention: [
      { freq: 698.46, delay: 0, duration: 0.18, gain: 0.74, type: "sine", harmonicFreq: 1396.91, harmonicGain: 0.18 },
      { freq: 880.0, delay: 0.095, duration: 0.18, gain: 0.78, type: "sine" },
      { freq: 698.46, delay: 0.19, duration: 0.26, gain: 0.74, type: "sine", harmonicFreq: 1396.91, harmonicGain: 0.2 },
    ],
    error: [
      { freq: 311.13, delay: 0, duration: 0.18, gain: 0.78, type: "triangle", lowpassHz: 1500, harmonicFreq: 622.25, harmonicGain: 0.24 },
      { freq: 293.66, delay: 0.095, duration: 0.18, gain: 0.76, type: "triangle", lowpassHz: 1400, harmonicFreq: 587.33, harmonicGain: 0.22 },
      { freq: 246.94, delay: 0.19, duration: 0.32, gain: 0.82, type: "triangle", lowpassHz: 1200, harmonicFreq: 493.88, harmonicGain: 0.24 },
    ],
  },
  claude: {
    done: [
      {
        freq: 293.66,
        delay: 0,
        duration: 0.24,
        gain: 0.76,
        type: "sine",
        harmonicFreq: 587.33,
        harmonicGain: 0.24,
        lowpassHz: 2000,
      },
      {
        freq: 440.0,
        delay: 0.085,
        duration: 0.26,
        gain: 0.76,
        type: "sine",
        harmonicFreq: 880.0,
        harmonicGain: 0.22,
        lowpassHz: 2200,
      },
      {
        freq: 587.33,
        delay: 0.17,
        duration: 0.3,
        gain: 0.8,
        type: "sine",
        harmonicFreq: 1174.66,
        harmonicGain: 0.2,
        lowpassHz: 2400,
      },
    ],
    attention: [
      { freq: 659.25, delay: 0, duration: 0.2, gain: 0.76, type: "sine", harmonicFreq: 1318.51, harmonicGain: 0.2, lowpassHz: 2200 },
      { freq: 783.99, delay: 0.095, duration: 0.26, gain: 0.8, type: "sine", harmonicFreq: 1567.98, harmonicGain: 0.2, lowpassHz: 2400 },
    ],
    error: [
      { freq: 261.63, delay: 0, duration: 0.22, gain: 0.78, type: "triangle", lowpassHz: 1350, harmonicFreq: 523.25, harmonicGain: 0.24 },
      { freq: 196.0, delay: 0.11, duration: 0.32, gain: 0.82, type: "triangle", lowpassHz: 1200, harmonicFreq: 392.0, harmonicGain: 0.22 },
    ],
  },
};

let sharedAudioContext: AudioContext | null = null;
const DEDUPE_STORAGE_KEY = "cp-sound-dedupe:last";
const recentEventTimestamps = new Map<string, number>();
const recentAttentionByThread = new Map<string, number>();
let lastGlobalPlayAt = 0;

function readStorageDedupe(): {
  key: string;
  kind: string;
  threadId: string;
  at: number;
} | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(DEDUPE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      key?: unknown;
      kind?: unknown;
      threadId?: unknown;
      at?: unknown;
    };
    if (
      typeof parsed.key === "string" &&
      typeof parsed.kind === "string" &&
      typeof parsed.threadId === "string" &&
      typeof parsed.at === "number" &&
      Number.isFinite(parsed.at)
    ) {
      return {
        key: parsed.key,
        kind: parsed.kind,
        threadId: parsed.threadId,
        at: parsed.at,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStorageDedupe(entry: {
  key: string;
  kind: string;
  threadId: string;
  at: number;
}): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(DEDUPE_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getOrCreateAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    sharedAudioContext = new Ctor();
  }
  return sharedAudioContext;
}

/**
 * Resume the shared AudioContext on a user gesture so browser autoplay policies allow chimes.
 */
export function unlockAudioContext(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
  } catch {
    // Audio is strictly optional and must never throw into app code.
  }
}

/**
 * Deduplicate rapid identical notifications across events and open windows/tabs:
 * - Same threadId + kind within 1500ms
 * - `done` within 1800ms after `attention` on the same thread
 * - Identical chime bursts across tabs within 250ms
 */
export function shouldPlaySoundEvent(
  threadId: string,
  kind: SoundEventKind,
  now = Date.now(),
  ttlMs = 1500,
): boolean {
  const key = `${threadId}::${kind}`;
  const last = recentEventTimestamps.get(key);
  if (last !== undefined && now - last < ttlMs) {
    return false;
  }

  if (kind === "done") {
    const lastAttn = recentAttentionByThread.get(threadId);
    if (lastAttn !== undefined && now - lastAttn < 1800) {
      return false;
    }
  }

  if (lastGlobalPlayAt > 0 && now >= lastGlobalPlayAt && now - lastGlobalPlayAt < 250) {
    return false;
  }

  const stored = readStorageDedupe();
  if (stored && now >= stored.at) {
    if (stored.key === key && now - stored.at < ttlMs) return false;
    if (
      kind === "done" &&
      stored.kind === "attention" &&
      stored.threadId === threadId &&
      now - stored.at < 1800
    ) {
      return false;
    }
    if (now - stored.at < 250) return false;
  }

  recentEventTimestamps.set(key, now);
  if (kind === "attention") {
    recentAttentionByThread.set(threadId, now);
  }
  lastGlobalPlayAt = now;
  writeStorageDedupe({ key, kind, threadId, at: now });

  // Bound map size so long sessions never accumulate keys.
  if (recentEventTimestamps.size > 200) {
    for (const [entryKey, ts] of recentEventTimestamps) {
      if (now - ts >= ttlMs * 2) {
        recentEventTimestamps.delete(entryKey);
      }
    }
  }
  if (recentAttentionByThread.size > 200) {
    for (const [entryThread, ts] of recentAttentionByThread) {
      if (now - ts >= 4000) {
        recentAttentionByThread.delete(entryThread);
      }
    }
  }
  return true;
}

export function resetAudioContextForTest(): void {
  sharedAudioContext = null;
}

export function resetSoundDedupeCache(): void {
  recentEventTimestamps.clear();
  recentAttentionByThread.clear();
  lastGlobalPlayAt = 0;
  resetCrossPluginSoundLock();
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(DEDUPE_STORAGE_KEY);
    }
  } catch {
    // Ignore unavailable localStorage.
  }
}

/* ── Safe OS notification sound silencer (Decision 2. أ) ──────────────────── */

let originalNotificationCtor: (new (title: string, options?: NotificationOptions) => Notification) | null = null;
let proxiedNotificationCtor: (new (title: string, options?: NotificationOptions) => Notification) | null = null;
let silenceWindowsNotifications = false;

/**
 * Proxies `window.Notification` once so Cloudroom's built-in `push-notifications`
 * plugin keeps showing desktop visual cards + phone push while silencing the
 * duplicate Windows system alert sound whenever our unified Web Audio engine plays.
 */
export function syncSystemNotificationSilencer(shouldSilence: boolean): boolean {
  silenceWindowsNotifications = shouldSilence;
  if (typeof window === "undefined" || typeof window.Notification !== "function") {
    return false;
  }

  if (!proxiedNotificationCtor) {
    const desc = Object.getOwnPropertyDescriptor(window, "Notification");
    if (desc && desc.configurable === false && desc.writable === false) {
      return false;
    }
    originalNotificationCtor = window.Notification;
    proxiedNotificationCtor = new Proxy(originalNotificationCtor, {
      construct(target, argArray, newTarget) {
        const title = argArray[0];
        const rawOptions = argArray[1];
        if (!silenceWindowsNotifications) {
          return Reflect.construct(target, argArray, newTarget);
        }
        const nextOptions: NotificationOptions =
          rawOptions && typeof rawOptions === "object"
            ? { ...(rawOptions as NotificationOptions), silent: true }
            : { silent: true };
        return Reflect.construct(target, [title, nextOptions], newTarget);
      },
    });
    try {
      window.Notification = proxiedNotificationCtor as unknown as typeof Notification;
    } catch {
      proxiedNotificationCtor = null;
      return false;
    }
  }

  return true;
}

export function isSystemNotificationSilencerActive(): boolean {
  return silenceWindowsNotifications && proxiedNotificationCtor !== null;
}

export function matchesSoundScope(
  scope: ChatPersonaPreferences["soundScope"],
  eventThreadId: string,
  activeThreadId: string | null,
  isWindowFocused: boolean,
): boolean {
  if (scope === "always") return true;
  if (scope === "current-only") {
    return activeThreadId !== null && eventThreadId === activeThreadId;
  }
  // unfocused-or-other
  return !isWindowFocused || eventThreadId !== activeThreadId;
}

export function isSoundEventEnabled(
  prefs: Pick<
    ChatPersonaPreferences,
    "soundOnDone" | "soundOnAttention" | "soundOnError"
  >,
  kind: SoundEventKind,
): boolean {
  if (kind === "done") return prefs.soundOnDone;
  if (kind === "attention") return prefs.soundOnAttention;
  return prefs.soundOnError;
}

/**
 * Play a loud, studio-limited chime for the chosen pack and event kind.
 * Supports up to 150% volume via soft DynamicsCompressorNode so 100% is bold
 * and crisp without harsh clipping.
 * Returns true if playback was scheduled, false when muted or unavailable.
 */
export function playSynthesizedSound(
  pack: EffectiveSoundPack,
  kind: SoundEventKind,
  volumePercent: number,
  sampleId?: number,
): boolean {
  if (pack === "off") return false;
  const clampedVol = Math.max(0, Math.min(SOUND_VOLUME_MAX, volumePercent));
  if (clampedVol <= 0) return false;

  const recipe: readonly NoteSpec[] | undefined =
    pack === "studio"
      ? getChatSoundSample(kind, sampleId ?? DEFAULT_CHAT_SOUND_SAMPLES[kind]).notes
      : SOUND_RECIPES[pack === "codex-native" ? "codex" : pack]?.[kind];
  if (!recipe || recipe.length === 0) return false;

  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return false;
    return scheduleLoudRecipe(ctx, recipe, clampedVol);
  } catch {
    return false;
  }
}

function isRemoteCloudroomTab(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.location.hostname.endsWith(".cloudroom.run") &&
    !("roomDesktop" in window) &&
    !("bbDesktop" in window)
  );
}

export function sampleIdForEvent(
  prefs: Pick<
    ChatPersonaPreferences,
    "soundDoneSample" | "soundAttentionSample" | "soundErrorSample"
  >,
  kind: SoundEventKind,
): number {
  if (kind === "done") return prefs.soundDoneSample;
  if (kind === "attention") return prefs.soundAttentionSample;
  return prefs.soundErrorSample;
}

export function playPersonaSound(
  prefs: ChatPersonaPreferences,
  kind: SoundEventKind,
  options?: {
    threadId?: string;
    activeThreadId?: string | null;
    force?: boolean;
    nativePlayed?: boolean;
    sampleId?: number;
  },
): boolean {
  const effectivePack = resolveEffectiveSoundPack(prefs);
  if (effectivePack === "off") return false;

  if (!options?.force) {
    // Avoid double chime when Windows already played the native Codex/Windows WAV locally.
    if (options?.nativePlayed && !isRemoteCloudroomTab()) return false;
    if (!isSoundEventEnabled(prefs, kind)) return false;
    const isFocused =
      typeof document !== "undefined"
        ? document.visibilityState === "visible" && document.hasFocus()
        : false;
    const threadId = options?.threadId ?? "";
    if (
      !matchesSoundScope(
        prefs.soundScope,
        threadId,
        options?.activeThreadId ?? null,
        isFocused,
      )
    ) {
      return false;
    }
    if (!shouldPlaySoundEvent(threadId, kind, Date.now(), 2500)) return false;
    if (
      !tryAcquireCrossPluginSoundLock({
        source: "chat-personas",
        kind,
        threadId,
      })
    ) {
      return false;
    }
  }

  return playSynthesizedSound(
    effectivePack,
    kind,
    prefs.soundVolume,
    options?.sampleId ?? sampleIdForEvent(prefs, kind),
  );
}
