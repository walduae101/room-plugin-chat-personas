// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "@cloudroom-dev/plugin-sdk/testing/app";
import {
  FILE_MODAL_ID,
  LIGHTBOX_ID,
  LINK_MENU_ID,
  TABLE_MODAL_ID,
  mountChatEnhancer,
} from "../src/app/chat-enhancer";
import { DEFAULT_PREFERENCES } from "../src/shared/preferences";
import {
  UI_SCALE_DEFAULT,
  UI_SCALE_STORAGE_KEY,
  clampUiScalePercent,
  isIosDevice,
  mountDeviceUiScale,
  readUiScalePercent,
  writeUiScalePercent,
} from "../src/app/ui-scale";

describe("chat enhancer and app integration", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-chat-persona");
    document.documentElement.removeAttribute("data-chat-persona-accent");
    document.documentElement.removeAttribute("data-chat-persona-density");
    document.documentElement.removeAttribute("data-chat-persona-sized");
    document.documentElement.removeAttribute("data-chat-persona-off");
    document.documentElement.style.removeProperty("--cp-chat-size");
    document.documentElement.style.removeProperty("--cp-code-size");
    document.documentElement.style.removeProperty("--cp-sidebar-size");
    vi.restoreAllMocks();
  });

  it("enhances image links, multi-image grids, video links, tables, and local links without moving React nodes", async () => {
    document.body.innerHTML = `
      <div data-thread-window="">
        <div data-thread-timeline-end-slot="thr_demo"></div>
        <div data-message-column="">
          <div data-markdown-preview="">
            <p id="p1">
              <a id="img-a" href="file:///C:/Users/demo/one.png">one.png</a>
              <a id="img-b" href="file:///C:/Users/demo/two.jpg">two.jpg</a>
            </p>
            <p id="p2">
              <a id="vid-a" href="C:\\Users\\demo\\demo.mp4">demo.mp4</a>
            </p>
            <p id="p3">
              <a id="doc-a" href="C:\\Users\\demo\\spec.pdf">spec.pdf</a>
              <a id="code-a" href="/Users/demo/project/index.ts">index.ts</a>
            </p>
            <div class="group/table" id="tbl-wrap">
              <table id="tbl">
                <thead><tr><th>Item</th><th>Qty</th></tr></thead>
                <tbody><tr><td>Widget</td><td>7</td></tr></tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    const imgA = document.getElementById("img-a")!;
    const table = document.getElementById("tbl")!;
    const tblWrap = document.getElementById("tbl-wrap")!;
    const originalTableParent = table.parentElement;
    const originalImgAParent = imgA.parentElement;

    const controller = new AbortController();
    const dispose = mountChatEnhancer({
      pluginId: "chat-personas",
      signal: controller.signal,
      getPreferences: () => ({ ...DEFAULT_PREFERENCES, preset: "antigravity" }),
    });

    // Root attributes synced
    expect(document.documentElement.getAttribute("data-chat-persona")).toBe(
      "antigravity",
    );

    // React nodes were never reparented
    expect(table.parentElement).toBe(originalTableParent);
    expect(imgA.parentElement).toBe(originalImgAParent);

    // Image link previews and smart grid created
    const grid = document.querySelector<HTMLDivElement>(".cp-img-grid");
    expect(grid).not.toBeNull();
    expect(grid?.dataset.cpVisibleCount).toBe("2");
    expect(grid?.querySelectorAll(".cp-img-grid-tile").length).toBe(2);

    // Clicking grid tile opens Lightbox and ArrowRight navigates; Escape closes
    (grid!.querySelector(".cp-img-grid-tile") as HTMLButtonElement).click();
    const lightbox = document.getElementById(LIGHTBOX_ID)!;
    expect(lightbox.hidden).toBe(false);
    expect(lightbox.querySelector(".cp-lightbox-counter")?.textContent).toBe("1 / 2");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(lightbox.querySelector(".cp-lightbox-counter")?.textContent).toBe("2 / 2");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "+" }));
    expect(lightbox.textContent).toContain("125%");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "0" }));
    expect(lightbox.textContent).toContain("100%");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(lightbox.hidden).toBe(true);

    // Video preview card uses plugin media endpoint
    const video = document.querySelector<HTMLVideoElement>(".cp-video-el");
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toContain(
      "/api/v1/plugins/chat-personas/http/media?path=",
    );

    // Table toolbar mounted and Expand opens modal
    const toolbar = tblWrap.querySelector(".cp-table-toolbar");
    expect(toolbar).not.toBeNull();
    const expandBtn = Array.from(toolbar!.querySelectorAll("button")).find(
      (b) => b.textContent === "Expand",
    )!;
    expandBtn.click();
    const tableModal = document.getElementById(TABLE_MODAL_ID)!;
    expect(tableModal.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(tableModal.hidden).toBe(true);

    // Local link interception posts to /open-local
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true, action: "open", path: "C:/Users/demo/spec.pdf" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const docLink = document.getElementById("doc-a") as HTMLAnchorElement;
    expect(docLink.dataset.cpLocalLink).toBe("true");
    docLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/v1/plugins/chat-personas/http/open-local",
    );

    // Clean disposal removes all plugin-owned nodes and root attributes
    dispose();
    expect(document.querySelectorAll("[data-cp-owned='true']").length).toBe(0);
    expect(document.getElementById(LIGHTBOX_ID)).toBeNull();
    expect(document.getElementById(TABLE_MODAL_ID)).toBeNull();
    expect(document.getElementById(FILE_MODAL_ID)).toBeNull();
    expect(document.getElementById(LINK_MENU_ID)).toBeNull();
    expect(document.documentElement.getAttribute("data-chat-persona")).toBeNull();
    expect(table.dataset.cpTableReady).toBeUndefined();
    expect(docLink.dataset.cpLocalLink).toBeUndefined();
  });

  it("folds running command groups once without re-collapsing manual expansions", () => {
    document.body.innerHTML = `
      <div data-timeline-row-kind="bundle-summary" data-timeline-row-id="row_1">
        <div>
          <div class="group/timeline-row">
            <button id="cmd-toggle" type="button" aria-expanded="true">
              <span title="Running 3 commands"><span class="animate-shine">Running 3 commands</span></span>
            </button>
          </div>
        </div>
      </div>
      <div data-timeline-row-kind="bundle-summary" data-timeline-row-id="row_2">
        <div>
          <div class="group/timeline-row">
            <button id="done-toggle" type="button" aria-expanded="true">
              <span title="Ran 3 commands">Ran 3 commands</span>
            </button>
          </div>
        </div>
      </div>
    `;

    const cmdBtn = document.getElementById("cmd-toggle") as HTMLButtonElement;
    const doneBtn = document.getElementById("done-toggle") as HTMLButtonElement;
    let cmdClicks = 0;
    let doneClicks = 0;
    cmdBtn.addEventListener("click", () => {
      cmdClicks += 1;
      cmdBtn.setAttribute(
        "aria-expanded",
        cmdBtn.getAttribute("aria-expanded") === "true" ? "false" : "true",
      );
    });
    doneBtn.addEventListener("click", () => {
      doneClicks += 1;
    });

    const controller = new AbortController();
    const dispose = mountChatEnhancer({
      pluginId: "chat-personas",
      signal: controller.signal,
      getPreferences: () => DEFAULT_PREFERENCES,
    });

    expect(cmdClicks).toBe(1);
    expect(cmdBtn.getAttribute("aria-expanded")).toBe("false");
    expect(doneClicks).toBe(0);

    // User manually re-opens; subsequent DOM mutations must not collapse it again.
    cmdBtn.click();
    expect(cmdBtn.getAttribute("aria-expanded")).toBe("true");
    document.body.appendChild(document.createElement("div"));
    expect(cmdClicks).toBe(2);

    dispose();
  });

  it("opens patch diff modal on .patch click and right-click context menu on local links", async () => {
    document.body.innerHTML = `
      <div data-markdown-preview="">
        <p><a id="patch-a" href="C:\\Users\\PC\\fix.patch">fix.patch</a></p>
      </div>
    `;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          kind: "patch",
          path: "C:\\Users\\PC\\fix.patch",
          size: 48,
          text: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const controller = new AbortController();
    const dispose = mountChatEnhancer({
      pluginId: "chat-personas",
      signal: controller.signal,
      getPreferences: () => DEFAULT_PREFERENCES,
    });

    const patchLink = document.getElementById("patch-a") as HTMLAnchorElement;
    // Right-click opens accessible context menu
    patchLink.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 120,
        clientY: 160,
      }),
    );
    const menu = document.getElementById(LINK_MENU_ID)!;
    expect(menu.hidden).toBe(false);
    expect(menu.textContent).toContain("View patch diff");
    expect(menu.textContent).toContain("Browse folder");
    expect(menu.textContent).toContain("Copy path");

    // Escape closes context menu
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu.hidden).toBe(true);

    // Left-click opens patch preview modal
    patchLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));

    const modal = document.getElementById(FILE_MODAL_ID)!;
    expect(modal.hidden).toBe(false);
    expect(modal.querySelector(".cp-patch-stats")?.textContent).toBe("+1 / -1");
    expect(modal.querySelector('[data-patch-kind="added"]')?.textContent).toBe("+new");
    expect(modal.querySelector('[data-patch-kind="removed"]')?.textContent).toBe("-old");

    dispose();
    expect(document.getElementById(FILE_MODAL_ID)).toBeNull();
    expect(document.getElementById(LINK_MENU_ID)).toBeNull();
  });

  it("loads plugin app, mounts content script, and renders settings studio cleanly", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.contentScripts.length).toBe(1);
    expect(app.settingsSections.length).toBe(1);

    const scripts = await mountPluginContentScripts(app, {
      pluginId: "chat-personas",
      generation: 1,
    });
    expect(document.documentElement.getAttribute("data-chat-persona")).toBe("codex");

    const slot = renderSlot(app.settingsSections[0]!, {}, {
      settings: { ...DEFAULT_PREFERENCES },
      rpc: {
        getPreferences: () => ({
          preferences: DEFAULT_PREFERENCES,
          platform: "win32",
          pluginId: "chat-personas",
        }),
        setPreferences: (input: unknown) => ({
          preferences: {
            ...DEFAULT_PREFERENCES,
            ...(input && typeof input === "object" ? (input as Record<string, unknown>) : {}),
          },
        }),
      },
    });

    expect(await slot.findByText("Codex")).toBeTruthy();
    expect(await slot.findByText("Antigravity")).toBeTruthy();
    expect(await slot.findByText("Claude")).toBeTruthy();
    expect(await slot.findByText("Cloudroom")).toBeTruthy();
    expect(await slot.findByText("Font sizer")).toBeTruthy();
    expect(await slot.findByText("Reset font sizes")).toBeTruthy();
    expect(await slot.findByLabelText("Chat text size")).toBeTruthy();
    expect(await slot.findByLabelText("Code text size")).toBeTruthy();
    expect(await slot.findByLabelText("Sidebar & UI text size")).toBeTruthy();
    expect(
      await slot.findByText("Full app UI (menus, buttons, controls)"),
    ).toBeTruthy();
    expect(await slot.findByText("Notification sounds")).toBeTruthy();
    expect(await slot.findByText("Provider brand colors")).toBeTruthy();
    expect(
      await slot.findByLabelText("Device UI scale (this device only)"),
    ).toBeTruthy();

    slot.lifecycle.unmount();
    await scripts.lifecycle.dispose();
    expect(document.documentElement.getAttribute("data-chat-persona")).toBeNull();
  });

  it("applies claude persona and chrome opt-out attributes cleanly", () => {
    const controller = new AbortController();
    const dispose = mountChatEnhancer({
      pluginId: "chat-personas",
      signal: controller.signal,
      getPreferences: () => ({
        ...DEFAULT_PREFERENCES,
        preset: "claude",
        enableAppChrome: false,
      }),
    });
    expect(document.documentElement.getAttribute("data-chat-persona")).toBe("claude");
    expect(document.documentElement.getAttribute("data-chat-persona-off")).toBe("chrome");
    dispose();
  });

  it("enforces authentic Codex/Antigravity tokens, sidebar fixes, font sizer overrides, and anti-slop rules", () => {
    const css = readFileSync(path.resolve(__dirname, "../app.css"), "utf-8");
    // Sidebar selector safety
    expect(css).not.toMatch(/\[data-sidebar\]\s*\{/);
    expect(css).toContain('[data-sidebar="sidebar"]');
    expect(css).toContain('[data-sidebar="panel"]');
    expect(css).toContain('[data-sidebar="inset"]');
    expect(css).toContain('[data-sidebar="menu-button"]');
    expect(css).toContain('[data-sidebar="footer"]');
    expect(css).toContain(".compact-nav-button");
    expect(css).toContain("background-image: none");

    // Authentic Antigravity App (OLED black + slate sidebar/header + 20px bubble + circular blue send)
    expect(css).toContain("--canvas: #070709");
    expect(css).toContain("--sidebar: #111115");
    expect(css).toContain("--cp-ag-header: #111115");
    expect(css).toContain("--cp-ag-bubble-bg: #1c1d24");
    expect(css).toContain("border-radius: 20px");
    expect(css).toContain("--primary: #4d88f7");

    // Authentic Codex Desktop (charcoal canvas + elevated sidebar + #2e2e2e active row + violet bubble)
    expect(css).toContain("--canvas: #181818");
    expect(css).toContain("--sidebar: #1c1c1c");
    expect(css).toContain("--sidebar-accent: #2e2e2e");
    expect(css).toContain("--cp-codex-bubble-bg: #4e2e88");

    // Font sizer explicitly overrides child markdown and sidebar elements
    expect(css).toContain('[data-chat-persona-sized="true"]');
    expect(css).toContain("[data-markdown-preview] :is(p, li, blockquote, dd, dt)");
    expect(css).toContain('[data-sidebar="sidebar"] :is([data-sidebar="menu-button"]');

    // Anti-slop invariants
    expect(css.toLowerCase()).not.toContain("instrument serif");
    expect(css.toLowerCase()).not.toContain("#f4f1ea");
    expect(css.toLowerCase()).not.toContain("#f5f2eb");
    expect(css.toLowerCase()).not.toContain("#faf8f5");

    // Merged non-color layout polish invariants (zero !important bubble overrides)
    expect(css).toContain('[data-chat-persona-off~="polish"]');
    expect(css).toContain('[data-room-plugin="bb-recap"]');
    expect(css).toContain('section[aria-label="One-click scans"]');
    expect(css).not.toMatch(/border-radius:\s*20px\s*!important/i);

    // Always-on RTL list fix and UI-scale message action spacing (incl. default preset)
    expect(css).toContain(
      ':root[data-chat-persona]:not([data-chat-persona-off~="layout"]) .rtl\\:-ml-\\(--md-list-gutter\\):dir(rtl)',
    );
    expect(css).toContain(
      ':root[data-chat-persona]:not([data-chat-persona-off~="layout"]) [data-message-column] div.relative.w-full:has(> div.absolute.left-0):has(> time.absolute)',
    );
    expect(css).toContain("gap: calc(var(--spacing, 0.25rem) * 2);");

    // Merged Provider Brand Colors (OKLCH fitting + toggle opt-out)
    expect(css).toContain('[data-chat-persona-off~="brand-colors"]');
    expect(css).toContain("@supports (color: oklch(from #000 l c h))");
    expect(css).toContain("--cp-pbm-lightness: 0.56");
    expect(css).toContain("--cp-pbm-lightness: 0.74");
    expect(css).toContain('[data-provider-icon-tint="acp-cursor"]');

    // Merged Compact Nav (48px mobile touch target + reduced motion)
    expect(css).toContain(".compact-nav-region");
    expect(css).toContain(".compact-nav-button-compact");
    expect(css).toContain(".compact-nav-icon-mask");

    // Hover fix: overlay anchor must stay transparent; hover tint targets parent row via :has()
    expect(css).toContain("[data-sidebar-thread-shortcut-target]:hover");
    expect(css).toContain("background-color: transparent !important;");
    expect(css).toContain(":has(> [data-sidebar-thread-shortcut-target]:hover)");
  });

  it("opens local image links in Lightbox instead of calling external open-local", () => {
    document.body.innerHTML = `
      <div data-markdown-preview="">
        <p><a id="raw-img-link" href="C:\\Users\\PC\\shot.jpg">raw-img-link</a></p>
      </div>
    `;
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();
    const dispose = mountChatEnhancer({
      pluginId: "chat-personas",
      signal: controller.signal,
      getPreferences: () => DEFAULT_PREFERENCES,
    });

    const link = document.getElementById("raw-img-link") as HTMLAnchorElement;
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.getElementById(LIGHTBOX_ID)?.hidden).toBe(false);
    dispose();
  });

  it("never hides or tags Provider Usage disclosure content while still hiding standalone sidebar credits bars", () => {
    document.body.innerHTML = `
      <aside data-sidebar="sidebar">
        <div id="standalone-wrapper">
          <div id="standalone-credits">
            <p>Super · 44,433 credits left</p>
            <button type="button">+ buy more</button>
          </div>
        </div>
        <div data-room-plugin="provider-usage" id="pu-root">
          <div class="flex flex-col">
            <div data-provider-usage-header="">~/DESKTOP-GB9AUR7 48m</div>
            <div id="pu-body" data-cp-sidebar-credits="true">
              <section id="pu-plan" aria-label="Cloudroom plan" data-cp-sidebar-credits="true">
                <h2>cloudroom Super <a href="#">+ buy more</a></h2>
                <p>44,433 credits left</p>
              </section>
              <section aria-label="Codex"><p>Weekly limit 100%</p></section>
              <section aria-label="Antigravity"><p>Five-hour limit 36%</p></section>
            </div>
          </div>
        </div>
      </aside>
    `;

    const controller = new AbortController();
    const dispose = mountChatEnhancer({
      pluginId: "chat-personas",
      signal: controller.signal,
      getPreferences: () => DEFAULT_PREFERENCES,
    });

    expect(document.getElementById("standalone-credits")?.dataset.cpSidebarCredits).toBe("true");
    expect(document.getElementById("standalone-wrapper")?.dataset.cpSidebarCredits).toBeUndefined();
    expect(document.getElementById("pu-body")?.dataset.cpSidebarCredits).toBeUndefined();
    expect(document.getElementById("pu-plan")?.dataset.cpSidebarCredits).toBeUndefined();

    const css = readFileSync(path.resolve(__dirname, "../app.css"), "utf-8");
    expect(css).toContain(':not([data-room-plugin="provider-usage"] *)');

    dispose();
  });

  it("persists per-device UI scale in legacy localStorage key and restores root fontSize on dispose", () => {
    const store = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key) => store.get(key) ?? null,
      key: (index) => Array.from(store.keys())[index] ?? null,
      removeItem: (key) => {
        store.delete(key);
      },
      setItem: (key, value) => {
        store.set(key, String(value));
      },
    };
    const origDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      value: memoryStorage,
      configurable: true,
    });
    try {
      window.localStorage.clear();
      expect(clampUiScalePercent(20)).toBe(50);
      expect(clampUiScalePercent(260)).toBe(200);
      expect(clampUiScalePercent(Number.NaN)).toBe(UI_SCALE_DEFAULT);
      expect(readUiScalePercent()).toBe(100);

      expect(writeUiScalePercent(125)).toBe(125);
      expect(window.localStorage.getItem(UI_SCALE_STORAGE_KEY)).toBe("125");
      expect(readUiScalePercent()).toBe(125);

      const root = document.createElement("div");
      root.style.fontSize = "16px";
      const controller = new AbortController();
      const dispose = mountDeviceUiScale(controller.signal, root);
      expect(root.style.fontSize).toBe("125%");

      writeUiScalePercent(100);
      expect(window.localStorage.getItem(UI_SCALE_STORAGE_KEY)).toBeNull();
      expect(root.style.fontSize).toBe("16px");

      writeUiScalePercent(110);
      expect(root.style.fontSize).toBe("110%");
      dispose();
      expect(root.style.fontSize).toBe("16px");
      window.localStorage.clear();
    } finally {
      if (origDescriptor) {
        Object.defineProperty(window, "localStorage", origDescriptor);
      } else {
        delete (window as unknown as Record<string, unknown>).localStorage;
      }
    }

    expect(
      isIosDevice({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        platform: "iPhone",
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      isIosDevice({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        platform: "Win32",
        maxTouchPoints: 0,
      }),
    ).toBe(false);
  });

  it("ignores plugin-owned DOM mutations and avoids attribute feedback loops", async () => {
    document.body.innerHTML = `
      <div data-markdown-preview="">
        <p><a href="C:\\Users\\PC\\shot.png">shot.png</a></p>
      </div>
    `;

    const controller = new AbortController();
    const dispose = mountChatEnhancer({
      pluginId: "chat-personas",
      signal: controller.signal,
      getPreferences: () => DEFAULT_PREFERENCES,
    });

    let attrMutations = 0;
    const htmlObs = new MutationObserver(() => {
      attrMutations += 1;
    });
    htmlObs.observe(document.documentElement, { attributes: true });

    // Simulate adding unrelated plugin-owned node and waiting past debounce window.
    const owned = document.createElement("div");
    owned.setAttribute("data-cp-owned", "true");
    document.body.appendChild(owned);

    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(attrMutations).toBe(0);

    htmlObs.disconnect();
    dispose();
  });

  it("includes native Follow-ups v2 CSS rules with 48px mobile targets and removes legacy DOM bridge rules", () => {
    const css = readFileSync(path.resolve(__dirname, "../app.css"), "utf-8");
    expect(css).toContain(".cp-fu-banner");
    expect(css).toContain(".cp-fu-option");
    expect(css).toContain(".cp-fu-popover");
    expect(css).toContain(".cp-fu-icon-btn");
    expect(css).not.toContain('[data-room-plugin="followups"]');
  });
});
