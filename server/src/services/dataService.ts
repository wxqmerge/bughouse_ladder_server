import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'url';
import { log as loggerLog } from '../utils/logger.js';
import { MINI_GAME_FILES } from '../../../shared/types/index.js';
import { parsePlayerLine, generateTabContent as sharedGenerateTabContent, detectTabFormat, EXPECTED_DATA_FIELDS } from '../../../shared/utils/tabUtils.js';
export { loggerLog as log };

// Re-export shared types for consumers that import from this module
import type { PlayerData, LadderData } from '../../../shared/types/index.js';
export type { PlayerData, LadderData };

import { withTiming as _withTiming } from '../utils/performance.js';
// Re-export for use in other modules
export { withTiming } from '../utils/performance.js';

// Use local alias for internal use
const withTiming = _withTiming;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Server version (read from package.json)
let _serverVersion = 'unknown';
try {
  const _pkg = JSON.parse(fsSync.readFileSync(path.join(__dirname, '../../package.json'), 'utf-8'));
  if (_pkg && typeof _pkg === 'object' && typeof _pkg.version === 'string') {
    _serverVersion = _pkg.version;
  }
} catch {
  // package.json missing or invalid
}
export const serverVersion = _serverVersion;

// Define TAB_FILE_PATH before any function that uses it
const TAB_FILE_PATH = process.env.TAB_FILE_PATH 
  || path.join(__dirname, '../../data/ladder.tab');

const BACKUP_DIR = process.env.BACKUP_DIR
  || path.join(__dirname, '../../data/backups');

const MAX_BACKUPS = 20;

// Write health tracking
export interface WriteHealth {
  lastWriteTime: string;
  lastWriteSuccess: boolean;
  lastError: string | null;
  lastErrorTime: string | null;
  consecutiveFailures: number;
}

const writeHealth: WriteHealth = {
  lastWriteTime: '',
  lastWriteSuccess: true,
  lastError: null,
  lastErrorTime: null,
  consecutiveFailures: 0,
};

export function getWriteHealth(): WriteHealth {
  return { ...writeHealth };
}

// Initialize on module load
initializeDefaultLadder().catch(err => 
  loggerLog('[SERVER]', 'Failed to initialize default ladder:', err)
);

export interface BackupInfo {
  version: number;
  filename: string;
  path: string;
  timestamp: string;
  date: string;
}

// File lock mechanism - promise-based mutex for sequential file access
// Uses a chain of promises to guarantee atomic acquisition.
let fileLock: Promise<void> | null = null;

// AsyncLocalStorage marks the dynamic scope of a transaction that already
// holds the lock, so readLadderFile/writeLadderFile nested inside
// withFileLock() don't re-acquire the non-reentrant mutex and deadlock.
const lockScope = new AsyncLocalStorage<{ held: true }>();

async function acquireLock(): Promise<() => void> {
  if (lockScope.getStore()) return () => {}; // already held by this transaction
  let release: () => void;
  const prev = fileLock;
  fileLock = new Promise((resolve) => {
    release = () => resolve();
  });
  if (prev) await prev;
  return release!;
}

/**
 * Serialize a read-modify-write sequence against the ladder / mini-game
 * files. Without this, two concurrent requests could both read the same
 * snapshot and the later write would silently revert the earlier change.
 * Calls to readLadderFile/writeLadderFile inside fn skip re-acquisition.
 */
export async function withFileLock<T>(fn: () => Promise<T>): Promise<T> {
  if (lockScope.getStore()) return fn();
  const release = await acquireLock();
  try {
    return await lockScope.run({ held: true }, fn);
  } finally {
    release();
  }
}

// In-memory read cache — avoids re-parsing the .tab file on every GET request.
// Cache is invalidated on every write. TTL: 5s as fallback safety.
interface LadderCache {
  data: LadderData | null;
  mtimeMs: number;
  timestamp: number;
}
const ladderCache: LadderCache = { data: null, mtimeMs: 0, timestamp: 0 };
const CACHE_TTL_MS = 5000;

