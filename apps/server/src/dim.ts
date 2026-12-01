// DIM loadout links pasted into the chat. Short links (dim.gg/<shareId>/<name>) are read from DIM's
// public share endpoint; long links carry the loadout as JSON in the `loadout` query parameter.
// The result is a plain summary with names and the player's own item ids, for the agent to read.
import type { AppraisedItem, ManifestTables } from '@triumvirate/core';

const SHORT = /https?:\/\/(?:www\.)?dim\.gg\/([a-z0-9]{5,16})(?:\/[^\s)<>\]]*)?/gi;
const LONG = /https?:\/\/(?:app|beta)\.destinyitemmanager\.com\/[^\s)<>\]]*[?&]loadout=[^\s)<>\]]+/gi;
const SHARE_API = 'https://api.destinyitemmanager.com/loadout_share';

/** Every DIM loadout link in a message, in order, without repeats. */
export function findDimLinks(text: string): string[] {
  const found = [...text.matchAll(SHORT), ...text.matchAll(LONG)].sort((a, b) => a.index! - b.index!).map((m) => m[0]);
  return [...new Set(found)];
}

/** The parts of DIM's Loadout shape this reads (from @destinyitemmanager/dim-api-types). */
export interface DimLoadout {
  name?: string;
  notes?: string;
  classType?: number;
  equipped?: DimItem[];
  unequipped?: DimItem[];
  parameters?: {
    statConstraints?: { statHash: number; minTier?: number; maxTier?: number; minStat?: number; maxStat?: number }[];
    mods?: number[];
    modsByBucket?: Record<string, number[]>;
    exoticArmorHash?: number;
    artifactUnlocks?: { unlockedItemHashes?: number[]; seasonNumber?: number };
    query?: string;
    setBonuses?: Record<string, number>;
  };
}
interface DimItem { id?: string; hash: number; socketOverrides?: Record<string, number> }

