import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, bad, forbidden, unauthorized, now, sha256, randomToken, parseCookies, str, wrap, publicUser } from './util.js';

const scrypt = promisify(crypto.scrypt);
const N = 16384, R = 8, P = 1, KEYLEN = 64;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, n, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: +n, r: +r, p: +p });
  return crypto.timingSafeEqual(key, expected);
}

const COOKIE = 'sid';

export function createAuth({ cfg, db }) {
  const stmts = {
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?)'),
    sessionUser: db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                             WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`),
    delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    delUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  };

  function cookieHeader(value, maxAgeSec) {
    const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (cfg.isProd) parts.push('Secure');
    return parts.join('; ');
  }

  function startSession(req, res, userId) {
    const token = randomToken(32);
    const t = now();
    stmts.insertSession.run(sha256(token), userId, t, t + cfg.sessionDays * 86400_000, req.ip || null, (req.get('user-agent') || '').slice(0, 200));
    res.append('Set-Cookie', cookieHeader(token, cfg.sessionDays * 86400));
  }

  function endSession(req, res) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) stmts.delSession.run(sha256(token));
    res.append('Set-Cookie', cookieHeader('', 0));
  }

  /** Résout l'utilisateur depuis un en-tête Cookie (HTTP ou upgrade WebSocket). */
  function userFromCookieHeader(header) {
    const token = parseCookies(header)[COOKIE];
    if (!token) return null;
    return stmts.sessionUser.get(sha256(token), now()) || null;
  }

  const attachUser = (req, _res, next) => {
    req.user = userFromCookieHeader(req.headers.cookie);
    next();
  };
  const requireUser = (req, _res, next) => (req.user ? next() : next(unauthorized()));
  const requireAdmin = (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (req.user.role !== 'admin') return next(forbidden());
    next();
  };

  /** Protection CSRF : en-tête custom obligatoire + Origin cohérent sur les requêtes mutantes. */
  const csrf = (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.path === '/payments/stripe/webhook') return next();
    if (req.get('x-requested-with') !== 'chamoxu') return next(forbidden('En-tête CSRF manquant'));
    const origin = req.get('origin');
    if (origin) {
      let ok = false;
      try {
        const o = new URL(origin);
        ok = o.host === req.get('host') || o.origin === new URL(cfg.publicUrl).origin;
      } catch {}
      if (!ok) return next(forbidden('Origine refusée'));
    }
    next();
  };

  return {
    startSession, endSession, userFromCookieHeader, attachUser, requireUser, requireAdmin, csrf,
    revokeAllSessions: (userId) => stmts.delUserSessions.run(userId),
    purgeExpired: () => stmts.purge.run(now()),
  };
}

export function authRoutes({ router, ctx }) {
  const { db, auth, cfg, limiter } = ctx;
  const byEmail = db.prepare('SELECT * FROM users WHERE email = ?');
  const insertUser = db.prepare('INSERT INTO users (email, password_hash, display_name, role, created_at) VALUES (?,?,?,?,?)');
  const loginLimit = limiter({ windowMs: 15 * 60_000, max: 10 });
  const registerLimit = limiter({ windowMs: 60 * 60_000, max: cfg.registerPerHour });
  // Hash factice pour égaliser le temps de réponse quand l'email n'existe pas.
  const dummy = hashPassword('dummy-password-for-timing');

  const validEmail = (e) => /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(e);

  router.post('/auth/register', registerLimit((r) => 'reg:' + r.ip), wrap(async (req, res) => {
    const email = str(req.body.email, { min: 3, max: 254, field: 'Email' }).toLowerCase();
    const name = str(req.body.display_name, { min: 2, max: 60, field: 'Nom' });
    const password = str(req.body.password, { min: 10, max: 200, field: 'Mot de passe' });
    if (!validEmail(email)) throw bad('Email invalide');
    if (byEmail.get(email)) throw new HttpError(409, 'Un compte existe déjà avec cet email');
    const hash = await hashPassword(password);
    const info = insertUser.run(email, hash, name, 'buyer', now());
    auth.startSession(req, res, Number(info.lastInsertRowid));
    res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)) });
  }));

  router.post('/auth/login', loginLimit((r) => 'login:' + r.ip), wrap(async (req, res) => {
    const email = str(req.body.email, { max: 254 }).toLowerCase();
    const password = str(req.body.password, { max: 200 });
    const user = byEmail.get(email);
    const ok = await verifyPassword(password, user ? user.password_hash : await dummy);
    if (!user || !ok || user.disabled) throw new HttpError(401, 'Email ou mot de passe incorrect');
    auth.startSession(req, res, user.id);
    res.json({ user: publicUser(user) });
  }));

  router.post('/auth/logout', (req, res) => {
    auth.endSession(req, res);
    res.json({ ok: true });
  });

  router.get('/auth/me', (req, res) => {
    res.json({
      user: publicUser(req.user) || null,
      shop: {
        currency: cfg.currency,
        subscription: cfg.subscription,
        payment_provider: cfg.payment.provider,
      },
    });
  });

  router.post('/auth/password', auth.requireUser, wrap(async (req, res) => {
    const cur = str(req.body.current_password, { max: 200 });
    const next = str(req.body.new_password, { min: 10, max: 200, field: 'Nouveau mot de passe' });
    if (!(await verifyPassword(cur, req.user.password_hash))) throw new HttpError(401, 'Mot de passe actuel incorrect');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(next), req.user.id);
    auth.revokeAllSessions(req.user.id);
    auth.startSession(req, res, req.user.id);
    res.json({ ok: true });
  }));
}

/** Crée l'admin au démarrage si aucun n'existe. */
export async function bootstrapAdmin({ cfg, db, log = console }) {
  const has = db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get();
  if (has) return null;
  let { adminEmail: email, adminPassword: password } = cfg;
  if (!email || !password) {
    if (cfg.isProd) {
      log.warn('[auth] Aucun admin : définissez ADMIN_EMAIL et ADMIN_PASSWORD puis redémarrez.');
      return null;
    }
    email = 'admin@example.test';
    password = randomToken(12);
    log.log(`[auth] Admin de développement créé : ${email} / ${password}`);
  }
  if (password.length < 10) throw new Error('ADMIN_PASSWORD : 10 caractères minimum');
  db.prepare('INSERT INTO users (email, password_hash, display_name, role, created_at) VALUES (?,?,?,?,?)')
    .run(email.toLowerCase(), await hashPassword(password), 'Admin', 'admin', now());
  return { email, password };
}
