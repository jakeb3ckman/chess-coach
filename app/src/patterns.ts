// The Patterns screen's data and fixed wording (2.15.0). Pure functions. The counts
// come from insights.json (coach/patterns.py): every deep-checked blunder put
// through the fixed rules of coach/explain.py. Nothing here is written by a model.
import { rate, type Moment, type XN } from './today.ts';

export interface PatternRow { id: string; x: number; tip: string; recent: XN; before: XN; queen?: number; moments: Moment[] }
export interface PatternTc { tc: 'all' | 'bullet' | 'blitz' | 'rapid'; games: number; recent_games: number; blunders: number; none: number; rows: PatternRow[] }
export interface PatternsData { rules: { recent_days: number; examples_from: number }; to: string; tcs: PatternTc[]; set_aside?: { days: string[]; games: number } }

/** Short name, and the rule in one sentence. */
export const PATTERNS: Record<string, { name: string; what: string }> = {
  left_hanging: { name: 'Left an attacked piece', what: 'A piece of yours was already attacked before your move. You moved something else, and it was taken.' },
  free_piece: { name: 'Missed a free piece', what: 'Stockfish’s move was a capture of something that nothing defended. You played another move.' },
  into_capture: { name: 'Moved a piece where it was taken', what: 'You moved a piece to a square where it was taken, for nothing or for less than it is worth.' },
  bad_capture: { name: 'Took a defended piece', what: 'You took something that was defended, with a piece worth more, and lost that piece. These are also counted in “Moved a piece where it was taken”.' },
  allowed_mate: { name: 'Allowed a forced mate', what: 'After your move, Stockfish’s stored line is a forced mate against you.' },
  missed_mate: { name: 'Missed a forced mate', what: 'Stockfish’s stored line was a forced mate for you. You played another move.' },
  fork: { name: 'Allowed a check that won a piece', what: 'After your move, a check also attacked one of your pieces.' },
};
export const patternLabel = (id: string): string => PATTERNS[id]?.name ?? id;

/** Blunders of this pattern per 100 games in a period, or null with no games. */
export const per100Games = (r: XN): number | null => rate(r);

/** Most frequent first; rows with no blunders are left out. */
export const frequent = (t: PatternTc): PatternRow[] => t.rows.filter((r) => r.x > 0).sort((a, b) => b.x - a.x);

/** "17.2 per 100 games in the last 28 days, 15.1 before" (fixed wording; not a tested comparison). */
export function lately(r: PatternRow, days: number): string {
  const a = per100Games(r.recent), b = per100Games(r.before);
  if (a === null) return `No games in the last ${days} days.`;
  return `${a.toFixed(1)} per 100 games in the last ${days} days${b === null ? '' : `, ${b.toFixed(1)} before`}.`;
}
