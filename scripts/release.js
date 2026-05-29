#!/usr/bin/env node
// Release script — cuts a GitHub release for the plugin.
//
// Pipeline:
//   1. build the plugin    → dist/plugins/<slug>.zip (+ .sha256)
//   2. create git tag      → <slug>-v<version>  (from widget.json)
//   3. push commits + tag
//   4. gh release create   → uploads the zip, body from RELEASE_NOTES.md
//
// Version comes from the plugin's widget.json. Tags are namespaced by slug
// (e.g. "exchange-time-v1.0.0") so each plugin in the repo releases on its
// own tag line and two plugins sharing a version don't collide. The release
// title defaults to the Title-Cased slug + version (e.g.
// "investing-economic-calendar" → "Investing Economic Calendar v0.1.0").
//
// Pure Node + git + gh. Finds gh on PATH, else the portable install at
// %LOCALAPPDATA%\gh-cli\bin\gh.exe.
//
// Usage:
//   node scripts/release.js                       # release single plugin
//   node scripts/release.js my-widget             # pick by folder
//   node scripts/release.js --title "Custom v1"   # override title
//   node scripts/release.js --draft               # create as draft
//   node scripts/release.js --dry-run             # print steps, change nothing
//
// Flags:
//   --title <s>        release title        (default: TitleCase(slug) + version)
//   --notes-file <p>   body markdown        (default: RELEASE_NOTES.md)
//   --draft            create as a draft release
//   --no-push          skip git push (assume already pushed)
//   --allow-dirty      release even with uncommitted changes
//   --dry-run          show what would happen without executing

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC  = path.join(ROOT, 'plugins');
const OUT  = path.join(ROOT, 'dist', 'plugins');

// ─── CLI ──────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { name: null, title: null, notes: 'RELEASE_NOTES.md', draft: false, push: true, allowDirty: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--title')           o.title = argv[++i];
    else if (a === '--notes-file') o.notes = argv[++i];
    else if (a === '--draft')      o.draft = true;
    else if (a === '--no-push')    o.push = false;
    else if (a === '--allow-dirty') o.allowDirty = true;
    else if (a === '--dry-run')    o.dryRun = true;
    else if (a.startsWith('--'))   { fail(`unknown flag: ${a}`); }
    else o.name = a;
  }
  return o;
}

function fail(msg) { console.error(`\n[release] ${msg}\n`); process.exit(1); }
function step(msg) { console.log(`\n▸ ${msg}`); }

// ─── run a command; returns { status, stdout, stderr } ────────────
function run(cmd, args, { capture = false, cwd = ROOT } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  return r;
}

// ─── locate the gh binary ─────────────────────────────────────────
function findGh() {
  const probe = spawnSync('gh', ['--version'], { encoding: 'utf8' });
  if (!probe.error && probe.status === 0) return 'gh';
  // Portable fallbacks (no package manager needed):
  const exe = process.platform === 'win32' ? 'gh.exe' : 'gh';
  const candidates = [
    path.join(ROOT, 'tools', 'gh', 'bin', exe),                         // repo-local
    path.join(process.env.LOCALAPPDATA || '', 'gh-cli', 'bin', exe),    // per-user
  ];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  fail('GitHub CLI (gh) not found.\n' +
       '  Install it, or drop the portable binary at tools/gh/bin/' + exe + '\n' +
       '  Then authenticate:  <gh> auth login --hostname github.com --git-protocol https --web');
}

// ─── pick plugin folder ───────────────────────────────────────────
function pickPlugin(name) {
  let dirs;
  try { dirs = fs.readdirSync(SRC, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); }
  catch (e) { fail(`cannot read ${SRC}: ${e.message}`); }
  if (name) {
    if (!dirs.includes(name)) fail(`plugin "${name}" not found. Available: ${dirs.join(', ') || '(none)'}`);
    return name;
  }
  if (dirs.length === 1) return dirs[0];
  fail(`multiple plugins — pass one:\n  ${dirs.map((d) => `node scripts/release.js ${d}`).join('\n  ')}`);
}

