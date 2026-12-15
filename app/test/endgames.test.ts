// The Endgames screen's fixed wording (src/endgames.ts) and the arrow shapes (src/arrows.ts). Bare counts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opponentsWhenBetter, ranked, shortAnswer, type Band, type ClockGroup, type EndTc, type EndType, type Verdict } from '../src/endgames.ts';
import { blunderArrows, BRUSHES } from '../src/arrows.ts';

const bands = (win: number, lose: number, n = 100): Band[] => [
  { id: 'winning', n, w: 0, d: 0, l: 0, score: win }, { id: 'level', n: 0, w: 0, d: 0, l: 0 }, { id: 'losing', n, w: 0, d: 0, l: 0, score: lose }];
const moves = { mine: { x: 1, n: 10 }, theirs: { x: 1, n: 10 }, verdict: 'few' as Verdict };
const type = (id: string, n: number, diff: number, verdict: Verdict): EndType =>
  ({ id, n, w: 0, d: 0, l: 0, score: 40, worth: 40 - diff, diff, verdict, lot: 0, moves, bands: [], moments: [] });
const clock = (id: ClockGroup['id'], n: number, diff: number, verdict: Verdict): ClockGroup => ({ id, n, w: 0, d: 0, l: 0, lot: 0, diff, verdict });
const tc = (over: Partial<EndTc> = {}): EndTc => ({ ...type('x', 200, -8, 'worse'), tc: 'all', played: 500, bands: bands(59.3, 22.9),
  clock: [clock('less', 120, -23.5, 'worse'), clock('same', 60, 5.9, 'unclear'), clock('more', 20, 24.9, 'few')], types: [], ...over });

test('types: worst first, and types with too few games always last', () => {
  const xs = [type('queen', 30, -40, 'few'), type('rook', 160, -6.8, 'unclear'), type('pawn', 40, 3, 'few'), type('minor', 100, -16.3, 'worse')];
  assert.deepEqual(ranked(xs).map((x) => x.id), ['minor', 'rook', 'pawn', 'queen']);
});

test('the short answer says only what the verdicts and counts allow', () => {
  const s = shortAnswer(tc({ types: [type('rook', 160, -6.8, 'unclear'), type('minor', 100, -16.3, 'worse'), type('pawn', 32, -50, 'few')] }), 50);
  assert.equal(s[0], 'Going poorly, worst first: Bishops and knights (−16.3).');
  assert.equal(s[1], 'No type is clearly going well yet.');
  assert.equal(s[2], 'No clear difference: Rooks (−6.8).');
  assert.equal(s[3], 'When you start the endgame clearly better you score 59%. When your opponents do, they score 77%.');
  assert.equal(s[4], 'Your clock: you had clearly less time than your opponent in 120 of 200 endgames. Your result was −23.5 in those, +5.9 with about the same time.');
  assert.ok(!s.join(' ').includes('King and pawns'));
  assert.deepEqual(shortAnswer(tc({ bands: bands(59, 23, 49), clock: [clock('less', 49, -30, 'few')] }), 50), ['No type is clearly going well yet.']);
});

test('opponents’ score when they stood better is my score turned round', () => {
  assert.deepEqual(opponentsWhenBetter(bands(60, 25)), { n: 100, score: 75 });
  assert.equal(opponentsWhenBetter([]), null);
});

test('blunder arrows: each colour sits on its own dark edge, and the reply is left out when there is none', () => {
  const brushes = (m: Parameters<typeof blunderArrows>[0]) => blunderArrows(m).map((s) => s.brush);
  assert.deepEqual(brushes({ played: 'e5f7', best: 'c4f7', reply_uci: 'd8d1' }), ['edge', 'reply', 'edge', 'best', 'edge', 'mine']);
  assert.deepEqual(brushes({ played: 'e5f7', best: 'c4f7' }), ['edge', 'best', 'edge', 'mine']);
  // Rc8 and Rc7 from c1: the shorter one is drawn last, on top.
  assert.deepEqual(brushes({ played: 'c1c8', best: 'c1c7' }), ['edge', 'mine', 'edge', 'best']);
  for (const k of ['edge', 'best', 'mine', 'reply', 'tried']) assert.equal(BRUSHES[k].key, k);
});
