// The day's sets (spec section 6.1), in the style of Lotus Chess. Pure functions:
// no storage, no DOM, so they are tested directly.
//
//   Remaining --right first time--> Known
//   any       --wrong / hint / solution--> Missed   (comes back MISSED_GAP cards later)
//   Missed    --right--> Unsure                     (comes back UNSURE_GAP cards later)
//   Unsure    --right--> Known
//
// A set is complete when every card in it is Known. Then another set can be started.
//
// Sets are not stored as mutable records: they are DERIVED from the day's events.
// Starting a set logs a 'set' event (round, cards); every showing logs its events.
// Replaying those in time order rebuilds the same set, statuses and queue order on
// any device, which is what lets sync share set progress.
import { dayEnd, dayKey } from './day.ts';
import { eventDay, type CardState } from './scheduler.ts';
import type { AppCard, ReviewEvent, ReviewEventV2, Status } from './types.ts';

export const SET_SIZE = 10; // every set: at most this many cards (reviews first, then new cards)
export const MISSED_GAP = 3;
export const UNSURE_GAP = 5;

export interface DaySet {
  day: string;
  round: number; // 1 = the day's first set, 2+ = "Start another set"; 0 = none yet
  cards: string[]; // every card in the current set
  order: string[]; // cards not yet Known, in the order they will be shown; order[0] is next
  status: Record<string, Status>;
  showings: Record<string, number>; // how many times each card has been shown today
}

export function nextStatus(s: Status, correct: boolean): Status {
  if (!correct) return 'missed';
  if (s === 'remaining' || s === 'unsure') return 'known';
  if (s === 'missed') return 'unsure';
  return 'known';
}

/** Record the outcome of one showing of `id` and move it in the queue. */
export function applyOutcome(set: DaySet, id: string, correct: boolean): Status {
  const after = nextStatus(set.status[id] ?? 'remaining', correct);
  set.status[id] = after;
  set.order = set.order.filter((x) => x !== id);
  if (after === 'missed') set.order.splice(Math.min(MISSED_GAP, set.order.length), 0, id);
  else if (after === 'unsure') set.order.splice(Math.min(UNSURE_GAP, set.order.length), 0, id);
  return after;
}

export function counts(set: DaySet): Record<Status, number> {
  const c: Record<Status, number> = { remaining: 0, missed: 0, unsure: 0, known: 0 };
  for (const id of set.cards) c[set.status[id] ?? 'remaining']++;
  return c;
}

export function isComplete(set: DaySet): boolean {
  return set.cards.length > 0 && set.order.length === 0;
}

const byTime = (a: ReviewEvent, b: ReviewEvent) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function isSetEvent(e: ReviewEvent): e is ReviewEventV2 & { kind: 'set' } {
  return e.v === 2 && e.kind === 'set';
}

function isFailure(e: ReviewEvent): boolean {
  if (e.v === 1) return !e.correct;
  return (e.kind === 'move' && e.correct === false) || e.kind === 'hint' || e.kind === 'solution';
}

function isCorrectMove(e: ReviewEvent): boolean {
  return e.v === 1 ? e.correct : e.kind === 'move' && e.correct === true;
}

/** The event that decided each showing: its first failure, else its correct move. */
export function showingOutcomes(events: ReviewEvent[]): { card: string; ok: boolean; ts: string; id: string }[] {
  const groups = new Map<string, ReviewEvent[]>();
  for (const e of [...events].sort(byTime)) {
    if (isSetEvent(e)) continue;
    const key = e.v === 1 ? `${e.card_id}|v1|${e.id}` : `${e.card_id}|${e.device}|${e.showing}`;
    const g = groups.get(key);
    if (g) g.push(e);
    else groups.set(key, [e]);
  }
  const out: { card: string; ok: boolean; ts: string; id: string }[] = [];
  for (const g of groups.values()) {
    const fail = g.find(isFailure);
    const ok = g.find(isCorrectMove);
    const decided = fail ?? ok;
    if (decided) out.push({ card: decided.card_id, ok: !fail, ts: decided.ts, id: decided.id });
  }
  return out.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1));
}

