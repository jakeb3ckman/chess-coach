// The Endgames screen's data and fixed wording (2.13.0). Pure functions. The
// numbers come from insights.json (coach/endgames.py): stored games and
// Stockfish's stored scores. Nothing here is written by a model.
import type { Moment, XN } from './today.ts';

export type Verdict = 'better' | 'worse' | 'unclear' | 'few';
export interface Result { n: number; w: number; d: number; l: number; score?: number; worth?: number; diff?: number; lo?: number; hi?: number; verdict: Verdict }
export interface Band { id: 'winning' | 'level' | 'losing'; n: number; w: number; d: number; l: number; score?: number }
export interface Block extends Result { lot: number; moves: { mine: XN; theirs: XN; lo?: number; hi?: number; verdict: Verdict }; bands: Band[] }
export interface EndType extends Block { id: string; moments: Moment[] }
export interface ClockGroup extends Result { id: 'less' | 'same' | 'more'; lot: number }
export interface EndTc extends Block { tc: 'all' | 'bullet' | 'blitz' | 'rapid'; played: number; clock: ClockGroup[]; types: EndType[] }
export interface EndgamesData {
  rules: { pieces: number; plies: number; min_games: number; min_moves: number; clock_ratio: number; examples_from: number };
  tcs: EndTc[]; set_aside?: { days: string[]; games: number };
}

/** Names, what is on the board, and a fixed general tip (shown only where the result is clearly poor). */
export const END_TYPES: Record<string, { name: string; what: string; tip: string }> = {
  pawn: { name: 'King and pawns', what: 'Only kings and pawns are left.',
    tip: 'Practice king and pawn against king, from both sides, until you can play it without thinking.' },
  rook: { name: 'Rooks', what: 'Only rooks are left, with kings and pawns.',
    tip: 'Learn two positions by heart first: Lucena (how to win) and Philidor (how to draw).' },
  minor: { name: 'Bishops and knights', what: 'Only bishops and knights are left, with kings and pawns.',
    tip: 'Before each trade, picture the board without those pieces: is the pawn endgame that is left good for you?' },
  rook_minor: { name: 'Rooks with bishops or knights', what: 'At least one rook and one bishop or knight are left, no queens.',
    tip: 'Before each move, check which of your pieces are not defended. With few pieces left, one lost piece usually decides the game.' },
  queen: { name: 'Queens', what: 'Only queens are left, with kings and pawns.',
    tip: 'Before each move, look at every check your opponent’s queen will have.' },
  queen_plus: { name: 'Queens with other pieces', what: 'At least one queen and one other piece are left.',
    tip: 'Before each move, look at every check on the board, yours and theirs. Kings are open and queens reach everything.' },
};
export const CLOCK_TIP = 'Practice openings and simple middlegame moves until they cost little time, so that some of your clock is left for the endgame.';
export const END_VERDICT: Record<Verdict, string> = { better: 'Going well', worse: 'Going poorly', unclear: 'No clear difference', few: 'Too few games' };
export const BAND_NAMES: Record<Band['id'], string> = { winning: 'You stood better', level: 'About level', losing: 'You stood worse' };
export const CLOCK_GROUPS: Record<ClockGroup['id'], string> = { less: 'You had less time', same: 'About the same', more: 'You had more time' };

export const signed1 = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;

/** Worst first among types with enough games, then the types with too few (most games first). */
export function ranked(types: EndType[]): EndType[] {
  const few = (t: EndType) => t.verdict === 'few';
  return [...types].sort((a, b) => Number(few(a)) - Number(few(b)) || (few(a) ? b.n - a.n : (a.diff ?? 0) - (b.diff ?? 0)));
}

/** The same start seen from the other side: what opponents score when they stand better. */
export function opponentsWhenBetter(bands: Band[]): { n: number; score: number } | null {
  const b = bands.find((x) => x.id === 'losing');
  return b && b.n && b.score !== undefined ? { n: b.n, score: 100 - b.score } : null;
}

/** The short answer at the top: fixed sentences around the counts. */
export function shortAnswer(t: EndTc, minGames: number): string[] {
  const out: string[] = [];
  const name = (x: EndType) => END_TYPES[x.id]?.name ?? x.id;
  const list = (xs: EndType[]) => xs.map((x) => `${name(x)} (${signed1(x.diff!)})`).join(', ');
  const of = (v: Verdict) => ranked(t.types).filter((x) => x.verdict === v);
  const poor = of('worse'), well = of('better'), unclear = of('unclear');
  if (poor.length) out.push(`Going poorly, worst first: ${list(poor)}.`);
  out.push(well.length ? `Going well: ${list(well.reverse())}.` : 'No type is clearly going well yet.');
  if (unclear.length) out.push(`No clear difference: ${list(unclear)}.`);
  const win = t.bands.find((b) => b.id === 'winning'), opp = opponentsWhenBetter(t.bands);
  if (win && opp && win.n >= minGames && opp.n >= minGames) {
    out.push(`When you start the endgame clearly better you score ${Math.round(win.score!)}%. When your opponents do, they score ${Math.round(opp.score)}%.`);
  }
  const less = t.clock.find((c) => c.id === 'less'), known = t.clock.reduce((s, c) => s + c.n, 0);
  if (less && less.n >= minGames && less.verdict === 'worse') {
    const rest = t.clock.filter((c) => c.id !== 'less' && c.n >= minGames).map((c) => `${signed1(c.diff!)} with ${c.id === 'same' ? 'about the same time' : 'more time'}`);
    out.push(`Your clock: you had clearly less time than your opponent in ${less.n} of ${known} endgames. Your result was ${signed1(less.diff!)} in those${rest.length ? `, ${rest.join(' and ')}` : ''}.`);
  }
  return out;
}
