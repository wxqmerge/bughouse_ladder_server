// Tests for the hiker-style access plumbing: root-URL project detection,
// stored-key TTL, URL-fragment (/#key=) bootstrap, and the legacy /dist/
// localStorage prefix migration.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { extractProjectNameFromPath } from '../../utils/mode';

// localStorage mock (jsdom's survives page-less tests but we want a reset)
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (index: number) => Object.keys(store)[index] ?? null,
  };
})();
Object.defineProperty(window, 'localStorage', { value: localStorageMock, configurable: true });

function setLocation(pathname: string, hash = '') {
  Object.defineProperty(window, 'location', {
    value: {
      hostname: 'rel.example.com',
      pathname,
      hash,
      origin: 'https://rel.example.com',
      href: `https://rel.example.com${pathname}${hash}`,
      reload: vi.fn(),
    },
    writable: true,
    configurable: true,
  });
  vi.stubGlobal('history', {
    replaceState: (_s: unknown, _t: string, url?: string | URL | null) => {
      const u = new URL(String(url ?? 'https://rel.example.com/'), 'https://rel.example.com');
      setLocation(u.pathname, u.hash);
    },
  });
}

describe('extractProjectNameFromPath', () => {
  it('matches root-served ladder paths', () => {
    expect(extractProjectNameFromPath('/bughouse-ladder/')).toBe('bughouse-ladder');
    expect(extractProjectNameFromPath('/bughouse-ladder')).toBe('bughouse-ladder');
    expect(extractProjectNameFromPath('/round-robin-ladder/index.html')).toBe('round-robin-ladder');
    expect(extractProjectNameFromPath('/dev-ladder/')).toBe('dev-ladder');
  });

  it('still matches legacy /dist/ paths (permissive, any project name)', () => {
    expect(extractProjectNameFromPath('/bughouse-ladder/dist/')).toBe('bughouse-ladder');
    expect(extractProjectNameFromPath('/my-project/dist/index.html')).toBe('my-project');
  });

  it('rejects non-ladder root paths and the bare root', () => {
    expect(extractProjectNameFromPath('/travel/')).toBeNull();
    expect(extractProjectNameFromPath('/')).toBeNull();
    expect(extractProjectNameFromPath('/blog/my-ladder-post/')).toBeNull();
    expect(extractProjectNameFromPath('/some-app/page')).toBeNull();
  });
});

describe('user settings stored-key TTL', () => {
  beforeEach(() => {
    localStorageMock.clear();
    setLocation('/bughouse-ladder/');
  });

  async function freshModule() {
    vi.resetModules();
    return await import('../../services/userSettingsStorage');
  }

  it('drops a stored key older than the TTL, keeping the server', async () => {
    const mod = await freshModule();
    const key = mod.getUserSettingsKey();
    const ageMs = 15 * 24 * 60 * 60 * 1000; // > 14-day TTL
    localStorageMock.setItem(key, JSON.stringify({
      server: 'https://bughouse-ladder.example.com',
      apiKey: 'secret',
      apiKeyTs: Date.now() - ageMs,
    }));

    const settings = mod.loadUserSettings();
    expect(settings.apiKey).toBe('');
    expect(settings.server).toBe('https://bughouse-ladder.example.com');
    // and it was persisted (key stays dropped across reloads)
    expect(JSON.parse(localStorageMock.getItem(key)!).apiKey).toBe('');
  });

  it('self-heals a stored key that predates the timestamp system', async () => {
    const mod = await freshModule();
    const key = mod.getUserSettingsKey();
    localStorageMock.setItem(key, JSON.stringify({ server: '', apiKey: 'legacy-secret' }));

    const settings = mod.loadUserSettings();
    expect(settings.apiKey).toBe('legacy-secret');
    expect(typeof settings.apiKeyTs).toBe('number');
    expect(settings.apiKeyTs! - Date.now()).toBeLessThan(60_000);
  });

  it('refreshes the timestamp only when the key changes', async () => {
    const mod = await freshModule();
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k1' });
    const first = mod.loadUserSettings();
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k1' });
    const sameKey = mod.loadUserSettings();
    expect(sameKey.apiKeyTs).toBe(first.apiKeyTs);
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k2' });
    const newKey = mod.loadUserSettings();
    expect(newKey.apiKeyTs).toBeGreaterThanOrEqual(first.apiKeyTs!);
  });
});

