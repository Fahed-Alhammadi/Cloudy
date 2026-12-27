// Writes src-tauri/legal/LICENSE.txt (Cloudy's own MIT license, the repository's LICENSE) and
// src-tauri/legal/third-party.txt (every Rust crate built into the app, the fonts and the icons the window uses),
// shown in Settings → About. Run before `tauri build` (a release build without them fails in build.rs).
//   node app/scripts/notices.mjs        (from desktop/; needs cargo-about: cargo install --locked cargo-about --features cli)
// The crate list comes from `cargo about generate` with app/src-tauri/about.toml: it fails when a crate has no
// accepted license. Fetched first, then read with --frozen: no license lookups over the network.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crate = path.join(app, 'src-tauri');
const desktop = path.resolve(app, '..');
const out = path.join(crate, 'legal');

const cargo = (args) => {
  try {
    return execFileSync('cargo', args, { cwd: crate, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (/no such command: `about`/.test(String(e.stderr))) throw new Error('cargo-about is not installed: cargo install --locked cargo-about --features cli');
    throw new Error(`cargo ${args[0]} failed (a crate without an accepted license fails here, see src-tauri/about.toml):\n${e.stderr}`);
  }
};

const manifest = path.join(crate, 'Cargo.toml');
cargo(['fetch', '--locked', '--manifest-path', manifest]);
const about = JSON.parse(cargo(['about', 'generate', '--format', 'json', '--frozen', '--manifest-path', manifest]));

const own = new Set(['cloudy-desktop', 'cloudy-core']);
const parts = [];
const add = (name, license, text) => parts.push(`${name}\n${license}\n\n${text.trim()}\n`);
const groups = [];
for (const l of about.licenses) {
  const crates = l.used_by.map((u) => `${u.crate.name} ${u.crate.version}`).filter((c) => !own.has(c.split(' ')[0]));
  if (crates.length) groups.push({ license: l.id, text: l.text, crates: [...new Set(crates)].sort() });
}
groups.sort((a, b) => a.crates[0].localeCompare(b.crates[0]) || a.license.localeCompare(b.license));
for (const g of groups) add(g.crates.join(', '), g.license, g.text);

add('Inter (font)', 'SIL Open Font License 1.1', readFileSync(path.join(app, 'ui/fonts/Inter/LICENSE.txt'), 'utf8'));
add('IBM Plex Sans Arabic (font)', 'SIL Open Font License 1.1', readFileSync(path.join(app, 'ui/fonts/OFL.txt'), 'utf8'));
add('Lucide (icons)', 'ISC License', readFileSync(path.join(desktop, 'legal/lucide-LICENSE.txt'), 'utf8'));
add('GTK Layer Shell (library in the Linux packages, https://github.com/wmww/gtk-layer-shell)', 'MIT License, parts LGPL-3.0-or-later', readFileSync(path.join(desktop, 'legal/gtk-layer-shell-LICENSE.txt'), 'utf8'));

mkdirSync(out, { recursive: true });
copyFileSync(path.resolve(desktop, '..', 'LICENSE'), path.join(out, 'LICENSE.txt'));
writeFileSync(path.join(out, 'third-party.txt'),
  'Cloudy for desktop includes the following third-party software and fonts. The window is drawn by the system\'s ' +
  'own web view (Microsoft Edge WebView2 on Windows, WebKitGTK on Linux), which is not part of Cloudy.\n\n' +
  parts.join('\n' + '-'.repeat(60) + '\n\n'));
console.log(`legal/ written: ${groups.reduce((n, g) => n + g.crates.length, 0)} crate entries, two fonts, one icon set and one library`);
