import type {
  ExperimentalSidebarNavigationActivationOptions,
  ExperimentalSidebarNavigationItem,
} from "@cloudroom-dev/plugin-sdk/app";

export type PartitionedSidebarItems = {
  newThread: ExperimentalSidebarNavigationItem | null;
  search: ExperimentalSidebarNavigationItem | null;
  plugins: ExperimentalSidebarNavigationItem | null;
  skills: ExperimentalSidebarNavigationItem | null;
  commandCenter: ExperimentalSidebarNavigationItem | null;
  footerLoops: ExperimentalSidebarNavigationItem | null;
  footerSites: ExperimentalSidebarNavigationItem | null;
  moreItems: ExperimentalSidebarNavigationItem[];
};

export type AutosortState = {
  present: boolean;
  expanded: boolean;
};

export type DirectorState = {
  present: boolean;
  active: boolean;
  working: boolean;
  badge: string | null;
};

const FOOTER_LOOPS_PLUGIN_ID = "automations";
const FOOTER_SITES_PLUGIN_ID = "sites";
/** Command Center is the old name of Executive Center. */
const COMMAND_CENTER_PLUGIN_IDS: readonly string[] = ["executive-center", "command-center"];

/**
 * Partitions Cloudroom's host sidebar navigation items into the curated
 * Antigravity + Codex layout: primary top actions, footer-moved panels
 * (Loops & Sites & files), and overflow panels collected under "More".
 */
export function partitionSidebarItems(
  items: readonly ExperimentalSidebarNavigationItem[],
): PartitionedSidebarItems {
  let newThread: ExperimentalSidebarNavigationItem | null = null;
  let search: ExperimentalSidebarNavigationItem | null = null;
  let plugins: ExperimentalSidebarNavigationItem | null = null;
  let skills: ExperimentalSidebarNavigationItem | null = null;
  let commandCenter: ExperimentalSidebarNavigationItem | null = null;
  let footerLoops: ExperimentalSidebarNavigationItem | null = null;
  let footerSites: ExperimentalSidebarNavigationItem | null = null;
  const moreItems: ExperimentalSidebarNavigationItem[] = [];

  for (const item of items) {
    if (!newThread && (item.id === "new-thread" || item.action.kind === "new-thread")) {
      newThread = item;
      continue;
    }
    if (!search && (item.id === "search-threads" || item.action.kind === "search-threads")) {
      search = item;
      continue;
    }
    if (!plugins && item.id === "extensions") {
      plugins = item;
      continue;
    }
    if (!skills && item.id === "skills") {
      skills = item;
      continue;
    }
    if (item.action.kind === "open-plugin-panel") {
      if (!commandCenter && COMMAND_CENTER_PLUGIN_IDS.includes(item.action.pluginId)) {
        commandCenter = item;
        continue;
      }
      if (!footerLoops && item.action.pluginId === FOOTER_LOOPS_PLUGIN_ID) {
        footerLoops = item;
        continue;
      }
      if (!footerSites && item.action.pluginId === FOOTER_SITES_PLUGIN_ID) {
        footerSites = item;
        continue;
      }
    }
    moreItems.push(item);
  }

  return {
    newThread,
    search,
    plugins,
    skills,
    commandCenter,
    footerLoops,
    footerSites,
    moreItems,
  };
}

type ActivateFn = (
  itemId: string,
  options: ExperimentalSidebarNavigationActivationOptions,
) => void;

let latestItems: readonly ExperimentalSidebarNavigationItem[] = [];
let latestActivate: ActivateFn | null = null;
let bridgeToken = 0;

/**
 * Registers the active sidebar navigation items and host activator so footer
 * actions (Loops & Sites & files) can route through Cloudroom's native navigator.
 */
export function registerSidebarNavBridge(
  items: readonly ExperimentalSidebarNavigationItem[],
  activate: ActivateFn,
): () => void {
  const token = ++bridgeToken;
  latestItems = items;
  latestActivate = activate;
  return () => {
    if (token === bridgeToken) {
      latestItems = [];
      latestActivate = null;
    }
  };
}

