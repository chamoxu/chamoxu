import { h, mount, get, money, pct, num, dateFmt, statusPill } from '../lib.js';
import { lineChart, hBars, legend, SERIES } from '../charts.js';

function delta(cur, prev) {
  if (!prev && !cur) return h('span', { class: 'delta flat' }, '— stable');
  if (!prev) return h('span', { class: 'delta up' }, '▲ nouveau');
  const d = (cur - prev) / prev;
  return h('span', { class: `delta ${d > 0.005 ? 'up' : d < -0.005 ? 'down' : 'flat'}` }, `${d > 0.005 ? '▲' : d < -0.005 ? '▼' : '■'} ${pct(Math.abs(d), 0)} vs période préc.`);
}
const kpi = (label, value, sub) => h('div', { class: 'kpi' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub);

export async function sales(root) {
  document.title = 'Ventes & abonnements — Admin';
  let days = 30;
  const body = h('div', { class: 'stack' });
  const seg = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Période' });

  async function load() {
    mount(seg, [7, 30, 90].map((d) => h('button', { class: d === days ? 'on' : '', 'aria-pressed': String(d === days), onclick: () => { days = d; load(); } }, `${d} j`)));
    const d = await get(`/admin/sales?days=${days}`);
    const cur = d.currency;
    const typeRows = [['single', 'Achats à l’unité'], ['custom', 'Sur-mesure'], ['subscription', 'Abonnements']].map(([t, label]) => ({ name: label, value: d.by_type.filter((r) => r.type === t).reduce((s, r) => s + r.revenue, 0) }));
    const sub = d.subscriptions;
    mount(body,
      h('div', { class: 'kpis' },
        kpi('Revenu', money(d.totals.revenue, cur), delta(d.totals.revenue, d.totals.prev_revenue)),
        kpi('Commandes payées', num(d.totals.orders), delta(d.totals.orders, d.totals.prev_orders)),
        kpi('Panier moyen', money(d.totals.avg_basket, cur), h('span', { class: 'delta flat' }, `${d.totals.pending_orders} en attente`)),
        kpi('Abonnés actifs', num(sub.active), h('span', { class: 'delta flat' }, `MRR ${money(sub.mrr_cents, cur)}`))),
      h('div', { class: 'card' }, h('div', { class: 'chart-head' }, h('h3', { style: { margin: 0 } }, 'Revenu par jour')),
        lineChart({ data: d.daily, series: [{ key: 'revenue', label: 'Revenu', color: SERIES[0] }], format: (v) => money(Math.round(v), cur), title: 'Revenu quotidien' })),
      h('div', { class: 'grid cols-2 keep' },
        h('div', { class: 'card' }, h('h3', {}, 'Revenu par type'), hBars({ rows: typeRows, fmt: (v) => money(v, cur), title: 'Revenu par type' })),
        h('div', { class: 'card' }, h('h3', {}, 'Abonnements sur la période'),
          h('div', { class: 'hbars' },
            [['Nouveaux abonnés', sub.new_in_range], ['Renouvellements payés', sub.renewals_in_range], ['Expirés', sub.expired_in_range], ['Renouvellement dû < 7 j', sub.due_7d], ['Ne se renouvelleront pas', sub.will_lapse]]
              .map(([l, v]) => h('div', { class: 'hbar', style: { gridTemplateColumns: '1fr auto' } }, h('div', { class: 'name' }, l), h('div', { class: 'val' }, num(v))))))),
      h('div', { class: 'card flat' }, h('div', { style: { padding: '1.25rem 1.25rem 0' } }, h('h3', {}, 'Conversion par article'), h('p', { class: 'dim small', style: { marginTop: '-.4rem' } }, 'Vues de la fiche → achats sur la période.')),
        d.articles.length === 0 ? h('div', { class: 'empty' }, 'Aucun article') : h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Article', 'Vues', 'Clics', 'Ventes', 'Conversion', 'Revenu'].map((t, i) => h('th', { class: i ? 'num' : '' }, t)))),
          h('tbody', {}, d.articles.map((a) => {
            const max = Math.max(0.0001, ...d.articles.map((x) => x.conversion));
            const fill = h('div', { class: 'bar-fill' }); fill.style.width = `${(a.conversion / max) * 100}%`;
            return h('tr', {}, h('td', {}, h('a', { href: `/admin/editor/${a.id}` }, a.title), a.status !== 'published' && h('span', { class: 'dim small' }, ' · privé')),
              h('td', { class: 'num' }, num(a.views)), h('td', { class: 'num' }, num(a.clicks)), h('td', { class: 'num' }, num(a.sales)),
              h('td', { class: 'num' }, h('div', { class: 'bar-cell' }, h('div', { class: 'bar-track' }, fill), h('span', { style: { minWidth: '3.5em' } }, pct(a.conversion)))), h('td', { class: 'num' }, money(a.revenue, cur)));
          }))))),
      h('div', { class: 'card flat' }, h('div', { style: { padding: '1.25rem 1.25rem 0' } }, h('h3', {}, 'Abonnés & renouvellements'), h('p', { class: 'dim small', style: { marginTop: '-.4rem' } }, `Formule ${sub.plan.name} : ${money(sub.plan.priceCents, cur)} / ${sub.plan.periodDays} j`)),
        sub.subscribers.length === 0 ? h('div', { class: 'empty' }, 'Aucun abonné pour le moment') : h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Abonné', 'Statut', 'Renouvellement', 'Échéance'].map((t) => h('th', {}, t)))),
          h('tbody', {}, sub.subscribers.map((u) => h('tr', {},
            h('td', {}, h('a', { href: `/admin/messages?user=${u.id}` }, u.display_name), h('div', { class: 'dim small' }, u.email)),
            h('td', {}, statusPill(u.live ? u.status : 'expired')),
            h('td', {}, !u.live ? '—' : u.auto_renew ? h('span', { class: 'pill ok' }, '↻ Automatique') : h('span', { class: 'pill warn' }, 'Résilié — fin de période')),
            h('td', {}, dateFmt(u.until), u.live && h('span', { class: 'dim small' }, ` · dans ${u.due_in_days} j`)))))))));
  }

  mount(root, h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Ventes & abonnements'), h('p', { class: 'muted' }, 'Revenus, conversions et renouvellements.')), seg), body);
  await load();
}
