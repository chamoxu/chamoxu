import fs from 'node:fs';
import multer from 'multer';
import { bad, conflict, forbidden, notFound, now, oneOf, int, str, slugify, wrap, randomToken, sha256, HttpError } from '../util.js';
import { tx } from '../db.js';

const MEDIA_LABEL = { 'image/jpeg': 'Photo', 'image/png': 'Photo', 'image/webp': 'Photo', 'image/gif': 'GIF', 'video/mp4': 'Vidéo', 'video/webm': 'Vidéo' };

export function contentRoutes({ router, ctx }) {
  const { db, cfg, auth, storage, commerce } = ctx;

  const upload = multer({
    dest: storage.tmpDir,
    limits: { fileSize: cfg.maxUploadBytes, files: 2, fields: 20 },
  });

  /* ---------- helpers ---------- */
  const tagsOf = db.prepare('SELECT t.name FROM tags t JOIN content_tags ct ON ct.tag_id = t.id WHERE ct.content_id = ? ORDER BY t.name');
  const getById = db.prepare('SELECT * FROM content WHERE id = ?');
  const getBySlug = db.prepare('SELECT * FROM content WHERE slug = ?');

  function setTags(contentId, names) {
    db.prepare('DELETE FROM content_tags WHERE content_id = ?').run(contentId);
    for (const n of names) {
      db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(n);
      const t = db.prepare('SELECT id FROM tags WHERE name = ?').get(n);
      db.prepare('INSERT OR IGNORE INTO content_tags (content_id, tag_id) VALUES (?,?)').run(contentId, t.id);
    }
  }

  function parseTags(v) {
    const list = Array.isArray(v) ? v : String(v ?? '').split(',');
    const out = [...new Set(list.map((s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))];
    if (out.length > 15) throw bad('15 tags maximum');
    if (out.some((t) => t.length > 30)) throw bad('Tag trop long (30 max)');
    return out;
  }

  function uniqueSlug(base, excludeId = 0) {
    let slug = slugify(base), i = 2;
    while (true) {
      const row = getBySlug.get(slug);
      if (!row || row.id === excludeId) return slug;
      slug = `${slugify(base)}-${i++}`;
    }
  }

  /** Représentation publique : n'expose JAMAIS source_path. */
  function present(c, user, { admin = false } = {}) {
    const owned = commerce.canAccess(user, c);
    const out = {
      id: c.id, title: c.title, slug: c.slug, description: c.description, category: c.category,
      price_cents: c.price_cents, currency: c.currency, access: c.access, status: c.status,
      media: MEDIA_LABEL[c.source_mime] || 'Fichier', has_preview: !!c.preview_path,
      preview_url: c.preview_path ? `/media/preview/${c.id}?v=${c.updated_at}` : null,
      tags: tagsOf.all(c.id).map((t) => t.name), created_at: c.created_at,
      owned, can_buy: c.status === 'published' && c.access === 'standard' && !owned,
    };
    if (owned) { out.mime = c.source_mime; out.size = c.source_size; }
    if (admin) {
      Object.assign(out, {
        meta_title: c.meta_title, meta_description: c.meta_description, sort_order: c.sort_order,
        updated_at: c.updated_at, source_mime: c.source_mime, source_size: c.source_size, source_name: c.source_name,
      });
    }
    return out;
  }

  /* ---------- catalogue public ---------- */
  router.get('/catalog', (req, res) => {
    const where = ["c.status = 'published'"];
    const args = [];
    const { category, tag, q: search, access, sort = 'recent', min, max } = req.query;
    if (category) { where.push('c.category = ?'); args.push(String(category)); }
    if (tag) { where.push('EXISTS (SELECT 1 FROM content_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.content_id = c.id AND t.name = ?)'); args.push(String(tag).toLowerCase()); }
    if (access === 'standard' || access === 'gold') { where.push('c.access = ?'); args.push(access); }
    if (search) {
      const like = `%${String(search).slice(0, 80).replace(/[%_\\]/g, '\\$&')}%`;
      where.push(`(c.title LIKE ? ESCAPE '\\' OR c.description LIKE ? ESCAPE '\\' OR c.category LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM content_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.content_id = c.id AND t.name LIKE ? ESCAPE '\\'))`);
      args.push(like, like, like, like);
    }
    if (min !== undefined && min !== '') { where.push('c.price_cents >= ?'); args.push(Math.max(0, Math.round(Number(min) * 100) || 0)); }
    if (max !== undefined && max !== '') { where.push('c.price_cents <= ?'); args.push(Math.max(0, Math.round(Number(max) * 100) || 0)); }
    const order = { recent: 'c.created_at DESC', price_asc: 'c.price_cents ASC', price_desc: 'c.price_cents DESC', manual: 'c.sort_order ASC, c.id DESC' }[sort] || 'c.created_at DESC';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const per = 24;
    const total = db.prepare(`SELECT COUNT(*) n FROM content c WHERE ${where.join(' AND ')}`).get(...args).n;
    const rows = db.prepare(`SELECT c.* FROM content c WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, per, (page - 1) * per);
    if (search && page === 1) db.prepare('INSERT INTO search_log (q, results, created_at) VALUES (?,?,?)').run(String(search).trim().toLowerCase().slice(0, 80), total, now());
    res.json({ items: rows.map((c) => present(c, req.user)), total, page, per_page: per });
  });

  router.get('/catalog/facets', (_req, res) => {
    const categories = db.prepare("SELECT category name, COUNT(*) count FROM content WHERE status = 'published' GROUP BY category ORDER BY count DESC, name").all();
    const tags = db.prepare(`SELECT t.name, COUNT(*) count FROM tags t JOIN content_tags ct ON ct.tag_id = t.id JOIN content c ON c.id = ct.content_id
                             WHERE c.status = 'published' GROUP BY t.id ORDER BY count DESC, t.name LIMIT 40`).all();
    res.json({ categories, tags });
  });

  router.get('/content/:slug', (req, res) => {
    const c = getBySlug.get(req.params.slug);
    const visible = c && (c.status === 'published' || commerce.canAccess(req.user, c));
    if (!visible) throw notFound('Contenu introuvable');
    res.json({ item: present(c, req.user) });
  });

  // Mesure d'audience (vues / clics catalogue), dédupliquée par visiteur sur 30 min.
  router.post('/content/:id/event', (req, res) => {
    const type = oneOf(req.body.type, ['view', 'click'], 'type');
    const c = getById.get(Number(req.params.id));
    if (!c || c.status !== 'published') throw notFound();
    if (req.user?.role === 'admin') return res.json({ ok: true, counted: false });
    const visitor = req.user ? `u${req.user.id}` : (req.visitor || 'anon');
    const dup = db.prepare('SELECT 1 FROM content_events WHERE content_id = ? AND type = ? AND visitor = ? AND created_at > ?').get(c.id, type, visitor, now() - 30 * 60_000);
    if (!dup) db.prepare('INSERT INTO content_events (content_id, type, user_id, visitor, created_at) VALUES (?,?,?,?,?)').run(c.id, type, req.user?.id ?? null, visitor, now());
    res.json({ ok: true, counted: !dup });
  });

  // Aperçu public (flouté/filigrané) — seul média servi sans autorisation.
  ctx.previewHandler = (req, res) => {
    const c = getById.get(Number(req.params.id));
    if (!c || !c.preview_path) throw notFound();
    if (c.status !== 'published' && !commerce.canAccess(req.user, c)) throw notFound();
    const file = storage.previewFile(c.preview_path);
    if (!fs.existsSync(file)) throw notFound();
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': c.status === 'published' ? 'public, max-age=86400' : 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  };

  /* ---------- téléchargement sécurisé ---------- */
  // 1) l'utilisateur autorisé demande un lien éphémère ; 2) le lien est consommé par /d/:token.
  router.post('/content/:id/download-link', auth.requireUser, (req, res) => {
    const c = getById.get(Number(req.params.id));
    if (!c) throw notFound();
    if (!commerce.canAccess(req.user, c)) throw forbidden('Achat ou abonnement requis');
    const token = randomToken(32);
    const exp = now() + cfg.download.ttlSeconds * 1000;
    db.prepare('INSERT INTO download_tokens (token_hash, user_id, content_id, expires_at, uses_left, created_at) VALUES (?,?,?,?,?,?)')
      .run(sha256(token), req.user.id, c.id, exp, cfg.download.maxUses, now());
    res.json({ url: `/d/${token}`, expires_at: exp, expires_in: cfg.download.ttlSeconds });
  });

  router.get('/my/library', auth.requireUser, (req, res) => {
    const rows = db.prepare(`SELECT c.* FROM content c JOIN entitlements e ON e.content_id = c.id WHERE e.user_id = ? ORDER BY e.granted_at DESC`).all(req.user.id);
    const gold = commerce.subActive(req.user)
      ? db.prepare("SELECT * FROM content WHERE status = 'published' AND access = 'gold' ORDER BY created_at DESC").all() : [];
    const seen = new Set(rows.map((r) => r.id));
    res.json({ purchased: rows.map((c) => present(c, req.user)), gold: gold.filter((c) => !seen.has(c.id)).map((c) => present(c, req.user)) });
  });

  /* ---------- admin : CRUD ---------- */
  const admin = [auth.requireAdmin];

  router.get('/admin/content', ...admin, (req, res) => {
    const where = ['1=1'], args = [];
    if (req.query.status === 'published' || req.query.status === 'private') { where.push('status = ?'); args.push(req.query.status); }
    if (req.query.category) { where.push('category = ?'); args.push(String(req.query.category)); }
    if (req.query.tag) { where.push('EXISTS (SELECT 1 FROM content_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.content_id = content.id AND t.name = ?)'); args.push(String(req.query.tag).toLowerCase()); }
    if (req.query.q) { where.push('title LIKE ?'); args.push(`%${String(req.query.q).slice(0, 80)}%`); }
    const rows = db.prepare(`SELECT * FROM content WHERE ${where.join(' AND ')} ORDER BY sort_order ASC, id DESC`).all(...args);
    const categories = db.prepare('SELECT category name, COUNT(*) count FROM content GROUP BY category ORDER BY name').all();
    const tags = db.prepare('SELECT t.name, COUNT(ct.content_id) count FROM tags t LEFT JOIN content_tags ct ON ct.tag_id = t.id GROUP BY t.id ORDER BY t.name').all();
    res.json({ items: rows.map((c) => present(c, req.user, { admin: true })), categories, tags });
  });

  router.get('/admin/content/:id', ...admin, (req, res) => {
    const c = getById.get(Number(req.params.id));
    if (!c) throw notFound();
    res.json({ item: present(c, req.user, { admin: true }) });
  });

  /** Lecture de la source (admin uniquement), pour contrôle visuel. */
  router.get('/admin/content/:id/source', ...admin, (req, res) => {
    const c = getById.get(Number(req.params.id));
    if (!c) throw notFound();
    res.set({ 'Content-Type': c.source_mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(storage.sourceFile(c.source_path));
  });

  function readFields(body, { partial = false } = {}) {
    const f = {};
    const has = (k) => body[k] !== undefined;
    if (!partial || has('title')) f.title = str(body.title, { min: 1, max: 140, field: 'Titre' });
    if (!partial || has('description')) f.description = str(body.description, { max: 5000, field: 'Description' });
    if (!partial || has('category')) f.category = str(body.category || 'Non classé', { min: 1, max: 60, field: 'Catégorie' });
    if (!partial || has('price') || has('price_cents')) f.price_cents = body.price_cents !== undefined ? int(body.price_cents, { max: 1_000_000, field: 'Prix' }) : Math.round((Number(body.price) || 0) * 100);
    if (!partial || has('status')) f.status = oneOf(body.status || 'private', ['published', 'private'], 'Statut');
    if (!partial || has('access')) f.access = oneOf(body.access || 'standard', ['standard', 'gold'], 'Accès');
    if (!partial || has('meta_title')) f.meta_title = str(body.meta_title, { max: 70, field: 'Titre SEO' });
    if (!partial || has('meta_description')) f.meta_description = str(body.meta_description, { max: 170, field: 'Meta description' });
    if (f.price_cents !== undefined && (f.price_cents < 0 || f.price_cents > 1_000_000)) throw bad('Prix invalide');
    return f;
  }

  /** Création partagée : upload admin, livraison de demande personnalisée, seed. */
  async function createContentFromFile({ tmpPath, originalName, previewTmp, fields, tags = [] }) {
    const info = await storage.ingestSource(tmpPath, originalName);
    let preview = info.preview_path;
    if (previewTmp) { await storage.removePreview(preview); preview = await storage.ingestCustomPreview(previewTmp); }
    const t = now();
    const maxOrder = db.prepare('SELECT COALESCE(MIN(sort_order), 0) m FROM content').get().m;
    const f = { title: originalName.replace(/\.[^.]+$/, '').slice(0, 140) || 'Sans titre', description: '', category: 'Non classé', price_cents: 0, status: 'private', access: 'standard', meta_title: '', meta_description: '', ...fields };
    const id = tx(db, () => {
      const r = db.prepare(`INSERT INTO content (title, slug, description, category, price_cents, currency, source_path, source_mime, source_size, source_name, preview_path, status, access, meta_title, meta_description, sort_order, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        f.title, uniqueSlug(f.title), f.description, f.category, f.price_cents, cfg.currency, info.source_path, info.source_mime, info.source_size, info.source_name,
        preview, f.status, f.access, f.meta_title, f.meta_description, maxOrder - 1, t, t);
      setTags(Number(r.lastInsertRowid), tags);
      return Number(r.lastInsertRowid);
    });
    return getById.get(id);
  }
  ctx.createContentFromFile = createContentFromFile;
  ctx.parseTags = parseTags;

  const cleanup = (req) => Promise.all((req.files ? Object.values(req.files).flat() : []).map((f) => fs.promises.rm(f.path, { force: true })));

  router.post('/admin/content', ...admin, upload.fields([{ name: 'file', maxCount: 1 }, { name: 'preview', maxCount: 1 }]), wrap(async (req, res) => {
    try {
      const file = req.files?.file?.[0];
      if (!file) throw bad('Fichier requis');
      const fields = readFields(req.body, { partial: true });
      if (fields.status === 'published' && fields.price_cents === undefined) fields.price_cents = 0;
      const c = await createContentFromFile({
        tmpPath: file.path, originalName: file.originalname, previewTmp: req.files.preview?.[0]?.path,
        fields, tags: parseTags(req.body.tags),
      });
      res.status(201).json({ item: present(c, req.user, { admin: true }) });
    } catch (e) {
      await cleanup(req);
      throw e;
    }
  }));

  router.put('/admin/content/:id', ...admin, upload.fields([{ name: 'preview', maxCount: 1 }, { name: 'file', maxCount: 1 }]), wrap(async (req, res) => {
    try {
      const c = getById.get(Number(req.params.id));
      if (!c) throw notFound();
      const f = readFields(req.body, { partial: true });
      let previewPath = c.preview_path, srcInfo = null;
      if (req.files?.file?.[0]) srcInfo = await storage.ingestSource(req.files.file[0].path, req.files.file[0].originalname);
      if (req.files?.preview?.[0]) previewPath = await storage.ingestCustomPreview(req.files.preview[0].path);
      else if (srcInfo?.preview_path) previewPath = srcInfo.preview_path;
      if (req.body.regenerate_preview === 'true' && !req.files?.preview?.[0] && !srcInfo) {
        previewPath = await storage.makePreview(storage.sourceFile(c.source_path));
      }
      const set = { ...f };
      if (f.title && f.title !== c.title) set.slug = uniqueSlug(f.title, c.id);
      if (req.body.slug) set.slug = uniqueSlug(str(req.body.slug, { max: 80 }), c.id);
      if (previewPath !== c.preview_path) set.preview_path = previewPath;
      if (srcInfo) Object.assign(set, { source_path: srcInfo.source_path, source_mime: srcInfo.source_mime, source_size: srcInfo.source_size, source_name: srcInfo.source_name });
      set.updated_at = now();
      if (req.body.sort_order !== undefined) set.sort_order = int(req.body.sort_order, { min: -1_000_000, max: 1_000_000 });
      const cols = Object.keys(set);
      tx(db, () => {
        if (cols.length) db.prepare(`UPDATE content SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((k) => set[k]), c.id);
        if (req.body.tags !== undefined) setTags(c.id, parseTags(req.body.tags));
      });
      if (previewPath !== c.preview_path) await storage.removePreview(c.preview_path);
      if (srcInfo) await storage.removeSource(c.source_path);
      res.json({ item: present(getById.get(c.id), req.user, { admin: true }) });
    } catch (e) {
      await cleanup(req);
      throw e;
    }
  }));

  // Réordonnancement par glisser-déposer : reçoit la liste ordonnée des ids.
  router.post('/admin/content/reorder', ...admin, (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : [];
    if (!ids.length || ids.some((n) => !Number.isInteger(n))) throw bad('ids invalides');
    tx(db, () => ids.forEach((id, i) => db.prepare('UPDATE content SET sort_order = ? WHERE id = ?').run(i, id)));
    res.json({ ok: true });
  });

  router.post('/admin/content/:id/move', ...admin, (req, res) => {
    const c = getById.get(Number(req.params.id));
    if (!c) throw notFound();
    const category = req.body.category !== undefined ? str(req.body.category, { min: 1, max: 60, field: 'Catégorie' }) : c.category;
    tx(db, () => {
      db.prepare('UPDATE content SET category = ?, updated_at = ? WHERE id = ?').run(category, now(), c.id);
      if (req.body.add_tag) setTags(c.id, [...new Set([...tagsOf.all(c.id).map((t) => t.name), ...parseTags(req.body.add_tag)])]);
    });
    res.json({ item: present(getById.get(c.id), req.user, { admin: true }) });
  });

  router.delete('/admin/content/:id', ...admin, wrap(async (req, res) => {
    const c = getById.get(Number(req.params.id));
    if (!c) throw notFound();
    const sold = db.prepare("SELECT COUNT(*) n FROM orders WHERE content_id = ? AND status = 'paid'").get(c.id).n;
    const granted = db.prepare('SELECT COUNT(*) n FROM entitlements WHERE content_id = ?').get(c.id).n;
    if ((sold || granted) && req.query.force !== 'true') {
      throw conflict(`Ce contenu a été acheté/livré (${Math.max(sold, granted)}). Passez-le en privé, ou confirmez la suppression définitive.`);
    }
    db.prepare('DELETE FROM content WHERE id = ?').run(c.id);
    await storage.removeSource(c.source_path);
    await storage.removePreview(c.preview_path);
    res.json({ ok: true });
  }));
}
