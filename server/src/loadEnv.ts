/**
 * Environment loader — side-effect module that MUST be the first import of
 * index.ts (and of any future entry point).
 *
 * Why a module instead of inline dotenv.config() calls in index.ts: ESM
 * evaluates ALL static imports before the importing module's body runs.
 * dataService.ts captures process.env.TAB_FILE_PATH / BACKUP_DIR at
 * module-evaluation time (and kicks off initializeDefaultLadder()), so
 * config() calls sitting in index.ts's body executed too late — .env values
 * were silently ignored for those paths. ESM evaluates a module's imports in
 * declaration order, so importing this module FIRST guarantees .env is
 * loaded before any other module body evaluates.
 */
import dotenv from 'dotenv';

// Load environment variables from multiple possible locations
dotenv.config({ path: '.env' });
dotenv.config({ path: '../.env' });