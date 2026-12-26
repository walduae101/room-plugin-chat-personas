// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@cloudroom-dev/plugin-sdk/testing";
import type { RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import type {
  ComposerMention,
  PluginComposerApi,
} from "@cloudroom-dev/plugin-sdk/app";
import plugin from "../server";
import {
  enhancePromptText,
  formatShortModelLabel,
} from "../src/server/prompt-enhancer";
import {
  ENHANCE_IDLE,
  cancelEnhanceRequest,
  formatChatModelDisplay,
  reconcileMentions,
  resetEnhanceStateForTests,
  runEnhanceDraft,
  shouldInterceptEnterForEnhance,
  undoEnhancedDraft,
  getEnhanceState,
  type EnhanceCallOutput,
} from "../src/app/prompt-enhancer-ui";

function makeMockRoom(overrides?: {
  completeImpl?: (args: Record<string, unknown>) => Promise<unknown>;
  systemInference?: string;
  systemFallback?: string;
  thread?: { id: string; providerId: string; title: string | null };
  execOpts?: { model: string; reasoningLevel: string };
  spawnOutput?: { output: string | null; error?: string | null };
  waitReject?: Error;
}) {
  const complete = vi.fn(
    overrides?.completeImpl ??
      (async () => ({
        enhanced_prompt: "Enhanced text",
        summary: "Clarified scope.",
      })),
  );
  const spawn = vi.fn(async () => ({ id: "thr_helper_1" }));
  const wait = vi.fn(async () => {
    if (overrides?.waitReject) throw overrides.waitReject;
    return { matched: true };
  });
  const output = vi.fn(
    async () =>
      overrides?.spawnOutput ?? {
        output: JSON.stringify({
          enhanced_prompt: "Hidden thread enhanced text",
          summary: "Improved via hidden thread.",
        }),
      },
  );
  const stop = vi.fn(async () => ({ ok: true, cancelledRetries: 0 }));
  const del = vi.fn(async () => ({ ok: true }));

  const room = {
    pluginId: "chat-personas",
    log: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    experimental_aiServices: {
      complete,
    },
    sdk: {
      system: {
        config: vi.fn(async () => ({
          aiServices: {
            inference: overrides?.systemInference ?? "codex/gpt-5-fallback",
            inferenceFallback: overrides?.systemFallback,
          },
        })),
      },
      projects: {
        list: vi.fn(async () => [
          { id: "proj_work", kind: "standard", name: "Work" },
          { id: "proj_personal", kind: "personal", name: "Personal" },
        ]),
      },
      threads: {
        get: vi.fn(
          async () =>
            overrides?.thread ?? {
              id: "thr_1",
              providerId: "acp-antigravity",
              title: "Demo thread",
            },
        ),
        defaultExecutionOptions: vi.fn(
          async () =>
            overrides?.execOpts ?? {
              model: "gemini-4-neon",
              reasoningLevel: "high",
            },
        ),
        timeline: vi.fn(async () => ({ rows: [] })),
        spawn,
        wait,
        output,
        stop,
        delete: del,
      },
    },
  } as unknown as RoomPluginApi;

  return { room, complete, spawn, wait, output, stop, del };
}

describe("prompt enhancer v2 server routing", () => {
  it("prioritizes live composer selection over thread and system defaults (Tier 1 direct)", async () => {
    const { room, complete, spawn } = makeMockRoom();
    const res = await enhancePromptText(room, {
      text: "fix login bug now please",
      style: "concise",
      providerId: "codex",
      model: "gpt-6.3-astra",
      reasoningLevel: "xhigh",
      threadId: "thr_1",
    });

    expect(res.ok).toBe(true);
    expect(res.source).toBe("ai-service");
    expect(res.providerId).toBe("codex");
    expect(res.model).toBe("gpt-6.3-astra");
    expect(res.modelLabel).toBe("gpt-6.3-astra");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0]?.[0]).toMatchObject({
      model: "codex/gpt-6.3-astra",
      reasoningEffort: "low",
    });
    expect(String(complete.mock.calls[0]?.[0].prompt)).toContain("Style: Concise");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("falls back to thread provider + defaultExecutionOptions when composer selection is omitted", async () => {
    const { room, complete } = makeMockRoom({
      thread: { id: "thr_2", providerId: "acp-antigravity", title: "RTL polish" },
      execOpts: { model: "gemini-4-neon", reasoningLevel: "none" },
    });

    const res = await enhancePromptText(room, {
      text: "improve spacing on mobile header",
      style: "detailed",
      threadId: "thr_2",
    });

    expect(res.ok).toBe(true);
    expect(res.source).toBe("ai-service");
    expect(res.providerId).toBe("acp-antigravity");
    expect(res.model).toBe("gemini-4-neon");
    expect(complete.mock.calls[0]?.[0]).toMatchObject({
      model: "acp-antigravity/gemini-4-neon",
      reasoningEffort: "none",
    });
    expect(String(complete.mock.calls[0]?.[0].prompt)).toContain("Style: Detailed");
  });

  it("routes non-aiService providers and multi-slash models through an ephemeral hidden thread and always cleans it up", async () => {
    const { room, complete, spawn, wait, output, stop, del } = makeMockRoom();

    const resPi = await enhancePromptText(room, {
      text: "refactor auth middleware cleanly",
      providerId: "pi",
      model: "openai/gpt-5",
      projectId: "proj_work",
    });

    expect(resPi.ok).toBe(true);
    expect(resPi.source).toBe("hidden-thread");
    expect(resPi.providerId).toBe("pi");
    expect(resPi.model).toBe("openai/gpt-5");
    expect(resPi.modelLabel).toBe("gpt-5");
    expect(complete).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj_personal",
        visibility: "hidden",
        providerId: "pi",
        model: "openai/gpt-5",
        reasoningLevel: "low",
        pluginMetadata: {
          role: "prompt-enhancer-helper",
          pluginId: "chat-personas",
        },
      }),
    );
    expect(wait).toHaveBeenCalledTimes(1);
    expect(output).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith({ threadId: "thr_helper_1" });
    expect(del).toHaveBeenCalledWith({
      threadId: "thr_helper_1",
      childThreadsConfirmed: true,
    });

    // Guaranteed cleanup even if wait throws
    const failing = makeMockRoom({
      waitReject: new Error("timeout waiting"),
    });
    const resFail = await enhancePromptText(failing.room, {
      text: "check error handling path",
      providerId: "cloudroom-agent",
      model: "claude-sonnet-4",
    });
    expect(resFail.ok).toBe(false);
    expect(resFail.source).toBe("error");
    expect(resFail.fallbackReason).toContain("timed out");
    expect(failing.stop).toHaveBeenCalledWith({ threadId: "thr_helper_1" });
    expect(failing.del).toHaveBeenCalledWith({
      threadId: "thr_helper_1",
      childThreadsConfirmed: true,
    });
  });

  it("enforces Decision 1A: never silently switches model on error, supports explicit fallback", async () => {
    const { room, complete } = makeMockRoom({
      systemInference: "codex/gpt-5-fallback",
      completeImpl: async (args) => {
        if (args.model === "acp-antigravity/gemini-4-neon") {
          throw new Error("429 quota exceeded");
        }
        return {
          enhanced_prompt: "Fallback enhanced prompt",
          summary: "Used fallback model.",
        };
      },
    });

    // Strict mode (default)
    const strictRes = await enhancePromptText(room, {
      text: "update docs for release notes",
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      allowFallback: false,
    });
    expect(strictRes.ok).toBe(false);
    expect(strictRes.source).toBe("error");
    expect(strictRes.enhanced).toBe("update docs for release notes");
    expect(strictRes.fallbackReason).toContain("Rate limit");
    expect(complete).toHaveBeenCalledTimes(1);

    // Explicit user-triggered fallback
    const fbRes = await enhancePromptText(room, {
      text: "update docs for release notes",
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      allowFallback: true,
    });
    expect(fbRes.ok).toBe(true);
    expect(fbRes.source).toBe("fallback");
    expect(fbRes.providerId).toBe("codex");
    expect(fbRes.model).toBe("gpt-5-fallback");
    expect(fbRes.enhanced).toBe("Fallback enhanced prompt");
  });

  it("skips Ponytail instructions for prompt-enhancer-helper threads and updates mode coherently via RPC", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "chat-personas" });
    await plugin(bb);

    const normalCfg = await harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ pluginMetadata: {} }),
    );
    expect(normalCfg.instructions).toContain("Ponytail (Full)");

    const helperCfg = await harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({
        pluginMetadata: { role: "prompt-enhancer-helper", pluginId: "chat-personas" },
      }),
    );
    expect(helperCfg.instructions).toBeNull();

    const mManual = (await harness.behavior.callRpc("setPreferences", {
      promptEnhancerMode: "manual",
      promptEnhancerStyle: "concise",
    })) as {
      preferences: {
        promptEnhancerMode: string;
        promptEnhancerStyle: string;
        enablePromptEnhancer: boolean;
        promptEnhancerAutoReview: boolean;
      };
    };
    expect(mManual.preferences.promptEnhancerMode).toBe("manual");
    expect(mManual.preferences.promptEnhancerStyle).toBe("concise");
    expect(mManual.preferences.enablePromptEnhancer).toBe(true);
    expect(mManual.preferences.promptEnhancerAutoReview).toBe(false);

    const mOff = (await harness.behavior.callRpc("setPreferences", {
      promptEnhancerMode: "off",
    })) as {
      preferences: {
        promptEnhancerMode: string;
        enablePromptEnhancer: boolean;
        promptEnhancerAutoReview: boolean;
      };
    };
    expect(mOff.preferences.enablePromptEnhancer).toBe(false);
    expect(mOff.preferences.promptEnhancerAutoReview).toBe(false);

    await harness.lifecycle.dispose();
  });
});

