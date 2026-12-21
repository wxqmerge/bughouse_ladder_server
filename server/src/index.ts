// MUST stay the first import: loads .env before any module body evaluates.
// (ESM hoists all imports above this file's body — dataService captures
// process.env.TAB_FILE_PATH at module-evaluation time, so inline
// dotenv.config() calls below the imports ran too late. See loadEnv.ts.)
import './loadEnv.js';

// Debug: log all loaded env vars
console.log('[ENV] NODE_ENV:', process.env.NODE_ENV);
console.log('[ENV] ADMIN_API_KEY:', process.env.ADMIN_API_KEY ? '(set, length=' + process.env.ADMIN_API_KEY.length + ')' : '(empty/MISSING)');
console.log('[ENV] USER_API_KEY:', process.env.USER_API_KEY ? '(set, length=' + process.env.USER_API_KEY.length + ')' : '(empty/MISSING)');
console.log('[ENV] PORT:', process.env.PORT);

// Fail fast in production if API keys aren't configured
if (process.env.NODE_ENV === 'production' && (!process.env.ADMIN_API_KEY || !process.env.USER_API_KEY)) {
  console.error('[FATAL] Missing required API keys in production.');
  console.error('  ADMIN_API_KEY:', process.env.ADMIN_API_KEY ? 'set' : 'MISSING');
  console.error('  USER_API_KEY:', process.env.USER_API_KEY ? 'set' : 'MISSING');
  console.error('  Set both keys in server/.env and restart the service.');
  process.exit(1);
}

import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { serverVersion } from './services/dataService.js';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Import routes
import { router as ladderRouter } from './routes/ladder.routes.js';
import { router as gameRouter } from './routes/game.routes.js';
import { router as adminRouter } from './routes/admin.routes.js';
import { router as adminLockRouter } from './routes/adminLock.routes.js';
import { router as printLayoutsRouter } from './routes/printLayouts.routes.js';
import { errorHandler } from './middleware/errorHandler.js';
import { parseCorsConfig, type CorsConfig } from './middleware/corsConfig.js';
import { initializeDefaultLadder } from './services/dataService.js';

import { getWriteHealth } from './services/dataService.js';
import { addSSEClient, getSSEClientCount, startHeartbeat } from './services/sseService.js';
import { hasValidKey, verifyApiKeyHandler } from './middleware/auth.middleware.js';

// Exported for the CORS integration test (server/test/cors.integration.test.ts)
export const app: Application = express();
// helmet strips X-Powered-By, but CORS preflights are answered (and ended)
// before helmet runs — disable at the app level so 204s don't leak it either.
app.disable('x-powered-by');

const PORT = process.env.PORT || 3000;

// Debug: Show environment variables at startup
console.log('Environment variables loaded:');
console.log('  - NODE_ENV:', process.env.NODE_ENV);
console.log('  - PORT:', process.env.PORT);
console.log('  - CORS_ORIGINS:', process.env.CORS_ORIGINS || '(not set)');
console.log('  - ADMIN_API_KEY:', process.env.ADMIN_API_KEY ? 'Set' : 'NOT SET');

// Trust proxy for proper IP handling behind reverse proxy (nginx sets
// X-Forwarded-For). Set TRUST_PROXY=0/false if this port is ever exposed
// directly: otherwise clients can spoof X-Forwarded-For to pick their own
// rate-limit bucket and forge the IPs recorded by the admin lock.
const trustProxySetting = process.env.TRUST_PROXY === '0' || process.env.TRUST_PROXY === 'false'
  ? false
  : Math.max(1, parseInt(process.env.TRUST_PROXY || '1', 10) || 1);
app.set('trust proxy', trustProxySetting);

