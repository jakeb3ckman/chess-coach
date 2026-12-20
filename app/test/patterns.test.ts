// 2.15.0: the Patterns screen's fixed wording (src/patterns.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frequent, lately, patternLabel, type PatternRow, type PatternTc } from '../src/patterns.ts';

const row = (id: string, x: number, recent = { x: 0, n: 0 }, before = { x, n: 100 }): PatternRow => ({ id, x, tip: 't', recent, before, moments: [] });

test('patterns: most frequent first, empty ones left out, fixed names', () => {
  const t: PatternTc = { tc: 'all', games: 100, recent_games: 0, blunders: 50, none: 20, rows: [row('fork', 3), row('missed_mate', 0), row('free_piece', 9)] };
  assert.deepEqual(frequent(t).map((r) => r.id), ['free_piece', 'fork']);
  assert.equal(patternLabel('free_piece'), 'Missed a free piece');
  assert.equal(patternLabel('new_one'), 'new_one');
});

test('patterns: lately is the two rates side by side, per 100 games', () => {
  assert.equal(lately(row('fork', 30, { x: 6, n: 40 }, { x: 24, n: 300 }), 28), '15.0 per 100 games in the last 28 days, 8.0 before.');
  assert.equal(lately(row('fork', 30), 28), 'No games in the last 28 days.');
  assert.equal(lately(row('fork', 6, { x: 6, n: 40 }, { x: 0, n: 0 }), 28), '15.0 per 100 games in the last 28 days.');
});

test('days set aside: one plain sentence, nothing when there are none', async () => {
  const { asideText } = await import('../src/today.ts');
  assert.equal(asideText({ days: ['2026-12-19'], games: 70 }), 'Left out: 70 games from Sat, Dec 19, set aside as not a normal day.');
  assert.equal(asideText(null), '');
  assert.equal(asideText({ days: [], games: 0 }), '');
});
