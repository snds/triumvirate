// Seasons for Records' season filter: which season each collectible item, ornament, and triumph
// belongs to, and the list of seasons to pick from. Items with no season (evergreen gear, most
// triumphs, Year 1 and 2 items Bungie never tagged) belong to "General".
import type { ManifestTables } from './manifest.ts';
import type { NodeView, RecordView } from './records.ts';

export interface SeasonOption {
  /** Bungie's season number (1 = Red War, 26 = Heresy). */
  number: number;
  name: string;
}

type SeasonManifest = Pick<ManifestTables, 'items'> & Partial<Pick<ManifestTables, 'extras' | 'season'>>;

/** Seasons that have started, newest first. */
export function seasonOptions(m: Pick<ManifestTables, 'season'>, now = Date.now()): SeasonOption[] {
  return Object.values(m.season?.seasons ?? {})
    .filter((s) => s.number > 0 && s.name && (!s.startDate || Date.parse(s.startDate) <= now))
    .map((s) => ({ number: s.number, name: s.name }))
    .sort((a, b) => b.number - a.number);
}

const lookups = new WeakMap<object, (hash: number) => number | undefined>();

/**
 * A lookup from item hash to season number. The item's own seasonHash wins; otherwise its
 * watermark, read against the watermarks of items that carry both. Undefined means General.
 */
export function itemSeasonOf(m: SeasonManifest): (hash: number) => number | undefined {
  const extras = m.extras ?? {};
  const cached = lookups.get(extras);
  if (cached) return cached;
  const number = (seasonHash?: number) => (seasonHash ? m.season?.seasons[seasonHash]?.number || undefined : undefined);
  // Watermark → the season most items wearing it name (a watermark is reused within a season).
  const votes = new Map<string, Map<number, number>>();
  for (const x of Object.values(extras)) {
    const n = number(x.seasonHash);
    if (!n || !x.watermark) continue;
    const v = votes.get(x.watermark) ?? new Map<number, number>();
    v.set(n, (v.get(n) ?? 0) + 1);
    votes.set(x.watermark, v);
  }
  const byMark = new Map<string, number>();
  for (const [mark, v] of votes) byMark.set(mark, [...v].sort((a, b) => b[1] - a[1])[0]![0]);
  const fn = (hash: number) => {
    const x = extras[hash];
    return number(x?.seasonHash) ?? (x?.watermark ? byMark.get(x.watermark) : undefined);
  };
  lookups.set(extras, fn);
  return fn;
}

/** "Season of the Wish" → "wish", "Episode: Heresy" → "heresy", so tree nodes can be matched to seasons. */
const norm = (s: string) => s.toLowerCase().replace(/^(season of (the )?|episode:?\s*)/, '').trim();

/**
 * Stamps `season` on records that belong to one:
 * - Catalysts and patterns take their weapon's season (by weapon name; a reissue counts as its newest).
 * - Triumphs under a category named for a season ("Season of the Wish", "Episode: Echoes") take it.
 * Everything else stays General. Mutates the records in place, including the copies in Nearly
 * done, Tracked, and titles.
 */
export function markRecordSeasons(
  screen: { triumphs: NodeView[]; legacy: NodeView[]; catalysts?: NodeView[]; patterns?: NodeView[]; titles?: { records: RecordView[] }[]; nearly?: RecordView[]; tracked?: RecordView[] },
  m: SeasonManifest,
): void {
  const seasonOf = itemSeasonOf(m);
  const weapons = new Map<string, number>();
  for (const [key, d] of Object.entries(m.items)) {
    if (d.itemType !== 3 || !d.collectibleHash || !d.displayProperties?.name) continue;
    const n = seasonOf(Number(key));
    const name = d.displayProperties.name.toLowerCase();
    if (n && n > (weapons.get(name) ?? 0)) weapons.set(name, n);
  }
  const byName = new Map(seasonOptions(m, Infinity).map((s) => [norm(s.name), s.number]));
  const stamped = new Map<number, number>();
  const stamp = (r: RecordView, n?: number) => { if (n) { r.season = n; stamped.set(r.hash, n); } };

  const weaponWalk = (nodes: NodeView[] | undefined, strip: RegExp) => {
    const walk = (n: NodeView) => {
      for (const r of n.records ?? []) stamp(r, weapons.get(r.name.toLowerCase().replace(strip, '').trim()));
      n.nodes?.forEach(walk);
    };
    nodes?.forEach(walk);
  };
  weaponWalk(screen.catalysts, /\s*catalyst$/);
  weaponWalk(screen.patterns, /\s*pattern$/);

  const treeWalk = (n: NodeView, inherited?: number) => {
    const here = byName.get(norm(n.name)) ?? inherited;
    for (const r of n.records ?? []) stamp(r, here);
    n.nodes?.forEach((k) => treeWalk(k, here));
  };
  [...screen.triumphs, ...screen.legacy].forEach((n) => treeWalk(n));

  for (const r of [...(screen.nearly ?? []), ...(screen.tracked ?? []), ...(screen.titles ?? []).flatMap((t) => t.records)]) {
    const n = stamped.get(r.hash);
    if (n) r.season = n;
  }
}
