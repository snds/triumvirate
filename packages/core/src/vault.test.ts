import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DestinyProfileResponse } from 'bungie-api-ts/destiny2';
import { artifactBoard, equippedSubclass, summarizeAccount, summarizeCharacters, summarizeProfile, VAULT_BUCKET } from './vault.ts';
import { needsRefresh, type Tokens } from './bungie.ts';
import { fillPartDescriptions, slimItems, type ManifestTables } from './manifest.ts';

const manifest = {
  version: 'test',
  items: {
    1: { displayProperties: { name: 'Fatebringer' }, itemTypeDisplayName: 'Hand Cannon', inventory: { bucketTypeHash: 10 } },
    2: { displayProperties: { name: 'Gjallarhorn' }, itemTypeDisplayName: 'Rocket Launcher', inventory: { bucketTypeHash: 20 } },
  },
  buckets: {
    10: { displayProperties: { name: 'Kinetic Weapons' } },
    20: { displayProperties: { name: 'Power Weapons' } },
  },
} as unknown as ManifestTables;

const profile = {
  profileInventory: { data: { items: [
    { itemHash: 1, bucketHash: VAULT_BUCKET, itemInstanceId: 'a', state: 1 },
    { itemHash: 99, bucketHash: 375726501 }, // consumable bucket: must be skipped
  ] } },
  characters: { data: { c1: { classType: 2, light: 2010 } } },
  characterEquipment: { data: { c1: { items: [{ itemHash: 2, bucketHash: 20, itemInstanceId: 'b', state: 0 }] } } },
  characterInventories: { data: { c1: { items: [] } } },
  itemComponents: { instances: { data: { a: { primaryStat: { value: 1990 }, damageType: 2 }, b: { primaryStat: { value: 2010 } } } } },
} as unknown as DestinyProfileResponse;

test('lists vault items with their real bucket and power', () => {
  const rows = summarizeProfile(profile, manifest);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    { ...rows[0] },
    {
      location: 'Vault', owner: 'vault', name: 'Fatebringer', type: 'Hand Cannon', bucket: 'Kinetic Weapons', bucketHash: 10,
      power: 1990, equipped: false, itemHash: 1, instanceId: 'a', icon: undefined, watermark: undefined,
      tier: '', itemType: 0, classType: 3, damage: 'Arc', locked: true,
      gearTier: undefined, perks: undefined, stats: undefined, damageIcon: undefined, movable: true,
    },
  );
});

test('labels character gear by class and marks it equipped', () => {
  const row = summarizeProfile(profile, manifest)[1];
  assert.equal(row?.location, 'Warlock (2010)');
  assert.equal(row?.equipped, true);
  assert.equal(row?.bucket, 'Power Weapons');
  assert.equal(row?.owner, 'c1');
  assert.equal(row?.locked, false);
});

test('orders characters by most recently played', () => {
  const p = {
    characters: { data: {
      old: { classType: 0, light: 10, dateLastPlayed: '2026-01-01T00:00:00Z' },
      new: { classType: 1, light: 20, dateLastPlayed: '2026-11-01T00:00:00Z', emblemBackgroundPath: '/e.jpg' },
    } },
  } as unknown as DestinyProfileResponse;
  const chars = summarizeCharacters(p);
  assert.deepEqual(chars.map((c) => c.className), ['Hunter', 'Titan']);
  assert.equal(chars[0]?.emblemBackground, 'https://www.bungie.net/e.jpg');
});

