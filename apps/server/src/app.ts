// HTTP API for the web app. Single user: the token file on disk is the session,
// so the server only ever listens on 127.0.0.1.
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Hono, type Context } from 'hono';
import { getMembershipDataForCurrentUser } from 'bungie-api-ts/user';
import { equipItem, equipItems, equipLoadout, getDestinyEntityDefinition, getProfile, getPublicMilestones, getVendor, getVendors, insertSocketPlugFree, pullFromPostmaster, setItemLockState, snapshotLoadout, transferItem, updateLoadoutIdentifiers, type DestinyProfileResponse, type DestinyRecordDefinition, type DestinyVendorDefinition, type DestinyVendorsResponse, type DestinyVendorGroupDefinition, type DestinyDestinationDefinition, type DestinyProgressionDefinition } from 'bungie-api-ts/destiny2';
import Anthropic from '@anthropic-ai/sdk';
import {
  applyEquip, equippedAsLoadout, LOADOUT_BUCKETS, planSubclass, planMods, itemModNames, equippedSubclass, type PlugInsert, type SubclassWant, applyLock, applyPlug, applyStep, applyPullStack, planCollectPostmaster, appraise, cleanLoadout, planEquip, summarizeGameLoadouts, type ActionStep, type EquipPlan, appraiseCommunity, communityFor, topWeapons, authorizeUrl, planMove, rollOptions, cleanupCandidates, armorKeeps, cleanBuilds, type PopularBuild, farmTargets, decideCleanup, openPicks, planPull, queuedItems, reconcileCleanup, clearedSince, type CleanupAction, type GradeLookup, createHttpClient, exchangeCode, loadManifest, loadRecordTables, recordsScreen, exoticGaps, markDeepsight, suggestBuilds, itemOrnaments, hiddenVendorCategory, type RecordTables, needsRefresh, seasonSummary, trackedProgressions, artifactBoard,
  refreshTokens, markRecordSeasons, seasonOptions, buildSubclassIndex, withSubclassArt, cosmetics, thisWeek, weekHashes, weekModifierHashes, type EventCardDef, type ThisWeek, type WeekDefs, summarizeAccount, summarizeCharacters, summarizeProfile, vendorWeapons, placeholderSaleHashes, missingSubVendors, mergeVendorResponses, vendorsMissingRolls, type AppraisedItem, type VendorRow, type BungieConfig,
  type ManifestTables, type Tokens, type WishList, buildDigest, digestFacts, digestNotice, type Digest, recentDrops,
  applyWatchCheck, bungieUrl, cleanWantedPerks, findWatchHits, forgetWatch, watchNotice, GRADES, type Grade, type WatchState,
  type SavedLoadout, type CleanupState, type WatchEntry,
  vendorScreen, fillCategoryVars, balancesFrom, bestInSlot,
} from '@triumvirate/core';
import { bungieIsDown, TokenRejected } from '@triumvirate/core';
import type { WishListCache } from './wishlist-cache.ts';
import { createDefsCache } from './defs-cache.ts';
import { createTrackedStore } from './tracked-store.ts';
import type { Push } from './push.ts';
import type { Store, Snapshot } from './store.ts';
import { createMcp, type McpTool } from './mcp.ts';
import { buildTools, streamAgent, WRITE_TOOLS, type AgentActions, type AgentCommunity, type AgentContext, type AgentEvent, type ChatTurn } from './agent.ts';
import { stream } from 'hono/streaming';
import { createChatStore, MAX_IMAGE_BYTES, validChatId } from './chats.ts';
import { createDimReader, describeDimLoadout, findDimLinks } from './dim.ts';
import { createCommunity } from './community.ts';
import { createLoadoutStore, validLoadoutId } from './loadouts.ts';
import { createDigestStore, localDate, validDigestDate } from './digests.ts';
import { createCleanupStore } from './cleanup-store.ts';
import { createBuildStore } from './builds-store.ts';
import { createWatchStore } from './watch-store.ts';
import { createDropsStore } from './drops-store.ts';

// Component numbers from Bungie's DestinyComponentType (a const enum, so written as literals).
const COMPONENTS = [
  100, // Profiles
  104, // ProfileProgression (artifact power bonus and points)
  103, // ProfileCurrencies (glimmer, bright dust, silver)
  102, // ProfileInventories (vault)
  200, // Characters
  1400, // SocialCommendations (commendation totals for the profile card)
  202, // CharacterProgressions (trimmed to the seasonal artifact before saving)
  201, // CharacterInventories
  205, // CharacterEquipment
  206, // CharacterLoadouts (in-game loadout slots)
  300, // ItemInstances (power, element, gear tier)
  304, // ItemStats (armor stats)
  305, // ItemSockets (slotted perks)
  309, // ItemPlugObjectives (crafted level, kill trackers)
  310, // ItemReusablePlugs (other perks in each column)
];

const CLASS_LABEL = ['Titan', 'Hunter', 'Warlock'];

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
};

export interface AppDeps {
  /** Returns the parsed community wish list; may download it. */
  wishList: () => Promise<WishList>;
  /** Manages the wish list sources behind `wishList` (Settings). Optional so tests can pass a plain function. */
  wishLists?: WishListCache;
  /** Present when ANTHROPIC_API_KEY is set. */
  anthropic?: Anthropic;
  /** Local hour (0-23) for the nightly community crawl; off when unset. */
  communityCrawlHour?: number;
  /** Local hour (0-23) to build the daily digest; off when unset (it can still be built on demand). */
  digestHour?: number;
  /** Web Push for the morning alert; alerts are off when absent. */
  push?: Push;
  /** Fetch for reading DIM share links; tests pass a fake. */
  dimFetch?: typeof fetch;
  /** Minutes between watch list checks (vendors and drops); off when unset. */
  watchMinutes?: number;
}

