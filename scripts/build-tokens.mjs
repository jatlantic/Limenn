// npm run tokens: design/tokens.json → every place that needs the brand values.
//   src/shared/tokens.css                 CSS variables for the extension and Mac app pages (and the chat-site bar)
//   <mac repo>/Sources/Limenn/Brand.swift SwiftUI colours and fonts for the native Mac screens (LIMENN_MAC_DIR,
//                                         default ../startup_limenn_desktop_app; skipped when it isn't there)
//   --astryx                              also pushes the colours and corners into the Astryx theme (themes/limenn)
// One pass over a small file; the outputs are committed, so builds don't need to run this.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const tokens = JSON.parse(readFileSync(join(root, 'design/tokens.json'), 'utf8'));
const groups = (g) => Object.entries(g).filter(([k]) => !k.startsWith('$'));
const font = (list) => list.map((f) => (/[\s-]/.test(f) && !f.includes('-apple') && f !== 'system-ui' && f !== 'ui-monospace' ? `'${f}'` : f)).join(', ');

// CSS
const css = [
  '/* Generated from design/tokens.json by `npm run tokens`. Do not edit by hand. */',
  ':root {',
  ...groups(tokens.color).map(([k, t]) => `  --${k}: ${t.$value};`),
  ...groups(tokens.font).map(([k, t]) => `  --${k}: ${font(t.$value)};`),
  `  --radius: ${tokens.radius.base.$value};`,
  `  --radius-lg: ${tokens.radius.lg.$value};`,
  '  --grad: none;',
  '}',
  '',
].join('\n');
writeFileSync(join(root, 'src/shared/tokens.css'), css);
console.log('wrote src/shared/tokens.css');

// Swift
function rgba(v) {
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).concat(1);
  m = v.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255, +m[4]];
  throw new Error(`unsupported colour ${v}`);
}
const camel = (k) => k.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const n = (x) => +x.toFixed(4);
const mac = resolve(process.env.LIMENN_MAC_DIR || join(root, '..', 'startup_limenn_desktop_app'));
if (existsSync(join(mac, 'Sources/Limenn'))) {
  const swift = [
    '// Generated from the Limenn repo\'s design/tokens.json by `npm run tokens`. Do not edit by hand.',
    'import SwiftUI',
    '',
    '/// limenn\'s brand colours and fonts for the native screens, the same values the web pages use.',
    'enum Brand {',
    ...groups(tokens.color).map(([k, t]) => {
      const [r, g, b, a] = rgba(t.$value);
      return `    static let ${camel(k)} = Color(.sRGB, red: ${n(r)}, green: ${n(g)}, blue: ${n(b)}, opacity: ${n(a)})`;
    }),
    '',
    '    /// Bundled web fonts are not installed system-wide, so native text falls back to the system font in the same role.',
    `    static func sans(_ size: CGFloat, weight: Font.Weight = .regular) -> Font { .custom("${tokens.font.sans.$value[0]}", size: size).weight(weight) }`,
    `    static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font { .custom("${tokens.font.mono.$value[0]}", size: size).weight(weight) }`,
    `    static let radius: CGFloat = ${parseFloat(tokens.radius.base.$value)}`,
    '}',
    '',
  ].join('\n');
  writeFileSync(join(mac, 'Sources/Limenn/Brand.swift'), swift);
  console.log(`wrote ${join(mac, 'Sources/Limenn/Brand.swift')}`);
} else {
  console.log(`skipped Brand.swift (no Mac repo at ${mac})`);
}

// Astryx theme (slow: the theme editor rebuilds the theme after each change)
if (process.argv.includes('--astryx')) {
  const c = (k) => tokens.color[k].$value;
  const sets = [
    ['accent', c('accent')],
    ['--color-text-primary', c('ink')],
    ['--color-text-secondary', c('muted')],
    ['--color-background-body', c('card')],
    ['--color-border', c('line')],
    ['neutral', c('muted')],
    ['info', c('accent')],
    ['corners', parseFloat(tokens.radius.base.$value) === 0 ? 'square' : 'round'],
    ['font', tokens.font.sans.$value[0], '--on', 'body'],
    ['font-family', font(tokens.font.mono.$value), '--on', 'button'],
    ['border', `1px solid ${c('accent')}`, '--on', 'button', '--when', 'variant:secondary'],
    ['color', c('accent'), '--on', 'button', '--when', 'variant:secondary'],
    ['background-color', c('card'), '--on', 'button', '--when', 'variant:secondary'],
    ['background-color', c('accent-soft'), '--on', 'button', '--when', 'variant:secondary', '--state', 'pressed'],
  ];
  for (const s of sets) {
    execFileSync('npx', ['astryx', 'experimental', 'theme', 'editor', 'set', 'limenn', ...s], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    console.log(`astryx: ${s.join(' ')}`);
  }
}
