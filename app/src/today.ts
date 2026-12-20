// The Today screen's data and fixed wording (added 2026-12-14, version 2.8.0).
// Pure functions: no storage, no DOM. The numbers come from insights.json
// (coach/day.py), built from stored games and Stockfish's stored analysis.
// Nothing here is written by a model: the titles, the "shown because" lines and
// the tips are fixed text, and a tip is shown only when its count rule is met.
import { TYPE_NAMES } from './progress.ts';

export interface XN { x: number; n: number }
export interface DayRow { id: string; day: XN; prev: XN }
export interface DayRating { site: 'chesscom' | 'lichess'; start: number | null; now: number; games: number; low: number; low_t: number; high: number; high_t: number }
export interface Sitting { from: number; to: number; games: number; results: string; blunders: XN; lost_on_time: number }
export interface Moment {
  url: string; color: 'white' | 'black'; move: number; fen: string; played: string; played_san: string; best: string;
  line: string[]; wb: number; wa: number; drop: number; tags: string[]; clk: number | null; t: number; reply?: string[]; reply_uci?: string;
  happened?: string; better?: string; // plain-language lines built by fixed rules (coach/explain.py)
}
export interface Pattern { id: string; x: number; queen?: number }
export interface PatternTip { id: string; pattern: string; text: string }
export interface DayTip { id: string; text: string }
export interface DayTc {
  tc: 'bullet' | 'blitz' | 'rapid'; games: number; w: number; l: number; d: number; prev_games: number;
  ratings: DayRating[]; vs_expected: XN; prev_vs_expected: XN;
  rows: DayRow[]; stages: DayRow[]; clock: DayRow[]; types: DayRow[]; sittings: Sitting[];
  after_loss: { w: number; l: number; d: number }; loss_run: number; rush: XN;
  deep_blunders: number; moments: Moment[]; tips: DayTip[];
  patterns?: Pattern[]; pattern_tips?: PatternTip[];
}
/** The AI-written read (coach/read.py): present only when it was written from exactly this day's facts. */
export interface DayRead { summary: string; stands_out: string[]; try_next: string[]; model: string; at: number }
export interface DayRules {
  danger: { min_moves: number; ratio: number }; thrown: { min_lost_on_time: number };
  rushing: { min_blunders: number }; tilt: { min_run: number }; pattern_min?: number;
}
export interface DayData { date: string; compare_days: number; from: number; to: number; rules: DayRules; tcs: DayTc[]; read?: DayRead; set_aside?: boolean }

/** Days set aside (2.16.0): their games are left out of the numbers about your usual play. */
export interface SetAside { days: string[]; games: number }
export function asideText(a?: SetAside | null): string {
  if (!a?.games) return '';
  return `Left out: ${a.games.toLocaleString()} ${a.games === 1 ? 'game' : 'games'} from ${a.days.map(dayLabel).join(', ')}, set aside as not a normal day.`;
}

/** Fixed titles. `per`: shown per 100 moves, or as a share in percent. */
export const DAY_ROWS: Record<string, { title: string; what: string; x: string; n: string }> = {
  blunders: { title: 'Blunders per 100 moves', what: 'Moves that lose 15 or more Win%, in positions still in the balance (Win% 10 to 90).', x: 'blunders', n: 'moves' },
  converted: { title: 'Winning games won', what: 'Of the games where you reached Win% 90 or more: the share you won.', x: 'won', n: 'winning games' },
  lost_on_time: { title: 'Winning games lost on time', what: 'Of the same games: the share lost on time without first falling below Win% 50.', x: 'lost on time', n: 'winning games' },
};
export const CLOCK_NAMES: Record<string, string> = {
  '>50%': 'Over half left', '20-50%': '20–50% left', '10-20%': '10–20% left', '<10%': 'Under 10% left',
};
export const SITE_NAMES: Record<string, string> = { chesscom: 'Chess.com', lichess: 'Lichess' };

/** x per `scale` n, or null when there is nothing to divide by. */
export const rate = (r: XN, scale = 100): number | null => (r.n ? (scale * r.x) / r.n : null);
export const rateText = (r: XN, nd = 1, suffix = ''): string => {
  const v = rate(r);
  return v === null ? '–' : v.toFixed(nd) + suffix;
};