export function findSidebarPluginPanelItem(
  pluginId: string,
): ExperimentalSidebarNavigationItem | null {
  return (
    latestItems.find(
      (item) =>
        item.action.kind === "open-plugin-panel" &&
        item.action.pluginId === pluginId,
    ) ?? null
  );
}

export function hasSidebarPluginPanel(pluginId: string): boolean {
  return findSidebarPluginPanelItem(pluginId) !== null;
}

export function activateSidebarPluginPanel(
  pluginId: string,
  openInSplit = false,
): boolean {
  const item = findSidebarPluginPanelItem(pluginId);
  if (!item || !latestActivate || item.isDisabled) return false;
  latestActivate(item.id, { openInSplit });
  return true;
}

function normalizeLabel(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function findAutosortFooterButton(
  doc: Document = document,
): HTMLButtonElement | null {
  const buttons = Array.from(
    doc.querySelectorAll<HTMLButtonElement>('[data-sidebar="footer"] button'),
  );
  for (const btn of buttons) {
    const aria = normalizeLabel(btn.getAttribute("aria-label"));
    const title = normalizeLabel(btn.getAttribute("title"));
    const srOnly = normalizeLabel(btn.querySelector(".sr-only")?.textContent);
    const text = normalizeLabel(btn.textContent);
    if (
      aria === "project autosort" ||
      title === "project autosort" ||
      srOnly === "project autosort" ||
      text === "project autosort"
    ) {
      return btn;
    }
  }
  return null;
}

export function readAutosortState(doc: Document = document): AutosortState {
  const btn = findAutosortFooterButton(doc);
  if (!btn) return { present: false, expanded: false };
  return {
    present: true,
    expanded: btn.getAttribute("aria-expanded") === "true",
  };
}

export function triggerAutosortFooter(doc: Document = document): boolean {
  const btn = findAutosortFooterButton(doc);
  if (!btn) return false;
  btn.click();
  return true;
}

function findDirectorRoot(doc: Document): HTMLElement | null {
  return (
    doc.querySelector<HTMLElement>(
      '[data-sidebar="sidebar"] [data-room-plugin="director"]',
    ) ?? doc.querySelector<HTMLElement>('[data-room-plugin="director"]')
  );
}

export function findDirectorSidebarButton(
  doc: Document = document,
): HTMLButtonElement | null {
  const root = findDirectorRoot(doc);
  if (!root) return null;
  return (
    root.querySelector<HTMLButtonElement>('button[aria-label^="Open the Director"]') ??
    root.querySelector<HTMLButtonElement>("button[data-director-thread-id]")
  );
}

function extractDirectorBadge(root: HTMLElement): string | null {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>("span, div"));
  for (const el of candidates) {
    if (el.children.length > 0) continue;
    if (el.closest(".sr-only") || el.classList.contains("sr-only")) continue;
    const raw = (el.textContent ?? "").trim();
    if (/^[0-9]+\+?$/.test(raw)) {
      return raw;
    }
  }
  return null;
}

export function readDirectorState(doc: Document = document): DirectorState {
  const root = findDirectorRoot(doc);
  const btn = root ? findDirectorSidebarButton(doc) : null;
  if (!root || !btn) {
    return { present: false, active: false, working: false, badge: null };
  }
  const active =
    btn.getAttribute("aria-current") === "page" ||
    Boolean(root.querySelector(".bb-sidebar-selected-row")) ||
    root.classList.contains("bb-sidebar-selected-row");
  const working = Boolean(root.querySelector('[aria-label*="working" i]'));
  const badge = extractDirectorBadge(root);
  return {
    present: true,
    active,
    working,
    badge,
  };
}

export function triggerDirectorRow(doc: Document = document): boolean {
  const btn = findDirectorSidebarButton(doc);
  if (!btn) return false;
  btn.click();
  return true;
}
