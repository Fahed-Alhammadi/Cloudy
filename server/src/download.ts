import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { blobPath, children, splitName } from './files.ts';
import type { Node } from './files.ts';

/** Types the browser may render inline (never HTML/SVG: those could run script on our origin). */
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon)|video\/|audio\/|application\/pdf$|text\/)/;
/**
 * Types a page could load as script, style or document from our origin (<script src="…/download">): downloads of these
 * are sent as plain bytes, so an uploaded file can never act as the app's own code.
 */
const ACTIVE = /^(text\/(javascript|ecmascript|css|html|xml)|application\/(x-)?(javascript|ecmascript)|application\/(xhtml\+)?xml|image\/svg\+xml)/i;

export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  // RFC 5987 value: encodeURIComponent leaves ' ( ) * as they are, and a "'" in it ("L'été.jpg") split the value, so
  // browsers fell back to the plain name, where every non-ASCII letter is "_" ("L'_t_.jpg").
  const ext = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${ext}`;
}

/** Streams a stored file blob, honoring Range and If-None-Match. */
export function sendBlob(
  req: IncomingMessage,
  res: ServerResponse,
  blob: string,
  opts: { size: number; mime: string; etag: string; mtime: Date; name: string; inline?: boolean },
): void {
  const etag = `"${opts.etag}"`;
  const inline = !!opts.inline && INLINE_SAFE.test(opts.mime);
  // Text is always delivered as plain text so it cannot execute. A download (not shown in the page) goes as plain
  // bytes: a browser or system that sees a type may "correct" the name to match it ("nginx.conf" → "nginx.conf.txt").
  const type = inline && opts.mime.startsWith('text/') ? 'text/plain; charset=utf-8'
    : !inline ? 'application/octet-stream' : opts.mime;
  const headers: Record<string, string | number> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Last-Modified': new Date(opts.mtime).toUTCString(),
    'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', opts.name),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-cache',
  };
  if (!opts.mime.startsWith('application/pdf')) headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'";

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  let start = 0;
  let end = opts.size - 1;
  let status = 200;
  // A resume (If-Range) of a file that changed since gets the whole new file, not a mix of two versions.
  const ifRange = req.headers['if-range'];
  const changed = ifRange !== undefined && ifRange !== etag && ifRange !== headers['Last-Modified'];
  const range = changed ? null : /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  // "bytes=-" names no range at all: an invalid Range is ignored (RFC 9110 §14.2), the whole file goes, not a 416.
  if (range && opts.size > 0 && (range[1] !== '' || range[2] !== '')) {
    if (range[1] === '') {
      start = Math.max(0, opts.size - Number(range[2]));
    } else {
      start = Number(range[1]);
      if (range[2] !== '') end = Math.min(end, Number(range[2]));
    }
    if (start > end || start >= opts.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${opts.size}` });
      res.end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${opts.size}`;
  }
  headers['Content-Length'] = opts.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || opts.size === 0) {
    res.end();
    return;
  }
  // pipeline, not pipe: a client that goes away (video seeking aborts range requests all the time) must close the
  // blob's read stream too, or its file descriptor stays open for the life of the process.
  sendFile(res, blobPath(blob), { start, end });
}

/** Streams a file into the response; a read error or a disconnected client destroys both sides (no fd left open). */
export function sendFile(res: ServerResponse, file: string, range?: { start: number; end: number }): void {
  pipeline(createReadStream(file, range), res).catch(() => res.destroy());
}

export function sendNodeFile(req: IncomingMessage, res: ServerResponse, node: Node, inline = false): void {
  sendBlob(req, res, node.blob!, { size: node.size, mime: node.mime, etag: node.etag, mtime: node.mtime, name: node.name, inline });
}

// ---------------------------------------------------------------- zip

/**
 * Extended timestamp (0x5455) with the modification time in UTC. The DOS time beside it has no time zone, so unzip
 * tools read it in the computer's zone, while the server writes it in its own (UTC in the container): a file changed
 * at 14:00 in Dubai showed 10:00. Tools that know this field (most) use it instead.
 */
function utcExtra(d: Date): Buffer {
  const b = Buffer.alloc(9);
  b.writeUInt16LE(0x5455, 0);
  b.writeUInt16LE(5, 2);
  b.writeUInt8(1, 4); // the modification time follows
  b.writeUInt32LE(Math.max(0, Math.min(0xffffffff, Math.floor(d.getTime() / 1000))), 5);
  return b;
}

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Streams a folder as a ZIP: its contents at the top of the archive. */
export function sendZip(res: ServerResponse, root: Node): Promise<void> {
  return sendItemsZip(res, root.name || 'files', () => children(root.id));
}

/** `name`, or `name (2)`, `name (3)`… (before the extension of a file) when the archive already has it. */
function unusedName(name: string, isDir: boolean, taken: Set<string>): string {
  const [base, ext] = splitName(name, isDir);
  let out = name;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${base} (${i})${ext}`;
  taken.add(out.toLowerCase());
  return out;
}

