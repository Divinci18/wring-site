// Small touches of motion and feedback, written for Wring (no framework):
//   - numbers count up and the Charge ring fills when a page opens
//   - cards fade and rise in, one after another
//   - a soft spotlight follows the pointer over cards (mouse only)
//   - a ripple where you tap a button, tile or menu item (Material-style)
//   - a very short vibration on taps inside the Android app
// Everything is skipped when the system asks for reduced motion.

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Animates a page that was just opened (not every redraw of the same page). */
export function enterView(root) {
  if (reduced()) return;
  [...root.children].forEach((el, i) => {
    el.classList.remove('reveal');
    void el.offsetWidth; // restart the animation
    el.style.setProperty('--i', String(Math.min(i, 8)));
    el.classList.add('reveal');
  });
  root.querySelectorAll('.ring').forEach((r) => r.classList.add('ring-anim'));
  root.querySelectorAll('.ring-value, .big').forEach(countUp);
}

// Counts an integer up from 0 over ~0.8 s. The final text is set up front for
// screen readers (aria-label on the ring, and the element keeps its text at the end).
function countUp(el) {
  const target = Number(el.textContent.replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(target) || target <= 0 || !/^\s*\d+\s*$/.test(el.textContent)) return;
  const start = performance.now();
  const dur = 800;
  const step = (now) => {
    const t = Math.min(1, (now - start) / dur);
    el.textContent = String(Math.round(target * (1 - (1 - t) ** 3)));
    if (t < 1) requestAnimationFrame(step);
  };
  el.textContent = '0';
  requestAnimationFrame(step);
}

/** Spotlight, ripple and haptics: set up once for the whole page. */
export function initMotion({ haptics = false } = {}) {
  // spotlight on cards, only with a mouse
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    document.addEventListener('pointermove', (e) => {
      const card = e.target.closest?.('.card');
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    }, { passive: true });
  }
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest?.('.btn, .icon-btn, .nav a, .tile, .bnav a, .cal-day, .seg button, summary, .chip, .ble-dev');
    if (!el || el.disabled) return;
    if (haptics && e.pointerType === 'touch') navigator.vibrate?.(6);
    if (reduced()) return;
    const r = el.getBoundingClientRect();
    const d = Math.max(r.width, r.height) * 2;
    const dot = document.createElement('span');
    dot.className = 'ripple';
    dot.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    el.classList.add('has-ripple');
    el.appendChild(dot);
    dot.addEventListener('animationend', () => dot.remove());
  }, { passive: true });
}