test('reads weapon perk columns and armor stats', () => {
  const m = {
    ...manifest,
    items: {
      10: { displayProperties: { name: 'Gun' }, itemType: 3, inventory: { bucketTypeHash: 10 } },
      11: { displayProperties: { name: 'Hood' }, itemType: 2, inventory: { bucketTypeHash: 10 } },
      20: { displayProperties: { name: 'Rampage', icon: '/r.png' }, itemTypeDisplayName: 'Trait' },
      21: { displayProperties: { name: 'Kill Clip' }, itemTypeDisplayName: 'Trait' },
      22: { displayProperties: { name: 'Default Shader' }, itemTypeDisplayName: 'Shader' },
    },
    stats: { 900: { displayProperties: { name: 'Health' } } },
  } as unknown as ManifestTables;
  const p = {
    profileInventory: { data: { items: [
      { itemHash: 10, bucketHash: VAULT_BUCKET, itemInstanceId: 'w', state: 0 },
      { itemHash: 11, bucketHash: VAULT_BUCKET, itemInstanceId: 'a', state: 0 },
    ] } },
    itemComponents: {
      instances: { data: { w: {}, a: { gearTier: 4 } } },
      sockets: { data: { w: { sockets: [{ plugHash: 20, isVisible: true }, { plugHash: 22, isVisible: true }] } } },
      reusablePlugs: { data: { w: { plugs: { 0: [{ plugItemHash: 20 }, { plugItemHash: 21 }] } } } },
      stats: { data: { a: { stats: { 900: { statHash: 900, value: 27 } } } } },
    },
  } as unknown as DestinyProfileResponse;
  const [gun, hood] = summarizeProfile(p, m);
  assert.deepEqual(gun?.perks, [[
    { hash: 20, name: 'Rampage', icon: 'https://www.bungie.net/r.png', active: true, socketIndex: 0 },
    { hash: 21, name: 'Kill Clip', icon: undefined, active: false, socketIndex: 0 },
  ]]);
  assert.deepEqual(hood?.stats, { Health: 27 });
  assert.equal(hood?.gearTier, 4);
});

test('refreshes a token within a minute of expiry', () => {
  const t = { accessExpiresAt: 1_000_000 } as Tokens;
  assert.equal(needsRefresh(t, 1_000_000 - 30_000), true);
  assert.equal(needsRefresh(t, 1_000_000 - 120_000), false);
});

test('adds title and stats in game order, skipping Power', () => {
  const p = {
    characters: { data: {
      c1: { classType: 2, light: 2010, dateLastPlayed: '2026-11-01T00:00:00Z',
        stats: { 1935470627: 2010, 392767087: 100, 2996146975: 30 } },
    } },
  } as unknown as DestinyProfileResponse;
  const m = { stats: {
    392767087: { displayProperties: { name: 'Health', icon: '/h.png' } },
    2996146975: { displayProperties: { name: 'Weapons', icon: '/w.png' } },
  } } as unknown as ManifestTables;
  const [c] = summarizeCharacters(p, m, { c1: 'Iron Lord' });
  assert.equal(c?.title, 'Iron Lord');
  assert.deepEqual(c?.stats, [
    { name: 'Weapons', value: 30, icon: 'https://www.bungie.net/w.png' },
    { name: 'Health', value: 100, icon: 'https://www.bungie.net/h.png' },
  ]);
});

test('summarizes currencies and vault space', () => {
  const p = {
    profileCurrencies: { data: { items: [{ itemHash: 1, quantity: 500000 }] } },
    profileInventory: { data: { items: [{ bucketHash: VAULT_BUCKET }, { bucketHash: VAULT_BUCKET }, { bucketHash: 5 }] } },
  } as unknown as DestinyProfileResponse;
  const m = {
    items: { 1: { displayProperties: { name: 'Glimmer', icon: '/g.png' } } },
    buckets: { [VAULT_BUCKET]: { itemCount: 700 } },
  } as unknown as ManifestTables;
  assert.deepEqual(summarizeAccount(p, m), {
    currencies: [{ name: 'Glimmer', quantity: 500000, icon: 'https://www.bungie.net/g.png' }],
    materials: [],
    vault: { used: 2, capacity: 700 },
  });
});

