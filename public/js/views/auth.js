import { h, mount, post, refreshMe, state } from '../lib.js';

export async function authView(root, { params, query, navigate }) {
  let mode = params[0];
  const next = query.get('next');
  const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
  if (state.user) return navigate(safeNext, { replace: true });
  document.title = (mode === 'login' ? 'Connexion' : 'Créer un compte') + ' — Chamoxu';
  const err = h('div', { class: 'err', role: 'alert' });

  const form = h('form', { class: 'stack', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    const fd = Object.fromEntries(new FormData(e.target));
    btn.disabled = true;
    try {
      await post(mode === 'login' ? '/auth/login' : '/auth/register', fd);
      await refreshMe();
      navigate(state.user.role === 'admin' && safeNext === '/' ? '/admin' : safeNext, { replace: true });
    } catch (ex) { err.textContent = ex.message; } finally { btn.disabled = false; }
  } },
    mode === 'register' && h('label', { class: 'field' }, 'Nom affiché', h('input', { name: 'display_name', required: true, minlength: 2, maxlength: 60, autocomplete: 'nickname' })),
    h('label', { class: 'field' }, 'Email', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'email' })),
    h('label', { class: 'field' }, 'Mot de passe', h('input', { name: 'password', type: 'password', required: true, minlength: mode === 'register' ? 10 : 1, autocomplete: mode === 'login' ? 'current-password' : 'new-password' }),
      mode === 'register' && h('span', { class: 'hint' }, '10 caractères minimum')),
    err,
    h('button', { class: 'btn primary block', type: 'submit' }, mode === 'login' ? 'Se connecter' : 'Créer mon compte'));
  const btn = form.querySelector('button[type=submit]');

  mount(root, h('div', { class: 'auth-wrap' }, h('div', { class: 'card auth-card' },
    h('h2', {}, mode === 'login' ? 'Bon retour' : 'Créer un compte'),
    form,
    h('p', { class: 'muted small' }, mode === 'login' ? 'Pas encore de compte ? ' : 'Déjà inscrit ? ',
      h('a', { href: `/${mode === 'login' ? 'register' : 'login'}${next ? `?next=${encodeURIComponent(next)}` : ''}`, style: { color: 'var(--accent)' } }, mode === 'login' ? 'Créer un compte' : 'Se connecter')))));
  root.parentElement && root.classList.remove('page');
}