describe("prompt enhancer v2 client helpers", () => {
  it("formats labels, reconciles @mentions, and prevents Undo -> Enter re-enhance loop", async () => {
    resetEnhanceStateForTests();
    expect(formatShortModelLabel("pi", "openai/gpt-5")).toBe("gpt-5");
    expect(
      formatChatModelDisplay({ providerId: "codex", model: "gpt-6.3-astra" }),
    ).toBe("codex / gpt-6.3-astra");
    expect(formatChatModelDisplay(null)).toBe("Active chat model");

    const orig = "Please check @app.tsx and fix @utils.ts bugs";
    const mentions: ComposerMention[] = [
      {
        kind: "path",
        path: "app.tsx",
        source: "workspace",
        entryKind: "file",
        from: 13,
        to: 21,
        label: "@app.tsx",
      },
      {
        kind: "path",
        path: "utils.ts",
        source: "workspace",
        entryKind: "file",
        from: 30,
        to: 39,
        label: "@utils.ts",
      },
    ];
    const next = "Audit @app.tsx carefully, then fix every bug in @utils.ts.";
    const reconciled = reconcileMentions(orig, next, mentions);
    expect(reconciled.length).toBe(2);
    expect(next.slice(reconciled[0]!.from, reconciled[0]!.to)).toBe("@app.tsx");
    expect(next.slice(reconciled[1]!.from, reconciled[1]!.to)).toBe("@utils.ts");

    // Auto Enter interception rules
    expect(
      shouldInterceptEnterForEnhance({
        mode: "auto",
        text: "fix this login bug",
        state: ENHANCE_IDLE,
      }),
    ).toBe(true);
    expect(
      shouldInterceptEnterForEnhance({
        mode: "manual",
        text: "fix this login bug",
        state: ENHANCE_IDLE,
      }),
    ).toBe(false);
    expect(
      shouldInterceptEnterForEnhance({
        mode: "auto",
        text: "/plan do something big",
        state: ENHANCE_IDLE,
      }),
    ).toBe(false);
    expect(
      shouldInterceptEnterForEnhance({
        mode: "auto",
        text: "hi there",
        state: ENHANCE_IDLE,
      }),
    ).toBe(false);

    // Fake composer lifecycle: enhance -> review (preserving mentions) -> undo -> bypass loop
    let draftText = orig;
    let draftMentions: readonly ComposerMention[] = mentions;
    const setInputLock = vi.fn();
    const setTextEffect = vi.fn();
    const focus = vi.fn();
    const composer = {
      key: "thread:thr_demo",
      scope: { kind: "thread", threadId: "thr_demo" },
      selection: { providerId: "codex", model: "gpt-6.3-astra", reasoningLevel: "high" },
      get text() {
        return draftText;
      },
      get draft() {
        return { text: draftText, mentions: draftMentions, attachments: [] };
      },
      replace(arg: { text: string; mentions: readonly ComposerMention[] }) {
        draftText = arg.text;
        draftMentions = arg.mentions;
      },
      setInputLock,
      setTextEffect,
      focus,
    } as unknown as PluginComposerApi;

    await runEnhanceDraft(
      composer,
      async () => ({
        ok: true,
        enhanced: next,
        providerId: "codex",
        model: "gpt-6.3-astra",
        modelLabel: "gpt-6.3-astra",
        summary: "Clarified scope.",
        source: "ai-service",
      }),
      { style: "balanced" },
    );

    expect(draftText).toBe(next);
    expect(draftMentions.length).toBe(2);
    expect(setInputLock).toHaveBeenNthCalledWith(1, true);
    expect(setInputLock).toHaveBeenLastCalledWith(false);
    expect(setTextEffect).toHaveBeenNthCalledWith(1, { className: "cp-enhance-shimmer" });
    expect(setTextEffect).toHaveBeenLastCalledWith(null);

    undoEnhancedDraft(composer);
    expect(draftText).toBe(orig);
    expect(draftMentions).toEqual(mentions);
    const afterUndo = getEnhanceState(composer.key);
    expect(
      shouldInterceptEnterForEnhance({
        mode: "auto",
        text: draftText,
        state: afterUndo,
      }),
    ).toBe(false);

    // Cancel clears lock & shimmer immediately while in-flight
    let resolveDeferred: (v: EnhanceCallOutput) => void = () => undefined;
    const inflight = runEnhanceDraft(
      composer,
      () =>
        new Promise<EnhanceCallOutput>((resolve) => {
          resolveDeferred = resolve;
        }),
      { style: "concise" },
    );
    expect(getEnhanceState(composer.key).status).toBe("busy");
    cancelEnhanceRequest(composer);
    expect(getEnhanceState(composer.key).status).toBe("idle");
    resolveDeferred({
      ok: true,
      enhanced: "SHOULD NOT APPLY",
      providerId: "codex",
      model: "gpt-6.3-astra",
      modelLabel: "gpt-6.3-astra",
      summary: "late",
      source: "ai-service",
    });
    await inflight;
    expect(draftText).toBe(orig);
    resetEnhanceStateForTests();
  });
});