export function createApp(cfg: BungieConfig, store: Store, deps: AppDeps) {
  const app = new Hono();
  let lastView: AgentContext | undefined;
  let pendingState = '';
  /** Why you're signed out, for the sign-in screen: your Bungie sign-in ran out or was refused. */
  let signOutReason: 'expired' | undefined;
  let manifest: ManifestTables | undefined;
  let subclass: ReturnType<typeof buildSubclassIndex> | undefined;
  let subclassFor = '';
  /** The snapshot the app is showing; moves are recorded into it. */
  let current: Snapshot | undefined;
  /** Bumped whenever `current` is replaced or edited, so cached views know they're stale. */
  let snapVersion = 0;
  const setCurrent = (snap: Snapshot) => { if (snap !== current) { current = snap; snapVersion++; } };
  /** The last built view, reused until the snapshot, manifest, or wish list changes. */
  let viewCache: { key: string; list: WishList; view: View; body?: string; etag?: string } | undefined;
  /** Moves run one at a time: Bungie asks for a pause between actions, and each one edits `current`. */
  let moveQueue: Promise<unknown> = Promise.resolve();

  async function validTokens(): Promise<Tokens | undefined> {
    let t = await store.readTokens();
    if (!t) return undefined;
    if (Date.now() > t.refreshExpiresAt) {
      signOutReason = 'expired';
      return undefined;
    }
    if (needsRefresh(t)) {
      try {
        t = await refreshTokens(cfg, t.refreshToken);
      } catch (err) {
        // Bungie said no to the refresh token itself: you need to sign in again. Anything else
        // (maintenance, a network blip) is passed on, and the tokens stay for the next try.
        if (!(err instanceof TokenRejected)) throw err;
        console.error(err);
        await store.clearTokens();
        signOutReason = 'expired';
        return undefined;
      }
      await store.writeTokens(t);
    }
    return t;
  }

  /**
   * Pulls a fresh profile from Bungie. Who you are (membership, name, avatar) is reused from the
   * last snapshot, so a refresh costs one profile call plus a tiny manifest version check.
   * When Bungie says nothing changed since the last pull, the existing snapshot is kept as is.
   */
  async function sync(t: Tokens): Promise<Snapshot> {
    const http = createHttpClient(cfg.apiKey, t.accessToken);
    const prev = current ?? (await store.latestSnapshot());
    let who: Pick<Snapshot, 'membershipType' | 'membershipId' | 'displayName' | 'profilePicture'>;
    if (prev) {
      who = { membershipType: prev.membershipType, membershipId: prev.membershipId, displayName: prev.displayName, profilePicture: prev.profilePicture };
    } else {
      const { Response: me } = await getMembershipDataForCurrentUser(http);
      // Cross-save accounts name a primary membership; otherwise take the first one.
      const m = me.destinyMemberships.find((x) => x.membershipId === me.primaryMembershipId) ?? me.destinyMemberships[0];
      if (!m) throw new Error('No Destiny 2 account found on this Bungie profile.');
      const pic = me.bungieNetUser?.profilePicturePath;
      who = {
        membershipType: m.membershipType,
        membershipId: m.membershipId,
        displayName: m.bungieGlobalDisplayName || m.displayName,
        profilePicture: pic ? (pic.startsWith('http') ? pic : `https://www.bungie.net${pic}`) : undefined,
      };
    }
    const [{ Response: profile }, man] = await Promise.all([
      getProfile(http, { membershipType: who.membershipType, destinyMembershipId: who.membershipId, components: COMPONENTS }),
      loadManifestCached(http),
    ]);
    manifest = man;
    trimProgressions(profile, trackedProgressions(man));
    const now = new Date().toISOString();
    // Bungie stamps each profile response; the same stamps mean the same data.
    if (prev && sameProfile(prev.profile, profile)) {
      prev.syncedAt = now;
      setCurrent(prev);
      return prev;
    }
    const snap: Snapshot = { syncedAt: now, ...who, titles: await characterTitles(http, profile), profile };
    await store.saveSnapshot(snap);
    setCurrent(snap);
    return snap;
  }

  // Titles live in the record table, which is huge, so look up only the equipped ones.
  const titleCache = new Map<number, DestinyRecordDefinition>();
  async function characterTitles(http: ReturnType<typeof createHttpClient>, profile: DestinyProfileResponse) {
    const out: Record<string, string> = {};
    for (const [id, ch] of Object.entries(profile.characters?.data ?? {})) {
      if (!ch.titleRecordHash) continue;
      try {
        let rec = titleCache.get(ch.titleRecordHash);
        if (!rec) {
          rec = (await getDestinyEntityDefinition(http, {
            entityType: 'DestinyRecordDefinition', hashIdentifier: ch.titleRecordHash,
          })).Response as DestinyRecordDefinition;
          titleCache.set(ch.titleRecordHash, rec);
        }
        const title = rec.titleInfo?.titlesByGenderHash?.[ch.genderHash];
        if (title) out[id] = title;
      } catch {
        // A missing title is cosmetic; never fail a sync over it.
      }
    }
    return out;
  }

  // Parsing the item table takes a second or two, so keep it in memory and only
  // reload when Bungie publishes a new manifest version.
  async function loadManifestCached(http: ReturnType<typeof createHttpClient>) {
    const next = await loadManifest(http, join(store.dataDir, 'manifest'), 'en', manifest?.version);
    return next ?? manifest!;
  }

  app.get('/auth/login', (c) => {
    pendingState = randomBytes(16).toString('hex');
    return c.redirect(authorizeUrl(cfg, pendingState));
  });

  app.get('/auth/callback', async (c) => {
    // Every way back from Bungie lands on the app; the sign-in screen explains a failed one.
    if (c.req.query('error') || !pendingState || c.req.query('state') !== pendingState) return c.redirect('/?signin=retry');
    pendingState = '';
    try {
      await store.writeTokens(await exchangeCode(cfg, c.req.query('code') ?? ''));
    } catch (err) {
      console.error(err);
      return c.redirect('/?signin=retry');
    }
    signOutReason = undefined;
    return c.redirect('/');
  });

  // Same-origin copy of a Bungie image. CSS masks (used to tint element icons) only accept
  // cross-origin images that send CORS headers, so serving them from here avoids relying on that.
  const imageCache = new Map<string, { type: string; body: ArrayBuffer }>();
  app.get('/api/bungie-img/*', async (c) => {
    const path = c.req.path.replace(/^\/api\/bungie-img\//, '');
    if (!/^(common|img)\/[\w./-]+\.(png|jpg|jpeg|svg|gif|webp)$/i.test(path) || path.includes('..')) {
      return c.text('Not a Bungie image path', 400);
    }
    // Memory first, then the disk copy, then Bungie. Bungie never changes the file at a given
    // path (new art gets a new path), so a copy is good forever.
    let hit = imageCache.get(path);
    if (!hit) {
      const file = join(store.dataDir, 'img', path);
      const type = IMAGE_TYPES[path.split('.').pop()!.toLowerCase()] ?? 'image/png';
      try {
        const buf = await readFile(file);
        hit = { type, body: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
      } catch {
        const res = await fetch(`https://www.bungie.net/${path}`);
        if (!res.ok) return c.text('Image not found', 404);
        hit = { type: res.headers.get('content-type') ?? type, body: await res.arrayBuffer() };
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, Buffer.from(hit.body)).catch(() => {});
      }
      if (imageCache.size > 3000) imageCache.clear(); // caps memory; the disk copy stays
      imageCache.set(path, hit);
    }
    // A year, immutable: the browser keeps it and never asks again.
    return c.body(hit.body, 200, { 'Content-Type': hit.type, 'Cache-Control': 'public, max-age=31536000, immutable' });
  });

  app.post('/api/logout', async (c) => {
    await store.clearTokens();
    return c.json({ ok: true });
  });

  app.get('/api/inventory', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false, reason: signOutReason }, 401);
    // Page loads read the snapshot in memory; only Refresh (or a cold server) asks Bungie.
    let snap = c.req.query('refresh') ? undefined : current ?? (await store.latestSnapshot());
    // The item table is needed to name items, so a cold server always syncs once.
    if (!snap || !manifest) snap = await sync(t);
    setCurrent(snap);
    const view = await buildView(snap);
    const cache = viewCache!;
    const cleanupState = await cleanupNow(view.items);
    // "synced 3 min ago" is part of the body, so it's in the tag too; so is the cleanup queue.
    const etag = `"${cache.key}|${snap.syncedAt}|${cleanupVersion}"`;
    if (cache.etag !== etag) {
      cache.body = JSON.stringify({
        signedIn: true,
        displayName: snap.displayName,
        profilePicture: snap.profilePicture,
        syncedAt: snap.syncedAt,
        manifestVersion: manifest!.version,
        agentEnabled: !!deps.anthropic,
        ...view,
        // Picks you've already decided on live in the autopilot's queue, not the list.
        cleanup: openPicks(view.cleanup, cleanupState),
        cleanupQueued: queuedItems(view.items, cleanupState).length,
      });
      cache.etag = etag;
    }
    // The browser keeps the last copy and asks "changed?"; unchanged answers are empty 304s.
    c.header('ETag', etag);
    c.header('Cache-Control', 'no-cache');
    if (c.req.header('If-None-Match') === etag) return c.body(null, 304);
    c.header('Content-Type', 'application/json');
    return c.body(cache.body!);
  });

  /** Loads your gear for the chat and MCP tools if this server hasn't yet. Undefined when signed out. */
  async function ensureView(): Promise<AgentContext | undefined> {
    if (lastView) return lastView;
    const t = await validTokens();
    if (!t) return undefined;
    const snap = (await store.latestSnapshot()) ?? (await sync(t));
    if (!manifest) await sync(t);
    await buildView(snap);
    return lastView;
  }

  // Gear changes for the chat and MCP tools. They go through this app's own routes and functions,
  // so they get the same checks, queue, and snapshot updates as the UI.
  const call = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = (await res.json()) as Record<string, unknown> & { error?: string; signedIn?: boolean };
    if (out.signedIn === false) throw new Error('Triumvirate isn\'t signed in to Bungie. Open the app and sign in first.');
    return out;
  };
  /** Items an action moved or equipped, as name and where they are now (the full rows are too big for the model). */
  const placed = (list: unknown) => Array.isArray(list)
    ? (list as AppraisedItem[]).map((i) => ({ id: i.instanceId, name: i.name, where: i.location, equipped: i.equipped || undefined }))
    : undefined;
  const tokens = async () => {
    const t = await validTokens();
    if (!t) throw new Error('Triumvirate isn\'t signed in to Bungie. Open the app and sign in first.');
    return t;
  };
  const partsToSetup = (s: NonNullable<SavedLoadout['subclass']>) => ({
    element: s.element, ...Object.fromEntries(Object.entries(s.parts).map(([slot, ps]) => [slot, ps.map((p) => p.name)])),
  });
  const agentActions: AgentActions = {
    async move(id, to) {
      const out = await call('/api/move', { instanceId: id, to });
      const item = out.item as AppraisedItem | undefined;
      return { error: out.error, item: item && { name: item.name, where: item.location } };
    },
    async equip(ids, characterId) {
      const out = await call('/api/equip', { instanceIds: ids, characterId });
      return { error: out.error, changed: placed(out.items), skipped: out.skipped };
    },
    async lock(id, locked) {
      const out = await call('/api/lock', { instanceId: id, locked });
      return { error: out.error, locked: (out.item as AppraisedItem | undefined)?.locked };
    },
    setSubclass: (characterId, setup) => call('/api/subclass', { characterId, ...setup }),
    setMods: (id, mods) => call('/api/mods', { instanceId: id, mods }),
    async listLoadouts(characterId) {
      const t = await tokens();
      const { view } = await ready(t);
      const name = (id: string) => view.items.find((i) => i.instanceId === id);
      const saved = (await loadouts.list()).map((l) => ({
        id: l.id, name: l.name, class: CLASS_LABEL[l.classType] ?? 'Any', notes: l.notes,
        items: l.items.map((i) => ({ id: i.instanceId, name: name(i.instanceId)?.name ?? 'missing (dismantled?)', mods: i.mods })),
        subclass: l.subclass && partsToSetup(l.subclass),
      }));
      const slots = Object.fromEntries(Object.entries(viewCache?.view.gameLoadouts ?? {})
        .filter(([id]) => !characterId || id === characterId)
        .map(([id, list]) => [id, list.map((g) => ({
          slot: g.index + 1, name: g.name, empty: g.empty || undefined,
          items: g.empty ? undefined : g.items.map((x) => name(x)?.name).filter(Boolean),
          subclass: g.subclass && partsToSetup(g.subclass),
        }))]));
      return { saved, inGame: slots, note: 'inGame is keyed by character id; slots count from 1.' };
    },
    async saveLoadout(input) {
      const t = await tokens();
      const { snap, view } = await ready(t);
      let items: SavedLoadout['items'];
      let classType: number;
      let sub: SavedLoadout['subclass'];
      const problems: string[] = [];
      if (input.fromCharacter) {
        const ch = view.characters.find((x) => x.id === input.fromCharacter);
        if (!ch) return { error: 'Unknown character.' };
        classType = ch.classType;
        items = equippedAsLoadout(view.items, ch.id).map((i) => {
          const mods = itemModNames(snap.profile, manifest!, i.instanceId);
          return mods.length ? { ...i, mods } : i;
        });
        sub = equippedSubclass(snap.profile, manifest!, ch.id);
      } else {
        const rows = (input.ids ?? []).map((id) => view.items.find((i) => i.instanceId === id));
        const missing = (input.ids ?? []).filter((_, n) => !rows[n]);
        if (missing.length) problems.push(`Not found, left out: ${missing.join(', ')}.`);
        const found = rows.filter((r): r is AppraisedItem => !!r && !!r.bucketHash && LOADOUT_BUCKETS.includes(r.bucketHash));
        if (!found.length) return { error: 'A loadout needs at least one weapon or armor piece. Pass item ids or fromCharacter.' };
        const armorClass = found.find((i) => i.itemType === 2 && i.classType !== 3)?.classType;
        classType = input.class && input.class !== 'Any' ? CLASS_LABEL.indexOf(input.class) : armorClass ?? 3;
        items = found.map((i) => {
          const mods = input.mods?.[i.instanceId!]?.filter((m) => typeof m === 'string' && m.trim());
          return { instanceId: i.instanceId!, itemHash: i.itemHash, bucketHash: i.bucketHash, ...(mods?.length ? { mods } : {}) };
        });
        if (input.subclass) {
          // Names are checked against a character of the class, so the saved setup is real.
          const ch = view.characters.find((x) => x.classType === classType);
          if (!ch) problems.push('No character of that class to check the subclass against, so it wasn\'t saved.');
          else {
            const plan = planSubclass(snap.profile, manifest!, ch.id, input.subclass);
            if ('error' in plan) problems.push(plan.error);
            else {
              problems.push(...plan.problems);
              sub = {
                name: plan.name, element: plan.element,
                parts: Object.fromEntries(Object.entries(plan.result).map(([slot, names]) => [slot, names.map((n) => {
                  const p = subclass?.byName.get(n.toLowerCase());
                  return { name: n, ...(p?.icon ? { icon: p.icon } : {}), ...(p?.description ? { description: p.description } : {}) };
                })])),
              };
            }
          }
        }
      }
      const data = cleanLoadout({ name: input.name, classType, items, notes: input.notes, subclass: sub });
      if (!data) return { error: 'That loadout needs a name and at least one item.' };
      const saved = input.replaceId ? await loadouts.update(input.replaceId, { notes: undefined, subclass: undefined, artifact: undefined, ...data }) : await loadouts.create(data);
      if (!saved) return { error: 'No loadout with that id to replace.' };
      return { saved: { id: saved.id, name: saved.name, class: CLASS_LABEL[saved.classType] ?? 'Any', items: saved.items.length, subclass: saved.subclass?.name, withMods: saved.items.filter((i) => i.mods).length }, problems: problems.length ? problems : undefined };
    },
    async applyLoadout(id, characterId) {
      const t = await tokens();
      const loadout = await loadouts.get(id);
      if (!loadout) return { error: 'No loadout with that id. list_loadouts shows them.' };
      const out = await applyLoadout(t, loadout, characterId);
      const b = out.body as Record<string, unknown>;
      return { error: b.error, changed: placed(b.items), skipped: b.skipped, subclass: b.subclass, mods: b.mods };
    },
    equipGameLoadout: (characterId, slot) => call('/api/game-loadouts/equip', { characterId, index: slot - 1 }),
    async saveGameLoadout(characterId, slot, name) {
      const t = await tokens();
      await ready(t);
      const current = viewCache?.view.gameLoadouts[characterId]?.[slot - 1];
      let nameHash = current?.nameHash;
      if (name) {
        const names = manifest?.loadoutStyles?.names ?? [];
        const hit = names.find((n) => n.name.toLowerCase() === name.toLowerCase().trim());
        if (!hit) return { error: `The game only allows its own loadout names. Pick one of: ${names.map((n) => n.name).join(', ')}.` };
        nameHash = hit.hash;
      }
      return call('/api/game-loadouts/save', { characterId, index: slot - 1, nameHash, colorHash: current?.colorHash, iconHash: current?.iconHash });
    },
  };

  // Triumvirate as an MCP server (see mcp.ts): the chat's tools, gear changes included, plus the artifact.
  const actionTools: McpTool[] = [
    {
      name: 'season_artifact',
      description: 'The season pass rank, the seasonal artifact (power bonus, perk points earned), and every artifact perk by column for each character (or one character id): what each perk does, which are on, and which columns are unlocked. Bungie can\'t switch artifact perks from outside the game, so this is read-only.',
      input_schema: { type: 'object', properties: { characterId: { type: 'string', description: 'Optional. A character id from inventory_summary.' } }, additionalProperties: false },
      run: (async ({ characterId }: { characterId?: string }) => {
        const t = await validTokens();
        if (!t) throw new Error('Triumvirate isn\'t signed in to Bungie. Open the app and sign in first.');
        const { snap } = await ready(t);
        const { season, pass, artifact } = seasonSummary(snap.profile, manifest!);
        const ids = Object.keys(snap.profile.characters?.data ?? {}).filter((id) => !characterId || id === characterId);
        if (characterId && !ids.length) throw new Error('No character with that id.');
        const characters = ids.map((id) => {
          const ch = snap.profile.characters!.data![id]!;
          return { id, className: ['Titan', 'Hunter', 'Warlock'][ch.classType] ?? 'Character', artifact: artifactBoard(snap.profile, manifest!, id) };
        });
        return { syncedAt: snap.syncedAt, season, pass, artifact, characters };
      }) as McpTool['run'],
    },
  ];
  app.route('/', createMcp({
    dataDir: store.dataDir,
    tools: async () => {
      if (!(await ensureView())) throw new Error('Triumvirate isn\'t signed in to Bungie. Open the app and sign in first.');
      const tools = (buildTools(() => lastView!) as unknown as McpTool[]).map((x) => (WRITE_TOOLS.has(x.name) ? { ...x, readOnly: false } : x));
      return [...tools, ...actionTools];
    },
  }));

  // Saved conversations and their attached images, on this server so every device sees the same list.
  const chats = createChatStore(store.dataDir);
  const readDim = createDimReader(deps.dimFetch);

  /**
   * DIM loadout links in the chat, read and summarized ahead of the model so it sees the build
   * itself, not just a URL. The block goes only to the model; the saved chat keeps the plain link.
   */
  const withDimLoadouts = async (history: ChatTurn[], status: (text: string) => void): Promise<ChatTurn[]> => {
    const out: ChatTurn[] = [];
    for (const t of history) {
      const links = t.role === 'user' ? findDimLinks(t.content).slice(0, 3) : [];
      if (!links.length) { out.push(t); continue; }
      const blocks: string[] = [];
      for (const link of links) {
        if (t === history.at(-1)) status('Reading the DIM loadout');
        try {
          const summary = describeDimLoadout(await readDim(link), manifest ?? (await loadManifestCached(createHttpClient(cfg.apiKey))), lastView?.items ?? []);
          blocks.push(`<dim_loadout url="${link}">\n${JSON.stringify(summary)}\n</dim_loadout>`);
        } catch (err) {
          blocks.push(`<dim_loadout url="${link}" error="${(err instanceof Error ? err.message : String(err)).replace(/"/g, "'")}" />`);
        }
      }
      out.push({ ...t, content: `${t.content}\n\n${blocks.join('\n')}` });
    }
    return out;
  };

  app.post('/api/agent', async (c) => {
    if (!deps.anthropic) return c.json({ error: 'Add ANTHROPIC_API_KEY to .env to turn on the agent.' }, 400);
    if (!(await ensureView())) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json()) as { messages?: ChatTurn[] };
    const history = (body.messages ?? [])
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && (m.content || m.images?.length))
      .map((m) => ({ role: m.role, content: m.content, ...(m.role === 'user' && m.images?.length ? { images: m.images.slice(0, 6) } : {}) }));
    if (history.at(-1)?.role !== 'user') return c.json({ error: 'The last message must be from you.' }, 400);
    const client = deps.anthropic;
    // Newline-delimited JSON events, so the chat can show progress as it happens.
    c.header('Content-Type', 'application/x-ndjson');
    c.header('Cache-Control', 'no-cache');
    return stream(c, async (out) => {
      // Stop in the chat closes the request; that cancels the model call so it stops spending tokens.
      const stop = new AbortController();
      out.onAbort(() => stop.abort());
      const send = (e: AgentEvent) => (stop.signal.aborted ? undefined : out.write(JSON.stringify(e) + '\n'));
      try {
        const messages = await withDimLoadouts(history, (text) => void send({ type: 'status', text }));
        const text = await streamAgent(client, () => lastView!, messages, (e) => void send(e), {
          signal: stop.signal,
          loadImage: async (img) => {
            const hit = await chats.readImage(img.id);
            return hit && { data: hit.bytes.toString('base64'), mediaType: hit.mediaType };
          },
        });
        await send({ type: 'done', text });
      } catch (err) {
        if (stop.signal.aborted) return;
        console.error(err);
        await send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });
  });

  // Every roll a weapon can have, for the item dialog's "All rolls" tab. Only needs the manifest.
  app.get('/api/items/:hash/rolls', async (c) => {
    const hash = Number(c.req.param('hash'));
    if (!Number.isInteger(hash) || hash <= 0) return c.json({ error: 'Bad item hash.' }, 400);
    if (!manifest) return c.json({ error: 'Item data is still loading. Try again in a moment.' }, 503);
    const r = rollOptions(manifest, hash);
    if (!r) return c.json({ error: 'No roll data for this item.' }, 404);
    // Same for everyone until the next game update; let the browser keep it.
    c.header('Cache-Control', `private, max-age=86400`);
    return c.json(r);
  });

  // Ornaments a weapon copy can wear, for the dialog's preview strip (loaded when the dialog opens).
  app.get('/api/items/:instanceId/ornaments', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { snap, view } = await ready(t);
    const id = c.req.param('instanceId');
    const item = view.items.find((i) => i.instanceId === id);
    if (!item || (item.itemType !== 3 && item.itemType !== 2) || !manifest) return c.json({ socketIndex: -1, options: [] });
    return c.json(itemOrnaments(snap.profile, manifest, id, item.itemHash) ?? { socketIndex: -1, options: [] });
  });

  // Swaps a weapon's perks to other options it already has (Bungie's free plug insert), then re-syncs.
  app.post('/api/perks', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { instanceId?: string; plugs?: { socketIndex: number; plugHash: number }[] };
    const { instanceId, plugs } = body;
    if (!instanceId || !Array.isArray(plugs) || plugs.length === 0) return c.json({ error: 'Say which weapon and which perks.' }, 400);
    const out = await queued(async () => {
      const { snap, view, http } = await ready(t);
      const item = view.items.find((i) => i.instanceId === instanceId);
      if (!item) return { status: 404 as const, body: { error: 'That item isn\'t there anymore. Refresh and try again.' } };
      // Only options this copy already has: never anything it can't roll.
      // Or an ornament you've unlocked for it (free to apply, like in game).
      const orn = manifest ? itemOrnaments(snap.profile, manifest, instanceId, item.itemHash) : undefined;
      const allowed = (p: { socketIndex: number; plugHash: number }) =>
        (item.perks ?? []).some((col) => col.some((o) => o.socketIndex === p.socketIndex && o.hash === p.plugHash))
        || (orn?.socketIndex === p.socketIndex && orn.options.some((o) => o.hash === p.plugHash && o.unlocked));
      if (!plugs.every(allowed)) return { status: 400 as const, body: { error: 'Those perks aren\'t options on this copy.' } };
      // Bungie wants a character even for vault items; any of yours works.
      const characterId = item.owner !== 'vault' ? item.owner : view.characters[0]?.id;
      if (!characterId) return { status: 400 as const, body: { error: 'No character found to act through.' } };
      let error: string | undefined;
      let applied = 0;
      for (const p of plugs) {
        if (applied) await pause(120);
        try {
          await insertSocketPlugFree(http, {
            plug: { socketIndex: p.socketIndex, socketArrayType: 0, plugItemHash: p.plugHash },
            itemId: instanceId, characterId, membershipType: snap.membershipType,
          } as never);
        } catch (err) {
          console.error(`[perks] Swap on ${instanceId} socket ${p.socketIndex} failed:`, err);
          error = friendlyPerkError(err);
          break;
        }
        // Record what Bungie accepted. Re-syncing here used to bring back the OLD perks, because Bungie's
        // profile endpoint lags behind writes, so the swap looked like it did nothing.
        applyPlug(snap.profile, instanceId, p.socketIndex, p.plugHash);
        applied++;
      }
      if (applied) {
        snapVersion++;
        await store.saveSnapshot(snap);
      }
      const next = applied ? await buildView(snap) : view;
      const body = { applied, total: plugs.length, error, item: next.items.find((i) => i.instanceId === instanceId) };
      if (!error) return { status: 200 as const, body };
      // Say which part stuck when a multi-perk change stops partway.
      if (applied) body.error = `${applied} of ${plugs.length} perks changed, then: ${error}`;
      return { status: 409 as const, body };
    });
    return c.json(out.body, out.status);
  });

  // ── Subclass setups and mods (Bungie's free plug insert, like DIM) ──
  // Bungie asks for half a second between inserts and only takes them in orbit, a social space,
  // or offline. A refused plug gets one more try after the rest, since a mod that didn't fit the
  // energy often fits once the others are swapped.
  async function insertPlugs(
    http: ReturnType<typeof createHttpClient>, snap: Snapshot, instanceId: string, characterId: string, inserts: PlugInsert[],
  ) {
    const done: PlugInsert[] = [];
    let failed: { insert: PlugInsert; error: string }[] = [];
    const tryOne = async (p: PlugInsert) => {
      if (done.length || failed.length) await pause(500);
      try {
        await insertSocketPlugFree(http, {
          plug: { socketIndex: p.socketIndex, socketArrayType: 0, plugItemHash: p.plugHash },
          itemId: instanceId, characterId, membershipType: snap.membershipType,
        } as never);
        applyPlug(snap.profile, instanceId, p.socketIndex, p.plugHash);
        done.push(p);
        return true;
      } catch (err) {
        failed.push({ insert: p, error: friendlyPlugError(err) });
        return false;
      }
    };
    for (const p of inserts) {
      await tryOne(p);
      // Location and permission problems fail every plug the same way; stop at the first.
      if (failed.length && /orbit|permission|slow down/i.test(failed.at(-1)!.error)) return { done, failed: [...failed, ...inserts.slice(inserts.indexOf(p) + 1).map((insert) => ({ insert, error: failed.at(-1)!.error }))] };
    }
    if (failed.length && done.length) {
      const again = failed;
      failed = [];
      for (const f of again) await tryOne(f.insert);
    }
    return { done, failed };
  }
  const describeInserts = (r: { done: PlugInsert[]; failed: { insert: PlugInsert; error: string }[] }) => ({
    changed: r.done.map((p) => (p.clear ? `removed ${p.name}` : p.name)),
    failed: r.failed.map((f) => ({ part: f.insert.name, error: f.error })),
  });

  /** Sets a character's subclass by names: element, super, abilities, aspects, fragments. */
  function setSubclass(t: Tokens, characterId: string, body: SubclassWant) {
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 8) : undefined);
    const one = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : undefined);
    const want: SubclassWant = {
      element: one(body.element), super: one(body.super), grenade: one(body.grenade), melee: one(body.melee),
      classAbility: one(body.classAbility), movement: one(body.movement), aspects: list(body.aspects), fragments: list(body.fragments),
    };
    return queued(async () => {
      const { snap, http } = await ready(t);
      const plan = planSubclass(snap.profile, manifest!, characterId, want);
      if ('error' in plan) return { status: 400 as const, body: { error: plan.error } };
      snapVersion++;
      if (plan.equip) {
        try {
          await equipItem(http, { itemId: plan.instanceId, characterId: characterId, membershipType: snap.membershipType });
          applyEquip(snap.profile, characterId, plan.instanceId);
          await pause(500);
        } catch (err) {
          return { status: 409 as const, body: { error: friendlyMoveError(err), problems: plan.problems } };
        }
      }
      const r = await insertPlugs(http, snap, plan.instanceId, characterId, plan.inserts);
      await store.saveSnapshot(snap);
      await buildView(snap);
      const failed = r.failed.length > 0;
      return {
        status: failed && !r.done.length && !plan.equip ? 409 as const : 200 as const,
        body: { subclass: plan.name, equipped: plan.equip || undefined, ...describeInserts(r), problems: plan.problems, setup: plan.result, error: failed ? r.failed[0]!.error : undefined },
      };
    });
  }
  app.post('/api/subclass', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json().catch(() => ({}))) as SubclassWant & { characterId?: string };
    if (!body.characterId) return c.json({ error: 'Say which character.' }, 400);
    const out = await setSubclass(t, body.characterId, body);
    return c.json(out.body, out.status);
  });

  /** Sets the mods on one armor piece or weapon by names; the list is the item's full set of mods. */
  function setMods(t: Tokens, instanceId: string, mods: string[]) {
    const body = { instanceId };
    return queued(async () => {
      const { snap, view, http } = await ready(t);
      const item = view.items.find((i) => i.instanceId === body.instanceId);
      if (!item) return { status: 404 as const, body: { error: 'That item isn\'t there anymore. Refresh and try again.' } };
      // Bungie wants a character even for vault items; any of yours works.
      const characterId = item.owner !== 'vault' ? item.owner : view.characters[0]?.id;
      if (!characterId) return { status: 400 as const, body: { error: 'No character found to act through.' } };
      const plan = planMods(snap.profile, manifest!, body.instanceId!, mods, characterId);
      if (!plan.inserts.length) return { status: plan.problems.length ? 400 as const : 200 as const, body: { item: item.name, changed: [], failed: [], problems: plan.problems, mods: itemModNames(snap.profile, manifest!, body.instanceId!), error: plan.problems[0] } };
      snapVersion++;
      const r = await insertPlugs(http, snap, body.instanceId!, characterId, plan.inserts);
      await store.saveSnapshot(snap);
      await buildView(snap);
      return {
        status: r.failed.length && !r.done.length ? 409 as const : 200 as const,
        body: { item: item.name, ...describeInserts(r), problems: plan.problems, mods: itemModNames(snap.profile, manifest!, body.instanceId!), error: r.failed[0]?.error },
      };
    });
  }
  app.post('/api/mods', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { instanceId?: string; mods?: unknown };
    const mods = Array.isArray(body.mods) ? body.mods.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 8) : undefined;
    if (!body.instanceId || !mods) return c.json({ error: 'Say which item and which mods.' }, 400);
    const out = await setMods(t, body.instanceId, mods);
    return c.json(out.body, out.status);
  });

  // Community usage data from public matches (see community.ts). Uses the API key only, no sign-in.
  const community = createCommunity({
    dataDir: store.dataDir,
    http: createHttpClient(cfg.apiKey),
    manifest: async () => manifest ?? (manifest = await loadManifestCached(createHttpClient(cfg.apiKey))),
    seed: async () => {
      const snap = current ?? (await store.latestSnapshot());
      return snap ? { membershipType: snap.membershipType, membershipId: snap.membershipId } : undefined;
    },
  });
  if (deps.communityCrawlHour !== undefined) community.schedule(deps.communityCrawlHour);
  else console.log('[community] Nightly crawl is off (COMMUNITY_CRAWL_HOUR is not set).');
  // The chat's view of the crawl: popular exotics per class, and the most used weapons per activity.
  const agentCommunity: AgentCommunity = {
    builds: () => community.buildUsage(),
    weapons: async (role, limit) => {
      const r = await community.rollup();
      if (!r || !manifest) return undefined;
      return { builtAt: r.builtAt, samples: r.samples, weapons: topWeapons(manifest, r, role, limit) };
    },
  };
  app.get('/api/community/status', async (c) => c.json(await community.status()));
  app.post('/api/community/crawl', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { maxRequests?: number };
    const maxRequests = Math.min(Math.max(Number(body.maxRequests) || 3000, 1), 20_000);
    community.crawl({ maxRequests }, 'manual').catch((e) => console.error('[community] Crawl (manual) failed:', e));
    return c.json(await community.status(), 202);
  });
  app.post('/api/community/stop', (c) => { community.stop(); return c.json({ ok: true }); });
  // Community grades for every weapon in the last inventory view, keyed by instance id.
  app.get('/api/community/appraisals', async (c) => {
    const r = await community.rollup();
    if (!lastView || !manifest) return c.json({ error: 'Load your inventory first.' }, 409);
    const items: Record<string, ReturnType<typeof appraiseCommunity>> = {};
    for (const i of lastView.items) {
      if (i.itemType !== 3 || !i.perks || !i.instanceId) continue;
      items[i.instanceId] = appraiseCommunity(manifest, communityFor(manifest, r?.weapons, i.itemHash), i.itemHash, i.perks);
    }
    return c.json({ builtAt: r?.builtAt, samples: r?.samples ?? 0, from: r?.from, to: r?.to, items });
  });
  // Weapons your vendors sell right now, graded the same way. Offers change at daily and weekly
  // resets, so one pull is reused for 15 minutes (or until ?refresh).
  const vendorNames = new Map<number, string>();
  const defs = createDefsCache(store.dataDir);
  /**
   * The all-vendors call leaves out sub-pages (Xûr's Strange Gear, a vendor's Weapons page), which
   * is where most rolled weapons are sold, and can come back without sale items' sockets. Ask for
   * each such vendor on its own (that call sends sockets) and fold it in.
   */
  async function withSubVendors(
    http: ReturnType<typeof createHttpClient>,
    who: { membershipType: number; destinyMembershipId: string; characterId: string },
    vendors: DestinyVendorsResponse,
    components: number[],
  ): Promise<DestinyVendorsResponse> {
    const idefs = await defs.many<{ preview?: { previewVendorHash?: number } }>(http, manifest!.version, 'DestinyInventoryItemDefinition', placeholderSaleHashes(vendors, manifest!));
    const missing = [...new Set([
      ...missingSubVendors(vendors, manifest!, (h) => idefs.get(h)?.preview?.previewVendorHash || undefined),
      // Vendors whose weapons or armor came back without sockets (no perks, no stats to grade).
      ...vendorsMissingRolls(vendors, manifest!, { armor: true }),
    ])].slice(0, 16);
    const singles = (await Promise.all(missing.map((vendorHash) =>
      getVendor(http, { ...who, vendorHash, components: components as never })
        .then(({ Response: response }) => ({ vendorHash, response }), () => undefined),
    ))).filter((x): x is NonNullable<typeof x> => !!x);
    return mergeVendorResponses(vendors, singles);
  }
  let vendorCache: { at: number; key: string; rows: (VendorRow & { appraisal?: AppraisedItem['appraisal'] })[] } | undefined;
  /** Vendor weapons with grades. Needs a loaded inventory. */
  async function vendorOffers(t: Tokens, refresh: boolean) {
    if (!current || !lastView || !manifest) throw new Error('Load your inventory first.');
    const key = `${current.membershipId}.${manifest.version}.${deps.wishLists?.version ?? 0}`;
    if (!vendorCache || vendorCache.key !== key || refresh || Date.now() - vendorCache.at > 15 * 60_000) {
      const http = createHttpClient(cfg.apiKey, t.accessToken);
      const responses = [];
      for (const ch of lastView.characters) {
        const who = { membershipType: current.membershipType, destinyMembershipId: current.membershipId, characterId: ch.id };
        // Vendors, VendorSales, ItemInstances, ItemStats, ItemSockets, ItemReusablePlugs.
        const components = [400, 402, 300, 304, 305, 310];
        const { Response: all } = await getVendors(http, { ...who, components: components as never, filter: 0 as never });
        responses.push({ characterId: ch.id, vendors: await withSubVendors(http, who, all, components) });
      }
      // Vendor names aren't in our item tables; look up each vendor once.
      const hashes = new Set(responses.flatMap((r) => Object.keys(r.vendors.sales?.data ?? {}).map(Number)));
      for (const h of hashes) {
        if (vendorNames.has(h)) continue;
        try {
          const d = (await getDestinyEntityDefinition(http, { entityType: 'DestinyVendorDefinition', hashIdentifier: h })).Response as DestinyVendorDefinition;
          vendorNames.set(h, d.displayProperties.name || 'Vendor');
        } catch { vendorNames.set(h, 'Vendor'); }
      }
      const list = await deps.wishList();
      const rows = vendorWeapons(responses, manifest, (h) => vendorNames.get(h) ?? 'Vendor').map((i) => ({
        ...i, appraisal: i.perks ? appraise(i.itemHash, new Set(i.perks.flat().map((p) => p.name)), list, manifest!) : undefined,
      }));
      vendorCache = { at: Date.now(), key, rows };
    }
    const r = await community.rollup();
    const grades: Record<string, ReturnType<typeof appraiseCommunity>> = {};
    for (const i of vendorCache.rows) if (i.perks && i.instanceId) grades[i.instanceId] = appraiseCommunity(manifest, communityFor(manifest, r?.weapons, i.itemHash), i.itemHash, i.perks);
    return { fetchedAt: new Date(vendorCache.at).toISOString(), items: vendorCache.rows, grades };
  }
  app.get('/api/community/vendors', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    if (!current || !lastView || !manifest) return c.json({ error: 'Load your inventory first.' }, 409);
    return c.json(await vendorOffers(t, !!c.req.query('refresh')));
  });
  // ── Vendors screen ─────────────────────────────────────────
  // Everything one character's vendors sell, grouped like the game does, with costs, ownership,
  // ranks, weapon grades, and armor that beats what you have for a build. One pull per character
  // is reused for 15 minutes (or until ?refresh).
  const vendorScreens = new Map<string, { at: number; key: string; body: unknown }>();
  // One lore entry, for the item dialog's Lore tab. Fetched from Bungie once per manifest, then cached:
  // the whole lore table is megabytes and the app reads one entry at a time.
  app.get('/api/lore/:hash', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const hash = Number(c.req.param('hash'));
    if (!Number.isFinite(hash) || hash <= 0) return c.json({ error: 'No such lore entry.' }, 400);
    const { http } = await ready(t);
    if (!manifest) return c.json({ error: 'Load your inventory first.' }, 409);
    const d = await defs.get<{ displayProperties?: { name?: string; description?: string }; subtitle?: string }>(http, manifest.version, 'DestinyLoreDefinition', hash);
    if (!d?.displayProperties?.description) return c.json({ error: 'Bungie has no lore for this one.' }, 404);
    return c.json({ name: d.displayProperties.name ?? '', subtitle: d.subtitle || undefined, text: d.displayProperties.description });
  });

  // This week: the weekly rotation with its key art and modifiers, and the event running now.
  // Rotations change at the weekly reset, so the result is kept until the soonest end date (or an hour).
  let week: { key: string; until: number; body: ThisWeek } | undefined;
  app.get('/api/week', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { snap, http } = await ready(t);
    if (!manifest) return c.json({ error: 'Load your inventory first.' }, 409);
    const eventHash = snap.profile.profile?.data?.activeEventCardHash;
    const key = `${manifest.version}.${eventHash ?? 0}`;
    if (week && week.key === key && Date.now() < week.until && !c.req.query('refresh')) return c.json(week.body);
    const mv = manifest.version;
    const { Response: milestones } = await getPublicMilestones(http);
    const hashes = weekHashes(milestones);
    const [ms, acts, ev, vars] = await Promise.all([
      defs.many<NonNullable<ReturnType<WeekDefs['milestones']['get']>>>(http, mv, 'DestinyMilestoneDefinition', hashes.milestones),
      defs.many<NonNullable<ReturnType<WeekDefs['activities']['get']>>>(http, mv, 'DestinyActivityDefinition', hashes.activities),
      eventHash ? defs.get<EventCardDef>(http, mv, 'DestinyEventCardDefinition', eventHash) : Promise.resolve(undefined),
      // StringVariables: the numbers modifier text refers to as {var:N}. Optional; text reads fine without.
      getProfile(http, { membershipType: snap.membershipType, destinyMembershipId: snap.membershipId, components: [1200] as never })
        .then((r) => r.Response.profileStringVariables?.data?.integerValuesByHash ?? {}, () => ({})),
    ]);
    const mods = await defs.many<NonNullable<ReturnType<WeekDefs['modifiers']['get']>>>(http, mv, 'DestinyActivityModifierDefinition', weekModifierHashes(milestones, acts));
    const body = thisWeek(milestones, { milestones: ms, activities: acts, modifiers: mods }, ev, new Date(), vars);
    const ends = Object.values(milestones).map((m) => Date.parse(m.endDate ?? '')).filter((n) => n > Date.now());
    week = { key, until: Math.min(Date.now() + 60 * 60_000, ...ends), body };
    return c.json(body);
  });

  app.get('/api/vendors', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { snap, view, http } = await ready(t);
    if (!current || !manifest) return c.json({ error: 'Load your inventory first.' }, 409);
    const chars = [...view.characters].sort((a, b) => Date.parse(b.lastPlayed) - Date.parse(a.lastPlayed));
    const characterId = chars.some((ch) => ch.id === c.req.query('character')) ? c.req.query('character')! : chars[0]?.id;
    if (!characterId) return c.json({ error: 'No characters on this account.' }, 409);
    const key = `${current.membershipId}.${manifest.version}.${deps.wishLists?.version ?? 0}.${buildStore.version}.${snapVersion}`;
    const hit = vendorScreens.get(characterId);
    if (hit && hit.key === key && !c.req.query('refresh') && Date.now() - hit.at < 15 * 60_000) return c.json(hit.body);

    const mv = manifest.version;
    const who = { membershipType: current.membershipType, destinyMembershipId: current.membershipId, characterId };
    // Vendors, VendorCategories, VendorSales, ItemInstances, ItemStats, ItemSockets, ItemReusablePlugs.
    const components = [400, 401, 402, 300, 304, 305, 310];
    const [vendors, { Response: collections }] = await Promise.all([
      getVendors(http, { ...who, components: components as never, filter: 0 as never })
        .then(({ Response: all }) => withSubVendors(http, who, all, components)),
      // Collectibles: which cosmetics and gear you already own. StringVariables: the counts that
      // category names refer to as {var:N} ("Vanguard Armory (3/5)").
      getProfile(http, { membershipType: current.membershipType, destinyMembershipId: current.membershipId, components: [800, 1200] as never }),
    ]);
    const vendorHashes = Object.keys(vendors.vendors?.data ?? {}).map(Number);
    const vdefs = await defs.many<DestinyVendorDefinition>(http, mv, 'DestinyVendorDefinition', vendorHashes);
    const groupHashes = [
      ...(vendors.vendorGroups?.data?.groups ?? []).map((g) => g.vendorGroupHash),
      ...[...vdefs.values()].map((d) => d.groups?.[0]?.vendorGroupHash).filter((h): h is number => !!h),
    ];
    const destHashes = [...vdefs.values()].flatMap((d) => (d.locations ?? []).map((l) => l.destinationHash)).filter(Boolean);
    const progHashes = Object.values(vendors.vendors?.data ?? {}).map((v) => v.progression?.progressionHash).filter((h): h is number => !!h && !manifest!.season?.progressions[h]);
    // Placeholder sales (no item type) may be links to a vendor sub-page; only their full item
    // definitions say which (preview.previewVendorHash), so fetch just those few.
    const placeholderHashes = Object.values(vendors.sales?.data ?? {}).flatMap((s) => Object.values(s.saleItems ?? {}))
      .map((s) => s.itemHash).filter((h) => { const d = manifest!.items[h]; return d && d.itemType === 0 && !d.itemTypeDisplayName; });
    const [gdefs, ddefs, pdefs, idefs] = await Promise.all([
      defs.many<DestinyVendorGroupDefinition>(http, mv, 'DestinyVendorGroupDefinition', groupHashes),
      defs.many<DestinyDestinationDefinition>(http, mv, 'DestinyDestinationDefinition', destHashes),
      defs.many<DestinyProgressionDefinition>(http, mv, 'DestinyProgressionDefinition', progHashes),
      defs.many<{ preview?: { previewVendorHash?: number } }>(http, mv, 'DestinyInventoryItemDefinition', placeholderHashes),
    ]);

    // Rolled weapons and armor, read like inventory rows so they can be graded.
    // Weapons Bungie sent without a roll (reward tracks) still come through as previews.
    const rows = vendorWeapons([{ characterId, vendors }], manifest, (h) => vdefs.get(h)?.displayProperties.name || 'Vendor', { armor: true, dedupe: false, previews: true });
    const list = await deps.wishList();
    const r = await community.rollup();
    const items: Record<string, AppraisedItem> = {};
    const grades: Record<string, ReturnType<typeof appraiseCommunity>> = {};
    const fits: Record<string, string[]> = {};
    const { builds } = await buildStore.get();
    const ownedArmor = view.items.filter((i) => i.itemType === 2 && i.instanceId);
    for (const row of rows) {
      const id = row.instanceId!;
      if (row.rollUnknown) {
        items[id] = row;
      } else if (row.itemType === 3 && row.perks) {
        items[id] = { ...row, appraisal: appraise(row.itemHash, new Set(row.perks.flat().map((p) => p.name)), list, manifest) };
        grades[id] = appraiseCommunity(manifest, communityFor(manifest, r?.weapons, row.itemHash), row.itemHash, row.perks);
      } else {
        items[id] = row;
        // Armor that would be best in slot for a build, against everything you own.
        if (row.itemType === 2 && row.stats && Object.keys(row.stats).length) {
          const best = bestInSlot([...ownedArmor, row], builds, manifest.itemSets ?? {}).get(id);
          if (best?.length) fits[id] = best.map((b) => b.build);
        }
      }
    }
    const collectibles = {
      ...(collections.profileCollectibles?.data?.collectibles ?? {}),
      ...(collections.characterCollectibles?.data?.[characterId]?.collectibles ?? {}),
    };
    const vars: Record<string, number> = {
      ...(collections.profileStringVariables?.data?.integerValuesByHash ?? {}),
      ...(collections.characterStringVariables?.data?.[characterId]?.integerValuesByHash ?? {}),
    };
    const groups = vendorScreen({
      vendors, manifest,
      info: (h) => {
        const d = vdefs.get(h);
        if (!d || !d.displayProperties?.name || d.visible === false) return undefined;
        return {
          name: d.displayProperties.name,
          subtitle: d.displayProperties.subtitle || undefined,
          icon: bungieUrl(d.displayProperties.smallTransparentIcon || d.displayProperties.icon),
          banner: bungieUrl(d.displayProperties.largeIcon) || undefined,
          groupHash: d.groups?.[0]?.vendorGroupHash,
          locations: (d.locations ?? []).map((l) => ddefs.get(l.destinationHash)?.displayProperties?.name || undefined),
          categories: (d.displayCategories ?? []).map((x) => fillCategoryVars(x.displayProperties?.name ?? '', vars)),
          hiddenCategories: (d.displayCategories ?? []).flatMap((x, i) => (hiddenVendorCategory(x) ? [i] : [])),
          failures: d.failureStrings ?? [],
        };
      },
      group: (h) => { const g = gdefs.get(h); return g ? { name: g.categoryName, order: g.order } : undefined; },
      rank: (h) => {
        const known = manifest!.season?.progressions[h];
        if (known) return { name: known.name, steps: known.steps.map((x) => ({ name: x.name, total: x.total })) };
        const d = pdefs.get(h);
        return d ? { name: d.displayProperties?.name ?? '', steps: (d.steps ?? []).map((x) => ({ name: x.stepName ?? '', total: x.progressTotal ?? 0 })) } : undefined;
      },
      balances: balancesFrom(snap.profile as never, characterId),
      collectibles,
      rowIds: new Set(Object.keys(items)),
      links: (h) => idefs.get(h)?.preview?.previewVendorHash || undefined,
    });
    const body = {
      characterId,
      characters: chars.map((ch) => ({ id: ch.id, className: ch.className, classType: ch.classType, emblemBackground: ch.emblemBackground })),
      fetchedAt: new Date().toISOString(),
      groups, items, grades, fits,
    };
    vendorScreens.set(characterId, { at: Date.now(), key, body });
    return c.json(body);
  });

  // Records: titles, the triumph tree, tracked triumphs, and the ones nearly done. The record and
  // presentation node tables are large, so they load (and trim) on first visit, not at start up.
  const tracked = createTrackedStore(store.dataDir);
  let recordTables: Promise<RecordTables> | undefined;
  const recordScreens = new Map<string, { at: number; key: string; profile: DestinyProfileResponse }>();
  /** The trimmed tables for the current manifest; a new manifest version loads new ones. */
  const tablesFor = async (http: ReturnType<typeof createHttpClient>, retry = true): Promise<RecordTables> => {
    if (!recordTables) recordTables = loadRecordTables(http, join(store.dataDir, 'manifest')).catch((e) => { recordTables = undefined; throw e; });
    const t = await recordTables;
    // Loaded under an older manifest: load once more (Bungie's live version wins either way).
    if (retry && manifest && t.version !== manifest.version) { recordTables = undefined; return tablesFor(http, false); }
    return t;
  };
  app.get('/api/records', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { view, http } = await ready(t);
    if (!current || !manifest) return c.json({ error: 'Load your inventory first.' }, 409);
    const chars = [...view.characters].sort((a, b) => Date.parse(b.lastPlayed) - Date.parse(a.lastPlayed));
    const characterId = chars.some((ch) => ch.id === c.req.query('character')) ? c.req.query('character')! : chars[0]?.id;
    const tables = await tablesFor(http);
    // One profile pull (all characters) serves every character for 5 minutes.
    const key = `${current.membershipId}.${manifest.version}`;
    let hit = recordScreens.get(current.membershipId);
    if (!hit || hit.key !== key || c.req.query('refresh') || Date.now() - hit.at > 5 * 60_000) {
      // Characters, PresentationNodes, Records, Collectibles.
      const { Response: profile } = await getProfile(http, { membershipType: current.membershipType, destinyMembershipId: current.membershipId, components: [200, 700, 800, 900] as never });
      hit = { at: Date.now(), key, profile };
      recordScreens.set(current.membershipId, hit);
    }
    const p = hit.profile;
    const ch = characterId ? p.characters?.data?.[characterId] : undefined;
    const pinned = await tracked.read();
    const screen = recordsScreen({
      tables, objectives: manifest.objectives,
      profileRecords: p.profileRecords?.data as never,
      characterRecords: characterId ? p.characterRecords?.data?.[characterId] as never : undefined,
      profileNodes: p.profilePresentationNodes?.data?.nodes as never,
      characterNodes: characterId ? p.characterPresentationNodes?.data?.[characterId]?.nodes as never : undefined,
      gender: ch?.genderType === 1 ? 'Female' : 'Male',
      tracked: pinned,
    });
    markDeepsight(screen.patterns, view.items);
    markRecordSeasons(screen, manifest);
    const collectibles = {
      ...(p.profileCollectibles?.data?.collectibles ?? {}),
      ...(characterId ? p.characterCollectibles?.data?.[characterId]?.collectibles ?? {} : {}),
    };
    return c.json({
      pinned,
      exotics: exoticGaps(manifest, collectibles),
      seasons: seasonOptions(manifest),
      characterId,
      characters: chars.map((x) => ({ id: x.id, className: x.className })),
      fetchedAt: new Date(hit.at).toISOString(),
      ...screen,
    });
  });
  /**
   * Records' collections: armor, ornaments, ghosts, ships, sparrows, and shaders. Shares the
   * Records screen's 5-minute profile pull.
   */
  app.get('/api/cosmetics', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { http, snap } = await ready(t);
    if (!current || !manifest) return c.json({ error: 'Load your inventory first.' }, 409);
    const key = `${current.membershipId}.${manifest.version}`;
    let hit = recordScreens.get(current.membershipId);
    if (!hit || hit.key !== key || c.req.query('refresh') || Date.now() - hit.at > 5 * 60_000) {
      const { Response: profile } = await getProfile(http, { membershipType: current.membershipType, destinyMembershipId: current.membershipId, components: [200, 700, 800, 900] as never });
      hit = { at: Date.now(), key, profile };
      recordScreens.set(current.membershipId, hit);
    }
    const p = hit.profile;
    // Cosmetics are account-wide, but a few sit in character collections; merge every character's.
    const collectibles = Object.assign({}, ...Object.values(p.characterCollectibles?.data ?? {}).map((x) => x.collectibles ?? {}), p.profileCollectibles?.data?.collectibles ?? {});
    // Ornaments mostly unlock through plug sets, which the inventory snapshot already holds.
    return c.json({ items: cosmetics(manifest, collectibles, snap.profile as never), fetchedAt: new Date(hit.at).toISOString() });
  });

  /** Tracks or untracks a triumph here (the game's own tracked triumph is separate). */
  app.post('/api/records/track', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { hash?: unknown; tracked?: unknown };
    const hash = Number(body.hash);
    if (!tracked.valid(hash)) return c.json({ error: 'Pick a triumph to track.' }, 400);
    return c.json({ tracked: await tracked.set(hash, body.tracked !== false) });
  });

  // Farming targets: god rolls you're missing, where they drop, and vendors selling them now.
  app.get('/api/farming', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { view } = await ready(t);
    const r = await community.rollup();
    const seen: Record<string, number> = {};
    for (const [h, w] of Object.entries(r?.weapons ?? {})) seen[h] = w.roles.reduce((n, x) => n + x.copies, 0);
    // Vendors are a bonus: without them the list still says where each weapon drops.
    let vendorError: string | undefined;
    const vendors = await vendorOffers(t, !!c.req.query('refresh')).catch((e: Error) => { vendorError = e.message; return undefined; });
    const targets = farmTargets({ manifest: manifest!, wishList: await deps.wishList(), items: view.items, vendors: vendors?.items, seen });
    return c.json({
      targets, vendorsAt: vendors?.fetchedAt, vendorError,
      community: r ? { builtAt: r.builtAt, samples: r.samples } : undefined,
      sourcesKnown: !!manifest!.sources,
    });
  });
  // Season tracker: pass rank, artifact, and ritual ranks from the last sync.
  app.get('/api/season', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { snap } = await ready(t);
    return c.json({ syncedAt: snap.syncedAt, ...seasonSummary(snap.profile, manifest!) });
  });
  app.get('/api/community/items/:hash', async (c) => {
    const hash = Number(c.req.param('hash'));
    if (!Number.isInteger(hash) || hash <= 0) return c.json({ error: 'Bad item hash.' }, 400);
    return c.json(await community.weapon(hash));
  });

  app.get('/api/chats', async (c) => c.json(await chats.list()));
  app.get('/api/chats/:id', async (c) => {
    const chat = await chats.get(c.req.param('id'));
    return chat ? c.json(chat) : c.json({ error: 'Chat not found.' }, 404);
  });
  app.put('/api/chats/:id', async (c) => {
    const id = c.req.param('id');
    if (!validChatId(id)) return c.json({ error: 'Bad chat id.' }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { turns?: ChatTurn[] };
    const turns = (body.turns ?? [])
      .filter((t) => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
      .map((t) => ({
        role: t.role, content: t.content,
        ...(t.role === 'assistant' && t.stopped === true ? { stopped: true } : {}),
        ...(Array.isArray(t.images) && t.images.length
          ? { images: t.images.filter((i) => typeof i?.id === 'string' && typeof i.mediaType === 'string').map((i) => ({ id: i.id, mediaType: i.mediaType })) }
          : {}),
      }));
    if (turns.length === 0) return c.json({ error: 'Nothing to save.' }, 400);
    const { turns: _, ...summary } = await chats.save(id, turns);
    return c.json(summary);
  });
  app.patch('/api/chats/:id', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { archived?: boolean };
    if (typeof body.archived !== 'boolean') return c.json({ error: 'Send { archived: true | false }.' }, 400);
    const chat = await chats.setArchived(c.req.param('id'), body.archived);
    if (!chat) return c.json({ error: 'Chat not found.' }, 404);
    const { turns, ...summary } = chat;
    return c.json({ ...summary, turnCount: turns.length });
  });
  app.delete('/api/chats/:id', async (c) => {
    await chats.remove(c.req.param('id'));
    return c.json({ ok: true });
  });

  // Images attached to chat messages: uploaded when attached, sent to the model by id with each question.
  app.post('/api/chat-images', async (c) => {
    const size = Number(c.req.header('Content-Length') ?? 0);
    if (size > MAX_IMAGE_BYTES) return c.json({ error: 'That image is too big (5 MB at most).' }, 413);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > MAX_IMAGE_BYTES) return c.json({ error: 'That image is too big (5 MB at most).' }, 413);
    const img = await chats.saveImage(bytes);
    return img ? c.json(img) : c.json({ error: 'Attach a PNG, JPEG, WebP, or GIF image.' }, 415);
  });
  app.get('/api/chat-images/:id', async (c) => {
    const hit = await chats.readImage(c.req.param('id'));
    if (!hit) return c.json({ error: 'Image not found.' }, 404);
    // Ids are never reused, so the browser can keep a copy.
    return c.body(new Uint8Array(hit.bytes), 200, {
      'Content-Type': hit.mediaType,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  // Moves one item to a character or the vault. The item's real owner comes from the server's own
  // copy, so an item shown in the collapsed vault still leaves the character that actually holds it.
  app.post('/api/move', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { instanceId?: string; to?: string };
    const { instanceId, to } = body;
    if (!instanceId || !to) return c.json({ error: 'Say which item and where it goes.' }, 400);
    const run = moveQueue.then(async () => {
      if (!current || !lastView) {
        setCurrent((await store.latestSnapshot()) ?? (await sync(t)));
        if (!manifest) await sync(t);
        await buildView(current!);
      }
      const snap = current!;
      snapVersion++; // the steps below edit it in place
      const item = lastView!.items.find((i) => i.instanceId === instanceId);
      if (!item) return { status: 404 as const, body: { error: 'That item isn\'t there anymore. Refresh and try again.' } };
      if (to !== 'vault' && !lastView!.characters.some((ch) => ch.id === to)) return { status: 400 as const, body: { error: 'Unknown destination.' } };
      if (item.equipped) return { status: 400 as const, body: { error: 'Equipped items can\'t be moved.' } };
      const http = createHttpClient(cfg.apiKey, t.accessToken);
      const base = { itemReferenceHash: item.itemHash, stackSize: 1, itemId: instanceId, membershipType: snap.membershipType };
      let error: string | undefined;
      for (const step of planMove(item, to)) {
        try {
          if (step.kind === 'pull') await pullFromPostmaster(http, { ...base, characterId: step.characterId });
          else await transferItem(http, { ...base, characterId: step.characterId, transferToVault: step.kind === 'toVault' });
        } catch (err) {
          error = friendlyMoveError(err);
          break;
        }
        applyStep(snap.profile, instanceId, step, manifest!);
        await new Promise((f) => setTimeout(f, 120));
      }
      await store.saveSnapshot(snap);
      // Rebuild once so the agent and the next page load see where the item really is now.
      const view = await buildView(snap);
      const moved = view.items.find((i) => i.instanceId === instanceId);
      return { status: error ? 409 as const : 200 as const, body: { error, item: moved, account: view.account } };
    });
    moveQueue = run.catch(() => {});
    const out = await run;
    return c.json(out.body, out.status);
  });

  // ── Equip, lock, and loadouts ──────────────────────────────

  /** Loads the snapshot, item tables, and view once, for actions on a cold server. */
  async function ready(t: Tokens) {
    if (!current || !lastView || !manifest) {
      setCurrent((await store.latestSnapshot()) ?? (await sync(t)));
      if (!manifest) await sync(t);
      await buildView(current!);
    }
    return { snap: current!, view: lastView!, http: createHttpClient(cfg.apiKey, t.accessToken) };
  }

  /** Runs `fn` after any action already in flight, so Bungie gets its pause and `current` one writer. */
  function queued<T>(fn: () => Promise<T>): Promise<T> {
    const run = moveQueue.then(fn);
    moveQueue = run.catch(() => {});
    return run;
  }

  const pause = (ms: number) => new Promise((f) => setTimeout(f, ms));
  /** Where each item is and whether it's worn or locked, to report only what an action changed. */
  const placeKey = (i: AppraisedItem) => `${i.owner}|${i.equipped}|${i.locked}|${i.location}`;

  /**
   * Carries out an equip plan step by step, recording each finished step in the snapshot, and stops
   * at the first failure. Returns every item whose place changed, so the app can patch them in.
   */
  async function runPlan(t: Tokens, plan: (view: NonNullable<typeof lastView>, account: View['account']) => EquipPlan) {
    return queued(async () => {
      const { snap, view, http } = await ready(t);
      const before = new Map(view.items.filter((i) => i.instanceId).map((i) => [i.instanceId!, placeKey(i)]));
      const { steps, skipped } = plan(view, viewCache!.view.account);
      snapVersion++; // the steps below edit it in place
      let error: string | undefined;
      const run = async (step: ActionStep) => {
        if (step.kind === 'equip') {
          if (step.instanceIds.length === 1) {
            await equipItem(http, { itemId: step.instanceIds[0]!, characterId: step.characterId, membershipType: snap.membershipType });
            applyEquip(snap.profile, step.characterId, step.instanceIds[0]!);
            return;
          }
          // Several at once: Bungie reports each item's own result.
          const { Response: r } = await equipItems(http, { itemIds: step.instanceIds, characterId: step.characterId, membershipType: snap.membershipType });
          for (const res of r.equipResults) {
            if (res.equipStatus === 1) applyEquip(snap.profile, step.characterId, res.itemInstanceId);
            else error ??= friendlyMoveError(new Error(`Bungie API error ${res.equipStatus}`));
          }
          return;
        }
        // Stacks (materials) have no instance: Bungie takes item id 0 and the stack size.
        const base = { itemReferenceHash: step.itemHash, stackSize: step.stackSize ?? 1, itemId: step.instanceId || '0', membershipType: snap.membershipType };
        if (step.kind === 'pull') await pullFromPostmaster(http, { ...base, characterId: step.characterId });
        else await transferItem(http, { ...base, characterId: step.characterId, transferToVault: step.kind === 'toVault' });
        if (step.instanceId) applyStep(snap.profile, step.instanceId, step, manifest!);
        else applyPullStack(snap.profile, step.characterId, step.itemHash, manifest!.items[step.itemHash]?.inventory?.bucketTypeHash);
      };
      let done = 0;
      for (const step of steps) {
        try { await run(step); } catch (err) { error = friendlyMoveError(err); break; }
        if (error) break;
        done++;
        await pause(120);
      }
      await store.saveSnapshot(snap);
      const next = await buildView(snap);
      const changed = next.items.filter((i) => i.instanceId && before.get(i.instanceId) !== placeKey(i));
      if (!error && steps.length === 0 && skipped.length) error = skipped[0]!.reason;
      // `steps` and `done` let a caller say what finished, e.g. "pulled 5, sent 2 to the vault".
      return { status: error ? 409 as const : 200 as const, body: { error, skipped, items: changed, account: next.account, steps, done } };
    });
  }

  // Equips one item on a character, bringing it over first when it's somewhere else.
  app.post('/api/equip', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    // One item (`instanceId`) or several at once (`instanceIds`, e.g. an optimizer result).
    const body = (await c.req.json().catch(() => ({}))) as { instanceId?: string; instanceIds?: unknown; characterId?: string };
    const ids = Array.isArray(body.instanceIds)
      ? body.instanceIds.filter((x): x is string => typeof x === 'string' && /^\d{1,20}$/.test(x)).slice(0, 12)
      : body.instanceId ? [body.instanceId] : [];
    const { characterId } = body;
    if (!ids.length || !characterId) return c.json({ error: 'Say which item and which character.' }, 400);
    const out = await runPlan(t, (view, account) => {
      if (!view.characters.some((ch) => ch.id === characterId)) return { steps: [], skipped: [{ instanceId: ids[0]!, reason: 'Unknown character.' }] };
      return planEquip(ids, characterId, view.items, view.characters, account);
    });
    return c.json(out.body, out.status);
  });

  // Collects a character's postmaster: pulls everything, sending spares to the vault when a slot is full.
  app.post('/api/postmaster/collect', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { characterId } = (await c.req.json().catch(() => ({}))) as { characterId?: string };
    if (!characterId) return c.json({ error: 'Say which character.' }, 400);
    const out = await runPlan(t, (view, account) => planCollectPostmaster(characterId, view.items, view.characters, account));
    const { steps, done, ...rest } = out.body;
    const finished = steps.slice(0, done);
    return c.json({
      ...rest,
      pulled: finished.filter((s) => s.kind === 'pull').length,
      toVault: finished.filter((s) => s.kind === 'toVault').length,
    }, out.status);
  });

  // Locks or unlocks an item in game.
  app.post('/api/lock', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { instanceId, locked } = (await c.req.json().catch(() => ({}))) as { instanceId?: string; locked?: boolean };
    if (!instanceId || typeof locked !== 'boolean') return c.json({ error: 'Say which item and whether to lock it.' }, 400);
    const out = await queued(async () => {
      const { snap, view, http } = await ready(t);
      const item = view.items.find((i) => i.instanceId === instanceId);
      if (!item) return { status: 404 as const, body: { error: 'That item isn\'t there anymore. Refresh and try again.' } };
      // Bungie wants a character even for vault items; any of yours works.
      const characterId = item.owner !== 'vault' ? item.owner : view.characters[0]?.id;
      if (!characterId) return { status: 400 as const, body: { error: 'No character found to act through.' } };
      try {
        await setItemLockState(http, { state: locked, itemId: instanceId, characterId, membershipType: snap.membershipType });
      } catch (err) {
        return { status: 409 as const, body: { error: friendlyMoveError(err), item } };
      }
      snapVersion++;
      applyLock(snap.profile, instanceId, locked);
      await store.saveSnapshot(snap);
      const next = await buildView(snap);
      return { status: 200 as const, body: { item: next.items.find((i) => i.instanceId === instanceId) } };
    });
    return c.json(out.body, out.status);
  });

  // ── Cleanup autopilot ──────────────────────────────────────
  // The API can't dismantle, so a "dismantle" decision queues the item; Pull brings the queue onto a
  // character, where the game lets you shard it. "Keep" locks it in game so it never comes back.
  const cleanupStore = createCleanupStore(store.dataDir);
  const buildStore = createBuildStore(store.dataDir);
  // Popular builds: armor that's best in slot for one stays out of the cleanup picks.
  app.get('/api/builds', async (c) => {
    const { builds, custom } = await buildStore.get();
    // Popular exotics from the community crawl that your list doesn't have yet.
    const usage = await community.buildUsage().catch(() => undefined);
    const suggestions = suggestBuilds(usage, builds);
    return c.json({ builds, custom, suggestions, community: usage ? { builtAt: usage.builtAt, samples: usage.samples } : undefined });
  });
  app.put('/api/builds', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { builds?: unknown; reset?: boolean };
    if (!body.reset && !Array.isArray(body.builds)) return c.json({ error: 'Send the builds list, or reset.' }, 400);
    const saved = await buildStore.set(body.reset ? null : cleanBuilds(body.builds) as PopularBuild[]);
    return c.json(saved);
  });
  let cleanupVersion = 0;
  /** Saved decisions, reconciled with what's in the inventory now (gone = dismantled). */
  async function cleanupNow(items: AppraisedItem[]) {
    const state = await cleanupStore.get();
    const next = reconcileCleanup(state, items);
    if (next !== state) { await cleanupStore.set(next); cleanupVersion++; }
    return next;
  }
  async function cleanupBody() {
    const view = viewCache!.view;
    const state = await cleanupNow(view.items);
    const r = await community.rollup();
    return {
      picks: openPicks(view.cleanup, state),
      queue: queuedItems(view.items, state),
      kept: Object.values(state.decisions).filter((d) => d.action === 'keep').length,
      cleared: state.cleared.slice(0, 20),
      clearedWeek: clearedSince(state, 7),
      community: r ? { builtAt: r.builtAt, samples: r.samples } : undefined,
      keeps: view.keeps,
      builds: (await buildStore.get()).builds.filter((b) => !b.off).length,
    };
  }
  app.get('/api/cleanup', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    await ready(t);
    return c.json(await cleanupBody());
  });
  // Dismantle (queue), keep (lock in game), or undo (forget; unlocks what Keep locked).
  app.post('/api/cleanup/decide', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { instanceIds?: unknown; action?: string };
    const ids = Array.isArray(body.instanceIds)
      ? [...new Set(body.instanceIds.filter((x): x is string => typeof x === 'string' && /^\d{1,20}$/.test(x)))].slice(0, 500)
      : [];
    const action = body.action as CleanupAction | 'undo';
    if (!ids.length || !['dismantle', 'keep', 'undo'].includes(action)) return c.json({ error: 'Say which items and what to do with them.' }, 400);
    const out = await queued(async () => {
      const { snap, view, http } = await ready(t);
      let state = await cleanupNow(view.items);
      const errors: string[] = [];
      let done = ids;
      // Keep and undo-a-keep change the lock in game; only the ones Bungie accepts are recorded.
      const lockFor = (id: string) => action === 'keep' ? true : action === 'undo' && state.decisions[id]?.action === 'keep' ? false : undefined;
      if (ids.some((id) => lockFor(id) !== undefined)) {
        done = [];
        for (const id of ids) {
          const lock = lockFor(id);
          const item = view.items.find((i) => i.instanceId === id);
          if (lock === undefined || !item || item.locked === lock) { done.push(id); continue; }
          const characterId = item.owner !== 'vault' ? item.owner : view.characters[0]?.id;
          try {
            if (!characterId) throw new Error('No character found to act through.');
            await setItemLockState(http, { state: lock, itemId: id, characterId, membershipType: snap.membershipType });
            applyLock(snap.profile, id, lock);
            snapVersion++;
            done.push(id);
          } catch (err) {
            errors.push(`${item.name}: ${friendlyMoveError(err)}`);
            if (/permission|slow down/i.test(errors.at(-1)!)) break; // the rest would fail the same way
          }
          await pause(120);
        }
        await store.saveSnapshot(snap);
        await buildView(snap);
      }
      state = decideCleanup(state, viewCache!.view.items, done, action);
      await cleanupStore.set(state);
      cleanupVersion++;
      return { status: errors.length && !done.length ? 409 as const : 200 as const, body: { error: errors[0], errors, ...(await cleanupBody()), items: viewCache!.view.items.filter((i) => done.includes(i.instanceId ?? '')) } };
    });
    return c.json(out.body, out.status);
  });
  // Brings queued vault items onto a character so they can be dismantled in game.
  app.post('/api/cleanup/pull', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const { characterId } = (await c.req.json().catch(() => ({}))) as { characterId?: string };
    if (!characterId) return c.json({ error: 'Say which character.' }, 400);
    const state = await cleanupStore.get();
    const out = await runPlan(t, (view) => {
      if (!view.characters.some((ch) => ch.id === characterId)) return { steps: [], skipped: [{ instanceId: '', reason: 'Unknown character.' }] };
      return planPull(queuedItems(view.items, state).map((i) => i.instanceId!), characterId, view.items, view.characters);
    });
    return c.json({ ...out.body, ...(await cleanupBody()) }, out.status);
  });

  // Triumvirate's own loadouts.
  const loadouts = createLoadoutStore(store.dataDir);
  // Loadouts saved before part banners existed get them filled in from the manifest on the way out.
  app.get('/api/loadouts', async (c) => {
    const list = await loadouts.list();
    return c.json(subclass ? list.map((l) => (l.subclass ? { ...l, subclass: withSubclassArt(l.subclass, subclass!) } : l)) : list);
  });
  app.post('/api/loadouts', async (c) => {
    const data = cleanLoadout(await c.req.json().catch(() => undefined));
    if (!data) return c.json({ error: 'A loadout needs a name, a class, and at least one item.' }, 400);
    return c.json(await loadouts.create(data), 201);
  });
  app.put('/api/loadouts/:id', async (c) => {
    const id = c.req.param('id');
    if (!validLoadoutId(id)) return c.json({ error: 'Bad loadout id.' }, 400);
    const data = cleanLoadout(await c.req.json().catch(() => undefined));
    if (!data) return c.json({ error: 'A loadout needs a name, a class, and at least one item.' }, 400);
    // The loadout editor doesn't know about mods yet: an item sent back without them keeps its saved ones.
    const before = await loadouts.get(id);
    const modsOf = new Map((before?.items ?? []).filter((i) => i.mods).map((i) => [i.instanceId, i.mods!]));
    data.items = data.items.map((i) => (i.mods || !modsOf.has(i.instanceId) ? i : { ...i, mods: modsOf.get(i.instanceId) }));
    // PUT replaces: anything left out (notes, subclass, artifact) is cleared.
    const saved = await loadouts.update(id, { notes: undefined, subclass: undefined, artifact: undefined, ...data });
    return saved ? c.json(saved) : c.json({ error: 'Loadout not found.' }, 404);
  });
  app.delete('/api/loadouts/:id', async (c) => {
    const id = c.req.param('id');
    if (!validLoadoutId(id)) return c.json({ error: 'Bad loadout id.' }, 400);
    await loadouts.remove(id);
    return c.json({ ok: true });
  });
  /**
   * Puts a saved loadout on a character: moves what's elsewhere and equips it all at once, then sets
   * its subclass setup and each item's mods. Stops after the gear when the gear fails.
   */
  async function applyLoadout(t: Tokens, loadout: SavedLoadout, characterId: string) {
    const out = await runPlan(t, (view, account) => {
      const ch = view.characters.find((x) => x.id === characterId);
      if (!ch) return { steps: [], skipped: [{ instanceId: '', reason: 'Unknown character.' }] };
      if (loadout.classType !== 3 && loadout.classType !== ch.classType) return { steps: [], skipped: [{ instanceId: '', reason: `This loadout is for another class, not a ${ch.className}.` }] };
      return planEquip(loadout.items.map((i) => i.instanceId), characterId, view.items, view.characters, account);
    });
    if (out.body.error) return out;
    const extra: { subclass?: unknown; mods?: unknown[] } = {};
    let error: string | undefined;
    const s = loadout.subclass;
    if (s && Object.keys(s.parts).length) {
      const first = (slot: string) => s.parts[slot]?.[0]?.name;
      const names = (slot: string) => s.parts[slot]?.map((p) => p.name);
      const r = await setSubclass(t, characterId, {
        element: s.element || undefined, super: first('supers'), grenade: first('grenades'), melee: first('melee'),
        classAbility: first('class_abilities'), movement: first('movement'), aspects: names('aspects'), fragments: names('fragments'),
      });
      extra.subclass = r.body;
      error ??= r.body.error;
    }
    for (const i of loadout.items.filter((x) => x.mods?.length)) {
      // A mod that won't go on is reported, never a reason to skip the rest.
      const r = await setMods(t, i.instanceId, i.mods!);
      (extra.mods ??= []).push(r.body);
      error ??= r.body.error;
    }
    return { status: out.status, body: { ...out.body, ...extra, error } };
  }
  app.post('/api/loadouts/:id/apply', async (c) => {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const loadout = await loadouts.get(c.req.param('id'));
    if (!loadout) return c.json({ error: 'Loadout not found.' }, 404);
    const { characterId } = (await c.req.json().catch(() => ({}))) as { characterId?: string };
    if (!characterId) return c.json({ error: 'Say which character.' }, 400);
    const out = await applyLoadout(t, loadout, characterId);
    return c.json(out.body, out.status);
  });

  // In-game loadout slots. Bungie does the work (it pulls from the vault too), and asks for a
  // second between these calls; afterwards the real state is pulled back, since mods change too.
  async function gameLoadoutAction(c: Context, act: (http: ReturnType<typeof createHttpClient>, body: { characterId: string; index: number; nameHash?: number; colorHash?: number; iconHash?: number }, membershipType: number) => Promise<unknown>) {
    const t = await validTokens();
    if (!t) return c.json({ signedIn: false }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { characterId?: string; index?: number; nameHash?: number; colorHash?: number; iconHash?: number };
    const index = Number(body.index);
    if (!body.characterId || !Number.isInteger(index) || index < 0 || index > 49) return c.json({ error: 'Say which character and which slot.' }, 400);
    const out = await queued(async () => {
      const { snap, view, http } = await ready(t);
      if (!view.characters.some((ch) => ch.id === body.characterId)) return { status: 400 as const, body: { error: 'Unknown character.' } };
      let error: string | undefined;
      try { await act(http, { ...body, characterId: body.characterId!, index }, snap.membershipType); } catch (err) { error = friendlyMoveError(err); }
      await pause(1000);
      // Pull the real state back from Bungie, so the app shows what actually happened.
      await sync(t);
      return { status: error ? 409 as const : 200 as const, body: { error } };
    });
    return c.json(out.body, out.status);
  }
  app.post('/api/game-loadouts/equip', (c) => gameLoadoutAction(c, (http, b, membershipType) =>
    equipLoadout(http, { loadoutIndex: b.index, characterId: b.characterId, membershipType })));
  // Saves what the character is wearing into a slot, with the chosen name, color, and icon.
  app.post('/api/game-loadouts/save', (c) => gameLoadoutAction(c, async (http, b, membershipType) => {
    const ids = { loadoutIndex: b.index, characterId: b.characterId, membershipType, colorHash: b.colorHash, iconHash: b.iconHash, nameHash: b.nameHash };
    await snapshotLoadout(http, ids);
    // Snapshot keeps the old look on some slots; set it explicitly when one was chosen.
    if (b.nameHash || b.colorHash || b.iconHash) { await pause(1000); await updateLoadoutIdentifiers(http, ids); }
  }));
  // Renames or recolors a slot without touching its gear.
  app.post('/api/game-loadouts/identify', (c) => gameLoadoutAction(c, (http, b, membershipType) =>
    updateLoadoutIdentifiers(http, { loadoutIndex: b.index, characterId: b.characterId, membershipType, colorHash: b.colorHash, iconHash: b.iconHash, nameHash: b.nameHash })));

  // Turns a raw snapshot into what the web app and the agent see: items with roll verdicts, plus cleanup picks.
  const drops = createDropsStore(store.dataDir);
  /** Items first seen in the last `days` days (1 to 31, default 7), newest first, from any device. */
  app.get('/api/drops', async (c) => {
    const days = Math.min(31, Math.max(1, Math.round(Number(c.req.query('days')) || 7)));
    const ledger = await drops.read();
    const since = new Date(Date.now() - days * 86_400_000);
    return c.json({ days, since: since.toISOString(), startedAt: ledger?.startedAt ?? null, drops: ledger ? recentDrops(ledger, since) : [] });
  });

  async function buildView(snap: Snapshot): Promise<View> {
    const list = await deps.wishList();
    // Community grades sharpen cleanup picks; a new nightly rollup means a new view.
    const r = await community.rollup();
    const { builds } = await buildStore.get();
    const key = `${snapVersion}.${manifest!.version}.${r?.builtAt ?? ''}.${buildStore.version}.${deps.wishLists?.version ?? 0}`;
    if (viewCache && viewCache.key === key && viewCache.list === list && lastView) return viewCache.view;
    const items: AppraisedItem[] = summarizeProfile(snap.profile, manifest!).map((i) =>
      i.itemType === 3 && i.perks
        ? { ...i, appraisal: appraise(i.itemHash, new Set(i.perks.flat().map((p) => p.name)), list, manifest!) }
        : i,
    );
    // Dates new arrivals for the activity stream. A failed write only costs a date, never the view.
    await drops.record(items.flatMap((i) => (i.instanceId ? [i.instanceId] : []))).catch((e) => console.error('Drop ledger failed:', e));
    const characters = summarizeCharacters(snap.profile, manifest!, snap.titles);
    const account = summarizeAccount(snap.profile, manifest!);
    const grades: GradeLookup = {};
    if (r) for (const i of items) if (i.itemType === 3 && i.perks && i.instanceId) grades[i.instanceId] = appraiseCommunity(manifest!, communityFor(manifest!, r.weapons, i.itemHash), i.itemHash, i.perks);
    // Armor picks respect armor sets and the popular builds list (see builds.ts).
    const sets = manifest!.itemSets ?? {};
    const cleanup = cleanupCandidates(items, grades, { builds, sets });
    const keeps = armorKeeps(items, { builds, sets });
    const hashById = new Map(items.filter((i) => i.instanceId).map((i) => [i.instanceId!, i.itemHash]));
    const gameLoadouts = summarizeGameLoadouts(snap.profile, manifest!, (id) => hashById.get(id));
    // Only the armor sets this account owns pieces of; the full list is mostly other people's gear.
    const owned = new Set(items.map((i) => i.setHash).filter(Boolean));
    const itemSets = Object.fromEntries(Object.entries(manifest!.itemSets ?? {}).filter(([h]) => owned.has(Number(h))));
    // The subclass index only changes with the manifest, so build it once per version.
    if (subclassFor !== manifest!.version) {
      subclass = buildSubclassIndex(manifest!);
      subclassFor = manifest!.version;
    }
    lastView = { displayName: snap.displayName, characters, items, cleanup, subclass, itemSets, community: agentCommunity, actions: agentActions };
    const view = { characters, account, items, cleanup, keeps, gameLoadouts, loadoutStyles: manifest!.loadoutStyles, itemSets, modes: manifest!.modes };
    viewCache = { key, list, view };
    return view;
  }

  // ── Daily digest ───────────────────────────────────────────
  const digests = createDigestStore(store.dataDir);
  let digestRun: Promise<Digest> | undefined;
  /** Syncs from Bungie, grades what's new since the last digest, checks vendors, and saves today's. */
  function runDigest(): Promise<Digest> {
    digestRun ??= (async () => {
      const t = await validTokens();
      if (!t) throw new Error('Sign in again to build the digest.');
      const snap = await queued(() => sync(t));
      setCurrent(snap);
      const view = await buildView(snap);
      const date = localDate();
      const r = await community.rollup();
      const grades: Record<string, ReturnType<typeof appraiseCommunity>> = {};
      for (const i of view.items) if (i.itemType === 3 && i.perks && i.instanceId) grades[i.instanceId] = appraiseCommunity(manifest!, communityFor(manifest!, r?.weapons, i.itemHash), i.itemHash, i.perks);
      // Vendors are a bonus: a Bungie hiccup there shouldn't cost the whole digest.
      const vendors = await vendorOffers(t, true).catch((e) => { console.error('Digest vendors failed:', e); return undefined; });
      const digest = buildDigest({
        date, items: view.items, prevSeen: (await digests.before(date))?.seen ?? (await digests.get(date))?.seen, grades, vendors,
        cleanup: openPicks(view.cleanup, await cleanupNow(view.items)), vault: view.account.vault,
        crawl: r ? { builtAt: r.builtAt, samples: r.samples } : undefined,
      });
      if (deps.anthropic) {
        try {
          const msg = await deps.anthropic.messages.create({
            model: 'claude-haiku-5-5',
            max_tokens: 400,
            system: 'You write the opening of a Destiny 2 player\'s daily gear digest. Two to four short, plain sentences. Lead with the single most useful thing to do today. Only mention items and numbers from the facts. No greeting, no headings, no lists.',
            messages: [{ role: 'user', content: digestFacts(digest) }],
          });
          const text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('').trim();
          if (text) digest.lede = text;
        } catch (e) { console.error('Digest lede failed:', e); }
      }
      await digests.save(digest);
      return digest;
    })().finally(() => { digestRun = undefined; });
    return digestRun;
  }
  /** What the app needs: the digest without the long list of seen ids. */
  const publicDigest = ({ seen: _seen, ...d }: Digest) => d;
  app.get('/api/digest', async (c) => {
    const date = c.req.query('date');
    if (date && !validDigestDate(date)) return c.json({ error: 'Bad date.' }, 400);
    const d = date ? await digests.get(date) : await digests.latest();
    return c.json({ digest: d ? publicDigest(d) : null, dates: await digests.dates(), building: !!digestRun });
  });
  app.post('/api/digest/run', async (c) => {
    try { return c.json({ digest: publicDigest(await runDigest()), dates: await digests.dates() }); }
    catch (e) { return c.json({ error: e instanceof Error ? e.message : String(e) }, 409); }
  });
  // ── Morning alert (Web Push) ───────────────────────────────
  // Only the scheduled build alerts: when you tap "Build today" you're already looking at it.
  async function notifyDigest(d: Digest) {
    if (!deps.push) return;
    const r = await deps.push.notify({ ...digestNotice(d), tag: 'digest', url: '/?open=digest' });
    if (r.sent || r.removed || r.failed) console.log(`Digest alert: sent ${r.sent}, removed ${r.removed}, failed ${r.failed}.`);
  }
  app.get('/api/push', async (c) => {
    if (!deps.push) return c.json({ enabled: false });
    const endpoint = c.req.query('endpoint');
    return c.json({
      enabled: true,
      publicKey: await deps.push.publicKey(),
      subscribed: endpoint ? await deps.push.has(endpoint) : false,
      devices: await deps.push.count(),
      digestHour: deps.digestHour ?? null,
    });
  });
  app.post('/api/push/subscribe', async (c) => {
    if (!deps.push) return c.json({ error: 'Alerts are off on this server.' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { subscription?: unknown; device?: unknown };
    if (!deps.push.validSubscription(body.subscription)) return c.json({ error: 'That isn\'t a push subscription.' }, 400);
    await deps.push.add(body.subscription, typeof body.device === 'string' ? body.device : undefined);
    return c.json({ ok: true });
  });
  app.post('/api/push/unsubscribe', async (c) => {
    if (!deps.push) return c.json({ ok: true });
    const { endpoint } = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown };
    if (typeof endpoint !== 'string') return c.json({ error: 'Missing endpoint.' }, 400);
    await deps.push.remove(endpoint);
    return c.json({ ok: true });
  });
  /** Sends a sample alert to this device only, built from the latest digest when there is one. */
  app.post('/api/push/test', async (c) => {
    if (!deps.push) return c.json({ error: 'Alerts are off on this server.' }, 404);
    const { endpoint } = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown };
    if (typeof endpoint !== 'string' || !(await deps.push.has(endpoint))) return c.json({ error: 'Turn alerts on for this device first.' }, 400);
    const d = await digests.latest();
    const msg = d ? digestNotice(d) : { title: 'Alerts are on', body: 'You\'ll get one here each morning when the digest is ready.' };
    const r = await deps.push.notify({ ...msg, tag: 'digest', url: '/?open=digest' }, endpoint);
    if (!r.sent) return c.json({ error: r.removed ? 'This device stopped accepting alerts. Turn them off and on again.' : 'The push service didn\'t take it. Try again in a minute.' }, 502);
    return c.json({ ok: true });
  });

  // ── Watch list ─────────────────────────────────────────────
  // Weapons you want a certain roll of. A check looks at vendors and at what you own, and alerts
  // once for each new match: a vendor selling it, or a copy that dropped since you added the watch.
  const watch = createWatchStore(store.dataDir);
  let watchRun: Promise<{ state: WatchState; fresh: number }> | undefined;
  const publicWatch = (s: WatchState) => ({ entries: s.entries, hits: s.hits, checkedAt: s.checkedAt ?? null, everyMinutes: deps.watchMinutes ?? null, alerts: !!deps.push });
  function runWatch(): Promise<{ state: WatchState; fresh: number }> {
    watchRun ??= (async () => {
      const t = await validTokens();
      if (!t) throw new Error('Sign in again to check your watch list.');
      const entries = (await watch.read()).entries;
      const snap = await queued(() => sync(t));
      setCurrent(snap);
      const view = await buildView(snap);
      const watched = new Set(entries.map((e) => e.itemHash));
      const r = await community.rollup();
      const owned = view.items.filter((i) => watched.has(i.itemHash) && i.instanceId);
      const grades: Record<string, ReturnType<typeof appraiseCommunity>> = {};
      for (const i of owned) if (i.perks) grades[i.instanceId!] = appraiseCommunity(manifest!, communityFor(manifest!, r?.weapons, i.itemHash), i.itemHash, i.perks);
      // A vendor hiccup still lets drops count.
      const vendors = entries.length ? await vendorOffers(t, true).catch((e) => { console.error('Watch vendors failed:', e); return undefined; }) : undefined;
      const { state, fresh } = await watch.update((s) => {
        const hits = findWatchHits(s.entries, { vendors, owned: { items: owned, grades }, now: new Date() });
        const out = applyWatchCheck(s, hits);
        return { state: out.state, result: out };
      });
      const notice = watchNotice(fresh);
      if (notice && deps.push) {
        const sent = await deps.push.notify({ ...notice, tag: 'watch', url: '/?open=watch' });
        console.log(`Watch alert (${fresh.length} new): sent ${sent.sent}, removed ${sent.removed}, failed ${sent.failed}.`);
      }
      return { state, fresh: fresh.length };
    })().finally(() => { watchRun = undefined; });
    return watchRun;
  }
  app.get('/api/watch', async (c) => c.json(publicWatch(await watch.read())));
  /** Adds a watch, or replaces the one for the same weapon. Body: { itemHash, perks: string[][], minGrade? }. */
  app.post('/api/watch', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { itemHash?: unknown; perks?: unknown; minGrade?: unknown };
    const itemHash = Number(body.itemHash);
    if (!manifest) return c.json({ error: 'Item data is still loading. Try again in a moment.' }, 503);
    const def = manifest?.items[itemHash];
    if (!def || def.itemType !== 3) return c.json({ error: 'That isn\'t a weapon.' }, 400);
    const minGrade = GRADES.includes(body.minGrade as Grade) ? (body.minGrade as Grade) : undefined;
    const perks = cleanWantedPerks(body.perks);
    const state = await watch.update((s) => {
      const old = s.entries.find((e) => e.itemHash === itemHash);
      const base = old ? forgetWatch(s, old.id) : s;
      const entry = {
        id: old?.id ?? `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        itemHash, name: def.displayProperties.name, icon: bungieUrl(def.displayProperties.icon), type: def.itemTypeDisplayName,
        perks, ...(minGrade ? { minGrade } : {}), createdAt: old?.createdAt ?? new Date().toISOString(),
      };
      const entries = old ? base.entries.map((e) => (e.id === old.id ? entry : e)) : [...base.entries, entry];
      const next = { ...base, entries };
      return { state: next, result: next };
    });
    return c.json(publicWatch(state));
  });
  app.delete('/api/watch/:id', async (c) => {
    const id = c.req.param('id');
    const state = await watch.update((s) => {
      const next = { ...forgetWatch(s, id), entries: s.entries.filter((e) => e.id !== id) };
      return { state: next, result: next };
    });
    return c.json(publicWatch(state));
  });
  app.post('/api/watch/check', async (c) => {
    try {
      const { state, fresh } = await runWatch();
      return c.json({ ...publicWatch(state), fresh });
    } catch (e) { return c.json({ error: e instanceof Error ? e.message : String(e) }, 409); }
  });
  if (deps.watchMinutes) {
    const every = Math.max(15, deps.watchMinutes) * 60_000;
    const t = setInterval(() => {
      void watch.read().then((s) => {
        if (!s.entries.length || watchRun || digestRun) return;
        if (s.checkedAt && Date.now() - Date.parse(s.checkedAt) < every - 60_000) return;
        runWatch().catch((e) => console.error('Watch check failed:', e instanceof Error ? e.message : e));
      });
    }, 5 * 60_000);
    t.unref();
  }

  if (deps.digestHour !== undefined) {
    const hour = deps.digestHour;
    const t = setInterval(() => {
      const now = new Date();
      if (now.getHours() !== hour || digestRun) return;
      void digests.get(localDate(now)).then((done) => {
        if (!done) runDigest().then(notifyDigest).catch((e) => console.error('Daily digest failed:', e));
      });
    }, 5 * 60_000);
    t.unref();
  }

  // ── Settings: wish list sources, server status, backup ─────
  /** Wish list changes regrade everything, so the vendor pull (graded with the old list) is dropped too. */
  const wishListsChanged = () => { vendorCache = undefined; };
  const noLists = (c: Context) => c.json({ error: 'Wish list settings aren\'t available on this server.' }, 501);
  app.get('/api/settings/wishlists', async (c) => (deps.wishLists ? c.json({ sources: await deps.wishLists.info() }) : noLists(c)));
  app.post('/api/settings/wishlists', async (c) => {
    if (!deps.wishLists) return noLists(c);
    const b = (await c.req.json().catch(() => ({}))) as { url?: unknown; name?: unknown };
    try {
      const sources = await deps.wishLists.add(String(b.url ?? '').trim(), typeof b.name === 'string' ? b.name : undefined);
      wishListsChanged();
      return c.json({ sources });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.post('/api/settings/wishlists/refresh', async (c) => {
    if (!deps.wishLists) return noLists(c);
    const sources = await deps.wishLists.refresh();
    wishListsChanged();
    return c.json({ sources });
  });
  app.patch('/api/settings/wishlists/:id', async (c) => {
    if (!deps.wishLists) return noLists(c);
    const b = (await c.req.json().catch(() => ({}))) as { enabled?: unknown };
    try {
      const sources = await deps.wishLists.setEnabled(c.req.param('id'), !!b.enabled);
      if (!sources) return c.json({ error: 'No such wish list.' }, 404);
      wishListsChanged();
      return c.json({ sources });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.delete('/api/settings/wishlists/:id', async (c) => {
    if (!deps.wishLists) return noLists(c);
    try {
      const sources = await deps.wishLists.remove(c.req.param('id'));
      if (!sources) return c.json({ error: 'No such wish list.' }, 404);
      wishListsChanged();
      return c.json({ sources });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });

  // What the server has been doing, so "did last night's crawl run?" needs no ssh.
  app.get('/api/status', async (c) => {
    const [crawl, digest, rollup, watchState, lists] = await Promise.all([
      community.status(), digests.latest(), community.rollup(), watch.read(), deps.wishLists?.info(),
    ]);
    return c.json({
      now: new Date().toISOString(),
      syncedAt: current?.syncedAt ?? null,
      manifestVersion: manifest?.version ?? null,
      crawl: {
        hour: deps.communityCrawlHour ?? null,
        running: crawl.running,
        startedAt: crawl.startedAt ?? null,
        lastRun: crawl.lastRun ?? null,
        rollupBuiltAt: rollup?.builtAt ?? null,
        samples: rollup?.samples ?? 0,
      },
      digest: { hour: deps.digestHour ?? null, latest: digest ? { date: digest.date, builtAt: digest.builtAt } : null },
      watch: { everyMinutes: deps.watchMinutes ?? null, entries: watchState.entries.length, checkedAt: watchState.checkedAt ?? null },
      alerts: !!deps.push,
      agent: !!deps.anthropic,
      wishLists: lists ?? null,
    });
  });

  // One file with everything you'd hate to lose: loadouts, builds, cleanup decisions, the watch
  // list, tracked triumphs, and wish list sources. Never tokens, snapshots, or caches. The web app adds its own prefs.
  app.get('/api/backup', async (c) => {
    const [saved, builds, cleanup, watchState, lists, trackedRecords] = await Promise.all([
      loadouts.list(), buildStore.get(), cleanupStore.get(), watch.read(), deps.wishLists?.sources(), tracked.read(),
    ]);
    c.header('Cache-Control', 'no-store');
    return c.json({
      app: 'triumvirate', kind: 'backup', version: 1, exportedAt: new Date().toISOString(),
      data: {
        loadouts: saved,
        ...(builds.custom ? { builds: builds.builds } : {}),
        cleanup,
        watch: { entries: watchState.entries },
        ...(lists ? { wishLists: lists } : {}),
        trackedRecords,
      },
    });
  });
  /** Restores a backup. Each part is optional and replaces what's there; anything malformed is skipped. */
  app.post('/api/backup', async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as { app?: unknown; kind?: unknown; data?: Record<string, unknown> } | undefined;
    if (!body || body.app !== 'triumvirate' || body.kind !== 'backup' || typeof body.data !== 'object' || !body.data) {
      return c.json({ error: 'That isn\'t a Triumvirate backup file.' }, 400);
    }
    const d = body.data;
    const restored: string[] = [];
    if (Array.isArray(d.loadouts)) {
      const ok = (d.loadouts as SavedLoadout[]).filter((l) => l && validLoadoutId(l.id) && typeof l.name === 'string' && Array.isArray(l.items));
      await loadouts.replace(ok);
      restored.push(`${ok.length} loadout${ok.length === 1 ? '' : 's'}`);
    }
    if (Array.isArray(d.builds)) {
      const next = await buildStore.set(d.builds as PopularBuild[]);
      restored.push(`${next.builds.length} build${next.builds.length === 1 ? '' : 's'}`);
    }
    const cl = d.cleanup as Partial<CleanupState> | undefined;
    if (cl && typeof cl === 'object' && cl.decisions && typeof cl.decisions === 'object') {
      await cleanupStore.set({ decisions: cl.decisions, cleared: Array.isArray(cl.cleared) ? cl.cleared : [] });
      cleanupVersion++;
      restored.push('cleanup decisions');
    }
    const w = d.watch as { entries?: unknown } | undefined;
    if (w && Array.isArray(w.entries)) {
      const entries = (w.entries as WatchEntry[]).filter((e) => e && typeof e.id === 'string' && Number.isFinite(Number(e.itemHash)) && typeof e.name === 'string')
        .map((e) => ({ ...e, itemHash: Number(e.itemHash), perks: cleanWantedPerks(e.perks) }));
      await watch.update((s) => ({ state: { ...s, entries }, result: undefined }));
      restored.push(`${entries.length} watched weapon${entries.length === 1 ? '' : 's'}`);
    }
    if (Array.isArray(d.trackedRecords)) {
      const list = await tracked.replace(d.trackedRecords);
      // An empty list still replaces what's here, but isn't worth announcing.
      if (list.length) restored.push(`${list.length} tracked triumph${list.length === 1 ? '' : 's'}`);
    }
    if (Array.isArray(d.wishLists) && deps.wishLists) {
      await deps.wishLists.restore(d.wishLists as never);
      wishListsChanged();
      restored.push('wish list sources');
    }
    return c.json({ restored });
  });

  // `kind` tells the app which screen to show: Bungie's maintenance page, or a plain error.
  app.onError((err, c) => {
    console.error(err);
    if (bungieIsDown(err)) return c.json({ error: 'Bungie is down for maintenance.', kind: 'bungie-down' }, 503);
    return c.json({ error: err.message, kind: 'server' }, 500);
  });

  return app;
}

/** Turns Bungie's action errors into a sentence that says what to do. */
export function friendlyMoveError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const code = Number(/Bungie API error (\d+)/.exec(msg)?.[1]);
  if (code === 2108) return 'Your Bungie app needs the "Move or equip Destiny gear" permission. Turn it on at bungie.net/en/Application, then sign out and sign back in here.';
  if (code === 1642) return 'There\'s no room there.';
  if (code === 1623) return 'Bungie can\'t find that item where we expected. Refresh and try again.';
  if (code === 1660 || code === 1673) return 'Bungie won\'t let this item move.';
  if (code === 1663) return 'Bungie won\'t allow that right now. Try again from orbit or a social space.';
  if (code === 1634 || code === 1671 || code === 1655) return 'Equipping only works in orbit, in a social space, or while you\'re offline.';
  if (code === 1641) return 'You already have an exotic of that kind equipped.';
  if (code === 1640) return 'That item can\'t be equipped.';
  if (code === 1638 || code === 1639) return 'That character can\'t use this item yet.';
  if (code === 1656) return 'That item is equipped, so it can\'t do that right now.';
  if (code === 31 || code === 36) return 'Bungie asked us to slow down. Wait a moment and try again.';
  return msg;
}

/** Bungie's errors for a subclass or mod change, worded for people. */
export function friendlyPlugError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /Bungie API error (\d+): ([\s\S]*)/.exec(msg);
  const code = Number(m?.[1]);
  if (code === 1634 || code === 1671 || code === 1655 || code === 1663) return 'Subclass and mod changes only work in orbit, in a social space, or while you\'re offline.';
  if (code === 2108 || code === 31 || code === 36 || code === 1623) return friendlyMoveError(err);
  if (!m) return msg;
  return `Bungie refused it: ${m[2]!.trim() || 'no reason given'} (error ${code}).`;
}

/** Bungie's errors for a perk swap, worded for people; unknown codes keep Bungie's own message. */
export function friendlyPerkError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /Bungie API error (\d+): ([\s\S]*)/.exec(msg);
  const code = Number(m?.[1]);
  if (code === 2108 || code === 31 || code === 36 || code === 1623) return friendlyMoveError(err);
  if (!m) return `The perk change didn't go through: ${msg}`;
  return `Bungie refused the perk change: ${m[2]!.trim() || 'no reason given'} (error ${code}).`;
}

interface View {
  characters: ReturnType<typeof summarizeCharacters>;
  account: ReturnType<typeof summarizeAccount>;
  items: AppraisedItem[];
  cleanup: ReturnType<typeof cleanupCandidates>;
  /** Armor kept on purpose because of sets and builds, with why. */
  keeps: ReturnType<typeof armorKeeps>;
  gameLoadouts: ReturnType<typeof summarizeGameLoadouts>;
  loadoutStyles: ManifestTables['loadoutStyles'];
  itemSets: NonNullable<ManifestTables['itemSets']>;
}

/**
 * Character progressions hold every faction, milestone, and quest, but the app only reads the
 * seasonal artifact, so the rest is dropped before a snapshot is saved (it would triple its size).
 */
export function trimProgressions(profile: DestinyProfileResponse, keep: Set<number> = new Set()) {
  const data = profile.characterProgressions?.data as Record<string, { seasonalArtifact?: unknown; progressions?: Record<string, unknown> }> | undefined;
  if (!data) return;
  for (const [id, p] of Object.entries(data)) {
    // The season tracker's ranks and season pass are a handful of entries out of hundreds.
    const progressions = Object.fromEntries(Object.entries(p.progressions ?? {}).filter(([h]) => keep.has(Number(h))));
    data[id] = { seasonalArtifact: p.seasonalArtifact, ...(Object.keys(progressions).length ? { progressions } : {}) } as never;
  }
}

/** Bungie stamps when it built each part of a profile; matching stamps mean nothing changed. */
export function sameProfile(a: DestinyProfileResponse, b: DestinyProfileResponse): boolean {
  return !!a.responseMintedTimestamp && a.responseMintedTimestamp === b.responseMintedTimestamp
    && a.secondaryComponentsMintedTimestamp === b.secondaryComponentsMintedTimestamp;
}
