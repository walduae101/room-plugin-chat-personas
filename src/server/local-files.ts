import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { opendir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import {
  AUDIO_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MEDIA_MIME_TYPES,
  PATCH_EXTENSIONS,
  SAFE_OPEN_EXTENSIONS,
  VIDEO_EXTENSIONS,
  extractExtension,
  isSafeAbsoluteLocalPath,
} from "../shared/local-path";

export const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
export const FOLDER_MAX_ENTRIES = 500;

export type LocalOpenAction = "open" | "reveal";

export type LocalDecision = {
  action: LocalOpenAction;
  path: string;
};

/** Directory extensions macOS treats as executable bundles or installers. */
const MAC_EXECUTABLE_BUNDLES = new Set([
  "app",
  "bundle",
  "framework",
  "plugin",
  "kext",
  "pkg",
  "mpkg",
  "prefpane",
  "saver",
  "workflow",
  "action",
  "appex",
  "xpc",
  "systemextension",
  "qlgenerator",
  "mdimporter",
  "service",
  "wdgt",
  "osax",
  "component",
  "vst",
  "vst3",
  "au",
]);

function normalizeForPlatform(rawPath: string, platform = process.platform): string {
  const trimmed = rawPath.trim();
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return path.win32.normalize(trimmed.replaceAll("/", "\\"));
  }
  return platform === "win32" ? path.normalize(trimmed) : path.posix.normalize(trimmed);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide whether a local path may be opened in its default app or only revealed.
 * Evaluates the resolved realpath so symlinks cannot disguise executable targets.
 */
export async function decideLocalAction(
  rawPath: string,
  reveal: boolean,
): Promise<LocalDecision> {
  if (!isSafeAbsoluteLocalPath(rawPath)) {
    const err = new Error("Path must be an absolute local path");
    err.name = "InvalidPathError";
    throw err;
  }

  const normalized = normalizeForPlatform(rawPath);
  const real = await realpath(normalized);
  if (reveal) {
    return { action: "reveal", path: real };
  }

  const info = await stat(real);
  const ext = extractExtension(real);

  if (info.isDirectory()) {
    const looksExecutableBundle =
      MAC_EXECUTABLE_BUNDLES.has(ext) ||
      (await pathExists(path.join(real, "Contents", "Info.plist"))) ||
      (await pathExists(path.join(real, "Contents", "MacOS")));
    return { action: looksExecutableBundle ? "reveal" : "open", path: real };
  }

  return {
    action: SAFE_OPEN_EXTENSIONS.has(ext) ? "open" : "reveal",
    path: real,
  };
}

export function buildWinOpenPowerShellCommand(): string {
  // Windows PowerShell 5.1 Start-Process has no -LiteralPath parameter;
  // pass the verified realpath via env var and invoke -FilePath safely.
  return "Start-Process -FilePath $env:CP_OPEN_TARGET";
}

/**
 * Open or reveal a verified realpath using safe argument-array process invocation.
 */
export function executeLocalAction(
  realPath: string,
  action: LocalOpenAction,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform === "win32") {
    const winPath = path.win32.normalize(realPath.replaceAll("/", "\\"));
    if (action === "reveal") {
      return new Promise((resolve, reject) => {
        execFile(
          "explorer.exe",
          [`/select,${winPath}`],
          { timeout: 10_000 },
          (error) => {
            // explorer.exe routinely exits with code 1 even when the window opens.
            if (!error) {
              resolve();
              return;
            }
            const rawCode = (error as { code?: unknown }).code;
            if ((rawCode === 1 || rawCode === "1") && !error.message.includes("ENOENT")) {
              resolve();
              return;
            }
            reject(error);
          },
        );
      });
    }

    return new Promise((resolve, reject) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          buildWinOpenPowerShellCommand(),
        ],
        {
          timeout: 10_000,
          windowsHide: true,
          env: {
            ...process.env,
            CP_OPEN_TARGET: winPath,
          },
        },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  }

  if (platform === "darwin") {
    const args = action === "reveal" ? ["-R", realPath] : [realPath];
    return new Promise((resolve, reject) => {
      execFile("/usr/bin/open", args, { timeout: 10_000 }, (error) =>
        error ? reject(error) : resolve(),
      );
    });
  }

  const target = action === "reveal" ? path.dirname(realPath) : realPath;
  return new Promise((resolve, reject) => {
    execFile("xdg-open", [target], { timeout: 10_000 }, (error) =>
      error ? reject(error) : resolve(),
    );
  });
}

