// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { createFollowupsEngine } from "../src/server/followups-engine";
import { DEFAULT_PREFERENCES, type ChatPersonaPreferences } from "../src/shared/preferences";

function makeMockRoom(options?: {
  completeImpl?: (args: Record<string, unknown>) => Promise<unknown>;
  parentThread?: {
    id: string;
    providerId: string;
    title: string | null;
    status: string;
    activeBackgroundAgentCount: number;
  };
  spawnOutput?: string;
}) {
  const kvStore = new Map<string, unknown>();
  const published: Array<{ channel: string; payload: unknown }> = [];
  const complete = vi.fn(
    options?.completeImpl ??
      (async (args: Record<string, unknown>) => {
        const prompt = String(args.prompt ?? "");
        if (prompt.includes("Expand and sharpen")) {
          return { prompt: "Enhanced direct follow-up prompt ready for agent." };
        }
        return {
          options: [
            {
              title: "Add unit tests for auth",
              why: "Auth edge cases are still untested.",
              prompt: "Add unit tests covering expired tokens and invalid roles.",
            },
            {
              title: "Audit mobile header spacing",
              why: "RTL buttons may wrap below 390px.",
              prompt: "Check mobile header spacing at 390px RTL and ensure 48px targets.",
            },
            {
              title: "Update release notes",
              why: "Summarize the new defaults cleanly.",
              prompt: "Update release notes with the new defaults.",
            },
          ],
        };
      }),
  );

  const send = vi.fn(async (_args: Record<string, unknown>) => ({ ok: true }));
  const spawn = vi.fn(async () => ({ id: "thr_fu_helper" }));
  const wait = vi.fn(async () => ({ matched: true }));
  const output = vi.fn(async () => ({
    output:
      options?.spawnOutput ??
      JSON.stringify({
        options: [
          {
            title: "Run smoke checks",
            why: "Verify live path after changes.",
            prompt: "Run smoke checks on the updated endpoints.",
          },
          {
            title: "Review diff cleanly",
            why: "Catch unintended changes before commit.",
            prompt: "Review the git diff and flag any unrelated edits.",
          },
        ],
      }),
  }));
  const stop = vi.fn(async () => ({ ok: true, cancelledRetries: 0 }));
  const del = vi.fn(async () => ({ ok: true }));

  const room = {
    pluginId: "chat-personas",
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    realtime: {
      publish: vi.fn((channel: string, payload: unknown) => {
        published.push({ channel, payload });
      }),
    },
    storage: {
      kv: {
        get: vi.fn(async (key: string) => kvStore.get(key)),
        set: vi.fn(async (key: string, val: unknown) => {
          kvStore.set(key, val);
        }),
        delete: vi.fn(async (key: string) => {
          kvStore.delete(key);
        }),
        list: vi.fn(async () => [...kvStore.keys()]),
      },
    },
    experimental_aiServices: { complete },
    sdk: {
      system: {
        config: vi.fn(async () => ({
          aiServices: { inference: "codex/gpt-5-fallback" },
        })),
      },
      projects: {
        list: vi.fn(async () => [
          { id: "proj_personal", kind: "personal", name: "Personal" },
        ]),
      },
      threads: {
        get: vi.fn(
          async () =>
            options?.parentThread ?? {
              id: "thr_main",
              providerId: "codex",
              title: "Main thread",
              status: "idle",
              activeBackgroundAgentCount: 0,
            },
        ),
        defaultExecutionOptions: vi.fn(async () => ({
          model: "gpt-6.3-astra",
          reasoningLevel: "high",
        })),
        timeline: vi.fn(async () => ({
          rows: [
            { kind: "conversation", role: "user", text: "Fix auth flow" },
            {
              kind: "conversation",
              role: "assistant",
              text: "I fixed token refresh. Tests and mobile RTL header check remain.",
            },
          ],
        })),
        send,
        spawn,
        wait,
        output,
        stop,
        delete: del,
      },
    },
  } as unknown as RoomPluginApi;

  return { room, complete, send, spawn, wait, output, stop, del, published, kvStore };
}

