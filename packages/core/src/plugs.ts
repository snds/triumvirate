// Planning plug changes by name: a subclass setup (super, abilities, aspects, fragments) and armor
// or weapon mods. The server carries the plan out with Bungie's InsertSocketPlugFree, one plug at a time.
//
// Names come from people and from the agent, so matching is forgiving ("nova bomb cataclysm" finds
// "Nova Bomb: Cataclysm") but never guesses between two different plugs.
import type { DestinyProfileResponse } from 'bungie-api-ts/destiny2';
import type { ManifestTables } from './manifest.ts';
import { SUBCLASS_BUCKET, elementName } from './vault.ts';

type Tables = Pick<ManifestTables, 'items' | 'extras'>;

/** One plug to insert. `name` is the plug's real name, for saying what changed. */
export interface PlugInsert {
  socketIndex: number;
  plugHash: number;
  name: string;
  /** "aspects", "grenades", "mod"… for messages. Clearing a socket uses the slot's empty plug. */
  slot: string;
  clear?: boolean;
}

export interface PlugPlan {
  inserts: PlugInsert[];
  /** Asked-for parts that can't be placed, in plain words. Nothing in the plan depends on them. */
  problems: string[];
}

export interface SubclassWant {
  /** Arc, Solar, Void, Stasis, Strand, or Prismatic. Leave out for the equipped subclass. */
  element?: string;
  super?: string;
  grenade?: string;
  melee?: string;
  classAbility?: string;
  movement?: string;
  /** The full list; sockets holding anything else are emptied. Leave out to keep what's there. */
  aspects?: string[];
  fragments?: string[];
}

export interface SubclassPlan extends PlugPlan {
  instanceId: string;
  itemHash: number;
  /** "Voidwalker", "Prismatic Warlock". */
  name: string;
  element: string;
  /** The subclass isn't the one equipped, so it gets equipped first. */
  equip: boolean;
  /** The setup the plan ends with, by slot, as real names (for saving into a loadout). */
  result: Record<string, string[]>;
}

/** Lowercase letters and digits only, so punctuation and spacing don't matter. */
export const plugKey = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

const ELEMENT_KEYS: Record<string, string> = { arc: 'arc', solar: 'solar', void: 'void', stasis: 'stasis', strand: 'strand', prismatic: 'prism', prism: 'prism' };
const CLASS_KEYS = ['titan', 'hunter', 'warlock'];
const ABILITY_SLOTS: [keyof SubclassWant, string][] = [
  ['super', 'supers'], ['grenade', 'grenades'], ['melee', 'melee'], ['classAbility', 'class_abilities'], ['movement', 'movement'],
];
const SLOT_LABEL: Record<string, string> = {
  supers: 'super', grenades: 'grenade', melee: 'melee', class_abilities: 'class ability', movement: 'jump', aspects: 'aspect', fragments: 'fragment',
};

/** Plug hashes by name key, for every item with a plug category. Built once per manifest. */
const nameIndex = new WeakMap<object, Map<string, number[]>>();
function byName(manifest: Tables): Map<string, number[]> {
  const extras = manifest.extras ?? {};
  let idx = nameIndex.get(extras);
  if (idx) return idx;
  idx = new Map();
  for (const [hash, x] of Object.entries(extras)) {
    if (!x.plugCategory) continue;
    const name = manifest.items[hash]?.displayProperties.name;
    if (!name) continue;
    const k = plugKey(name);
    const list = idx.get(k) ?? [];
    list.push(Number(hash));
    idx.set(k, list);
  }
  nameIndex.set(extras, idx);
  return idx;
}

type PlugStates = Record<string, { plugItemHash: number; canInsert: boolean; enabled: boolean }[]>;
/** Plugs this character (or the account) has unlocked, from the plug sets that come with sockets. */
function unlockedPlugs(profile: DestinyProfileResponse, characterId?: string): Set<number> {
  const out = new Set<number>();
  const take = (sets?: PlugStates) => {
    for (const list of Object.values(sets ?? {})) for (const p of list) if (p.canInsert && p.enabled) out.add(p.plugItemHash);
  };
  take(profile.profilePlugSets?.data?.plugs as PlugStates | undefined);
  if (characterId) take(profile.characterPlugSets?.data?.[characterId]?.plugs as PlugStates | undefined);
  else for (const c of Object.values(profile.characterPlugSets?.data ?? {})) take(c.plugs as PlugStates);
  return out;
}

/**
 * The plug a name means, among those `fits` allows. An exact name wins; otherwise a unique partial
 * match ("cataclysm" for "Nova Bomb: Cataclysm"). Several copies of one name (old versions) resolve
 * to one the player has unlocked. Returns an error sentence when it can't decide.
 */
