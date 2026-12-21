import { loadUserSettings, saveUserSettings, saveLastWorkingConfig } from '../services/userSettingsStorage';
import { gatedFetch } from './requestGate';

/**
 * Extract the ladder project name from a URL path. Supports the root-served
 * form (/<name>/ — hiker-style publish without a /dist/ hop) as well as the
 * legacy /<name>/dist/ form.
 *
 * Root-form names must contain "ladder" (the convention deploy/update-all.sh
 * already relies on), so unrelated paths on shared parent hosts (a travel app
 * living at /travel/ on the same box) are never mistaken for a ladder app.
 * The legacy /dist/ form stays permissive to keep existing deployments
 * auto-detecting exactly as before.
 */
export function extractProjectNameFromPath(pathname: string): string | null {
  const rootMatch = pathname.match(/^\/([a-z0-9][a-z0-9-]*ladder[a-z0-9-]*)(?:\/index\.html)?\/?$/);
  if (rootMatch) return rootMatch[1];
  const legacyMatch = pathname.match(/^\/([^/]+)\/dist(?:\/.*)?$/);
  return legacyMatch ? legacyMatch[1] : null;
}

// Connection state tracking
let connectionState: {
  configuredForServer: boolean;
  serverUrl: string | null; // Current server URL (for display)
  serverReachable: boolean | null; // null = not yet tested
  lastCheckTime: number;
  previousMode: string | null; // Track mode changes
} = {
  configuredForServer: false,
  serverUrl: null,
  serverReachable: null,
  lastCheckTime: 0,
  previousMode: null,
};

let lastSavedServer: string = '';
let lastSavedApiKey: string = '';

/**
 * Get the current connection state (read-only snapshot)
 */
export function getConnectionState(): { configuredForServer: boolean; serverUrl: string | null } {
  return {
    configuredForServer: connectionState.configuredForServer,
    serverUrl: connectionState.serverUrl,
  };
}

/**
 * Check if a server URL is valid for this deployment pattern.
 * https URLs must have a project subdomain prefix (e.g., dc-dojo-ladder.example.com).
 * http URLs (localhost, IP addresses) don't need a prefix.
 */
export function isValidServerUrl(url: string, currentHostname?: string): boolean {
  if (!url || !url.startsWith('http')) return false;
  
  try {
    const parsed = new URL(url);
    
    // http URLs (localhost, IP addresses) are always valid
    if (parsed.protocol === 'http:') return true;
    
    // https URLs must have a subdomain prefix
    if (parsed.protocol === 'https:') {
      const hostname = parsed.hostname;
      if (!currentHostname) {
        currentHostname = window.location.hostname;
      }
      // Same-origin is VALID: current deployments serve the app and the API
      // from ONE tunnel host (https://<public-host>/<instance>/dist/), and the
      // #key= flow stores the page origin as the server URL — rejecting it
      // broke exactly those deployments on the next load.
      if (hostname === currentHostname) return true;
      // Must be a subdomain of the current hostname
      if (!hostname.endsWith('.' + currentHostname)) return false;
      return true;
    }
  } catch {
    return false;
  }
  
  return false;
}

/**
 * Validate that a server URL actually responds with API routes.
 * Returns true only if /api/ladder returns 200 (not 404).
 */
export async function validateServerUrl(url: string): Promise<boolean> {
  if (!url || !url.startsWith('http')) return false;
  
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    
    const response = await gatedFetch(`${url}/api/ladder`, {
      method: 'GET',
      signal: controller.signal,
    });
    
    clearTimeout(timeoutId);
    
    // Must return 200 - 404 means no API routes
    return response.ok;
  } catch {
    return false;
  }
}

function shouldSaveLastWorkingConfig(server: string, apiKey: string): boolean {
  return server !== lastSavedServer || apiKey !== lastSavedApiKey;
}

function markLastWorkingConfigSaved(server: string, apiKey: string): void {
  lastSavedServer = server;
  lastSavedApiKey = apiKey;
}

