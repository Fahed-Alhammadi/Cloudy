// The web app's list dates agree with the headings above them ("Yesterday", "Earlier this week"). Run: npm test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'Europe/Berlin'; // has a day of 23 hours (29 March 2026) and one of 25
const ui = (await import(new URL('../public/js/i18n.js', import.meta.url).href)) as {
  formatDate(value: string | Date): string; daysAgo(value: string | Date): number;
};

function at(now: string, value: string): { text: string; days: number } {
  mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  try { return { text: ui.formatDate(new Date(value)), days: ui.daysAgo(new Date(value)) }; } finally { mock.timers.reset(); }
}

test('the day before yesterday is never called yesterday', () => {
  assert.deepEqual(at('2026-12-30T09:00:00', '2026-12-28T22:00:00'), { text: '2 days ago', days: 2 });
  assert.deepEqual(at('2026-12-30T22:00:00', '2026-12-29T08:00:00'), { text: 'yesterday', days: 1 });
});

test('days are counted right over a change of the clocks', () => {
  assert.deepEqual(at('2026-03-30T00:30:00', '2026-03-28T23:00:00'), { text: '2 days ago', days: 2 });
  assert.equal(at('2026-03-30T12:00:00', '2026-03-29T01:00:00').days, 1);
});

test('hours within a day, a date after a week', () => {
  assert.equal(at('2026-12-30T09:00:00', '2026-12-29T22:00:00').text, '11 hours ago');
  assert.match(at('2026-12-30T09:00:00', '2026-12-23T10:00:00').text, /2026/);
});
