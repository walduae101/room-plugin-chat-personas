export const IMAGE_EXTENSIONS = new Set([
  "avif",
  "bmp",
  "gif",
  "heic",
  "heif",
  "ico",
  "jpeg",
  "jpg",
  "png",
  "svg",
  "webp",
]);

export const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);

export const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "wav", "ogg", "flac"]);

export const PATCH_EXTENSIONS = new Set(["patch", "diff"]);

export const SAFE_OPEN_EXTENSIONS = new Set([
  // Documents
  "pdf",
  "doc",
  "docx",
  "rtf",
  "odt",
  "pages",
  "xls",
  "xlsx",
  "csv",
  "ods",
  "numbers",
  "ppt",
  "pptx",
  "odp",
  "key",
  "txt",
  "md",
  "json",
  "yaml",
  "yml",
  "log",
  // Patches
  ...PATCH_EXTENSIONS,
  // Archives
  "zip",
  // Media
  ...IMAGE_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
]);

export const MEDIA_MIME_TYPES: Record<string, string> = {
  // Video
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  // Audio
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  // Document preview
  pdf: "application/pdf",
  // Image
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

export type LocalFileKind =
  | "image"
  | "video"
  | "audio"
  | "patch"
  | "document"
  | "other";

export type LocalReference = {
  path: string;
  raw: string;
  line: number | null;
  endLine: number | null;
  extension: string;
  isWindows: boolean;
  isFileUrl: boolean;
  kind: LocalFileKind;
};

export type MediaClassification = {
  kind: "image" | "video";
  src: string;
  localPath: string | null;
  label: string;
  extension: string;
};

const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:[\\/]/;
const WINDOWS_FILE_URL_PATH_PATTERN = /^\/[A-Za-z]:(?:\/|$)/;
const UNC_PATH_PATTERN = /^(?:\\\\|\/\/)/;
const POSIX_LOCAL_PREFIXES = [
  "/Users/",
  "/home/",
  "/var/",
  "/tmp/",
  "/opt/",
  "/private/",
  "/Volumes/",
  "/mnt/",
  "/srv/",
  "/root/",
  "/etc/",
  "/usr/",
];
const APP_ROUTE_PREFIXES = [
  "/api/",
  "/assets/",
  "/threads/",
  "/plugins/",
  "/settings/",
  "/__cloud/",
  "/login",
  "/auth/",
  "/favicon",
  "/apple-touch-icon",
];
const FETCHABLE_IMAGE_PROTOCOLS = new Set(["http:", "https:", "data:", "blob:"]);
const FETCHABLE_VIDEO_PROTOCOLS = new Set(["http:", "https:", "blob:"]);
const HASH_LINE_RANGE_PATTERN = /^L(\d+)(?:-L?(\d+))?$/i;
const COLON_LINE_RANGE_PATTERN = /^(.*?):(\d+)(?::(\d+))?$/;

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function extractExtension(filePath: string): string {
  const withoutTrailingSlash = filePath.replace(/[\\/]+$/, "");
  const parts = withoutTrailingSlash.split(/[\\/]/);
  const base = parts[parts.length - 1] ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  const ext = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

export function extractBasename(filePath: string): string {
  const cleaned = filePath.replace(/[?#].*$/, "").replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? "";
  return safeDecodeURIComponent(last) || cleaned;
}

export function classifyExtension(ext: string): LocalFileKind {
  if (PATCH_EXTENSIONS.has(ext)) return "patch";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (SAFE_OPEN_EXTENSIONS.has(ext)) return "document";
  return "other";
}

function parseLineSuffixFromPath(rawPath: string): {
  cleanPath: string;
  line: number | null;
  endLine: number | null;
} {
  // Handle Windows drive letter safely (don't split on C:)
  const hasDrive = WINDOWS_DRIVE_PATTERN.test(rawPath);
  const prefix = hasDrive ? rawPath.slice(0, 2) : "";
  const rest = hasDrive ? rawPath.slice(2) : rawPath;

  const match = COLON_LINE_RANGE_PATTERN.exec(rest);
  if (match && match[1]) {
    const lineNum = Number.parseInt(match[2], 10);
    if (Number.isFinite(lineNum) && lineNum > 0) {
      return {
        cleanPath: prefix + match[1],
        line: lineNum,
        endLine: null,
      };
    }
  }
  return { cleanPath: rawPath, line: null, endLine: null };
}

function parseHashLineRange(hash: string): {
  line: number | null;
  endLine: number | null;
} {
  const trimmed = hash.replace(/^#/, "");
  const match = HASH_LINE_RANGE_PATTERN.exec(trimmed);
  if (!match) return { line: null, endLine: null };
  const start = Number.parseInt(match[1], 10);
  const end = match[2] ? Number.parseInt(match[2], 10) : null;
  return {
    line: Number.isFinite(start) && start > 0 ? start : null,
    endLine: end !== null && Number.isFinite(end) && end >= start ? end : null,
  };
}

function isDisallowedAppRoute(posixPath: string): boolean {
  const lower = posixPath.toLowerCase();
  return APP_ROUTE_PREFIXES.some((prefix) => lower.startsWith(prefix.toLowerCase()));
}

function isRecognizedPosixLocalPath(posixPath: string): boolean {
  if (!posixPath.startsWith("/") || posixPath.startsWith("//")) return false;
  if (isDisallowedAppRoute(posixPath)) return false;
  return POSIX_LOCAL_PREFIXES.some((prefix) => posixPath.startsWith(prefix));
}

/**
 * Validate and normalize an absolute local filesystem path (server boundary helper).
 * Rejects null bytes, UNC paths, and relative paths.
 */
export function isSafeAbsoluteLocalPath(rawPath: string): boolean {
  if (!rawPath || typeof rawPath !== "string") return false;
  const trimmed = rawPath.trim();
  if (trimmed.length < 2 || trimmed.length > 4096) return false;
  if (trimmed.includes("\0")) return false;
  if (UNC_PATH_PATTERN.test(trimmed)) return false;
  if (WINDOWS_DRIVE_PATTERN.test(trimmed)) return true;
  if (trimmed.startsWith("/")) return true;
  return false;
}

/**
 * Parse a link href into a structured cross-platform local file reference.
 * Supports `file://` URLs, bare Windows drive paths (`C:\...`), and absolute POSIX paths.
 */
export function parseLocalReference(
  rawHref: string,
  resolvedHref?: string,
): LocalReference | null {
  const raw = rawHref.trim();
  if (!raw || raw.includes("\0")) return null;

  // Reject UNC paths explicitly.
  if (UNC_PATH_PATTERN.test(raw)) return null;

  // 1. file:// URLs (check rawHref first, or resolvedHref only when rawHref is empty).
  const candidateFileUrl = /^file:/i.test(raw)
    ? raw
    : !raw && resolvedHref && /^file:/i.test(resolvedHref)
      ? resolvedHref
      : null;

  if (candidateFileUrl) {
    let parsed: URL;
    try {
      parsed = new URL(candidateFileUrl);
    } catch {
      return null;
    }
    if (parsed.protocol !== "file:") return null;
    if (parsed.host && parsed.host.toLowerCase() !== "localhost") return null;

    let decodedPath = safeDecodeURIComponent(parsed.pathname);
    if (!decodedPath || decodedPath.includes("\0")) return null;

    let isWindows = false;
    if (WINDOWS_FILE_URL_PATH_PATTERN.test(decodedPath)) {
      decodedPath = decodedPath.slice(1);
      isWindows = true;
    }
    if (UNC_PATH_PATTERN.test(decodedPath)) return null;

    const hashLines = parseHashLineRange(parsed.hash);
    const suffixLines =
      hashLines.line === null
        ? parseLineSuffixFromPath(decodedPath)
        : { cleanPath: decodedPath, line: hashLines.line, endLine: hashLines.endLine };

    const finalPath = isWindows
      ? suffixLines.cleanPath.replaceAll("\\", "/")
      : suffixLines.cleanPath;
    if (!isSafeAbsoluteLocalPath(finalPath)) return null;

    const ext = extractExtension(finalPath);
    return {
      path: finalPath,
      raw,
      line: suffixLines.line,
      endLine: suffixLines.endLine,
      extension: ext,
      isWindows,
      isFileUrl: true,
      kind: classifyExtension(ext),
    };
  }

  // 2. Reject explicit non-file URL schemes (wait — don't reject Windows drive C:\ or C:/!).
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !WINDOWS_DRIVE_PATTERN.test(raw)) {
    return null;
  }

  // 3. Bare Windows drive path: C:\path\to\file.ext#L10-L20 or C:/path/file.ts:42:3
  if (WINDOWS_DRIVE_PATTERN.test(raw)) {
    const hashIndex = raw.indexOf("#");
    const queryIndex = raw.indexOf("?");
    let cutIndex = raw.length;
    if (hashIndex !== -1 && hashIndex < cutIndex) cutIndex = hashIndex;
    if (queryIndex !== -1 && queryIndex < cutIndex) cutIndex = queryIndex;

    const pathPart = safeDecodeURIComponent(raw.slice(0, cutIndex));
    const hashPart = hashIndex !== -1 ? raw.slice(hashIndex) : "";
    if (pathPart.includes("\0") || UNC_PATH_PATTERN.test(pathPart)) return null;

    const hashLines = parseHashLineRange(hashPart);
    const suffixLines =
      hashLines.line === null
        ? parseLineSuffixFromPath(pathPart)
        : { cleanPath: pathPart, line: hashLines.line, endLine: hashLines.endLine };

    const normalized = suffixLines.cleanPath.replaceAll("\\", "/");
    if (!isSafeAbsoluteLocalPath(normalized)) return null;

    const ext = extractExtension(normalized);
    return {
      path: normalized,
      raw,
      line: suffixLines.line,
      endLine: suffixLines.endLine,
      extension: ext,
      isWindows: true,
      isFileUrl: false,
      kind: classifyExtension(ext),
    };
  }

  // 4. Bare POSIX absolute local path: /Users/..., /home/..., /tmp/...
  if (raw.startsWith("/")) {
    const hashIndex = raw.indexOf("#");
    const queryIndex = raw.indexOf("?");
    let cutIndex = raw.length;
    if (hashIndex !== -1 && hashIndex < cutIndex) cutIndex = hashIndex;
    if (queryIndex !== -1 && queryIndex < cutIndex) cutIndex = queryIndex;

    const pathPart = safeDecodeURIComponent(raw.slice(0, cutIndex));
    const hashPart = hashIndex !== -1 ? raw.slice(hashIndex) : "";
    if (!isRecognizedPosixLocalPath(pathPart) || pathPart.includes("\0")) return null;

    const hashLines = parseHashLineRange(hashPart);
    const suffixLines =
      hashLines.line === null
        ? parseLineSuffixFromPath(pathPart)
        : { cleanPath: pathPart, line: hashLines.line, endLine: hashLines.endLine };

    const ext = extractExtension(suffixLines.cleanPath);
    return {
      path: suffixLines.cleanPath,
      raw,
      line: suffixLines.line,
      endLine: suffixLines.endLine,
      extension: ext,
      isWindows: false,
      isFileUrl: false,
      kind: classifyExtension(ext),
    };
  }

  return null;
}

export function buildPluginMediaUrl(localPath: string, pluginId: string): string {
  const query = new URLSearchParams({ path: localPath }).toString();
  return `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/media?${query}`;
}

export function buildHostImageUrl(
  threadId: string | null,
  localPath: string,
  pluginId: string,
  isCloudRelay = false,
): string {
  const query = new URLSearchParams({ path: localPath }).toString();
  if (threadId) {
    if (isCloudRelay) {
      return `/__cloud/threads/${encodeURIComponent(threadId)}/image?${query}`;
    }
    return `/api/v1/threads/${encodeURIComponent(threadId)}/host-files/content?${query}`;
  }
  return buildPluginMediaUrl(localPath, pluginId);
}

/**
 * Classify an anchor's href as an inline previewable image or video.
 */
export function classifyMediaUrl(
  rawHref: string,
  resolvedHref: string,
  threadId: string | null,
  pluginId: string,
  baseHref = "http://127.0.0.1/",
  isCloudRelay = false,
): MediaClassification | null {
  const trimmedRaw = rawHref.trim();
  const localRef = parseLocalReference(trimmedRaw, resolvedHref);

  if (localRef) {
    if (localRef.kind === "image") {
      return {
        kind: "image",
        src: buildHostImageUrl(threadId, localRef.path, pluginId, isCloudRelay),
        localPath: localRef.path,
        label: extractBasename(localRef.path),
        extension: localRef.extension,
      };
    }
    if (localRef.kind === "video") {
      return {
        kind: "video",
        src: buildPluginMediaUrl(localRef.path, pluginId),
        localPath: localRef.path,
        label: extractBasename(localRef.path),
        extension: localRef.extension,
      };
    }
    return null;
  }

  // Non-local URLs (http/https/blob/data)
  const candidate = resolvedHref || trimmedRaw;
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate, baseHref);
  } catch {
    return null;
  }

  const ext = extractExtension(safeDecodeURIComponent(parsed.pathname));
  if (IMAGE_EXTENSIONS.has(ext) && FETCHABLE_IMAGE_PROTOCOLS.has(parsed.protocol)) {
    return {
      kind: "image",
      src: parsed.href,
      localPath: null,
      label: extractBasename(parsed.pathname),
      extension: ext,
    };
  }
  if (VIDEO_EXTENSIONS.has(ext) && FETCHABLE_VIDEO_PROTOCOLS.has(parsed.protocol)) {
    return {
      kind: "video",
      src: parsed.href,
      localPath: null,
      label: extractBasename(parsed.pathname),
      extension: ext,
    };
  }

  return null;
}

/** Format a local path cleanly for display tooltips, including line range. */
export function formatLocalTooltip(ref: LocalReference): string {
  const lineSuffix =
    ref.line === null
      ? ""
      : ref.endLine !== null && ref.endLine > ref.line
        ? `:${ref.line}-${ref.endLine}`
        : `:${ref.line}`;
  const displayPath = ref.isWindows ? ref.path.replaceAll("/", "\\") : ref.path;
  return `${displayPath}${lineSuffix} — Click to open, Alt+Click to reveal, Right-click for preview & actions`;
}
