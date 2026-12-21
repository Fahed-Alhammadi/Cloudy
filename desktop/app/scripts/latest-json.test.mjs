// node --test desktop/app/scripts/latest-json.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLatestJson, changelogNotes } from './latest-json.mjs';

const v = '3.0.0';
const files = [`Cloudy_${v}_x64-setup.exe`, `Cloudy_${v}_amd64.AppImage`, `Cloudy_${v}_aarch64.AppImage`,
  `Cloudy_${v}_amd64.deb`, `Cloudy_${v}_arm64.deb`, `Cloudy-${v}-mac.app.tar.gz`];
const all = files.flatMap((f) => [f, `${f}.sig`]);

test('every package with its signature, on the desktop-X.Y.Z release', () => {
  const m = buildLatestJson({ files: all, readSig: (n) => `sig of ${n}`, version: v, pubDate: new Date(0) });
  assert.deepEqual(Object.keys(m.platforms).sort(), ['darwin-aarch64', 'darwin-aarch64-app', 'darwin-x86_64',
    'darwin-x86_64-app', 'linux-aarch64', 'linux-aarch64-appimage', 'linux-aarch64-deb',
    'linux-x86_64', 'linux-x86_64-appimage', 'linux-x86_64-deb', 'windows-x86_64', 'windows-x86_64-nsis']);
  assert.equal(m.platforms['windows-x86_64'].url, `https://github.com/Fahed-Alhammadi/Cloudy/releases/download/desktop-${v}/Cloudy_${v}_x64-setup.exe`);
  assert.equal(m.platforms['linux-x86_64-deb'].signature, `sig of Cloudy_${v}_amd64.deb.sig`);
  assert.equal(m.platforms['darwin-x86_64'].url, `https://github.com/Fahed-Alhammadi/Cloudy/releases/download/desktop-${v}/Cloudy-${v}-mac.app.tar.gz`);
  assert.equal(m.pub_date, '1970-01-01T00:00:00Z');
});

test('a missing package or signature writes nothing', () => {
  assert.throws(() => buildLatestJson({ files: all.filter((f) => f !== `Cloudy_${v}_arm64.deb.sig`), readSig: () => 'x', version: v, pubDate: new Date() }), /no updater signature/);
  assert.throws(() => buildLatestJson({ files: all.slice(2), readSig: () => 'x', version: v, pubDate: new Date() }), /windows-x86_64/);
  assert.throws(() => buildLatestJson({ files: all.slice(0, -2), readSig: () => 'x', version: v, pubDate: new Date() }), /darwin-aarch64/);
});

test('the notes come from the changelog section', () => {
  assert.equal(changelogNotes('## 3.0.0 (2026-12-18)\n**New app.**\n\n## 2.2.0\nold', v), '**New app.**');
});
