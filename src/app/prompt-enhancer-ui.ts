import type {
  ComposerMention,
  ComposerSelection,
  PluginComposerApi,
} from "@cloudroom-dev/plugin-sdk/app";
import type {
  ChatPersonaPreferences,
  PromptEnhancerMode,
  PromptEnhancerStyle,
} from "../shared/preferences";

export type EnhanceCallInput = {
  text: string;
  style?: PromptEnhancerStyle;
  providerId?: string | null;
  model?: string | null;
  reasoningLevel?: string | null;
  threadId?: string | null;
  projectId?: string | null;
  allowFallback?: boolean;
};

export type EnhanceCallOutput = {
  ok: boolean;
  enhanced: string;
  providerId: string;
  model: string;
  modelLabel: string;
  summary: string;
  source: "ai-service" | "hidden-thread" | "fallback" | "error";
  fallbackReason?: string;
};

export type EnhanceReviewState = {
  status: "idle" | "busy" | "review" | "error";
  requestId: number;
  originalText: string;
  originalMentions: PluginComposerApi["draft"]["mentions"];
  bypassedOriginalText: string | null;
  style: PromptEnhancerStyle;
  modelLabel: string;
  providerId: string;
  model: string;
  source: EnhanceCallOutput["source"] | "";
  summary: string;
  errorReason: string;
  compareOpen: boolean;
};

export const ENHANCE_IDLE: EnhanceReviewState = {
  status: "idle",
  requestId: 0,
  originalText: "",
  originalMentions: [],
  bypassedOriginalText: null,
  style: "balanced",
  modelLabel: "",
  providerId: "",
  model: "",
  source: "",
  summary: "",
  errorReason: "",
  compareOpen: false,
};

let monotonicRequestId = 1;
const enhanceStates = new Map<string, EnhanceReviewState>();
const enhanceListeners = new Set<() => void>();
const popoverOpenListeners = new Map<string, () => void>();
let activeEnhanceCaller:
  | ((input: EnhanceCallInput) => Promise<EnhanceCallOutput>)
  | null = null;

function notifyEnhanceListeners() {
  for (const fn of enhanceListeners) fn();
}

export function getEnhanceState(key: string): EnhanceReviewState {
  return enhanceStates.get(key) ?? ENHANCE_IDLE;
}

export function setEnhanceState(key: string, next: EnhanceReviewState) {
  if (
    next.status === "idle" &&
    !next.bypassedOriginalText &&
    !next.compareOpen
  ) {
    enhanceStates.delete(key);
  } else {
    enhanceStates.set(key, next);
  }
  notifyEnhanceListeners();
}

export function subscribeEnhanceState(listener: () => void): () => void {
  enhanceListeners.add(listener);
  return () => {
    enhanceListeners.delete(listener);
  };
}

export function registerEnhancePopoverOpener(
  key: string,
  openFn: () => void,
): () => void {
  popoverOpenListeners.set(key, openFn);
  return () => {
    if (popoverOpenListeners.get(key) === openFn) {
      popoverOpenListeners.delete(key);
    }
  };
}

export function openEnhanceQuickControls(key: string): boolean {
  const fn = popoverOpenListeners.get(key);
  if (!fn) return false;
  fn();
  return true;
}

export function registerEnhanceCaller(
  fn: (input: EnhanceCallInput) => Promise<EnhanceCallOutput>,
): () => void {
  activeEnhanceCaller = fn;
  return () => {
    if (activeEnhanceCaller === fn) activeEnhanceCaller = null;
  };
}

export function getActiveEnhanceCaller() {
  return activeEnhanceCaller;
}

export function countPromptWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Resolves the effective enhancer mode, staying compatible with legacy booleans.
 */
export function resolveEffectiveEnhancerMode(
  prefs: Pick<
    ChatPersonaPreferences,
    "promptEnhancerMode" | "enablePromptEnhancer" | "promptEnhancerAutoReview"
  >,
): PromptEnhancerMode {
  if (
    prefs.promptEnhancerMode === "auto" ||
    prefs.promptEnhancerMode === "manual" ||
    prefs.promptEnhancerMode === "off"
  ) {
    return prefs.promptEnhancerMode;
  }
  if (!prefs.enablePromptEnhancer) return "off";
  return prefs.promptEnhancerAutoReview ? "auto" : "manual";
}

/**
 * Concise display string for the live model currently picked in the chat composer.
 */
