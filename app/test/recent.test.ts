// Recent-games sets (src/session.ts) and "check for new games" (src/gamecheck.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseDrillCards, chooseEndgameCards, chooseRecentCards, drillRank, occTime, recentCards } from '../src/session.ts';
import { codeRepo, mayAutoCheck, MIN_GAP_MS, requestCheck, whenText } from '../src/gamecheck.ts';
import { applyEvent, getScheduler, Rating, type CardState } from '../src/scheduler.ts';
import type { AppCard, CardsFile } from '../src/types.ts';

const sample = JSON.parse(readFileSync(new URL('./fixtures/cards-sample.json', import.meta.url), 'utf8')) as CardsFile;
// Synthetic cards: this choice only looks at ids, decks and game end times, never at positions.
const T = (d: number, h = 12) => Date.UTC(2026, 11, d, h) / 1000; // December 2026
const mk = (id: string, times: number[], deck: 'tactics' | 'opening' = 'tactics'): AppCard =>
  ({ ...sample.cards[0], id, deck, occ: times.map((t) => ({ ...sample.cards[0].occ[0], t, at: new Date(t * 1000).toISOString().slice(0, 10) })) });
const now = new Date(2026, 11, 12, 15, 0);

async function trained(id: string, when: Date, rating: number): Promise<CardState> {
  const f = await getScheduler();
  return applyEvent(f, undefined, {
    id: `e-${id}`, v: 2, card_id: id, ts: when.toISOString(), day: when.toISOString().slice(0, 10), device: 'iphone',
    kind: 'grade', showing: 1, sched: true, rating,
  }, rating);
}

test('recent cards: untrained, due, or wrong again in a game since the last training; newest game first', async () => {
  const cards = [
    mk('old', [T(1)]), // before the window
    mk('new1', [T(10)]), mk('new2', [T(12, 14)]),
    mk('due', [T(9)]), // trained on the 9th and missed: due again
    mk('learned', [T(8)]), // trained after its game, not due: left alone
    mk('again', [T(5), T(11)]), // trained on the 6th, then the same mistake in a game on the 11th
    mk('today', [T(12, 13)]), // already answered today
  ];
  const states = new Map<string, CardState>([
    ['due', await trained('due', new Date(2026, 11, 9, 20), Rating.Again)],
    ['learned', await trained('learned', new Date(2026, 11, 11, 20), Rating.Easy)],
    ['again', await trained('again', new Date(2026, 11, 6, 20), Rating.Easy)],
    ['today', { ...(await trained('today', new Date(2026, 11, 12, 14, 30), Rating.Again)), last_sched_day: '2026-12-12' }],
  ]);
  assert.ok(states.get('learned')!.fsrs.dueAt > new Date(2026, 11, 20)); // the real scheduler put it weeks out
  const got = recentCards(cards, states, now, T(5, 15));
  assert.deepEqual(got.map((c) => [c.id, c.kind]), [['new2', 'fresh'], ['again', 'again'], ['new1', 'fresh'], ['due', 'due']]);
  // A narrower window (the latest session) and cards already shown today.
  assert.deepEqual(recentCards(cards, states, now, T(12, 13)).map((c) => c.id), ['new2']);
  assert.deepEqual(recentCards(cards, states, now, T(5, 15), new Set(['new2'])).map((c) => c.id), ['again', 'new1', 'due']);
});

test('a recent set is at most 10 cards, and new leak cards still count against the day’s cap', () => {
  const cards = [
    ...Array.from({ length: 14 }, (_, i) => mk(`t${i}`, [T(11, i)])),
    ...Array.from({ length: 5 }, (_, i) => mk(`L${i}`, [T(12, i)], 'opening')),
  ];
  const pick = chooseRecentCards(cards, new Map(), now, 10, T(10), new Set(), 2);
  assert.deepEqual(pick.ids, ['L4', 'L3', 't13', 't12', 't11', 't10', 't9', 't8', 't7', 't6']); // 2 leak cards, newest first
  assert.deepEqual([pick.fresh, pick.reviews, pick.waiting], [10, 0, 6]); // 16 usable (14 + 2 leak), 6 wait
  assert.equal(chooseRecentCards(cards, new Map(), now, Infinity, T(10), new Set(), 2).ids.length, 16);
  assert.deepEqual(chooseRecentCards(cards, new Map(), now, 10, T(13)).ids, []);
});

test('game time: the stored end time, or noon of the date for card files from before 2.7.0', () => {
  assert.equal(occTime({ t: 1797000000, at: '2026-12-11' }), 1797000000);
  assert.equal(occTime({ at: '2026-12-11' }), Date.UTC(2026, 11, 11, 12) / 1000);
});

test('check for new games: one request to the code repository, the token only in the header', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (status: number) => (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    return new Response(null, { status });
  }) as typeof fetch;
  const cfg = { repo: 'jakeb3ckman/chess-coach', token: 'test-abc' };
  assert.deepEqual(await requestCheck(cfg, fake(204)), { ok: true });
  assert.equal(calls[0].url, 'https://api.github.com/repos/jakeb3ckman/chess-coach/actions/workflows/pipeline.yml/dispatches');
  assert.ok(!calls[0].url.includes('test-abc'));
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer test-abc');
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { ref: 'main', inputs: { quick: 'true' } });
  assert.equal(calls[0].init.method, 'POST');
  const kinds = [];
  for (const st of [401, 403, 404, 500]) { const r = await requestCheck(cfg, fake(st)); kinds.push(r.ok ? 'ok' : r.kind); }
  assert.deepEqual(kinds, ['auth', 'access', 'access', 'error']);
  const off = await requestCheck(cfg, (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch);
  assert.equal(off.ok ? '' : off.kind, 'offline');
});

