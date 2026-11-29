import { Router, Request, Response } from 'express';
import { requireUserKey, hasValidKey } from '../middleware/auth.middleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { writeLimiter } from '../middleware/rateLimit.middleware.js';
import { AppError } from '../middleware/errorHandler.js';
import { readLadderFile, writeLadderFile, withFileLock, PlayerData, withTiming } from '../services/dataService.js';
import { log, logError, shouldLog } from '../utils/logger.js';
import { broadcastSSEEvent } from '../services/sseService.js';
import { checkMiniGameFilesWith, writeMiniGameFile, MINI_GAME_FILES } from '../services/tournamentService.js';
import { deduplicatePlayers } from '../../../shared/utils/dedupUtils.js';
import { NUM_ROUNDS } from '../../../shared/utils/constants.js';
import { DEFAULT_GAME_RESULTS } from '../../../shared/types/index.js';
import { normalizeFileName, handleReadMiniGameFile } from '../utils/miniGameUtils.js';
import { isValidGameResultInput, isValidResultFormat, firstInvalidPlayerRow } from '../utils/gameValidation.js';

const router = Router();

// Fields a user-key holder may update via PUT /:rank (rank is immutable;
// gameResults validated separately). Anything else in the body is ignored.
const PLAYER_UPDATE_FIELDS: Record<string, 'string' | 'number' | 'boolean'> = {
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

function anonHidePII(): boolean {
  // Hide by default: unauthenticated reads of a kids' ladder must not expose
  // phone/school/room/info unless the operator explicitly opts out.
  return process.env.ANON_HIDE_PII !== 'false';
}

type PiiFields = { phone?: string; school?: string; room?: string; info?: string };

function stripPII<T extends PiiFields>(p: T): T {
  return { ...p, phone: '', school: '', room: '', info: '' };
}

function publicView<T extends PiiFields>(req: Request, items: T[]): T[] {
  return anonHidePII() && !hasValidKey(req) ? items.map(stripPII) : items;
}

// Get all ladder data (public read access; ANON_HIDE_PII can strip PII)
router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const ladderData = await readLadderFile();
  const players = publicView(req, ladderData.players);
  res.json({
    success: true,
    data: {
      header: ladderData.header,
      players,
      playerCount: players.length,
    },
  });
}));

// Get single player by rank
router.get('/:rank', asyncHandler(async (req: Request, res: Response) => {
  const rank = parseInt(req.params.rank);
  if (isNaN(rank) || rank < 1) {
    throw new AppError('Invalid rank', 400);
  }

  const ladderData = await readLadderFile();
  const player = ladderData.players.find((p: PlayerData) => p.rank === rank);

  if (!player) {
    throw new AppError('Player not found', 404);
  }

  res.json({
    success: true,
    data: publicView(req, [player])[0],
  });
}));

// Update player data (requires user or admin API key)
router.put('/:rank', requireUserKey, writeLimiter, asyncHandler(async (req: Request, res: Response) => {
  const rank = parseInt(req.params.rank);
  if (isNaN(rank) || rank < 1) {
    throw new AppError('Invalid rank', 400);
  }

  // Read-modify-write as one transaction so concurrent writers can't lose updates
  const updatedPlayer = await withFileLock(async () => {
    const ladderData = await readLadderFile();
    const playerIndex = ladderData.players.findIndex((p: PlayerData) => p.rank === rank);

    if (playerIndex === -1) {
      throw new AppError('Player not found', 404);
    }

    // Update player fields (whitelist + type-checked)
    const updatedPlayer = { ...ladderData.players[playerIndex] };
    const body = req.body as Record<string, unknown>;
    for (const [key, value] of Object.entries(body)) {
      if (key === 'gameResults') {
        if (Array.isArray(value) && value.length <= NUM_ROUNDS && value.every((v: unknown) => v === null || typeof v === 'string')) {
          updatedPlayer.gameResults = value as (string | null)[];
        }
        continue;
      }
      const expectedType = PLAYER_UPDATE_FIELDS[key];
      if (!expectedType || typeof value !== expectedType) continue;
      (updatedPlayer as Record<string, unknown>)[key] = value;
    }

    ladderData.players[playerIndex] = updatedPlayer;
    await writeLadderFile(ladderData);
    return updatedPlayer;
  });

  broadcastSSEEvent('playerUpdated', { rank: updatedPlayer.rank, type: 'playerUpdate' });

  res.json({
    success: true,
    data: updatedPlayer,
  });
}));

