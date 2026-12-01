import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { collectPostmaster, equipItem, failKind, fetchDigest, fetchInventory, logout, moveItem, setLocked, type ActionResult, type FailKind, type Inventory } from './api.ts';
import { SignInScreen, StatusScreen, type SignInReason } from './components/StatusScreen.tsx';
import { duplicateWeaponHashes, matches, timeAgo, type Kind } from './inventory.ts';
import type { AppraisedItem } from '@triumvirate/core';
import { checkEquip, checkMove, POSTMASTER_BUCKET } from '@triumvirate/core/browser';
import { DragActionsContext, DragContext, useItemDrag } from './drag.ts';
import { CharacterColumn } from './components/CharacterColumn.tsx';
import { VaultSection } from './components/VaultSection.tsx';
import { ItemDetail } from './components/ItemDetail.tsx';
import { QuickMoveSheet } from './components/QuickMoveSheet.tsx';
import { CleanupView } from './components/CleanupView.tsx';
import { RollsView } from './components/RollsView.tsx';
import { LoadoutsView } from './components/LoadoutsView.tsx';
import { VendorsView } from './components/VendorsView.tsx';
import { RecordsView } from './components/RecordsView.tsx';
import { AgentPanel, type ChatStatus } from './components/AgentPanel.tsx';
import { ProfileMenu } from './components/ProfileMenu.tsx';
import { DigestSheet } from './components/DigestSheet.tsx';
import { SettingsSheet, type Section as SettingsSection } from './components/SettingsSheet.tsx';
import { SeasonSheet } from './components/SeasonSheet.tsx';
import { WatchListSheet } from './components/WatchSheet.tsx';
import { ModesContext } from './components/ModeIcon.tsx';
import { Icon } from './components/Icon.tsx';
import { BackToTop } from './components/BackToTop.tsx';
import { isPostmaster } from './inventory.ts';
import { INVENTORY_ROWS, planBulkMove, SLOT_ORDER } from './inventory.ts';
import { SelectBar } from './components/SelectBar.tsx';
import { clampChatWidth, CHAT_WIDTH, usePref } from './prefs.ts';
import { HoverContext, type HoverApi } from './hover.ts';
import { InventoryContext, type InventoryApi } from './inventory-context.ts';
import { ItemHovercard } from './components/ItemHovercard.tsx';
import { StoreSwitcher } from './components/StoreSwitcher.tsx';
import { DESKTOP_VIEWS, PRIMARY_VIEWS, QUIET_VIEWS, TabBar, type View } from './components/TabBar.tsx';
import { Menu } from './ui/Menu.tsx';
import { Mark } from './components/Mark.tsx';
import { MID_QUERY, NARROW_QUERY, useCompact, useMediaQuery } from './media.ts';
import { bootShowing, dismissBoot } from './boot.ts';
import { StatusBanner } from './components/StatusBanner.tsx';
import { Segment, Segmented } from './ui/Segmented.tsx';

type State =
  | { status: 'loading' }
  | { status: 'signed-out'; reason?: SignInReason }
  | { status: 'error'; kind: FailKind; message: string }
  | { status: 'ready'; inv: Inventory };

const KINDS: { value: Kind; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'weapons', label: 'Weapons' },
  { value: 'armor', label: 'Armor' },
];

const NO_MODES = {};

