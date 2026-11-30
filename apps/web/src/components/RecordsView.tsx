// The Records screen. One rail on the left is the only navigation: a season picker that scopes
// the whole page, then groups (Progress, Weapons, Collections), then the list you're in, then
// that list's categories. The page head keeps a single
// Show filter whose options fit the list (All / To do / Done for triumphs, All / Missing / Owned
// for collections). On a narrow screen the rail moves into a sheet behind the list's name.
// Search uses the app's search box.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CLASS_KINDS, COSMETIC_KINDS, COSMETIC_LABEL, filterNodes, filterRecords, type Cosmetic, type CosmeticKind, type SeasonOption } from '@triumvirate/core/browser';
import type { CharacterRow, ExoticGap, NodeView, RecordView, TitleView } from '@triumvirate/core';
import { fetchCosmetics, fetchRecords, trackRecord, type RecordsResponse } from '../api.ts';
import { timeAgo } from '../inventory.ts';
import { usePref } from '../prefs.ts';
import { ComboBox, type ComboOption } from '../ui/ComboBox.tsx';
import { Select, type SelectOption } from '../ui/Select.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { CharacterPicker } from './CharacterPicker.tsx';
import { CollectionGrid } from './CollectionGrid.tsx';
import { Icon } from './Icon.tsx';
import { PageHead } from './PageHead.tsx';
import { Reveal, Sk } from './Skeleton.tsx';

type Dest = 'titles' | 'triumphs' | 'nearly' | 'tracked' | 'catalysts' | 'patterns' | 'exotics' | CosmeticKind;
/** The rail's groups, in order. */
const GROUPS: { label: string; dests: Dest[] }[] = [
  { label: 'Progress', dests: ['titles', 'triumphs', 'nearly', 'tracked'] },
  { label: 'Weapons', dests: ['catalysts', 'patterns', 'exotics'] },
  { label: 'Collections', dests: [...COSMETIC_KINDS] },
];
const LABEL: Record<Dest, string> = {
  titles: 'Titles', triumphs: 'Triumphs', nearly: 'Nearly done', tracked: 'Tracked',
  catalysts: 'Catalysts', patterns: 'Patterns', exotics: 'Missing exotics', ...COSMETIC_LABEL,
};
const DESTS = new Set<Dest>(GROUPS.flatMap((g) => g.dests));
const isCollection = (d: Dest): d is CosmeticKind => (COSMETIC_KINDS as string[]).includes(d);

/**
 * The one filter. `open` reads "To do" on triumph lists and "Missing" on collections; `done` reads
 * "Done" or "Owned". Patterns add "Has Deepsight". Lists where every row is the same state
 * (Nearly done, Missing exotics) have no filter.
 */
type Show = 'all' | 'open' | 'done' | 'deepsight';
const showOptions = (d: Dest): SelectOption<Show>[] => {
  if (d === 'nearly' || d === 'exotics') return [];
  if (isCollection(d)) return [{ value: 'all', label: 'All' }, { value: 'open', label: 'Missing' }, { value: 'done', label: 'Owned' }];
  const base: SelectOption<Show>[] = [{ value: 'all', label: 'All' }, { value: 'open', label: 'To do' }, { value: 'done', label: 'Done' }];
  return d === 'patterns' ? [...base, { value: 'deepsight', label: 'Has Deepsight' }] : base;
};
const CLASS_NAMES: Record<number, string> = { 0: 'Titan', 1: 'Hunter', 2: 'Warlock' };

const pct = (progress: number, completion: number) => (completion > 0 ? Math.min(100, (progress / completion) * 100) : 0);
const allRecords = (nodes: NodeView[]) => {
  const out: RecordView[] = [];
  const walk = (n: NodeView) => { out.push(...(n.records ?? [])); n.nodes?.forEach(walk); };
  nodes.forEach(walk);
  return out;
};
const doneOf = (records: RecordView[]) => `${records.filter((r) => r.complete).length}/${records.length}`;

/** The season filter: every season, items with none ("General"), or one season by number. */
type SeasonPick = 'all' | 'general' | number;
const seasonKey = (p: SeasonPick) => String(p);
const seasonFromKey = (k: string): SeasonPick => (k === 'all' || k === 'general' ? k : Number(k));
const inSeason = (pick: SeasonPick, s?: number) => pick === 'all' || (pick === 'general' ? !s : s === pick);

