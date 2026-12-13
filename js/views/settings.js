// Settings: what the app shows and how it looks. Nothing here changes the numbers.
import { SOURCE_IDS, sourceName } from '../core/model.js';
import { store } from '../core/store.js';
import { esc } from '../ui/charts.js';
import { isDemo, paired, recompute, render, setDemo, setHeader, setTechnical, state, techOn, toast } from './shared.js';

const HEX = /^#[0-9a-f]{6}$/i;

// The current colour of a device as #rrggbb (custom, or the theme's own).
function colourOf(s) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--src-${s}`).trim();
  if (HEX.test(v)) return v.toLowerCase();
  const m = v.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase() : '#888888';
}

/** Applies the device colours and name style from settings to the page. */
export function applyLook(settings = state.settings) {
  const root = document.documentElement;
  const colours = settings.colors ?? {};
  for (const s of SOURCE_IDS) {
    if (HEX.test(colours[s] ?? '')) root.style.setProperty(`--src-${s}`, colours[s]);
    else root.style.removeProperty(`--src-${s}`);
  }
  document.body.classList.toggle('names-colour', settings.nameStyle === 'colour');
}

export function viewSettings(root) {
  setHeader('Settings', 'What Wring shows and how it looks');
  const st = state.settings;
  const theme = store.rawTheme() ?? 'system';
  const ids = paired().length ? paired() : SOURCE_IDS;
  const seg = (name, value, options) => `<div class="seg" role="radiogroup" aria-label="${esc(name)}">${options.map(([v, label]) => `<button type="button" role="radio" aria-checked="${v === value}" class="${v === value ? 'on' : ''}" data-${name === 'theme' ? 'thm' : name}="${v}">${esc(label)}</button>`).join('')}</div>`;
  const example = (s) => `<span class="src" style="--c:var(--src-${s})">${esc(sourceName(s))}</span>`;

  root.innerHTML = `
  <section class="card stack settings">
    <div class="set-row sw"><div><h2>Technical details</h2><p class="fine">Device agreement, calibration, probation, per-device values, formulas and sensor-by-sensor checks. Off gives a simple, slim view; the numbers are worked out the same way.</p></div>
      <label class="switch"><input type="checkbox" role="switch" id="set-tech" ${techOn() ? 'checked' : ''}/><span class="sr">Technical details</span></label></div>
    <div class="set-row sw"><div><h2>Demo data</h2><p class="fine">Simulated data to explore with. Your own data is kept while it's on.</p></div>
      <label class="switch"><input type="checkbox" role="switch" id="set-demo" ${isDemo() ? 'checked' : ''}/><span class="sr">Demo data</span></label></div>
    <div class="set-row"><div><h2>Theme</h2><p class="fine">System follows your phone or computer.</p></div>
      ${seg('theme', theme, [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']])}</div>
  </section>

  <section class="card stack settings">
    <div class="card-h"><h2>Device names</h2></div>
    <div class="set-row"><div><p>How device names are shown</p><p class="fine">Coloured dot: white text with the device's colour as a dot. Coloured text: the name in the device's colour, no dot.</p></div>
      ${seg('names', st.nameStyle === 'colour' ? 'colour' : 'dot', [['dot', 'Coloured dot'], ['colour', 'Coloured text']])}</div>
    <div class="colour-list">${ids.map((s) => `<label class="colour-row" for="col-${s}">
      <input type="color" id="col-${s}" data-col="${s}" value="${colourOf(s)}"/>${example(s)}</label>`).join('')}</div>
    <div class="row"><button class="btn" id="col-reset">Reset colours</button><span class="fine">Names come from each device's own data where it says which model it is.</span></div>
  </section>`;

  root.querySelector('#set-tech').onchange = (e) => setTechnical(e.target.checked);
  root.querySelector('#set-demo').onchange = (e) => setDemo(e.target.checked);
  root.querySelectorAll('[data-thm]').forEach((b) => (b.onclick = () => {
    store.saveSettings({ theme: b.dataset.thm === 'system' ? undefined : b.dataset.thm });
    recompute();
    document.dispatchEvent(new Event('wring:theme'));
    render();
  }));
  root.querySelectorAll('[data-names]').forEach((b) => (b.onclick = () => {
    store.saveSettings({ nameStyle: b.dataset.names });
    recompute();
    render();
  }));
  root.querySelectorAll('[data-col]').forEach((inp) => {
    // live preview while the picker is open; saved when it closes
    inp.oninput = () => document.documentElement.style.setProperty(`--src-${inp.dataset.col}`, inp.value);
    inp.onchange = () => {
      store.saveSettings({ colors: { ...(state.settings.colors ?? {}), [inp.dataset.col]: inp.value } });
      recompute();
      render();
    };
  });
  root.querySelector('#col-reset').onclick = () => {
    store.saveSettings({ colors: {} });
    recompute();
    render();
    toast('Colours reset');
  };
}