// Clear a single game result cell (requires user or admin API key)
router.delete('/:rank/round/:roundIndex', requireUserKey, writeLimiter, asyncHandler(async (req: Request, res: Response) => {
  const rank = parseInt(req.params.rank);
  const roundIndex = parseInt(req.params.roundIndex);

  if (isNaN(rank) || rank < 1 || isNaN(roundIndex) || roundIndex < 0 || roundIndex >= NUM_ROUNDS) {
    throw new AppError('Invalid rank or round index', 400);
  }

  await withFileLock(async () => {
    const ladderData = await readLadderFile();
    const playerIndex = ladderData.players.findIndex((p: PlayerData) => p.rank === rank);

    if (playerIndex === -1) {
      throw new AppError('Player not found', 404);
    }

    const player = ladderData.players[playerIndex];

    // Clear the cell
    if (!player.gameResults) {
      player.gameResults = [...DEFAULT_GAME_RESULTS];
    }
    player.gameResults[roundIndex] = null;

    await writeLadderFile(ladderData);
  });

  broadcastSSEEvent('cellCleared', { rank, round: roundIndex, type: 'cellClear' });

  res.json({
    success: true,
    data: {
      message: 'Cell cleared',
      rank,
      roundIndex
    },
  });
}));

function isValidPlayerData(obj: unknown): obj is PlayerData {
  if (!obj || typeof obj !== 'object') return false;
  const p = obj as Record<string, unknown>;
  return (
    typeof p.rank === 'number' &&
    typeof p.group === 'string' &&
    typeof p.lastName === 'string' &&
    typeof p.firstName === 'string' &&
    typeof p.rating === 'number' &&
    typeof p.nRating === 'number' &&
    typeof p.trophyEligible === 'boolean' &&
    typeof p.grade === 'string' &&
    typeof p.num_games === 'number' &&
    typeof p.attendance === 'number' &&
    typeof p.info === 'string' &&
    typeof p.phone === 'string' &&
    typeof p.school === 'string' &&
    typeof p.room === 'string' &&
    Array.isArray(p.gameResults)
  );
}

// isValidDelta lives in utils/gameValidation (shared with game.routes)