// Copy players (and their gameResults) on every cache hit so route handlers
// that mutate players in place cannot dirty the shared cached snapshot.
function clonePlayers(players: PlayerData[]): PlayerData[] {
  return players.map(p => ({
    ...p,
    gameResults: p.gameResults ? [...p.gameResults] : p.gameResults,
  }));
}

function invalidateLadderCache(): void {
  ladderCache.data = null;
  ladderCache.mtimeMs = 0;
  ladderCache.timestamp = 0;
}

export async function readLadderFile(filePath?: string): Promise<LadderData> {
  const targetPath = filePath || TAB_FILE_PATH;
  return withTiming('readLadderFile', async () => {
    // Fast path: return cached data if file hasn't changed
    if (!filePath) {
      try {
        const stat = await fs.stat(targetPath);
        const now = Date.now();
        if (ladderCache.data && stat.mtimeMs === ladderCache.mtimeMs && (now - ladderCache.timestamp) < CACHE_TTL_MS) {
          return { ...ladderCache.data, players: clonePlayers(ladderCache.data.players) };
        }
      } catch {
        // File doesn't exist — fall through to read
      }
    }

    const releaseRead = await acquireLock();
    
    try {
      let content = await fs.readFile(targetPath, 'utf-8');
      let lines = content.split('\n').filter(line => line.trim());
    
    if (lines.length === 0) {
      return { header: [], players: [], rawLines: [] };
    }

    // First line must be the header - validate Round 1 column
    const firstLine = lines[0];
    const headerCols = firstLine.split('\t');
    if (headerCols[13] && headerCols[13].trim() !== '1') {
      loggerLog('[SERVER]', `Warning: Header Round 1 column contains "${headerCols[13]}" instead of "1". File may be corrupted.`);
    }

    // Detect and repair duplicate header: if line[1] is also a header (has "Round 1" in col 13), skip it
    let dataLines = lines.slice(1);
    let repaired = false;
    if (dataLines.length > 0) {
      const secondLine = dataLines[0];
      const secondLineCols = secondLine.split('\t');
      let isHeader = secondLineCols[13] && secondLineCols[13].trim() === '1';
      
      if (!isHeader && secondLine.includes('Last Name') && secondLine.includes('First Name')) {
        const normCols = secondLine.replace(/\r/g, '').split('\t');
        isHeader = normCols[13] && normCols[13].trim() === '1';
      }
      
      if (isHeader) {
        loggerLog('[SERVER]', `Repairing duplicate header in ${targetPath}`);
        dataLines = dataLines.slice(1);
        lines = [lines[0], ...dataLines];
        repaired = true;
      }
    }
    
    // Write repaired content back to disk
    if (repaired) {
      const repairedContent = lines.join('\n') + '\n';
      await fs.writeFile(targetPath, repairedContent, 'utf-8');
      loggerLog('[SERVER]', `Wrote repaired file: ${targetPath}`);
    }
    
    const players: PlayerData[] = [];

    const MetadataPrefixes = [
      'Players', 'Max Trophies', 'Mode', 'Mini-games played',
      'Award 2nd place', 'Award grade 1st', 'MINI-GAME PLAYERS',
      'AWARDED TROPHIES', 'DEBUG', 'Trophy Report',
    ];

    // Detect file format issues (old-format: Version column in header, missing Group in data)
    const allLinesForDetection = [lines[0], ...dataLines];
    const formatInfo = detectTabFormat(allLinesForDetection);
    if (formatInfo.issues.length > 0) {
      loggerLog('[SERVER]', `Format issues in ${targetPath}: ${formatInfo.issues.join(', ')}`);
    }
    if (formatInfo.hasVersionColumn) {
      loggerLog('[SERVER]', `Old-format file (Version column in header): ${targetPath}`);
    }

    for (let i = 0; i < dataLines.length; i++) {
      let line = dataLines[i];
      const fields = line.split('\t');

      // Skip metadata lines from trophy reports or other non-player sections
      const firstField = fields[0]?.trim() || '';
      if (MetadataPrefixes.some(p => firstField === p || firstField.startsWith(p + ' '))) {
        continue;
      }

      // Skip trophy table header
      if (fields[1]?.trim() === 'Player' && fields[2]?.trim() === 'Trophy Type') {
        continue;
      }

      // Skip section divider lines (file names only - don't skip empty Group column)
      if (firstField.endsWith('.tab')) {
        continue;
      }

      // Normalize: if data is missing Group column, prepend empty fields to align
      if (formatInfo.missingGroupColumn && fields.length < formatInfo.headerFields) {
        const padding = formatInfo.headerFields - fields.length;
        line = '\t'.repeat(padding) + line;
      }

      // Use shared parser for player data
      const player = parsePlayerLine(line);
      if (player) {
        players.push(player);
      }
    }

    // Assign sequential ranks to any players with rank 0 (missing/empty rank
    // field). Two passes: collect explicitly used ranks first, then give each
    // rank-0 row the lowest unused positive rank — advancing past every
    // assignment and every explicit rank so duplicates are impossible
    // (the old single pass handed [3,0,4] a duplicate 4 and [0,0] two 1s).
    const usedRanks = new Set<number>();
    for (const player of players) {
      if (player.rank > 0) usedRanks.add(player.rank);
    }
    let nextRank = 1;
    for (const player of players) {
      if (player.rank === 0) {
        while (usedRanks.has(nextRank)) nextRank++;
        player.rank = nextRank;
        usedRanks.add(nextRank);
        nextRank++;
      }
    }

    const result = { header: [], players, rawLines: dataLines };

    // Update cache (only for default path)
    if (!filePath) {
      try {
        const stat = await fs.stat(targetPath);
        ladderCache.data = result;
        ladderCache.mtimeMs = stat.mtimeMs;
        ladderCache.timestamp = Date.now();
      } catch {
        // Ignore stat errors
      }
    }

    // Return a copy so mutations by the caller never touch the cached object
    return { ...result, players: clonePlayers(players) };
  } finally {
    releaseRead();
  }
  });
}

