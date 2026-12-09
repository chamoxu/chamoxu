import { h, mount, clear, get, post, state, on, wsSend, timeFmt, refreshUnread, fail, debounce } from '../lib.js';

/** Messagerie temps réel. Même écran pour l'admin (liste d'acheteurs) et l'acheteur (fil unique avec le support). */
export async function messages(root, { query }) {
  const isAdmin = state.user.role === 'admin';
  document.title = 'Messages — Chamoxu';
  let convs = (await get('/messages/conversations')).conversations;
  let current = isAdmin ? Number(query.get('user')) || convs[0]?.user_id || null : convs[0].user_id;
  let peerName = '', oldest = null, typingTimer;
  const list = h('div', { class: 'convs' });
  const msgs = h('div', { class: 'msgs', role: 'log', 'aria-live': 'polite' });
  const typing = h('div', { class: 'typing', 'aria-live': 'polite' });
  const head = h('div', { class: 'thread-head' });
  const ta = h('textarea', { rows: 1, placeholder: 'Écrire un message… (Entrée pour envoyer)', 'aria-label': 'Message', maxlength: 4000 });
  const send = h('button', { class: 'btn primary', type: 'button' }, 'Envoyer');

  const bubble = (m) => h('div', { class: `msg ${m.sender_id === state.user.id ? 'mine' : ''}`, dataset: { id: m.id } }, m.body, h('span', { class: 'time' }, timeFmt(m.created_at), m.sender_id === state.user.id && m.read_at ? ' · lu' : ''));
  const sep = (ms) => h('div', { class: 'day-sep' }, new Date(ms).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }));
  let lastDay = '';
  const addMsg = (m) => {
    const day = new Date(m.created_at).toDateString();
    if (day !== lastDay) { msgs.append(sep(m.created_at)); lastDay = day; }
    if (!msgs.querySelector(`[data-id="${m.id}"]`)) msgs.append(bubble(m));
    msgs.scrollTop = msgs.scrollHeight;
  };

  function paintList() {
    if (!isAdmin) return;
    mount(list, convs.length === 0 ? h('div', { class: 'empty' }, 'Aucune conversation') : convs.map((c) =>
      h('button', { class: `conv ${c.user_id === current ? 'on' : ''}`, onclick: () => open(c.user_id) },
        h('div', { class: 'top' }, h('span', {}, c.display_name), c.unread > 0 && h('span', { class: 'badge-dot' }, c.unread)),
        h('div', { class: 'last' }, c.last_body || '—'))));
  }

  async function open(userId) {
    current = userId; lastDay = '';
    if (isAdmin) history.replaceState({}, '', `/admin/messages?user=${userId}`);
    paintList();
    clear(msgs);
    if (!userId) return mount(head, h('strong', {}, 'Sélectionnez une conversation'));
    const d = await get(`/messages/${userId}`);
    peerName = d.peer.display_name;
    mount(head, h('strong', {}, peerName), isAdmin ? h('span', { class: 'dim small' }, convs.find((c) => c.user_id === userId)?.email || '') : h('span', { class: 'dim small' }, 'Réponse généralement rapide'));
    d.messages.forEach(addMsg);
    if (!d.messages.length) msgs.append(h('div', { class: 'day-sep' }, 'Démarrez la conversation'));
    await markRead();
    ta.focus();
  }

  async function markRead() {
    if (!current) return;
    await post(`/messages/${current}/read`).catch(() => {});
    const c = convs.find((x) => x.user_id === current);
    if (c) c.unread = 0;
    paintList();
    refreshUnread();
  }

  async function submit() {
    const body = ta.value.trim();
    if (!body || !current) return;
    send.disabled = true;
    try {
      const r = await post('/messages', { body, ...(isAdmin ? { to: current } : {}) });
      ta.value = ''; ta.style.height = '';
      msgs.querySelector('.day-sep:last-child')?.textContent === 'Démarrez la conversation' && msgs.lastChild.remove();
      addMsg(r.message); // l'écho WebSocket est dédupliqué par id
      bumpConv(r.message);
    } catch (e) { fail(e); } finally { send.disabled = false; ta.focus(); }
  }
  function bumpConv(m) {
    const peer = m.sender_id === state.user.id ? m.recipient_id : m.sender_id;
    let c = convs.find((x) => x.user_id === peer);
    if (!c && isAdmin) { get('/messages/conversations').then((d) => { convs = d.conversations; paintList(); }); return; }
    if (c) { c.last_body = m.body; c.last_at = m.created_at; convs = [c, ...convs.filter((x) => x !== c)]; }
    paintList();
  }

  send.onclick = submit;
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  const notifyTyping = debounce(() => current && wsSend({ type: 'typing', to: current }), 150);
  ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(140, ta.scrollHeight) + 'px'; notifyTyping(); });

  const offs = [
    on('ws:message', async ({ message: m }) => {
      const peer = m.sender_id === state.user.id ? m.recipient_id : m.sender_id;
      bumpConv(m);
      if (peer === current) {
        addMsg(m);
        if (m.recipient_id === state.user.id) { await markRead(); }
      } else if (m.recipient_id === state.user.id) {
        const c = convs.find((x) => x.user_id === peer); if (c) c.unread++; paintList();
      }
    }),
    on('ws:typing', ({ from }) => {
      if (from !== current) return;
      typing.textContent = `${peerName || 'Votre interlocuteur'} écrit…`;
      clearTimeout(typingTimer); typingTimer = setTimeout(() => (typing.textContent = ''), 2500);
    }),
    on('ws:read', () => msgs.querySelectorAll('.msg.mine .time').forEach((t) => { if (!t.textContent.includes('lu')) t.textContent += ' · lu'; })),
  ];

  mount(root,
    h('div', { class: 'page-head' }, h('h1', {}, 'Messagerie'), h('p', { class: 'muted' }, isAdmin ? 'Discutez des demandes sur-mesure avec vos acheteurs.' : 'Discutez directement avec le support.')),
    h('div', { class: `chat ${isAdmin ? '' : 'single'}` },
      isAdmin && list,
      h('div', { class: 'thread' }, head, msgs, h('div', {}, typing, h('div', { class: 'composer' }, ta, send)))));
  paintList();
  await open(current);
  return { cleanup: () => offs.forEach((f) => f()) };
}
