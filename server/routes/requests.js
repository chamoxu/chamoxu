import fs from 'node:fs';
import multer from 'multer';
import { bad, conflict, notFound, now, str, int, wrap } from '../util.js';

export function requestRoutes({ router, ctx }) {
  const { db, auth, commerce, hub, cfg, limiter } = ctx;
  const upload = multer({ dest: ctx.storage.tmpDir, limits: { fileSize: cfg.maxUploadBytes, files: 1, fields: 10 } });
  const createLimit = limiter({ windowMs: 60 * 60_000, max: 10 });

  const present = (r) => ({
    id: r.id, title: r.title, description: r.description, status: r.status, proposed_price_cents: r.proposed_price_cents,
    admin_note: r.admin_note, order_id: r.order_id, delivery_content_id: r.delivery_content_id,
    delivery_slug: r.delivery_slug ?? undefined, currency: cfg.currency, created_at: r.created_at, updated_at: r.updated_at,
    ...(r.buyer_name !== undefined ? { buyer_name: r.buyer_name, buyer_email: r.buyer_email, user_id: r.user_id, order_status: r.order_status } : {}),
  });

  /* ----- acheteur ----- */
  router.get('/requests', auth.requireUser, (req, res) => {
    const rows = db.prepare(`SELECT r.*, c.slug delivery_slug FROM custom_requests r LEFT JOIN content c ON c.id = r.delivery_content_id
      WHERE r.user_id = ? ORDER BY r.id DESC`).all(req.user.id);
    res.json({ requests: rows.map(present) });
  });

  router.post('/requests', auth.requireUser, createLimit((r) => 'req:' + r.user.id), (req, res) => {
    const title = str(req.body.title, { min: 3, max: 120, field: 'Titre' });
    const description = str(req.body.description, { min: 10, max: 4000, field: 'Description' });
    const open = db.prepare("SELECT COUNT(*) n FROM custom_requests WHERE user_id = ? AND status IN ('pending','quoted')").get(req.user.id).n;
    if (open >= 5) throw conflict('Vous avez déjà 5 demandes en cours.');
    const info = db.prepare('INSERT INTO custom_requests (user_id, title, description, created_at, updated_at) VALUES (?,?,?,?,?)').run(req.user.id, title, description, now(), now());
    hub.emitAdmin({ type: 'request', id: Number(info.lastInsertRowid), status: 'pending' });
    res.status(201).json({ request: present(db.prepare('SELECT * FROM custom_requests WHERE id = ?').get(info.lastInsertRowid)) });
  });

  router.post('/requests/:id/cancel', auth.requireUser, (req, res) => {
    res.json({ request: present(commerce.closeRequest(Number(req.params.id), 'canceled', { byUserId: req.user.id })) });
  });

  /* ----- admin ----- */
  router.get('/admin/requests', auth.requireAdmin, (req, res) => {
    const status = req.query.status;
    const rows = db.prepare(`SELECT r.*, u.display_name buyer_name, u.email buyer_email, o.status order_status
      FROM custom_requests r JOIN users u ON u.id = r.user_id LEFT JOIN orders o ON o.id = r.order_id
      ${status ? 'WHERE r.status = ?' : ''} ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'paid' THEN 1 WHEN 'quoted' THEN 2 ELSE 3 END, r.id DESC LIMIT 300`)
      .all(...(status ? [String(status)] : []));
    res.json({ requests: rows.map(present) });
  });

  router.post('/admin/requests/:id/quote', auth.requireAdmin, (req, res) => {
    const cents = req.body.price_cents !== undefined ? int(req.body.price_cents, { max: 1_000_000, field: 'Prix' }) : Math.round(Number(req.body.price) * 100);
    if (!Number.isInteger(cents) || cents < 0) throw bad('Prix invalide');
    const note = str(req.body.note, { max: 1000, field: 'Note' });
    res.json({ request: present(commerce.quoteRequest(Number(req.params.id), cents, note)) });
  });

  router.post('/admin/requests/:id/decline', auth.requireAdmin, (req, res) => {
    res.json({ request: present(commerce.closeRequest(Number(req.params.id), 'declined')) });
  });

  // Livraison : soit un contenu existant (content_id), soit un nouvel upload privé.
  router.post('/admin/requests/:id/deliver', auth.requireAdmin, upload.single('file'), wrap(async (req, res) => {
    try {
      const r = db.prepare('SELECT * FROM custom_requests WHERE id = ?').get(Number(req.params.id));
      if (!r) throw notFound('Demande introuvable');
      if (r.status !== 'paid') throw conflict('La demande doit être payée avant livraison');
      let contentId = req.body.content_id ? int(req.body.content_id, { field: 'content_id' }) : null;
      if (req.file) {
        const c = await ctx.createContentFromFile({
          tmpPath: req.file.path, originalName: req.file.originalname,
          fields: { title: `Sur-mesure #${r.id} — ${r.title}`.slice(0, 140), category: 'Sur-mesure', status: 'private' },
        });
        contentId = c.id;
      }
      if (!contentId) throw bad('Fichier ou content_id requis');
      res.json({ request: present(commerce.deliverRequest(r.id, contentId)) });
    } catch (e) {
      if (req.file) await fs.promises.rm(req.file.path, { force: true });
      throw e;
    }
  }));
}
