import { h, s, $, mount, clear, state, refreshMe, post, on, icon, toast, fail, wsSend } from './lib.js';

/* ---------- table de routes (chargement paresseux des écrans) ---------- */
const routes = [
  { re: /^\/$/, load: () => import('./views/catalog.js').then((m) => m.catalog) },
  { re: /^\/c\/([^/]+)$/, load: () => import('./views/catalog.js').then((m) => m.detail) },
  { re: /^\/(login|register)$/, load: () => import('./views/auth.js').then((m) => m.authView) },
  { re: /^\/account(?:\/(\w+))?$/, auth: 'user', load: () => import('./views/account.js').then((m) => m.account) },
  { re: /^\/requests$/, auth: 'user', load: () => import('./views/requests.js').then((m) => m.myRequests) },
  { re: /^\/messages$/, auth: 'user', load: () => import('./views/messages.js').then((m) => m.messages) },
  { re: /^\/pay\/mock\/(\d+)$/, auth: 'user', bare: true, load: () => import('./views/pay.js').then((m) => m.mockPay) },
  { re: /^\/checkout\/(success|cancel)$/, auth: 'user', load: () => import('./views/pay.js').then((m) => m.checkoutReturn) },
  { re: /^\/admin\/?$/, admin: true, load: () => import('./views/admin-gallery.js').then((m) => m.gallery) },
  { re: /^\/admin\/editor(?:\/(\d+))?$/, admin: true, load: () => import('./views/admin-editor.js').then((m) => m.editor) },
  { re: /^\/admin\/orders$/, admin: true, load: () => import('./views/admin-orders.js').then((m) => m.orders) },
  { re: /^\/admin\/sales$/, admin: true, load: () => import('./views/admin-sales.js').then((m) => m.sales) },
  { re: /^\/admin\/messages$/, admin: true, load: () => import('./views/messages.js').then((m) => m.messages) },
  { re: /^\/admin\/analytics$/, admin: true, load: () => import('./views/admin-analytics.js').then((m) => m.analytics) },
];

const app = document.getElementById('app');
let cleanup = null;
let token = 0;

export function navigate(path, { replace = false } = {}) {
  if (path === location.pathname + location.search) return render();
  history[replace ? 'replaceState' : 'pushState']({}, '', path);
  return render();
}
window.navigate = navigate;
window.addEventListener('popstate', render);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.target || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || a.hasAttribute('download') || /^\/(api|d|media)\//.test(url.pathname)) return;
  e.preventDefault();
  navigate(url.pathname + url.search);
});

/* ---------- mises en page ---------- */
function topbar() {
  const user = state.user;
  const link = (href, label, extra) => h('a', { href, class: location.pathname === href || (href !== '/' && location.pathname.startsWith(href)) ? 'active' : '' }, label, extra);
  const unread = state.unread ? h('span', { class: 'badge-dot', id: 'nav-unread' }, state.unread) : null;
  return h('header', { class: 'topbar' },
    h('a', { href: '/', class: 'brand' }, h('span', { class: 'logo' }, icon('logo', { stroke: 3 })), 'Chamoxu'),
    h('nav', { class: 'nav', 'aria-label': 'Navigation principale' },
      link('/', 'Catalogue'),
      user && link('/requests', 'Mes demandes'),
      user && link('/messages', 'Messages', unread),
      user && link('/account', 'Mon compte'),
      user?.role === 'admin' && link('/admin', 'Administration')),
    user
      ? h('button', { class: 'btn ghost sm', onclick: logout }, 'Déconnexion')
      : h('div', { class: 'row' }, h('a', { class: 'btn ghost sm', href: '/login' }, 'Connexion'), h('a', { class: 'btn primary sm', href: '/register' }, 'Créer un compte')));
}

async function logout() {
  await post('/auth/logout').catch(() => {});
  await refreshMe();
  navigate('/');
}

