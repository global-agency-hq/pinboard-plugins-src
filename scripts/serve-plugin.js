#!/usr/bin/env node
// Dev server — runs a single plugin locally so you can open it in a
// browser, exactly the way the Pinboard host would.
//
// It reproduces the three things the real runtime injects:
//   1. The Node-side micro-service (`service.js`) mounted at /w/<name>/api/*
//   2. `window.widgetAPI` (settings, NTP, openExternalUrl) — injected into
//      <head> before the widget's own scripts run
//   3. The CSS theme variables + theme-dark/theme-light class on <html>
//
// Pure Node, zero dependencies (same philosophy as build-plugins.js).
//
// Usage:
//   node scripts/serve-plugin.js                 # auto-pick if only one plugin
//   node scripts/serve-plugin.js my-widget       # pick a plugin by folder
//   node scripts/serve-plugin.js --port 9000 --theme light --no-open
//
// Flags:
//   --port <n>      listen port            (default 9000)
//   --host <h>      bind host              (default 127.0.0.1)
//   --theme <t>     dark | light           (default dark)
//   --no-open       don't auto-open the browser

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');

const SRC = path.resolve(__dirname, '..', 'plugins');

// ─── CLI parsing ──────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { port: 9000, host: '127.0.0.1', theme: 'dark', open: true, name: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port')        opts.port = parseInt(argv[++i], 10);
    else if (a === '--host')   opts.host = argv[++i];
    else if (a === '--theme')  opts.theme = argv[++i];
    else if (a === '--no-open') opts.open = false;
    else if (a === '--open')   opts.open = true;
    else if (a.startsWith('--')) { console.error(`unknown flag: ${a}`); process.exit(1); }
    else opts.name = a;
  }
  if (opts.theme !== 'dark' && opts.theme !== 'light') {
    console.error(`--theme must be "dark" or "light", got "${opts.theme}"`);
    process.exit(1);
  }
  return opts;
}

// ─── Pick which plugin folder to serve ────────────────────────────
function pickPlugin(name) {
  let dirs;
  try { dirs = fs.readdirSync(SRC, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); }
  catch (e) { console.error(`cannot read ${SRC}: ${e.message}`); process.exit(1); }

  if (name) {
    if (!dirs.includes(name)) {
      console.error(`plugin "${name}" not found in plugins/. Available: ${dirs.join(', ') || '(none)'}`);
      process.exit(1);
    }
    return name;
  }
  if (dirs.length === 1) return dirs[0];
  console.error(`multiple plugins found — pass one explicitly:\n  ${dirs.map((d) => `node scripts/serve-plugin.js ${d}`).join('\n  ')}`);
  process.exit(1);
}

// ─── Settings defaults from widget.json schema ────────────────────
function defaultSettings(meta) {
  const out = {};
  const fields = meta?.settings?.fields;
  if (Array.isArray(fields)) {
    for (const f of fields) if (f && typeof f.name === 'string') out[f.name] = f.default;
  }
  return out;
}

// ─── Theme variables the real preload injects ─────────────────────
function themeVars(theme, backdropAlpha) {
  const dark = theme === 'dark';
  const fgRgb = dark ? '255, 255, 255' : '0, 0, 0';
  const bgRgb = dark ? '0, 0, 0'       : '255, 255, 255';
  return {
    '--theme-fg':      dark ? '#ffffff' : '#000000',
    '--theme-bg':      dark ? '#000000' : '#ffffff',
    '--theme-fg-rgb':  fgRgb,
    '--theme-bg-rgb':  bgRgb,
    '--theme-dim':     `rgba(${fgRgb}, 0.55)`,
    '--theme-border':  `rgba(${fgRgb}, 0.18)`,
    '--theme-ok':      dark ? '#66bb6a' : '#2e7d32',
    '--theme-warn':    dark ? '#ffb74d' : '#ed6c02',
    '--theme-err':     dark ? '#ef5350' : '#d32f2f',
    '--backdrop-alpha': String(backdropAlpha),
  };
}

// ─── The shim injected into the served index.html ─────────────────
function buildInjection(meta, theme) {
  const settings = defaultSettings(meta);
  const backdrop = meta?.defaults?.backdropOpacity ?? 0;
  const vars = themeVars(theme, backdrop);
  const rootCss = Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join('\n');

  return `<!-- injected by serve-plugin.js (dev only) -->
<style id="__pinboard_theme">:root {
${rootCss}
}</style>
<script>
(function () {
  document.documentElement.classList.add(${JSON.stringify('theme-' + theme)});
  var settings = ${JSON.stringify(settings)};
  var subs = [];
  window.widgetAPI = {
    getNtpTime:   function () { return Promise.resolve(Date.now()); },
    getNtpOffset: function () { return Promise.resolve(0); },
    getNtpStatus: function () { return Promise.resolve({ offset: 0, lastSync: Date.now(), lastServer: 'dev-stub', servers: [] }); },
    getSettings:  function () { return Promise.resolve(settings); },
    onSettings:   function (fn) { if (typeof fn === 'function') subs.push(fn); },
    openExternalUrl: function (url) { try { window.open(url, '_blank', 'noopener'); return Promise.resolve(true); } catch (e) { return Promise.resolve(false); } },
  };
  // Dev helper: push new settings live from the console, e.g.
  //   __setWidgetSettings({ lang: 'ru' })
  window.__setWidgetSettings = function (patch) {
    settings = Object.assign({}, settings, patch || {});
    subs.forEach(function (fn) { try { fn(settings); } catch (e) {} });
    return settings;
  };
})();
</script>
`;
}

