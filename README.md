# room-plugin-chat-personas

Cloudroom plugin for switching full app UI and chat between **Codex**, **Antigravity**, **Claude**, and **Cloudroom Default** without leaving Cloudroom or bundling copyrighted third-party media.

## Features

- **Full app UI and chat personas**: Switch between `Codex` (neutral monochrome chrome, pill buttons, 800px column, dotted links, flat hairline tables), `Antigravity` (IDE dark/light chrome, blue focus controls, 860px column, file chips, bordered hover tables), `Claude` (warm neutral stone surfaces, terracotta actions, editorial serif prose with sans/mono controls, 760px column, framed tables), and `Cloudroom` default.
- **All UI surfaces (`enableAppChrome`)**: Styles sidebar rows, menus, popovers, tooltips, typeahead menus, buttons, inputs, selects, tabs, switches, checkboxes, dialogs, command palette, approval and background banners, work rows, toasts, and scrollbars. Toggle full app UI on or off independently of chat styling.
- **Density and RTL typography**: `Compact`, `Comfortable`, and `Spacious` density presets using system and open fallback font stacks with Arabic RTL support, built-in `:dir(rtl)` list marker alignment, and Western `0-9` numerals.
- **Cross-platform local links**: Recognizes `file://` URLs, bare Windows drive paths (`C:\...`), and absolute POSIX paths (`/Users/...`, `/home/...`, `/tmp/...`) with line ranges (`#L10-L20`, `:42:3`). Plain click opens safe documents and folders; `Alt+Click` reveals any target in the OS file explorer.
- **Image preview and Lightbox**: Turns local and remote image links into thumbnails and responsive grids (2 to 4 tiles with overflow badge). Lightbox keyboard shortcuts: `Escape`, `ArrowLeft`, `ArrowRight`, `+`, `-`, `0`.
- **Video preview with HTTP 206 seeking**: Renders inline `<video controls preload="metadata">` cards for `.mp4`, `.webm`, `.mov`, `.m4v`, and `.ogv` links, backed by a local byte-range streaming endpoint (`/api/v1/plugins/chat-personas/http/media`), plus an expanded modal player.
- **Enhanced tables**: Hover or focus any markdown table to access `Copy MD`, `Copy CSV`, and `Expand` (sticky-header modal).
- **Synthesized notification sounds**: Original Web Audio API chimes for `done`, `attention`, and `error` events (`Codex ping`, `Codex classic`, `Antigravity cascade`, `Claude marimba`). No WAV or MP3 files are bundled.
- **Reduced motion and DOM safety**: Uses a single debounced `childList`-only `MutationObserver` that ignores plugin-owned nodes and never reparents React nodes. Honors `prefers-reduced-motion: reduce`.

## Security Model

- `POST /open-local` uses `auth: "local"`, rejects null bytes, UNC paths, and relative paths, evaluates `fs.realpath`, and never executes scripts, binaries, or app bundles. Only allowlisted document, archive, and media extensions or regular folders open; everything else is revealed in the file explorer. On Windows, paths are passed through an environment variable to `Start-Process -LiteralPath` rather than shell-interpolated.
- `GET /media` and `HEAD /media` use `auth: "local"`, resolve `fs.realpath`, restrict responses strictly to image and video extensions, add `X-Content-Type-Options: nosniff`, and apply `Content-Security-Policy: sandbox; default-src 'none'` on SVG responses.

## Install

### Direct Install in Cloudroom Desktop (Recommended)

1. Open **Plugins** in Cloudroom Desktop.
2. Click the download icon (**Install plugin from a link**).
3. Paste:
   ```text
   https://github.com/walduae101/room-plugin-chat-personas
   ```
4. Click **Install**.

### Install via CLI (Recommended Semver Release Tracking)

```sh
room-cli plugin install git:https://github.com/walduae101/room-plugin-chat-personas.git@semver:^1.0.0 --yes
```

### Local Development Install

```sh
room-cli plugin install ./room-plugin-chat-personas
```

## 1-Click Auto-Update Bar & Setup Sync

Checks installed plugins for compatible GitHub/npm updates every 30 minutes, and optionally the setup file at an address you enter in its settings. When an update is ready, a compact top pill appears (**`Update ready · Running agents resume automatically. [Update now]`**), applying updates in-place without uninstalling plugins or losing settings/data.

If you have overlapping plugins enabled (`beautiful-chat`, `image-preview`, `clickable-local-link`, or `followups`), disable or remove them while using Chat Personas to prevent duplicate CSS or preview layers.

## Good to know

- **Enter improves a message first.** In the `Auto` mode of the Prompt Enhancer, Enter rewrites a message of three words or more and shows it to you. Press Enter again to send it, or Ctrl+Enter to send your own words. Set the mode to `Manual` or `Off` to stop this.
- **A short rule for the agents.** The Ponytail setting (`Full` by default) tells agents to make the smallest complete change. The plugin also writes this mode to the settings file of the separate Ponytail tool (`%APPDATA%\ponytail\config.json` on Windows). `Off` stops the rule.

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
```

## License

MIT — see [LICENSE](./LICENSE) and [ASSET_SOURCES.json](./ASSET_SOURCES.json).
