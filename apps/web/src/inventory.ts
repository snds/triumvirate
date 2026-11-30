// Pure view logic: filtering and grouping items for display. No React here, so it's easy to test.
import type { AppraisedItem, ItemRow } from '@triumvirate/core';
import { POSTMASTER_BUCKET } from '@triumvirate/core/browser';

export type Kind = 'all' | 'weapons' | 'armor';

/** Gear slots in in-game order. Anything else is grouped under "Other". */
export const SLOT_ORDER = [
  'Kinetic Weapons', 'Energy Weapons', 'Power Weapons',
  'Helmet', 'Gauntlets', 'Chest Armor', 'Leg Armor', 'Class Armor', 'Ghost',
];
/**
 * Rows of the inventory grid, shared by every character column and the vault so each slot lines
 * up across them, like DIM: a helmet sent to the vault lands in the same row it left, so nothing
 * scrolls. Columns place each part with `gridRow: rowOf(...)`.
 */
export const INVENTORY_ROWS = ['header', 'top', ...SLOT_ORDER, 'Other', 'postmaster'] as const;
/** 1-based CSS grid row for a header, slot name, or 'postmaster'. */
export const rowOf = (name: string): number => {
  const i = (INVENTORY_ROWS as readonly string[]).indexOf(name);
  return (i < 0 ? INVENTORY_ROWS.indexOf('Other') : i) + 1;
};

const WEAPON = 3;
const ARMOR = 2;

export function matches(item: AppraisedItem, query: string, kind: Kind): boolean {
  if (kind === 'weapons' && item.itemType !== WEAPON) return false;
  if (kind === 'armor' && item.itemType !== ARMOR) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  // Every word must appear somewhere, so "solar hand" finds Solar hand cannons and "god" finds god rolls.
  const hay = `${item.name} ${item.type} ${item.tier} ${item.damage ?? ''} ${item.appraisal?.verdict ?? ''}`.toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

export interface SlotGroup<T extends ItemRow = ItemRow> {
  slot: string;
  items: T[];
}

/**
 * Groups items by slot in game order; "Other" collects the rest when `includeOther`.
 * Within a slot: equipped first, then highest power, then name.
 */
/**
 * `recent` maps instance id to when you last moved it. Recently moved items sort to the front of
 * their slot (newest first), like DIM, since moves usually mean you're about to use them.
 */
/**
 * Weapons you own more than one copy of, anywhere: every character (equipped or carried), the
 * vault, and the postmaster. Copies share an item hash, so their rolls can be weighed side by side.
 */
export function duplicateWeaponHashes(items: ItemRow[]): Set<number> {
  const seen = new Map<number, number>();
  for (const i of items) if (i.itemType === 3 && i.instanceId) seen.set(i.itemHash, (seen.get(i.itemHash) ?? 0) + 1);
  return new Set([...seen].filter(([, n]) => n > 1).map(([h]) => h));
}

/** `copiesTogether` sorts by name first, so copies of one weapon sit side by side. */
export function groupBySlot<T extends ItemRow>(items: T[], includeOther: boolean, recent: Record<string, number> = {}, copiesTogether = false): SlotGroup<T>[] {
  const movedAt = (i: T) => (i.instanceId && recent[i.instanceId]) || 0;
  const bySlot = new Map<string, T[]>();
  for (const item of items) {
    const slot = SLOT_ORDER.includes(item.bucket) ? item.bucket : 'Other';
    if (slot === 'Other' && !includeOther) continue;
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), item]);
  }
  return [...SLOT_ORDER, 'Other']
    .filter((slot) => bySlot.has(slot))
    .map((slot) => ({
      slot,
      items: bySlot.get(slot)!.sort(copiesTogether
        ? (a, b) => a.name.localeCompare(b.name) || a.itemHash - b.itemHash || (b.power ?? 0) - (a.power ?? 0)
        // Equipped status doesn't count: character columns show equipped items in their own spot,
        // and in the collapsed vault they follow the same order as everything else.
        : (a, b) => movedAt(b) - movedAt(a) || (b.power ?? 0) - (a.power ?? 0) || a.name.localeCompare(b.name),
      ),
    }));
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

/** Items waiting at a character's postmaster. */
export const isPostmaster = (i: { bucketHash?: number }) => i.bucketHash === POSTMASTER_BUCKET;

type MoveCheckFn<T> = (item: T, to: string, items: T[], account?: AccountLike) => { ok: true } | { ok: false; reason: string; quiet?: boolean };
interface AccountLike { vault: { used: number; capacity: number } }

/**
 * Plans moving several items to one place, checking each against the inventory as it will be after
 * the ones before it land: five helmets for a character with room for three sends three. Items
 * already there are left out quietly; the rest that can't go come back with the reason.
 */
export function planBulkMove<T extends { owner: string; instanceId?: string }>(
  picked: T[], to: string, items: T[], account: AccountLike | undefined, check: MoveCheckFn<T>,
): { go: T[]; skip: { item: T; reason: string }[] } {
  let working = items;
  let used = account?.vault.used ?? 0;
  const go: T[] = [];
  const skip: { item: T; reason: string }[] = [];
  for (const item of picked) {
    const res = check(item, to, working, account && { vault: { ...account.vault, used } });
    if (!res.ok) {
      if (!res.quiet) skip.push({ item, reason: res.reason });
      continue;
    }
    go.push(item);
    used += (to === 'vault' ? 1 : 0) - (item.owner === 'vault' ? 1 : 0);
    working = working.map((i) => (i === item ? { ...i, owner: to } : i));
  }
  return { go, skip };
}
