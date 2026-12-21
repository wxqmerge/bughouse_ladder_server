import type { PlayerData } from '../../shared/types/index.js';

/**
 * Fields a caller may update via the update routes (PUT /:rank and the
 * admin update-player-in-all route). Rank is immutable and gameResults are
 * validated separately (see the route handlers). Everything else in the
 * body is dropped.
 */
export const PLAYER_UPDATE_FIELDS: Record<string, 'string' | 'number' | 'boolean'> = {
  group: 'string',
  lastName: 'string',
  firstName: 'string',
  rating: 'number',
  nRating: 'number',
  trophyEligible: 'boolean',
  grade: 'string',
  num_games: 'number',
  attendance: 'number',
  info: 'string',
  phone: 'string',
  school: 'string',
  room: 'string',
};

/**
 * Returns a copy of `updates` containing only whitelisted, correctly-typed
 * fields. Unknown keys and mis-typed values are dropped.
 */
export function sanitizePlayerUpdates(
  updates: Record<string, unknown> | null | undefined,
): Partial<PlayerData> {
  const safe: Record<string, unknown> = {};
  if (!updates || typeof updates !== 'object') return safe;
  for (const [key, value] of Object.entries(updates)) {
    const expectedType = PLAYER_UPDATE_FIELDS[key];
    if (!expectedType || typeof value !== expectedType) continue;
    safe[key] = value;
  }
  return safe as Partial<PlayerData>;
}