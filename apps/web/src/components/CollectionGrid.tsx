// Records › Collections: one kind's tile grid (armor, ornaments, Ghost shells, ships, sparrows,
// shaders), owned or missing. Records picks the kind (its rail) and the Show filter; the app's search box matches
// name and source. The grid loads a page at a time. Selecting a tile shows its studio render: in
// a panel beside the grid on wide screens, in a sheet on phones. Renders are ~200 KB, so only the selected one loads.
import { useEffect, useMemo, useState } from 'react';
import { COSMETIC_LABEL, type Cosmetic, type CosmeticKind, type SeasonOption } from '@triumvirate/core/browser';
import { SIDE_PANEL_QUERY, useMediaQuery } from '../media.ts';
import { Sheet } from '../ui/Sheet.tsx';
import { Icon } from './Icon.tsx';
import { Sk } from './Skeleton.tsx';

export type Own = 'all' | 'missing' | 'owned';
/** Tiles per page; "Show more" adds another page. Keeps the DOM small with ~600 shells. */
const PAGE = 60;
const KIND_NOUN: Record<CosmeticKind, string> = {
  armor: 'Armor', armorOrnament: 'Armor ornament', weaponOrnament: 'Weapon ornament',
  ghost: 'Ghost shell', ship: 'Ship', sparrow: 'Sparrow', shader: 'Shader',
};

/** The collection grid for one kind. Records owns the list, the kind (its rail), and the Show filter. */
/**
 * `grouped` (All seasons): one section per season, newest first, General last, each under a
 * heading that sticks below the page head while its tiles scroll.
 */