describe('stored key role: patch pinning and save-time preservation', () => {
  beforeEach(() => {
    localStorageMock.clear();
    setLocation('/bughouse-ladder/');
  });

  async function freshModule() {
    vi.resetModules();
    return await import('../../services/userSettingsStorage');
  }

  it('updateStoredKeyRole only patches while the verified key is still the stored one', async () => {
    const mod = await freshModule();
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k1', apiKeyRole: 'user' });
    // user swapped the key via the dialog before the slow verify landed
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k2', apiKeyRole: '' });
    mod.updateStoredKeyRole('admin', 'k1');
    expect(mod.loadUserSettings().apiKeyRole).toBe('');
    // ...a verify for the key that IS stored does patch
    mod.updateStoredKeyRole('admin', 'k2');
    expect(mod.loadUserSettings().apiKeyRole).toBe('admin');
  });

  it('a save with the SAME key keeps the previously verified role', async () => {
    const mod = await freshModule();
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k1', apiKeyRole: 'admin' });
    // bare {server, apiKey} saves (Settings, per-action saves) must not wipe it
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k1' });
    expect(mod.loadUserSettings().apiKeyRole).toBe('admin');
  });

  it('a save with a NEW key resets the role until it is re-verified', async () => {
    const mod = await freshModule();
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k1', apiKeyRole: 'admin' });
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k2' });
    expect(mod.loadUserSettings().apiKeyRole).toBe('');
  });

  it('removing the key clears the role', async () => {
    const mod = await freshModule();
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: 'k1', apiKeyRole: 'admin' });
    mod.saveUserSettings({ server: 'https://s.example.com', apiKey: '' });
    expect(mod.loadUserSettings().apiKeyRole).toBe('');
  });
});

describe('fragment bootstrap (#key=)', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.unstubAllGlobals();
    setLocation('/bughouse-ladder/', '#key=frag-secret');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { role: 'admin' } }),
    }));
  });

  it('stores the fragment key, clears the fragment, and records the verified role', async () => {
    vi.resetModules();
    const mod = await import('../../services/userSettingsStorage');
    const applied = await mod.loadConfigFromUrl();
    expect(applied).toBe(true);
    const settings = mod.loadUserSettings();
    expect(settings.apiKey).toBe('frag-secret');
    // fragment stripped from the URL
    expect(window.location.hash).toBe('');
    // background role verification lands (fetch mock returns admin)
    await vi.waitFor(() => {
      expect(mod.loadUserSettings().apiKeyRole).toBe('admin');
    });
  });
});

describe('migrateLegacyLocationKeys (dist → root prefix)', () => {
  beforeEach(() => {
    localStorageMock.clear();
    setLocation('/bughouse-ladder/');
  });

  it('copies legacy dist-prefixed keys to the root-path prefix', async () => {
    vi.resetModules();
    vi.doMock('../../services/dataService', () => ({
      dataService: { getMode: () => 'LOCAL', getConfigServerUrl: () => '' },
      DataServiceMode: { LOCAL: 'LOCAL', DEVELOPMENT: 'DEVELOPMENT', SERVER: 'SERVER' },
    }));
    const { migrateLegacyLocationKeys, getKeyPrefix } = await import('../../services/storageService');

    const legacyPrefix = 'ladder_rel_example_com_bughouse_ladder_dist_';
    localStorageMock.setItem(legacyPrefix + 'ladder_players', '[{"rank":1}]');
    localStorageMock.setItem(legacyPrefix + 'ladder_user_settings', '{"server":"x"}');

    migrateLegacyLocationKeys();

    const newPrefix = getKeyPrefix();
    expect(newPrefix).toBe('ladder_rel_example_com_bughouse_ladder_');
    expect(localStorageMock.getItem(newPrefix + 'ladder_players')).toBe('[{"rank":1}]');
    expect(localStorageMock.getItem(newPrefix + 'ladder_user_settings')).toBe('{"server":"x"}');
    // legacy keys are preserved (rollback-safe copy, not move)
    expect(localStorageMock.getItem(legacyPrefix + 'ladder_players')).not.toBeNull();
  });

  it('does not overwrite newer keys at the current prefix', async () => {
    vi.resetModules();
    vi.doMock('../../services/dataService', () => ({
      dataService: { getMode: () => 'LOCAL', getConfigServerUrl: () => '' },
      DataServiceMode: { LOCAL: 'LOCAL', DEVELOPMENT: 'DEVELOPMENT', SERVER: 'SERVER' },
    }));
    const { migrateLegacyLocationKeys, getKeyPrefix } = await import('../../services/storageService');

    localStorageMock.setItem('ladder_rel_example_com_bughouse_ladder_dist_ladder_players', '[{"old":true}]');
    localStorageMock.setItem(getKeyPrefix() + 'ladder_players', '[{"new":true}]');

    migrateLegacyLocationKeys();

    expect(localStorageMock.getItem(getKeyPrefix() + 'ladder_players')).toBe('[{"new":true}]');
  });
});