/**
 * Streams files and folders (folders with everything in them) as an uncompressed ZIP named `<zipName>.zip`
 * (data descriptors, UTF-8 names). Store-only keeps CPU low; most cloud content is already compressed.
 * Items picked from several folders can share a name; those get "(2)"… so none overwrites another when unpacked.
 */
export async function sendItemsZip(res: ServerResponse, zipName: string, items: () => Promise<Node[]>): Promise<void> {
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': contentDisposition('attachment', zipName + '.zip'),
    'Cache-Control': 'no-store',
  });
  // HEAD gets the headers only: building the ZIP would read every file of the folder for nothing.
  if (res.req?.method === 'HEAD') return void res.end();
  const central: Buffer[] = [];
  let offset = 0;
  let count = 0;

  // A client that goes away must end the walk (the catch below destroys the response): a destroyed response never
  // drains, and a write waiting for it would keep the blob's read stream and its file descriptor open for good.
  const write = (buf: Buffer) =>
    new Promise<void>((resolve, reject) => {
      if (res.destroyed || res.writableEnded) return reject(new Error('client disconnected'));
      offset += buf.length;
      if (res.write(buf)) return resolve();
      const onDrain = () => { res.off('close', onClose); resolve(); };
      const onClose = () => { res.off('drain', onDrain); reject(new Error('client disconnected')); };
      res.once('drain', onDrain);
      res.once('close', onClose);
    });

  const addEntry = async (name: string, node: Node | null) => {
    const isDir = !node || node.is_dir;
    // Opened before anything of the entry is written: a stored file that can't be read (lost or damaged disk) is left
    // out, the rest of the archive still comes (it used to stop the whole download midway as a network error).
    let file: FileHandle | undefined;
    if (!isDir && node!.blob) {
      try { file = await open(blobPath(node!.blob), 'r'); } catch (e: any) {
        console.error(`ZIP: left out "${name}": ${e?.code ?? e?.message}`);
        return;
      }
    }
    try {
      await writeEntry(name, node, file);
    } finally {
      // Also when the visitor left before the first byte was read: a file left open for the garbage collector to find
      // is an error that ends the whole server. (Closing it twice does nothing.)
      await file?.close().catch(() => {});
    }
  };

  const writeEntry = async (name: string, node: Node | null, file: FileHandle | undefined) => {
    const isDir = !node || node.is_dir;
    const nameBuf = Buffer.from(name, 'utf8');
    const when = node ? new Date(node.mtime) : new Date();
    const { time, date } = dosTime(when);
    const extra = utcExtra(when);
    const flags = isDir ? 0x0800 : 0x0808;
    const headerOffset = offset;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(extra.length, 28);
    await write(Buffer.concat([local, nameBuf, extra]));

    let crc = 0;
    let size = 0;
    if (file) {
      for await (const chunk of file.createReadStream({ autoClose: true })) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        await write(chunk);
      }
      const desc = Buffer.alloc(16);
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(crc >>> 0, 4);
      desc.writeUInt32LE(size, 8);
      desc.writeUInt32LE(size, 12);
      await write(desc);
    }

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(flags, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc >>> 0, 16);
    cen.writeUInt32LE(size, 20);
    cen.writeUInt32LE(size, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(extra.length, 30);
    cen.writeUInt32LE(isDir ? 0x10 : 0, 38);
    cen.writeUInt32LE(headerOffset, 42);
    central.push(cen, nameBuf, extra);
    count++;
  };

  // Names that differ only in case ("Report.pdf", "report.pdf") may share a folder here, but not on Windows or a Mac:
  // unpacking would overwrite one. The second gets "(2)", as at the top.
  const walk = async (dir: Node, prefix: string) => {
    const taken = new Set<string>();
    for (const c of await children(dir.id)) {
      const name = prefix + unusedName(c.name, c.is_dir, taken) + (c.is_dir ? '/' : '');
      await addEntry(name, c);
      if (c.is_dir) await walk(c, name);
    }
  };

  try {
    const taken = new Set<string>();
    for (const item of await items()) {
      const name = unusedName(item.name || 'files', item.is_dir, taken) + (item.is_dir ? '/' : ''); // '' = a root folder
      await addEntry(name, item);
      if (item.is_dir) await walk(item, name);
    }
    const cd = Buffer.concat(central);
    const cdOffset = offset;
    await write(cd);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(cdOffset, 16);
    res.end(end);
  } catch {
    res.destroy();
  }
}
