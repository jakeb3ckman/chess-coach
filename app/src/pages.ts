// Openings and Insights screens (Phase 3, docs/phase-3-plan.md). Both read files
// the nightly run builds from stored games and Stockfish output (openings.json,
// insights.json). Training lines are computed here from this device's review
// log, which never leaves the device except to the private progress repository.
import { Chessground } from '@lichess-org/chessground';
import { allEvents } from './db.ts';
import { dayKey } from './day.ts';
import { sanOf } from './chessutil.ts';
import { ARROW_KEY, blunderArrows, BRUSHES } from './arrows.ts';
import {
  BAND_NAMES, CLOCK_GROUPS, CLOCK_TIP, END_TYPES, END_VERDICT, ranked, shortAnswer, signed1,
  type Block, type EndgamesData, type EndTc, type EndType, type Verdict,
} from './endgames.ts';
import {
  CLOCK_NAMES, DAY_ROWS, dayLabel, defaultDayTc, hm, localIso, blunderRefs, momentTitle, patternName, asideText, readMoments, rate, rateText, ratingText, SITE_NAMES, type SetAside, tagNames, tipWhy, workOn,
  type DayData, type DayRow, type DayTc, type Moment, type XN,
} from './today.ts';
import {
  arrow, changeText, defaultTc, firstTrained, fmt, MEASURES, signed, trainedInGames, TYPE_NAMES, VERDICT, weekLabel,
  type Cmp, type ProgressData, type Reach, type TcProgress,
} from './progress.ts';
import type { AppCard } from './types.ts';
import type { DrillSel } from './session.ts';
import { frequent, lately, PATTERNS, patternLabel, type PatternsData, type PatternTc } from './patterns.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

type Color = 'white' | 'black';
type TC = 'all' | 'bullet' | 'blitz' | 'rapid';
interface Rec { n: number; w: number; d: number; l: number; score: number | null }
interface Trend { from: string; to: string; games: number; score: number; expected: number; diff: number; lo: number; hi: number }
interface Period { n: number; good: number; old: number; other: number; unchecked: number }
interface Blund { blunders: number; moves: number; games: number }
interface ProgLeak { node: string; path: string; kinds: string[]; old: string[]; good: string[]; good_complete: boolean; before: Period; since: Period }
interface Group extends Rec {
  name: string; family: string; tc: Record<'bullet' | 'blitz' | 'rapid', Rec>; node: string | null; eco: string | null; trend?: Trend[];
  progress?: { blunders: { before: Blund; since: Blund }; leaks: ProgLeak[] };
}
interface NodeMove extends Rec { u: string; s: string; to: string | null; behind?: number }
interface TreeNode {
  fen: string; color: Color; me: boolean; games: number; path: string; name: string | null; moves: NodeMove[];
  engine?: { u: string; s: string; behind: number; eval: string }[];
  compare?: { usual: string; alt: string | null; engine: string | null };
}
interface Reply extends Rec { color: Color; after: string; node: string; reply: string; of: number; to: string | null }
interface Leak {
  node: string; color: Color; path: string; name: string | null; fen: string; kind: 'error' | 'repertoire';
  move: string; move_san: string; best: string; best_san: string; drop: number; played: number; reached: number;
  total: number; mine: Rec; best_rec: Rec; links: string[]; card: string | null;
}
interface OpeningsFile {
  format: number; games: number; groups: Record<Color, Group[]>; replies: Reply[]; leaks: Leak[];
  nodes: Record<string, TreeNode>; start: Record<Color, string>;
  progress?: { start: string; min_games_since: number; right_within: number; set_aside?: SetAside; ratings?: { rows: RatingRow[]; min_games: number } };
  rules: { leak_min_drop: number; leak_error_drop: number; right_within: number; group_min_games: number; trend_block: number };
}
interface InsightTable { title: string; head: string[]; rows: string[][] }
interface InsightLine { id: string; title: string; stat: string; sample: string; detail?: string; status: 'shown' | 'checked'; tip: string | null; tables?: InsightTable[] }
interface RatingRow {
  site: 'chesscom' | 'lichess'; tc: 'bullet' | 'blitz' | 'rapid'; start: number | null; now: number; now_date: string;
  games: number; w: number; d: number; l: number; enough: boolean; opp_avg?: number; perf?: number; lo?: number; hi?: number;
}
interface InsightsFile { format: number; games: number; lines: InsightLine[]; thresholds: { games: number; moves: number; events: number; comparisons: string }; progress?: ProgressData; day?: DayData | null; endgames?: EndgamesData; read?: InsightRead; patterns?: PatternsData | null; set_aside?: SetAside }
/** The AI-written read of the insights (coach/insight_read.py). Each point names the insight it comes from. */
interface InsightRead { summary: string; stands_out: ReadPoint[]; try_next: ReadPoint[]; at: number; games: number }
interface ReadPoint { insight: string; text: string }

export interface PageCtx {
  db: IDBDatabase; byId: Map<string, AppCard>; onClose: () => void;
  /** Refresh (2.7.1): how current the numbers are, and asking GitHub to check for new games. */
  fresh?: {
    line: () => Promise<string>; // HTML: "Includes your games up to …" and the state of the last check
    canAsk: () => Promise<boolean>; // the "check for new games" token is set up
    ask: () => Promise<string>; // '' when GitHub accepted the request, else what went wrong
    openSettings: () => void;
  };
  /** Today (2.8.0): a set from the cards of games that ended at or after `since`. */
  train?: {
    count: (since: number) => number; start: (since: number) => void;
    /** Drills (2.14.0, 2.15.0): a set from the cards of endgame types, blunder patterns or one opening. */
    drillCount: (sel: DrillSel) => number; drillTotal: (sel: DrillSel) => number; drillStart: (sel: DrillSel) => void;
  };
}

type PageName = 'openings' | 'insights' | 'progress' | 'today' | 'endgames' | 'patterns';
let current: PageName | null = null;
/** The page that is open now, if any (so it can be reopened after new numbers load). */
export const openPageName = () => current;

let ctx: PageCtx;
let back: (() => void)[] = [];
let openings: OpeningsFile | null = null;
type CardStatus = 'known' | 'unsure' | 'missed';
let cardStatus = new Map<string, CardStatus>(); // from this device's reviews; never leaves the device
const ui = { color: 'white' as Color, tc: 'all' as TC };