function titleCase(slug) {
  return slug.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

// ─── Main ─────────────────────────────────────────────────────────
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const folder = pickPlugin(opts.name);
  const pluginDir = path.join(SRC, folder);

  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(pluginDir, 'widget.json'), 'utf8')); }
  catch (e) { fail(`cannot read widget.json: ${e.message}`); }

  if (Array.isArray(meta.widgets)) fail(`"${folder}" is a multi-widget pack — release script handles single widgets`);

  const slug = meta.name || folder;
  const version = meta.version;
  if (!version || !/^\d+\.\d+\.\d+/.test(version)) {
    fail(`widget.json needs a semver "version" (got ${JSON.stringify(version)}). Add e.g. "version": "0.1.0".`);
  }
  const tag = `${slug}-v${version}`;
  const title = opts.title || `${titleCase(slug)} v${version}`;
  const notesPath = path.resolve(ROOT, opts.notes);
  if (!fs.existsSync(notesPath)) fail(`notes file not found: ${opts.notes}`);

  const gh = findGh();

  console.log(`Release plan`);
  console.log(`  plugin : ${meta.displayName || slug}  (slug "${slug}")`);
  console.log(`  version: ${version}   → tag ${tag}`);
  console.log(`  title  : ${title}`);
  console.log(`  notes  : ${opts.notes}`);
  console.log(`  gh     : ${gh}`);
  console.log(`  mode   : ${opts.dryRun ? 'DRY RUN' : (opts.draft ? 'draft' : 'publish')}`);

  // 1. auth check (skipped in dry-run so you can preview without logging in)
  if (!opts.dryRun) {
    step('checking gh auth');
    const auth = run(gh, ['auth', 'status'], { capture: true });
    if (auth.status !== 0) {
      fail('gh is not authenticated. Run:\n' +
           `  ${gh === 'gh' ? 'gh' : '& "' + gh + '"'} auth login --hostname github.com --git-protocol https --web`);
    }
    console.log('  ✓ authenticated');
  }

  // 2. clean tree?
  const status = run('git', ['status', '--porcelain'], { capture: true });
  if (status.stdout && status.stdout.trim() && !opts.allowDirty) {
    if (opts.dryRun) console.log('\n  ⚠ working tree is dirty — real run would refuse (or pass --allow-dirty)');
    else fail('working tree has uncommitted changes — commit them first (or pass --allow-dirty):\n' + status.stdout);
  }

  // 3. build
  step(`building ${slug}.zip`);
  if (!opts.dryRun) {
    const b = run('node', [path.join('scripts', 'build-plugins.js'), folder]);
    if (b.status !== 0) fail('build failed');
  } else { console.log(`  (dry-run) node scripts/build-plugins.js ${folder}`); }

  const zip = path.join(OUT, `${slug}.zip`);
  if (!opts.dryRun && !fs.existsSync(zip)) fail(`expected zip not found: ${path.relative(ROOT, zip)}`);

  // 4. tag
  const tagExists = run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { capture: true }).status === 0;
  if (tagExists) {
    console.log(`\n  tag ${tag} already exists locally — reusing`);
  } else {
    step(`creating tag ${tag}`);
    if (!opts.dryRun) {
      const t = run('git', ['tag', '-a', tag, '-m', title]);
      if (t.status !== 0) fail('git tag failed');
    } else { console.log(`  (dry-run) git tag -a ${tag} -m "${title}"`); }
  }

  // 5. push
  if (opts.push) {
    step('pushing commits + tag');
    if (!opts.dryRun) {
      run('git', ['push']);                 // current branch
      const pt = run('git', ['push', 'origin', tag]);
      if (pt.status !== 0) fail('git push tag failed');
    } else { console.log(`  (dry-run) git push && git push origin ${tag}`); }
  }

  // 6. release
  step('creating GitHub release');
  const relArgs = ['release', 'create', tag, zip, '--title', title, '--notes-file', notesPath];
  if (opts.draft) relArgs.push('--draft');
  if (opts.dryRun) { console.log(`  (dry-run) ${gh} ${relArgs.join(' ')}`); console.log('\nDry run complete — nothing was changed.'); return; }
  const rel = run(gh, relArgs);
  if (rel.status !== 0) fail('gh release create failed (does the release/tag already exist on GitHub?)');

  console.log(`\n✓ Released ${title}`);
}

main();