test('automatic checks are at most 10 minutes apart; the code repository comes from the page address', () => {
  assert.equal(mayAutoCheck(undefined, 1_000_000), true);
  assert.equal(mayAutoCheck(1_000_000, 1_000_000 + MIN_GAP_MS - 1), false);
  assert.equal(mayAutoCheck(1_000_000, 1_000_000 + MIN_GAP_MS), true);
  assert.equal(codeRepo({ hostname: 'jakeb3ckman.github.io', pathname: '/chess-coach/' }), 'jakeb3ckman/chess-coach');
  assert.equal(codeRepo({ hostname: 'localhost', pathname: '/' }), 'jakeb3ckman/chess-coach');
});

test('game times are worded from the device’s clock', () => {
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime() / 1000;
  assert.equal(whenText(at(12, 11, 59), now), 'today 11:59 am');
  assert.equal(whenText(at(11, 21, 5), now), 'yesterday 9:05 pm');
  assert.equal(whenText(at(3, 16, 5), now), 'Dec 3, 4:05 pm');
});

test('endgame drill: types in the order given, reviews before new cards, then newest; only endgame cards', async () => {
  const end = (c: AppCard, t: string): AppCard => ({ ...c, end: t });
  const cards = [
    end(mk('rookNew', [T(12)]), 'rook'), mk('middlegame', [T(12)]), end(mk('minorOld', [T(2)]), 'minor'), end(mk('minorNew', [T(8)]), 'minor'),
    end(mk('minorDue', [T(1)]), 'minor'), end(mk('minorLearned', [T(3)]), 'minor'), end(mk('queen', [T(12)]), 'queen'),
  ];
  const states = new Map<string, CardState>([
    ['minorDue', await trained('minorDue', new Date(2026, 11, 9, 20), Rating.Again)],
    ['minorLearned', await trained('minorLearned', new Date(2026, 11, 11, 20), Rating.Easy)],
  ]);
  assert.deepEqual(chooseEndgameCards(cards, states, now, 10, ['minor', 'rook']), ['minorDue', 'minorNew', 'minorOld', 'rookNew']);
  assert.deepEqual(chooseEndgameCards(cards, states, now, 2, ['rook', 'minor']), ['rookNew', 'minorDue']);
  assert.deepEqual(chooseEndgameCards(cards, states, now, 10, ['minor'], new Set(['minorDue'])), ['minorNew', 'minorOld']);
});

test('most recent games: goes back as far as needed to fill the set', () => {
  const cards = Array.from({ length: 14 }, (_, i) => mk(`g${i}`, [T(1) - i * 30 * 86_400])); // one card a month, newest first
  const r = chooseRecentCards([...cards].reverse(), new Map(), now, 10, -Infinity);
  assert.deepEqual(r.ids, cards.slice(0, 10).map((c) => c.id));
});

test('pattern and opening drills: which cards belong, and in what order', () => {
  const base = mk('x', [T(10)]);
  const cards: AppCard[] = [
    ...[mk('fork', [T(10)]), mk('both', [T(9)]), mk('free', [T(11)])].map((c, i) => // middlegame mistakes: in no opening drill
      ({ ...c, pat: [['fork'], ['fork', 'free_piece'], ['free_piece']][i], game: { ...c.game, move_number: 30 } })),
    { ...mk('leak', [T(1)], 'opening'), color: 'white', opening: 'Italian Game' },
    { ...mk('early', [T(12)]), color: 'white', opening: 'Italian Game', game: { ...base.game, move_number: 15 } },
    { ...mk('late', [T(12)]), color: 'white', opening: 'Italian Game', game: { ...base.game, move_number: 16 } },
    { ...mk('black', [T(12)]), color: 'black', opening: 'Italian Game', game: { ...base.game, move_number: 5 } },
    { ...mk('other', [T(12)]), color: 'white', opening: 'London System', game: { ...base.game, move_number: 5 } },
  ];
  const none = new Map<string, CardState>();
  // A card with two patterns takes the place of its most frequent one.
  assert.deepEqual(chooseDrillCards(cards, none, now, 10, { kind: 'pattern', ids: ['free_piece', 'fork'] }), ['free', 'both', 'fork']);
  assert.deepEqual(chooseDrillCards(cards, none, now, 10, { kind: 'pattern', ids: ['fork'] }), ['fork', 'both']);
  // One opening: its leak cards first, then mistakes in the first 15 moves; never the other colour.
  assert.deepEqual(chooseDrillCards(cards, none, now, 10, { kind: 'opening', color: 'white', name: 'Italian Game' }), ['leak', 'early']);
  assert.deepEqual(chooseDrillCards(cards, none, now, 10, { kind: 'opening', color: 'white', name: null }), ['leak', 'early', 'other']);
  // New leak cards keep the day's cap.
  assert.deepEqual(chooseDrillCards(cards, none, now, 10, { kind: 'opening', color: 'white', name: 'Italian Game' }, new Set(), 0), ['early']);
  assert.equal(drillRank(cards[5], { kind: 'opening', color: 'white', name: 'Italian Game' }), null);
});
