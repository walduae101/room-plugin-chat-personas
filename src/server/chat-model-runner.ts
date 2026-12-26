import type { RoomPluginApi } from "@cloudroom-dev/plugin-sdk";

type AiServiceOutputSchema = Parameters<
  RoomPluginApi["experimental_aiServices"]["complete"]
>[0]["outputSchema"];

const DIRECT_AI_SERVICE_PROVIDERS = new Set([
  "codex",
  "acp-antigravity",
  "claude-code",
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "groq",
  "xai",
  "mistral",
  "deepseek",
]);

const VALID_AI_SERVICE_EFFORTS = new Set([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
]);

export type ChatModelTargetInput = {
  providerId?: string | null;
  model?: string | null;
  reasoningLevel?: string | null;
  threadId?: string | null;
  projectId?: string | null;
  allowFallback?: boolean;
};

export type ChatModelRunSource =
  | "ai-service"
  | "hidden-thread"
  | "fallback"
  | "error";

export type ResolvedChatModelTarget = {
  providerId: string;
  model: string;
  reasoningLevel: string | null;
  fromChat: boolean;
};

export type ChatModelStructuredResult<T> =
  | {
      ok: true;
      value: T;
      providerId: string;
      model: string;
      modelLabel: string;
      source: "ai-service" | "hidden-thread" | "fallback";
      fallbackReason?: string;
    }
  | {
      ok: false;
      value: null;
      providerId: string;
      model: string;
      modelLabel: string;
      source: "error";
      fallbackReason: string;
    };

/**
 * Returns a concise human-readable badge label for a provider/model pair.
 */
export function formatShortModelLabel(
  providerId: string,
  model: string,
): string {
  const cleanProvider = providerId.trim();
  const cleanModel = model.trim();
  if (!cleanModel) return cleanProvider || "Chat model";
  const parts = cleanModel.split("/").filter(Boolean);
  const tail = parts[parts.length - 1] ?? cleanModel;
  return tail.length >= 3
    ? tail
    : cleanProvider
      ? `${cleanProvider}/${cleanModel}`
      : cleanModel;
}

export function parseProviderModelString(
  raw: string | undefined,
): { providerId: string; model: string } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0 || slashIdx >= trimmed.length - 1) return null;
  return {
    providerId: trimmed.slice(0, slashIdx).trim(),
    model: trimmed.slice(slashIdx + 1).trim(),
  };
}

export function canUseDirectAiService(
  providerId: string,
  model: string,
): boolean {
  if (!providerId || !model) return false;
  if (model.includes("/")) return false;
  return DIRECT_AI_SERVICE_PROVIDERS.has(providerId);
}

function isUnsupportedAiServiceError(err: unknown): boolean {
  const msg = String(err ?? "").toLowerCase();
  return (
    msg.includes("not_configured") ||
    msg.includes("no loaded plugin registers ai service") ||
    msg.includes("unsupported inference provider") ||
    msg.includes("must use provider/model format") ||
    msg.includes("ai completions are unavailable") ||
    msg.includes("serves no ai service")
  );
}

export function formatCleanModelError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "Unknown error");
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (/rate[_ -]?limit|429|quota/i.test(collapsed)) {
    return "Rate limit or quota reached for this model.";
  }
  if (/auth|unauth|401|login|credential/i.test(collapsed)) {
    return "Sign-in required for this model's provider.";
  }
  if (/timeout|timed out|abort/i.test(collapsed)) {
    return "Model request timed out.";
  }
  return collapsed.slice(0, 140) || "Model request failed.";
}

function toAiServiceEffort(
  reasoningLevel: string | null | undefined,
): "none" | "low" {
  if (reasoningLevel === "none" && VALID_AI_SERVICE_EFFORTS.has(reasoningLevel)) {
    return "none";
  }
  return "low";
}

