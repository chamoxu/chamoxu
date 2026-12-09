import { now } from '../util.js';

const DAY = 86400_000;
const STOP = new Set(`le la les un une des du de d l et ou mais donc or ni car que qui quoi dont où je tu il elle on nous vous ils elles me te se ma mon mes ta ton tes sa son ses notre votre leur leurs ce cet cette ces
a à au aux en dans par pour sur sous avec sans chez vers entre est sont suis es sommes êtes être avoir ai as avez ont avais serait voudrais voudrait souhaite souhaiterais aimerais aimerai veux peux pouvez peut
pas ne plus très trop bien tout tous toute toutes si oui non merci svp stp bonjour salut photo photos pieds pied une-photo demande
the a an and or but of to in on for with is are be i you my your it this that photo photos picture pictures want would like please hi hello`.split(/\s+/));

function keywords(texts, top = 15) {
  const counts = new Map();
  for (const t of texts) {
    const words = new Set(
      t.toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}-]+/u).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)),
    );
    for (const w of words) counts.set(w, (counts.get(w) || 0) + 1); // nb de demandes distinctes mentionnant le mot
  }
  return [...counts].filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top).map(([word, count]) => ({ word, count }));
}

function dayKey(ms) { return new Date(ms).toISOString().slice(0, 10); }
function fillDays(from, days, map, blank) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = dayKey(from + i * DAY);
    out.push({ date: d, ...(map.get(d) || blank) });
  }
  return out;
}

