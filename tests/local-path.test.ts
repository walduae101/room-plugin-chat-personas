import { describe, expect, it } from "vitest";
import {
  MEDIA_MIME_TYPES,
  classifyMediaUrl,
  formatLocalTooltip,
  isSafeAbsoluteLocalPath,
  parseLocalReference,
} from "../src/shared/local-path";
import { classifyPatchLine, countPatchChanges } from "../src/shared/patch-utils";

describe("local-path", () => {
  it("parses Windows drive paths and line suffixes", () => {
    const ref = parseLocalReference("C:\\Users\\demo\\project\\app.ts:42:3");
    expect(ref).not.toBeNull();
    expect(ref?.path).toBe("C:/Users/demo/project/app.ts");
    expect(ref?.line).toBe(42);
    expect(ref?.isWindows).toBe(true);
    expect(ref?.isFileUrl).toBe(false);
    expect(formatLocalTooltip(ref!)).toContain("C:\\Users\\demo\\project\\app.ts:42");
  });

  it("parses Windows file:/// URLs with hash ranges and encoded Unicode", () => {
    const ref = parseLocalReference(
      "file:///C:/Users/demo/%D9%85%D9%84%D9%81/report.pdf#L10-L20",
    );
    expect(ref).not.toBeNull();
    expect(ref?.path).toBe("C:/Users/demo/ملف/report.pdf");
    expect(ref?.line).toBe(10);
    expect(ref?.endLine).toBe(20);
    expect(ref?.kind).toBe("document");
    expect(ref?.isWindows).toBe(true);
    expect(ref?.isFileUrl).toBe(true);
  });

  it("parses POSIX local paths and file://localhost URLs", () => {
    const posix = parseLocalReference("/Users/dev/demo.mp4");
    expect(posix?.path).toBe("/Users/dev/demo.mp4");
    expect(posix?.kind).toBe("video");
    expect(posix?.isWindows).toBe(false);

    const fileUrl = parseLocalReference("file://localhost/home/dev/shot.png");
    expect(fileUrl?.path).toBe("/home/dev/shot.png");
    expect(fileUrl?.kind).toBe("image");
  });

  it("rejects UNC paths, null bytes, non-localhost file hosts, and web routes", () => {
    expect(parseLocalReference("\\\\server\\share\\file.pdf")).toBeNull();
    expect(parseLocalReference("//server/share/file.pdf")).toBeNull();
    expect(parseLocalReference("C:\\Users\\demo\\bad\0.png")).toBeNull();
    expect(parseLocalReference("file://evil.example/C:/secret.pdf")).toBeNull();
    expect(parseLocalReference("/api/v1/threads/123")).toBeNull();
    expect(parseLocalReference("/assets/index.js")).toBeNull();
    expect(parseLocalReference("/threads/thr_abc")).toBeNull();
    expect(parseLocalReference("/plugins/foo")).toBeNull();
    expect(parseLocalReference("./relative/file.png")).toBeNull();
    expect(parseLocalReference("https://example.com/file.png")).toBeNull();

    expect(isSafeAbsoluteLocalPath("\\\\host\\share\\a.mp4")).toBe(false);
    expect(isSafeAbsoluteLocalPath("C:/a\0b.mp4")).toBe(false);
    expect(isSafeAbsoluteLocalPath("relative.mp4")).toBe(false);
    expect(isSafeAbsoluteLocalPath("C:/media/clip.mp4")).toBe(true);
  });

  it("classifies local images through host-files when threadId is present and videos through plugin media endpoint", () => {
    const img = classifyMediaUrl(
      "file:///C:/Users/demo/pic.png",
      "",
      "thr_1",
      "chat-personas",
    );
    expect(img).toEqual({
      kind: "image",
      src: "/api/v1/threads/thr_1/host-files/content?path=C%3A%2FUsers%2Fdemo%2Fpic.png",
      localPath: "C:/Users/demo/pic.png",
      label: "pic.png",
      extension: "png",
    });

    const imgNoThread = classifyMediaUrl(
      "C:\\Users\\demo\\pic.webp",
      "",
      null,
      "chat-personas",
    );
    expect(imgNoThread?.src).toBe(
      "/api/v1/plugins/chat-personas/http/media?path=C%3A%2FUsers%2Fdemo%2Fpic.webp",
    );

    const video = classifyMediaUrl(
      "C:\\Users\\demo\\clip.mp4",
      "",
      "thr_1",
      "chat-personas",
    );
    expect(video?.kind).toBe("video");
    expect(video?.src).toBe(
      "/api/v1/plugins/chat-personas/http/media?path=C%3A%2FUsers%2Fdemo%2Fclip.mp4",
    );

    const remoteVideo = classifyMediaUrl(
      "https://cdn.example.com/demo.webm?v=1",
      "https://cdn.example.com/demo.webm?v=1",
      "thr_1",
      "chat-personas",
    );
    expect(remoteVideo?.kind).toBe("video");
    expect(remoteVideo?.localPath).toBeNull();
    expect(remoteVideo?.label).toBe("demo.webm");

    expect(
      classifyMediaUrl("javascript:alert(1).png", "", "thr_1", "chat-personas"),
    ).toBeNull();
  });

  it("classifies .patch/.diff files, PDF/audio MIME types, and unified diff lines", () => {
    const patchRef = parseLocalReference("C:\\Users\\demo\\changes.patch");
    expect(patchRef?.kind).toBe("patch");
    const diffRef = parseLocalReference("/Users/dev/fix.diff");
    expect(diffRef?.kind).toBe("patch");

    expect(MEDIA_MIME_TYPES.pdf).toBe("application/pdf");
    expect(MEDIA_MIME_TYPES.mp3).toBe("audio/mpeg");
    expect(MEDIA_MIME_TYPES.wav).toBe("audio/wav");

    expect(classifyPatchLine("diff --git a/a.ts b/a.ts")).toBe("header");
    expect(classifyPatchLine("--- a/a.ts")).toBe("header");
    expect(classifyPatchLine("+++ b/a.ts")).toBe("header");
    expect(classifyPatchLine("@@ -1,2 +1,3 @@")).toBe("hunk");
    expect(classifyPatchLine("+const added = 1;")).toBe("added");
    expect(classifyPatchLine("-const old = 0;")).toBe("removed");
    expect(classifyPatchLine(" const keep = true;")).toBe("context");

    const sample = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,3 @@",
      " const keep = true;",
      "-const old = 0;",
      "+const added = 1;",
      "+const more = 2;",
    ].join("\n");
    expect(countPatchChanges(sample)).toEqual({ added: 2, removed: 1, files: 1 });
  });
});
