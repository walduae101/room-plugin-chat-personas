import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  useComposer,
  useRealtime,
  useRpc,
  type PluginComposerApi,
} from "@cloudroom-dev/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "../../server";
import {
  FOLLOWUPS_MODES,
  FOLLOWUPS_MODE_LABELS,
  FOLLOWUPS_SEND_MODES,
  FOLLOWUPS_SEND_MODE_LABELS,
  type ChatPersonaPreferences,
  type FollowupsSendMode,
  type PartialChatPersonaPreferences,
} from "../shared/preferences";
import { formatShortBadgeLabel } from "./prompt-enhancer-ui";

type FollowupOption = {
  id: string;
  title: string;
  why: string;
  prompt: string;
};

type ThreadFollowupsState = {
  threadId: string;
  status: "empty" | "generating" | "ready" | "error";
  options: FollowupOption[];
  providerId: string;
  model: string;
  modelLabel: string;
  source: "ai-service" | "hidden-thread" | "fallback" | "error" | "";
  errorReason?: string;
  updatedAt: number;
  threadEnabled: boolean;
  effectiveEnabled: boolean;
};

type SendErrorState = {
  optionId: string;
  modelLabel: string;
  reason: string;
};

const activeGenerators = new Map<string, () => void>();

export function triggerGenerateFollowupsForComposer(
  composer: PluginComposerApi,
): boolean {
  const fn = activeGenerators.get(composer.key);
  if (!fn) return false;
  fn();
  return true;
}

const COUNT_CHOICES = [2, 3, 4, 5] as const;

type FollowupsBannerProps = {
  prefs: ChatPersonaPreferences;
  onPersist: (patch: PartialChatPersonaPreferences) => Promise<void>;
};

/**
 * Native Follow-ups v2 banner:
 * - Always expanded by default, zero stats/Details noise.
 * - Uses whatever model is currently selected in the chat (`composer.selection`).
 * - Clicking an option (or pressing 1-5) enhances (default) and sends DIRECTLY to
 *   the thread via `room.sdk.threads.send` without writing into the composer box.
 * - Shift+Click optionally loads the option into the composer box for manual editing.
 */
