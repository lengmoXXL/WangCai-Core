const SCROLLBAR_IDLE = 5000;

/** Marks the element a scroll moves, so Core's scrollbar shows its thumb while it moves and fades it once it rests. */
export function trackScrollbars() {
  const idleTimers = new WeakMap<Element, number>();
  // Scroll events do not bubble, so a capture listener on the document sees every scroller.
  const onScroll = (event: Event) => {
    const target = event.target instanceof HTMLElement ? event.target : document.documentElement;
    target.dataset.scrolling = '';
    clearTimeout(idleTimers.get(target));
    idleTimers.set(target, window.setTimeout(() => delete target.dataset.scrolling, SCROLLBAR_IDLE));
  };
  document.addEventListener('scroll', onScroll, true);
  return () => document.removeEventListener('scroll', onScroll, true);
}