// Callback for mode changes
let onModeChangeCallback: ((newMode: string, oldMode: string) => void) | null = null;

// Retry interval ID
let retryIntervalId: number | null = null;

/**
 * Set callback for mode changes
 */
export function onModeChange(callback: (newMode: string, oldMode: string) => void): void {
  onModeChangeCallback = callback;
}

/**
  * Initialize connection state based on configuration
  * Reads ONLY from localStorage user settings - no env fallback
  */
 export async function initializeConnectionState(): Promise<void> {
 // Read from localStorage user settings only
    try {
      const userSettings = loadUserSettings();
      if (userSettings.server && userSettings.server.trim()) {
        const serverUrl = userSettings.server.trim();
        // Validate stored server URL before using it
        if (!isValidServerUrl(serverUrl)) {
console.debug('[mode.ts] Stored server URL invalid (missing subdomain prefix), clearing and re-running auto-detection');
          // Clear the invalid stored URL via saveUserSettings so the key's TTL
          // stamp (apiKeyTs) and role survive — the old bare setItem wrote a
          // bare object and silently reset the 14-day expiry clock.
          const settings = loadUserSettings();
          saveUserSettings({ server: '', apiKey: settings.apiKey });
        } else {
          const isValid = await validateServerUrl(serverUrl);
          if (!isValid) {
console.debug('[mode.ts] Stored server URL unreachable, clearing and re-running auto-detection');
            const settings = loadUserSettings();
            saveUserSettings({ server: '', apiKey: settings.apiKey });
          } else {
            connectionState.configuredForServer = true;
            connectionState.serverUrl = serverUrl;
            connectionState.serverReachable = null;
            connectionState.lastCheckTime = Date.now();
            connectionState.previousMode = null;
            lastSavedServer = '';
            lastSavedApiKey = '';
            return;
          }
        }
      }
    } catch (err) {
      console.error('[mode.ts] Failed to read user settings:', err);
    }
   
  // No server configured - try same-origin auto-detection
   let autoDetectedUrl: string | null = null;
   const pathname = window.location.pathname;
   const subdomainMatch = extractProjectNameFromPath(pathname);
   const origin = window.location.origin;
console.debug('[mode.ts] Auto-detect: origin=', origin, 'subdomainPath=', !!subdomainMatch);

   // Same-origin check ALWAYS runs: current deployments serve app AND API from
   // ONE tunnel host (https://<host>/<instance>/dist/), so a /dist/ path does
   // NOT imply a subdomain API. The subdomain candidate below remains the
   // fallback (it is gated on !autoDetectedUrl).
     try {
       // Step 1: Check same-origin first
       const healthController = new AbortController();
       const healthTimeoutId = setTimeout(() => healthController.abort(), 3000);

       const healthResponse = await gatedFetch(`${origin}/health`, {
         method: 'GET',
         signal: healthController.signal,
       });
       clearTimeout(healthTimeoutId);
console.debug('[mode.ts] Auto-detect: /health status=', healthResponse.status, 'ok=', healthResponse.ok);

       const healthOk = healthResponse.ok;

       const apiController = new AbortController();
       const apiTimeoutId = setTimeout(() => apiController.abort(), 3000);

       const apiResponse = await gatedFetch(`${origin}/api/ladder`, {
         method: 'GET',
         signal: apiController.signal,
       });
       clearTimeout(apiTimeoutId);
console.debug('[mode.ts] Auto-detect: /api/ladder status=', apiResponse.status, 'ok=', apiResponse.ok);

       const apiOk = apiResponse.ok || apiResponse.status === 401 || apiResponse.status === 403;
        if (apiResponse.status === 401 || apiResponse.status === 403) {
          console.warn(`[mode.ts] Auto-detect: /api/ladder returned ${apiResponse.status} — server reachable but auth failed. Check API key in Settings.`);
        }

       if (healthOk && apiOk) {
         autoDetectedUrl = origin.replace(/\/$/, '');
console.debug('[mode.ts] Same-origin auto-detected:', autoDetectedUrl);
       } else {
console.debug('[mode.ts] Same-origin detection FAILED: healthOk=', healthOk, 'apiOk=', apiOk);
       }
     } catch (e) {
console.debug('[mode.ts] Same-origin detection threw error:', (e as Error).message);
     }

  // Step 2: If same-origin failed, try subdomain-based detection
    if (!autoDetectedUrl) {
     try {
       const hostname = window.location.hostname;

        // Extract project name from path (e.g., /my-project/dist/ or root-served /my-ladder/)
        const projectName = extractProjectNameFromPath(pathname);
        if (projectName) {
         const candidateUrl = `https://${projectName}.${hostname}`;
console.debug('[mode.ts] Subdomain candidate from path:', projectName, '→', candidateUrl);

         // Validate candidate
         const healthController = new AbortController();
         const healthTimeoutId = setTimeout(() => healthController.abort(), 3000);

         let healthOk = false;
         try {
           const healthResponse = await gatedFetch(`${candidateUrl}/health`, {
             method: 'GET',
             signal: healthController.signal,
           });
           clearTimeout(healthTimeoutId);
console.debug('[mode.ts] Subdomain check: /health status=', healthResponse.status);
           healthOk = healthResponse.ok || healthResponse.status === 404;
         } catch {
           clearTimeout(healthTimeoutId);
         }

         if (healthOk) {
           const apiController = new AbortController();
           const apiTimeoutId = setTimeout(() => apiController.abort(), 3000);

           let apiOk = false;
           let apiStatus = 0;
           try {
             const apiResponse = await gatedFetch(`${candidateUrl}/api/ladder`, {
               method: 'GET',
               signal: apiController.signal,
             });
             clearTimeout(apiTimeoutId);
             apiStatus = apiResponse.status;
console.debug('[mode.ts] Subdomain check: /api/ladder status=', apiStatus);
             apiOk = apiResponse.ok || apiResponse.status === 401 || apiResponse.status === 403;
              if (apiResponse.status === 401 || apiResponse.status === 403) {
                console.warn(`[mode.ts] Subdomain check: /api/ladder returned ${apiResponse.status} — server reachable but auth failed. Check API key in Settings.`);
              }
            } catch (e) {
             clearTimeout(apiTimeoutId);
console.debug('[mode.ts] Subdomain check: /api/ladder error:', (e as Error).message);
           }

           if (apiOk) {
             autoDetectedUrl = candidateUrl;
console.debug('[mode.ts] Subdomain auto-detected:', autoDetectedUrl);
           } else {
console.debug('[mode.ts] Subdomain detection FAILED: apiOk=', apiOk, 'apiStatus=', apiStatus);
           }
         } else {
console.debug('[mode.ts] Subdomain /health check failed');
         }
       } else {
console.debug('[mode.ts] No project name found in path:', pathname, '(expected /<name>/ or /<name>/dist/)');
       }
     } catch (e) {
console.debug('[mode.ts] Subdomain detection threw error:', (e as Error).message);
     }
   }
   
   // Step 3: Use auto-detected URL if found
   if (autoDetectedUrl) {
     connectionState.configuredForServer = true;
     connectionState.serverUrl = autoDetectedUrl;
     connectionState.serverReachable = true;
     connectionState.lastCheckTime = Date.now();
     connectionState.previousMode = null;
     lastSavedServer = '';
     lastSavedApiKey = '';
     return;
   }
   
   // No server configured - local mode
   connectionState.configuredForServer = false;
   connectionState.serverUrl = null;
   connectionState.serverReachable = null;
   connectionState.lastCheckTime = Date.now();
   connectionState.previousMode = null;
  }