// Consolidated request logging - logs all requests in one line
app.use((req, res, next) => {
  const startTime = Date.now();
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  
  // Hook into response finish to log complete request info
  const originalEnd = res.end;
  res.end = function(chunk?: any, encoding?: any, callback?: any) {
    const duration = Date.now() - startTime;
    const status = res.statusCode;
    const method = req.method;
    // Strip control chars so a crafted URL (%0a etc.) can't forge log lines
    const path = req.path.replace(/[\u0000-\u001f\u007f]/g, '_');
    
    // Build query string if present (redact credential-like params so keys
    // never end up in journald/console logs)
    let queryString = '';
    if (Object.keys(req.query).length > 0) {
      const SENSITIVE_PARAM = /key|token|secret|password|auth/i;
      const qstr = Object.entries(req.query)
        .map(([k, v]) => `${k}=${SENSITIVE_PARAM.test(k) ? '***' : v}`)
        .join('&');
      queryString = ` ?${qstr}`;
    }
    
    // Single consolidated log line
    console.log(`[API] ${clientIp} ${method.padEnd(4)} ${path}${queryString.padEnd(35)} ${status.toString().padStart(3)} ${duration}ms`);
    
    return originalEnd.call(res, chunk, encoding, callback);
  };
  
  next();
});

// General API rate limiter (scaled for concurrent clients polling ladder + admin-lock)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5000, // ~167 req/min, supports ~100 concurrent clients
  // SSE connections are long-lived and get their own connect-rate limiter,
  // so a client reconnect storm can't drain this shared bucket for everyone.
  skip: (req) => req.path === '/ladder/events',
  message: {
    success: false,
    error: { message: 'Too many requests. Please slow down.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// SSE connect-rate limiter: each EventSource connection counts once against
// this bucket (connections stay open and are NOT counted while open).
const sseLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: parseInt(process.env.SSE_MAX_CONNECTS_PER_IP || '120', 10) || 120,
  message: {
    success: false,
    error: { message: 'Too many event-stream connections. Please slow down.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Key-verification limiter: /api/auth/verify is the only endpoint that
// answers "is this key guess correct" and is hit once per #key= bookmark
// bootstrap, so the general 5000/15min bucket is far too generous for it.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: parseInt(process.env.AUTH_MAX_VERIFY_PER_IP || '30', 10) || 30,
  message: {
    success: false,
    error: { message: 'Too many key-verification attempts. Please slow down.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Admin lock rate limiter (lenient - status checks happen every 10 seconds)
const adminLockLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 1200, // 20 req/sec (~100 concurrent clients polling at 10s)
  message: { success: false, error: { message: 'Too many admin lock requests.' } },
  standardHeaders: true,
  legacyHeaders: false,
});

// CORS configuration - MUST come before rate limiting so error responses include CORS headers!
// Origins come from CORS_ORIGINS (comma-separated). parseCorsConfig validates
// every entry and refuses dangerous/silent-misconfig setups (wildcard in
// production, '*' mixed into a list, schemeless entries) with a clear boot error.
let corsConfig: CorsConfig;
try {
  corsConfig = parseCorsConfig(process.env.CORS_ORIGINS, process.env.NODE_ENV);
} catch (err) {
  console.error('[FATAL] Invalid CORS configuration:', (err as Error).message);
  console.error('  Fix CORS_ORIGINS in server/.env and restart the service.');
  process.exit(1);
}

console.log('[CORS] Configuration:');
console.log('  - CORS_ORIGINS env var:', process.env.CORS_ORIGINS ?? '(not set → wildcard, development only)');
console.log('  - Effective origins:', corsConfig.origins);

app.use(cors({
  origin: corsConfig.wildcard ? '*' : corsConfig.origins,
  // Header-only auth (X-API-Key); no cookies/sessions exist anywhere, so
  // credentialed cross-origin requests are neither supported nor wanted.
  credentials: false,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-Debug-Level'],
  // Every client request carries X-API-Key/X-Debug-Level, so cross-origin
  // clients preflight everything; cache the preflights for a day (browser cap).
  maxAge: 24 * 60 * 60,
}));

app.use('/api/admin-lock', adminLockLimiter); // Apply lenient limiter to admin-lock
app.use('/api/auth', authLimiter); // Strict bucket for the key-verify endpoint
app.use('/api', apiLimiter); // General limiter for other API routes

// Security middleware with Content Security Policy
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // The production bundle is single-file (viteSingleFile inlines the app
      // script), so 'unsafe-inline' is REQUIRED for any Express-served page —
      // the same rule the nginx CSP follows (deploy/nginx/csp.conf; AGENTS.md
      // gotchas). Without it the SPA renders blank whenever Express serves
      // dist/ directly (the NODE_ENV=production static path below).
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      // connectSrc carries every configured cross-origin API origin ('self'
      // covers the same-origin case). corsConfig.origins is already validated.
      connectSrc: ["'self'", ...(corsConfig.wildcard ? [] : corsConfig.origins)],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'none'"],
      frameSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: [],
    },
  },
}));