type ByteRange = {
  start: number;
  end: number;
};

/**
 * Parse a single HTTP `bytes=` Range header against a known file size.
 * Returns `"invalid"` when unsatisfiable or malformed.
 */
export function parseByteRangeHeader(
  header: string,
  size: number,
): ByteRange | "invalid" | null {
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (size <= 0) return "invalid";

  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return "invalid";

  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";

  if (rawStart === "") {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return "invalid";
    const start = Math.max(0, size - suffixLength);
    return { start, end: size - 1 };
  }

  const start = Number.parseInt(rawStart, 10);
  if (!Number.isFinite(start) || start < 0 || start >= size) return "invalid";

  if (rawEnd === "") {
    return { start, end: size - 1 };
  }

  const end = Number.parseInt(rawEnd, 10);
  if (!Number.isFinite(end) || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Build a safe local image/video HTTP response with HTTP 206 byte-range streaming.
 */
export async function buildLocalMediaResponse(
  request: Request,
  rawPath: string | undefined,
): Promise<Response> {
  if (!rawPath || !isSafeAbsoluteLocalPath(rawPath)) {
    return jsonError(400, "A valid absolute local path is required");
  }

  let real: string;
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    const normalized = normalizeForPlatform(rawPath);
    real = await realpath(normalized);
    info = await stat(real);
  } catch {
    return jsonError(404, "Local media file not found");
  }

  if (!info.isFile()) {
    return jsonError(404, "Target path is not a file");
  }

  const ext = extractExtension(real);
  if (
    !VIDEO_EXTENSIONS.has(ext) &&
    !IMAGE_EXTENSIONS.has(ext) &&
    !AUDIO_EXTENSIONS.has(ext) &&
    ext !== "pdf"
  ) {
    return jsonError(
      403,
      "Only image, video, audio, and PDF files may be streamed from this endpoint",
    );
  }

  const mimeType = MEDIA_MIME_TYPES[ext] ?? "application/octet-stream";
  const isHead = request.method.toUpperCase() === "HEAD";
  const size = info.size;

  const baseHeaders = new Headers({
    "Content-Type": mimeType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=60",
    "X-Content-Type-Options": "nosniff",
  });
  if (ext === "svg") {
    baseHeaders.set("Content-Security-Policy", "sandbox; default-src 'none'");
  }

  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const parsedRange = parseByteRangeHeader(rangeHeader, size);
    if (parsedRange === "invalid") {
      baseHeaders.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers: baseHeaders });
    }
    if (parsedRange) {
      const length = parsedRange.end - parsedRange.start + 1;
      baseHeaders.set("Content-Range", `bytes ${parsedRange.start}-${parsedRange.end}/${size}`);
      baseHeaders.set("Content-Length", String(length));
      if (isHead) {
        return new Response(null, { status: 206, headers: baseHeaders });
      }
      const stream = Readable.toWeb(
        createReadStream(real, { start: parsedRange.start, end: parsedRange.end }),
      ) as ReadableStream;
      return new Response(stream, { status: 206, headers: baseHeaders });
    }
  }

  baseHeaders.set("Content-Length", String(size));
  if (isHead) {
    return new Response(null, { status: 200, headers: baseHeaders });
  }
  const stream = Readable.toWeb(createReadStream(real)) as ReadableStream;
  return new Response(stream, { status: 200, headers: baseHeaders });
}

