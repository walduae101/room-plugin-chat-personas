// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp } from "@cloudroom-dev/plugin-sdk/testing/app";
import type { ExperimentalSidebarNavigationItem } from "@cloudroom-dev/plugin-sdk/app";
import {
  activateSidebarPluginPanel,
  partitionSidebarItems,
  readAutosortState,
  readDirectorState,
  registerSidebarNavBridge,
  triggerAutosortFooter,
  triggerDirectorRow,
} from "../src/app/sidebar-nav-bridge";

function hostItem(
  id: string,
  label: string,
  kind: "new-thread" | "search-threads" | "open-extensions",
): ExperimentalSidebarNavigationItem {
  return {
    id,
    label,
    icon: {
      kind: "host",
      name: kind === "new-thread" ? "new-thread" : kind === "search-threads" ? "search" : "extensions",
    },
    action: { kind },
    isDisabled: false,
    shortcut: null,
    experimental_splitProps: {},
  };
}

function panelItem(pluginId: string, panelId: string, label: string): ExperimentalSidebarNavigationItem {
  return {
    id: `plugin-panel:${pluginId}/${panelId}`,
    label,
    icon: { kind: "plugin", pluginId, icon: null },
    action: { kind: "open-plugin-panel", pluginId, panelId },
    isDisabled: false,
    shortcut: null,
    experimental_splitProps: {},
  };
}

describe("Antigravity + Codex sidebar navigation bridge & registration", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-cp-sidebar-nav");
  });

  it("partitions primary items, moves Loops & Sites to footer, and groups extras under More", () => {
    const items = [
      hostItem("new-thread", "New thread", "new-thread"),
      hostItem("search-threads", "Search threads", "search-threads"),
      hostItem("extensions", "Plugins", "open-extensions"),
      hostItem("skills", "Skills", "open-extensions"),
      panelItem("command-center", "command-center", "Command Center"),
      panelItem("automations", "automations", "Loops"),
      panelItem("sites", "sites", "Sites & files"),
      panelItem("github", "github", "GitHub"),
      panelItem("tasks", "tasks", "Tasks"),
    ];

    const grouped = partitionSidebarItems(items);
    expect(grouped.newThread?.id).toBe("new-thread");
    expect(grouped.search?.id).toBe("search-threads");
    expect(grouped.plugins?.id).toBe("extensions");
    expect(grouped.skills?.id).toBe("skills");
    expect(grouped.commandCenter?.label).toBe("Command Center");
    expect(grouped.footerLoops?.label).toBe("Loops");
    expect(grouped.footerSites?.label).toBe("Sites & files");
    expect(grouped.moreItems.map((i) => i.label)).toEqual(["GitHub", "Tasks"]);
  });

  it("gives Executive Center its place at the top, with its own name", () => {
    const grouped = partitionSidebarItems([
      panelItem("executive-center", "executive-center", "Executive Center"),
      panelItem("github", "github", "GitHub"),
    ]);
    expect(grouped.commandCenter?.label).toBe("Executive Center");
    expect(grouped.moreItems.map((i) => i.label)).toEqual(["GitHub"]);
  });

  it("activates footer Loops and Sites through the registered sidebar bridge", () => {
    const activate = vi.fn();
    const items = [
      panelItem("automations", "automations", "Loops"),
      panelItem("sites", "sites", "Sites & files"),
    ];
    const dispose = registerSidebarNavBridge(items, activate);

    expect(activateSidebarPluginPanel("automations")).toBe(true);
    expect(activate).toHaveBeenCalledWith("plugin-panel:automations/automations", { openInSplit: false });

    expect(activateSidebarPluginPanel("sites", true)).toBe(true);
    expect(activate).toHaveBeenCalledWith("plugin-panel:sites/sites", { openInSplit: true });

    expect(activateSidebarPluginPanel("nonexistent")).toBe(false);

    dispose();
    expect(activateSidebarPluginPanel("automations")).toBe(false);
  });

  it("bridges Project Autosort footer button and Director sidebar row cleanly", () => {
    const autosortClick = vi.fn();
    const directorClick = vi.fn();

    document.body.innerHTML = `
      <div data-sidebar="sidebar">
        <div data-room-plugin="director">
          <div class="bb-sidebar-selected-row">
            <button type="button" aria-label="Open the Director" data-director-thread-id="thr_dir"></button>
            <span>Director</span>
            <span>30</span>
          </div>
        </div>
        <div data-sidebar="footer">
          <button type="button" aria-label="Project Autosort" aria-expanded="true"></button>
        </div>
      </div>
    `;

    const autoBtn = document.querySelector<HTMLButtonElement>('[aria-label="Project Autosort"]')!;
    autoBtn.addEventListener("click", autosortClick);
    const dirBtn = document.querySelector<HTMLButtonElement>('[aria-label="Open the Director"]')!;
    dirBtn.addEventListener("click", directorClick);

    expect(readAutosortState(document)).toEqual({ present: true, expanded: true });
    expect(triggerAutosortFooter(document)).toBe(true);
    expect(autosortClick).toHaveBeenCalledTimes(1);

    expect(readDirectorState(document)).toEqual({
      present: true,
      active: true,
      working: false,
      badge: "30",
    });
    expect(triggerDirectorRow(document)).toBe(true);
    expect(directorClick).toHaveBeenCalledTimes(1);
  });

  it("registers sidebarNavigation and footer Loops + Sites actions and preserves CSS rules", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.experimentalSidebarFooterItems.map((f) => ({ id: f.id, label: f.label }))).toEqual(
      expect.arrayContaining([
        { id: "footer-loops", label: "Loops" },
        { id: "footer-sites", label: "Sites & files" },
      ]),
    );

    const css = readFileSync(path.resolve(__dirname, "../app.css"), "utf-8");
    expect(css).toContain(".cp-side-nav");
    expect(css).toContain(".cp-side-brand-dot");
    expect(css).toContain(".cp-side-new-thread");
    expect(css).toContain(".cp-more-popover");
    expect(css).toContain("data-cp-moved-autosort");
    expect(css).toContain('data-cp-sidebar-nav="modern"');
    expect(css).toContain("min-height: 48px");
    // Ensure we visually hide instead of display:none for relocated controls
    expect(css).not.toMatch(/data-cp-moved-autosort="true"\][^}]*display:\s*none/i);
  });
});
