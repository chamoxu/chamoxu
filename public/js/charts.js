/* Graphiques SVG maison. Règles : marques fines, grille discrète, une seule échelle (jamais de double axe),
   info-bulle au survol, légende dès 2 séries, vue « tableau » accessible. Couleurs validées sur fond sombre. */
import { h, s, mount } from './lib.js';

export const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)'];

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

/** Tooltip HTML positionné dans le conteneur .chart. */
function tooltip(wrap) {
  const tip = h('div', { class: 'chart-tip', hidden: true });
  wrap.append(tip);
  return {
    show(x, y, title, rows) {
      mount(tip, h('div', { class: 't-title' }, title), ...rows.map((r) => h('div', { class: 't-row' }, h('i', { style: { background: r.color } }), `${r.label} : `, h('strong', {}, r.value))));
      tip.hidden = false; tip.style.left = `${x}px`; tip.style.top = `${y}px`;
    },
    hide() { tip.hidden = true; },
  };
}

/**
 * Courbes/aires temporelles.
 * data : [{date:'YYYY-MM-DD', ...}], series : [{key,label,color,format?}], area : remplissage pour la 1re série.
 */
export function lineChart({ data, series, area = true, height = 240, format = (v) => String(v), title }) {
  const W = 760, H = height, m = { t: 12, r: series.length > 1 ? 52 : 14, b: 26, l: 44 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const max = niceMax(Math.max(0, ...data.flatMap((d) => series.map((se) => d[se.key] || 0))));
  const x = (i) => m.l + (data.length <= 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  const y = (v) => m.t + ih - (v / max) * ih;

  const wrap = h('div', { class: 'chart' });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': title || 'Graphique' });
  const grid = s('g', { class: 'grid' });
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i, yy = y(v);
    grid.append(s('line', { x1: m.l, x2: W - m.r, y1: yy, y2: yy }), s('text', { x: m.l - 8, y: yy + 4, 'text-anchor': 'end' }, format(v)));
  }
  svg.append(grid);
  const step = Math.max(1, Math.ceil(data.length / 7));
  data.forEach((d, i) => { if (i % step === 0 || i === data.length - 1) svg.append(s('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, d.date.slice(8) + '/' + d.date.slice(5, 7))); });

  series.forEach((se, si) => {
    const pts = data.map((d, i) => [x(i), y(d[se.key] || 0)]);
    const path = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
    if (area && si === 0) {
      svg.append(s('defs', {}, s('linearGradient', { id: 'ga' + si, x1: 0, x2: 0, y1: 0, y2: 1 }, s('stop', { offset: '0%', 'stop-color': se.color, 'stop-opacity': '.32' }), s('stop', { offset: '100%', 'stop-color': se.color, 'stop-opacity': '0' }))));
      svg.append(s('path', { d: `${path}L${pts.at(-1)[0]},${y(0)}L${pts[0][0]},${y(0)}Z`, fill: `url(#ga${si})` }));
    }
    svg.append(s('path', { d: path, fill: 'none', stroke: se.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    // libellé direct à l'extrémité droite pour les séries multiples
    if (series.length > 1 && pts.length) svg.append(s('text', { x: pts.at(-1)[0] + 8, y: pts.at(-1)[1] + 4, style: { fill: 'var(--text)' } }, se.label));
  });

  const cross = s('line', { y1: m.t, y2: m.t + ih, stroke: 'var(--border-strong)', 'stroke-width': 1, opacity: 0 });
  const dots = series.map((se) => s('circle', { r: 4.5, fill: se.color, stroke: 'var(--surface-1)', 'stroke-width': 2, opacity: 0 }));
  svg.append(cross, ...dots);
  const tip = tooltip(wrap);
  const hit = s('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' });
  const move = (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(data.length - 1, Math.round(((px - m.l) / iw) * (data.length - 1))));
    const d = data[i];
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('opacity', 1);
    dots.forEach((dot, k) => { dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(d[series[k].key] || 0)); dot.setAttribute('opacity', 1); });
    const topY = Math.min(...series.map((se) => y(d[se.key] || 0)));
    tip.show((x(i) / W) * r.width, (topY / H) * r.height, new Date(d.date + 'T00:00:00Z').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }),
      series.map((se) => ({ color: se.color, label: se.label, value: (se.format || format)(d[se.key] || 0) })));
  };
  const leave = () => { cross.setAttribute('opacity', 0); dots.forEach((d) => d.setAttribute('opacity', 0)); tip.hide(); };
  hit.addEventListener('pointermove', move); hit.addEventListener('pointerleave', leave);
  svg.append(hit);
  wrap.append(svg);
  return withTable(wrap, { title, columns: [{ label: 'Date', get: (d) => d.date }, ...series.map((se) => ({ label: se.label, get: (d) => (se.format || format)(d[se.key] || 0), num: true }))], rows: data });
}

/** Barres horizontales (identité + magnitude), ancrées à la ligne de base, avec valeur affichée. */
export function hBars({ rows, label = (r) => r.name, value = (r) => r.value, fmt = (v) => String(v), color = SERIES[0], max, title }) {
  const top = max ?? Math.max(1, ...rows.map(value));
  if (!rows.length) return h('p', { class: 'dim small' }, 'Aucune donnée sur la période.');
  const list = h('div', { class: 'hbars', role: 'list', 'aria-label': title || '' },
    rows.map((r) => {
      const v = value(r);
      const fill = h('div', { class: 'fill', title: `${label(r)} : ${fmt(v)}` });
      fill.style.width = `${(v / top) * 100}%`;
      fill.style.background = r.color || color;
      return h('div', { class: 'hbar', role: 'listitem' }, h('div', { class: 'name', title: label(r) }, label(r)), h('div', { class: 'track' }, fill), h('div', { class: 'val' }, fmt(v)));
    }));
  return list;
}

/** Ajoute un bouton « Voir en tableau » (alternative accessible au graphique). */
function withTable(chartEl, { title, columns, rows }) {
  const box = h('div', {});
  const table = h('div', { class: 'table-wrap hidden' }, h('table', {},
    h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'num' : '' }, c.label)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, columns.map((c) => h('td', { class: c.num ? 'num' : '' }, c.get(r))))))));
  const btn = h('button', { class: 'btn ghost sm', type: 'button', 'aria-pressed': 'false', onclick: () => {
    const showT = table.classList.toggle('hidden') === false;
    chartEl.classList.toggle('hidden', showT);
    btn.textContent = showT ? 'Voir le graphique' : 'Voir en tableau';
    btn.setAttribute('aria-pressed', String(showT));
  } }, 'Voir en tableau');
  box.append(chartEl, h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '.25rem' } }, btn), table);
  return box;
}

export function legend(items) {
  return h('div', { class: 'legend' }, items.map((it) => h('span', {}, h('i', { style: { background: it.color } }), it.label)));
}
