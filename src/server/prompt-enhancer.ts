import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import type {
  PonytailMode,
  PromptEnhancerStyle,
} from "../shared/preferences";
import {
  extractJsonObject,
  formatShortModelLabel,
  resolveChatModelTarget,
  runStructuredChatModel,
  type ChatModelRunSource,
} from "./chat-model-runner";

export { formatShortModelLabel, resolveChatModelTarget };

const ENHANCE_SCHEMA = {
  type: "object",
  properties: {
    enhanced_prompt: { type: "string" },
    summary: { type: "string" },
  },
  required: ["enhanced_prompt", "summary"],
  additionalProperties: false,
};

export type EnhancePromptInput = {
  text: string;
  style?: PromptEnhancerStyle;
  providerId?: string | null;
  model?: string | null;
  reasoningLevel?: string | null;
  threadId?: string | null;
  projectId?: string | null;
  allowFallback?: boolean;
};

export type EnhancePromptSource = ChatModelRunSource;

export type EnhancePromptResult = {
  ok: boolean;
  enhanced: string;
  providerId: string;
  model: string;
  modelLabel: string;
  summary: string;
  source: EnhancePromptSource;
  fallbackReason?: string;
};

type ParsedEnhancement = {
  enhanced: string;
  summary: string;
};

/**
 * Returns the built-in Ponytail discipline instructions injected into agent sessions.
 * Returns null when mode is "off".
 */
export function buildPonytailInstructions(mode: PonytailMode): string | null {
  if (mode === "off") return null;
  if (mode === "lite") {
    return "Ponytail (Lite): Build what was asked cleanly and name the smaller option in one short line.";
  }
  if (mode === "ultra") {
    return "Ponytail (Ultra): Question unnecessary complexity and push back briefly before building; then ship the smallest complete change, run the needed check, and state skipped work and risks.";
  }
  return "Ponytail (Full): Ship the smallest complete change that solves the root cause, verify where the logic needs a check, and finish with what was skipped and any real risk.";
}

/**
 * Mirrors the active Ponytail defaultMode into the standard ponytail config.json file.
 * Best-effort: swallows permission errors so plugin startup/updates never fail.
 */
export async function syncPonytailConfigFile(mode: PonytailMode): Promise<void> {
  try {
    const dir =
      process.platform === "win32" && process.env.APPDATA
        ? path.join(process.env.APPDATA, "ponytail")
        : path.join(os.homedir(), ".config", "ponytail");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "config.json"),
      JSON.stringify({ defaultMode: mode }, null, 2),
      "utf8",
    );
  } catch {
    // Non-fatal: in-app instruction injection remains active.
  }
}

