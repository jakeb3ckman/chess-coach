// Arrows on every board (2.13.0). Orange, white and blue: far apart in hue and in
// brightness, so they can be told apart at small sizes and without relying on red
// against green. Each is drawn over a wider dark arrow, so it shows on both square colours.
import type { DrawBrush, DrawBrushes, DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';

/** mine: the move played · best: Stockfish's move · reply: Stockfish's reply · tried: another try on a card */
export type ArrowKind = 'mine' | 'best' | 'reply' | 'tried';

const brush = (key: string, color: string, lineWidth: number): DrawBrush => ({ key, color, opacity: 1, lineWidth });
/** Merged into chessground's own brushes, so its defaults stay available. */
export const BRUSHES = {
  mine: brush('mine', '#ff8a00', 9),
  best: brush('best', '#ffffff', 9),
  reply: brush('reply', '#0b50d0', 9),
  tried: brush('tried', '#7b1fa2', 9),
  edge: brush('edge', '#141414', 13),
} as Record<ArrowKind | 'edge', DrawBrush> as unknown as DrawBrushes;

/** One arrow (two shapes: the dark edge, then the colour on top). */
export function arrow(uci: string, kind: ArrowKind): DrawShape[] {
  const orig = uci.slice(0, 2) as Key, dest = uci.slice(2, 4) as Key;
  return [{ orig, dest, brush: 'edge' }, { orig, dest, brush: kind }];
}

/** A ring around one square (the hint). */
export function ring(square: string, kind: ArrowKind): DrawShape[] {
  return [{ orig: square as Key, brush: 'edge' }, { orig: square as Key, brush: kind }];
}

/** Several arrows, longest first, so a short arrow on the same line stays visible on top. */
export function arrows(list: [uci: string, kind: ArrowKind][]): DrawShape[] {
  const len = (u: string) => Math.hypot(u.charCodeAt(0) - u.charCodeAt(2), u.charCodeAt(1) - u.charCodeAt(3));
  return [...list].sort((a, b) => len(b[0]) - len(a[0])).flatMap(([u, k]) => arrow(u, k));
}

/** The three arrows of a blunder board. */
export function blunderArrows(m: { played: string; best: string; reply_uci?: string }): DrawShape[] {
  return arrows([[m.best, 'best'], [m.played, 'mine'], ...(m.reply_uci ? [[m.reply_uci, 'reply'] as [string, ArrowKind]] : [])]);
}

export const ARROW_KEY = 'Orange arrow: your move. Blue arrow: Stockfish’s reply to your move, the move that punishes it. White arrow: the move Stockfish wanted from you.';
