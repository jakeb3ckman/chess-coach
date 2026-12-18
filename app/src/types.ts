// Shapes shared across the app. AppCard mirrors coach/build.py:app_cards (format 2).

export interface Occurrence {
  link: string; // original game (Lichess links open at the move)
  site: 'chesscom' | 'lichess';
  move: string; // my move in that game, UCI
  drop: number; // Win% lost, from stored Stockfish output
  label: 'mistake' | 'blunder' | 'inaccuracy';
  tc: 'bullet' | 'blitz' | 'rapid';
  at: string; // YYYY-MM-DD
  t?: number; // when that game ended, seconds since 1970 (from 2.7.0; for the recent-games sets)
}

export interface GameMove {
  move: string; // what I played in the latest game with this position, UCI
  eval: string; // engine score after it, pawns from my side ("-4.63", "-M2")
  refutation: string | null; // opponent's engine line after it, UCI (null until computed)
  win_before: number;
  win_after: number;
  move_number: number;
  record?: { w: number; d: number; l: number }; // leak cards: my results in the games where I played `move` here
}

export interface AppCard {
  id: string;
  deck: 'tactics' | 'opening';
  fen: string; // position before my move; I am to move
  solution: string; // engine best move, UCI
  line: string; // engine line from fen, space-separated UCI, starts with solution
  best_eval: string; // engine score of that line, pawns from my side
  color: 'white' | 'black';
  prev: string | null; // opponent's move that led to fen
  tags: string[];
  game: GameMove;
  occ: Occurrence[]; // newest first
  // Leak cards only (deck 'opening', Phase 3): moves within right_within Win% of the
  // best (best first), and every move the position pass searched, with Win% behind best.
  right?: string[];
  pat?: string[]; // blunder patterns of the latest occurrence (coach/patterns.py), for the pattern drills
  end?: string; // endgame type (coach/endgames.py TYPES) when the mistake was made in an endgame
  opening?: string | null; // opening group of the game the card came from (Phase 3 Progress)
  alts?: { u: string; behind: number; eval: string }[];
  // Every game that reached this position, oldest first: [local date, r = a right move,
  // o = a move I lost with there before, x = another move]. Only where it came up more than once.
  seen?: [string, 'r' | 'o' | 'x'][];
}

export interface OpeningRules {
  right_within: number; // a move this close to the best (Win%) is right
  playable_within: number; // this close: "playable, but there's better"
  leak_cards_per_day: number; // new leak cards a day, inside the daily new-card limit
}

export interface CardsFile {
  format: number;
  cards: AppCard[];
  opening_rules?: OpeningRules;
  games_to?: number | null; // end of the latest analyzed game, seconds since 1970
  latest_session?: { from: number; to: number; games: number } | null; // the most recent session of games
}

export type Status = 'remaining' | 'missed' | 'unsure' | 'known';

/** Format 1 (milestone 2.2, before the rework): one event per answered card. */
export interface ReviewEventV1 {
  id: string;
  v: 1;
  card_id: string;
  ts: string;
  device: string;
  move_played: string;
  correct: boolean;
  rating: number; // ts-fsrs Rating: 1 Again, 3 Good, 4 Easy
  ms_to_answer: number;
}

/** Format 2: one event per thing that happened in a showing. Exactly one event per
 * card per study day has sched=true: the outcome of the first showing that day,
 * and only that one moves the long-term schedule. Everything else is drilling. */
export interface ReviewEventV2 {
  id: string; // random; makes re-sent events harmless
  v: 2;
  card_id: string;
  ts: string; // ISO time
  day: string; // study day (starts 4 a.m. local), stored so replay never depends on time zone
  device: string;
  kind: 'move' | 'hint' | 'solution' | 'mymove' | 'grade' | 'set';
  showing: number; // 1 = first time this card is shown today
  attempt?: number; // move attempts within this showing, 1-based
  move_played?: string; // UCI, for kind 'move'
  correct?: boolean;
  habit?: boolean; // wrong move equals a move I played in a game from this position
  sched: boolean;
  rating?: number; // only when sched: 1 Again, 3 Good, 4 Easy ("Too easy")
  ms?: number; // time since the card appeared
  status_after?: Status;
  round?: number; // kind 'set': which set of the day (1 = first)
  cards?: string[]; // kind 'set': the cards it contains (card_id is '' for these events)
}

export type ReviewEvent = ReviewEventV1 | ReviewEventV2;