/**
 * Test if the server is reachable
 */
export async function testServerConnection(): Promise<boolean> {
  // Use server URL from connection state (set from user settings or env)
  const apiUrl = connectionState.serverUrl;
  if (!apiUrl || !apiUrl.startsWith('http')) {
    return false;
  }

  // Report status for long-running operations
  (window as any).__ladder_setStatus?.(`Connecting to ${new URL(apiUrl).hostname}...`);
  
  // Step 1: Check /health endpoint
  const healthController = new AbortController();
  const healthTimeoutId = setTimeout(() => healthController.abort(), 3000);
  
  let healthOk = false;
  let healthStatus = 0;
  try {
    const healthResponse = await gatedFetch(`${apiUrl}/health`, {
      method: 'GET',
      signal: healthController.signal,
    });
    clearTimeout(healthTimeoutId);
    healthStatus = healthResponse.status;
    healthOk = healthResponse.ok || healthResponse.status === 404;
  } catch (e) {
    clearTimeout(healthTimeoutId);
console.debug('[mode.ts] testServerConnection: /health error:', (e as Error).message);
    return false;
  }
  
  if (!healthOk) {
console.debug('[mode.ts] testServerConnection: /health not ok (status', healthStatus, ')');
    return false;
  }
  
  // Health check passed - server is reachable. Skip /api/ladder check since
  // LadderForm already fetches it for data, making this redundant.
  const settings = loadUserSettings();
  if (shouldSaveLastWorkingConfig(apiUrl, settings.apiKey)) {
    saveLastWorkingConfig(apiUrl, settings.apiKey);
    markLastWorkingConfigSaved(apiUrl, settings.apiKey);
  }
  return true;
}

