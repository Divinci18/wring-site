// Phone menu: on narrow screens the sidebar becomes a drawer on the left.
// Swipe right to open it, swipe left (or tap outside, press Escape, pick a
// section) to close it; the ☰ button does the same for anyone who doesn't swipe.
//
// Swipes start anywhere in the left half of the screen, not only at the edge,
// because Android's gesture navigation uses the screen edge for "back". A swipe
// that starts on a chart, a scrolling table or a form control is left alone.

const MIN_SWIPE = 60;          // px of horizontal travel
const NO_SWIPE = '.chart-wrap, .table-scroll, .cal-pop, input, select, textarea, [contenteditable], .seg';

export function initDrawer({ sidebar, button, scrim, main, query = '(max-width: 860px)' }) {
  const mq = matchMedia(query);
  const isOpen = () => document.body.classList.contains('drawer-open');

  function set(open, { focus = true } = {}) {
    const was = isOpen();
    document.body.classList.toggle('drawer-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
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

  return { open, close, isOpen };
}
