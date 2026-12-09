import { h, mount, get, post, api, state, money, mediaThumb, icon, debounce, fail, toast, num } from '../lib.js';

const ACCESS_LABEL = { standard: 'À l’unité', gold: 'Gold' };

function card(item, nav) {
  const href = `/c/${item.slug}`;
  const a = h('a', { href, class: 'item', 'aria-label': item.title },
    mediaThumb(item),
    h('div', { class: 'tags-on-card' },
      item.access === 'gold' && h('span', { class: 'pill gold' }, icon('star', { size: 12 }), 'Gold'),
      item.owned && h('span', { class: 'pill ok' }, icon('check', { size: 12 }), 'Possédé'),
      h('span', { class: 'pill' }, item.media)),
    h('div', { class: 'body' },
      h('div', { class: 'title' }, item.title),
      h('div', { class: 'meta' }, h('span', {}, item.category),
        item.access === 'gold' ? h('span', { class: 'muted' }, 'Abonnés') : h('span', { class: 'price' }, item.price_cents ? money(item.price_cents, item.currency) : 'Gratuit'))));
  a.addEventListener('click', () => post(`/content/${item.id}/event`, { type: 'click' }).catch(() => {}));
  return a;
}

export async function catalog(root, { query, navigate }) {
  document.title = 'Catalogue — Chamoxu';
  const f = { q: query.get('q') || '', category: query.get('category') || '', tag: query.get('tag') || '', access: query.get('access') || '', sort: query.get('sort') || 'recent', min: query.get('min') || '', max: query.get('max') || '', page: Number(query.get('page')) || 1 };
  const facets = await get('/catalog/facets');
  const results = h('div', {});
  const chipsCat = h('div', { class: 'chips' }), chipsTag = h('div', { class: 'chips' });

  const sync = () => {
    const p = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && !(k === 'page' && v === 1) && !(k === 'sort' && v === 'recent')));
    history.replaceState({}, '', location.pathname + (p.size ? `?${p}` : ''));
  };
  const chip = (label, count, on, click) => h('button', { class: `chip ${on ? 'on' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: click }, label, count != null && h('span', { class: 'n' }, count));
  const paintChips = () => {
    mount(chipsCat, chip('Toutes', null, !f.category, () => { f.category = ''; f.page = 1; load(); }),
      facets.categories.map((c) => chip(c.name, c.count, f.category === c.name, () => { f.category = f.category === c.name ? '' : c.name; f.page = 1; load(); })));
    mount(chipsTag, facets.tags.map((t) => chip(`#${t.name}`, t.count, f.tag === t.name, () => { f.tag = f.tag === t.name ? '' : t.name; f.page = 1; load(); })));
  };

  async function load() {
    sync(); paintChips();
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const d = await get(`/catalog?${qs}`).catch((e) => { fail(e); return { items: [], total: 0 }; });
    const pages = Math.ceil(d.total / (d.per_page || 24));
    mount(results,
      h('p', { class: 'muted small', role: 'status' }, `${num(d.total)} contenu${d.total > 1 ? 's' : ''}`),
      d.items.length
        ? h('div', { class: 'cards' }, d.items.map((i) => card(i, navigate)))
        : h('div', { class: 'empty' }, h('strong', {}, 'Aucun résultat'), 'Essayez d’autres filtres, ou ', h('a', { href: '/requests', style: { color: 'var(--accent)' } }, 'faites une demande sur-mesure'), '.'),
      pages > 1 && h('div', { class: 'pager' },
        h('button', { class: 'btn sm', disabled: f.page <= 1, onclick: () => { f.page--; load(); window.scrollTo(0, 0); } }, '← Précédent'),
        h('span', { class: 'muted', style: { alignSelf: 'center' } }, `${f.page} / ${pages}`),
        h('button', { class: 'btn sm', disabled: f.page >= pages, onclick: () => { f.page++; load(); window.scrollTo(0, 0); } }, 'Suivant →')));
  }

  const debounced = debounce(() => { f.page = 1; load(); });
  const input = (props, key) => h('input', { ...props, value: f[key], oninput: (e) => { f[key] = e.target.value; debounced(); } });
  const sel = h('select', { 'aria-label': 'Tri', onchange: (e) => { f.sort = e.target.value; load(); } },
    [['recent', 'Plus récents'], ['price_asc', 'Prix croissant'], ['price_desc', 'Prix décroissant']].map(([v, l]) => h('option', { value: v, selected: f.sort === v }, l)));
  const acc = h('select', { 'aria-label': 'Type d’accès', onchange: (e) => { f.access = e.target.value; f.page = 1; load(); } },
    [['', 'Tous les accès'], ['standard', ACCESS_LABEL.standard], ['gold', ACCESS_LABEL.gold]].map(([v, l]) => h('option', { value: v, selected: f.access === v }, l)));

  mount(root,
    h('section', { class: 'hero' },
      h('h1', {}, 'Contenus exclusifs, ', h('em', {}, 'livrés instantanément.')),
      h('p', { class: 'muted', style: { marginTop: '.6rem' } }, 'Achetez à l’unité, débloquez tout le catalogue Gold avec l’abonnement, ou commandez une création sur-mesure.'),
      !state.user?.subscription?.active && h('div', { class: 'row', style: { marginTop: '1rem' } },
        h('a', { class: 'btn primary', href: state.user ? '/account/subscription' : '/register' }, icon('star', { size: 16 }), `Découvrir ${state.shop?.subscription?.name || 'Gold'}`),
        h('a', { class: 'btn', href: '/requests' }, 'Demande sur-mesure'))),
    h('div', { class: 'filters' },
      h('div', { class: 'filter-row' },
        input({ type: 'search', placeholder: 'Rechercher…', 'aria-label': 'Rechercher' }, 'q'), acc,
        input({ type: 'number', class: 'num', min: 0, placeholder: 'Min €', 'aria-label': 'Prix minimum' }, 'min'),
        input({ type: 'number', class: 'num', min: 0, placeholder: 'Max €', 'aria-label': 'Prix maximum' }, 'max'), sel),
      chipsCat, chipsTag),
    results);
  await load();
}

