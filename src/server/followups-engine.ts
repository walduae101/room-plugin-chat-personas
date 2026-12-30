import type { RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  FOLLOWUPS_COUNT_DEFAULT,
  FOLLOWUPS_COUNT_MAX,
  FOLLOWUPS_COUNT_MIN,
  FOLLOWUPS_SEND_MODES,
  type ChatPersonaPreferences,
  type FollowupsSendMode,
} from "../shared/preferences";
import {
  extractJsonObject,
  formatShortModelLabel,
  resolveChatModelTarget,
  runStructuredChatModel,
  type ChatModelRunSource,
} from "./chat-model-runner";

const KV_INDEX_KEY = "followups:v2:index";
const KV_THREAD_PREFIX = "followups:v2:thread:";
const KV_OVERRIDE_PREFIX = "followups:v2:override:";
const MAX_CACHED_THREADS = 80;

export const followupOptionSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    why: z.string(),
    prompt: z.string().min(1),
  })
  .strict();

export type FollowupOption = z.infer<typeof followupOptionSchema>;

export const threadFollowupsStateSchema = z
  .object({
    threadId: z.string(),
    status: z.enum(["empty", "generating", "ready", "error"]),
    options: z.array(followupOptionSchema),
    providerId: z.string(),
    model: z.string(),
    modelLabel: z.string(),
    source: z.enum(["ai-service", "hidden-thread", "fallback", "error", ""]),
    errorReason: z.string().optional(),
    updatedAt: z.number(),
    threadEnabled: z.boolean(),
    effectiveEnabled: z.boolean(),
  })
  .strict();

export type ThreadFollowupsState = z.infer<typeof threadFollowupsStateSchema>;

export const sendFollowupOptionOutputSchema = z
  .object({
    ok: z.boolean(),
    dispatched: z.boolean(),
    sentText: z.string(),
    providerId: z.string(),
    model: z.string(),
    modelLabel: z.string(),
    source: z.enum(["ai-service", "hidden-thread", "fallback", "error", ""]),
    fallbackReason: z.string().optional(),
  })
  .strict();

export type SendFollowupOptionOutput = z.infer<
  typeof sendFollowupOptionOutputSchema
>;

type StoredThreadFollowups = {
  threadId: string;
  status: "empty" | "generating" | "ready" | "error";
  options: FollowupOption[];
  providerId: string;
  model: string;
  modelLabel: string;
  source: ChatModelRunSource | "";
  errorReason?: string;
  updatedAt: number;
};

const SUGGESTIONS_SCHEMA = {
  type: "object",
  properties: {
    options: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          why: { type: "string" },
          prompt: { type: "string" },
        },
        required: ["title", "why", "prompt"],
        additionalProperties: false,
      },
    },
  },
  required: ["options"],
  additionalProperties: false,
};

const EXPAND_SCHEMA = {
  type: "object",
  properties: {
    prompt: { type: "string" },
  },
  required: ["prompt"],
  additionalProperties: false,
};

const VALID_REASONING_LEVELS = new Set([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "ultracode",
  "persistent",
]);

const VALID_PERMISSION_MODES = new Set([
  "accept-edits",
  "auto",
  "full",
]);

const VALID_SERVICE_TIERS = new Set(["default", "fast", "ultrafast"]);

type ConversationSnippet = {
  role: string;
  text: string;
};

function readRecentConversation(
  timeline: unknown,
  limit = 4,
  perMsgMax = 1200,
): { snippets: ConversationSnippet[]; hasAssistant: boolean } {
  const rows =
    timeline && typeof timeline === "object" && Array.isArray((timeline as { rows?: unknown }).rows)
      ? ((timeline as { rows: unknown[] }).rows)
      : [];
  const conv: ConversationSnippet[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as { kind?: unknown; role?: unknown; text?: unknown };
    if (rec.kind !== "conversation") continue;
    const txt = String(rec.text ?? "").replace(/\r\n/g, "\n").trim();
    if (!txt) continue;
    const role = typeof rec.role === "string" && rec.role ? rec.role : "assistant";
    conv.push({ role, text: txt.slice(-perMsgMax) });
  }
  const sliced = conv.slice(-limit);
  return {
    snippets: sliced,
    hasAssistant: sliced.some((s) => s.role === "assistant"),
  };
}

