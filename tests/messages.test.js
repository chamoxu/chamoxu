import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startTestApp, Client, login, register } from './helpers.js';

let app, admin, adminId;
before(async () => {
  app = await startTestApp();
  admin = await login(app.base, 'admin@test.local', 'admin-password-123');
  adminId = (await admin.get('/api/auth/me')).data.user.id;
});
after(() => app.stop());

function connect(client, { origin } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`, { headers: { cookie: client.cookieHeader(), ...(origin ? { origin } : {}) } });
    ws.events = [];
    ws.on('message', (d) => ws.events.push(JSON.parse(d.toString())));
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
    ws.once('unexpected-response', (_q, res) => reject(Object.assign(new Error('refused'), { status: res.statusCode })));
  });
}
const waitFor = async (ws, pred, ms = 2000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const e = ws.events.find(pred); if (e) return e; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('timeout; events=' + JSON.stringify(ws.events));
};

test('WebSocket : refusé sans session ou avec une origine étrangère', async () => {
  await assert.rejects(connect(new Client(app.base)), (e) => e.status === 401);
  const b = await register(app.base, 'Ann');
  await assert.rejects(connect(b, { origin: 'https://evil.example' }), (e) => e.status === 403);
});

test('messagerie temps réel acheteur ⇄ admin', async () => {
  const buyer = await register(app.base, 'Ben');
  const wsB = await connect(buyer), wsA = await connect(admin);
  await waitFor(wsB, (e) => e.type === 'ready');

  // l'acheteur écrit : il ne choisit pas le destinataire (toujours le support)
  const sent = await buyer.post('/api/messages', { body: 'Bonjour, une demande ?', to: 9999 });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.message.recipient_id, adminId);
  const got = await waitFor(wsA, (e) => e.type === 'message');
  assert.equal(got.message.body, 'Bonjour, une demande ?');
  await waitFor(wsB, (e) => e.type === 'message'); // écho vers l'expéditeur (multi-onglets)

  // côté admin : conversation + non lus
  let conv = (await admin.get('/api/messages/conversations')).data.conversations;
  const c = conv.find((x) => x.user_id === buyer.user.id);
  assert.equal(c.unread, 1);
  assert.equal(c.last_body, 'Bonjour, une demande ?');

  // réponse + accusé de lecture
  const reply = await admin.post('/api/messages', { to: buyer.user.id, body: 'Bien sûr !' });
  assert.equal(reply.status, 201);
  const r = await waitFor(wsB, (e) => e.type === 'message' && e.message.sender_id === adminId);
  assert.equal(r.message.body, 'Bien sûr !');
  assert.equal((await buyer.get('/api/messages/unread')).data.unread, 1);
  await buyer.post(`/api/messages/${adminId}/read`, {});
  await waitFor(wsA, (e) => e.type === 'read');
  assert.equal((await buyer.get('/api/messages/unread')).data.unread, 0);

  const hist = (await buyer.get(`/api/messages/${adminId}`)).data;
  assert.deepEqual(hist.messages.map((m) => m.body), ['Bonjour, une demande ?', 'Bien sûr !']);
  assert.equal(hist.peer.display_name, 'Support');

  // indicateur de saisie relayé
  wsB.send(JSON.stringify({ type: 'typing', to: adminId }));
  await waitFor(wsA, (e) => e.type === 'typing' && e.from === buyer.user.id);
  wsA.close(); wsB.close();
});

test('messagerie : cloisonnement entre acheteurs, validation', async () => {
  const a = await register(app.base, 'Cat'), b = await register(app.base, 'Dom');
  await a.post('/api/messages', { body: 'secret de Cat' });
  assert.equal((await b.get(`/api/messages/${a.user.id}`)).status, 403); // pas de lecture d'un autre acheteur
  assert.equal((await b.get(`/api/messages/${adminId}`)).data.messages.length, 0);
  assert.equal((await a.post('/api/messages', { body: '   ' })).status, 400);
  assert.equal((await a.post('/api/messages', { body: 'x'.repeat(4001) })).status, 400);
  assert.equal((await admin.post('/api/messages', { to: adminId, body: 'moi' })).status, 400); // admin → admin interdit
  assert.equal((await new Client(app.base).get('/api/messages/conversations')).status, 401);
  // le contenu est renvoyé tel quel (le front l'affiche via textContent) : pas d'interprétation côté serveur
  const x = await a.post('/api/messages', { body: '<img src=x onerror=alert(1)>' });
  assert.equal(x.data.message.body, '<img src=x onerror=alert(1)>');
});
