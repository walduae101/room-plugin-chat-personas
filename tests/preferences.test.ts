import { describe, expect, it } from "vitest";
import {
  DEFAULT_PREFERENCES,
  CHAT_FONT_SIZE_DEFAULT,
  CODE_FONT_SIZE_DEFAULT,
  SIDEBAR_FONT_SIZE_DEFAULT,
  computeDisabledFeatureTokens,
  deriveBalancedFontSizes,
  hasCustomFontSizes,
  normalizePreferences,
  partialPreferencesSchema,
  preferencesSchema,
  resolveEffectiveSoundPack,
  soundEventPayloadSchema,
} from "../src/shared/preferences";
import { buildPonytailInstructions } from "../src/server/prompt-enhancer";
import { clearRootAttributes, syncRootAttributes } from "../src/app/chat-enhancer";

describe("preferences", () => {
  it("normalizes missing or invalid values onto safe defaults", () => {
    const normalized = normalizePreferences({
      preset: "unknown",
      codexAccent: "rainbow",
      density: 123,
      chatFontSize: 99,
      codeFontSize: 2,
      sidebarFontSize: Number.NaN,
      soundVolume: 180,
      enableTables: false,
      soundPack: "bogus",
    });

    expect(normalized.preset).toBe(DEFAULT_PREFERENCES.preset);
    expect(normalized.codexAccent).toBe("violet");
    expect(normalized.density).toBe(DEFAULT_PREFERENCES.density);
    expect(normalized.chatFontSize).toBe(24);
    expect(normalized.codeFontSize).toBe(10);
    expect(normalized.sidebarFontSize).toBe(SIDEBAR_FONT_SIZE_DEFAULT);
    expect(normalized.soundVolume).toBe(150);
    expect(normalized.enableTables).toBe(false);
    expect(normalized.soundPack).toBe("studio");
    expect(normalized.soundDoneSample).toBe(9);
    expect(normalized.soundAttentionSample).toBe(6);
    expect(normalized.soundErrorSample).toBe(3);
    expect(normalized.silenceSystemNotifications).toBe(true);
  });

  it("clamps font sizes and derives balanced proportional presets", () => {
    expect(normalizePreferences({ chatFontSize: 5 }).chatFontSize).toBe(11);
    expect(normalizePreferences({ chatFontSize: 16.6 }).chatFontSize).toBe(17);
    expect(normalizePreferences({ codeFontSize: 30 }).codeFontSize).toBe(20);
    expect(normalizePreferences({ sidebarFontSize: 4 }).sidebarFontSize).toBe(11);
    expect(normalizePreferences({ sidebarFontSize: 40 }).sidebarFontSize).toBe(18);

    expect(hasCustomFontSizes(DEFAULT_PREFERENCES)).toBe(false);
    expect(
      hasCustomFontSizes({ ...DEFAULT_PREFERENCES, chatFontSize: 18 }),
    ).toBe(true);

    expect(deriveBalancedFontSizes(19)).toEqual({
      chatFontSize: 19,
      codeFontSize: 17,
      sidebarFontSize: 18,
    });
    expect(deriveBalancedFontSizes(11)).toEqual({
      chatFontSize: 11,
      codeFontSize: 10,
      sidebarFontSize: 11,
    });
    expect(deriveBalancedFontSizes(CHAT_FONT_SIZE_DEFAULT)).toEqual({
      chatFontSize: CHAT_FONT_SIZE_DEFAULT,
      codeFontSize: CODE_FONT_SIZE_DEFAULT,
      sidebarFontSize: SIDEBAR_FONT_SIZE_DEFAULT,
    });
  });

  it("clamps negative, fractional, and boosted sound volumes", () => {
    expect(normalizePreferences({ soundVolume: -15 }).soundVolume).toBe(0);
    expect(normalizePreferences({ soundVolume: 42.6 }).soundVolume).toBe(43);
    expect(normalizePreferences({ soundVolume: 135 }).soundVolume).toBe(135);
    expect(normalizePreferences({ soundVolume: 180 }).soundVolume).toBe(150);
    expect(normalizePreferences({ soundVolume: Number.NaN }).soundVolume).toBe(
      DEFAULT_PREFERENCES.soundVolume,
    );
    expect(normalizePreferences({ soundDoneSample: 99 }).soundDoneSample).toBe(10);
    expect(normalizePreferences({ soundAttentionSample: 0 }).soundAttentionSample).toBe(1);
    expect(normalizePreferences({ soundErrorSample: 3.6 }).soundErrorSample).toBe(4);
  });

  it("validates strict schemas and partial updates", () => {
    expect(preferencesSchema.safeParse(DEFAULT_PREFERENCES).success).toBe(true);
    expect(
      partialPreferencesSchema.safeParse({ preset: "antigravity" }).success,
    ).toBe(true);
    expect(
      partialPreferencesSchema.safeParse({
        preset: "claude",
        codexAccent: "neutral",
        chatFontSize: 18,
        enableAppChrome: false,
      }).success,
    ).toBe(true);
    expect(
      partialPreferencesSchema.safeParse({ chatFontSize: 50 }).success,
    ).toBe(false);
    expect(
      partialPreferencesSchema.safeParse({ preset: "antigravity", extra: 1 }).success,
    ).toBe(false);
  });

  it("computes disabled feature tokens in deterministic order", () => {
    expect(computeDisabledFeatureTokens(DEFAULT_PREFERENCES)).toBe("");
    expect(
      computeDisabledFeatureTokens({
        enableFonts: false,
        enableLayout: true,
        enableAppChrome: false,
        enableProviderBrandColors: false,
        enableLinks: false,
        enableTables: true,
        enableInteractions: false,
        enableLayoutPolish: false,
        hideSidebarUsageOutsidePopover: false,
        followupsHideDetails: false,
        followupsAlwaysExpand: false,
      }),
    ).toBe(
      "fonts chrome brand-colors links interactions polish sidebar-clean followups-hide-details followups-expand",
    );
  });

  it("defaults Ponytail to full and prompt enhancer to auto/balanced with legacy migration", () => {
    expect(DEFAULT_PREFERENCES.ponytailMode).toBe("full");
    expect(DEFAULT_PREFERENCES.promptEnhancerMode).toBe("auto");
    expect(DEFAULT_PREFERENCES.promptEnhancerStyle).toBe("balanced");
    expect(DEFAULT_PREFERENCES.enablePromptEnhancer).toBe(true);
    expect(DEFAULT_PREFERENCES.promptEnhancerAutoReview).toBe(true);
    expect(
      normalizePreferences({ enablePromptEnhancer: false }).promptEnhancerMode,
    ).toBe("off");
    expect(
      normalizePreferences({
        enablePromptEnhancer: true,
        promptEnhancerAutoReview: false,
      }).promptEnhancerMode,
    ).toBe("manual");
    expect(
      normalizePreferences({ promptEnhancerMode: "off" }).enablePromptEnhancer,
    ).toBe(false);
    expect(
      normalizePreferences({ promptEnhancerMode: "manual" }).promptEnhancerAutoReview,
    ).toBe(false);
    expect(
      normalizePreferences({ promptEnhancerStyle: "concise" }).promptEnhancerStyle,
    ).toBe("concise");
    expect(DEFAULT_PREFERENCES.hideSidebarUsageOutsidePopover).toBe(true);
    expect(DEFAULT_PREFERENCES.followupsMode).toBe("auto");
    expect(DEFAULT_PREFERENCES.followupsSendMode).toBe("enhance-and-send");
    expect(DEFAULT_PREFERENCES.followupsCount).toBe(3);
    expect(normalizePreferences({ followupsCount: 99 }).followupsCount).toBe(5);
    expect(normalizePreferences({ followupsCount: 1 }).followupsCount).toBe(2);
    expect(normalizePreferences({ followupsMode: "manual" }).followupsMode).toBe("manual");
    expect(
      normalizePreferences({ followupsSendMode: "instant-send" }).followupsSendMode,
    ).toBe("instant-send");
    expect(DEFAULT_PREFERENCES.followupsHideDetails).toBe(true);
    expect(DEFAULT_PREFERENCES.followupsAlwaysExpand).toBe(true);
    expect(DEFAULT_PREFERENCES.followupsDirectSend).toBe(true);
    expect(buildPonytailInstructions("off")).toBeNull();
    expect(buildPonytailInstructions("lite")).toContain("Ponytail (Lite)");
    expect(buildPonytailInstructions("full")).toContain("Ponytail (Full)");
    expect(buildPonytailInstructions("ultra")).toContain("Ponytail (Ultra)");
  });

  it("supports codex-native sound pack and nativePlayed payload flag", () => {
    expect(
      resolveEffectiveSoundPack({ preset: "codex", soundPack: "codex-native" }),
    ).toBe("codex-native");
    expect(
      partialPreferencesSchema.safeParse({
        soundPack: "codex-native",
        enableProviderBrandColors: false,
        enablePatchPreview: false,
        enableCompactCommands: false,
        enableLayoutPolish: false,
      }).success,
    ).toBe(true);
    expect(
      soundEventPayloadSchema.safeParse({
        kind: "done",
        threadId: "thr_1",
        threadTitle: "Test",
        at: 123,
        nativePlayed: true,
      }).success,
    ).toBe(true);
  });

  it("resolves follow sound pack per active persona", () => {
    expect(resolveEffectiveSoundPack({ preset: "codex", soundPack: "follow" })).toBe(
      "codex",
    );
    expect(
      resolveEffectiveSoundPack({ preset: "antigravity", soundPack: "follow" }),
    ).toBe("antigravity");
    expect(resolveEffectiveSoundPack({ preset: "claude", soundPack: "follow" })).toBe(
      "claude",
    );
    expect(resolveEffectiveSoundPack({ preset: "default", soundPack: "follow" })).toBe(
      "codex",
    );
    expect(resolveEffectiveSoundPack({ preset: "codex", soundPack: "off" })).toBe("off");
    expect(
      resolveEffectiveSoundPack({ preset: "antigravity", soundPack: "codex-classic" }),
    ).toBe("codex-classic");
  });

  it("synchronizes root attributes and font-sizer CSS vars idempotently without touching root fontSize", () => {
    const el = document.createElement("div");
    el.style.fontSize = "110%";
    let setCalls = 0;
    const origSet = el.setAttribute.bind(el);
    el.setAttribute = (name: string, value: string) => {
      setCalls += 1;
      origSet(name, value);
    };

    syncRootAttributes(DEFAULT_PREFERENCES, el);
    // 4 attributes + inline style attribute mutation
    expect(setCalls).toBeGreaterThanOrEqual(4);
    expect(el.getAttribute("data-chat-persona")).toBe("codex");
    expect(el.getAttribute("data-chat-persona-accent")).toBe("violet");
    expect(el.getAttribute("data-chat-persona-density")).toBe("comfortable");
    expect(el.getAttribute("data-chat-persona-sized")).toBe("true");
    expect(el.getAttribute("data-chat-persona-off")).toBeNull();
    expect(el.style.getPropertyValue("--cp-chat-size")).toBe("15px");
    expect(el.style.getPropertyValue("--cp-code-size")).toBe("13px");
    expect(el.style.getPropertyValue("--cp-sidebar-size")).toBe("14px");
    // Must stay compatible with ui-scale plugin
    expect(el.style.fontSize).toBe("110%");

    const afterFirst = setCalls;
    // Calling again with identical preferences must perform zero writes.
    syncRootAttributes(DEFAULT_PREFERENCES, el);
    expect(setCalls).toBe(afterFirst);

    syncRootAttributes(
      {
        ...DEFAULT_PREFERENCES,
        preset: "default",
        codexAccent: "blue",
        chatFontSize: 18,
        enableFonts: false,
        enableAppChrome: false,
      },
      el,
    );
    expect(el.getAttribute("data-chat-persona-accent")).toBe("blue");
    expect(el.getAttribute("data-chat-persona-sized")).toBe("true");
    expect(el.getAttribute("data-chat-persona-off")).toBe("fonts chrome");
    expect(el.style.getPropertyValue("--cp-chat-size")).toBe("18px");
    expect(el.style.fontSize).toBe("110%");

    syncRootAttributes({ ...DEFAULT_PREFERENCES, preset: "default" }, el);
    expect(el.getAttribute("data-chat-persona-sized")).toBeNull();

    clearRootAttributes(el);
    expect(el.getAttribute("data-chat-persona")).toBeNull();
    expect(el.getAttribute("data-chat-persona-accent")).toBeNull();
    expect(el.getAttribute("data-chat-persona-density")).toBeNull();
    expect(el.getAttribute("data-chat-persona-sized")).toBeNull();
    expect(el.getAttribute("data-chat-persona-off")).toBeNull();
    expect(el.style.getPropertyValue("--cp-chat-size")).toBe("");
    expect(el.style.getPropertyValue("--cp-code-size")).toBe("");
    expect(el.style.getPropertyValue("--cp-sidebar-size")).toBe("");
    expect(el.style.fontSize).toBe("110%");
  });
});
