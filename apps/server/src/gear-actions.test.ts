// Subclass setups, mods, and full loadouts through the real routes, against a fake Bungie that
// records every equip and plug insert. Shapes follow a real Warlock profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, friendlyPlugError } from './app.ts';
import { createStore } from './store.ts';

const SUBCLASS = 3284755031;
const HELMET = 3448274439;
const plug = (name: string, cat: string) => ({ name, cat });
const PLUGS: Record<number, { name: string; cat: string }> = {
  2: plug('Nova Bomb: Cataclysm', 'warlock.prism.supers'),
  1: plug('Song of Flame', 'warlock.prism.supers'),
  4: plug('Storm Grenade', 'warlock.prism.grenades'),
  10: plug('Bleak Watcher', 'warlock.prism.aspects'),
  11: plug('Feed the Void', 'warlock.prism.aspects'),
  12: plug("Weaver's Call", 'warlock.prism.aspects'),
  20: plug('Facet of Dominance', 'shared.prism.fragments'),
  29: plug('Empty Fragment Socket', 'shared.prism.fragments'),
  30: plug('Nova Bomb: Cataclysm', 'warlock.void.supers'),
  31: plug('Vortex Grenade', 'shared.void.grenades'),
  32: plug('Echo of Harvest', 'shared.void.fragments'),
  33: plug('Echo of Remnants', 'shared.void.fragments'),
  39: plug('Empty Fragment Socket', 'shared.void.fragments'),
  50: plug('Weapons Mod', 'enhancements.v2_general'),
  51: plug('Grenade Mod', 'enhancements.v2_general'),
  52: plug('Ashes to Assets', 'enhancements.v2_head'),
  53: plug('Heavy Ammo Finder', 'enhancements.v2_head'),
  59: plug('Empty Mod Socket', 'enhancements.v2_head'),
};
const dp = (name: string) => ({ displayProperties: { name, description: '', icon: '/i.png', hasIcon: true } });
const lite: Record<string, unknown> = {
  900: { ...dp('Prismatic Warlock'), itemType: 16, classType: 2, inventory: { bucketTypeHash: SUBCLASS, tierTypeName: 'Basic' } },
  901: { ...dp('Voidwalker'), itemType: 16, classType: 2, inventory: { bucketTypeHash: SUBCLASS, tierTypeName: 'Basic' } },
  700: { ...dp('Hood of Tests'), itemType: 2, itemTypeDisplayName: 'Helmet', classType: 2, inventory: { bucketTypeHash: HELMET, tierTypeName: 'Legendary' } },
  ...Object.fromEntries(Object.entries(PLUGS).map(([h, p]) => [h, { ...dp(p.name), itemType: 19, classType: 3, inventory: { bucketTypeHash: 0 } }])),
};
const full = Object.fromEntries(Object.entries(PLUGS).map(([h, p]) => [h, { ...dp(p.name), itemType: 19, plug: { plugCategoryIdentifier: p.cat } }]));
const buckets = { [SUBCLASS]: { displayProperties: { name: 'Subclass' }, category: 3 }, [HELMET]: { displayProperties: { name: 'Helmet' }, category: 3 } };

const sockets = (...hashes: number[]) => ({ sockets: hashes.map((h) => ({ plugHash: h, isEnabled: true, isVisible: true })) });
function profile() {
  return {
    responseMintedTimestamp: 't', secondaryComponentsMintedTimestamp: 's',
    profileInventory: { data: { items: [] } },
    characters: { data: { w: { characterId: 'w', classType: 2, light: 400, dateLastPlayed: '2026-12-01T00:00:00Z', stats: {} } } },
    characterEquipment: { data: { w: { items: [
      { itemHash: 900, itemInstanceId: '1002', bucketHash: SUBCLASS, location: 1, transferStatus: 2 },
      { itemHash: 700, itemInstanceId: '1001', bucketHash: HELMET, location: 1, transferStatus: 1 },
    ] } } },
    characterInventories: { data: { w: { items: [{ itemHash: 901, itemInstanceId: '1003', bucketHash: SUBCLASS, location: 1, transferStatus: 2 }] } } },
    itemComponents: {
      instances: { data: { '1001': { primaryStat: { value: 400 }, isEquipped: true, canEquip: true } } },
      sockets: { data: {
        // class ability, jump, super, melee, grenade, aspects x2, fragments
        '1002': sockets(0, 0, 1, 0, 4, 10, 11, 20, 29),
        '1003': sockets(0, 0, 30, 0, 31, 33, 33, 32, 39),
        '1001': sockets(50, 52, 52, 59),
      } },
    },
  };
}

