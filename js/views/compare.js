// Compare: agreement between devices for one metric, calibration, probation panels and the agreement map.
import { SOURCES, SOURCE_IDS, METRICS, METRIC_IDS } from '../core/model.js';
import { compareAll, compareMetric, STATUS } from '../core/fusion.js';
import { describe, evidence, PROBATION, WEEKDAYS } from '../core/probation.js';
import { fmt, isNum, addDays } from '../core/util.js';
import { heatmap, legend, esc, longDate } from '../ui/charts.js';
import { MODE_TEXT, MUTED, STATUS_TEXT, WEEK_ORDER, adjToggle, chartIn, chartTable, chip, dayShiftWarnings, dayStatus, diffVsFocus, dimmed, downWeighted, dpFor, dwText, focusName, probChip, probNow, range, render, seriesFor, setHeader, showAdj, signed, srcAttr, srcChip, srcColor, state, unit, val } from './shared.js';

// ------------------------------------------------------------------ COMPARE
function calibrationLine(cmp) {
  const c = cmp.calibration;
  if (!c?.ref || !Object.keys(c.adj || {}).length) return '';
  const meta = METRICS[cmp.metric];
  const parts = Object.entries(c.adj).map(([s, a]) => `${SOURCES[s].name} ${a.type === 'scale' ? `×${a.value.toFixed(2)}` : `${signed(a.value, dpFor(meta, a.value))} ${esc(meta.unit)}`} (${a.n} days)`);
  return `<p class="fine">Calibration: ${esc(SOURCES[c.ref].name)} is the reference for this metric. Steady differences found: ${parts.join(' · ')}. The consensus line uses the calibrated values; the device lines show the raw readings. Turn this off on the Formula page.</p>`;
}

function shiftNote(m) {
  if (m !== 'sleep_total' && !m.startsWith('sleep_')) return '';
  return dayShiftWarnings().map((w) => `<div class="callout warn">${chip('warning', 'Possible date mismatch')} ${esc(w.text)}</div>`).join('');
}

