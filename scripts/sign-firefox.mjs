// Build, check and sign the Firefox add-on with Mozilla (addons.mozilla.org), so it installs permanently.
//   npm run sign:firefox             → unlisted: Mozilla signs it, you host the .xpi (e.g. as a GitHub release asset)
//   npm run sign:firefox -- listed   → listed: submits it to the public Firefox add-on store (reviewed by Mozilla)
// Needs AMO API credentials (addons.mozilla.org → Tools → Manage API Keys) in the environment:
//   AMO_JWT_ISSUER=user:12345:67 AMO_JWT_SECRET=… npm run sign:firefox
// Uses the lite build: Mozilla accepts packages up to 200 MB, and the full build is larger.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const channel = process.argv[2] === 'listed' ? 'listed' : 'unlisted';
const { AMO_JWT_ISSUER: key, AMO_JWT_SECRET: secret } = process.env;
if (!key || !secret) {
  console.error('Set AMO_JWT_ISSUER and AMO_JWT_SECRET (addons.mozilla.org → Tools → Manage API Keys).');
  process.exit(1);
}

const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });

// 1. The same checked package as the GitHub release (fails if it is over 200 MB).
run('node', ['scripts/run-target.mjs', 'firefox-lite', 'node', 'scripts/release.mjs']);
const version = JSON.parse(execFileSync('node', ['-p', 'JSON.stringify(require("./package.json").version)'], { cwd: root, encoding: 'utf8' }));

// 2. Source code for Mozilla's reviewers (required, because the shipped code is bundled and minified).
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
if (dirty) {
  console.error('Commit your changes first: Mozilla reviews the source of exactly this build, taken from the last commit.');
  process.exit(1);
}
const out = join(root, 'release');
mkdirSync(out, { recursive: true });
const source = join(out, `limenn-source-${version}.zip`);
rmSync(source, { force: true });
run('git', ['archive', '--format=zip', '-o', source, 'HEAD']);

// 3. Sign (unlisted: returns the signed .xpi; listed: submits for review).
const artifacts = join(out, 'firefox-signed');
run('npx', [
  '--yes', 'web-ext@8.3.0', 'sign',
  '--source-dir', 'dist-firefox-lite',
  '--artifacts-dir', artifacts,
  '--channel', channel,
  '--upload-source-code', source,
  '--api-key', key,
  '--api-secret', secret,
  ...(channel === 'listed' && existsSync(join(root, 'store/amo-metadata.json')) ? ['--amo-metadata', 'store/amo-metadata.json'] : []),
]);

const xpi = existsSync(artifacts) ? readdirSync(artifacts).filter((f) => f.endsWith('.xpi')) : [];
if (xpi.length) {
  console.log(`\nsigned → release/firefox-signed/${xpi.at(-1)}`);
  console.log('Attach it to the GitHub release as limenn-firefox.xpi; clicking it in Firefox installs limenn permanently.');
} else {
  console.log(`\nsubmitted to addons.mozilla.org (${channel}). Mozilla e-mails you when the review is done.`);
}
