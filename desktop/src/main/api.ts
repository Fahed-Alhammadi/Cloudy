// Cloudy JSON API client for the sync engine (bearer device token, same endpoints as the mobile apps).
import { open } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { uploadLimit, downloadLimit } from './throttle.ts';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';

export interface RemoteNode {
  id: number;
  name: string;
  isDir: boolean;
  size: number;
  etag: string;
  mtime: string;
  parentId: number | null;
  /** SHA-256 of the content (servers from 1.16; null while the server is still computing it, absent for folders). */
  sha256?: string | null;
}

/** `id` is the username. */
/** `id` is the username; `avatar` the profile picture's version (servers from 1.20; null: none). */
export interface Me {
  id: string; displayName?: string; rootId: number; avatar?: string | null;
  /** Bytes in the account, and its quota (null: none). */
  used?: number; quotaBytes?: number | null;
  /** Many small files per request (POST /api/uploads/batch, servers from 2.3): at most `files` files, `bytes` bytes together. */
  uploadBatch?: BatchLimits;
}

export interface BatchLimits { files: number; bytes: number }

/** One file of a batch upload, its bytes read already. */
export interface BatchEntry { parentId: number; name: string; data: Uint8Array }

/** What became of one file of a batch: its node, or why the server refused it (that file alone). */
export type BatchResult = { node: RemoteNode } | { status: number; error: string };

export class ApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, message: string, body?: any) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** Server address as typed by the user → origin without trailing slash ("cloud.example.com" → https://…). */
export function normalizeServer(input: string): string {
  let s = input.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  const u = new URL(s);
  // Plain http:// would send the password and the device token in the clear: only on the local network.
  if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) throw new Error('HTTPS_REQUIRED');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

/** localhost, .local/.lan/.home.arpa names and private IPv4/IPv6 ranges (like the iPhone app's local-network rule). */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h === '::1') return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return h.startsWith('fe80:') || h.startsWith('fd') || h.startsWith('fc');
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** No answer at all from the server (Node's fetch, undici, Electron's `net::ERR_*`, our own timeouts). */
export function isNetworkError(e: any): boolean {
  const code = String(e?.cause?.code ?? e?.code ?? '');
  return (e instanceof TypeError && e.message === 'fetch failed') || code.startsWith('UND_ERR') || /^net::ERR_/.test(String(e?.message ?? ''))
    || ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE'].includes(code);
}

/** Worth sending a chunk again: no answer, a busy/failing server (not "storage full"), an offset mismatch or a chunk still in progress. */
const retryable = (e: any) => isNetworkError(e) || (e instanceof ApiError && ((e.status >= 500 && e.status !== 507) || e.status === 429
  || (e.status === 409 && (typeof e.body?.received === 'number' || /in progress/i.test(e.message)))));

/** JSON calls and upload chunks give up after this long; downloads and live events after this long without data. */
const JSON_TIMEOUT = 120_000;
const CHUNK_TIMEOUT = 15 * 60_000;
const IDLE_TIMEOUT = 120_000;
const EVENTS_IDLE = 90_000; // the server sends a ping every 25 s

function timedOut(): Error {
  return Object.assign(new Error('The server did not answer in time'), { code: 'ETIMEDOUT' });
}

/** A signal that fires on `signal` or after `ms` (0 = never); `expired()` tells our timeout from the caller's abort. */
function deadline(signal: AbortSignal | undefined, ms: number) {
  const own = new AbortController();
  const timer = ms ? setTimeout(() => own.abort(), ms) : null;
  return {
    signal: signal ? AbortSignal.any([signal, own.signal]) : own.signal,
    /** for idle timeouts: called whenever data arrives */
    touch() { if (timer) timer.refresh(); },
    expired: () => own.signal.aborted && !signal?.aborted,
    abort: () => own.abort(),
    done() { if (timer) clearTimeout(timer); },
  };
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const onAbort = () => { clearTimeout(t); reject(signal!.reason); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal?.addEventListener('abort', onAbort, { once: true }); // removed when the timer fires: the engine's signal lives long
});

export class Api {
  server: string;
  token: string;
  userAgent: string;
  /** The app passes Electron's `net.fetch` (system proxy and certificate store); tests use Node's. */
  fetch: Fetch;

  constructor(server: string, token: string, userAgent = 'Cloudy Desktop', fetchImpl: Fetch = globalThis.fetch) {
    this.server = server;
    this.token = token;
    this.userAgent = userAgent;
    this.fetch = fetchImpl;
  }

  /** Exchanges a username and password (and 2FA code) for a device token. */
  static async login(server: string, user: string, password: string, code: string | undefined, deviceName: string, userAgent?: string, fetchImpl?: Fetch) {
    const api = new Api(server, '', userAgent, fetchImpl);
    return api.json<{ token: string; user: Me }>('POST', '/api/auth/token', { user, password, code, deviceName });
  }