function resolve(name: string, manifest: Tables, fits: (hash: number) => boolean, unlocked: Set<number>, what: string):
  { hash: number; name: string } | { error: string } {
  const idx = byName(manifest);
  const k = plugKey(name);
  const pick = (hashes: number[]) => hashes.find((h) => unlocked.has(h)) ?? hashes[0]!;
  const exact = (idx.get(k) ?? []).filter(fits);
  if (exact.length) {
    const h = pick(exact);
    return { hash: h, name: manifest.items[h]!.displayProperties.name };
  }
  // Partial: every word of the ask appears in the name.
  const words = k.split(' ').filter(Boolean);
  const partial = new Map<string, number[]>();
  if (words.length) {
    for (const [key, hashes] of idx) {
      if (!words.every((w) => key.split(' ').includes(w))) continue;
      const ok = hashes.filter(fits);
      if (ok.length) partial.set(key, ok);
    }
  }
  if (partial.size === 1) {
    const h = pick([...partial.values()][0]!);
    return { hash: h, name: manifest.items[h]!.displayProperties.name };
  }
  if (partial.size > 1) {
    const names = [...partial.values()].map((hs) => manifest.items[hs[0]!]!.displayProperties.name).slice(0, 5);
    return { error: `"${name}" could be ${names.join(', ')}. Say which ${what}.` };
  }
  return { error: `No ${what} named "${name}" fits here.` };
}

const socketsOf = (profile: DestinyProfileResponse, instanceId: string) =>
  (profile.itemComponents?.sockets?.data?.[instanceId]?.sockets ?? []) as { plugHash?: number; isEnabled: boolean; isVisible: boolean }[];
const isEmptyPlug = (manifest: Tables, hash?: number) => !hash || /^empty\b/i.test(manifest.items[hash]?.displayProperties.name ?? '');

/** The subclasses a character has, with each one's element key ("void", "prism"). */
export function characterSubclasses(profile: DestinyProfileResponse, manifest: Tables, characterId: string) {
  const equipped = profile.characterEquipment?.data?.[characterId]?.items ?? [];
  const carried = profile.characterInventories?.data?.[characterId]?.items ?? [];
  return [...equipped.map((i) => ({ i, equipped: true })), ...carried.map((i) => ({ i, equipped: false }))]
    .filter(({ i }) => i.bucketHash === SUBCLASS_BUCKET && i.itemInstanceId)
    .map(({ i, equipped }) => {
      // The element is in the plug categories of its sockets, e.g. "warlock.void.supers".
      let element = '';
      for (const s of socketsOf(profile, i.itemInstanceId!)) {
        const m = /^(?:titan|hunter|warlock)\.(\w+)\.supers$/.exec(manifest.extras?.[s.plugHash ?? 0]?.plugCategory ?? '');
        if (m) { element = m[1]!; break; }
      }
      return { instanceId: i.itemInstanceId!, itemHash: i.itemHash, equipped, element, name: manifest.items[i.itemHash]?.displayProperties.name ?? 'Subclass' };
    });
}

/**
 * Plans a subclass setup for one character: which subclass (equipping it if it's not the current
 * one) and every socket that needs a different plug. Parts already in place stay where they are.
 */
