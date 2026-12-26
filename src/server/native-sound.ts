import { execFile } from "node:child_process";
import path from "node:path";

export type NativeSoundResult = {
  ok: boolean;
  source: "codex" | "windows" | "unsupported";
};

const WINDOWS_PLAY_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Play-SoundFile([string]$soundPath) {
  $player = New-Object System.Media.SoundPlayer $soundPath
  try { $player.Load(); $player.PlaySync() } finally { $player.Dispose() }
}
try {
  $package = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
  if ($package) {
    $codexWav = Join-Path $package.InstallLocation 'app\resources\codex-notification.wav'
    if (Test-Path -LiteralPath $codexWav) {
      Play-SoundFile $codexWav
      'Codex'
      return
    }
  }
} catch { }
Play-SoundFile (Join-Path $env:WINDIR 'Media\Windows Notify System Generic.wav')
'Windows'
`;

/**
 * Plays the locally installed OpenAI Codex notification WAV in place on Windows,
 * falling back to Microsoft's built-in Windows notification WAV.
 * Copies or bundles zero copyrighted audio files.
 */
export function playNativeCodexOrWindowsSound(
  platform: NodeJS.Platform = process.platform,
): Promise<NativeSoundResult> {
  if (platform !== "win32") {
    return Promise.resolve({ ok: false, source: "unsupported" });
  }

  const powershell = path.win32.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );

  return new Promise((resolve) => {
    execFile(
      powershell,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        WINDOWS_PLAY_SCRIPT,
      ],
      {
        shell: false,
        windowsHide: true,
        timeout: 5000,
      },
      (error, stdout) => {
        if (error) {
          resolve({ ok: false, source: "windows" });
          return;
        }
        const label = stdout.trim();
        resolve({
          ok: true,
          source: label === "Codex" ? "codex" : "windows",
        });
      },
    );
  });
}
