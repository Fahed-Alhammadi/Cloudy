// When a picture or video was taken, for the Photos page: read once per blob (blobs never change) from the file itself
// and kept in `media_info`. JPEG and TIFF-based files: the EXIF DateTimeOriginal (with OffsetTimeOriginal when the
// camera wrote one, else in the owner's time zone). MP4/MOV: the movie header's creation time (UTC) and its length.
// Anything else, or a file that says nothing, gets a row with no date: the page then uses the file's own date.
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { q, one } from './db.ts';
import { blobPath } from './files.ts';
import { zonedToUtc, canonicalTimeZone } from './timezones.ts';

export interface MediaInfo { taken: Date | null; duration: number | null }

/** The kinds the Photos page lists (no SVG or icons: those are drawings, not photos). */
export const MEDIA_WHERE = `(n.mime LIKE 'image/%' OR n.mime LIKE 'video/%') AND n.mime NOT IN ('image/svg+xml', 'image/x-icon')`;

const NONE: MediaInfo = { taken: null, duration: null };
const sane = (ms: number) => Number.isFinite(ms) && ms > Date.UTC(1971, 0, 1) && ms < Date.now() + 86_400_000 * 2;

async function readAt(fh: FileHandle, pos: number, len: number): Promise<Buffer> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead);
}

/** Reads the date (and a video's length) from the file of `blob`. Never throws: a file it can't read says nothing. */
export async function readMediaInfo(blob: string, mime: string, tz: string): Promise<MediaInfo> {
  let fh: FileHandle | null = null;
  try {
    fh = await open(blobPath(blob), 'r');
    if (mime === 'video/mp4' || mime === 'video/quicktime') return await movieInfo(fh);
    if (mime.startsWith('image/')) {
      const head = await readAt(fh, 0, 256 * 1024);
      return { taken: exifTaken(head, tz), duration: null };
    }
    return NONE;
  } catch {
    return NONE;
  } finally {
    await fh?.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- EXIF

export function exifTaken(buf: Buffer, tz: string): Date | null {
  if (buf.length < 4) return null;
  // TIFF-based files (TIFF, most camera raw formats) start with the TIFF header itself.
  if ((buf[0] === 0x49 && buf[1] === 0x49) || (buf[0] === 0x4d && buf[1] === 0x4d)) return tiffTaken(buf, tz);
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd9 || marker === 0xda) return null; // end of image / start of the picture data: no EXIF before it
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    if (marker === 0xe1 && buf.toString('latin1', i + 4, i + 10) === 'Exif\0\0') return tiffTaken(buf.subarray(i + 10, Math.min(buf.length, i + 2 + len)), tz);
    i += 2 + len;
  }
  return null;
}

function tiffTaken(t: Buffer, tz: string): Date | null {
  if (t.length < 8) return null;
  const le = t[0] === 0x49;
  const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  if (u16(2) !== 42) return null;
  // The entries of the directory at `off`, as tag → offset of the entry.
  const dir = (off: number) => {
    const out = new Map<number, number>();
    if (off < 8 || off + 2 > t.length) return out;
    const n = Math.min(u16(off), 512);
    for (let k = 0; k < n; k++) {
      const e = off + 2 + k * 12;
      if (e + 12 > t.length) break;
      out.set(u16(e), e);
    }
    return out;
  };
  const ascii = (e: number | undefined) => {
    if (e === undefined) return null;
    const count = u32(e + 4);
    if (count < 1 || count > 64) return null;
    const at = count <= 4 ? e + 8 : u32(e + 8);
    if (at + count > t.length) return null;
    return t.toString('latin1', at, at + count).replace(/\0.*$/s, '').trim();
  };
  const ifd0 = dir(u32(4));
  const exifPtr = ifd0.get(0x8769);
  const exif = exifPtr !== undefined ? dir(u32(exifPtr + 8)) : new Map<number, number>();
  const text = ascii(exif.get(0x9003)) ?? ascii(exif.get(0x9004)) ?? ascii(ifd0.get(0x0132));
  const m = text && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  const offset = ascii(exif.get(0x9011)) ?? ascii(exif.get(0x9010));
  const o = offset && /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  const ms = o
    ? Date.UTC(y, mo - 1, d, h, mi, s) - (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])) * 60_000
    : zonedToUtc(tz, y, mo, d, h, mi, s);
  return sane(ms) ? new Date(ms) : null;
}

// ---------------------------------------------------------------- MP4 / MOV