export function planSubclass(
  profile: DestinyProfileResponse, manifest: Tables, characterId: string, want: SubclassWant,
): SubclassPlan | { error: string } {
  const classType = profile.characters?.data?.[characterId]?.classType;
  if (classType === undefined) return { error: 'Unknown character.' };
  const cls = CLASS_KEYS[classType]!;
  const subs = characterSubclasses(profile, manifest, characterId);
  let sub = subs.find((s) => s.equipped);
  if (want.element) {
    const el = ELEMENT_KEYS[want.element.toLowerCase().trim()];
    if (!el) return { error: `${want.element} isn't an element. Use Arc, Solar, Void, Stasis, Strand, or Prismatic.` };
    sub = subs.find((s) => s.element === el);
    if (!sub) return { error: `This character doesn't have the ${elementName(el)} subclass.` };
  }
  if (!sub) return { error: 'This character has no subclass equipped.' };
  const el = sub.element;
  const unlocked = unlockedPlugs(profile, characterId);
  const sockets = socketsOf(profile, sub.instanceId);
  const cat = (h?: number) => manifest.extras?.[h ?? 0]?.plugCategory ?? '';
  /** A plug fits a slot when it's this class and element's, or the element's shared one. */
  const fitsSlot = (slot: string) => (h: number) => {
    const c = cat(h);
    return c === `${cls}.${el}.${slot}` || c === `shared.${el}.${slot}`;
  };
  // Socket indexes per slot, read from what's in them now ("shared.fragments" for empty fragment sockets).
  const slots = new Map<string, number[]>();
  sockets.forEach((s, n) => {
    const m = /\.(supers|grenades|melee|class_abilities|movement|aspects|fragments)$/.exec(cat(s.plugHash));
    if (m) slots.set(m[1]!, [...(slots.get(m[1]!) ?? []), n]);
  });

  const inserts: PlugInsert[] = [];
  const problems: string[] = [];
  const result: Record<string, string[]> = {};
  const nameOf = (h?: number) => (h ? manifest.items[h]?.displayProperties.name ?? '' : '');

  // Single-socket abilities.
  for (const [field, slot] of ABILITY_SLOTS) {
    const at = slots.get(slot)?.[0];
    const current = at === undefined ? undefined : sockets[at]!.plugHash;
    const asked = want[field] as string | undefined;
    if (!asked) { if (current) result[slot] = [nameOf(current)]; continue; }
    if (at === undefined) { problems.push(`This subclass has no ${SLOT_LABEL[slot]} slot.`); continue; }
    const r = resolve(asked, manifest, fitsSlot(slot), unlocked, SLOT_LABEL[slot]!);
    if ('error' in r) { problems.push(r.error); if (current) result[slot] = [nameOf(current)]; continue; }
    result[slot] = [r.name];
    if (r.hash !== current) inserts.push({ socketIndex: at, plugHash: r.hash, name: r.name, slot });
  }

  // Aspects, then fragments: the aspects decide how many fragment sockets open up.
  for (const slot of ['aspects', 'fragments'] as const) {
    const at = slots.get(slot) ?? [];
    const asked = want[slot];
    if (!asked) {
      const names = at.map((n) => sockets[n]!.plugHash).filter((h) => !isEmptyPlug(manifest, h)).map(nameOf);
      if (names.length) result[slot] = names;
      continue;
    }
    // Resolve every name first, dropping repeats (the game allows each once).
    const wanted: { hash: number; name: string }[] = [];
    for (const name of asked) {
      const r = resolve(name, manifest, fitsSlot(slot), unlocked, SLOT_LABEL[slot]!);
      if ('error' in r) problems.push(r.error);
      else if (!wanted.some((w) => w.hash === r.hash)) wanted.push(r);
    }
    if (wanted.length > at.length) {
      problems.push(`Only ${at.length} ${SLOT_LABEL[slot]}s fit; left out ${wanted.slice(at.length).map((w) => w.name).join(', ')}.`);
      wanted.length = at.length;
    }
    // Keep the ones already slotted; fill the rest into the free sockets in order.
    const keep = new Set<number>();
    const todo = wanted.filter((w) => {
      const n = at.find((i) => !keep.has(i) && sockets[i]!.plugHash === w.hash);
      if (n === undefined) return true;
      keep.add(n);
      return false;
    });
    const free = at.filter((i) => !keep.has(i));
    const fills: PlugInsert[] = [];
    for (const w of todo) {
      const n = free.shift()!;
      fills.push({ socketIndex: n, plugHash: w.hash, name: w.name, slot });
    }
    // Sockets left over that still hold something get their empty plug back.
    const clears: PlugInsert[] = [];
    for (const n of free) {
      if (isEmptyPlug(manifest, sockets[n]!.plugHash)) continue;
      const empty = emptyPlugFor(manifest, sockets, at, slot, el);
      if (empty) clears.push({ socketIndex: n, plugHash: empty, name: nameOf(sockets[n]!.plugHash), slot, clear: true });
    }
    // Clear first: the game won't take a part that's still slotted in another socket.
    inserts.push(...clears, ...fills);
    result[slot] = wanted.map((w) => w.name);
  }

  return { instanceId: sub.instanceId, itemHash: sub.itemHash, name: sub.name, element: elementName(el), equip: !sub.equipped, inserts, problems, result };
}

/** The "Empty … Socket" plug for a subclass slot: one already in a socket of it, or the manifest's. */
function emptyPlugFor(manifest: Tables, sockets: { plugHash?: number }[], at: number[], slot: string, el: string): number | undefined {
  for (const n of at) if (isEmptyPlug(manifest, sockets[n]!.plugHash) && sockets[n]!.plugHash) return sockets[n]!.plugHash;
  for (const [hash, x] of Object.entries(manifest.extras ?? {})) {
    const c = x.plugCategory ?? '';
    if ((c === `shared.${el}.${slot}` || c === `shared.${slot}`) && isEmptyPlug(manifest, Number(hash)) && manifest.items[hash]) return Number(hash);
  }
  return undefined;
}

// ── Mods ───────────────────────────────────────────────────────

/** Armor mod sockets ("enhancements.v2_head", artifice) and weapon mod sockets ("v400.weapon.mod_guns"). */
const ARMOR_MOD = /^enhancements\.(v2_\w+|artifice|raid_\w+|season_\w+)$/;
const WEAPON_MOD = /\.weapon\.mod_/;