export function FollowupsBanner({ prefs, onPersist }: FollowupsBannerProps) {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const [state, setState] = useState<ThreadFollowupsState | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sendingOptionId, setSendingOptionId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<SendErrorState | null>(null);
  const sendTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = async (tid: string) => {
    try {
      const next = await rpcRef.current.call("getThreadFollowups", { threadId: tid });
      if (mountedRef.current) {
        setState(next);
      }
    } catch {
      // Ignore transient fetch errors.
    }
  };

  useEffect(() => {
    setSendError(null);
    setSendingOptionId(null);
    if (!threadId) {
      setState(null);
      return;
    }
    void refresh(threadId);
  }, [threadId]);

  useRealtime("followups-changed", (payload) => {
    if (!threadId) return;
    if (
      payload &&
      typeof payload === "object" &&
      "threadId" in payload &&
      (payload as { threadId?: unknown }).threadId === threadId
    ) {
      void refresh(threadId);
    }
  });

  const handleGenerate = (allowFallback = false) => {
    if (!threadId) return;
    setSendError(null);
    const sel = composer.selection;
    const optimisticLabel = formatShortBadgeLabel(sel?.providerId, sel?.model);
    setState((prev) => ({
      threadId,
      status: "generating",
      options: prev?.options ?? [],
      providerId: sel?.providerId ?? "",
      model: sel?.model ?? "",
      modelLabel: optimisticLabel,
      source: "",
      updatedAt: Date.now(),
      threadEnabled: prev?.threadEnabled ?? true,
      effectiveEnabled: prev?.effectiveEnabled ?? true,
    }));
    void rpcRef.current
      .call("generateThreadFollowups", {
        threadId,
        providerId: sel?.providerId ?? null,
        model: sel?.model ?? null,
        reasoningLevel: sel?.reasoningLevel ?? null,
        count: prefs.followupsCount,
        allowFallback,
      })
      .then((next) => {
        if (mountedRef.current) setState(next);
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        setState((prev) =>
          prev
            ? {
                ...prev,
                status: "error",
                errorReason:
                  err instanceof Error ? err.message.slice(0, 140) : "Generation failed.",
              }
            : null,
        );
      });
  };

  useEffect(() => {
    if (!threadId) return;
    activeGenerators.set(composer.key, () => handleGenerate(false));
    return () => {
      activeGenerators.delete(composer.key);
    };
  });

  const cancelSending = () => {
    sendTokenRef.current += 1;
    setSendingOptionId(null);
    setSendError(null);
  };

  const handleSelectOption = async (
    option: FollowupOption,
    opts?: {
      sendMode?: FollowupsSendMode;
      allowFallback?: boolean;
      editInBox?: boolean;
    },
  ) => {
    if (!threadId || sendingOptionId !== null) return;
    const token = ++sendTokenRef.current;
    const sel = composer.selection;
    const sendMode = opts?.sendMode ?? prefs.followupsSendMode;
    setSendError(null);
    setSendingOptionId(option.id);

    try {
      const res = await rpcRef.current.call("sendFollowupOption", {
        threadId,
        optionId: option.id,
        sendMode,
        providerId: sel?.providerId ?? null,
        model: sel?.model ?? null,
        reasoningLevel: sel?.reasoningLevel ?? null,
        permissionMode: sel?.permissionMode ?? null,
        serviceTier: sel?.serviceTier ?? null,
        allowFallback: opts?.allowFallback === true,
        dryRunDraftOnly: opts?.editInBox === true,
      });

      if (!mountedRef.current || sendTokenRef.current !== token) return;

      if (!res.ok) {
        setSendingOptionId(null);
        setSendError({
          optionId: option.id,
          modelLabel: res.modelLabel || formatShortBadgeLabel(sel?.providerId, sel?.model),
          reason: res.fallbackReason || "Selected chat model did not respond.",
        });
        return;
      }

      if (opts?.editInBox && !res.dispatched) {
        composer.replace({ text: res.sentText, mentions: [] });
        composer.focus();
        setSendingOptionId(null);
        return;
      }

      setSendingOptionId(null);
      setSendError(null);
      setState((prev) =>
        prev ? { ...prev, status: "empty", options: [], errorReason: undefined } : null,
      );
    } catch (err) {
      if (!mountedRef.current || sendTokenRef.current !== token) return;
      setSendingOptionId(null);
      const reason =
        err instanceof Error ? err.message.slice(0, 140) : "Could not send follow-up.";
      setSendError({
        optionId: option.id,
        modelLabel: formatShortBadgeLabel(sel?.providerId, sel?.model),
        reason,
      });
      toast.error(reason);
    }
  };

  // Keyboard ergonomics: Esc cancels send/error; 1-5 directly triggers options when focus is not in editor.
  useEffect(() => {
    if (!threadId || !state || state.status === "empty") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (sendingOptionId) {
          event.preventDefault();
          cancelSending();
        } else if (sendError) {
          event.preventDefault();
          setSendError(null);
        }
        return;
      }
      if (
        state.status !== "ready" ||
        sendingOptionId !== null ||
        !/^[1-5]$/.test(event.key) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      const active = document.activeElement;
      const inBanner = Boolean(active && rootRef.current?.contains(active));
      const inEditable = Boolean(
        active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.getAttribute("contenteditable") === "true"),
      );
      if (!inBanner && inEditable) return;
      if (!inBanner) return;
      const option = state.options[Number(event.key) - 1];
      if (!option) return;
      event.preventDefault();
      void handleSelectOption(option);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [threadId, state, sendingOptionId, sendError]);

  if (!threadId || !state || state.status === "empty") return null;

  const liveModelLabel =
    composer.selection?.model
      ? formatShortBadgeLabel(composer.selection.providerId, composer.selection.model)
      : state.modelLabel || "Chat model";

  const handleDismiss = () => {
    cancelSending();
    setState((prev) => (prev ? { ...prev, status: "empty", options: [] } : null));
    void rpcRef.current.call("dismissThreadFollowups", { threadId }).catch(() => undefined);
  };

  const quickControlsPopover = (
    <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="cp-fu-icon-btn"
          aria-label="Follow-ups quick settings"
          title="Follow-ups settings"
          aria-expanded={menuOpen}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12" />
          </svg>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="cp-popover cp-fu-popover"
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          data-cp-owned="true"
        >
          <div className="cp-popover-section">
            <div className="cp-enhance-model-row">
              <span className="cp-popover-label">Chat model</span>
              <span className="cp-enhance-model-pill" dir="ltr">
                {liveModelLabel}
              </span>
            </div>
          </div>

          <div className="cp-popover-section">
            <span className="cp-popover-label">Mode</span>
            <div className="cp-enhancer-mode-grid" role="group" aria-label="Follow-ups mode">
              {FOLLOWUPS_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.followupsMode === m}
                  onClick={() => void onPersist({ followupsMode: m })}
                >
                  {FOLLOWUPS_MODE_LABELS[m]}
                </button>
              ))}
            </div>
          </div>

          <div className="cp-popover-section">
            <span className="cp-popover-label">On click</span>
            <div className="cp-fu-sendmode-grid" role="group" aria-label="Follow-ups click behavior">
              {FOLLOWUPS_SEND_MODES.map((sm) => (
                <button
                  key={sm}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.followupsSendMode === sm}
                  onClick={() => void onPersist({ followupsSendMode: sm })}
                >
                  {FOLLOWUPS_SEND_MODE_LABELS[sm]}
                </button>
              ))}
            </div>
          </div>

          <div className="cp-popover-section">
            <span className="cp-popover-label">Count</span>
            <div className="cp-fu-count-grid" role="group" aria-label="Follow-ups count">
              {COUNT_CHOICES.map((n) => (
                <button
                  key={n}
                  type="button"
                  className="cp-seg-btn"
                  aria-pressed={prefs.followupsCount === n}
                  onClick={() => void onPersist({ followupsCount: n })}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div className="cp-popover-row">
            <span className="cp-popover-label">This thread</span>
            <button
              type="button"
              role="switch"
              className="cp-switch"
              aria-checked={state.threadEnabled}
              aria-label="Follow-ups for this thread"
              onClick={() =>
                void rpcRef.current
                  .call("setThreadFollowupsEnabled", {
                    threadId,
                    enabled: !state.threadEnabled,
                  })
                  .then((next) => {
                    if (mountedRef.current) setState(next);
                  })
              }
            >
              {state.threadEnabled ? "On" : "Off"}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );

  const errorOption = sendError
    ? state.options.find((o) => o.id === sendError.optionId) ?? null
    : null;

  return (
    <div
      ref={rootRef}
      className="cp-fu-banner"
      role="group"
      aria-label="Suggested follow-ups"
      data-cp-owned="true"
    >
      <div className="cp-fu-header">
        <div className="cp-fu-title-row">
          <span className="cp-fu-title">Follow-ups</span>
          {state.options.length > 0 ? (
            <span className="cp-fu-count" dir="ltr">
              {state.options.length}
            </span>
          ) : null}
          <span className="cp-enhance-model-pill" dir="ltr">
            {liveModelLabel}
          </span>
        </div>

        <div className="cp-fu-header-actions">
          {sendingOptionId ? (
            <button
              type="button"
              className="cp-chip-btn"
              onClick={cancelSending}
            >
              Cancel (Esc)
            </button>
          ) : (
            <button
              type="button"
              className="cp-fu-icon-btn"
              aria-label="Regenerate follow-ups"
              title="Regenerate with active chat model (Alt+F)"
              disabled={state.status === "generating"}
              onClick={() => handleGenerate(false)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
          )}
          {quickControlsPopover}
          <button
            type="button"
            className="cp-fu-icon-btn"
            aria-label="Dismiss follow-ups"
            title="Dismiss"
            onClick={handleDismiss}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {state.status === "generating" ? (
        <div className="cp-fu-loading" role="status">
          <span className="cp-enhance-pulse" aria-hidden="true" />
          <span>Drafting follow-ups with {liveModelLabel}...</span>
        </div>
      ) : null}

      {state.status === "error" ? (
        <div className="cp-fu-error-row" role="status">
          <span className="cp-enhance-note" dir="auto">
            {state.errorReason || "Selected chat model did not respond."}
          </span>
          <div className="cp-enhance-actions">
            <button
              type="button"
              className="cp-chip-btn"
              onClick={() => handleGenerate(false)}
            >
              Retry
            </button>
            <button
              type="button"
              className="cp-chip-btn cp-enhance-btn-primary"
              onClick={() => handleGenerate(true)}
            >
              Try fallback
            </button>
          </div>
        </div>
      ) : null}

      {sendError && errorOption ? (
        <div className="cp-fu-error-row" role="status">
          <span className="cp-enhance-note" dir="auto">
            Could not enhance via {sendError.modelLabel}: {sendError.reason}
          </span>
          <div className="cp-enhance-actions">
            <button
              type="button"
              className="cp-chip-btn"
              onClick={() => void handleSelectOption(errorOption, { allowFallback: false })}
            >
              Retry
            </button>
            <button
              type="button"
              className="cp-chip-btn cp-enhance-btn-primary"
              onClick={() => void handleSelectOption(errorOption, { allowFallback: true })}
            >
              Try fallback
            </button>
            <button
              type="button"
              className="cp-chip-btn"
              onClick={() => void handleSelectOption(errorOption, { sendMode: "instant-send" })}
            >
              Send short
            </button>
          </div>
        </div>
      ) : null}

      {state.status === "ready" && state.options.length > 0 ? (
        <ul className="cp-fu-list">
          {state.options.map((opt, idx) => {
            const busy = sendingOptionId === opt.id;
            return (
              <li key={opt.id}>
                <button
                  type="button"
                  className="cp-fu-option"
                  aria-busy={busy || undefined}
                  disabled={sendingOptionId !== null && !busy}
                  title="Click to send directly (Shift+Click to edit in composer)"
                  onClick={(e) => {
                    void handleSelectOption(opt, { editInBox: e.shiftKey });
                  }}
                >
                  <span className="cp-fu-num" dir="ltr">
                    {idx + 1}
                  </span>
                  <span className="cp-fu-opt-copy">
                    <span className="cp-fu-opt-title" dir="auto">
                      {opt.title}
                    </span>
                    {opt.why ? (
                      <span className="cp-fu-opt-why" dir="auto">
                        {opt.why}
                      </span>
                    ) : null}
                  </span>
                  <span className="cp-fu-opt-cta" dir="ltr">
                    {busy
                      ? prefs.followupsSendMode === "enhance-and-send"
                        ? "Enhancing..."
                        : "Sending..."
                      : "Send ↵"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