/** Reads the loadout behind a link. Throws with a plain message when it can't. */
export async function fetchDimLoadout(link: string, fetchFn: typeof fetch = fetch): Promise<DimLoadout> {
  const short = /dim\.gg\/([a-z0-9]{5,16})/i.exec(link);
  if (short) {
    const res = await fetchFn(`${SHARE_API}?shareId=${encodeURIComponent(short[1]!.toLowerCase())}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) throw new Error('DIM has no loadout at that link. Unvisited share links expire after a week.');
    if (!res.ok) throw new Error(`DIM didn't answer (${res.status}).`);
    const body = (await res.json()) as { loadout?: DimLoadout };
    if (!body.loadout) throw new Error('DIM sent back no loadout.');
    return body.loadout;
  }
  const raw = new URL(link).searchParams.get('loadout');
  if (!raw) throw new Error('That DIM link has no loadout in it.');
  for (const decode of [(s: string) => s, (s: string) => Buffer.from(s, 'base64url').toString('utf8')]) {
    try { return JSON.parse(decode(raw)) as DimLoadout; } catch { /* try the next encoding */ }
  }
  throw new Error("Couldn't read the loadout in that DIM link.");
}

const CLASSES = ['Titan', 'Hunter', 'Warlock'];
const ITEM_TYPE = { armor: 2, weapon: 3, subclass: 16 } as const;

/**
 * The loadout in names, with the player's matching copies. `yours` is the exact copy DIM saved
 * when the player owns it; `copies` are other copies of the same item they own.
 */
export function describeDimLoadout(l: DimLoadout, m: ManifestTables, owned: AppraisedItem[]) {
  const def = (h: number) => m.items[h];
  const name = (h: number) => def(h)?.displayProperties?.name || `Unknown item ${h}`;
  const byHash = new Map<number, AppraisedItem[]>();
  for (const i of owned) byHash.set(i.itemHash, [...(byHash.get(i.itemHash) ?? []), i]);
  const ids = new Set(owned.map((i) => i.instanceId));
  const plugs = (o?: Record<string, number>) => Object.values(o ?? {}).map(name);
  const gear = (it: DimItem) => {
    const d = def(it.hash);
    const yours = it.id && ids.has(it.id) ? it.id : undefined;
    const copies = (byHash.get(it.hash) ?? []).map((i) => i.instanceId).filter((id) => id && id !== yours);
    return {
      name: name(it.hash),
      type: d?.itemTypeDisplayName,
      tier: d?.inventory?.tierTypeName,
      ...(yours ? { yours } : {}),
      ...(copies.length ? { copies: copies.slice(0, 5) } : {}),
      ...(!yours && !copies.length ? { owned: false } : {}),
      ...(it.socketOverrides && Object.keys(it.socketOverrides).length ? { perks: plugs(it.socketOverrides) } : {}),
    };
  };
  const items = [...(l.equipped ?? []), ...(l.unequipped ?? [])];
  const of = (t: number) => items.filter((i) => def(i.hash)?.itemType === t);
  const sub = of(ITEM_TYPE.subclass)[0];
  const p = l.parameters ?? {};
  const counted = (hashes: number[]) => {
    const n = new Map<string, number>();
    for (const h of hashes) n.set(name(h), (n.get(name(h)) ?? 0) + 1);
    return [...n].map(([k, v]) => (v > 1 ? `${k} x${v}` : k));
  };
  const stat = (c: NonNullable<typeof p.statConstraints>[number]) => {
    const label = m.stats[c.statHash]?.displayProperties?.name || `Stat ${c.statHash}`;
    // Newer loadouts store stat values; older ones store tiers of 10.
    const min = c.minStat ?? (c.minTier !== undefined ? c.minTier * 10 : undefined);
    const max = c.maxStat ?? (c.maxTier !== undefined && c.maxTier < 10 ? c.maxTier * 10 : undefined);
    return [label, min ? `at least ${min}` : '', max !== undefined ? `at most ${max}` : ''].filter(Boolean).join(' ');
  };
  return {
    name: l.name || 'Untitled loadout',
    class: l.classType !== undefined ? CLASSES[l.classType] : undefined,
    ...(l.notes ? { notes: l.notes.slice(0, 1000) } : {}),
    ...(sub ? { subclass: { name: name(sub.hash), setup: plugs(sub.socketOverrides) } } : {}),
    weapons: of(ITEM_TYPE.weapon).map(gear),
    armor: of(ITEM_TYPE.armor).map(gear),
    ...(p.exoticArmorHash && p.exoticArmorHash > 0 ? { exoticArmor: name(p.exoticArmorHash) } : {}),
    ...(p.statConstraints?.length ? { statPriority: p.statConstraints.map(stat) } : {}),
    ...(p.mods?.length ? { armorMods: counted(p.mods) } : {}),
    ...(p.modsByBucket && Object.keys(p.modsByBucket).length ? { otherMods: counted(Object.values(p.modsByBucket).flat()) } : {}),
    ...(p.artifactUnlocks?.unlockedItemHashes?.length ? { artifactPerks: p.artifactUnlocks.unlockedItemHashes.map(name) } : {}),
    ...(p.setBonuses && Object.keys(p.setBonuses).length
      ? { setBonuses: Object.entries(p.setBonuses).map(([h, n]) => `${m.itemSets?.[h]?.name ?? `Set ${h}`} (${n} pieces)`) } : {}),
    ...(p.query ? { optimizerSearch: p.query } : {}),
  };
}

/**
 * Reads each DIM link once per server run: share links don't change, and the chat sends the
 * whole history with every question.
 */
export function createDimReader(fetchFn: typeof fetch = fetch) {
  const cache = new Map<string, Promise<DimLoadout>>();
  return (link: string) => {
    let hit = cache.get(link);
    if (!hit) {
      hit = fetchDimLoadout(link, fetchFn);
      cache.set(link, hit);
      hit.catch(() => cache.delete(link)); // a failure can be retried on the next question
    }
    return hit;
  };
}
