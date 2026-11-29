import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

interface AuthRequest extends Request {
  user?: {
    id: string;
    username: string;
    role: 'user' | 'admin';
  };
}

function getAdminKey() {
  return process.env.ADMIN_API_KEY || '';
}

function getUserKey() {
  return process.env.USER_API_KEY || '';
}

function timingSafeCompare(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf-8');
  const bBuf = Buffer.from(b, 'utf-8');
  // Lengths are not secret; without this check, zero-padding would let a key
  // with trailing NUL bytes (e.g. "realkey\0\0") compare equal to the real one.
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Middleware to verify user API key for write operations.
 * Allows requests through if EITHER the user key matches OR the admin key matches.
 * In production, if no keys are configured, rejects all writes (view-only mode).
 */
export function requireUserKey(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const apiKey = req.headers['x-api-key'] as string;

  // Admin key always grants access (admins can do everything)
  if (getAdminKey() && apiKey && timingSafeCompare(apiKey, getAdminKey())) {
    next();
    return;
  }

  // If user key is configured, validate it
  if (getUserKey()) {
     if (!apiKey) {
        console.warn(`[USER_AUTH] 401 - Missing API key | IP: ${req.ip} | Path: ${req.path}`);
        res.status(401).json({
        success: false,
        error: { message: 'User API key required' },
      });
      return;
    }

    if (!timingSafeCompare(apiKey, getUserKey())) {
      console.warn(`[USER_AUTH] 401 - Invalid API key | IP: ${req.ip} | Path: ${req.path}`);
      res.status(401).json({
        success: false,
        error: { message: 'Invalid user API key' },
      });
      return;
    }
    // User key matched — allow through
    next();
    return;
  }

  // USER_API_KEY is not configured
  if (!getAdminKey()) {
    // Neither USER_API_KEY nor ADMIN_API_KEY configured — view-only mode, reject all writes
    console.warn(`[USER_AUTH] 403 - No API keys configured (view-only mode) | IP: ${req.ip} | Path: ${req.path}`);
    res.status(403).json({
      success: false,
      error: { message: 'Write operations not available — no API keys configured on server' },
    });
    return;
  }

  // ADMIN_API_KEY is configured but USER_API_KEY is not — admin key was already checked above
  // and didn't match, so reject
  console.warn(`[USER_AUTH] 401 - Invalid API key | IP: ${req.ip} | Path: ${req.path}`);
  res.status(401).json({
    success: false,
    error: { message: 'Invalid user API key' },
  });
}

/**
 * True when the request carries a key matching a configured admin or user key.
 * With no keys configured (dev mode) every request counts as valid.
 */
export function hasValidKey(req: Request): boolean {
  const admin = getAdminKey();
  const user = getUserKey();
  if (!admin && !user) return true;

  const apiKey = req.headers['x-api-key'] as string | undefined;
  if (!apiKey) return false;
  if (admin && timingSafeCompare(apiKey, admin)) return true;
  if (user && timingSafeCompare(apiKey, user)) return true;
  return false;
}

/**
 * Classify a presented key by role. Returns null when the key is absent or
 * matches no configured key. All key-to-role identification goes through
 * this timing-safe path.
 */
export function classifyApiKey(apiKey?: string): 'admin' | 'user' | null {
  if (!apiKey) return null;
  if (getAdminKey() && timingSafeCompare(apiKey, getAdminKey())) return 'admin';
  if (getUserKey() && timingSafeCompare(apiKey, getUserKey())) return 'user';
  return null;
}

/**
 * Handler for GET /api/auth/verify — the client's API-key dialog uses this
 * instead of pulling a full dataset just to check a key.
 * Same status contract as hiker's verify endpoint (403 = the server process
 * has no keys configured at all, 401 = key missing/wrong) plus a role
 * identification, since bughouse distinguishes user and admin keys.
 * Lives here (not inline in index.ts) so it is unit-testable without booting
 * the app. Rate limiting comes from the general apiLimiter on /api/*.
 */
export function verifyApiKeyHandler(req: Request, res: Response): void {
  if (!getAdminKey() && !getUserKey()) {
    console.warn(`[AUTH_VERIFY] 403 - No API keys configured | IP: ${req.ip}`);
    res.status(403).json({
      success: false,
      error: { message: 'No API keys configured on server' },
    });
    return;
  }

  const role = classifyApiKey(req.headers['x-api-key'] as string | undefined);
  if (!role) {
    console.warn(`[AUTH_VERIFY] 401 - Missing or invalid API key | IP: ${req.ip}`);
    res.status(401).json({
      success: false,
      error: { message: 'Valid API key required' },
    });
    return;
  }

  res.json({ success: true, data: { role } });
}

// Middleware to verify admin API key using timing-safe comparison
export function requireAdminKey(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const adminKey = getAdminKey();
  if (!adminKey) {
    console.warn(`[ADMIN_AUTH] 403 - ADMIN_API_KEY not configured | IP: ${req.ip} | Path: ${req.path}`);
    res.status(403).json({
      success: false,
      error: { message: 'Admin API key not configured on server' },
    });
    return;
  }

  const apiKey = req.headers['x-api-key'] as string;

  if (!apiKey) {
    console.warn(`[ADMIN_AUTH] 401 - Missing API key | IP: ${req.ip} | Path: ${req.path}`);
    res.status(401).json({
      success: false,
      error: { message: 'Admin API key required' },
    });
    return;
  }

  if (!timingSafeCompare(apiKey, adminKey)) {
    console.warn(`[ADMIN_AUTH] 401 - Invalid API key | IP: ${req.ip} | Path: ${req.path}`);
    res.status(401).json({
      success: false,
      error: { message: 'Invalid admin API key' },
    });
    return;
  }

  next();
}
