import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, Client, login, register, uploadContent } from './helpers.js';
import { encodeForm, verifyStripeSignature } from '../server/payments/index.js';
import { loadConfig } from '../server/config.js';

const SECRET = 'whsec_test_secret';
let app, admin, stripeCalls, realFetch;

before(async () => {
  realFetch = globalThis.fetch;
  stripeCalls = [];
  globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith('https://api.stripe.com')) {
      stripeCalls.push({ url: String(url), body: opts.body });
      return new Response(JSON.stringify({ id: 'cs_test_' + stripeCalls.length, url: 'https://checkout.stripe.test/pay' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
  app = await startTestApp({ payment: { provider: 'stripe', stripeSecretKey: 'sk_test_x', stripeWebhookSecret: SECRET } });
  admin = await login(app.base, 'admin@test.local', 'admin-password-123');
});
after(async () => { globalThis.fetch = realFetch; await app.stop(); });

const sign = (body, secret = SECRET, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
let evn = 0;
async function hook(event, { secret = SECRET, t } = {}) {
  const body = JSON.stringify({ id: `evt_${++evn}`, ...event });
  const res = await fetch(app.base + '/api/payments/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sign(body, secret, t) }, body });
  return { status: res.status, data: await res.json(), id: JSON.parse(body).id, body };
}

test('config : le mock est interdit en production', () => {
  const keys = ['NODE_ENV', 'PAYMENT_PROVIDER', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.NODE_ENV = 'production'; process.env.PAYMENT_PROVIDER = 'mock';
    assert.throws(() => loadConfig(), /mock/);
    process.env.PAYMENT_PROVIDER = 'stripe'; delete process.env.STRIPE_SECRET_KEY;
    assert.throws(() => loadConfig(), /STRIPE_SECRET_KEY/);
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('encodeForm : imbrication Stripe', () => {
  assert.equal(decodeURIComponent(encodeForm({ a: { b: [{ c: 1 }, 2] }, d: 'x y' })), 'a[b][0][c]=1&a[b][1]=2&d=x y');
});

test('signature : horodatage, secret et corps altéré', () => {
  const b = '{"a":1}', t = Math.floor(Date.now() / 1000);
  assert.ok(verifyStripeSignature(b, sign(b), SECRET));
  assert.ok(!verifyStripeSignature(b + ' ', sign(b), SECRET));
  assert.ok(!verifyStripeSignature(b, sign(b, 'autre'), SECRET));
  assert.ok(!verifyStripeSignature(b, sign(b, SECRET, t - 3600), SECRET));
  assert.ok(!verifyStripeSignature(b, '', SECRET));
});

test('mode Stripe : pas de confirmation mock, webhook refuse les signatures invalides', async () => {
  const b = await register(app.base, 'Zoe');
  assert.equal((await b.post('/api/payments/mock/1/confirm', {})).status, 404);
  const r = await new Client(app.base).req('POST', '/api/payments/stripe/webhook', { raw: '{}', headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 400);
  assert.equal((await hook({ type: 'checkout.session.completed', data: { object: {} } }, { secret: 'mauvais' })).status, 400);
});

test('achat : session Checkout créée, paiement confirmé par webhook uniquement', async () => {
  const item = await uploadContent(admin, { title: 'Stripe item', price_cents: '1990' });
  const b = await register(app.base, 'Yan');
  const co = await b.post(`/api/checkout/content/${item.id}`, {});
  assert.equal(co.data.url, 'https://checkout.stripe.test/pay');
  const sent = decodeURIComponent(stripeCalls.at(-1).body);
  assert.match(sent, /mode=payment/);
  assert.match(sent, /unit_amount\]=1990/);
  assert.match(sent, new RegExp(`client_reference_id=${co.data.order_id}`));
  // pas encore d'accès : le simple retour navigateur ne prouve rien
  assert.equal((await b.post(`/api/content/${item.id}/download-link`, {})).status, 403);

  // montant altéré → rejeté, commande intacte
  const bad = await hook({ type: 'checkout.session.completed', data: { object: { client_reference_id: String(co.data.order_id), payment_status: 'paid', amount_total: 100, currency: 'eur', mode: 'payment' } } });
  assert.equal(bad.status, 400);
  assert.equal(app.ctx.commerce.getOrder(co.data.order_id).status, 'pending');

  const ok = await hook({ type: 'checkout.session.completed', data: { object: { client_reference_id: String(co.data.order_id), payment_status: 'paid', amount_total: 1990, currency: 'eur', mode: 'payment', payment_intent: 'pi_1' } } });
  assert.equal(ok.data.result, 'paid');
  assert.equal(app.ctx.commerce.getOrder(co.data.order_id).status, 'paid');
  assert.equal((await b.post(`/api/content/${item.id}/download-link`, {})).status, 200);
  // rejeu de la même notification : ignoré
  const replay = await fetch(app.base + '/api/payments/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': sign(ok.body) }, body: ok.body });
  assert.equal((await replay.json()).result, 'duplicate');
});

test('abonnement : souscription, renouvellement, résiliation, fin', async () => {
  const b = await register(app.base, 'Xia');
  const co = await b.post('/api/checkout/subscription', {});
  assert.match(decodeURIComponent(stripeCalls.at(-1).body), /mode=subscription/);
  assert.match(decodeURIComponent(stripeCalls.at(-1).body), /recurring\]\[interval\]=day/);
  await hook({ type: 'checkout.session.completed', data: { object: { client_reference_id: String(co.data.order_id), payment_status: 'paid', amount_total: 1500, currency: 'eur', mode: 'subscription', customer: 'cus_1', subscription: 'sub_1' } } });
  const u = () => app.ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(b.user.id);
  assert.equal(u().subscription_status, 'active');
  assert.equal(u().provider_subscription_id, 'sub_1');
  const until1 = u().subscription_until;

  // renouvellement via invoice.paid
  const start = Math.floor(until1 / 1000), end = start + 30 * 86400;
  const inv = { type: 'invoice.paid', data: { object: { id: 'in_2', billing_reason: 'subscription_cycle', subscription: 'sub_1', customer: 'cus_1', amount_paid: 1500, lines: { data: [{ period: { start, end } }] } } } };
  assert.equal((await hook(inv)).data.result, 'renewed');
  assert.equal(u().subscription_until, end * 1000);
  // la première facture ne crée pas de doublon
  assert.equal((await hook({ type: 'invoice.paid', data: { object: { id: 'in_1', billing_reason: 'subscription_create', subscription: 'sub_1' } } })).data.result, 'ignored');

  // résiliation côté Stripe (cancel_at_period_end) puis côté app
  await hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_1', cancel_at_period_end: true } } });
  assert.equal(u().subscription_status, 'canceled');
  await hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_1', cancel_at_period_end: false } } });
  assert.equal(u().subscription_status, 'active');
  const n = stripeCalls.length;
  assert.equal((await b.post('/api/subscription/cancel', {})).data.subscription.status, 'canceled');
  assert.match(stripeCalls.at(-1).url, /subscriptions\/sub_1/);
  assert.equal(stripeCalls.length, n + 1);

  await hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } });
  assert.equal(u().subscription_status, 'expired');
  assert.equal((await b.get('/api/subscription')).data.subscription.active, false);
});

test('Stripe : pas d’expiration prématurée pendant le délai de grâce', async () => {
  const b = await register(app.base, 'Wim');
  const co = await b.post('/api/checkout/subscription', {});
  await hook({ type: 'checkout.session.completed', data: { object: { client_reference_id: String(co.data.order_id), payment_status: 'paid', amount_total: 1500, currency: 'eur', mode: 'subscription', customer: 'cus_9', subscription: 'sub_9' } } });
  const until = app.ctx.db.prepare('SELECT subscription_until u FROM users WHERE id = ?').get(b.user.id).u;
  assert.deepEqual(app.ctx.commerce.runRenewals(until + 86400_000), { renewed: 0, expired: 0 }); // grâce de 3 jours
  assert.deepEqual(app.ctx.commerce.runRenewals(until + 4 * 86400_000), { renewed: 0, expired: 1 });
});