/** Rebuild the current set of `day` from that day's events (any devices). */
export function deriveSet(day: string, events: ReviewEvent[]): DaySet {
  const dayEvents = events.filter((e) => eventDay(e) === day);
  const sets = dayEvents.filter(isSetEvent).sort(byTime);
  const round = sets.reduce((r, e) => Math.max(r, e.round ?? 1), 0);
  const cards: string[] = [];
  for (const e of sets) {
    if ((e.round ?? 1) !== round) continue;
    for (const id of e.cards ?? []) if (!cards.includes(id)) cards.push(id);
  }
  const set: DaySet = { day, round, cards, order: [...cards], status: {}, showings: {} };
  for (const id of cards) set.status[id] = 'remaining';
  const v1Count: Record<string, number> = {};
  for (const e of dayEvents) {
    if (isSetEvent(e)) continue;
    const n = e.v === 2 ? e.showing : (v1Count[e.card_id] = (v1Count[e.card_id] ?? 0) + 1);
    set.showings[e.card_id] = Math.max(set.showings[e.card_id] ?? 0, n);
  }
  const inSet = new Set(cards);
  for (const o of showingOutcomes(dayEvents)) {
    if (inSet.has(o.card) && set.status[o.card] !== 'known') applyOutcome(set, o.card, o.ok);
  }
  return set;
}

/**
 * Cards for a new set of at most `size` cards. Reviews come first: the cards due
 * before the study day ends that have not had their scheduling answer today,
 * longest overdue first. New cards, in deck order, fill what is left. Nothing
 * is added between sets: reviews that don't fit wait (`waiting`) until another
 * set is started.
 * `exclude`: cards already in an earlier set today.
 */
export function chooseSetCards(
  cards: AppCard[], states: Map<string, CardState>, now: Date, size: number, exclude: Set<string> = new Set(),
  openingLimit = Infinity, // new leak cards (deck 'opening') allowed in this pick
  freshOk: (c: AppCard) => boolean = () => true, // which new cards may be picked (colour/opening choice); due cards always are
): { due: string[]; fresh: string[]; waiting: number } {
  const end = dayEnd(now).getTime();
  const today = dayKey(now);
  const due: { id: string; at: number }[] = [];
  const unseen: AppCard[] = [];
  for (const c of cards) {
    if (exclude.has(c.id)) continue;
    const st = states.get(c.id);
    if (!st) unseen.push(c);
    else if (st.fsrs.dueAt.getTime() < end && st.last_sched_day !== today) due.push({ id: c.id, at: st.fsrs.dueAt.getTime() });
  }
  due.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const picked = due.slice(0, size).map((d) => d.id);
  const fresh: string[] = [];
  let opening = 0;
  for (const c of unseen) {
    if (picked.length + fresh.length >= size) break;
    if (!freshOk(c)) continue;
    if (c.deck === 'opening') {
      if (opening >= openingLimit) continue;
      opening++;
    }
    fresh.push(c.id);
  }
  return { due: picked, fresh, waiting: due.length - picked.length };
}

// ---------------------------------------------------------------- recent-games sets (2.7.0)

/** When a card's game ended, seconds since 1970 (older card files only have the date). */
export function occTime(o: { t?: number; at: string }): number {
  return o.t ?? Date.parse(`${o.at}T12:00:00Z`) / 1000;
}

export type RecentKind = 'fresh' | 'due' | 'again';

/**
 * Cards from games that ended at or after `since` (seconds), newest game first.
 * A card is offered when it has not had its scheduling answer today and
 *   fresh  it has never been trained, or
 *   due    its review is due before the study day ends, or
 *   again  I got it wrong in a game after I last trained it.
 * A card trained since its game and not yet due is left alone: showing it again
 * would only repeat what the schedule already covers.
 */
export function recentCards(
  cards: AppCard[], states: Map<string, CardState>, now: Date, since: number, exclude: Set<string> = new Set(),
): { id: string; kind: RecentKind; t: number; deck: AppCard['deck'] }[] {
  const end = dayEnd(now).getTime();
  const today = dayKey(now);
  const out: { id: string; kind: RecentKind; t: number; deck: AppCard['deck']; i: number }[] = [];
  cards.forEach((c, i) => {
    if (exclude.has(c.id) || !c.occ.length) return;
    const t = Math.max(...c.occ.map(occTime));
    if (t < since) return;
    const st = states.get(c.id);
    let kind: RecentKind;
    if (!st) kind = 'fresh';
    else if (st.last_sched_day === today) return;
    else if (st.fsrs.dueAt.getTime() < end) kind = 'due';
    else if (t * 1000 > Date.parse(st.last_ts)) kind = 'again';
    else return;
    out.push({ id: c.id, kind, t, deck: c.deck, i });
  });
  out.sort((a, b) => b.t - a.t || a.i - b.i);
  return out.map(({ id, kind, t, deck }) => ({ id, kind, t, deck }));
}

