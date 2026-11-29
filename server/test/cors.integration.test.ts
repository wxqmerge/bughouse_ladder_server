/**
 * CORS integration test (audit round 6).
 *
 * Boots the real app (listen on an ephemeral port) with an explicit origin
 * allowlist and asserts the emitted headers — including the regression that
 * the SSE route must NOT hard-set Access-Control-Allow-Origin: * (which used
 * to override the allowlist).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Must be set BEFORE index.ts is imported — the cors config is built at
// import time and dotenv does not override already-set variables.
process.env.CORS_ORIGINS = 'https://cors-test.example';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.TAB_FILE_PATH = join(tmpdir(), 'cors-test-ladder.tab');

const { app } = await import('../src/index');

const ALLOWED = 'https://cors-test.example';
const EVIL = 'https://evil.example';

let server: Server;
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  // SSE test leaves a keep-alive stream behind; force-close so close() resolves.
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function preflight(path: string, origin: string): Promise<Response> {
  return fetch(base + path, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'content-type,x-api-key,x-debug-level',
    },
  });
}

describe('CORS preflight', () => {
  it('answers allowed origins with echo, methods, headers and Max-Age', async () => {
    const res = await preflight('/api/ladder/1', ALLOWED);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED);
    expect(res.headers.get('access-control-allow-methods')).toContain('PUT');
    expect(res.headers.get('access-control-allow-headers')).toContain('X-API-Key');
    // Preflight caching (every client request carries custom headers)
    expect(res.headers.get('access-control-max-age')).toBe('86400');
  });

  it('sends NO allow-origin to disallowed origins (fail closed)', async () => {
    const res = await preflight('/api/ladder/1', EVIL);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('does not advertise credentials (header-only auth, no cookies)', async () => {
    const allowed = await preflight('/api/ladder/1', ALLOWED);
    const evil = await preflight('/api/ladder/1', EVIL);
    expect(allowed.headers.get('access-control-allow-credentials')).toBeNull();
    expect(evil.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('does not leak X-Powered-By even on preflight short-circuits', async () => {
    const res = await preflight('/api/ladder/1', ALLOWED);
    expect(res.headers.get('x-powered-by')).toBeNull();
  });
});

describe('CORS on data routes', () => {
  it('echoes the allowlisted origin on GET /health', async () => {
    const res = await fetch(base + '/health', { headers: { Origin: ALLOWED } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED);
  });

  it('omits allow-origin for disallowed origins on GET /health', async () => {
    const res = await fetch(base + '/health', { headers: { Origin: EVIL } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('includes configured origins in the CSP connect-src', async () => {
    const res = await fetch(base + '/health');
    expect(res.headers.get('content-security-policy')).toContain(ALLOWED);
  });
});

describe('SSE route respects the CORS allowlist (regression)', () => {
  async function openStream(origin: string): Promise<Response> {
    const ac = new AbortController();
    const res = await fetch(base + '/api/ladder/events', {
      headers: { Origin: origin, Accept: 'text/event-stream' },
      signal: ac.signal,
    });
    // Release the server-side stream; swallow the expected AbortError.
    ac.abort();
    await res.body?.cancel().catch(() => undefined);
    return res;
  }

  it('does NOT hard-set wildcard ACAO for disallowed origins', async () => {
    const res = await openStream(EVIL);
    expect(res.status).toBe(200); // route works for everyone; CORS governs the browser
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('echoes the allowlisted origin for allowed origins', async () => {
    const res = await openStream(ALLOWED);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED);
  });
});
