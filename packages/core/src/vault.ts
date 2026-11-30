// Turns a raw GetProfile response into a flat, readable list of items by location.
import type { DestinyProfileResponse, DestinyItemComponent } from 'bungie-api-ts/destiny2';
import type { ManifestTables } from './manifest.ts';
import { guardianIdentity, type GuardianIdentity } from './identity.ts';

export const VAULT_BUCKET = 138197802;
/** "Lost Items": the postmaster. Lives in each character's inventory and holds 21 items. */
export const POSTMASTER_BUCKET = 215593132;
export const POSTMASTER_CAPACITY = 21;
/** A character's engram slots. Engrams can't go to the vault, so a full row means new ones land in the postmaster. */
export const ENGRAM_BUCKET = 375726501;
export const ENGRAM_CAPACITY = 10;
/** Account-wide materials and consumables (upgrade materials, ciphers, keys, Synthweave…). */
export const CONSUMABLES_BUCKET = 1469714392;
/** Character stats in in-game order (Armor 3.0 names: Weapons, Health, Class, Grenade, Super, Melee). */
const CHARACTER_STAT_ORDER = [2996146975, 392767087, 1943323491, 1735777505, 144602215, 4244567218];
export const CLASS_NAMES = ['Titan', 'Hunter', 'Warlock'];
/** Index = Bungie's DamageType enum value. */
export const DAMAGE_NAMES = ['', 'Kinetic', 'Arc', 'Solar', 'Void', 'Raid', 'Stasis', 'Strand'];
/** Bit 1 of DestinyItemComponent.state = locked in game. */
const STATE_LOCKED = 1;
/** Bit 8 = crafted (shaped) weapon. */
const STATE_CRAFTED = 8;
/** Bit 16 = highlighted objective: a Deepsight weapon with a pattern to extract. */
const STATE_DEEPSIGHT = 16;
/** Bit 4 = masterworked (weapons and armor). */
const STATE_MASTERWORK = 4;
/** Socket categories on weapons. */
const SOCKET_INTRINSIC = 3956125808;
/** Plug category of an Armor 3.0 piece's rolled stats. */
const ARMOR_ROLL_PLUGS = 'armor_stats';
const SOCKET_WEAPON_PERKS = 4241085061;
const SOCKET_WEAPON_MODS = 2685412949;
/** DestinyObjectiveUiStyle.CraftingWeaponLevel. */
const OBJECTIVE_CRAFTED_LEVEL = 2;
export const STAT_RECOIL_DIRECTION = 2715839340;
// Mods-row plugs that are cosmetic or empty, so not worth a slot in the UI.
const NOT_A_MOD = /shader|ornament|memento|empty|default|tracker|deprecated/i;

export interface ItemRow {
  location: string;
  /** Character id, or 'vault'. */
  owner: string;
  name: string;
  type: string;
  bucket: string;
  bucketHash?: number;
  power?: number;
  equipped: boolean;
  itemHash: number;
  instanceId?: string;
  /** Full https URL to the item icon. */
  icon?: string;
  /** Season/expansion watermark drawn over the icon. */
  watermark?: string;
  /** e.g. Exotic, Legendary, Rare. */
  tier: string;
  /** DestinyItemType: 3 = weapon, 2 = armor. */
  itemType: number;
  /** 0 Titan, 1 Hunter, 2 Warlock, 3 any. */
  classType: number;
  damage?: string;
  /** Bungie's element icon (Kinetic, Arc, Solar, Void, Stasis, Strand). */
  damageIcon?: string;
  locked: boolean;
  /** Armor 3.0 gear tier (1-5); absent on older gear. */
  gearTier?: number;
  /** Weapon perk columns, in socket order. */
  perks?: PerkOption[][];
  /**
   * A vendor weapon Bungie sent without its roll (reward-track items often come without sockets):
   * read from the definition, so name, art, and type only. Its dialog shows the possible perks.
   */
  rollUnknown?: boolean;
  /** Armor stats (e.g. Health, Grenade) or weapon stats (e.g. Range, Stability), by name. */
  stats?: Record<string, number>;
  /** The same stats in game order, with the bonus from perks, mods, and masterwork. */
  statDetails?: StatDetail[];
  /** Weapon frame (e.g. "Rapid-Fire Frame"); on exotics, the exotic perk. Exotic armor: its exotic perk. */
  intrinsic?: PerkOption;
  /**
   * Armor 3.0 archetype (Grenadier, Powerhouse...): which two stats the piece rolls highest.
   * `primary` and `secondary` name those stats, read from the archetype's description.
   */
  archetype?: { name: string; icon?: string; primary?: string; secondary?: string };
  /** Masterwork and weapon mod, in socket order. */
  mods?: PerkOption[];
  crafted?: boolean;
  /** Deepsight Resonance: extracting it adds pattern progress (red border in game). */
  deepsight?: boolean;
  /** Fully upgraded: gold border and holofoil in the UI, like in game. */
  masterworked?: boolean;
  craftedLevel?: number;
  killTracker?: { label: string; count: number };
  flavorText?: string;
  /** Its lore entry, when it has one (the item dialog's Lore tab reads it on demand). */
  loreHash?: number;
  /** Weapons: which ammo it uses. */
  ammo?: AmmoType;
  /** Champion stun this weapon has built in: Anti-Barrier, Overload, or Unstoppable. */
  breaker?: { name: string; icon?: string };
  /** Applied ornament ("fashion"), when it changes the look. `icon` above is then the ornament's art. */
  ornament?: { name: string; icon?: string };
  /** The item's own art, kept when an ornament replaces `icon`. */
  baseIcon?: string;
  /** Weapons: Bungie's large studio render, of the applied ornament when there is one. Missing for a
   * few old weapons, and for ornaments without a render (the dialog then shows the icon header). */
  screenshot?: string;
  /** Can be dragged somewhere: instanced, not equipped, and Bungie allows moving it. */
  movable?: boolean;
  /** A postmaster item Bungie won't transfer: it can only be pulled to its own character. */
  pullOnly?: boolean;
  /** Armor: the set it belongs to (see ManifestTables.itemSets), for set bonuses. */
  setHash?: number;
  /** Stack size, when more than one (materials and consumables in the postmaster). */
  quantity?: number;
  /** Postmaster items: the bucket it goes to once pulled (e.g. Helmet, Engrams, Consumables). */
  homeBucketHash?: number;
}

