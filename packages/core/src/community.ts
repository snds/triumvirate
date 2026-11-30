// Community weapon data built only from Bungie's public API: which legendary and exotic weapons
// people use in each kind of activity, and which perks, masterworks, and mods those copies carry.
//
// How a sample is made: a match report (PGCR) says who played and which weapons got kills, but
// not the weapons' perks. A profile lookup right after shows each player's *equipped* weapons
// with their perks. When a weapon that got kills in the match is still equipped, we record that
// copy's roll against the match's activity. Pure logic only; the crawler lives in the server.
import type { DestinyPostGameCarnageReportData, DestinyProfileResponse } from 'bungie-api-ts/destiny2';
import type { ManifestTables } from './manifest.ts';

const SOCKET_WEAPON_PERKS = 4241085061;
const TIER_LEGENDARY = 5;

/** Where a weapon is used. "Endgame" splits out the activities people tune rolls for. */
export type Role = 'pvp-endgame' | 'pvp' | 'pve-endgame' | 'pve' | 'patrol' | 'gambit';
export const ROLES: Role[] = ['pve-endgame', 'pve', 'patrol', 'pvp-endgame', 'pvp', 'gambit'];

// DestinyActivityModeType numbers (a const enum in bungie-api-ts, so written as literals).
const M = {
  Story: 2, Strike: 3, Raid: 4, AllPvP: 5, Patrol: 6, AllPvE: 7, Nightfall: 16, HeroicNightfall: 17,
  IronBanner: 19, ScoredNightfall: 46, ScoredHeroicNightfall: 47, Gambit: 63, AllPvECompetitive: 64,
  GambitPrime: 75, PvPCompetitive: 69, Dungeon: 82, TrialsOfOsiris: 84, Offensive: 86, LostSector: 87,
  PrivateMatchesAll: 32,
} as const;

/** Sorts a match into a role from its mode list, or undefined for private matches and social spaces. */
export function classifyMode(mode: number, modes: readonly number[] = []): Role | undefined {
  const all = new Set([mode, ...modes]);
  if (all.has(M.PrivateMatchesAll)) return undefined;
  if (all.has(M.Gambit) || all.has(M.GambitPrime) || all.has(M.AllPvECompetitive)) return 'gambit';
  if (all.has(M.TrialsOfOsiris) || all.has(M.PvPCompetitive)) return 'pvp-endgame';
  if (all.has(M.AllPvP) || all.has(M.IronBanner)) return 'pvp';
  if (all.has(M.Raid) || all.has(M.Dungeon) || all.has(M.ScoredNightfall) || all.has(M.ScoredHeroicNightfall)) {
    return 'pve-endgame';
  }
  if (all.has(M.Patrol)) return 'patrol';
  if (all.has(M.AllPvE) || all.has(M.Strike) || all.has(M.Story) || all.has(M.Nightfall) || all.has(M.HeroicNightfall)
    || all.has(M.Offensive) || all.has(M.LostSector)) return 'pve';
  return undefined;
}

/** One weapon copy seen in use. Only hashes: no player names or ids are kept. */
export interface Sample {
  /** The match's instance id, so a re-crawl never double counts. */
  match: string;
  /** When the match started (ISO). */
  at: string;
  role: Role;
  itemHash: number;
  /** The copy's instance id, used only to count each copy once per role. */
  copy: string;
  /** Plug hash per perk column, in socket order (barrel, magazine, trait, trait, origin...). */
  perks: number[];
  masterwork?: number;
  mod?: number;
  kills: number;
  precisionKills: number;
  /** PvP: the player's kills/deaths ratio that match. */
  kd?: number;
  /** PvP: the player's team won. PvE: the player finished the activity. */
  won?: boolean;
}

const val = (v: Record<string, { basic: { value: number } }> | undefined, k: string) => v?.[k]?.basic.value;

/** Perk socket indexes for a weapon, from its definition. */
function perkSockets(manifest: ManifestTables, itemHash: number): number[] {
  return manifest.extras?.[itemHash]?.socketCategories?.find(([c]) => c === SOCKET_WEAPON_PERKS)?.[1] ?? [];
}

