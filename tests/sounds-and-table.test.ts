import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tableToCsv, tableToMarkdown } from "../src/app/table-utils";
import {
  isSoundEventEnabled,
  isSystemNotificationSilencerActive,
  matchesSoundScope,
  playPersonaSound,
  playSynthesizedSound,
  resetAudioContextForTest,
  resetSoundDedupeCache,
  shouldPlaySoundEvent,
  syncSystemNotificationSilencer,
} from "../src/app/sounds";
import {
  CHAT_SOUND_SAMPLES,
  tryAcquireCrossPluginSoundLock,
} from "../src/shared/sound-catalog";
import { DEFAULT_PREFERENCES } from "../src/shared/preferences";

describe("table-utils", () => {
  it("serializes HTML tables to escaped Markdown and RFC 4180 CSV", () => {
    const table = document.createElement("table");
    table.innerHTML = `
      <thead>
        <tr><th>Name</th><th>Notes</th><th>Count</th></tr>
      </thead>
      <tbody>
        <tr><td>Alpha</td><td>a | b</td><td>12</td></tr>
        <tr><td>Beta, Inc</td><td>"quoted"</td><td>340</td></tr>
      </tbody>
    `;

    expect(tableToMarkdown(table)).toBe(
      [
        "| Name | Notes | Count |",
        "| --- | --- | --- |",
        "| Alpha | a \\| b | 12 |",
        '| Beta, Inc | "quoted" | 340 |',
      ].join("\n"),
    );

    expect(tableToCsv(table)).toBe(
      [
        "Name,Notes,Count",
        "Alpha,a | b,12",
        '"Beta, Inc","""quoted""",340',
      ].join("\n"),
    );
  });

  it("handles tables without thead using the first row as header", () => {
    const table = document.createElement("table");
    table.innerHTML = "<tr><td>K</td><td>V</td></tr><tr><td>One</td><td>1</td></tr>";
    expect(tableToMarkdown(table)).toBe("| K | V |\n| --- | --- |\n| One | 1 |");
    expect(tableToCsv(table)).toBe("K,V\nOne,1");
  });
});