export function generateTabContent(ladderData: LadderData): string {
  return sharedGenerateTabContent(ladderData.players, serverVersion);
}

export async function writeLadderFile(ladderData: LadderData, filePath?: string): Promise<void> {
  const targetPath = filePath || TAB_FILE_PATH;
  return withTiming('writeLadderFile', async () => {
    const releaseWrite = await acquireLock();

    try {
      loggerLog('[SERVER]', `Writing ${ladderData.players.length} players to ${targetPath}`);
      
      // Create backup before write (skip during tests)
      if (!process.env.VITEST && !filePath) {
        try {
          const backupPath = await createBackup();
          if (backupPath) {
            await rotateBackups();
          }
        } catch (backupErr) {
          loggerLog('[SERVER]', `Backup failed (continuing write): ${(backupErr as Error).message}`);
        }
      }
      
      const content = generateTabContent(ladderData);
      // Atomic: temp file + rename so readers/repaired paths never see a partial file
      const tmpPath = `${targetPath}.tmp`;
      await fs.writeFile(tmpPath, content, 'utf-8');
      await fs.rename(tmpPath, targetPath);

      // Invalidate read cache after successful write
      if (!filePath) {
        invalidateLadderCache();
      }
      
      writeHealth.lastWriteTime = new Date().toISOString();
      writeHealth.lastWriteSuccess = true;
      writeHealth.lastError = null;
      writeHealth.lastErrorTime = null;
      writeHealth.consecutiveFailures = 0;
    } catch (err) {
      writeHealth.lastWriteSuccess = false;
      writeHealth.lastError = (err as Error).message;
      writeHealth.lastErrorTime = new Date().toISOString();
      writeHealth.consecutiveFailures++;
      throw err;
    } finally {
      releaseWrite();
    }
  });
}

