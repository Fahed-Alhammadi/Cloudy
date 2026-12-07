// Speed limits (Settings → Sync), one for uploads and one for downloads, shared by every account and every transfer:
// together they send (or read) no faster than the limit. No Electron here (tests import it).

const nap = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const onAbort = () => { clearTimeout(t); reject(signal!.reason); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

export class Limiter {
  private rate = 0; // bytes per second, 0 = no limit
  private next = 0; // when the line is free again (ms)
  private epoch = 0; // bumped by every change: callers waiting under an old limit stop waiting

  /** Bytes per second; 0 (or less) = no limit. Applies at once, also to transfers already running. */
  set(rate: number): void {
    const r = rate > 0 ? rate : 0;
    if (r === this.rate) return;
    this.rate = r;
    this.next = 0;
    this.epoch++;
  }

  get limit(): number { return this.rate; }

  /** How much to send in one request under the limit: about a second's worth (at least 256 KiB, at most `max`). */
  piece(max: number): number {
    return this.rate ? Math.max(Math.min(max, 256 * 1024), Math.min(max, Math.floor(this.rate))) : max;
  }

  /** Waits for its turn to move `n` bytes. Turns are handed out in order, each as long as `n` takes at the limit. */
  async take(n: number, signal?: AbortSignal): Promise<void> {
    if (!this.rate || n <= 0) return;
    const now = Date.now();
    const start = Math.max(now, this.next);
    this.next = start + (n / this.rate) * 1000;
    const epoch = this.epoch;
    for (let wait = start - Date.now(); wait > 0 && epoch === this.epoch; wait = start - Date.now()) await nap(Math.min(wait, 250), signal);
  }
}

export const uploadLimit = new Limiter();
export const downloadLimit = new Limiter();
