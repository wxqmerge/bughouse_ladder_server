/**
 * Shared input validation for game-result writes (audit round 7, P2/S4).
 *
 * /api/games/* and /api/ladder/batch write the same gameResults cells, so
 * they must enforce the same shape + format rules from one place. Whole-array
 * writers (mini-game write/save) share the row-shape check too.
 *
 * Format checking delegates to the canonical shared parser (string2long via
 * validateGameResult) — hand-rolled regexes drifted from what the client
 * actually stores (multi-digit ranks, W/L/D letters, double scores, 4-player
 * forms).
 */
import { NUM_ROUNDS } from '../../../shared/utils/constants.js';
import { validateGameResult } from '../../../shared/utils/hashUtils.js';

export interface GameResultInput {
  playerRank: number;
  round: number;
  result: string;
}

/**
 * Cell format check: exactly what the client's own validator accepts
 * ("12W13", "12WD13", "2L1_", "10:12WD13:14", …). The parser already accepts
 * a single trailing confirmed "_" and rejects doubled ("__") ones.
 */
export function isValidResultFormat(result: string): boolean {
  return validateGameResult(result).isValid;
}

/** Shape-only check ({playerRank, round, result}) — range/format checked separately. */
export function isValidGameResultInput(obj: unknown): obj is GameResultInput {
  if (!obj || typeof obj !== 'object') return false;
  const g = obj as Record<string, unknown>;
  return (
    typeof g.playerRank === 'number' &&
    typeof g.round === 'number' &&
    typeof g.result === 'string'
  );
}

/**
 * Row-shape check for whole-array writers (mini-game write/save).
 * Permissive on purpose: clients round-trip server-returned rows, so only the
 * fields the TSV writer and rank lookup rely on are enforced. gameResults,
 * when present, must be a null|string array bounded by NUM_ROUNDS.
 */
export function isValidPlayerRowShape(p: unknown): boolean {
  if (!p || typeof p !== 'object') return false;
  const r = p as Record<string, unknown>;
  if (typeof r.rank !== 'number' || !Number.isInteger(r.rank) || r.rank < 1) return false;
  if (typeof r.lastName !== 'string' || typeof r.firstName !== 'string') return false;
  if (r.gameResults !== undefined && r.gameResults !== null) {
    if (!Array.isArray(r.gameResults) || r.gameResults.length > NUM_ROUNDS) return false;
    if (!r.gameResults.every((v) => v === null || typeof v === 'string')) return false;
  }
  return true;
}

/** First invalid index over a players array, or -1. Throws nothing — callers build AppErrors. */
export function firstInvalidPlayerRow(players: unknown): number {
  if (!Array.isArray(players)) return 0;
  for (let i = 0; i < players.length; i++) {
    if (!isValidPlayerRowShape(players[i])) return i;
  }
  return -1;
}
