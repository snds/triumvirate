// New drops: when the server first saw each item instance. Kept on the server (not per browser),
// so every device agrees on what's new and a fresh browser never calls the whole vault "new".
// Bungie has no acquisition date for an item, so "first seen in a sync" is the stand-in.

const DAY = 86_400_000;
/** An item missing from syncs this long is treated as dismantled and forgotten. */
export const GONE_AFTER = 30 * DAY;

export interface DropLedger {
  /** When tracking started (ISO). Everything owned then counts as old. */
  startedAt: string;
  /**
   * Highest instance id owned when tracking started. Bungie hands out ids in rising order, so an
   * id at or below this was made before tracking began, even if a sync only now turns it up.
   */
  floor: string;
  /** Instance id to first-seen time (epoch ms). 0 means "owned before tracking began". */
  seen: Record<string, number>;
  /**
   * Ids missing from the latest sync, to when they went missing. They keep their first-seen time
   * for a while, so a sync that briefly misses part of the profile can't make them new again.
   */
  gone: Record<string, number>;
}

export interface DropEntry { instanceId: string; at: string }

const asId = (id: string) => (/^\d+$/.test(id) ? BigInt(id) : undefined);
const maxId = (ids: Iterable<string>) => {
  let top = 0n;
  for (const id of ids) { const n = asId(id); if (n !== undefined && n > top) top = n; }
  return top.toString();
};
const belowFloor = (id: string, floor: string) => { const n = asId(id); return n === undefined || n <= BigInt(floor); };

/**
 * Starts the ledger. With no history every item counts as old. `history` (oldest first, such as
 * the saved daily digests) backdates items that arrived since the oldest one, so a new install
 * still shows the last few weeks of drops: an item first listed in a later digest is dated to it.
 */
export function seedDrops(ids: string[], now: Date, history: { at: string; ids: string[] }[] = []): DropLedger {
  const sorted = [...history].sort((a, b) => a.at.localeCompare(b.at));
  const base = sorted[0];
  const floor = maxId(base ? base.ids : ids);
  const seen: Record<string, number> = {};
  if (base) {
    for (const id of base.ids) seen[id] = 0;
    for (const h of sorted.slice(1)) {
      const at = Date.parse(h.at);
      for (const id of h.ids) if (!(id in seen)) seen[id] = belowFloor(id, floor) ? 0 : at;
    }
  }
  const t = now.getTime();
  const out: DropLedger = { startedAt: (base ? new Date(base.at) : now).toISOString(), floor, seen: {}, gone: {} };
  // Only what's owned now; an item listed back then but gone since doesn't need remembering.
  for (const id of ids) out.seen[id] = id in seen ? seen[id]! : base && !belowFloor(id, floor) ? t : 0;
  return out;
}

/** Folds one sync into the ledger. `added` is what arrived just now; `changed` says whether to save. */
export function updateDrops(prev: DropLedger, ids: string[], now: Date): { ledger: DropLedger; added: string[]; changed: boolean } {
  const t = now.getTime();
  const seen = { ...prev.seen };
  const gone = { ...prev.gone };
  const present = new Set(ids);
  const added: string[] = [];
  let changed = false;
  for (const id of ids) {
    if (id in gone) { delete gone[id]; changed = true; }
    if (id in seen) continue;
    seen[id] = belowFloor(id, prev.floor) ? 0 : t;
    if (seen[id]) added.push(id);
    changed = true;
  }
  for (const id of Object.keys(seen)) {
    if (present.has(id)) continue;
    if (!(id in gone)) { gone[id] = t; changed = true; }
    else if (t - gone[id]! >= GONE_AFTER) { delete gone[id]; delete seen[id]; changed = true; }
  }
  return { ledger: { ...prev, seen, gone }, added, changed };
}

/** Items you still own that were first seen at or after `since`, newest first. */
export function recentDrops(ledger: DropLedger, since: Date): DropEntry[] {
  const from = since.getTime();
  return Object.entries(ledger.seen)
    .filter(([id, at]) => at > 0 && at >= from && !(id in ledger.gone))
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || b[0].localeCompare(a[0]))
    .map(([instanceId, at]) => ({ instanceId, at: new Date(at).toISOString() }));
}

export type DropWindow = 'day' | 'week' | 'month';
export const DROP_WINDOW_DAYS: Record<DropWindow, number> = { day: 1, week: 7, month: 30 };