function buildEnhancementPrompt(args: {
  raw: string;
  style: PromptEnhancerStyle;
  threadTitle: string;
  recentContext: string;
}): string {
  const styleRule =
    args.style === "concise"
      ? "Style: Concise — tighten into the shortest, sharpest actionable prompt with zero fluff."
      : args.style === "detailed"
        ? "Style: Detailed — structure clearly with explicit scope, edge cases, and concrete verification criteria without inventing unrequested features."
        : "Style: Balanced — clarify intent, scope, and constraints cleanly without bloating length.";

  return [
    "Rewrite the user's draft into a clearer, actionable prompt for a coding/product AI agent.",
    styleRule,
    "Rules:",
    "- Keep the user's exact language (Arabic stays Arabic, English stays English).",
    "- Use Western digits 0-9 only.",
    "- Preserve every @mention, file path, URL, identifier, command, and constraint verbatim.",
    "- Do NOT invent requirements or extra features the user did not ask for.",
    '- Return JSON ONLY with keys "enhanced_prompt" (string) and "summary" (1 concise sentence explaining what changed).',
    args.threadTitle ? `\nThread title: ${args.threadTitle}` : "",
    args.recentContext ? `\nRecent context:\n${args.recentContext}` : "",
    `\nUser draft:\n${args.raw}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function parseEnhancedObject(
  rec: Record<string, unknown>,
): ParsedEnhancement | null {
  const enhanced =
    typeof rec.enhanced_prompt === "string" ? rec.enhanced_prompt.trim() : "";
  if (!enhanced) return null;
  return {
    enhanced,
    summary:
      typeof rec.summary === "string" && rec.summary.trim()
        ? rec.summary.trim().slice(0, 180)
        : "Clarified prompt for review.",
  };
}

function parseEnhancedRawText(rawText: string): ParsedEnhancement | null {
  const obj = extractJsonObject(rawText);
  if (obj) {
    const parsed = parseEnhancedObject(obj);
    if (parsed) return parsed;
  }

  // Safe plain-text fallback when a non-JSON-capable provider responds directly.
  const stripped = rawText
    .trim()
    .replace(/^```(?:\w+)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (!stripped) return null;
  return {
    enhanced: stripped,
    summary: "Clarified prompt for review.",
  };
}

/**
 * Rewrites a user draft into a clearer, actionable prompt using the EXACT model
 * selected in the chat (`composer.selection` -> `thread` -> system fallback only
 * if no chat model exists). Never spawns `claude` CLI directly and never
 * silently switches models on failure unless `allowFallback: true`.
 */
export async function enhancePromptText(
  room: RoomPluginApi,
  input: EnhancePromptInput,
): Promise<EnhancePromptResult> {
  const raw = input.text.trim();
  const style: PromptEnhancerStyle = input.style ?? "balanced";
  if (!raw) {
    return {
      ok: false,
      enhanced: "",
      providerId: input.providerId ?? "",
      model: input.model ?? "",
      modelLabel: formatShortModelLabel(
        input.providerId ?? "",
        input.model ?? "",
      ),
      summary: "",
      source: "error",
      fallbackReason: "Empty draft.",
    };
  }

  let threadTitle = "";
  let recentContext = "";
  if (input.threadId) {
    const [thread, timeline] = await Promise.all([
      room.sdk.threads.get({ threadId: input.threadId }).catch(() => null),
      room.sdk.threads
        .timeline({ threadId: input.threadId, segmentLimit: "4" })
        .catch(() => null),
    ]);
    threadTitle = thread?.title?.trim() ?? "";
    const rows = (timeline?.rows ?? []).filter(
      (r) =>
        r &&
        typeof r === "object" &&
        (r as { kind?: string }).kind === "conversation",
    );
    recentContext = rows
      .slice(-2)
      .map((r) => {
        const rec = r as { role?: string; text?: string };
        const txt = String(rec.text ?? "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 260);
        return txt ? `${rec.role ?? "msg"}: ${txt}` : "";
      })
      .filter(Boolean)
      .join("\n");
  }

  const target = await resolveChatModelTarget(room, input);
  if (!target) {
    return {
      ok: false,
      enhanced: raw,
      providerId: "",
      model: "",
      modelLabel: "Chat model",
      summary: "",
      source: "error",
      fallbackReason: "No active chat or inference model is available.",
    };
  }

  const prompt = buildEnhancementPrompt({
    raw,
    style,
    threadTitle,
    recentContext,
  });

  const result = await runStructuredChatModel(room, {
    target,
    prompt,
    outputSchema: ENHANCE_SCHEMA,
    parseValue: parseEnhancedObject,
    parseRawText: parseEnhancedRawText,
    projectId: input.projectId,
    allowFallback: input.allowFallback,
    timeoutMs: 25_000,
    logTag: "enhancePrompt",
    helperTitle: "Prompt Enhancer Helper",
  });

  if (!result.ok) {
    return {
      ok: false,
      enhanced: raw,
      providerId: result.providerId,
      model: result.model,
      modelLabel: result.modelLabel,
      summary: "",
      source: "error",
      fallbackReason: result.fallbackReason,
    };
  }

  return {
    ok: true,
    enhanced: result.value.enhanced,
    providerId: result.providerId,
    model: result.model,
    modelLabel: result.modelLabel,
    summary: result.value.summary,
    source: result.source,
    ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
  };
}