// Parse JSON and URL-encoded bodies with size limits
// Limit to 1mb to prevent DoS attacks via large payloads
const requestSizeLimit = process.env.REQUEST_SIZE_LIMIT || '1mb';
app.use(express.json({ limit: requestSizeLimit }));
app.use(express.urlencoded({ extended: true, limit: requestSizeLimit }));

// HTTP Method validation - reject dangerous methods on static routes
app.use((req, res, next) => {
  const dangerousMethods = ['TRACE', 'TRACK', 'CONNECT'];
  if (dangerousMethods.includes(req.method)) {
    console.log(`[SECURITY] Blocked dangerous method: ${req.method} from ${req.ip}`);
    return res.status(405).json({ success: false, error: { message: 'Method not allowed' } });
  }
  next();
});

// Security logging middleware
app.use('/api/*', (req, _res, next) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const userAgent = req.headers['user-agent']?.substring(0, 50) || 'unknown';
  
  // Log suspicious patterns (path sanitized against control-char log forging)
  if (req.path.includes('..') || req.path.includes('<script')) {
    console.log(`[SECURITY] Suspicious request from ${clientIp}: ${req.method} ${JSON.stringify(req.path)}`);
    console.log(`[SECURITY] User-Agent: ${JSON.stringify(userAgent)}`);
  }
  
  next();
});

// Health check endpoint. `env` lets deploy/verify.sh assert the instance is
// really running in production mode (systemd EnvironmentFile can otherwise
// silently override the unit's Environment=NODE_ENV=production).
// lastError details (which can contain filesystem paths / driver messages)
// are only returned to key-holding clients; anonymous clients get presence +
// counts only.
app.get('/health', (req: Request, res: Response) => {
  const wh = getWriteHealth();
  const detailed = hasValidKey(req);
  res.json({
    status: 'ok',
    version: serverVersion,
    env: process.env.NODE_ENV === 'production' ? 'production' : (process.env.NODE_ENV || 'development'),
    timestamp: new Date().toISOString(),
    writeHealth: {
      lastWriteTime: wh.lastWriteTime,
      lastWriteSuccess: wh.lastWriteSuccess,
      lastError: wh.lastError ? (detailed ? wh.lastError : '(details hidden — requires API key)') : null,
      lastErrorTime: wh.lastErrorTime,
      consecutiveFailures: wh.consecutiveFailures,
    },
  });
});

// Key verification for the client's API-key dialog (hiker-style endpoint;
// 403 = no keys configured on the process, 401 = missing/wrong key,
// 200 = { data: { role } }). Covered by the dedicated authLimiter on
// /api/auth (AUTH_MAX_VERIFY_PER_IP, default 30/15min/IP).
app.get('/api/auth/verify', verifyApiKeyHandler);