// Bulk update players (requires user or admin API key)
router.put('/', requireUserKey, writeLimiter, asyncHandler(async (req: Request, res: Response) => {
  const clientDebugLevel = parseInt(req.headers['x-debug-level'] as string, 10);
  const body = req.body as { players?: unknown };
  const players = body.players;

  if (!players || !Array.isArray(players)) {
    throw new AppError('Invalid players data', 400);
  }

  const invalidIndices = players.map((p, i) => isValidPlayerData(p) ? -1 : i).filter(i => i !== -1);
  if (invalidIndices.length > 0) {
    throw new AppError(`Players at index(es) ${invalidIndices.join(', ')} missing required fields`, 400);
  }

  // Shape guard: gameResults must be null|string arrays bounded by NUM_ROUNDS
  // (isValidPlayerData only proves it is an array). Without this, a crafted
  // client grows every .tab row with extra columns.
  const shapeViolations = (players as unknown as Array<Record<string, unknown>>)
    .map((p, i) => {
      const gr = p.gameResults;
      return (Array.isArray(gr) && gr.length <= NUM_ROUNDS && gr.every(v => v === null || typeof v === 'string')) ? -1 : i;
    })
    .filter(i => i !== -1);
  if (shapeViolations.length > 0) {
    throw new AppError(`Players at index(es) ${shapeViolations.join(', ')} have invalid gameResults (null|string array, max ${NUM_ROUNDS} entries)`, 400);
  }

  const typedPlayers = players as PlayerData[];

  // Debug: log ALL game results when debugLevel <= 5
  if (shouldLog(5, isNaN(clientDebugLevel) ? undefined : clientDebugLevel)) {
    log('[SERVER_PUT]', `players=${typedPlayers.length}`);
    for (const p of typedPlayers) {
      if (p.gameResults) {
        for (let r = 0; r < p.gameResults.length; r++) {
          const result = p.gameResults[r];
          if (result) {
            // JSON.stringify escapes control chars — user data can't forge log lines
            console.log(`[SERVER_PUT] P${p.rank} R${r} = ${JSON.stringify(result)}`);
          }
        }
      }
    }
  }

  // Log game results that contain W/L for bulk save
  for (const p of typedPlayers) {
    if (p.gameResults) {
      for (let r = 0; r < p.gameResults.length; r++) {
        const result = p.gameResults[r];
        if (result && /[\w]/i.test(result[2] || '')) {
          console.log('[SERVER_BULK] P' + p.rank + ' R' + r + ': ' + JSON.stringify(result));
        }
      }
    }
  }

  // Read-dedup-write as one transaction so concurrent writers can't lose updates
  await withFileLock(async () => {
    const ladderData: any = await withTiming(`readLadderFile(bulk)`, readLadderFile);

    // Debug: compare incoming data with file data
    if (shouldLog(5, isNaN(clientDebugLevel) ? undefined : clientDebugLevel)) {
      for (const ip of typedPlayers) {
        const fp = ladderData.players?.find((p: PlayerData) => p.rank === ip.rank);
        if (fp && fp.gameResults && ip.gameResults) {
          for (let r = 0; r < NUM_ROUNDS; r++) {
            const inv = ip.gameResults[r];
            const fvl = fp.gameResults[r];
            if (inv !== fvl) {
              console.log(`[SERVER_PUT] DIFF P${ip.rank} R${r}: incoming=${JSON.stringify(inv)} file=${JSON.stringify(fvl)}`);
            }
          }
        }
      }
    }

    // Deduplicate players before saving to prevent duplicate entries
    const beforeCount = typedPlayers.length;
    ladderData.players = deduplicatePlayers(typedPlayers);
    const afterCount = ladderData.players.length;
    if (beforeCount !== afterCount) {
      log('[SERVER_BULK]', `Deduplicated ${beforeCount} -> ${afterCount} players (${beforeCount - afterCount} duplicates removed)`);
    }

    await withTiming(`writeLadderFile(bulk-${afterCount})`, () => writeLadderFile(ladderData));
  });

  broadcastSSEEvent('ladderUpdated', { type: 'bulkUpdate', count: typedPlayers.length });

  res.json({
    success: true,
    data: { message: 'Players updated successfully', count: typedPlayers.length },
  });
}));

