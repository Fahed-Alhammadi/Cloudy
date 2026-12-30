// Checks an updater signature the way the installed app does (tauri-plugin-updater, minisign): the file's own
// signature, the signed comment, and the version in that comment (the app refuses an update without it,
// requireSignedVersion). Needs only Node: macOS' openssl cannot check Ed25519.
import { createHash, createPublicKey, verify } from 'node:crypto';

const bytes = (line) => Buffer.from(line, 'base64');

/** Tauri's public key (tauri.conf.json `plugins.updater.pubkey`, or a `.pub` file of `tauri signer generate`). */
function publicKey(text) {
  const raw = bytes(Buffer.from(text.trim(), 'base64').toString('utf8').split('\n')[1] ?? '');
  if (raw.length !== 42 || raw.subarray(0, 2).toString() !== 'Ed') throw new Error('not an updater public key');
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw.subarray(10)]);
  return { id: raw.subarray(2, 10), key: createPublicKey({ key: der, format: 'der', type: 'spki' }) };
}

/**
 * Throws unless `signature` (the content of a .sig file) is one of `pubkey` over `data` for `version`.
 * @param {{ data: Buffer, signature: string, pubkey: string, version: string }} input
 */
export function checkSignature({ data, signature, pubkey, version }) {
  const { id, key } = publicKey(pubkey);
  const [, line = '', comment = '', global = ''] = Buffer.from(signature.trim(), 'base64').toString('utf8').split('\n');
  const sig = bytes(line);
  if (sig.length !== 74) throw new Error('not an updater signature');
  if (!sig.subarray(2, 10).equals(id)) throw new Error('signed with another key');
  const kind = sig.subarray(0, 2).toString(); // "ED": over the file's BLAKE2b hash, "Ed": over the file itself
  const message = kind === 'ED' ? createHash('blake2b512').update(data).digest() : data;
  if (!verify(null, message, key, sig.subarray(10))) throw new Error('the signature does not fit the file');
  const trusted = comment.replace(/^trusted comment: /, '').replace(/\r$/, '');
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted)]), key, bytes(global))) throw new Error('the signed comment was changed');
  const signed = trusted.split('\t').find((p) => p.startsWith('version:'))?.slice('version:'.length);
  if (signed !== version) throw new Error(`signed for version ${signed ?? '(none)'}, not ${version}`);
}