function jsonOk(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Safely preview a local text/patch/media file or list a directory (read-only).
 * Rejects UNC, relative, or null-byte paths; enforces 2 MiB text cap and 500-entry folder cap.
 */
export async function buildLocalPreviewResponse(
  rawPath: string | undefined,
): Promise<Response> {
  if (!rawPath || !isSafeAbsoluteLocalPath(rawPath)) {
    return jsonError(400, "A valid absolute local path is required");
  }

  let real: string;
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    const normalized = normalizeForPlatform(rawPath);
    real = await realpath(normalized);
    info = await stat(real);
  } catch {
    return jsonError(404, "Local path not found");
  }

  if (info.isDirectory()) {
    const entries: Array<{ name: string; directory: boolean }> = [];
    let truncated = false;
    try {
      const dir = await opendir(real);
      for await (const entry of dir) {
        if (!entry.isFile() && !entry.isDirectory()) continue;
        if (entries.length >= FOLDER_MAX_ENTRIES) {
          truncated = true;
          break;
        }
        entries.push({ name: entry.name, directory: entry.isDirectory() });
      }
    } catch {
      return jsonError(500, "Could not read directory contents");
    }

    entries.sort(
      (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
    );
    const parentCandidate = path.dirname(real);
    return jsonOk({
      ok: true,
      kind: "directory",
      path: real,
      parent: parentCandidate !== real ? parentCandidate : null,
      entries,
      truncated,
    });
  }

  if (!info.isFile()) {
    return jsonError(404, "Target path is not a file or directory");
  }

  const ext = extractExtension(real);
  if (IMAGE_EXTENSIONS.has(ext)) {
    return jsonOk({ ok: true, kind: "image", path: real, size: info.size });
  }
  if (VIDEO_EXTENSIONS.has(ext)) {
    return jsonOk({ ok: true, kind: "video", path: real, size: info.size });
  }
  if (AUDIO_EXTENSIONS.has(ext)) {
    return jsonOk({ ok: true, kind: "audio", path: real, size: info.size });
  }
  if (ext === "pdf") {
    return jsonOk({ ok: true, kind: "pdf", path: real, size: info.size });
  }

  if (info.size > PREVIEW_MAX_BYTES) {
    return jsonOk({
      ok: true,
      kind: "too-large",
      path: real,
      size: info.size,
      maxBytes: PREVIEW_MAX_BYTES,
    });
  }

  let buf: Buffer;
  try {
    buf = await readFile(real);
  } catch {
    return jsonError(500, "Could not read file contents");
  }

  if (buf.includes(0)) {
    return jsonOk({ ok: true, kind: "binary", path: real, size: info.size });
  }

  return jsonOk({
    ok: true,
    kind: PATCH_EXTENSIONS.has(ext) ? "patch" : "text",
    path: real,
    size: info.size,
    text: buf.toString("utf8"),
  });
}

/**
 * Return the uncommitted Git unified diff for a verified local file.
 * Returns `{ ok: true, hasDiff: false, patch: "" }` outside Git repositories.
 */
export async function buildGitDiffResponse(
  rawPath: string | undefined,
): Promise<Response> {
  if (!rawPath || !isSafeAbsoluteLocalPath(rawPath)) {
    return jsonError(400, "A valid absolute local path is required");
  }

  let real: string;
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    const normalized = normalizeForPlatform(rawPath);
    real = await realpath(normalized);
    info = await stat(real);
  } catch {
    return jsonError(404, "Local file not found");
  }

  if (!info.isFile()) {
    return jsonError(400, "Git diff is only available for files");
  }

  const patch = await new Promise<string>((resolve) => {
    execFile(
      "git",
      ["-C", path.dirname(real), "diff", "--no-ext-diff", "--", path.basename(real)],
      {
        shell: false,
        windowsHide: true,
        timeout: 5000,
        maxBuffer: PREVIEW_MAX_BYTES,
      },
      (error, stdout) => {
        if (error) {
          resolve("");
          return;
        }
        resolve(stdout);
      },
    );
  });

  return jsonOk({
    ok: true,
    path: real,
    hasDiff: patch.trim().length > 0,
    patch,
  });
}
