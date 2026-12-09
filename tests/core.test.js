import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, Client, login, register, uploadContent, testImage, fileForm } from './helpers.js';

let app, admin;
before(async () => {
  app = await startTestApp();
  admin = await login(app.base, 'admin@test.local', 'admin-password-123');
});
after(() => app.stop());

test('auth : inscription, session, déconnexion, CSRF', async () => {
  const c = new Client(app.base);
  // sans en-tête CSRF : refusé
  const noCsrf = await fetch(app.base + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noCsrf.status, 403);
  // Origin étrangère : refusée
  const evil = await c.post('/api/auth/login', { email: 'a@b.c', password: 'x' }, { headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  // mot de passe trop court
  assert.equal((await c.post('/api/auth/register', { email: 'x@y.zz', display_name: 'Xx', password: 'short' })).status, 400);
  const ok = await c.post('/api/auth/register', { email: 'bob@test.local', display_name: 'Bob', password: 'password-1234' });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.user.role, 'buyer');
  assert.equal((await c.post('/api/auth/register', { email: 'BOB@test.local', display_name: 'Bob', password: 'password-1234' })).status, 409);
  assert.equal((await c.get('/api/auth/me')).data.user.email, 'bob@test.local');
  await c.post('/api/auth/logout', {});
  assert.equal((await c.get('/api/auth/me')).data.user, null);
  assert.equal((await c.post('/api/auth/login', { email: 'bob@test.local', password: 'wrong-password' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: 'bob@test.local', password: 'password-1234' })).status, 200);
});

test('auth : le hash n’est jamais exposé, les routes admin sont fermées aux acheteurs', async () => {
  const b = await register(app.base, 'Carl');
  assert.ok(!JSON.stringify((await b.get('/api/auth/me')).data).includes('scrypt'));
  for (const url of ['/api/admin/content', '/api/admin/orders', '/api/admin/sales', '/api/admin/analytics', '/api/admin/requests']) {
    assert.equal((await b.get(url)).status, 403, url);
    assert.equal((await new Client(app.base).get(url)).status, 401, url);
  }
});

test('login : limitation du nombre de tentatives', async () => {
  const c = new Client(app.base);
  let last;
  for (let i = 0; i < 12; i++) last = await c.post('/api/auth/login', { email: 'nobody@test.local', password: 'whatever-pass' });
  assert.equal(last.status, 429);
});

test('upload : signature vérifiée, métadonnées retirées, source jamais exposée', async () => {
  const fake = await admin.req('POST', '/api/admin/content', { form: fileForm(Buffer.from('<?php echo 1; ?>'), 'evil.jpg', { title: 'x' }) });
  assert.equal(fake.status, 415);

  const item = await uploadContent(admin, { title: 'Soirée été', category: 'Plage', tags: 'été, Sable ,été', price_cents: '700', description: 'Une description' });
  assert.equal(item.slug, 'soiree-ete');
  assert.deepEqual(item.tags, ['sable', 'été']);
  assert.ok(item.has_preview);
  const raw = JSON.stringify(item);
  assert.ok(!raw.includes('source_path'));

  const anon = new Client(app.base);
  const cat = await anon.get('/api/catalog');
  assert.equal(cat.data.total, 1);
  assert.ok(!JSON.stringify(cat.data).includes('source_path'));
  assert.equal(cat.data.items[0].owned, false);
  const prev = await anon.get(item.preview_url);
  assert.equal(prev.status, 200);
  assert.equal(prev.headers.get('content-type'), 'image/jpeg');
  assert.equal((await anon.get(`/api/admin/content/${item.id}/source`)).status, 401);
});

test('catalogue : le contenu privé est invisible, filtres et recherche', async () => {
  const priv = await uploadContent(admin, { title: 'Secret', status: 'private', category: 'Cachée' });
  const anon = new Client(app.base);
  assert.equal((await anon.get(`/api/content/${priv.slug}`)).status, 404);
  assert.equal((await anon.get(priv.preview_url)).status, 404);
  assert.ok(!(await anon.get('/api/catalog')).data.items.some((i) => i.id === priv.id));
  const byCat = await anon.get('/api/catalog?category=Plage');
  assert.equal(byCat.data.total, 1);
  const q = await anon.get('/api/catalog?q=' + encodeURIComponent('100%_'));
  assert.equal(q.data.total, 0); // les jokers LIKE sont échappés
  const sorted = await anon.get('/api/catalog?sort=price_desc');
  assert.ok(sorted.data.items.length >= 1);
  const facets = await anon.get('/api/catalog/facets');
  assert.ok(facets.data.categories.some((c) => c.name === 'Plage'));
});

test('achat unique : paiement → droit → lien éphémère → téléchargement', async () => {
  const buf = await testImage('#336699');
  const item = await uploadContent(admin, { title: 'À acheter', price_cents: '900' }, buf);
  const buyer = await register(app.base, 'Dana');
  // pas d'accès avant paiement
  assert.equal((await buyer.post(`/api/content/${item.id}/download-link`, {})).status, 403);
  const co = await buyer.post(`/api/checkout/content/${item.id}`, {});
  assert.equal(co.status, 200);
  assert.match(co.data.url, /\/pay\/mock\/\d+$/);
  // un autre utilisateur ne peut pas confirmer la commande
  const other = await register(app.base, 'Eve');
  assert.equal((await other.post(`/api/payments/mock/${co.data.order_id}/confirm`, {})).status, 404);
  assert.equal((await buyer.post(`/api/payments/mock/${co.data.order_id}/confirm`, {})).data.order.status, 'paid');
  // idempotent
  assert.equal((await buyer.post(`/api/payments/mock/${co.data.order_id}/confirm`, {})).status, 200);
  assert.equal((await buyer.post(`/api/checkout/content/${item.id}`, {})).status, 409); // déjà acheté

  const link = await buyer.post(`/api/content/${item.id}/download-link`, {});
  assert.equal(link.status, 200);
  assert.ok(link.data.expires_in > 0);
  // lien volé : sans session ou avec la session d'un autre → refusé
  assert.equal((await new Client(app.base).get(link.data.url)).status, 410);
  assert.equal((await other.get(link.data.url)).status, 410);
  const dl = await buyer.get(link.data.url);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /attachment/);
  assert.ok(dl.data.length > 100); // fichier réel, ré-encodé sans EXIF
  // nombre d'usages borné
  for (let i = 0; i < app.ctx.cfg.download.maxUses - 1; i++) assert.equal((await buyer.get(link.data.url)).status, 200);
  assert.equal((await buyer.get(link.data.url)).status, 410);
  // expiration
  const l2 = await buyer.post(`/api/content/${item.id}/download-link`, {});
  app.ctx.db.prepare('UPDATE download_tokens SET expires_at = ?').run(Date.now() - 1000);
  assert.equal((await buyer.get(l2.data.url)).status, 410);
  // accès révoqué => lien inutilisable même non expiré
  const l3 = await buyer.post(`/api/content/${item.id}/download-link`, {});
  app.ctx.db.prepare('DELETE FROM entitlements WHERE user_id = ?').run(buyer.user.id);
  assert.equal((await buyer.get(l3.data.url)).status, 403);
});

