import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Longer than the condense transition (--motion-normal), so it has finished growing back. */
const SETTLE_MS = 400;

/**
 * A page's title block (title, lede, character picker, filters, refresh) that sticks to the top
 * of the scrolling area, so the filters stay in reach on a long page. Once stuck it condenses:
 * the lede folds away, the title and character tabs shrink, and a surface and divider separate
 * it from the content scrolling under it (see `.page-head.is-stuck` in app.css).
 *
 * Condensing makes the block shorter, which would pull the content below it up with a jump. A
 * bottom margin gives that height back (`--page-head-give`), so nothing under it moves.
 *
 * It also writes `--page-head-height` (its stuck height) on the scrolling `.main`, so side rails,
 * sticky group headings, and jump links land below it instead of under it.
 */
export function PageHead({ className = '', children }: { className?: string; children: ReactNode }) {
  const sentinel = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = head.current;
    const mark = sentinel.current;
    const scroller = el?.closest<HTMLElement>('.main');
    if (!el || !mark || !scroller) return;

    let stuck = false;
    let full = el.offsetHeight; // height while not stuck, the space to hold onto
    let stuckHeight: number | undefined;
    let unstuckAt = 0;

    const sync = () => {
      const h = el.offsetHeight;
      // While it grows back after unsticking, keep giving the difference; once settled, re-measure.
      if (!stuck && performance.now() - unstuckAt > SETTLE_MS) full = h;
      if (stuck) stuckHeight = h;
      el.style.setProperty('--page-head-give', `${Math.max(0, full - h)}px`);
      scroller.style.setProperty('--page-head-height', `${stuckHeight ?? h}px`);
    };

    // The sentinel sits just above the block: once it scrolls out of the top, the block is stuck.
    const io = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const next = !entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0);
      if (next === stuck) return;
      stuck = next;
      if (!stuck) unstuckAt = performance.now();
      el.classList.toggle('is-stuck', stuck);
      sync();
    }, { root: scroller, threshold: 0 });
    // Fires every frame of the condense transition, before paint, so the content never shifts.
    const ro = new ResizeObserver(sync);
    io.observe(mark);
    ro.observe(el);
    sync();
    return () => {
      io.disconnect();
      ro.disconnect();
      scroller.style.removeProperty('--page-head-height');
    };
  }, []);

  return (
    <>
      <div ref={sentinel} className="page-head__sentinel" aria-hidden />
      <div ref={head} className={`page-head ${className}`.trim()}>{children}</div>
    </>
  );
}
