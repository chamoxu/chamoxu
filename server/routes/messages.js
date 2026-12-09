import { bad, forbidden, notFound, now, str, int } from '../util.js';

export function messageRoutes({ router, ctx }) {
  const { db, auth, hub, limiter } = ctx;
  const sendLimit = limiter({ windowMs: 60_000, max: 30 });
  const firstAdmin = () => db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();

  const present = (m) => ({ id: m.id, sender_id: m.sender_id, recipient_id: m.recipient_id, body: m.body, created_at: m.created_at, read_at: m.read_at });

  /** Conversations : l'admin voit tous les acheteurs avec qui il y a un échange ; l'acheteur n'a que l'admin. */
  router.get('/messages/conversations', auth.requireUser, (req, res) => {
    if (req.user.role !== 'admin') {
      const a = firstAdmin();
      const last = db.prepare(`SELECT * FROM messages WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?) ORDER BY id DESC LIMIT 1`).get(req.user.id, a.id, a.id, req.user.id);
      const unread = db.prepare('SELECT COUNT(*) n FROM messages WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL').get(req.user.id, a.id).n;
      return res.json({ conversations: [{ user_id: a.id, display_name: 'Support', last: last && present(last), unread }] });
    }
    const rows = db.prepare(`
      SELECT u.id user_id, u.display_name, u.email,
        (SELECT body FROM messages m WHERE (m.sender_id = u.id AND m.recipient_id = ?1) OR (m.sender_id = ?1 AND m.recipient_id = u.id) ORDER BY m.id DESC LIMIT 1) last_body,
        (SELECT created_at FROM messages m WHERE (m.sender_id = u.id AND m.recipient_id = ?1) OR (m.sender_id = ?1 AND m.recipient_id = u.id) ORDER BY m.id DESC LIMIT 1) last_at,
        (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id AND m.recipient_id = ?1 AND m.read_at IS NULL) unread
      FROM users u WHERE u.role = 'buyer' AND EXISTS (SELECT 1 FROM messages m WHERE m.sender_id = u.id OR m.recipient_id = u.id)
      ORDER BY last_at DESC`).all(req.user.id);
    res.json({ conversations: rows });
  });

  router.get('/messages/unread', auth.requireUser, (req, res) => {
    res.json({ unread: db.prepare('SELECT COUNT(*) n FROM messages WHERE recipient_id = ? AND read_at IS NULL').get(req.user.id).n });
  });

  /** Historique d'un fil (paginé en arrière par `before`). */
  router.get('/messages/:userId', auth.requireUser, (req, res) => {
    const other = Number(req.params.userId);
    const peer = db.prepare('SELECT id, role, display_name FROM users WHERE id = ?').get(other);
    if (!peer) throw notFound('Utilisateur introuvable');
    // Un acheteur ne peut lire que son fil avec l'admin ; un admin peut lire n'importe quel acheteur.
    if (req.user.role !== 'admin' && peer.role !== 'admin') throw forbidden();
    if (req.user.role === 'admin' && peer.role === 'admin') throw forbidden();
    const before = req.query.before ? Number(req.query.before) : Number.MAX_SAFE_INTEGER;
    const rows = db.prepare(`SELECT * FROM messages WHERE ((sender_id = ?1 AND recipient_id = ?2) OR (sender_id = ?2 AND recipient_id = ?1)) AND id < ?3 ORDER BY id DESC LIMIT 50`)
      .all(req.user.id, other, before).reverse();
    res.json({ peer: { id: peer.id, display_name: peer.role === 'admin' ? 'Support' : peer.display_name }, messages: rows.map(present) });
  });

  router.post('/messages', auth.requireUser, sendLimit((r) => 'msg:' + r.user.id), (req, res) => {
    const body = str(req.body.body, { min: 1, max: 4000, field: 'Message' });
    let to;
    if (req.user.role === 'admin') {
      to = int(req.body.to, { min: 1, field: 'Destinataire' });
      const peer = db.prepare('SELECT role FROM users WHERE id = ?').get(to);
      if (!peer || peer.role !== 'buyer') throw bad('Destinataire invalide');
    } else {
      to = firstAdmin().id; // un acheteur écrit toujours au support
    }
    const info = db.prepare('INSERT INTO messages (sender_id, recipient_id, body, created_at) VALUES (?,?,?,?)').run(req.user.id, to, body, now());
    const msg = present(db.prepare('SELECT * FROM messages WHERE id = ?').get(info.lastInsertRowid));
    const payload = { type: 'message', message: msg };
    hub.emit(to, payload);
    hub.emit(req.user.id, payload); // synchronise les autres onglets de l'expéditeur
    if (req.user.role !== 'admin') {
      // Les autres admins (multi-sessions) reçoivent aussi le message.
      for (const a of db.prepare("SELECT id FROM users WHERE role = 'admin' AND id != ?").all(to)) hub.emit(a.id, payload);
    }
    res.status(201).json({ message: msg });
  });

  router.post('/messages/:userId/read', auth.requireUser, (req, res) => {
    const other = Number(req.params.userId);
    const info = db.prepare('UPDATE messages SET read_at = ? WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL').run(now(), other, req.user.id);
    if (info.changes) hub.emit(other, { type: 'read', by: req.user.id, at: now() });
    res.json({ updated: Number(info.changes) });
  });
}