export type AmmoType = 'Primary' | 'Special' | 'Heavy';
export const AMMO_NAMES: Record<number, AmmoType> = { 1: 'Primary', 2: 'Special', 3: 'Heavy' };

export interface PerkOption {
  /** The plug's item hash. Optional so older cached views still load. */
  hash?: number;
  /** Weapon perks: the socket this option plugs into, for swapping perks through Bungie. */
  socketIndex?: number;
  name: string;
  icon?: string;
  /** True for the perk currently slotted in this column. */
  active: boolean;
  description?: string;
  /** Enhanced version of a trait (the game's yellow arrow). */
  enhanced?: boolean;
}

export interface StatDetail {
  hash: number;
  name: string;
  /** The value the game shows, bonuses included. */
  value: number;
  /** How much of `value` comes from perks, mods, and masterwork (can be negative). */
  bonus: number;
  /** Counts and times (RPM, Magazine): show the number, no bar. */
  numeric: boolean;
}

// Plug types that aren't part of a roll: cosmetics, trackers, and masterwork/mod slots.
export const NOT_A_PERK = /shader|ornament|masterwork|mod\b|tracker|memento|empty|catalyst|deprecated|kill tracker/i;
const WEAPON = 3;
const ARMOR = 2;

export interface CharacterRow {
  id: string;
  className: string;
  classType: number;
  light: number;
  emblemBackground?: string;
  /** The emblem's 1958×146 wide banner (secondarySpecial), for headers wider than the nameplate. */
  emblemBanner?: string;
  /** The emblem's crest on transparency (secondaryOverlay), 96 px square. */
  emblemCrest?: string;
  lastPlayed: string;
  /** Equipped title, e.g. "Iron Lord". */
  title?: string;
  /** The six character stats, in-game order. */
  stats?: CharacterStat[];
  /** The equipped subclass and what's slotted in it. */
  subclass?: EquippedSubclass;
  /** Seasonal artifact perks switched on for this character. */
  artifact?: ArtifactPerk[];
}

export interface ArtifactPerk {
  hash: number;
  name: string;
  icon?: string;
  description?: string;
}

export interface EquippedSubclass {
  /** e.g. "Voidwalker". */
  name: string;
  /** e.g. "Void", "Prismatic". */
  element: string;
  icon?: string;
  /** Slotted parts by slot: supers, grenades, melee, class_abilities, movement, aspects, fragments. */
  parts: Record<string, SubclassPartView[]>;
}

/** One slotted subclass part. `banner` is its 525×150 key art (secondaryIcon), shown atop its detail sheet. */
export interface SubclassPartView {
  name: string;
  icon?: string;
  description?: string;
  banner?: string;
}

export interface CharacterStat {
  name: string;
  value: number;
  icon?: string;
}

