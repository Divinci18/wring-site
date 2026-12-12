// Hand-rolled SVG charts: multi-series line with crosshair tooltip, sparkline,
// charge ring, dot-plot rows and an agreement heatmap. No dependencies.

import { fmt, fromKey, isNum } from '../core/util.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const shortDate = (k) => fromKey(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
export const longDate = (k) => fromKey(k).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

function niceTicks(lo, hi, count = 4) {
  if (lo === hi) { lo -= 1; hi += 1; }
  const span = hi - lo;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

export function legend(series) {
  if (series.length < 2) return '';
  return `<div class="legend">${series.map((s) => `<span class="legend-item${s.muted ? ' muted' : ''}"><i class="swatch ${s.dash ? 'swatch-dash' : ''}" style="--c:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;
}

/**
 * Multi-series line chart.
 * opts: { dates: string[], series: [{ id, label, color, values: {date: y}, dash?, width?, muted? }],
 *         height, dp, unit, yMin?, yMax?, onSelect?(date), selected?: date, band?: [lo, hi] }
 * Muted (greyed-out) series are drawn underneath the others.
 */
export function lineChart(container, opts) {
  const draw = () => {
    const W = Math.max(280, container.clientWidth);
    const H = opts.height ?? 220;
    // Name each line at its right-hand end, so colour isn't the only key
    // (wide charts with two or more lines; the legend stays as well).
    const named = opts.series.filter((x) => x.label && opts.dates.some((d) => isNum(x.values[d])));
    const endLabels = opts.endLabels !== false && named.length >= 2 && W >= 520;
    const labelW = endLabels ? Math.min(132, 26 + 6.6 * Math.max(...named.map((x) => (x.short ?? x.label).length))) : 0;
    const m = { t: 12, r: 16 + labelW, b: 26, l: 40 };
    const dates = opts.dates;
    const series = [...opts.series.filter((s) => s.muted), ...opts.series.filter((s) => !s.muted)];
    const all = series.flatMap((s) => dates.map((d) => s.values[d]).filter(isNum));
    if (!all.length) {
      container.innerHTML = '<div class="empty">No data for this range</div>';
      return;
    }
    let lo = opts.yMin ?? Math.min(...all);
    let hi = opts.yMax ?? Math.max(...all);
    const pad = (hi - lo) * 0.08 || 1;
    if (opts.yMin == null) lo -= pad;
    if (opts.yMax == null) hi += pad;
    const ticks = niceTicks(lo, hi);
    lo = Math.min(lo, ticks[0]);
    hi = Math.max(hi, ticks.at(-1));
    const x = (i) => m.l + (dates.length === 1 ? (W - m.l - m.r) / 2 : (i / (dates.length - 1)) * (W - m.l - m.r));
    const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);

    const xEvery = Math.ceil(dates.length / Math.max(2, Math.floor((W - m.l - m.r) / 70)));
    const grid = ticks.map((t) => `<line class="gl" x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/><text class="tick" x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${fmt(t, Math.abs(t) < 10 && t % 1 ? 1 : 0)}</text>`).join('');
    const xl = dates.map((d, i) => (i % xEvery === 0 || i === dates.length - 1) && (i === dates.length - 1 || dates.length - 1 - i >= xEvery * 0.6) ? `<text class="tick" x="${x(i)}" y="${H - 6}" text-anchor="middle">${shortDate(d)}</text>` : '').join('');
    const band = opts.band ? `<rect class="band" x="${m.l}" width="${W - m.l - m.r}" y="${y(opts.band[1])}" height="${Math.max(0, y(opts.band[0]) - y(opts.band[1]))}"/>` : '';

    const paths = series.map((s) => {
      let d = '', pen = false;
      const dots = [];
      dates.forEach((k, i) => {
        const v = s.values[k];
        if (!isNum(v)) { pen = false; return; }
        d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        const prevGap = i === 0 || !isNum(s.values[dates[i - 1]]);
        const nextGap = i === dates.length - 1 || !isNum(s.values[dates[i + 1]]);
        if (prevGap && nextGap) dots.push(`<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="${s.color}"/>`);
        pen = true;
      });
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 2}" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? 'stroke-dasharray="5 4"' : ''}/>${dots.join('')}`;
    }).join('');

    // end-of-line labels, nudged apart so they never overlap
    let ends = '';
    if (endLabels) {
      const items = series.map((s) => {
        const i = dates.map((d) => s.values[d]).findLastIndex(isNum);
        return i < 0 ? null : { s, x: x(i), y: y(s.values[dates[i]]) };
      }).filter(Boolean).sort((a, b) => a.y - b.y);
      for (let k = 1; k < items.length; k++) items[k].y = Math.max(items[k].y, items[k - 1].y + 14);
      const over = items.length ? items.at(-1).y - (H - m.b) : 0;
      if (over > 0) items.forEach((it) => (it.y -= over));
      ends = items.map((it) => {
        const name = it.s.short ?? it.s.label;
        const text = name.length > 16 ? name.slice(0, 15) + '…' : name;
        // a short swatch in the series' colour, then the name in readable ink
        const x0 = W - m.r + 6;
        return `<g class="end-label${it.s.muted ? ' muted' : ''}"><line x1="${x0}" x2="${x0 + 12}" y1="${it.y.toFixed(1)}" y2="${it.y.toFixed(1)}" stroke="${it.s.color}" stroke-width="3" stroke-linecap="round"${it.s.dash ? ' stroke-dasharray="3 3"' : ''}/><text x="${x0 + 17}" y="${(it.y + 4).toFixed(1)}">${esc(text)}</text></g>`;
      }).join('');
    }

    const selIdx = opts.selected ? dates.indexOf(opts.selected) : -1;
    const sel = selIdx >= 0 ? `<line class="selected" x1="${x(selIdx)}" x2="${x(selIdx)}" y1="${m.t}" y2="${H - m.b}"/>` : '';

    const kbHelp = `${opts.label || 'Chart'}. Use the left and right arrow keys to read each day${opts.onSelect ? '; Enter selects the day' : ''}.`;
    container.innerHTML = `<div class="chart-wrap" tabindex="0" aria-label="${esc(kbHelp)}"><span class="sr" aria-live="polite"></span><svg width="${W}" height="${H}" role="img" aria-label="${esc(opts.label || 'chart')}">${band}${grid}<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>${xl}${sel}${paths}${ends}<g class="hover"></g><rect class="hit" x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent"/></svg><div class="tooltip" hidden></div></div>`;

    const svg = container.querySelector('svg');
    const hover = svg.querySelector('.hover');
    const tip = container.querySelector('.tooltip');
    const idxAt = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ev.clientX - r.left;
      return Math.max(0, Math.min(dates.length - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (dates.length - 1))));
    };
    const hit = svg.querySelector('.hit');
    const live = container.querySelector('[aria-live]');
    const show = (i, speak = false) => {
      const k = dates[i];
      hover.innerHTML = `<line class="crosshair" x1="${x(i)}" x2="${x(i)}" y1="${m.t}" y2="${H - m.b}"/>` + series.map((s) => (isNum(s.values[k]) ? `<circle cx="${x(i)}" cy="${y(s.values[k])}" r="4.5" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>` : '')).join('');
      const rows = opts.series.map((s) => `<div class="tt-row${s.muted ? ' muted' : ''}"><i class="swatch" style="--c:${s.color}"></i><span>${esc(s.label)}</span><b>${isNum(s.values[k]) ? fmt(s.values[k], opts.dp ?? 0) + (opts.unit ? ` ${esc(opts.unit)}` : '') : '—'}</b></div>`).join('');
      tip.innerHTML = `<div class="tt-date">${longDate(k)}</div>${rows}${opts.tooltipExtra ? opts.tooltipExtra(k) : ''}`;
      tip.hidden = false;
      const left = x(i) + 14 + tip.offsetWidth > W ? x(i) - 14 - tip.offsetWidth : x(i) + 14;
      tip.style.left = `${left}px`;
      tip.style.top = `${m.t}px`;
      if (speak) live.textContent = `${longDate(k)}: ` + opts.series.map((s) => `${s.label} ${isNum(s.values[k]) ? fmt(s.values[k], opts.dp ?? 0) + (opts.unit ? ` ${opts.unit}` : '') : 'no data'}`).join(', ');
    };
    hit.addEventListener('pointermove', (ev) => show(idxAt(ev)));
    hit.addEventListener('pointerleave', () => { hover.innerHTML = ''; tip.hidden = true; });
    // Keyboard: arrows move day by day, Home/End jump, Enter selects.
    const wrap = container.querySelector('.chart-wrap');
    wrap.addEventListener('keydown', (ev) => {
      const last = dates.length - 1;
      let i = container._ki ?? (selIdx >= 0 ? selIdx : last);
      if (ev.key === 'ArrowLeft') i = Math.max(0, i - 1);
      else if (ev.key === 'ArrowRight') i = Math.min(last, i + 1);
      else if (ev.key === 'Home') i = 0;
      else if (ev.key === 'End') i = last;
      else if (ev.key === 'Enter' && opts.onSelect) { ev.preventDefault(); opts.onSelect(dates[i]); return; }
      else return;
      ev.preventDefault();
      container._ki = i;
      show(i, true);
    });
    wrap.addEventListener('blur', () => { hover.innerHTML = ''; tip.hidden = true; });
    if (opts.onSelect) {
      hit.style.cursor = 'pointer';
      hit.addEventListener('click', (ev) => opts.onSelect(dates[idxAt(ev)]));
    }
  };
  draw();
  const ro = new ResizeObserver(() => { if (Math.abs(container.clientWidth - (container._w || 0)) > 4) { container._w = container.clientWidth; draw(); } });
  ro.observe(container);
  return () => ro.disconnect();
}

