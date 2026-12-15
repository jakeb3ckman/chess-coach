// The Today screen's fixed wording and small helpers (src/today.ts). Bare counts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blunderRefs, readMoments, dayLabel, defaultDayTc, localIso, momentTitle, patternName, patternWhy, rate, rateText, tagNames, tipWhy, workOn, type DayData, type DayTc } from '../src/today.ts';

const xn = (x: number, n: number) => ({ x, n });
const tc = (over: Partial<DayTc> = {}): DayTc => ({
  tc: 'bullet', games: 38, w: 25, l: 13, d: 0, prev_games: 239, ratings: [], vs_expected: xn(5.6, 38), prev_vs_expected: xn(-4.1, 239),
  rows: [{ id: 'blunders', day: xn(94, 497), prev: xn(582, 3166) }, { id: 'converted', day: xn(18, 25), prev: xn(79, 148) },
    { id: 'lost_on_time', day: xn(4, 25), prev: xn(35, 148) }],
  stages: [{ id: '1-10', day: xn(40, 314), prev: xn(236, 1968) }, { id: '11-20', day: xn(35, 119), prev: xn(239, 837) }],
  clock: [], types: [], sittings: [], after_loss: { w: 9, l: 2, d: 0 }, loss_run: 3, rush: xn(3, 41), deep_blunders: 134, moments: [], tips: [],
  ...over,
});
const rules = { danger: { min_moves: 30, ratio: 2 }, thrown: { min_lost_on_time: 2 }, rushing: { min_blunders: 3 }, tilt: { min_run: 3 } };

test('rates: x per 100 n, and a dash when there is nothing to divide by', () => {
  assert.equal(rate(xn(94, 497))!.toFixed(1), '18.9');
  assert.equal(rate(xn(0, 0)), null);
  assert.equal(rateText(xn(18, 25), 0, '%'), '72%');
  assert.equal(rateText(xn(0, 0)), '–');
});

test('day label and the device date do not depend on the time zone of the file', () => {
  assert.equal(dayLabel('2026-12-14'), 'Mon, Dec 14');
  assert.equal(dayLabel('2027-01-01'), 'Fri, Jan 1');
  assert.equal(localIso(new Date(2026, 11, 4, 23, 59)), '2026-12-04');
});

test('every tip carries the counts and the rule that made it appear', () => {
  const t = tc();
  assert.equal(tipWhy('danger', t, rules), 'Shown because your blunder rate in moves 11–20 (35 in 119 moves) was at least twice the rate in moves 1–10 (40 in 314).');
  assert.equal(tipWhy('thrown', t, rules), 'Shown because you lost 4 of 25 winning games on time (the rule: 2 or more).');
  assert.match(tipWhy('rushing', t, rules), /^Shown because 3 of your 41 moves in clearly winning positions with under 10% of the clock left were blunders/);
  assert.equal(tipWhy('tilt', t, rules), 'Shown because you lost 3 games in a row in one sitting (the rule: 3 or more).');
  assert.equal(tipWhy('something-newer', t, rules), '');
});

test('moment wording and tag names are fixed text', () => {
  assert.equal(momentTitle({ move: 28, color: 'white', played_san: 'Qd3' } as never), 'Move 28 as White: you played Qd3');
  assert.equal(tagNames(['thrown win', 'hung piece', 'unknown']), 'Thrown win · Hung piece · unknown');
});

test('opens on the time control with the most games that day', () => {
  const d = { tcs: [tc({ tc: 'blitz', games: 3 }), tc({ tc: 'bullet', games: 38 })] } as DayData;
  assert.equal(defaultDayTc(d), 'bullet');
  assert.equal(defaultDayTc({ tcs: [] } as unknown as DayData), null);
});

test('pattern rows and their tips name the count behind them', () => {
  const t = tc({ patterns: [{ id: 'into_capture', x: 24, queen: 9 }, { id: 'free_piece', x: 39 }] });
  const r = { ...rules, pattern_min: 3 };
  assert.equal(patternName(t.patterns![0]), 'You moved a piece to a square where it was taken (9 of them your queen)');
  assert.equal(patternName({ id: 'free_piece', x: 39 }), 'Stockfish’s move was a capture of something nothing defended');
  assert.equal(patternWhy({ id: 'into_capture_queen', pattern: 'into_capture', text: '' }, t, r),
    'Shown because this fits 9 of the day’s 134 deep-checked blunders: “You moved your queen to a square where it was taken” (the rule: 3 or more).');
  assert.match(patternWhy({ id: 'free_piece', pattern: 'free_piece', text: '' }, t, r), /fits 39 of the day’s 134/);
  assert.equal(patternWhy({ id: 'fork', pattern: 'fork', text: '' }, t, r), '');
});

test('what to work on: at most three, pattern tips first, each with its reason', () => {
  const t = tc({ patterns: [{ id: 'free_piece', x: 39 }], pattern_tips: [{ id: 'free_piece', pattern: 'free_piece', text: 'P' }],
    tips: [{ id: 'danger', text: 'A' }, { id: 'thrown', text: 'B' }, { id: 'tilt', text: 'C' }] });
  const w = workOn(t, { ...rules, pattern_min: 3 });
  assert.deepEqual(w.map((x) => x.text), ['P', 'A', 'B']);
  assert.ok(w.every((x) => x.why.startsWith('Shown because')));
  assert.deepEqual(workOn(tc(), rules), []);
});

test('the read\'s blunder numbers are found, and paired only when one time control has boards', () => {
  assert.deepEqual(blunderRefs('In blunders 1, 2 and 4 you were short of time.'), [1, 2, 4]);
  assert.deepEqual(blunderRefs('in blunder 3 and blunder 6 (game 1) your queen; blunders 5 and 7 too, like blunder 3'), [3, 6, 5, 7]);
  assert.deepEqual(blunderRefs('You won 25 of 38 games. Blunders rose as the clock ran down: 15.5 per 100 moves.'), []);
  const m = { move: 1 } as DayTc['moments'][number];
  const tc = (moments: DayTc['moments']) => ({ moments }) as DayTc;
  assert.equal(readMoments({ tcs: [tc([m, m]), tc([])] } as DayData).length, 2);
  assert.equal(readMoments({ tcs: [tc([m]), tc([m])] } as DayData).length, 0);
});