export interface Currency {
  name: string;
  quantity: number;
  icon?: string;
}

/** One kind of material or consumable, with how many you have across the account. */
export interface Material {
  itemHash: number;
  name: string;
  icon?: string;
  quantity: number;
  /** Which list it goes in, e.g. "Upgrade materials" (see MATERIAL_GROUPS). */
  group: MaterialGroup;
}

/** Material groups, in the order the card lists them. */
export const MATERIAL_GROUPS = ['Upgrade materials', 'Currencies and keys', 'Synthweave', 'Materials', 'Consumables'] as const;
export type MaterialGroup = typeof MATERIAL_GROUPS[number];

/**
 * Sorts a material into a group by its name and type. Bungie has no category for these, and DIM
 * keeps its own hash lists; name patterns hold up better across seasons for a single-user app.
 */
export function materialGroup(name: string, type = ''): MaterialGroup {
  if (/enhancement (core|prism)|ascendant (alloy|shard)|exotic cipher|deepsight|upgrade module/i.test(name)) return 'Upgrade materials';
  if (/synthweave|synthcord|synthstrand/i.test(name)) return 'Synthweave';
  if (/cipher|\bkeys?\b|spoils|\bcoins?\b|\bmarks?\b|\bcredits?\b|token|engram|deathmark/i.test(name)) return 'Currencies and keys';
  if (/consumable|boost|treat|buff|snack|tonic/i.test(type)) return 'Consumables';
  return 'Materials';
}

export interface AccountSummary {
  currencies: Currency[];
  /** Materials and consumables across the account (vault, profile, and characters). Optional for older servers. */
  materials?: Material[];
  /** Items in the vault and how many it holds. */
  vault: { used: number; capacity: number };
  /** Guardian Rank and commendations. Optional for older servers. */
  guardian?: GuardianIdentity;
}

export const bungieUrl = (path?: string) => (path ? `https://www.bungie.net${path}` : undefined);

/**
 * `manifest` adds stat names and icons; `titles` maps character id to the equipped
 * title (looked up separately, since the record table is too big to cache whole).
 */
export const SUBCLASS_BUCKET = 3284755031;
/** Plug categories of ornament sockets, e.g. armor_skins_warlock_head or a weapon's *_skins. */
const ORNAMENT_PLUG = /skins/i;
/** TransferStatuses.NotTransferrable. */
const TRANSFER_NOT_TRANSFERRABLE = 2;
const SUBCLASS_PLUG = /^(?:titan|hunter|warlock|shared)\.(\w+)\.(supers|grenades|melee|class_abilities|movement|aspects|fragments)$/;

/** Plug categories shorten Prismatic to "prism"; everything else is the element's own name. */
export const elementName = (el: string) => (el === 'prism' ? 'Prismatic' : el[0]!.toUpperCase() + el.slice(1));

/** A subclass and the plugs slotted in it (super, abilities, aspects, fragments), named and grouped by slot. */
export function subclassFromPlugs(
  itemHash: number, plugHashes: number[], manifest: Pick<ManifestTables, 'items' | 'extras'>,
): EquippedSubclass {
  const def = manifest.items[itemHash];
  const parts: EquippedSubclass['parts'] = {};
  let element = '';
  for (const plugHash of plugHashes) {
    if (!plugHash) continue;
    const m = SUBCLASS_PLUG.exec(manifest.extras?.[plugHash]?.plugCategory ?? '');
    const d = manifest.items[plugHash];
    const name = d?.displayProperties.name;
    // Empty aspect/fragment sockets have plugs named "Empty ... Socket".
    if (!m || !name || /^empty/i.test(name)) continue;
    const [, el, slot] = m as unknown as [string, string, string];
    if (el !== 'shared' && !element) element = elementName(el);
    (parts[slot] ??= []).push({
      name, icon: bungieUrl(d.displayProperties.icon), description: d.displayProperties.description || manifest.extras?.[plugHash]?.description || undefined,
      ...(d.secondaryIcon ? { banner: bungieUrl(d.secondaryIcon) } : {}),
    });
  }
  return { name: def?.displayProperties.name ?? 'Subclass', element, icon: bungieUrl(def?.displayProperties.icon), parts };
}

/** Reads the subclass a character has equipped and every plug slotted into it. */
export function equippedSubclass(
  profile: DestinyProfileResponse, manifest: Pick<ManifestTables, 'items' | 'extras'>, characterId: string,
): EquippedSubclass | undefined {
  const item = profile.characterEquipment?.data?.[characterId]?.items.find((i) => i.bucketHash === SUBCLASS_BUCKET);
  if (!item) return undefined;
  const socketList = item.itemInstanceId ? profile.itemComponents?.sockets?.data?.[item.itemInstanceId]?.sockets ?? [] : [];
  return subclassFromPlugs(item.itemHash, socketList.map((s) => s.plugHash ?? 0), manifest);
}

