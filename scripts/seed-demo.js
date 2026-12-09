/* Données de démonstration : images abstraites générées (aucun vrai contenu), acheteurs, ventes, abonnés, demandes, messages.
   Usage : DATA_DIR=./data npm run seed:demo   (identifiants affichés à la fin) */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth.js';

const { ctx, close } = await createApp();
const { db, commerce, storage, cfg } = ctx;
if (db.prepare('SELECT COUNT(*) n FROM content').get().n > 0) { console.log('Base non vide : seed ignoré.'); await close(); process.exit(0); }

const DAY = 86400_000, now = Date.now();
let seed = 42; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(rnd() * a.length)];

async function art(i) {
  const hue = (i * 47) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 70) % 360},65%,22%)"/></linearGradient>
    <radialGradient id="r" cx=".7" cy=".25" r=".5"><stop offset="0" stop-color="hsl(${(hue + 30) % 360},90%,80%)" stop-opacity=".9"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
    <rect width="800" height="1000" fill="url(#g)"/><rect width="800" height="1000" fill="url(#r)"/>
    <circle cx="${200 + (i * 90) % 400}" cy="${650 - (i * 37) % 200}" r="${120 + (i * 13) % 80}" fill="hsl(${hue},60%,70%)" fill-opacity=".25"/></svg>`;
  const file = path.join(storage.tmpDir, `seed-${i}.jpg`);
  await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toFile(file);
  return file;
}

const catalog = [
  ['Aube sur la dune', 'Plage', 9, 'standard', ['sable', 'lumière', 'été']], ['Golden hour', 'Plage', 12, 'standard', ['lumière', 'coucher de soleil']],
  ['Marée basse', 'Plage', 8, 'standard', ['eau', 'sable']], ['Studio velours', 'Studio', 15, 'standard', ['fond sombre', 'élégant']],
  ['Satin & lumière', 'Studio', 18, 'standard', ['élégant', 'soie']], ['Monochrome', 'Studio', 10, 'standard', ['noir et blanc']],
  ['Sous-bois', 'Nature', 7, 'standard', ['forêt', 'automne']], ['Prairie en fleurs', 'Nature', 7, 'standard', ['printemps', 'fleurs']],
  ['Collection Gold — Hiver', 'Exclusif', 0, 'gold', ['hiver', 'exclusif']], ['Collection Gold — Nuit', 'Exclusif', 0, 'gold', ['nuit', 'exclusif']],
  ['Collection Gold — Été', 'Exclusif', 0, 'gold', ['été', 'exclusif']], ['Brouillon à finaliser', 'Non classé', 5, 'standard', []],
];
const content = [];
for (const [i, [title, category, price, access, tags]] of catalog.entries()) {
  const c = await ctx.createContentFromFile({
    tmpPath: await art(i), originalName: `${title}.jpg`,
    fields: { title, category, price_cents: price * 100, access, status: i === catalog.length - 1 ? 'private' : 'published', description: `${title} — série exclusive. Fichier haute définition livré après achat.`, meta_description: `${title} : contenu exclusif, téléchargement immédiat.` },
    tags,
  });
  content.push(c);
}
const published = content.filter((c) => c.status === 'published' && c.access === 'standard');

const pw = await hashPassword('demo-password-1');
const buyers = ['Camille', 'Julien', 'Sarah', 'Maxime', 'Inès', 'Lucas'].map((n, i) => {
  const r = db.prepare('INSERT INTO users (email, password_hash, display_name, role, created_at) VALUES (?,?,?,?,?)').run(`${n.toLowerCase()}@demo.test`, pw, n, 'buyer', now - (40 - i) * DAY);
  return { id: Number(r.lastInsertRowid), name: n };
});

// Audience sur 30 jours (vues > clics > achats)
const ev = db.prepare('INSERT INTO content_events (content_id, type, visitor, created_at) VALUES (?,?,?,?)');
for (let d = 29; d >= 0; d--) {
  const n = 25 + Math.floor(rnd() * 40) + (29 - d);
  for (let k = 0; k < n; k++) {
    const c = pick([...published, ...published.slice(0, 3), ...published.slice(0, 2)]);
    const t = now - d * DAY - Math.floor(rnd() * DAY);
    ev.run(c.id, 'view', `v${d}-${k}`, t);
    if (rnd() < 0.55) ev.run(c.id, 'click', `v${d}-${k}`, t - 5000);
  }
}
// Ventes unitaires datées
for (let d = 29; d >= 0; d--) {
  for (let k = 0, n = Math.floor(rnd() * 4); k < n; k++) {
    const buyer = pick(buyers), c = pick(published.slice(0, 6));
    if (db.prepare('SELECT 1 FROM entitlements WHERE user_id = ? AND content_id = ?').get(buyer.id, c.id)) continue;
    const o = commerce.createOrder({ userId: buyer.id, amountCents: c.price_cents, type: 'single', contentId: c.id });
    commerce.markOrderPaid(o.id, { providerRef: `demo_${o.id}` });
    const t = now - d * DAY - Math.floor(rnd() * DAY * 0.8);
    db.prepare('UPDATE orders SET created_at = ?, paid_at = ? WHERE id = ?').run(t - 60000, t, o.id);
  }
}
// Abonnés : 2 actifs (dont 1 résilié), 1 expiré
for (const [b, offset, cancel] of [[buyers[0], 12, false], [buyers[1], 20, true], [buyers[2], -3, false]]) {
  const o = commerce.createOrder({ userId: b.id, amountCents: cfg.subscription.priceCents, type: 'subscription' });
  const start = now - (cfg.subscription.periodDays - offset) * DAY;
  commerce.markOrderPaid(o.id, { providerRef: `demo_sub_${o.id}`, periodStart: start, periodEnd: start + cfg.subscription.periodDays * DAY });
  db.prepare('UPDATE orders SET created_at = ?, paid_at = ? WHERE id = ?').run(start, start, o.id);
  if (cancel) commerce.setSubscriptionCancel(b.id, true);
  if (offset < 0) db.prepare("UPDATE users SET subscription_status = 'expired', subscription_until = ? WHERE id = ?").run(now + offset * DAY, b.id);
}
// Demandes sur-mesure à différents stades
const reqs = [
  [buyers[3], 'Séance bord de mer', 'Photos au bord de la mer au coucher du soleil, vernis rouge, sable fin.'],
  [buyers[4], 'Ambiance cosy hiver', 'Chaussettes en laine, plaid, lumière chaude, vernis bordeaux.'],
  [buyers[5], 'Série plage vernis rouge', 'Sur le sable, vernis rouge, eau turquoise si possible.'],
  [buyers[1], 'Studio fond sombre', 'Fond noir, éclairage doux, ambiance élégante, vernis noir.'],
];
reqs.forEach(([b, title, description], i) => {
  const r = db.prepare('INSERT INTO custom_requests (user_id, title, description, created_at, updated_at) VALUES (?,?,?,?,?)').run(b.id, title, description, now - (i + 1) * DAY, now - (i + 1) * DAY);
  const id = Number(r.lastInsertRowid);
  if (i === 1) commerce.quoteRequest(id, 4500, 'Livraison sous 3 jours');
  if (i === 2) { commerce.quoteRequest(id, 6000, ''); const oid = db.prepare('SELECT order_id FROM custom_requests WHERE id = ?').get(id).order_id; commerce.markOrderPaid(oid, { providerRef: 'demo_custom' }); }
});
// Recherches
for (const [q, results, n] of [['plage', 3, 9], ['vernis rouge', 0, 7], ['noir et blanc', 1, 4], ['hiver', 1, 5], ['rouge', 0, 3], ['soie', 1, 2]]) {
  for (let k = 0; k < n; k++) db.prepare('INSERT INTO search_log (q, results, created_at) VALUES (?,?,?)').run(q, results, now - Math.floor(rnd() * 25) * DAY);
}
// Messages
const admin = db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id;
const msg = (from, to, body, ago, read = true) => db.prepare('INSERT INTO messages (sender_id, recipient_id, body, created_at, read_at) VALUES (?,?,?,?,?)').run(from, to, body, now - ago * 60_000, read ? now : null);
msg(buyers[4].id, admin, 'Bonjour ! Est-il possible d’avoir la série avec un plaid bordeaux ?', 190);
msg(admin, buyers[4].id, 'Bonjour Inès, oui bien sûr. Je vous envoie un devis dans la journée.', 150);
msg(buyers[4].id, admin, 'Parfait, merci ! Plutôt en format portrait.', 140, false);
msg(buyers[3].id, admin, 'Salut, la séance bord de mer, c’est faisable ce week-end ?', 45, false);
fs.writeFileSync(path.join(cfg.dataDir, '.demo'), '1');
const a = db.prepare("SELECT email FROM users WHERE role = 'admin'").get();
console.log(`Démo prête.\n  Acheteurs : camille@demo.test … lucas@demo.test / demo-password-1\n  Admin     : ${a.email} (mot de passe : ADMIN_PASSWORD ou celui affiché au premier démarrage)`);
await close();
