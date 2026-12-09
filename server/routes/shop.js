import express from 'express';
import { HttpError, bad, conflict, forbidden, notFound, now, sha256, wrap, subscriptionState } from '../util.js';
import { verifyStripeSignature } from '../payments/index.js';

export function shopRoutes({ router, ctx }) {
  const { db, cfg, auth, commerce, payments, storage } = ctx;
  const getUser = db.prepare('SELECT * FROM users WHERE id = ?');

  async function startPayment(req, res, order, label) {
    if (order.amount_cents === 0) {
      commerce.markOrderPaid(order.id);
      return res.json({ order_id: order.id, free: true, url: null });
    }
    const { url } = await payments.startCheckout({ order, user: req.user, label });
    res.json({ order_id: order.id, url });
  }

  router.post('/checkout/content/:id', auth.requireUser, wrap(async (req, res) => {
    const { order, content } = commerce.prepareContentOrder(req.user, Number(req.params.id));
    await startPayment(req, res, order, content.title);
  }));

  router.post('/checkout/subscription', auth.requireUser, wrap(async (req, res) => {
    const order = commerce.prepareSubscriptionOrder(req.user);
    await startPayment(req, res, order, `Abonnement ${cfg.subscription.name}`);
  }));

  // Paiement d'un devis (demande personnalisée).
  router.post('/checkout/order/:id', auth.requireUser, wrap(async (req, res) => {
    const order = commerce.getOrder(Number(req.params.id));
    if (!order || order.user_id !== req.user.id || order.type !== 'custom') throw notFound('Commande introuvable');
    if (order.status !== 'pending') throw conflict('Cette commande n’est plus payable');
    const r = db.prepare('SELECT * FROM custom_requests WHERE id = ?').get(order.request_id);
    if (!r || r.status !== 'quoted') throw conflict('Le devis n’est plus valide');
    await startPayment(req, res, order, `Demande personnalisée : ${r.title}`);
  }));

  /* ---------- Fournisseur « mock » (dev uniquement) ---------- */
  if (payments.name === 'mock') {
    router.get('/payments/mock/:orderId', auth.requireUser, (req, res) => {
      const o = commerce.getOrder(Number(req.params.orderId));
      if (!o || o.user_id !== req.user.id) throw notFound();
      res.json({ order: { id: o.id, amount_cents: o.amount_cents, currency: o.currency, type: o.type, status: o.status } });
    });
    router.post('/payments/mock/:orderId/confirm', auth.requireUser, (req, res) => {
      const o = commerce.getOrder(Number(req.params.orderId));
      if (!o || o.user_id !== req.user.id) throw notFound();
      if (o.status === 'canceled') throw conflict('Commande annulée');
      res.json({ order: commerce.markOrderPaid(o.id, { providerRef: `mock_${o.id}_${now()}` }) });
    });
  }

  /* ---------- Webhook Stripe (corps brut obligatoire pour la signature) ---------- */
  router.post('/payments/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    if (payments.name !== 'stripe') throw notFound();
    const raw = req.body instanceof Buffer ? req.body.toString('utf8') : '';
    if (!verifyStripeSignature(raw, req.get('stripe-signature'), cfg.payment.stripeWebhookSecret)) throw new HttpError(400, 'Signature invalide');
    const result = payments.handleEvent(JSON.parse(raw));
    res.json({ received: true, result });
  });

  /* ---------- Commandes & abonnement (acheteur) ---------- */
  router.get('/orders', auth.requireUser, (req, res) => {
    const rows = db.prepare(`SELECT o.*, c.title content_title, c.slug content_slug, r.title request_title
      FROM orders o LEFT JOIN content c ON c.id = o.content_id LEFT JOIN custom_requests r ON r.id = o.request_id
      WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 200`).all(req.user.id);
    res.json({ orders: rows.map(({ provider_ref, provider, ...o }) => o) });
  });

  router.get('/subscription', auth.requireUser, (req, res) => {
    res.json({ subscription: subscriptionState(req.user), plan: cfg.subscription, currency: cfg.currency });
  });

  router.post('/subscription/cancel', auth.requireUser, wrap(async (req, res) => {
    commerce.setSubscriptionCancel(req.user.id, true);
    try { await payments.cancelSubscription(getUser.get(req.user.id)); }
    catch (e) { commerce.setSubscriptionCancel(req.user.id, false); throw e; }
    res.json({ subscription: subscriptionState(getUser.get(req.user.id)) });
  }));

  router.post('/subscription/resume', auth.requireUser, wrap(async (req, res) => {
    commerce.setSubscriptionCancel(req.user.id, false);
    try { await payments.resumeSubscription(getUser.get(req.user.id)); }
    catch (e) { commerce.setSubscriptionCancel(req.user.id, true); throw e; }
    res.json({ subscription: subscriptionState(getUser.get(req.user.id)) });
  }));
}

/** Nom de fichier de téléchargement : accents repliés, caractères non sûrs remplacés (compatible tous navigateurs). */
export function asciiName(name) {
  return String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120) || 'fichier';
}

/** Lien de téléchargement éphémère (hors /api : pas de CSRF, c'est un GET à jeton). */
export function downloadRoute({ app, ctx }) {
  const { db, storage, commerce } = ctx;
  app.get('/d/:token', (req, res, next) => {
    try {
      const h = sha256(req.params.token);
      const row = db.prepare('SELECT * FROM download_tokens WHERE token_hash = ?').get(h);
      // Les liens sont liés à l'utilisateur : un lien partagé est inutilisable sans sa session.
      const user = ctx.auth.userFromCookieHeader(req.headers.cookie);
      if (!row || row.expires_at < now() || !user || user.id !== row.user_id) throw new HttpError(410, 'Lien expiré ou invalide');
      const c = db.prepare('SELECT * FROM content WHERE id = ?').get(row.content_id);
      if (!c || !commerce.canAccess(user, c)) throw forbidden('Accès révoqué');
      // Les requêtes Range (lecture vidéo) consomment un seul usage par « session de téléchargement ».
      if (!req.headers.range) {
        const upd = db.prepare('UPDATE download_tokens SET uses_left = uses_left - 1 WHERE token_hash = ? AND uses_left > 0').run(h);
        if (upd.changes === 0) throw new HttpError(410, 'Lien déjà utilisé');
        if (user.role !== 'admin') db.prepare("INSERT INTO content_events (content_id, type, user_id, visitor, created_at) VALUES (?, 'download', ?, ?, ?)").run(c.id, user.id, `u${user.id}`, now());
      }
      res.set({
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Type': c.source_mime,
        'Content-Disposition': `attachment; filename="${asciiName(c.source_name)}"`,
      });
      res.sendFile(storage.sourceFile(c.source_path), (err) => err && !res.headersSent && next(err));
    } catch (e) { next(e); }
  });
}
