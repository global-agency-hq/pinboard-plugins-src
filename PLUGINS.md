# Pinboard — Plugin Development Guide

This is the developer guide for **distributable plugins** — widgets
that ship as standalone ZIP archives and are installed at runtime via
the Pinboard control panel or `POST /plugins/install`. They live in
this repo; the Pinboard app binary itself doesn't include any of them.

Each plugin is a folder with an HTML entry point + a small JSON
manifest. Loaded through the same `/w/<name>/...` runtime as
**bundled widgets** (which live in the Pinboard app repo under
`widgets/`, baked into the `.exe`), and use the same `widgetAPI`.
The only difference is **where the files live on disk**:

| Kind | Where it lives | Shipped how |
|---|---|---|
| **Bundled widget** | `pinboard-app-src/widgets/<name>/` | Inside the Pinboard `.exe` |
| **Plugin** *(this repo)* | `plugins/<name>/` → `dist/plugins/<name>.zip` | Standalone ZIP, sideloaded by users (or preinstalled by an app build) |

This guide shows you how to write, test, and ship a plugin. **No new
build tooling, no bundler, no JS framework required** — just HTML, CSS,
and vanilla JS.

> **Licensing note for plugin authors.** The Pinboard host application
> is published under a source-available licence
> ([Pinboard SAL v1.1](https://github.com/global-agency-hq/pinboard-app-src/blob/main/LICENSE))
> that allows unmodified redistribution but reserves the "Pinboard"
> trademark and forbids shipping modified versions. Crucially, it
> **explicitly carves out plugins**: a plugin you write against this
> API is NOT a derivative work of Pinboard, even when it's loaded and
> executed by Pinboard at runtime. You are free to ship your plugin
> under any licence (MIT, GPL, commercial, closed-source — your call)
> and to sell it. See [README §License](README.md#license) for the
> full picture.

---

## 1. Anatomy of a widget

```
plugins/my-widget/
├── widget.json         (required)   — manifest
├── index.html          (required)   — the rendered widget
├── service.js          (optional)   — Node-side micro-service
├── configurator.html   (optional)   — visual setup UI
└── any other static asset (images, fonts, …)
```

> **Shipping several widgets in one install?**
> Pinboard supports **multi-widget packs** — one ZIP that installs N
> widgets in one transaction. The plugin folder gets a `widgets: [...]`
> entry in its manifest and one sub-folder per widget. See
> [§3 Multi-widget plugin packs](#3-multi-widget-plugin-packs).

### `widget.json`

```json
{
  "name":        "my-widget",
  "displayName": "My Widget",
  "description": "What it does, one sentence.",
  "version":     "1.0.0",
  "author":      "Your Name",
  "defaults":    {
    "width":  420,
    "height": 240,
    "backdropOpacity": 0
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `name` | ✅ | URL slug. `/^[a-z0-9][a-z0-9_-]{0,63}$/`. Must match the folder name. |
| `displayName` | ✅ | Shown in `+ Add widget`, plugin list, edit panel. |
| `description` | recommended | One-sentence summary. Markdown not rendered. |
| `version` | recommended | semver. Surfaces as a pill in the Plugins panel. |
| `author` | optional | Free-form. |
| `defaults.width` / `defaults.height` | recommended | Default window size when added. |
| `defaults.backdropOpacity` | optional | 0..1. Set to `1.0` for card-style widgets that want a solid background out of the box. |

### `index.html`

The entry point. Standard HTML page. A few Pinboard-specific knobs:

```html
<body data-design-width="420" data-design-height="240">
  <!-- your widget content here -->
</body>
```

- **`data-design-*`** opt in to auto-scaling: the widget renders at its
  design size and then `transform: scale()` fits the actual window.
  Drop these attributes for table/list widgets that should reflow.
- The page runs with `nodeIntegration: false` and `contextIsolation: true`.
  All Pinboard interop happens through `window.widgetAPI` (see §4).
- **Style with CSS theme variables** (`--theme-fg`, `--theme-bg-rgb`,
  `--theme-border`, `--theme-ok/warn/err`, `--backdrop-alpha`), not
  hardcoded hex. The user can toggle each widget between **dark** and
  **light** themes from the control panel, and the host pushes new
  values into your page on the fly — hex won't flip, the variables
  will. Full table in the app repo's [`widgets/README.md`](https://github.com/global-agency-hq/pinboard-app-src/blob/main/widgets/README.md#theme-support-use-css-variables-not-hex).

---

## 2. Quick start

```bash
# 1. Scaffold a new plugin
mkdir plugins/hello
cat > plugins/hello/widget.json <<'EOF'
{
  "name": "hello",
  "displayName": "Hello",
  "description": "Minimal example",
  "version": "1.0.0",
  "defaults": { "width": 280, "height": 100 }
}
EOF
cat > plugins/hello/index.html <<'EOF'
<!doctype html>
<html><head><meta charset="utf-8" /><title>Hello</title>
<style>
  html, body { margin: 0; height: 100%; background: transparent;
               color: var(--theme-fg, #fff);
               font: 600 32px/1 "Segoe UI", system-ui, sans-serif;
               display: flex; align-items: center; justify-content: center; }
</style></head>
<body data-design-width="280" data-design-height="100">
  Hello, Pinboard.
</body></html>
EOF

# 2. Run the app and sideload during development:
#    npm start                       (in another terminal)
#    open http://127.0.0.1:7777      → Plugins → drag a .zip here
# OR symlink for live editing:
mklink /D %APPDATA%\Pinboard\plugins\hello %CD%\plugins\hello   # Windows
ln -s "$PWD/plugins/hello" "$HOME/Library/Application Support/Pinboard/plugins/hello"  # macOS

# 3. Build the distributable ZIP
npm run build:plugins
# → dist/plugins/hello.zip
```

---

## 3. Multi-widget plugin packs

A **pack** is one ZIP that installs N widgets in a single, atomic
operation. Use it when several widgets are designed to work together
(e.g. `trading-sessions` + `exchange-time` as a
"Trading Pack") or when you simply want one click instead of two.

After install, sub-widgets are **first-class plugins** — they appear
individually in the Plugins panel, can be uninstalled independently,
and behave exactly like widgets that were installed singly. The pack
is purely an install-time grouping; nothing about the pack survives
once extraction completes.

### Folder layout

```
plugins/trading-pack/
├── widget.json                ← pack manifest (has `widgets: [...]`)
│                                 NO index.html at this level
├── trading-sessions/
│   ├── widget.json
│   └── index.html
└── exchange-time/
    ├── widget.json
    ├── index.html
    └── service.js
```

The pack folder is **just a directory with sub-folders**, each sub-folder
being a complete single-widget tree (same rules as §1). The pack
manifest tells the installer which sub-folders to extract:

```jsonc
// plugins/trading-pack/widget.json
{
  "name":        "trading-pack",
  "displayName": "Trading Pack",
  "description": "Trading Sessions + exchange-time bundled",
  "version":     "1.0.0",
  "author":      "Global Agency",
  "widgets": [
    { "dir": "trading-sessions" },
    { "dir": "exchange-time" }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `name` | ✅ | Pack slug. Used as ZIP filename. Same regex as single widgets. |
| `displayName` | recommended | Shown in install toasts. |
| `description`, `version`, `author` | optional | Surface metadata. |
| `widgets` | ✅ | Non-empty array. Each entry is `{ "dir": "<sub-folder>" }`. |

The pack folder MUST NOT contain a root `index.html` — its presence
would make the manifest ambiguous (single widget vs pack signal).
The build script refuses such folders.

### What you can put inside a pack

Anything you can put in a regular plugin. **Each sub-widget independently** can have:
- a `widget.json` with full settings schema (boolean / select / chips / …)
- its own `index.html` + assets
- its own `service.js` (mounted at `/w/<sub-slug>/api/*`)
- its own `configurator.html`

So a pack can ship **multiple services**, **multiple settings schemas**,
**multiple configurators** — each scoped to its sub-widget. The
install hot-loads every new `service.js` automatically.

### Install semantics

Pack install is **all-or-nothing**:

1. The installer first walks the entire pack and validates every sub-widget
   (manifest parses, slug valid, `index.html` present, no collision with
   bundled widgets, no duplicate slug within the pack).
2. If any check fails — **nothing** is extracted to `<userData>/plugins/`,
   and the user sees the failure message.
3. If everything validates, each sub-widget is extracted into its own
   staging dir, then all of them are renamed into place. A failure
   half-way through extraction cleans up every staging dir before
   re-throwing.

This means a user never ends up with a partial pack on disk.

### Building a pack

`npm run build:plugins` detects packs automatically — any folder under
`plugins/` whose `widget.json` contains `widgets: [...]` is built
as a pack instead of a single widget. The output is one ZIP named
after the pack:

```
$ npm run build:plugins

Building plugins → dist/plugins/
  ✓ trading-pack.zip   18.0 KB  (6 files)  — pack of 2 (trading-sessions, exchange-time)
  ✓ hello.zip           1.2 KB  (2 files)  — Hello widget
```

To build only specific packs/plugins: `node scripts/build-plugins.js trading-pack`.

### Distribution / install for end users

Identical to single-widget plugins — drag the ZIP onto the **Plugins**
panel in the control panel, or `POST /plugins/install` with the raw
bytes. The toast reports how many widgets landed:

```
installed pack Trading Pack: 2 widgets (trading-sessions, exchange-time)
```

### Pack + preinstalled (bundled) builds

Packs play naturally with the bundled-build pipeline (§10). The
preinstalled-plugin seeder keys its idempotence marker on the ZIP
filename, so:

| Situation | Seeder behaviour |
|---|---|
| First launch, `trading-pack.zip` is preinstalled | Whole pack seeds → 2 sub-widgets installed once. |
| User uninstalls 1 of the 2 sub-widgets | Marker for `trading-pack` persists → next launch does NOT re-seed any of them, deletion sticks. |
| You ship `trading-pack` v2 with the same name | No re-seed (marker present). To push updates, give the user the new ZIP to drop on the Plugins panel manually, or rename the pack (`trading-pack-v2`) so a fresh marker triggers seeding. |

### When to choose a pack vs N single plugins

| Choose pack if… | Choose N single ZIPs if… |
|---|---|
| Widgets are co-designed and you want one install gesture | Widgets are independent, users may want a subset |
| You want atomic "all 3 or none" semantics on first install | Partial install is acceptable |
| You want one entry in your release-notes / store listing | You want per-widget release notes |

---

## 4. `window.widgetAPI` — what your `index.html` can call

Available in every widget page. Returns Promises.

| Method | Returns | Purpose |
|---|---|---|
| `getNtpTime()` | `number` | App-wide NTP-corrected `Date.now()` (ms since epoch). |
| `getNtpOffset()` | `number` | Just the offset (target ± current clock, ms). |
| `getNtpStatus()` | `{ offset, lastSync, lastServer, servers }` | Full NTP status block. |
| `getSettings()` | `object` | Per-instance settings (edited from control-panel). |
| `onSettings(fn)` | — | Subscribe to live updates when the user edits settings. |
| `openExternalUrl(url)` | `bool` | Open an `http(s)://` URL in the system browser. |

### CSS variables injected by preload

Every widget page gets these on `<html>`:

```css
--theme-fg          /* #fff or #000   — primary text */
--theme-bg          /* #000 or #fff   — solid bg colour */
--theme-bg-rgb      /* "0, 0, 0"      — bg as RGB triplet for rgba() */
--theme-fg-rgb      /* "255, 255, 255"— fg as RGB triplet */
--theme-dim         /* rgba(., 0.55)  — muted text */
--theme-border      /* rgba(., 0.18)  — subtle borders */
--theme-ok / warn / err   /* status colours */
--backdrop-alpha    /* 0..1           — driven by +/- in edit bar */
```

The user can flip the **theme** (dark / light) and the **backdrop
opacity** per-widget from the control panel. Style with the vars and
your widget adapts for free:

```css
body         { color: var(--theme-fg); }
.card        { background: rgba(var(--theme-bg-rgb), var(--backdrop-alpha, 0)); }
.muted       { color: var(--theme-dim); }
.danger      { color: var(--theme-err); }
```

`<html>` also carries `class="theme-dark"` or `class="theme-light"` if
you need per-theme overrides.

---

## 5. Per-widget settings (control-panel form)

Settings are edited **only from the control panel**, never from inside
the widget. The flow:

1. User clicks ✎ edit on the widget row → form expands
2. Control panel reads the `settings` block from your `widget.json` and
   renders the appropriate inputs
3. Save → `PATCH /widgets/:id` with `settings: { ... }` → widget-manager
   pushes `widget:state` over IPC → preload fires `widgetAPI.onSettings`

You **don't write any panel JavaScript** — declare the form in
`widget.json` and the generic renderer in `src/control-panel.html` does
the rest. Add a `settings` block alongside `defaults`:

```json
{
  "name": "my-widget",
  "displayName": "My widget",
  "defaults": { "width": 400, "height": 200 },
  "settings": {
    "title": "My widget settings",
    "help":  "Optional plain-text help displayed under the form.",
    "fields": [
      { "name": "target", "type": "text", "label": "Greeting target", "default": "world" },
      { "name": "loud",   "type": "boolean", "label": "Shout it",       "default": false }
    ]
  }
}
```

### Supported field types

| `type`         | UI                       | Stored as     | Extra schema keys                              |
|----------------|--------------------------|---------------|------------------------------------------------|
| `boolean`      | Checkbox                 | `bool`        | `default`                                      |
| `number`       | `<input type="number">`  | `number`      | `default`, `min`, `max`                        |
| `text`         | `<input type="text">`    | `string`      | `default`                                      |
| `select`       | `<select>`               | `string`      | `default`, `options: [{value,label}]`          |
| `chips`        | Multi-select pill row    | `array`       | `default: []`, `options: [...]`, `valueType: "string"\|"number"` (chip values are coerced; default `"string"`) |
| `session-list` | Trading-session row UI   | `array<obj>`  | `default: [{name,color,start,end,days:[0..6]}]` (`days` = UTC weekday indices, 0=Sun…6=Sat) |

If a field type your widget needs isn't here, add a new branch to
`renderSchemaField` / `collectWidgetSettings` in
[`src/control-panel.html`](src/control-panel.html) — keep the schema
declared in `widget.json` so all widgets stay data-driven.

### Reading settings inside your widget

```js
function applySettings(s) {
  document.getElementById('greeting').textContent =
    (s.loud ? 'HELLO, ' : 'Hello, ') + (s.target || 'world');
}
if (window.widgetAPI) {
  window.widgetAPI.getSettings().then(applySettings).catch(() => applySettings({}));
  window.widgetAPI.onSettings(applySettings);
}
```

---

## 6. `service.js` — optional Node-side micro-service

If your widget needs to fetch data, hit external APIs, or expose
HTTP endpoints, ship a `service.js`. The runtime loads it once at app
startup and routes `/w/<name>/api/<...>` to it.

```js
// service.js
const https = require('https');

module.exports = (ctx) => {
  // ctx = { name, dir, dataDir, log, getNtpOffset }
  //   dir       — absolute path to this widget's folder
  //   dataDir   — <userData>/widget-data/<name>/ (persistent, yours)
  //   log(...)  — prefixed console.log
  //   getNtpOffset() — current NTP offset in ms

  let cache = null;

  async function refresh() {
    // …fetch something…
    cache = { at: Date.now(), data: 'whatever' };
  }
  refresh();
  setInterval(refresh, 60_000);

  return {
    routes: {
      // GET /w/<name>/api/info
      'GET /info': async ({ query }) => ({
        json: { cache, query },
      }),
      // POST /w/<name>/api/refresh
      'POST /refresh': async () => {
        await refresh();
        return { json: { ok: true } };
      },
    },
  };
};
```

Handler signature: `async ({ method, query, body, headers }) => responseSpec`.

Response spec shapes:
- `{ json: any }`  → 200 application/json
- `{ body: string|Buffer, contentType: '…' }` → arbitrary
- `{ status: 4xx|5xx, json: { error } }`

From the widget:

```js
const r = await fetch('/w/my-widget/api/info?since=' + Date.now());
const data = await r.json();
```

> ⚠️ Service `.js` is loaded **at app startup**. Installing a plugin
> with a new service.js → restart Pinboard to pick it up. (Hot reload
> on the roadmap.)

---

## 7. `configurator.html` — optional visual setup

If your widget needs more than the inline settings form — e.g.,
freeform text/JSON, multi-step wizard — ship a `configurator.html`.
The control-panel's `+ Add widget` menu opens it in a modal iframe.

Mandatory protocol: postMessage to parent on submit/cancel.

```html
<button onclick="submit()">Create</button>
<script>
  function submit() {
    window.parent.postMessage({
      type: 'configurator-submit',
      config: {
        name: 'My instance',
        url:  location.origin + '/w/my-widget',
        x: 100, y: 100, width: 420, height: 240,
        alwaysOnTop: true,
        settings: { /* … */ },
      },
    }, '*');
  }
  function cancel() {
    window.parent.postMessage({ type: 'configurator-cancel' }, '*');
  }
</script>
```

See `widgets/countdown/configurator.html` for a fuller example.

---

## 8. Testing locally

### Option A — symlink (recommended for active development)

Symlink your plugin source into the runtime plugins folder:

```powershell
# Windows (PowerShell as admin, or enable Developer Mode)
mklink /D "$env:APPDATA\Pinboard\plugins\my-widget" "$PWD\plugins\my-widget"
```

```bash
# macOS
ln -s "$PWD/plugins/my-widget" "$HOME/Library/Application Support/Pinboard/plugins/my-widget"

# Linux
ln -s "$PWD/plugins/my-widget" "$HOME/.config/Pinboard/plugins/my-widget"
```

Now `npm start`, add the widget from `+ Add widget`. **Edit, save, ⟳
in edit bar** — changes hot-reload (no app restart unless you touched
`service.js`).

### Option B — sideload the ZIP

`npm run build:plugins` → drag `dist/plugins/my-widget.zip` into the
**Plugins** panel in control-panel. The installer extracts to
`<userData>/plugins/my-widget/` and the widget shows up in `+ Add
widget` immediately.

### Option C — bundle in dev

If you're hacking on a widget that ships as bundled (e.g., `clock`),
just edit it in `widgets/<name>/` and `⟳`. Same hot-reload.

---

## 9. Deploying — ship a plugin

```bash
npm run build:plugins                 # builds every folder in plugins/
npm run build:plugins my-widget       # builds one
```

Output: `dist/plugins/<name>.zip`. The file is a standards-compliant
ZIP with `widget.json` + `index.html` (+ optional `service.js`,
`configurator.html`, assets) at the root.

End users install it by dragging the ZIP onto the **Plugins** panel
in the control panel. Files extract into
`<userData>/plugins/<name>/` and survive Pinboard app updates.

To uninstall: red trash icon in the Plugins panel.

A future "plugin store" can serve these ZIPs over HTTP and install
them via `POST /plugins/install` with the same byte format.

---

## 10. Preinstalled plugins — ship a "batteries-included" build

Pinboard can ship `.exe`s with your plugins **already installed** —
useful when distributing to non-technical users who shouldn't have to
sideload anything. The host bakes each `plugins/*` folder into the
installer as a ZIP and seeds it into `<userData>/plugins/` on first
launch.

```bash
npm run dist:bundled               # both portable + installer with plugins
npm run dist:portable:bundled      # just portable
npm run dist:installer:bundled     # just NSIS
```

…or double-click `scripts/build-portable-bundled.cmd` /
`build-installer-bundled.cmd` / `build-all-bundled.cmd`. The plain
non-`:bundled` commands produce clean builds with no preinstalled
plugins.

### Pipeline

```
plugins/<name>/                        ← your source
        │
        │  npm run build:plugins
        ▼
dist/plugins/<name>.zip                    ← reproducible artifact
        │
        │  npm run stage:preinstalled
        ▼
build-resources/preinstalled-plugins/      ← electron-builder picks
        │       <name>.zip                   these up
        │
        │  electron-builder
        ▼
resources/preinstalled-plugins/<name>.zip  ← inside the packaged .exe
        │
        │  first launch: plugins.seedPreinstalled()
        ▼
<userData>/plugins/<name>/                 ← installed for the user
<userData>/plugins/.seeded/<name>          ← idempotence marker
```

`dist:bundled` runs the whole chain top-to-bottom; `dist` (plain) only
runs the last electron-builder step against an emptied staging dir.

### Seeding behaviour

The seeder is **idempotent** and respects user choice:

| Situation | What happens on next launch |
|---|---|
| Fresh install | Every preinstalled plugin is installed once. |
| User uninstalls one via the control panel | Marker keeps it gone — stays uninstalled. |
| You add a new plugin in `plugins/` and ship a new build | Only the new plugin seeds; existing markers untouched. |
| User upgrades Pinboard | Same as above — markers persist across upgrades. |
| User deletes `<userData>/plugins/.seeded/<slug>` | That plugin is re-seeded on the next launch. |

### Selective bundling

Want to ship a build that preinstalls only some of your plugin
folders?

```bash
npm run build:plugins                                 # zip every folder
node scripts/stage-preinstalled.js trading-sessions clock-pro # only these
npm run dist                                          # plain dist (preserves staging)
```

`scripts/stage-preinstalled.js` accepts any number of slug arguments;
without arguments it copies every `.zip` in `dist/plugins/`. Note that
the plain `npm run dist` invokes `clean:preinstalled` first — so for
this hand-staged path you'd run `electron-builder` directly:

```bash
node scripts/stage-preinstalled.js trading-sessions
npx electron-builder --win portable
```

### Identifying a preinstalled vs user-installed plugin

There's no special marker in the manifest — once seeded, a
preinstalled plugin is indistinguishable from one the user installed
via drag-and-drop. The control panel lists them the same way, with the
same uninstall button. This is intentional: users should be able to
remove anything they didn't ask for.

---

## 11. ZIP layout rules (for hand-rolled archives)

The Pinboard installer (`src/plugins.js`) reads the ZIP as follows:

- `widget.json` and `index.html` MUST be present
- They MAY be at the **root** of the archive
- OR inside a **single top-level folder** (GitHub-release style:
  `my-widget-1.0.0/widget.json` — common prefix is auto-stripped)
- File names must be UTF-8 (flag bit 11 must be set, or use ASCII)
- Compression: **STORED (0)** and **DEFLATE (8)** are supported.
  Other methods (LZMA, BZIP2, …) will be rejected.
- Path traversal (`..`, absolute paths) is silently ignored.
- ZIP size cap: 50 MB.
- **Bundled-widget names are reserved** — you cannot install a plugin
  named `clock`, `browser`, etc. Choose a unique slug.

---

## 12. Reference

### This repo (`pinboard-plugins-src`)

| File / Folder | What it owns |
|---|---|
| [`plugins/`](plugins/) | Source for every public plugin in this repo |
| [`scripts/build-plugins.js`](scripts/build-plugins.js) | Pure-Node ZIP writer (DEFLATE). Detects single-widget vs pack manifests. |
| `scripts/build-plugins.cmd` | Double-click wrapper for the build script |
| `dist/plugins/` | Built ZIPs (gitignored, output of `npm run build:plugins`) |
| [`README.md`](README.md) | High-level overview + cross-repo workflow |
| [`PLUGINS.md`](PLUGINS.md) | This guide |

Worked examples already in this repo:
- [`plugins/trading-sessions/`](plugins/trading-sessions/) — pure HTML, no service, theme-aware
- [`plugins/exchange-time/`](plugins/exchange-time/) — has `service.js` with custom HTTPS polling

### Pinboard app repo (`pinboard-app-src`)

The host that loads and runs everything below. The contracts this guide
documents are implemented in:

| File | What it owns |
|---|---|
| `src/plugins.js` | ZIP reader, install / uninstall / list, **preinstalled-plugin seeding** |
| `src/api.js` | `/catalog`, `/plugins`, `/plugins/install`, `/plugins/:name`, widget serving |
| `src/preload.js` | `window.widgetAPI`, CSS theme vars, edit overlay |
| `src/widget-manager.js` | Per-widget config, state pushing, lifecycle |
| `src/control-panel.html` | Plugins panel UI, generic schema-driven settings form renderer |
| `scripts/stage-preinstalled.js` | Copy `dist/plugins/*.zip` → `build-resources/preinstalled-plugins/` for bundled builds |
| `widgets/` | Source for widgets bundled with the `.exe` (clock, countdown, browser, …) |
| `build-resources/preinstalled-plugins/` | Staging dir for bundled builds (only `.gitkeep` tracked) |

Bundled-widget templates worth reading as additional examples:
`pinboard-app-src/widgets/clock/` (minimal NTP), `…/countdown/` (has a
configurator), `…/browser/` (partitioned sessions).

Build / packaging chain for the **app itself** (and the cross-repo flow
for shipping preinstalled plugins) is documented end-to-end in
`pinboard-app-src/BUILD.md` §4.
