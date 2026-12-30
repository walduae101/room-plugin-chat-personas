// Auto-synced verbatim from approved sound_audition.html (Zero zod).
export type SoundNote = {
  freq: number;
  freqEnd?: number;
  delay: number;
  duration: number;
  gain: number;
  type: OscillatorType;
  attack?: number;
  harmonicFreq?: number;
  harmonicGain?: number;
  harmonicType?: OscillatorType;
  lowpassHz?: number;
  highpassHz?: number;
};

export type SoundSampleSpec = {
  id: number;
  name: string;
  desc: string;
  notes: readonly SoundNote[];
};

export const SOUND_VOLUME_MIN = 0;
export const SOUND_VOLUME_MAX = 150;
export const SOUND_SAMPLE_MIN = 1;
export const SOUND_SAMPLE_MAX = 10;

export const CROSS_PLUGIN_SOUND_LOCK_KEY = "cc-cp-sound-lock:v1";
export const CROSS_PLUGIN_SOUND_CHANNEL = "cc-cp-sound-bus:v1";

export type CrossPluginSoundSource = "chat-personas" | "executive-center" | "command-center";

export type CrossPluginSoundLockRecord = {
  source: CrossPluginSoundSource;
  kind: string;
  threadId: string;
  at: number;
};

let sharedChannel: BroadcastChannel | null = null;
let lastBroadcastLock: CrossPluginSoundLockRecord | null = null;

function ensureSoundChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(CROSS_PLUGIN_SOUND_CHANNEL);
      sharedChannel.addEventListener("message", (event) => {
        const data = event.data as CrossPluginSoundLockRecord | null;
        if (
          data &&
          typeof data === "object" &&
          typeof data.source === "string" &&
          typeof data.kind === "string" &&
          typeof data.threadId === "string" &&
          typeof data.at === "number" &&
          Number.isFinite(data.at)
        ) {
          if (!lastBroadcastLock || data.at >= lastBroadcastLock.at) {
            lastBroadcastLock = data;
          }
        }
      });
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

function readSharedLock(): CrossPluginSoundLockRecord | null {
  let stored: CrossPluginSoundLockRecord | null = null;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(CROSS_PLUGIN_SOUND_LOCK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as CrossPluginSoundLockRecord;
        if (
          parsed &&
          typeof parsed.source === "string" &&
          typeof parsed.kind === "string" &&
          typeof parsed.threadId === "string" &&
          typeof parsed.at === "number" &&
          Number.isFinite(parsed.at)
        ) {
          stored = parsed;
        }
      }
    }
  } catch {
    stored = null;
  }
  if (!stored) return lastBroadcastLock;
  if (!lastBroadcastLock) return stored;
  return stored.at >= lastBroadcastLock.at ? stored : lastBroadcastLock;
}

function writeSharedLock(record: CrossPluginSoundLockRecord): void {
  lastBroadcastLock = record;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(CROSS_PLUGIN_SOUND_LOCK_KEY, JSON.stringify(record));
    }
  } catch {
    // Ignore storage quota/sandbox errors.
  }
  try {
    ensureSoundChannel()?.postMessage(record);
  } catch {
    // Ignore BroadcastChannel errors.
  }
}

export function resetCrossPluginSoundLock(): void {
  lastBroadcastLock = null;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(CROSS_PLUGIN_SOUND_LOCK_KEY);
    }
  } catch {
    // Ignore.
  }
}

/**
 * Shared dedupe lock across `chat-personas`, `command-center`, and browser tabs.
 * Prevents duplicate overlapping chimes for the same event or across plugins.
 */
