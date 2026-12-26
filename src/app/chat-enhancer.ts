import { toast } from "sonner";
import {
  buildPluginMediaUrl,
  classifyMediaUrl,
  extractBasename,
  extractExtension,
  formatLocalTooltip,
  parseLocalReference,
  type LocalReference,
} from "../shared/local-path";
import { classifyPatchLine, countPatchChanges } from "../shared/patch-utils";
import {
  computeDisabledFeatureTokens,
  hasCustomFontSizes,
  type ChatPersonaPreferences,
} from "../shared/preferences";
import { tableToCsv, tableToMarkdown } from "./table-utils";

export const LIGHTBOX_ID = "cp-media-lightbox";
export const TABLE_MODAL_ID = "cp-table-modal";
export const FILE_MODAL_ID = "cp-file-modal";
export const LINK_MENU_ID = "cp-link-menu";

const COMPACT_GROUP_SELECTOR = '[data-timeline-row-kind="bundle-summary"]';
const COMPACT_TOGGLE_SELECTOR =
  `${COMPACT_GROUP_SELECTOR} > div > [class~="group/timeline-row"] > button[aria-expanded]`;
const RUNNING_COMMANDS_PATTERN = /\brunning\s+[0-9][0-9,]*\s+commands?\b/i;

const OWNED_ATTR = "data-cp-owned";
const OWNED_SELECTOR = `[${OWNED_ATTR}="true"]`;
const SCAN_ROOT_SELECTOR =
  "[data-markdown-preview], [data-message-column], [data-timeline-row-list]";
const IGNORED_ANCESTOR_SELECTOR = [
  `#${LIGHTBOX_ID}`,
  `#${TABLE_MODAL_ID}`,
  `#${FILE_MODAL_ID}`,
  `#${LINK_MENU_ID}`,
  OWNED_SELECTOR,
  "[data-cp-ignore]",
  "[data-testid='app-brand-mark']",
  "[data-wallpaper='new-thread']",
  "[contenteditable='true']",
  "textarea",
  "input",
  "nav",
  "aside",
  "header",
  "form",
].join(", ");

const THREAD_PATH_PATTERN = /\/threads\/([^/?#]+)/;

export type LightboxItem = {
  kind: "image" | "video";
  src: string;
  label: string;
  localPath: string | null;
};

type MountOptions = {
  pluginId: string;
  signal: AbortSignal;
  getPreferences: () => ChatPersonaPreferences;
};

function setAttrIfChanged(el: Element, name: string, value: string | null): void {
  const current = el.getAttribute(name);
  if (value === null) {
    if (current !== null) el.removeAttribute(name);
  } else if (current !== value) {
    el.setAttribute(name, value);
  }
}

function setStylePropIfChanged(
  el: HTMLElement,
  prop: string,
  value: string | null,
): void {
  const current = el.style.getPropertyValue(prop);
  if (value === null) {
    if (current !== "") el.style.removeProperty(prop);
  } else if (current !== value) {
    el.style.setProperty(prop, value);
  }
}

/**
 * Idempotently synchronize persona attributes and font-sizer CSS variables on `<html>`.
 * Only mutates DOM attributes/styles when values actually change to prevent observer feedback.
 * Never modifies `root.style.fontSize` so it remains compatible with ui-scale.
 */
export function syncRootAttributes(
  prefs: ChatPersonaPreferences,
  root: Element = document.documentElement,
): void {
  setAttrIfChanged(root, "data-chat-persona", prefs.preset);
  setAttrIfChanged(root, "data-chat-persona-accent", prefs.codexAccent);
  setAttrIfChanged(root, "data-chat-persona-density", prefs.density);
  setAttrIfChanged(
    root,
    "data-chat-persona-sized",
    hasCustomFontSizes(prefs) || prefs.preset !== "default" ? "true" : null,
  );
  const offTokens = computeDisabledFeatureTokens(prefs);
  setAttrIfChanged(root, "data-chat-persona-off", offTokens || null);

  if (typeof HTMLElement !== "undefined" && root instanceof HTMLElement) {
    setStylePropIfChanged(root, "--cp-chat-size", `${prefs.chatFontSize}px`);
    setStylePropIfChanged(root, "--cp-code-size", `${prefs.codeFontSize}px`);
    setStylePropIfChanged(root, "--cp-sidebar-size", `${prefs.sidebarFontSize}px`);
  }
}

export function clearRootAttributes(
  root: Element = document.documentElement,
): void {
  setAttrIfChanged(root, "data-chat-persona", null);
  setAttrIfChanged(root, "data-chat-persona-accent", null);
  setAttrIfChanged(root, "data-chat-persona-density", null);
  setAttrIfChanged(root, "data-chat-persona-sized", null);
  setAttrIfChanged(root, "data-chat-persona-off", null);

  if (typeof HTMLElement !== "undefined" && root instanceof HTMLElement) {
    setStylePropIfChanged(root, "--cp-chat-size", null);
    setStylePropIfChanged(root, "--cp-code-size", null);
    setStylePropIfChanged(root, "--cp-sidebar-size", null);
  }
}

function findThreadId(element?: Element | null): string | null {
  if (element) {
    const threadWindow = element.closest("[data-thread-window]");
    const slot = threadWindow?.querySelector("[data-thread-timeline-end-slot]");
    const slotId = slot?.getAttribute("data-thread-timeline-end-slot")?.trim();
    if (slotId) return slotId;

    const explicit = element.closest("[data-thread-id]");
    const explicitId = explicit?.getAttribute("data-thread-id")?.trim();
    if (explicitId) return explicitId;
  }

  const match = THREAD_PATH_PATTERN.exec(window.location.pathname);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return null;
}

function isCloudRelayPage(): boolean {
  return Boolean(
    document.querySelector('meta[name="cloudroom-mac-offline"][content="1"]'),
  );
}

function isInsideIgnoredSurface(el: Element): boolean {
  if (el.getAttribute("aria-hidden") === "true") return true;
  return Boolean(el.closest(IGNORED_ANCESTOR_SELECTOR));
}

function isBundledAsset(src: string): boolean {
  try {
    const parsed = new URL(src, window.location.href);
    if (parsed.origin !== window.location.origin) return false;
    return (
      parsed.pathname.startsWith("/assets/") ||
      /^\/(?:favicon|apple-touch-icon)[^/]*\.(?:png|ico|svg)$/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

function isSmallImage(img: HTMLImageElement): boolean {
  const rect = img.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    return rect.width < 64 && rect.height < 64;
  }
  if (img.width > 0 && img.height > 0) {
    return img.width < 64 && img.height < 64;
  }
  return false;
}

function imageLabel(img: HTMLImageElement): string {
  const alt = img.alt.trim();
  if (alt) return alt;
  const src = img.currentSrc || img.getAttribute("src") || "";
  try {
    const parsed = new URL(src, window.location.href);
    const qp = parsed.searchParams.get("path");
    return extractBasename(qp ?? parsed.pathname) || "Image preview";
  } catch {
    return "Image preview";
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "true");
    area.setAttribute(OWNED_ATTR, "true");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

async function requestOpenLocal(
  pluginId: string,
  targetPath: string,
  reveal: boolean,
): Promise<void> {
  const endpoint = `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/open-local`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: targetPath, reveal }),
    });
  } catch {
    toast.error("Could not reach the local file handler");
    return;
  }

  let data: { ok?: boolean; action?: "open" | "reveal"; error?: string } | null = null;
  try {
    data = (await response.json()) as {
      ok?: boolean;
      action?: "open" | "reveal";
      error?: string;
    };
  } catch {
    data = null;
  }

  if (!response.ok || !data?.ok) {
    toast.error(data?.error || `Could not open ${extractBasename(targetPath)}`);
    return;
  }

  const name = extractBasename(targetPath);
  if (data.action === "reveal") {
    toast.success(`Revealed ${name} in file explorer`);
  } else {
    toast.success(`Opened ${name}`);
  }
}

