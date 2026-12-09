import { tx } from './db.js';
import { HttpError, bad, conflict, notFound, now } from './util.js';

const DAY = 86400_000;

/**
 * Cœur métier : commandes, droits d'accès, abonnements.
 * Aucune dépendance au fournisseur de paiement : Stripe et le mock appellent les mêmes fonctions.
 */
export function createCommerce({ cfg, db, hub }) {
  const q = {
    order: db.prepare('SELECT * FROM orders WHERE id = ?'),
    user: db.prepare('SELECT * FROM users WHERE id = ?'),
    content: db.prepare('SELECT * FROM content WHERE id = ?'),
    request: db.prepare('SELECT * FROM custom_requests WHERE id = ?'),
    ent: db.prepare('SELECT 1 FROM entitlements WHERE user_id = ? AND content_id = ?'),
    grant: db.prepare('INSERT OR IGNORE INTO entitlements (user_id, content_id, order_id, granted_at) VALUES (?,?,?,?)'),
    insertOrder: db.prepare(`INSERT INTO orders (user_id, amount_cents, currency, status, type, content_id, request_id, is_renewal, provider, created_at)
                             VALUES (?,?,?,?,?,?,?,?,?,?)`),
  };

  const subActive = (u, t = now()) =>
    (u.subscription_status === 'active' || u.subscription_status === 'canceled') && u.subscription_until > t;

  /** Règle d'accès unique, utilisée par l'API de téléchargement et le catalogue. */
  function canAccess(user, content, t = now()) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    if (q.ent.get(user.id, content.id)) return true;
    return content.access === 'gold' && content.status === 'published' && subActive(user, t);
  }

  function createOrder({ userId, amountCents, type, contentId = null, requestId = null, isRenewal = 0, status = 'pending' }) {
    const info = q.insertOrder.run(userId, amountCents, cfg.currency, status, type, contentId, requestId, isRenewal, cfg.payment.provider, now());
    return q.order.get(info.lastInsertRowid);
  }

  /* ---------- Achat unitaire ---------- */
  function prepareContentOrder(user, contentId) {
    const c = q.content.get(contentId);
    if (!c || c.status !== 'published') throw notFound('Contenu introuvable');
    if (c.access === 'gold') throw conflict('Ce contenu est réservé aux abonnés');
    if (q.ent.get(user.id, c.id)) throw conflict('Vous possédez déjà ce contenu');
    return { content: c, order: createOrder({ userId: user.id, amountCents: c.price_cents, type: 'single', contentId: c.id }) };
  }

  /* ---------- Abonnement ---------- */
  function prepareSubscriptionOrder(user) {
    if (subActive(user) && user.subscription_status === 'active') throw conflict('Abonnement déjà actif');
    return createOrder({ userId: user.id, amountCents: cfg.subscription.priceCents, type: 'subscription' });
  }

  function extendSubscription(userId, order, { periodStart, periodEnd } = {}) {
    const u = q.user.get(userId);
    const t = now();
    const base = subActive(u, t) ? u.subscription_until : t;
    const start = periodStart ?? base;
    const end = periodEnd ?? start + cfg.subscription.periodDays * DAY;
    db.prepare("UPDATE users SET subscription_status = 'active', subscription_until = ?, subscription_auto_renew = 1 WHERE id = ?").run(Math.max(end, u.subscription_until || 0), userId);
    db.prepare('UPDATE orders SET period_start = ?, period_end = ? WHERE id = ?').run(start, end, order.id);
  }

  /* ---------- Confirmation de paiement (idempotente) ---------- */
  function markOrderPaid(orderId, { providerRef = null, periodStart, periodEnd } = {}) {
    const result = tx(db, () => {
      const o = q.order.get(orderId);
      if (!o) throw notFound('Commande introuvable');
      if (o.status === 'paid') return { order: o, changed: false };
      db.prepare("UPDATE orders SET status = 'paid', paid_at = ?, provider_ref = COALESCE(?, provider_ref) WHERE id = ?").run(now(), providerRef, o.id);
      if (o.type === 'single' && o.content_id) q.grant.run(o.user_id, o.content_id, o.id, now());
      if (o.type === 'custom' && o.request_id) {
        db.prepare("UPDATE custom_requests SET status = 'paid', updated_at = ? WHERE id = ? AND status IN ('pending','quoted')").run(now(), o.request_id);
      }
      if (o.type === 'subscription') extendSubscription(o.user_id, o, { periodStart, periodEnd });
      return { order: q.order.get(o.id), changed: true };
    });
    if (result.changed) {
      hub?.emit(result.order.user_id, { type: 'order', id: result.order.id, status: 'paid' });
      hub?.emitAdmin({ type: 'order', id: result.order.id, status: 'paid' });
    }
    return result.order;
  }

  /** Paiement de renouvellement (webhook Stripe `invoice.paid` ou renouvellement simulé). */
  function recordRenewal(userId, { providerRef = null, amountCents = cfg.subscription.priceCents, periodStart, periodEnd } = {}) {
    return tx(db, () => {
      if (providerRef) {
        const dup = db.prepare('SELECT * FROM orders WHERE provider_ref = ? AND type = ?').get(providerRef, 'subscription');
        if (dup) return dup;
      }
      const o = createOrder({ userId, amountCents, type: 'subscription', isRenewal: 1 });
      return markOrderPaid(o.id, { providerRef, periodStart, periodEnd });
    });
  }

  function setSubscriptionCancel(userId, cancel) {
    const u = q.user.get(userId);
    if (!subActive(u)) throw conflict('Aucun abonnement actif');
    db.prepare('UPDATE users SET subscription_status = ?, subscription_auto_renew = ? WHERE id = ?').run(cancel ? 'canceled' : 'active', cancel ? 0 : 1, userId);
  }

  /**
   * Tâche périodique : renouvelle (mock) ou expire les abonnements. Avec Stripe, les renouvellements
   * arrivent par webhook ; on n'expire qu'après un délai de grâce pour absorber les retards.
   */
  function runRenewals(t = now()) {
    const out = { renewed: 0, expired: 0 };
    const graceMs = cfg.payment.provider === 'mock' ? 0 : 3 * DAY;
    const due = db.prepare("SELECT * FROM users WHERE subscription_status IN ('active','canceled') AND subscription_until + ? <= ?").all(graceMs, t);
    for (const u of due) {
      if (cfg.payment.provider === 'mock' && u.subscription_status === 'active' && u.subscription_auto_renew) {
        let until = u.subscription_until;
        for (let i = 0; i < 12 && until <= t; i++) {
          const s = until;
          recordRenewal(u.id, { periodStart: s, periodEnd: s + cfg.subscription.periodDays * DAY });
          until = s + cfg.subscription.periodDays * DAY;
          out.renewed++;
        }
      } else {
        db.prepare("UPDATE users SET subscription_status = 'expired', subscription_auto_renew = 0 WHERE id = ?").run(u.id);
        out.expired++;
      }
    }
    return out;
  }

  function housekeeping() {
    const t = now();
    db.prepare("UPDATE orders SET status = 'canceled' WHERE status = 'pending' AND created_at < ?").run(t - 2 * DAY);
    db.prepare('DELETE FROM download_tokens WHERE expires_at < ?').run(t);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
    return runRenewals(t);
  }

  /* ---------- Demandes personnalisées ---------- */
  function quoteRequest(requestId, priceCents, note = '') {
    const r = tx(db, () => {
      const req = q.request.get(requestId);
      if (!req) throw notFound('Demande introuvable');
      if (!['pending', 'quoted'].includes(req.status)) throw conflict('Cette demande ne peut plus être chiffrée');
      if (!Number.isInteger(priceCents) || priceCents < 0) throw bad('Prix invalide');
      let order = req.order_id ? q.order.get(req.order_id) : null;
      if (order && order.status === 'pending') {
        db.prepare('UPDATE orders SET amount_cents = ? WHERE id = ?').run(priceCents, order.id);
      } else {
        order = createOrder({ userId: req.user_id, amountCents: priceCents, type: 'custom', requestId: req.id });
      }
      db.prepare("UPDATE custom_requests SET status = 'quoted', proposed_price_cents = ?, admin_note = ?, order_id = ?, updated_at = ? WHERE id = ?")
        .run(priceCents, note, order.id, now(), req.id);
      return q.request.get(req.id);
    });
    hub?.emit(r.user_id, { type: 'request', id: r.id, status: r.status });
    return r;
  }

  function closeRequest(requestId, status, { byUserId = null } = {}) {
    const r = tx(db, () => {
      const req = q.request.get(requestId);
      if (!req) throw notFound('Demande introuvable');
      if (byUserId && req.user_id !== byUserId) throw notFound('Demande introuvable');
      if (!['pending', 'quoted'].includes(req.status)) throw conflict('Cette demande ne peut plus être modifiée');
      db.prepare('UPDATE custom_requests SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), req.id);
      if (req.order_id) db.prepare("UPDATE orders SET status = 'canceled' WHERE id = ? AND status = 'pending'").run(req.order_id);
      return q.request.get(req.id);
    });
    hub?.emit(r.user_id, { type: 'request', id: r.id, status: r.status });
    hub?.emitAdmin({ type: 'request', id: r.id, status: r.status });
    return r;
  }

  function deliverRequest(requestId, contentId) {
    const r = tx(db, () => {
      const req = q.request.get(requestId);
      if (!req) throw notFound('Demande introuvable');
      if (req.status !== 'paid') throw conflict('La demande doit être payée avant livraison');
      const c = q.content.get(contentId);
      if (!c) throw notFound('Contenu introuvable');
      q.grant.run(req.user_id, c.id, req.order_id, now());
      db.prepare("UPDATE custom_requests SET status = 'delivered', delivery_content_id = ?, updated_at = ? WHERE id = ?").run(c.id, now(), req.id);
      return q.request.get(req.id);
    });
    hub?.emit(r.user_id, { type: 'request', id: r.id, status: r.status });
    return r;
  }

  return {
    canAccess, subActive, createOrder, prepareContentOrder, prepareSubscriptionOrder,
    markOrderPaid, recordRenewal, setSubscriptionCancel, runRenewals, housekeeping,
    quoteRequest, closeRequest, deliverRequest,
    getOrder: (id) => q.order.get(id),
  };
}