export function sparkline(values, { w = 96, h = 28, color = 'var(--ink-2)' } = {}) {
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => isNum(v));
  if (pts.length < 2) return '';
  const lo = Math.min(...pts.map((p) => p[1]));
  const hi = Math.max(...pts.map((p) => p[1]));
  const X = (i) => 2 + (i / (values.length - 1)) * (w - 4);
  const Y = (v) => 3 + (1 - (v - lo) / (hi - lo || 1)) * (h - 6);
  const d = pts.map(([i, v], j) => `${j ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
  const [li, lv] = pts.at(-1);
  return `<svg class="spark" width="${w}" height="${h}" aria-hidden="true"><path d="${d}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="${X(li)}" cy="${Y(lv)}" r="2.5" fill="${color}"/></svg>`;
}

export function ring(score, { size = 168, stroke = 12, tone = 'none', label = '' } = {}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const frac = isNum(score) ? Math.max(0, Math.min(1, score / 100)) : 0;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label)} ${isNum(score) ? Math.round(score) : 'no data'}">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--track)" stroke-width="${stroke}"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--tone-${tone})" stroke-width="${stroke}" stroke-linecap="round"
      stroke-dasharray="${(c * frac).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" class="ring-value">${isNum(score) ? Math.round(score) : '—'}</text>
  </svg>`;
}

/** A 0–100 track with a filled bar (consensus) and coloured dots (each device). */
export function dotRow(value, dots = []) {
  const pos = (v) => `${Math.max(0, Math.min(100, v))}%`;
  return `<div class="dotrow"><div class="dotrow-track"><div class="dotrow-fill" style="width:${isNum(value) ? pos(value) : 0}"></div>${dots
    .filter((d) => isNum(d.value))
    .map((d) => `<span class="dot" style="left:${pos(d.value)};--c:${d.color}" title="${esc(d.label)}: ${Math.round(d.value)}"></span>`)
    .join('')}</div></div>`;
}

/** Heatmap of agreement severity (spread ÷ tolerance) per metric per day. */
export function heatmap(container, { rows, dates, cell, onSelect }) {
  const cw = Math.max(6, Math.min(18, Math.floor((container.clientWidth - 150) / dates.length) - 2));
  const html = `<div class="heat" style="--cw:${cw}px">${rows
    .map((r) => `<div class="heat-row"><span class="heat-label">${esc(r.label)}</span><div class="heat-cells">${dates
      .map((d) => {
        const c = cell(r.id, d);
        if (!c) return '<span class="hc hc-none"></span>';
        const sev = Math.min(1, c.severity / 3);
        return `<span class="hc" data-m="${esc(r.id)}" data-d="${esc(d)}" style="--sev:${sev.toFixed(2)}" title="${esc(c.title)}"></span>`;
      })
      .join('')}</div></div>`)
    .join('')}</div>`;
  container.innerHTML = html;
  if (onSelect) container.querySelectorAll('.hc[data-d]').forEach((el) => el.addEventListener('click', () => onSelect(el.dataset.m, el.dataset.d)));
}
