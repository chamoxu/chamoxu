import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createAuth, authRoutes, bootstrapAdmin } from './auth.js';
import { createStorage } from './storage.js';
import { createHub } from './hub.js';
import { createCommerce } from './commerce.js';
import { createPayments } from './payments/index.js';
import { contentRoutes } from './routes/content.js';
import { shopRoutes, downloadRoute } from './routes/shop.js';
import { requestRoutes } from './routes/requests.js';
import { messageRoutes } from './routes/messages.js';
import { adminRoutes } from './routes/admin.js';
import { HttpError, rateLimiter, parseCookies, randomToken } from './util.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function createApp(overrides = {}) {
  const cfg = loadConfig(overrides);
  const db = openDb(cfg.dataDir);
  const auth = createAuth({ cfg, db });
  const storage = createStorage({ cfg });
  const hub = createHub({ cfg, auth });
  const commerce = createCommerce({ cfg, db, hub });
  const payments = createPayments({ cfg, db, commerce });
  const ctx = { cfg, db, auth, storage, hub, commerce, payments, limiter: rateLimiter };

  await bootstrapAdmin({ cfg, db });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.isProd ? 1 : false);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    if (cfg.isProd) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  /* ---------- API ---------- */
  const api = express.Router();
  api.use((req, res, next) => (req.path === '/payments/stripe/webhook' ? next() : express.json({ limit: '100kb' })(req, res, next)));
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    req.visitor = parseCookies(req.headers.cookie).vid;
    if (!req.visitor && /\/event$/.test(req.path)) {
      req.visitor = randomToken(12);
      res.append('Set-Cookie', `vid=${req.visitor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${cfg.isProd ? '; Secure' : ''}`);
    }
    next();
  });
  api.use(auth.attachUser);
  api.use(auth.csrf);

  const routeCtx = { router: api, ctx };
  authRoutes(routeCtx);
  contentRoutes(routeCtx);   // définit aussi ctx.createContentFromFile
  shopRoutes(routeCtx);
  requestRoutes(routeCtx);
  messageRoutes(routeCtx);
  adminRoutes(routeCtx);
  api.use((_req, _res, next) => next(new HttpError(404, 'Route inconnue')));
  app.use('/api', api);

  // Médias & téléchargements (hors /api, GET uniquement) : même résolution d'utilisateur.
  app.get('/media/preview/:id', auth.attachUser, ctx.previewHandler);
  downloadRoute({ app, ctx });

  /* ---------- Front (SPA) + SEO ---------- */
  const pub = path.join(cfg.root, 'public');
  const template = () => fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  app.use(express.static(pub, { index: false, maxAge: cfg.isProd ? '1h' : 0, setHeaders: (res) => res.set('X-Content-Type-Options', 'nosniff') }));

  app.get('/robots.txt', (_req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /api/\nDisallow: /admin\nDisallow: /d/\nDisallow: /account\nDisallow: /messages\nDisallow: /pay/\nSitemap: ${cfg.publicUrl}/sitemap.xml\n`));
  app.get('/sitemap.xml', (_req, res) => {
    const rows = db.prepare("SELECT slug, updated_at FROM content WHERE status = 'published' ORDER BY updated_at DESC").all();
    const urls = [`<url><loc>${cfg.publicUrl}/</loc></url>`, ...rows.map((r) => `<url><loc>${esc(cfg.publicUrl)}/c/${esc(r.slug)}</loc><lastmod>${new Date(r.updated_at).toISOString()}</lastmod></url>`)];
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`);
  });

  app.get(/^\/(?!api\/|d\/|ws$).*/, (req, res) => {
    let head = '';
    const m = req.path.match(/^\/c\/([^/]+)$/);
    const c = m && db.prepare("SELECT * FROM content WHERE slug = ? AND status = 'published'").get(decodeURIComponent(m[1]));
    if (c) {
      const title = c.meta_title || c.title;
      const desc = (c.meta_description || c.description || '').replace(/\s+/g, ' ').slice(0, 160);
      const url = `${cfg.publicUrl}/c/${c.slug}`;
      const img = c.preview_path ? `${cfg.publicUrl}/media/preview/${c.id}` : '';
      const ld = {
        '@context': 'https://schema.org', '@type': 'Product', name: c.title, description: desc, ...(img && { image: img }),
        offers: { '@type': 'Offer', priceCurrency: c.currency.toUpperCase(), price: (c.price_cents / 100).toFixed(2), availability: 'https://schema.org/InStock', url },
      };
      head = `<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="product"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}">${img ? `<meta property="og:image" content="${esc(img)}">` : ''}
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
    } else if (/^\/(admin|account|messages|requests|pay|checkout|login|register)/.test(req.path)) {
      head = '<meta name="robots" content="noindex, nofollow">';
    }
    res.set('Cache-Control', 'no-cache').type('html').send(template().replace('<!--SEO-->', head));
  });

  /* ---------- Erreurs ---------- */
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    let status = err.status || 500, message = err.message;
    if (err.name === 'MulterError') { status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400; message = err.code === 'LIMIT_FILE_SIZE' ? 'Fichier trop volumineux' : 'Envoi invalide'; }
    else if (err.type === 'entity.parse.failed') { status = 400; message = 'JSON invalide'; }
    else if (err.type === 'entity.too.large') { status = 413; message = 'Requête trop volumineuse'; }
    else if (!(err instanceof HttpError) && !err.status) {
      console.error('[error]', req.method, req.originalUrl, err);
      status = 500; message = 'Erreur interne';
    }
    if (req.path.startsWith('/d/')) {
      return res.status(status).type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:sans-serif;background:#0D0D0D;color:#eee;display:grid;place-items:center;height:100vh"><div><h1>${status}</h1><p>${esc(message)}</p><a style="color:#7C6FFF" href="/account">Retour à mon compte</a></div>`);
    }
    res.status(status).json({ error: message, ...(err.code ? { code: err.code } : {}) });
  });

  const server = http.createServer(app);
  server.on('upgrade', (req, socket, head) => hub.handleUpgrade(req, socket, head));

  const timer = setInterval(() => { try { commerce.housekeeping(); } catch (e) { console.error('[housekeeping]', e); } }, 60 * 60_000);
  timer.unref();
  commerce.housekeeping();
  storage.cleanTmp().catch(() => {});

  const close = () => new Promise((resolve) => {
    clearInterval(timer);
    hub.close();
    server.close(() => { db.close(); resolve(); });
    server.closeAllConnections?.();
  });

  return { app, server, ctx, close };
}