test('splits weapon sockets into frame, perks, and mods, with stat bonuses and crafted level', () => {
  const m = {
    ...manifest,
    items: {
      10: { displayProperties: { name: 'Gun' }, itemType: 3, inventory: { bucketTypeHash: 10 } },
      30: { displayProperties: { name: 'Rapid-Fire Frame' }, itemTypeDisplayName: 'Intrinsic' },
      31: { displayProperties: { name: 'Fluted Barrel', description: 'Handling up.' }, itemTypeDisplayName: 'Barrel' },
      32: { displayProperties: { name: 'Rampage' }, itemTypeDisplayName: 'Enhanced Trait' },
      33: { displayProperties: { name: 'Masterworked: Stability' }, itemTypeDisplayName: 'Masterwork' },
      34: { displayProperties: { name: 'Default Shader' }, itemTypeDisplayName: 'Shader' },
      40: { displayProperties: { name: 'Shaped Weapon' }, itemTypeDisplayName: 'Memento' },
    },
    stats: { 155624089: { displayProperties: { name: 'Stability' } }, 4284893193: { displayProperties: { name: 'Rounds Per Minute' } } },
    extras: {
      10: { statGroupHash: 7, socketCategories: [[3956125808, [0]], [4241085061, [1, 2]], [2685412949, [3, 4]]] },
      31: { investment: [[155624089, 5]] },
      33: { investment: [[155624089, 10]] },
    },
    statGroups: { 7: { scaledStats: [{ statHash: 4284893193, displayAsNumeric: true }, { statHash: 155624089 }] } },
    objectives: { 99: { uiStyle: 2 } },
  } as unknown as ManifestTables;
  const p = {
    profileInventory: { data: { items: [{ itemHash: 10, bucketHash: VAULT_BUCKET, itemInstanceId: 'w', state: 8 }] } },
    itemComponents: {
      instances: { data: {} },
      sockets: { data: { w: { sockets: [{ plugHash: 30 }, { plugHash: 31 }, { plugHash: 32 }, { plugHash: 33 }, { plugHash: 34 }] } } },
      stats: { data: { w: { stats: { 155624089: { statHash: 155624089, value: 60 }, 4284893193: { statHash: 4284893193, value: 720 } } } } },
      plugObjectives: { data: { w: { objectivesPerPlug: { 40: [{ objectiveHash: 99, progress: 17 }] } } } },
    },
  } as unknown as DestinyProfileResponse;
  const [gun] = summarizeProfile(p, m);
  assert.equal(gun?.intrinsic?.name, 'Rapid-Fire Frame');
  assert.deepEqual(gun?.perks?.map((c) => c[0]?.name), ['Fluted Barrel', 'Rampage']);
  assert.equal(gun?.perks?.[1]?.[0]?.enhanced, true);
  assert.equal(gun?.perks?.[0]?.[0]?.description, 'Handling up.');
  assert.deepEqual(gun?.mods?.map((x) => x.name), ['Masterworked: Stability']);
  assert.deepEqual(gun?.statDetails, [
    { hash: 4284893193, name: 'Rounds Per Minute', value: 720, bonus: 0, numeric: true },
    { hash: 155624089, name: 'Stability', value: 60, bonus: 15, numeric: false },
  ]);
  assert.equal(gun?.crafted, true);
  assert.equal(gun?.craftedLevel, 17);
});

test('armor: rolled stat plugs are the base, not a bonus; the exotic perk is read from the intrinsic socket', () => {
  // Real shape (Nothing Manacles, Nov 2026): the roll sits in "armor_stats" plugs; a tuning mod is a real bonus.
  const m = {
    ...manifest,
    items: {
      20: { displayProperties: { name: 'Nothing Manacles' }, itemType: 2, inventory: { bucketTypeHash: 3551918588, tierTypeName: 'Exotic' } },
      21: { displayProperties: { name: '' } },
      22: { displayProperties: { name: '' } },
      23: { displayProperties: { name: 'Scatter Charge', description: 'You gain an additional Scatter Grenade charge.' }, itemTypeDisplayName: 'Intrinsic' },
      24: { displayProperties: { name: 'Grenade Tuning' } },
      25: { displayProperties: { name: 'Grenadier', icon: '/g.png', description: 'Armor configured for Guardians who believe effectiveness is measured by blast radius.\n\nPrimary Stat: Grenade\nSecondary Stat: Super' } },
    },
    stats: { 1: { displayProperties: { name: 'Grenade' } }, 2: { displayProperties: { name: 'Class' } } },
    extras: {
      21: { plugCategory: 'armor_stats', investment: [[1, 20]] },
      22: { plugCategory: 'armor_stats', investment: [[2, 30]] },
      23: { plugCategory: 'intrinsics' },
      24: { plugCategory: 'core.gear_systems.armor_tiering.plugs.tuning.mods', investment: [[1, 5]] },
      25: { plugCategory: 'armor_archetypes' },
    },
  } as unknown as ManifestTables;
  const p = {
    profileInventory: { data: { items: [{ itemHash: 20, bucketHash: VAULT_BUCKET, itemInstanceId: 'g', state: 0 }] } },
    itemComponents: {
      instances: { data: {} },
      sockets: { data: { g: { sockets: [{ plugHash: 21 }, { plugHash: 22 }, { plugHash: 23 }, { plugHash: 24 }, { plugHash: 25 }] } } },
      stats: { data: { g: { stats: { 1: { statHash: 1, value: 25 }, 2: { statHash: 2, value: 30 } } } } },
    },
  } as unknown as DestinyProfileResponse;
  const [gloves] = summarizeProfile(p, m);
  assert.deepEqual(gloves?.statDetails?.map((d) => [d.name, d.value, d.bonus]), [['Class', 30, 0], ['Grenade', 25, 5]]);
  assert.equal(gloves?.intrinsic?.name, 'Scatter Charge');
  assert.match(gloves?.intrinsic?.description ?? '', /additional Scatter Grenade/);
  assert.deepEqual(gloves?.archetype, { name: 'Grenadier', icon: 'https://www.bungie.net/g.png', primary: 'Grenade', secondary: 'Super' });
});