/** A record tree cut to one season; each node recounted from what's left. */
const seasonNodes = (nodes: NodeView[], pick: SeasonPick): NodeView[] => {
  if (pick === 'all') return nodes;
  const walk = (n: NodeView): NodeView | null => {
    const records = (n.records ?? []).filter((r) => inSeason(pick, r.season));
    const kids = (n.nodes ?? []).map(walk).filter((x): x is NodeView => !!x);
    if (!records.length && !kids.length) return null;
    const all = [...records, ...allRecords(kids)];
    return { ...n, progress: all.filter((r) => r.complete).length, completion: all.length, records: records.length ? records : undefined, nodes: kids.length ? kids : undefined };
  };
  return nodes.map(walk).filter((x): x is NodeView => !!x);
};

/** Keep only patterns with a Deepsight copy; recount each node from what's left. */
const onlyDeepsight = (n: NodeView): NodeView | null => {
  const records = (n.records ?? []).filter((r) => r.deepsight);
  const nodes = (n.nodes ?? []).map(onlyDeepsight).filter((x): x is NodeView => !!x);
  if (!records.length && !nodes.length) return null;
  return { ...n, records: records.length ? records : undefined, nodes: nodes.length ? nodes : undefined };
};

export function RecordsView({ characters, characterId, onCharacter, query, onToast }: {
  characters: CharacterRow[];
  characterId: string;
  onCharacter: (id: string) => void;
  /** The app's search box. */
  query: string;
  onToast: (text: string) => void;
}) {
  const [data, setData] = useState<RecordsResponse>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [savedDest, setDest] = usePref<Dest>('records.dest', 'titles');
  const dest: Dest = DESTS.has(savedDest) ? savedDest : 'titles';
  const [shows, setShows] = usePref<Partial<Record<Dest, Show>>>('records.show', {});
  const [mine, setMine] = useState<Set<number>>(new Set());
  const [openTitle, setOpenTitle] = useState<number>();
  /** The category picked under each tree list (Triumphs, Catalysts, Patterns). */
  const [category, setCategory] = useState<Partial<Record<Dest, number>>>({});
  const [railOpen, setRailOpen] = useState(false);
  const [cosmetics, setCosmetics] = useState<Cosmetic[]>();
  const [cosmeticsError, setCosmeticsError] = useState<string>();
  const [savedSeason, setSeason] = usePref<SeasonPick>('records.season', 'all');
  const seasons = data?.seasons ?? [];
  const season: SeasonPick = typeof savedSeason === 'number' && data && !seasons.some((s) => s.number === savedSeason) ? 'all' : savedSeason;
  const seasonName = season === 'all' ? undefined : season === 'general' ? 'General' : seasons.find((s) => s.number === season)?.name;

  const options = showOptions(dest);
  const show: Show = options.some((o) => o.value === shows[dest]) ? shows[dest]! : 'all';

  const load = useCallback(async (refresh = false) => {
    setBusy(true);
    try {
      const next = await fetchRecords(characterId || undefined, refresh);
      setData(next);
      setMine(new Set(next.pinned ?? []));
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
    // Collections are account-wide: one pull feeds every collection count in the rail.
    fetchCosmetics(refresh).then((r) => { setCosmetics(r.items); setCosmeticsError(undefined); }, (e: Error) => setCosmeticsError(e.message));
  }, [characterId]);
  useEffect(() => { void load(); }, [load]);

  // Every record once, by hash, so a newly pinned one can show on the Tracked list right away.
  const byHash = useMemo(() => {
    const m = new Map<number, RecordView>();
    if (!data) return m;
    const walk = (n: NodeView) => { for (const r of n.records ?? []) m.set(r.hash, r); for (const k of n.nodes ?? []) walk(k); };
    [...data.triumphs, ...data.legacy, ...(data.catalysts ?? []), ...(data.patterns ?? [])].forEach(walk);
    for (const t of data.titles) for (const r of t.records) if (!m.has(r.hash)) m.set(r.hash, r);
    for (const r of [...data.tracked, ...data.nearly]) if (!m.has(r.hash)) m.set(r.hash, r);
    return m;
  }, [data]);

  const toggleTrack = useCallback(async (r: RecordView) => {
    const on = !mine.has(r.hash);
    setMine((s) => { const n = new Set(s); if (on) n.add(r.hash); else n.delete(r.hash); return n; });
    const res = await trackRecord(r.hash, on);
    if (res.error) {
      onToast(res.error);
      setMine((s) => { const n = new Set(s); if (on) n.delete(r.hash); else n.add(r.hash); return n; });
    }
  }, [mine, onToast]);

  const f = { hideComplete: show === 'open', onlyComplete: show === 'done', query };
  const inGame = data?.tracked.filter((r) => r.trackedInGame) ?? [];
  const tracked = [...inGame, ...[...mine].map((h) => byHash.get(h)).filter((r): r is RecordView => !!r && !r.trackedInGame)]
    .filter((r) => inSeason(season, r.season));

  // Everything cut to the picked season, before the Show filter: the rail counts read this.
  const seasonal = useMemo(() => data && {
    titles: season === 'all' || season === 'general' ? data.titles : [],
    triumphs: seasonNodes(data.triumphs, season),
    legacy: seasonNodes(data.legacy, season),
    catalysts: seasonNodes(data.catalysts ?? [], season),
    patterns: seasonNodes(data.patterns ?? [], season),
    nearly: data.nearly.filter((r) => inSeason(season, r.season)),
    exotics: (data.exotics ?? []).filter((g) => inSeason(season, g.season)),
  }, [data, season]);
  // Armor and armor ornaments follow the selected character's class; the rest are account-wide.
  const classType = characters.find((c) => c.id === characterId)?.classType;
  const seasonalCosmetics = useMemo(() => cosmetics?.filter((c) => inSeason(season, c.season)
    && (!CLASS_KINDS.has(c.kind) || classType === undefined || c.classType === 3 || c.classType === classType)), [cosmetics, season, classType]);
  const character = characters.find((c) => c.id === (data?.characterId ?? characterId));
  const shownFor = data && (!data.characterId || data.characterId === characterId || !characterId);
  const card = (r: RecordView, withPath = false) => (
    <RecordCard key={r.hash} record={r} tracked={mine.has(r.hash)} onTrack={toggleTrack} withPath={withPath} />
  );

  // The categories under a tree list, as the Show filter leaves them.
  const trees = useMemo(() => {
    if (!seasonal) return {} as Partial<Record<Dest, { active: NodeView[]; legacy: NodeView[] }>>;
    const patterns = show === 'deepsight' && dest === 'patterns' ? seasonal.patterns.map(onlyDeepsight).filter((x): x is NodeView => !!x) : seasonal.patterns;
    return {
      triumphs: { active: filterNodes(seasonal.triumphs, f), legacy: filterNodes(seasonal.legacy, f) },
      catalysts: { active: filterNodes(seasonal.catalysts, f), legacy: [] },
      patterns: { active: filterNodes(patterns, show === 'deepsight' ? { query } : f), legacy: [] },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seasonal, show, dest, query]);

  /** The count beside each list in the rail: done of total, or how many. */
  const count = (d: Dest): string | undefined => {
    if (isCollection(d)) {
      if (!seasonalCosmetics) return undefined;
      const all = seasonalCosmetics.filter((c) => c.kind === d);
      return `${all.filter((c) => c.owned).length}/${all.length}`;
    }
    if (!seasonal) return undefined;
    switch (d) {
      case 'titles': return `${seasonal.titles.filter((t) => t.complete).length}/${seasonal.titles.length}`;
      case 'triumphs': return doneOf(allRecords(seasonal.triumphs));
      case 'catalysts': return doneOf(allRecords(seasonal.catalysts));
      case 'patterns': return doneOf(allRecords(seasonal.patterns));
      case 'nearly': return String(seasonal.nearly.length);
      case 'tracked': return String(tracked.length);
      case 'exotics': return String(seasonal.exotics.length);
    }
  };

  const pick = (d: Dest, cat?: number) => {
    setDest(d);
    setOpenTitle(undefined);
    if (cat !== undefined) setCategory((c) => ({ ...c, [d]: cat }));
    setRailOpen(false);
  };
  const tree = trees[dest];
  const treeNodes = tree ? [...tree.active, ...tree.legacy] : [];
  const currentCat = treeNodes.find((n) => n.hash === category[dest]) ?? treeNodes[0];

  const seasonPicker = (
    <ComboBox
      className="records-season"
      label="Season"
      labelClassName="records-rail__label"
      value={seasonKey(season)}
      options={seasonChoices(seasons)}
      onChange={(k) => setSeason(seasonFromKey(k))}
      emptyText="No season matches"
    />
  );
  const rail = (
    <RecordsRail
      seasonPicker={seasonPicker}
      dest={dest}
      count={count}
      tree={tree}
      currentCat={currentCat?.hash}
      onPick={pick}
    />
  );

  return (
    <section className="records" aria-label="Records">
      <PageHead>
      <header className="records__header">
        <div className="page-head__titles">
          <h2 className="records__title page-head__title">Records</h2>
          <p className="muted records__lede page-head__lede">
            {data
              ? <>Triumph score <strong className="records__score">{data.score.active.toLocaleString()}</strong>{data.score.legacy ? ` · legacy ${data.score.legacy.toLocaleString()}` : ''}. Checked {timeAgo(data.fetchedAt)}{character ? `, as your ${character.className}` : ''}.</>
              : 'Titles, triumphs, collections, and what you\'re closest to finishing.'}
          </p>
        </div>
        {characters.length > 1 && (
          <CharacterPicker className="records__picker" characters={characters} value={characterId ?? ''} onChange={onCharacter} />
        )}
      </header>

      <div className="records__tools">
        {/* Wide: the list's name. Narrow: the same name opens the rail in a sheet. */}
        <h3 className="records__dest">{LABEL[dest]}</h3>
        <button className="records__dest-button" onClick={() => setRailOpen(true)} aria-haspopup="dialog">
          {LABEL[dest]}{seasonName ? <span className="muted"> · {seasonName}</span> : null} <Icon name="chevronDown" />
        </button>
        {options.length > 0 && (
          <Select
            className="records__show"
            label="Show"
            labelClassName="records__show-label"
            triggerClassName="select__trigger optimizer__select records__show-trigger"
            value={show}
            options={options}
            onChange={(v) => setShows((s) => ({ ...s, [dest]: v }))}
          />
        )}
        <button className={`icon-button records__refresh${busy ? ' is-busy' : ''}`} onClick={() => void load(true)} disabled={busy} aria-label="Check records again" title="Check records again">
          <Icon name="refresh" />
        </button>
      </div>
      </PageHead>

      {error && <p className="records__error" role="alert"><Icon name="warning" /> {error}</p>}

      <div className="records__layout">
        <nav className="records__rail" aria-label="Records lists">{rail}</nav>
        {railOpen && <Sheet title="Records" onClose={() => setRailOpen(false)} className="records-rail-sheet"><nav aria-label="Records lists">{rail}</nav></Sheet>}

        <div className="records__body" aria-label={LABEL[dest]} role="region">
        {isCollection(dest) ? (
          <CollectionGrid list={seasonalCosmetics} error={cosmeticsError} kind={dest} own={show === 'open' ? 'missing' : show === 'done' ? 'owned' : 'all'} query={query} seasons={seasons} grouped={season === 'all'} />
        ) : (
        <Reveal loading={!shownFor && !error} skeleton={<RecordsSkeleton />} label="Loading records">
          {seasonal && dest === 'titles' && seasonal.titles.length === 0 && <p className="empty">Titles aren't tied to a season. Pick All seasons or General to see them.</p>}
          {data && dest === 'titles' && seasonal!.titles.length > 0 && (
            openTitle !== undefined && data.titles.find((t) => t.hash === openTitle)
              ? <TitleDetail title={data.titles.find((t) => t.hash === openTitle)!} onBack={() => setOpenTitle(undefined)}>
                <RecordList records={filterRecords(data.titles.find((t) => t.hash === openTitle)!.records, f)} card={card} empty="Nothing left here." />
              </TitleDetail>
              : <Titles titles={seasonal!.titles} show={show} query={query} onOpen={setOpenTitle} />
          )}
          {seasonal && dest === 'patterns' && <PatternsSummary groups={seasonal.patterns} />}
          {data && tree && (currentCat
            ? <NodeBody node={currentCat} depth={0} card={card} />
            : <p className="empty">{dest === 'patterns' && show === 'deepsight' ? 'No Deepsight weapons waiting.' : seasonName ? `Nothing from ${seasonName} here.` : 'Nothing matches.'}</p>)}
          {seasonal && dest === 'exotics' && <Exotics gaps={seasonal.exotics} query={query} />}
          {data && dest === 'nearly' && (
            <>
              <p className="muted records__hint">Triumphs at least three-quarters done, closest first.</p>
              <RecordList records={filterRecords(seasonal!.nearly, f)} card={(r) => card(r, true)} empty="Nothing is that close right now." />
            </>
          )}
          {data && dest === 'tracked' && (
            <>
              <p className="muted records__hint">Pin a triumph to keep it here. The one you track in game shows too.</p>
              <RecordList records={filterRecords(tracked, f)} card={(r) => card(r, true)} empty="Nothing tracked yet." />
            </>
          )}
        </Reveal>
        )}
        </div>
      </div>
    </section>
  );
}

/**
 * The rail: group labels, each list with its count, and under the list you're in, its categories
 * (Triumphs, Catalysts, Patterns). The same component fills the narrow screen's sheet.
 */
function RecordsRail({ seasonPicker, dest, count, tree, currentCat, onPick }: {
  seasonPicker: React.ReactNode;
  dest: Dest;
  count: (d: Dest) => string | undefined;
  tree?: { active: NodeView[]; legacy: NodeView[] };
  currentCat?: number;
  onPick: (d: Dest, cat?: number) => void;
}) {
  const cat = (n: NodeView) => (
    <button key={n.hash} className={`records-rail__cat${n.hash === currentCat ? ' is-selected' : ''}`} aria-current={n.hash === currentCat || undefined} onClick={() => onPick(dest, n.hash)}>
      <span className="records-rail__name">{n.name}</span>
      <span className="records-rail__count">{n.progress}/{n.completion}</span>
    </button>
  );
  return (
    <div className="records-rail">
      {seasonPicker}
      {GROUPS.map((g) => (
        <div key={g.label} className="records-rail__group" role="group" aria-label={g.label}>
          <span className="records-rail__label" aria-hidden>{g.label}</span>
          {g.dests.map((d) => {
            const n = count(d);
            return (
              <div key={d} className="records-rail__entry">
                <button className={`records-rail__item${d === dest ? ' is-selected' : ''}`} aria-current={d === dest ? 'page' : undefined} onClick={() => onPick(d)}>
                  <span className="records-rail__name">{LABEL[d]}</span>
                  {n && <span className="records-rail__count">{n}</span>}
                </button>
                {d === dest && tree && tree.active.length + tree.legacy.length > 1 && (
                  <div className="records-rail__cats">
                    {tree.active.map(cat)}
                    {tree.legacy.length > 0 && <span className="records-rail__sublabel">Legacy</span>}
                    {tree.legacy.map(cat)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The season picker's options: every season, then General, then each season newest first. */
function seasonChoices(seasons: SeasonOption[]): ComboOption[] {
  return [
    { id: 'all', label: 'All seasons' },
    { id: 'general', label: 'General', keywords: 'no season evergreen', end: 'No season' },
    ...seasons.map((s) => ({ id: String(s.number), label: s.name, keywords: `season ${s.number} s${s.number}`, end: `S${s.number}` })),
  ];
}

/** Patterns: what you can shape now, and the Deepsight copies you hold ("Has Deepsight" in Show narrows to them). */
function PatternsSummary({ groups }: { groups: NodeView[] }) {
  const all = allRecords(groups);
  if (!all.length) return <p className="empty">No weapon patterns to show.</p>;
  const ready = all.filter((r) => r.complete).length;
  const withCopies = all.filter((r) => r.deepsight);
  const copies = withCopies.reduce((n, r) => n + (r.deepsight ?? 0), 0);
  return (
    <p className="muted records__hint">
      <strong>{ready}</strong> of {all.length} patterns ready to shape.
      {copies > 0
        ? <> You hold <strong>{copies}</strong> Deepsight {copies === 1 ? 'weapon' : 'weapons'} for {withCopies.length} {withCopies.length === 1 ? 'pattern' : 'patterns'}.</>
        : ' No Deepsight weapons waiting.'}
    </p>
  );
}

function Exotics({ gaps, query }: { gaps: ExoticGap[]; query: string }) {
  const q = query.trim().toLowerCase();
  const shown = gaps.filter((g) => !q || `${g.name} ${g.type ?? ''} ${g.source ?? ''}`.toLowerCase().includes(q));
  const groups = [
    { label: 'Weapons', list: shown.filter((g) => g.itemType === 3) },
    ...[1, 0, 2].map((c) => ({ label: `${CLASS_NAMES[c]} armor`, list: shown.filter((g) => g.itemType === 2 && g.classType === c) })),
  ].filter((g) => g.list.length);
  if (!gaps.length) return <p className="empty">You have every exotic in your collections. Nice.</p>;
  return (
    <>
      <p className="muted records__hint">Exotics in your collections you haven't picked up yet, and where they come from.</p>
      {!groups.length && <p className="empty">No missing exotics match.</p>}
      {groups.map((g) => (
        <section key={g.label} className="records__section" aria-label={g.label}>
          <h3 className="records__section-title">{g.label} <span className="muted">{g.list.length}</span></h3>
          <ul className="exotic-grid">
            {g.list.map((x) => (
              <li key={x.itemHash} className="exotic">
                <div className="tile tier-exotic" aria-hidden>
                  {x.icon && <img className="tile__icon" src={x.icon} alt="" decoding="async" draggable={false} data-art="cached" />}
                </div>
                <div className="exotic__text">
                  <span className="exotic__name">{x.name}</span>
                  {x.type && <span className="exotic__type">{x.type}</span>}
                  {x.source && <span className="exotic__source">{x.source}</span>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function RecordList({ records, card, empty }: { records: RecordView[]; card: (r: RecordView) => React.ReactNode; empty: string }) {
  if (!records.length) return <p className="empty">{empty}</p>;
  return <ul className="record-grid">{records.map((r) => <li key={r.hash}>{card(r)}</li>)}</ul>;
}

function Titles({ titles, show, query, onOpen }: { titles: TitleView[]; show: Show; query: string; onOpen: (hash: number) => void }) {
  const q = query.trim().toLowerCase();
  const shown = titles.filter((t) => !(show === 'open' && t.complete) && !(show === 'done' && !t.complete) && (!q || `${t.title} ${t.name} ${t.description ?? ''}`.toLowerCase().includes(q)));
  const groups = [
    { label: 'Titles', list: shown.filter((t) => !t.legacy) },
    { label: 'Legacy titles', list: shown.filter((t) => t.legacy) },
  ].filter((g) => g.list.length);
  if (!groups.length) return <p className="empty">No titles match.</p>;
  return (
    <>
      {groups.map((g) => (
        <section key={g.label} className="records__section" aria-label={g.label}>
          <h3 className="records__section-title">{g.label} <span className="muted">{g.list.filter((t) => t.complete).length}/{g.list.length}</span></h3>
          <ul className="title-grid">
            {g.list.map((t) => (
              <li key={t.hash}>
                <button className={`title-card${t.complete ? ' is-complete' : ''}`} onClick={() => onOpen(t.hash)}>
                  {t.icon ? <img className="title-card__icon" src={t.icon} alt="" /> : <span className="title-card__icon" aria-hidden><Icon name="title" /></span>}
                  <span className="title-card__text">
                    <span className="title-card__name">{t.title}</span>
                    {t.name !== t.title && <span className="title-card__seal">{t.name}</span>}
                    <span className="rec-bar" aria-hidden><span style={{ width: `${pct(t.progress, t.completion)}%` }} /></span>
                    <span className="title-card__meta">
                      {t.complete ? <span className="title-card__earned"><Icon name="checkCircle" filled /> Earned</span> : <span>{t.progress}/{t.completion}</span>}
                      {!!t.gilded && <span className={`title-card__gilded${t.gildedNow ? ' is-now' : ''}`} title={t.gildedNow ? 'Gilded this season' : 'Times gilded'}><Icon name="gilded" filled /> {t.gilded}</span>}
                    </span>
                  </span>
                  <Icon name="chevronRight" className="title-card__chevron" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function TitleDetail({ title: t, onBack, children }: { title: TitleView; onBack: () => void; children: React.ReactNode }) {
  return (
    <section className="title-detail" aria-label={t.title}>
      <button className="button title-detail__back" onClick={onBack}><Icon name="back" /> All titles</button>
      <div className="title-detail__head">
        {t.icon && <img className="title-card__icon" src={t.icon} alt="" />}
        <div className="title-detail__text">
          <h3>{t.title}</h3>
          {t.description && <p className="muted">{t.description}</p>}
          <div className="title-detail__progress">
            <span className="rec-bar" aria-hidden><span style={{ width: `${pct(t.progress, t.completion)}%` }} /></span>
            <span className="muted">{t.complete ? 'Earned' : `${t.progress} of ${t.completion}`}{t.gilded ? ` · gilded ${t.gilded}×${t.gildedNow ? ', this season too' : ''}` : ''}</span>
          </div>
        </div>
      </div>
      {children}
    </section>
  );
}

/** A category list beside its contents; on a narrow screen, one or the other. */
function NodeBody({ node, depth, card }: { node: NodeView; depth: number; card: (r: RecordView) => React.ReactNode }) {
  const H = depth === 0 ? 'h3' : 'h4';
  return (
    <section className={`records-node records-node--d${Math.min(depth, 2)}`} aria-label={node.name}>
      <H className="records-node__title">
        {node.name} <span className="muted">{node.progress}/{node.completion}</span>
      </H>
      {node.records && <ul className="record-grid">{node.records.map((r) => <li key={r.hash}>{card(r)}</li>)}</ul>}
      {node.nodes?.map((n) => <NodeBody key={n.hash} node={n} depth={depth + 1} card={card} />)}
    </section>
  );
}

function RecordCard({ record: r, tracked, onTrack, withPath }: { record: RecordView; tracked: boolean; onTrack: (r: RecordView) => void; withPath?: boolean }) {
  // A single yes/no objective with no words says nothing a check mark doesn't.
  const objectives = r.objectives.filter((o) => o.description || o.completion > 1);
  return (
    <article className={`record${r.complete ? ' is-complete' : ''}${r.obscured ? ' is-secret' : ''}`}>
      {r.icon ? <img className="record__icon" src={r.icon} alt="" /> : <span className="record__icon" aria-hidden><Icon name="records" /></span>}
      <div className="record__body">
        {withPath && r.path?.length ? <span className="record__path">{r.path.join(' › ')}</span> : null}
        <h4 className="record__name">
          {r.complete && <Icon name="checkCircle" filled className="record__done" />}
          {r.name}
        </h4>
        {r.description && <p className="record__desc">{r.description}</p>}
        {objectives.map((o, i) => (
          <div key={i} className={`record__objective${o.complete ? ' is-complete' : ''}`}>
            <span className="record__objective-text">
              <span>{o.description || 'Progress'}</span>
              <span className="record__objective-count">{o.progress.toLocaleString()}/{o.completion.toLocaleString()}</span>
            </span>
            <span className="rec-bar" aria-hidden><span style={{ width: `${pct(o.progress, o.completion)}%` }} /></span>
          </div>
        ))}
        <div className="record__meta">
          {r.steps && <span>Step {Math.min(r.steps.done + 1, r.steps.total)} of {r.steps.total}</span>}
          {r.score ? <span>{r.score} pts</span> : null}
          {r.trackedInGame && <span className="record__ingame"><Icon name="game" /> Tracked in game</span>}
          {r.deepsight ? <span className="record__deepsight"><Icon name="deepsight" /> {r.deepsight} Deepsight {r.deepsight === 1 ? 'copy' : 'copies'} to extract</span> : null}
        </div>
      </div>
      {!r.complete && (
        <button
          className={`icon-button record__pin${tracked ? ' is-active' : ''}`}
          aria-pressed={tracked}
          aria-label={tracked ? `Stop tracking ${r.name}` : `Track ${r.name}`}
          title={tracked ? 'Stop tracking' : 'Track'}
          onClick={() => onTrack(r)}
        >
          <Icon name="pin" filled={tracked} />
        </button>
      )}
    </article>
  );
}

function RecordsSkeleton() {
  return (
    <ul className="title-grid">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="title-card">
          <Sk kind="round" style={{ width: 56, height: 56 }} />
          <span className="title-card__text"><Sk kind="title" style={{ width: '60%' }} /><Sk kind="line" style={{ width: '90%' }} /></span>
        </li>
      ))}
    </ul>
  );
}
