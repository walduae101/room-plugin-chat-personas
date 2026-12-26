export const UI_SCALE_STORAGE_KEY = "bb-plugin-ui-scale:percent";
export const UI_SCALE_CHANGE_EVENT = "cp-ui-scale:change";
const LEGACY_CHANGE_EVENT = "bb-plugin-ui-scale:change";

export const UI_SCALE_MIN = 50;
export const UI_SCALE_MAX = 200;
export const UI_SCALE_STEP = 5;
export const UI_SCALE_DEFAULT = 100;
export const UI_SCALE_PRESETS = [75, 90, 100, 110, 125, 150] as const;

export function clampUiScalePercent(percent: number): number {
  if (!Number.isFinite(percent)) return UI_SCALE_DEFAULT;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Math.round(percent)));
}

export function readUiScalePercent(): number {
  try {
    const raw = window.localStorage.getItem(UI_SCALE_STORAGE_KEY);
    const parsed = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(parsed)
      ? clampUiScalePercent(parsed)
      : UI_SCALE_DEFAULT;
  } catch {
    return UI_SCALE_DEFAULT;
  }
}

export function writeUiScalePercent(percent: number): number {
  const next = clampUiScalePercent(percent);
  try {
    if (next === UI_SCALE_DEFAULT) {
      window.localStorage.removeItem(UI_SCALE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(UI_SCALE_STORAGE_KEY, String(next));
    }
  } catch {
    // Storage may be unavailable in restricted/private contexts.
  }
  window.dispatchEvent(new CustomEvent(UI_SCALE_CHANGE_EVENT, { detail: next }));
  return next;
}

export function subscribeUiScale(listener: () => void): () => void {
  window.addEventListener(UI_SCALE_CHANGE_EVENT, listener);
  window.addEventListener(LEGACY_CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(UI_SCALE_CHANGE_EVENT, listener);
    window.removeEventListener(LEGACY_CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

export function isIosDevice(
  nav: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints"> = navigator,
): boolean {
  return (
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (nav.platform === "MacIntel" && nav.maxTouchPoints > 1)
  );
}

/**
 * Prevents automatic Safari focus zoom on iOS when UI scale drops below 100%.
 * Skips non-iOS platforms so pinch-to-zoom remains unaffected everywhere else.
 */
function preventIosFocusZoom(doc: Document = document): () => void {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta === null || !isIosDevice()) return () => {};
  const original = meta.content;
  if (!/maximum-scale/i.test(original)) {
    meta.content = `${original}, maximum-scale=1`;
  }
  return () => {
    if (meta.content !== original) {
      meta.content = original;
    }
  };
}

/**
 * Mounts per-device root rem UI scaling compatible with the legacy
 * `bb-plugin-ui-scale:percent` localStorage key.
 */
export function mountDeviceUiScale(
  signal: AbortSignal,
  root: HTMLElement = document.documentElement,
): () => void {
  const originalFontSize = root.style.fontSize;

  const apply = () => {
    const percent = readUiScalePercent();
    const target = percent === UI_SCALE_DEFAULT ? originalFontSize : `${percent}%`;
    if (root.style.fontSize !== target) {
      root.style.fontSize = target;
    }
  };

  apply();
  window.addEventListener(UI_SCALE_CHANGE_EVENT, apply, { signal });
  window.addEventListener(LEGACY_CHANGE_EVENT, apply, { signal });
  window.addEventListener("storage", apply, { signal });
  const restoreViewport = preventIosFocusZoom(root.ownerDocument ?? document);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener(UI_SCALE_CHANGE_EVENT, apply);
    window.removeEventListener(LEGACY_CHANGE_EVENT, apply);
    window.removeEventListener("storage", apply);
    if (root.style.fontSize !== originalFontSize) {
      root.style.fontSize = originalFontSize;
    }
    restoreViewport();
  };

  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
