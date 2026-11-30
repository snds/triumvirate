// Weapons for sale at vendors, read like inventory rows so the roll appraiser can grade them.
// Bungie returns vendor sale items with the same socket and plug components as owned items,
// keyed by sale index instead of instance id, so we dress them up as a vault and reuse summarizeProfile.
import type { DestinyProfileResponse, DestinyVendorResponse, DestinyVendorsResponse } from 'bungie-api-ts/destiny2';
import type { ManifestTables } from './manifest.ts';
import { summarizeProfile, VAULT_BUCKET, type ItemRow } from './vault.ts';

export interface VendorRow extends ItemRow {
  vendorHash: number;
  vendorName: string;
  /** The character whose vendor list this came from (offers can differ per class). */
  characterId: string;
}

/** Legendary and exotic weapons on offer, one row per distinct roll (characters often see the same one). */
export function vendorWeapons(
  responses: { characterId: string; vendors: DestinyVendorsResponse }[],
  manifest: ManifestTables,
  vendorName: (hash: number) => string,
  /** Also read rolled armor (stats), for the Vendors screen. Off for the roll appraiser. */
  /** `previews`: also list weapons and armor Bungie sent without a roll, from their definitions (`rollUnknown`). */
  opts: { armor?: boolean; dedupe?: boolean; previews?: boolean } = {},
): VendorRow[] {
  const dedupe = opts.dedupe ?? true;
  const out: VendorRow[] = [];
  const seen = new Set<string>();
  for (const { characterId, vendors } of responses) {
    for (const [vh, set] of Object.entries(vendors.sales?.data ?? {})) {
      const vendorHash = Number(vh);
      const comps = vendors.itemComponents?.[vendorHash];
      const items: DestinyProfileResponse['profileInventory'] = { data: { items: [] }, privacy: 1 } as never;
      const ids = new Map<string, string>();
      const unknown = new Set<string>();
      const fake = { instances: {}, sockets: {}, reusablePlugs: {}, stats: {} } as Record<string, Record<string, unknown>>;
      for (const [idx, sale] of Object.entries(set.saleItems ?? {})) {
        const def = manifest.items[sale.itemHash];
        // Only weapons that roll perks (and, when asked, armor that rolls stats).
        const wanted = def?.itemType === 3 || (opts.armor && def?.itemType === 2);
        const sockets = comps?.sockets?.data?.[Number(idx)];
        // Without sockets there's no roll to read; it can still show as a preview from its definition, when asked.
        if (!wanted || (!sockets && !opts.previews)) continue;
        const id = `vendor-${vendorHash}-${idx}`;
        ids.set(id, idx);
        (items.data!.items as unknown[]).push({ itemHash: sale.itemHash, itemInstanceId: id, bucketHash: VAULT_BUCKET, state: 0, transferStatus: 2, quantity: 1 });
        if (sockets) {
          fake.sockets![id] = sockets;
          fake.reusablePlugs![id] = comps?.reusablePlugs?.data?.[Number(idx)];
          fake.stats![id] = comps?.stats?.data?.[Number(idx)];
        } else unknown.add(id);
        fake.instances![id] = comps?.instances?.data?.[Number(idx)];
      }
      if (!ids.size) continue;
      const profile = {
        profileInventory: items,
        itemComponents: Object.fromEntries(Object.entries(fake).map(([k, data]) => [k, { data }])),
      } as unknown as DestinyProfileResponse;
      for (const row of summarizeProfile(profile, manifest)) {
        if (row.tier !== 'Legendary' && row.tier !== 'Exotic') continue;
        const key = `${row.itemHash}:${(row.perks ?? []).map((c) => c.map((p) => p.hash).join(',')).join('|')}:${JSON.stringify(row.stats ?? {})}`;
        if (dedupe && seen.has(key)) continue;
        seen.add(key);
        const name = vendorName(vendorHash);
        const { movable: _m, pullOnly: _p, ...rest } = row;
        out.push({ ...rest, location: name, owner: `vendor:${vendorHash}`, vendorHash, vendorName: name, characterId, ...(unknown.has(row.instanceId!) ? { rollUnknown: true } : {}) });
      }
    }
  }
  return out;
}

/** DestinyItemType.None with no type name: placeholder sales, some of which link to a vendor sub-page. */
export function placeholderSaleHashes(vendors: DestinyVendorsResponse, manifest: ManifestTables): number[] {
  const out = new Set<number>();
  for (const set of Object.values(vendors.sales?.data ?? {})) {
    for (const s of Object.values(set.saleItems ?? {})) {
      const d = manifest.items[s.itemHash];
      if (d && d.itemType === 0 && !d.itemTypeDisplayName) out.add(s.itemHash);
    }
  }
  return [...out];
}

/**
 * Sub-pages (Xûr's "Strange Gear", a vendor's "Weapons" page) that a sale links to but the
 * all-vendors response left out. Their stock, rolled weapons included, only comes from asking
 * for that one vendor.
 */
export function missingSubVendors(vendors: DestinyVendorsResponse, manifest: ManifestTables, link: (itemHash: number) => number | undefined): number[] {
  const have = new Set(Object.keys(vendors.sales?.data ?? {}).map(Number));
  const out = new Set<number>();
  for (const h of placeholderSaleHashes(vendors, manifest)) {
    const v = link(h);
    if (v && !have.has(v)) out.add(v);
  }
  return [...out];
}

/** Folds single-vendor responses into an all-vendors response, so one reader handles both. */
export function mergeVendorResponses(vendors: DestinyVendorsResponse, singles: { vendorHash: number; response: DestinyVendorResponse }[]): DestinyVendorsResponse {
  if (!singles.length) return vendors;
  const dict = <T>(c: { data?: Record<string, T> } | undefined, add: Record<string, T>) => ({ ...c, data: { ...c?.data, ...add } }) as never;
  const pick = <T>(f: (r: DestinyVendorResponse) => T | undefined) =>
    Object.fromEntries(singles.map((s) => [s.vendorHash, f(s.response)]).filter(([, v]) => v !== undefined)) as Record<string, T>;
  return {
    ...vendors,
    vendors: dict(vendors.vendors, pick((r) => r.vendor?.data)),
    categories: dict(vendors.categories, pick((r) => r.categories?.data)),
    sales: dict(vendors.sales, pick((r) => (r.sales?.data ? { saleItems: r.sales.data } : undefined))),
    itemComponents: { ...vendors.itemComponents, ...pick((r) => r.itemComponents) },
  };
}

/**
 * Vendors in the response selling weapons (or, when asked, armor) whose roll data Bungie left out.
 * The single-vendor call does send sockets, so these are worth asking for one at a time.
 */
export function vendorsMissingRolls(vendors: DestinyVendorsResponse, manifest: ManifestTables, opts: { armor?: boolean } = {}): number[] {
  const out: number[] = [];
  for (const [vh, set] of Object.entries(vendors.sales?.data ?? {})) {
    const sockets = vendors.itemComponents?.[Number(vh)]?.sockets?.data ?? {};
    const lacking = Object.entries(set.saleItems ?? {}).some(([idx, s]) => {
      const t = manifest.items[s.itemHash]?.itemType;
      return (t === 3 || (opts.armor && t === 2)) && !sockets[Number(idx)];
    });
    if (lacking) out.push(Number(vh));
  }
  return out;
}
