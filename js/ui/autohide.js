// Top bar on touch screens: it stays at the top while you scroll, shows while a
// finger is on the screen, and slides away shortly after you let go. Touch the
// screen again and it comes back. With a mouse it simply stays at the top.
//
// It never hides at the top of the page (it's in its normal place there), while
// the calendar is open, or while the menu is open.

export function initAutoHide(bar, { delay = 1200, query = '(hover: none) and (pointer: coarse)' } = {}) {
  const mq = matchMedia(query);
  let timer = null;
  const show = () => { clearTimeout(timer); bar.classList.remove('bar-hidden'); };
  const canHide = () => mq.matches
    && scrollY > bar.offsetHeight
    && document.getElementById('cal-pop')?.hidden !== false
    && !document.body.classList.contains('drawer-open');
  const hideLater = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (canHide()) bar.classList.add('bar-hidden'); }, delay);
  };
  document.addEventListener('touchstart', () => { if (mq.matches) show(); }, { passive: true });
  document.addEventListener('touchend', (e) => { if (mq.matches && !e.touches.length) hideLater(); }, { passive: true });
  document.addEventListener('touchcancel', (e) => { if (mq.matches && !e.touches.length) hideLater(); }, { passive: true });
  // back at the top (or a page change): always visible
  addEventListener('scroll', () => { if (scrollY <= bar.offsetHeight) show(); }, { passive: true });
  addEventListener('hashchange', show);
  bar.addEventListener('focusin', show);
  return { show };
}
