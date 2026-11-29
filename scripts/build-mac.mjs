// Build the limenn Mac app: npm run build:mac → dist-mac/limenn.app
//  1. the shared web code for the `mac` target (vite + esbuild, models fetched and hash-checked as for the extension),
//  2. the native shell (Swift Package in mac/, release build),
//  3. the .app bundle, signed with the hardened runtime and the App Sandbox (ad-hoc unless LIMENN_SIGN_IDENTITY is set),
//  4. checks on the result: signature, exact entitlements, no source maps or remote endpoints, every model's sha256.
// Needs only the Xcode Command Line Tools (no Xcode). For notarized distribution, set LIMENN_SIGN_IDENTITY to a
// "Developer ID Application: …" identity and notarize dist-mac/limenn.app afterwards.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import lock from '../models/models.lock.json' with { type: 'json' };
import { sha256File } from './fetch-models.mjs';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'dist-mac');
const web = join(out, 'web');
const app = join(out, 'limenn.app');
const contents = join(app, 'Contents');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const identity = process.env.LIMENN_SIGN_IDENTITY || '-';
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts });
const capture = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// 1. Web part.
rmSync(out, { recursive: true, force: true });
run('npm', ['run', 'build'], { env: { ...process.env, LIMENN_TARGET: 'mac' } });
// The page that hosts the router (the extension's service worker).
writeFileSync(join(web, 'core.html'), '<!doctype html><meta charset="utf-8"><title>limenn core</title><script src="background.js"></script>\n');
for (const f of ['manifest.json', 'key-guard.js', 'content.css']) rmSync(join(web, f), { force: true });

// 2. Native shell.
run('swift', ['build', '-c', 'release', '--arch', 'arm64', '--package-path', 'mac']);
const binDir = capture('swift', ['build', '-c', 'release', '--arch', 'arm64', '--package-path', 'mac', '--show-bin-path']).trim();

// 3. Bundle. The web folder is moved, not copied: the models alone are ~500 MB.
mkdirSync(join(contents, 'MacOS'), { recursive: true });
mkdirSync(join(contents, 'Resources'), { recursive: true });
cpSync(join(binDir, 'Limenn'), join(contents, 'MacOS', 'Limenn'));
writeFileSync(join(contents, 'Info.plist'), readFileSync(join(root, 'mac/Resources/Info.plist'), 'utf8').replaceAll('__VERSION__', version));
renameSync(web, join(contents, 'Resources', 'web'));
for (const f of ['LICENSE', 'PRIVACY.md', 'THIRD_PARTY_NOTICES.md', 'DISCLAIMER.md']) cpSync(join(root, f), join(contents, 'Resources', f));
cpSync(join(root, 'licenses'), join(contents, 'Resources', 'licenses'), { recursive: true });
makeIcon();

const entitlements = join(root, 'mac/Resources/Limenn.entitlements');
run('codesign', ['--force', '--options', 'runtime', '--entitlements', entitlements, '--timestamp=none', '-s', identity, app]);

// 4. Checks.
const problems = [];
try {
  capture('codesign', ['--verify', '--strict', '--deep', app]);
} catch (e) {
  problems.push(`signature does not verify: ${e.stderr}`);
}
const granted = capture('codesign', ['-d', '--entitlements', ':-', app]);
const keys = [...granted.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]).sort();
const wanted = [
  'com.apple.security.app-sandbox',
  'com.apple.security.files.bookmarks.app-scope',
  'com.apple.security.files.user-selected.read-write',
  'com.apple.security.network.client',
];
if (JSON.stringify(keys) !== JSON.stringify(wanted)) problems.push(`unexpected entitlements: ${keys.join(', ')}`);
// codesign prints its details on stderr.
const info = execFileSync('sh', ['-c', 'codesign -dv "$1" 2>&1', 'sh', app], { encoding: 'utf8' });
if (!/flags=\S*\(.*runtime.*\)/.test(info)) problems.push('hardened runtime is not enabled');

const res = join(contents, 'Resources', 'web');
const files = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
const all = files(res).map((f) => relative(res, f));
for (const f of all) if (/\.map$|\.DS_Store$|\.part$/.test(f)) problems.push(`unexpected file: ${f}`);
for (const need of ['core.html', 'mac-shim.js', 'mac-site-shim.js', 'content.js', 'engine.html', 'workspace.html']) if (!all.includes(need)) problems.push(`missing ${need}`);
const FORBIDDEN = [/openrouter\.ai/, /api\/alpha\/decisions/, /sk-or-[a-z0-9]/i, /hf_[A-Za-z0-9]{20,}/];
for (const f of all.filter((f) => /\.(m?js|html|json)$/.test(f) && !f.startsWith('models/'))) {
  const text = readFileSync(join(res, f), 'utf8');
  for (const re of FORBIDDEN) if (re.test(text)) problems.push(`${f} contains ${re}`);
}
for (const f of lock.files.filter((f) => !f.path.startsWith('tessdata_best/'))) {
  const p = join(res, 'models', f.dest ?? f.path);
  if (f.optional && !existsSync(p)) {
    console.warn(`built without the optional model ${f.dest ?? f.path}`);
    continue;
  }
  if ((await sha256File(p).catch(() => '')) !== f.sha256) problems.push(`model ${f.dest ?? f.path}: missing or hash mismatch`);
}

if (problems.length) {
  console.error(`Mac app check failed:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`\nbuilt ${relative(root, app)} ${version} (${identity === '-' ? 'ad-hoc signed' : `signed by ${identity}`}, sandboxed, hardened runtime)`);
console.log(`open it with: open ${relative(root, app)}`);

/** AppIcon.icns from the logo (sips renders the SVG; iconutil packs the sizes). */
function makeIcon() {
  const set = join(out, 'AppIcon.iconset');
  mkdirSync(set, { recursive: true });
  const base = join(out, 'icon-1024.png');
  try {
    capture('sips', ['-s', 'format', 'png', join(root, 'public/icons/logo.svg'), '--out', base, '-z', '1024', '1024']);
    for (const s of [16, 32, 128, 256, 512]) {
      capture('sips', ['-z', String(s), String(s), base, '--out', join(set, `icon_${s}x${s}.png`)]);
      capture('sips', ['-z', String(s * 2), String(s * 2), base, '--out', join(set, `icon_${s}x${s}@2x.png`)]);
    }
    capture('iconutil', ['-c', 'icns', set, '-o', join(contents, 'Resources', 'AppIcon.icns')]);
  } catch (e) {
    console.warn(`app icon skipped: ${e.message}`);
  } finally {
    rmSync(set, { recursive: true, force: true });
    rmSync(base, { force: true });
  }
}