export async function resolveSystemInferenceCandidates(
  room: RoomPluginApi,
): Promise<Array<{ providerId: string; model: string }>> {
  const out: Array<{ providerId: string; model: string }> = [];
  const seen = new Set<string>();
  try {
    const cfg = await room.sdk.system.config();
    const ai = (
      cfg as {
        aiServices?: { inference?: string; inferenceFallback?: string };
      }
    ).aiServices;
    for (const raw of [ai?.inference, ai?.inferenceFallback]) {
      const parsed = parseProviderModelString(raw);
      if (!parsed) continue;
      const key = `${parsed.providerId}/${parsed.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(parsed);
      }
    }
  } catch {
    // Ignore missing system config.
  }
  return out;
}

/**
 * Resolves the exact model selected in the chat using strict priority:
 * 1. Live composer selection (`providerId`, `model`, `reasoningLevel`)
 * 2. Active thread's provider & `defaultExecutionOptions`
 * 3. System default inference model only when no chat model is resolvable
 */
export async function resolveChatModelTarget(
  room: RoomPluginApi,
  input: ChatModelTargetInput,
): Promise<ResolvedChatModelTarget | null> {
  let providerId = input.providerId?.trim() || "";
  let model = input.model?.trim() || "";
  let reasoningLevel: string | null = input.reasoningLevel?.trim() || null;
  let fromChat = Boolean(providerId && model);

  if ((!providerId || !model) && input.threadId) {
    const [thread, execOpts] = await Promise.all([
      room.sdk.threads.get({ threadId: input.threadId }).catch(() => null),
      room.sdk.threads
        .defaultExecutionOptions({ threadId: input.threadId })
        .catch(() => null),
    ]);
    if (!providerId && thread?.providerId) {
      providerId = thread.providerId.trim();
    }
    if (!model && execOpts?.model) {
      model = execOpts.model.trim();
    }
    if (!reasoningLevel && execOpts?.reasoningLevel) {
      reasoningLevel = execOpts.reasoningLevel.trim();
    }
    if (providerId && model) {
      fromChat = true;
    }
  }

  if (providerId && model) {
    return { providerId, model, reasoningLevel, fromChat };
  }

  const systemCandidates = await resolveSystemInferenceCandidates(room);
  const first = systemCandidates[0];
  if (!first) return null;
  return {
    providerId: providerId || first.providerId,
    model: model || first.model,
    reasoningLevel,
    fromChat: false,
  };
}

/**
 * Extracts a JSON object from a raw model reply (direct JSON, fenced block,
 * or first `{...}` slice).
 */
export function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(trimmed);
  if (direct) return direct;

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    const fenced = tryParse(fenceMatch[1].trim());
    if (fenced) return fenced;
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return tryParse(trimmed.slice(firstBrace, lastBrace + 1));
  }

  return null;
}

async function runViaDirectAiService<T>(
  room: RoomPluginApi,
  args: {
    providerId: string;
    model: string;
    reasoningLevel: string | null;
    prompt: string;
    outputSchema: AiServiceOutputSchema;
    parseValue: (raw: Record<string, unknown>) => T | null;
    timeoutMs: number;
    logTag: string;
  },
): Promise<{ ok: true; value: T } | { ok: false; unsupported: boolean; error: string }> {
  const fullModel = `${args.providerId}/${args.model}`;
  try {
    const answer = await room.experimental_aiServices.complete({
      prompt: args.prompt,
      outputSchema: args.outputSchema,
      model: fullModel,
      reasoningEffort: toAiServiceEffort(args.reasoningLevel),
      timeoutMs: args.timeoutMs,
    });
    const rec =
      answer && typeof answer === "object" && !Array.isArray(answer)
        ? (answer as Record<string, unknown>)
        : null;
    const parsed = rec ? args.parseValue(rec) : null;
    if (parsed === null) {
      return {
        ok: false,
        unsupported: false,
        error: "Model returned an empty or invalid response.",
      };
    }
    return { ok: true, value: parsed };
  } catch (err) {
    room.log.warn(`${args.logTag} direct ${fullModel} failed: ${String(err)}`);
    return {
      ok: false,
      unsupported: isUnsupportedAiServiceError(err),
      error: formatCleanModelError(err),
    };
  }
}

async function runViaEphemeralHiddenThread<T>(
  room: RoomPluginApi,
  args: {
    providerId: string;
    model: string;
    projectId?: string | null;
    prompt: string;
    parseRawText: (raw: string) => T | null;
    timeoutMs: number;
    logTag: string;
    helperTitle: string;
  },
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  let threadId: string | null = null;
  try {
    const projects = await room.sdk.projects
      .list({ includePersonal: true })
      .catch(() => []);
    const personalProject =
      projects.find((p) => p.kind === "personal") ??
      (args.projectId
        ? projects.find((p) => p.id === args.projectId)
        : undefined) ??
      projects[0] ??
      null;
    if (!personalProject) {
      return {
        ok: false,
        error: "No Cloudroom project available for helper model execution.",
      };
    }

    const spawned = await room.sdk.threads.spawn({
      projectId: personalProject.id,
      environment: { type: "project-default" },
      title: args.helperTitle,
      visibility: "hidden",
      providerId: args.providerId,
      model: args.model,
      reasoningLevel: "low",
      pluginMetadata: {
        role: "prompt-enhancer-helper",
        pluginId: room.pluginId,
      },
      prompt: args.prompt,
    });
    threadId = spawned.id;

    await room.sdk.threads.wait({
      threadId,
      status: "idle",
      timeoutMs: Math.max(args.timeoutMs, 30_000),
    });

    const out = await room.sdk.threads.output({ threadId });
    if (out.error) {
      return { ok: false, error: formatCleanModelError(out.error) };
    }
    const parsed = args.parseRawText(out.output ?? "");
    if (parsed === null) {
      return {
        ok: false,
        error: "Model returned no usable structured response.",
      };
    }
    return { ok: true, value: parsed };
  } catch (err) {
    room.log.warn(
      `${args.logTag} hidden-thread ${args.providerId}/${args.model} failed: ${String(err)}`,
    );
    return { ok: false, error: formatCleanModelError(err) };
  } finally {
    if (threadId) {
      await room.sdk.threads.stop({ threadId }).catch(() => undefined);
      await room.sdk.threads
        .delete({ threadId, childThreadsConfirmed: true })
        .catch(() => undefined);
    }
  }
}

/**
 * Executes a structured prompt strictly on the resolved chat model:
 * - Tier 1: Fast direct `experimental_aiServices.complete` when supported and model has no extra `/`.
 * - Tier 2: Universal ephemeral hidden helper thread on the exact same provider/model (always cleaned up in `finally`).
 * - Never silently falls back to another model unless `allowFallback: true`.
 */
export async function runStructuredChatModel<T>(
  room: RoomPluginApi,
  args: {
    target: ResolvedChatModelTarget;
    prompt: string;
    outputSchema: AiServiceOutputSchema;
    parseValue: (raw: Record<string, unknown>) => T | null;
    parseRawText: (raw: string) => T | null;
    projectId?: string | null;
    allowFallback?: boolean;
    timeoutMs?: number;
    logTag?: string;
    helperTitle?: string;
  },
): Promise<ChatModelStructuredResult<T>> {
  const timeoutMs = args.timeoutMs ?? 25_000;
  const logTag = args.logTag ?? "chatModel";
  const helperTitle = args.helperTitle ?? "Prompt Enhancer Helper";
  const modelLabel = formatShortModelLabel(
    args.target.providerId,
    args.target.model,
  );

  let primaryError = "";

  if (canUseDirectAiService(args.target.providerId, args.target.model)) {
    const direct = await runViaDirectAiService(room, {
      providerId: args.target.providerId,
      model: args.target.model,
      reasoningLevel: args.target.reasoningLevel,
      prompt: args.prompt,
      outputSchema: args.outputSchema,
      parseValue: args.parseValue,
      timeoutMs,
      logTag,
    });
    if (direct.ok) {
      return {
        ok: true,
        value: direct.value,
        providerId: args.target.providerId,
        model: args.target.model,
        modelLabel,
        source: "ai-service",
      };
    }
    if (!direct.unsupported) {
      primaryError = direct.error;
    }
  }

  if (!primaryError) {
    const hidden = await runViaEphemeralHiddenThread(room, {
      providerId: args.target.providerId,
      model: args.target.model,
      projectId: args.projectId,
      prompt: args.prompt,
      parseRawText: args.parseRawText,
      timeoutMs,
      logTag,
      helperTitle,
    });
    if (hidden.ok) {
      return {
        ok: true,
        value: hidden.value,
        providerId: args.target.providerId,
        model: args.target.model,
        modelLabel,
        source: "hidden-thread",
      };
    }
    primaryError = hidden.error;
  }

  if (!args.allowFallback) {
    return {
      ok: false,
      value: null,
      providerId: args.target.providerId,
      model: args.target.model,
      modelLabel,
      source: "error",
      fallbackReason: primaryError || "Selected chat model did not respond.",
    };
  }

  const fallbackCandidates = await resolveSystemInferenceCandidates(room);
  for (const fb of fallbackCandidates) {
    if (
      fb.providerId === args.target.providerId &&
      fb.model === args.target.model
    ) {
      continue;
    }
    if (!canUseDirectAiService(fb.providerId, fb.model)) continue;
    const res = await runViaDirectAiService(room, {
      providerId: fb.providerId,
      model: fb.model,
      reasoningLevel: "low",
      prompt: args.prompt,
      outputSchema: args.outputSchema,
      parseValue: args.parseValue,
      timeoutMs,
      logTag,
    });
    if (res.ok) {
      return {
        ok: true,
        value: res.value,
        providerId: fb.providerId,
        model: fb.model,
        modelLabel: formatShortModelLabel(fb.providerId, fb.model),
        source: "fallback",
        fallbackReason: primaryError,
      };
    }
  }

  return {
    ok: false,
    value: null,
    providerId: args.target.providerId,
    model: args.target.model,
    modelLabel,
    source: "error",
    fallbackReason: primaryError || "Fallback model is also unavailable.",
  };
}
