/**
 * CORS origin allowlist parsing & validation (audit round 6).
 *
 * The cors package matches origins by exact string, so a config typo
 * (`mydomain.com` without scheme, a trailing path, a stray `*` mixed into a
 * list) previously either silently disabled a client or crashed startup with
 * an opaque `new URL()` TypeError from the helmet CSP block. All rules now
 * live here and throw descriptive errors the boot sequence prints verbatim:
 *
 * - unset / blank                     → ['*'] wildcard (dev convenience)
 * - wildcard in production            → refused (must be an explicit list)
 * - '*' as the sole entry             → wildcard
 * - '*' mixed with explicit origins   → error (cors matches it literally — silently dead)
 * - non-http(s) scheme, unparseable,
 *   or path/trailing-path component   → error
 * - explicit entries are normalized via new URL(entry).origin
 *   (so `https://x.com/` becomes `https://x.com`)
 */

export interface CorsConfig {
  /** Normalized origins, or ['*'] when wildcard. */
  origins: string[];
  wildcard: boolean;
}

export function parseCorsConfig(
  raw: string | undefined | null,
  nodeEnv: string | undefined,
): CorsConfig {
  const entries = (raw ?? '').split(',').map((o) => o.trim()).filter((o) => o);

  if (entries.length === 0 || (entries.length === 1 && entries[0] === '*')) {
    if (nodeEnv === 'production') {
      throw new Error(
        'CORS_ORIGINS must be set to an explicit comma-separated origin list in production — the wildcard default is only allowed outside production (e.g. CORS_ORIGINS=https://your-domain.com)'
      );
    }
    return { origins: ['*'], wildcard: true };
  }

  if (entries.includes('*')) {
    throw new Error(
      `CORS_ORIGINS contains '*' mixed with explicit origins ("${raw}") — '*' is only valid as the sole entry`
    );
  }

  const origins: string[] = [];
  for (const entry of entries) {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new Error(
        `CORS_ORIGINS contains an invalid URL: "${entry}" — use a full origin like https://your-domain.com (scheme required, no path)`
      );
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(
        `CORS_ORIGINS entry "${entry}" must use the http or https scheme`
      );
    }
    if (url.pathname !== '' && url.pathname !== '/') {
      throw new Error(
        `CORS_ORIGINS entry "${entry}" must be an origin without a path (got "${url.pathname}")`
      );
    }
    origins.push(url.origin);
  }

  return { origins, wildcard: false };
}