export function formatChatModelDisplay(
  selection: ComposerSelection | null | undefined,
): string {
  const provider = selection?.providerId?.trim() ?? "";
  const model = selection?.model?.trim() ?? "";
  if (provider && model) return `${provider} / ${model}`;
  if (model) return model;
  if (provider) return provider;
  return "Active chat model";
}

export function formatShortBadgeLabel(
  providerId: string | null | undefined,
  model: string | null | undefined,
): string {
  const cleanProvider = (providerId ?? "").trim();
  const cleanModel = (model ?? "").trim();
  if (!cleanModel) return cleanProvider || "Chat model";
  const parts = cleanModel.split("/").filter(Boolean);
  const tail = parts[parts.length - 1] ?? cleanModel;
  return tail.length >= 3
    ? tail
    : cleanProvider
      ? `${cleanProvider}/${cleanModel}`
      : cleanModel;
}

/**
 * Re-attaches `@mentions` from the original draft into the rewritten text
 * at non-overlapping UTF-16 ranges so enhancing never drops mention pills.
 */
export function reconcileMentions(
  originalText: string,
  nextText: string,
  originalMentions: readonly ComposerMention[],
): ComposerMention[] {
  if (originalMentions.length === 0 || !nextText) return [];
  const sorted = [...originalMentions].sort((a, b) => a.from - b.from);
  const out: ComposerMention[] = [];
  let cursor = 0;

  for (const mention of sorted) {
    const rawToken = originalText.slice(mention.from, mention.to);
    const candidates = [rawToken, mention.label].filter(
      (s): s is string => Boolean(s && s.length > 0),
    );
    let matchedIdx = -1;
    let matchedLen = 0;

    for (const token of candidates) {
      const idx = nextText.indexOf(token, cursor);
      if (idx !== -1) {
        matchedIdx = idx;
        matchedLen = token.length;
        break;
      }
    }

    if (matchedIdx !== -1 && matchedLen > 0) {
      out.push({
        ...mention,
        from: matchedIdx,
        to: matchedIdx + matchedLen,
      });
      cursor = matchedIdx + matchedLen;
    }
  }

  return out;
}

/**
 * Determines whether a plain Enter keypress should trigger auto-enhancement.
 * Prevents re-enhance loops right after Undo (`bypassedOriginalText`).
 */
export function shouldInterceptEnterForEnhance(args: {
  mode: PromptEnhancerMode;
  text: string;
  state: EnhanceReviewState;
}): boolean {
  if (args.mode !== "auto") return false;
  if (args.state.status !== "idle") return false;
  const trimmed = args.text.trim();
  if (!trimmed || trimmed.startsWith("/")) return false;
  if (countPromptWords(trimmed) < 3) return false;
  if (
    args.state.bypassedOriginalText !== null &&
    trimmed === args.state.bypassedOriginalText
  ) {
    return false;
  }
  return true;
}

export function resolveComposerTarget(composer: PluginComposerApi) {
  const { scope } = composer;
  if (scope.kind === "thread" || scope.kind === "queued-message") {
    return {
      threadId: scope.threadId,
      projectId: composer.selection?.projectId ?? null,
    };
  }
  if (scope.kind === "side-chat") {
    return {
      threadId: scope.childThreadId ?? scope.parentThreadId,
      projectId: scope.projectId ?? null,
    };
  }
  if (scope.kind === "new-thread") {
    return {
      threadId: null,
      projectId: scope.projectId ?? composer.selection?.projectId ?? null,
    };
  }
  return { threadId: null, projectId: null };
}

function clearComposerVisualLocks(composer: PluginComposerApi) {
  try {
    composer.setInputLock(false);
  } catch {
    // Composer may already be detached.
  }
  try {
    composer.setTextEffect(null);
  } catch {
    // Composer may already be detached.
  }
}

export function cancelEnhanceRequest(composer: PluginComposerApi) {
  const current = getEnhanceState(composer.key);
  if (current.status !== "busy") return;
  monotonicRequestId += 1;
  clearComposerVisualLocks(composer);
  setEnhanceState(composer.key, {
    ...ENHANCE_IDLE,
    bypassedOriginalText: current.bypassedOriginalText,
  });
  try {
    composer.focus();
  } catch {
    // Ignore detached focus.
  }
}

