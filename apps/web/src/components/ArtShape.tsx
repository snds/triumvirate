import { useId, useState, type CSSProperties } from 'react';

/*
 * Shaped tiles. Some Bungie art is an object on a transparent square: engrams, armor set boxes,
 * ornament crates. Those tiles drop the square border and draw it, and every state ring, on a vector
 * outline of the object instead. The outlines are drawn shapes on Bungie's 96-unit icon grid, never
 * traced from the image; the art only picks which drawn shape fits and how big it sits in the box.
 */
export type ShapeKind = 'classic' | 'faceted' | 'box' | 'crate';

const OUTLINES: Record<ShapeKind, [number, number][]> = {
  // The engram dodecahedron seen face on (Legendary, Exotic, Prime, decryptions, Strange Gift).
  // Sean's own outline, from his empty engram slot drawing.
  classic: [
    [30.46, 7.95], [65.02, 7.95], [72.62, 12.54], [90.43, 43.14], [90.43, 54.99], [73.69, 82.91],
    [65.02, 88.05], [30.46, 88.05], [21.8, 82.92], [5.06, 54.46], [5.06, 43.66], [22.08, 12.81],
  ],
  // The newer full-bleed engram (event and monument weapon engrams): a flat-topped hexagon,
  // widest a little below center because the top face leans back.
  faceted: [[20, 6], [76, 6], [96, 53], [73, 90], [23, 90], [0, 53]],
  // Armor set box: a cube seen from above and to the right. Top corner, the near-right edge, and
  // the bottom corner, with the left face narrower than the right.
  box: [[43, 1], [89, 12], [89, 65], [56, 94], [6, 75], [5, 18]],
  // Ornament crate: the same cube turned the other way, flatter on top, front face toward you.
  crate: [[40, 7], [90, 12], [90, 72], [59, 86], [5, 77], [5, 16]],
};

/** An outline placed on one piece of art (96-unit grid). */
export interface ArtShape { kind: ShapeKind; points: [number, number][] }

const bounds = (p: [number, number][]) => {
  const xs = p.map(([x]) => x); const ys = p.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
};
/** A drawn outline, stretched so its extents meet the art's (Bungie pads its icons unevenly). */
function place(kind: ShapeKind, box?: readonly [number, number, number, number]): ArtShape {
  const p = OUTLINES[kind];
  if (!box) return { kind, points: p };
  const [x0, y0, x1, y1] = bounds(p);
  const sx = (box[2] - box[0]) / (x1 - x0); const sy = (box[3] - box[1]) / (y1 - y0);
  return { kind, points: p.map(([x, y]) => [+(box[0] + (x - x0) * sx).toFixed(2), +(box[1] + (y - y0) * sy).toFixed(2)]) };
}
export const defaultShape = (kind: ShapeKind) => place(kind);

/** Ray-cast point-in-polygon. */
function inside(p: [number, number][], x: number, y: number) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i]!; const [xj, yj] = p[j]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Sampling grid for the fit: fine enough to tell the shapes apart, cheap enough for a vendor page. */
const N = 48;
/** How closely the art must fill an outline (intersection over union) to be drawn with it. */
const MIN_FIT = 0.93;

/**
 * Which drawn outline fits this art, if any. Reads the alpha at 48×48: square art (opaque corners)
 * stays square; otherwise each outline is sized to the art's extents and scored by overlap.
 * Checked against every engram, armor set, and ornament crate icon in the manifest.
 */
