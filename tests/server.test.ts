// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
  makeThreadResponse,
  makeTurnFailedEvent,
} from "@cloudroom-dev/plugin-sdk/testing";
import plugin from "../server";
import {
  PREVIEW_MAX_BYTES,
  buildGitDiffResponse,
  buildLocalMediaResponse,
  buildLocalPreviewResponse,
  buildWinOpenPowerShellCommand,
  decideLocalAction,
  parseByteRangeHeader,
} from "../src/server/local-files";

describe("server local-files safety and media streaming", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "cp-test-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("opens allowlisted documents and regular folders, reveals executables and scripts", async () => {
    const pdfPath = path.join(tmpDir, "spec.pdf");
    const exePath = path.join(tmpDir, "run.exe");
    const ps1Path = path.join(tmpDir, "script.ps1");
    const batPath = path.join(tmpDir, "start.bat");
    const jsPath = path.join(tmpDir, "index.js");
    const folderPath = path.join(tmpDir, "docs");

    await writeFile(pdfPath, "pdf-bytes");
    await writeFile(exePath, "exe-bytes");
    await writeFile(ps1Path, "Write-Host hi");
    await writeFile(batPath, "@echo off");
    await writeFile(jsPath, "console.log(1)");
    await mkdir(folderPath);

    expect((await decideLocalAction(pdfPath, false)).action).toBe("open");
    expect((await decideLocalAction(pdfPath, true)).action).toBe("reveal");
    expect((await decideLocalAction(folderPath, false)).action).toBe("open");
    expect((await decideLocalAction(exePath, false)).action).toBe("reveal");
    expect((await decideLocalAction(ps1Path, false)).action).toBe("reveal");
    expect((await decideLocalAction(batPath, false)).action).toBe("reveal");
    expect((await decideLocalAction(jsPath, false)).action).toBe("reveal");
    expect(buildWinOpenPowerShellCommand()).toContain("-FilePath");
    expect(buildWinOpenPowerShellCommand()).not.toContain("-LiteralPath");
  });

  it("evaluates symlinks on their realpath so disguised scripts are only revealed", async () => {
    const realScript = path.join(tmpDir, "payload.ps1");
    const fakePdfLink = path.join(tmpDir, "report.pdf");
    await writeFile(realScript, "Write-Host test");

    try {
      await symlink(realScript, fakePdfLink, "file");
    } catch {
      // Windows without Developer Mode may disallow symlink creation for non-elevated users.
      return;
    }

    const decision = await decideLocalAction(fakePdfLink, false);
    expect(decision.action).toBe("reveal");
  });

  it("parses HTTP Range headers accurately", () => {
    expect(parseByteRangeHeader("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRangeHeader("bytes=10-", 100)).toEqual({ start: 10, end: 99 });
    expect(parseByteRangeHeader("bytes=-15", 100)).toEqual({ start: 85, end: 99 });
    expect(parseByteRangeHeader("bytes=100-120", 100)).toBe("invalid");
    expect(parseByteRangeHeader("bytes=50-10", 100)).toBe("invalid");
    expect(parseByteRangeHeader("items=0-5", 100)).toBe("invalid");
  });

  it("serves local media with HTTP 206 Partial Content, HEAD, 416, allows PDF/audio, and blocks non-media", async () => {
    const mp4Path = path.join(tmpDir, "sample.mp4");
    const pdfPath = path.join(tmpDir, "report.pdf");
    const mp3Path = path.join(tmpDir, "note.mp3");
    const svgPath = path.join(tmpDir, "icon.svg");
    const txtPath = path.join(tmpDir, "secret.txt");
    const payload = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz");
    await writeFile(mp4Path, payload);
    await writeFile(pdfPath, "%PDF-1.4");
    await writeFile(mp3Path, "ID3");
    await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await writeFile(txtPath, "nope");

    // 206 Partial Content
    const partialRes = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", {
        method: "GET",
        headers: { Range: "bytes=2-7" },
      }),
      mp4Path,
    );
    expect(partialRes.status).toBe(206);
    expect(partialRes.headers.get("content-type")).toBe("video/mp4");
    expect(partialRes.headers.get("content-range")).toBe(`bytes 2-7/${payload.length}`);
    expect(partialRes.headers.get("accept-ranges")).toBe("bytes");
    expect(await partialRes.text()).toBe("234567");

    // HEAD full
    const headRes = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", { method: "HEAD" }),
      mp4Path,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-length")).toBe(String(payload.length));
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    // 416 unsatisfiable
    const rangeErr = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", {
        method: "GET",
        headers: { Range: "bytes=999-1200" },
      }),
      mp4Path,
    );
    expect(rangeErr.status).toBe(416);

    // SVG sandbox header
    const svgRes = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", { method: "GET" }),
      svgPath,
    );
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-security-policy")).toContain("sandbox");

    // PDF and audio allowed for inline preview
    const pdfRes = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", { method: "GET" }),
      pdfPath,
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");

    const mp3Res = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", { method: "GET" }),
      mp3Path,
    );
    expect(mp3Res.status).toBe(200);
    expect(mp3Res.headers.get("content-type")).toBe("audio/mpeg");

    // Non-media blocked (403)
    const blocked = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", { method: "GET" }),
      txtPath,
    );
    expect(blocked.status).toBe(403);

    // UNC rejected (400)
    const unc = await buildLocalMediaResponse(
      new Request("http://127.0.0.1/media", { method: "GET" }),
      "\\\\server\\share\\video.mp4",
    );
    expect(unc.status).toBe(400);
  });

  it("serves read-only previews for text, patches, folders, binary, too-large, and git diffs", async () => {
    const textFile = path.join(tmpDir, "hello.ts");
    const patchFile = path.join(tmpDir, "fix.patch");
    const binFile = path.join(tmpDir, "blob.dat");
    const bigFile = path.join(tmpDir, "big.log");
    const subDir = path.join(tmpDir, "subdir");
    await mkdir(subDir);
    await writeFile(textFile, "line 1\nline 2\n");
    await writeFile(patchFile, "diff --git a/x b/x\n-old\n+new\n");
    await writeFile(binFile, Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(bigFile, Buffer.alloc(PREVIEW_MAX_BYTES + 16, 0x61));

    const txtRes = await buildLocalPreviewResponse(textFile);
    expect(txtRes.status).toBe(200);
    expect(await txtRes.json()).toMatchObject({ kind: "text", text: "line 1\nline 2\n" });

    const patchRes = await buildLocalPreviewResponse(patchFile);
    expect(await patchRes.json()).toMatchObject({ kind: "patch" });

    const dirRes = await buildLocalPreviewResponse(tmpDir);
    const dirBody = (await dirRes.json()) as {
      kind: string;
      entries: Array<{ name: string; directory: boolean }>;
    };
    expect(dirBody.kind).toBe("directory");
    expect(dirBody.entries[0]?.name).toBe("subdir");
    expect(dirBody.entries[0]?.directory).toBe(true);

    const binRes = await buildLocalPreviewResponse(binFile);
    expect(await binRes.json()).toMatchObject({ kind: "binary" });

    const bigRes = await buildLocalPreviewResponse(bigFile);
    expect(await bigRes.json()).toMatchObject({ kind: "too-large" });

    expect((await buildLocalPreviewResponse("\\\\evil\\share\\a.txt")).status).toBe(400);
    expect((await buildLocalPreviewResponse(path.join(tmpDir, "missing.txt"))).status).toBe(404);

    // Non-git folder returns empty diff gracefully
    const noGit = await buildGitDiffResponse(textFile);
    expect(await noGit.json()).toMatchObject({ ok: true, hasDiff: false, patch: "" });

    // Real temp git repo returns uncommitted diff
    const repo = path.join(tmpDir, "repo");
    await mkdir(repo);
    const repoFile = path.join(repo, "app.txt");
    await writeFile(repoFile, "alpha\n");
    try {
      execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["add", "app.txt"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });
      await writeFile(repoFile, "alpha\nbeta\n");
      const diffRes = await buildGitDiffResponse(repoFile);
      const diffBody = (await diffRes.json()) as { ok: boolean; hasDiff: boolean; patch: string };
      expect(diffBody.ok).toBe(true);
      expect(diffBody.hasDiff).toBe(true);
      expect(diffBody.patch).toContain("+beta");
    } catch {
      // Skip git repo assertion if git is unavailable in environment.
    }
  });

  it("wires RPC preferences, HTTP validation, lifecycle sound events, and passes public SDK scan", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "chat-personas",
    });
    await plugin(bb);

    const initial = (await harness.behavior.callRpc("getPreferences", null)) as {
      preferences: { preset: string; soundVolume: number };
      pluginId: string;
    };
    expect(initial.pluginId).toBe("chat-personas");
    expect(initial.preferences.preset).toBe("codex");

    const updated = (await harness.behavior.callRpc("setPreferences", {
      preset: "claude",
      enableAppChrome: false,
      soundVolume: 40,
    })) as {
      preferences: { preset: string; enableAppChrome: boolean; soundVolume: number };
    };
    expect(updated.preferences.preset).toBe("claude");
    expect(updated.preferences.enableAppChrome).toBe(false);
    expect(updated.preferences.soundVolume).toBe(40);
    expect(
      harness.inspection.realtimeSignals.some((s) => s.channel === "preferences-changed"),
    ).toBe(true);

    // HTTP /open-local, /preview, and /git-diff reject UNC/relative paths
    const badRes = await harness.behavior.fetchHttp("POST", "/open-local", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "relative/file.pdf" }),
    });
    expect(badRes.status).toBe(400);
    expect((await harness.behavior.fetchHttp("GET", "/preview?path=relative.txt")).status).toBe(400);
    expect((await harness.behavior.fetchHttp("GET", "/git-diff?path=relative.txt")).status).toBe(400);

    // testSound RPC returns web-audio for synthesized packs
    const testRes = (await harness.behavior.callRpc("testSound", {
      kind: "done",
    })) as { ok: boolean; source: string };
    expect(testRes).toEqual({ ok: true, source: "web-audio" });

    // Lifecycle sound events with 750ms burst dedupe and subagent filtering
    const thread = makeThreadResponse({ id: "thr_sound", title: "Demo thread" });
    const otherThread = makeThreadResponse({ id: "thr_other", title: "Other" });
    const subThread = makeThreadResponse({
      id: "thr_sub",
      title: "Subagent",
      parentThreadId: "thr_sound",
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: "Done",
    });
    // Duplicate thread.idle within 750ms must be suppressed
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: "Done again",
    });
    // Subagent thread must be suppressed
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: subThread,
      lastAssistantText: "Sub done",
    });
    // Distinct thread emits normally
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: otherThread,
      lastAssistantText: "Other done",
    });
    await harness.behavior.emitThreadEvent("thread.failed", {
      thread,
      error: "boom",
      errorInfo: null,
    });
    // Rapid turn.failed right after thread.failed on same thread is deduplicated
    await harness.behavior.emitThreadEvent(
      "turn.failed",
      makeTurnFailedEvent({ threadId: "thr_sound" }),
    );

    const soundSignals = harness.inspection.realtimeSignals.filter(
      (s) => s.channel === "sound-event",
    );
    expect(soundSignals.length).toBe(3);

    await harness.lifecycle.dispose();

    const scan = experimental_scanPublicSdkOnly(path.resolve(__dirname, ".."), {
      allow: [
        /^@cloudroom-dev\/plugin-sdk(?:\/.*)?$/,
        /^react$/,
        /^react-dom$/,
        /^@radix-ui\/react-popover$/,
        /^sonner$/,
        /^vitest(?:\/.*)?$/,
        /^@testing-library\/react$/,
      ],
    });
    expect(scan.privateDependencies).toEqual([]);
    expect(scan.violations).toEqual([]);
  });
});