function shouldInterceptLocalClick(ref: LocalReference, altKey: boolean): boolean {
  if (altKey) return true;
  if (ref.isFileUrl) return true;
  if (ref.isWindows) return true;
  if (ref.kind === "document" || ref.kind === "image" || ref.kind === "video" || ref.kind === "audio") {
    return true;
  }
  return false;
}

function isOwnedMutationNode(node: Node): boolean {
  if (node instanceof Element) {
    if (
      node.id === LIGHTBOX_ID ||
      node.id === TABLE_MODAL_ID ||
      node.id === FILE_MODAL_ID ||
      node.id === LINK_MENU_ID ||
      node.getAttribute(OWNED_ATTR) === "true"
    ) {
      return true;
    }
    return Boolean(
      node.closest(
        `${OWNED_SELECTOR}, #${LIGHTBOX_ID}, #${TABLE_MODAL_ID}, #${FILE_MODAL_ID}, #${LINK_MENU_ID}`,
      ),
    );
  }
  const parent = node.parentElement;
  if (!parent) return true;
  return Boolean(
    parent.closest(
      `${OWNED_SELECTOR}, #${LIGHTBOX_ID}, #${TABLE_MODAL_ID}, #${FILE_MODAL_ID}, #${LINK_MENU_ID}`,
    ),
  );
}

function createLightboxController(pluginId: string) {
  let root: HTMLDivElement | null = null;
  let stage: HTMLDivElement | null = null;
  let imgEl: HTMLImageElement | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let counterEl: HTMLSpanElement | null = null;
  let captionEl: HTMLSpanElement | null = null;
  let zoomLabelEl: HTMLButtonElement | null = null;
  let prevBtn: HTMLButtonElement | null = null;
  let nextBtn: HTMLButtonElement | null = null;
  let zoomGroup: HTMLDivElement | null = null;
  let revealBtn: HTMLButtonElement | null = null;
  let downloadBtn: HTMLAnchorElement | null = null;

  let items: LightboxItem[] = [];
  let index = 0;
  let zoom = 1;
  let lastFocus: HTMLElement | null = null;

  function applyZoom() {
    if (!imgEl || !zoomLabelEl) return;
    zoom = Math.max(1, Math.min(3, Math.round(zoom * 100) / 100));
    imgEl.style.transform = zoom === 1 ? "" : `scale(${zoom})`;
    imgEl.dataset.zoomed = zoom > 1 ? "true" : "false";
    zoomLabelEl.textContent = `${Math.round(zoom * 100)}%`;
  }

  function renderCurrent() {
    if (!root || !imgEl || !videoEl || !counterEl || !captionEl) return;
    const item = items[index];
    if (!item) return;

    const isVideo = item.kind === "video";
    imgEl.hidden = isVideo;
    videoEl.hidden = !isVideo;
    if (zoomGroup) zoomGroup.hidden = isVideo;

    if (isVideo) {
      imgEl.removeAttribute("src");
      videoEl.src = item.src;
      videoEl.currentTime = 0;
    } else {
      videoEl.pause();
      videoEl.removeAttribute("src");
      videoEl.load();
      imgEl.src = item.src;
      imgEl.alt = item.label;
      zoom = 1;
      applyZoom();
    }

    captionEl.textContent = item.label;
    counterEl.textContent = `${index + 1} / ${items.length}`;
    counterEl.hidden = items.length <= 1;

    if (prevBtn && nextBtn) {
      const showNav = items.length > 1;
      prevBtn.hidden = !showNav;
      nextBtn.hidden = !showNav;
    }

    if (revealBtn) {
      revealBtn.hidden = !item.localPath;
    }

    if (downloadBtn) {
      downloadBtn.href = item.src;
      downloadBtn.setAttribute("download", item.label);
    }
  }

  function close() {
    if (!root || root.hidden) return;
    root.hidden = true;
    if (videoEl) {
      videoEl.pause();
      videoEl.removeAttribute("src");
      videoEl.load();
    }
    if (imgEl) {
      imgEl.removeAttribute("src");
      imgEl.style.transform = "";
    }
    items = [];
    index = 0;
    zoom = 1;
    const restore = lastFocus;
    lastFocus = null;
    if (restore && restore.isConnected) {
      restore.focus();
    }
  }

  function ensureDom() {
    if (root && root.isConnected) return;

    root = document.createElement("div");
    root.id = LIGHTBOX_ID;
    root.setAttribute(OWNED_ATTR, "true");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Media preview");
    root.hidden = true;

    const toolbar = document.createElement("div");
    toolbar.className = "cp-lightbox-toolbar";

    const meta = document.createElement("div");
    meta.className = "cp-lightbox-meta";

    captionEl = document.createElement("span");
    captionEl.className = "cp-lightbox-caption";
    captionEl.setAttribute("dir", "auto");

    counterEl = document.createElement("span");
    counterEl.className = "cp-lightbox-counter";
    counterEl.setAttribute("aria-live", "polite");

    meta.append(captionEl, counterEl);

    const actions = document.createElement("div");
    actions.className = "cp-lightbox-actions";

    zoomGroup = document.createElement("div");
    zoomGroup.className = "cp-lightbox-zoom-group";

    const zoomOutBtn = document.createElement("button");
    zoomOutBtn.type = "button";
    zoomOutBtn.className = "cp-lb-btn";
    zoomOutBtn.setAttribute("aria-label", "Zoom out");
    zoomOutBtn.textContent = "-";
    zoomOutBtn.addEventListener("click", () => {
      zoom -= 0.25;
      applyZoom();
    });

    zoomLabelEl = document.createElement("button");
    zoomLabelEl.type = "button";
    zoomLabelEl.className = "cp-lb-btn cp-lb-btn-wide";
    zoomLabelEl.setAttribute("aria-label", "Reset zoom");
    zoomLabelEl.textContent = "100%";
    zoomLabelEl.addEventListener("click", () => {
      zoom = 1;
      applyZoom();
    });

    const zoomInBtn = document.createElement("button");
    zoomInBtn.type = "button";
    zoomInBtn.className = "cp-lb-btn";
    zoomInBtn.setAttribute("aria-label", "Zoom in");
    zoomInBtn.textContent = "+";
    zoomInBtn.addEventListener("click", () => {
      zoom += 0.25;
      applyZoom();
    });

    zoomGroup.append(zoomOutBtn, zoomLabelEl, zoomInBtn);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "cp-lb-btn cp-lb-btn-wide";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", async () => {
      const current = items[index];
      if (!current) return;
      const target = current.localPath ?? current.src;
      const ok = await copyText(target);
      if (ok) toast.success("Copied path or URL");
      else toast.error("Could not copy to clipboard");
    });

    revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "cp-lb-btn cp-lb-btn-wide";
    revealBtn.textContent = "Reveal";
    revealBtn.addEventListener("click", () => {
      const current = items[index];
      if (current?.localPath) {
        void requestOpenLocal(pluginId, current.localPath, true);
      }
    });

    downloadBtn = document.createElement("a");
    downloadBtn.className = "cp-lb-btn cp-lb-btn-wide";
    downloadBtn.textContent = "Download";
    downloadBtn.rel = "noopener noreferrer";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "cp-lb-btn cp-lb-close";
    closeBtn.setAttribute("aria-label", "Close preview");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", close);

    actions.append(zoomGroup, copyBtn, revealBtn, downloadBtn, closeBtn);
    toolbar.append(meta, actions);

    stage = document.createElement("div");
    stage.className = "cp-lightbox-stage";
    stage.addEventListener("click", (event) => {
      if (event.target === stage) close();
    });

    prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "cp-lb-nav cp-lb-prev";
    prevBtn.setAttribute("aria-label", "Previous item");
    prevBtn.textContent = "‹";
    prevBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (items.length <= 1) return;
      index = (index - 1 + items.length) % items.length;
      renderCurrent();
    });

    nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "cp-lb-nav cp-lb-next";
    nextBtn.setAttribute("aria-label", "Next item");
    nextBtn.textContent = "›";
    nextBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (items.length <= 1) return;
      index = (index + 1) % items.length;
      renderCurrent();
    });

    imgEl = document.createElement("img");
    imgEl.className = "cp-lightbox-image";
    imgEl.alt = "";
    imgEl.addEventListener("click", (event) => {
      event.stopPropagation();
      zoom = zoom > 1 ? 1 : 2;
      applyZoom();
    });

    videoEl = document.createElement("video");
    videoEl.className = "cp-lightbox-video";
    videoEl.controls = true;
    videoEl.playsInline = true;
    videoEl.preload = "metadata";
    videoEl.hidden = true;
    videoEl.addEventListener("click", (event) => event.stopPropagation());

    stage.append(prevBtn, imgEl, videoEl, nextBtn);
    root.append(toolbar, stage);
    root.addEventListener("click", (event) => {
      if (event.target === root) close();
    });

    document.body.appendChild(root);
  }

  function open(nextItems: LightboxItem[], startIndex = 0) {
    if (nextItems.length === 0) return;
    ensureDom();
    if (!root) return;
    lastFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    items = nextItems;
    index = Math.max(0, Math.min(startIndex, nextItems.length - 1));
    root.hidden = false;
    renderCurrent();
    const closeBtn = root.querySelector<HTMLButtonElement>(".cp-lb-close");
    closeBtn?.focus();
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (!root || root.hidden) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return true;
    }
    if (event.key === "ArrowLeft" && items.length > 1) {
      event.preventDefault();
      index = (index - 1 + items.length) % items.length;
      renderCurrent();
      return true;
    }
    if (event.key === "ArrowRight" && items.length > 1) {
      event.preventDefault();
      index = (index + 1) % items.length;
      renderCurrent();
      return true;
    }
    if ((event.key === "+" || event.key === "=") && items[index]?.kind === "image") {
      event.preventDefault();
      zoom += 0.25;
      applyZoom();
      return true;
    }
    if (event.key === "-" && items[index]?.kind === "image") {
      event.preventDefault();
      zoom -= 0.25;
      applyZoom();
      return true;
    }
    if (event.key === "0" && items[index]?.kind === "image") {
      event.preventDefault();
      zoom = 1;
      applyZoom();
      return true;
    }
    return false;
  }

  function destroy() {
    close();
    root?.remove();
    root = null;
  }

  return { open, close, handleKeyDown, destroy };
}

