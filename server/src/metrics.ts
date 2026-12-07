// CPU and memory for Administration → Overview, sampled once a minute and kept for 24 hours (in memory).
// In the container these are the container's own numbers (cgroup v2: everything in it, database and previews too,
// against its own limits); elsewhere (a development machine) only Cloudy's own process. The host is never measured.
import { readFile } from 'node:fs/promises';
import os from 'node:os';

type Sample = [at: number, cpu: number, mem: number]; // cpu: 0–1 of what may be used; mem: bytes
const samples: Sample[] = [];
const KEEP = 24 * 60;
let scope: 'container' | 'process' = 'process';
let memLimit = os.totalmem();
let cpus = os.availableParallelism();
let prev: { at: number; usage: number } | null = null;

const read = (f: string) => readFile(`/sys/fs/cgroup/${f}`, 'utf8').then((s) => s.trim(), () => null);

async function containerUsage(): Promise<{ usage: number; mem: number } | null> {
  const [stat, mem, max, cpuMax] = await Promise.all([read('cpu.stat'), read('memory.current'), read('memory.max'), read('cpu.max')]);
  const usec = stat && /usage_usec (\d+)/.exec(stat);
  if (!usec || !mem) return null;
  scope = 'container';
  if (max && max !== 'max') memLimit = Number(max);
  const [quota, period] = (cpuMax ?? 'max').split(' ');
  if (quota !== 'max' && Number(period) > 0) cpus = Number(quota) / Number(period);
  return { usage: Number(usec[1]), mem: Number(mem) };
}

async function sample(): Promise<void> {
  const now = Date.now();
  const c = (await containerUsage()) ?? (() => {
    const u = process.cpuUsage();
    return { usage: u.user + u.system, mem: process.memoryUsage().rss };
  })();
  if (prev) {
    const cpu = Math.max(0, Math.min(1, (c.usage - prev.usage) / ((now - prev.at) * 1000 * cpus)));
    samples.push([now, cpu, c.mem]);
    if (samples.length > KEEP) samples.splice(0, samples.length - KEEP);
  }
  prev = { at: now, usage: c.usage };
}

export function startMetrics(): void {
  void sample();
  setTimeout(() => void sample(), 10_000).unref(); // a first point soon after the start
  setInterval(() => void sample(), 60_000).unref();
}

export function metrics() {
  return { scope, cpus: Math.round(cpus * 100) / 100, memLimit, samples };
}
