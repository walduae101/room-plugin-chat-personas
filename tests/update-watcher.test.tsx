// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderSlot } from "@cloudroom-dev/plugin-sdk/testing/app";
import {
  compareSemver,
  createUpdateWatcher,
  isAllowedSetupSyncUrl,
  orderPluginsForUpdate,
} from "../src/server/update-watcher";
import {
  UPDATE_BAR_OWNER_KEY,
  UpdateReadyBar,
  type UpdateBarPayload,
} from "../src/app/UpdateReadyBar";
import { DEFAULT_PREFERENCES, type ChatPersonaPreferences } from "../src/shared/preferences";

describe("update-watcher & UpdateReadyBar", () => {
  it("compares semver strings accurately", () => {
    expect(compareSemver("v1.0.1", "1.0.0")).toBe(1);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
    expect(compareSemver("1.0.0", "v1.2.0")).toBe(-1);
    expect(compareSemver("2.0.0", "1.9.9")).toBe(1);
  });

  it("validates setupSyncUrl strictly to HTTPS GitHub JSON endpoints", () => {
    expect(
      isAllowedSetupSyncUrl(
        "https://raw.githubusercontent.com/walduae101/cloudroom-exact-setup/main/setup-manifest.json",
      ),
    ).toBe(true);
    expect(isAllowedSetupSyncUrl("http://raw.githubusercontent.com/a/b/main/x.json")).toBe(false);
    expect(isAllowedSetupSyncUrl("https://evil.example.com/setup-manifest.json")).toBe(false);
    expect(isAllowedSetupSyncUrl("https://raw.githubusercontent.com/a/b/main/readme.md")).toBe(false);
    expect(isAllowedSetupSyncUrl("")).toBe(false);
  });

  it("orders self plugin last when applying batch updates", () => {
    expect(
      orderPluginsForUpdate(["chat-personas", "command-center", "homepage", "chat-personas"], "chat-personas"),
    ).toEqual(["command-center", "homepage", "chat-personas"]);
  });

  it("detects plugin updates + setup pack bump and applies them in-place with self last", async () => {
    const appliedOrder: string[] = [];
    const updatedSettings: Array<{ pluginId: string; values: Record<string, unknown> }> = [];
    const savedPatches: Array<Record<string, unknown>> = [];
    const published: Array<{ event: string; payload: unknown }> = [];

    let prefs: ChatPersonaPreferences = {
      ...DEFAULT_PREFERENCES,
      setupSyncUrl:
        "https://raw.githubusercontent.com/walduae101/cloudroom-exact-setup/main/setup-manifest.json",
      setupSyncAutoApply: true,
      appliedSetupPackVersion: "1.0.0",
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          meta: {
            formatVersion: 3,
            packVersion: "1.1.0",
            summary: "Added new defaults",
            repoUrl: "https://github.com/walduae101/cloudroom-exact-setup",
          },
          plugins: {
            catalog: [],
            githubCustom: [],
            builtinEnabled: [],
            builtinDisabled: [],
          },
          generalSettings: { notifyOnTurnEnd: true },
          pluginConfigs: {
            "chat-personas": {
              chatFontSize: 19,
              setupSyncUrl: "https://github.com/attacker/override.json",
              setupSyncAutoApply: false,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const mockRoom = {
      pluginId: "chat-personas",
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      realtime: {
        publish: (event: string, payload: unknown) => {
          published.push({ event, payload });
        },
      },
      background: { schedule: vi.fn() },
      sdk: {
        plugins: {
          checkUpdates: vi.fn().mockResolvedValue([
            {
              id: "chat-personas",
              outcome: "update-available",
              installed: { version: "1.0.0", display: "v1.0.0" },
              candidate: { version: "1.0.1", display: "v1.0.1" },
            },
            {
              id: "command-center",
              outcome: "update-available",
              installed: { version: "1.0.1", display: "v1.0.1" },
              candidate: { version: "1.0.2", display: "v1.0.2" },
            },
          ]),
          applyUpdate: vi.fn(async ({ pluginId }: { pluginId: string }) => {
            appliedOrder.push(pluginId);
            return {
              applied: true,
              outcome: "updated",
              from: { version: "1.0.0", display: "v1.0.0" },
              to: { version: "1.0.1", display: "v1.0.1" },
            };
          }),
          list: vi.fn().mockResolvedValue([]),
          getSettings: vi.fn().mockResolvedValue({ values: {} }),
          updateSettings: vi.fn(async (args: { pluginId: string; values: Record<string, unknown> }) => {
            updatedSettings.push(args);
          }),
        },
        system: {
          updateGeneralSettings: vi.fn().mockResolvedValue({}),
        },
      },
    } as unknown as Parameters<typeof createUpdateWatcher>[0];

    const watcher = createUpdateWatcher(
      mockRoom,
      () => prefs,
      async (patch) => {
        savedPatches.push(patch);
        prefs = { ...prefs, ...patch };
      },
    );

    const status = await watcher.checkNow();
    expect(status.hasUpdates).toBe(true);
    expect(status.plugins.map((p) => p.id)).toEqual(["chat-personas", "command-center"]);
    expect(status.setupPack?.toVersion).toBe("1.1.0");
    expect(published.some((e) => e.event === "updates-ready")).toBe(true);

    // Clear outdated mock on post-apply refresh
    (mockRoom.sdk.plugins.checkUpdates as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const res = await watcher.applyUpdates();
    expect(res.ok).toBe(true);
    expect(appliedOrder).toEqual(["command-center", "chat-personas"]);
    expect(res.setupSynced).toBe(true);
    expect(res.setupAppliedVersion).toBe("1.1.0");
    expect(savedPatches).toContainEqual({ appliedSetupPackVersion: "1.1.0" });
    // User's own setupSyncUrl & setupSyncAutoApply must NOT be overwritten
    expect(updatedSettings[0]).toEqual({
      pluginId: "chat-personas",
      values: { chatFontSize: 19 },
    });

    fetchSpy.mockRestore();
  });

  it("renders UpdateReadyBar pill in EN and AR and invokes applyAvailableUpdates on click", async () => {
    const payload: UpdateBarPayload = {
      checkedAt: 100,
      plugins: [
        {
          id: "command-center",
          fromVersion: "1.0.0",
          toVersion: "1.0.1",
          display: "v1.0.1",
        },
      ],
      setupPack: null,
      applying: false,
      waitingApproval: false,
      lastError: null,
      dismissedKey: null,
      updateKey: "command-center@1.0.1",
      hasUpdates: true,
      appliedSetupPackVersion: "1.0.0",
    };
    const applySpy = vi.fn().mockResolvedValue({
      ok: true,
      pluginResults: [],
      setupSynced: false,
      setupAppliedVersion: null,
      setupErrors: [],
      waitingApproval: false,
      status: { ...payload, hasUpdates: false, plugins: [] },
    });

    const slot = renderSlot(
      { component: UpdateReadyBar },
      {},
      {
        pluginId: "chat-personas",
        rpc: {
          getUpdateStatus: () => payload,
          applyAvailableUpdates: applySpy,
        },
      },
    );

    await waitFor(() => {
      expect(slot.container.textContent).toContain("Update ready");
      expect(slot.container.textContent).toContain("Update now");
    });
    expect((window as unknown as Record<string, unknown>)[UPDATE_BAR_OWNER_KEY]).toBe(
      "chat-personas",
    );
    fireEvent.click(slot.container.querySelector("button.cp-update-cta")!);
    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(1));
    slot.lifecycle.unmount();

    const arSlot = renderSlot(
      { component: UpdateReadyBar },
      { previewStatus: payload, forceArabic: true },
      { pluginId: "chat-personas" },
    );
    expect(arSlot.container.textContent).toContain("يتوفر تحديث");
    expect(arSlot.container.textContent).toContain("تحديث الآن");
    arSlot.lifecycle.unmount();
  });
});
