import { WebSocketServer } from 'ws';

/**
 * Hub temps réel : une connexion WebSocket par onglet, authentifiée par le cookie de session.
 * `emit(userId, payload)` pousse vers toutes les connexions d'un utilisateur ;
 * `emitAdmin` vers tous les admins connectés.
 */
export function createHub({ cfg, auth }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const byUser = new Map(); // userId -> Set<ws>
  const admins = new Set();

  const send = (ws, payload) => ws.readyState === 1 && ws.send(JSON.stringify(payload));

  function handleUpgrade(req, socket, head) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return socket.destroy();
    // Défense contre le détournement de WebSocket inter-sites.
    const origin = req.headers.origin;
    if (origin) {
      let ok = false;
      try { const o = new URL(origin); ok = o.host === req.headers.host || o.origin === new URL(cfg.publicUrl).origin; } catch {}
      if (!ok) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
    }
    const user = auth.userFromCookieHeader(req.headers.cookie);
    if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.userId = user.id;
      ws.isAlive = true;
      if (!byUser.has(user.id)) byUser.set(user.id, new Set());
      byUser.get(user.id).add(ws);
      if (user.role === 'admin') admins.add(ws);
      ws.on('pong', () => { ws.isAlive = true; });
      ws.on('message', (data) => {
        // Seul usage entrant : indicateur de saisie. Le reste passe par l'API REST (validée).
        try {
          const m = JSON.parse(data.toString());
          if (m.type === 'typing' && Number.isInteger(m.to)) hub.emit(m.to, { type: 'typing', from: user.id });
        } catch {}
      });
      ws.on('close', () => {
        byUser.get(user.id)?.delete(ws);
        if (!byUser.get(user.id)?.size) byUser.delete(user.id);
        admins.delete(ws);
      });
      send(ws, { type: 'ready' });
    });
  }

  const ping = setInterval(() => {
    for (const set of byUser.values()) for (const ws of set) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  ping.unref();

  const hub = {
    handleUpgrade,
    emit(userId, payload) { for (const ws of byUser.get(userId) || []) send(ws, payload); },
    emitAdmin(payload) { for (const ws of admins) send(ws, payload); },
    close() { clearInterval(ping); for (const set of byUser.values()) for (const ws of set) ws.terminate(); wss.close(); },
  };
  return hub;
}
