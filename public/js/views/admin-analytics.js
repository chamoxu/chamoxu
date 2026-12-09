import { h, mount, get, money, pct, num } from '../lib.js';
import { lineChart, hBars, legend, SERIES } from '../charts.js';

export async function analytics(root) {
  document.title = 'Analyse de la demande — Admin';
  let days = 30;
  const body = h('div', { class: 'stack' });
  const seg = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Période' });

  async function load() {
    mount(seg, [7, 30, 90].map((d) => h('button', { class: d === days ? 'on' : '', 'aria-pressed': String(d === days), onclick: () => { days = d; load(); } }, `${d} j`)));
    const d = await get(`/admin/analytics?days=${days}`);
    const cur = d.currency;
    const f = d.funnel;
    const funnel = [{ name: 'Vues de fiches', value: f.views }, { name: 'Clics catalogue', value: f.clicks }, { name: 'Achats', value: f.purchases }];
    const statusLabel = { pending: 'À chiffrer', quoted: 'Devis envoyé', paid: 'Payées', delivered: 'Livrées', declined: 'Refusées', canceled: 'Annulées' };

    mount(body,
      h('div', { class: 'grid cols-2 keep' },
        h('div', { class: 'card' }, h('h3', {}, 'Entonnoir'), hBars({ rows: funnel, fmt: num, title: 'Entonnoir' }),
          h('p', { class: 'muted small', style: { marginTop: '.8rem' } }, f.views ? `${pct(f.purchases / f.views)} des vues se transforment en achat.` : 'Pas encore de trafic sur la période.')),
        h('div', { class: 'card' }, h('h3', {}, 'Catégories : revenu'), hBars({ rows: d.categories.filter((c) => c.views || c.revenue).slice(0, 8), label: (c) => c.name, value: (c) => c.revenue, fmt: (v) => money(v, cur), title: 'Revenu par catégorie' }))),
      h('div', { class: 'card' },
        h('div', { class: 'chart-head' }, h('h3', { style: { margin: 0 } }, 'Audience quotidienne'), legend([{ color: SERIES[0], label: 'Vues' }, { color: SERIES[1], label: 'Clics' }])),
        lineChart({ data: d.daily, series: [{ key: 'views', label: 'Vues', color: SERIES[0] }, { key: 'clicks', label: 'Clics', color: SERIES[1] }], area: false, format: (v) => String(Math.round(v)), title: 'Vues et clics par jour' })),
      h('div', { class: 'card' }, h('h3', {}, 'Contenus les plus consultés'),
        hBars({ rows: d.top_content, label: (c) => c.title, value: (c) => c.views, fmt: (v) => `${num(v)} vues`, title: 'Top contenus' }),
        d.top_content.length > 0 && h('div', { class: 'table-wrap', style: { marginTop: '1rem' } }, h('table', {},
          h('thead', {}, h('tr', {}, ['Contenu', 'Catégorie', 'Vues', 'Clics', 'Ventes', 'Revenu'].map((t, i) => h('th', { class: i > 1 ? 'num' : '' }, t)))),
          h('tbody', {}, d.top_content.map((c) => h('tr', {}, h('td', {}, c.title), h('td', { class: 'muted' }, c.category), h('td', { class: 'num' }, num(c.views)), h('td', { class: 'num' }, num(c.clicks)), h('td', { class: 'num' }, num(c.sales)), h('td', { class: 'num' }, money(c.revenue, cur)))))))),
      h('div', { class: 'grid cols-2 keep' },
        h('div', { class: 'card' }, h('h3', {}, 'Mots-clés récurrents des demandes sur-mesure'),
          h('p', { class: 'dim small', style: { marginTop: '-.4rem', marginBottom: '.8rem' } }, `${d.requests.total} demande${d.requests.total > 1 ? 's' : ''} sur la période — nombre de demandes distinctes citant le mot.`),
          hBars({ rows: d.requests.keywords, label: (k) => k.word, value: (k) => k.count, fmt: num, color: SERIES[2], title: 'Mots-clés' }),
          Object.keys(d.requests.by_status).length > 0 && h('div', { class: 'chips', style: { marginTop: '1rem' } }, Object.entries(d.requests.by_status).map(([k, n]) => h('span', { class: 'pill plain' }, `${statusLabel[k] || k} · ${n}`)))),
        h('div', { class: 'stack' },
          h('div', { class: 'card' }, h('h3', {}, 'Recherches fréquentes'), hBars({ rows: d.searches.slice(0, 8), label: (r) => r.q, value: (r) => r.count, fmt: num, color: SERIES[1], title: 'Recherches' })),
          h('div', { class: 'card' }, h('h3', {}, 'Recherches sans résultat'), h('p', { class: 'dim small', style: { marginTop: '-.4rem', marginBottom: '.8rem' } }, 'Demande non couverte par le catalogue : idées de nouveaux contenus.'),
            hBars({ rows: d.unmet_searches, label: (r) => r.q, value: (r) => r.count, fmt: num, color: SERIES[2], title: 'Sans résultat' })))),
      h('div', { class: 'card' }, h('h3', {}, 'Tags les plus vendus'), hBars({ rows: d.tags, label: (t) => `#${t.name}`, value: (t) => t.sales, fmt: (v) => `${v} vente${v > 1 ? 's' : ''}`, title: 'Tags' })));
  }

  mount(root, h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Analyse de la demande'), h('p', { class: 'muted' }, 'Ce qui attire, ce qui se vend, ce que l’on vous demande.')), seg), body);
  await load();
}