async function load<T>(path: string): Promise<T> {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

export function openPage(which: PageName, c: PageCtx) {
  ctx = c;
  current = which;
  back = [];
  $('#app').classList.add('paged');
  $('#page').hidden = false;
  $('#page-close').onclick = () => ctx.onClose();
  $('#page-back').onclick = () => { const f = back.pop(); if (f) f(); setBack(); };
  setBack();
  if (which === 'openings') showOpenings();
  else if (which === 'progress') showProgress();
  else if (which === 'today') showToday();
  else if (which === 'endgames') showEndgames();
  else if (which === 'patterns') showPatterns();
  else showInsights();
}

export function closePage() {
  current = null;
  $('#app').classList.remove('paged');
  $('#page').hidden = true;
  $('#page-body').innerHTML = '';
}

function setBack() { $('#page-back').hidden = back.length === 0; }

function frame(title: string, html: string) {
  $('#page-title').textContent = title;
  const body = $('#page-body');
  body.innerHTML = html;
  body.scrollTop = 0;
}

/** A section that opens on a tap (2.15.0). Which ones are open is remembered while the app is open. */
const openSecs = new Set<string>();
function sec(id: string, title: string, html: string, hint = ''): string {
  return `<details class="sec" data-sec="${id}"${openSecs.has(id) ? ' open' : ''}><summary><span class="st">${title}</span>${hint ? `<span class="sh">${hint}</span>` : ''}</summary><div class="sb">${html}</div></details>`;
}
/** `draw`: what to draw the first time a section is open (a closed board has no size to draw into). */
function wireSecs(draw: Record<string, () => void> = {}) {
  $('#page-body').querySelectorAll<HTMLDetailsElement>('details.sec').forEach((d) => {
    const id = d.dataset.sec!;
    const run = () => { if (d.open && !d.dataset.drawn) { d.dataset.drawn = '1'; draw[id]?.(); } };
    d.addEventListener('toggle', () => { if (d.open) openSecs.add(id); else openSecs.delete(id); run(); });
    run();
  });
}

const asideHtml = (a?: SetAside | null) => (a?.games ? `<p class="aside">${esc(asideText(a))}</p>` : '');

function go(next: () => void, current: () => void) {
  back.push(current);
  setBack();
  next();
}

const pct = (x: number | null) => (x === null ? '–' : `${Math.round(x)}%`);
const wdl = (r: Rec) => `${r.w}–${r.d}–${r.l}`;
const recText = (r: Rec) => (r.n ? `${r.n} game${r.n === 1 ? '' : 's'} · ${wdl(r)} · ${pct(r.score)}` : 'not played');

function seg(id: string, opts: [string, string][], on: string, small = false) {
  return `<div class="seg${small ? ' small' : ''}" id="${id}">${opts.map(([v, l]) => `<button data-v="${v}" class="${v === on ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}

// ---------------------------------------------------------------- Openings

async function showOpenings() {
  frame('Openings', '<p class="muted">Loading…</p>');
  try {
    openings ??= await load<OpeningsFile>('data/openings.json');
  } catch {
    frame('Openings', '<p>The openings file isn’t available offline yet. Open this screen once while online.</p>');
    return;
  }
  cardStatus = await statusesFromLog();
  renderOpenings();
}

/** Each card's status after its latest showing, from this device's review log. */
async function statusesFromLog(): Promise<Map<string, CardStatus>> {
  const out = new Map<string, CardStatus>();
  const latest = new Map<string, string>();
  for (const e of await allEvents(ctx.db)) {
    const st: CardStatus | undefined = e.v === 2
      ? (e.status_after === 'remaining' ? undefined : e.status_after)
      : (e.correct ? 'known' : 'missed');
    if (!st || !e.card_id) continue;
    if ((latest.get(e.card_id) ?? '') <= e.ts) { latest.set(e.card_id, e.ts); out.set(e.card_id, st); }
  }
  return out;
}

const per100 = (b: Blund) => (b.moves ? (100 * b.blunders / b.moves).toFixed(1) : '–');
const plural = (n: number, w: string, many = `${w}s`) => `${n.toLocaleString()} ${n === 1 ? w : many}`;

function progressHtml(c: Color): string {
  const o = openings!;
  const pr = o.progress;
  if (!pr) return '';
  const min = pr.min_games_since;
  const counts = new Map<string, Record<CardStatus | 'unseen', number>>();
  for (const card of ctx.byId.values()) {
    if (card.color !== c || !card.opening) continue;
    const k = counts.get(card.opening) ?? { known: 0, unsure: 0, missed: 0, unseen: 0 };
    k[cardStatus.get(card.id) ?? 'unseen']++;
    counts.set(card.opening, k);
  }
  const groups = o.groups[c].filter((g) => g.progress && g.n >= o.rules.group_min_games);
  const sinceGames = (g: Group) => g.progress!.blunders.since.games;
  groups.sort((a, b) => sinceGames(b) - sinceGames(a) || b.n - a.n);
  const period = (p: Period, label: string, enough: boolean) => p.n
    ? `${label}: good move ${p.good}, old move ${p.old}, other ${p.other}${p.unchecked ? `, not checked ${p.unchecked}` : ''} of ${plural(p.n, 'game')}`
      + (enough ? ` (${Math.round(100 * p.good / p.n)}% good)` : '')
    : `${label}: not reached`;
  const groupCard = (g: Group) => {
    const pg = g.progress!;
    const b = pg.blunders;
    const enoughB = b.since.games >= min;
    const k = counts.get(g.name) ?? { known: 0, unsure: 0, missed: 0, unseen: 0 };
    const nCards = k.known + k.unsure + k.missed + k.unseen;
    const leaks = pg.leaks;
    const leakRow = (l: ProgLeak) => {
      const enough = l.since.n >= min;
      return `<div class="pl">
        <div><b>${esc(l.path || 'Start')}</b> <span class="badge ${l.kinds.includes('error') ? 'err' : 'rep'}">${l.kinds.includes('error') ? 'error' : 'repertoire choice'}</span></div>
        <div class="sub">Good: ${l.good.map(esc).join(', ')}${l.good_complete ? '' : ' (and possibly others not checked)'} · old: ${l.old.map(esc).join(', ')}</div>
        <div class="sub">${period(l.before, 'Before', l.before.n >= min)}</div>
        <div class="sub">${period(l.since, 'Since', enough)}${l.since.n && !enough ? ' · not enough games yet' : ''}</div>
      </div>`;
    };
    const reached = leaks.filter((l) => l.since.n > 0);
    const rest = leaks.filter((l) => l.since.n === 0);
    return `<div class="item prog">
      <div class="top"><span class="name">${esc(g.name)}</span><span class="num">${plural(b.since.games, 'game')} since</span></div>
      <div class="sub"><b>Blunders per 100 moves</b> in your first 15 moves: before ${per100(b.before)} (${b.before.blunders} in ${plural(b.before.moves, 'move')}, ${plural(b.before.games, 'game')}) ·
        since ${per100(b.since)} (${b.since.blunders} in ${plural(b.since.moves, 'move')}, ${plural(b.since.games, 'game')})${enoughB ? '' : ' · not enough games yet'}</div>
      <div class="sub"><b>Cards</b>${nCards ? `: Known ${k.known} · Unsure ${k.unsure} · Missed ${k.missed} · not yet seen ${k.unseen}` : ': none from this opening'}</div>
      ${reached.map(leakRow).join('')}
      ${rest.length ? `<details><summary class="sub">${plural(rest.length, 'leak position')} not reached since ${pr.start}</summary>${rest.map(leakRow).join('')}</details>` : ''}
    </div>`;
  };
  const active = groups.filter((g) => sinceGames(g) > 0);
  const idle = groups.filter((g) => sinceGames(g) === 0);
  return `
    ${asideHtml(pr.set_aside)}
    <p class="muted small">Your training start date (a setting). Games ending on or after it count as "since".
      A good move is within ${pr.right_within} Win% of Stockfish's best (position pass); "old move" is your leak move there.
      Comparisons resting on fewer than ${min} games since the start say "not enough games yet"; the counts are always shown.
      All time controls. Card statuses are your latest result on each card, counted on this device from your reviews and never published.</p>
    <div class="list">${active.map(groupCard).join('') || '<p class="muted">No games in your groups since the start date yet.</p>'}</div>
    ${idle.length ? `<details class="checked"><summary>${plural(idle.length, 'opening')} with no games since ${pr.start}</summary><div class="list">${idle.map(groupCard).join('')}</div></details>` : ''}`;
}

const SITE = { chesscom: 'Chess.com', lichess: 'Lichess' } as const;

/** One line per site and format: rating at the start and now, performance since. */
function ratingsHtml(): string {
  const rt = openings!.progress?.ratings;
  if (!rt?.rows.length) return '';
  const row = (r: RatingRow) => {
    const perf = r.games === 0 ? 'no games since the start'
      : r.enough && r.perf !== undefined
        ? `performance <b>${r.perf}</b> (95%: ${r.lo} to ${r.hi}) from ${plural(r.games, 'game')}, ${r.w}–${r.d}–${r.l}, average opponent ${r.opp_avg}`
        : `${plural(r.games, 'game')} since, ${r.w}–${r.d}–${r.l} · not enough games yet (${rt.min_games} needed)`;
    return `<div class="item"><div class="top"><span class="name">${SITE[r.site]} ${r.tc}</span>
      <span class="num">${r.start ?? '–'} → ${r.now}</span></div><div class="sub">${perf}</div></div>`;
  };
  return `<div class="ratings"><p class="muted small">Rated games only. Left: your rating at the start date; right: your rating now, from your latest game (Lichess files store the rating before each game, so the last game's change isn't included).
    Performance rating: the rating at which the Elo formula expects your actual score against your actual opponents since the start; 95% interval from resampling whole games. Each site's own rating scale.</p>
    <div class="list">${rt.rows.map(row).join('')}</div></div>`;
}

function renderOpenings() {
  const o = openings!;
  const c = ui.color;
  const rows = o.groups[c].map((g) => ({ g, r: ui.tc === 'all' ? (g as Rec) : g.tc[ui.tc] })).filter((x) => x.r.n > 0);
  const replies = o.replies.filter((r) => r.color === c).slice(0, 10);
  const errors = o.leaks.filter((l) => l.color === c && l.kind === 'error');
  const reps = o.leaks.filter((l) => l.color === c && l.kind === 'repertoire');
  const leakItem = (l: Leak) => `
    <button class="item" data-node="${l.node}">
      <div class="top"><span class="name">${esc(l.path || 'Start')}…</span><span class="num">−${l.drop.toFixed(1)} Win%</span></div>
      <div class="sub">${esc(l.name ?? '')} · reached in ${l.reached} games${l.card ? ' · <b>in your review deck</b>' : ''}</div>
      <div class="pair">
        <div>Your move <b>${esc(l.move_san)}</b><br>${recText(l.mine)}</div>
        <div>Engine’s move <b>${esc(l.best_san)}</b><br>${recText(l.best_rec)}</div>
      </div>
    </button>`;
  const tcRows = [...rows].sort((a, b) => b.r.n - a.r.n);
  const BIG = 30;
  const scored = rows.filter((x) => x.r.n >= BIG && x.r.score !== null).sort((a, b) => b.r.score! - a.r.score!);
  // One per position: the costliest error move there.
  const topErrors = [...errors].sort((a, b) => b.total - a.total).filter((l, i, xs) => xs.findIndex((x) => x.node === l.node) === i).slice(0, 3);
  const side = c === 'white' ? 'White' : 'Black';
  const allSel: DrillSel = { kind: 'opening', color: c, name: null };
  const ready = ctx.train?.drillCount(allSel) ?? 0;
  const perOpening = ctx.train ? o.groups[c].map((g) => ({ g, n: ctx.train!.drillCount({ kind: 'opening', color: c, name: g.name }) }))
    .filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 15) : [];
  const li = (label: string, x?: { g: Group; r: Rec }) => (x ? `<li>${label}: <b>${esc(x.g.name)}</b> · ${pct(x.r.score)} in ${plural(x.r.n, 'game')}</li>` : '');
  frame('Openings', `
    ${seg('o-color', [['white', 'As White'], ['black', 'As Black']], c)}
    ${seg('o-tc', [['all', 'All'], ['bullet', 'Bullet'], ['blitz', 'Blitz'], ['rapid', 'Rapid']], ui.tc, true)}
    <div class="fact key"><h4>Key points as ${side}</h4>
      <ul class="short">
        ${li('Most played', tcRows[0])}
        ${scored.length > 1 ? li('Highest score', scored[0]) + li('Lowest score', scored[scored.length - 1]) : ''}
        <li>${errors.length ? `<b>${plural(errors.length, 'opening error')}</b> you keep repeating (a move that loses ${o.rules.leak_error_drop}+ Win%).` : 'No repeated opening errors.'}</li>
      </ul>
      ${scored.length > 1 ? `<p class="samp">Highest and lowest: of your openings with ${BIG}+ games here. Scores are not adjusted for opponents’ ratings and not tested against each other.</p>` : ''}
    </div>
    ${topErrors.length ? `<div class="fact"><h4>Fix first</h4>
      <div class="list">${topErrors.map((l) => `<button class="item" data-node="${l.node}">
        <div class="top"><span class="name">${esc(l.path || 'Start')}…</span><span class="num">−${l.drop.toFixed(1)} Win%</span></div>
        <div class="sub">You play <b>${esc(l.move_san)}</b> (${l.played}×). Stockfish plays <b>${esc(l.best_san)}</b>.</div></button>`).join('')}</div>
      <p class="samp">The positions where your opening errors cost the most in total (Win% lost × times played). Tap one to see the position.</p></div>` : ''}
    ${ctx.train ? `<div class="buttons drill"><button id="o-drill" class="secondary"${ready ? '' : ' disabled'}>${ready ? `Drill opening mistakes as ${side}: ${plural(Math.min(ready, 10), 'card')}${ready > 10 ? ` of ${ready}` : ''}` : `No opening cards left as ${side} right now`}</button></div>` : ''}
    ${perOpening.length ? sec('o-drills', 'Drill one opening', `<div class="list">${perOpening.map((x, i) => `<button class="item" data-odrill="${i}">
        <div class="top"><span class="name">${esc(x.g.name)}</span><span class="num">${plural(x.n, 'card')} ›</span></div></button>`).join('')}</div>
      <p class="muted small">Cards from your mistakes in the first 15 moves of that opening, and its repeated opening errors. A drill takes the place of your current set; cards left in that set come back later. Reviews first, then your newest games. All time controls.</p>`, `${perOpening.length} with cards`) : ''}
    ${o.progress ? sec('o-progress', `Progress by opening since ${o.progress.start}`, progressHtml(c)) : ''}
    ${sec('o-rep', 'Repertoire', `<p class="muted small">Grouped by variation (${o.rules.group_min_games}+ games), smaller lines pooled under their family. Score = (wins + ½ draws) / games.</p>
    <div class="list">${rows.map(({ g, r }, i) => `
      <button class="item" data-group="${i}">
        <div class="top"><span class="name">${esc(g.name)}</span><span class="num">${pct(r.score)}</span></div>
        <div class="sub">${r.n} games · ${wdl(r)}${g.trend ? ' · trend' : ''}</div>
      </button>`).join('')}</div>`, plural(rows.length, 'opening'))}
    ${sec('o-replies', 'What opponents play against you', `<div class="list">${replies.map((r) => `
      <button class="item" data-node="${r.to ?? r.node}">
        <div class="top"><span class="name">${esc(r.after)} <b>${esc(r.reply)}</b></span><span class="num">${pct(r.score)}</span></div>
        <div class="sub">${r.n} of ${r.of} games (${Math.round((100 * r.n) / r.of)}%) · your W–D–L ${wdl(r)}</div>
      </button>`).join('')}</div>`)}
    ${sec('o-errors', 'Opening errors', `<p class="muted small">Positions you reached at least 3 times where a move you played twice or more loses ${o.rules.leak_error_drop} Win% or more, by Stockfish's position search. These become review cards.</p>
    <div class="list">${errors.map(leakItem).join('') || '<p class="muted">None.</p>'}</div>`, `${errors.length} · ${o.rules.leak_error_drop}+ Win%`)}
    ${sec('o-choices', 'Repertoire choices', `<p class="muted small">Same rule, losing ${o.rules.leak_min_drop} to ${o.rules.leak_error_drop} Win%: moves Stockfish rates a little worse. No cards; your results with each move side by side.</p>
    <div class="list">${reps.map(leakItem).join('') || '<p class="muted">None.</p>'}</div>`, `${reps.length} · ${o.rules.leak_min_drop}–${o.rules.leak_error_drop} Win%`)}`);
  const body = $('#page-body');
  wireSecs();
  body.querySelectorAll<HTMLButtonElement>('#o-color button').forEach((b) => b.addEventListener('click', () => { ui.color = b.dataset.v as Color; renderOpenings(); }));
  body.querySelectorAll<HTMLButtonElement>('#o-tc button').forEach((b) => b.addEventListener('click', () => { ui.tc = b.dataset.v as TC; renderOpenings(); }));
  body.querySelectorAll<HTMLButtonElement>('[data-group]').forEach((b) => b.addEventListener('click', () =>
    go(() => showGroup(rows[Number(b.dataset.group)].g), renderOpenings)));
  body.querySelectorAll<HTMLButtonElement>('[data-node]').forEach((b) => b.addEventListener('click', () =>
    go(() => showNode(b.dataset.node!), renderOpenings)));
  body.querySelector('#o-drill')?.addEventListener('click', () => ctx.train!.drillStart(allSel));
  body.querySelectorAll<HTMLButtonElement>('[data-odrill]').forEach((b) => b.addEventListener('click', () =>
    ctx.train!.drillStart({ kind: 'opening', color: c, name: perOpening[Number(b.dataset.odrill)].g.name })));
}

function trendSvg(t: Trend[]): string {
  const W = 320, H = 130, top = 10, bottom = 100, left = 30, right = 10;
  const m = Math.max(10, ...t.map((b) => Math.max(Math.abs(b.lo), Math.abs(b.hi))));
  const y = (v: number) => top + ((m - v) / (2 * m)) * (bottom - top);
  const step = (W - left - right) / t.length;
  const x = (i: number) => left + step * (i + 0.5);
  const fmt = (d: string) => d.slice(5).replace('-', '/');
  return `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="Rating-adjusted score per block of games">
    <line x1="${left}" x2="${W - right}" y1="${y(0)}" y2="${y(0)}" stroke="#777" stroke-dasharray="3 3"/>
    <text x="${left - 4}" y="${y(m) + 4}" fill="#a9a59f" font-size="10" text-anchor="end">+${Math.round(m)}</text>
    <text x="${left - 4}" y="${y(0) + 4}" fill="#a9a59f" font-size="10" text-anchor="end">0</text>
    <text x="${left - 4}" y="${y(-m) + 4}" fill="#a9a59f" font-size="10" text-anchor="end">−${Math.round(m)}</text>
    ${t.map((b, i) => `
      <line x1="${x(i)}" x2="${x(i)}" y1="${y(b.hi)}" y2="${y(b.lo)}" stroke="#8fb3e0" stroke-width="2"/>
      <circle cx="${x(i)}" cy="${y(b.diff)}" r="4" fill="${b.diff >= 0 ? '#7fbf4d' : '#ef6b61'}"/>
      <text x="${x(i)}" y="${bottom + 14}" fill="#a9a59f" font-size="9" text-anchor="middle">${fmt(b.to)}</text>`).join('')}
  </svg>`;
}

function showGroup(g: Group) {
  const o = openings!;
  const tcs = (['bullet', 'blitz', 'rapid'] as const).filter((t) => g.tc[t].n);
  frame(g.name, `
    <div class="item"><div class="top"><span class="name">All games</span><span class="num">${pct(g.score)}</span></div>
      <div class="sub">${g.n} games · ${wdl(g)}${g.eco ? ` · ECO ${esc(g.eco)}` : ''}</div></div>
    <div class="pair">${tcs.map((t) => `<div>${t[0].toUpperCase() + t.slice(1)}<br><b>${pct(g.tc[t].score)}</b> · ${g.tc[t].n} games · ${wdl(g.tc[t])}</div>`).join('')}</div>
    ${g.trend ? `
      <h3>Score against your rating over time</h3>
      <p class="muted small">Your score minus the score expected from the two ratings (Elo formula), in points, per block of ${o.rules.trend_block} games, oldest first. Dots above 0: better than your rating predicts. Bars: 95% interval; a block's result is only clear when its bar doesn't cross 0.</p>
      ${trendSvg(g.trend)}
      <div class="list">${g.trend.map((b) => `<div class="item"><div class="top"><span class="name">${b.from} → ${b.to}</span><span class="num">${b.diff >= 0 ? '+' : '−'}${Math.abs(b.diff).toFixed(1)}</span></div>
        <div class="sub">${b.games} games · scored ${b.score}% vs ${b.expected}% expected · interval ${b.lo >= 0 ? '+' : '−'}${Math.abs(b.lo).toFixed(1)} to ${b.hi >= 0 ? '+' : '−'}${Math.abs(b.hi).toFixed(1)}</div></div>`).join('')}</div>`
      : `<p class="muted small">The score over time appears from 60 games (this group has ${g.n}).</p>`}
    <div class="buttons"><button id="g-explore" class="primary">Explore the moves</button></div>`);
  $('#g-explore').addEventListener('click', () => {
    const key = g.node && o.nodes[g.node] ? g.node : o.start[ui.color];
    go(() => showNode(key), () => showGroup(g));
  });
}

function showNode(key: string) {
  const o = openings!;
  const n = o.nodes[key];
  if (!n) { frame('Openings', '<p>That position isn’t in the tree.</p>'); return; }
  const turn = n.fen.split(' ')[1] === 'w' ? 'White' : 'Black';
  const mv = (u: string) => n.moves.find((m) => m.u === u);
  const boxes = n.compare ? [
    ['Your usual move', mv(n.compare.usual)],
    ['Better-scoring, also played', n.compare.alt ? mv(n.compare.alt) : undefined],
    ['Engine’s move, also played', n.compare.engine ? mv(n.compare.engine) : undefined],
  ].filter((x): x is [string, NodeMove] => !!x[1]) : [];
  const behind = (m: NodeMove) => (m.behind === undefined ? '' : m.behind < 0.05 ? ' · engine’s best' : ` · −${m.behind.toFixed(1)} Win%`);
  frame(n.name ?? 'Openings', `
    <div class="mini-board" id="mini"></div>
    <p class="small"><b>${esc(n.path || 'Start position')}</b></p>
    <p class="muted small">${turn} to move (${n.me ? 'you' : 'your opponent'}) · reached in ${n.games} of your games as ${n.color}</p>
    ${boxes.length > 1 ? `
      <h3>Your results side by side</h3>
      <div class="pair">${boxes.map(([label, m]) => `<div>${label} <b>${esc(m.s)}</b><br>${recText(m)}${behind(m)}</div>`).join('')}</div>` : ''}
    ${n.engine ? `
      <h3>Stockfish’s top moves</h3>
      <p class="small">${n.engine.map((e, i) => `${esc(e.s)} ${i === 0 ? `(best, ${esc(e.eval)})` : `(−${e.behind.toFixed(1)} Win%)`}`).join(' · ')}</p>
      <p class="muted small">Position search, 5M nodes, 5 lines. Win% behind the best move.</p>` : ''}
    <h3>Moves played here</h3>
    <div class="list tree-moves">${n.moves.map((m) => `
      <button class="item" ${m.to ? `data-to="${m.to}"` : 'disabled'}>
        <span class="mv-san">${esc(m.s)}</span>
        <span class="sub">${m.n} game${m.n === 1 ? '' : 's'} · ${wdl(m)}${behind(m)}</span>
        <span class="num">${pct(m.score)}${m.to ? ' ›' : ''}</span>
      </button>`).join('')}</div>
    <p class="muted small">Your results after each move. Moves leading to positions reached fewer than 3 times can’t be opened.</p>`);
  Chessground($('#mini'), {
    fen: n.fen, orientation: n.color, viewOnly: true, coordinates: false,
    animation: { enabled: false }, drawable: { enabled: false, visible: true },
  });
  $('#page-body').querySelectorAll<HTMLButtonElement>('[data-to]').forEach((b) => b.addEventListener('click', () =>
    go(() => showNode(b.dataset.to!), () => showNode(key))));
}

// ---------------------------------------------------------------- Insights

function tableHtml(t: InsightTable): string {
  return `<p class="tt">${esc(t.title)}</p><table><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

async function showInsights() {
  frame('Insights', '<p class="muted">Loading…</p>');
  let f: InsightsFile;
  try {
    f = await load<InsightsFile>('data/insights.json');
  } catch {
    frame('Insights', '<p>The insights file isn’t available offline yet. Open this screen once while online.</p>');
    return;
  }
  const fact = (l: InsightLine) => `
    <div class="fact" data-insight="${esc(l.id)}">
      <h4>${esc(l.title)}</h4>
      <p class="stat">${esc(l.stat)}</p>
      ${(l.tables ?? []).map(tableHtml).join('')}
      <p class="samp">Based on ${esc(l.sample)}.</p>
      ${l.detail ? `<p class="det">${esc(l.detail)}</p>` : ''}
      ${l.tip && l.status === 'shown' ? `<div class="tip"><span class="tl">Tip · general advice, not computed from your games</span>${esc(l.tip)}</div>` : ''}
    </div>`;
  const shown = f.lines.filter((l) => l.status === 'shown');
  const checked = f.lines.filter((l) => l.status === 'checked');
  const t = f.thresholds;
  const r = f.read;
  const titleOf = (id: string) => shown.find((l) => l.id === id)?.title;
  const points = (ps: ReadPoint[]) => `<ul>${ps.map((p) => `<li>${esc(p.text)}${titleOf(p.insight)
    ? `<button class="from" data-from="${esc(p.insight)}">See the numbers: ${esc(titleOf(p.insight)!)} ↓</button>` : ''}</li>`).join('')}</ul>`;
  const readHtml = r ? `<h3>Coach’s read</h3>
    <div class="fact read">
      <p class="stat">${esc(r.summary)}</p>
      ${r.stands_out.length ? `<p class="tt">What stands out</p>${points(r.stands_out)}` : ''}
      ${r.try_next.length ? `<p class="tt">Try in your next games</p>${points(r.try_next)}` : ''}
      <p class="samp">Written by AI (Claude) on ${new Date(r.at * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} from the insights below, as they stood after ${r.games.toLocaleString()} games. It is rewritten at most once a day, so a number can be slightly behind. Every number in it was checked against the insight it comes from before it was published.</p>
    </div>
    <h3>All insights</h3>` : '';
  frame('Insights', `
    ${readHtml}
    ${asideHtml(f.set_aside)}
    <p class="muted small">Every number is counted from your ${f.games.toLocaleString()} games and Stockfish's stored analysis, rebuilt each night.
      A line appears only with at least ${t.games} games, ${t.moves} moves or ${t.events} events behind it; a comparison only when ${esc(t.comparisons)}.
      Tips are fixed general advice, kept separate from the numbers.</p>
    ${shown.map(fact).join('')}
    <h3>Training</h3>
    <div id="training"><p class="muted">Counting your reviews…</p></div>
    ${checked.length ? `<details class="checked"><summary>Checked, no clear pattern (${checked.length})</summary>${checked.map(fact).join('')}</details>` : ''}`);
  $('#page-body').querySelectorAll<HTMLButtonElement>('[data-from]').forEach((b) => b.addEventListener('click', () =>
    $('#page-body').querySelector(`[data-insight="${b.dataset.from}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })));
  $('#training').innerHTML = await trainingHtml();
}

/** First-try rate per week and most repeated habits, from this device's log. */
async function trainingHtml(): Promise<string> {
  const evs = await allEvents(ctx.db);
  const firsts: { day: string; right: boolean }[] = [];
  const seenV1 = new Set<string>();
  for (const e of [...evs].sort((a, b) => a.ts.localeCompare(b.ts))) {
    if (e.v === 2 && e.sched && e.rating !== undefined) firsts.push({ day: e.day, right: e.rating >= 3 });
    if (e.v === 1) {
      const day = dayKey(new Date(e.ts));
      const k = `${e.card_id}|${day}`;
      if (!seenV1.has(k)) { seenV1.add(k); firsts.push({ day, right: e.correct }); }
    }
  }
  const days = new Set(firsts.map((f) => f.day));
  const parts: string[] = [];
  if (firsts.length >= 100 && days.size >= 14) {
    const weeks = new Map<string, { n: number; r: number }>();
    for (const f of firsts) {
      const d = new Date(`${f.day}T12:00:00`);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
      const k = d.toISOString().slice(0, 10);
      const w = weeks.get(k) ?? { n: 0, r: 0 };
      w.n++; w.r += f.right ? 1 : 0;
      weeks.set(k, w);
    }
    const rows = [...weeks].filter(([, w]) => w.n >= 20).sort();
    parts.push(`<div class="fact"><h4>First-try rate by week</h4><p class="stat">${rows.map(([k, w]) => `Week of ${k}: ${Math.round((100 * w.r) / w.n)}% (${w.r}/${w.n})`).join('; ')}.</p>
      <p class="samp">Based on ${firsts.length} first answers over ${days.size} study days (weeks with at least 20 shown).</p></div>`);
  } else {
    parts.push(`<p class="muted small">First-try rate over time appears from 100 first answers over 14 study days. So far: ${firsts.length} first answers over ${days.size} study day${days.size === 1 ? '' : 's'}.</p>`);
  }
  const habit = new Map<string, Map<string, number>>();
  for (const e of evs) {
    if (e.v === 2 && e.kind === 'move' && e.habit && e.move_played) {
      const m = habit.get(e.card_id) ?? new Map<string, number>();
      m.set(e.move_played, (m.get(e.move_played) ?? 0) + 1);
      habit.set(e.card_id, m);
    }
  }
  const repeated = [...habit].map(([id, m]) => ({ id, total: [...m.values()].reduce((a, b) => a + b, 0), m }))
    .filter((h) => h.total >= 2).sort((a, b) => b.total - a.total);
  if (repeated.length >= 5) {
    parts.push(`<div class="fact"><h4>Most repeated habits</h4><p class="stat">${repeated.slice(0, 5).map((h) => {
      const c = ctx.byId.get(h.id);
      const [mv, n] = [...h.m].sort((a, b) => b[1] - a[1])[0];
      return c ? `${esc(sanOf(c.fen, mv))} again ${n}× (from your ${esc(c.occ[0].tc)} game, ${esc(c.occ[0].at)})` : `${n}× on a card no longer in the deck`;
    }).join('; ')}.</p><p class="samp">Showings where your wrong move was the move from your game. ${repeated.length} cards with 2 or more.</p></div>`);
  } else {
    parts.push(`<p class="muted small">Repeated habits appear when 5 cards have 2 or more habit showings. So far: ${repeated.length}.</p>`);
  }
  return parts.join('');
}

// ---------------------------------------------------------------- Progress

let progressTc: TcProgress['tc'] | null = null;

async function showProgress() {
  frame('Progress', '<p class="muted">Loading…</p>');
  let f: InsightsFile;
  try {
    [f, openings] = await Promise.all([load<InsightsFile>('data/insights.json'), openings ?? load<OpeningsFile>('data/openings.json')]);
  } catch {
    frame('Progress', '<p>The progress files aren’t available offline yet. Open this screen once while online.</p>');
    return;
  }
  const p = f.progress;
  if (!p) {
    frame('Progress', '<p>Progress numbers arrive with tonight’s rebuild.</p>');
    return;
  }
  progressTc ??= defaultTc(p);
  const trained = trainedInGames(ctx.byId.values(), firstTrained(await allEvents(ctx.db)));
  freshLine = (await ctx.fresh?.line()) ?? '';
  canAsk = (await ctx.fresh?.canAsk()) ?? false;
  renderProgress(p, trained);
}

function verdictBadge(c: Cmp): string {
  return `<span class="badge v-${c.verdict}">${VERDICT[c.verdict]}</span>`;
}

function arrowHtml(c: Cmp, big = false): string {
  const a = arrow(c);
  return `<span class="arw v-${c.verdict}${big ? ' big' : ''}" role="img" aria-label="${a.label}">${a.glyph}</span>`;
}

let freshLine = '';
let canAsk = false;

/** The Refresh box (2.7.1), shared by Progress and Today. */
function freshBoxHtml(): string {
  return ctx.fresh ? `<div class="refresh">
      <p class="small" id="p-fresh">${freshLine}</p>
      <div class="buttons"><button id="p-refresh" class="secondary">${canAsk ? 'Refresh: check for new games now' : 'Set up Refresh'}</button></div>
      ${canAsk ? '' : '<p class="muted small">Refresh needs a one-time token so the app may ask GitHub to check for new games. Without it, new games arrive a few times a day.</p>'}
    </div>` : '';
}

function wireFreshBox() {
  document.querySelector<HTMLButtonElement>('#p-refresh')?.addEventListener('click', async (e) => {
    const f = ctx.fresh!;
    const b = e.currentTarget as HTMLButtonElement; // read before the first await (it is null afterwards)
    if (!(await f.canAsk())) return f.openSettings();
    b.disabled = true;
    $('#p-fresh').textContent = 'Asking GitHub…';
    const msg = await f.ask();
    $('#p-fresh').innerHTML = msg ? esc(msg) : (freshLine = await f.line());
    b.disabled = false;
  });
}

function renderProgress(p: ProgressData, trained: ReturnType<typeof trainedInGames>) {
  const t = p.tcs.find((x) => x.tc === progressTc) ?? p.tcs[0];
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  const all = [...t.measures, ...t.stages, ...t.types];
  const count = (s: { x: number; n: number; games: number }, m: { x: string; n: string }, id: string) =>
    id === 'lost' || id === 'vs_rating' ? `${plural(s.n, m.n === 'moves' ? 'move' : 'rated game')}${id === 'lost' ? `, ${plural(s.games, 'game')}` : ''}`
      : `${s.x.toLocaleString()} ${m.x} in ${s.n.toLocaleString()} ${m.n}${m.n === 'moves' ? `, ${plural(s.games, 'game')}` : ''}`;
  const measure = (c: Cmp) => {
    const m = MEASURES[c.id];
    const nd = c.id === 'lost' ? 2 : 1;
    const pc = c.id === 'converted' || c.id === 'lost_on_time' ? '%' : '';
    const change = changeText(c, nd);
    const val = (v: number | null) => (c.id === 'vs_rating' && v !== null ? signed(v, nd) : fmt(v, nd)) + pc;
    return `<div class="fact pm">
      <h4>${m.title} ${verdictBadge(c)}</h4>
      <div class="pmrow">${arrowHtml(c, true)}
        <p class="big2"><span class="lab">before</span> ${val(c.before.v)} <span class="lab">since</span> <b>${c.since.n ? val(c.since.v) : '–'}</b></p></div>
      <p class="samp">Before: ${count(c.before, m, c.id)}. Since: ${c.since.n ? count(c.since, m, c.id) : 'no games'}.</p>
      ${change ? `<p class="samp">Change ${change}.</p>` : ''}
      <p class="det">${m.what}</p>
    </div>`;
  };
  const cmpRow = (name: string, c: Cmp) => `<tr><td>${esc(name)}</td>
    <td>${fmt(c.before.v)}<span class="k"> (${c.before.x.toLocaleString()}/${c.before.n.toLocaleString()})</span></td>
    <td>${fmt(c.since.v)}<span class="k"> (${c.since.x.toLocaleString()}/${c.since.n.toLocaleString()})</span></td>
    <td class="v-${c.verdict}">${arrowHtml(c)} ${c.verdict === 'few' ? 'too few' : VERDICT[c.verdict].toLowerCase()}${c.diff !== undefined && c.verdict !== 'few' ? `<span class="k"> ${changeText(c).replace('95% interval ', '')}</span>` : ''}</td></tr>`;
  const reach = (r: Reach) => (r.n ? `right move ${r.right}, old move ${r.old}, another move ${r.other} of ${plural(r.n, 'game')}` : 'not reached');
  const share = (r: Reach) => (r.n >= p.min.events ? ` (${Math.round((100 * r.right) / r.n)}% right)` : '');
  const trainedHtml = trained.cards === 0
    ? `<p class="muted small">Nothing to show yet: none of the cards you’ve trained has a position that came up in more than one of your games.</p>`
    : `<div class="fact">
        <p class="stat">After you first trained them, these positions came up in <b>${plural(trained.after.n, 'game')}</b>${trained.after.n ? `: ${reach(trained.after).replace(/ of .*/, '')}${share(trained.after)}` : ''}.</p>
        <p class="samp">The same positions before you trained them: ${reach(trained.before)}${share(trained.before)}.</p>
        <p class="det">${plural(trained.cards, 'trained card')} with a position that came up in more than one game. Right move: the card’s answer (for opening cards, any move within 2 Win% of the best). Old move: a move you lost with there before.
          These positions became cards because you got them wrong, so the “before” share is low by its nature; the number to watch is the share right after training. A percentage is shown from ${p.min.events} games.</p>
        ${trained.rows.length ? `<details><summary class="sub">${plural(trained.rows.length, 'card')} reached again after training</summary><div class="list">${trained.rows.slice(0, 30).map((r) => `
          <div class="item"><div class="top"><span class="name">${cap(r.card.color)} · move ${r.card.game.move_number}: ${esc(sanOf(r.card.fen, r.card.solution))} <span class="k">instead of ${esc(sanOf(r.card.fen, r.card.game.move))}</span></span>
            <span class="num">${r.after.right}/${r.after.n}</span></div>
            <div class="sub">After (trained ${r.first}): ${reach(r.after)}</div><div class="sub">Before: ${reach(r.before)}</div></div>`).join('')}</div></details>` : ''}
      </div>`;
  const monthRow = (m: TcProgress['months'][number]) => `<tr><td>${m.month}</td><td>${m.games}</td>
    <td>${m.enough ? fmt(m.blunders) : 'too few'}</td><td>${m.enough ? fmt(m.lost, 2) : ''}</td><td>${m.enough && m.vs_rating !== null ? (m.vs_rating > 0 ? '+' : m.vs_rating < 0 ? '−' : '') + Math.abs(m.vs_rating).toFixed(1) : ''}</td></tr>`;
  const valOf = (c: Cmp, v: number | null) => {
    if (!MEASURES[c.id]) return fmt(v);
    const nd = c.id === 'lost' ? 2 : 1;
    return (c.id === 'vs_rating' && v !== null ? signed(v, nd) : fmt(v, nd)) + (c.id === 'converted' || c.id === 'lost_on_time' ? '%' : '');
  };
  const nameOf = (c: Cmp) => MEASURES[c.id]?.title ?? (t.stages.includes(c) ? `Blunders per 100 moves, moves ${c.id.replace('-', '–')}` : `${esc(TYPE_NAMES[c.id] ?? c.id)}, per 100 games`);
  const keyList = (v: 'better' | 'worse') => {
    const xs = all.filter((c) => c.verdict === v);
    return xs.length ? `<p class="tt"><span class="badge v-${v}">${xs.length} clearly ${v}</span></p>
      <ul class="short">${xs.map((c) => `<li>${arrowHtml(c)} ${nameOf(c)}: ${valOf(c, c.before.v)} → <b>${valOf(c, c.since.v)}</b></li>`).join('')}</ul>` : '';
  };
  const nOf = (v: Cmp['verdict']) => all.filter((c) => c.verdict === v).length;
  const rt = openings?.progress?.ratings;
  const legend = `<p class="legend"><span><span class="arw v-better">↓</span><span class="arw v-better">↑</span> clearly better</span>
      <span><span class="arw v-worse">↓</span><span class="arw v-worse">↑</span> clearly worse</span>
      <span><span class="arw v-unclear">→</span> no clear change</span><span><span class="arw v-few">–</span> not enough games</span></p>
    <p class="muted small">An arrow points the way the number moved; the colour says whether that is good. For blunders, down is good.
      “Better” or “worse” is said only when the 95% interval of the change leaves out zero (whole games resampled); with this many lines, about 1 in 20 does so by chance.
      Rebuilt from your new games and Stockfish’s stored analysis.</p>`;
  frame('Progress', `
    <p class="muted small">Games up to <b>${p.updated ?? '–'}</b> · ${plural(p.games_7d, 'game')} in the last 7 days · ${plural(p.games_since, 'game')} since you started training on ${p.start}.</p>
    ${asideHtml(p.set_aside)}
    ${p.tcs.length > 1 ? seg('p-tc', p.tcs.map((x) => [x.tc, `${cap(x.tc)} · ${x.since_games}`] as [string, string]), t.tc) : ''}
    <div class="fact key"><h4>${cap(t.tc)}: before and since ${p.start}</h4>
      <p class="samp first">${plural(t.before_games, 'game')} before, ${plural(t.since_games, 'game')} since.</p>
      ${t.enough ? `${keyList('better')}${keyList('worse')}
        ${nOf('better') + nOf('worse') === 0 ? '<p class="stat">Nothing has clearly changed yet.</p>' : ''}
        <p class="samp">${nOf('unclear')} with no clear change, ${nOf('few')} with too few games. Before → since.</p>`
      : `<p class="stat"><b>Comparisons start at ${p.min.games} games since the start</b> (${Math.max(0, p.min.games - t.since_games)} to go). Until then the counts are shown as they are, in the sections below.</p>`}
    </div>
    ${rt?.rows.length ? `<div class="fact"><h4>Ratings since ${p.start}</h4>
      <table><tbody>${rt.rows.map((r) => `<tr><td>${SITE[r.site]} ${r.tc}</td><td>${r.start ?? '–'} → <b>${r.now}</b></td><td>${plural(r.games, 'game')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${trained.cards && trained.after.n ? `<div class="fact"><h4>Trained positions, back in your games</h4>
      <p class="stat">They came up again in ${plural(trained.after.n, 'game')}: you played the right move in <b>${trained.after.right}</b>${share(trained.after)}.</p></div>` : ''}
    ${sec('p-measures', 'Each measure in detail', t.measures.map(measure).join(''), plural(t.measures.length, 'measure'))}
    ${sec('p-stages', 'Blunders by stage of the game', `<div class="fact">
      <table class="cmp"><thead><tr><th>Moves</th><th>Before</th><th>Since</th><th>Change</th></tr></thead><tbody>${t.stages.map((c) => cmpRow(c.id.replace('-', '–'), c)).join('')}</tbody></table>
      <p class="samp">Blunders per 100 moves (15+ Win% lost, positions in the balance). In brackets: blunders/moves. A stage is compared from ${p.min.moves} moves since the start.</p></div>`)}
    ${sec('p-types', 'Kinds of blunder', `<div class="fact">
      <table class="cmp"><thead><tr><th>Kind</th><th>Before</th><th>Since</th><th>Change</th></tr></thead><tbody>${t.types.map((c) => cmpRow(TYPE_NAMES[c.id] ?? c.id, c)).join('')}</tbody></table>
      <p class="samp">Per 100 games. Deep-checked blunders carrying each tag (the same tags as on your cards; one blunder can carry several). In brackets: blunders/games.</p></div>`)}
    ${sec('p-time', 'Month by month, week by week', `<div class="fact"><h4>Month by month</h4>
      <table><thead><tr><th>Month</th><th>Games</th><th>Blunders /100 moves</th><th>Win% lost /move</th><th>Vs rating</th></tr></thead><tbody>${t.months.map(monthRow).join('')}</tbody></table>
      <p class="samp">The last ${t.months.length} months with ${t.tc} games. A month is filled in from ${p.min.games} games. No intervals here: single months move by chance.</p></div>
    ${t.weeks?.length ? `<div class="fact"><h4>Week by week</h4>
      <table><thead><tr><th>Week</th><th>Games</th><th>Blunders /100 moves</th><th>Win% lost /move</th><th>Vs rating</th></tr></thead><tbody>${t.weeks.map((w) => `<tr><td>${weekLabel(w.week)}</td><td>${w.games}</td>
        <td>${w.blunders !== null ? fmt(w.blunders) : w.games ? 'too few' : ''}</td><td>${w.lost !== null ? fmt(w.lost, 2) : ''}</td><td>${w.vs_rating !== null ? signed(w.vs_rating) : ''}</td></tr>`).join('')}</tbody></table>
      <p class="samp">The last ${t.weeks.length} weeks, Monday to Sunday; the newest week is still running. The two move columns are filled in from ${p.min.moves} moves that week, “Vs rating” from ${p.min.games} games. No intervals here: single weeks move by chance even more than months.</p></div>` : ''}`)}
    ${sec('p-ratings', 'Ratings and performance', ratingsHtml() || '<p class="muted small">No rated games yet.</p>')}
    ${sec('p-trained', 'Positions you trained, in your games', trainedHtml)}
    ${sec('p-open', 'By opening', `<div class="list"><button class="item" id="p-open"><div class="top"><span class="name">Progress by opening</span><span class="num">›</span></div>
      <div class="sub">Blunders in your first 15 moves, your leak positions and your cards, per opening, before and since.</div></button></div>`)}
    ${sec('p-how', 'How to read this', legend)}
    ${sec('p-refresh', 'Check for new games', freshBoxHtml())}`);
  const body = $('#page-body');
  wireSecs();
  body.querySelectorAll<HTMLButtonElement>('#p-tc button').forEach((b) => b.addEventListener('click', () => {
    progressTc = b.dataset.v as TcProgress['tc'];
    const y = body.scrollTop;
    renderProgress(p, trained);
    body.scrollTop = y;
  }));
  wireFreshBox();
  $('#p-open').addEventListener('click', () => { openSecs.add('o-progress'); go(showOpenings, () => renderProgress(p, trained)); });
}

// ---------------------------------------------------------------- Today (2.8.0)

let todayTc: DayTc['tc'] | null = null;

async function showToday() {
  frame('Today', '<p class="muted">Loading…</p>');
  let f: InsightsFile;
  try {
    f = await load<InsightsFile>('data/insights.json');
  } catch {
    frame('Today', '<p>The numbers aren’t available offline yet. Open this screen once while online.</p>');
    return;
  }
  freshLine = (await ctx.fresh?.line()) ?? '';
  canAsk = (await ctx.fresh?.canAsk()) ?? false;
  if (!f.day || !f.day.tcs.length) {
    frame('Today', `<p>The day’s numbers arrive with the next rebuild.</p>${freshBoxHtml()}`);
    wireFreshBox();
    return;
  }
  if (!f.day.tcs.some((t) => t.tc === todayTc)) todayTc = defaultDayTc(f.day);
  renderToday(f.day);
}

/** One blunder with its board, shared by Today and Endgames. `when`: the game's date or time. */
function momentCard(m: Moment, id: string, prefix = '', when = `game ended ${hm(m.t)}`): string {
  return `<div class="fact moment">
    <h4>${prefix}${esc(momentTitle(m))}</h4>
    <div class="mini-board small edged" id="${id}"></div>
    ${m.happened ? `<p class="stat say"><span class="lab">What happened</span>${esc(m.happened)}</p>` : ''}
    <p class="stat say"><span class="lab">Stockfish’s move</span><b>${esc(m.line[0] ?? sanOf(m.fen, m.best))}</b>${m.better ? `. ${esc(m.better)}` : ''}</p>
    ${m.line.length > 1 ? `<p class="samp">Stockfish’s line: ${esc(m.line.join(' '))}</p>` : ''}
    ${m.reply?.length ? `<p class="samp">Stockfish’s reply to ${esc(m.played_san)}: ${esc(m.reply[0])}</p>` : ''}
    <p class="samp">Win% ${m.wb} → ${m.wa} · ${m.tags.length ? `${esc(tagNames(m.tags))} · ` : ''}${m.clk === null ? '' : `${m.clk < 10 ? m.clk.toFixed(1) : Math.round(m.clk)} s on your clock · `}${when} · <a href="${esc(m.url)}" target="_blank" rel="noopener">open the game</a></p>
  </div>`;
}

function drawMoments(list: { id: string; m: Moment }[]) {
  list.forEach(({ id, m }) => Chessground($(`#${id}`), {
    fen: m.fen, orientation: m.color, viewOnly: true, coordinates: true, animation: { enabled: false },
    drawable: { enabled: false, visible: true, brushes: BRUSHES, autoShapes: blunderArrows(m) },
  }));
}

function renderToday(d: DayData) {
  const t = d.tcs.find((x) => x.tc === todayTc) ?? d.tcs[0];
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  const isToday = d.date === localIso(new Date());
  const pc = (r: XN) => (rate(r) === null ? '–' : `${Math.round(rate(r)!)}%`);
  const cell = (r: XN, share: boolean) => `${share ? pc(r) : rateText(r)}<span class="k"> (${r.x.toLocaleString()}/${r.n.toLocaleString()})</span>`;
  const row = (name: string, r: DayRow, share = false) => `<tr><td>${esc(name)}</td><td>${cell(r.day, share)}</td><td>${cell(r.prev, share)}</td></tr>`;
  const head = `<thead><tr><th></th><th>${isToday ? 'Today' : 'This day'}</th><th>${d.compare_days} days before</th></tr></thead>`;
  const sgn = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`;
  const drill = ctx.train?.count(d.from) ?? 0;
  const work = workOn(t, d.rules);
  const shown = new Set(work.map((w) => w.text));
  const moreTips = t.tips.filter((p) => !shown.has(p.text));
  // 2.11.0: boards under each point of the AI read, for the blunders that point names.
  const readMs = d.read ? readMoments(d) : [];
  const readBoards: { id: string; m: DayTc['moments'][number] }[] = [];
  const paired = (text: string, key: string) => {
    const ms = blunderRefs(text).filter((n) => readMs[n - 1]);
    if (!ms.length) return '';
    return `<div class="read-boards">${ms.map((n) => {
      const m = readMs[n - 1];
      const id = `rb-${key}-${n}`;
      readBoards.push({ id, m });
      return `<figure><figcaption><b>Blunder ${n}</b> · move ${m.move}</figcaption><div class="mini-board edged" id="${id}"></div>
        <p class="samp"><span class="a-mine">You: ${esc(m.played_san)}</span>${m.reply?.length ? `<br><span class="a-reply">Then: ${esc(m.reply[0])}</span>` : ''}<br><span class="a-best">Stockfish: ${esc(m.line[0] ?? sanOf(m.fen, m.best))}</span></p></figure>`;
    }).join('')}</div>`;
  };
  const readList = (items: string[], key: string) => `<ul>${items.map((x, i) => `<li>${esc(x)}${paired(x, `${key}${i}`)}</li>`).join('')}</ul>`;
  const moment = (m: Moment, i: number) => momentCard(m, `mo-${i}`, readMs.length && readMs === t.moments ? `Blunder ${i + 1} · ` : '');
  const rowOf = (id: string) => t.rows.find((r) => r.id === id);
  const bl = rowOf('blunders'), cv = rowOf('converted'), lt = rowOf('lost_on_time');
  const next = d.read?.try_next.length ? d.read.try_next : work.map((w) => w.text);
  const readHtml = d.read ? `<div class="fact read">
      <p class="stat">${esc(d.read.summary)}</p>${paired(d.read.summary, 's')}
      ${d.read.stands_out.length ? `<p class="tt">What stands out</p>${readList(d.read.stands_out, 'o')}` : ''}
      ${d.read.try_next.length ? `<p class="tt">Try in your next games</p>${readList(d.read.try_next, 'n')}` : ''}
      ${readBoards.length ? `<p class="samp">Boards: the position before your move, from your side. ${ARROW_KEY} The boards are your stored games, not drawn by AI.</p>` : ''}
      <p class="samp">Written by AI (Claude) at ${hm(d.read.at)} from the numbers and Stockfish lines on this screen. It was not shown the positions. Every move and number in it was checked against this screen’s data before it was published.</p>
    </div>` : '';
  const advice = [...work.map((w) => ({ text: w.text, why: w.why })), ...moreTips.map((p) => ({ text: p.text, why: tipWhy(p.id, t, d.rules) }))];
  frame('Today', `
    <p class="muted small">${isToday ? '' : `No games from today are in the app yet. This is your latest day with games.<br>`}<b>${dayLabel(d.date)}</b> · games that ended ${hm(d.from)} to ${hm(d.to)}.</p>
    ${d.set_aside ? `<p class="aside"><b>Day set aside.</b> These games are left out of Progress, Insights, Patterns and Endgames, and out of the days that later days are compared with. Their mistakes still become cards. No coach’s read is written for this day.</p>` : ''}
    ${d.tcs.length > 1 ? seg('d-tc', d.tcs.map((x) => [x.tc, `${cap(x.tc)} · ${x.games}`] as [string, string]), t.tc) : ''}
    <div class="fact key">
      <h4>${cap(t.tc)}: ${plural(t.games, 'game')}</h4>
      <p class="big2"><b>${t.w}</b> <span class="lab">won</span> <b>${t.l}</b> <span class="lab">lost</span>${t.d ? ` <b>${t.d}</b> <span class="lab">drawn</span>` : ''}</p>
      ${t.ratings.map((r) => `<p class="stat">${SITE_NAMES[r.site] ?? r.site} rating: ${r.start === null ? '' : `${r.start} → `}<b>${r.now}</b></p>`).join('')}
      <ul class="short">
        ${bl ? `<li>Blunders per 100 moves: <b>${rateText(bl.day)}</b> <span class="k">${rateText(bl.prev)} in the ${d.compare_days} days before</span></li>` : ''}
        ${cv && cv.day.n ? `<li>Winning games: won <b>${cv.day.x} of ${cv.day.n}</b>${lt ? `, lost ${lt.day.x} on time` : ''} <span class="k">${pc(cv.prev)} won before</span></li>` : ''}
      </ul>
      ${d.read ? `<p class="tt">Coach’s read</p><p class="stat">${esc(d.read.summary)}</p><p class="samp">Written by AI (Claude) from this day’s numbers.</p>` : ''}
    </div>
    ${next.length || ctx.train ? `<div class="fact"><h4>Do next</h4>
      ${next.length ? `<ol class="next">${next.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
      <p class="samp">${d.read?.try_next.length ? 'From the coach’s read (written by AI).' : 'Fixed tips, picked by the day’s counts.'}</p>` : ''}
      ${ctx.train ? `<div class="buttons drill"><button id="d-drill" class="secondary"${drill ? '' : ' disabled'}>${drill ? `Drill this day’s games: ${plural(Math.min(drill, 10), 'card')}${drill > 10 ? ` of ${drill}` : ''}` : 'No cards left to drill from this day'}</button></div>` : ''}
    </div>` : ''}
    ${d.read ? sec('t-read', 'Coach’s read in full', readHtml, readBoards.length ? `${plural(readBoards.length, 'board')}` : '') : ''}
    ${sec('t-swings', 'The biggest blunders, on the board', t.moments.length ? `<p class="muted small">The ${plural(t.moments.length, 'blunder')} that lost the most Win%, of ${t.deep_blunders} deep-checked that day (at most 2 per game). ${ARROW_KEY}</p>
      ${t.moments.map(moment).join('')}` : '<p class="muted small">No deep-checked blunders that day.</p>', plural(t.moments.length, 'board'))}
    ${t.patterns?.some((p) => p.x) ? sec('t-patterns', 'What the blunders have in common', `<div class="fact"><table class="cmp"><thead><tr><th></th><th>Blunders</th></tr></thead><tbody>${t.patterns.filter((p) => p.x).map((p) => `<tr><td>${esc(patternName(p))}</td><td>${p.x}<span class="k"> of ${t.deep_blunders}</span></td></tr>`).join('')}</tbody></table>
        <p class="samp">Counted over all ${t.deep_blunders} deep-checked blunders of the day by fixed rules, from Stockfish’s stored moves and the rules of the board. One blunder can fit several rows; many fit none. No text here is written by AI. All your games together: Menu → Patterns.</p></div>`) : ''}
    ${sec('t-numbers', 'The day in numbers', `<div class="fact"><h4>How the day went</h4>
      ${t.ratings.map((r) => `<p class="stat">${esc(ratingText(r))}</p>`).join('')}
      ${t.vs_expected.n ? `<p class="samp">Against the ratings: ${sgn(t.vs_expected.x)} games in ${plural(t.vs_expected.n, 'rated game')} (your score minus the score the two ratings predict).
        The ${d.compare_days} days before: ${sgn(t.prev_vs_expected.x)} in ${plural(t.prev_vs_expected.n, 'game')}.</p>` : ''}
      <table class="cmp">${head}<tbody>${t.rows.map((r) => row(DAY_ROWS[r.id]?.title ?? r.id, r, r.id !== 'blunders')).join('')}</tbody></table>
      <p class="samp">${Object.values(DAY_ROWS).map((r) => `${r.title}: ${r.what}`).join(' ')}</p></div>
    <div class="fact"><h4>Blunders per 100 moves, by stage of the game</h4>
      <table class="cmp">${head.replace('<th></th>', '<th>Moves</th>')}<tbody>${t.stages.map((r) => row(r.id.replace('-', '–'), r)).join('')}</tbody></table></div>
    <div class="fact"><h4>Blunders per 100 moves, by clock left</h4>
      <table class="cmp">${head.replace('<th></th>', '<th>Your clock</th>')}<tbody>${t.clock.map((r) => row(CLOCK_NAMES[r.id] ?? r.id, r)).join('')}</tbody></table>
      <p class="samp">Your clock before the move, as a share of the starting time.</p></div>
    <div class="fact"><h4>Kinds of blunder, per 100 games</h4>
      <table class="cmp">${head.replace('<th></th>', '<th>Kind</th>')}<tbody>${t.types.map((r) => row(TYPE_NAMES[r.id] ?? r.id, r)).join('')}</tbody></table>
      <p class="samp">Deep-checked blunders carrying each tag (one blunder can carry several). In brackets: blunders/games.</p></div>
    <p class="muted small">One day is a small sample, so nothing here is called better or worse. The tested comparisons are on the Progress screen.
      In brackets: the counts behind each number. Compared with your ${plural(t.prev_games, `${t.tc} game`)} of the ${d.compare_days} days before.</p>`, '4 tables')}
    ${sec('t-sittings', 'Sitting by sitting', `<div class="fact">
      <table><thead><tr><th>Time</th><th>Games</th><th>Results</th><th>Blunders /100 moves</th></tr></thead><tbody>${t.sittings.map((s) => `<tr><td>${hm(s.from)}–${hm(s.to)}</td><td>${s.games}</td>
        <td class="res">${esc(s.results)}</td><td>${rateText(s.blunders)}<span class="k"> (${s.blunders.x}/${s.blunders.n})</span></td></tr>`).join('')}</tbody></table>
      <p class="samp">A sitting: games that start within 15 minutes of the one before. Results in the order played.
        ${t.after_loss.w + t.after_loss.l + t.after_loss.d ? `The game straight after a loss, same sitting: ${t.after_loss.w} won, ${t.after_loss.l} lost${t.after_loss.d ? `, ${t.after_loss.d} drawn` : ''}.` : ''}</p></div>`, plural(t.sittings.length, 'sitting'))}
    ${advice.length ? sec('t-advice', 'General advice, and why it is shown', `<p class="muted small">Fixed texts, the same as on the Insights screen. Each one appears when a count from this day meets a fixed rule; the rule is written under it.</p>
      ${advice.map((a) => `<div class="fact"><div class="tip first"><span class="tl">Tip · general advice, fixed text</span>${esc(a.text)}</div><p class="samp">${esc(a.why)}</p></div>`).join('')}`, plural(advice.length, 'tip')) : ''}
    ${sec('t-refresh', 'Check for new games', `${freshBoxHtml()}<p class="muted small">From your stored games and Stockfish’s stored analysis.</p>`)}`);
  const body = $('#page-body');
  wireSecs({ 't-read': () => drawMoments(readBoards), 't-swings': () => drawMoments(t.moments.map((m, i) => ({ id: `mo-${i}`, m }))) });
  body.querySelectorAll<HTMLButtonElement>('#d-tc button').forEach((b) => b.addEventListener('click', () => {
    todayTc = b.dataset.v as DayTc['tc'];
    renderToday(d);
  }));
  wireFreshBox();
  document.querySelector('#d-drill')?.addEventListener('click', () => ctx.train!.start(d.from));
}

// ---------------------------------------------------------------- Patterns (2.15.0)

let patternTc: PatternTc['tc'] = 'all';

async function showPatterns() {
  frame('Patterns', '<p class="muted">Loading…</p>');
  let f: InsightsFile;
  try {
    f = await load<InsightsFile>('data/insights.json');
  } catch {
    frame('Patterns', '<p>The pattern numbers aren’t available offline yet. Open this screen once while online.</p>');
    return;
  }
  if (!f.patterns?.tcs.length) {
    frame('Patterns', '<p>Pattern numbers arrive with the next rebuild.</p>');
    return;
  }
  renderPatterns(f.patterns);
}

function renderPatterns(p: PatternsData) {
  const t = p.tcs.find((x) => x.tc === patternTc) ?? p.tcs[0];
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  const rows = frequent(t);
  const share = (x: number) => (t.blunders ? `${Math.round((100 * x) / t.blunders)}%` : '–');
  // Drills take cards from every time control, so their order does too.
  const order = frequent(p.tcs.find((x) => x.tc === 'all') ?? t).map((r) => r.id);
  const sel = (ids: string[]): DrillSel => ({ kind: 'pattern', ids });
  const ready = ctx.train?.drillCount(sel(order)) ?? 0, total = ctx.train?.drillTotal(sel(order)) ?? 0;
  const draw: Record<string, () => void> = {};
  const one = (r: PatternsData['tcs'][number]['rows'][number]) => {
    const n = ctx.train?.drillCount(sel([r.id])) ?? 0;
    const boards = r.moments.map((m, i) => ({ id: `pt-${r.id}-${i}`, m }));
    draw[`pt-${r.id}`] = () => drawMoments(boards);
    return sec(`pt-${r.id}`, esc(patternLabel(r.id)), `<div class="fact">
        <p class="stat">${esc(PATTERNS[r.id]?.what ?? '')}</p>
        <p class="big2"><b>${r.x.toLocaleString()}</b> <span class="lab">blunders · ${share(r.x)} of all</span></p>
        ${r.queen ? `<p class="samp">${r.queen.toLocaleString()} of them with your queen.</p>` : ''}
        <p class="samp">${esc(lately(r, p.rules.recent_days))}</p>
        <div class="tip"><span class="tl">Tip · general advice, fixed text</span>${esc(r.tip)}</div>
        ${n ? `<div class="buttons drill"><button data-pdrill="${r.id}" class="secondary">Drill this pattern: ${plural(Math.min(n, 10), 'card')}${n > 10 ? ` of ${n}` : ''}</button></div>` : ''}
      </div>
      ${boards.map((b) => momentCard(b.m, b.id, '', new Date(b.m.t * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }))).join('')}`,
      `${r.x.toLocaleString()} · ${share(r.x)}`);
  };
  frame('Patterns', `
    ${seg('pt-tc', p.tcs.map((x) => [x.tc, cap(x.tc)] as [string, string]), t.tc)}
    ${asideHtml(p.set_aside)}
    <div class="fact key"><h4>Your most frequent blunders</h4>
      <ol class="next">${rows.slice(0, 3).map((r) => `<li><b>${esc(patternLabel(r.id))}</b> · ${r.x.toLocaleString()} (${share(r.x)})<br><span class="k">${esc(r.tip)}</span></li>`).join('')}</ol>
      <p class="samp">Of your ${t.blunders.toLocaleString()} deep-checked blunders in ${plural(t.games, 'game')}. ${t.none.toLocaleString()} fit none of the patterns below.</p>
      ${ctx.train && total ? `<div class="buttons drill"><button id="pt-drill" class="secondary"${ready ? '' : ' disabled'}>${ready ? `Drill ${plural(Math.min(ready, 10), 'card')}, most frequent pattern first` : 'No pattern cards left right now'}</button></div>
      <p class="samp">${ready.toLocaleString()} of ${plural(total, 'card')} ready, from all time controls. A drill takes the place of your current set; cards left in that set come back later.</p>` : ''}
    </div>
    <h3>Each pattern</h3>
    <p class="muted small">Most frequent first. Tap one for its numbers, a tip, a drill and example boards.</p>
    ${rows.map(one).join('')}
    ${sec('pt-how', 'How this is counted', `<p class="muted small">Every deep-checked blunder (a move that loses 15 or more Win%, confirmed by the deeper Stockfish search) is put through fixed rules that use Stockfish’s stored moves and the rules of the board. One blunder can fit several patterns. No new engine run, and no text here is written by AI.
      “Lately” is the ${p.rules.recent_days} days up to ${p.to} (${plural(t.recent_games, 'game')}) against everything before; the two are shown side by side and are not tested against each other.
      Not every blunder has a card: positions where several moves were about equally good, where you were in severe time trouble, or where the game was already decided are left out.
      Boards: the costliest of your last ${p.rules.examples_from} blunders of that pattern, at most one per game. ${ARROW_KEY}</p>`)}`);
  const body = $('#page-body');
  wireSecs(draw);
  body.querySelector('#pt-drill')?.addEventListener('click', () => ctx.train!.drillStart(sel(order)));
  body.querySelectorAll<HTMLButtonElement>('[data-pdrill]').forEach((b) => b.addEventListener('click', () => ctx.train!.drillStart(sel([b.dataset.pdrill!]))));
  body.querySelectorAll<HTMLButtonElement>('#pt-tc button').forEach((b) => b.addEventListener('click', () => {
    patternTc = b.dataset.v as PatternTc['tc'];
    renderPatterns(p);
  }));
}

// ---------------------------------------------------------------- Endgames (2.13.0)

let endTc: EndTc['tc'] = 'all';

async function showEndgames() {
  frame('Endgames', '<p class="muted">Loading…</p>');
  let f: InsightsFile;
  try {
    f = await load<InsightsFile>('data/insights.json');
  } catch {
    frame('Endgames', '<p>The endgame numbers aren’t available offline yet. Open this screen once while online.</p>');
    return;
  }
  if (!f.endgames?.tcs.length) {
    frame('Endgames', '<p>Endgame numbers arrive with the next rebuild.</p>');
    return;
  }
  renderEndgames(f.endgames);
}

function renderEndgames(e: EndgamesData) {
  const t = e.tcs.find((x) => x.tc === endTc) ?? e.tcs[0];
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  const min = e.rules.min_games;
  const wdl = (r: { w: number; d: number; l: number }) => `${r.w}–${r.d}–${r.l}`;
  const badge = (v: Verdict) => `<span class="badge v-${v}">${END_VERDICT[v]}</span>`;
  const range = (r: { lo?: number; hi?: number }) => (r.lo === undefined ? '' : ` (95% interval ${signed1(r.lo)} to ${signed1(r.hi!)})`);
  const bandTable = (b: Block) => `<table class="cmp"><thead><tr><th>At the start</th><th>Games</th><th>W–D–L</th><th>You scored</th></tr></thead><tbody>${b.bands.map((x) =>
    `<tr><td>${BAND_NAMES[x.id]}</td><td>${x.n}</td><td>${wdl(x)}</td><td>${x.score === undefined ? '–' : `${Math.round(x.score)}%`}</td></tr>`).join('')}</tbody></table>`;
  const moves = (b: Block) => {
    const m = b.moves;
    const say = m.verdict === 'worse' ? 'You blunder more than they do' : m.verdict === 'better' ? 'You blunder less than they do'
      : m.verdict === 'unclear' ? 'No clear difference' : 'Too few moves to compare';
    return `<p class="stat say"><span class="lab">Blunders per 100 moves, same endgames</span>You <b>${rateText(m.mine)}</b> · opponents <b>${rateText(m.theirs)}</b>. ${say}${range(m)}.</p>
      <p class="samp">${m.mine.x} in ${plural(m.mine.n, 'move')}; opponents ${m.theirs.x} in ${m.theirs.n.toLocaleString()}.</p>`;
  };
  const boards: { id: string; m: Moment }[] = [];
  const drillType = (id: string) => {
    const n = ctx.train?.drillCount({ kind: 'end', types: [id] }) ?? 0;
    return n ? `<div class="buttons drill"><button data-drill="${id}" class="secondary">Drill this type: ${plural(Math.min(n, 10), 'card')}${n > 10 ? ` of ${n}` : ''}</button></div>` : '';
  };
  const type = (x: EndType) => {
    const n = END_TYPES[x.id] ?? { name: x.id, what: '', tip: '' };
    return `<div class="fact pm"><h4>${esc(n.name)} ${badge(x.verdict)}</h4>
      <p class="samp">${esc(n.what)} ${plural(x.n, 'game')}, ${wdl(x)} (won–drawn–lost).</p>
      <p class="big2"><b>${signed1(x.diff!)}</b> <span class="lab">points per 100 games</span></p>
      <p class="samp">You scored ${x.score!.toFixed(1)}; the positions were worth ${x.worth!.toFixed(1)}${range(x)}.</p>
      ${bandTable(x)}
      ${moves(x)}
      <p class="samp">Lost on time: ${x.lot} of ${plural(x.l, 'loss', 'losses')}.</p>
      ${x.verdict === 'worse' && n.tip ? `<div class="tip"><span class="tl">Tip · general advice, not computed from your games</span>${esc(n.tip)}</div>` : ''}
      ${drillType(x.id)}
      ${x.moments.length ? `<details data-type="${x.id}"><summary>Show ${x.moments.length === 1 ? 'a costly blunder' : `${x.moments.length} costly blunders`} on the board</summary>
        ${x.moments.map((m, i) => {
          const id = `eg-${x.id}-${i}`;
          boards.push({ id, m });
          return momentCard(m, id, '', new Date(m.t * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }));
        }).join('')}</details>` : ''}
    </div>`;
  };
  const less = t.clock.find((c) => c.id === 'less');
  // The drill takes cards from every time control, so its order does too.
  const order = ranked((e.tcs.find((x) => x.tc === 'all') ?? t).types).map((x) => x.id);
  const endSel = (types: string[]): DrillSel => ({ kind: 'end', types });
  const ready = ctx.train?.drillCount(endSel(order)) ?? 0, total = ctx.train?.drillTotal(endSel(order)) ?? 0;
  frame('Endgames', `
    ${seg('e-tc', e.tcs.map((x) => [x.tc, `${cap(x.tc)} · ${x.n}`] as [string, string]), t.tc)}
    ${asideHtml(e.set_aside)}
    <p class="muted small">${plural(t.n, 'game')} of ${t.played.toLocaleString()} reached an endgame: ${e.rules.pieces} or fewer pieces left on the whole board, not counting kings and pawns.</p>
    <div class="fact"><h4>The short answer</h4>
      <p class="samp">How to read the numbers: points per 100 games (a win is 1, a draw half) above or below what Stockfish’s Win% said the positions were worth when the endgame started. About 0 is what equal players on equal clocks get; −10 means 10 points lost per 100 games.</p>
      <ul class="short">${shortAnswer(t, min).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    ${ctx.train && total ? `<h3>Drill your endgame mistakes</h3>
    <div class="fact"><p class="stat say">${ready ? `<b>${ready}</b> of ${plural(total, 'card')} ready to train, from all time controls.` : `All ${total} cards are trained for now. They come back when they are due.`}</p>
      <div class="buttons drill"><button id="e-drill" class="secondary"${ready ? '' : ' disabled'}>${ready ? `Drill ${plural(Math.min(ready, 10), 'card')}, worst type first` : 'No endgame cards left right now'}</button></div>
      <p class="samp">A drill takes the place of your current set; cards left in that set come back later. Not every blunder has a card: positions where several moves were about equally good, where you were in severe time trouble, or where the game was already decided are left out.</p></div>` : ''}
    <h3>Your clock when the endgame starts</h3>
    <div class="fact"><table class="cmp"><thead><tr><th>Clock</th><th>Games</th><th>Against worth</th><th>Lost on time</th></tr></thead><tbody>${t.clock.map((c) =>
      `<tr><td>${CLOCK_GROUPS[c.id]}</td><td>${c.n}</td><td>${c.diff === undefined ? '–' : signed1(c.diff)}${c.verdict === 'few' ? '<span class="k">too few to judge</span>' : `<span class="k">${signed1(c.lo!)} to ${signed1(c.hi!)}</span>`}</td><td>${c.lot}</td></tr>`).join('')}</tbody></table>
      <p class="samp">More or less time: one side had at least ${Math.round(100 * (e.rules.clock_ratio - 1))}% more than the other. This shows that less time and worse results go together, not how much of it the clock causes.</p>
      ${less?.verdict === 'worse' ? `<div class="tip"><span class="tl">Tip · general advice, not computed from your games</span>${CLOCK_TIP}</div>` : ''}</div>
    <h3>By type of endgame</h3>
    <p class="muted small">Worst first. “Going well” or “going poorly” is said from ${min} games, and only when the 95% interval leaves out zero (whole games resampled). A game counts in every type it went through.</p>
    ${ranked(t.types).map(type).join('')}
    <h3>All endgames together</h3>
    <div class="fact"><p class="stat"><b>${signed1(t.diff!)}</b> points per 100 games${range(t)}: you scored ${t.score!.toFixed(1)}, the positions were worth ${t.worth!.toFixed(1)}.</p>
      ${bandTable(t)}${moves(t)}<p class="samp">Lost on time: ${t.lot} of ${plural(t.l, 'loss', 'losses')}.</p></div>
    <p class="muted small">You stood better: Win% 75 or more for you. You stood worse: under 25. Blunder: a move that loses 15 or more Win%, counted in positions still in the balance (Win% 10 to 90). Boards: the costliest of your last ${e.rules.examples_from} deep-checked blunders in that type, at most one per game. ${ARROW_KEY}</p>`);
  const body = $('#page-body');
  // Boards are drawn when their list is opened: a hidden board has no size to draw into.
  body.querySelectorAll<HTMLDetailsElement>('details[data-type]').forEach((d) => d.addEventListener('toggle', () => {
    if (d.open && !d.dataset.drawn) {
      d.dataset.drawn = '1';
      drawMoments(boards.filter((b) => b.id.startsWith(`eg-${d.dataset.type}-`)));
    }
  }));
  body.querySelector('#e-drill')?.addEventListener('click', () => ctx.train!.drillStart(endSel(order)));
  body.querySelectorAll<HTMLButtonElement>('[data-drill]').forEach((b) => b.addEventListener('click', () => ctx.train!.drillStart(endSel([b.dataset.drill!]))));
  body.querySelectorAll<HTMLButtonElement>('#e-tc button').forEach((b) => b.addEventListener('click', () => {
    endTc = b.dataset.v as EndTc['tc'];
    renderEndgames(e);
  }));
}
