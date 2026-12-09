import { h, mount, get, post, money, state, fail, refreshMe, icon } from '../lib.js';

/** Page de paiement simulée — n'existe qu'avec PAYMENT_PROVIDER=mock (jamais en production). */
export async function mockPay(root, { params, navigate }) {
  document.title = 'Paiement — Chamoxu';
  let order;
  try { order = (await get(`/payments/mock/${params[0]}`)).order; } catch { return mount(root, h('div', { class: 'empty' }, h('strong', {}, 'Paiement indisponible'))); }
  const label = { single: 'Achat de contenu', subscription: 'Abonnement', custom: 'Demande sur-mesure' }[order.type];
  const btn = h('button', { class: 'btn primary block', onclick: async () => {
    btn.disabled = true;
    try { await post(`/payments/mock/${order.id}/confirm`); await refreshMe(); navigate(`/checkout/success?order=${order.id}`); } catch (e) { fail(e); btn.disabled = false; }
  } }, `Payer ${money(order.amount_cents, order.currency)}`);
  mount(root, h('div', { class: 'auth-wrap' }, h('div', { class: 'card auth-card pay-box' },
    h('span', { class: 'pill warn', style: { justifySelf: 'center' } }, 'Mode simulation — aucun débit réel'),
    h('div', {}, h('div', { class: 'muted' }, `${label} · commande #${order.id}`), h('div', { class: 'amount' }, money(order.amount_cents, order.currency))),
    order.status === 'paid' ? h('p', { class: 'muted' }, 'Cette commande est déjà payée.') : btn,
    h('a', { class: 'btn ghost block', href: `/checkout/cancel?order=${order.id}` }, 'Annuler'))));
}

/** Retour de paiement. Avec Stripe, la confirmation arrive par webhook : on interroge jusqu'à voir « payée ». */
export async function checkoutReturn(root, { params, query, navigate }) {
  const ok = params[0] === 'success', orderId = Number(query.get('order'));
  if (!ok) return mount(root, h('div', { class: 'auth-wrap' }, h('div', { class: 'card auth-card pay-box' }, h('h2', {}, 'Paiement annulé'), h('p', { class: 'muted' }, 'Aucun montant n’a été débité.'), h('a', { class: 'btn primary', href: '/' }, 'Retour au catalogue'))));
  const box = h('div', { class: 'card auth-card pay-box' }, h('div', { class: 'spinner' }), h('p', { class: 'muted' }, 'Confirmation du paiement…'));
  mount(root, h('div', { class: 'auth-wrap' }, box));
  let stopped = false;
  for (let i = 0; i < 20 && !stopped; i++) {
    const { orders } = await get('/orders');
    const o = orders.find((x) => x.id === orderId);
    if (o?.status === 'paid') {
      await refreshMe();
      const dest = o.type === 'custom' ? '/requests' : '/account/library';
      return mount(box, h('div', { style: { color: 'var(--good)' } }, icon('check', { size: 44, stroke: 2.5 })), h('h2', {}, 'Merci, paiement confirmé !'),
        h('p', { class: 'muted' }, o.type === 'subscription' ? 'Votre abonnement est actif.' : o.type === 'custom' ? 'Votre demande passe en préparation.' : 'Votre contenu est disponible.'),
        h('a', { class: 'btn primary', href: dest }, o.type === 'custom' ? 'Voir mes demandes' : 'Accéder à ma bibliothèque'));
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  mount(box, h('h2', {}, 'Paiement en cours de traitement'), h('p', { class: 'muted' }, 'La confirmation peut prendre quelques instants. Vous la retrouverez dans vos commandes.'), h('a', { class: 'btn', href: '/account/orders' }, 'Mes commandes'));
  return { cleanup: () => { stopped = true; } };
}