/** The artifact perks a character has switched on (CharacterProgressions, component 202). */
export function activeArtifactPerks(
  profile: DestinyProfileResponse, manifest: Pick<ManifestTables, 'items'> & Partial<Pick<ManifestTables, 'extras'>>, characterId: string,
): ArtifactPerk[] | undefined {
  const art = profile.characterProgressions?.data?.[characterId]?.seasonalArtifact;
  if (!art?.tiers) return undefined;
  return art.tiers.flatMap((t) => t.items.filter((i) => i.isActive)).map((i) => {
    const d = manifest.items[i.itemHash]?.displayProperties;
    const description = perkText(manifest, i.itemHash);
    return { hash: i.itemHash, name: d?.name ?? 'Artifact perk', icon: bungieUrl(d?.icon), ...(description ? { description } : {}) };
  });
}

/** Every perk on one character's artifact, by column, with which are on and which columns are open. */
export interface ArtifactBoard {
  pointsUsed: number;
  resetCount: number;
  tiers: { tier: number; unlocked: boolean; pointsToUnlock: number; perks: (ArtifactPerk & { active: boolean })[] }[];
}

/** An artifact perk's text: its own description, or the sandbox perk text the loader kept when that's blank. */
function perkText(manifest: Pick<ManifestTables, 'items'> & Partial<Pick<ManifestTables, 'extras'>>, hash: number): string | undefined {
  return manifest.items[hash]?.displayProperties?.description || manifest.extras?.[hash]?.description || undefined;
}

export function artifactBoard(
  profile: DestinyProfileResponse, manifest: Pick<ManifestTables, 'items'> & Partial<Pick<ManifestTables, 'extras'>>, characterId: string,
): ArtifactBoard | undefined {
  const art = profile.characterProgressions?.data?.[characterId]?.seasonalArtifact;
  if (!art?.tiers) return undefined;
  return {
    pointsUsed: art.pointsUsed ?? 0,
    resetCount: art.resetCount ?? 0,
    tiers: art.tiers.map((t, i) => ({
      tier: i + 1,
      unlocked: !!t.isUnlocked,
      pointsToUnlock: t.pointsToUnlock ?? 0,
      // Hidden perks are placeholders Bungie hasn't revealed yet.
      perks: t.items.filter((p) => p.isVisible !== false).map((p) => {
        const d = manifest.items[p.itemHash]?.displayProperties;
        const description = perkText(manifest, p.itemHash);
        return {
          hash: p.itemHash, name: d?.name ?? 'Artifact perk', icon: bungieUrl(d?.icon),
          ...(description ? { description } : {}), active: !!p.isActive,
        };
      }),
    })),
  };
}

export function summarizeCharacters(
  profile: DestinyProfileResponse, manifest?: Pick<ManifestTables, 'stats'> & Partial<Pick<ManifestTables, 'items' | 'extras'>>,
  titles: Record<string, string> = {},
): CharacterRow[] {
  return Object.entries(profile.characters?.data ?? {})
    .map(([id, ch]) => ({
      id,
      className: CLASS_NAMES[ch.classType] ?? 'Character',
      classType: ch.classType,
      light: ch.light,
      emblemBackground: bungieUrl(ch.emblemBackgroundPath),
      ...(manifest?.items?.[ch.emblemHash]?.secondarySpecial ? { emblemBanner: bungieUrl(manifest.items[ch.emblemHash]!.secondarySpecial) } : {}),
      ...(manifest?.items?.[ch.emblemHash]?.secondaryOverlay ? { emblemCrest: bungieUrl(manifest.items[ch.emblemHash]!.secondaryOverlay) } : {}),
      lastPlayed: ch.dateLastPlayed,
      title: titles[id],
      subclass: manifest?.items && manifest.extras
        ? equippedSubclass(profile, { items: manifest.items, extras: manifest.extras }, id)
        : undefined,
      artifact: manifest?.items ? activeArtifactPerks(profile, { items: manifest.items }, id) : undefined,
      stats: manifest
        ? CHARACTER_STAT_ORDER.filter((h) => ch.stats?.[h] !== undefined).map((h) => ({
          name: manifest.stats[h]?.displayProperties.name ?? '',
          value: ch.stats[h]!,
          icon: bungieUrl(manifest.stats[h]?.displayProperties.icon),
        }))
        : undefined,
    }))
    // Most recently played first, the same order the game uses.
    .sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed));
}