/**
 * Plans the mods on one armor piece or weapon. `mods` is the full list for the item: sockets keep
 * mods that are on the list, the rest take the listed ones, and leftovers are emptied. Energy
 * limits are the game's to check; the server retries a refused mod once after the others.
 */
export function planMods(profile: DestinyProfileResponse, manifest: Tables, instanceId: string, mods: string[], characterId?: string): PlugPlan {
  const sockets = socketsOf(profile, instanceId);
  const cat = (h?: number) => manifest.extras?.[h ?? 0]?.plugCategory ?? '';
  const modSockets = sockets.flatMap((s, n) => {
    const c = cat(s.plugHash);
    return s.isVisible !== false && (ARMOR_MOD.test(c) || WEAPON_MOD.test(c)) ? [{ n, c, plug: s.plugHash }] : [];
  });
  const problems: string[] = [];
  if (!modSockets.length) return { inserts: [], problems: ['This item has no mod sockets.'] };
  const unlocked = unlockedPlugs(profile, characterId);
  /** A mod fits a socket of the same category; weapon mod sockets take any weapon mod. */
  const fits = (socketCat: string) => (h: number) => {
    const c = cat(h);
    if (isEmptyPlug(manifest, h)) return false;
    return WEAPON_MOD.test(socketCat) ? WEAPON_MOD.test(c) : c === socketCat;
  };
  const taken = new Set<number>();
  const want: { hash: number; name: string }[] = [];
  for (const name of mods) {
    // Any mod socket's category will do for finding the name; placing it checks again.
    const tries = modSockets.map((s) => resolve(name, manifest, fits(s.c), unlocked, 'mod'));
    const hit = tries.find((r): r is { hash: number; name: string } => !('error' in r));
    if (!hit) {
      // An "is it X or Y?" answer beats a plain "no such mod".
      const ask = tries.find((r) => 'error' in r && r.error.includes('could be'));
      problems.push(ask && 'error' in ask ? ask.error : `No mod named "${name}" fits this item.`);
      continue;
    }
    want.push(hit);
  }
  // Mods already in place stay.
  const todo = want.filter((w) => {
    const s = modSockets.find((x) => !taken.has(x.n) && x.plug === w.hash);
    if (!s) return true;
    taken.add(s.n);
    return false;
  });
  const inserts: PlugInsert[] = [];
  for (const w of todo) {
    // Swap out a mod that's not on the list first (one call instead of empty-then-fill), then use an empty socket.
    const open = modSockets.filter((x) => !taken.has(x.n) && fits(x.c)(w.hash));
    const s = open.find((x) => !isEmptyPlug(manifest, x.plug)) ?? open[0];
    if (!s) { problems.push(`No free socket on this item takes ${w.name}.`); continue; }
    taken.add(s.n);
    inserts.push({ socketIndex: s.n, plugHash: w.hash, name: w.name, slot: 'mod' });
  }
  // Leftover sockets holding a mod that isn't wanted go back to empty, first, to free energy.
  const clears: PlugInsert[] = [];
  for (const s of modSockets) {
    if (taken.has(s.n) || isEmptyPlug(manifest, s.plug)) continue;
    const empty = emptyModFor(manifest, s.c);
    if (empty) clears.push({ socketIndex: s.n, plugHash: empty, name: manifest.items[s.plug ?? 0]?.displayProperties.name ?? 'mod', slot: 'mod', clear: true });
  }
  return { inserts: [...clears, ...inserts], problems };
}

/** The empty plug of a mod socket category ("Empty Mod Socket" for armor, the weapon's empty mod). */
function emptyModFor(manifest: Tables, socketCat: string): number | undefined {
  for (const [hash, x] of Object.entries(manifest.extras ?? {})) {
    const c = x.plugCategory ?? '';
    const same = WEAPON_MOD.test(socketCat) ? WEAPON_MOD.test(c) : c === socketCat;
    if (same && isEmptyPlug(manifest, Number(hash)) && manifest.items[hash]) return Number(hash);
  }
  return undefined;
}

/** The mods slotted on an item now, by name (empty sockets left out). */
export function itemModNames(profile: DestinyProfileResponse, manifest: Tables, instanceId: string): string[] {
  return socketsOf(profile, instanceId)
    .filter((s) => { const c = manifest.extras?.[s.plugHash ?? 0]?.plugCategory ?? ''; return ARMOR_MOD.test(c) || WEAPON_MOD.test(c); })
    .filter((s) => !isEmptyPlug(manifest, s.plugHash))
    .map((s) => manifest.items[s.plugHash!]?.displayProperties.name ?? '')
    .filter(Boolean);
}
