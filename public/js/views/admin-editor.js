import { h, mount, get, api, money, fail, toast, icon, bytes } from '../lib.js';

const SEO_TITLE_MAX = 70, SEO_DESC_MAX = 170;

export async function editor(root, { params, navigate }) {
  const id = params[0] ? Number(params[0]) : null;
  document.title = (id ? 'Éditer' : 'Mise en ligne') + ' — Admin';
  const existing = id ? (await get(`/admin/content/${id}`)).item : null;
  const { categories, tags } = await get('/admin/content');
  const v = existing || { title: '', description: '', category: '', price_cents: 500, access: 'standard', status: 'private', tags: [], meta_title: '', meta_description: '', slug: '' };
  const err = h('div', { class: 'err', role: 'alert' });
  let fileEl, previewEl;

  const text = (name, label, props = {}, hint) => h('label', { class: 'field' }, label, h('input', { name, value: v[name] ?? '', ...props }), hint && h('span', { class: 'hint' }, hint));
  const metaT = h('input', { name: 'meta_title', value: v.meta_title, maxlength: 200, placeholder: 'Par défaut : le titre' });
  const metaD = h('textarea', { name: 'meta_description', maxlength: 400, rows: 3, placeholder: 'Résumé affiché dans les résultats de recherche' }, v.meta_description);
  const cT = h('div', { class: 'counter' }), cD = h('div', { class: 'counter' });
  const titleIn = h('input', { name: 'title', value: v.title, required: true, maxlength: 140 });
  const descIn = h('textarea', { name: 'description', rows: 6, maxlength: 5000 }, v.description);
  const priceIn = h('input', { name: 'price', type: 'number', min: 0, step: '0.01', value: (v.price_cents / 100).toFixed(2) });
  const accessSel = h('select', { name: 'access' }, [['standard', 'À l’unité (achat)'], ['gold', 'Gold (abonnés)']].map(([k, l]) => h('option', { value: k, selected: v.access === k }, l)));
  const statusSel = h('select', { name: 'status' }, [['private', 'Privé (brouillon)'], ['published', 'Publié']].map(([k, l]) => h('option', { value: k, selected: v.status === k }, l)));
  const catIn = h('input', { name: 'category', value: v.category, list: 'cats', placeholder: 'Non classé' });
  const tagsIn = h('input', { name: 'tags', value: v.tags.join(', '), list: 'tagl', placeholder: 'séparés par des virgules' });
  const slugIn = h('input', { name: 'slug', value: v.slug, placeholder: 'généré depuis le titre', pattern: '[a-z0-9\\-]*' });

  const serpT = h('div', { class: 't' }), serpD = h('div', { class: 'd' }), serpU = h('div', { class: 'u' });
  const side = { img: h('img', { class: 'preview-img', alt: 'Aperçu', hidden: !existing?.preview_url, src: existing?.preview_url || undefined }), price: h('div', { class: 'big-price', style: { fontSize: '1.3rem' } }) };
  const upd = () => {
    cT.textContent = `${metaT.value.length}/${SEO_TITLE_MAX}`; cT.classList.toggle('over', metaT.value.length > SEO_TITLE_MAX);
    cD.textContent = `${metaD.value.length}/${SEO_DESC_MAX}`; cD.classList.toggle('over', metaD.value.length > SEO_DESC_MAX);
    serpT.textContent = (metaT.value || titleIn.value || 'Titre de la page').slice(0, SEO_TITLE_MAX);
    serpD.textContent = (metaD.value || descIn.value || 'La description apparaîtra ici.').replace(/\s+/g, ' ').slice(0, SEO_DESC_MAX);
    serpU.textContent = `${location.host} › c › ${slugIn.value || titleIn.value.toLowerCase().replace(/[^a-z0-9]+/g, '-') || '…'}`;
    side.price.textContent = accessSel.value === 'gold' ? 'Réservé Gold' : Number(priceIn.value) ? money(Math.round(priceIn.value * 100)) : 'Gratuit';
  };
  [metaT, metaD, titleIn, descIn, slugIn, priceIn, accessSel].forEach((el) => el.addEventListener('input', upd));

  const setPreviewFile = (input) => { const f = input.files[0]; if (f) { side.img.src = URL.createObjectURL(f); side.img.hidden = false; } };
  fileEl = h('input', { type: 'file', name: 'file', accept: 'image/*,video/mp4,video/webm', required: !existing });
  previewEl = h('input', { type: 'file', name: 'preview', accept: 'image/*', onchange: (e) => setPreviewFile(e.target) });
  fileEl.addEventListener('change', () => { const f = fileEl.files[0]; if (f && !titleIn.value) titleIn.value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '); if (f?.type.startsWith('image/') && !previewEl.files[0]) { side.img.src = URL.createObjectURL(f); side.img.hidden = false; } upd(); });

  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    if (metaT.value.length > SEO_TITLE_MAX || metaD.value.length > SEO_DESC_MAX) { err.textContent = 'Champs SEO trop longs.'; return; }
    const fd = new FormData(form);
    fd.set('price_cents', String(Math.round(Number(priceIn.value || 0) * 100))); fd.delete('price');
    for (const k of ['file', 'preview']) if (!fd.get(k)?.size) fd.delete(k);
    if (!existing) fd.delete('slug');
    btn.disabled = true; btn.textContent = 'Envoi…';
    try {
      const r = await api(existing ? `/admin/content/${id}` : '/admin/content', { method: existing ? 'PUT' : 'POST', form: fd });
      toast(existing ? 'Modifications enregistrées' : 'Contenu créé', 'ok');
      navigate(existing ? '/admin' : `/admin/editor/${r.item.id}`);
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; btn.textContent = existing ? 'Enregistrer' : 'Mettre en ligne'; }
  } },
    h('datalist', { id: 'cats' }, categories.map((c) => h('option', { value: c.name }))), h('datalist', { id: 'tagl' }, tags.map((t) => h('option', { value: t.name }))),
    h('div', { class: 'card stack' }, h('h3', {}, 'Fichiers'),
      h('label', { class: 'field' }, existing ? `Remplacer le fichier source (actuel : ${existing.source_name}, ${bytes(existing.source_size)})` : 'Fichier source', fileEl, h('span', { class: 'hint' }, 'Jamais exposé publiquement : livré uniquement via des liens éphémères après achat.')),
      h('label', { class: 'field' }, 'Aperçu personnalisé (optionnel)', previewEl, h('span', { class: 'hint' }, 'Par défaut, un aperçu flouté et filigrané est généré automatiquement pour les images.')),
      existing && h('label', { class: 'row small muted' }, h('input', { type: 'checkbox', name: 'regenerate_preview', value: 'true' }), 'Régénérer l’aperçu automatique'),
      existing && h('a', { class: 'btn sm', href: `/api/admin/content/${id}/source`, target: '_blank', rel: 'noopener' }, 'Voir la source (admin)')),
    h('div', { class: 'card stack' }, h('h3', {}, 'Fiche'),
      h('label', { class: 'field' }, 'Titre', titleIn), h('label', { class: 'field' }, 'Description', descIn),
      h('div', { class: 'grid cols-2' }, h('label', { class: 'field' }, 'Catégorie', catIn), h('label', { class: 'field' }, 'Tags', tagsIn))),
    h('div', { class: 'card stack' }, h('h3', {}, 'Prix & accès'),
      h('div', { class: 'grid cols-3' }, h('label', { class: 'field' }, 'Prix (€)', priceIn), h('label', { class: 'field' }, 'Accès', accessSel), h('label', { class: 'field' }, 'Statut', statusSel)),
      h('p', { class: 'dim small' }, 'Gold : inclus dans l’abonnement, non vendu à l’unité. Un prix de 0 € rend le contenu gratuit (compte requis).')),
    h('div', { class: 'card stack' }, h('h3', {}, 'SEO'),
      h('label', { class: 'field' }, 'Titre SEO', metaT, cT), h('label', { class: 'field' }, 'Meta description', metaD, cD),
      existing && h('label', { class: 'field' }, 'Slug (URL)', slugIn)),
    err,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit', id: 'save' }, existing ? 'Enregistrer' : 'Mettre en ligne'), h('a', { class: 'btn ghost', href: '/admin' }, 'Annuler')));
  const btn = form.querySelector('#save');

  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, existing ? 'Éditer le contenu' : 'Mise en ligne'), h('p', { class: 'muted' }, 'Upload, prix, description optimisée pour le référencement et accès.'))),
    h('div', { class: 'editor' }, form,
      h('div', { class: 'side' },
        h('div', { class: 'card stack' }, h('h3', {}, 'Aperçu public'), side.img, h('div', { class: 'dim small' }, 'Ce que verront les visiteurs avant achat.'), side.price),
        h('div', { class: 'card stack' }, h('h3', {}, 'Résultat Google'), h('div', { class: 'serp' }, serpU, serpT, serpD)))));
  upd();
}