/** Profile-wide numbers for the vault header: currencies and vault space. */
export function summarizeAccount(profile: DestinyProfileResponse, manifest: Pick<ManifestTables, 'items' | 'buckets'> & Partial<Pick<ManifestTables, 'identity'>>): AccountSummary {
  const currencies = (profile.profileCurrencies?.data?.items ?? []).map((c) => {
    const d = manifest.items[c.itemHash];
    return { name: d?.displayProperties.name || 'Currency', quantity: c.quantity, icon: bungieUrl(d?.displayProperties.icon) };
  });
  const used = (profile.profileInventory?.data?.items ?? []).filter((i) => i.bucketHash === VAULT_BUCKET).length;
  const guardian = guardianIdentity(profile, manifest.identity);
  return { currencies, materials: summarizeMaterials(profile, manifest), vault: { used, capacity: manifest.buckets[VAULT_BUCKET]?.itemCount ?? 0 }, ...(guardian ? { guardian } : {}) };
}

/**
 * Every material and consumable stack, added up by item. They sit in the profile's consumables
 * bucket, in the vault, and on characters; postmaster stacks are left out (they aren't usable yet).
 */
export function summarizeMaterials(profile: DestinyProfileResponse, manifest: Pick<ManifestTables, 'items'>): Material[] {
  const totals = new Map<number, number>();
  const add = (i: DestinyItemComponent) => {
    if (i.bucketHash === POSTMASTER_BUCKET) return;
    if (manifest.items[i.itemHash]?.inventory?.bucketTypeHash !== CONSUMABLES_BUCKET) return;
    totals.set(i.itemHash, (totals.get(i.itemHash) ?? 0) + (i.quantity || 1));
  };
  for (const i of profile.profileInventory?.data?.items ?? []) add(i);
  for (const inv of Object.values(profile.characterInventories?.data ?? {})) for (const i of inv.items) add(i);
  return [...totals].flatMap(([itemHash, quantity]): Material[] => {
    const d = manifest.items[itemHash];
    const name = d?.displayProperties.name;
    if (!name) return [];
    return [{ itemHash, name, icon: bungieUrl(d.displayProperties.icon), quantity, group: materialGroup(name, d.itemTypeDisplayName) }];
  }).sort((a, b) => MATERIAL_GROUPS.indexOf(a.group) - MATERIAL_GROUPS.indexOf(b.group) || a.name.localeCompare(b.name));
}