describe("native Follow-ups v2 engine", () => {
  it("generates on thread.idle using the exact thread model, skips ineligible threads, and waits for children", async () => {
    let prefs: ChatPersonaPreferences = { ...DEFAULT_PREFERENCES };
    const { room, complete, published } = makeMockRoom();
    const engine = createFollowupsEngine(room, () => prefs);

    // Hidden thread is skipped
    await engine.handleThreadIdle({ id: "thr_hid", visibility: "hidden" });
    // Subagent thread is skipped
    await engine.handleThreadIdle({ id: "thr_sub", parentThreadId: "thr_main" });
    // Pending interaction is skipped
    await engine.handleThreadIdle({ id: "thr_int", hasPendingInteraction: true });
    // Command Center shows what its managers propose, and nobody sees a guess there
    await engine.handleThreadIdle({ id: "thr_gm", originPluginId: "command-center" });
    await engine.handleThreadIdle({ id: "thr_gm", originPluginId: "executive-center" });
    expect(complete).not.toHaveBeenCalled();

    // Thread with active children waits until child settles
    await engine.handleThreadIdle({ id: "thr_main", activeBackgroundAgentCount: 1 });
    expect(complete).not.toHaveBeenCalled();

    // Child finishes -> parent now has 0 active children -> auto-generates using exact chat model
    await engine.handleChildSettled({ id: "thr_child_1", parentThreadId: "thr_main" });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0]?.[0]).toMatchObject({
      model: "codex/gpt-6.3-astra",
      reasoningEffort: "low",
    });

    const state = await engine.getThreadFollowups("thr_main");
    expect(state.status).toBe("ready");
    expect(state.options.length).toBe(3);
    expect(state.modelLabel).toBe("gpt-6.3-astra");
    expect(published.some((p) => p.channel === "followups-changed")).toBe(true);

    // Per-thread off overrides global auto
    await engine.setThreadFollowupsEnabled("thr_main", false);
    const cleared = await engine.getThreadFollowups("thr_main");
    expect(cleared.status).toBe("empty");
    expect(cleared.threadEnabled).toBe(false);
    await engine.handleThreadIdle({ id: "thr_main" });
    expect(complete).toHaveBeenCalledTimes(1);

    prefs = { ...prefs, followupsMode: "manual" };
    await engine.setThreadFollowupsEnabled("thr_main", true);
    await engine.handleThreadIdle({ id: "thr_main" });
    expect(complete).toHaveBeenCalledTimes(2);
    engine.dispose();
  });

  it("enhances with the live chat model on click (Decision 2A), dispatches directly via threads.send, and clears banner", async () => {
    const prefs: ChatPersonaPreferences = { ...DEFAULT_PREFERENCES };
    const { room, complete, send } = makeMockRoom();
    const engine = createFollowupsEngine(room, () => prefs);

    await engine.generateThreadFollowups({
      threadId: "thr_main",
      providerId: "codex",
      model: "gpt-6.3-astra",
      manual: true,
    });

    // User switches chat model to acp-antigravity/gemini-4-neon before clicking option 1
    const sent = await engine.sendFollowupOption({
      threadId: "thr_main",
      optionId: "fu_1",
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      reasoningLevel: "high",
    });

    expect(sent.ok).toBe(true);
    expect(sent.dispatched).toBe(true);
    expect(sent.providerId).toBe("acp-antigravity");
    expect(sent.model).toBe("gemini-4-neon");
    expect(sent.sentText).toBe("Enhanced direct follow-up prompt ready for agent.");
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[1]?.[0]).toMatchObject({
      model: "acp-antigravity/gemini-4-neon",
    });

    // Direct send invoked (never touches composer); omits mismatched model override
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      threadId: "thr_main",
      mode: "queue-if-active",
      input: [
        {
          type: "text",
          text: "Enhanced direct follow-up prompt ready for agent.",
          mentions: [],
        },
      ],
    });
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty("model");

    // Banner cleared immediately
    const after = await engine.getThreadFollowups("thr_main");
    expect(after.status).toBe("empty");
    engine.dispose();
  });

  it("supports instant-send in 0 extra LLM calls, Tier 2 hidden threads with cleanup, and strict error handling", async () => {
    const prefs: ChatPersonaPreferences = { ...DEFAULT_PREFERENCES };
    const { room, complete, send, spawn, stop, del } = makeMockRoom();
    const engine = createFollowupsEngine(room, () => prefs);

    // Tier 2 hidden thread generation for non-aiService provider `pi`
    const piState = await engine.generateThreadFollowups({
      threadId: "thr_pi",
      providerId: "pi",
      model: "openai/gpt-5",
      manual: true,
    });
    expect(piState.status).toBe("ready");
    expect(piState.source).toBe("hidden-thread");
    expect(piState.options.length).toBe(2);
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        visibility: "hidden",
        providerId: "pi",
        model: "openai/gpt-5",
      }),
    );
    expect(stop).toHaveBeenCalledWith({ threadId: "thr_fu_helper" });
    expect(del).toHaveBeenCalledWith({
      threadId: "thr_fu_helper",
      childThreadsConfirmed: true,
    });

    // Instant send skips second LLM call completely
    const instantRes = await engine.sendFollowupOption({
      threadId: "thr_pi",
      optionId: "fu_1",
      sendMode: "instant-send",
      providerId: "pi",
      model: "openai/gpt-5",
    });
    expect(instantRes.ok).toBe(true);
    expect(instantRes.dispatched).toBe(true);
    expect(instantRes.sentText).toBe("Run smoke checks on the updated endpoints.");
    expect(complete).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);

    // Strict model error on enhance-and-send (never switches model silently; keeps options intact)
    const errMock = makeMockRoom({
      completeImpl: async (args) => {
        if (String(args.prompt ?? "").includes("Expand and sharpen")) {
          throw new Error("429 quota exceeded");
        }
        return {
          options: [
            { title: "Check logs", why: "Spot errors", prompt: "Inspect server logs." },
          ],
        };
      },
    });
    const errEngine = createFollowupsEngine(errMock.room, () => prefs);
    await errEngine.generateThreadFollowups({
      threadId: "thr_err",
      providerId: "codex",
      model: "gpt-6.3-astra",
      manual: true,
    });
    const failSend = await errEngine.sendFollowupOption({
      threadId: "thr_err",
      optionId: "fu_1",
      providerId: "codex",
      model: "gpt-6.3-astra",
      allowFallback: false,
    });
    expect(failSend.ok).toBe(false);
    expect(failSend.dispatched).toBe(false);
    expect(failSend.source).toBe("error");
    expect(failSend.fallbackReason).toContain("Rate limit");
    expect((await errEngine.getThreadFollowups("thr_err")).status).toBe("ready");

    // Clearing on thread active / message queued wipes options
    await errEngine.handleThreadCleared("thr_err");
    expect((await errEngine.getThreadFollowups("thr_err")).status).toBe("empty");

    engine.dispose();
    errEngine.dispose();
  });
});