const plugCat = (manifest: ManifestTables, hash: number) => manifest.extras?.[hash]?.plugCategory ?? '';
const isMasterwork = (cat: string) => /masterworks?\.stat|\.masterwork/.test(cat);
const isWeaponMod = (cat: string) => /weapon\.mod_/.test(cat) && !/mod_empty/.test(cat);

/**
 * Samples from one match report plus the players' profiles (keyed by membership id). Profiles
 * need components 100, 205 (equipment), and 305 (sockets). Weapons below legendary are skipped.
 */
export function extractSamples(
  manifest: ManifestTables,
  pgcr: DestinyPostGameCarnageReportData,
  profiles: Record<string, DestinyProfileResponse | undefined>,
): Sample[] {
  const role = classifyMode(pgcr.activityDetails.mode, pgcr.activityDetails.modes);
  if (!role) return [];
  const match = pgcr.activityDetails.instanceId;
  const out: Sample[] = [];
  for (const e of pgcr.entries) {
    const profile = profiles[e.player.destinyUserInfo.membershipId];
    const equipped = profile?.characterEquipment?.data?.[e.characterId]?.items ?? [];
    const sockets = profile?.itemComponents?.sockets?.data ?? {};
    const pvp = role.startsWith('pvp');
    const won = pvp ? e.standing === 0 : val(e.values, 'completed') === 1;
    for (const w of e.extended?.weapons ?? []) {
      const def = manifest.items[w.referenceId];
      if ((def?.inventory?.tierType ?? 0) < TIER_LEGENDARY) continue;
      const copy = equipped.find((i) => i.itemHash === w.referenceId && i.itemInstanceId);
      const plugs = copy && sockets[copy.itemInstanceId!]?.sockets;
      if (!copy || !plugs) continue; // swapped out since the match, or the profile hides sockets
      const perks = perkSockets(manifest, w.referenceId).map((i) => plugs[i]?.plugHash ?? 0);
      if (!perks.length || perks.every((p) => !p)) continue;
      const s: Sample = {
        match, at: pgcr.period, role, itemHash: w.referenceId, copy: copy.itemInstanceId!, perks,
        kills: val(w.values, 'uniqueWeaponKills') ?? 0,
        precisionKills: val(w.values, 'uniqueWeaponPrecisionKills') ?? 0,
        won,
      };
      for (const p of plugs) {
        if (!p.plugHash) continue;
        const cat = plugCat(manifest, p.plugHash);
        if (isMasterwork(cat)) s.masterwork = p.plugHash;
        else if (isWeaponMod(cat)) s.mod = p.plugHash;
      }
      if (pvp) {
        const kd = val(e.values, 'killsDeathsRatio');
        if (kd !== undefined) s.kd = kd;
      }
      out.push(s);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rollup: samples to per-weapon usage, by role.

export interface PerkUsage {
  /** The base (non-enhanced) perk's plug hash; enhanced copies count toward it. */
  hash: number;
  copies: number;
  /** Share of copies in this column that run it, 0 to 1. */
  share: number;
  /** The share it would have by pure luck: 1 / perks in the column. */
  chance: number;
  /** share / chance. Above 1 means people keep or pick it more than luck would give them. */
  lift: number;
}

export interface ComboUsage { hashes: [number, number]; copies: number; share: number }
export interface ShareOf { hash: number; copies: number; share: number }
export interface StatLean {
  statHash: number;
  /** Average stat points the chosen barrel, magazine, and masterwork add, minus the column average. */
  delta: number;
}

export interface RoleUsage {
  role: Role;
  /** Unique copies seen. */
  copies: number;
  kills: number;
  /** This weapon's share of all sampled legendary/exotic copies in this role, 0 to 1. */
  shareOfRole: number;
  /** One list per perk column, most used first. */
  columns: PerkUsage[][];
  /** Trait pairs (the two "frames" columns), most used first, top 10. */
  combos: ComboUsage[];
  masterworks: ShareOf[];
  mods: ShareOf[];
  /** Stats people chase with barrel, magazine, and masterwork picks, biggest lean first. */
  statLean: StatLean[];
}

export interface WeaponCommunity {
  itemHash: number;
  /** Where this weapon is used most relative to other weapons, by shareOfRole. */
  bestRole?: Role;
  roles: RoleUsage[];
}

export interface CommunityRollup {
  builtAt: string;
  /** First and last match time included. */
  from?: string;
  to?: string;
  samples: number;
  weapons: Record<string, WeaponCommunity>;
}

/** Maps an enhanced perk to its base perk (same name without "Enhanced"), within one column's pool. */
function baseOf(manifest: ManifestTables, pool: number[]): (hash: number) => number {
  const byName = new Map<string, number>();
  const name = (h: number) => (manifest.items[h]?.displayProperties.name ?? String(h)).replace(/\s+Enhanced$/i, '');
  const enhanced = (h: number) => /enhanced/i.test(manifest.items[h]?.itemTypeDisplayName ?? '');
  for (const h of [...pool].sort((a, b) => Number(enhanced(a)) - Number(enhanced(b)))) {
    if (!byName.has(name(h))) byName.set(name(h), h);
  }
  return (h) => byName.get(name(h)) ?? h;
}

/** The perks each column can roll, from the weapon's plug sets. */
function columnPools(manifest: ManifestTables, itemHash: number): number[][] {
  const entries = manifest.extras?.[itemHash]?.socketEntries ?? [];
  return perkSockets(manifest, itemHash).map((i) => {
    const [set, initial] = entries[i] ?? [0, 0];
    const pool = set ? manifest.plugSets?.[set] ?? [] : [];
    return pool.length ? pool : initial ? [initial] : [];
  });
}

const sortShare = <T extends { copies: number }>(xs: T[]) => xs.sort((a, b) => b.copies - a.copies);

export function rollup(manifest: ManifestTables, samples: Sample[], now = new Date()): CommunityRollup {
  // One entry per copy per role: the latest sample wins for the roll, kills add up.
  const copies = new Map<string, Sample & { totalKills: number }>();
  let from: string | undefined, to: string | undefined;
  for (const s of samples) {
    if (!from || s.at < from) from = s.at;
    if (!to || s.at > to) to = s.at;
    const key = `${s.role}|${s.copy}`;
    const prev = copies.get(key);
    if (!prev) copies.set(key, { ...s, totalKills: s.kills });
    else {
      const kills = prev.totalKills + s.kills;
      copies.set(key, s.at >= prev.at ? { ...s, totalKills: kills } : { ...prev, totalKills: kills });
    }
  }

  const roleTotals = new Map<Role, number>();
  const byWeapon = new Map<number, Map<Role, (Sample & { totalKills: number })[]>>();
  for (const c of copies.values()) {
    roleTotals.set(c.role, (roleTotals.get(c.role) ?? 0) + 1);
    let roles = byWeapon.get(c.itemHash);
    if (!roles) byWeapon.set(c.itemHash, (roles = new Map()));
    const list = roles.get(c.role) ?? [];
    list.push(c);
    roles.set(c.role, list);
  }

  const weapons: Record<string, WeaponCommunity> = {};
  for (const [itemHash, roles] of byWeapon) {
    const pools = columnPools(manifest, itemHash);
    const bases = pools.map((p) => baseOf(manifest, p));
    const traitCols = pools.map((p, i) => (p.some((h) => plugCat(manifest, h) === 'frames') ? i : -1)).filter((i) => i >= 0);
    // Base pool size per column (enhanced folded in), for the luck baseline.
    const poolSizes = pools.map((p, i) => new Set(p.map(bases[i]!)).size || 1);
    const statCols = pools.map((p, i) => (p.some((h) => /barrels|magazines|tubes|scopes|blades|arrows|batteries|guards|stocks/.test(plugCat(manifest, h))) ? i : -1)).filter((i) => i >= 0);

    const out: RoleUsage[] = [];
    for (const [role, list] of roles) {
      const n = list.length;
      const columns = pools.map((_, ci) => {
        const counts = new Map<number, number>();
        for (const c of list) {
          const h = c.perks[ci];
          if (h) counts.set(bases[ci]!(h), (counts.get(bases[ci]!(h)) ?? 0) + 1);
        }
        const chance = 1 / poolSizes[ci]!;
        return sortShare([...counts].map(([hash, k]) => ({ hash, copies: k, share: k / n, chance, lift: k / n / chance })));
      });

      const combos: ComboUsage[] = [];
      const [ta, tb] = traitCols;
      if (ta !== undefined && tb !== undefined) {
        const counts = new Map<string, number>();
        for (const c of list) {
          const a = c.perks[ta], b = c.perks[tb];
          if (a && b) {
            const key = `${bases[ta]!(a)}:${bases[tb]!(b)}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
        }
        for (const [key, k] of counts) {
          const [a, b] = key.split(':').map(Number) as [number, number];
          combos.push({ hashes: [a, b], copies: k, share: k / n });
        }
        sortShare(combos).splice(10);
      }

      const shareOf = (pick: (c: Sample) => number | undefined) => {
        const counts = new Map<number, number>();
        for (const c of list) { const h = pick(c); if (h) counts.set(h, (counts.get(h) ?? 0) + 1); }
        return sortShare([...counts].map(([hash, k]) => ({ hash, copies: k, share: k / n })));
      };

      out.push({
        role,
        copies: n,
        kills: list.reduce((t, c) => t + c.totalKills, 0),
        shareOfRole: n / (roleTotals.get(role) ?? n),
        columns,
        combos,
        masterworks: shareOf((c) => c.masterwork),
        mods: shareOf((c) => c.mod),
        statLean: statLean(manifest, list, pools, statCols),
      });
    }
    out.sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role));
    // "Best used in" = where it punches above its weight: its share of that role vs its average share.
    const avg = out.reduce((t, r) => t + r.shareOfRole, 0) / (out.length || 1);
    const best = [...out].filter((r) => r.copies >= 5).sort((a, b) => b.shareOfRole / avg - a.shareOfRole / avg)[0];
    weapons[itemHash] = { itemHash, ...(best ? { bestRole: best.role } : {}), roles: out };
  }

  return { builtAt: now.toISOString(), ...(from ? { from } : {}), ...(to ? { to } : {}), samples: samples.length, weapons };
}

/**
 * Which stats people chase: for barrel/magazine-style columns and the masterwork, the stat points
 * of what they run, minus what an average pick from the same column would give.
 */
function statLean(manifest: ManifestTables, list: Sample[], pools: number[][], statCols: number[]): StatLean[] {
  const inv = (h: number) => manifest.extras?.[h]?.investment ?? [];
  const totals = new Map<number, number>();
  const add = (stat: number, v: number) => totals.set(stat, (totals.get(stat) ?? 0) + v);
  for (const ci of statCols) {
    const pool = pools[ci]!;
    if (!pool.length) continue;
    // Column average per stat.
    const avg = new Map<number, number>();
    for (const h of pool) for (const [s, v] of inv(h)) avg.set(s, (avg.get(s) ?? 0) + v / pool.length);
    for (const c of list) {
      const h = c.perks[ci];
      if (!h) continue;
      for (const [s, v] of inv(h)) add(s, v);
      for (const [s, v] of avg) add(s, -v);
    }
  }
  for (const c of list) if (c.masterwork) for (const [s, v] of inv(c.masterwork)) add(s, v);
  return [...totals]
    .map(([statHash, t]) => ({ statHash, delta: Math.round((t / list.length) * 10) / 10 }))
    .filter((x) => x.delta !== 0 && manifest.stats[x.statHash]?.displayProperties.name)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

// ---------------------------------------------------------------------------------------------
// Weapon families: Bungie gives a reissued weapon (new season, holofoil, adept, new origin trait) a
// new item hash, so the crawl files its copies apart. Players treat them as one gun with one perk
// meta, so appraisals pool every version that shares the name and weapon type.

const familyIndex = new WeakMap<ManifestTables, Map<string, number[]>>();
const familyKey = (manifest: ManifestTables, hash: number): string | undefined => {
  const def = manifest.items[hash];
  const name = def?.displayProperties?.name;
  if (!name || def.itemType !== 3) return undefined;
  return `${name.replace(/\s*\((Adept|Timelost|Harrowed)\)$/i, '').toLowerCase()}|${def.itemTypeDisplayName ?? ''}`;
};

/** Every item hash that is a version of this weapon (itself included). */
export function weaponFamily(manifest: ManifestTables, itemHash: number): number[] {
  let index = familyIndex.get(manifest);
  if (!index) {
    index = new Map();
    for (const h of Object.keys(manifest.items)) {
      const k = familyKey(manifest, Number(h));
      if (!k) continue;
      const list = index.get(k);
      if (list) list.push(Number(h)); else index.set(k, [Number(h)]);
    }
    familyIndex.set(manifest, index);
  }
  const k = familyKey(manifest, itemHash);
  return (k && index.get(k)) || [itemHash];
}

/**
 * Community usage for a weapon with every version of it pooled, in this hash's perk columns.
 * Perks are matched to columns by name (enhanced folded in), so a reissue with a different socket
 * layout or new perk hashes still lines up. Returns the weapon's own entry when no other version has data.
 */
export function communityFor(
  manifest: ManifestTables,
  weapons: Record<string, WeaponCommunity> | undefined,
  itemHash: number,
): WeaponCommunity | undefined {
  if (!weapons) return undefined;
  const members = weaponFamily(manifest, itemHash).filter((h) => weapons[h]);
  if (!members.length) return undefined;
  if (members.length === 1 && members[0] === itemHash) return weapons[itemHash];

  const pools = columnPools(manifest, itemHash);
  const bases = pools.map((p) => baseOf(manifest, p));
  const poolSizes = pools.map((p, i) => new Set(p.map(bases[i]!)).size || 1);
  const plain = (h: number) => (manifest.items[h]?.displayProperties.name ?? '').replace(/\s+Enhanced$/i, '').toLowerCase();
  const byName = new Map<string, [number, number][]>();
  pools.forEach((pool, ci) => {
    for (const h of pool) {
      const n = plain(h);
      if (!n) continue;
      const list = byName.get(n) ?? [];
      if (!list.some(([c]) => c === ci)) list.push([ci, bases[ci]!(h)]);
      byName.set(n, list);
    }
  });
  /** Target column and base hash for a perk seen in column `ci` of another version. */
  const place = (hash: number, ci: number): [number, number] => {
    const hits = byName.get(plain(hash)) ?? [];
    return hits.find(([c]) => c === ci) ?? hits[0] ?? [ci, hash];
  };

  const merged = new Map<Role, { copies: number; kills: number; shareOfRole: number; cols: Map<number, number>[]; combos: Map<string, number>; mw: Map<number, number>; mods: Map<number, number>; lean: { n: number; lean: StatLean[] } }>();
  for (const h of members) {
    for (const r of weapons[h]!.roles) {
      let m = merged.get(r.role);
      if (!m) merged.set(r.role, (m = { copies: 0, kills: 0, shareOfRole: 0, cols: pools.map(() => new Map()), combos: new Map(), mw: new Map(), mods: new Map(), lean: { n: 0, lean: [] } }));
      m.copies += r.copies;
      m.kills += r.kills;
      m.shareOfRole += r.shareOfRole;
      r.columns.forEach((col, ci) => {
        for (const p of col) {
          const [tc, base] = place(p.hash, ci);
          const target = (m.cols[tc] ??= new Map());
          target.set(base, (target.get(base) ?? 0) + p.copies);
        }
      });
      for (const c of r.combos) {
        const key = c.hashes.map((x) => place(x, -1)[1]).join(':');
        m.combos.set(key, (m.combos.get(key) ?? 0) + c.copies);
      }
      for (const x of r.masterworks) m.mw.set(x.hash, (m.mw.get(x.hash) ?? 0) + x.copies);
      for (const x of r.mods) m.mods.set(x.hash, (m.mods.get(x.hash) ?? 0) + x.copies);
      // Stat lean is an average; keep the best-sampled version's.
      if (r.copies > m.lean.n) m.lean = { n: r.copies, lean: r.statLean };
    }
  }

  const roles: RoleUsage[] = [...merged].map(([role, m]) => {
    const n = m.copies;
    const shares = (map: Map<number, number>) => sortShare([...map].map(([hash, k]) => ({ hash, copies: k, share: k / n })));
    return {
      role, copies: n, kills: m.kills, shareOfRole: m.shareOfRole,
      columns: m.cols.map((col, ci) => {
        const chance = 1 / (poolSizes[ci] ?? 1);
        return sortShare([...col].map(([hash, k]) => ({ hash, copies: k, share: k / n, chance, lift: k / n / chance })));
      }),
      combos: sortShare([...m.combos].map(([key, k]) => ({ hashes: key.split(':').map(Number) as [number, number], copies: k, share: k / n }))).slice(0, 10),
      masterworks: shares(m.mw),
      mods: shares(m.mods),
      statLean: m.lean.lean,
    };
  }).sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role));
  const avg = roles.reduce((t, r) => t + r.shareOfRole, 0) / (roles.length || 1);
  const best = [...roles].filter((r) => r.copies >= 5).sort((a, b) => b.shareOfRole / avg - a.shareOfRole / avg)[0];
  return { itemHash, ...(best ? { bestRole: best.role } : {}), roles };
}

// ---------------------------------------------------------------------------------------------
// Appraisal: grades one copy against what the community runs, like a popularity roll appraiser.

export type Grade = 'S' | 'A' | 'B' | 'C' | 'D' | 'F';
export const GRADES: Grade[] = ['S', 'A', 'B', 'C', 'D', 'F'];
export type UseGroup = 'pve' | 'pvp';
const GROUP_ROLES: Record<UseGroup, Role[]> = { pve: ['pve-endgame', 'pve', 'patrol'], pvp: ['pvp-endgame', 'pvp'] };

/** Fewer copies than this and a weapon (or role) gets no grade: too little to go on. */
export const MIN_COPIES = 5;
/** Pseudo-copies added to every perk before comparing popularity (see appraiseCommunity). */
const SMOOTHING = 1;

export interface PerkMark {
  /** Where the community favors this perk on this weapon. */
  use?: UseGroup | 'both';
  /** Share of copies running it, in PvE and PvP (0 to 1). */
  pve?: number;
  pvp?: number;
  /** How it ranks in its column overall: 1 = the most used choice, 0 = never seen. */
  rel: number;
  /** On the slotted perk: another option this copy can switch to is more popular. */
  better?: boolean;
}

export interface CommunityAppraisal {
  /** Popularity grade of the perks as slotted. Absent when there isn't enough data. */
  grade?: Grade;
  /** The grade with the most popular option picked in each column this copy can switch. */
  bestGrade?: Grade;
  betterPossible: boolean;
  /** The activity type where this exact roll scores highest. */
  usedFor?: Role;
  /** Whether the slotted traits are favored for PvE, PvP, or both. */
  rollType?: UseGroup | 'both';
  /** Which crowd the grade is measured against: PvE or PvP players (absent: everyone, too few on either side). */
  gradeGroup?: UseGroup;
  /** Copies of this weapon behind the numbers (all versions of it combined). */
  copies: number;
  /** One entry per perk option, aligned with the item's perk columns. */
  perks: PerkMark[][];
  /** Per column: true for trait columns, which count double in the score. */
  traitColumns: boolean[];
  /** Per column: the option index that reaches the best grade. */
  bestPicks: number[];
}

/**
 * Popularity score (0 to 1) of a roll from its perk marks: `picks` is the option index per column.
 * Trait columns count double. Shared by the server and the web app's perk preview.
 */
export function scoreRoll(marks: PerkMark[][], traitColumns: boolean[], picks: number[]): number {
  let total = 0, weight = 0;
  marks.forEach((col, i) => {
    const m = col[picks[i] ?? 0];
    if (!m) return;
    const w = traitColumns[i] ? 2 : 1;
    total += w * m.rel;
    weight += w;
  });
  return weight ? total / weight : 0;
}

interface Bucket { copies: number; columns: Map<number, number>[] }

/** Merges role rollups into one bucket: copies per base perk hash, per column. */
function mergeRoles(roles: RoleUsage[]): Bucket {
  const columns: Map<number, number>[] = [];
  let copies = 0;
  for (const r of roles) {
    copies += r.copies;
    r.columns.forEach((col, ci) => {
      const m = (columns[ci] ??= new Map());
      for (const p of col) m.set(p.hash, (m.get(p.hash) ?? 0) + p.copies);
    });
  }
  return { copies, columns };
}

export const toGrade = (score: number): Grade =>
  score >= 0.9 ? 'S' : score >= 0.75 ? 'A' : score >= 0.55 ? 'B' : score >= 0.35 ? 'C' : score >= 0.15 ? 'D' : 'F';

/**
 * Grades a copy's perks (hashes per column, slotted first) against community usage.
 * `perks` follows ItemRow.perks: one list per column, the slotted perk first, then alternatives.
 */
export function appraiseCommunity(
  manifest: ManifestTables,
  weapon: WeaponCommunity | undefined,
  itemHash: number,
  perks: { hash?: number; active: boolean }[][],
): CommunityAppraisal {
  const slottedIdx = perks.map((c) => Math.max(0, c.findIndex((p) => p.active)));
  const empty: CommunityAppraisal = {
    betterPossible: false, copies: 0, perks: perks.map((c) => c.map(() => ({ rel: 0 }))),
    traitColumns: perks.map(() => false), bestPicks: slottedIdx,
  };
  if (!weapon) return empty;
  const pools = columnPools(manifest, itemHash);
  const bases = pools.map((p) => baseOf(manifest, p));
  const traitCol = (ci: number) => pools[ci]?.some((h) => plugCat(manifest, h) === 'frames') ?? false;
  /** Which rollup column a plug belongs to, and its base hash there. */
  const locate = (hash: number): [number, number] | undefined => {
    for (let ci = 0; ci < pools.length; ci++) {
      if (pools[ci]!.includes(hash)) return [ci, bases[ci]!(hash)];
    }
    // Not in the current pool (a retired perk): match by name in any column.
    for (let ci = 0; ci < pools.length; ci++) {
      const b = bases[ci]!(hash);
      if (b !== hash) return [ci, b];
    }
    return undefined;
  };

  const all = mergeRoles(weapon.roles);
  const groups = { pve: mergeRoles(weapon.roles.filter((r) => GROUP_ROLES.pve.includes(r.role))), pvp: mergeRoles(weapon.roles.filter((r) => GROUP_ROLES.pvp.includes(r.role))) };
  // Popularity next to the column's top pick. One pseudo-copy per perk (add-one smoothing) keeps a
  // handful of copies from reading as "everyone avoids this perk"; with real volume it fades out.
  const rel = (b: Bucket, ci: number, base: number) => {
    const col = b.columns[ci];
    if (!col?.size) return 0;
    return ((col.get(base) ?? 0) + SMOOTHING) / (Math.max(...col.values()) + SMOOTHING);
  };
  const share = (b: Bucket, ci: number, base: number) => (b.copies ? (b.columns[ci]?.get(base) ?? 0) / b.copies : 0);
  /** Favored: at least half as common as the column's top pick, and above luck. */
  const favored = (b: Bucket, ci: number, base: number) =>
    b.copies >= MIN_COPIES && rel(b, ci, base) >= 0.5 && share(b, ci, base) >= 1 / (new Set(pools[ci]!.map(bases[ci]!)).size || 1);

  const located = perks.map((col) => col.map((p) => (p.hash ? locate(p.hash) : undefined)));

  /** Score of a roll in a bucket: traits count double. `pick` chooses the option per column. */
  const score = (b: Bucket, pick: (col: number) => number) => {
    let total = 0, weight = 0;
    located.forEach((col, i) => {
      const loc = col[pick(i)];
      if (!loc) return;
      const w = traitCol(loc[0]) ? 2 : 1;
      total += w * rel(b, loc[0], loc[1]);
      weight += w;
    });
    return weight ? total / weight : 0;
  };
  const slotted = (i: number) => Math.max(0, perks[i]!.findIndex((p) => p.active));

  // Grade against the crowd this roll belongs to: a PvE roll is judged by what PvE players run,
  // not by a blend where PvP favorites drag it down. Falls back to everyone when neither side has enough copies.
  const fits = (['pve', 'pvp'] as const)
    .filter((g) => groups[g].copies >= MIN_COPIES)
    .map((g) => ({ g, s: score(groups[g], slotted) }))
    .sort((a, b) => b.s - a.s || groups[b.g].copies - groups[a.g].copies);
  const gradeGroup: UseGroup | undefined = fits[0]?.g;
  const graded = gradeGroup ? groups[gradeGroup] : all;

  const marks: PerkMark[][] = located.map((col) => col.map((loc) => {
    if (!loc) return { rel: 0 };
    const [ci, base] = loc;
    const m: PerkMark = { rel: rel(graded, ci, base) };
    if (groups.pve.copies) m.pve = share(groups.pve, ci, base);
    if (groups.pvp.copies) m.pvp = share(groups.pvp, ci, base);
    const e = favored(groups.pve, ci, base), v = favored(groups.pvp, ci, base);
    if (e || v) m.use = e && v ? 'both' : e ? 'pve' : 'pvp';
    return m;
  }));

  const bestPick = (i: number) => {
    let best = slotted(i), bestRel = -1;
    marks[i]!.forEach((m, k) => { if (m.rel > bestRel) { bestRel = m.rel; best = k; } });
    return best;
  };
  marks.forEach((col, i) => {
    const s = col[slotted(i)];
    if (s && col.some((m, k) => k !== slotted(i) && m.rel > s.rel)) s.better = true;
  });

  const traitColumns = located.map((col) => col.some((l) => !!l && traitCol(l[0])));
  const out: CommunityAppraisal = {
    betterPossible: false, copies: all.copies, perks: marks, traitColumns, bestPicks: marks.map((_, i) => bestPick(i)),
  };
  if (all.copies < MIN_COPIES) return out;
  if (gradeGroup) out.gradeGroup = gradeGroup;
  out.grade = toGrade(score(graded, slotted));
  out.bestGrade = toGrade(score(graded, bestPick));
  out.betterPossible = GRADES.indexOf(out.bestGrade) < GRADES.indexOf(out.grade);

  let bestRole: { role: Role; s: number; copies: number } | undefined;
  for (const r of weapon.roles) {
    if (r.copies < MIN_COPIES) continue;
    const s = score(mergeRoles([r]), slotted);
    if (!bestRole || s > bestRole.s || (s === bestRole.s && r.copies > bestRole.copies)) bestRole = { role: r.role, s, copies: r.copies };
  }
  if (bestRole) out.usedFor = bestRole.role;

  // Roll type from the slotted traits: both only when every trait is favored in both.
  const traitUses = located.map((col, i) => {
    const loc = col[slotted(i)];
    return loc && traitCol(loc[0]) ? marks[i]![slotted(i)]!.use : null;
  }).filter((u) => u !== null);
  if (traitUses.length && traitUses.every((u) => u)) {
    if (traitUses.every((u) => u === 'both')) out.rollType = 'both';
    else if (traitUses.every((u) => u === 'both' || u === 'pve')) out.rollType = 'pve';
    else if (traitUses.every((u) => u === 'both' || u === 'pvp')) out.rollType = 'pvp';
  }
  return out;
}

export interface TopWeapon {
  /** One version's hash (the most used); every version is pooled into the numbers. */
  itemHash: number;
  name: string;
  type: string;
  tier: string;
  /** Unique copies seen in this role, all versions together. */
  copies: number;
  /** Share of all sampled copies in this role, 0 to 1. */
  share: number;
  /** The most used trait pair, by name. */
  traits?: [string, string];
}

/**
 * The most used weapons in one kind of activity, with reissues and adept versions pooled by name
 * and type (see weaponFamily). For the chat: "what do people run in endgame PvE".
 */
export function topWeapons(manifest: ManifestTables, rollup: CommunityRollup | undefined, role: Role, limit = 25): TopWeapon[] {
  if (!rollup) return [];
  const groups = new Map<string, { best: number; bestCopies: number; copies: number; share: number }>();
  for (const w of Object.values(rollup.weapons)) {
    const r = w.roles.find((x) => x.role === role);
    if (!r?.copies) continue;
    const key = familyKey(manifest, w.itemHash) ?? String(w.itemHash);
    const g = groups.get(key) ?? { best: w.itemHash, bestCopies: 0, copies: 0, share: 0 };
    g.copies += r.copies;
    g.share += r.shareOfRole;
    if (r.copies > g.bestCopies) Object.assign(g, { best: w.itemHash, bestCopies: r.copies });
    groups.set(key, g);
  }
  const name = (h: number) => manifest.items[h]?.displayProperties.name ?? '';
  return [...groups.values()]
    .sort((a, b) => b.copies - a.copies)
    .slice(0, limit)
    .map((g) => {
      const def = manifest.items[g.best];
      const combo = rollup.weapons[g.best]?.roles.find((x) => x.role === role)?.combos[0];
      const traits = combo && name(combo.hashes[0]) && name(combo.hashes[1]) ? [name(combo.hashes[0]), name(combo.hashes[1])] as [string, string] : undefined;
      return {
        itemHash: g.best, name: name(g.best), type: def?.itemTypeDisplayName ?? '', tier: def?.inventory?.tierTypeName ?? '',
        copies: g.copies, share: Math.round(g.share * 1000) / 1000, ...(traits ? { traits } : {}),
      };
    })
    .filter((w) => w.name);
}
