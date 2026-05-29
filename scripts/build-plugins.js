#!/usr/bin/env node
// Build script — packages each folder in `plugins/` into a
// `dist/plugins/<name>.zip` archive ready to install via Pinboard's
// control-panel Plugins panel or POST /plugins/install.
//
// Uses Node's built-in `zlib` (DEFLATE) — no external dependencies.
// The output is a minimal, standards-compliant ZIP that Pinboard's
// plugin installer (src/plugins.js in the app repo) reads identically.
//
// Two manifest shapes supported per source folder:
//   • single-widget plugin  → widget.json + index.html at folder root
//   • multi-widget pack     → widget.json with `widgets: [{dir}, ...]`
//                             and one sub-folder per widget
//
// Usage:
//   node scripts/build-plugins.js              # build every folder
//   node scripts/build-plugins.js trading-sessions   # build a single plugin
//   node scripts/build-plugins.js trading-sessions exchange-time   # build N

const fs     = require('fs');
const path   = require('path');
const zlib   = require('zlib');
const crypto = require('crypto');

const SRC = path.resolve(__dirname, '..', 'plugins');
const OUT = path.resolve(__dirname, '..', 'dist', 'plugins');

// ─── CRC-32 (zip-flavoured polynomial) ───────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ─── MS-DOS date/time fields used in ZIP records ──────────────────
function dosTime(d) {
  return ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((d.getSeconds() >> 1) & 0x1F);
}
function dosDate(d) {
  return (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0xF) << 5) | (d.getDate() & 0x1F);
}

// ─── Recursive file walker ────────────────────────────────────────
function walk(dir, prefix = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;          // skip .git, .DS_Store etc.
    const full = path.join(dir, ent.name);
    const rel  = prefix + ent.name;
    if (ent.isDirectory()) out.push(...walk(full, rel + '/'));
    else                   out.push({ full, rel });
  }
  return out;
}

