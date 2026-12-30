// The checks of a release's feed and signatures: node --test app/scripts/check-feed.test.mjs
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { test } from 'node:test';
import { PLATFORMS, appKey, checkFeed } from './check-feed.mjs';
import { buildLatestJson } from './latest-json.mjs';
import { checkSignature } from './update-signature.mjs';

/** A key and its signatures as the Tauri CLI writes them. */
function signer() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const id = randomBytes(8);
  const b64 = (s) => Buffer.from(s).toString('base64');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  return {
    pubkey: b64(`untrusted comment: minisign public key\n${Buffer.concat([Buffer.from('Ed'), id, raw]).toString('base64')}\n`),
    sign(data, comment) {
      const sig = sign(null, createHash('blake2b512').update(data).digest(), privateKey);
      const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
      return b64(`untrusted comment: signature\n${Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64')}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`);
    },
  };
}
const key = signer();
const data = Buffer.from('a package');
const good = key.sign(data, 'timestamp:1\tfile:a\tversion:3.0.0');
const check = (over) => () => checkSignature({ data, signature: good, pubkey: key.pubkey, version: '3.0.0', ...over });

test('a signature fits only its file, key and version', () => {
  check({})();
  assert.throws(check({ data: Buffer.from('b package') }), /does not fit the file/);
  assert.throws(check({ pubkey: signer().pubkey }), /another key/);
  assert.throws(check({ version: '3.0.1' }), /signed for version 3\.0\.0, not 3\.0\.1/);
  assert.throws(check({ signature: key.sign(data, 'timestamp:1\tfile:a') }), /signed for version \(none\)/);
  const lines = Buffer.from(good, 'base64').toString().replace('version:3.0.0', 'version:3.0.1');
  assert.throws(check({ signature: Buffer.from(lines).toString('base64'), version: '3.0.1' }), /comment was changed/);
  assert.throws(check({ signature: '' }), /not an updater signature/);
});

test('the key in tauri.conf.json is one', () => {
  assert.throws(check({ pubkey: appKey() }), /another key/); // read, and not this one
});

test('a feed is complete, and every file fits', async () => {
  const v = '3.0.0';
  const files = [`Cloudy_${v}_x64-setup.exe`, `Cloudy_${v}_amd64.AppImage`, `Cloudy_${v}_aarch64.AppImage`, `Cloudy_${v}_amd64.deb`, `Cloudy_${v}_arm64.deb`, `Cloudy-${v}-mac.app.tar.gz`];
  const make = () => buildLatestJson({ files: files.flatMap((f) => [f, `${f}.sig`]), version: v, pubDate: new Date(), readSig: (n) => key.sign(Buffer.from(n.slice(0, -4)), `version:${v}`) });
  const input = { version: v, pubkey: key.pubkey, read: (name) => Buffer.from(name) };
  assert.deepEqual((await checkFeed(make(), input)).sort(), [...files].sort());
  assert.deepEqual(Object.keys(make().platforms).sort(), [...PLATFORMS].sort());
  await assert.rejects(checkFeed(make(), { ...input, version: '3.0.1' }), /is for 3\.0\.0/);
  await assert.rejects(checkFeed(make(), { ...input, read: (n) => Buffer.from(n.endsWith('.exe') ? 'broken' : n) }), /x64-setup\.exe: the signature does not fit/);
  const less = make(); delete less.platforms['linux-aarch64-deb'];
  await assert.rejects(checkFeed(less, input), /no linux-aarch64-deb/);
  const other = make(); other.platforms['windows-x86_64'].url = other.platforms['windows-x86_64'].url.replace('desktop-3.0.0', 'desktop-2.0.0');
  await assert.rejects(checkFeed(other, input), /not on the release desktop-3\.0\.0/);
});