// SSE endpoint for real-time data updates (metadata-only payloads).
// Per-IP connect limit + global connection cap (see sseService) so the
// unauthenticated stream can't be used for connection-count exhaustion.
app.get('/api/ladder/events', sseLimiter, (req: Request, res: Response) => {
  const lastEventId = req.headers['last-event-id'] as string | undefined;
  if (!addSSEClient(res)) {
    console.warn(`[SSE] Connection refused (over capacity) from ${req.ip}`);
    return;
  }
  console.log(`[SSE] New client connected${lastEventId ? ` (lastEventId: ${lastEventId})` : ''}, total clients: ${getSSEClientCount()}`);
  
  // Send initial connection event
  res.write(`id: init\nevent: connected\ndata: {"message":"SSE connected"}\n\n`);
});

// Debug level change tracker — logs unconditionally on every change
const clientDebugLevels = new Map<string, number>();
app.use('/api/*', (req, _res, next) => {
  const raw = req.headers['x-debug-level'] as string | undefined;
  if (raw) {
    const val = parseInt(raw, 10);
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const prev = clientDebugLevels.get(clientIp);
    if (!isNaN(val) && val !== prev) {
      // Bound the tracker so spoofed X-Forwarded-For values can't grow it
      // without limit (log noise / memory).
      if (clientDebugLevels.size > 1000) clientDebugLevels.clear();
      clientDebugLevels.set(clientIp, val);
      console.log(`[DEBUG-LEVEL] ${clientIp} → ${val}`);
    }
  }
  next();
});

// API Routes
app.use('/api/ladder', ladderRouter);
app.use('/api/games', gameRouter);
app.use('/api/admin', adminRouter);
app.use('/api/admin-lock', adminLockRouter);
app.use('/api/print-layouts', printLayoutsRouter);

// Serve static files from React app in production
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(__dirname, '../../dist')));
  
  // Catch all routes for React Router
  app.get('*', (_req: Request, res: Response) => {
    res.sendFile(path.join(__dirname, '../../dist/index.html'));
  });
}

// Error handling middleware (must be last)
app.use(errorHandler);

// Start server
async function startServer() {
  try {
    await initializeDefaultLadder();
    app.listen(PORT, () => {
       
       startHeartbeat();

       console.log('\n========================================');

      console.log('  BUGHOUSE CHESS LADDER SERVER');
      console.log('========================================\n');
      console.log(`✓ Server running on port ${PORT}`);
      console.log(`✓ Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`✓ CORS Origins: ${corsConfig.origins.join(', ')}`);
      const adminKeySet = !!process.env.ADMIN_API_KEY;
      console.log(`✓ Admin API Key: ${adminKeySet ? 'Enabled' : '⚠️  NOT SET (endpoints unprotected)'}`);
      console.log(`✓ Rate Limit: 5000 req/15min (general API), 500 req/15min (writes), 120 SSE connects/15min/IP`);
      console.log('');
      
      // Connection instructions for clients
      const host = process.env.NODE_ENV === 'production' ? os.hostname() : 'localhost';
      console.log('CLIENT CONFIGURATION:');
      console.log(`  Open this URL to configure a client:`);
      console.log(`  http://${host}:${PORT}/?config=1&server=http://${host}:${PORT}`);
      console.log('');
      
      if (!adminKeySet) {
        console.log('⚠️  SECURITY WARNING: ADMIN_API_KEY is not set!');
        console.log('  All admin and write endpoints are publicly accessible.');
        console.log('  Set ADMIN_API_KEY in .env to protect your server.');
        console.log('');
      }
      if (process.env.NODE_ENV !== 'production' && adminKeySet) {
        console.log('⚠️  DEVELOPMENT MODE');
        console.log('  - Admin endpoints protected with API key');
        console.log('');
      }
      
      console.log('========================================\n');
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// ES module equivalent of !module.parent
const isMainModule = process.argv[1] && (path.basename(process.argv[1]).endsWith('index.ts') || path.basename(process.argv[1]).endsWith('index.js'));
if (isMainModule) {
  startServer();
}