/** A set of at most `size` of those cards. New leak cards still count against the day's cap. */
export function chooseRecentCards(
  cards: AppCard[], states: Map<string, CardState>, now: Date, size: number, since: number, exclude: Set<string> = new Set(),
  openingLimit = Infinity,
): { ids: string[]; fresh: number; reviews: number; waiting: number } {
  const all = recentCards(cards, states, now, since, exclude);
  const ids: string[] = [];
  let fresh = 0, opening = 0, usable = 0;
  for (const c of all) {
    if (c.kind === 'fresh' && c.deck === 'opening' && ++opening > openingLimit) continue;
    usable++;
    if (ids.length >= size) continue;
    ids.push(c.id);
    if (c.kind === 'fresh') fresh++;
  }
  return { ids, fresh, reviews: ids.length - fresh, waiting: usable - ids.length };
}

/** What a drill trains: endgame types, blunder patterns, or one opening (2.15.0). */
export type DrillSel =
  | { kind: 'end'; types: string[] } // in this order (worst first)
  | { kind: 'pattern'; ids: string[] } // in this order (most frequent first)
  | { kind: 'opening'; color: 'white' | 'black'; name: string | null }; // null: every opening of that colour
export const OPENING_DRILL_MOVES = 15; // an opening drill takes mistakes from the first 15 moves, and leak cards

/** Where a card stands in a drill (lower comes first), or null when it is not part of it. */
export function drillRank(c: AppCard, sel: DrillSel): number | null {
  if (sel.kind === 'end') return c.end && sel.types.includes(c.end) ? sel.types.indexOf(c.end) : null;
  if (sel.kind === 'pattern') {
    const r = (c.pat ?? []).map((p) => sel.ids.indexOf(p)).filter((x) => x >= 0);
    return r.length ? Math.min(...r) : null;
  }
  if (c.color !== sel.color || (sel.name !== null && c.opening !== sel.name)) return null;
  return c.deck === 'opening' ? 0 : c.game.move_number <= OPENING_DRILL_MOVES ? 1 : null;
}

/**
 * A drill: cards of the selection that are untrained, due, or wrong again in a game
 * since. Lower rank first; within a rank, reviews before new cards, then newest
 * game first. New leak cards keep the day's cap (`openingLimit`).
 */
export function chooseDrillCards(
  cards: AppCard[], states: Map<string, CardState>, now: Date, size: number, sel: DrillSel, exclude: Set<string> = new Set(),
  openingLimit = Infinity,
): string[] {
  const rank = new Map<string, number>();
  for (const c of cards) { const r = drillRank(c, sel); if (r !== null) rank.set(c.id, r); }
  const all = recentCards(cards.filter((c) => rank.has(c.id)), states, now, -Infinity, exclude);
  const isNew = (k: RecentKind) => Number(k === 'fresh');
  all.sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || isNew(a.kind) - isNew(b.kind) || b.t - a.t);
  const out: string[] = [];
  let opening = 0;
  for (const c of all) {
    if (out.length >= size) break;
    if (c.kind === 'fresh' && c.deck === 'opening' && ++opening > openingLimit) continue;
    out.push(c.id);
  }
  return out;
}

/** The endgame drill (2.14.0): a drill over endgame types. */
export const chooseEndgameCards = (
  cards: AppCard[], states: Map<string, CardState>, now: Date, size: number, types: string[], exclude: Set<string> = new Set(),
): string[] => chooseDrillCards(cards, states, now, size, { kind: 'end', types }, exclude);

/** New cards already started today (their first event was today). */
export function newStartedToday(states: Map<string, CardState>, day: string): number {
  let n = 0;
  for (const st of states.values()) if (dayKey(new Date(st.introduced_at)) === day) n++;
  return n;
}

/** New cards of one deck started today. */
export function newStartedTodayIn(states: Map<string, CardState>, day: string, ids: Set<string>): number {
  let n = 0;
  for (const st of states.values()) if (ids.has(st.card_id) && dayKey(new Date(st.introduced_at)) === day) n++;
  return n;
}

/**
 * What an extra set of `n` new cards adds to the coming days. A new card missed on
 * its first try comes back tomorrow; one right first time in 2 days (spec 4).
 * `firstTryRate` is the share of first answers that were right recently.
 */
export function extraSetForecast(n: number, firstTryRate: number): { tomorrow: number; dayAfter: number } {
  return { tomorrow: Math.round(n * (1 - firstTryRate)), dayAfter: Math.round(n * firstTryRate) };
}