const ADMIN_NAV = [
  ['/admin', 'Galerie', 'grid'], ['/admin/editor', 'Mise en ligne', 'upload'], ['/admin/orders', 'Commandes', 'receipt'],
  ['/admin/sales', 'Ventes & abonnés', 'chart'], ['/admin/messages', 'Messagerie', 'chat'], ['/admin/analytics', 'Analyse', 'insight'],
];
function sidebar() {
  const here = location.pathname.replace(/\/$/, '') || '/';
  const active = (href) => (href === '/admin' ? here === '/admin' : here.startsWith(href));
  return h('aside', { class: 'sidebar' },
    h('a', { href: '/admin', class: 'brand' }, h('span', { class: 'logo' }, icon('logo', { stroke: 3 })), 'Chamoxu'),
    h('nav', { class: 'side-nav', 'aria-label': 'Administration' }, ADMIN_NAV.map(([href, label, ic]) =>
      h('a', { href, class: active(href) ? 'active' : '' }, icon(ic), h('span', {}, label), href === '/admin/messages' && state.unread ? h('span', { class: 'badge-dot', id: 'nav-unread' }, state.unread) : null))),
    h('div', { class: 'side-foot' }, h('a', { class: 'btn sm', href: '/' }, 'Voir la boutique'), h('button', { class: 'btn ghost sm', onclick: logout }, 'Déconnexion')));
}

/* ---------- rendu ---------- */
async function render() {
  const my = ++token;
  if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
  const path = location.pathname;
  const route = routes.find((r) => r.re.test(path));
  const isAdminPath = path.startsWith('/admin');

  if (route?.admin || route?.auth) {
    if (!state.user) return navigate(`/login?next=${encodeURIComponent(path + location.search)}`, { replace: true });
    if (route.admin && state.user.role !== 'admin') return navigate('/', { replace: true });
  }

  let page;
  if (isAdminPath && state.user?.role === 'admin' && route) {
    page = h('main', { class: 'page', id: 'view' }, h('div', { class: 'spinner' }));
    mount(app, h('div', { class: 'admin-shell' }, sidebar(), page));
  } else if (route?.bare) {
    page = h('main', { id: 'view' }, h('div', { class: 'spinner' }));
    mount(app, topbar(), page);
  } else {
    page = h('main', { class: 'page', id: 'view' }, h('div', { class: 'spinner' }));
    mount(app, topbar(), page);
  }
  window.scrollTo(0, 0);

  if (!route) {
    document.title = 'Page introuvable — Chamoxu';
    return mount(page, h('div', { class: 'empty' }, h('strong', {}, 'Page introuvable'), h('a', { class: 'btn primary', href: '/' }, 'Retour au catalogue')));
  }
  try {
    const view = await route.load();
    if (my !== token) return;
    const params = path.match(route.re).slice(1);
    clear(page);
    const out = await view(page, { params, query: new URLSearchParams(location.search), navigate });
    if (my !== token) { out?.cleanup?.(); return; }
    cleanup = out?.cleanup || null;
  } catch (e) {
    if (my !== token) return;
    if (e.status === 404) mount(page, h('div', { class: 'empty' }, h('strong', {}, 'Introuvable'), h('a', { class: 'btn', href: '/' }, 'Retour au catalogue')));
    else { console.error(e); mount(page, h('div', { class: 'empty' }, h('strong', {}, 'Une erreur est survenue'), e.message)); }
  }
}

/* Badge de messages non lus, mis à jour en direct sans re-rendre la page. */
function paintUnread() {
  for (const el of document.querySelectorAll('#nav-unread')) el.remove();
  if (!state.unread) return;
  const target = [...document.querySelectorAll('.nav a, .side-nav a')].find((a) => /messages$/.test(new URL(a.href).pathname));
  target?.append(h('span', { class: 'badge-dot', id: 'nav-unread' }, state.unread));
}
on('unread', paintUnread);
on('ws:message', ({ message }) => {
  if (message.recipient_id === state.user?.id) {
    state.unread += 1; paintUnread();
    if (!/messages$/.test(location.pathname)) toast('Nouveau message reçu');
  }
});
on('ws:order', (e) => { if (state.user?.role === 'admin' && e.status === 'paid') toast('Nouvelle commande payée 🎉', 'ok'); });
on('ws:request', () => { if (state.user?.role === 'admin' && /\/admin\/orders/.test(location.pathname)) window.dispatchEvent(new Event('requests-changed')); });

await refreshMe().catch(() => {});
render();