function clampCount(count: number | undefined, fallback: number): number {
  const raw = typeof count === "number" && Number.isFinite(count) ? Math.round(count) : fallback;
  return Math.max(FOLLOWUPS_COUNT_MIN, Math.min(FOLLOWUPS_COUNT_MAX, raw));
}

function parseOptionsFromObject(
  rec: Record<string, unknown>,
  maxCount: number,
): FollowupOption[] | null {
  const rawArr = Array.isArray(rec.options) ? rec.options : null;
  if (!rawArr || rawArr.length === 0) return null;
  const out: FollowupOption[] = [];
  const seen = new Set<string>();
  for (const item of rawArr) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    const prompt = typeof obj.prompt === "string" ? obj.prompt.trim().slice(0, 1200) : "";
    const why = typeof obj.why === "string" ? obj.why.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (!title && !prompt) continue;
    const safeTitle = title || prompt.slice(0, 72);
    const dedupeKey = safeTitle.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id: `fu_${out.length + 1}`,
      title: safeTitle,
      why,
      prompt: prompt || safeTitle,
    });
    if (out.length >= maxCount) break;
  }
  return out.length > 0 ? out : null;
}

function parseOptionsRawText(
  rawText: string,
  maxCount: number,
): FollowupOption[] | null {
  const obj = extractJsonObject(rawText);
  if (obj) {
    const parsed = parseOptionsFromObject(obj, maxCount);
    if (parsed) return parsed;
  }
  return null;
}

function parseExpandedPromptObject(rec: Record<string, unknown>): string | null {
  const text =
    typeof rec.prompt === "string"
      ? rec.prompt.trim()
      : typeof rec.enhanced_prompt === "string"
        ? rec.enhanced_prompt.trim()
        : "";
  return text || null;
}

