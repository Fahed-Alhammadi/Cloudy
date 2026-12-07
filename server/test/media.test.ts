// Photos page dates: EXIF in JPEG/TIFF and the MP4/MOV movie header. Files are built by hand.  Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exifTaken, movieInfo } from '../src/media.ts';

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

/** A big-endian TIFF block: IFD0 with a pointer to an EXIF IFD holding the given ASCII tags. */
function tiff(tags: [number, string][]): Buffer {
  const ifd0At = 8;
  const exifAt = ifd0At + 2 + 12 + 4;
  const dataAt = exifAt + 2 + tags.length * 12 + 4;
  const entries: Buffer[] = [];
  const data: Buffer[] = [];
  let at = dataAt;
  for (const [tag, text] of tags) {
    const bytes = Buffer.from(text + '\0', 'latin1');
    entries.push(Buffer.concat([u16(tag), u16(2), u32(bytes.length), bytes.length <= 4 ? Buffer.concat([bytes, Buffer.alloc(4 - bytes.length)]) : u32(at)]));
    if (bytes.length > 4) { data.push(bytes); at += bytes.length; }
  }
  return Buffer.concat([
    Buffer.from('MM'), u16(42), u32(ifd0At),
    u16(1), u16(0x8769), u16(4), u32(1), u32(exifAt), u32(0),
    u16(tags.length), ...entries, u32(0),
    ...data,
  ]);
}

function jpegWith(t: Buffer): Buffer {
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), u16(16), Buffer.alloc(14), // a JFIF segment first
    Buffer.from([0xff, 0xe1]), u16(payload.length + 2), payload, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]);
}

test('JPEG: DateTimeOriginal with its offset', () => {
  const d = exifTaken(jpegWith(tiff([[0x9003, '2026:12:07 09:41:05'], [0x9011, '+04:00']])), 'UTC');
  assert.equal(d?.toISOString(), '2026-12-07T05:41:05.000Z');
});

test('JPEG: no offset → the owner\'s time zone', () => {
  assert.equal(exifTaken(jpegWith(tiff([[0x9003, '2026:07:01 12:00:00']])), 'Europe/Berlin')?.toISOString(), '2026-07-01T10:00:00.000Z');
});

test('TIFF header at the start (camera raw)', () => {
  assert.equal(exifTaken(tiff([[0x9003, '2025:01:02 03:04:05']]), 'UTC')?.toISOString(), '2025-01-02T03:04:05.000Z');
});

test('nothing usable: no EXIF, a broken date, garbage, a cut-off file', () => {
  assert.equal(exifTaken(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2]), 'UTC'), null);
  assert.equal(exifTaken(jpegWith(tiff([[0x9003, '0000:00:00 00:00:00']])), 'UTC'), null);
  assert.equal(exifTaken(Buffer.from('not a picture at all'), 'UTC'), null);
  const whole = jpegWith(tiff([[0x9003, '2026:12:07 09:41:05']]));
  for (let n = 0; n < whole.length; n += 7) exifTaken(whole.subarray(0, n), 'UTC'); // must not throw
});

function box(type: string, ...body: Buffer[]): Buffer {
  const b = Buffer.concat(body);
  return Buffer.concat([u32(b.length + 8), Buffer.from(type, 'latin1'), b]);
}

test('MP4: creation time and length from mvhd, after the media data', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cloudy-media-'));
  try {
    const created = (Date.UTC(2026, 11, 6, 18, 42, 0) - Date.UTC(1904, 0, 1)) / 1000;
    const mvhd = box('mvhd', Buffer.from([0, 0, 0, 0]), u32(created), u32(created), u32(600), u32(600 * 21), Buffer.alloc(80));
    const file = Buffer.concat([box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(5000)), box('moov', mvhd)]);
    const f = path.join(dir, 'clip.mp4');
    writeFileSync(f, file);
    const fh = await open(f, 'r');
    try {
      const info = await movieInfo(fh);
      assert.equal(info.taken?.toISOString(), '2026-12-06T18:42:00.000Z');
      assert.equal(info.duration, 21);
    } finally { await fh.close(); }
    // No creation time written (0): no date, the length still counts.
    writeFileSync(f, Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', box('mvhd', Buffer.alloc(4), u32(0), u32(0), u32(1000), u32(14_000), Buffer.alloc(80)))]));
    const fh2 = await open(f, 'r');
    try { assert.deepEqual(await movieInfo(fh2), { taken: null, duration: 14 }); } finally { await fh2.close(); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
