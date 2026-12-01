# Drag and hover performance (Dec 1, 2026)

Dragging an item trailed the cursor, and hovering tiles in the vault felt slow. Two CSS causes and
one React cause, measured on a synthetic 790-item inventory (3 characters, 550 vault items, one in
seven masterworked) in headless Chromium with the CPU slowed 4x to stand in for a busy machine.

| | Before | After |
|---|---|---|
| Drag: distance from ghost to pointer, median / worst 5% | 29 px / 131 px | 0 px / 0 px |
| Hover sweep: frame time, median / worst 5% | 183 ms / 233 ms | 17 ms / 50 ms |
| Hover sweep: frames slower than 50 ms | 274 of 301 | 8 of 671 |
| Compositor layers on the inventory | 169 | 9 |

## Causes

1. **The drag ghost eased toward the pointer.** The ghost is drawn with the `.tile` class, so it
   inherited the tile's hover transition (`transform 120ms`). Every pointer move restarted a
   120 ms ease, so the ghost always lagged behind. Fix: `.tile.drag-ghost { transition: none; }`.
2. **The masterwork holofoil multiplied compositor layers.** `.tile__holofoil` uses
   `mix-blend-mode: overlay`. A blend mode blends with whatever is behind the tile, so Chromium
   promoted every tile overlapping a blended one into its own layer (169 layers). Each hover frame
   re-sorted all of them (the "Layerize" step took about 27 ms per frame, before throttling). Fix:
   `isolation: isolate` on `.tile`, so the blend stays inside its own tile. The look is unchanged:
   the foil only ever covered the tile's own art.
3. **Showing the hovercard re-rendered the whole app.** The hovered item was state on `App`, so
   each card show, and each leave while a card was up, re-rendered the app around 1,000 tiles.
   Fix: the state moved into a small `HoverLayer` component, and the app's hover api talks to it
   through a ref.

## Re-running the measurement

```
node docs/performance/gen-fixture.mjs        # writes docs/performance/fixture/ (synthetic, gitignored)
pnpm build
node docs/performance/perf.mjs apps/web/dist ['<extra css to inject>']
```

`perf.mjs` routes the built app and a fake `/api/inventory` inside Playwright, presses a vault tile,
drags it 60 steps while measuring ghost-to-pointer distance, then sweeps 60 tiles and records
frame times. The fixture holds no account data.
