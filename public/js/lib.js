/* Utilitaires front : DOM sûr (jamais d'innerHTML), API, formats, toasts, temps réel. */
const SVGNS = 'http://www.w3.org/2000/svg';

function applyProps(el, props) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v); // CSSOM : compatible CSP
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export const h = (tag, props, ...children) => { const el = document.createElement(tag); applyProps(el, props); return append(el, children); };
export const s = (tag, props, ...children) => { const el = document.createElementNS(SVGNS, tag); applyProps(el, props); return append(el, children); };
export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };
export const mount = (el, ...children) => append(clear(el), children);

/* ---------- API ---------- */
export class ApiError extends Error { constructor(m, status, data) { super(m); this.status = status; this.data = data; } }
export async function api(path, { method = 'GET', json, form } = {}) {
  const headers = { 'X-Requested-With': 'chamoxu' };
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  else if (form) body = form;
  const res = await fetch('/api' + path, { method, headers, body, credentials: 'same-origin' });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) throw new ApiError(data.error || `Erreur ${res.status}`, res.status, data);
  return data;
}
export const get = (p) => api(p);
export const post = (p, json = {}) => api(p, { method: 'POST', json });

/* ---------- formats ---------- */
export const money = (cents, cur = state.shop?.currency || 'eur') =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: cur.toUpperCase(), minimumFractionDigits: cents % 100 ? 2 : 0 }).format((cents || 0) / 100);
export const dateFmt = (ms) => (ms ? new Date(ms).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const dateTime = (ms) => new Date(ms).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const timeFmt = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
export const num = (n) => new Intl.NumberFormat('fr-FR').format(n || 0);
export const pct = (x, d = 1) => `${(x * 100).toFixed(d).replace('.', ',')} %`;
export const bytes = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} Mo` : `${Math.round(n / 1e3)} Ko`);
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ---------- état global ---------- */
export const state = { user: null, shop: null, unread: 0 };
export const bus = new EventTarget();
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
export const on = (type, fn) => { const f = (e) => fn(e.detail); bus.addEventListener(type, f); return () => bus.removeEventListener(type, f); };

export async function refreshMe() {
  const d = await get('/auth/me');
  state.user = d.user; state.shop = d.shop;
  if (state.user) { connectWs(); refreshUnread(); } else disconnectWs();
  emit('auth');
  return d;
}
export async function refreshUnread() {
  if (!state.user) return;
  try { state.unread = (await get('/messages/unread')).unread; emit('unread'); } catch {}
}

/* ---------- toasts ---------- */
export function toast(msg, kind = '') {
  const el = h('div', { class: `toast ${kind}`, role: 'status' }, msg);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3500);
}
export const fail = (e) => toast(e?.message || 'Erreur', 'err');

/* ---------- WebSocket (reconnexion exponentielle) ---------- */
let ws, wsTimer, wsDelay = 1000, wsWanted = false;
export function connectWs() {
  wsWanted = true;
  if (ws && ws.readyState <= 1) return;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { wsDelay = 1000; emit('ws:open'); };
  ws.onmessage = (e) => { try { const m = JSON.parse(e.data); emit('ws:' + m.type, m); } catch {} };
  ws.onclose = () => { if (wsWanted) { clearTimeout(wsTimer); wsTimer = setTimeout(connectWs, wsDelay); wsDelay = Math.min(wsDelay * 2, 30000); } };
}
export function disconnectWs() { wsWanted = false; clearTimeout(wsTimer); ws?.close(); }
export const wsSend = (obj) => ws?.readyState === 1 && ws.send(JSON.stringify(obj));

/* ---------- icônes (SVG inline) ---------- */
const ICONS = {
  image: 'M4 5h16v14H4zM4 16l4-4 3 3 4-5 5 6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  upload: 'M12 16V4m0 0L8 8m4-4 4 4M5 20h14',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  chart: 'M4 20V10m6 10V4m6 16v-7m4 7H2',
  chat: 'M4 5h16v11H9l-5 4z',
  insight: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  download: 'M12 4v12m0 0 4-4m-4 4-4-4M5 20h14',
  check: 'M5 12l5 5 9-10',
  x: 'M6 6l12 12M18 6L6 18',
  drag: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  video: 'M4 6h11v12H4zM15 10l5-3v10l-5-3',
  logo: 'M7 17V7h10',
};
export function icon(name, { size, stroke = 2 } = {}) {
  const el = s('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': stroke, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', ...(size ? { width: size, height: size } : {}) },
    s('path', { d: ICONS[name] || ICONS.image }));
  return el;
}

export function statusPill(status) {
  const map = {
    pending: ['En attente', 'warn'], quoted: ['Devis envoyé', 'info'], paid: ['Payée', 'ok'], delivered: ['Livrée', 'ok'], declined: ['Refusée', 'bad'],
    canceled: ['Annulée', 'plain'], failed: ['Échec', 'bad'], active: ['Actif', 'ok'], expired: ['Expiré', 'bad'], none: ['Aucun', 'plain'],
    published: ['Publié', 'ok'], private: ['Privé', 'plain'],
  };
  const [label, kind] = map[status] || [status, 'plain'];
  const mark = { ok: '●', warn: '◐', bad: '✕', info: '◆', plain: '○' }[kind]; // icône + libellé : jamais la couleur seule
  return h('span', { class: `pill ${kind}` }, mark, ' ', label);
}

export function mediaThumb(item) {
  return h('div', { class: 'thumb' },
    item.preview_url
      ? h('img', { src: item.preview_url, alt: item.title, loading: 'lazy', draggable: 'false' })
      : h('div', { class: 'ph' }, icon(item.media === 'Vidéo' ? 'video' : 'image')));
}