export function tryAcquireCrossPluginSoundLock(input: {
  source: CrossPluginSoundSource;
  kind: string;
  threadId?: string;
  now?: number;
}): boolean {
  ensureSoundChannel();
  const now = input.now ?? Date.now();
  const threadId = input.threadId ?? "";
  const prev = readSharedLock();

  if (prev && now >= prev.at) {
    const elapsed = now - prev.at;
    // Escalation alerts always ring unless another escalation just rang within 1800ms.
    if (input.kind === "escalation" || input.kind === "cc_escalation") {
      if ((prev.kind === "escalation" || prev.kind === "cc_escalation") && elapsed < 1800) {
        return false;
      }
    } else {
      // Same thread + same event kind within 2500ms.
      if (threadId && prev.threadId === threadId && prev.kind === input.kind && elapsed < 2500) {
        return false;
      }
      // `done` shortly after `attention` on the same thread.
      if (
        input.kind === "done" &&
        prev.kind === "attention" &&
        threadId &&
        prev.threadId === threadId &&
        elapsed < 2500
      ) {
        return false;
      }
      // Avoid chat-personas chiming right after Command Center approval/escalation.
      if (
        input.source === "chat-personas" &&
        (prev.source === "executive-center" || prev.source === "command-center") &&
        (prev.kind === "cc_approval" ||
          prev.kind === "approval" ||
          prev.kind === "cc_escalation" ||
          prev.kind === "escalation") &&
        elapsed < 1800
      ) {
        return false;
      }
      // Prevent simultaneous double chimes from different sources within 350ms.
      if (prev.source !== input.source && elapsed < 350) {
        return false;
      }
    }
  }

  writeSharedLock({ source: input.source, kind: input.kind, threadId, at: now });
  return true;
}

/**
 * Plays a loud, studio-limited Web Audio recipe through a soft DynamicsCompressor
 * (`threshold: -6 dB, knee: 12, ratio: 8, attack: 0.003, release: 0.12`).
 * Supports boost up to 150% without harsh clipping and guards missing APIs in test mocks.
 */
export function scheduleLoudRecipe(
  ctx: AudioContext,
  notes: readonly SoundNote[],
  volumePercent: number,
): boolean {
  const clampedVol = Math.max(SOUND_VOLUME_MIN, Math.min(SOUND_VOLUME_MAX, volumePercent)) / 100;
  if (clampedVol <= 0 || notes.length === 0) return false;

  if (ctx.state === "suspended" && typeof ctx.resume === "function") {
    void ctx.resume().catch(() => undefined);
  }

  const now = ctx.currentTime;
  const master = ctx.createGain();
  master.gain.setValueAtTime(clampedVol * 0.92, now);

  if (typeof ctx.createDynamicsCompressor === "function") {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-6, now);
    compressor.knee.setValueAtTime(12, now);
    compressor.ratio.setValueAtTime(8, now);
    compressor.attack.setValueAtTime(0.003, now);
    compressor.release.setValueAtTime(0.12, now);
    master.connect(compressor);
    compressor.connect(ctx.destination);
  } else {
    master.connect(ctx.destination);
  }

  const startTime = now + 0.015;
  for (const note of notes) {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    const t0 = startTime + (note.delay || 0);
    const attack = Math.max(0.002, note.attack ?? 0.006);
    const duration = Math.max(0.04, note.duration || 0.2);
    const attackEnd = t0 + attack;
    const stopAt = t0 + duration;

    osc.type = note.type;
    osc.frequency.setValueAtTime(Math.max(40, note.freq), t0);
    if (
      note.freqEnd &&
      note.freqEnd > 40 &&
      typeof osc.frequency.exponentialRampToValueAtTime === "function"
    ) {
      osc.frequency.exponentialRampToValueAtTime(note.freqEnd, stopAt);
    }

    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(Math.max(0.001, note.gain), attackEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, stopAt);

    let chainHead: AudioNode = env;
    if (note.highpassHz && typeof ctx.createBiquadFilter === "function") {
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(note.highpassHz, t0);
      chainHead.connect(hp);
      chainHead = hp;
    }
    if (note.lowpassHz && typeof ctx.createBiquadFilter === "function") {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(note.lowpassHz, t0);
      chainHead.connect(lp);
      chainHead = lp;
    }

    osc.connect(env);
    chainHead.connect(master);
    osc.start(t0);
    osc.stop(stopAt + 0.025);

    if (note.harmonicFreq && note.harmonicGain) {
      const harmOsc = ctx.createOscillator();
      const harmEnv = ctx.createGain();
      harmOsc.type = note.harmonicType ?? "sine";
      harmOsc.frequency.setValueAtTime(note.harmonicFreq, t0);
      harmEnv.gain.setValueAtTime(0.0001, t0);
      harmEnv.gain.exponentialRampToValueAtTime(Math.max(0.001, note.harmonicGain), attackEnd);
      harmEnv.gain.exponentialRampToValueAtTime(0.0001, stopAt);
      harmOsc.connect(harmEnv);
      harmEnv.connect(chainHead === env ? master : chainHead);
      harmOsc.start(t0);
      harmOsc.stop(stopAt + 0.025);
    }
  }
  return true;
}