/**
 * Atomically write raw .tab content (admin upload / tournament import) under
 * the file lock. Previously these paths called fs.writeFile directly, which
 * could interleave with route writes and corrupt the file. When the target is
 * the main ladder, a forced backup runs first and the read cache is invalidated.
 */
export async function writeLadderFileRaw(
  targetPath: string,
  content: string,
  options: { backup?: boolean } = {}
): Promise<void> {
  return withFileLock(async () => {
    if (options.backup !== false && !process.env.VITEST && targetPath === TAB_FILE_PATH) {
      try {
        const backupPath = await createBackup(true);
        if (backupPath) await rotateBackups();
      } catch (backupErr) {
        loggerLog('[SERVER]', `Backup failed (continuing write): ${(backupErr as Error).message}`);
      }
    }
    const tmpPath = `${targetPath}.tmp`;
    await fs.writeFile(tmpPath, content, 'utf-8');
    await fs.rename(tmpPath, targetPath);
    if (targetPath === TAB_FILE_PATH) {
      invalidateLadderCache();
    }
  });
}

// Ensure data directory exists
export async function ensureDataDirectory(): Promise<void> {
  const dataDir = path.dirname(TAB_FILE_PATH);
  try {
    await fs.access(dataDir);
  } catch {
    await fs.mkdir(dataDir, { recursive: true });
  }
}

// Create default ladder file if it doesn't exist
export async function initializeDefaultLadder(): Promise<void> {
  try {
    await fs.access(TAB_FILE_PATH);
  } catch {
    await ensureDataDirectory();
    
    // Try to copy from vb6_ladder.tab if it exists
    const vb6LadderPath = path.join(path.dirname(__dirname), '..', 'vb6_ladder.tab');
    try {
      await fs.access(vb6LadderPath);
      const content = await fs.readFile(vb6LadderPath, 'utf-8');
      await fs.writeFile(TAB_FILE_PATH, content, 'utf-8');
      loggerLog('[SERVER]', `Copied vb6_ladder.tab to ${TAB_FILE_PATH}`);
    } catch {
      // Create empty file
      await fs.writeFile(TAB_FILE_PATH, '', 'utf-8');
      loggerLog('[SERVER]', `Created default ladder file at ${TAB_FILE_PATH}`);
    }
  }
}

// ── Backup System ──────────────────────────────────────────────────