// Batch update game results (requires user or admin API key)
router.post('/batch', requireUserKey, writeLimiter, asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as { deltas?: unknown };
  const deltas = body.deltas;

  if (!deltas || !Array.isArray(deltas)) {
    throw new AppError('Invalid deltas data', 400);
  }

  const invalidDeltas = deltas.map((d, i) => isValidGameResultInput(d) ? -1 : i).filter(i => i !== -1);
  if (invalidDeltas.length > 0) {
    throw new AppError(`Deltas at index(es) ${invalidDeltas.join(', ')} missing required fields`, 400);
  }

  const typedDeltas = deltas as Array<{ playerRank: number; round: number; result: string }>;

  console.log('[SERVER_BATCH] Received deltas:', JSON.stringify(typedDeltas));

  // Read-apply-write as one transaction so concurrent writers can't lose updates
  const results: any[] = await withFileLock(async () => {
    const ladderData = await withTiming(`readLadderFile(batch)`, readLadderFile);
    const results: any[] = [];

    for (const delta of typedDeltas) {
      const playerIndex = ladderData.players.findIndex((p: PlayerData) => p.rank === delta.playerRank);

      if (playerIndex === -1) {
        results.push({ playerRank: delta.playerRank, error: 'Player not found' });
        continue;
      }

      const player = ladderData.players[playerIndex];
      if (!player.gameResults) {
        player.gameResults = [...DEFAULT_GAME_RESULTS];
      }
      if (delta.round < 0 || delta.round >= NUM_ROUNDS) {
        results.push({ playerRank: delta.playerRank, error: 'Round out of range' });
        continue;
      }
      // Same cell-format rules as the client's own validator (canonical
      // shared parser, as used by /api/games). Previously this path accepted
      // any string up to 64 chars.
      if (!isValidResultFormat(delta.result)) {
        results.push({ playerRank: delta.playerRank, error: 'Invalid result format' });
        continue;
      }
      while (player.gameResults.length <= delta.round) {
        player.gameResults.push(null);
      }

      const oldResult = player.gameResults[delta.round];
      player.gameResults[delta.round] = delta.result;
      console.log('[SERVER_BATCH] Stored P' + delta.playerRank + ' R' + delta.round + ': ' + JSON.stringify(oldResult) + ' -> ' + JSON.stringify(delta.result));
      ladderData.players[playerIndex] = player;
      results.push({ playerRank: delta.playerRank, round: delta.round, success: true });
    }

    await withTiming(`writeLadderFile(batch-${deltas.length})`, () => writeLadderFile(ladderData));
    return results;
  });

  broadcastSSEEvent('deltasSubmitted', { type: 'batchUpdate', count: deltas.length });

  res.json({
    success: true,
    data: { message: 'Game results submitted', results },
  });
}));

// Check which mini-game files have data (public read-only endpoint)
router.get('/mini-games/check', asyncHandler(async (_req: Request, res: Response) => {
  const filesWith = await checkMiniGameFilesWith();
  res.json({
    success: true,
    data: { files: filesWith },
  });
}));

// Read mini-game file (public read-only endpoint)
router.get('/mini-games/read', asyncHandler(async (req: Request, res: Response) => {
  const { fileName } = req.query;
  const data = await handleReadMiniGameFile(typeof fileName === 'string' ? fileName : undefined);
  res.json({ success: true, data: { ...data, players: publicView(req, data.players) } });
}));

// Write mini-game file (user+admin can write, admin-only operations like copy-players remain in admin.routes)
router.post('/mini-games/write', requireUserKey, writeLimiter, asyncHandler(async (req: Request, res: Response) => {
  const { fileName, players } = req.body;
  const normFileName = normalizeFileName(fileName);

  if (!normFileName) {
    throw new AppError('Invalid mini-game file name', 400);
  }

  if (!players || !Array.isArray(players)) {
    throw new AppError('Invalid players data', 400);
  }

  // Row-shape guard (audit S2): rank/last/first + valid gameResults, so only
  // well-formed rows reach the TSV writer.
  const badRow = firstInvalidPlayerRow(players);
  if (badRow !== -1) {
    throw new AppError(`players[${badRow}] has an invalid shape (integer rank >= 1, lastName/firstName strings, gameResults null|string[])`, 400);
  }

  // Transaction: writeMiniGameFile may also update the club ladder file
  const result = await withFileLock(() => writeMiniGameFile(normFileName, {
    header: [],
    players,
    rawLines: [],
  }));

  if (result.identityUpdates.length > 0) {
    broadcastSSEEvent('ladderUpdated', { type: 'bulkUpdate', count: result.identityUpdates.length, identityMerge: true });
  }
  broadcastSSEEvent('miniGameWritten', { fileName: normFileName, type: 'miniGameWrite' });

  res.json({
    success: true,
    data: { message: `Saved ${normFileName}` },
  });
}));

export { router };