function fakeBungie(opts: { refuse?: number } = {}) {
  const calls: { path: string; body: Record<string, any> }[] = [];
  const ok = (body: unknown) => new Response(JSON.stringify({ ErrorCode: 1, ErrorStatus: 'Success', Message: 'Ok', Response: body }));
  const fake = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('GetMembershipsForCurrentUser')) return ok({ destinyMemberships: [{ membershipType: 3, membershipId: '42', displayName: 'G', bungieGlobalDisplayName: 'G' }] });
    if (url.includes('/Destiny2/Manifest/')) {
      const tables = ['InventoryItemLite', 'InventoryBucket', 'Stat', 'DamageType', 'StatGroup', 'Objective', 'InventoryItem', 'BreakerType', 'PlugSet']
        .map((t) => `Destiny${t}Definition`);
      return ok({ version: 'v1', jsonWorldComponentContentPaths: { en: Object.fromEntries(tables.map((t) => [t, `/m/${t}.json`])) } });
    }
    if (url.includes('/m/DestinyInventoryItemLiteDefinition')) return new Response(JSON.stringify(lite));
    if (url.includes('/m/DestinyInventoryItemDefinition')) return new Response(JSON.stringify(full));
    if (url.includes('/m/DestinyInventoryBucketDefinition')) return new Response(JSON.stringify(buckets));
    if (url.includes('/m/')) return new Response('{}');
    if (url.includes('/Profile/42/')) return ok(profile());
    if (url.includes('/Actions/')) {
      const path = url.split('/Actions/')[1]!.replace(/\/$/, '');
      const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}')));
      calls.push({ path, body });
      if (opts.refuse && path.endsWith('InsertSocketPlugFree') && body.plug.plugItemHash === opts.refuse) {
        return new Response(JSON.stringify({ ErrorCode: 1634, ErrorStatus: 'DestinyCannotPerformActionAtThisLocation', Message: 'Not here' }));
      }
      return ok(path.endsWith('EquipItems') ? { equipResults: body.itemIds.map((id: string) => ({ itemInstanceId: id, equipStatus: 1 })) } : 0);
    }
    throw new Error(`unexpected ${url}`);
  };
  return { calls, fake };
}

async function setup(opts?: { refuse?: number }) {
  const store = createStore(await mkdtemp(join(tmpdir(), 'tri-gear-')));
  const far = Date.now() + 3_600_000;
  await store.writeTokens({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: far, refreshExpiresAt: far, bungieMembershipId: '1' });
  const bungie = fakeBungie(opts);
  const app = createApp({ apiKey: 'k', clientId: '1', clientSecret: 's' }, store, { wishList: async () => new Map() });
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  return { app, post, calls: bungie.calls, fake: bungie.fake };
}