export function App() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [syncing, setSyncing] = useState(false);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  // The view lives in the URL hash (#rolls), so reload keeps it and Back steps between views.
  const [view, setViewState] = useState<View>(viewFromHash);
  const setView = useCallback((v: View) => {
    setViewState(v);
    if (viewFromHash() !== v) history.pushState(history.state, '', `${location.pathname}${location.search}${v === 'inventory' ? '' : `#${v}`}`);
  }, []);
  useEffect(() => {
    const onPop = () => setViewState(viewFromHash());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // Phones show one store (a character or the vault) at a time; this is the one on screen.
  const compact = useCompact();
  const midWidth = useMediaQuery(MID_QUERY);
  const narrow = useMediaQuery(NARROW_QUERY);
  const [store, setStore] = usePref<string>('phoneStore', '');
  const [selected, setSelected] = useState<AppraisedItem | null>(null);
  /** Instance id of the item in the quick-move sheet; looked up live so it shows moves as they land. */
  const [quickId, setQuickId] = useState<string>();
  /** Phone select mode: tap tiles to pick them, then move them all at once from the bar below. */
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  /** Bulk move progress, while one is running. */
  const [bulk, setBulk] = useState<{ done: number; total: number; to: string }>();
  // Always starts closed; the chat button shows when a conversation is going.
  const [agentOpen, setAgentOpen] = useState(false);
  const [chatStatus, setChatStatus] = useState<ChatStatus>({ active: false, busy: false, unread: 0 });
  // Daily digest: the newest one's date, and the last one you opened (for the button's dot).
  const [digestOpen, setDigestOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Set when something opens Settings at a particular section (the chat's "Connect an agent"). */
  const [settingsSection, setSettingsSection] = useState<SettingsSection>();
  const [seasonOpen, setSeasonOpen] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const [latestDigest, setLatestDigest] = useState('');
  const [seenDigest, setSeenDigest] = usePref('digestSeen', '');
  // Tapping the morning alert opens the digest: as ?open=digest on a fresh launch, or as a
  // message from the service worker when the app was already open in the background.
  useEffect(() => {
    const url = new URL(location.href);
    const view = url.searchParams.get('open');
    if (view === 'digest' || view === 'watch') {
      (view === 'digest' ? setDigestOpen : setWatchOpen)(true);
      url.searchParams.delete('open');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
    const onMessage = (e: MessageEvent<{ type?: string; view?: string }>) => {
      if (e.data?.type === 'open' && e.data.view === 'digest') setDigestOpen(true);
      if (e.data?.type === 'open' && e.data.view === 'watch') setWatchOpen(true);
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, []);
  const syncedAt = state.status === 'ready' ? state.inv.syncedAt : '';
  useEffect(() => {
    if (!syncedAt) return;
    fetchDigest().then((r) => setLatestDigest(r.digest?.date ?? ''), () => {});
  }, [syncedAt]);
  const [collapsed, setCollapsed] = usePref('charactersCollapsed', false);
  const [classOnly, setClassOnly] = usePref('vaultClassOnly', true);
  // Not saved: a review mode you turn on to weed out rolls, so a reload brings the full inventory back.
  const [dupesOnly, setDupesOnly] = useState(false);
  const [tileScale, setTileScale] = usePref('tileScale', 1);
  // Kept while the chat is collapsed, so it reopens at the same width.
  const [chatWidth, setChatWidth] = usePref<number>('chatWidth', CHAT_WIDTH.default);
  // Re-clamp when the window shrinks so the panel never crowds out the inventory.
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [, tick] = useState(0);

  // Hovercard: a short delay so sweeping the mouse across the grid doesn't flash cards.
  const closeDetail = useCallback(() => setSelected(null), []);
  // "Ask about this item" hands the chat an item; `id` changes on each ask so asking again starts fresh.
  const [about, setAbout] = useState<{ id: number; item: AppraisedItem }>();
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mainRef = useRef<HTMLElement>(null);
  // The hovered item lives in HoverLayer, not here: showing or moving the card then re-renders
  // only the card, not the whole app and its thousand tiles.
  const showHover = useRef<(h: Hovered | null) => void>(() => {});
  const hoverShown = useRef(false);
  const hoverApi = useMemo<HoverApi>(() => ({
    enter: (item, anchor) => {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = setTimeout(() => showHover.current({ item, anchor }), 350);
    },
    leave: () => {
      clearTimeout(hoverTimer.current);
      if (hoverShown.current) showHover.current(null);
    },
  }), []);

  // Bungie sends a failed or cancelled sign-in back as /?signin=retry; read it once and tidy the URL.
  const [signInNote] = useState<SignInReason>(() => {
    const url = new URL(location.href);
    if (url.searchParams.get('signin') !== 'retry') return undefined;
    url.searchParams.delete('signin');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    return 'retry';
  });

  /** Set when a load fails while gear is already on screen; the gear stays and this says why. */
  const [loadFail, setLoadFail] = useState<{ kind: FailKind; message: string }>();
  const load = useCallback(async (refresh: boolean) => {
    setSyncing(true);
    try {
      const inv = await fetchInventory(refresh);
      setState(inv.signedIn ? { status: 'ready', inv } : { status: 'signed-out', reason: inv.reason ?? signInNote });
      setLoadFail(undefined);
    } catch (err) {
      const fail = { kind: failKind(err), message: err instanceof Error ? err.message : String(err) };
      // Never take your gear off the screen because a refresh failed: keep it and say why.
      setState((s) => (s.status === 'ready' && fail.kind !== 'access' ? s : { status: 'error', ...fail }));
      setLoadFail(fail);
    } finally {
      setSyncing(false);
    }
  }, [signInNote]);
  const retry = useCallback(() => void load(false), [load]);

  useEffect(() => { void load(false); }, [load]);
  // Back online after showing the saved copy (or an offline failure): load a live one once.
  const offlineNow = (state.status === 'ready' && !!state.inv.offline) || loadFail?.kind === 'offline';
  useEffect(() => {
    if (!offlineNow) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [offlineNow, retry]);
  const retryRefresh = useCallback(() => void load(true), [load]);
  // First load settled: the index.html loader exits and the app rises in behind it (once per launch).
  const [entering, setEntering] = useState(false);
  const booted = useRef(false);
  useEffect(() => {
    if (state.status === 'loading' || booted.current) return;
    booted.current = true;
    if (!bootShowing()) return;
    setEntering(true);
    dismissBoot();
    setTimeout(() => setEntering(false), 1200);
  }, [state.status]);
  // Quiet auto refresh: only while the tab is visible and nothing is being dragged or moved.
  // A failure is skipped silently; the next tick (or the button) tries again.
  const [autoRefresh, setAutoRefresh] = usePref<number>('autoRefresh', 0);
  const quietBusy = useRef(false);
  const autoRef = useRef({ state, dragging: false, moving: 0 });
  useEffect(() => {
    if (!autoRefresh) return;
    const due = () => {
      const { state: s, dragging: d, moving: m } = autoRef.current;
      if (s.status !== 'ready' || d || m > 0 || quietBusy.current || document.visibilityState !== 'visible') return false;
      return Date.now() - Date.parse(s.inv.syncedAt) >= autoRefresh * 60_000;
    };
    const run = async () => {
      if (!due()) return;
      quietBusy.current = true;
      setSyncing(true);
      try {
        const inv = await fetchInventory(true);
        if (inv.signedIn && autoRef.current.moving === 0 && !autoRef.current.dragging) {
          setState({ status: 'ready', inv });
          setLoadFail(undefined);
          // Keep an open item panel pointed at the fresh copy of the same item.
          setSelected((sel) => (sel?.instanceId ? inv.items.find((i) => i.instanceId === sel.instanceId) ?? sel : sel));
        }
      } catch (err) {
        // Most quiet failures just wait for the next tick; maintenance is worth saying, since moves pause.
        if (failKind(err) === 'bungie-down') setLoadFail({ kind: 'bungie-down', message: '' });
      } finally {
        quietBusy.current = false;
        setSyncing(false);
      }
    };
    const id = setInterval(() => void run(), 15_000);
    // Coming back to the tab catches up straight away if a refresh is overdue.
    const onVisible = () => void run();
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [autoRefresh]);

  // Re-render every 30 s so "synced 3 min ago" stays true.
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  // The scale lives on :root because the tile size tokens are computed there.
  useEffect(() => {
    document.documentElement.style.setProperty('--tile-scale', String(tileScale));
  }, [tileScale]);

  // Every copy of each item, so the hovercard and panel can say "2 other copies".
  const byHash = useMemo(() => {
    const m = new Map<number, AppraisedItem[]>();
    if (state.status === 'ready') for (const i of state.inv.items) m.set(i.itemHash, [...(m.get(i.itemHash) ?? []), i]);
    return m;
  }, [state]);
  const copiesOf = useCallback(
    (item: AppraisedItem) => (item.instanceId ? (byHash.get(item.itemHash) ?? []).filter((i) => i.instanceId && i.instanceId !== item.instanceId) : []),
    [byHash],
  );

  // ── Moving items ────────────────────────────────────────────

  const [moving, setMoving] = useState<Set<string>>(() => new Set());
  // Remembered across reloads so a raid shuffle stays at the front; only the last 60 moves are kept.
  const [recentMoves, setRecentMoves] = usePref<Record<string, number>>('recentMoves', {});
  const [toast, setToast] = useState<{ id: number; text: string; ok?: boolean }>();
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(undefined), 8000);
    return () => clearTimeout(id);
  }, [toast]);

  /** Swaps one item in the loaded inventory (matched by instance id), keeping the item panel in step. */
  const patchItem = useCallback((instanceId: string, next: AppraisedItem, account?: Inventory['account']) => {
    setState((s) => s.status !== 'ready' ? s : {
      ...s,
      inv: { ...s.inv, account: account ?? s.inv.account, items: s.inv.items.map((i) => (i.instanceId === instanceId ? next : i)) },
    });
    setSelected((sel) => (sel?.instanceId === instanceId ? next : sel));
  }, []);

  /** Swaps several items at once (an equip moves one in and one out), keeping the item panel in step. */
  const patchItems = useCallback((next: AppraisedItem[], account?: Inventory['account']) => {
    if (next.length === 0 && !account) return;
    const byId = new Map(next.map((i) => [i.instanceId, i]));
    setState((s) => s.status !== 'ready' ? s : {
      ...s,
      inv: { ...s.inv, account: account ?? s.inv.account, items: s.inv.items.map((i) => (i.instanceId && byId.get(i.instanceId)) || i) },
    });
    setSelected((sel) => (sel?.instanceId && byId.get(sel.instanceId)) || sel);
  }, []);

  /** Shows what an equip or loadout did: patches the items and says what didn't go on. */
  const settle = useCallback((res: ActionResult, what: string) => {
    patchItems(res.items ?? [], res.account);
    const skipped = res.skipped ?? [];
    if (res.error) setToast({ id: Date.now(), text: `Couldn't ${what}: ${res.error}` });
    else if (skipped.length) setToast({ id: Date.now(), text: `${skipped.length === 1 ? `${skipped[0]!.name ?? 'One item'} stayed put` : `${skipped.length} items stayed put`}: ${skipped[0]!.reason}` });
  }, [patchItems]);

  /** Scrolls a moved item into view and makes it glow briefly, so it's easy to find in a long vault. */
  const spotlight = useCallback((id: string) => {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`.main [data-instance="${CSS.escape(id)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      // A data attribute, not a class: React rewrites className when the tile re-renders.
      delete el.dataset.justMoved;
      void el.offsetWidth; // restart the animation if it's already running
      el.dataset.justMoved = '';
      setTimeout(() => { delete el.dataset.justMoved; }, 2400);
    });
  }, []);

  /** `quiet` skips the scroll-and-glow, for bulk moves that would otherwise jump around. */
  const move = useCallback(async (item: AppraisedItem, to: string, quiet = false) => {
    if (state.status !== 'ready' || !item.instanceId) return;
    const id = item.instanceId;
    const { inv } = state;
    setMoving((m) => new Set(m).add(id));
    setRecentMoves((r) => Object.fromEntries([...Object.entries({ ...r, [id]: Date.now() })].sort((a, b) => b[1] - a[1]).slice(0, 60)));
    // Show it in place right away; postmaster items wait, since their real slot comes from the server.
    if (item.bucketHash !== POSTMASTER_BUCKET) {
      const ch = inv.characters.find((c) => c.id === to);
      const delta = (to === 'vault' ? 1 : 0) - (item.owner === 'vault' ? 1 : 0);
      patchItem(id, { ...item, owner: to, location: ch ? `${ch.className} (${ch.light})` : 'Vault' },
        inv.account && { ...inv.account, vault: { ...inv.account.vault, used: inv.account.vault.used + delta } });
    }
    if (!quiet) spotlight(id);
    const res = await moveItem(id, to);
    // The server's copy is the truth: where it landed, or where it stopped if a step failed.
    patchItem(id, res.item ?? item, res.account);
    if (!quiet) spotlight(id);
    if (res.error) setToast({ id: Date.now(), text: `Couldn't move ${item.name}: ${res.error}` });
    setMoving((m) => { const n = new Set(m); n.delete(id); return n; });
  }, [state, patchItem, spotlight, setRecentMoves]);

  const equip = useCallback(async (item: AppraisedItem, characterId: string) => {
    if (!item.instanceId) return;
    const id = item.instanceId;
    setMoving((m) => new Set(m).add(id));
    const res = await equipItem(id, characterId);
    settle(res, `equip ${item.name}`);
    spotlight(id);
    setMoving((m) => { const n = new Set(m); n.delete(id); return n; });
  }, [settle, spotlight]);

  const lock = useCallback(async (item: AppraisedItem, locked: boolean) => {
    if (!item.instanceId) return;
    const id = item.instanceId;
    // Locks are instant in game, so show it right away and undo if Bungie says no.
    patchItem(id, { ...item, locked });
    const res = await setLocked(id, locked);
    patchItem(id, res.item ?? (res.error ? item : { ...item, locked }));
    if (res.error) setToast({ id: Date.now(), text: `Couldn't ${locked ? 'lock' : 'unlock'} ${item.name}: ${res.error}` });
  }, [patchItem]);

  /** Empties a character's postmaster, then reloads the view (stacks have no ids to patch by). */
  const collect = useCallback(async (characterId: string) => {
    const res = await collectPostmaster(characterId);
    await load(false);
    const pulled = res.pulled ?? 0;
    const vaulted = res.toVault ?? 0;
    const made = vaulted ? ` and sent ${vaulted} ${vaulted === 1 ? 'spare' : 'spares'} to the vault to make room` : '';
    const skipped = res.skipped ?? [];
    if (res.error) {
      const sofar = pulled ? `Pulled ${pulled}${made}, then stopped. ` : vaulted ? `Sent ${vaulted} to the vault, then stopped. ` : 'Couldn\'t collect the postmaster. ';
      setToast({ id: Date.now(), text: `${sofar}${res.error}` });
    } else if (skipped.length) {
      setToast({ id: Date.now(), text: `Pulled ${pulled}${made}. ${skipped.length === 1 ? `${skipped[0]!.name ?? 'One item'} stayed` : `${skipped.length} items stayed`}: ${skipped[0]!.reason}` });
    } else {
      setToast({ id: Date.now(), ok: true, text: `Pulled ${pulled} ${pulled === 1 ? 'item' : 'items'} from the postmaster${made}.` });
    }
  }, [load]);

  // Moves can't work from the saved copy or while Bungie is down; say so on the tile instead of failing.
  const paused = state.status === 'ready' && state.inv.offline ? 'You\'re offline'
    : loadFail?.kind === 'bungie-down' ? 'Bungie is down for maintenance' : '';
  const inventoryApi = useMemo<InventoryApi>(() => {
    const inv = state.status === 'ready' ? state.inv : undefined;
    return {
      byId: new Map(inv ? inv.items.filter((i) => i.instanceId).map((i) => [i.instanceId!, i]) : []),
      select: setSelected,
      characters: inv?.characters ?? [],
      moving,
      check: (item, to) => (paused ? { ok: false, reason: paused } : inv ? checkMove(item, to, inv.characters, inv.items, inv.account) : { ok: false, reason: 'Not loaded' }),
      move: (item, to) => void move(item, to),
      recentMoves,
      checkEquip: (item, characterId) => (paused ? { ok: false, reason: paused } : inv ? checkEquip(item, characterId, inv.characters) : { ok: false, reason: 'Not loaded' }),
      equip: (item, characterId) => void equip(item, characterId),
      setLocked: (item, locked) => void lock(item, locked),
      quick: (item) => { if (item.instanceId) setQuickId(item.instanceId); },
      selection: { active: selecting, ids: picked },
      pick: (item) => {
        if (!item.instanceId) return;
        const id = item.instanceId;
        setSelecting(true);
        setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
      },
      collectPostmaster: collect,
      patch: (item) => { if (item.instanceId) patchItem(item.instanceId, item); },
      itemSets: inv?.itemSets,
      allItems: inv?.items ?? [],
    };
  }, [state, moving, move, recentMoves, equip, lock, selecting, picked, collect, paused, patchItem]);

  // Bulk moves go one at a time through the latest `move`, so each sees where the last one landed.
  const moveRef = useRef(move);
  moveRef.current = move;
  const endSelect = useCallback(() => { setSelecting(false); setPicked(new Set()); }, []);
  // Select mode belongs to the phone inventory; leaving it (or widening the window) ends it.
  useEffect(() => { if (!compact || view !== 'inventory') endSelect(); }, [compact, view, endSelect]);
  const moveAll = useCallback(async (to: string) => {
    if (state.status !== 'ready') return;
    const { inv } = state;
    const chosen = inv.items.filter((i) => i.instanceId && picked.has(i.instanceId));
    const plan = planBulkMove(chosen, to, inv.items, inv.account, (i, dest, items, account) => checkMove(i, dest, inv.characters, items, account));
    const place = to === 'vault' ? 'the vault' : inv.characters.find((c) => c.id === to)?.className ?? 'there';
    setBulk({ done: 0, total: plan.go.length, to });
    for (const [n, item] of plan.go.entries()) {
      await moveRef.current(item, to, true);
      setBulk({ done: n + 1, total: plan.go.length, to });
    }
    setBulk(undefined);
    endSelect();
    const first = plan.skip[0];
    const moved = `Moved ${plan.go.length} ${plan.go.length === 1 ? 'item' : 'items'} to ${place}`;
    setToast({ id: Date.now(), ok: !first, text: first ? `${moved}. ${plan.skip.length} stayed put: ${first.reason}${plan.skip.length > 1 ? ' and more' : ''}.` : `${moved}.` });
  }, [state, picked, endSelect]);
  // Dropping re-checks the move, so a drop on a red column does nothing.
  const drag = useItemDrag((item, to) => {
    if (inventoryApi.check(item, to).ok) inventoryApi.move(item, to);
  });
  const dragging = drag.state;
  autoRef.current = { state, dragging: !!dragging, moving: moving.size };

  // Counted over everything you own, so a search never hides the other copy.
  const dupes = useMemo(() => (state.status === 'ready' ? duplicateWeaponHashes(state.inv.items) : new Set<number>()), [state]);
  // Duplicates only narrows every column, characters and vault alike, so all copies show at once.
  const visible = useMemo(
    () => (state.status === 'ready'
      ? state.inv.items.filter((i) => matches(i, query, kind) && (!dupesOnly || (i.itemType === 3 && dupes.has(i.itemHash))))
      : []),
    [state, query, kind, dupesOnly, dupes],
  );

  // The index.html loader covers the screen until the first load settles.
  if (state.status === 'loading') return null;
  if (state.status === 'signed-out') return <SignInScreen reason={state.reason} />;
  if (state.status === 'error') return <StatusScreen kind={state.kind} message={state.message} onRetry={retry} />;

  const { inv } = state;
  // Characters arrive most recently played first; that one stays when the others collapse.
  const [, ...others] = inv.characters;
  // On a phone the vault is its own page, so nothing collapses into it.
  const isCollapsed = collapsed && !compact;
  const phoneStore = store === 'vault' || inv.characters.some((c) => c.id === store) ? store : inv.characters[0]?.id ?? 'vault';
  const shown = compact
    ? inv.characters.filter((c) => c.id === phoneStore)
    : isCollapsed ? inv.characters.slice(0, 1) : inv.characters;
  const showVault = !compact || phoneStore === 'vault';
  const otherIds = new Set(others.map((c) => c.id));
  // Collapsed: the other characters' gear (not their consumables or postmaster) shows in the vault.
  // The active class is whoever you played last; other classes' armor is hidden unless you turn the filter off.
  const activeClass = inv.characters[0];
  const vaultItems = visible.filter(
    (i) => (i.owner === 'vault' || (isCollapsed && otherIds.has(i.owner) && SLOT_ORDER.includes(i.bucket)))
      && (!classOnly || !activeClass || i.classType === 3 || i.classType === activeClass.classType),
  );
  const postmasterNotes = isCollapsed
    ? others
      .map((c) => ({ c, n: inv.items.filter((i) => i.owner === c.id && isPostmaster(i)).length }))
      .filter((x) => x.n > 0)
      .map((x) => `${x.c.className} ${x.n}`)
    : [];
  const signOut = async () => {
    await logout();
    // The device's saved copy of your gear goes with the sign-in.
    await globalThis.caches?.delete('data-v1').catch(() => false);
    setState({ status: 'signed-out' });
  };

  return (
    <ModesContext.Provider value={(state.status === 'ready' && state.inv.modes) || NO_MODES}>
    <HoverContext.Provider value={hoverApi}>
    <InventoryContext.Provider value={inventoryApi}>
    <DragActionsContext.Provider value={drag.actions}>
    <DragContext.Provider value={drag.state}>
    <div
      className={`app${agentOpen ? ' app--chat' : ''}${compact ? ' app--compact' : ''}${entering ? ' app--entering' : ''}`}
      style={{ '--agent-width': `${clampChatWidth(chatWidth, windowWidth)}px` } as React.CSSProperties}
    >
      <header className="topbar">
        {/* Narrow desktop: the mark stands in for the wordmark, so the bar stays one row. */}
        <h1 className="brand">{narrow && !compact ? <><Mark className="brand__mark" /><span className="visually-hidden">Triumvirate</span></> : 'Triumvirate'}</h1>
        {/* On a phone the views move to the tab bar at the bottom, in thumb reach. */}
        {!compact && <nav className="segmented topbar__nav" aria-label="View">
          {(midWidth ? PRIMARY_VIEWS : DESKTOP_VIEWS).map((v) => (
            <button
              key={v.id}
              className={`segmented__option${view === v.id ? ' is-selected' : ''}`}
              aria-current={view === v.id ? 'page' : undefined}
              onClick={() => setView(v.id)}
            >
              {v.label}{v.id === 'cleanup' && <> <span className="muted">{inv.cleanup.length}</span></>}
            </button>
          ))}
          {/* Mid-width: the quieter views fold into More, the same split as the phone tab bar. */}
          {midWidth && (() => {
            const inMore = QUIET_VIEWS.find((v) => v.id === view);
            return (
              <Menu
                label="More views"
                triggerClassName={`segmented__option topbar__more${inMore ? ' is-selected' : ''}`}
                triggerLabel={inMore ? `More: ${inMore.label}` : 'More views'}
                trigger={<>{inMore?.label ?? 'More'}<Icon name="chevronDown" /></>}
                placement="bottom start"
                items={QUIET_VIEWS.map((v) => ({
                  id: v.id, label: v.label, selected: view === v.id,
                  end: v.id === 'cleanup' && inv.cleanup.length > 0 ? <span className="muted">{inv.cleanup.length}</span> : undefined,
                }))}
                onAction={(id) => setView(id as View)}
              />
            );
          })()}
        </nav>}
        {!compact && <><input
          className="search"
          type="search"
          placeholder="Search name, type, element…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search items"
        />
        <Segmented className="segmented topbar__kind" label="Item kind" value={kind} onChange={setKind}>
          {KINDS.map((k) => <Segment key={k.value} id={k.value}>{k.label}</Segment>)}
        </Segmented></>}
        <div className="topbar__end">
          {compact && view === 'inventory' && (
            <button
              className={`icon-button${selecting ? ' is-active' : ''}`}
              onClick={() => (selecting ? endSelect() : setSelecting(true))}
              aria-pressed={selecting}
              aria-label={selecting ? 'Stop selecting' : 'Select items to move'}
              title={selecting ? 'Stop selecting' : 'Select items to move'}
            >
              <Icon name="select" />
            </button>
          )}
          <button className="icon-button" onClick={() => setSeasonOpen(true)} aria-label="Season progress" title="Season progress">
            <Icon name="season" />
          </button>
          <button
            className="icon-button topbar__digest"
            onClick={() => setDigestOpen(true)}
            aria-label={latestDigest && latestDigest !== seenDigest ? 'Daily digest, new' : 'Daily digest'}
            title="Daily digest"
          >
            <Icon name="today" />
            {latestDigest && latestDigest !== seenDigest && <span className="topbar__dot" aria-hidden />}
          </button>
          <button
            className={`icon-button${syncing ? ' is-busy' : ''}`}
            onClick={() => void load(true)}
            disabled={syncing || !!inv.offline}
            aria-label={syncing ? 'Syncing' : 'Refresh from Bungie'}
            title={syncing ? 'Syncing…' : 'Refresh from Bungie'}
          >
            <Icon name="refresh" />
          </button>
          <ProfileMenu
            name={inv.displayName}
            picture={inv.profilePicture}
            synced={timeAgo(inv.syncedAt)}
            onSettings={() => setSettingsOpen(true)}
            onSignOut={() => void signOut()}
            autoRefresh={autoRefresh}
            compact={narrow}
            stale={!!loadFail}
            guardian={inv.account?.guardian}
          />
        </div>
      </header>
      {inv.offline
        ? <StatusBanner kind="offline-copy" syncedAt={inv.syncedAt} />
        : loadFail && <StatusBanner kind={loadFail.kind} message={loadFail.message} syncedAt={inv.syncedAt} onRetry={retryRefresh} />}

      <main ref={mainRef} className={`main${selecting && compact ? ' main--selecting' : ''}`} onScroll={hoverApi.leave}>
        {view === 'inventory' ? (
          <>
          {compact && (
            <StoreSwitcher
              characters={inv.characters}
              vaultCount={inv.account?.vault.used}
              value={phoneStore}
              onChange={setStore}
            />
          )}
          {visible.length === 0 && query.trim() ? (
            <NoMatches query={query} kind={kind} onAllKinds={() => setKind('all')} onClear={() => setQuery('')} />
          ) : <div
            className={`inventory${isCollapsed ? ' inventory--collapsed' : ''}`}
            style={{ '--character-count': shown.length, '--inventory-rows': INVENTORY_ROWS.length } as React.CSSProperties}
            {...(compact ? { id: 'store-panel' } : {})}
          >
            {shown.map((c) => (
                <CharacterColumn
                  key={c.id}
                  character={c}
                  items={visible.filter((i) => i.owner === c.id && !isPostmaster(i))}
                  postmaster={inv.items.filter((i) => i.owner === c.id && isPostmaster(i))}
                  rank={inv.account?.guardian?.rank}
                  copiesTogether={dupesOnly}
                  onSelect={setSelected}
                />
            ))}
            {showVault && <VaultSection
              items={vaultItems}
              account={inv.account}
              collapsed={isCollapsed}
              onToggleCollapsed={compact ? undefined : () => setCollapsed((v) => !v)}
              postmasterNotes={postmasterNotes}
              className={activeClass?.className}
              classOnly={classOnly}
              onToggleClassOnly={() => setClassOnly((v) => !v)}
              dupesOnly={dupesOnly}
              dupeCount={dupes.size}
              onToggleDupesOnly={() => setDupesOnly((v) => !v)}
              onSelect={setSelected}
            />}
          </div>}
          </>
        ) : view === 'loadouts' ? (
          <LoadoutsView
            inv={inv}
            characterId={inv.characters.some((c) => c.id === store) ? store : inv.characters[0]?.id ?? ''}
            onCharacter={setStore}
            onSelect={setSelected}
            onSettle={settle}
            onReload={() => load(false)}
            onToast={(text) => setToast({ id: Date.now(), text })}
          />
        ) : view === 'vendors' ? (
          <VendorsView
            characters={inv.characters}
            characterId={inv.characters.some((c) => c.id === store) ? store : inv.characters[0]?.id ?? ''}
            onCharacter={setStore}
            compact={compact}
            query={query}
            kind={kind}
            onSelect={setSelected}
          />
        ) : view === 'records' ? (
          <RecordsView
            characters={inv.characters}
            characterId={inv.characters.some((c) => c.id === store) ? store : inv.characters[0]?.id ?? ''}
            onCharacter={setStore}
            query={query}
            onToast={(text) => setToast({ id: Date.now(), text })}
          />
        ) : view === 'rolls' ? (
          <RollsView items={visible} syncedAt={inv.syncedAt} activeClass={inv.characters[0]?.className} onSelect={setSelected} onChanged={() => void load(false)} onWatchList={() => setWatchOpen(true)} />
        ) : (
          <CleanupView
            characters={inv.characters}
            items={inv.items}
            itemSets={inv.itemSets}
            characterId={inv.characters.some((c) => c.id === store) ? store : inv.characters[0]?.id ?? ''}
            onCharacter={setStore}
            filter={(i) => matches(i, query, kind)}
            onSelect={setSelected}
            onPatch={(items) => patchItems(items)}
            onChanged={() => void load(false)}
            onToast={(text) => setToast({ id: Date.now(), text })}
          />
        )}
      </main>
      {/* On phone the select bar replaces the tab bar it would sit over, and the chat covers the screen. */}
      <BackToTop scroller={mainRef} hidden={compact && ((selecting && view === 'inventory') || agentOpen)} />

      {/* The chat floats above everything, item dialog included, and the button summons or hides it. */}
      <AgentPanel
        enabled={inv.agentEnabled}
        onConnect={() => { setAgentOpen(false); setSettingsSection('agents'); setSettingsOpen(true); }}
        open={agentOpen}
        about={about}
        onClose={() => setAgentOpen(false)}
        onStatus={setChatStatus}
        onGearChanged={retry}
        width={clampChatWidth(chatWidth, windowWidth)}
        onWidth={setChatWidth}
      />
      {compact && selecting && view === 'inventory' ? (
        <SelectBar
          items={inv.items.filter((i) => i.instanceId && picked.has(i.instanceId))}
          characters={inv.characters}
          check={inventoryApi.check}
          progress={bulk}
          onMove={(to) => void moveAll(to)}
          onClear={() => setPicked(new Set())}
          onDone={endSelect}
        />
      ) : compact ? (
        <TabBar
          view={view}
          onView={(v) => { setView(v); setAgentOpen(false); }}
          onSettings={() => setSettingsOpen(true)}
          cleanupCount={inv.cleanup.length}
          chatOpen={agentOpen}
          onChat={() => setAgentOpen((o) => !o)}
          chatStatus={chatStatus}
          chatNote={fabNote(chatStatus)}
          query={query}
          onQuery={setQuery}
          kind={kind}
          onKind={setKind}
        />
      ) : <button
        className={`chat-fab${agentOpen ? ' is-open' : ''}${chatStatus.busy ? ' is-busy' : ''}`}
        onClick={() => setAgentOpen((o) => !o)}
        aria-expanded={agentOpen}
        aria-label={agentOpen ? 'Hide chat' : `Ask Triumvirate${fabNote(chatStatus) ? ` (${fabNote(chatStatus)})` : ''}`}
        title={agentOpen ? 'Hide chat' : `Ask Triumvirate${fabNote(chatStatus) ? ` · ${fabNote(chatStatus)}` : ''}`}
      >
        <Icon name={agentOpen ? 'close' : 'chat'} filled />
        {/* Hidden chat indicators: a count of new answers, or a dot for a conversation in progress. */}
        {!agentOpen && chatStatus.unread > 0 && <span className="chat-fab__badge">{chatStatus.unread}</span>}
        {!agentOpen && chatStatus.unread === 0 && chatStatus.active && <span className="chat-fab__dot" />}
      </button>}
      {seasonOpen && <SeasonSheet onClose={() => setSeasonOpen(false)} />}
      {settingsOpen && (
        <SettingsSheet
          tileScale={tileScale}
          onTileScale={setTileScale}
          autoRefresh={autoRefresh}
          onAutoRefresh={setAutoRefresh}
          onOpenDigest={() => { setSettingsOpen(false); setDigestOpen(true); }}
          initialSection={settingsSection}
          onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }}
        />
      )}
      {digestOpen && (
        <DigestSheet
          items={inv.items}
          // The item dialog sits under sheets, so step out of the digest to show it.
          onSelect={(i) => { setDigestOpen(false); setSelected(i); }}
          onClose={() => setDigestOpen(false)}
          onSeen={(date) => { setSeenDigest(date); setLatestDigest((l) => (l < date ? date : l)); }}
        />
      )}
      {watchOpen && (
        <WatchListSheet
          items={inv.items}
          onSelect={(i) => { setWatchOpen(false); setSelected(i); }}
          onClose={() => setWatchOpen(false)}
        />
      )}
      {selected && (
        <ItemDetail
          item={selected}
          onClose={closeDetail}
          copies={copiesOf(selected)}
          onSelect={setSelected}
          chatOpen={agentOpen}
          onAsk={(item) => { setAbout((a) => ({ id: (a?.id ?? 0) + 1, item })); setAgentOpen(true); }}
        />
      )}
      {quickId && inventoryApi.byId.get(quickId) && (
        <QuickMoveSheet
          item={inventoryApi.byId.get(quickId)!}
          onClose={() => setQuickId(undefined)}
          onDetails={setSelected}
          onSelectMore={compact ? (item) => { setQuickId(undefined); inventoryApi.pick(item); } : undefined}
        />
      )}
      <HoverLayer show={showHover} shown={hoverShown} hidden={!!selected || !!dragging || compact} copiesOf={copiesOf} />
      {drag.ghost}
      {toast && (
        <div className={`toast${toast.ok ? ' toast--ok' : ''}`} role={toast.ok ? 'status' : 'alert'} key={toast.id}>
          <span>{toast.text}</span>
          <button className="icon-button" onClick={() => setToast(undefined)} aria-label="Dismiss" title="Dismiss"><Icon name="close" /></button>
        </div>
      )}
    </div>
    </DragContext.Provider>
    </DragActionsContext.Provider>
    </InventoryContext.Provider>
    </HoverContext.Provider>
    </ModesContext.Provider>
  );
}

/** Nothing anywhere matches the search: one message naming it, instead of a row of blank columns. */
function NoMatches({ query, kind, onAllKinds, onClear }: { query: string; kind: Kind; onAllKinds: () => void; onClear: () => void }) {
  const where = kind === 'all' ? 'your gear' : KINDS.find((k) => k.value === kind)?.label ?? 'your gear';
  return (
    <div className="no-matches" role="status">
      <span className="no-matches__icon"><Icon name="search" /></span>
      <p className="no-matches__title">Nothing in {where} matches <span className="no-matches__query">{query.trim()}</span></p>
      <p className="no-matches__text">{kind === 'all' ? 'Try part of the name, a weapon type, or an element.' : 'It might be in another kind, or spelled differently.'}</p>
      <div className="no-matches__actions">
        {kind !== 'all' && <button className="button" onClick={onAllKinds}>Search all kinds</button>}
        <button className={`button${kind === 'all' ? '' : ' button--ghost'}`} onClick={onClear}>Clear search</button>
      </div>
    </div>
  );
}

const VIEWS: readonly View[] = ['inventory', 'cleanup', 'rolls', 'loadouts', 'vendors', 'records'];
/** The view named in the URL hash; Inventory when there's none (or one we don't know). */
function viewFromHash(): View {
  const v = location.hash.slice(1) as View;
  return VIEWS.includes(v) ? v : 'inventory';
}

/** What the chat button says about a hidden chat. */
function fabNote(s: ChatStatus) {
  if (s.busy) return 'writing an answer';
  if (s.unread) return `${s.unread} new ${s.unread === 1 ? 'answer' : 'answers'}`;
  return s.active ? 'conversation open' : '';
}

type Hovered = { item: AppraisedItem; anchor: Element };

/**
 * Owns the hovered item so the card can come and go without re-rendering the app around it.
 * The app's hover api calls `show`; `shown` tells it whether there is a card to take down.
 */
const HoverLayer = memo(function HoverLayer({ show, shown, hidden, copiesOf }: {
  show: React.RefObject<(h: Hovered | null) => void>;
  shown: React.RefObject<boolean>;
  hidden: boolean;
  copiesOf: (item: AppraisedItem) => AppraisedItem[];
}) {
  const [hovered, setHovered] = useState<Hovered | null>(null);
  useLayoutEffect(() => {
    show.current = (h) => { shown.current = !!h; setHovered(h); };
    return () => { show.current = () => {}; shown.current = false; };
  }, [show, shown]);
  return hovered && !hidden ? <ItemHovercard item={hovered.item} anchor={hovered.anchor} copies={copiesOf(hovered.item).length} /> : null;
});
