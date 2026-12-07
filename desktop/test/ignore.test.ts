// Ignore rules (Settings → Sync) and the shared speed limiter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanRule, compileRules } from '../src/main/ignore.ts';
import { Limiter } from '../src/main/throttle.ts';

test('a rule is a name or a pattern, never a path or one that leaves out everything', () => {
  assert.equal(cleanRule(' *.log '), '*.log');
  assert.equal(cleanRule('node_modules/'), 'node_modules/');
  for (const bad of ['', '/', 'a/b', 'a\\b', '..', '.', '*', '**', '*?', '*/', 42, null]) assert.equal(cleanRule(bad), null, String(bad));
  assert.equal(cleanRule('x'.repeat(201)), null);
});

test('rules match names (any case, any Unicode form); a trailing / only matches folders', () => {
  const r = compileRules(['*.tmp', 'node_modules/', 'build-?', 'Café.txt', 'a+b(1).txt']);
  assert.equal(r.match('report.TMP', false), '*.tmp');
  assert.equal(r.match('report.tmp.txt', false), null);
  assert.equal(r.match('node_modules', true), 'node_modules/');
  assert.equal(r.match('node_modules', false), null, 'a file of that name is synced');
  assert.equal(r.match('build-1', true), 'build-?');
  assert.equal(r.match('build-12', true), null);
  assert.equal(r.match('café.txt', false), 'Café.txt');
  assert.equal(r.match('a+b(1).txt', false), 'a+b(1).txt', 'regex characters are plain text');
  assert.equal(r.match('aab(1).txt', false), null);
  // watcher paths: inside an ignored folder, or a file the rules leave out
  assert.equal(r.covers('web/node_modules/react/index.js'), true);
  assert.equal(r.covers('web/notes.tmp'), true);
  assert.equal(r.covers('web/src/index.js'), false);
  assert.equal(compileRules([]).covers('anything'), false);
});

test('the limiter spreads bytes over time, shares one line, and lets go at once when the limit is lifted', async () => {
  const l = new Limiter();
  let t0 = Date.now();
  await Promise.all([l.take(1 << 20), l.take(1 << 20)]); // no limit
  assert.ok(Date.now() - t0 < 50);
  l.set(4 << 20); // 4 MiB/s
  t0 = Date.now();
  await Promise.all([1, 2, 3, 4].map(() => l.take(1 << 20))); // 4 MiB: the last turn starts after ~0.75 s
  const took = Date.now() - t0;
  assert.ok(took >= 650 && took < 1200, `took ${took} ms`);
  assert.equal(l.piece(8 << 20), 4 << 20, 'pieces of about a second');
  l.set(1024); // 1 KiB/s: a 1 MiB turn would take 17 minutes…
  void l.take(1 << 20);
  const waiting = l.take(1 << 20);
  t0 = Date.now();
  l.set(0); // …but the limit is lifted
  await waiting;
  assert.ok(Date.now() - t0 < 400);
  const ac = new AbortController();
  l.set(1024);
  void l.take(1 << 20);
  const aborted = l.take(1 << 20, ac.signal);
  ac.abort();
  await assert.rejects(aborted);
});