test('contenu gratuit : obtenu sans paiement', async () => {
  const item = await uploadContent(admin, { title: 'Gratuit', price_cents: '0' });
  const b = await register(app.base, 'Fred');
  const r = await b.post(`/api/checkout/content/${item.id}`, {});
  assert.equal(r.data.free, true);
  assert.equal((await b.post(`/api/content/${item.id}/download-link`, {})).status, 200);
});

test('abonnement Gold : déverrouillage, résiliation, renouvellement, expiration', async () => {
  const gold = await uploadContent(admin, { title: 'Gold exclusif', access: 'gold', price_cents: '0' });
  const buyer = await register(app.base, 'Gina');
  assert.equal((await buyer.post(`/api/content/${gold.id}/download-link`, {})).status, 403);
  assert.equal((await buyer.post(`/api/checkout/content/${gold.id}`, {})).status, 409); // pas d’achat unitaire

  const co = await buyer.post('/api/checkout/subscription', {});
  await buyer.post(`/api/payments/mock/${co.data.order_id}/confirm`, {});
  const sub = (await buyer.get('/api/subscription')).data.subscription;
  assert.equal(sub.active, true);
  assert.equal(sub.auto_renew, true);
  assert.equal((await buyer.post('/api/checkout/subscription', {})).status, 409);
  assert.equal((await buyer.post(`/api/content/${gold.id}/download-link`, {})).status, 200);
  assert.equal((await buyer.get(`/api/content/${gold.slug}`)).data.item.owned, true);
  assert.ok((await buyer.get('/api/my/library')).data.gold.some((c) => c.id === gold.id));

  // résiliation : accès conservé jusqu'à la fin de période, pas de renouvellement
  const c = (await buyer.post('/api/subscription/cancel', {})).data.subscription;
  assert.equal(c.status, 'canceled'); assert.equal(c.active, true); assert.equal(c.auto_renew, false);
  const day = 86400_000, period = app.ctx.cfg.subscription.periodDays * day;
  assert.deepEqual(app.ctx.commerce.runRenewals(Date.now() + 5 * day), { renewed: 0, expired: 0 });
  assert.deepEqual(app.ctx.commerce.runRenewals(Date.now() + period + day), { renewed: 0, expired: 1 });
  assert.equal((await buyer.get('/api/subscription')).data.subscription.active, false);
  assert.equal((await buyer.post(`/api/content/${gold.id}/download-link`, {})).status, 403);

  // réabonnement puis renouvellement automatique (mock)
  const co2 = await buyer.post('/api/checkout/subscription', {});
  await buyer.post(`/api/payments/mock/${co2.data.order_id}/confirm`, {});
  const until = app.ctx.db.prepare('SELECT subscription_until u FROM users WHERE id = ?').get(buyer.user.id).u;
  const out = app.ctx.commerce.runRenewals(until + 1000);
  assert.equal(out.renewed, 1);
  const after = app.ctx.db.prepare('SELECT subscription_until u FROM users WHERE id = ?').get(buyer.user.id).u;
  assert.equal(after, until + period); // continuité de période, pas de dérive
  const orders = (await buyer.get('/api/orders')).data.orders;
  assert.equal(orders.filter((o) => o.type === 'subscription' && o.is_renewal === 1 && o.status === 'paid').length, 1);
});

