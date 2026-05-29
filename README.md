# Pinboard plugins (public)

Widget plugins for [**Pinboard**](https://github.com/global-agency-hq/pinboard-app-src) — the
always-on-top widget host by [Global Agency](https://global.agency).

Each folder under [`plugins/`](plugins/) is a complete, distributable widget that
the Pinboard app loads at runtime from a ZIP archive. The Pinboard binary itself
does **not** include any of these — they're shipped separately so they can be
iterated independently of app releases, and so each can be reproduced from
source by anyone.

---

## Available plugins

| Folder | Display name | Description |
|---|---|---|
| [`plugins/trading-sessions/`](plugins/trading-sessions/) | **Trading Sessions** | 24h timeline of crypto + stock sessions (Asia / EU / US / NYSE / CME) with NTP-accurate now-line. |
| [`plugins/exchange-time/`](plugins/exchange-time/) | **Exchange time** | Live clock offset + RTT to crypto exchange time endpoints (Binance, Bybit, OKX, MEXC, Bitget, BingX, Gate, HTX, KuCoin) — pick which to compare. |

---

## Quick start

```bash
git clone https://github.com/global-agency-hq/pinboard-plugins-src
cd pinboard-plugins-src

# Build every plugin into dist/plugins/*.zip:
npm run build:plugins

# Or build just one:
node scripts/build-plugins.js trading-sessions

# Or double-click:  scripts\build-plugins.cmd
```

Each ZIP is a self-contained, standards-compliant archive (STORED + DEFLATE
only; no external deps in the build script). Install in Pinboard by:

- Dragging the ZIP onto the **Plugins** panel in the control panel
  (`http://127.0.0.1:7777/`), or
- `POST http://127.0.0.1:7777/plugins/install` with the raw bytes.

---

## Developing a new plugin

The full plugin developer guide lives in **[PLUGINS.md](PLUGINS.md)** — it
covers the manifest schema, the `widgetAPI` your widget can call, the
optional `service.js` Node-side micro-service contract, schema-driven
settings forms, the visual configurator protocol, multi-widget plugin
packs, testing locally, and ZIP layout rules.

**TL;DR — minimum viable plugin:**

```
plugins/my-widget/
├── widget.json          (required)   { "name": "my-widget",
│                                      "displayName": "My Widget",
│                                      "defaults": { "width": 320, "height": 120 } }
└── index.html           (required)   the rendered widget UI
```

Add `service.js` for a Node-side micro-service mounted at
`/w/my-widget/api/*`. Add `configurator.html` for a visual setup form.
Add a `settings: {...}` schema in `widget.json` for inline per-widget
preferences. See `plugins/exchange-time/` (service) and
`plugins/trading-sessions/` (settings schema) as fuller working examples.

---

## Testing locally against a running Pinboard

Three ways, from quickest to most production-like:

### 1. Symlink for live editing (no rebuild loop)

Drop a symlink so the runtime serves your source folder directly:

```powershell
# Windows (PowerShell as admin, or with Developer Mode on)
mklink /D "$env:APPDATA\Pinboard\plugins\my-widget" "$PWD\plugins\my-widget"
```
```bash
# macOS
ln -s "$PWD/plugins/my-widget" "$HOME/Library/Application Support/Pinboard/plugins/my-widget"
# Linux
ln -s "$PWD/plugins/my-widget" "$HOME/.config/Pinboard/plugins/my-widget"
```

Edit files, hit ⟳ on the widget's edit overlay — changes load on the next
fetch. `service.js` changes still require restarting Pinboard.

### 2. Sideload the ZIP

```bash
npm run build:plugins
# Then drag dist/plugins/my-widget.zip onto the Plugins panel
```

### 3. Bake into a Pinboard release (preinstalled)

Build the ZIPs here, copy them into the app repo's staging dir, then run
the bundled build over there. See the next section.

---

## Shipping plugins inside a Pinboard release (cross-repo workflow)

When you want a "batteries-included" `.exe` that preinstalls these plugins
on first launch:

```powershell
# 1. Build plugins here
cd C:\Users\user\Desktop\DEV\pinboard-plugins-src
npm run build:plugins

# 2. Stage them into the app repo
cd ..\pinboard-app-src
node scripts\stage-preinstalled.js --from ..\pinboard-plugins-src\dist\plugins

# 3. Build the app
npm run dist:portable
```

The Pinboard installer detects the staged ZIPs at `<app>/resources/preinstalled-plugins/`
and seeds them into `%APPDATA%\Pinboard\plugins\` on first launch. The
seeder is idempotent (per-plugin markers) — users who uninstall a seeded
plugin keep it removed across upgrades. Full details in the app repo's
`BUILD.md` §4 and `PLUGINS.md` §10.

---

## Repository layout

```
pinboard-plugins-src/
├── README.md                       ← you are here
├── PLUGINS.md                      ← full developer guide
├── package.json                    ← `npm run build:plugins`
├── plugins/                        ← source of every public plugin
│   ├── trading-sessions/
│   └── exchange-time/
├── scripts/
│   ├── build-plugins.js            ← zips every folder in plugins/
│   └── build-plugins.cmd           ← double-click wrapper
└── dist/                           ← build output (gitignored)
    └── plugins/
        └── <name>.zip
```

---

## License

MIT — see [`LICENSE`](LICENSE).

This repository (plugin sources, build tooling, and the developer guide
in `PLUGINS.md`) is **permissively licensed** so anyone can fork the
existing plugins as starting templates, build their own, and distribute
the result under any licence they like — commercial included.

The **Pinboard host application** is separately licensed under the
**Pinboard Source-Available License v1.1**
([`pinboard-app-src/LICENSE`](https://github.com/global-agency-hq/pinboard-app-src/blob/main/LICENSE)).
That licence allows you to install, run, modify-for-your-own-use, and
**redistribute unmodified copies** of the app. It does NOT allow shipping
modified versions to third parties, or using the "Pinboard" / "Global
Agency" trademarks for forks. Section 2(d) of that licence explicitly
carves out plugins — a plugin you write is **not** a derivative work
of Pinboard, so the host app's licence does not constrain how you ship
your plugin.

In other words:

| Component | Licence | Distribute unmodified | Distribute / **sell** modified |
|---|---|---|---|
| Pinboard app (`pinboard-app-src`) | Source-Available v1.1 | ✅ yes (free or paid resale of unmodified copies is OK) | ❌ no — and no use of "Pinboard" / "Global Agency" brand for forks |
| Plugin sources in this repo | MIT | ✅ yes | ✅ yes — fork, modify, **sell**, ship under any licence |
| Plugins you write yourself | your choice (MIT / GPL / commercial / closed-source) | ✅ yes | ✅ yes — including paid plugins, private B2B plugins, etc. |
