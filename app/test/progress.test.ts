// The Progress screen's device-side counting and wording (src/progress.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { arrow, changeText, defaultTc, firstTrained, trainedInGames, weekLabel, type Cmp, type ProgressData } from '../src/progress.ts';
import type { AppCard, CardsFile, ReviewEventV1, ReviewEventV2 } from '../src/types.ts';

const sample = JSON.parse(readFileSync(new URL('./fixtures/cards-sample.json', import.meta.url), 'utf8')) as CardsFile;
// Synthetic cards: this counting only looks at ids and the seen list, never at positions.
const mk = (id: string, seen?: AppCard['seen']): AppCard => ({ ...sample.cards[0], id, seen });
const ev = (card: string, day: string, extra: Partial<ReviewEventV2> = {}): ReviewEventV2 => ({
  id: `${card}-${day}-${Math.random()}`, v: 2, card_id: card, ts: `${day}T15:00:00.000Z`, day, device: 'iphone',
  kind: 'move', showing: 1, sched: false, correct: true, ...extra,
});

test('first trained day: the earliest event of each card, on any device; set events are skipped', () => {
  const v1: ReviewEventV1 = { id: 'old', v: 1, card_id: 'b', ts: '2026-11-13T15:00:00.000Z', correct: true, rating: 3, ms_to_answer: 1000 } as ReviewEventV1;
  const first = firstTrained([
    ev('a', '2026-11-20'), ev('a', '2026-11-16', { device: 'mac' }), ev('a', '2026-12-01'),
    ev('', '2026-11-10', { kind: 'set', cards: ['a', 'b'] }), v1, ev('b', '2026-11-18'),
  ]);
  assert.deepEqual([...first].sort(), [['a', '2026-11-16'], ['b', '2026-11-13']]);
});

test('trained positions in games: before against after the first training day; that day itself is left out', () => {
  const cards = [
    mk('a', [['2026-10-01', 'o'], ['2026-10-09', 'o'], ['2026-11-16', 'o'], ['2026-11-20', 'r'], ['2026-12-02', 'x'], ['2026-12-05', 'r']]),
    mk('b', [['2026-09-01', 'o'], ['2026-09-02', 'r']]), // trained, never reached afterwards
    mk('c', [['2026-12-01', 'r'], ['2026-12-03', 'r']]), // never trained: not counted
    mk('d'), // trained, position never came up twice
  ];
  const first = new Map([['a', '2026-11-16'], ['b', '2026-11-18'], ['d', '2026-11-18']]);
  const t = trainedInGames(cards, first);
  assert.equal(t.cards, 2);
  assert.deepEqual(t.before, { n: 4, right: 1, old: 3, other: 0 });
  assert.deepEqual(t.after, { n: 3, right: 2, old: 0, other: 1 });
  assert.deepEqual(t.rows.map((r) => [r.card.id, r.after.n, r.after.right]), [['a', 3, 2]]);
});

test('wording: a change is printed only when a comparison was made', () => {
  const side = { v: 1, x: 1, n: 1, games: 1 };
  const few: Cmp = { id: 'blunders', before: side, since: side, verdict: 'few' };
  assert.equal(changeText(few), '');
  assert.equal(changeText({ ...few, verdict: 'unclear', diff: 0.4, lo: -2.1, hi: 2.9 }), '+0.4 (95% interval −2.1 to +2.9)');
  assert.equal(changeText({ ...few, verdict: 'better', diff: -0.04, lo: -1.01, hi: -0.02 }, 2), '−0.04 (95% interval −1.01 to −0.02)');
});

test('the screen opens on the time control with the most games since the start', () => {
  const tc = (name: 'bullet' | 'blitz' | 'rapid', since: number, before: number) =>
    ({ tc: name, since_games: since, before_games: before, enough: false, measures: [], stages: [], types: [], months: [] });
  const p = { tcs: [tc('bullet', 3, 900), tc('blitz', 11, 100), tc('rapid', 0, 2000)] } as unknown as ProgressData;
  assert.equal(defaultTc(p), 'blitz');
  assert.equal(defaultTc({ tcs: [] } as unknown as ProgressData), null);
});

test('week labels: Monday to Sunday, across a month or year end', () => {
  assert.equal(weekLabel('2026-12-07'), 'Dec 7–13');
  assert.equal(weekLabel('2026-11-30'), 'Nov 30–Dec 6');
  assert.equal(weekLabel('2026-12-28'), 'Dec 28–Jan 3');
});

test('arrows: up or down only for a clear change; sideways for no clear change; a dash for too few games', () => {
  const side = { v: 1, x: 1, n: 1, games: 1 };
  const c = (verdict: Cmp['verdict'], diff?: number): Cmp => ({ id: 'blunders', before: side, since: side, verdict, diff, lo: 0, hi: 0 });
  assert.equal(arrow(c('better', -2.1)).glyph, '↓'); // fewer blunders
  assert.equal(arrow(c('better', 4.0)).glyph, '↑'); // more winning games won
  assert.equal(arrow(c('worse', 9.0)).glyph, '↑');
  assert.equal(arrow(c('worse', -8.0)).glyph, '↓');
  assert.equal(arrow(c('unclear', 0.4)).glyph, '→'); // the number moved, but not clearly
  assert.equal(arrow(c('few')).glyph, '–');
  assert.equal(arrow(c('worse', 9.0)).label, 'Worse: up');
});