describe("sounds logic", () => {
  afterEach(() => {
    resetSoundDedupeCache();
  });

  it("deduplicates duplicate thread events, attention->done bursts, and rapid cross-tab bursts", () => {
    expect(shouldPlaySoundEvent("thr_1", "error", 1000, 900)).toBe(true);
    expect(shouldPlaySoundEvent("thr_1", "error", 1500, 900)).toBe(false);
    expect(shouldPlaySoundEvent("thr_1", "done", 1500, 900)).toBe(true);
    // Global burst suppression (< 250ms) prevents simultaneous double chimes
    expect(shouldPlaySoundEvent("thr_2", "error", 1600, 900)).toBe(false);
    expect(shouldPlaySoundEvent("thr_2", "error", 1800, 900)).toBe(true);
    expect(shouldPlaySoundEvent("thr_1", "error", 2100, 900)).toBe(true);

    // Suppress done right after attention on the same thread (< 1800ms)
    expect(shouldPlaySoundEvent("thr_a", "attention", 5000, 1500)).toBe(true);
    expect(shouldPlaySoundEvent("thr_a", "done", 6000, 1500)).toBe(false);
    expect(shouldPlaySoundEvent("thr_a", "done", 7000, 1500)).toBe(true);
  });

  it("respects sound scope and per-event toggles", () => {
    expect(matchesSoundScope("always", "t1", "t1", true)).toBe(true);
    expect(matchesSoundScope("current-only", "t1", "t1", true)).toBe(true);
    expect(matchesSoundScope("current-only", "t2", "t1", true)).toBe(false);
    expect(matchesSoundScope("unfocused-or-other", "t1", "t1", true)).toBe(false);
    expect(matchesSoundScope("unfocused-or-other", "t1", "t1", false)).toBe(true);
    expect(matchesSoundScope("unfocused-or-other", "t2", "t1", true)).toBe(true);

    expect(
      isSoundEventEnabled({ ...DEFAULT_PREFERENCES, soundOnDone: false }, "done"),
    ).toBe(false);
    expect(isSoundEventEnabled(DEFAULT_PREFERENCES, "attention")).toBe(true);
    expect(isSoundEventEnabled(DEFAULT_PREFERENCES, "error")).toBe(true);
  });

  it("handles claude marimba sound pack cleanly when AudioContext is unavailable or mocked", () => {
    expect(playSynthesizedSound("off", "done", 65)).toBe(false);
    expect(playSynthesizedSound("claude", "done", 0)).toBe(false);
    expect(playSynthesizedSound("claude", "done", 65)).toBe(false);

    const noop = () => {};
    class MockAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      createOscillator() {
        return {
          type: "sine",
          frequency: { setValueAtTime: noop },
          connect: noop,
          start: noop,
          stop: noop,
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime: noop, exponentialRampToValueAtTime: noop },
          connect: noop,
        };
      }
      createBiquadFilter() {
        return {
          type: "lowpass",
          frequency: { setValueAtTime: noop },
          connect: noop,
        };
      }
      resume() {
        return Promise.resolve();
      }
    }

    const orig = (window as unknown as { AudioContext?: unknown }).AudioContext;
    (window as unknown as { AudioContext?: unknown }).AudioContext = MockAudioContext;
    try {
      expect(playSynthesizedSound("claude", "done", 65)).toBe(true);
      expect(playSynthesizedSound("claude", "attention", 65)).toBe(true);
      expect(playSynthesizedSound("claude", "error", 65)).toBe(true);
    } finally {
      (window as unknown as { AudioContext?: unknown }).AudioContext = orig;
    }
  });

  it("plays all 30 studio samples through Soft Limiter with 150% boost support", () => {
    let compressorCreated = 0;
    let maxMasterGain = 0;
    const noop = () => {};
    class LimiterMockAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      createDynamicsCompressor() {
        compressorCreated += 1;
        return {
          threshold: { setValueAtTime: noop },
          knee: { setValueAtTime: noop },
          ratio: { setValueAtTime: noop },
          attack: { setValueAtTime: noop },
          release: { setValueAtTime: noop },
          connect: noop,
        };
      }
      createOscillator() {
        return {
          type: "sine",
          frequency: { setValueAtTime: noop, exponentialRampToValueAtTime: noop },
          connect: noop,
          start: noop,
          stop: noop,
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime: (val: number) => {
              if (val > maxMasterGain) maxMasterGain = val;
            },
            exponentialRampToValueAtTime: noop,
          },
          connect: noop,
        };
      }
      createBiquadFilter() {
        return {
          type: "lowpass",
          frequency: { setValueAtTime: noop },
          connect: noop,
        };
      }
      resume() {
        return Promise.resolve();
      }
    }

    const orig = (window as unknown as { AudioContext?: unknown }).AudioContext;
    resetAudioContextForTest();
    (window as unknown as { AudioContext?: unknown }).AudioContext = LimiterMockAudioContext;
    try {
      for (const kind of ["done", "attention", "error"] as const) {
        expect(CHAT_SOUND_SAMPLES[kind]).toHaveLength(10);
        for (const sample of CHAT_SOUND_SAMPLES[kind]) {
          expect(playSynthesizedSound("studio", kind, 100, sample.id)).toBe(true);
        }
      }
      expect(compressorCreated).toBe(30);
      expect(maxMasterGain).toBeGreaterThan(0.9);
      expect(playSynthesizedSound("studio", "done", 150, 9)).toBe(true);
      expect(maxMasterGain).toBeGreaterThan(1.3);
    } finally {
      resetAudioContextForTest();
      (window as unknown as { AudioContext?: unknown }).AudioContext = orig;
    }
  });

  it("silences OS Notification sound via safe Proxy while preserving visual options", () => {
    const captured: Array<{ title: string; options?: NotificationOptions }> = [];
    class MockNotification {
      static permission: NotificationPermission = "granted";
      static requestPermission = () => Promise.resolve("granted" as NotificationPermission);
      constructor(title: string, options?: NotificationOptions) {
        captured.push({ title, options });
      }
    }
    const orig = (window as unknown as { Notification?: unknown }).Notification;
    (window as unknown as { Notification?: unknown }).Notification = MockNotification;
    try {
      expect(syncSystemNotificationSilencer(true)).toBe(true);
      expect(isSystemNotificationSilencerActive()).toBe(true);
      new window.Notification("Cloudroom", { body: "Done" });
      expect(captured[0]).toEqual({
        title: "Cloudroom",
        options: { body: "Done", silent: true },
      });
      expect(window.Notification.permission).toBe("granted");

      syncSystemNotificationSilencer(false);
      expect(isSystemNotificationSilencerActive()).toBe(false);
      new window.Notification("Cloudroom 2", { body: "Loud" });
      expect(captured[1]).toEqual({
        title: "Cloudroom 2",
        options: { body: "Loud" },
      });
    } finally {
      syncSystemNotificationSilencer(false);
      (window as unknown as { Notification?: unknown }).Notification = orig;
    }
  });

  it("deduplicates sounds across chat-personas and command-center", () => {
    resetSoundDedupeCache();
    expect(
      tryAcquireCrossPluginSoundLock({
        source: "command-center",
        kind: "cc_approval",
        threadId: "t1",
        now: 1000,
      }),
    ).toBe(true);
    expect(
      tryAcquireCrossPluginSoundLock({
        source: "chat-personas",
        kind: "done",
        threadId: "t1",
        now: 2000,
      }),
    ).toBe(false);
    expect(
      tryAcquireCrossPluginSoundLock({
        source: "chat-personas",
        kind: "done",
        threadId: "t1",
        now: 3500,
      }),
    ).toBe(true);
    expect(
      playPersonaSound(
        { ...DEFAULT_PREFERENCES, soundVolume: 100, soundPack: "studio" },
        "done",
        { threadId: "t2", force: false },
      ),
    ).toBe(false);
    resetSoundDedupeCache();
  });
});

describe("follow-ups and long prompt bubble CSS contracts", () => {
  it("styles native Follow-ups v2 in a single column without legacy DOM overrides and removes duplicated Show more tail", () => {
    const css = readFileSync(path.resolve(__dirname, "../app.css"), "utf-8");
    expect(css).toContain(".cp-fu-banner");
    expect(css).toContain(".cp-fu-list");
    expect(css).toContain(".cp-fu-option");
    expect(css).toContain(".cp-fu-popover");
    expect(css).toContain(".cp-fu-icon-btn");
    expect(css).not.toContain('[data-room-plugin="followups"]');
    expect(css).not.toContain("minmax(260px, 1fr)");
    expect(css).not.toContain("nth-child(odd)");
    expect(css).toContain('+ div[aria-hidden="true"]');
    expect(css).toContain('[data-user-message-bubble] button[aria-expanded]');
    expect(css).toContain("mask-image: linear-gradient(to bottom, #000 68%, transparent 100%) !important;");
    expect(css).toContain('[data-cp-sidebar-credits="true"]');
    expect(css).toContain(".cp-enhance-banner");
  });
});