test('reads the equipped subclass and its slotted parts', () => {
  const p = {
    characterEquipment: { data: { c1: { items: [{ itemHash: 50, bucketHash: 3284755031, itemInstanceId: 's' }] } } },
    itemComponents: { sockets: { data: { s: { sockets: [{ plugHash: 51 }, { plugHash: 52 }, { plugHash: 53 }, { plugHash: 54 }] } } } },
  } as unknown as DestinyProfileResponse;
  const m = {
    items: {
      50: { displayProperties: { name: 'Voidwalker' } },
      51: { displayProperties: { name: 'Nova Bomb' } },
      52: { displayProperties: { name: 'Feed the Void' } },
      53: { displayProperties: { name: 'Echo of Persistence' } },
      54: { displayProperties: { name: 'Empty Fragment Socket' } },
    },
    extras: {
      51: { plugCategory: 'warlock.void.supers' },
      52: { plugCategory: 'warlock.void.aspects' },
      53: { plugCategory: 'shared.void.fragments' },
      54: { plugCategory: 'shared.void.fragments' },
    },
  } as unknown as ManifestTables;
  const sc = equippedSubclass(p, m, 'c1');
  assert.equal(sc?.name, 'Voidwalker');
  assert.equal(sc?.element, 'Void');
  assert.deepEqual(Object.fromEntries(Object.entries(sc!.parts).map(([k, v]) => [k, v.map((x) => x.name)])), {
    supers: ['Nova Bomb'], aspects: ['Feed the Void'], fragments: ['Echo of Persistence'],
  });
});

test('an applied ornament replaces the tile art; default ornaments do not', () => {
  const m = {
    ...manifest,
    items: {
      ...manifest.items,
      1: { displayProperties: { name: 'Fatebringer', icon: '/base.png' }, itemTypeDisplayName: 'Hand Cannon', inventory: { bucketTypeHash: 10 } },
      7: { displayProperties: { name: 'Timelost Finish', icon: '/orn.png' } },
      8: { displayProperties: { name: 'Default Ornament', icon: '/default.png' } },
    },
  } as unknown as ManifestTables;
  const p = (style?: number) => ({
    profileInventory: { data: { items: [{ itemHash: 1, bucketHash: VAULT_BUCKET, itemInstanceId: 'a', state: 0, overrideStyleItemHash: style }] } },
  }) as unknown as DestinyProfileResponse;
  const [styled] = summarizeProfile(p(7), m);
  assert.equal(styled?.icon, 'https://www.bungie.net/orn.png');
  assert.equal(styled?.baseIcon, 'https://www.bungie.net/base.png');
  assert.deepEqual(styled?.ornament, { name: 'Timelost Finish', icon: 'https://www.bungie.net/orn.png' });
  for (const style of [undefined, 1, 8]) {
    const [plain] = summarizeProfile(p(style), m);
    assert.equal(plain?.icon, 'https://www.bungie.net/base.png');
    assert.equal(plain?.ornament, undefined);
  }
});

test('an ornament in the ornament socket counts when Bungie leaves overrideStyleItemHash empty', () => {
  const m = {
    ...manifest,
    items: {
      ...manifest.items,
      1: { displayProperties: { name: 'Fatebringer', icon: '/base.png' }, itemTypeDisplayName: 'Hand Cannon', inventory: { bucketTypeHash: 10 } },
      7: { displayProperties: { name: 'Timelost Finish', icon: '/orn.png' } },
    },
    extras: { 7: { plugCategory: 'v400.weapon_skins' } },
  } as unknown as ManifestTables;
  const p = {
    profileInventory: { data: { items: [{ itemHash: 1, bucketHash: VAULT_BUCKET, itemInstanceId: 'a', state: 0 }] } },
    itemComponents: { sockets: { data: { a: { sockets: [{ plugHash: 7, isEnabled: true, isVisible: true }] } } } },
  } as unknown as DestinyProfileResponse;
  const [row] = summarizeProfile(p, m);
  assert.equal(row?.ornament?.name, 'Timelost Finish');
  assert.equal(row?.icon, 'https://www.bungie.net/orn.png');
});