function createTableModalController() {
  let root: HTMLDivElement | null = null;
  let bodyEl: HTMLDivElement | null = null;
  let activeSourceTable: HTMLTableElement | null = null;
  let lastFocus: HTMLElement | null = null;

  function close() {
    if (!root || root.hidden) return;
    root.hidden = true;
    if (bodyEl) bodyEl.replaceChildren();
    activeSourceTable = null;
    const restore = lastFocus;
    lastFocus = null;
    if (restore && restore.isConnected) restore.focus();
  }

  function ensureDom() {
    if (root && root.isConnected) return;
    root = document.createElement("div");
    root.id = TABLE_MODAL_ID;
    root.setAttribute(OWNED_ATTR, "true");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Expanded table view");
    root.hidden = true;

    const panel = document.createElement("div");
    panel.className = "cp-table-modal-panel";

    const header = document.createElement("div");
    header.className = "cp-table-modal-header";

    const title = document.createElement("span");
    title.className = "cp-table-modal-title";
    title.textContent = "Table view";

    const actions = document.createElement("div");
    actions.className = "cp-table-modal-actions";

    const copyMdBtn = document.createElement("button");
    copyMdBtn.type = "button";
    copyMdBtn.className = "cp-lb-btn cp-lb-btn-wide";
    copyMdBtn.textContent = "Copy MD";
    copyMdBtn.addEventListener("click", async () => {
      if (!activeSourceTable) return;
      const ok = await copyText(tableToMarkdown(activeSourceTable));
      if (ok) toast.success("Copied table as Markdown");
      else toast.error("Could not copy Markdown");
    });

    const copyCsvBtn = document.createElement("button");
    copyCsvBtn.type = "button";
    copyCsvBtn.className = "cp-lb-btn cp-lb-btn-wide";
    copyCsvBtn.textContent = "Copy CSV";
    copyCsvBtn.addEventListener("click", async () => {
      if (!activeSourceTable) return;
      const ok = await copyText(tableToCsv(activeSourceTable));
      if (ok) toast.success("Copied table as CSV");
      else toast.error("Could not copy CSV");
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "cp-lb-btn cp-lb-close";
    closeBtn.setAttribute("aria-label", "Close table view");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", close);

    actions.append(copyMdBtn, copyCsvBtn, closeBtn);
    header.append(title, actions);

    bodyEl = document.createElement("div");
    bodyEl.className = "cp-table-modal-body";

    panel.append(header, bodyEl);
    root.append(panel);
    root.addEventListener("click", (event) => {
      if (event.target === root) close();
    });
    document.body.appendChild(root);
  }

  function open(table: HTMLTableElement) {
    ensureDom();
    if (!root || !bodyEl) return;
    lastFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    activeSourceTable = table;
    const cloned = table.cloneNode(true) as HTMLTableElement;
    cloned.removeAttribute("data-cp-table-ready");
    cloned.classList.add("cp-table-modal-table");
    bodyEl.replaceChildren(cloned);
    root.hidden = false;
    root.querySelector<HTMLButtonElement>(".cp-lb-close")?.focus();
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (!root || root.hidden) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return true;
    }
    return false;
  }

  function destroy() {
    close();
    root?.remove();
    root = null;
  }

  return { open, close, handleKeyDown, destroy };
}

type PreviewApiResponse =
  | { ok: true; kind: "text" | "patch"; path: string; size: number; text: string }
  | {
      ok: true;
      kind: "directory";
      path: string;
      parent: string | null;
      entries: Array<{ name: string; directory: boolean }>;
      truncated: boolean;
    }
  | { ok: true; kind: "image" | "video" | "audio" | "pdf" | "binary"; path: string; size: number }
  | { ok: true; kind: "too-large"; path: string; size: number; maxBytes: number }
  | { ok: false; error: string };

type GitDiffApiResponse =
  | { ok: true; path: string; hasDiff: boolean; patch: string }
  | { ok: false; error: string };

function parentDirectoryOf(targetPath: string): string {
  const isWin = /^[A-Za-z]:[\\/]/.test(targetPath);
  const sep = isWin ? "\\" : "/";
  const cleaned = targetPath.replace(/[\\/]+$/, "");
  const normalized = isWin ? cleaned.replaceAll("/", "\\") : cleaned;
  const idx = normalized.lastIndexOf(sep);
  if (idx <= 0) return targetPath;
  if (isWin && idx === 2) return `${normalized.slice(0, 2)}\\`;
  return normalized.slice(0, idx);
}

function joinChildPath(folder: string, name: string): string {
  const isWin = /^[A-Za-z]:[\\/]/.test(folder);
  const sep = isWin ? "\\" : "/";
  const base = folder.replace(/[\\/]+$/, "");
  return `${base}${sep}${name}`;
}

function createFileModalController(pluginId: string) {
  let root: HTMLDivElement | null = null;
  let titleEl: HTMLSpanElement | null = null;
  let statsEl: HTMLSpanElement | null = null;
  let actionsEl: HTMLDivElement | null = null;
  let bodyEl: HTMLDivElement | null = null;
  let lastFocus: HTMLElement | null = null;
  let fetchAbort: AbortController | null = null;

  function close() {
    fetchAbort?.abort();
    fetchAbort = null;
    if (!root || root.hidden) return;
    root.hidden = true;
    if (bodyEl) bodyEl.replaceChildren();
    if (actionsEl) actionsEl.replaceChildren();
    if (statsEl) {
      statsEl.textContent = "";
      statsEl.hidden = true;
    }
    const restore = lastFocus;
    lastFocus = null;
    if (restore && restore.isConnected) restore.focus();
  }

  function ensureDom() {
    if (root && root.isConnected) return;
    root = document.createElement("div");
    root.id = FILE_MODAL_ID;
    root.setAttribute(OWNED_ATTR, "true");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "File, patch, and folder preview");
    root.hidden = true;

    const panel = document.createElement("div");
    panel.className = "cp-file-modal-panel";

    const header = document.createElement("div");
    header.className = "cp-file-modal-header";

    const meta = document.createElement("div");
    meta.className = "cp-lightbox-meta";

    titleEl = document.createElement("span");
    titleEl.className = "cp-table-modal-title";
    titleEl.setAttribute("dir", "auto");

    statsEl = document.createElement("span");
    statsEl.className = "cp-patch-stats";
    statsEl.hidden = true;

    meta.append(titleEl, statsEl);

    actionsEl = document.createElement("div");
    actionsEl.className = "cp-table-modal-actions";

    header.append(meta, actionsEl);

    bodyEl = document.createElement("div");
    bodyEl.className = "cp-file-modal-body";

    panel.append(header, bodyEl);
    root.append(panel);
    root.addEventListener("click", (event) => {
      if (event.target === root) close();
    });
    document.body.appendChild(root);
  }

  function makeBtn(label: string, onClick: () => void, cls = "cp-lb-btn cp-lb-btn-wide") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = cls;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function makeCloseBtn() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cp-lb-btn cp-lb-close";
    btn.setAttribute("aria-label", "Close preview");
    btn.textContent = "×";
    btn.addEventListener("click", close);
    return btn;
  }

  function renderPatchContent(patchText: string, filePath: string, subtitle: string) {
    if (!bodyEl || !statsEl || !actionsEl || !titleEl) return;
    const counts = countPatchChanges(patchText);
    titleEl.textContent = `${extractBasename(filePath)} — ${subtitle}`;
    statsEl.textContent = `+${counts.added} / -${counts.removed}`;
    statsEl.hidden = false;

    const actions = [
      makeBtn("Copy patch", async () => {
        const ok = await copyText(patchText);
        if (ok) toast.success("Copied patch to clipboard");
        else toast.error("Could not copy patch");
      }),
      makeBtn("Open", () => void requestOpenLocal(pluginId, filePath, false)),
      makeBtn("Reveal", () => void requestOpenLocal(pluginId, filePath, true)),
      makeCloseBtn(),
    ];
    actionsEl.replaceChildren(...actions);

    const container = document.createElement("div");
    container.className = "cp-patch-view";
    container.setAttribute("dir", "ltr");
    const lines = patchText.replaceAll("\r\n", "\n").split("\n");
    for (const line of lines) {
      const row = document.createElement("div");
      row.className = "cp-patch-line";
      row.dataset.patchKind = classifyPatchLine(line);
      row.textContent = line || " ";
      container.appendChild(row);
    }
    bodyEl.replaceChildren(container);
  }

  function renderTextContent(
    text: string,
    filePath: string,
    line: number | null,
    endLine: number | null,
  ) {
    if (!bodyEl || !statsEl || !actionsEl || !titleEl) return;
    titleEl.textContent = extractBasename(filePath);
    statsEl.hidden = true;

    const actions = [
      makeBtn("Git diff", () => void openPreview(filePath, { mode: "git-diff" })),
      makeBtn("Copy text", async () => {
        const ok = await copyText(text);
        if (ok) toast.success("Copied file text");
        else toast.error("Could not copy text");
      }),
      makeBtn("Copy path", async () => {
        const ok = await copyText(filePath);
        if (ok) toast.success("Copied path");
        else toast.error("Could not copy path");
      }),
      makeBtn("Open", () => void requestOpenLocal(pluginId, filePath, false)),
      makeBtn("Reveal", () => void requestOpenLocal(pluginId, filePath, true)),
      makeCloseBtn(),
    ];
    actionsEl.replaceChildren(...actions);

    const wrap = document.createElement("div");
    wrap.className = "cp-code-lines";
    wrap.setAttribute("dir", "ltr");
    let firstHighlighted: HTMLDivElement | null = null;

    const lines = text.replaceAll("\r\n", "\n").split("\n");
    const rangeEnd = endLine && line && endLine >= line ? endLine : line;

    for (let i = 0; i < lines.length; i += 1) {
      const lineNum = i + 1;
      const row = document.createElement("div");
      row.className = "cp-code-line";
      const isHighlighted =
        line !== null && rangeEnd !== null && lineNum >= line && lineNum <= rangeEnd;
      if (isHighlighted) {
        row.dataset.highlighted = "true";
        if (!firstHighlighted) firstHighlighted = row;
      }

      const numSpan = document.createElement("span");
      numSpan.className = "cp-code-ln";
      numSpan.textContent = String(lineNum);

      const contentSpan = document.createElement("span");
      contentSpan.className = "cp-code-txt";
      contentSpan.textContent = lines[i] || " ";

      row.append(numSpan, contentSpan);
      wrap.appendChild(row);
    }

    bodyEl.replaceChildren(wrap);
    if (firstHighlighted && typeof firstHighlighted.scrollIntoView === "function") {
      firstHighlighted.scrollIntoView({ block: "center" });
    }
  }

  function renderFolderContent(
    data: Extract<PreviewApiResponse, { ok: true; kind: "directory" }>,
  ) {
    if (!bodyEl || !statsEl || !actionsEl || !titleEl) return;
    titleEl.textContent = data.path;
    statsEl.textContent = `${data.entries.length} items${data.truncated ? "+" : ""}`;
    statsEl.hidden = false;

    const actions: HTMLElement[] = [];
    if (data.parent) {
      const parentPath = data.parent;
      actions.push(makeBtn("Up", () => void openPreview(parentPath)));
    }
    actions.push(
      makeBtn("Open in explorer", () => void requestOpenLocal(pluginId, data.path, false)),
      makeBtn("Copy path", async () => {
        const ok = await copyText(data.path);
        if (ok) toast.success("Copied folder path");
        else toast.error("Could not copy path");
      }),
      makeCloseBtn(),
    );
    actionsEl.replaceChildren(...actions);

    const list = document.createElement("div");
    list.className = "cp-folder-list";
    list.setAttribute("role", "list");

    if (data.entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "cp-file-status";
      empty.textContent = "This folder is empty.";
      list.appendChild(empty);
    } else {
      for (const entry of data.entries) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "cp-folder-row";
        row.dataset.entryDir = entry.directory ? "true" : "false";
        row.setAttribute("role", "listitem");

        const kindBadge = document.createElement("span");
        kindBadge.className = "cp-folder-kind";
        kindBadge.textContent = entry.directory ? "Folder" : "File";

        const nameEl = document.createElement("span");
        nameEl.className = "cp-folder-name";
        nameEl.setAttribute("dir", "auto");
        nameEl.textContent = entry.name;

        row.append(kindBadge, nameEl);
        const childPath = joinChildPath(data.path, entry.name);
        row.addEventListener("click", () => {
          void openPreview(childPath);
        });
        list.appendChild(row);
      }
    }

    if (data.truncated) {
      const note = document.createElement("p");
      note.className = "cp-file-status";
      note.textContent = "Showing the first 500 entries.";
      list.appendChild(note);
    }

    bodyEl.replaceChildren(list);
  }

  async function openPreview(
    targetPath: string,
    options?: { line?: number | null; endLine?: number | null; mode?: "auto" | "git-diff" },
  ) {
    ensureDom();
    if (!root || !bodyEl || !titleEl || !actionsEl || !statsEl) return;

    fetchAbort?.abort();
    const controller = new AbortController();
    fetchAbort = controller;

    if (root.hidden) {
      lastFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      root.hidden = false;
    }

    titleEl.textContent = extractBasename(targetPath);
    statsEl.hidden = true;
    actionsEl.replaceChildren(makeCloseBtn());
    const loading = document.createElement("p");
    loading.className = "cp-file-status";
    loading.setAttribute("role", "status");
    loading.textContent = options?.mode === "git-diff" ? "Loading Git diff..." : "Loading preview...";
    bodyEl.replaceChildren(loading);
    root.querySelector<HTMLButtonElement>(".cp-lb-close")?.focus();

    try {
      if (options?.mode === "git-diff") {
        const res = await fetch(
          `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/git-diff?path=${encodeURIComponent(targetPath)}`,
          { signal: controller.signal },
        );
        const data = (await res.json()) as GitDiffApiResponse;
        if (controller.signal.aborted) return;
        if (!res.ok || !data.ok) {
          throw new Error(!data.ok ? data.error : "Could not load Git diff");
        }
        if (!data.hasDiff) {
          titleEl.textContent = `${extractBasename(data.path)} — Git diff`;
          actionsEl.replaceChildren(
            makeBtn("Preview file", () => void openPreview(data.path)),
            makeBtn("Open", () => void requestOpenLocal(pluginId, data.path, false)),
            makeCloseBtn(),
          );
          const msg = document.createElement("p");
          msg.className = "cp-file-status";
          msg.textContent = "No uncommitted Git changes found for this file.";
          bodyEl.replaceChildren(msg);
          return;
        }
        renderPatchContent(data.patch, data.path, "Uncommitted Git diff");
        return;
      }

      const res = await fetch(
        `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/preview?path=${encodeURIComponent(targetPath)}`,
        { signal: controller.signal },
      );
      const data = (await res.json()) as PreviewApiResponse;
      if (controller.signal.aborted) return;
      if (!res.ok || !data.ok) {
        throw new Error(!data.ok ? data.error : "Could not load preview");
      }

      if (data.kind === "directory") {
        renderFolderContent(data);
        return;
      }
      if (data.kind === "patch") {
        renderPatchContent(data.text, data.path, "Saved patch");
        return;
      }
      if (data.kind === "text") {
        renderTextContent(
          data.text,
          data.path,
          options?.line ?? null,
          options?.endLine ?? null,
        );
        return;
      }

      titleEl.textContent = extractBasename(data.path);
      actionsEl.replaceChildren(
        makeBtn("Open", () => void requestOpenLocal(pluginId, data.path, false)),
        makeBtn("Reveal", () => void requestOpenLocal(pluginId, data.path, true)),
        makeCloseBtn(),
      );

      if (data.kind === "pdf" || data.kind === "audio" || data.kind === "image" || data.kind === "video") {
        const mediaUrl = buildPluginMediaUrl(data.path, pluginId);
        const wrap = document.createElement("div");
        wrap.className = "cp-media-preview-wrap";
        if (data.kind === "pdf") {
          const iframe = document.createElement("iframe");
          iframe.className = "cp-pdf-frame";
          iframe.src = mediaUrl;
          iframe.title = extractBasename(data.path);
          wrap.appendChild(iframe);
        } else if (data.kind === "audio") {
          const audio = document.createElement("audio");
          audio.controls = true;
          audio.src = mediaUrl;
          wrap.appendChild(audio);
        } else if (data.kind === "image") {
          const img = document.createElement("img");
          img.className = "cp-preview-img";
          img.src = mediaUrl;
          img.alt = extractBasename(data.path);
          wrap.appendChild(img);
        } else {
          const video = document.createElement("video");
          video.className = "cp-lightbox-video";
          video.controls = true;
          video.src = mediaUrl;
          wrap.appendChild(video);
        }
        bodyEl.replaceChildren(wrap);
        return;
      }

      const notice = document.createElement("p");
      notice.className = "cp-file-status";
      notice.textContent =
        data.kind === "too-large"
          ? "File exceeds the 2 MiB inline preview limit. Use Open or Reveal to view it externally."
          : "Binary file cannot be displayed as text. Use Open or Reveal instead.";
      bodyEl.replaceChildren(notice);
    } catch (error) {
      if (controller.signal.aborted) return;
      const errMsg = document.createElement("p");
      errMsg.className = "cp-file-status";
      errMsg.setAttribute("role", "alert");
      errMsg.textContent =
        error instanceof Error ? error.message : "Could not open file preview.";
      bodyEl.replaceChildren(errMsg);
    }
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (!root || root.hidden) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return true;
    }
    return false;
  }

  function destroy() {
    close();
    root?.remove();
    root = null;
  }

  return { openPreview, close, handleKeyDown, destroy };
}

