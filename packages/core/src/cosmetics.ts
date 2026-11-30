// Records › Collections: armor, ornaments, Ghost shells, ships, sparrows, and shaders, owned or
// missing. Pure: the server hands in the manifest, the collectible states, and (for ornaments,
// which mostly unlock through plug sets rather than collections) the profile's plug sets.
import type { ManifestTables } from './manifest.ts';
import { itemSeasonOf } from './item-season.ts';

export type CosmeticKind = 'armor' | 'armorOrnament' | 'weaponOrnament' | 'ghost' | 'ship' | 'sparrow' | 'shader';
export const COSMETIC_KINDS: CosmeticKind[] = ['armor', 'armorOrnament', 'weaponOrnament', 'ghost', 'ship', 'sparrow', 'shader'];
export const COSMETIC_LABEL: Record<CosmeticKind, string> = {
  armor: 'Armor', armorOrnament: 'Armor ornaments', weaponOrnament: 'Weapon ornaments',
  ghost: 'Ghost shells', ship: 'Ships', sparrow: 'Sparrows', shader: 'Shaders',
};
/** Kinds that belong to one class (armor and its ornaments); the rest are account-wide. */
export const CLASS_KINDS: ReadonlySet<CosmeticKind> = new Set(['armor', 'armorOrnament']);

export interface Cosmetic {
  itemHash: number;
  name: string;
  kind: CosmeticKind;
  /** 96 px icon; `highRes` is the larger tile art when Bungie has it. */
  icon?: string;
  highRes?: string;
  /** 1920×1080 studio render (not for shaders). */
  render?: string;
  tier?: string;
  owned: boolean;
  /** Armor and armor ornaments: 0 Titan, 1 Hunter, 2 Warlock (3 any). */
  classType?: number;
  /** Season number it came out in; absent means General. */
  season?: number;
  /** "Eververse", "Complete the Vow of the Disciple raid"… */
  source?: string;
}

/** DestinyCollectibleState flags. */
const NOT_ACQUIRED = 1;
const INVISIBLE = 4;
/** ItemSubType.Shader. */
const SHADER = 20;
const url = (p?: string) => (p ? `https://www.bungie.net${p}` : undefined);

const kindOf = (itemType?: number, subType?: number): CosmeticKind | undefined =>
  itemType === 24 ? 'ghost' : itemType === 21 ? 'ship' : itemType === 22 ? 'sparrow' : subType === SHADER ? 'shader' : undefined;

type PlugState = { plugItemHash: number; canInsert: boolean; enabled: boolean };
/** The profile's plug sets (ItemSockets, 305): which ornaments the account has unlocked. */
export interface PlugSetsInput {
  profilePlugSets?: { data?: { plugs?: Record<string, PlugState[]> } };
  characterPlugSets?: { data?: Record<string, { plugs?: Record<string, PlugState[]> }> };
}

/** Ornament plugs' categories: armor_skins_titan_head, v400_repackage_hand_cannon0_skins… */
const SKINS = /skins/;
/** The default look each socket starts with, which isn't something you collect. */
const DEFAULT_SKIN = /_empty$|^default/i;
const GEAR_TIERS = new Set(['Legendary', 'Exotic']);

/**
 * Every collectible armor piece (legendary and exotic), ornament, Ghost shell, ship, sparrow, and
 * shader, once each, with whether you own it. Hidden collectibles (retired, unreleased) are left
 * out. An ornament counts when it's in collections or any plug set the game offers it in, and is
 * owned when either says so. Owned first, then rarer first, then by name, so the grid opens on the
 * good stuff.
 */
export function cosmetics(
  manifest: Pick<ManifestTables, 'items'> & Partial<Pick<ManifestTables, 'extras' | 'sources' | 'season' | 'plugSets'>>,
  collectibles: Record<string, { state: number }>,
  profile: PlugSetsInput = {},
): Cosmetic[] {
  const seen = new Set<number>();
  const out: Cosmetic[] = [];
  const seasonOf = itemSeasonOf(manifest);
  // Ornaments the game offers through a plug set, and the ones this account has unlocked.
  const offered = new Set<number>();
  for (const plugs of Object.values(manifest.plugSets ?? {})) for (const h of plugs) offered.add(h);
  const unlocked = new Set<number>();
  const take = (sets?: Record<string, PlugState[]>) => {
    for (const plugs of Object.values(sets ?? {})) for (const p of plugs) if (p.canInsert && p.enabled) unlocked.add(p.plugItemHash);
  };
  take(profile.profilePlugSets?.data?.plugs);
  for (const c of Object.values(profile.characterPlugSets?.data ?? {})) take(c.plugs);

  for (const [key, d] of Object.entries(manifest.items)) {
    const hash = Number(key);
    if (!d.displayProperties?.name) continue;
    const ch = d.collectibleHash;
    const cat = manifest.extras?.[hash]?.plugCategory ?? '';
    let kind = kindOf(d.itemType, d.itemSubType);
    let owned: boolean | undefined;
    if (!kind && d.itemType === 2 && GEAR_TIERS.has(d.inventory?.tierTypeName ?? '')) kind = 'armor';
    if (!kind && SKINS.test(cat) && !DEFAULT_SKIN.test(cat) && !DEFAULT_SKIN.test(d.displayProperties.name)) {
      kind = cat.startsWith('armor_skins') ? 'armorOrnament' : 'weaponOrnament';
      const c = ch ? collectibles[ch] : undefined;
      const inCollections = !!c && !(c.state & INVISIBLE);
      if (!inCollections && !offered.has(hash) && !unlocked.has(hash)) continue;
      if (ch && seen.has(ch)) continue;
      if (ch) seen.add(ch);
      owned = unlocked.has(hash) || (inCollections && !(c!.state & NOT_ACQUIRED));
    }
    if (!kind) continue;
    if (owned === undefined) {
      if (!ch || seen.has(ch)) continue;
      const c = collectibles[ch];
      if (!c || c.state & INVISIBLE) continue;
      seen.add(ch);
      owned = !(c.state & NOT_ACQUIRED);
    }
    const dp = d.displayProperties as { name: string; icon?: string; highResIcon?: string };
    out.push({
      itemHash: hash, name: dp.name, kind,
      ...(CLASS_KINDS.has(kind) ? { classType: d.classType ?? 3 } : {}),
      ...(dp.icon ? { icon: url(dp.icon) } : {}),
      ...(dp.highResIcon ? { highRes: url(dp.highResIcon) } : {}),
      ...(manifest.extras?.[hash]?.screenshot ? { render: url(manifest.extras[hash]!.screenshot) } : {}),
      ...(d.inventory?.tierTypeName ? { tier: d.inventory.tierTypeName } : {}),
      owned,
      ...(seasonOf(hash) ? { season: seasonOf(hash) } : {}),
      ...(manifest.sources?.[hash] ? { source: manifest.sources[hash] } : {}),
    });
  }
  const tierRank = (t?: string) => ({ Exotic: 0, Legendary: 1, Rare: 2, Uncommon: 3, Common: 4 } as Record<string, number>)[t ?? ''] ?? 5;
  return out.sort((a, b) => Number(b.owned) - Number(a.owned) || tierRank(a.tier) - tierRank(b.tier) || a.name.localeCompare(b.name));
}