export async function detail(root, { params }) {
  const { item } = await get(`/content/${encodeURIComponent(params[0])}`);
  document.title = `${item.title} — Chamoxu`;
  post(`/content/${item.id}/event`, { type: 'view' }).catch(() => {});
  const busy = (btn, fn) => async () => { btn.disabled = true; try { await fn(); } catch (e) { fail(e); } finally { btn.disabled = false; } };

  async function checkout(path) {
    const r = await post(path);
    if (r.free) { toast('Ajouté à votre bibliothèque', 'ok'); return window.navigate(`/c/${item.slug}`); }
    location.href = r.url; // redirection vers la page de paiement (Stripe ou simulée)
  }
  async function download() {
    const r = await post(`/content/${item.id}/download-link`);
    location.href = r.url; // lien éphémère : la réponse est un téléchargement (Content-Disposition: attachment)
    toast(`Lien valable ${Math.round(r.expires_in / 60)} min`);
  }

  const login = `/login?next=${encodeURIComponent(location.pathname)}`;
  const gold = state.shop?.subscription;
  let cta;
  if (item.owned) {
    const b = h('button', { class: 'btn primary block' }, icon('download', { size: 16 }), 'Télécharger');
    b.onclick = busy(b, download);
    cta = h('div', { class: 'stack tight' }, b, h('p', { class: 'dim small' }, 'Le lien de téléchargement est généré à la demande et expire rapidement.'));
  } else if (item.access === 'gold') {
    const b = h('button', { class: 'btn primary block' }, icon('star', { size: 16 }), `S’abonner — ${money(gold.priceCents)} / ${gold.periodDays} j`);
    b.onclick = state.user ? busy(b, () => checkout('/checkout/subscription')) : () => window.navigate(login);
    cta = h('div', { class: 'stack tight' }, h('div', { class: 'notice accent' }, `Contenu réservé aux abonnés ${gold.name}.`), b);
  } else {
    const b = h('button', { class: 'btn primary block' }, item.price_cents ? `Acheter — ${money(item.price_cents, item.currency)}` : 'Obtenir gratuitement');
    b.onclick = state.user ? busy(b, () => checkout(`/checkout/content/${item.id}`)) : () => window.navigate(login);
    cta = h('div', { class: 'stack tight' }, b, !state.user && h('p', { class: 'dim small' }, 'Un compte est requis pour acheter.'),
      h('p', { class: 'dim small' }, 'Accès immédiat après paiement. L’aperçu est volontairement flouté.'));
  }

  mount(root,
    h('div', { class: 'crumbs' }, h('a', { href: '/' }, 'Catalogue'), ' / ', h('a', { href: `/?category=${encodeURIComponent(item.category)}` }, item.category)),
    h('div', { class: 'detail' },
      h('div', { class: 'media' }, item.preview_url ? h('img', { src: item.preview_url, alt: item.title }) : h('div', { class: 'ph thumb' }, h('div', { class: 'ph' }, icon(item.media === 'Vidéo' ? 'video' : 'image')))),
      h('div', { class: 'info' },
        h('div', { class: 'row' }, item.access === 'gold' && h('span', { class: 'pill gold' }, icon('star', { size: 12 }), 'Gold'), h('span', { class: 'pill plain' }, item.media), item.status === 'private' && h('span', { class: 'pill warn' }, 'Privé')),
        h('h1', {}, item.title),
        item.access === 'standard' && h('div', { class: 'big-price' }, item.price_cents ? money(item.price_cents, item.currency) : 'Gratuit'),
        item.description && h('p', { class: 'prose' }, item.description),
        item.tags.length > 0 && h('div', { class: 'chips' }, item.tags.map((t) => h('a', { class: 'chip', href: `/?tag=${encodeURIComponent(t)}` }, `#${t}`))),
        cta)));
}
