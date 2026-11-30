// One badge for marks pinned to a tile's corner (community PvE/PvP pick, "a more popular option").
// It sits inside the tile as a corner tab: its outer corner shares the tile's radius and its
// outer edges cover the tile's 1px border, so it never pokes past the tile or gets clipped.
// Size, glyph, inset, radii, and the optical nudge are component tokens (--corner-badge-*).
import type { ReactNode } from 'react';

export type BadgeCorner = 'top-end' | 'top-start';
export type BadgeTone = 'pve' | 'pvp' | 'both' | 'better';

export function CornerBadge({ corner = 'top-end', tone, label, children }: {
  corner?: BadgeCorner; tone: BadgeTone; label: string; children: ReactNode;
}) {
  return (
    <span className={`corner-badge corner-badge--${corner} corner-badge--${tone}`} title={label} aria-hidden="true">
      <span className="corner-badge__glyph">{children}</span>
    </span>
  );
}
