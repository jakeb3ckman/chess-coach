// The Progress screen's data and fixed wording (added 2026-12-10). Pure functions:
// no storage, no DOM. The before/since numbers come from insights.json, built
// nightly from stored games and Stockfish output (coach/trends.py). "Trained
// positions in your games" is counted here, on the device: the day a card was
// first trained is review data and is never published.
import { eventDay } from './scheduler.ts';
import type { AppCard, ReviewEvent } from './types.ts';

export type Verdict = 'better' | 'worse' | 'unclear' | 'few';
export interface Side { v: number | null; x: number; n: number; games: number }
export interface Cmp { id: string; before: Side; since: Side; verdict: Verdict; diff?: number; lo?: number; hi?: number }
export interface Month { month: string; games: number; enough: boolean; blunders: number | null; lost: number | null; vs_rating: number | null }
export interface Week { week: string; games: number; moves: number; blunders: number | null; lost: number | null; vs_rating: number | null }
export interface TcProgress {
  tc: 'bullet' | 'blitz' | 'rapid'; before_games: number; since_games: number; enough: boolean;
  measures: Cmp[]; stages: Cmp[]; types: Cmp[]; months: Month[]; weeks?: Week[];
}
export interface ProgressData {
  start: string; updated: string | null; games: number; games_since: number; games_7d: number;
  min: { games: number; moves: number; events: number }; tcs: TcProgress[]; set_aside?: { days: string[]; games: number };
}

export const VERDICT: Record<Verdict, string> = {
  better: 'Better', worse: 'Worse', unclear: 'No clear change', few: 'Not enough games yet',
};

/** Fixed titles and explanations. `unit`: what x and n count. */
export const MEASURES: Record<string, { title: string; what: string; x: string; n: string }> = {
  blunders: { title: 'Blunders per 100 moves', what: 'Moves that lose 15 or more Win%, in positions still in the balance (Win% 10 to 90).', x: 'blunders', n: 'moves' },
  lost: { title: 'Win% lost per move', what: 'Average Win% your moves lose against Stockfish’s best move, same positions.', x: 'Win% lost', n: 'moves' },
  vs_rating: { title: 'Score against your rating', what: 'Your score minus the score the two ratings predict, in points per 100 games. Your rating follows your results, so this stays near 0 even when you improve; the rating lines show your level.', x: 'points above expected', n: 'rated games' },
  converted: { title: 'Winning games won', what: 'Of the games where you reached Win% 90 or more: the share you won.', x: 'won', n: 'winning games' },
  lost_on_time: { title: 'Winning games lost on time', what: 'Of the same games: the share lost on time without first falling below Win% 50.', x: 'lost on time', n: 'winning games' },
};

export const TYPE_NAMES: Record<string, string> = {
  'hung piece': 'Hung piece', 'loses material': 'Loses material', 'missed winning capture': 'Missed winning capture',
  mate: 'Missed mate', 'allowed mate': 'Allowed mate', 'thrown win': 'Thrown win',
};

export const fmt = (v: number | null, nd = 1) => (v === null ? '–' : v.toFixed(nd));
export const signed = (v: number, nd = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(nd)}`;

/** "+0.4 (95% interval −2.1 to +2.9)", or '' when no comparison was made. */
export function changeText(c: Cmp, nd = 1): string {
  if (c.diff === undefined || c.lo === undefined || c.hi === undefined) return '';
  return `${signed(c.diff, nd)} (95% interval ${signed(c.lo, nd)} to ${signed(c.hi, nd)})`;
}

/** The time control to open on: the one with the most games since the start. */
export function defaultTc(p: ProgressData): TcProgress['tc'] | null {
  if (!p.tcs.length) return null;
  return [...p.tcs].sort((a, b) => b.since_games - a.since_games || b.before_games - a.before_games)[0].tc;
}

// ---------------------------------------------------------------- trained positions in real games

export interface Reach { n: number; right: number; old: number; other: number }
export interface TrainedRow { card: AppCard; first: string; before: Reach; after: Reach }
export interface Trained { cards: number; rows: TrainedRow[]; before: Reach; after: Reach }

/** The study day each card was first trained on (its earliest event, any device). */
export function firstTrained(events: ReviewEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of events) {
    if (!e.card_id) continue; // 'set' events
    const d = eventDay(e);
    const cur = out.get(e.card_id);
    if (!cur || d < cur) out.set(e.card_id, d);
  }
  return out;
}

const zero = (): Reach => ({ n: 0, right: 0, old: 0, other: 0 });

/**
 * For every trained card whose position came up in a game: games before the
 * card's first training day against games after it. Games on the day itself
 * are left out, because the file only has dates and the order can't be known.
 */
export function trainedInGames(cards: Iterable<AppCard>, first: Map<string, string>): Trained {
  const out: Trained = { cards: 0, rows: [], before: zero(), after: zero() };
  for (const card of cards) {
    const day = first.get(card.id);
    if (!day || !card.seen?.length) continue;
    const row: TrainedRow = { card, first: day, before: zero(), after: zero() };
    for (const [date, kind] of card.seen) {
      if (date === day) continue;
      const r = date < day ? row.before : row.after;
      r.n++;
      if (kind === 'r') r.right++;
      else if (kind === 'o') r.old++;
      else r.other++;
    }
    out.cards++;
    for (const k of ['n', 'right', 'old', 'other'] as const) {
      out.before[k] += row.before[k];
      out.after[k] += row.after[k];
    }
    if (row.after.n) out.rows.push(row);
  }
  out.rows.sort((a, b) => b.after.n - a.after.n || (a.card.id < b.card.id ? -1 : 1));
  return out;
}

/** "Dec 7–13" for the week starting on that Monday (ISO date). */
export function weekLabel(monday: string): string {
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [y, m, d] = monday.split('-').map(Number);
  const a = new Date(Date.UTC(y, m - 1, d));
  const b = new Date(Date.UTC(y, m - 1, d + 6));
  return `${M[a.getUTCMonth()]} ${a.getUTCDate()}–${b.getUTCMonth() === a.getUTCMonth() ? '' : M[b.getUTCMonth()] + ' '}${b.getUTCDate()}`;
}

/**
 * The arrow for a comparison. It points the way the number moved, and only when
 * the change is clear: up or down for Better/Worse (the colour says which),
 * sideways for "no clear change", a dash when there aren't enough games.
 */
export function arrow(c: Cmp): { glyph: string; label: string } {
  if (c.verdict === 'few') return { glyph: '–', label: VERDICT.few };
  if (c.verdict === 'unclear' || !c.diff) return { glyph: '→', label: VERDICT[c.verdict] };
  return { glyph: c.diff > 0 ? '↑' : '↓', label: `${VERDICT[c.verdict]}: ${c.diff > 0 ? 'up' : 'down'}` };
}