function createLinkMenuController(
  pluginId: string,
  fileModal: ReturnType<typeof createFileModalController>,
) {
  let root: HTMLDivElement | null = null;

  function close() {
    if (!root || root.hidden) return;
    root.hidden = true;
    root.replaceChildren();
  }

  function ensureDom() {
    if (root && root.isConnected) return;
    root = document.createElement("div");
    root.id = LINK_MENU_ID;
    root.className = "cp-context-menu";
    root.setAttribute(OWNED_ATTR, "true");
    root.setAttribute("role", "menu");
    root.setAttribute("aria-label", "Local link actions");
    root.hidden = true;
    document.body.appendChild(root);
  }

  function addItem(label: string, action: () => void) {
    if (!root) return;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "cp-context-item";
    item.setAttribute("role", "menuitem");
    item.textContent = label;
    item.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      close();
      action();
    });
    root.appendChild(item);
  }

  function open(ref: LocalReference, href: string, clientX: number, clientY: number) {
    ensureDom();
    if (!root) return;
    root.replaceChildren();

    const isPatchFile = ref.kind === "patch";
    addItem(isPatchFile ? "View patch diff" : "Preview in chat", () => {
      void fileModal.openPreview(ref.path, { line: ref.line, endLine: ref.endLine });
    });

    if (!isPatchFile && ref.kind !== "image" && ref.kind !== "video") {
      addItem("View Git diff", () => {
        void fileModal.openPreview(ref.path, { mode: "git-diff" });
      });
    }

    addItem("Open in system app", () => {
      void requestOpenLocal(pluginId, ref.path, false);
    });

    const folderTarget = extractExtension(ref.path)
      ? parentDirectoryOf(ref.path)
      : ref.path;
    addItem("Browse folder", () => {
      void fileModal.openPreview(folderTarget);
    });

    addItem("Reveal in explorer", () => {
      void requestOpenLocal(pluginId, ref.path, true);
    });

    addItem("Copy path", async () => {
      const display = ref.isWindows ? ref.path.replaceAll("/", "\\") : ref.path;
      const ok = await copyText(display);
      if (ok) toast.success("Copied path");
      else toast.error("Could not copy path");
    });

    addItem("Copy link", async () => {
      const ok = await copyText(href);
      if (ok) toast.success("Copied link");
      else toast.error("Could not copy link");
    });

    root.hidden = false;
    const width = 220;
    const height = 260;
    const maxX = Math.max(8, (window.innerWidth || 1024) - width - 8);
    const maxY = Math.max(8, (window.innerHeight || 768) - height - 8);
    root.style.left = `${Math.max(8, Math.min(clientX, maxX))}px`;
    root.style.top = `${Math.max(8, Math.min(clientY, maxY))}px`;
    root.querySelector<HTMLButtonElement>(".cp-context-item")?.focus();
  }

  function contains(target: EventTarget | null): boolean {
    return Boolean(root && target instanceof Node && root.contains(target));
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (!root || root.hidden) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return true;
    }
    return false;
  }

  function destroy() {
    close();
    root?.remove();
    root = null;
  }

  return { open, close, contains, handleKeyDown, destroy };
}