export function CollectionGrid({ list, error, kind, own, query, seasons = [], grouped }: {
  list?: Cosmetic[]; error?: string; kind: CosmeticKind; own: Own; query: string;
  /** Season names, newest first. */
  seasons?: SeasonOption[];
  grouped?: boolean;
}) {
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useState<Cosmetic>();
  const wide = useMediaQuery(SIDE_PANEL_QUERY);

  useEffect(() => { setLimit(PAGE); setPicked(undefined); }, [kind]);
  useEffect(() => { setLimit(PAGE); }, [own, query]);

  const q = query.trim().toLowerCase();
  const ofKind = useMemo(() => (list ?? []).filter((c) => c.kind === kind), [list, kind]);
  const filtered = ofKind.filter((c) => (own === 'all' || (own === 'owned') === c.owned) && (!q || `${c.name} ${c.source ?? ''}`.toLowerCase().includes(q)));
  // Grouped: newest season first, General (no season) last; the server's order holds within each.
  const shown = grouped ? [...filtered].sort((a, b) => (b.season ?? 0) - (a.season ?? 0)) : filtered;
  const seasonName = (n?: number) => (n ? seasons.find((s) => s.number === n)?.name ?? `Season ${n}` : 'General');
  // Each section's heading counts the whole season, not just what the filter leaves.
  const perSeason = useMemo(() => {
    const m = new Map<number, { owned: number; total: number }>();
    for (const c of ofKind) { const k = c.season ?? 0; const e = m.get(k) ?? { owned: 0, total: 0 }; e.total++; if (c.owned) e.owned++; m.set(k, e); }
    return m;
  }, [ofKind]);
  const page = shown.slice(0, limit);
  const sections: { season?: number; items: Cosmetic[] }[] = [];
  for (const c of page) {
    const last = sections[sections.length - 1];
    if (grouped && last && last.season === c.season) last.items.push(c);
    else if (!grouped && last) last.items.push(c);
    else sections.push({ season: c.season, items: [c] });
  }
  const tile = (c: Cosmetic) => (
    <li key={c.itemHash}>
      <button
        type="button"
        className={`cosmetic tier-${(c.tier ?? 'common').toLowerCase()}${c.owned ? '' : ' is-missing'}`}
        aria-pressed={picked?.itemHash === c.itemHash}
        aria-haspopup={wide ? undefined : 'dialog'}
        onClick={() => setPicked((p) => (p?.itemHash === c.itemHash && wide ? undefined : c))}
      >
        <span className="cosmetic__art">
          {(c.highRes ?? c.icon) && <img src={c.highRes ?? c.icon} alt="" loading="lazy" decoding="async" />}
          {c.owned && <span className="cosmetic__owned" title="Collected"><Icon name="check" /></span>}
        </span>
        <span className="cosmetic__name">{c.name}</span>
        <span className="visually-hidden">{c.owned ? 'Collected' : 'Not collected'}</span>
      </button>
    </li>
  );

  if (error) return <p className="records__error" role="alert"><Icon name="warning" /> {error}</p>;
  return (
    <div className={`cosmetics${wide && picked ? ' has-panel' : ''}`}>
      <div className="cosmetics__main">
        {!list ? (
          <ul className="cosmetic-grid" aria-busy>{Array.from({ length: 12 }, (_, n) => <li key={n} className="cosmetic cosmetic--ghost"><Sk kind="block" /></li>)}</ul>
        ) : shown.length === 0 ? (
          <p className="empty">{q ? `No ${COSMETIC_LABEL[kind].toLowerCase()} match.` : own === 'missing' ? `You have every one of these. Nice.` : 'Nothing here yet.'}</p>
        ) : (
          <>
            {grouped
              ? sections.map((sec) => {
                const tally = perSeason.get(sec.season ?? 0);
                return (
                  <section key={sec.season ?? 0} className="collection-season" aria-label={seasonName(sec.season)}>
                    <h4 className="collection-season__head">
                      <span>{seasonName(sec.season)}</span>
                      {sec.season ? <span className="collection-season__num">S{sec.season}</span> : null}
                      {tally && <span className="collection-season__count">{tally.owned}/{tally.total}</span>}
                      {tally && <span className="rec-bar collection-season__bar" aria-hidden><span style={{ width: `${(tally.owned / tally.total) * 100}%` }} /></span>}
                    </h4>
                    <ul className="cosmetic-grid">{sec.items.map(tile)}</ul>
                  </section>
                );
              })
              : <ul className="cosmetic-grid">{page.map(tile)}</ul>}
            <p className="cosmetics__more muted">
              Showing {Math.min(limit, shown.length)} of {shown.length}
              {limit < shown.length && <button className="button" onClick={() => setLimit((n) => n + PAGE)}>Show more</button>}
            </p>
          </>
        )}
      </div>
      {picked && (wide
        ? <aside className="cosmetic-panel" aria-label={picked.name}>
            <button className="icon-button cosmetic-panel__close" onClick={() => setPicked(undefined)} aria-label="Close" title="Close"><Icon name="close" /></button>
            <CosmeticDetail c={picked} season={seasonName(picked.season)} />
          </aside>
        : <Sheet title={picked.name} onClose={() => setPicked(undefined)} className="cosmetic-sheet"><CosmeticDetail c={picked} season={seasonName(picked.season)} titled /></Sheet>)}
    </div>
  );
}

/** `titled`: the sheet's header already names it, so the body skips the name. */
function CosmeticDetail({ c, season, titled }: { c: Cosmetic; season: string; titled?: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [c.itemHash]);
  const render = c.render && !broken;
  return (
    <div className="cosmetic-detail">
      <figure className={`cosmetic-detail__art${render ? ' has-render' : ''}`}>
        {render
          ? <img key={c.itemHash} src={c.render} alt="" onError={() => setBroken(true)} />
          : (c.highRes ?? c.icon) && <img className="cosmetic-detail__tile" src={c.highRes ?? c.icon} alt="" />}
      </figure>
      {!titled && <h3 className="cosmetic-detail__name">{c.name}</h3>}
      <p className="ability-sheet__eyebrow">{c.tier ? `${c.tier} ` : ''}{KIND_NOUN[c.kind]} · {season}</p>
      <p className={`cosmetic-detail__state${c.owned ? ' is-owned' : ''}`}>
        <Icon name={c.owned ? 'checkCircle' : 'lock'} /> {c.owned ? 'Collected' : 'Not collected yet'}
      </p>
      {c.source && <p className="cosmetic-detail__source">{c.source}</p>}
    </div>
  );
}