  /** Is a Cloudy server there? Its version (GET /status needs no sign-in). Throws when it does not answer like one. */
  static async serverVersion(server: string, userAgent?: string, fetchImpl: Fetch = globalThis.fetch, signal?: AbortSignal): Promise<string> {
    const res = await fetchImpl(`${server}/status`, { headers: { 'User-Agent': userAgent ?? 'Cloudy Desktop' }, signal, redirect: 'error' });
    const body = await res.json().catch(() => null) as { ok?: boolean; version?: unknown } | null;
    if (!res.ok || !body?.ok || typeof body.version !== 'string') throw new Error('NOT_CLOUDY');
    return body.version.slice(0, 32);
  }

  headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { 'X-Cloudy-Request': '1', 'User-Agent': this.userAgent, ...extra };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  async request(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
    const res = await this.fetch(this.server + path, { method, headers: this.headers(headers), body, signal });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data?.error || `HTTP ${res.status}`, data);
    }
    return res;
  }

  /** `request` + reading the JSON answer, given up after `ms` (a server or network that hangs must not stall a sync forever). */
  async call<T>(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}, signal?: AbortSignal, ms = JSON_TIMEOUT): Promise<T> {
    const d = deadline(signal, ms);
    try {
      const res = await this.request(method, path, body, headers, d.signal);
      return (res.status === 204 ? undefined : await res.json()) as T;
    } catch (e) {
      throw d.expired() ? timedOut() : e;
    } finally {
      d.done();
    }
  }

  json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.call<T>(method, path, body === undefined ? undefined : JSON.stringify(body),
      body === undefined ? {} : { 'Content-Type': 'application/json' }, signal);
  }

  me = () => this.json<Me>('GET', '/api/me');

  /** The server's batch limits, asked at most every 10 minutes (a server updated while the app runs gains them). */
  private batch: { limits: BatchLimits | null; at: number } | null = null;

  async batchLimits(signal?: AbortSignal): Promise<BatchLimits | null> {
    if (this.batch && Date.now() - this.batch.at < 10 * 60_000) return this.batch.limits;
    const me = await this.call<Me>('GET', '/api/me', undefined, {}, signal);
    const b = me.uploadBatch;
    const ok = !!b && Number.isSafeInteger(b.files) && b.files > 0 && Number.isSafeInteger(b.bytes) && b.bytes > 0;
    this.batch = { limits: ok ? { files: b!.files, bytes: b!.bytes } : null, at: Date.now() };
    return this.batch.limits;
  }

  /**
   * Many small files in one request: a JSON manifest, a newline, then the files' bytes back to back. Each file is
   * stored or refused on its own (results in the same order); replaces a file of the same name like `upload`.
   * A server without the route (404) is remembered as having no batches until the limits are asked again.
   */
  async uploadBatch(entries: BatchEntry[], signal?: AbortSignal): Promise<BatchResult[]> {
    // The batch's id: when an answer is lost on the way back, the same batch is sent again and a server that stored it
    // already answers with what it stored (instead of storing every file a second time, as a new version).
    const batch = randomBytes(18).toString('base64url');
    const manifest = JSON.stringify({ batch, files: entries.map((e) => ({ parentId: e.parentId, name: e.name, size: e.data.length })) });
    const body = Buffer.concat([Buffer.from(manifest + '\n', 'utf8'), ...entries.map((e) => e.data)]);
    await uploadLimit.take(body.length, signal);
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await this.call<{ results: BatchResult[] }>('POST', '/api/uploads/batch', body as unknown as BodyInit,
          { 'Content-Type': 'application/octet-stream' }, signal, CHUNK_TIMEOUT);
        if (!Array.isArray(r?.results) || r.results.length !== entries.length) throw new ApiError(502, 'Unexpected answer to a batch upload');
        return r.results;
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 405)) this.batch = { limits: null, at: Date.now() };
        if (signal?.aborted || attempt >= 2 || !retryable(e)) throw e;
        await sleep(1000 * 2 ** attempt, signal);
      }
    }
  }

  /** A profile picture's bytes (null: none); `version` is the user's `avatar`. */
  async avatar(user: string, version: string): Promise<Buffer | null> {
    const d = deadline(undefined, JSON_TIMEOUT);
    try {
      const res = await this.request('GET', `/api/users/${encodeURIComponent(user)}/avatar?v=${encodeURIComponent(version)}`, undefined, {}, d.signal);
      const data = Buffer.from(await res.arrayBuffer());
      return data.length <= 4 * 1024 * 1024 ? data : null;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw d.expired() ? timedOut() : e;
    } finally {
      d.done();
    }
  }

  /** Stores a JPEG as the signed-in user's profile picture; answers its version. */
  setAvatar = (jpeg: Uint8Array) => this.call<{ avatar: string }>('PUT', '/api/me/avatar', jpeg as BodyInit, { 'Content-Type': 'image/jpeg' });
  removeAvatar = () => this.json<void>('DELETE', '/api/me/avatar');
  revoke = () => this.json<void>('POST', '/api/auth/revoke');
  node = (id: number) => this.json<{ node: RemoteNode; children?: RemoteNode[] }>('GET', `/api/nodes/${id}`);
  mkdir = (parentId: number, name: string) => this.json<RemoteNode>('POST', `/api/nodes/${parentId}/folders`, { name });
  move = (id: number, parentId: number, name: string) => this.json<RemoteNode>('PATCH', `/api/nodes/${id}`, { parentId, name });
  trash = (id: number) => this.json<void>('DELETE', `/api/nodes/${id}`);

  /** Streams a file to `dest`; a connection that stops sending data for `IDLE_TIMEOUT` fails instead of hanging. */
  async download(id: number, dest: string, signal?: AbortSignal, progress?: (bytes: number) => void): Promise<void> {
    const d = deadline(signal, IDLE_TIMEOUT);
    try {
      const res = await this.request('GET', `/api/nodes/${id}/download`, undefined, {}, d.signal);
      d.touch();
      let got = 0;
      progress?.(0);
      const alive = new Transform({
        transform(chunk, _enc, cb) {
          d.touch();
          // under a speed limit, the next bytes are read only when it is their turn (TCP then slows the server down)
          downloadLimit.take(chunk.length, d.signal).then(() => { d.touch(); progress?.((got += chunk.length)); cb(null, chunk); }, cb);
        },
      });
      await pipeline(Readable.fromWeb(res.body as any), alive, createWriteStream(dest));
    } catch (e) {
      throw d.expired() ? timedOut() : e;
    } finally {
      d.done();
    }
  }

  /**
   * Chunked upload; replaces a file with the same name, keeping the old one as a version. A chunk that fails on the
   * way (dropped connection, server restart) is retried a few times from the offset the server actually stored.
   */
  async upload(parentId: number, name: string, file: string, size: number, signal?: AbortSignal,
    progress?: (bytes: number) => void): Promise<{ id: number } & Partial<RemoteNode>> {
    const up = await this.json<{ id: string; chunkSize: number }>('POST', '/api/uploads', { parentId, name, size }, signal);
    progress?.(0);
    const fh = await open(file, 'r');
    try {
      let offset = 0;
      let failures = 0;
      const buf = Buffer.allocUnsafe(Math.min(up.chunkSize, Math.max(size, 1))); // every byte sent is read from the file first
      for (;;) {
        // under a speed limit: about a second's worth per request, so progress moves smoothly
        const { bytesRead } = await fh.read(buf, 0, Math.min(uploadLimit.piece(buf.length), size - offset), offset);
        if (bytesRead === 0 && offset < size) throw new Error('File got shorter while uploading');
        await uploadLimit.take(bytesRead, signal);
        let r: { received: number; done: boolean; node?: { id: number } & Partial<RemoteNode> };
        try {
          r = await this.call('PUT', `/api/uploads/${up.id}`, buf.subarray(0, bytesRead),
            { 'Upload-Offset': String(offset), 'Content-Type': 'application/octet-stream' }, signal, CHUNK_TIMEOUT);
        } catch (e) {
          // The server may have stored none, part or all of the chunk: carry on from what it has (404: the upload is gone).
          for (let err = e; ; ) {
            if (signal?.aborted || !retryable(err) || ++failures > 4) throw err;
            await sleep(500 * 2 ** failures, signal);
            try {
              offset = (await this.json<{ received: number }>('GET', `/api/uploads/${up.id}`, undefined, signal)).received;
              break;
            } catch (e2) {
              err = e2;
            }
          }
          continue;
        }
        failures = 0;
        offset = r.received;
        progress?.(offset);
        if (r.done) return r.node!;
      }
    } catch (e) {
      // Best effort and short: the server also expires abandoned uploads after a day.
      await this.call('DELETE', `/api/uploads/${up.id}`, undefined, {}, undefined, 10_000).catch(() => {});
      throw e;
    } finally {
      await fh.close();
    }
  }

  /**
   * Server-Sent Events (`/api/events`): calls `onChange` for every change event until `signal` aborts or the stream
   * ends. A stream that goes silent (no ping for `EVENTS_IDLE`: sleep, Wi-Fi change, a proxy dropping it) is ended too,
   * so the caller reconnects instead of waiting for ever.
   */
  async events(onChange: () => void, signal: AbortSignal, idleMs = EVENTS_IDLE): Promise<void> {
    const d = deadline(signal, idleMs);
    try {
      const res = await this.request('GET', '/api/events', undefined, { Accept: 'text/event-stream' }, d.signal);
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        d.touch();
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (/^event: change$/m.test(block)) onChange();
        }
      }
    } catch (e) {
      throw d.expired() ? timedOut() : e;
    } finally {
      d.done();
    }
  }
}