const MAC_EPOCH = Date.UTC(1904, 0, 1);

export async function movieInfo(fh: FileHandle): Promise<MediaInfo> {
  const size = (await fh.stat()).size;
  // The top-level boxes, skipping the (big) media data, to the movie box; its header box comes first in practice.
  let pos = 0;
  for (let guard = 0; pos + 8 <= size && guard < 1000; guard++) {
    const head = await readAt(fh, pos, 16);
    if (head.length < 8) break;
    let len = head.readUInt32BE(0);
    const type = head.toString('latin1', 4, 8);
    let hdr = 8;
    if (len === 1) { if (head.length < 16) break; len = Number(head.readBigUInt64BE(8)); hdr = 16; }
    else if (len === 0) len = size - pos;
    if (len < hdr) break;
    if (type === 'moov') {
      const end = Math.min(pos + len, size);
      let c = pos + hdr;
      for (let g = 0; c + 8 <= end && g < 200; g++) {
        const ch = await readAt(fh, c, 8);
        const clen = ch.readUInt32BE(0);
        if (ch.toString('latin1', 4, 8) === 'mvhd') {
          const b = await readAt(fh, c + 8, 32);
          if (b.length < 20) return NONE;
          const v1 = b[0] === 1;
          if (v1 && b.length < 32) return NONE;
          const created = v1 ? Number(b.readBigUInt64BE(4)) : b.readUInt32BE(4);
          const scale = v1 ? b.readUInt32BE(20) : b.readUInt32BE(12);
          const length = v1 ? Number(b.readBigUInt64BE(24)) : b.readUInt32BE(16);
          const ms = MAC_EPOCH + created * 1000;
          return { taken: created && sane(ms) ? new Date(ms) : null, duration: scale ? Math.round((length / scale) * 10) / 10 : null };
        }
        if (clen < 8) break;
        c += clen;
      }
      return NONE;
    }
    pos += len;
  }
  return NONE;
}

// ---------------------------------------------------------------- the table

let running: Promise<void> | null = null;
const waiting = new Map<string, { blob: string; mime: string; tz: string }>();

async function store(blob: string, mime: string, tz: string): Promise<void> {
  if (await one(`SELECT 1 FROM media_info WHERE blob = $1`, [blob])) return;
  const info = await readMediaInfo(blob, mime, tz);
  await q(`INSERT INTO media_info (blob, taken, duration) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [blob, info.taken, info.duration]);
}

function work(): Promise<void> {
  running ??= (async () => {
    try {
      while (waiting.size) {
        const batch = [...waiting.values()].slice(0, 8);
        await Promise.all(batch.map((x) => store(x.blob, x.mime, x.tz).catch((e) => console.error(`media info for ${x.blob}:`, e?.message ?? e))));
        for (const x of batch) waiting.delete(x.blob);
      }
    } finally {
      running = null;
    }
  })();
  return running;
}

/**
 * Reads what is missing for `owner`'s pictures and videos: up to `waitMs` while the request waits, the rest in the
 * background. Returns how many are still to be read.
 */
export async function readMissing(owner: string, waitMs = 2500): Promise<number> {
  const user = await one<{ timezone: string | null }>(`SELECT timezone FROM users WHERE id = $1`, [owner]);
  const tz = canonicalTimeZone(user?.timezone) ?? 'UTC';
  const rows = await q<{ blob: string; mime: string }>(
    `SELECT DISTINCT ON (n.blob) n.blob, n.mime FROM nodes n
      WHERE n.owner = $1 AND n.deleted_at IS NULL AND NOT n.is_dir AND n.blob IS NOT NULL AND ${MEDIA_WHERE}
        AND NOT EXISTS (SELECT 1 FROM media_info m WHERE m.blob = n.blob)
      LIMIT 20000`,
    [owner],
  );
  for (const r of rows) if (!waiting.has(r.blob)) waiting.set(r.blob, { blob: r.blob, mime: r.mime, tz });
  if (!waiting.size) return 0;
  await Promise.race([work(), new Promise((r) => setTimeout(r, waitMs))]);
  return rows.filter((r) => waiting.has(r.blob)).length;
}

/** Removes rows whose blob is gone (hourly, like the content hashes). */
export async function gcMedia(): Promise<void> {
  await q(`DELETE FROM media_info m WHERE NOT EXISTS (SELECT 1 FROM nodes n WHERE n.blob = m.blob)`);
}
