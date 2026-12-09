import crypto from 'node:crypto';
import { HttpError, now } from '../util.js';
import { tx } from '../db.js';

/** Encode un objet imbriqué au format x-www-form-urlencoded attendu par l'API Stripe. */
export function encodeForm(obj, prefix = '') {
  const parts = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => {
      if (item !== null && typeof item === 'object') parts.push(encodeForm(item, `${key}[${i}]`));
      else parts.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(item)}`);
    });
    else if (typeof v === 'object') parts.push(encodeForm(v, key));
    else parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return parts.filter(Boolean).join('&');
}

/** Vérifie l'en-tête Stripe-Signature (schéma v1, HMAC-SHA256, tolérance 5 min). */
export function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300, t = Date.now()) {
  if (!header || !secret) return false;
  const items = Object.fromEntries(header.split(',').map((p) => p.split('=')).filter((p) => p.length === 2));
  const sigs = header.split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  const ts = Number(items.t);
  if (!ts || !sigs.length || Math.abs(t / 1000 - ts) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const exp = Buffer.from(expected);
  return sigs.some((s) => {
    const b = Buffer.from(s);
    return b.length === exp.length && crypto.timingSafeEqual(b, exp);
  });
}

function mockProvider({ cfg }) {
  return {
    name: 'mock',
    async startCheckout({ order }) {
      return { url: `${cfg.publicUrl}/pay/mock/${order.id}` };
    },
    async cancelSubscription() {},
    async resumeSubscription() {},
  };
}

function stripeProvider({ cfg, db, commerce, fetchImpl = fetch }) {
  const key = cfg.payment.stripeSecretKey;
  async function api(path, params, method = 'POST') {
    const res = await fetchImpl(`https://api.stripe.com/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: method === 'GET' ? undefined : encodeForm(params || {}),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpError(502, `Paiement indisponible (${json?.error?.message || res.status})`);
    return json;
  }

  const userBySub = db.prepare('SELECT * FROM users WHERE provider_subscription_id = ?');
  const userByCustomer = db.prepare('SELECT * FROM users WHERE provider_customer_id = ?');

  const provider = {
    name: 'stripe',
    async startCheckout({ order, user, label }) {
      const isSub = order.type === 'subscription';
      const params = {
        mode: isSub ? 'subscription' : 'payment',
        client_reference_id: String(order.id),
        metadata: { order_id: order.id, user_id: user.id },
        success_url: `${cfg.publicUrl}/checkout/success?order=${order.id}`,
        cancel_url: `${cfg.publicUrl}/checkout/cancel?order=${order.id}`,
        line_items: [{
          quantity: 1,
          price_data: {
            currency: order.currency,
            unit_amount: order.amount_cents,
            product_data: { name: label },
            ...(isSub ? { recurring: { interval: 'day', interval_count: cfg.subscription.periodDays } } : {}),
          },
        }],
        ...(user.provider_customer_id ? { customer: user.provider_customer_id } : { customer_email: user.email }),
        ...(isSub ? { subscription_data: { metadata: { order_id: order.id, user_id: user.id } } } : {}),
      };
      const s = await api('/checkout/sessions', params);
      db.prepare('UPDATE orders SET provider = ?, provider_ref = ? WHERE id = ?').run('stripe', s.id, order.id);
      return { url: s.url };
    },
    async cancelSubscription(user) {
      if (user.provider_subscription_id) await api(`/subscriptions/${user.provider_subscription_id}`, { cancel_at_period_end: true });
    },
    async resumeSubscription(user) {
      if (user.provider_subscription_id) await api(`/subscriptions/${user.provider_subscription_id}`, { cancel_at_period_end: false });
    },

    /** Traite un évènement déjà authentifié. Idempotent via webhook_events. */
    handleEvent(event) {
      return tx(db, () => {
        const seen = db.prepare('INSERT OR IGNORE INTO webhook_events (id, received_at) VALUES (?, ?)').run(event.id, now());
        if (seen.changes === 0) return 'duplicate';
        const obj = event.data?.object || {};
        switch (event.type) {
          case 'checkout.session.completed': {
            const order = commerce.getOrder(Number(obj.client_reference_id));
            if (!order) return 'unknown-order';
            if (obj.payment_status !== 'paid') return 'unpaid';
            // Garde-fou : le montant et la devise encaissés doivent correspondre à la commande.
            if (obj.amount_total !== order.amount_cents || String(obj.currency).toLowerCase() !== order.currency) {
              throw new HttpError(400, 'Montant ou devise incohérent');
            }
            if (obj.mode === 'subscription') {
              db.prepare('UPDATE users SET provider_customer_id = ?, provider_subscription_id = ? WHERE id = ?')
                .run(obj.customer || null, obj.subscription || null, order.user_id);
            }
            commerce.markOrderPaid(order.id, { providerRef: obj.payment_intent || obj.subscription || obj.id });
            return 'paid';
          }
          case 'checkout.session.expired': {
            db.prepare("UPDATE orders SET status = 'canceled' WHERE id = ? AND status = 'pending'").run(Number(obj.client_reference_id));
            return 'expired';
          }
          case 'invoice.paid': {
            if (obj.billing_reason !== 'subscription_cycle') return 'ignored';
            const u = userBySub.get(obj.subscription) || userByCustomer.get(obj.customer);
            if (!u) return 'unknown-user';
            const line = obj.lines?.data?.[0]?.period;
            commerce.recordRenewal(u.id, {
              providerRef: obj.id, amountCents: obj.amount_paid,
              periodStart: line?.start ? line.start * 1000 : undefined,
              periodEnd: line?.end ? line.end * 1000 : undefined,
            });
            return 'renewed';
          }
          case 'customer.subscription.updated': {
            const u = userBySub.get(obj.id);
            if (!u || !['active', 'canceled'].includes(u.subscription_status)) return 'ignored';
            db.prepare('UPDATE users SET subscription_status = ?, subscription_auto_renew = ? WHERE id = ?')
              .run(obj.cancel_at_period_end ? 'canceled' : 'active', obj.cancel_at_period_end ? 0 : 1, u.id);
            return 'synced';
          }
          case 'customer.subscription.deleted': {
            const u = userBySub.get(obj.id);
            if (!u) return 'unknown-user';
            db.prepare("UPDATE users SET subscription_status = 'expired', subscription_auto_renew = 0, subscription_until = MIN(COALESCE(subscription_until, ?), ?) WHERE id = ?").run(now(), now(), u.id);
            return 'ended';
          }
          default:
            return 'ignored';
        }
      });
    },
  };
  return provider;
}

export function createPayments(deps) {
  return deps.cfg.payment.provider === 'stripe' ? stripeProvider(deps) : mockProvider(deps);
}
