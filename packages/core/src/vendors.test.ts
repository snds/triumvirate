import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vendorWeapons } from './vendors.ts';
import type { ManifestTables } from './manifest.ts';

const manifest = {
  version: 't',
  items: {
    100: { displayProperties: { name: 'Sold Gun' }, itemTypeDisplayName: 'Hand Cannon', itemType: 3, inventory: { tierTypeName: 'Legendary', bucketTypeHash: 1 } },
    200: { displayProperties: { name: 'Shader' }, itemTypeDisplayName: 'Shader', itemType: 19, inventory: { tierTypeName: 'Legendary' } },
    300: { displayProperties: { name: 'Blue Gun' }, itemTypeDisplayName: 'Hand Cannon', itemType: 3, inventory: { tierTypeName: 'Rare' } },
    5: { displayProperties: { name: 'Explosive Payload' }, itemTypeDisplayName: 'Trait' },
    6: { displayProperties: { name: 'Rewind Rounds' }, itemTypeDisplayName: 'Trait' },
  },
  buckets: { 1: { displayProperties: { name: 'Kinetic Weapons' } } },
  stats: {},
} as unknown as ManifestTables;

const response = {
  sales: { data: { 77: { saleItems: { 0: { itemHash: 100, vendorItemIndex: 0 }, 1: { itemHash: 200, vendorItemIndex: 1 }, 2: { itemHash: 300, vendorItemIndex: 2 } } } } },
  itemComponents: {
    77: {
      sockets: { data: { 0: { sockets: [{ plugHash: 5, isVisible: true }] }, 2: { sockets: [{ plugHash: 5 }] } } },
      reusablePlugs: { data: { 0: { plugs: { 0: [{ plugItemHash: 5 }, { plugItemHash: 6 }] } } } },
    },
  },
} as any;

test('vendorWeapons reads legendary weapons for sale with their perk columns, once per roll', () => {
  const rows = vendorWeapons([{ characterId: 'c1', vendors: response }, { characterId: 'c2', vendors: response }], manifest, () => 'Banshee-44');
  assert.equal(rows.length, 1);
  const r = rows[0]!;
  assert.equal(r.name, 'Sold Gun');
  assert.equal(r.location, 'Banshee-44');
  assert.equal(r.owner, 'vendor:77');
  assert.equal(r.characterId, 'c1');
  assert.equal(r.bucket, 'Kinetic Weapons');
  assert.deepEqual(r.perks?.[0]?.map((p) => [p.name, p.active]), [['Explosive Payload', true], ['Rewind Rounds', false]]);
  assert.equal(r.movable, undefined);
});

test('sub-pages the all-vendors call left out are found and folded in, so their weapons get read', async () => {
  const { missingSubVendors, mergeVendorResponses } = await import('./vendors.ts');
  const m = { ...manifest, items: { ...manifest.items, 900: { displayProperties: { name: 'Strange Gear' }, itemTypeDisplayName: '', itemType: 0, inventory: {} } } } as unknown as ManifestTables;
  const xur = { sales: { data: { 10: { saleItems: { 0: { itemHash: 900, vendorItemIndex: 0 } } } } }, vendors: { data: { 10: { enabled: true } } } } as any;
  // Links only for the placeholder; a vendor already in the response isn't asked for again.
  assert.deepEqual(missingSubVendors(xur, m, (h) => (h === 900 ? 77 : undefined)), [77]);
  assert.deepEqual(missingSubVendors({ ...xur, sales: { data: { ...xur.sales.data, 77: { saleItems: {} } } } }, m, () => 77), []);
  const single = {
    vendor: { data: { enabled: true } },
    sales: { data: response.sales.data[77].saleItems },
    itemComponents: response.itemComponents[77],
  } as any;
  const merged = mergeVendorResponses(xur, [{ vendorHash: 77, response: single }]);
  assert.ok(merged.vendors?.data?.[77]);
  const rows = vendorWeapons([{ characterId: 'c1', vendors: merged }], m, () => 'Strange Gear Offers');
  assert.deepEqual(rows.map((r) => r.name), ['Sold Gun']);
});

test('vendors selling weapons without socket data are flagged for a one-vendor fetch', async () => {
  const { vendorsMissingRolls } = await import('./vendors.ts');
  // Vendor 77 has sockets for its gun (0) but not the blue one (2 has them too); vendor 88 has none.
  const r = { ...response, sales: { data: { ...response.sales.data, 88: { saleItems: { 0: { itemHash: 100, vendorItemIndex: 0 } } } } } };
  assert.deepEqual(vendorsMissingRolls(r, manifest), [88]);
});

test('with previews, weapons and armor sent without a roll still come through, marked rollUnknown', () => {
  const m = { ...manifest, items: { ...manifest.items,
    400: { displayProperties: { name: 'Psi Aeterna IV' }, itemTypeDisplayName: 'Sniper Rifle', itemType: 3, inventory: { tierTypeName: 'Legendary' } },
    500: { displayProperties: { name: 'Luminopotent Gloves' }, itemTypeDisplayName: 'Gauntlets', itemType: 2, classType: 2, inventory: { tierTypeName: 'Legendary' } },
  } } as unknown as ManifestTables;
  const rewards = { sales: { data: { 88: { saleItems: { 0: { itemHash: 400, vendorItemIndex: 0 }, 1: { itemHash: 500, vendorItemIndex: 1 } } } } }, itemComponents: {} } as any;
  assert.deepEqual(vendorWeapons([{ characterId: 'c1', vendors: rewards }], m, () => 'Zavala', { armor: true }), []);
  const rows = vendorWeapons([{ characterId: 'c1', vendors: rewards }], m, () => 'Zavala', { armor: true, previews: true, dedupe: false });
  assert.deepEqual(rows.map((r) => [r.name, r.instanceId, r.rollUnknown]), [['Psi Aeterna IV', 'vendor-88-0', true], ['Luminopotent Gloves', 'vendor-88-1', true]]);
  // A roll Bungie did send isn't marked.
  const mixed = vendorWeapons([{ characterId: 'c1', vendors: response }], manifest, () => 'Banshee-44', { previews: true, dedupe: false });
  assert.equal(mixed.find((r) => r.name === 'Sold Gun')?.rollUnknown, undefined);
});