export function viewCompare(root) {
  const F = state.focus;
  setHeader('Compare devices', F ? `Every device measured against ${focusName()}` : 'Where your devices agree, where they don’t, and who is off');
  const dates = range();
  const all = compareAll(state.consensus, dates);
  if (!all.length) {
    root.innerHTML = '<div class="card empty">Connect at least two devices to compare them.</div>';
    return;
  }
  const available = METRIC_IDS.filter((m) => dates.some((d) => state.consensus.days[d]?.[m]));
  if (!available.includes(state.metric)) state.metric = available[0];
  const m = state.metric;
  const meta = METRICS[m];
  const cmp = compareMetric(state.consensus, m, dates);
  const series = [
    ...SOURCE_IDS.filter((s) => dates.some((d) => isNum(state.datasets[s]?.days?.[d]?.[m]))).map((s) => seriesFor(s, { id: s, label: SOURCES[s].name, color: srcColor(s), width: s === F ? 2.5 : 2, values: Object.fromEntries(dates.map((d) => [d, state.datasets[s].days[d]?.[m]])) })),
    { id: 'fused', label: 'Consensus', color: F ? MUTED : 'var(--src-fused)', dash: true, muted: !!F, values: Object.fromEntries(dates.map((d) => [d, state.consensus.days[d]?.[m]?.value])) },
  ];
  if (showAdj()) series.push({ id: 'adj', label: 'Adjusted consensus', color: 'var(--ink-3)', dash: true, width: 2, values: Object.fromEntries(dates.map((d) => [d, state.adjusted.days[d]?.[m]?.value])) });
  const onProb = new Set(probNow().filter((r) => r.mode !== 'ok').map((r) => r.metric));

  root.innerHTML = `
  <section class="card">
    <div class="chips" id="metric-chips">${available.map((id) => `<button class="chip ${id === m ? 'on' : ''}" data-m="${id}">${esc(METRICS[id].label)}${onProb.has(id) ? '<span class="pdot" aria-hidden="true">●</span><span class="sr"> (a device is on probation or relied on less)</span>' : ''}</button>`).join('')}</div>
  </section>
  <section class="card">
    <div class="card-h"><h2>${esc(meta.label)}${meta.unit ? ` <span class="sub">(${esc(meta.unit)})</span>` : ''}</h2>
      <span class="row">${chip('congruent', `${cmp.congruent} congruent`)}${chip('minor', `${cmp.minor} minor`)}${chip('discrepant', `${cmp.discrepant} discrepant`)}<span class="fine">· ${Math.round((cmp.calAgreement ?? 0) * 100)}% agree after calibration</span>${adjToggle('cmp', 'adjusted consensus')}</span></div>
    ${legend(series)}
    <div class="chart" id="cmp-chart"></div>
    ${calibrationLine(cmp)}
    ${shiftNote(m)}
    ${meta.method ? `<p class="fine">Why they may differ: ${esc(meta.method)}</p>` : ''}
    ${chartTable(`${meta.label} data`, dates, series, meta.dp)}
  </section>
  ${probationCard(m, dates)}
  <div class="grid g2">
    <section class="card">
      <div class="card-h"><h2>Per-device agreement with the others</h2><span class="sub">${cmp.n} shared days · tolerance ±${fmt(cmp.discrepancies[0]?.tol ?? 0, meta.dp)} ${esc(meta.unit)}</span></div>
      <div class="table-scroll"><table><thead><tr><th>Device</th><th class="r">Days</th><th class="r">${F ? `Bias vs ${esc(focusName())}` : 'Bias'}</th><th class="r">95% limits of agreement</th><th class="r">Trend corr.</th><th class="r">Odd one out*</th></tr></thead><tbody>
      ${Object.entries(cmp.sources).map(([s, st]) => `<tr${dimmed(s) ? ' class="dim"' : ''}><td><span ${srcAttr(s)}>${SOURCES[s].name}</span></td><td class="r">${st.n}</td><td class="r">${!F ? signed(st.bias, dpFor(meta, st.bias)) : s === F ? '<span class="fine">reference</span>' : ((x) => (x ? signed(x.value, dpFor(meta, x.value)) : '—'))(diffVsFocus(s, m, dates))}</td><td class="r">${st.loa ? `${signed(st.loa[0], dpFor(meta, st.loa[0]))} to ${signed(st.loa[1], dpFor(meta, st.loa[1]))}` : '—'}</td><td class="r">${isNum(st.r) ? st.r.toFixed(2) : '—'}</td><td class="r">${st.outlierDays} d</td></tr>`).join('')}
      </tbody></table></div>
      <p class="fine">${F ? `Bias vs ${esc(focusName())} = average raw difference from ${esc(focusName())} on the days both measured (${esc(meta.unit || 'units')}).` : `Bias = average difference from the mean of the other devices (${esc(meta.unit || 'units')}).`} Limits of agreement (Bland–Altman) = the range that 95% of daily differences fall in; narrow limits mean a steady offset you can calibrate out, wide limits mean genuine scatter. Trend correlation near 1 means a device tracks your ups and downs even if it reads offset. *After calibration.</p>
    </section>
    <section class="card">
      <div class="card-h"><h2>Biggest disagreements</h2><span class="sub">${esc(meta.label)} · after calibration</span></div>
      ${cmp.discrepancies.length ? `<div class="table-scroll"><table><thead><tr><th>Date</th>${SOURCE_IDS.filter((s) => cmp.sources[s]).map((s) => `<th class="r"><span ${srcAttr(s)}>${SOURCES[s].name}</span></th>`).join('')}<th>Verdict</th></tr></thead><tbody>${cmp.discrepancies.slice(0, 8).map((d) => `<tr><td>${longDate(d.date)}</td>${SOURCE_IDS.filter((s) => cmp.sources[s]).map((s) => `<td class="r ${d.outlier === s ? 'out' : ''}">${val(m, d.sources[s])}</td>`).join('')}<td>${d.outlier ? chip('discrepant', `${SOURCES[d.outlier].name} off`) : chip(dayStatus(state.consensus.days[d.date][m]), STATUS_TEXT[dayStatus(state.consensus.days[d.date][m])])}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Once steady offsets are calibrated out, the devices agreed on every shared day in this range.</p>'}
    </section>
  </div>
  ${probationRegister(dates)}
  <section class="card">
    <div class="card-h"><h2>Agreement map</h2><span class="sub">Every metric, every day, after calibrating out steady offsets · darker = larger disagreement relative to tolerance · click a row</span></div>
    <div id="heat"></div>
    <div class="heat-legend"><span>agree</span><span class="ramp"></span><span>≥3× tolerance</span><span style="margin-left:12px" class="hc hc-none"></span><span>single / no data</span></div>
  </section>
  <section class="card">
    <div class="card-h"><h2>Agreement summary</h2><span class="sub">${state.range}-day window</span></div>
    <div class="table-scroll"><table><thead><tr><th>Metric</th><th class="r">Shared days</th><th class="r">Agreement</th><th class="r">After calibration</th><th>Most biased device</th><th>Most often the outlier</th></tr></thead><tbody>
    ${all.map((c) => {
      const worst = Object.entries(c.sources).filter(([, s]) => isNum(s.bias)).sort((a, b) => Math.abs(b[1].bias) - Math.abs(a[1].bias))[0];
      const odd = Object.entries(c.sources).sort((a, b) => b[1].outlierDays - a[1].outlierDays)[0];
      const pct = Math.round((c.agreement ?? 0) * 100);
      return `<tr><td><a href="#compare" data-m="${c.metric}" class="mlink">${esc(c.label)}</a></td><td class="r">${c.n}</td><td class="r">${chip(pct >= 80 ? 'congruent' : pct >= 50 ? 'minor' : 'discrepant', pct + '%')}</td><td class="r">${Math.round((c.calAgreement ?? 0) * 100)}%</td><td>${worst ? `${srcChip(worst[0])} <span class="fine">${worst[1].bias > 0 ? '+' : ''}${fmt(worst[1].bias, dpFor(METRICS[c.metric], worst[1].bias))}</span>` : '—'}</td><td>${odd && odd[1].outlierDays ? `${srcChip(odd[0])} <span class="fine">${odd[1].outlierDays} d</span>` : '—'}</td></tr>`;
    }).join('')}</tbody></table></div>
  </section>`;

  root.querySelectorAll('#metric-chips .chip, .mlink').forEach((el) => (el.onclick = (e) => { e.preventDefault(); state.metric = el.dataset.m; render(); }));
  chartIn('cmp-chart', {
    dates, series, height: 260, dp: meta.dp, unit: meta.unit, label: meta.label,
    tooltipExtra: (d) => {
      const f = state.consensus.days[d]?.[m];
      if (!f || f.status === STATUS.SINGLE) return '';
      return `<div class="tt-note">${STATUS_TEXT[f.status]}${f.outlier ? ` · ${SOURCES[f.outlier].name} is the outlier` : ''}</div>`;
    },
  });
  heatmap(document.getElementById('heat'), {
    rows: available.map((id) => ({ id, label: METRICS[id].label })),
    dates,
    cell: (id, d) => {
      const f = state.consensus.days[d]?.[id];
      if (!f || f.status === STATUS.SINGLE || f.status === STATUS.PARTIAL) return null;
      const vals = Object.entries(f.sources).map(([s, v]) => `${SOURCES[s].name} ${val(id, v)}`).join(', ');
      const st = dayStatus(f);
      return { severity: (f.calSpread ?? f.spread) / f.tol, title: `${longDate(d)} · ${METRICS[id].label}: ${vals} (raw), ${STATUS_TEXT[st]}${f.outlier ? `, ${SOURCES[f.outlier].name} off` : ''}` };
    },
    onSelect: (id) => { state.metric = id; render(); },
  });
}

// ------------------------------------------------------------------ PROBATION panels
function weightText(r) {
  const c = r.current;
  if (c.mode === 'reduced') return `×${c.factor.toFixed(2)} every day`;
  if (c.mode === 'pattern') return `${c.weekdays.map((i) => `${WEEKDAYS[i]} ×${c.byDay[i].toFixed(2)}`).join(', ')}${c.factor < 1 ? `; other days ×${c.factor.toFixed(2)}` : ''}`;
  return '×1.00 (unchanged)';
}

function weekStrip(ev) {
  if (!ev) return '';
  return `<div class="wk" role="table" aria-label="Days out of agreement by weekday, ${esc(ev.label)}"><div role="row">${WEEK_ORDER.map((i) => {
    const x = ev.byDay[i];
    const rate = x.judged ? x.flagged / x.judged : 0;
    return `<span role="cell" class="wk-c" style="--sev:${rate.toFixed(2)}" title="${WEEKDAYS[i]}: ${x.flagged} of ${x.judged} comparable days out of agreement"><b>${WEEKDAYS[i]}</b><span>${x.flagged}/${x.judged}</span></span>`;
  }).join('')}</div></div><p class="fine">Out-of-agreement days by weekday (${esc(ev.label)}: ${ev.flagged} of ${ev.judged} comparable days).</p>`;
}

function timeline(r, dates) {
  return `<div class="tl" aria-hidden="true">${dates.map((d) => {
    const mode = r.modes[d] ?? 'ok';
    const fl = r.flags[d];
    const cls = !fl ? 'tl-na' : fl.flagged ? 'tl-x' : 'tl-ok';
    return `<span class="tl-c tl-${mode} ${cls}" title="${longDate(d)} · ${MODE_TEXT[mode] === 'Cleared' ? 'normal weight' : MODE_TEXT[mode]}${fl ? (fl.flagged ? ' · out of agreement' : ' · agreed') : ' · not comparable'}${r.factors[d] < 1 ? ` · weight ×${r.factors[d].toFixed(2)} in the adjusted view` : ''}"></span>`;
  }).join('')}</div><div class="tl-legend fine"><span><i class="tl-c tl-x"></i>out of agreement</span><span><i class="tl-c tl-ok"></i>agreed</span><span><i class="tl-c tl-probation"></i>probation</span><span><i class="tl-c tl-reduced"></i>less reliance</span></div>`;
}

// Shown when the metric of concern is opened: unbiased and adjusted side by side.
function probationCard(m, dates) {
  const recs = Object.values(state.probation.records).filter((r) => r.metric === m && r.episodes.some((e) => e.start >= dates[0] || r.current.mode !== 'ok'));
  if (!recs.length) return '';
  const meta = METRICS[m];
  let d = state.end;
  for (let i = 0; i < 3 && !state.consensus.days[d]?.[m]; i++) d = addDays(d, -1);
  const u = state.consensus.days[d]?.[m];
  const a = state.adjusted?.days[d]?.[m];
  const dw = downWeighted(d, [m]);
  // the most recent day in range where the adjusted consensus actually differs
  const half = 10 ** -(meta.dp || 0) / 2;
  const diffDay = [...dates].reverse().find((k) => {
    const x = state.consensus.days[k]?.[m]?.value, y = state.adjusted?.days[k]?.[m]?.value;
    return isNum(x) && isNum(y) && Math.abs(x - y) >= half;
  });
  const du = diffDay && state.consensus.days[diffDay][m].value;
  const da = diffDay && state.adjusted.days[diffDay][m].value;
  return `<section class="card" id="probation-card">
    <div class="card-h"><h2>Probation · ${esc(meta.label)}</h2><span class="sub">${PROBATION.lookbackDays}-day look-back, ${PROBATION.watchDays}-day watch, then a decision</span></div>
    ${u ? `<div class="adj-box"><div><span class="fine">${longDate(d)} consensus, unbiased (your weights):</span> <b class="num">${val(m, u.value)}</b>${unit(m, u.value)} &nbsp; <span class="fine">adjusted:</span> <b class="num">${val(m, a?.value ?? u.value)}</b>${unit(m, a?.value ?? u.value)}</div><div class="fine">${dw.length ? `Less reliance on this day: ${esc(dwText(dw))}` : 'No device is relied on less for this metric on this day.'}</div></div>` : ''}
    ${diffDay && diffDay !== d ? `<p class="fine">Last day the adjustment made a difference: <b>${longDate(diffDay)}</b>, unbiased ${val(m, du)} vs adjusted ${val(m, da)} (${esc(dwText(downWeighted(diffDay, [m])))}).</p>` : ''}
    ${recs.map((r) => {
      const mode = r.current.mode;
      const rr = { ...r, mode };
      const eps = r.episodes.filter((e) => e.start >= addDays(state.end, -120));
      return `<div class="prob-rec">
        <div class="row">${srcChip(r.source)}<span class="fine">${esc(r.sensor ?? '')}</span><span style="margin-left:auto">${probChip(rr, false)}</span></div>
        <p>${esc(describe(r, longDate))}</p>
        ${weekStrip(evidence(r))}
        ${timeline(r, dates)}
        <p class="fine">Weight in the adjusted view: ${esc(weightText(r))}.</p>
        <details class="data-table"><summary>Probation history (${eps.length})</summary><div class="table-scroll"><table><thead><tr><th>Started</th><th>Why</th><th>Look-back</th><th>Watch</th><th>Decision</th></tr></thead><tbody>${[...eps].reverse().map((e) => `<tr><td>${longDate(e.start)}</td><td>${e.trigger === 'jump' ? 'broke from its own level' : 'odd one out'}</td><td>${e.lookback.flagged}/${e.lookback.judged}</td><td>${e.watch ? `${e.watch.flagged}/${e.watch.judged}` : 'in progress'}</td><td>${e.verdict ? `${esc(e.verdict === 'pattern' ? `pattern (${e.weekdays.map((i) => WEEKDAYS[i]).join(', ')})` : e.verdict)}${e.decidedOn ? ` · ${longDate(e.decidedOn)}` : ''}${e.restoredOn ? ` · restored ${longDate(e.restoredOn)}` : ''}` : '—'}</td></tr>`).join('')}</tbody></table></div></details>
      </div>`;
    }).join('')}
    <p class="fine">A device + metric goes on probation the first time it's out of agreement (the odd one out among three or more devices, or, with two devices, the one that broke from its own recent level). Wring looks back ${PROBATION.lookbackDays} days and watches the next ${PROBATION.watchDays} (one of each weekday) before deciding. Only the adjusted view changes; the ratings you see by default always use your unchanged weights.</p>
  </section>`;
}

function probationRegister(dates) {
  const recs = Object.values(state.probation.records).filter((r) => r.current.mode !== 'ok' || r.episodes.some((e) => e.decidedOn && e.decidedOn >= dates[0]));
  if (!recs.length) return '';
  const order = { reduced: 0, pattern: 0, probation: 1, ok: 2 };
  recs.sort((a, b) => order[a.current.mode] - order[b.current.mode] || a.metric.localeCompare(b.metric));
  const row = (r) => {
    const ev = evidence(r);
    const ep = r.episodes.at(-1);
    return `<tr><td>${srcChip(r.source)}</td><td><a href="#compare" class="mlink" data-m="${r.metric}">${esc(METRICS[r.metric].label)}</a><div class="fine">${esc(r.sensor ?? '')}</div></td><td>${probChip({ ...r, mode: r.current.mode }, false)}</td><td>${ep ? longDate(r.current.mode === 'ok' ? ep.decidedOn ?? ep.start : ep.start) : '—'}</td><td class="r">${ev ? `${ev.flagged}/${ev.judged} days` : '—'}</td><td class="fine">${esc(weightText(r))}</td></tr>`;
  };
  const head = '<thead><tr><th>Device</th><th>Measurement</th><th>Status</th><th>Since</th><th class="r">Evidence</th><th>Adjusted-view weight</th></tr></thead>';
  const open = recs.filter((r) => r.current.mode !== 'ok');
  const cleared = recs.filter((r) => r.current.mode === 'ok');
  return `<section class="card">
    <div class="card-h"><h2>Probation register</h2><span class="sub">${state.range}-day window · every device + metric that fell out of agreement</span></div>
    ${open.length ? `<div class="table-scroll"><table>${head}<tbody>${open.map(row).join('')}</tbody></table></div>` : '<p class="muted">No device is on probation or relied on less right now.</p>'}
    ${cleared.length ? `<details class="data-table"><summary>${cleared.length} cleared in this window (one-offs, nothing changed)</summary><div class="table-scroll"><table>${head}<tbody>${cleared.map(row).join('')}</tbody></table></div></details>` : ''}
    <p class="fine">Cleared = it was a one-off and nothing changed. Click a measurement for its history and the unbiased vs adjusted values.</p>
  </section>`;
}