/** "Mon, Dec 14" from an ISO date, independent of the device's time zone. */
export function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const W = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${W[dt.getUTCDay()]}, ${M[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
}

/** The device's calendar date, as the files write dates. */
export function localIso(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export const hm = (t: number): string =>
  new Date(t * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();

/** The counts that made a tip appear, in fixed wording. '' for a tip this version doesn't know. */
export function tipWhy(id: string, t: DayTc, rules: DayRules): string {
  const stage = (k: string) => t.stages.find((s) => s.id === k)?.day ?? { x: 0, n: 0 };
  if (id === 'danger') {
    const a = stage('1-10'), b = stage('11-20');
    return `Shown because your blunder rate in moves 11–20 (${b.x} in ${b.n} moves) was at least ${rules.danger.ratio === 2 ? 'twice' : `${rules.danger.ratio} times`} the rate in moves 1–10 (${a.x} in ${a.n}).`;
  }
  if (id === 'thrown') {
    const r = t.rows.find((x) => x.id === 'lost_on_time')?.day ?? { x: 0, n: 0 };
    return `Shown because you lost ${r.x} of ${r.n} winning games on time (the rule: ${rules.thrown.min_lost_on_time} or more).`;
  }
  if (id === 'rushing') {
    return `Shown because ${t.rush.x} of your ${t.rush.n} moves in clearly winning positions with under 10% of the clock left were blunders (the rule: ${rules.rushing.min_blunders} or more).`;
  }
  if (id === 'tilt') return `Shown because you lost ${t.loss_run} games in a row in one sitting (the rule: ${rules.tilt.min_run} or more).`;
  return '';
}

/** "start 339 → now 435 · low 307 at 6:55 am · high 435 at 7:41 pm" */
export function ratingText(r: DayRating): string {
  const start = r.start === null ? '' : `started at ${r.start}, `;
  return `${SITE_NAMES[r.site] ?? r.site}: ${start}now ${r.now} · low ${r.low} at ${hm(r.low_t)} · high ${r.high} at ${hm(r.high_t)}`;
}

/** Plain sentence for one moment: what was played, what Stockfish plays, what it cost. */
export function momentTitle(m: Moment): string {
  return `Move ${m.move} as ${m.color === 'white' ? 'White' : 'Black'}: you played ${m.played_san}`;
}
/** The blunder numbers a sentence of the read names ("blunders 1, 2 and 4" → [1, 2, 4]), each once, in order. */
export function blunderRefs(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\bblunders?\s+((?:\d+(?:\s*,\s*and\s+|\s*,\s*|\s+and\s+)?)+)/gi)) {
    for (const n of m[1].match(/\d+/g) ?? []) if (!out.includes(+n)) out.push(+n);
  }
  return out;
}
/** The read numbers blunders per time control. Boards are paired only when one time control has them, so a number cannot point at the wrong board. */
export function readMoments(d: DayData): Moment[] {
  const withMoments = d.tcs.filter((t) => t.moments.length);
  return withMoments.length === 1 ? withMoments[0].moments : [];
}
export const tagNames = (tags: string[]): string => tags.map((t) => TYPE_NAMES[t] ?? t).join(' · ');

/** The time control to open on: the one with the most games that day. */
export function defaultDayTc(d: DayData): DayTc['tc'] | null {
  if (!d.tcs.length) return null;
  return [...d.tcs].sort((a, b) => b.games - a.games)[0].tc;
}

/** Fixed row names for the patterns among the day's blunders (coach/explain.py, coach/day.py). */
export const PATTERN_NAMES: Record<string, string> = {
  into_capture: 'You moved a piece to a square where it was taken',
  bad_capture: 'Of those: you took something defended with a piece worth more',
  left_hanging: 'A piece of yours was already attacked, and was then taken',
  free_piece: 'Stockfish’s move was a capture of something nothing defended',
  fork: 'You allowed a check that also attacked a piece',
  missed_mate: 'You missed a forced mate',
  allowed_mate: 'You allowed a forced mate',
  winning: 'You were winning before the move (Win% 90 or more)',
  low_clock: 'You had under 10% of your clock left',
};

export function patternName(p: Pattern): string {
  const name = PATTERN_NAMES[p.id] ?? p.id;
  return p.id === 'into_capture' && p.queen ? `${name} (${p.queen} of them your queen)` : name;
}

/** The count that made a pattern tip appear. */
export function patternWhy(tip: PatternTip, t: DayTc, rules: DayRules): string {
  const p = t.patterns?.find((x) => x.id === tip.pattern);
  if (!p) return '';
  const n = tip.id === 'into_capture_queen' ? p.queen ?? 0 : p.x;
  const what = tip.id === 'into_capture_queen' ? 'You moved your queen to a square where it was taken' : PATTERN_NAMES[p.id] ?? p.id;
  return `Shown because this fits ${n} of the day’s ${t.deep_blunders} deep-checked blunders: “${what}” (the rule: ${rules.pattern_min ?? 3} or more).`;
}

/** "What to work on": up to `max` tips, the ones from the blunder patterns first, then the others. */
export function workOn(t: DayTc, rules: DayRules, max = 3): { text: string; why: string }[] {
  const out = (t.pattern_tips ?? []).map((p) => ({ text: p.text, why: patternWhy(p, t, rules) }));
  for (const p of t.tips) out.push({ text: p.text, why: tipWhy(p.id, t, rules) });
  return out.slice(0, max);
}