test('demande personnalisée : devis → paiement → livraison → téléchargement', async () => {
  const buyer = await register(app.base, 'Hugo');
  const rq = await buyer.post('/api/requests', { title: 'Séance bord de mer', description: 'Photos au bord de la mer, vernis rouge, coucher de soleil' });
  assert.equal(rq.status, 201);
  const id = rq.data.request.id;
  assert.equal((await buyer.post('/api/requests', { title: 'x', description: 'court' })).status, 400);
  // payer avant devis : impossible
  assert.equal((await buyer.post('/api/checkout/order/1', {})).status, 404);
  const q1 = await admin.post(`/api/admin/requests/${id}/quote`, { price_cents: 4500, note: 'Livraison sous 3 jours' });
  assert.equal(q1.data.request.status, 'quoted');
  const q2 = await admin.post(`/api/admin/requests/${id}/quote`, { price_cents: 5000 }); // re-chiffrage
  const orderId = q2.data.request.order_id;
  assert.equal(app.ctx.db.prepare('SELECT amount_cents a FROM orders WHERE id = ?').get(orderId).a, 5000);
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM orders WHERE request_id = ?").get(id).n, 1);
  // livraison avant paiement : refusée
  assert.equal((await admin.req('POST', `/api/admin/requests/${id}/deliver`, { form: fileForm(await testImage(), 'a.jpg') })).status, 409);
  const co = await buyer.post(`/api/checkout/order/${orderId}`, {});
  await buyer.post(`/api/payments/mock/${co.data.order_id}/confirm`, {});
  assert.equal((await buyer.get('/api/requests')).data.requests[0].status, 'paid');
  const del = await admin.req('POST', `/api/admin/requests/${id}/deliver`, { form: fileForm(await testImage('#aa3355'), 'livraison.jpg') });
  assert.equal(del.status, 200);
  assert.equal(del.data.request.status, 'delivered');
  const cid = del.data.request.delivery_content_id;
  assert.equal((await buyer.post(`/api/content/${cid}/download-link`, {})).status, 200);
  // le contenu livré reste privé : invisible dans le catalogue, inaccessible aux autres
  const other = await register(app.base, 'Iris');
  assert.equal((await other.post(`/api/content/${cid}/download-link`, {})).status, 403);
  assert.ok(!(await other.get('/api/catalog')).data.items.some((i) => i.id === cid));
});

test('demande : annulation par l’acheteur et refus par l’admin', async () => {
  const buyer = await register(app.base, 'Jade');
  const r1 = (await buyer.post('/api/requests', { title: 'Demande A', description: 'Description suffisante' })).data.request;
  assert.equal((await buyer.post(`/api/requests/${r1.id}/cancel`, {})).data.request.status, 'canceled');
  const r2 = (await buyer.post('/api/requests', { title: 'Demande B', description: 'Description suffisante' })).data.request;
  assert.equal((await admin.post(`/api/admin/requests/${r2.id}/decline`, {})).data.request.status, 'declined');
  assert.equal((await buyer.post(`/api/requests/${r2.id}/cancel`, {})).status, 409);
  const other = await register(app.base, 'Kim');
  const r3 = (await buyer.post('/api/requests', { title: 'Demande C', description: 'Description suffisante' })).data.request;
  assert.equal((await other.post(`/api/requests/${r3.id}/cancel`, {})).status, 404);
});

test('admin : suppression protégée si le contenu a été vendu', async () => {
  const item = await uploadContent(admin, { title: 'Vendu', price_cents: '100' });
  const b = await register(app.base, 'Leo');
  const co = await b.post(`/api/checkout/content/${item.id}`, {});
  await b.post(`/api/payments/mock/${co.data.order_id}/confirm`, {});
  assert.equal((await admin.del(`/api/admin/content/${item.id}`)).status, 409);
  assert.equal((await admin.del(`/api/admin/content/${item.id}?force=true`)).status, 200);
});

