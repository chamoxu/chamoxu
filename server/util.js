import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const bad = (m, code) => new HttpError(400, m, code);
export const unauthorized = (m = 'Authentification requise') => new HttpError(401, m);
export const forbidden = (m = 'Accès refusé') => new HttpError(403, m);
export const notFound = (m = 'Introuvable') => new HttpError(404, m);
export const conflict = (m) => new HttpError(409, m);

export const now = () => Date.now();
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function slugify(s) {
  return (
    String(s)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'contenu'
  );
}

export function str(v, { min = 0, max = 5000, field = 'champ' } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${field} invalide`);
  const t = v.trim();
  if (t.length < min) throw bad(`${field} : ${min} caractère(s) minimum`);
  if (t.length > max) throw bad(`${field} : ${max} caractères maximum`);
  return t;
}

export function int(v, { min = 0, max = 10_000_000, field = 'nombre' } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${field} invalide`);
  return n;
}

export function oneOf(v, list, field = 'valeur') {
  if (!list.includes(v)) throw bad(`${field} invalide`);
  return v;
}

/** Wrapper async pour Express 5 (qui gère déjà les promesses, mais on garde un point d'entrée unique). */
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Limiteur en mémoire (fenêtre glissante). Suffisant pour une instance unique. */
export function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, arr] of hits) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length) hits.set(k, kept);
      else hits.delete(k);
    }
  }, windowMs).unref();
  return (keyFn) => (req, res, next) => {
    const key = keyFn(req);
    const cutoff = Date.now() - windowMs;
    const arr = (hits.get(key) || []).filter((t) => t > cutoff);
    if (arr.length >= max) {
      res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
      return next(new HttpError(429, 'Trop de tentatives, réessayez plus tard.'));
    }
    arr.push(Date.now());
    hits.set(key, arr);
    next();
  };
}

export const publicUser = (u) =>
  u && {
    id: u.id,
    email: u.email,
    display_name: u.display_name,
    role: u.role,
    subscription: subscriptionState(u),
  };

export function subscriptionState(u, t = Date.now()) {
  const active = (u.subscription_status === 'active' || u.subscription_status === 'canceled') && u.subscription_until > t;
  return {
    active,
    status: active ? u.subscription_status : u.subscription_status === 'none' ? 'none' : 'expired',
    until: u.subscription_until || null,
    auto_renew: !!u.subscription_auto_renew && u.subscription_status === 'active',
  };
}