/**
 * Update connection state based on actual connectivity
 */
export async function updateConnectionState(): Promise<void> {
  if (!connectionState.configuredForServer) {
    return; // Nothing to check
  }
  
  const oldMode = getProgramMode();
  const isReachable = await testServerConnection();
  connectionState.serverReachable = isReachable;
  connectionState.lastCheckTime = Date.now();
  
  const newMode = getProgramMode();
  
  // Notify callback if mode changed
  if (oldMode !== newMode && onModeChangeCallback) {
    connectionState.previousMode = oldMode;
    onModeChangeCallback(newMode, oldMode);
  }
}

/**
 * Start periodic server reachability checks (every 10 seconds)
 * Automatically switches to local mode if server becomes unreachable
 */
export function startPeriodicChecks(): void {
  // Clear existing interval if any
  if (retryIntervalId !== null) {
    window.clearInterval(retryIntervalId);
    retryIntervalId = null;
  }
  
  // Check every 10 seconds
  retryIntervalId = window.setInterval(async () => {
    await updateConnectionState();
  }, 10000); // 10 seconds
}

/**
 * Stop periodic server reachability checks
 */
export function stopPeriodicChecks(): void {
  if (retryIntervalId !== null) {
    window.clearInterval(retryIntervalId);
    retryIntervalId = null;
  }
}

/**
 * Program mode enum for type safety
 * 'local' = no server configured, standalone operation
 * 'server_down' = server configured but unreachable
 * 'server' = server configured and reachable (production or localhost)
 */
export type ProgramMode = 'local' | 'server_down' | 'server';

/**
 * Detects the current program mode based on ACTUAL behavior
 * @returns mode string
 */
export function getProgramMode(): ProgramMode {
  // If configured for server but it's unreachable, we're in server down mode
  if (connectionState.configuredForServer) {
    if (connectionState.serverReachable === false) {
      return 'server_down'; // Server unreachable = limited functionality
    }
    return 'server'; // Server configured and reachable
  }
  
  // No server configured = local mode (standalone with localStorage)
  return 'local'; // Local mode
}



/**
 * Gets the version string with mode indicator
 * @returns Version string like "v1.0.2-local" or "v1.0.2-server"
 */
export function getVersionString(): string {
  const version = import.meta.env.PACKAGE_VERSION;
  const mode = getProgramMode();
  const modeName = mode === 'local' ? 'local' : mode === 'server_down' ? 'server-down' : 'server';
  return `v${version}-${modeName}`;
}

/**
 * Check if currently in local mode (no server configured)
 */
export function isLocalMode(): boolean {
  return getProgramMode() === 'local';
}

/**
 * Check if currently in server down mode (server configured but unreachable)
 */
export function isServerDownMode(): boolean {
  return getProgramMode() === 'server_down';
}