export type ChatSoundKind = "done" | "attention" | "error";

export const DEFAULT_CHAT_SOUND_SAMPLES: Record<ChatSoundKind, number> = {
  done: 9,
  attention: 6,
  error: 3,
};

export const CHAT_SOUND_SAMPLES: Record<ChatSoundKind, readonly SoundSampleSpec[]> = {
  "done": [
    {
      "id": 1,
      "name": "كودكس نقي عالي",
      "desc": "نقرتان صاعدتان بأوكتاف واضح وحاد",
      "notes": [
        {
          "freq": 523.25,
          "delay": 0,
          "duration": 0.2,
          "gain": 0.78,
          "type": "sine",
          "harmonicFreq": 1046.5,
          "harmonicGain": 0.26,
          "highpassHz": 180
        },
        {
          "freq": 1046.5,
          "delay": 0.085,
          "duration": 0.34,
          "gain": 0.76,
          "type": "triangle",
          "harmonicFreq": 2093,
          "harmonicGain": 0.16,
          "lowpassHz": 3800
        }
      ]
    },
    {
      "id": 2,
      "name": "رنة بلّورية صاعدة",
      "desc": "ثلاث نغمات نقية متدرجة بنقاء عالٍ",
      "notes": [
        {
          "freq": 659.25,
          "delay": 0,
          "duration": 0.19,
          "gain": 0.7,
          "type": "sine",
          "harmonicFreq": 1318.5,
          "harmonicGain": 0.22
        },
        {
          "freq": 830.61,
          "delay": 0.075,
          "duration": 0.21,
          "gain": 0.72,
          "type": "sine",
          "harmonicFreq": 1661.2,
          "harmonicGain": 0.22
        },
        {
          "freq": 987.77,
          "delay": 0.155,
          "duration": 0.36,
          "gain": 0.78,
          "type": "sine",
          "harmonicFreq": 1975.5,
          "harmonicGain": 0.28,
          "lowpassHz": 4200
        }
      ]
    },
    {
      "id": 3,
      "name": "جرس مكتبي حديث",
      "desc": "نغمة واحدة رنانة دافئة مع توافق علوي",
      "notes": [
        {
          "freq": 880,
          "delay": 0,
          "duration": 0.48,
          "gain": 0.8,
          "type": "sine",
          "attack": 0.004,
          "harmonicFreq": 1318.5,
          "harmonicGain": 0.32
        },
        {
          "freq": 1760,
          "delay": 0.01,
          "duration": 0.26,
          "gain": 0.48,
          "type": "triangle",
          "attack": 0.004,
          "lowpassHz": 3600
        }
      ]
    },
    {
      "id": 4,
      "name": "ماريمبا سريعة",
      "desc": "طرقتان خشبيتان دافئتان وسريعتان",
      "notes": [
        {
          "freq": 587.33,
          "delay": 0,
          "duration": 0.16,
          "gain": 0.85,
          "type": "triangle",
          "attack": 0.003,
          "lowpassHz": 1900,
          "harmonicFreq": 1760,
          "harmonicGain": 0.18
        },
        {
          "freq": 880,
          "delay": 0.09,
          "duration": 0.24,
          "gain": 0.84,
          "type": "triangle",
          "attack": 0.003,
          "lowpassHz": 2400,
          "harmonicFreq": 2637,
          "harmonicGain": 0.16
        }
      ]
    },
    {
      "id": 5,
      "name": "صدى أنتيغرافيتي",
      "desc": "قوس نغمي صاعد من 4 نغمات سريعة",
      "notes": [
        {
          "freq": 554.37,
          "delay": 0,
          "duration": 0.2,
          "gain": 0.62,
          "type": "sine",
          "lowpassHz": 2800
        },
        {
          "freq": 698.46,
          "delay": 0.06,
          "duration": 0.22,
          "gain": 0.66,
          "type": "sine",
          "lowpassHz": 3000
        },
        {
          "freq": 830.61,
          "delay": 0.12,
          "duration": 0.25,
          "gain": 0.7,
          "type": "triangle",
          "lowpassHz": 3200
        },
        {
          "freq": 1108.73,
          "delay": 0.185,
          "duration": 0.4,
          "gain": 0.78,
          "type": "sine",
          "harmonicFreq": 2217.46,
          "harmonicGain": 0.22
        }
      ]
    },
    {
      "id": 6,
      "name": "قطرة زجاجية",
      "desc": "انزلاق ترددي ناعم صاعد ثم استقرار",
      "notes": [
        {
          "freq": 660,
          "freqEnd": 990,
          "delay": 0,
          "duration": 0.14,
          "gain": 0.78,
          "type": "sine",
          "attack": 0.004
        },
        {
          "freq": 1320,
          "delay": 0.11,
          "duration": 0.34,
          "gain": 0.76,
          "type": "sine",
          "harmonicFreq": 1980,
          "harmonicGain": 0.18,
          "lowpassHz": 3800
        }
      ]
    },
    {
      "id": 7,
      "name": "وتر ختام دافئ",
      "desc": "وتر متناغم فوري قصير وواضح",
      "notes": [
        {
          "freq": 523.25,
          "delay": 0,
          "duration": 0.38,
          "gain": 0.56,
          "type": "triangle",
          "lowpassHz": 2600
        },
        {
          "freq": 659.25,
          "delay": 0.012,
          "duration": 0.36,
          "gain": 0.58,
          "type": "sine"
        },
        {
          "freq": 783.99,
          "delay": 0.024,
          "duration": 0.4,
          "gain": 0.62,
          "type": "sine",
          "harmonicFreq": 1567.98,
          "harmonicGain": 0.2
        }
      ]
    },
    {
      "id": 8,
      "name": "تأكيد مزدوج حاد",
      "desc": "إيقاع رقمي نظيف وسريع وعالي الوضوح",
      "notes": [
        {
          "freq": 783.99,
          "delay": 0,
          "duration": 0.11,
          "gain": 0.76,
          "type": "square",
          "attack": 0.003,
          "lowpassHz": 2600,
          "highpassHz": 500
        },
        {
          "freq": 1174.66,
          "delay": 0.085,
          "duration": 0.22,
          "gain": 0.78,
          "type": "sine",
          "attack": 0.003,
          "harmonicFreq": 2349.3,
          "harmonicGain": 0.2,
          "highpassHz": 500
        }
      ]
    },
    {
      "id": 9,
      "name": "نغمة كلود الخشبية",
      "desc": "رنة هادئة عميقة ثم لمسة علوية",
      "notes": [
        {
          "freq": 587.33,
          "delay": 0,
          "duration": 0.24,
          "gain": 0.76,
          "type": "sine",
          "harmonicFreq": 1174.66,
          "harmonicGain": 0.24,
          "lowpassHz": 2200
        },
        {
          "freq": 739.99,
          "delay": 0.095,
          "duration": 0.24,
          "gain": 0.74,
          "type": "triangle",
          "lowpassHz": 2400
        },
        {
          "freq": 880,
          "delay": 0.19,
          "duration": 0.34,
          "gain": 0.78,
          "type": "sine",
          "harmonicFreq": 1760,
          "harmonicGain": 0.18
        }
      ]
    },
    {
      "id": 10,
      "name": "إشارة نجاح مشرقة",
      "desc": "قفزة خامسة ثم أوكتاف سريع لامع",
      "notes": [
        {
          "freq": 698.46,
          "delay": 0,
          "duration": 0.14,
          "gain": 0.72,
          "type": "triangle",
          "lowpassHz": 3200
        },
        {
          "freq": 1046.5,
          "delay": 0.075,
          "duration": 0.15,
          "gain": 0.74,
          "type": "sine",
          "harmonicFreq": 1567.98,
          "harmonicGain": 0.16
        },
        {
          "freq": 1396.91,
          "delay": 0.15,
          "duration": 0.34,
          "gain": 0.78,
          "type": "sine",
          "harmonicFreq": 2793.8,
          "harmonicGain": 0.14,
          "lowpassHz": 4200
        }
      ]
    }
  ],
  "attention": [
    {
      "id": 1,
      "name": "نداء ثنائي واضح",
      "desc": "نغمتان متصاعدتان تلفتان الانتباه فوراً",
      "notes": [
        {
          "freq": 783.99,
          "delay": 0,
          "duration": 0.18,
          "gain": 0.8,
          "type": "sine",
          "harmonicFreq": 1567.98,
          "harmonicGain": 0.24
        },
        {
          "freq": 987.77,
          "delay": 0.115,
          "duration": 0.28,
          "gain": 0.82,
          "type": "sine",
          "harmonicFreq": 1975.53,
          "harmonicGain": 0.24
        }
      ]
    },
    {
      "id": 2,
      "name": "نبضة ثلاثية دافئة",
      "desc": "إيقاع سؤال لطيف ومسموع بوضوح",
      "notes": [
        {
          "freq": 698.46,
          "delay": 0,
          "duration": 0.14,
          "gain": 0.74,
          "type": "triangle",
          "lowpassHz": 2900
        },
        {
          "freq": 880,
          "delay": 0.09,
          "duration": 0.15,
          "gain": 0.78,
          "type": "sine",
          "harmonicFreq": 1760,
          "harmonicGain": 0.18
        },
        {
          "freq": 1046.5,
          "delay": 0.185,
          "duration": 0.28,
          "gain": 0.8,
          "type": "sine",
          "harmonicFreq": 2093,
          "harmonicGain": 0.2
        }
      ]
    },
    {
      "id": 3,
      "name": "طرق لطيف مزدوج",
      "desc": "طرقتان متقاربتان بنبرة خشبية حاضرة",
      "notes": [
        {
          "freq": 880,
          "freqEnd": 740,
          "delay": 0,
          "duration": 0.11,
          "gain": 0.86,
          "type": "triangle",
          "attack": 0.003,
          "lowpassHz": 2100
        },
        {
          "freq": 987.77,
          "freqEnd": 880,
          "delay": 0.145,
          "duration": 0.16,
          "gain": 0.86,
          "type": "triangle",
          "attack": 0.003,
          "lowpassHz": 2400
        }
      ]
    },
    {
      "id": 4,
      "name": "جرس استدعاء ناعم",
      "desc": "رنة ثلاثية بنهاية معلّقة للاستفهام",
      "notes": [
        {
          "freq": 659.25,
          "delay": 0,
          "duration": 0.16,
          "gain": 0.74,
          "type": "sine",
          "harmonicFreq": 1318.5,
          "harmonicGain": 0.2
        },
        {
          "freq": 880,
          "delay": 0.095,
          "duration": 0.17,
          "gain": 0.78,
          "type": "sine"
        },
        {
          "freq": 783.99,
          "delay": 0.2,
          "duration": 0.29,
          "gain": 0.76,
          "type": "sine",
          "harmonicFreq": 1567.98,
          "harmonicGain": 0.22
        }
      ]
    },
    {
      "id": 5,
      "name": "إشارة رادار حديثة",
      "desc": "ومضتان نقيتان عاليتا الوضوح",
      "notes": [
        {
          "freq": 1046.5,
          "delay": 0,
          "duration": 0.12,
          "gain": 0.78,
          "type": "sine",
          "attack": 0.004,
          "highpassHz": 600
        },
        {
          "freq": 1318.51,
          "delay": 0.135,
          "duration": 0.22,
          "gain": 0.82,
          "type": "sine",
          "attack": 0.004,
          "harmonicFreq": 2637,
          "harmonicGain": 0.18,
          "highpassHz": 600
        }
      ]
    },
    {
      "id": 6,
      "name": "تذكير هارموني",
      "desc": "نغمة مزدوجة بتوافق ثالث كبير دافئ",
      "notes": [
        {
          "freq": 587.33,
          "delay": 0,
          "duration": 0.17,
          "gain": 0.6,
          "type": "sine"
        },
        {
          "freq": 739.99,
          "delay": 0,
          "duration": 0.17,
          "gain": 0.56,
          "type": "triangle",
          "lowpassHz": 2600
        },
        {
          "freq": 659.25,
          "delay": 0.145,
          "duration": 0.28,
          "gain": 0.62,
          "type": "sine"
        },
        {
          "freq": 830.61,
          "delay": 0.145,
          "duration": 0.28,
          "gain": 0.58,
          "type": "triangle",
          "lowpassHz": 2800
        }
      ]
    },
    {
      "id": 7,
      "name": "انزلاق تنبيه لطيف",
      "desc": "نغمة منزلقة صاعدة تنبّه دون إزعاج",
      "notes": [
        {
          "freq": 620,
          "freqEnd": 930,
          "delay": 0,
          "duration": 0.14,
          "gain": 0.78,
          "type": "sine",
          "attack": 0.005
        },
        {
          "freq": 680,
          "freqEnd": 1046.5,
          "delay": 0.165,
          "duration": 0.19,
          "gain": 0.82,
          "type": "sine",
          "attack": 0.005
        }
      ]
    },
    {
      "id": 8,
      "name": "جرس محطة قصير",
      "desc": "ثلاث نغمات كلاسيكية واضحة ورنانة",
      "notes": [
        {
          "freq": 987.77,
          "delay": 0,
          "duration": 0.14,
          "gain": 0.78,
          "type": "sine",
          "harmonicFreq": 1975.5,
          "harmonicGain": 0.18
        },
        {
          "freq": 783.99,
          "delay": 0.1,
          "duration": 0.14,
          "gain": 0.74,
          "type": "sine"
        },
        {
          "freq": 987.77,
          "delay": 0.2,
          "duration": 0.28,
          "gain": 0.8,
          "type": "triangle",
          "lowpassHz": 3200
        }
      ]
    },
    {
      "id": 9,
      "name": "نبضة كهرومغناطيسية",
      "desc": "نقرة رقمية حادة مزدوجة سريعة",
      "notes": [
        {
          "freq": 880,
          "delay": 0,
          "duration": 0.09,
          "gain": 0.78,
          "type": "square",
          "attack": 0.003,
          "lowpassHz": 2300,
          "highpassHz": 520
        },
        {
          "freq": 1174.66,
          "delay": 0.095,
          "duration": 0.16,
          "gain": 0.8,
          "type": "square",
          "attack": 0.003,
          "lowpassHz": 2500,
          "highpassHz": 520
        }
      ]
    },
    {
      "id": 10,
      "name": "نداء كريستالي متزن",
      "desc": "ثلاث نقرات زجاجية متزنة ومشرقة",
      "notes": [
        {
          "freq": 1046.5,
          "delay": 0,
          "duration": 0.13,
          "gain": 0.74,
          "type": "sine",
          "harmonicFreq": 2093,
          "harmonicGain": 0.22
        },
        {
          "freq": 783.99,
          "delay": 0.105,
          "duration": 0.13,
          "gain": 0.7,
          "type": "sine"
        },
        {
          "freq": 1046.5,
          "delay": 0.21,
          "duration": 0.28,
          "gain": 0.8,
          "type": "sine",
          "harmonicFreq": 2093,
          "harmonicGain": 0.28
        }
      ]
    }
  ],
  "error": [
    {
      "id": 1,
      "name": "هبوط حازم مزدوج",
      "desc": "نغمتان هابطتان واضحتان للتحذير الفوري",
      "notes": [
        {
          "freq": 329.63,
          "delay": 0,
          "duration": 0.18,
          "gain": 0.82,
          "type": "triangle",
          "lowpassHz": 1500,
          "harmonicFreq": 659.25,
          "harmonicGain": 0.28
        },
        {
          "freq": 261.63,
          "delay": 0.12,
          "duration": 0.3,
          "gain": 0.84,
          "type": "triangle",
          "lowpassHz": 1400,
          "harmonicFreq": 523.25,
          "harmonicGain": 0.26
        }
      ]
    },
    {
      "id": 2,
      "name": "إنذار منخفض مزدوج",
      "desc": "نبضتان قصيرتان بنبرة تحذير مصفّاة",
      "notes": [
        {
          "freq": 340,
          "delay": 0,
          "duration": 0.14,
          "gain": 0.76,
          "type": "sawtooth",
          "attack": 0.004,
          "lowpassHz": 1150,
          "harmonicFreq": 680,
          "harmonicGain": 0.18
        },
        {
          "freq": 260,
          "delay": 0.145,
          "duration": 0.24,
          "gain": 0.78,
          "type": "sawtooth",
          "attack": 0.004,
          "lowpassHz": 980,
          "harmonicFreq": 520,
          "harmonicGain": 0.18
        }
      ]
    },
    {
      "id": 3,
      "name": "إيقاف مكتبي واضح",
      "desc": "ثلاثية هابطة قصيرة ومميزة للأخطاء",
      "notes": [
        {
          "freq": 311.13,
          "delay": 0,
          "duration": 0.14,
          "gain": 0.78,
          "type": "triangle",
          "lowpassHz": 1600,
          "harmonicFreq": 622.25,
          "harmonicGain": 0.28
        },
        {
          "freq": 293.66,
          "delay": 0.1,
          "duration": 0.14,
          "gain": 0.76,
          "type": "triangle",
          "lowpassHz": 1500,
          "harmonicFreq": 587.33,
          "harmonicGain": 0.26
        },
        {
          "freq": 246.94,
          "delay": 0.2,
          "duration": 0.3,
          "gain": 0.84,
          "type": "triangle",
          "lowpassHz": 1300,
          "harmonicFreq": 493.88,
          "harmonicGain": 0.28
        }
      ]
    },
    {
      "id": 4,
      "name": "طرق مكتوم مزدوج",
      "desc": "صوت تعثّر هادئ غير مزعج لكنه مسموع",
      "notes": [
        {
          "freq": 290,
          "freqEnd": 220,
          "delay": 0,
          "duration": 0.13,
          "gain": 0.86,
          "type": "sine",
          "harmonicFreq": 580,
          "harmonicGain": 0.26
        },
        {
          "freq": 270,
          "freqEnd": 195,
          "delay": 0.145,
          "duration": 0.2,
          "gain": 0.86,
          "type": "sine",
          "harmonicFreq": 540,
          "harmonicGain": 0.24
        }
      ]
    },
    {
      "id": 5,
      "name": "تحذير تقني قصير",
      "desc": "نبضة مربعة مصفّاة هابطة وحاسمة",
      "notes": [
        {
          "freq": 420,
          "delay": 0,
          "duration": 0.12,
          "gain": 0.72,
          "type": "square",
          "attack": 0.004,
          "lowpassHz": 1100
        },
        {
          "freq": 310,
          "delay": 0.125,
          "duration": 0.22,
          "gain": 0.76,
          "type": "square",
          "attack": 0.004,
          "lowpassHz": 980
        }
      ]
    },
    {
      "id": 6,
      "name": "تنبيه ثلاثي النغمة",
      "desc": "فواصل صغيرة تنبّه لوقوع خطأ فوري",
      "notes": [
        {
          "freq": 392,
          "delay": 0,
          "duration": 0.12,
          "gain": 0.78,
          "type": "triangle",
          "lowpassHz": 1700,
          "harmonicFreq": 784,
          "harmonicGain": 0.22
        },
        {
          "freq": 369.99,
          "delay": 0.1,
          "duration": 0.12,
          "gain": 0.78,
          "type": "triangle",
          "lowpassHz": 1600,
          "harmonicFreq": 740,
          "harmonicGain": 0.22
        },
        {
          "freq": 293.66,
          "delay": 0.2,
          "duration": 0.28,
          "gain": 0.82,
          "type": "triangle",
          "lowpassHz": 1400,
          "harmonicFreq": 587.3,
          "harmonicGain": 0.24
        }
      ]
    },
    {
      "id": 7,
      "name": "هبوط انزلاقي سريع",
      "desc": "انزلاق ترددي هابط قصير وواضح",
      "notes": [
        {
          "freq": 520,
          "freqEnd": 240,
          "delay": 0,
          "duration": 0.26,
          "gain": 0.82,
          "type": "sawtooth",
          "attack": 0.005,
          "lowpassHz": 1350
        },
        {
          "freq": 220,
          "delay": 0.19,
          "duration": 0.18,
          "gain": 0.65,
          "type": "triangle",
          "lowpassHz": 900,
          "harmonicFreq": 440,
          "harmonicGain": 0.2
        }
      ]
    },
    {
      "id": 8,
      "name": "جرس تعثّر معدني",
      "desc": "نغمتان متنافرتان خفيفتان ثم استقرار منخفض",
      "notes": [
        {
          "freq": 329.63,
          "delay": 0,
          "duration": 0.16,
          "gain": 0.56,
          "type": "triangle",
          "lowpassHz": 1650
        },
        {
          "freq": 311.13,
          "delay": 0.015,
          "duration": 0.16,
          "gain": 0.54,
          "type": "triangle",
          "lowpassHz": 1650
        },
        {
          "freq": 246.94,
          "delay": 0.14,
          "duration": 0.28,
          "gain": 0.8,
          "type": "triangle",
          "lowpassHz": 1200,
          "harmonicFreq": 493.88,
          "harmonicGain": 0.24
        }
      ]
    },
    {
      "id": 9,
      "name": "نبضة تنبيه عميقة",
      "desc": "إيقاعان منخفضان مع توافق لوضوح السماعات",
      "notes": [
        {
          "freq": 220,
          "delay": 0,
          "duration": 0.16,
          "gain": 0.84,
          "type": "triangle",
          "harmonicFreq": 660,
          "harmonicGain": 0.3,
          "lowpassHz": 1400
        },
        {
          "freq": 185,
          "delay": 0.16,
          "duration": 0.26,
          "gain": 0.84,
          "type": "triangle",
          "harmonicFreq": 555,
          "harmonicGain": 0.28,
          "lowpassHz": 1200
        }
      ]
    },
    {
      "id": 10,
      "name": "إشارة توقف حادة",
      "desc": "نقرتان قصيرتان منخفضتان حاسمتان",
      "notes": [
        {
          "freq": 350,
          "delay": 0,
          "duration": 0.09,
          "gain": 0.82,
          "type": "square",
          "attack": 0.003,
          "lowpassHz": 1300
        },
        {
          "freq": 233.08,
          "delay": 0.11,
          "duration": 0.22,
          "gain": 0.84,
          "type": "sawtooth",
          "attack": 0.003,
          "lowpassHz": 1100
        }
      ]
    }
  ]
};

export function getChatSoundSample(
  kind: ChatSoundKind,
  sampleId: number,
): SoundSampleSpec {
  const list = CHAT_SOUND_SAMPLES[kind];
  const clamped = Math.max(
    SOUND_SAMPLE_MIN,
    Math.min(SOUND_SAMPLE_MAX, Math.round(Number.isFinite(sampleId) ? sampleId : DEFAULT_CHAT_SOUND_SAMPLES[kind])),
  );
  return list.find((s) => s.id === clamped) ?? list[0]!;
}
