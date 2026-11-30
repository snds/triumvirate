import { useEffect, useState, type RefObject } from 'react';
import { Icon } from './Icon.tsx';

/** How far down, in screens of the scroll area, before the button shows. */
const SHOW_AFTER_SCREENS = 1;
/** Longest a smooth scroll back up is given before focus moves anyway. */
const LAND_TIMEOUT_MS = 1500;

/**
 * "Back to top": shows once the page has scrolled a screen, and scrolls the page back up.
 * Smooth unless Reduce Motion is on. Focus then moves to the page's title (or the page itself),
 * so a keyboard or screen reader user lands at the top too, not on a button that just hid.
 */
export function BackToTop({ scroller, hidden }: { scroller: RefObject<HTMLElement | null>; hidden?: boolean }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setShown(el.scrollTop > el.clientHeight * SHOW_AFTER_SCREENS);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(check); };
    el.addEventListener('scroll', onScroll, { passive: true });
    check();
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scroller]);

  const toTop = () => {
    const el = scroller.current;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    // Wait for the page to arrive (and its head to unstick, which shows the title again on phone).
    const started = performance.now();
    const land = () => {
      const settled = el.scrollTop === 0 && !el.querySelector('.page-head.is-stuck');
      if (!settled && performance.now() - started < LAND_TIMEOUT_MS) { requestAnimationFrame(land); return; }
      const target = el.querySelector<HTMLElement>('h2') ?? el;
      if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    };
    requestAnimationFrame(land);
  };

  return (
    <button
      type="button"
      className={`back-to-top glass${shown && !hidden ? ' is-shown' : ''}`}
      onClick={toTop}
      aria-label="Back to top"
      title="Back to top"
    >
      <Icon name="arrowUp" />
    </button>
  );
}