/** Convert a ladder title to a backup filename prefix. */
function ladderToPrefix(title: string): string {
  if (title.toLowerCase() === 'ladder') return 'ladder';
  return title.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

/** Get the target file path for a backup based on its filename prefix. */
function getTargetPathForBackup(filename: string): string | null {
  const dataDir = path.dirname(TAB_FILE_PATH);
  const match = filename.match(/^([a-z0-9_]+)_backup_\d{8}_\d{6}\.tab$/);
  if (!match) return null;
  const prefix = match[1];
  if (prefix === 'ladder') return TAB_FILE_PATH;
  // Mini-game backup: prefix is the game name (e.g. "queen_game")
  return path.join(dataDir, `${prefix}.tab`);
}

/**
 * Strict backup filename validation. Backup names are generated as
 * `<prefix>_backup_YYYYMMDD_HHMMSS.tab` with prefix [a-z0-9_]+, so anything
 * else (path separators, "..", wildcards) is rejected before path.join().
 */
export function isValidBackupName(filename: string): boolean {
  return /^[a-z0-9_]+_backup_\d{8}_\d{6}\.tab$/.test(filename);
}

function getBackupFileName(ladderPrefix: string, date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${ladderPrefix}_backup_${y}${m}${d}_${h}${min}${s}.tab`;
}

/** List backups, optionally filtered by ladder name. */
export async function getBackupList(ladderName?: string): Promise<BackupInfo[]> {
  try {
    await fs.access(BACKUP_DIR);
  } catch {
    return [];
  }

  const files = await fs.readdir(BACKUP_DIR);
  const backups: BackupInfo[] = [];
  const prefix = ladderName ? ladderToPrefix(ladderName) : null;

  for (const file of files) {
    if (!file.endsWith('.tab') || !file.includes('_backup_')) continue;

    // Filter by ladder prefix if specified
    if (prefix && !file.startsWith(`${prefix}_backup_`)) continue;

    const filePath = path.join(BACKUP_DIR, file);
    const stats = await fs.stat(filePath);

    // Extract date from filename: <prefix>_backup_YYYYMMDD_HHMMSS.tab
    const match = file.match(/_backup_(\d{8})_(\d{6})\.tab$/);
    if (!match) continue;

    const dateStr = match[1];
    const timeStr = match[2];
    const timestamp = `${dateStr.slice(0,4)}-${dateStr.slice(4,6)}-${dateStr.slice(6,8)} ${timeStr.slice(0,2)}:${timeStr.slice(2,4)}:${timeStr.slice(4,6)}`;

    backups.push({
      version: 0,
      filename: file,
      path: filePath,
      timestamp,
      date: stats.mtime.toISOString(),
    });
  }

  // Sort by filename (which embeds timestamp) descending - newest first
  backups.sort((a, b) => b.filename.localeCompare(a.filename));

  // Assign version numbers
  for (let i = 0; i < backups.length; i++) {
    backups[i].version = i + 1;
  }

  return backups;
}

/** Get all existing mini-game file paths that have content. */
async function getExistingMiniGamePaths(): Promise<string[]> {
  const dataDir = path.dirname(TAB_FILE_PATH);
  const result: string[] = [];

  for (const fileName of MINI_GAME_FILES) {
    const filePath = path.join(dataDir, fileName);
    try {
      const stats = await fs.stat(filePath);
      if (stats.size > 0) {
        result.push(filePath);
      }
    } catch {
      // File doesn't exist, skip
    }
  }
  return result;
}

// Throttle backups: full ladder+mini-game copies on every cell edit amplify
// I/O. force=true (uploads/imports) always backs up. Configurable via
// BACKUP_MIN_INTERVAL_MS (default 60s).
let lastBackupAt = 0;

export async function createBackup(force: boolean = false): Promise<string | null> {
  try {
    const minIntervalMs = parseInt(process.env.BACKUP_MIN_INTERVAL_MS || '', 10) || 60000;
    if (!force && !process.env.VITEST && Date.now() - lastBackupAt < minIntervalMs) {
      return null;
    }

    await ensureBackupDirectory();

    // Only backup if ladder.tab exists and has content
    try {
      const stats = await fs.stat(TAB_FILE_PATH);
      if (stats.size === 0) return null;
    } catch {
      return null;
    }

    const timestamp = new Date();

    // Back up main ladder
    const mainFileName = getBackupFileName('ladder', timestamp);
    const mainBackupPath = path.join(BACKUP_DIR, mainFileName);
    await fs.copyFile(TAB_FILE_PATH, mainBackupPath);
    lastBackupAt = Date.now();
    loggerLog('[SERVER]', `Created backup: ${mainFileName}`);

    // Back up all existing mini-game files
    const miniGamePaths = await getExistingMiniGamePaths();
    for (const miniGamePath of miniGamePaths) {
      const fileName = path.basename(miniGamePath, '.tab');
      const prefix = ladderToPrefix(fileName);
      const backupFileName = getBackupFileName(prefix, timestamp);
      const backupPath = path.join(BACKUP_DIR, backupFileName);
      await fs.copyFile(miniGamePath, backupPath);
      loggerLog('[SERVER]', `Created backup: ${backupFileName}`);
    }

    return mainBackupPath;
  } catch (error) {
    loggerLog('[SERVER]', `Failed to create backup: ${(error as Error).message}`);
    return null;
  }
}

async function ensureBackupDirectory(): Promise<void> {
  try {
    await fs.access(BACKUP_DIR);
  } catch {
    await fs.mkdir(BACKUP_DIR, { recursive: true });
  }
}

export async function restoreBackup(filename: string): Promise<boolean> {
  if (!isValidBackupName(filename)) {
    loggerLog('[SERVER]', `Rejected invalid backup filename: ${filename}`);
    return false;
  }

  const backupPath = path.join(BACKUP_DIR, filename);

  try {
    await fs.access(backupPath);
  } catch {
    loggerLog('[SERVER]', `Backup not found: ${filename}`);
    return false;
  }

  try {
    const targetPath = getTargetPathForBackup(filename);
    if (!targetPath) {
      loggerLog('[SERVER]', `Cannot determine target for backup: ${filename}`);
      return false;
    }
    const content = await fs.readFile(backupPath, 'utf-8');
    // Atomic + under the file lock so a restore can't interleave with route writes
    await withFileLock(async () => {
      const tmpPath = `${targetPath}.tmp`;
      await fs.writeFile(tmpPath, content, 'utf-8');
      await fs.rename(tmpPath, targetPath);
      invalidateLadderCache();
    });

    loggerLog('[SERVER]', `Restored from backup: ${filename} → ${path.basename(targetPath)}`);
    return true;
  } catch (error) {
    loggerLog('[SERVER]', `Failed to restore backup ${filename}: ${(error as Error).message}`);
    return false;
  }
}

export async function previewBackup(filename: string): Promise<string | null> {
  if (!isValidBackupName(filename)) {
    loggerLog('[SERVER]', `Rejected invalid backup filename: ${filename}`);
    return null;
  }

  const backupPath = path.join(BACKUP_DIR, filename);

  try {
    await fs.access(backupPath);
  } catch {
    loggerLog('[SERVER]', `Backup not found for preview: ${filename}`);
    return null;
  }

  try {
    const content = await fs.readFile(backupPath, 'utf-8');
    return content;
  } catch (error) {
    loggerLog('[SERVER]', `Failed to preview backup ${filename}: ${(error as Error).message}`);
    return null;
  }
}

export async function deleteBackup(filename: string): Promise<boolean> {
  if (!isValidBackupName(filename)) {
    loggerLog('[SERVER]', `Rejected invalid backup filename: ${filename}`);
    return false;
  }

  const backupPath = path.join(BACKUP_DIR, filename);

  try {
    await fs.unlink(backupPath);
    loggerLog('[SERVER]', `Deleted backup: ${filename}`);
    return true;
  } catch {
    loggerLog('[SERVER]', `Failed to delete backup: ${filename}`);
    return false;
  }
}

export async function rotateBackups(): Promise<void> {
  try {
    // Get all backup files
    try {
      await fs.access(BACKUP_DIR);
    } catch {
      return;
    }

    const files = await fs.readdir(BACKUP_DIR);

    // Group by prefix
    const groups = new Map<string, string[]>();
    for (const file of files) {
      if (!file.endsWith('.tab') || !file.includes('_backup_')) continue;
      const match = file.match(/^([a-z0-9_]+)_backup_/);
      if (match) {
        const prefix = match[1];
        if (!groups.has(prefix)) groups.set(prefix, []);
        groups.get(prefix)!.push(file);
      }
    }

    // Rotate each group independently
    for (const [prefix, groupFiles] of groups) {
      if (groupFiles.length > MAX_BACKUPS) {
        const sorted = [...groupFiles].sort();
        const toDelete = sorted.slice(0, sorted.length - MAX_BACKUPS);
        for (const file of toDelete) {
          await fs.unlink(path.join(BACKUP_DIR, file));
          loggerLog('[SERVER]', `Rotated out old backup: ${file}`);
        }
      }
    }
  } catch (error) {
    loggerLog('[SERVER]', `Backup rotation failed: ${(error as Error).message}`);
  }
}
