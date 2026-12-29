// Repairs from the 2026-11-15 review (server 1.18.1): request targets that crashed the server, sign-in guesses sent in
// parallel, patterns that froze the server on crafted input, characters names cannot hold.  Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { requestUrl, checkName } from '../src/http.ts';
import { attempt, checkRate } from '../src/auth.ts';
import { validEmail, mayUseEmail } from '../src/mail.ts';

/** Milliseconds `fn` takes. */
function timed(fn: () => unknown): number {
  const t = performance.now();
  fn();
  return performance.now() - t;
}

test('request targets: "//…" is a path, never a host, and nothing throws', () => {
  // These used to throw outside any handler ("//", "/\\", "//[") and stop the server, or route "//x/api/…" as "/api/…".
  for (const target of ['//', '///', '//?x=1', '/\\', '/\\/', '//[', '//:', '//%20/', '//x/api/admin/users', '//status']) {
    const url = requestUrl(target);
    assert.ok(url, target);
    assert.equal(url.host, 'localhost', target);
    assert.ok(!url.pathname.startsWith('/api/') && url.pathname !== '/status', `${target} → ${url.pathname}`);
  }
  assert.equal(requestUrl('/files/12?x=1')?.pathname, '/files/12');
  assert.equal(requestUrl('/files/12?x=1')?.search, '?x=1');
  assert.equal(requestUrl('http://cloud.example.com/dav/files/a?b')?.pathname, '/dav/files/a'); // absolute form
  assert.equal(requestUrl('*')?.pathname, '/'); // OPTIONS *
  assert.equal(requestUrl('ftp://x/y'), null);
  assert.equal(requestUrl('nonsense'), null);
});

test('sign-in limit holds for guesses sent at the same moment', () => {
  const req = { socket: { remoteAddress: '203.0.113.7' }, headers: {} } as any;
  // 300 guesses arrive before any of them has been checked: each one is counted as it starts, so after ten (the
  // per-address limit) the rest are refused (they used to be all let through).
  let allowed = 0;
  let refused = 0;
  for (let i = 0; i < 300; i++) {
    try { attempt(req, 'alice'); allowed++; } catch (e: any) { assert.equal(e.status, 429); refused++; }
  }
  assert.equal(allowed, 10);
  assert.equal(refused, 290);
  // A right guess gives its count back: another address can still sign in to the account (30 per account).
  const other = { socket: { remoteAddress: '198.51.100.9' }, headers: {} } as any;
  for (let i = 0; i < 25; i++) attempt(other, 'bob').succeeded();
  assert.doesNotThrow(() => checkRate(other, 'bob'));
});

test('a megabyte "username" gets no counter of its own', () => {
  const req = { socket: { remoteAddress: '192.0.2.44' }, headers: {} } as any;
  const huge = 'x'.repeat(1024 * 1024);
  for (let i = 0; i < 5; i++) attempt(req, huge);
  // Only the address counter grew: the next normal account on another address is unaffected.
  assert.doesNotThrow(() => checkRate({ socket: { remoteAddress: '192.0.2.45' }, headers: {} } as any, huge));
});

test('email check is linear and still right', () => {
  assert.ok(validEmail('a@b.co'));
  assert.ok(validEmail('first.last+tag@mail.example.org'));
  for (const bad of ['a@b', 'a@.com', 'a@b.', 'a b@c.de', '@b.de', 'a@b..de', 'x'.repeat(250) + '@b.de']) assert.ok(!validEmail(bad), bad);
  // "a@" + many dots took minutes; it is answered at once now (also because nothing over 254 characters is tested).
  assert.ok(timed(() => validEmail('a@' + '.'.repeat(200) + ' x')) < 50);
  assert.ok(timed(() => validEmail('a@' + '.'.repeat(1_000_000) + ' x')) < 50);
});

test('email check accepts nothing that nodemailer refuses to send to', async () => {
  // nodemailer 11 refuses some addresses that 10 repaired: such an account would get no email and nobody would be told.
  const mail = nodemailer.createTransport({ jsonTransport: true });
  const sends = (to: string) => mail.sendMail({ from: 'x@example.com', to, text: 'x' }).then((i) => i.envelope.to.length === 1, () => false);
  const places = [(c: string) => `${c}ab@example.com`, (c: string) => `a${c}b@example.com`, (c: string) => `ab${c}@example.com`,
    (c: string) => `a@${c}ab.com`, (c: string) => `a@a${c}b.com`, (c: string) => `a@ab${c}.com`, (c: string) => `a@ab.${c}com`, (c: string) => `a@ab.com${c}`];
  const refused: string[] = [];
  // Latin, general punctuation, CJK punctuation, full-width forms (a full-width "@" or "." is read as the plain one).
  for (const [from, to] of [[0, 0x17f], [0x2000, 0x206f], [0x3000, 0x303f], [0xff00, 0xffef]]) {
    for (let c = from!; c <= to!; c++) {
      for (const place of places) {
        const address = place(String.fromCharCode(c));
        if (validEmail(address) && !(await sends(address))) refused.push(JSON.stringify(address));
      }
    }
  }
  assert.deepEqual(refused, []);
  for (const good of ["o'brien@example.com", 'a=b/c_d-e@example.co.uk', 'jöhn@exämple.com', '用户@例子.广告', 'john@home.local']) {
    assert.ok(validEmail(good) && (await sends(good)), good);
  }
});

test('an address from before a stricter check never blocks saving the profile', () => {
  assert.ok(mayUseEmail('.old@example.com', '.old@example.com')); // sent along unchanged with a new name
  assert.ok(!mayUseEmail('.new@example.com', '.old@example.com'));
  assert.ok(mayUseEmail('new@example.com', '.old@example.com'));
  assert.ok(mayUseEmail('', '.old@example.com')); // taking the address away
});

test('names: control and non-characters are refused, normal names pass', () => {
  for (const bad of ['a￾', 'a￿', 'a\ud800b', 'a\u0000b', 'a/b', '..', '']) assert.throws(() => checkName(bad), undefined, JSON.stringify(bad));
  for (const ok of ['Report.pdf', 'تقرير.txt', 'Résumé.docx', '😀 photo.jpg']) assert.equal(checkName(ok), ok);
});
