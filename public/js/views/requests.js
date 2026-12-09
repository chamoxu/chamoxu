import { h, mount, get, post, money, dateFmt, statusPill, toast, fail, state, on } from '../lib.js';

export async function myRequests(root) {
  document.title = 'Mes demandes — Chamoxu';
  const list = h('div', { class: 'stack' });
  const err = h('div', { class: 'err', role: 'alert' });

  async function load() {
    const { requests } = await get('/requests');
    mount(list, requests.length === 0
      ? h('div', { class: 'empty' }, h('strong', {}, 'Aucune demande pour le moment'), 'Décrivez ce que vous souhaitez : vous recevrez un devis.')
      : requests.map((r) => h('div', { class: 'card req' },
        h('div', { class: 'head' }, h('div', {}, h('h3', { style: { marginBottom: '.2rem' } }, r.title), h('span', { class: 'dim small' }, `Demande #${r.id} · ${dateFmt(r.created_at)}`)), statusPill(r.status)),
        h('p', { class: 'prose' }, r.description),
        r.admin_note && h('div', { class: 'notice' }, h('strong', {}, 'Note : '), r.admin_note),
        r.status === 'quoted' && h('div', { class: 'row' },
          h('span', { class: 'price', style: { fontSize: '1.25rem' } }, money(r.proposed_price_cents, r.currency)),
          h('button', { class: 'btn primary', onclick: async (e) => { e.target.disabled = true; try { const p = await post(`/checkout/order/${r.order_id}`); if (p.free) { toast('Devis accepté', 'ok'); load(); } else location.href = p.url; } catch (ex) { fail(ex); e.target.disabled = false; } } }, 'Accepter et payer'),
          h('button', { class: 'btn ghost', onclick: () => cancel(r.id) }, 'Refuser')),
        r.status === 'pending' && h('div', {}, h('button', { class: 'btn ghost sm', onclick: () => cancel(r.id) }, 'Annuler la demande')),
        r.status === 'paid' && h('div', { class: 'notice accent' }, 'Paiement reçu — votre création est en préparation, vous serez prévenu(e) à la livraison.'),
        r.status === 'delivered' && h('div', {}, h('a', { class: 'btn primary', href: '/account/library' }, 'Récupérer dans ma bibliothèque')))));
  }
  async function cancel(id) { if (!confirm('Annuler cette demande ?')) return; try { await post(`/requests/${id}/cancel`); load(); } catch (e) { fail(e); } }

  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Demandes sur-mesure'), h('p', { class: 'muted' }, 'Décrivez votre idée. Je vous réponds avec un devis, vous payez, je livre.'))),
    h('div', { class: 'grid cols-2 keep', style: { alignItems: 'start' } },
      h('form', { class: 'card stack', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try { await post('/requests', Object.fromEntries(new FormData(e.target))); e.target.reset(); toast('Demande envoyée', 'ok'); load(); } catch (ex) { err.textContent = ex.message; }
      } }, h('h2', {}, 'Nouvelle demande'),
        h('label', { class: 'field' }, 'Titre', h('input', { name: 'title', required: true, minlength: 3, maxlength: 120, placeholder: 'Ex. Série bord de mer' })),
        h('label', { class: 'field' }, 'Description', h('textarea', { name: 'description', required: true, minlength: 10, maxlength: 4000, placeholder: 'Ambiance, tenue, lieu, format, délai souhaité…' })),
        err, h('button', { class: 'btn primary', type: 'submit' }, 'Envoyer la demande'),
        h('p', { class: 'dim small' }, 'Pour discuter des détails, utilisez aussi la ', h('a', { href: '/messages', style: { color: 'var(--accent)' } }, 'messagerie'), '.')),
      list));
  await load();
  const off = on('ws:request', load);
  return { cleanup: off };
}
