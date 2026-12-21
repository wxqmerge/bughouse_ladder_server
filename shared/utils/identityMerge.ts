import { PlayerData } from '../types/index.js';

export const IDENTITY_FIELDS = [
	'rank', 'group', 'lastName', 'firstName', 'rating',
	'trophyEligible', 'grade', 'num_games', 'attendance',
	'phone', 'info', 'school', 'room'
] as const;

export type IdentityField = (typeof IDENTITY_FIELDS)[number];

function nameKeyOf(p: Pick<PlayerData, 'lastName' | 'firstName'>): string {
	return `${(p.lastName || '').toLowerCase()}|${(p.firstName || '').toLowerCase()}`;
}

/**
 * Resolve the club-ladder row an incoming mini-game player belongs to.
 * Order of evidence (strongest first):
 *  1. rank + name agreement — duplicate names still resolve to the right row
 *  2. name match — rank drifted between the mini-game file and the club
 *     ladder; matching by rank first here would hand the incoming identity
 *     to a DIFFERENT club player's row (data corruption)
 *  3. rank match — identity correction: the row's name was edited and the
 *     new name is not in the club ladder yet
 * Returns undefined when neither name nor rank matches the club ladder.
 */
function findClubPlayer(
	clubByRank: Map<number, PlayerData>,
	clubByName: Map<string, PlayerData>,
	incoming: PlayerData
): PlayerData | undefined {
	const key = nameKeyOf(incoming);
	const byRank = clubByRank.get(incoming.rank);
	if (byRank && nameKeyOf(byRank) === key) return byRank;
	return clubByName.get(key) ?? byRank;
}

/**
 * For each mini-game player, replace identity fields with club ladder identity.
 * nRating and gameResults are preserved from the mini-game file.
 * Players not found in club ladder keep their existing identity.
 * Matching: see findClubPlayer (name first; rank+name agreement wins;
 * rank-only fallback for identity corrections).
 */
export function mergeIdentityFromClubLadder(
	miniGamePlayers: PlayerData[],
	clubPlayers: PlayerData[]
): PlayerData[] {
	const clubByRank = new Map<number, PlayerData>();
	const clubByName = new Map<string, PlayerData>();
	for (const p of clubPlayers) {
		clubByRank.set(p.rank, p);
		const key = nameKeyOf(p);
		clubByName.set(key, p);
	}

	return miniGamePlayers.map(mgPlayer => {
		const clubPlayer = findClubPlayer(clubByRank, clubByName, mgPlayer);
		if (!clubPlayer) {
			return mgPlayer;
		}

		const merged: PlayerData = { ...clubPlayer };
		// Preserve mini-game-specific fields
		merged.nRating = mgPlayer.nRating;
		merged.gameResults = mgPlayer.gameResults || clubPlayer.gameResults;
		return merged;
	});
}

/**
 * Same as mergeIdentityFromClubLadder but matches by name instead of rank.
 * Used for post-import reconciliation where ranks may not align.
 */
export function mergeIdentityFromClubLadderByName(
	miniGamePlayers: PlayerData[],
	clubPlayers: PlayerData[]
): PlayerData[] {
	const clubByName = new Map<string, PlayerData>();
	for (const p of clubPlayers) {
		const key = nameKeyOf(p);
		clubByName.set(key, p);
	}

	return miniGamePlayers.map(mgPlayer => {
		const clubPlayer = clubByName.get(nameKeyOf(mgPlayer));
		if (!clubPlayer) {
			return mgPlayer;
		}

		const merged: PlayerData = { ...clubPlayer };
		// Preserve mini-game-specific fields
		merged.nRating = mgPlayer.nRating;
		merged.gameResults = mgPlayer.gameResults || clubPlayer.gameResults;
		return merged;
	});
}

/**
 * Given incoming players from a mini-game save and the last-known club ladder
 * snapshot, detect which players had identity changes. Returns:
 * - identityUpdates: players whose identity fields changed (to be written to club ladder)
 * - miniGamePlayers: all players with club identity + original nRating/gameResults
 * Matching: see findClubPlayer (name first; rank+name agreement wins;
 * rank-only fallback for identity corrections).
 */
export function splitIdentityChanges(
	incomingPlayers: PlayerData[],
	clubSnapshot: PlayerData[]
): { identityUpdates: PlayerData[]; miniGamePlayers: PlayerData[] } {
	const clubByRank = new Map<number, PlayerData>();
	const clubByName = new Map<string, PlayerData>();
	for (const p of clubSnapshot) {
		clubByRank.set(p.rank, p);
		const key = nameKeyOf(p);
		clubByName.set(key, p);
	}

	const identityUpdates: PlayerData[] = [];
	const miniGamePlayers: PlayerData[] = [];

	for (const incoming of incomingPlayers) {
		const clubPlayer = findClubPlayer(clubByRank, clubByName, incoming);
		if (!clubPlayer) {
			// Player not in club ladder — keep as-is
			miniGamePlayers.push(incoming);
			continue;
		}

		// Check if any identity field changed
		let identityChanged = false;
		for (const field of IDENTITY_FIELDS) {
			if (field === 'rank') continue;
			if (incoming[field] !== clubPlayer[field]) {
				identityChanged = true;
				break;
			}
		}

   if (identityChanged) {
			// Only copy identity fields to avoid overwriting club nRating/gameResults.
			// 'rank' stays the club row's: callers apply the update via
			// findIndex-by-rank, and copying a drifted incoming rank would
			// reorder the club ladder or orphan the update into a new row.
			const identityOnly: PlayerData = { ...clubPlayer };
			for (const field of IDENTITY_FIELDS) {
				if (field === 'rank') continue;
				(identityOnly as Partial<Record<IdentityField, unknown>>)[field] = incoming[field];
			}
			identityUpdates.push(identityOnly);
		}

		// Always merge: club identity + mini-game nRating/gameResults
		const merged: PlayerData = { ...clubPlayer };
		merged.nRating = incoming.nRating;
		merged.gameResults = incoming.gameResults || clubPlayer.gameResults;
		miniGamePlayers.push(merged);
	}

	return { identityUpdates, miniGamePlayers };
}
