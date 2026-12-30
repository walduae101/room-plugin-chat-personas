# Changelog

## 1.1.0 — 2026-12-30

- Works with [Executive Center](https://github.com/walduae101/room-plugin-executive-center), the new name of our Command Center: its row at the top of the sidebar, and no guessed follow-ups in its chats, because its managers propose the next step themselves. Chats and boards with the old name keep working.
- The row in the sidebar shows the name that the plugin gives itself.
- The introduction now says what Enter does in the Auto mode of the Prompt Enhancer, and what the Ponytail setting changes.

## 1.0.0 — 2026-12-26

- Public GitHub release (`https://github.com/walduae101/room-plugin-chat-personas`).
- Added **1-Click Auto-Update Bar (`UpdateReadyBar`)**:
  - Background `room.background.schedule` every 30 minutes + startup check + manual **Check for updates** control in Settings.
  - Detects compatible GitHub/npm plugin updates via `room.sdk.plugins.checkUpdates()` and optional `setup-manifest.json` `packVersion` updates.
  - Updates plugins in-place via `room.sdk.plugins.applyUpdate()` (always updating `chat-personas` last) and applies safe non-destructive settings deltas without touching accounts, projects, threads, or databases.
  - Shared `window.__ccCpUpdateBarOwner` guard prevents duplicate update pills when paired with `command-center`.
- Includes full Codex / Antigravity / Claude UI & chat personas, redesigned sidebar navigation, font scalers (`chat`/`code`/`sidebar`/`UI scale`), inline image/video/PDF/patch/diff/folder previews, enhanced tables, built-in **Prompt Enhancer v2**, built-in **Follow-ups v2**, built-in **Ponytail (`full`)**, and **Studio Awareness Sounds** with duplicate Windows OS chime suppression.
- Sanitized test fixtures (`C:/Users/demo/...`) for clean public publishing.
