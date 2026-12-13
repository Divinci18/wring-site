// Phone menu: on narrow screens the sidebar becomes a drawer on the left.
// Swipe right to open it, swipe left (or tap outside, press Escape, pick a
// section) to close it; the ☰ button does the same for anyone who doesn't swipe.
// A folder tab on the left edge shows the menu is there: tap it, or drag it
// out and the menu follows the finger.
//
// Swipes start anywhere in the left half of the screen, not only at the edge,
// because Android's gesture navigation uses the screen edge for "back". A swipe
// that starts on a chart, a scrolling table or a form control is left alone.

const MIN_SWIPE = 60;          // px of horizontal travel
const NO_SWIPE = '.menu-tab, .chart-wrap, .table-scroll, .cal-pop, input, select, textarea, [contenteditable], .seg';

export function initDrawer({ sidebar, button, tab, scrim, main, query = '(max-width: 860px)' }) {
  const mq = matchMedia(query);
  const isOpen = () => document.body.classList.contains('drawer-open');

  function set(open, { focus = true } = {}) {
    const was = isOpen();
    document.body.classList.toggle('drawer-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    tab?.setAttribute('aria-expanded', String(open));
    scrim.hidden = !open;
    // while the drawer is open, the page behind it can't be reached by keyboard or screen reader
    main.inert = open;
    if (open && !was && focus) (sidebar.querySelector('.nav a.active') ?? sidebar.querySelector('a'))?.focus();
    if (!open && was && sidebar.contains(document.activeElement)) button.focus();
  }
  const open = () => mq.matches && set(true);
  const close = (o) => set(false, o);

  button.addEventListener('click', () => (isOpen() ? close() : open()));
  scrim.addEventListener('click', () => close());
  sidebar.addEventListener('click', (e) => {
    if (!isOpen() || !e.target.closest('a[href^="#"]')) return;
    close({ focus: false });
    main.querySelector('#view')?.focus({ preventScroll: true }); // keyboard and screen reader land on the new page
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) close(); });
  // a wider screen shows the sidebar as usual
  mq.addEventListener?.('change', () => { if (!mq.matches) close({ focus: false }); });

  let start = null;
  document.addEventListener('touchstart', (e) => {
    start = null;
    if (!mq.matches || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (!isOpen() && (t.clientX > innerWidth / 2 || e.target.closest?.(NO_SWIPE))) return;
    start = { x: t.clientX, y: t.clientY };
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x, dy = t.clientY - start.y;
    start = null;
    // mostly sideways, far enough: a scroll that drifts sideways doesn't count
    if (Math.abs(dx) < MIN_SWIPE || Math.abs(dy) > Math.abs(dx) / 2) return;
    if (dx > 0 && !isOpen()) open();
    else if (dx < 0 && isOpen()) close();
  }, { passive: true });
  document.addEventListener('touchcancel', () => (start = null), { passive: true });

  if (tab) bindTab(tab, { sidebar, scrim, open, close: () => close({ focus: false }), mq });

  return { open, close, isOpen };
}

// The folder tab: a tap opens the menu; a drag pulls it out with the finger and
// lets go open past a third of its width (or on a quick flick), closed otherwise.
function bindTab(tab, { sidebar, scrim, open, close, mq }) {
  let drag = null;
  const width = () => sidebar.getBoundingClientRect().width || 290;
  const follow = (dx) => {
    const w = width(), x = Math.max(0, Math.min(w, dx));
    sidebar.style.transform = `translateX(${x - w}px)`;
    scrim.style.opacity = String(x / w);
  };
  const reset = () => {
    document.body.classList.remove('drawer-drag');
    sidebar.style.transform = ''; scrim.style.opacity = '';
  };

  tab.addEventListener('pointerdown', (e) => {
    if (!mq.matches || e.button > 0) return;
    drag = { x: e.clientX, t: performance.now(), moved: false };
    try { tab.setPointerCapture(e.pointerId); } catch { /* no live pointer (synthetic events): moves still arrive on the tab */ }
  });
  tab.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 6) return;
    if (!drag.moved) {
      drag.moved = true;
      document.body.classList.add('drawer-drag');
      scrim.hidden = false;
    }
    follow(dx);
  });
  const end = (e, cancelled) => {
    if (!drag) return;
    const { x, t, moved } = drag;
    drag = null;
    if (!moved) return; // a plain tap: the click handler opens it
    tab.dataset.dragged = '1'; // swallow the click that follows a drag
    const dx = e.clientX - x, fast = dx / Math.max(1, performance.now() - t) > 0.5;
    // switch state first, in the same frame, so the menu slides on from where the finger left it
    if (!cancelled && (dx > width() / 3 || (fast && dx > 30))) open();
    else close();
    reset();
  };
  tab.addEventListener('pointerup', (e) => end(e, false));
  tab.addEventListener('pointercancel', (e) => end(e, true));
  tab.addEventListener('click', () => {
    if (tab.dataset.dragged) { delete tab.dataset.dragged; return; }
    open();
  });
}
