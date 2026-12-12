// Month calendar for picking a day. Each day shows its Charge as a coloured dot
// with the number, so good and bad days stand out before you open one.
// Pure HTML + one bind function: no DOM state is kept between renders.
import { esc } from './charts.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad = (n) => String(n).padStart(2, '0');
export const monthOf = (day) => day.slice(0, 7);
export function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** The days of `month` ('YYYY-MM') in Monday-first weeks; days outside the month are null. */
export function monthGrid(month) {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${pad(i + 1)}`)];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

/**
 * month: 'YYYY-MM' shown; selected, today: day keys;
 * info(day) → { score: number|null, tone: string, label: string } for days up to today.
 * earliest: first month with data (the ‹ button stops there).
 */
export function calendarHTML({ month, selected, today, info, earliest, latest = true }) {
  const title = new Date(`${month}-01T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const rows = monthGrid(month).map((week) => `<tr>${week.map((d) => {
    if (!d) return '<td></td>';
    const future = d > today;
    const x = future ? null : info(d);
    const has = x && Number.isFinite(x.score);
    const n = Number(d.slice(8));
    const name = new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    const aria = `${name}${future ? ', in the future' : has ? `, Charge ${Math.round(x.score)}, ${x.label}` : ', no Charge'}`;
    return `<td><button type="button" class="cal-day${d === selected ? ' on' : ''}${d === today ? ' today' : ''}${has ? '' : ' no-score'}" data-day="${d}" ${future ? 'disabled' : ''} aria-label="${esc(aria)}" ${d === selected ? 'aria-current="date"' : ''} tabindex="${d === selected ? 0 : -1}">
      <span class="cal-n">${n}</span>${has ? `<span class="cal-score t-${esc(x.tone)}">${Math.round(x.score)}</span>` : '<span class="cal-score none">·</span>'}</button></td>`;
  }).join('')}</tr>`).join('');
  return `<div class="cal-head"><button type="button" class="icon-btn" data-month="${shiftMonth(month, -1)}" aria-label="Previous month" ${earliest && month <= earliest ? 'disabled' : ''}>‹</button>
    <b>${esc(title)}</b>
    <button type="button" class="icon-btn" data-month="${shiftMonth(month, 1)}" aria-label="Next month" ${month >= monthOf(today) ? 'disabled' : ''}>›</button></div>
    <table class="cal-grid" role="grid"><thead><tr>${WEEKDAYS.map((w) => `<th scope="col" abbr="${w}">${w[0]}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
    <div class="cal-foot"><span class="fine">Number = that day's Charge</span>${latest ? '' : '<button type="button" class="btn btn-sm" data-latest>Back to latest</button>'}</div>`;
}

/** Arrow keys move between days: left and right by one, up and down by a week. */
export function bindCalendarKeys(el) {
  el.addEventListener('keydown', (e) => {
    const b = e.target.closest?.('.cal-day');
    if (!b) return;
    const all = [...el.querySelectorAll('.cal-day:not([disabled])')];
    const i = all.indexOf(b);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step == null) return;
    e.preventDefault();
    const next = all[Math.max(0, Math.min(all.length - 1, i + step))];
    if (next) { b.tabIndex = -1; next.tabIndex = 0; next.focus(); }
  });
}