/** Runs `fn` with the fake Bungie in place of fetch. */
async function withFake<T>(fake: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const inserts = (calls: { path: string; body: Record<string, any> }[]) =>
  calls.filter((c) => c.path.endsWith('InsertSocketPlugFree')).map((c) => [c.body.itemId, c.body.plug.socketIndex, c.body.plug.plugItemHash]);

test('subclass: switches element, then inserts only what changed, clearing before filling', async () => {
  const s = await setup();
  await withFake(s.fake as typeof fetch, async () => {
    await s.app.request('/api/inventory');
    const r = await s.post('/api/subclass', { characterId: 'w', element: 'Void', fragments: ['Echo of Harvest'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.subclass, 'Voidwalker');
    assert.equal(r.body.equipped, true);
    assert.deepEqual(s.calls[0], { path: 'Items/EquipItem', body: { itemId: '1003', characterId: 'w', membershipType: 3 } });
    // Echo of Harvest stays in socket 7; both Remnants go back to empty.
    assert.deepEqual(inserts(s.calls), [['1003', 5, 39], ['1003', 6, 39]]);
    assert.deepEqual(r.body.changed, ['removed Echo of Remnants', 'removed Echo of Remnants']);
    assert.deepEqual(r.body.setup.fragments, ['Echo of Harvest']);
  });
});

test('subclass: a refused insert is reported in plain words, and an orbit error stops the rest', async () => {
  const s = await setup({ refuse: 2 });
  await withFake(s.fake as typeof fetch, async () => {
    await s.app.request('/api/inventory');
    const r = await s.post('/api/subclass', { characterId: 'w', super: 'Nova Bomb Cataclysm', aspects: ['Feed the Void', "Weaver's Call"] });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /orbit, in a social space/);
    // The super was refused for location, so the aspect after it isn't tried at all.
    assert.deepEqual(inserts(s.calls), [['1002', 2, 2]]);
    assert.deepEqual(r.body.failed.map((f: { part: string }) => f.part), ['Nova Bomb: Cataclysm', "Weaver's Call"]);
  });
  assert.match(friendlyPlugError(new Error('Bungie API error 1671: x')), /orbit/);
  assert.match(friendlyPlugError(new Error('Bungie API error 1679: Not enough energy')), /Bungie refused it: Not enough energy \(error 1679\)/);
});

test('mods: sets the full list on an armor piece', async () => {
  const s = await setup();
  await withFake(s.fake as typeof fetch, async () => {
    await s.app.request('/api/inventory');
    const r = await s.post('/api/mods', { instanceId: '1001', mods: ['Grenade Mod', 'Heavy Ammo Finder', 'Ashes to Assets'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // One Ashes to Assets stays; the second goes to Heavy Ammo Finder; the general socket takes Grenade Mod.
    assert.deepEqual(inserts(s.calls), [['1001', 0, 51], ['1001', 2, 53]]);
    assert.deepEqual(r.body.mods, ['Grenade Mod', 'Ashes to Assets', 'Heavy Ammo Finder']);
  });
});

test('saved loadouts apply their subclass setup and mods after the gear', async () => {
  const s = await setup();
  await withFake(s.fake as typeof fetch, async () => {
    await s.app.request('/api/inventory');
    const created = await s.post('/api/loadouts', {
      name: 'Void test', classType: 2,
      items: [{ instanceId: '1001', itemHash: 700, bucketHash: HELMET, mods: ['Grenade Mod'] }],
      subclass: { name: 'Voidwalker', element: 'Void', parts: { fragments: [{ name: 'Echo of Harvest' }, { name: 'Echo of Remnants' }] } },
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.items[0].mods, ['Grenade Mod']);
    const r = await s.post(`/api/loadouts/${created.body.id}/apply`, { characterId: 'w' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.subclass.subclass, 'Voidwalker');
    // Void equipped and its extra Remnants emptied; then the helmet's mods are exactly the saved list,
    // so both Ashes to Assets come out before Grenade Mod goes in.
    assert.deepEqual(inserts(s.calls), [['1003', 6, 39], ['1001', 1, 59], ['1001', 2, 59], ['1001', 0, 51]]);
    // Editing the loadout in the app (which doesn't send mods) keeps them.
    const put = await s.app.request(`/api/loadouts/${created.body.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Void test 2', classType: 2, items: [{ instanceId: '1001', itemHash: 700, bucketHash: HELMET }] }),
    });
    assert.deepEqual((await put.json()).items[0].mods, ['Grenade Mod']);
  });
});
