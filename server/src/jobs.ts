// Background jobs: the hourly housekeeping, run one after another, each on its own (one that fails no longer skips the
// rest), with what happened to each kept in memory for Administration → Jobs (since the server started).
import { q } from './db.ts';
import { expireDevices } from './auth.ts';
import { gcMedia } from './media.ts';
import { expireTrash, cleanStorage, gcHashes, backfillHashes, sweepBlobsDaily } from './files.ts';
import { expireInvitations } from './api/invitations.ts';
import { expireUploads, finishStrandedUploads } from './api/files.ts';
import { pruneOfficeCache } from './office.ts';
import { pruneThumbnails } from './thumbs.ts';
import { expirePasswordResets } from './mail.ts';
import { pruneEvents } from './activity.ts';
import { checkForUpdate } from './updates.ts';

export interface JobRun { at: string; ms: number; ok: boolean; error?: string }
interface Job { key: string; label: string; what: string; run: () => Promise<unknown>; last?: JobRun; lastFailure?: JobRun; running: boolean }

const HOUR = 3600_000;
const job = (key: string, label: string, what: string, run: () => Promise<unknown>): Job => ({ key, label, what, run, running: false });

const JOBS: Job[] = [
  job('sessions', 'Expired browser sign-ins', 'Removes browser sign-ins that ran out', () => q(`DELETE FROM sessions WHERE expires_at < now()`)),
  job('devices', 'Unused devices', 'Signs out phones and computers not used for the days set under Settings', async () => {
    const n = await expireDevices();
    if (n) console.log(`signed out ${n} device(s) not used for a long time`);
  }),
  // Before the next one: a complete upload is stored, not expired.
  job('unfinished-uploads', 'Complete uploads', 'Stores uploads that arrived in full but were never finished', finishStrandedUploads),
  job('uploads', 'Abandoned uploads', 'Removes uploads nobody continued for a day', expireUploads),
  job('storage', 'Storage clean-up', 'Removes files no longer needed by any item or version', cleanStorage),
  job('office', 'Office preview cache', 'Removes previews of documents that changed or went', pruneOfficeCache),
  job('thumbnails', 'Thumbnail cache', 'Removes thumbnails nobody looked at for 60 days', pruneThumbnails),
  job('password-resets', 'Password reset links', 'Removes reset links that expired', expirePasswordResets),
  job('invitations', 'Invitations', 'Removes invitations that expired', expireInvitations),
  job('trash', 'Deleted files', 'Deletes for good what was in Deleted files longer than the days set under Settings', async () => {
    const n = await expireTrash();
    if (n) console.log(`purged ${n} expired trash item(s)`);
  }),
  job('hashes', 'Content hashes', 'Forgets the hashes of files that are gone', gcHashes),
  job('media', 'Photo dates', 'Forgets the dates of photos that are gone', gcMedia),
  job('events', 'Security events', 'Removes security events older than 90 days', pruneEvents),
  job('update-check', 'Update check', 'Once a day, reads the newest version from GitHub (can be turned off under Updates)', checkForUpdate),
  // Last: once a day it reads the whole blob store.
  job('leftovers', 'Leftover files', 'Once a day, sets aside stored files the database does not know', sweepBlobsDaily),
];

let started = 0;
let hourlyRunning = false;
/** Jobs started with "Run now" that have not ended yet. */
const manual = new Set<Promise<JobRun>>();

async function runOne(j: Job): Promise<JobRun> {
  j.running = true;
  const t0 = Date.now();
  try {
    await j.run();
    j.last = { at: new Date(t0).toISOString(), ms: Date.now() - t0, ok: true };
  } catch (e: any) {
    console.error(`background job "${j.label}" failed`, e);
    j.last = j.lastFailure = { at: new Date(t0).toISOString(), ms: Date.now() - t0, ok: false, error: String(e?.message ?? e).slice(0, 500) };
  } finally {
    j.running = false;
  }
  return j.last;
}

/** Every hour: all jobs, one after the other. */
export async function runHourly(): Promise<void> {
  if (hourlyRunning) return;
  hourlyRunning = true; // from here on "Run now" is refused
  started = Date.now();
  try {
    // A job started by hand is waited for: the hourly run used to skip only that job and run the rest beside it,
    // although they depend on each other's order (one deletes files the next reads).
    await Promise.allSettled([...manual]);
    for (const j of JOBS) if (!j.running) await runOne(j);
  } finally {
    hourlyRunning = false;
  }
  backfillHashes(); // runs on in the background, one blob at a time
}

/** "Run now" in Administration → Jobs. */
export async function runJob(key: string): Promise<JobRun | null> {
  const j = JOBS.find((x) => x.key === key);
  if (!j) return null;
  // The hourly run takes the jobs one after the other (some delete files the next one reads): no second one beside it.
  if (j.running || hourlyRunning) throw Object.assign(new Error(hourlyRunning ? 'The hourly jobs are running' : 'This job is running'), { running: true });
  const run = runOne(j);
  manual.add(run);
  try {
    return await run;
  } finally {
    manual.delete(run);
  }
}

export function jobList() {
  const next = started ? new Date(started + HOUR).toISOString() : null;
  return JOBS.map((j) => ({
    key: j.key, label: j.label, what: j.what, running: j.running, last: j.last ?? null,
    lastFailure: j.lastFailure ?? null, next,
  }));
}

/** Jobs whose last run failed within the last 24 hours. */
export function failedJobs(): string[] {
  const since = Date.now() - 24 * HOUR;
  return JOBS.filter((j) => j.last && !j.last.ok && Date.parse(j.last.at) > since).map((j) => j.label);
}