export function summarizeProfile(profile: DestinyProfileResponse, manifest: ManifestTables): ItemRow[] {
  const instances = profile.itemComponents?.instances?.data ?? {};
  const sockets = profile.itemComponents?.sockets?.data ?? {};
  const reusable = profile.itemComponents?.reusablePlugs?.data ?? {};
  const itemStats = profile.itemComponents?.stats?.data ?? {};

  const plugObjectives = profile.itemComponents?.plugObjectives?.data ?? {};

  const plugInfo = (hash: number, active: boolean): PerkOption | undefined => {
    const d = manifest.items[hash];
    if (!d?.displayProperties.name) return undefined;
    const p: PerkOption = { hash, name: d.displayProperties.name, icon: bungieUrl(d.displayProperties.icon), active };
    if (d.displayProperties.description) p.description = d.displayProperties.description;
    if (/enhanced/i.test(d.itemTypeDisplayName ?? '')) p.enhanced = true;
    return p;
  };
  const perkOption = (hash: number, active: boolean): PerkOption | undefined =>
    NOT_A_PERK.test(manifest.items[hash]?.itemTypeDisplayName ?? '') ? undefined : plugInfo(hash, active);

  /** Socket indexes per category, from the full item definition (absent with an older manifest cache). */
  const socketIndexes = (itemHash: number, category: number) =>
    manifest.extras?.[itemHash]?.socketCategories?.find(([c]) => c === category)?.[1];

  const weaponPerks = (instanceId: string, itemHash: number): PerkOption[][] | undefined => {
    const socketList = sockets[instanceId]?.sockets;
    if (!socketList) return undefined;
    const options = reusable[instanceId]?.plugs ?? {};
    const perkSockets = socketIndexes(itemHash, SOCKET_WEAPON_PERKS);
    const columns: PerkOption[][] = [];
    socketList.forEach((socket, index) => {
      if (!socket.plugHash || socket.isVisible === false) return;
      if (perkSockets && !perkSockets.includes(index)) return;
      const active = perkOption(socket.plugHash, true);
      if (!active) return;
      // Other perks this roll can switch to in the same column (multi-perk columns).
      const alts = (options[index] ?? [])
        .filter((p) => p.plugItemHash !== socket.plugHash)
        .map((p) => perkOption(p.plugItemHash, false))
        .filter((p): p is PerkOption => !!p);
      columns.push([active, ...alts].map((p) => ({ ...p, socketIndex: index })));
    });
    return columns;
  };

  /** Frame, masterwork, and mods: the sockets outside the perk columns. */
  const weaponExtras = (instanceId: string, itemHash: number) => {
    const socketList = sockets[instanceId]?.sockets ?? [];
    const intrinsicIndex = socketIndexes(itemHash, SOCKET_INTRINSIC)?.[0];
    const intrinsicHash = intrinsicIndex !== undefined ? socketList[intrinsicIndex]?.plugHash : undefined;
    const mods = (socketIndexes(itemHash, SOCKET_WEAPON_MODS) ?? [])
      .map((i) => socketList[i]?.plugHash)
      .filter((h): h is number => !!h && !NOT_A_MOD.test(manifest.items[h]?.displayProperties.name ?? '')
        && !NOT_A_MOD.test(manifest.items[h]?.itemTypeDisplayName ?? ''))
      .map((h) => plugInfo(h, true))
      .filter((p): p is PerkOption => !!p);
    return { intrinsic: intrinsicHash ? plugInfo(intrinsicHash, true) : undefined, mods: mods.length ? mods : undefined };
  };

  /** Armor: the intrinsic perk, which on exotic armor is its exotic perk (e.g. Nothing Manacles' Scatter Charge). */
  const armorExtras = (instanceId: string): { intrinsic?: PerkOption; mods?: PerkOption[]; archetype?: ItemRow['archetype'] } => {
    const list = sockets[instanceId]?.sockets ?? [];
    const plugIn = (category: string) => list.find((s) => s.plugHash && manifest.extras?.[s.plugHash]?.plugCategory === category)?.plugHash;
    const hash = plugIn('intrinsics');
    const arch = plugIn('armor_archetypes');
    return { intrinsic: hash ? plugInfo(hash, true) : undefined, ...(arch ? { archetype: archetypeOf(arch) } : {}) };
  };
  /** "Primary Stat: Grenade\nSecondary Stat: Super" in the archetype's description names its two stats. */
  const archetypeOf = (hash: number): ItemRow['archetype'] => {
    const d = manifest.items[hash]?.displayProperties;
    if (!d?.name) return undefined;
    const stat = (which: string) => d.description?.match(new RegExp(`${which} Stat:\\s*([^\\n]+)`, 'i'))?.[1]?.trim() || undefined;
    return { name: d.name, icon: bungieUrl(d.icon), primary: stat('Primary'), secondary: stat('Secondary') };
  };

  /** Crafted level and kill tracker count, from the objectives on plugged items. */
  const weaponProgress = (instanceId: string) => {
    let craftedLevel: number | undefined;
    let killTracker: { label: string; count: number } | undefined;
    for (const [plugHash, objectives] of Object.entries(plugObjectives[instanceId]?.objectivesPerPlug ?? {})) {
      const plugName = manifest.items[plugHash]?.displayProperties.name ?? '';
      for (const o of objectives) {
        const style = manifest.objectives?.[o.objectiveHash]?.uiStyle;
        if (style === OBJECTIVE_CRAFTED_LEVEL) craftedLevel = o.progress;
        else if (/tracker/i.test(plugName) && o.progress !== undefined) {
          killTracker = { label: manifest.objectives?.[o.objectiveHash]?.progressDescription || plugName, count: o.progress };
        }
      }
    }
    return { craftedLevel, killTracker };
  };

  /** Stats in the game's display order, each with the bonus that plugged perks and mods add. */
  const statDetails = (instanceId: string, itemHash: number): StatDetail[] | undefined => {
    const s = itemStats[instanceId]?.stats;
    if (!s) return undefined;
    const bonus = new Map<number, number>();
    for (const socket of sockets[instanceId]?.sockets ?? []) {
      const plug = socket.plugHash ? manifest.extras?.[socket.plugHash] : undefined;
      // Armor 3.0 rolls live in "armor_stats" plugs: they are the base roll, not a bonus on top.
      if (plug?.plugCategory === ARMOR_ROLL_PLUGS) continue;
      // Frames and cosmetics carry no stats; perks, mods, and masterwork do.
      for (const [hash, value] of plug?.investment ?? []) {
        bonus.set(hash, (bonus.get(hash) ?? 0) + value);
      }
    }
    const group = manifest.statGroups?.[manifest.extras?.[itemHash]?.statGroupHash ?? -1]?.scaledStats ?? [];
    const order = new Map(group.map((g, i) => [g.statHash, i]));
    const numeric = new Set(group.filter((g) => g.displayAsNumeric).map((g) => g.statHash));
    return Object.values(s)
      .map((st) => ({
        hash: st.statHash,
        name: manifest.stats[st.statHash]?.displayProperties.name ?? '',
        value: st.value,
        // Bonuses can't exceed the value itself (stats are clamped at 0).
        bonus: Math.min(bonus.get(st.statHash) ?? 0, st.value),
        numeric: numeric.has(st.statHash),
      }))
      .filter((d) => d.name && !['Attack', 'Defense', 'Power'].includes(d.name))
      // Stats the game shows come first, in its order; hidden ones (Aim Assistance, Zoom...) follow.
      .sort((a, b) => (order.get(a.hash) ?? 999) - (order.get(b.hash) ?? 999) || a.name.localeCompare(b.name));
  };

  const itemStatValues = (instanceId: string): Record<string, number> | undefined => {
    const s = itemStats[instanceId]?.stats;
    if (!s) return undefined;
    const out: Record<string, number> = {};
    for (const st of Object.values(s)) {
      const name = manifest.stats[st.statHash]?.displayProperties.name;
      // Attack/Defense is the power level, already shown elsewhere.
      if (name && name !== 'Attack' && name !== 'Defense' && name !== 'Power') out[name] = st.value;
    }
    return out;
  };
  const elementIcon = (hash?: number) => {
    const d = hash ? manifest.damageTypes?.[hash] : undefined;
    // The transparent version sits cleanly on tiles; fall back to the regular icon.
    return bungieUrl(d?.transparentIconPath || d?.displayProperties.icon);
  };
  const rows: ItemRow[] = [];
  /** The plug in an ornament ("skins") socket, if one other than the default is slotted. */
  const ornamentPlug = (instanceId?: string) => {
    if (!instanceId) return undefined;
    for (const socket of sockets[instanceId]?.sockets ?? []) {
      const h = socket.plugHash;
      if (h && ORNAMENT_PLUG.test(manifest.extras?.[h]?.plugCategory ?? '')) return h;
    }
    return undefined;
  };

  const toRow = (item: DestinyItemComponent, location: string, owner: string, equipped: boolean): ItemRow => {
    const def = manifest.items[item.itemHash];
    const bucketHash = item.bucketHash === VAULT_BUCKET ? def?.inventory?.bucketTypeHash : item.bucketHash;
    const inst = item.itemInstanceId ? instances[item.itemInstanceId] : undefined;
    const id = item.itemInstanceId;
    const isWeapon = def?.itemType === WEAPON;
    const isArmor = def?.itemType === ARMOR;
    const extras = id && isWeapon ? weaponExtras(id, item.itemHash) : id && isArmor ? armorExtras(id) : undefined;
    const progress = id && isWeapon ? weaponProgress(id) : undefined;
    const crafted = (item.state & STATE_CRAFTED) !== 0;
    const inPostmaster = item.bucketHash === POSTMASTER_BUCKET;
    const notTransferrable = (item.transferStatus & TRANSFER_NOT_TRANSFERRABLE) !== 0;
    // Postmaster items can always be pulled; anything else needs Bungie's go-ahead.
    // An ornament swaps the art, like in game. "Default" ornaments and same-art styles change nothing.
    // Bungie names it in overrideStyleItemHash; if that's missing (seen on some vault items),
    // fall back to the plug in the item's ornament socket.
    const styleHash = item.overrideStyleItemHash && item.overrideStyleItemHash !== item.itemHash
      ? item.overrideStyleItemHash : ornamentPlug(id);
    const styleDef = styleHash ? manifest.items[styleHash] : undefined;
    const styleIcon = styleDef?.displayProperties.icon;
    const ornament = styleDef && styleIcon && styleIcon !== def?.displayProperties.icon
      && !/^default/i.test(styleDef.displayProperties.name) ? styleDef : undefined;
    // Champion stun: the instance knows (it can change), else the definition.
    const breakerHash = inst?.breakerTypeHash || manifest.extras?.[item.itemHash]?.breakerTypeHash;
    const breakerDef = breakerHash ? manifest.breakerTypes?.[breakerHash] : undefined;
    const movable = !!id && !equipped && item.bucketHash !== SUBCLASS_BUCKET && (inPostmaster || !notTransferrable);
    return {
      location,
      owner,
      name: def?.displayProperties.name || `Unknown item ${item.itemHash}`,
      type: def?.itemTypeDisplayName ?? '',
      bucket: (bucketHash && manifest.buckets[bucketHash]?.displayProperties.name) || '',
      bucketHash,
      power: inst?.primaryStat?.value,
      equipped,
      itemHash: item.itemHash,
      instanceId: item.itemInstanceId,
      icon: bungieUrl(ornament ? ornament.displayProperties.icon : def?.displayProperties.icon),
      watermark: bungieUrl(def?.iconWatermark),
      tier: def?.inventory?.tierTypeName ?? '',
      itemType: def?.itemType ?? 0,
      classType: def?.classType ?? 3,
      damage: inst?.damageType ? DAMAGE_NAMES[inst.damageType] : undefined,
      damageIcon: elementIcon(inst?.damageTypeHash),
      locked: (item.state & STATE_LOCKED) !== 0,
      gearTier: inst?.gearTier || undefined,
      perks: id && isWeapon ? weaponPerks(id, item.itemHash) : undefined,
      stats: id && (def?.itemType === ARMOR || isWeapon) ? itemStatValues(id) : undefined,
      // Optional extras: only set when present, so plain rows stay small.
      ...(id && (def?.itemType === ARMOR || isWeapon) && manifest.extras ? { statDetails: statDetails(id, item.itemHash) } : {}),
      ...(extras?.intrinsic ? { intrinsic: extras.intrinsic } : {}),
      ...(extras?.mods ? { mods: extras.mods } : {}),
      ...(extras && 'archetype' in extras && extras.archetype ? { archetype: extras.archetype } : {}),
      ...(crafted ? { crafted } : {}),
      ...(isWeapon && (item.state & STATE_DEEPSIGHT) !== 0 ? { deepsight: true } : {}),
      ...((item.state & STATE_MASTERWORK) !== 0 ? { masterworked: true } : {}),
      ...(progress?.craftedLevel !== undefined ? { craftedLevel: progress.craftedLevel } : {}),
      ...(progress?.killTracker ? { killTracker: progress.killTracker } : {}),
      ...(manifest.extras?.[item.itemHash]?.flavorText ? { flavorText: manifest.extras[item.itemHash]!.flavorText } : {}),
      ...(manifest.extras?.[item.itemHash]?.loreHash ? { loreHash: manifest.extras[item.itemHash]!.loreHash } : {}),
      ...(ornament ? {
        ornament: { name: ornament.displayProperties.name, icon: bungieUrl(ornament.displayProperties.icon) },
        baseIcon: bungieUrl(def?.displayProperties.icon),
      } : {}),
      ...((isWeapon || isArmor) && (ornament ? manifest.extras?.[styleHash!]?.screenshot : manifest.extras?.[item.itemHash]?.screenshot)
        ? { screenshot: bungieUrl(ornament ? manifest.extras![styleHash!]!.screenshot : manifest.extras![item.itemHash]!.screenshot) }
        : {}),
      ...(manifest.extras?.[item.itemHash]?.ammoType ? { ammo: AMMO_NAMES[manifest.extras[item.itemHash]!.ammoType!] } : {}),
      ...(breakerDef ? { breaker: { name: breakerDef.displayProperties.name, icon: bungieUrl(breakerDef.displayProperties.icon) } } : {}),
      ...(movable ? { movable } : {}),
      ...(movable && inPostmaster && notTransferrable ? { pullOnly: true } : {}),
      ...(manifest.extras?.[item.itemHash]?.itemSetHash ? { setHash: manifest.extras[item.itemHash]!.itemSetHash } : {}),
      ...(item.quantity > 1 ? { quantity: item.quantity } : {}),
      ...(inPostmaster && def?.inventory?.bucketTypeHash ? { homeBucketHash: def.inventory.bucketTypeHash } : {}),
    };
  };

  for (const item of profile.profileInventory?.data?.items ?? []) {
    // Profile inventory also holds consumables and mods; keep only the vault here.
    if (item.bucketHash === VAULT_BUCKET) rows.push(toRow(item, 'Vault', 'vault', false));
  }

  const characters = profile.characters?.data ?? {};
  for (const [id, ch] of Object.entries(characters)) {
    const label = `${CLASS_NAMES[ch.classType] ?? 'Character'} (${ch.light})`;
    for (const item of profile.characterEquipment?.data?.[id]?.items ?? []) rows.push(toRow(item, label, id, true));
    for (const item of profile.characterInventories?.data?.[id]?.items ?? []) rows.push(toRow(item, label, id, false));
  }
  return rows;
}