function classify(img: HTMLImageElement): ArtShape | null {
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(img, 0, 0, N, N);
  const data = g.getImageData(0, 0, N, N).data;
  const solid = (i: number) => (data[i * 4 + 3] ?? 0) > 128;
  if (solid(0) && solid(N - 1) && solid(N * (N - 1)) && solid(N * N - 1)) return null;
  let x0 = N, y0 = N, x1 = -1, y1 = -1;
  for (let i = 0; i < N * N; i++) {
    if (!solid(i)) continue;
    const x = i % N, y = (i / N) | 0;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  if (x1 < 0) return null;
  const u = 96 / N;
  const box = [x0 * u, y0 * u, (x1 + 1) * u, (y1 + 1) * u] as const;
  let best: ArtShape | null = null; let bestFit = 0;
  for (const kind of Object.keys(OUTLINES) as ShapeKind[]) {
    const s = place(kind, box);
    let both = 0, either = 0;
    for (let i = 0; i < N * N; i++) {
      const a = solid(i); const b = inside(s.points, ((i % N) + 0.5) * u, (((i / N) | 0) + 0.5) * u);
      if (a && b) both++;
      if (a || b) either++;
    }
    const fit = either ? both / either : 0;
    if (fit > bestFit) { bestFit = fit; best = s; }
  }
  return bestFit >= MIN_FIT ? best : null;
}

const known = new Map<string, ArtShape | null>();
/** The outline a piece of art already settled on, for copies of its tile (the drag ghost). */
export const knownShape = (src?: string) => (src ? known.get(src) : undefined) ?? null;

/**
 * The outline for a tile's art: null keeps the square tile. `fallback` stands in until the art
 * loads, or when there is none (an engram with missing art still draws as an engram). The art comes
 * through our own /api/bungie-img route, so the canvas can read it; if it can't, the fallback stays.
 */
export function useArtShape(src: string | undefined, fallback?: ShapeKind, enabled = true) {
  const initial = () => (src && known.has(src) ? known.get(src)! : fallback ? place(fallback) : null);
  const [shape, setShape] = useState<ArtShape | null>(enabled ? initial : null);
  const read = (img: HTMLImageElement | null) => {
    if (!enabled || !src || !img?.complete || !img.naturalWidth) return;
    let s = known.get(src);
    if (s === undefined) {
      try { s = classify(img); } catch { s = fallback ? place(fallback) : null; }
      // Named engrams keep an engram outline even if the fit is unsure.
      if (!s && fallback) s = place(fallback);
      known.set(src, s);
    }
    if (s?.kind !== shape?.kind || s?.points !== shape?.points) setShape(s);
  };
  return [enabled ? shape : null, read] as const;
}

const svgPoints = (s: ArtShape) => s.points.map(([x, y]) => `${x},${y}`).join(' ');
const pct = (v: number) => `${+(v / 0.96).toFixed(2)}%`;

/**
 * CSS for a shaped tile: the outline as a clip-path for square overlays (holofoil, the moving scrim),
 * and the top-left and top-right corners of the outline, where corner badges (lock, owned) sit.
 */
export function shapeStyle(s: ArtShape | null): CSSProperties | undefined {
  if (!s) return undefined;
  const tl = s.points.reduce((a, b) => (b[0] + b[1] < a[0] + a[1] ? b : a));
  const tr = s.points.reduce((a, b) => (96 - b[0] + b[1] < 96 - a[0] + a[1] ? b : a));
  return {
    '--shape-clip': `polygon(${s.points.map(([x, y]) => `${pct(x)} ${pct(y)}`).join(', ')})`,
    '--shape-tl-x': +(tl[0] / 96).toFixed(3), '--shape-tl-y': +(tl[1] / 96).toFixed(3),
    '--shape-tr-x': +(tr[0] / 96).toFixed(3), '--shape-tr-y': +(tr[1] / 96).toFixed(3),
  } as CSSProperties;
}
/** Class names for a shaped tile. */
export const shapeClass = (s: ArtShape | null) => (s ? ` tile--shaped is-${s.kind}` : '');

/**
 * Drawn under the art: the backplate (shows when art is missing or still loading) and the state
 * ring (focus, picked, just moved). The ring is a wide stroke centered on the outline, masked so only
 * a band outside the border and its gap shows: an offset ring that follows the shape, like the
 * square tiles' outline-offset and box-shadow rings.
 */
export function ShapeBack({ shape }: { shape: ArtShape }) {
  const p = svgPoints(shape);
  const cut = useId();
  return (
    <svg className="art-shape art-shape--back" viewBox="0 0 96 96" preserveAspectRatio="none" aria-hidden>
      {/* The gap between the border and a ring is cut out, so whatever is behind the tile shows through. */}
      <mask id={cut} maskUnits="userSpaceOnUse" x="-48" y="-48" width="192" height="192">
        <rect x="-48" y="-48" width="192" height="192" fill="white" />
        <polygon className="art-shape__cut" points={p} />
      </mask>
      <polygon className="art-shape__ring" points={p} mask={`url(#${cut})`} />
      <polygon className="art-shape__fill" points={p} />
    </svg>
  );
}

/** Drawn over the art: the tier border, on the outline. */
export function ShapeEdge({ shape }: { shape: ArtShape }) {
  return (
    <svg className="art-shape art-shape--edge" viewBox="0 0 96 96" preserveAspectRatio="none" aria-hidden>
      <polygon className="art-shape__edge" points={svgPoints(shape)} />
    </svg>
  );
}
