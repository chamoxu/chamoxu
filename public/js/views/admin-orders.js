import { h, mount, get, post, api, money, dateFmt, dateTime, statusPill, toast, fail, debounce, on, num } from '../lib.js';

const TYPE = { single: 'Achat', subscription: 'Abonnement', custom: 'Sur-mesure' };

export async function orders(root) {
  document.title = 'Commandes — Admin';
  let tab = new URLSearchParams(location.search).get('tab') || 'requests';
  const body = h('div', {});
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const summary = h('div', { class: 'kpis', style: { marginBottom: '1.25rem' } });

  async function paintSummary() {
    const s = await get('/admin/summary');
    mount(summary,
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Demandes à chiffrer'), h('div', { class: 'value' }, s.pending_requests)),
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Devis en attente de paiement'), h('div', { class: 'value' }, s.awaiting_payment)),
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Payées, à livrer'), h('div', { class: 'value' }, s.to_deliver)));
  }
  function paintTabs() {
    mount(tabsEl, [['requests', 'Demandes sur-mesure'], ['orders', 'Toutes les commandes']].map(([k, l]) => h('button', { role: 'tab', class: k === tab ? 'on' : '', 'aria-selected': String(k === tab), onclick: () => { tab = k; history.replaceState({}, '', `?tab=${k}`); show(); } }, l)));
  }
  async function show() { paintTabs(); mount(body, h('div', { class: 'spinner' })); await (tab === 'requests' ? requests() : list()); }

  /* ----- demandes : devis → paiement → livraison ----- */
  async function requests() {
    let status = '';
    const wrap = h('div', { class: 'stack' });
    const sel = h('select', { 'aria-label': 'Filtrer', onchange: (e) => { status = e.target.value; load(); } },
      [['', 'Toutes'], ['pending', 'À chiffrer'], ['quoted', 'Devis envoyé'], ['paid', 'À livrer'], ['delivered', 'Livrées'], ['declined', 'Refusées'], ['canceled', 'Annulées']].map(([v, l]) => h('option', { value: v }, l)));

    async function load() {
      const { requests } = await get(`/admin/requests${status ? `?status=${status}` : ''}`);
      mount(wrap, requests.length === 0 ? h('div', { class: 'empty' }, h('strong', {}, 'Aucune demande')) : requests.map(reqCard));
    }
    function reqCard(r) {
      const price = h('input', { type: 'number', min: 0, step: '0.01', required: true, value: r.proposed_price_cents != null ? (r.proposed_price_cents / 100).toFixed(2) : '', placeholder: '0,00' });
      const note = h('input', { maxlength: 1000, value: r.admin_note || '', placeholder: 'Délai, précisions…' });
      const file = h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm' });
      const act = async (fn, msg) => { try { await fn(); toast(msg, 'ok'); load(); paintSummary(); } catch (e) { fail(e); } };
      return h('div', { class: 'card req' },
        h('div', { class: 'head' },
          h('div', {}, h('h3', { style: { marginBottom: '.2rem' } }, r.title), h('span', { class: 'dim small' }, `#${r.id} · ${r.buyer_name} (${r.buyer_email}) · ${dateTime(r.created_at)}`)),
          h('div', { class: 'row' }, statusPill(r.status), h('a', { class: 'btn sm', href: `/admin/messages?user=${r.user_id}` }, 'Discuter'))),
        h('p', { class: 'prose' }, r.description),
        ['pending', 'quoted'].includes(r.status) && h('form', { onsubmit: (e) => { e.preventDefault(); act(() => post(`/admin/requests/${r.id}/quote`, { price_cents: Math.round(Number(price.value) * 100), note: note.value }), 'Devis envoyé'); } },
          h('label', { class: 'field', style: { maxWidth: '140px' } }, 'Prix (€)', price), h('label', { class: 'field' }, 'Note pour l’acheteur', note),
          h('button', { class: 'btn primary', type: 'submit' }, r.status === 'quoted' ? 'Mettre à jour le devis' : 'Envoyer le devis'),
          h('button', { class: 'btn danger', type: 'button', onclick: () => confirm('Refuser cette demande ?') && act(() => post(`/admin/requests/${r.id}/decline`), 'Demande refusée') }, 'Refuser')),
        r.status === 'paid' && h('form', { onsubmit: (e) => {
          e.preventDefault(); if (!file.files[0]) return toast('Choisissez un fichier à livrer', 'err');
          const fd = new FormData(); fd.append('file', file.files[0]);
          act(() => api(`/admin/requests/${r.id}/deliver`, { method: 'POST', form: fd }), 'Livré à l’acheteur');
        } }, h('div', { class: 'notice accent', style: { flex: '1 1 100%' } }, `Payée : ${money(r.proposed_price_cents, r.currency)}. Livrez le fichier : il sera ajouté en privé à la bibliothèque de l’acheteur.`),
          h('label', { class: 'field' }, 'Fichier livré', file), h('button', { class: 'btn primary', type: 'submit' }, 'Livrer')),
        r.status === 'quoted' && h('p', { class: 'dim small' }, `Devis de ${money(r.proposed_price_cents, r.currency)} envoyé — en attente du paiement.`),
        r.status === 'delivered' && h('p', { class: 'dim small' }, 'Livrée — contenu accessible dans la bibliothèque de l’acheteur.'));
    }
    mount(body, h('div', { class: 'filter-row', style: { marginBottom: '1rem' } }, sel), wrap);
    await load();
  }

  /* ----- commandes ----- */
  async function list() {
    const f = { status: '', type: '', q: '', page: 1 };
    const wrap = h('div', {});
    const sel = (key, opts, label) => h('select', { 'aria-label': label, onchange: (e) => { f[key] = e.target.value; f.page = 1; load(); } }, opts.map(([v, l]) => h('option', { value: v }, l)));
    const search = h('input', { type: 'search', placeholder: 'Acheteur (nom, email)…', 'aria-label': 'Rechercher', oninput: debounce((e) => { f.q = e.target.value; f.page = 1; load(); }) });
    async function load() {
      const d = await get(`/admin/orders?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`);
      const what = (o) => (o.type === 'subscription' ? (o.is_renewal ? 'Renouvellement Gold' : 'Abonnement Gold') : o.type === 'custom' ? o.request_title || 'Sur-mesure' : o.content_title || '(supprimé)');
      mount(wrap,
        h('p', { class: 'muted small', role: 'status' }, `${num(d.total)} commande${d.total > 1 ? 's' : ''} · ${Object.entries(d.counts).map(([k, n]) => `${n} ${k}`).join(' · ')}`),
        d.orders.length === 0 ? h('div', { class: 'empty' }, h('strong', {}, 'Aucune commande')) :
          h('div', { class: 'card flat table-wrap' }, h('table', {},
            h('thead', {}, h('tr', {}, ['N°', 'Date', 'Acheteur', 'Type', 'Article', 'Montant', 'Statut'].map((t, i) => h('th', { class: i === 5 ? 'num' : '' }, t)))),
            h('tbody', {}, d.orders.map((o) => h('tr', {}, h('td', { class: 'mono' }, `#${o.id}`), h('td', {}, dateTime(o.created_at)),
              h('td', {}, h('a', { href: `/admin/messages?user=${o.user_id}`, title: o.buyer_email }, o.buyer_name)), h('td', {}, TYPE[o.type]), h('td', {}, what(o)),
              h('td', { class: 'num' }, money(o.amount_cents, o.currency)), h('td', {}, statusPill(o.status))))))),
        d.total > 50 && h('div', { class: 'pager' },
          h('button', { class: 'btn sm', disabled: f.page <= 1, onclick: () => { f.page--; load(); } }, '←'), h('span', { class: 'muted' }, `Page ${f.page}`),
          h('button', { class: 'btn sm', disabled: f.page * 50 >= d.total, onclick: () => { f.page++; load(); } }, '→')));
    }
    mount(body, h('div', { class: 'filter-row', style: { marginBottom: '1rem' } }, search,
      sel('status', [['', 'Tous statuts'], ['pending', 'En attente'], ['paid', 'Payées'], ['canceled', 'Annulées'], ['failed', 'Échecs']], 'Statut'),
      sel('type', [['', 'Tous types'], ['single', 'Achats'], ['subscription', 'Abonnements'], ['custom', 'Sur-mesure']], 'Type')), wrap);
    await load();
  }

  mount(root, h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Hub de commandes'), h('p', { class: 'muted' }, 'Transformez les demandes en devis, suivez les paiements, livrez.'))), summary, tabsEl, h('div', { style: { height: '1rem' } }), body);
  await paintSummary();
  await show();
  const off = on('ws:request', () => { paintSummary(); if (tab === 'requests') show(); });
  const off2 = on('ws:order', () => { paintSummary(); show(); });
  return { cleanup: () => { off(); off2(); } };
}