test('a weapon carries its large render, or its ornament\'s; none when the ornament has no render', () => {
  const m = {
    ...manifest,
    items: {
      ...manifest.items,
      1: { displayProperties: { name: 'Witherhoard', icon: '/base.png' }, itemType: 3, itemTypeDisplayName: 'Grenade Launcher', inventory: { bucketTypeHash: 10 } },
      7: { displayProperties: { name: 'Drowned in Strife', icon: '/orn.png' } },
      9: { displayProperties: { name: 'Bare Ornament', icon: '/bare.png' } },
    },
    extras: { 1: { screenshot: '/shots/1.jpg' }, 7: { plugCategory: 'exotic_skins', screenshot: '/shots/7.jpg' }, 9: { plugCategory: 'exotic_skins' } },
  } as unknown as ManifestTables;
  const p = (style?: number) => ({
    profileInventory: { data: { items: [{ itemHash: 1, bucketHash: VAULT_BUCKET, itemInstanceId: 'a', state: 0, overrideStyleItemHash: style }] } },
  }) as unknown as DestinyProfileResponse;
  assert.equal(summarizeProfile(p(), m)[0]?.screenshot, 'https://www.bungie.net/shots/1.jpg');
  assert.equal(summarizeProfile(p(7), m)[0]?.screenshot, 'https://www.bungie.net/shots/7.jpg');
  assert.equal(summarizeProfile(p(9), m)[0]?.screenshot, undefined);
});

test('slimItems keeps weapon, armor, and ornament renders, and armor\'s ornament socket', () => {
  const x = slimItems({
    1: { itemType: 3, screenshot: '/s/1.jpg', equippingBlock: { ammoType: 2 } },
    2: { itemType: 19, screenshot: '/s/2.jpg', plug: { plugCategoryIdentifier: 'v400.new_bow0_skins' } },
    3: { itemType: 19, screenshot: '/s/3.jpg', plug: { plugCategoryIdentifier: 'armor_skins_titan_head' } },
    4: { itemType: 2, screenshot: '/s/4.jpg', sockets: { socketEntries: [{ singleInitialItemHash: 9 }, { singleInitialItemHash: 5, reusablePlugSetHash: 77 }] } },
    5: { itemType: 19, plug: { plugCategoryIdentifier: 'armor_skins_empty' } },
    9: { itemType: 19, plug: { plugCategoryIdentifier: 'enhancements.v2_general' } },
  } as never);
  assert.equal(x[1]?.screenshot, '/s/1.jpg');
  assert.equal(x[2]?.screenshot, '/s/2.jpg');
  assert.equal(x[3]?.screenshot, '/s/3.jpg');
  assert.equal(x[4]?.screenshot, '/s/4.jpg');
  assert.deepEqual(x[4]?.ornamentSocket, [1, 77, 5]);
});

test('reads a weapon\'s champion stun from the instance or the definition', () => {
  const m = {
    ...manifest,
    extras: { 2: { breakerTypeHash: 30 } },
    breakerTypes: { 20: { displayProperties: { name: 'Overload', icon: '/over.png' } }, 30: { displayProperties: { name: 'Unstoppable', icon: '/stop.png' } } },
  } as unknown as ManifestTables;
  const p = {
    profileInventory: { data: { items: [
      { itemHash: 1, bucketHash: VAULT_BUCKET, itemInstanceId: 'a', state: 0 },
      { itemHash: 2, bucketHash: VAULT_BUCKET, itemInstanceId: 'b', state: 0 },
    ] } },
    itemComponents: { instances: { data: { a: { breakerTypeHash: 20 }, b: {} } } },
  } as unknown as DestinyProfileResponse;
  const [a, b] = summarizeProfile(p, m);
  assert.deepEqual(a?.breaker, { name: 'Overload', icon: 'https://www.bungie.net/over.png' });
  assert.equal(b?.breaker?.name, 'Unstoppable');
});

