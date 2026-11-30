import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManifestTables } from './manifest.ts';
import { cosmetics } from './cosmetics.ts';

test('lists collectible ghosts, ships, sparrows, and shaders once each, owned first', () => {
  const m = {
    items: {
      1: { itemType: 24, collectibleHash: 11, displayProperties: { name: 'Bad Shell', icon: '/g.png', highResIcon: '/g-hi.png' }, inventory: { tierTypeName: 'Legendary' } },
      2: { itemType: 24, collectibleHash: 11, displayProperties: { name: 'Bad Shell (dupe)' } },
      3: { itemType: 21, collectibleHash: 13, displayProperties: { name: 'Arrowhead' }, inventory: { tierTypeName: 'Exotic' } },
      4: { itemType: 22, collectibleHash: 14, displayProperties: { name: 'Hidden Sparrow' } },
      5: { itemType: 19, itemSubType: 20, collectibleHash: 15, displayProperties: { name: 'Gloom' } },
      6: { itemType: 3, collectibleHash: 16, displayProperties: { name: 'A gun' } },
    },
    extras: { 1: { screenshot: '/shot/1.jpg' } },
    sources: { 3: 'Eververse' },
  } as unknown as ManifestTables;
  const list = cosmetics(m, { 11: { state: 0 }, 13: { state: 1 }, 14: { state: 4 }, 15: { state: 0 }, 16: { state: 0 } });
  assert.deepEqual(list.map((c) => [c.name, c.kind, c.owned]), [['Bad Shell', 'ghost', true], ['Gloom', 'shader', true], ['Arrowhead', 'ship', false]]);
  assert.equal(list[0]!.render, 'https://www.bungie.net/shot/1.jpg');
  assert.equal(list[0]!.highRes, 'https://www.bungie.net/g-hi.png');
  assert.equal(list[2]!.source, 'Eververse');
});

test('armor by class, and ornaments owned through collections or an unlocked plug set', () => {
  const m = {
    items: {
      1: { itemType: 2, classType: 2, collectibleHash: 21, displayProperties: { name: 'Warlock Robes' }, inventory: { tierTypeName: 'Legendary' } },
      2: { itemType: 2, classType: 0, collectibleHash: 22, displayProperties: { name: 'Blue Titan Helm' }, inventory: { tierTypeName: 'Rare' } },
      3: { itemType: 19, classType: 2, displayProperties: { name: 'Robe Ornament' } },
      4: { itemType: 19, classType: 3, collectibleHash: 24, displayProperties: { name: 'Gun Ornament' } },
      5: { itemType: 19, classType: 3, displayProperties: { name: 'Default Ornament' } },
      6: { itemType: 19, classType: 3, displayProperties: { name: 'Never Offered' } },
    },
    extras: {
      3: { plugCategory: 'armor_skins_warlock_chest' },
      4: { plugCategory: 'v400_repackage_hand_cannon0_skins' },
      5: { plugCategory: 'armor_skins_empty' },
      6: { plugCategory: 'v400_repackage_auto0_skins' },
    },
    plugSets: { 900: [3, 5] },
  } as unknown as ManifestTables;
  const list = cosmetics(m, { 21: { state: 1 }, 22: { state: 0 }, 24: { state: 0 } }, {
    profilePlugSets: { data: { plugs: { 900: [{ plugItemHash: 3, canInsert: true, enabled: true }] } } },
  });
  const by = Object.fromEntries(list.map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(by).sort(), ['Gun Ornament', 'Robe Ornament', 'Warlock Robes']);
  assert.equal(by['Warlock Robes']!.kind, 'armor');
  assert.equal(by['Warlock Robes']!.classType, 2);
  assert.equal(by['Warlock Robes']!.owned, false);
  assert.equal(by['Robe Ornament']!.kind, 'armorOrnament');
  assert.equal(by['Robe Ornament']!.owned, true);
  assert.equal(by['Gun Ornament']!.kind, 'weaponOrnament');
  assert.equal(by['Gun Ornament']!.classType, undefined);
});