function injectIntoHtml(html, injection) {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + '\n' + injection);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + '\n' + injection);
  return injection + html;
}

// ─── Static file MIME types ───────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.webp': 'image/webp',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
  '.ttf':  'font/ttf',
  '.map':  'application/json; charset=utf-8',
};

// ─── Service (service.js) loader + router ─────────────────────────
function loadService(pluginDir, name) {
  const svcPath = path.join(pluginDir, 'service.js');
  if (!fs.existsSync(svcPath)) return null;
  const factory = require(svcPath);
  const dataDir = path.join(os.tmpdir(), 'pinboard-plugin-test', name);
  fs.mkdirSync(dataDir, { recursive: true });
  const ctx = {
    name,
    dir: pluginDir,
    dataDir,
    log: (...a) => console.log(`  [svc:${name}]`, ...a),
    getNtpOffset: () => 0,
  };
  const svc = factory(ctx);
  return (svc && svc.routes) ? svc.routes : null;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(null);
      try { resolve(JSON.parse(raw)); } catch { resolve(raw); }
    });
    req.on('error', () => resolve(null));
  });
}

async function sendServiceResponse(res, spec) {
  if (!spec || typeof spec !== 'object') {
    res.writeHead(204); return res.end();
  }
  const status = spec.status || 200;
  if ('json' in spec) {
    const body = JSON.stringify(spec.json);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(body);
  }
  if ('body' in spec) {
    res.writeHead(status, { 'Content-Type': spec.contentType || 'application/octet-stream' });
    return res.end(spec.body);
  }
  res.writeHead(status); res.end();
}

// ─── Main ─────────────────────────────────────────────────────────
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const name = pickPlugin(opts.name);
  const pluginDir = path.join(SRC, name);

  const manifestPath = path.join(pluginDir, 'widget.json');
  let meta;
  try { meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
  catch (e) { console.error(`cannot read ${manifestPath}: ${e.message}`); process.exit(1); }

  if (Array.isArray(meta.widgets)) {
    console.error(`"${name}" is a multi-widget pack — serve a single sub-widget instead, e.g.\n  node scripts/serve-plugin.js ${name}/${meta.widgets[0]?.dir || '<sub>'}`);
    process.exit(1);
  }

  const slug = meta.name || name;
  const indexPath = path.join(pluginDir, 'index.html');
  if (!fs.existsSync(indexPath)) { console.error(`missing index.html in ${pluginDir}`); process.exit(1); }

  let routes = null;
  try { routes = loadService(pluginDir, slug); }
  catch (e) { console.error(`failed to load service.js: ${e.message}`); process.exit(1); }

  const apiPrefix = `/w/${slug}/api`;

  const server = http.createServer(async (req, res) => {
    let urlObj;
    try { urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
    catch { res.writeHead(400); return res.end('bad request'); }
    const pathname = decodeURIComponent(urlObj.pathname);

    // ── Service API ──
    if (routes && (pathname === apiPrefix || pathname.startsWith(apiPrefix + '/'))) {
      const rest = pathname.slice(apiPrefix.length) || '/';
      const key = `${req.method} ${rest}`;
      const handler = routes[key];
      console.log(`  → ${key} ${handler ? '' : '(404)'}`);
      if (!handler) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(`{"error":"no route ${key}"}`); }
      const query = Object.fromEntries(urlObj.searchParams);
      const body = (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') ? await readBody(req) : null;
      try {
        const spec = await handler({ method: req.method, query, body, headers: req.headers });
        return sendServiceResponse(res, spec);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: e?.message || String(e) }));
      }
    }

    // ── index.html (root or explicit) ──
    if (pathname === '/' || pathname === '/index.html') {
      const html = fs.readFileSync(indexPath, 'utf8');
      const out = injectIntoHtml(html, buildInjection(meta, opts.theme));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(out);
    }

    // ── static assets (within the plugin dir only) ──
    const safeRel = path.normalize(pathname).replace(/^(\.\.[\\/])+/, '').replace(/^[\\/]+/, '');
    const filePath = path.join(pluginDir, safeRel);
    if (!filePath.startsWith(pluginDir)) { res.writeHead(403); return res.end('forbidden'); }
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      return res.end(fs.readFileSync(filePath));
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 not found');
  });

  server.listen(opts.port, opts.host, () => {
    const url = `http://${opts.host}:${opts.port}/`;
    console.log(`\nPinboard plugin dev server`);
    console.log(`  plugin : ${meta.displayName || slug}  (slug "${slug}")`);
    console.log(`  service: ${routes ? `mounted at ${apiPrefix}/*` : 'none'}`);
    console.log(`  theme  : ${opts.theme}`);
    console.log(`  serving: ${url}\n`);
    console.log(`  Tip: in the browser console, push live settings with`);
    console.log(`       __setWidgetSettings({ /* ...overrides... */ })\n`);
    if (opts.open) openBrowser(url);
  });

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`port ${opts.port} is in use — try --port <other>`);
    else console.error(e.message);
    process.exit(1);
  });
}

function openBrowser(url) {
  const platform = process.platform;
  try {
    if (platform === 'win32')      execFile('cmd', ['/c', 'start', '""', url]);
    else if (platform === 'darwin') execFile('open', [url]);
    else                            execFile('xdg-open', [url]);
  } catch { /* non-fatal */ }
}

main();