test('materials sort into groups by name and type', async () => {
  const { materialGroup } = await import('./vault.ts');
  assert.equal(materialGroup('Enhancement Prism'), 'Upgrade materials');
  assert.equal(materialGroup('Exotic Cipher'), 'Upgrade materials');
  assert.equal(materialGroup('Vanguard Cipher'), 'Currencies and keys');
  assert.equal(materialGroup('Synthweave Plate'), 'Synthweave');
  assert.equal(materialGroup('Vanguard Boost', 'Consumable'), 'Consumables');
  assert.equal(materialGroup('Alkane Mutation', 'Material'), 'Materials');
});

test('subclass parts with blank descriptions take their sandbox perk text', () => {
  const x = slimItems({
    7: { displayProperties: { name: 'Consecration', description: '' }, plug: { plugCategoryIdentifier: 'titan.prism.aspects' }, perks: [{ perkHash: 41, perkVisibility: 0 }, { perkHash: 42, perkVisibility: 2 }] },
    8: { displayProperties: { name: 'Bladefury', description: 'Woven blades.' }, plug: { plugCategoryIdentifier: 'titan.prism.supers' }, perks: [{ perkHash: 43, perkVisibility: 0 }] },
  } as never);
  assert.deepEqual(x[7]?.perkHashes, [41]);
  assert.equal(x[8]?.perkHashes, undefined);
  fillPartDescriptions(x, { 41: { displayProperties: { description: 'Slam to release a wave of solar energy.' } } });
  assert.equal(x[7]?.description, 'Slam to release a wave of solar energy.');
  assert.equal(x[7]?.perkHashes, undefined);
});

test('artifactBoard lists every visible perk by column, with which are on', () => {
  const profile = { characterProgressions: { data: { c1: { seasonalArtifact: {
    pointsUsed: 2, resetCount: 1,
    tiers: [
      { isUnlocked: true, pointsToUnlock: 0, items: [{ itemHash: 1, isActive: true, isVisible: true }, { itemHash: 2, isActive: false, isVisible: true }] },
      { isUnlocked: false, pointsToUnlock: 5, items: [{ itemHash: 3, isActive: false, isVisible: false }] },
    ],
  } } } } } as unknown as DestinyProfileResponse;
  const items = { 1: { displayProperties: { name: 'Anti-Barrier', description: 'Pierces shields.' } }, 2: { displayProperties: { name: 'Volatile Flow' } } } as never;
  const board = artifactBoard(profile, { items }, 'c1')!;
  assert.equal(board.pointsUsed, 2);
  assert.deepEqual(board.tiers.map((t) => [t.tier, t.unlocked, t.pointsToUnlock, t.perks.length]), [[1, true, 0, 2], [2, false, 5, 0]]);
  assert.deepEqual(board.tiers[0]!.perks.map((p) => [p.name, p.active, p.description]), [['Anti-Barrier', true, 'Pierces shields.'], ['Volatile Flow', false, undefined]]);
  assert.equal(artifactBoard(profile, { items }, 'nope'), undefined);
});

test('artifact perks with a blank description get their sandbox perk text', () => {
  const x = slimItems({
    61: { itemType: 19, plug: { plugCategoryIdentifier: 'enhancements.artifact' }, displayProperties: { description: '' }, perks: [{ perkHash: 900, perkVisibility: 2 }] },
    62: { itemType: 19, plug: { plugCategoryIdentifier: 'enhancements.artifact' }, displayProperties: { description: '' }, perks: [{ perkHash: 901, perkVisibility: 0 }] },
  } as never, new Set([61]));
  assert.deepEqual(x[61]?.perkHashes, [900]);
  assert.equal(x[62]?.perkHashes, undefined);
  fillPartDescriptions(x, { 900: { displayProperties: { description: 'Weakened kills fire a seeking missile.' } } });
  const profile = { characterProgressions: { data: { c1: { seasonalArtifact: {
    tiers: [{ isUnlocked: true, items: [{ itemHash: 61, isActive: true }] }],
  } } } } } as unknown as DestinyProfileResponse;
  const items = { 61: { displayProperties: { name: 'Void Infestation', description: '' } } } as never;
  assert.equal(artifactBoard(profile, { items, extras: x }, 'c1')!.tiers[0]!.perks[0]!.description, 'Weakened kills fire a seeking missile.');
});
