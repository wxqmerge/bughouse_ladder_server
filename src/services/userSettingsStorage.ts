/**
 * User Settings Storage
 * 
 * Stores per-user configuration in localStorage that persists across sessions:
 * - Server URL (e.g., "omen.com:3000") - empty = local mode
 * - API Key for authentication
 * 
 * Keys are per-ladder (derived from window.location) so different ladders are fully independent.
 * 
 * NOTE: This module does NOT import getKeyPrefix to avoid circular dependency with storageService.
 * The key derivation logic is duplicated here intentionally.
 */

import { gatedFetch } from '../utils/requestGate';
import { verifyApiKey } from '../utils/authCheck';
import { DEFAULT_GAME_RESULTS } from '../../shared/types';
import { derivePrefixFromLocation } from './storageService';

function getLadderPrefix(): string {
  return derivePrefixFromLocation(window.location.hostname, window.location.pathname);
}

export function getUserSettingsKey(): string {
  return getLadderPrefix() + 'ladder_user_settings';
}

export interface UserSettings {
  server: string;    // e.g., "omen.com:3000" or "http://localhost:3000" - empty = local mode
  apiKey: string;    // API key for authentication (optional)
  // Role the stored key was last verified as (via /api/auth/verify). Only
  // informational — every API request still authenticates with the raw key.
  apiKeyRole?: 'admin' | 'user' | '';
  // When the current apiKey was stored; drives the TTL below.
  apiKeyTs?: number;
}

// Stored keys must not sit in localStorage indefinitely (hiker-parity): after
// the TTL the key is dropped and the quick API-key dialog will ask again.
export const API_KEY_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function normalizeServerUrl(input: string): string {
  let url = input.trim();
  if (!url) return '';
  // Replace backslashes with forward slashes (Windows-style paths)
  url = url.replace(/\\/g, '/');
  // Ensure protocol is present
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = 'http://' + url;
  }
  return url;
}

/**
 * Load user settings from localStorage.
 * Enforces the stored-key TTL (hiker semantics): a key without a timestamp
 * is stamped now (self-heal for pre-TTL saves); an expired key is dropped,
 * keeping the server connection so the app stays in viewer mode.
 */
export const loadUserSettings = (): UserSettings => {
  try {
    const stored = localStorage.getItem(getUserSettingsKey());
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed === 'object') {
        const settings: UserSettings = {
          server: parsed.server || '',
          apiKey: parsed.apiKey || '',
          apiKeyRole: parsed.apiKeyRole === 'admin' || parsed.apiKeyRole === 'user' ? parsed.apiKeyRole : '',
          apiKeyTs: typeof parsed.apiKeyTs === 'number' ? parsed.apiKeyTs : 0,
        };
        if (settings.apiKey) {
          if (!settings.apiKeyTs) {
            settings.apiKeyTs = Date.now();
            localStorage.setItem(getUserSettingsKey(), JSON.stringify(settings));
          } else if (Date.now() - settings.apiKeyTs > API_KEY_TTL_MS) {
            console.debug('[UserSettings] Stored API key expired (TTL) — dropping key, staying in viewer mode');
            settings.apiKey = '';
            settings.apiKeyRole = '';
            settings.apiKeyTs = 0;
            localStorage.setItem(getUserSettingsKey(), JSON.stringify(settings));
          }
        }
        return settings;
      }
      return { server: '', apiKey: '' };
    }
  } catch (error) {
    console.error('[UserSettings] Failed to load settings:', error);
  }
  return { server: '', apiKey: '' };
};

/**
 * Save user settings to localStorage. The API-key timestamp is refreshed
 * whenever the key changes (and cleared when it is removed), so re-saving
 * unrelated settings never silently extends the key's life.
 */