// ─── Write a single ZIP from a directory ──────────────────────────
function buildZip(srcDir) {
  const files = walk(srcDir);
  const date  = new Date();
  const dtime = dosTime(date);
  const ddate = dosDate(date);

  const localChunks = [];
  const cdChunks    = [];
  let offset = 0;

  for (const f of files) {
    const data       = fs.readFileSync(f.full);
    const nameBytes  = Buffer.from(f.rel.replace(/\\/g, '/'), 'utf8');
    const crc        = crc32(data);
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const compSize   = compressed.length;
    const uncompSize = data.length;

    // Local file header (30 bytes + name)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);                  // version needed (2.0 for DEFLATE)
    lh.writeUInt16LE(0x800, 6);               // flags: bit 11 = UTF-8 filename
    lh.writeUInt16LE(8, 8);                   // method = DEFLATE
    lh.writeUInt16LE(dtime, 10);
    lh.writeUInt16LE(ddate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compSize, 18);
    lh.writeUInt32LE(uncompSize, 22);
    lh.writeUInt16LE(nameBytes.length, 26);
    lh.writeUInt16LE(0, 28);                  // extra-field length

    localChunks.push(lh, nameBytes, compressed);

    // Central-directory entry (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031E,     4);          // version made by (Unix, 3.0)
    cd.writeUInt16LE(20,         6);          // version needed
    cd.writeUInt16LE(0x800,      8);          // flags
    cd.writeUInt16LE(8,         10);          // method
    cd.writeUInt16LE(dtime,     12);
    cd.writeUInt16LE(ddate,     14);
    cd.writeUInt32LE(crc,       16);
    cd.writeUInt32LE(compSize,  20);
    cd.writeUInt32LE(uncompSize,24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt16LE(0,         30);          // extra len
    cd.writeUInt16LE(0,         32);          // comment len
    cd.writeUInt16LE(0,         34);          // disk
    cd.writeUInt16LE(0,         36);          // internal attrs
    cd.writeUInt32LE(0,         38);          // external attrs
    cd.writeUInt32LE(offset,    42);          // offset of local header

    cdChunks.push(cd, nameBytes);
    offset += lh.length + nameBytes.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdChunks);

  // End of central directory record
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0,             4);   // this disk
  eocd.writeUInt16LE(0,             6);   // disk with CD
  eocd.writeUInt16LE(files.length,  8);   // entries on this disk
  eocd.writeUInt16LE(files.length, 10);   // entries total
  eocd.writeUInt32LE(cdBuf.length, 12);   // CD size
  eocd.writeUInt32LE(offset,       16);   // CD offset
  eocd.writeUInt16LE(0,            20);   // .zip comment len

  return { buf: Buffer.concat([...localChunks, cdBuf, eocd]), files: files.length };
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// ─── Validate a single-widget folder ──────────────────────────────
// Returns the parsed manifest (with `name` filled in if it was implicit).
function validateSingleWidget(dir, meta) {
  if (!fs.existsSync(path.join(dir, 'index.html'))) {
    throw new Error(`missing index.html in ${path.basename(dir)}/`);
  }
  const slug = meta.name || path.basename(dir);
  if (!SLUG_RE.test(slug)) {
    throw new Error(`name must match ${SLUG_RE}, got "${slug}"`);
  }
  if (!meta.name) {
    meta.name = slug;
    fs.writeFileSync(path.join(dir, 'widget.json'), JSON.stringify(meta, null, 2));
  }
  return meta;
}

// ─── Validate a multi-widget pack folder ──────────────────────────
// Pack manifest: { name, displayName, widgets: [{dir}, ...] }
//
// Requirements:
//   - the pack folder has widget.json (with `widgets[]`) but NO index.html
//     at its root (otherwise it'd ambiguously look like a single widget)
//   - every listed `dir` exists as a sub-folder and is itself a valid
//     single widget (widget.json + index.html + valid slug)
//   - sub-widget slugs are unique within the pack
function validatePack(dir, meta) {
  if (!Array.isArray(meta.widgets) || meta.widgets.length === 0) {
    throw new Error('pack widget.json `widgets` must be a non-empty array');
  }
  if (fs.existsSync(path.join(dir, 'index.html'))) {
    throw new Error('pack folders must NOT contain an index.html at the root ' +
                    '(that would shadow the pack signal); move it into a sub-widget folder');
  }
  const packSlug = meta.name || path.basename(dir);
  if (!SLUG_RE.test(packSlug)) {
    throw new Error(`pack name must match ${SLUG_RE}, got "${packSlug}"`);
  }
  if (!meta.name) meta.name = packSlug;

  const seenSlugs = new Set();
  const subSummaries = [];
  for (const w of meta.widgets) {
    if (!w || typeof w !== 'object' || typeof w.dir !== 'string' || !w.dir) {
      throw new Error('each pack widgets[] entry needs { "dir": "<folder>" }');
    }
    if (w.dir.includes('..') || /^[\\/]/.test(w.dir)) {
      throw new Error(`pack sub-widget dir "${w.dir}" looks unsafe`);
    }
    const subDir = path.join(dir, w.dir);
    if (!fs.existsSync(subDir) || !fs.statSync(subDir).isDirectory()) {
      throw new Error(`pack sub-widget folder "${w.dir}" not found`);
    }
    const subManifestPath = path.join(subDir, 'widget.json');
    if (!fs.existsSync(subManifestPath)) {
      throw new Error(`pack sub-widget "${w.dir}" missing widget.json`);
    }
    let subMeta;
    try { subMeta = JSON.parse(fs.readFileSync(subManifestPath, 'utf8')); }
    catch (e) { throw new Error(`pack sub-widget "${w.dir}" widget.json invalid: ${e.message}`); }
    subMeta = validateSingleWidget(subDir, subMeta);
    if (seenSlugs.has(subMeta.name)) {
      throw new Error(`pack has duplicate sub-widget slug "${subMeta.name}"`);
    }
    seenSlugs.add(subMeta.name);
    subSummaries.push(subMeta);
  }

  // Persist the (possibly normalised) pack manifest.
  fs.writeFileSync(path.join(dir, 'widget.json'), JSON.stringify(meta, null, 2));
  return { meta, subs: subSummaries };
}

// ─── Validate any plugin folder — dispatches to single or pack ────
// Returns { meta, kind: 'single' | 'pack', subs?: [meta, ...] }
function validatePlugin(dir) {
  const manifestPath = path.join(dir, 'widget.json');
  if (!fs.existsSync(manifestPath)) throw new Error('missing widget.json');
  let meta;
  try { meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
  catch (e) { throw new Error(`widget.json invalid JSON: ${e.message}`); }

  if (Array.isArray(meta.widgets)) {
    const { meta: m, subs } = validatePack(dir, meta);
    return { meta: m, kind: 'pack', subs };
  }
  return { meta: validateSingleWidget(dir, meta), kind: 'single' };
}

// ─── Main ─────────────────────────────────────────────────────────
function main() {
  const only = process.argv.slice(2);
  fs.mkdirSync(OUT, { recursive: true });
  let folders;
  try { folders = fs.readdirSync(SRC, { withFileTypes: true }).filter((e) => e.isDirectory()); }
  catch (e) { console.error(`[!] cannot read ${SRC}: ${e.message}`); process.exit(1); }

  console.log(`Building plugins → ${path.relative(process.cwd(), OUT)}/`);
  let count = 0, totalSize = 0;
  for (const f of folders) {
    if (only.length && !only.includes(f.name)) continue;
    const srcDir = path.join(SRC, f.name);
    try {
      const { meta, kind, subs } = validatePlugin(srcDir);
      const { buf, files } = buildZip(srcDir);
      const dest = path.join(OUT, `${meta.name}.zip`);
      fs.writeFileSync(dest, buf);
      // SHA256 sidecar — paste into release notes / verify downloads.
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      fs.writeFileSync(`${dest}.sha256`, `${sha}  ${meta.name}.zip\n`);
      const tag = kind === 'pack'
        ? `pack of ${subs.length} (${subs.map((s) => s.name).join(', ')})`
        : meta.displayName || meta.name;
      console.log(`  ✓ ${meta.name}.zip   ${(buf.length/1024).toFixed(1)} KB  (${files} files)  — ${tag}`);
      console.log(`     sha256 ${sha}`);
      count++; totalSize += buf.length;
    } catch (e) {
      console.error(`  ✗ ${f.name}: ${e.message}`);
    }
  }
  console.log(`\n${count} plugin(s) built, ${(totalSize/1024).toFixed(1)} KB total`);
}

main();