/**
 * Mount the non-blocking DOM enhancer for images, videos, local links, and tables.
 * Guaranteed not to reparent React-owned nodes and fully disposes all artifacts on abort.
 */
export function mountChatEnhancer({
  pluginId,
  signal,
  getPreferences,
}: MountOptions): () => void {
  if (signal.aborted) return () => {};

  const lightbox = createLightboxController(pluginId);
  const tableModal = createTableModalController();
  const fileModal = createFileModalController(pluginId);
  const linkMenu = createLinkMenuController(pluginId, fileModal);
  const compactCommandsHandled = new WeakMap<HTMLButtonElement, string>();

  let disposed = false;
  let isScanning = false;
  let rafId = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const modifiedImages: HTMLImageElement[] = [];
  const modifiedLinks: HTMLAnchorElement[] = [];
  const modifiedTables: HTMLTableElement[] = [];
  const ownedElements = new Set<HTMLElement>();

  function trackOwned<T extends HTMLElement>(el: T): T {
    el.setAttribute(OWNED_ATTR, "true");
    ownedElements.add(el);
    return el;
  }

  function collectImagesForLightbox(source: HTMLImageElement): {
    items: LightboxItem[];
    index: number;
  } {
    const scope = source.closest("[data-markdown-preview], [data-message-column]");
    const imgs = scope
      ? Array.from(scope.querySelectorAll<HTMLImageElement>("img[data-cp-image='true']")).filter(
          (img) => !img.closest(".cp-img-thumb-wrap[data-cp-hidden='true']"),
        )
      : [source];

    const items: LightboxItem[] = imgs.map((img) => ({
      kind: "image",
      src: img.currentSrc || img.getAttribute("src") || "",
      label: imageLabel(img),
      localPath: img.dataset.cpLocalPath || null,
    }));

    const idx = Math.max(0, imgs.indexOf(source));
    return { items, index: idx };
  }

  function enhanceExistingImage(img: HTMLImageElement) {
    if (img.dataset.cpImage === "true") return;
    if (img.dataset.bbImagePreview === "true") return;
    if (isInsideIgnoredSurface(img)) return;
    const src = img.currentSrc || img.getAttribute("src") || "";
    if (!src || isBundledAsset(src) || isSmallImage(img)) return;

    img.dataset.cpImage = "true";
    if (!img.hasAttribute("role")) img.setAttribute("role", "button");
    if (!img.hasAttribute("tabindex")) img.setAttribute("tabindex", "0");
    if (!img.hasAttribute("aria-label")) {
      img.setAttribute("aria-label", `Open image preview: ${imageLabel(img)}`);
    }
    modifiedImages.push(img);
  }

  function enhanceImageLink(link: HTMLAnchorElement, threadId: string | null) {
    if (link.dataset.cpImgLink === "true" || link.dataset.cpImgFailed === "true") return;
    if (link.querySelector("img")) return;

    const rawHref = link.getAttribute("href")?.trim() || "";
    const resolvedHref = link.href || rawHref;
    const info = classifyMediaUrl(
      rawHref,
      resolvedHref,
      threadId,
      pluginId,
      window.location.href,
      isCloudRelayPage(),
    );
    if (!info || info.kind !== "image") return;

    const wrap = trackOwned(document.createElement("span"));
    wrap.className = "cp-img-thumb-wrap";

    const img = document.createElement("img");
    img.className = "cp-img-thumb";
    img.src = info.src;
    img.alt = link.textContent?.trim() || info.label;
    img.loading = "lazy";
    img.decoding = "async";
    img.dataset.cpImage = "true";
    if (info.localPath) img.dataset.cpLocalPath = info.localPath;
    img.setAttribute("role", "button");
    img.setAttribute("tabindex", "0");
    img.setAttribute("aria-label", `Open image preview: ${info.label}`);

    img.addEventListener(
      "error",
      () => {
        wrap.remove();
        ownedElements.delete(wrap);
        link.dataset.cpImgFailed = "true";
        delete link.dataset.cpImgLink;
      },
      { once: true },
    );

    wrap.appendChild(img);
    link.appendChild(wrap);
    link.dataset.cpImgLink = "true";
    modifiedLinks.push(link);
    modifiedImages.push(img);
  }

  function buildImageGrids(previewRoot: Element) {
    const wraps = Array.from(
      previewRoot.querySelectorAll<HTMLSpanElement>(".cp-img-thumb-wrap"),
    ).filter((w) => w.dataset.cpInGrid !== "true");

    if (wraps.length < 2 || wraps.length > 8) return;

    const validImgs = wraps
      .map((w) => w.querySelector<HTMLImageElement>("img.cp-img-thumb"))
      .filter((img): img is HTMLImageElement => Boolean(img && img.src));
    if (validImgs.length < 2) return;

    // Avoid recreating an identical grid.
    const existingGrid = previewRoot.querySelector<HTMLDivElement>(".cp-img-grid");
    if (existingGrid && Number(existingGrid.dataset.cpCount) === validImgs.length) {
      return;
    }
    if (existingGrid) {
      existingGrid.remove();
      ownedElements.delete(existingGrid);
    }

    const visibleCount = Math.min(4, validImgs.length);
    const grid = trackOwned(document.createElement("div"));
    grid.className = "cp-img-grid";
    grid.dataset.cpVisibleCount = String(visibleCount);
    grid.dataset.cpCount = String(validImgs.length);
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", `${validImgs.length} preview images`);

    const items: LightboxItem[] = validImgs.map((img) => ({
      kind: "image",
      src: img.currentSrc || img.src,
      label: imageLabel(img),
      localPath: img.dataset.cpLocalPath || null,
    }));

    for (let i = 0; i < visibleCount; i += 1) {
      const source = validImgs[i];
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "cp-img-grid-tile";
      tile.setAttribute("aria-label", `Open image ${i + 1} of ${validImgs.length}: ${items[i].label}`);

      const clone = document.createElement("img");
      clone.className = "cp-img-grid-image";
      clone.src = source.currentSrc || source.src;
      clone.alt = "";
      clone.loading = "lazy";
      clone.decoding = "async";
      clone.addEventListener(
        "error",
        () => {
          tile.hidden = true;
        },
        { once: true },
      );
      tile.appendChild(clone);

      if (i === visibleCount - 1 && validImgs.length > visibleCount) {
        const more = document.createElement("span");
        more.className = "cp-img-grid-more";
        more.textContent = `+${validImgs.length - visibleCount}`;
        tile.appendChild(more);
      }

      const targetIndex = i;
      tile.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        lightbox.open(items, targetIndex);
      });

      grid.appendChild(tile);
    }

    for (const w of wraps) {
      w.dataset.cpInGrid = "true";
      w.dataset.cpHidden = "true";
    }

    // Append a plugin-owned grid at the end of the markdown container without moving React nodes.
    previewRoot.appendChild(grid);
  }

  function enhanceVideoLink(link: HTMLAnchorElement, threadId: string | null) {
    if (link.dataset.cpVideoLink === "true" || link.dataset.cpVideoFailed === "true") return;

    const rawHref = link.getAttribute("href")?.trim() || "";
    const resolvedHref = link.href || rawHref;
    const info = classifyMediaUrl(
      rawHref,
      resolvedHref,
      threadId,
      pluginId,
      window.location.href,
      isCloudRelayPage(),
    );
    if (!info || info.kind !== "video") return;

    const card = trackOwned(document.createElement("span"));
    card.className = "cp-video-card";
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", `Video preview: ${info.label}`);

    const header = document.createElement("span");
    header.className = "cp-video-header";

    const title = document.createElement("span");
    title.className = "cp-video-title";
    title.setAttribute("dir", "auto");
    title.textContent = info.label;

    const headerActions = document.createElement("span");
    headerActions.className = "cp-video-actions";

    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "cp-chip-btn";
    expandBtn.textContent = "Expand";

    headerActions.appendChild(expandBtn);

    if (info.localPath) {
      const revealBtn = document.createElement("button");
      revealBtn.type = "button";
      revealBtn.className = "cp-chip-btn";
      revealBtn.textContent = "Reveal";
      const localPath = info.localPath;
      revealBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void requestOpenLocal(pluginId, localPath, true);
      });
      headerActions.appendChild(revealBtn);
    }

    header.append(title, headerActions);

    const frame = document.createElement("span");
    frame.className = "cp-video-frame";

    const video = document.createElement("video");
    video.className = "cp-video-el";
    video.controls = true;
    video.preload = "metadata";
    video.playsInline = true;
    video.src = info.src;

    const errorBox = document.createElement("span");
    errorBox.className = "cp-video-error";
    errorBox.hidden = true;

    const errorText = document.createElement("span");
    errorText.textContent = "Could not load video preview.";

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "cp-chip-btn";
    retryBtn.textContent = "Retry";
    retryBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      errorBox.hidden = true;
      video.hidden = false;
      video.src = info.src;
      video.load();
    });

    errorBox.append(errorText, retryBtn);

    video.addEventListener("error", () => {
      video.hidden = true;
      errorBox.hidden = false;
    });

    expandBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      video.pause();
      lightbox.open(
        [
          {
            kind: "video",
            src: info.src,
            label: info.label,
            localPath: info.localPath,
          },
        ],
        0,
      );
    });

    frame.append(video, errorBox);
    card.append(header, frame);

    // Insert as an adjacent owned sibling inside the parent (never inside <a> click target).
    const parent = link.parentElement;
    if (parent && parent.tagName !== "A") {
      if (link.nextSibling) parent.insertBefore(card, link.nextSibling);
      else parent.appendChild(card);
    } else {
      link.appendChild(card);
    }

    link.dataset.cpVideoLink = "true";
    modifiedLinks.push(link);
  }

  function enhanceLocalLink(link: HTMLAnchorElement) {
    if (link.dataset.cpLocalLink === "true") return;
    const rawHref = link.getAttribute("href")?.trim() || "";
    const resolvedHref = link.href || rawHref;
    const ref = parseLocalReference(rawHref, resolvedHref);
    if (!ref) return;

    link.dataset.cpLocalLink = "true";
    link.dataset.cpLocalKind = ref.kind;
    link.dataset.cpLocalPath = ref.path;
    if (!link.getAttribute("title")) {
      link.setAttribute("title", formatLocalTooltip(ref));
    }
    modifiedLinks.push(link);
  }

  function enhanceTable(table: HTMLTableElement) {
    if (table.dataset.cpTableReady === "true") return;
    if (isInsideIgnoredSurface(table)) return;

    const toolbar = trackOwned(document.createElement("div"));
    toolbar.className = "cp-table-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Table actions");

    const copyMdBtn = document.createElement("button");
    copyMdBtn.type = "button";
    copyMdBtn.className = "cp-chip-btn";
    copyMdBtn.textContent = "Copy MD";
    copyMdBtn.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const ok = await copyText(tableToMarkdown(table));
      if (ok) toast.success("Copied table as Markdown");
      else toast.error("Could not copy Markdown");
    });

    const copyCsvBtn = document.createElement("button");
    copyCsvBtn.type = "button";
    copyCsvBtn.className = "cp-chip-btn";
    copyCsvBtn.textContent = "Copy CSV";
    copyCsvBtn.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const ok = await copyText(tableToCsv(table));
      if (ok) toast.success("Copied table as CSV");
      else toast.error("Could not copy CSV");
    });

    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "cp-chip-btn";
    expandBtn.textContent = "Expand";
    expandBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      tableModal.open(table);
    });

    toolbar.append(copyMdBtn, copyCsvBtn, expandBtn);

    const groupWrapper = table.closest(".group\\/table");
    if (groupWrapper instanceof HTMLElement) {
      toolbar.classList.add("cp-table-toolbar-overlay");
      groupWrapper.appendChild(toolbar);
    } else if (table.parentElement) {
      toolbar.classList.add("cp-table-toolbar-standalone");
      table.parentElement.insertBefore(toolbar, table);
    }

    table.dataset.cpTableReady = "true";
    modifiedTables.push(table);
  }

  let observer: MutationObserver | null = null;

  function scanCompactCommands() {
    const buttons = Array.from(
      document.querySelectorAll<HTMLButtonElement>(COMPACT_TOGGLE_SELECTOR),
    );
    for (const button of buttons) {
      if (button.getAttribute("aria-expanded") !== "true" || !button.isConnected) {
        continue;
      }
      const id = button
        .closest(COMPACT_GROUP_SELECTOR)
        ?.getAttribute("data-timeline-row-id");
      if (!id || compactCommandsHandled.get(button) === id) continue;
      const label = button.querySelector<HTMLSpanElement>("span[title]");
      if (
        !label?.querySelector(".animate-shine") ||
        !RUNNING_COMMANDS_PATTERN.test(label.title)
      ) {
        continue;
      }
      compactCommandsHandled.set(button, id);
      button.click();
    }
  }

  function isInsideProviderUsageSurface(el: Element): boolean {
    if (el.getAttribute("aria-label") === "Cloudroom plan") return true;
    if (
      el.closest(
        '[data-room-plugin="provider-usage"], [role="dialog"], [data-radix-popper-content-wrapper]',
      )
    ) {
      return true;
    }
    if (el.querySelector("[data-provider-usage-header]")) return true;
    if (el.parentElement?.querySelector(":scope > [data-provider-usage-header]")) {
      return true;
    }
    return false;
  }

  function matchesCreditsText(el: Element): boolean {
    const text = (el.textContent ?? "").toLowerCase();
    if (text.length > 180) return false;
    return (
      text.includes("credits left") &&
      (text.includes("buy more") || text.includes("upgrade"))
    );
  }

  function tagSidebarCreditsBar() {
    const sidebars = Array.from(document.querySelectorAll('[data-sidebar="sidebar"]'));
    for (const sidebar of sidebars) {
      const blocks = Array.from(sidebar.querySelectorAll<HTMLElement>("div, section"));
      for (const el of blocks) {
        if (isInsideProviderUsageSurface(el)) {
          if (el.dataset.cpSidebarCredits === "true") {
            delete el.dataset.cpSidebarCredits;
          }
          continue;
        }
        if (el.dataset.cpSidebarCredits === "true") continue;
        if (el.children.length > 4) continue;
        if (!matchesCreditsText(el)) continue;
        const childMatches = Array.from(el.querySelectorAll("div, section")).some(
          (child) => child !== el && matchesCreditsText(child),
        );
        if (childMatches) continue;
        el.dataset.cpSidebarCredits = "true";
      }
    }
  }

  function tagSidebarControls() {
    const footerButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-sidebar="footer"] button'),
    );
    for (const btn of footerButtons) {
      const aria = (btn.getAttribute("aria-label") ?? "").trim().toLowerCase();
      const title = (btn.getAttribute("title") ?? "").trim().toLowerCase();
      const sr = (btn.querySelector(".sr-only")?.textContent ?? "").trim().toLowerCase();
      const text = (btn.textContent ?? "").trim().toLowerCase();
      const isAutosort =
        aria === "project autosort" ||
        title === "project autosort" ||
        sr === "project autosort" ||
        text === "project autosort";
      if (isAutosort) {
        setAttrIfChanged(btn, "data-cp-moved-autosort", "true");
      }
    }
  }

  function runScan() {
    if (disposed || isScanning) return;
    const prefs = getPreferences();
    syncRootAttributes(prefs);

    isScanning = true;
    try {
      tagSidebarControls();
      if (prefs.hideSidebarUsageOutsidePopover) {
        tagSidebarCreditsBar();
      }
      if (prefs.enableCompactCommands) {
        scanCompactCommands();
      }

      if (
        !prefs.enableImagePreview &&
        !prefs.enableVideoPreview &&
        !prefs.enableLocalLinks &&
        !prefs.enableTables
      ) {
        return;
      }

      const roots = Array.from(document.querySelectorAll(SCAN_ROOT_SELECTOR));
      for (const root of roots) {
        if (isInsideIgnoredSurface(root)) continue;
        const threadId = findThreadId(root);

        if (prefs.enableImagePreview) {
          const images = Array.from(root.querySelectorAll<HTMLImageElement>("img"));
          for (const img of images) enhanceExistingImage(img);
        }

        if (prefs.enableImagePreview || prefs.enableVideoPreview || prefs.enableLocalLinks) {
          const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"));
          for (const link of links) {
            if (isInsideIgnoredSurface(link)) continue;
            if (prefs.enableLocalLinks) enhanceLocalLink(link);
            if (prefs.enableImagePreview) enhanceImageLink(link, threadId);
            if (prefs.enableVideoPreview) enhanceVideoLink(link, threadId);
          }
        }

        if (prefs.enableImagePreview && root.hasAttribute("data-markdown-preview")) {
          buildImageGrids(root);
        }

        if (prefs.enableTables) {
          const tables = Array.from(root.querySelectorAll<HTMLTableElement>("table"));
          for (const table of tables) enhanceTable(table);
        }
      }
    } finally {
      observer?.takeRecords();
      isScanning = false;
    }
  }

  function scheduleScan() {
    if (disposed || debounceTimer !== null || rafId !== 0) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (disposed) return;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          runScan();
        });
      } else {
        runScan();
      }
    }, 100);
  }

  const onClick = (event: MouseEvent) => {
    if (disposed) return;
    const prefs = getPreferences();
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (!linkMenu.contains(target)) {
      linkMenu.close();
    }

    // 1. Clicking an enhanced image opens Lightbox.
    if (prefs.enableImagePreview) {
      const img = target.closest<HTMLImageElement>("img[data-cp-image='true']");
      if (img && !isInsideIgnoredSurface(img)) {
        event.preventDefault();
        event.stopPropagation();
        const { items, index } = collectImagesForLightbox(img);
        lightbox.open(items, index);
        return;
      }
    }

    // 2. Clicking a local link opens patch/line preview, reveals, or opens externally.
    if (prefs.enableLocalLinks) {
      const link = target.closest<HTMLAnchorElement>("a[href]");
      if (!link || isInsideIgnoredSurface(link)) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;

      const rawHref = link.getAttribute("href")?.trim() || "";
      const ref = parseLocalReference(rawHref, link.href || rawHref);
      if (!ref) return;

      if (event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        void requestOpenLocal(pluginId, ref.path, true);
        return;
      }

      // Open local image links directly in the in-app Lightbox when Image preview is on.
      if (prefs.enableImagePreview && ref.kind === "image") {
        event.preventDefault();
        event.stopPropagation();
        const nestedImg = link.querySelector<HTMLImageElement>("img[data-cp-image='true']");
        if (nestedImg) {
          const { items, index } = collectImagesForLightbox(nestedImg);
          lightbox.open(items, index);
          return;
        }
        const media = classifyMediaUrl(
          rawHref,
          link.href || rawHref,
          findThreadId(link),
          pluginId,
          window.location.href,
          isCloudRelayPage(),
        );
        const src =
          media && media.kind === "image"
            ? media.src
            : buildPluginMediaUrl(ref.path, pluginId);
        lightbox.open(
          [
            {
              kind: "image",
              src,
              label: extractBasename(ref.path),
              localPath: ref.path,
            },
          ],
          0,
        );
        return;
      }

      if (prefs.enablePatchPreview && ref.kind === "patch") {
        event.preventDefault();
        event.stopPropagation();
        void fileModal.openPreview(ref.path);
        return;
      }

      if (prefs.enablePatchPreview && ref.line !== null) {
        event.preventDefault();
        event.stopPropagation();
        void fileModal.openPreview(ref.path, {
          line: ref.line,
          endLine: ref.endLine,
        });
        return;
      }

      if (shouldInterceptLocalClick(ref, false)) {
        event.preventDefault();
        event.stopPropagation();
        void requestOpenLocal(pluginId, ref.path, false);
      }
    }
  };

  const onContextMenu = (event: MouseEvent) => {
    if (disposed) return;
    const prefs = getPreferences();
    if (!prefs.enableLocalLinks) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (!link || isInsideIgnoredSurface(link)) return;

    const rawHref = link.getAttribute("href")?.trim() || "";
    const ref = parseLocalReference(rawHref, link.href || rawHref);
    if (!ref) return;

    event.preventDefault();
    event.stopPropagation();
    linkMenu.open(ref, link.href || rawHref, event.clientX, event.clientY);
  };

  const onScrollOrResize = () => {
    linkMenu.close();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (disposed) return;
    if (linkMenu.handleKeyDown(event)) return;
    if (fileModal.handleKeyDown(event)) return;
    if (lightbox.handleKeyDown(event)) return;
    if (tableModal.handleKeyDown(event)) return;

    if (event.key === "Enter" || event.key === " ") {
      const target = event.target;
      if (
        target instanceof HTMLImageElement &&
        target.dataset.cpImage === "true" &&
        getPreferences().enableImagePreview
      ) {
        event.preventDefault();
        const { items, index } = collectImagesForLightbox(target);
        lightbox.open(items, index);
      }
    }
  };

  observer = new MutationObserver((records) => {
    if (disposed || isScanning) return;
    let relevant = false;
    for (const record of records) {
      if (record.type !== "childList") continue;
      const changed = [
        ...Array.from(record.addedNodes),
        ...Array.from(record.removedNodes),
      ];
      if (changed.length === 0) continue;
      if (changed.some((node) => !isOwnedMutationNode(node))) {
        relevant = true;
        break;
      }
    }
    if (relevant) {
      scheduleScan();
    }
  });

  document.addEventListener("click", onClick, true);
  document.addEventListener("contextmenu", onContextMenu, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("scroll", onScrollOrResize, true);
  window.addEventListener("resize", onScrollOrResize);

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  runScan();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    observer?.disconnect();
    observer = null;

    document.removeEventListener("click", onClick, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", onScrollOrResize, true);
    window.removeEventListener("resize", onScrollOrResize);

    linkMenu.destroy();
    fileModal.destroy();
    lightbox.destroy();
    tableModal.destroy();

    for (const el of ownedElements) el.remove();
    ownedElements.clear();

    for (const img of modifiedImages) {
      delete img.dataset.cpImage;
      delete img.dataset.cpLocalPath;
    }
    for (const link of modifiedLinks) {
      delete link.dataset.cpLocalLink;
      delete link.dataset.cpLocalKind;
      delete link.dataset.cpLocalPath;
      delete link.dataset.cpImgLink;
      delete link.dataset.cpImgFailed;
      delete link.dataset.cpVideoLink;
      delete link.dataset.cpVideoFailed;
    }
    for (const table of modifiedTables) {
      delete table.dataset.cpTableReady;
    }
    for (const tagged of Array.from(document.querySelectorAll<HTMLElement>('[data-cp-sidebar-credits="true"]'))) {
      delete tagged.dataset.cpSidebarCredits;
    }
    for (const moved of Array.from(document.querySelectorAll<HTMLElement>('[data-cp-moved-autosort="true"]'))) {
      delete moved.dataset.cpMovedAutosort;
    }

    clearRootAttributes();
  };

  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