export const saveUserSettings = (settings: UserSettings): void => {
  try {
    const normalizedServer = normalizeServerUrl(settings.server);
    let previous: Record<string, unknown> | null = null;
    try {
      previous = JSON.parse(localStorage.getItem(getUserSettingsKey()) || 'null');
    } catch {
      previous = null;
    }
    let apiKeyTs = settings.apiKeyTs ?? 0;
    if (settings.apiKey) {
      const keyUnchanged = !!(previous && previous.apiKey === settings.apiKey && typeof previous.apiKeyTs === 'number' && previous.apiKeyTs > 0);
      apiKeyTs = keyUnchanged ? (previous as { apiKeyTs: number }).apiKeyTs : Date.now();
    } else {
      apiKeyTs = 0;
    }
    // Callers that rebuild a bare {server, apiKey} (Settings save, every
    // per-action save) must not silently wipe a role that was verified
    // earlier for the SAME key; a changed or removed key resets the role
    // to '' until something re-verifies it (bootstrap / dialog / Settings).
    let apiKeyRole = settings.apiKeyRole;
    if (apiKeyRole === undefined) {
      const prevRole = previous && (previous.apiKeyRole === 'admin' || previous.apiKeyRole === 'user') ? previous.apiKeyRole : '';
      apiKeyRole = settings.apiKey && previous && previous.apiKey === settings.apiKey ? prevRole : '';
    }
    localStorage.setItem(getUserSettingsKey(), JSON.stringify({ ...settings, server: normalizedServer, apiKeyTs, apiKeyRole }));
    console.debug('[UserSettings] Saved settings:', { server: normalizedServer || '(empty)', apiKey: settings.apiKey ? '(set)' : '(empty)' });
  } catch (error) {
    console.error('[UserSettings] Failed to save settings:', error);
  }
};

/**
 * Patch the role of the currently stored key after background verification
 * (does not touch the key itself or the timestamp). When `expectedKey` is
 * given, the patch applies only while that exact key is still the stored
 * one — a slow background verify must not mislabel a key the user has
 * since replaced via the dialog or a new link.
 */
export function updateStoredKeyRole(role: 'admin' | 'user', expectedKey?: string): void {
  try {
    const stored = localStorage.getItem(getUserSettingsKey());
    if (!stored) return;
    const parsed = JSON.parse(stored);
    if (parsed && typeof parsed === 'object' && parsed.apiKey) {
      if (expectedKey !== undefined && parsed.apiKey !== expectedKey) return;
      parsed.apiKeyRole = role;
      localStorage.setItem(getUserSettingsKey(), JSON.stringify(parsed));
    }
  } catch (error) {
    console.error('[UserSettings] Failed to update stored key role:', error);
  }
}

/**
 * Clear user settings from localStorage
 */
const clearUserSettings = (): void => {
  localStorage.removeItem(getUserSettingsKey());
  console.debug('[UserSettings] Cleared user settings');
};

function getLastWorkingConfigKey(): string {
  return getLadderPrefix() + 'ladder_last_working_config';
}

export interface LastWorkingConfig {
  server: string;
  apiKey: string;
}

export function saveLastWorkingConfig(server: string, apiKey: string): void {
  try {
    const normalizedServer = normalizeServerUrl(server);
    localStorage.setItem(getLastWorkingConfigKey(), JSON.stringify({ server: normalizedServer, apiKey }));
  } catch (error) {
    console.error('[UserSettings] Failed to save last working config:', error);
  }
}

export function getLastWorkingConfig(): LastWorkingConfig | null {
  try {
    const stored = localStorage.getItem(getLastWorkingConfigKey());
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed === 'object' && typeof parsed.server === 'string' && typeof parsed.apiKey === 'string') {
        return { server: parsed.server, apiKey: parsed.apiKey };
      }
      console.warn('[UserSettings] Corrupted last working config in localStorage, ignoring');
      return null;
    }
  } catch (error) {
    console.error('[UserSettings] Failed to load last working config:', error);
  }
  return null;
}

function clearLastWorkingConfig(): void {
  localStorage.removeItem(getLastWorkingConfigKey());
  console.debug('[UserSettings] Cleared last working config');
}

/**
 * Load remote .tab or .xls file from URL (both are tab-separated format)
 * Stores content in sessionStorage for the splash screen to pick up
 */
