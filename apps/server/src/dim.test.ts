import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppraisedItem, ManifestTables } from '@triumvirate/core';
import { createDimReader, describeDimLoadout, fetchDimLoadout, findDimLinks, type DimLoadout } from './dim.ts';

test('finds short and long DIM links in a message', () => {
  const long = 'https://app.destinyitemmanager.com/loadouts?loadout=%7B%22name%22%3A%22X%22%7D';
  assert.deepEqual(findDimLinks(`try https://dim.gg/abc1234/Void-Lock and (${long}) and https://dim.gg/abc1234/Void-Lock`),
    ['https://dim.gg/abc1234/Void-Lock', long]);
  assert.deepEqual(findDimLinks('no links, just dim.gg talk'), []);
});

test('reads short links from the share endpoint and long links from the URL', async () => {
  const seen: string[] = [];
  const fake = (async (url: string) => {
    seen.push(url);
    return url.includes('gone') ? new Response('', { status: 404 }) : Response.json({ loadout: { name: 'Shared' } });
  }) as unknown as typeof fetch;
  assert.equal((await fetchDimLoadout('https://dim.gg/AbCdEf1/x', fake)).name, 'Shared');
  assert.equal(seen[0], 'https://api.destinyitemmanager.com/loadout_share?shareId=abcdef1');
  await assert.rejects(fetchDimLoadout('https://dim.gg/gone123', fake), /expire/);
  const json = encodeURIComponent(JSON.stringify({ name: 'Long' }));
  assert.equal((await fetchDimLoadout(`https://app.destinyitemmanager.com/loadouts?loadout=${json}`, fake)).name, 'Long');
  // Cached per link, so the history re-sent with each question doesn't refetch.
  const read = createDimReader(fake);
  await read('https://dim.gg/abcdef1'); await read('https://dim.gg/abcdef1');
  assert.equal(seen.filter((u) => u.endsWith('abcdef1')).length, 2);
});

test('describes a loadout in names and matches the player\'s copies', () => {
  const item = (name: string, itemType: number, type = '') => ({ displayProperties: { name }, itemType, itemTypeDisplayName: type, inventory: { tierTypeName: 'Legendary' } });
  const m = {
    version: 'v', buckets: {},
    items: {
      1: item('Prismatic', 16), 2: item('Nova Bomb', 19), 3: item('Fatebringer', 3, 'Hand Cannon'), 4: item('Ace of Spades', 3, 'Hand Cannon'),
      5: item('Contraverse Hold', 2, 'Gauntlets'), 6: item('Grenade Font', 19), 7: item('Explosive Payload', 19),
    },
    stats: { 100: { displayProperties: { name: 'Grenade' } }, 101: { displayProperties: { name: 'Super' } } },
  } as unknown as ManifestTables;
  const owned = [{ instanceId: '9001', itemHash: 3 }, { instanceId: '9002', itemHash: 3 }] as AppraisedItem[];
  const l: DimLoadout = {
    name: 'Grenade Lock', classType: 2,
    equipped: [
      { hash: 1, socketOverrides: { 0: 2 } },
      { id: '9002', hash: 3, socketOverrides: { 3: 7 } },
      { id: '1', hash: 4 },
      { hash: 5 },
    ],
    parameters: { statConstraints: [{ statHash: 100, minStat: 150 }, { statHash: 101, minTier: 7, maxTier: 10 }], mods: [6, 6], exoticArmorHash: 5 },
  };
  const d = describeDimLoadout(l, m, owned);
  assert.equal(d.class, 'Warlock');
  assert.deepEqual(d.subclass, { name: 'Prismatic', setup: ['Nova Bomb'] });
  assert.deepEqual(d.weapons[0], { name: 'Fatebringer', type: 'Hand Cannon', tier: 'Legendary', yours: '9002', copies: ['9001'], perks: ['Explosive Payload'] });
  assert.equal(d.weapons[1]!.owned, false);
  assert.equal(d.armor[0]!.name, 'Contraverse Hold');
  assert.deepEqual(d.statPriority, ['Grenade at least 150', 'Super at least 70']);
  assert.deepEqual(d.armorMods, ['Grenade Font x2']);
  assert.equal(d.exoticArmor, 'Contraverse Hold');
});
