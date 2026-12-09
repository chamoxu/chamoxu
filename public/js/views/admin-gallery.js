import { h, mount, get, post, api, money, mediaThumb, icon, statusPill, toast, fail, debounce, bytes } from '../lib.js';

/**
 * Galerie admin. Glisser-déposer :
 *  - des fichiers depuis le bureau → upload (brouillons privés),
 *  - une carte sur une autre → réordonnancement (persisté),
 *  - une carte sur une pastille catégorie/tag → recatégorisation / ajout de tag.
 */
export async function gallery(root, { navigate }) {
  document.title = 'Galerie — Admin';
  const f = { status: '', category: '', tag: '', q: '' };
  let items = [], categories = [], tags = [], dragId = null;

  const grid = h('div', { class: 'cards' });
  const catBar = h('div', { class: 'chips' }), tagBar = h('div', { class: 'chips' });
  const queue = h('div', { class: 'upload-queue' });
  const summary = h('p', { class: 'muted small', role: 'status' });

  async function load() {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const d = await get(`/admin/content?${qs}`);
    items = d.items; categories = d.categories; tags = d.tags;
    paint();
  }

  /* ----- pastilles : filtres + cibles de dépôt ----- */
  function dropTarget(el, onDrop) {
    el.addEventListener('dragover', (e) => { if (dragId) { e.preventDefault(); el.classList.add('drop-over'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drop-over'));
    el.addEventListener('drop', async (e) => { e.preventDefault(); el.classList.remove('drop-over'); if (dragId) { const id = dragId; dragId = null; await onDrop(id); } });
    return el;
  }
  function paintBars() {
    mount(catBar,
      h('button', { class: `chip ${!f.category ? 'on' : ''}`, onclick: () => { f.category = ''; load(); } }, 'Toutes catégories'),
      categories.map((c) => dropTarget(h('button', { class: `chip ${f.category === c.name ? 'on' : ''}`, title: 'Déposez une carte ici pour la classer', onclick: () => { f.category = f.category === c.name ? '' : c.name; load(); } }, c.name, h('span', { class: 'n' }, c.count)),
        async (id) => { try { await post(`/admin/content/${id}/move`, { category: c.name }); toast(`Classé dans « ${c.name} »`, 'ok'); load(); } catch (e) { fail(e); } })),
      h('button', { class: 'chip', onclick: async () => { const name = prompt('Nom de la nouvelle catégorie ?'); if (name) { /* créée au premier dépôt */ categories.push({ name: name.trim(), count: 0 }); paintBars(); } } }, '+ Catégorie'));
    mount(tagBar, tags.slice(0, 30).map((t) => dropTarget(h('button', { class: `chip ${f.tag === t.name ? 'on' : ''}`, title: 'Déposez une carte ici pour ajouter ce tag', onclick: () => { f.tag = f.tag === t.name ? '' : t.name; load(); } }, `#${t.name}`, h('span', { class: 'n' }, t.count)),
      async (id) => { try { await post(`/admin/content/${id}/move`, { add_tag: t.name }); toast(`Tag #${t.name} ajouté`, 'ok'); load(); } catch (e) { fail(e); } })));
  }

  /* ----- cartes ----- */
  function card(it) {
    const el = h('div', { class: `item ${it.status === 'private' ? 'is-private' : ''}`, draggable: 'true', dataset: { id: it.id } },
      mediaThumb(it),
      h('div', { class: 'tags-on-card' }, statusPill(it.status), it.access === 'gold' && h('span', { class: 'pill gold' }, 'Gold')),
      h('span', { class: 'pill grip', title: 'Glisser pour réordonner' }, icon('drag', { size: 14 })),
      h('div', { class: 'body' }, h('div', { class: 'title' }, it.title),
        h('div', { class: 'meta' }, h('span', {}, it.category), h('span', { class: 'price' }, it.access === 'gold' ? 'Gold' : it.price_cents ? money(it.price_cents, it.currency) : 'Gratuit')),
        it.tags.length > 0 && h('div', { class: 'dim small' }, it.tags.map((t) => `#${t}`).join(' '))),
      h('div', { class: 'actions' },
        h('a', { class: 'btn sm', href: `/admin/editor/${it.id}` }, 'Éditer'),
        h('button', { class: 'btn sm', onclick: () => toggle(it) }, it.status === 'published' ? 'Dépublier' : 'Publier'),
        h('button', { class: 'btn sm danger', 'aria-label': `Supprimer ${it.title}`, onclick: () => remove(it) }, icon('x', { size: 14 }))));
    el.addEventListener('dragstart', (e) => { dragId = it.id; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(it.id)); });
    el.addEventListener('dragend', () => { dragId = null; el.classList.remove('dragging'); grid.querySelectorAll('.drag-target').forEach((n) => n.classList.remove('drag-target')); });
    el.addEventListener('dragover', (e) => { if (dragId && dragId !== it.id) { e.preventDefault(); el.classList.add('drag-target'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drag-target'));
    el.addEventListener('drop', async (e) => {
      if (!dragId) return;
      e.preventDefault(); e.stopPropagation(); el.classList.remove('drag-target');
      const from = items.findIndex((x) => x.id === dragId), to = items.findIndex((x) => x.id === it.id);
      dragId = null;
      if (from < 0 || to < 0 || from === to) return;
      const [m] = items.splice(from, 1); items.splice(to, 0, m);
      paint();
      try { await post('/admin/content/reorder', { ids: items.map((x) => x.id) }); } catch (er) { fail(er); load(); }
    });
    return el;
  }

  async function toggle(it) {
    const form = new FormData(); form.append('status', it.status === 'published' ? 'private' : 'published');
    try { await api(`/admin/content/${it.id}`, { method: 'PUT', form }); toast(it.status === 'published' ? 'Dépublié' : 'Publié', 'ok'); load(); } catch (e) { fail(e); }
  }
  async function remove(it) {
    if (!confirm(`Supprimer « ${it.title} » ?`)) return;
    try { await api(`/admin/content/${it.id}`, { method: 'DELETE' }); }
    catch (e) {
      if (e.status === 409 && confirm(`${e.message}\n\nSupprimer définitivement (les acheteurs perdront l’accès) ?`)) await api(`/admin/content/${it.id}?force=true`, { method: 'DELETE' }).catch(fail);
      else if (e.status !== 409) fail(e);
    }
    load();
  }

  function paint() {
    paintBars();
    summary.textContent = `${items.length} élément${items.length > 1 ? 's' : ''} · glissez les cartes pour les réordonner ou les déposer sur une catégorie / un tag`;
    mount(grid, items.length ? items.map(card) : h('div', { class: 'empty', style: { gridColumn: '1/-1' } }, h('strong', {}, 'Aucun contenu'), 'Déposez des fichiers ci-dessus pour commencer.'));
  }

  /* ----- upload par glisser-déposer ----- */
  async function uploadFiles(files) {
    for (const file of files) {
      const row = h('div', { class: 'upload-row' }, h('span', {}, `${file.name} (${bytes(file.size)})`), h('span', {}, 'envoi…'));
      queue.append(row);
      try {
        const form = new FormData();
        form.append('file', file); form.append('title', file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')); form.append('status', 'private');
        const { item } = await api('/admin/content', { method: 'POST', form });
        row.lastChild.replaceWith(h('a', { href: `/admin/editor/${item.id}`, style: { color: 'var(--accent)' } }, 'Brouillon créé → compléter'));
      } catch (e) { row.lastChild.replaceWith(h('span', { style: { color: 'var(--bad)' } }, e.message)); }
    }
    load();
  }
  const fileInput = h('input', { type: 'file', multiple: true, class: 'hidden', accept: 'image/*,video/mp4,video/webm', onchange: (e) => { uploadFiles([...e.target.files]); e.target.value = ''; } });
  const dz = h('div', { class: 'dropzone', tabindex: 0, role: 'button', 'aria-label': 'Ajouter des fichiers', onclick: () => fileInput.click(), onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), fileInput.click()) },
    icon('upload', { size: 26 }), h('div', {}, h('strong', {}, 'Déposez vos fichiers ici'), ' ou cliquez pour parcourir'),
    h('div', { class: 'dim small' }, 'JPEG, PNG, WebP, GIF, MP4, WebM · aperçu flouté généré automatiquement · métadonnées (EXIF/GPS) supprimées'), fileInput, queue);
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  dz.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); dz.classList.add('over'); } });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => { if (hasFiles(e)) { e.preventDefault(); dz.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); } });

  const search = h('input', { type: 'search', placeholder: 'Rechercher un titre…', 'aria-label': 'Rechercher', oninput: debounce((e) => { f.q = e.target.value; load(); }) });
  const statusSel = h('select', { 'aria-label': 'Statut', onchange: (e) => { f.status = e.target.value; load(); } }, [['', 'Tous les statuts'], ['published', 'Publiés'], ['private', 'Privés']].map(([v, l]) => h('option', { value: v }, l)));

  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Galerie'), h('p', { class: 'muted' }, 'Gérez votre catalogue : classez, ordonnez, publiez.')), h('a', { class: 'btn primary', href: '/admin/editor' }, icon('upload', { size: 16 }), 'Nouvelle mise en ligne')),
    dz,
    h('div', { class: 'filters' }, h('div', { class: 'filter-row' }, search, statusSel), catBar, tagBar),
    summary, grid);
  await load();
}