export async function loadRemoteFile(fileUrl: string): Promise<{ success: boolean; filename?: string }> {
  try {
    const response = await gatedFetch(fileUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const text = await response.text();

    // Guard: reject trophy report files
    const firstLine = text.split('\n')[0]?.trim() || '';
    const trophyIndicators = ['DEBUG', 'TROPHY REPORT', 'Trophy Report', 'AWARDED TROPHIES', 'MINI-GAME PLAYERS'];
    if (trophyIndicators.some(ind => firstLine.startsWith(ind))) {
      alert('This is a trophy report file, not a ladder file. Trophy reports cannot be loaded as player data.');
      return { success: false };
    }
    if (!firstLine.startsWith('Group')) {
      if (!window.confirm('This file does not start with "Group" in the header row. It may not be a valid ladder file. Load it anyway?')) {
        return { success: false };
      }
    }

    const fileName = fileUrl.split('/').pop()?.split('?')[0] || 'ladder';
    
    sessionStorage.setItem('pendingFileContent', btoa(unescape(encodeURIComponent(text))));
    sessionStorage.setItem('pendingFileName', fileName);
    sessionStorage.setItem('pendingFileLoad', 'true');
    
    console.debug('[UserSettings] Remote file loaded:', fileName);
    return { success: true, filename: fileName };
  } catch (error) {
    console.error('[UserSettings] Failed to load remote file:', error);
    return { success: false };
  }
}

/**
 * Load config from URL query params or a URL fragment (hiker-style):
 *   ?config=1&server=http://host:port&key=abc123  → server connection
 *   ?config=2                                     → reset to local mode
 *   ?config=3&file=http://host/file.tab            → remote file load (.tab or .xls)
 *   ?config=4                                     → clear all game results, keep players
 *   #key=abc123 / #config=1&server=...&key=...     → same semantics, but the
 *       fragment is never sent to nginx/the server, so bootstrap keys cannot
 *       leak into access logs or history. Fragment params take precedence
 *       over query params of the same name; both are stripped after use.
 */
let configHandled = false;

export async function loadConfigFromUrl(): Promise<boolean> {
  const url = new URL(window.location.href);
  // Fragment params (everything after '#') are never sent to the server, so
  // one-time bootstrap links are safe to share. They override legacy query
  // params of the same name.
  const fragParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  const getParam = (name: string): string | null => fragParams.get(name) ?? url.searchParams.get(name);

  const configType = getParam('config');
  const keyOnly = getParam('key') && !configType;

  // Apply exactly once per page load. App re-renders used to re-run this on
  // every render, re-firing alerts and duplicating remote fetches.
  if (configHandled || (!configType && !keyOnly)) return false;
  configHandled = true;

  // Always strip config params (incl. key, incl. the whole fragment) so they
  // don't linger in the URL, get logged by proxies, or re-apply on the next
  // render/reload.
  const clearConfigParams = () => {
    url.searchParams.delete('config');
    url.searchParams.delete('server');
    url.searchParams.delete('key');
    url.searchParams.delete('file');
    url.hash = '';
    window.history.replaceState({}, '', url.toString());
  };

  // Background role verification for a freshly stored key (non-blocking; the
  // dialog / badge refresh on next load if this never completes).
  const verifyStoredKeyInBackground = (serverUrl: string, apiKey: string) => {
    if (!serverUrl || !apiKey.trim()) return;
    void verifyApiKey(serverUrl, apiKey).then((role) => {
      if (role) updateStoredKeyRole(role, apiKey);
    });
  };

  // Shortcut: ?key=... alone → connect to current origin
  if (keyOnly) {
    const apiKey = (getParam('key') || '').trim();
    const server = normalizeServerUrl(window.location.origin);
    saveUserSettings({
      server,
      apiKey,
    });
    verifyStoredKeyInBackground(server, apiKey);
    clearConfigParams();
    return true;
  }

  // Server connection: ?config=1&server=...&key=...
  if (configType === '1') {
    const serverUrl = getParam('server') || '';
    const apiKey = getParam('key') || '';

    if (!serverUrl.trim()) {
      alert('Missing server URL. Use: ?config=1&server=http://host:port&key=yourkey');
      clearConfigParams();
      return false;
    }

    const normalized = normalizeServerUrl(serverUrl);

    // Validate the target before persisting the API key against it:
    // http(s) only, no embedded credentials, and an explicit confirmation
    // for foreign origins — otherwise a decoy link could exfiltrate the
    // stored key to an attacker-controlled host on every request.
    let parsed: URL | null = null;
    try {
      parsed = new URL(normalized);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      alert(`Invalid server URL: ${serverUrl}\n\nUse an http(s) URL without credentials.`);
      clearConfigParams();
      return false;
    }
    if (parsed.origin !== window.location.origin) {
      const trusted = window.confirm(
        `Connect this ladder to:\n\n${normalized}\n\nYour API key will be stored for that server. Continue only if you trust it.`
      );
      if (!trusted) {
        clearConfigParams();
        return false;
      }
    }

    saveUserSettings({
      server: normalized,
      apiKey: apiKey.trim(),
    });
    verifyStoredKeyInBackground(normalized, apiKey);
  }
  
  // Remote file load: ?config=3&file=http://host/file.tab
  else if (configType === '3') {
    const fileUrl = getParam('file');
    
    if (!fileUrl) {
      alert('Missing file URL. Use: ?config=3&file=http://host/file.tab');
      clearConfigParams();
      return false;
    }

    const result = await loadRemoteFile(fileUrl);
    if (result.success) {
      alert(`Loaded file: ${result.filename}\n\nThe app will reload to apply.`);
      setTimeout(() => window.location.reload(), 1000);
    } else {
      alert('Failed to load file from URL. Check the URL and try again.');
    }
  }
  
  // Local mode reset: ?config=2 (no parameters)
  else if (configType === '2') {
    clearUserSettings();
    clearLastWorkingConfig();
    sessionStorage.removeItem('pendingFileLoad');
    sessionStorage.removeItem('pendingFileContent');
    sessionStorage.removeItem('pendingFileName');
    alert('Reset to local mode.\n\nThe app will reload to apply.');
    setTimeout(() => window.location.reload(), 500);
  }

  // Clear all game results, keep players: ?config=4
  else if (configType === '4') {
    if (!window.confirm('This will clear ALL game results for every player.\nPlayer names and ratings will be kept.\n\nContinue?')) {
      clearConfigParams();
      return false;
    }

    const settings = loadUserSettings();
    const prefix = getLadderPrefix();

    if (settings.server) {
      // SERVER mode: call admin API
      const serverUrl = normalizeServerUrl(settings.server);
      gatedFetch(`${serverUrl}/api/admin/clear-results`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { 'x-api-key': settings.apiKey } : {}),
        },
      })
        .then(async (res) => {
          if (res.status === 401 || res.status === 403) {
            throw new Error(`HTTP ${res.status} — clearing all results requires the ADMIN key (the stored key must be an admin key)`);
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (data.success) {
            alert(`Cleared results for ${data.data.cleared} players.\n\nThe app will reload to apply.`);
            setTimeout(() => window.location.reload(), 500);
          } else {
            alert('Failed to clear results: ' + (data.error?.message || 'Unknown error'));
          }
        })
        .catch((err) => {
          console.error('[Config] Failed to clear results:', err);
          alert('Failed to clear results. Check your connection and try again.');
        });
    } else {
      // LOCAL mode: clear gameResults from localStorage
      const playersKey = prefix + 'ladder_players';
      const stored = localStorage.getItem(playersKey);
      if (stored) {
        try {
          const players = JSON.parse(stored);
          let cleared = 0;
          if (Array.isArray(players)) {
            for (const player of players) {
              if (player && Array.isArray(player.gameResults)) {
                player.gameResults = [...DEFAULT_GAME_RESULTS];
                cleared++;
              }
            }
            localStorage.setItem(playersKey, JSON.stringify(players));
          }
          alert(`Cleared results for ${cleared} players.\n\nThe app will reload to apply.`);
          setTimeout(() => window.location.reload(), 500);
        } catch (err) {
          console.error('[Config] Failed to parse players:', err);
          alert('Failed to clear results. Corrupted player data.');
        }
      } else {
        alert('No player data found in localStorage.');
        return false;
      }
    }
  }
  
  else {
    console.warn(`[USER_SETTINGS] Unknown config type: ${configType}. Use ?config=1 (server), ?config=2 (local), ?config=3 (file), or ?config=4 (clear results).`);
    clearConfigParams();
    return false;
  }

  // Clear the config params from the URL (so reload doesn't re-apply, and
  // the API key stops being present in access logs)
  clearConfigParams();

  return true;
}