function parseExpandedPromptRawText(rawText: string): string | null {
  const obj = extractJsonObject(rawText);
  if (obj) {
    const parsed = parseExpandedPromptObject(obj);
    if (parsed) return parsed;
  }
  const stripped = rawText
    .trim()
    .replace(/^```(?:\w+)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  return stripped || null;
}

function buildSuggestionsPrompt(args: {
  count: number;
  threadTitle: string;
  snippets: ConversationSnippet[];
}): string {
  const transcript = args.snippets
    .map((s) => `${s.role.toUpperCase()}:\n${s.text}`)
    .join("\n\n");

  return [
    `Suggest EXACTLY ${args.count} crisp, genuinely useful, non-overlapping follow-up prompts the user could send next based on the last assistant reply.`,
    "Rules:",
    "- Match the exact language of the conversation (Arabic stays Arabic, English stays English).",
    "- Use Western digits 0-9 only.",
    "- Keep each `title` concise and actionable (<= 72 characters).",
    "- Keep each `why` short and concrete (<= 100 characters, explaining why this step matters right now).",
    "- Write each `prompt` as a clear, direct first-person message ready to send immediately to the agent.",
    "- Do NOT suggest generic fluff like 'Summarize' or 'Continue' unless genuinely needed.",
    '- Return JSON ONLY matching {"options":[{"title":"...","why":"...","prompt":"..."}]}.',
    args.threadTitle ? `\nThread title: ${args.threadTitle}` : "",
    `\nRecent conversation:\n${transcript}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function buildEnhanceFollowupPrompt(args: {
  option: FollowupOption;
  threadTitle: string;
  snippets: ConversationSnippet[];
}): string {
  const transcript = args.snippets
    .map((s) => `${s.role.toUpperCase()}:\n${s.text}`)
    .join("\n\n");

  return [
    "Expand and sharpen the user's chosen follow-up option into one clear, actionable first-person message to send directly to the coding/product AI agent in this thread.",
    "Rules:",
    "- Match the exact language of the option/conversation (Arabic stays Arabic, English stays English).",
    "- Use Western digits 0-9 only.",
    "- Preserve every file path, identifier, command, constraint, and specific detail from the conversation.",
    "- Stay focused on the chosen option; do NOT invent unrelated tasks.",
    '- Return JSON ONLY matching {"prompt":"..."}.',
    args.threadTitle ? `\nThread title: ${args.threadTitle}` : "",
    transcript ? `\nRecent conversation:\n${transcript}` : "",
    `\nChosen follow-up:\n- Title: ${args.option.title}\n- Reason: ${args.option.why}\n- Seed prompt: ${args.option.prompt}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export type FollowupsEngine = {
  getThreadFollowups(threadId: string): Promise<ThreadFollowupsState>;
  generateThreadFollowups(input: {
    threadId: string;
    providerId?: string | null;
    model?: string | null;
    reasoningLevel?: string | null;
    count?: number;
    allowFallback?: boolean;
    manual?: boolean;
    lastAssistantText?: string | null;
  }): Promise<ThreadFollowupsState>;
  sendFollowupOption(input: {
    threadId: string;
    optionId: string;
    sendMode?: FollowupsSendMode;
    providerId?: string | null;
    model?: string | null;
    reasoningLevel?: string | null;
    permissionMode?: string | null;
    serviceTier?: string | null;
    allowFallback?: boolean;
    dryRunDraftOnly?: boolean;
  }): Promise<SendFollowupOptionOutput>;
  dismissThreadFollowups(threadId: string): Promise<ThreadFollowupsState>;
  setThreadFollowupsEnabled(
    threadId: string,
    enabled: boolean,
  ): Promise<ThreadFollowupsState>;
  handleThreadIdle(
    thread: Record<string, unknown> & { id: string; parentThreadId?: string | null },
    lastAssistantText?: string | null,
  ): Promise<void>;
  handleThreadCleared(threadId: string): Promise<void>;
  handleChildSettled(
    thread: Record<string, unknown> & { id: string; parentThreadId?: string | null },
  ): Promise<void>;
  dispose(): void;
};

/**
 * Native Follow-ups v2 engine:
 * - Always uses whatever model is selected in the chat (via shared chat-model-runner).
 * - Persists per-thread suggestions & overrides in `room.storage.kv` (LRU capped at 80).
 * - Sends clicked options directly via `room.sdk.threads.send` without touching the composer box.
 */
export function createFollowupsEngine(
  room: RoomPluginApi,
  getPrefs: () => ChatPersonaPreferences,
): FollowupsEngine {
  const generationTokens = new Map<string, number>();
  const activeSendTokens = new Map<string, number>();
  const waitingOnChildren = new Set<string>();
  const memoryFallback = new Map<string, unknown>();

  async function kvGet<T>(key: string): Promise<T | undefined> {
    try {
      return await room.storage.kv.get<T>(key);
    } catch {
      return memoryFallback.get(key) as T | undefined;
    }
  }

  async function kvSet(key: string, value: unknown): Promise<void> {
    memoryFallback.set(key, value);
    try {
      await room.storage.kv.set(key, value);
    } catch {
      // Best-effort in minimal test hosts.
    }
  }

  async function kvDelete(key: string): Promise<void> {
    memoryFallback.delete(key);
    try {
      await room.storage.kv.delete(key);
    } catch {
      // Best-effort.
    }
  }

  function bumpToken(threadId: string): number {
    const next = (generationTokens.get(threadId) ?? 0) + 1;
    generationTokens.set(threadId, next);
    return next;
  }

  function publishChanged(threadId: string, updatedAt = Date.now()) {
    try {
      room.realtime.publish("followups-changed", { threadId, updatedAt });
    } catch {
      // Host may be disposing.
    }
  }

  async function touchIndex(threadId: string) {
    const current = (await kvGet<string[]>(KV_INDEX_KEY)) ?? [];
    const next = [threadId, ...current.filter((id) => id !== threadId)];
    const evicted = next.slice(MAX_CACHED_THREADS);
    await kvSet(KV_INDEX_KEY, next.slice(0, MAX_CACHED_THREADS));
    for (const oldId of evicted) {
      await kvDelete(`${KV_THREAD_PREFIX}${oldId}`);
    }
  }

  async function readOverride(threadId: string): Promise<boolean | null> {
    const val = await kvGet<boolean | null>(`${KV_OVERRIDE_PREFIX}${threadId}`);
    return typeof val === "boolean" ? val : null;
  }

  async function computeEnabledFlags(threadId: string): Promise<{
    threadEnabled: boolean;
    effectiveEnabled: boolean;
  }> {
    const prefs = getPrefs();
    const override = await readOverride(threadId);
    const threadEnabled = override ?? true;
    if (override === false) {
      return { threadEnabled: false, effectiveEnabled: false };
    }
    if (override === true) {
      return { threadEnabled: true, effectiveEnabled: prefs.followupsMode !== "off" };
    }
    return {
      threadEnabled: prefs.followupsMode === "auto",
      effectiveEnabled: prefs.followupsMode === "auto",
    };
  }

  async function readStored(threadId: string): Promise<StoredThreadFollowups | null> {
    return (await kvGet<StoredThreadFollowups>(`${KV_THREAD_PREFIX}${threadId}`)) ?? null;
  }

  async function saveStored(entry: StoredThreadFollowups): Promise<void> {
    await kvSet(`${KV_THREAD_PREFIX}${entry.threadId}`, entry);
    await touchIndex(entry.threadId);
    publishChanged(entry.threadId, entry.updatedAt);
  }

  async function toPublicState(
    threadId: string,
    stored: StoredThreadFollowups | null,
  ): Promise<ThreadFollowupsState> {
    const flags = await computeEnabledFlags(threadId);
    if (!stored) {
      return {
        threadId,
        status: "empty",
        options: [],
        providerId: "",
        model: "",
        modelLabel: "",
        source: "",
        updatedAt: 0,
        ...flags,
      };
    }
    return {
      threadId,
      status: stored.status,
      options: stored.options,
      providerId: stored.providerId,
      model: stored.model,
      modelLabel: stored.modelLabel,
      source: stored.source,
      ...(stored.errorReason ? { errorReason: stored.errorReason } : {}),
      updatedAt: stored.updatedAt,
      ...flags,
    };
  }

  async function getThreadFollowups(threadId: string): Promise<ThreadFollowupsState> {
    const stored = await readStored(threadId);
    return toPublicState(threadId, stored);
  }

  async function clearThreadFollowups(threadId: string): Promise<ThreadFollowupsState> {
    bumpToken(threadId);
    activeSendTokens.delete(threadId);
    waitingOnChildren.delete(threadId);
    await kvDelete(`${KV_THREAD_PREFIX}${threadId}`);
    const now = Date.now();
    publishChanged(threadId, now);
    return toPublicState(threadId, null);
  }

  async function setThreadFollowupsEnabled(
    threadId: string,
    enabled: boolean,
  ): Promise<ThreadFollowupsState> {
    await kvSet(`${KV_OVERRIDE_PREFIX}${threadId}`, enabled);
    if (!enabled) {
      await clearThreadFollowups(threadId);
    } else {
      publishChanged(threadId);
    }
    return getThreadFollowups(threadId);
  }

  async function generateThreadFollowups(input: {
    threadId: string;
    providerId?: string | null;
    model?: string | null;
    reasoningLevel?: string | null;
    count?: number;
    allowFallback?: boolean;
    manual?: boolean;
    lastAssistantText?: string | null;
  }): Promise<ThreadFollowupsState> {
    const prefs = getPrefs();
    const count = clampCount(input.count, prefs.followupsCount ?? FOLLOWUPS_COUNT_DEFAULT);
    const token = bumpToken(input.threadId);

    const [thread, timeline] = await Promise.all([
      room.sdk.threads.get({ threadId: input.threadId }).catch(() => null),
      room.sdk.threads
        .timeline({ threadId: input.threadId, segmentLimit: "6" })
        .catch(() => null),
    ]);

    if (generationTokens.get(input.threadId) !== token) {
      return getThreadFollowups(input.threadId);
    }

    const { snippets, hasAssistant } = readRecentConversation(timeline);
    const effectiveSnippets =
      snippets.length > 0
        ? snippets
        : input.lastAssistantText?.trim()
          ? [{ role: "assistant", text: input.lastAssistantText.trim().slice(-1200) }]
          : [];

    if (!hasAssistant && effectiveSnippets.length === 0) {
      await clearThreadFollowups(input.threadId);
      return getThreadFollowups(input.threadId);
    }

    const target = await resolveChatModelTarget(room, {
      providerId: input.providerId,
      model: input.model,
      reasoningLevel: input.reasoningLevel,
      threadId: input.threadId,
    });
    if (generationTokens.get(input.threadId) !== token) {
      return getThreadFollowups(input.threadId);
    }

    if (!target) {
      const errEntry: StoredThreadFollowups = {
        threadId: input.threadId,
        status: "error",
        options: [],
        providerId: "",
        model: "",
        modelLabel: "Chat model",
        source: "error",
        errorReason: "No active chat model is available.",
        updatedAt: Date.now(),
      };
      await saveStored(errEntry);
      return toPublicState(input.threadId, errEntry);
    }

    const modelLabel = formatShortModelLabel(target.providerId, target.model);
    if (input.manual) {
      await saveStored({
        threadId: input.threadId,
        status: "generating",
        options: [],
        providerId: target.providerId,
        model: target.model,
        modelLabel,
        source: "",
        updatedAt: Date.now(),
      });
    }

    const prompt = buildSuggestionsPrompt({
      count,
      threadTitle: thread?.title?.trim() ?? "",
      snippets: effectiveSnippets,
    });

    const result = await runStructuredChatModel(room, {
      target,
      prompt,
      outputSchema: SUGGESTIONS_SCHEMA,
      parseValue: (raw) => parseOptionsFromObject(raw, count),
      parseRawText: (raw) => parseOptionsRawText(raw, count),
      allowFallback: input.allowFallback,
      timeoutMs: 25_000,
      logTag: "followupsGenerate",
      helperTitle: "Follow-ups Helper",
    });

    if (generationTokens.get(input.threadId) !== token) {
      return getThreadFollowups(input.threadId);
    }

    if (!result.ok) {
      const errEntry: StoredThreadFollowups = {
        threadId: input.threadId,
        status: "error",
        options: [],
        providerId: result.providerId,
        model: result.model,
        modelLabel: result.modelLabel,
        source: "error",
        errorReason: result.fallbackReason,
        updatedAt: Date.now(),
      };
      await saveStored(errEntry);
      return toPublicState(input.threadId, errEntry);
    }

    const readyEntry: StoredThreadFollowups = {
      threadId: input.threadId,
      status: "ready",
      options: result.value,
      providerId: result.providerId,
      model: result.model,
      modelLabel: result.modelLabel,
      source: result.source,
      updatedAt: Date.now(),
    };
    await saveStored(readyEntry);
    return toPublicState(input.threadId, readyEntry);
  }

  async function sendFollowupOption(input: {
    threadId: string;
    optionId: string;
    sendMode?: FollowupsSendMode;
    providerId?: string | null;
    model?: string | null;
    reasoningLevel?: string | null;
    permissionMode?: string | null;
    serviceTier?: string | null;
    allowFallback?: boolean;
    dryRunDraftOnly?: boolean;
  }): Promise<SendFollowupOptionOutput> {
    const stored = await readStored(input.threadId);
    const option = stored?.options.find((o) => o.id === input.optionId) ?? null;
    if (!option) {
      return {
        ok: false,
        dispatched: false,
        sentText: "",
        providerId: input.providerId ?? "",
        model: input.model ?? "",
        modelLabel: formatShortModelLabel(input.providerId ?? "", input.model ?? ""),
        source: "error",
        fallbackReason: "Follow-up option is no longer available.",
      };
    }

    const sendToken = (activeSendTokens.get(input.threadId) ?? 0) + 1;
    activeSendTokens.set(input.threadId, sendToken);

    const prefs = getPrefs();
    const sendMode: FollowupsSendMode =
      input.sendMode && (FOLLOWUPS_SEND_MODES as readonly string[]).includes(input.sendMode)
        ? input.sendMode
        : prefs.followupsSendMode;

    const target = await resolveChatModelTarget(room, {
      providerId: input.providerId,
      model: input.model,
      reasoningLevel: input.reasoningLevel,
      threadId: input.threadId,
    });

    let finalPrompt = option.prompt || option.title;
    let usedProvider = target?.providerId ?? input.providerId ?? "";
    let usedModel = target?.model ?? input.model ?? "";
    let usedLabel = formatShortModelLabel(usedProvider, usedModel);
    let usedSource: ChatModelRunSource | "" = "";

    if (sendMode === "enhance-and-send" && target) {
      const [thread, timeline] = await Promise.all([
        room.sdk.threads.get({ threadId: input.threadId }).catch(() => null),
        room.sdk.threads
          .timeline({ threadId: input.threadId, segmentLimit: "4" })
          .catch(() => null),
      ]);
      const { snippets } = readRecentConversation(timeline, 3, 900);
      const result = await runStructuredChatModel(room, {
        target,
        prompt: buildEnhanceFollowupPrompt({
          option,
          threadTitle: thread?.title?.trim() ?? "",
          snippets,
        }),
        outputSchema: EXPAND_SCHEMA,
        parseValue: parseExpandedPromptObject,
        parseRawText: parseExpandedPromptRawText,
        allowFallback: input.allowFallback,
        timeoutMs: 25_000,
        logTag: "followupsEnhanceSend",
        helperTitle: "Follow-ups Draft Helper",
      });

      if (activeSendTokens.get(input.threadId) !== sendToken) {
        return {
          ok: false,
          dispatched: false,
          sentText: "",
          providerId: usedProvider,
          model: usedModel,
          modelLabel: usedLabel,
          source: "error",
          fallbackReason: "Cancelled.",
        };
      }

      if (!result.ok) {
        return {
          ok: false,
          dispatched: false,
          sentText: "",
          providerId: result.providerId,
          model: result.model,
          modelLabel: result.modelLabel,
          source: "error",
          fallbackReason: result.fallbackReason,
        };
      }

      finalPrompt = result.value;
      usedProvider = result.providerId;
      usedModel = result.model;
      usedLabel = result.modelLabel;
      usedSource = result.source;
    }

    if (input.dryRunDraftOnly) {
      return {
        ok: true,
        dispatched: false,
        sentText: finalPrompt,
        providerId: usedProvider,
        model: usedModel,
        modelLabel: usedLabel,
        source: usedSource,
      };
    }

    const thread = await room.sdk.threads
      .get({ threadId: input.threadId })
      .catch(() => null);
    const sameProvider =
      !usedProvider ||
      !thread?.providerId ||
      usedProvider === thread.providerId;

    const reasoningLevel =
      input.reasoningLevel && VALID_REASONING_LEVELS.has(input.reasoningLevel)
        ? (input.reasoningLevel as "none" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "ultracode" | "persistent")
        : undefined;
    const permissionMode =
      input.permissionMode && VALID_PERMISSION_MODES.has(input.permissionMode)
        ? (input.permissionMode as "accept-edits" | "auto" | "full")
        : undefined;
    const serviceTier =
      input.serviceTier && VALID_SERVICE_TIERS.has(input.serviceTier)
        ? (input.serviceTier as "default" | "fast" | "ultrafast")
        : undefined;

    await room.sdk.threads.send({
      threadId: input.threadId,
      mode: "queue-if-active",
      input: [{ type: "text", text: finalPrompt, mentions: [] }],
      ...(sameProvider && usedModel ? { model: usedModel } : {}),
      ...(sameProvider && reasoningLevel ? { reasoningLevel } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(serviceTier ? { serviceTier } : {}),
    });

    await clearThreadFollowups(input.threadId);
    return {
      ok: true,
      dispatched: true,
      sentText: finalPrompt,
      providerId: usedProvider,
      model: usedModel,
      modelLabel: usedLabel,
      source: usedSource,
    };
  }

  function isHelperThread(thread: Record<string, unknown>): boolean {
    const meta = thread.pluginMetadata;
    if (meta && typeof meta === "object") {
      const role = (meta as Record<string, unknown>).role;
      if (role === "prompt-enhancer-helper") return true;
    }
    return false;
  }

  async function shouldAutoGenerate(
    thread: Record<string, unknown> & { id: string },
  ): Promise<boolean> {
    if (typeof thread.visibility === "string" && thread.visibility !== "visible") {
      return false;
    }
    if (thread.archivedAt != null || thread.deletedAt != null) return false;
    if (thread.parentThreadId) return false;
    if (thread.hasPendingInteraction) return false;
    if (isHelperThread(thread)) return false;

    const prefs = getPrefs();
    if (prefs.followupsMode === "off") return false;

    const override = await readOverride(thread.id);
    if (override === false) return false;
    if (override !== true && prefs.followupsMode !== "auto") return false;
    // Its managers propose orders on a card of their own, so a guess here would only cost a model call.
    if (override !== true && (thread.originPluginId === "executive-center" || thread.originPluginId === "command-center")) return false;

    const activeKids =
      typeof thread.activeBackgroundAgentCount === "number"
        ? thread.activeBackgroundAgentCount
        : 0;
    if (activeKids > 0) {
      waitingOnChildren.add(thread.id);
      return false;
    }

    return true;
  }

  async function handleThreadIdle(
    thread: Record<string, unknown> & { id: string; parentThreadId?: string | null },
    lastAssistantText?: string | null,
  ): Promise<void> {
    const ok = await shouldAutoGenerate(thread);
    if (!ok) return;
    waitingOnChildren.delete(thread.id);
    await generateThreadFollowups({
      threadId: thread.id,
      manual: false,
      lastAssistantText: lastAssistantText ?? null,
    });
  }

  async function handleChildSettled(
    thread: Record<string, unknown> & { id: string; parentThreadId?: string | null },
  ): Promise<void> {
    const parentId =
      typeof thread.parentThreadId === "string" ? thread.parentThreadId : null;
    if (!parentId || !waitingOnChildren.has(parentId)) return;

    const parent = await room.sdk.threads
      .get({ threadId: parentId })
      .catch(() => null);
    if (!parent) {
      waitingOnChildren.delete(parentId);
      return;
    }
    if (
      parent.status !== "idle" ||
      (parent.activeBackgroundAgentCount ?? 0) > 0
    ) {
      return;
    }
    waitingOnChildren.delete(parentId);
    await handleThreadIdle(parent as unknown as Record<string, unknown> & { id: string });
  }

  return {
    getThreadFollowups,
    generateThreadFollowups,
    sendFollowupOption,
    dismissThreadFollowups: clearThreadFollowups,
    setThreadFollowupsEnabled,
    handleThreadIdle,
    handleThreadCleared: async (threadId) => {
      await clearThreadFollowups(threadId);
    },
    handleChildSettled,
    dispose() {
      generationTokens.clear();
      activeSendTokens.clear();
      waitingOnChildren.clear();
    },
  };
}