export function undoEnhancedDraft(composer: PluginComposerApi) {
  const current = getEnhanceState(composer.key);
  if (current.status !== "review") return;
  const restored = current.originalText;
  try {
    composer.replace({
      text: restored,
      mentions: current.originalMentions,
    });
  } catch {
    // Ignore detached replace.
  }
  setEnhanceState(composer.key, {
    ...ENHANCE_IDLE,
    bypassedOriginalText: restored.trim() || null,
  });
  try {
    composer.focus();
  } catch {
    // Ignore detached focus.
  }
}

export async function runEnhanceDraft(
  composer: PluginComposerApi,
  callEnhance: (input: EnhanceCallInput) => Promise<EnhanceCallOutput>,
  options: {
    style: PromptEnhancerStyle;
    sourceText?: string;
    sourceMentions?: PluginComposerApi["draft"]["mentions"];
    allowFallback?: boolean;
    onToastError?: (message: string) => void;
  },
): Promise<void> {
  const current = getEnhanceState(composer.key);
  const rawSource =
    options.sourceText !== undefined ? options.sourceText : composer.draft.text;
  const rawMentions =
    options.sourceMentions !== undefined
      ? options.sourceMentions
      : composer.draft.mentions;
  const trimmed = rawSource.trim();
  if (!trimmed || current.status === "busy") return;

  const requestId = ++monotonicRequestId;
  const target = resolveComposerTarget(composer);
  const sel = composer.selection;
  const providerId = sel?.providerId ?? null;
  const model = sel?.model ?? null;
  const reasoningLevel = sel?.reasoningLevel ?? null;
  const optimisticLabel = formatShortBadgeLabel(providerId, model);

  setEnhanceState(composer.key, {
    status: "busy",
    requestId,
    originalText: rawSource,
    originalMentions: rawMentions,
    bypassedOriginalText: null,
    style: options.style,
    modelLabel: optimisticLabel,
    providerId: providerId ?? "",
    model: model ?? "",
    source: "",
    summary: "",
    errorReason: "",
    compareOpen: false,
  });

  try {
    composer.setInputLock(true);
    composer.setTextEffect({ className: "cp-enhance-shimmer" });
  } catch {
    // Non-fatal if composer surface is transient.
  }

  try {
    const res = await callEnhance({
      text: trimmed,
      style: options.style,
      providerId,
      model,
      reasoningLevel,
      ...target,
      allowFallback: options.allowFallback === true,
    });

    if (getEnhanceState(composer.key).requestId !== requestId) return;

    if (!res.ok) {
      setEnhanceState(composer.key, {
        status: "error",
        requestId,
        originalText: rawSource,
        originalMentions: rawMentions,
        bypassedOriginalText: trimmed,
        style: options.style,
        modelLabel: res.modelLabel || optimisticLabel,
        providerId: res.providerId || providerId || "",
        model: res.model || model || "",
        source: "error",
        summary: "",
        errorReason:
          res.fallbackReason || "Selected chat model did not respond.",
        compareOpen: false,
      });
      return;
    }

    const reconciled = reconcileMentions(rawSource, res.enhanced, rawMentions);
    composer.replace({
      text: res.enhanced,
      mentions: reconciled,
    });
    setEnhanceState(composer.key, {
      status: "review",
      requestId,
      originalText: rawSource,
      originalMentions: rawMentions,
      bypassedOriginalText: null,
      style: options.style,
      modelLabel: res.modelLabel || optimisticLabel,
      providerId: res.providerId || providerId || "",
      model: res.model || model || "",
      source: res.source,
      summary: res.summary,
      errorReason: "",
      compareOpen: false,
    });
  } catch (err) {
    if (getEnhanceState(composer.key).requestId !== requestId) return;
    const reason =
      err instanceof Error ? err.message : "Could not enhance draft.";
    setEnhanceState(composer.key, {
      status: "error",
      requestId,
      originalText: rawSource,
      originalMentions: rawMentions,
      bypassedOriginalText: trimmed,
      style: options.style,
      modelLabel: optimisticLabel,
      providerId: providerId ?? "",
      model: model ?? "",
      source: "error",
      summary: "",
      errorReason: reason.slice(0, 140),
      compareOpen: false,
    });
    options.onToastError?.(reason.slice(0, 120));
  } finally {
    if (getEnhanceState(composer.key).requestId === requestId) {
      clearComposerVisualLocks(composer);
      try {
        composer.focus();
      } catch {
        // Ignore detached focus.
      }
    }
  }
}

export function resetEnhanceStateForTests() {
  enhanceStates.clear();
  popoverOpenListeners.clear();
  activeEnhanceCaller = null;
}
