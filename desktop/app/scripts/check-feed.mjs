#!/usr/bin/env node
// Checks a release's latest.json and packages, before and after they are public (.github/workflows/desktop.yml).
//   node desktop/app/scripts/check-feed.mjs --version X.Y.Z --dir DIR [--pubkey FILE]
//       DIR holds the packages and latest.json: every platform is there and every signature fits its file, for this
//       version, with the public key the apps trust (tauri.conf.json; FILE: another one, for a throwaway key).
//   node desktop/app/scripts/check-feed.mjs --version X.Y.Z --public [--dir DIR]
//       What users get: latest.json where installed apps read it says X.Y.Z, every file it names and the dmg can be
//       downloaded, and the signatures fit. With DIR every download must also be the same file as in DIR. GitHub may
//       need a moment after publishing: the feed is asked for again for five minutes.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { BASE_URL } from './latest-json.mjs';
import { checkSignature } from './update-signature.mjs';

export const FEED = 'https://github.com/Fahed-Alhammadi/Cloudy/releases/latest/download/latest.json';
export const PLATFORMS = ['windows-x86_64', 'windows-x86_64-nsis', 'linux-x86_64', 'linux-x86_64-appimage', 'linux-x86_64-deb',
  'linux-aarch64', 'linux-aarch64-appimage', 'linux-aarch64-deb', 'darwin-aarch64', 'darwin-aarch64-app', 'darwin-x86_64', 'darwin-x86_64-app'];

/** The key installed apps trust. */
export const appKey = () => JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'tauri.conf.json'), 'utf8')).plugins.updater.pubkey;

/** Throws unless the manifest is complete for `version` and every signature fits the file `read(name)` gives. */
export async function checkFeed(manifest, { version, pubkey, read }) {
  if (manifest.version !== version) throw new Error(`latest.json is for ${manifest.version}, not ${version}`);
  const missing = PLATFORMS.filter((p) => !manifest.platforms?.[p]);
  if (missing.length) throw new Error(`latest.json has no ${missing.join(', ')}`);
  const files = new Map(); // name → signature
  for (const [platform, { url, signature }] of Object.entries(manifest.platforms)) {
    const base = `${BASE_URL}/desktop-${version}/`;
    if (!url.startsWith(base)) throw new Error(`${platform}: ${url} is not on the release desktop-${version}`);
    const name = decodeURIComponent(url.slice(base.length));
    if (files.has(name) && files.get(name) !== signature) throw new Error(`${name} has two signatures`);
    files.set(name, signature);
  }
  for (const [name, signature] of files) {
    try { checkSignature({ data: await read(name), signature, pubkey, version }); } catch (e) { throw new Error(`${name}: ${e.message}`); }
    console.log(`ok  ${name}: signed for ${version}`);
  }
  return [...files.keys()];
}

/** A public download; tried again while GitHub has a moment. */
export async function download(url, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
}

async function main() {
  const { values: o } = parseArgs({ options: { version: { type: 'string' }, dir: { type: 'string' }, pubkey: { type: 'string' }, public: { type: 'boolean', default: false } } });
  if (!/^\d+\.\d+\.\d+$/.test(o.version ?? '') || (!o.public && !o.dir)) throw new Error('usage: check-feed.mjs --version X.Y.Z [--public] [--dir DIR] [--pubkey FILE]');
  const { version, dir } = o;
  const pubkey = o.pubkey ? readFileSync(o.pubkey, 'utf8') : appKey();
  if (!o.public) {
    await checkFeed(JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')), { version, pubkey, read: (name) => readFileSync(join(dir, name)) });
    return;
  }
  let feed;
  for (const end = Date.now() + 300_000; ;) {
    feed = await download(FEED);
    const now = JSON.parse(feed).version;
    if (now === version) break;
    if (Date.now() > end) throw new Error(`installed apps still read ${now} from ${FEED}`);
    console.log(`latest.json still says ${now}; asking again`);
    await new Promise((r) => setTimeout(r, 10_000));
  }
  const sum = (data) => createHash('sha256').update(data).digest('hex');
  const same = (name, data) => { if (dir && sum(data) !== sum(readFileSync(join(dir, name)))) throw new Error(`${name}: the download is not the file that was checked`); };
  same('latest.json', feed);
  const read = async (name) => {
    const data = await download(`${BASE_URL}/desktop-${version}/${encodeURIComponent(name)}`);
    same(name, data);
    return data;
  };
  await checkFeed(JSON.parse(feed), { version, pubkey, read });
  await read(`Cloudy-${version}-mac.dmg`);
  console.log(`ok  installed apps are offered ${version}; every download is there${dir ? ' and is the file that was checked' : ''}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { await main(); } catch (e) { console.error(`::error::${e.message}`); process.exit(1); }
}
