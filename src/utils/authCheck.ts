// API-key verification against the server's /api/auth/verify endpoint
// (hiker-compatible endpoint design, extended to identify bughouse's
// admin vs user roles). Used by the quick API-key dialog and by the
// TTL re-verification of stored keys.
import { gatedFetch, apiKeyHeaders } from './requestGate';

export type KeyRole = 'admin' | 'user';

/**
 * Verify a key against the given server. Returns the key's role, or null
 * when the key is missing/wrong (401), the server has no keys configured
 * (403), the server is unreachable, or the payload is unexpected.
 */
export async function verifyApiKey(serverUrl: string, apiKey: string): Promise<KeyRole | null> {
  const trimmed = apiKey.trim();
  if (!serverUrl || !trimmed) return null;
  try {
    const response = await gatedFetch(`${serverUrl}/api/auth/verify`, {
      headers: apiKeyHeaders(trimmed),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const role = data?.data?.role;
    return role === 'admin' || role === 'user' ? role : null;
  } catch {
    return null;
  }
}
