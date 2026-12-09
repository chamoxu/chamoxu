import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from '../server/app.js';

export async function startTestApp(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chamoxu-test-'));
  const t = await createApp({
    dataDir, port: 0, adminEmail: 'admin@test.local', adminPassword: 'admin-password-123',
    publicUrl: 'http://localhost', registerPerHour: 10_000, ...overrides,
  });
  await new Promise((r) => t.server.listen(0, '127.0.0.1', r));
  const port = t.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  t.ctx.cfg.publicUrl = base;
  return {
    ...t, base, port, dataDir,
    async stop() { await t.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

/** Client HTTP minimal avec cookie jar. */
export class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, { json, form, headers = {}, raw } = {}) {
    const h = { 'x-requested-with': 'chamoxu', ...headers };
    const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) h.cookie = cookie;
    let body;
    if (json !== undefined) { h['content-type'] = 'application/json'; body = JSON.stringify(json); }
    else if (form) body = form;
    else if (raw !== undefined) body = raw;
    const res = await fetch(this.base + url, { method, headers: h, body, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie?.() || []) {
      const [pair] = sc.split(';'); const i = pair.indexOf('=');
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (/Max-Age=0/i.test(sc) || v === '') delete this.cookies[k]; else this.cookies[k] = v;
    }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  }
  get(u, o) { return this.req('GET', u, o); }
  post(u, json, o) { return this.req('POST', u, { json, ...o }); }
  put(u, o) { return this.req('PUT', u, o); }
  del(u, o) { return this.req('DELETE', u, o); }
  cookieHeader() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
}

export async function login(base, email, password) {
  const c = new Client(base);
  const r = await c.post('/api/auth/login', { email, password });
  if (r.status !== 200) throw new Error('login failed ' + r.status + ' ' + JSON.stringify(r.data));
  return c;
}

let n = 0;
export async function register(base, name = 'Alice') {
  const c = new Client(base);
  const email = `${name.toLowerCase()}${++n}@test.local`;
  const r = await c.post('/api/auth/register', { email, display_name: name, password: 'password-1234' });
  if (r.status !== 201) throw new Error('register failed ' + JSON.stringify(r.data));
  c.user = r.data.user;
  c.email = email;
  return c;
}

export async function testImage(color = '#c0a080', w = 400, h = 300) {
  return sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();
}

export function fileForm(buf, name, fields = {}, field = 'file', type = 'image/jpeg') {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  f.append(field, new Blob([buf], { type }), name);
  return f;
}

export async function uploadContent(admin, fields = {}, buf) {
  buf ||= await testImage();
  const r = await admin.req('POST', '/api/admin/content', { form: fileForm(buf, 'photo.jpg', { title: 'Test', status: 'published', price_cents: '500', ...fields }) });
  if (r.status !== 201) throw new Error('upload failed ' + r.status + JSON.stringify(r.data));
  return r.data.item;
}