test('admin : édition, déplacement et réordonnancement', async () => {
  const a = await uploadContent(admin, { title: 'Ordre A', category: 'X' });
  const b = await uploadContent(admin, { title: 'Ordre B', category: 'X' });
  const upd = await admin.put(`/api/admin/content/${a.id}`, { form: (() => { const f = new FormData(); f.append('title', 'Ordre A bis'); f.append('price_cents', '1234'); f.append('tags', 'un,deux'); f.append('meta_description', 'Desc SEO'); return f; })() });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.item.price_cents, 1234);
  assert.equal(upd.data.item.slug, 'ordre-a-bis');
  assert.deepEqual(upd.data.item.tags, ['deux', 'un']);
  const mv = await admin.post(`/api/admin/content/${b.id}/move`, { category: 'Nouvelle', add_tag: 'drag' });
  assert.equal(mv.data.item.category, 'Nouvelle');
  assert.ok(mv.data.item.tags.includes('drag'));
  assert.equal((await admin.post('/api/admin/content/reorder', { ids: [b.id, a.id] })).status, 200);
  const list = (await admin.get('/api/admin/content')).data.items.map((i) => i.id);
  assert.ok(list.indexOf(b.id) < list.indexOf(a.id));
  assert.equal((await admin.put(`/api/admin/content/${a.id}`, { form: (() => { const f = new FormData(); f.append('price_cents', '-5'); return f; })() })).status, 400);
});

test('SEO : meta et JSON-LD injectés côté serveur, contenu privé jamais indexé', async () => {
  const item = await uploadContent(admin, { title: 'Page SEO <script>', meta_title: 'Titre SEO', meta_description: 'Description "SEO"', price_cents: '1250' });
  const c = new Client(app.base);
  const html = (await c.get(`/c/${item.slug}`)).data.toString();
  assert.match(html, /<title>Titre SEO<\/title>/);
  assert.match(html, /application\/ld\+json/);
  assert.ok(!html.includes('<script>alert'));
  assert.match(html, /"price":"12.50"/);
  const priv = await uploadContent(admin, { title: 'Privé SEO', status: 'private' });
  assert.ok(!(await c.get(`/c/${priv.slug}`)).data.toString().includes('Privé SEO'));
  const sm = (await c.get('/sitemap.xml')).data.toString();
  assert.ok(sm.includes(item.slug) && !sm.includes(priv.slug));
  assert.match((await c.get('/admin')).data.toString(), /noindex/);
});

test('analytics & ventes : agrégats cohérents', async () => {
  const item = await uploadContent(admin, { title: 'Stats', price_cents: '1000', category: 'Statcat' });
  const v = new Client(app.base);
  await v.get('/api/catalog?q=introuvable-xyz');
  assert.equal((await v.post(`/api/content/${item.id}/event`, { type: 'view' })).data.counted, true);
  assert.equal((await v.post(`/api/content/${item.id}/event`, { type: 'view' })).data.counted, false); // dédupliqué
  await v.post(`/api/content/${item.id}/event`, { type: 'click' });
  assert.equal((await admin.post(`/api/content/${item.id}/event`, { type: 'view' })).data.counted, false); // l'admin ne compte pas
  const b = await register(app.base, 'Mona');
  const co = await b.post(`/api/checkout/content/${item.id}`, {});
  await b.post(`/api/payments/mock/${co.data.order_id}/confirm`, {});
  await b.post('/api/requests', { title: 'Demande récurrente', description: 'vernis rouge coucher de soleil plage' });
  await register(app.base, 'Nina').then((n) => n.post('/api/requests', { title: 'Autre demande', description: 'vernis rouge sur le sable' }));

  const sales = (await admin.get('/api/admin/sales?days=7')).data;
  assert.ok(sales.totals.revenue >= 1000);
  assert.equal(sales.daily.length, 7);
  assert.equal(sales.daily.reduce((s, d) => s + d.revenue, 0), sales.totals.revenue);
  const row = sales.articles.find((a) => a.id === item.id);
  assert.equal(row.views, 1); assert.equal(row.sales, 1); assert.equal(row.conversion, 1);
  assert.ok(sales.subscriptions.mrr_cents >= 0);

  const an = (await admin.get('/api/admin/analytics?days=7')).data;
  assert.ok(an.funnel.views >= 1 && an.funnel.purchases >= 1);
  assert.ok(an.unmet_searches.some((s) => s.q === 'introuvable-xyz'));
  const kw = an.requests.keywords.find((k) => k.word === 'vernis');
  assert.ok(kw && kw.count >= 2);
  assert.ok(an.categories.some((c) => c.name === 'Statcat' && c.revenue === 1000));
});
