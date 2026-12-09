import { h, mount, get, post, api, state, refreshMe, money, dateFmt, mediaThumb, icon, statusPill, toast, fail } from '../lib.js';

async function download(item) {
  try {
    const r = await post(`/content/${item.id}/download-link`);
    location.href = r.url;
  } catch (e) { fail(e); }
}

function libraryCard(item) {
  return h('div', { class: 'item' },
    h('a', { href: `/c/${item.slug}` }, mediaThumb(item)),
    h('div', { class: 'body' }, h('div', { class: 'title' }, item.title), h('div', { class: 'meta' }, h('span', {}, item.category), item.access === 'gold' && h('span', { class: 'pill gold' }, 'Gold'))),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary sm block', onclick: () => download(item) }, icon('download', { size: 14 }), 'Télécharger')));
}

export async function account(root, { params, navigate }) {
  document.title = 'Mon compte — Chamoxu';
  const tab = params[0] || 'library';
  const tabs = [['library', 'Ma bibliothèque'], ['orders', 'Commandes'], ['subscription', 'Abonnement'], ['security', 'Sécurité']];
  const body = h('div', {});
  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Mon compte'), h('p', { class: 'muted' }, `${state.user.display_name} · ${state.user.email}`))),
    h('div', { class: 'tabs', role: 'tablist', style: { marginBottom: '1.25rem' } }, tabs.map(([k, l]) => h('button', { role: 'tab', class: k === tab ? 'on' : '', 'aria-selected': String(k === tab), onclick: () => navigate(`/account/${k}`) }, l))),
    body);

  if (tab === 'library') {
    const lib = await get('/my/library');
    mount(body,
      lib.purchased.length + lib.gold.length === 0
        ? h('div', { class: 'empty' }, h('strong', {}, 'Votre bibliothèque est vide'), h('a', { class: 'btn primary', href: '/' }, 'Parcourir le catalogue'))
        : h('div', { class: 'stack' },
          lib.purchased.length > 0 && h('div', {}, h('h2', { style: { marginBottom: '.8rem' } }, 'Mes achats'), h('div', { class: 'cards' }, lib.purchased.map(libraryCard))),
          lib.gold.length > 0 && h('div', {}, h('h2', { style: { marginBottom: '.8rem' } }, 'Inclus avec Gold'), h('div', { class: 'cards' }, lib.gold.map(libraryCard)))));
  }

  if (tab === 'orders') {
    const { orders } = await get('/orders');
    const label = (o) => (o.type === 'subscription' ? (o.is_renewal ? 'Renouvellement Gold' : 'Abonnement Gold') : o.type === 'custom' ? `Sur-mesure : ${o.request_title || ''}` : o.content_title || 'Contenu supprimé');
    mount(body, orders.length === 0 ? h('div', { class: 'empty' }, h('strong', {}, 'Aucune commande')) :
      h('div', { class: 'card flat table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['N°', 'Date', 'Article', 'Montant', 'Statut'].map((t, i) => h('th', { class: i === 3 ? 'num' : '' }, t)))),
        h('tbody', {}, orders.map((o) => h('tr', {}, h('td', { class: 'mono' }, `#${o.id}`), h('td', {}, dateFmt(o.created_at)), h('td', {}, label(o)), h('td', { class: 'num' }, money(o.amount_cents, o.currency)), h('td', {}, statusPill(o.status))))))));
  }

  if (tab === 'subscription') {
    const { subscription: sub, plan } = await get('/subscription');
    const paint = (sub) => {
      const act = async (path, msg) => { try { const r = await post(path); toast(msg, 'ok'); paint(r.subscription); await refreshMe(); } catch (e) { fail(e); } };
      mount(body, h('div', { class: 'card stack', style: { maxWidth: '560px' } },
        h('div', { class: 'row between' }, h('h2', {}, `Abonnement ${plan.name}`), statusPill(sub.active ? 'active' : sub.status)),
        h('p', { class: 'muted' }, `${money(plan.priceCents)} tous les ${plan.periodDays} jours · accès à tout le catalogue ${plan.name}, annulable à tout moment.`),
        sub.active
          ? h('div', { class: 'stack tight' },
            h('p', {}, sub.auto_renew ? `Prochain renouvellement le ${dateFmt(sub.until)}.` : `Résilié : accès conservé jusqu’au ${dateFmt(sub.until)}.`),
            sub.auto_renew
              ? h('button', { class: 'btn danger', onclick: () => confirm('Résilier à la fin de la période en cours ?') && act('/subscription/cancel', 'Abonnement résilié à échéance') }, 'Résilier')
              : h('button', { class: 'btn primary', onclick: () => act('/subscription/resume', 'Renouvellement réactivé') }, 'Réactiver le renouvellement'))
          : h('button', { class: 'btn primary', onclick: async (e) => { e.target.disabled = true; try { location.href = (await post('/checkout/subscription')).url; } catch (ex) { fail(ex); e.target.disabled = false; } } }, icon('star', { size: 16 }), `S’abonner — ${money(plan.priceCents)}`)));
    };
    paint(sub);
  }

  if (tab === 'security') {
    const err = h('div', { class: 'err', role: 'alert' });
    mount(body, h('form', { class: 'card stack', style: { maxWidth: '420px' }, onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try { await post('/auth/password', Object.fromEntries(new FormData(e.target))); toast('Mot de passe modifié', 'ok'); e.target.reset(); } catch (ex) { err.textContent = ex.message; }
    } }, h('h2', {}, 'Changer le mot de passe'),
      h('label', { class: 'field' }, 'Mot de passe actuel', h('input', { type: 'password', name: 'current_password', required: true, autocomplete: 'current-password' })),
      h('label', { class: 'field' }, 'Nouveau mot de passe', h('input', { type: 'password', name: 'new_password', required: true, minlength: 10, autocomplete: 'new-password' }), h('span', { class: 'hint' }, 'Les autres sessions seront déconnectées.')),
      err, h('button', { class: 'btn primary', type: 'submit' }, 'Mettre à jour')));
  }
}
