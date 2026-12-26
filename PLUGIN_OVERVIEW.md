Switch Cloudroom chrome and chat between Codex, Antigravity, and Claude from the thread header, with per-module controls in Settings.

## What you get

- Four selectable styles: Codex, Antigravity, Claude, and Cloudroom default, paired with Compact, Comfortable, and Spacious density modes.
- Full app UI theming controlled by a toggle: sidebar rows, menus, popovers, tooltips, buttons, inputs, tabs, switches, checkboxes, dialogs, command palette, banners, work rows, toasts, and scrollbars.
- System and open font stacks with Arabic RTL alignment, fixed RTL list markers, message action spacing, and Western 0-9 numerals, including editorial serif prose for Claude replies.
- Styled links plus cross-platform local file support for Windows drive paths, `file://` URLs, and absolute POSIX paths with `#L10-L20` and `:42:3` suffixes.
- Inline image thumbnails, multi-image grids, and a keyboard-accessible Lightbox with zoom, copy, download, and local reveal actions.
- Inline video preview cards backed by an authenticated local HTTP 206 byte-range endpoint for `.mp4`, `.webm`, `.mov`, `.m4v`, and `.ogv` files.
- Enhanced markdown tables with Copy MD, Copy CSV, and a sticky-header Expand modal.
- Original Web Audio API notification chimes (Codex ping, Codex classic, Antigravity cascade, Claude marimba) plus Studio custom samples for turn completion, attention requests, and failures, with volume, scope, duplicate OS-sound suppression, and test controls.
- Built-in Prompt Enhancer v2, Follow-ups v2, Ponytail engineering discipline (`full`), and **1-Click GitHub Auto-Update Bar** (`Update ready · Update now`) with optional non-destructive setup manifest sync.

## How it works

A lightweight content script synchronizes attributes onto the document root only when preferences change, and enhances chat media, local links, and tables without moving React nodes. The backend exposes local-only RPC and HTTP routes for preferences, safe file opening or revealing, and byte-range media streaming, while forwarding thread lifecycle events as realtime signals.

## Requirements

- Cloudroom 221.0 or newer and Plugin SDK 0.6.65 or newer.
- Local file opening and streaming operate on the machine running the Cloudroom server.
- No external services, accounts, or bundled third-party audio or font files are required.