export function adminRoutes({ router, ctx }) {
  const { db, cfg, auth } = ctx;
  const guard = [auth.requireAdmin];
  const range = (req) => {
    const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
    const end = now();
    // Début aligné sur minuit UTC, pour des buckets quotidiens propres.
    const startDay = new Date(end - (days - 1) * DAY); startDay.setUTCHours(0, 0, 0, 0);
    return { days, from: startDay.getTime(), to: end };
  };

  /* ---------- Hub de commandes ---------- */
  router.get('/admin/orders', ...guard, (req, res) => {
    const where = ['1=1'], args = [];
    if (req.query.status) { where.push('o.status = ?'); args.push(String(req.query.status)); }
    if (req.query.type) { where.push('o.type = ?'); args.push(String(req.query.type)); }
    if (req.query.q) { where.push('(u.email LIKE ? OR u.display_name LIKE ?)'); args.push(`%${String(req.query.q).slice(0, 80)}%`, `%${String(req.query.q).slice(0, 80)}%`); }
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const total = db.prepare(`SELECT COUNT(*) n FROM orders o JOIN users u ON u.id = o.user_id WHERE ${where.join(' AND ')}`).get(...args).n;
    const rows = db.prepare(`SELECT o.id, o.user_id, o.amount_cents, o.currency, o.status, o.type, o.is_renewal, o.created_at, o.paid_at, o.period_end,
        o.request_id, o.content_id, u.display_name buyer_name, u.email buyer_email, c.title content_title, r.title request_title
      FROM orders o JOIN users u ON u.id = o.user_id LEFT JOIN content c ON c.id = o.content_id LEFT JOIN custom_requests r ON r.id = o.request_id
      WHERE ${where.join(' AND ')} ORDER BY o.id DESC LIMIT 50 OFFSET ?`).all(...args, (page - 1) * 50);
    const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM orders GROUP BY status').all().map((r) => [r.status, r.n]));
    res.json({ orders: rows, total, page, counts });
  });

  /* ---------- Ventes & abonnements ---------- */
  router.get('/admin/sales', ...guard, (req, res) => {
    const { days, from, to } = range(req);
    const prevFrom = from - days * DAY;
    const sumPaid = db.prepare("SELECT COALESCE(SUM(amount_cents),0) revenue, COUNT(*) orders FROM orders WHERE status = 'paid' AND amount_cents > 0 AND paid_at >= ? AND paid_at < ?");
    const cur = sumPaid.get(from, to + 1), prev = sumPaid.get(prevFrom, from);
    const byType = db.prepare("SELECT type, is_renewal, COALESCE(SUM(amount_cents),0) revenue, COUNT(*) orders FROM orders WHERE status = 'paid' AND amount_cents > 0 AND paid_at >= ? AND paid_at < ? GROUP BY type, is_renewal").all(from, to + 1);

    const daily = new Map(db.prepare(`SELECT strftime('%Y-%m-%d', paid_at/1000, 'unixepoch') d, SUM(amount_cents) revenue, COUNT(*) orders
      FROM orders WHERE status = 'paid' AND amount_cents > 0 AND paid_at >= ? AND paid_at < ? GROUP BY d`).all(from, to + 1).map((r) => [r.d, { revenue: r.revenue, orders: r.orders }]));

    const articles = db.prepare(`
      SELECT c.id, c.title, c.category, c.price_cents, c.access, c.status,
        (SELECT COUNT(*) FROM content_events e WHERE e.content_id = c.id AND e.type = 'view' AND e.created_at >= ?1 AND e.created_at < ?2) views,
        (SELECT COUNT(*) FROM content_events e WHERE e.content_id = c.id AND e.type = 'click' AND e.created_at >= ?1 AND e.created_at < ?2) clicks,
        (SELECT COUNT(*) FROM orders o WHERE o.content_id = c.id AND o.status = 'paid' AND o.amount_cents > 0 AND o.paid_at >= ?1 AND o.paid_at < ?2) sales,
        (SELECT COALESCE(SUM(amount_cents),0) FROM orders o WHERE o.content_id = c.id AND o.status = 'paid' AND o.paid_at >= ?1 AND o.paid_at < ?2) revenue
      FROM content c WHERE c.access = 'standard' ORDER BY revenue DESC, views DESC LIMIT 100`).all(from, to + 1)
      .map((a) => ({ ...a, conversion: a.views ? a.sales / a.views : 0 }));

    const t = now();
    const price = cfg.subscription.priceCents;
    const active = db.prepare("SELECT COUNT(*) n FROM users WHERE subscription_status IN ('active','canceled') AND subscription_until > ?").get(t).n;
    const renewing = db.prepare("SELECT COUNT(*) n FROM users WHERE subscription_status = 'active' AND subscription_auto_renew = 1 AND subscription_until > ?").get(t).n;
    const expiredInRange = db.prepare("SELECT COUNT(*) n FROM users WHERE subscription_status = 'expired' AND subscription_until >= ? AND subscription_until < ?").get(from, to + 1).n;
    const newSubs = db.prepare("SELECT COUNT(*) n FROM orders WHERE type = 'subscription' AND is_renewal = 0 AND status = 'paid' AND paid_at >= ? AND paid_at < ?").get(from, to + 1).n;
    const renewalsPaid = db.prepare("SELECT COUNT(*) n FROM orders WHERE type = 'subscription' AND is_renewal = 1 AND status = 'paid' AND paid_at >= ? AND paid_at < ?").get(from, to + 1).n;
    const subscribers = db.prepare(`SELECT id, display_name, email, subscription_status status, subscription_until until, subscription_auto_renew auto_renew
      FROM users WHERE subscription_status != 'none' ORDER BY (subscription_until > ?) DESC, subscription_until ASC LIMIT 200`).all(t)
      .map((u) => ({ ...u, auto_renew: !!u.auto_renew && u.status === 'active', live: u.until > t, due_in_days: Math.ceil((u.until - t) / DAY) }));

    res.json({
      range: { days, from, to }, currency: cfg.currency,
      totals: {
        revenue: cur.revenue, orders: cur.orders, avg_basket: cur.orders ? Math.round(cur.revenue / cur.orders) : 0,
        prev_revenue: prev.revenue, prev_orders: prev.orders,
        pending_orders: db.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'pending'").get().n,
      },
      by_type: byType, daily: fillDays(from, days, daily, { revenue: 0, orders: 0 }), articles,
      subscriptions: {
        plan: cfg.subscription, active, renewing, will_lapse: active - renewing,
        mrr_cents: Math.round(renewing * price * (30 / cfg.subscription.periodDays)),
        new_in_range: newSubs, renewals_in_range: renewalsPaid, expired_in_range: expiredInRange,
        due_7d: subscribers.filter((s) => s.live && s.until - t <= 7 * DAY).length,
        subscribers,
      },
    });
  });

  /* ---------- Analyse de la demande ---------- */
  router.get('/admin/analytics', ...guard, (req, res) => {
    const { days, from, to } = range(req);
    const topContent = db.prepare(`
      SELECT c.id, c.title, c.category,
        SUM(CASE WHEN e.type = 'view' THEN 1 ELSE 0 END) views,
        SUM(CASE WHEN e.type = 'click' THEN 1 ELSE 0 END) clicks,
        SUM(CASE WHEN e.type = 'download' THEN 1 ELSE 0 END) downloads
      FROM content c JOIN content_events e ON e.content_id = c.id AND e.created_at >= ? AND e.created_at < ?
      GROUP BY c.id ORDER BY views DESC, clicks DESC LIMIT 10`).all(from, to + 1);
    const sales = new Map(db.prepare("SELECT content_id id, COUNT(*) n, SUM(amount_cents) rev FROM orders WHERE status = 'paid' AND type = 'single' AND paid_at >= ? AND paid_at < ? GROUP BY content_id").all(from, to + 1).map((r) => [r.id, r]));
    for (const c of topContent) { c.sales = sales.get(c.id)?.n || 0; c.revenue = sales.get(c.id)?.rev || 0; }

    const categories = db.prepare(`
      SELECT c.category name,
        (SELECT COUNT(*) FROM content_events e JOIN content x ON x.id = e.content_id WHERE x.category = c.category AND e.type = 'view' AND e.created_at >= ?1 AND e.created_at < ?2) views,
        (SELECT COUNT(*) FROM orders o JOIN content x ON x.id = o.content_id WHERE x.category = c.category AND o.status = 'paid' AND o.paid_at >= ?1 AND o.paid_at < ?2) sales,
        (SELECT COALESCE(SUM(o.amount_cents),0) FROM orders o JOIN content x ON x.id = o.content_id WHERE x.category = c.category AND o.status = 'paid' AND o.paid_at >= ?1 AND o.paid_at < ?2) revenue
      FROM content c GROUP BY c.category`).all(from, to + 1).sort((a, b) => b.revenue - a.revenue || b.views - a.views);

    const tags = db.prepare(`SELECT t.name, COUNT(*) sales FROM orders o JOIN content_tags ct ON ct.content_id = o.content_id JOIN tags t ON t.id = ct.tag_id
      WHERE o.status = 'paid' AND o.type = 'single' AND o.paid_at >= ? AND o.paid_at < ? GROUP BY t.id ORDER BY sales DESC LIMIT 10`).all(from, to + 1);

    const viewsDaily = new Map(db.prepare(`SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch') d, SUM(type = 'view') views, SUM(type = 'click') clicks
      FROM content_events WHERE created_at >= ? AND created_at < ? GROUP BY d`).all(from, to + 1).map((r) => [r.d, { views: r.views, clicks: r.clicks }]));

    const searches = db.prepare(`SELECT q, COUNT(*) count, ROUND(AVG(results),1) avg_results FROM search_log WHERE created_at >= ? AND created_at < ? GROUP BY q ORDER BY count DESC LIMIT 15`).all(from, to + 1);
    const unmet = db.prepare(`SELECT q, COUNT(*) count FROM search_log WHERE results = 0 AND created_at >= ? AND created_at < ? GROUP BY q ORDER BY count DESC LIMIT 10`).all(from, to + 1);

    const reqRows = db.prepare('SELECT title, description, status FROM custom_requests WHERE created_at >= ? AND created_at < ?').all(from, to + 1);
    const byStatus = Object.fromEntries(reqRows.reduce((m, r) => m.set(r.status, (m.get(r.status) || 0) + 1), new Map()));

    const totals = db.prepare(`SELECT SUM(type = 'view') views, SUM(type = 'click') clicks FROM content_events WHERE created_at >= ? AND created_at < ?`).get(from, to + 1);
    const purchases = db.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'paid' AND type = 'single' AND amount_cents > 0 AND paid_at >= ? AND paid_at < ?").get(from, to + 1).n;

    res.json({
      range: { days, from, to }, currency: cfg.currency,
      funnel: { views: totals.views || 0, clicks: totals.clicks || 0, purchases },
      top_content: topContent, categories, tags, daily: fillDays(from, days, viewsDaily, { views: 0, clicks: 0 }),
      searches, unmet_searches: unmet,
      requests: { total: reqRows.length, by_status: byStatus, keywords: keywords(reqRows.map((r) => `${r.title} ${r.description}`)) },
    });
  });

  router.get('/admin/summary', ...guard, (_req, res) => {
    res.json({
      pending_requests: db.prepare("SELECT COUNT(*) n FROM custom_requests WHERE status = 'pending'").get().n,
      to_deliver: db.prepare("SELECT COUNT(*) n FROM custom_requests WHERE status = 'paid'").get().n,
      awaiting_payment: db.prepare("SELECT COUNT(*) n FROM custom_requests WHERE status = 'quoted'").get().n,
    });
  });
}
