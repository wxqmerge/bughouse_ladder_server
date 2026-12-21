/**
 * Debug utility for conditional logging based on settings
 */

import { getSettings } from '../services/storageService';
import { shouldLog as sharedShouldLog } from '../../shared/utils/debugUtils';

export function getDebugLevel(): number {
  const settings = getSettings();
  return settings.debugLevel ?? 5;
}

// Delegates to the shared implementation (single source of truth) so the
// frontend, the server, and the app all agree on debugLevel semantics.
export function shouldLog(debugThreshold: number): boolean {
  return sharedShouldLog(debugThreshold);
}

/**
 * Log a user click action. Only fires when debugLevel <= 5.
 * Usage: debugClick('Settings')  -> console: [CLICK]->Settings
 */
export function debugClick(label: string): void {
  if (shouldLog(5)) {
    console.debug(`[CLICK]->${label}`);
  }
}

/**
 * Log a user text input. Only fires when debugLevel <= 5.
 * The VALUE is never logged: call sites include API keys and player PII
 * (name/phone/school/room/info), and the default debugLevel (5) already
 * passes this threshold — masking here keeps every current and future
 * call site safe without auditing each one.
 * Usage: debugInput('Server URL', 'http://localhost:3000')  -> console: [INPUT]->Server URL (len 22)
 */
export function debugInput(label: string, value: string): void {
  if (shouldLog(5)) {
    console.debug(`[INPUT]->${label} (len ${value?.length ?? 0})`);
  }
}
