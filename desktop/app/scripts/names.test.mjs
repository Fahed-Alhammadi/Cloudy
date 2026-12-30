// Names in the window and the tray panel (ui/ui.js): node --test app/scripts/names.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Just enough of a page for h().
globalThis.Node = class {};
globalThis.document = {
  createElement: () => Object.assign(new Node(), { kids: [], attrs: {}, append(k) { this.kids.push(k); }, setAttribute(k, v) { this.attrs[k] = v; } }),
};
const { h, shownName } = await import('../ui/ui.js');

test('a name cannot disguise itself where it is shown', () => {
  assert.equal(shownName('photo\u202Egpj.exe'), 'photo\uFFFDgpj.exe');
  for (const c of '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069') assert.equal(shownName(`a${c}b`), 'a\uFFFDb');
  // Everything else stays as it is: Arabic, emoji (with their joiners) and accents.
  for (const name of ['صورة.jpg', '👩\u200D👧.png', 'L\'été.txt', '']) assert.equal(shownName(name), name);
});

test('h() shows every name that way and keeps the real one in what is not shown', () => {
  const name = 'a\u202Eb';
  const el = h('b', { title: name, 'aria-label': name, 'data-key': name, value: name }, name, h('i', {}, 1));
  assert.deepEqual(el.attrs, { title: 'a\uFFFDb', 'aria-label': 'a\uFFFDb', 'data-key': name });
  assert.equal(el.value, name);
  assert.equal(el.kids[0], 'a\uFFFDb');
  assert.deepEqual(el.kids[1].kids, ['1']);
});
