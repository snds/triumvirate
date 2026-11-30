import { useId, useState } from 'react';
import { ENGRAM_BUCKET } from '@triumvirate/core/browser';

/*
 * Engram silhouettes, drawn as vector outlines so a tile's border, rings, and shadow follow the
 * engram instead of its square art box. Bungie ships two engram shapes, so there are two outlines.
 * Both are on Bungie's 96-unit icon grid; the art box maps onto 0-96 at any tile size.
 */
export type EngramShape = 'classic' | 'faceted';

const SHAPES: Record<EngramShape, [number, number][]> = {
  // The dodecahedron seen face on (Legendary, Exotic, Prime, seasonal engrams). Sean's own outline,
  // from his empty engram slot drawing, so the empty slot and a filled one line up exactly.
  classic: [
    [30.46, 7.95], [65.02, 7.95], [72.62, 12.54], [90.43, 43.14], [90.43, 54.99], [73.69, 82.91],
    [65.02, 88.05], [30.46, 88.05], [21.8, 82.92], [5.06, 54.46], [5.06, 43.66], [22.08, 12.81],
  ],
  // The newer full-bleed engram (event and monument weapon engrams): a flat-topped hexagon,
  // widest a little below center because the top face leans back.
  faceted: [[20, 6], [76, 6], [96, 53], [73, 90], [23, 90], [0, 53]],
};

const points = (s: EngramShape) => SHAPES[s].map(([x, y]) => `${x},${y}`).join(' ');
// app.css repeats these outlines as clip-paths (--engram-clip) for square overlays; keep them in step.

/**
 * Is this an engram? Owned ones say so by type or bucket. Vendor engrams are often dummy items
 * (no type, sometimes no art), so their name is the only reliable sign.
 */
export function isEngram(i: { itemType?: number; bucketHash?: number; homeBucketHash?: number; name?: string }) {
  return i.itemType === 8 || i.bucketHash === ENGRAM_BUCKET || i.homeBucketHash === ENGRAM_BUCKET || /\bengrams?$/i.test(i.name ?? '');
}

const known = new Map<string, EngramShape>();

/**
 * Which outline fits this art. The faceted shape fills the box at mid-height and near the top
 * corners, where the classic one is still clear; two alpha samples tell them apart. The art comes
 * through our own /api/bungie-img route, so the canvas can read it. Until then (or with no art,
 * or if reading fails) the classic outline stands in, since that is the shape of the empty slot.
 */
export function useEngramShape(src?: string) {
  const [shape, setShape] = useState<EngramShape>(() => (src && known.get(src)) || 'classic');
  const read = (img: HTMLImageElement | null) => {
    if (!src || !img?.complete || !img.naturalWidth) return;
    let s = known.get(src);
    if (!s) {
      s = 'classic';
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 96;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (g) {
          g.drawImage(img, 0, 0, 96, 96);
          const solid = (x: number, y: number) => (g.getImageData(x, y, 1, 1).data[3] ?? 0) > 128;
          if (solid(1, 53) && solid(21, 9)) s = 'faceted';
        }
      } catch { /* a tainted canvas: keep the classic outline */ }
      known.set(src, s);
    }
    if (s !== shape) setShape(s);
  };
  return [shape, read] as const;
}

/**
 * Drawn under the art: the backplate (shows when art is missing or still loading) and the state
 * ring (focus, picked, just moved). The ring is a wide stroke centered on the outline, masked so only
 * a band outside the border and its gap shows: an offset ring that follows the engram, like the
 * square tiles' outline-offset and box-shadow rings.
 */
export function EngramBack({ shape }: { shape: EngramShape }) {
  const p = points(shape);
  const cut = useId();
  return (
    <svg className="engram-shape engram-shape--back" viewBox="0 0 96 96" preserveAspectRatio="none" aria-hidden>
      {/* The gap between the border and a ring is cut out, so whatever is behind the tile shows through. */}
      <mask id={cut} maskUnits="userSpaceOnUse" x="-48" y="-48" width="192" height="192">
        <rect x="-48" y="-48" width="192" height="192" fill="white" />
        <polygon className="engram-shape__cut" points={p} />
      </mask>
      <polygon className="engram-shape__ring" points={p} mask={`url(#${cut})`} />
      <polygon className="engram-shape__fill" points={p} />
    </svg>
  );
}

/** Drawn over the art: the tier border, on the outline. */
export function EngramEdge({ shape }: { shape: EngramShape }) {
  return (
    <svg className="engram-shape engram-shape--edge" viewBox="0 0 96 96" preserveAspectRatio="none" aria-hidden>
      <polygon className="engram-shape__edge" points={points(shape)} />
    </svg>
  );
}

/**
 * An empty engram slot. Sean's drawing: a faint face, the facet lines, and the outline. Shape only;
 * the colors and how faint it is come from the --engram-empty-* tokens.
 */
export function EmptyEngram() {
  return (
    <svg className="engram-empty" viewBox="0 0 96 96" aria-hidden>
      <path className="engram-empty__face" d="m30.88 7.06-8.69 5.67L4.8 43.62v10.82l17.39 28.32 8.69 5.15h34.25l9.2-5.15 16.36-27.81V43.11l-18.1-30.89-6.95-4.13z" />
      <path className="engram-empty__facets" d="M90.84 42.72 73.45 12.85a.8.8 0 0 0-.27-.27.77.77 0 0 0-.59-.36l-7.07-4.28a.8.8 0 0 0-.4-.11H30.88c-.13 0-.27.04-.38.1L23 12.28l-.43-.07a.76.76 0 0 0-.79.39L4.9 42.99c-.15.27-.12.61.07.86l.09.11v10.48c0 .14.04.27.11.39l16.36 27.81c.07.11.16.21.27.27l8.69 5.15c.12.07.25.11.39.11h33.74c.13 0 .26-.03.37-.1l9.2-5.15c.12-.07.21-.16.28-.28l16.36-27.29c.07-.12.11-.26.11-.4V43.11c0-.14-.04-.27-.1-.39M73.6 63.8l-9.74 22.56H31.14l-8.76-22.55 10.25-5.36L48 50.42 56.78 55zM23.01 14.06l.27-.16 23.95 3.86v31.31l-4.1 2.14-21.51 11.26-14.9-18.88zm51.37 48.41-25.61-13.4V17.76l23.37-3.92 17.11 30.23zM31.08 9.38h33.83l5.31 3.21L48 16.32l-22.61-3.64zM6.59 54.22V45.9l14.15 17.93 8.41 21.64-6.41-3.8zm66.68 27.45-7.53 4.21 9.51-22.03 14.16-17.54v8.43z" />
      <path className="engram-empty__edge" d="M65.22 89.6H30.25c-.14 0-.27-.04-.39-.11l-9.01-5.34a.9.9 0 0 1-.27-.27L3.63 55.06a.77.77 0 0 1-.11-.39v-11.2c0-.13.03-.26.1-.38l17.22-31.22c.07-.12.17-.22.29-.29l8.74-5.07c.12-.07.25-.1.38-.1h35.5c.14 0 .27.04.4.11l7.95 4.8q.165.105.27.27l18.01 30.95c.07.12.11.25.11.39V55.2c0 .14-.04.28-.11.4L75.41 83.89c-.07.11-.17.21-.28.28l-9.54 5.34c-.11.05-.24.09-.37.09m-34.76-1.55h34.56l9.18-5.14 16.74-27.92V43.14l-17.81-30.6-7.6-4.59H30.46l-8.38 4.86L5.06 43.66v10.8L21.8 82.92z" />
    </svg>
  );
}
