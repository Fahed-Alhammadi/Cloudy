// The 2026-12-29 review: what can be checked without a database. Run: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { readdirSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

const dataDir = await mkdtemp(path.join(tmpdir(), 'cloudy-test-'));
process.env.DATA_DIR = dataDir;
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const { pool } = await import('../src/db.ts');
const { blobPath, spaceWatch } = await import('../src/files.ts');
const { sendItemsZip } = await import('../src/download.ts');
const { write } = await import('../src/events.ts');
const { namedAccount } = await import('../src/auth.ts');
const { validTimeZone, wallTime } = await import('../src/timezones.ts');
const { newChallenge, verifyRegistration } = await import('../src/webauthn.ts');

after(async () => {
  await pool.end().catch(() => {});
  await rm(dataDir, { recursive: true, force: true });
});

/** A response whose visitor goes away at write number `leaveAt`. */
function visitor(leaveAt: number) {
  let n = 0;
  return Object.assign(new EventEmitter(), {
    destroyed: false, writableEnded: false,
    writeHead() {},
    write() {
      if (++n < leaveAt) return true;
      setImmediate(() => { this.destroyed = true; this.emit('close'); });
      return false;
    },
    end() { this.writableEnded = true; },
    destroy() { this.destroyed = true; },
  }) as any;
}

test('a ZIP download that is broken off leaves no file open, wherever it stops', { skip: process.platform !== 'linux' && 'reads /proc/self/fd' }, async () => {
  const blob = randomUUID();
  await mkdir(path.dirname(blobPath(blob)), { recursive: true });
  await writeFile(blobPath(blob), Buffer.alloc(300_000, 1));
  const node = { id: 1, name: 'a.bin', is_dir: false, blob, mtime: new Date(), size: 300_000 } as any;
  const open = () => readdirSync('/proc/self/fd').filter((fd) => {
    try { return readlinkSync(`/proc/self/fd/${fd}`) === blobPath(blob); } catch { return false; } // (the listing's own)
  }).length;
  // 1 = the entry's header (nothing has read the file yet), 2 and later = its bytes, 7 = what follows them.
  for (let at = 1; at <= 8; at++) for (let i = 0; i < 3; i++) await sendItemsZip(visitor(at), 'x', async () => [node]);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(open(), 0);
});

test('the free space is asked again about every 8 MiB of a request, not for every piece', async () => {
  let asked = 0;
  const watch = spaceWatch(() => 0, async () => { asked++; });
  for (let i = 0; i < 20 * 16; i++) await watch(64 * 1024); // 20 MiB
  assert.equal(asked, 2);
  await assert.rejects(spaceWatch(() => Number.MAX_VALUE)(9 * 1024 * 1024)!, (e: any) => e.status === 507);
});

test('live updates: a client that stopped reading is cut off, not buffered for', () => {
  const stream = (waiting: number) => ({ writableEnded: false, destroyed: false, writableLength: waiting, sent: 0,
    write() { this.sent++; }, destroy() { this.destroyed = true; } }) as any;
  const reading = stream(1000);
  write(reading, 'x');
  assert.deepEqual([reading.sent, reading.destroyed], [1, false]);
  const stuck = stream(5 * 1024 * 1024);
  write(stuck, 'x');
  assert.deepEqual([stuck.sent, stuck.destroyed], [0, true]);
});

test('an account is found by its name in any case, two that differ only in case by the exact one', () => {
  assert.equal(namedAccount([{ id: 'sarah' }], 'Sarah')?.id, 'sarah');
  assert.equal(namedAccount([{ id: 'Sarah' }, { id: 'sarah' }], 'sarah')?.id, 'sarah');
  assert.equal(namedAccount([{ id: 'Sarah' }, { id: 'sarah' }], 'SARAH'), undefined);
  assert.equal(namedAccount([], 'x'), undefined);
});

test('time zones still work after thousands of spellings of one', () => {
  const letters = 'america/argentina/buenos_aires';
  for (let i = 0; i < 3000; i++) {
    assert.ok(validTimeZone([...letters].map((c, k) => ((i >> k % 12) & 1 ? c.toUpperCase() : c)).join('')));
  }
  assert.equal(wallTime('Asia/Dubai', Date.UTC(2026, 0, 1, 12)).hour, 16);
});

test('a passkey whose public key is no key is a 400, not a server error', () => {
  const head = (major: number, n: number) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
  const bytes = (b: Buffer) => Buffer.concat([head(2, b.length), b]);
  const text = (s: string) => Buffer.concat([head(3, s.length), Buffer.from(s)]);
  // ES256 with a point that is not on the curve.
  const cose = Buffer.concat([head(5, 5), head(0, 1), head(0, 2), head(0, 3), head(1, 6), head(1, 0), head(0, 1),
    head(1, 1), bytes(Buffer.alloc(32, 1)), head(1, 2), bytes(Buffer.alloc(32, 1))]);
  const authData = Buffer.concat([createHash('sha256').update('localhost').digest(), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16),
    Buffer.from([0, 4]), Buffer.from('cred'), cose]);
  const client = { type: 'webauthn.create', challenge: newChallenge('ann'), origin: 'http://localhost:8080' };
  const req = { headers: { host: 'localhost:8080' }, socket: { remoteAddress: '127.0.0.1' } } as any;
  assert.throws(() => verifyRegistration(req, 'ann', {
    clientDataJSON: Buffer.from(JSON.stringify(client)).toString('base64url'),
    attestationObject: Buffer.concat([head(5, 1), text('authData'), bytes(authData)]).toString('base64url'),
  }), (e: any) => e.status === 400 && e.message === 'Invalid credential public key');
});
