import { Response } from 'express';

interface SSEClient {
  res: Response;
}

let clients: SSEClient[] = [];
let eventCounter = 0;
let heartbeatInterval: NodeJS.Timeout | null = null;

/**
 * Register an SSE connection. Returns false (after sending 503) when the
 * global connection cap is hit — the stream is unauthenticated, so it needs
 * a hard cap against held-open connection exhaustion.
 */
export function addSSEClient(res: Response): boolean {
  const maxClients = parseInt(process.env.MAX_SSE_CLIENTS || '200', 10) || 200;
  if (clients.length >= maxClients) {
    res.status(503).json({
      success: false,
      error: { message: 'Event-stream capacity reached. Retry later.' },
    });
    return false;
  }

  const client: SSEClient = { res };
  clients.push(client);
  
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  // NOTE: no Access-Control-Allow-Origin here — the global cors() middleware
  // (configured from CORS_ORIGINS) already sets it for this route. A hard-set
  // '*' used to override that allowlist and let any site stream events.
  res.write(':\n\n'); // Initial comment to keep connection open
  
  // Handle client disconnect
  res.on('close', () => {
    clients = clients.filter(c => c.res !== res);
  });
  return true;
}

export function startHeartbeat(intervalMs: number = 30000): void {
  if (heartbeatInterval) return;
  heartbeatInterval = setInterval(() => {
    for (const client of clients) {
      try {
        if (!client.res.writableEnded) {
          client.res.write(':\n\n');
        }
      } catch (err) {
        // Ignore
      }
    }
  }, intervalMs);
}

export function broadcastSSEEvent(event: string, data: unknown, filterClientId?: string): void {
  try {
    eventCounter++;
    const id = String(eventCounter);
    const payload = JSON.stringify(data);
    const message = `id: ${id}\nevent: ${event}\ndata: ${payload}\n\n`;

    for (const client of [...clients]) {
      if (filterClientId && client.res.locals?.clientId !== filterClientId) {
        // Skip the client that made the change (they already have their data)
        continue;
      }

      try {
        // If client disconnected, skip (cleanup happens in 'close' handler)
        if (client.res.writableEnded) {
          continue;
        }

        client.res.write(message);
      } catch {
        // Write failed — the socket is dead. 'close' may not fire promptly
        // for half-open connections, so evict immediately.
        clients = clients.filter(c => c.res !== client.res);
        try { client.res.end(); } catch { /* already closed */ }
      }
    }
  } catch (error) {
    console.error('[SSE] Error broadcasting event:', error);
  }
}

export function getSSEClientCount(): number {
  return clients.length;
}
