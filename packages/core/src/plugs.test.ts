import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planMods, planSubclass, plugKey, itemModNames } from './plugs.ts';
import { SUBCLASS_BUCKET } from './vault.ts';

// Shapes from a real profile: a Warlock with Prismatic equipped and Voidwalker carried. Subclass
// sockets are told apart by their plug's category ("warlock.prism.supers", "shared.prism.fragments").
const P = (name: string, plugCategory: string) => ({ name, plugCategory });
const plugs: Record<number, { name: string; plugCategory: string }> = {
  1: P('Song of Flame', 'warlock.prism.supers'),
  2: P('Nova Bomb: Cataclysm', 'warlock.prism.supers'),
  3: P('Nova Bomb: Vortex', 'warlock.prism.supers'),
  4: P('Storm Grenade', 'warlock.prism.grenades'),
  5: P('Threadling Grenade', 'warlock.prism.grenades'),
  6: P('Arcane Needle', 'warlock.prism.melee'),
  7: P('Phoenix Dive', 'warlock.prism.class_abilities'),
  8: P('Burst Glide', 'warlock.prism.movement'),
  9: P('Transcendence', 'warlock.prism.transcendence'),
  10: P('Bleak Watcher', 'warlock.prism.aspects'),
  11: P('Feed the Void', 'warlock.prism.aspects'),
  12: P("Weaver's Call", 'warlock.prism.aspects'),
  20: P('Facet of Dominance', 'shared.prism.fragments'),
  21: P('Facet of Courage', 'shared.prism.fragments'),
  22: P('Facet of Hope', 'shared.prism.fragments'),
  23: P('Facet of Purpose', 'shared.prism.fragments'),
  29: P('Empty Fragment Socket', 'shared.prism.fragments'),
  // An old copy of a fragment under another hash; the unlocked one should win.
  24: P('Facet of Hope', 'shared.prism.fragments'),
  // Void, for the switch test.
  30: P('Nova Bomb: Cataclysm', 'warlock.void.supers'),
  31: P('Vortex Grenade', 'shared.void.grenades'),
  32: P('Echo of Harvest', 'shared.void.fragments'),
  33: P('Echo of Remnants', 'shared.void.fragments'),
  39: P('Empty Fragment Socket', 'shared.void.fragments'),
  // Armor mods.
  50: P('Weapons Mod', 'enhancements.v2_general'),
  51: P('Grenade Mod', 'enhancements.v2_general'),
  52: P('Ashes to Assets', 'enhancements.v2_head'),
  53: P('Heavy Ammo Finder', 'enhancements.v2_head'),
  54: P('Hands-On', 'enhancements.v2_head'),
  59: P('Empty Mod Socket', 'enhancements.v2_head'),
  60: P('Oiled Algae', 'shader'),
  // Weapon mods.
  70: P('Counterbalance Stock', 'v400.weapon.mod_guns'),
  71: P('Minor Spec', 'v400.weapon.mod_damage'),
};
const manifest = {
  items: Object.fromEntries(Object.entries(plugs).map(([h, p]) => [h, { displayProperties: { name: p.name } }])
    .concat([['900', { displayProperties: { name: 'Prismatic Warlock' } }], ['901', { displayProperties: { name: 'Voidwalker' } }]])),
  extras: Object.fromEntries(Object.entries(plugs).map(([h, p]) => [h, { plugCategory: p.plugCategory }])),
} as never;

const sock = (...hashes: number[]) => ({ sockets: hashes.map((h) => ({ plugHash: h, isEnabled: true, isVisible: true })) });
const profile = () => ({
  characters: { data: { w: { classType: 2 } } },
  characterEquipment: { data: { w: { items: [{ itemHash: 900, itemInstanceId: 'prism', bucketHash: SUBCLASS_BUCKET }] } } },
  characterInventories: { data: { w: { items: [{ itemHash: 901, itemInstanceId: 'void', bucketHash: SUBCLASS_BUCKET }] } } },
  profilePlugSets: { data: { plugs: { 1: [{ plugItemHash: 22, canInsert: true, enabled: true }, { plugItemHash: 24, canInsert: false, enabled: true }] } } },
  itemComponents: {
    sockets: {
      data: {
        // class ability, jump, super, melee, grenade, transcendence, aspect, aspect, fragments x5
        prism: sock(7, 8, 1, 6, 4, 9, 10, 11, 20, 21, 23, 29, 29),
        void: sock(0, 0, 30, 0, 31, 33, 33, 32, 33, 39),
        helm: sock(50, 52, 52, 53, 60),
        gun: sock(70),
      },
    },
  },
}) as never;

test('plugKey ignores case, punctuation, and apostrophes', () => {
  assert.equal(plugKey("Weaver’s Call"), plugKey('weavers call'));
  assert.equal(plugKey('Nova Bomb: Cataclysm'), 'nova bomb cataclysm');
});

test('subclass: only changed sockets get inserts; aspects kept in place; fragments fill free sockets', () => {
  const plan = planSubclass(profile(), manifest, 'w', {
    super: 'nova bomb cataclysm', grenade: 'Threadling Grenade', aspects: ['Feed the Void', "Weaver's Call"],
    fragments: ['Facet of Dominance', 'Facet of Hope', 'Facet of Courage'],
  });
  assert.ok(!('error' in plan));
  assert.equal(plan.equip, false);
  assert.deepEqual(plan.problems, []);
  const by = Object.fromEntries(plan.inserts.map((i) => [i.socketIndex, [i.plugHash, i.clear ?? false]]));
  assert.deepEqual(by, {
    2: [2, false], // super
    4: [5, false], // grenade
    6: [12, false], // Bleak Watcher out, Weaver's Call in; Feed the Void stays in socket 7
    10: [22, false], // Facet of Hope (the unlocked copy) replaces Facet of Purpose, which isn't wanted
  });
  assert.deepEqual(plan.result.aspects, ['Feed the Void', "Weaver's Call"]);
  assert.deepEqual(plan.result.melee, ['Arcane Needle']);
});

test('subclass: switching element plans an equip; ambiguous and wrong names come back as problems', () => {
  const plan = planSubclass(profile(), manifest, 'w', { element: 'Void', super: 'Nova Bomb', grenade: 'Threadling Grenade', fragments: ['Echo of Harvest'] });
  assert.ok(!('error' in plan));
  assert.equal(plan.instanceId, 'void');
  assert.equal(plan.equip, true);
  assert.equal(plan.element, 'Void');
  // "Nova Bomb" alone only matches one Void super here, so it resolves; Threadling isn't Void.
  assert.deepEqual(plan.problems, ['No grenade named "Threadling Grenade" fits here.']);
  // Echo of Harvest stays; the two Remnants copies are emptied.
  assert.deepEqual(plan.inserts.map((i) => [i.socketIndex, i.plugHash]), [[5, 39], [6, 39], [8, 39]]);
  assert.match(String((planSubclass(profile(), manifest, 'w', { super: 'nova bomb' }) as { problems: string[] }).problems[0]), /could be/);
  assert.deepEqual(planSubclass(profile(), manifest, 'w', { element: 'Stasis' }), { error: 'This character doesn\'t have the Stasis subclass.' });
});

test('mods: keep what is slotted, fill the rest by category, empty leftovers first', () => {
  const plan = planMods(profile(), manifest, 'helm', ['Grenade Mod', 'Heavy Ammo Finder', 'Hands-On', 'Counterbalance Stock']);
  assert.deepEqual(plan.problems, ['No mod named "Counterbalance Stock" fits this item.']);
  // Heavy Ammo Finder stays in socket 3; Grenade Mod takes the general socket; Hands-On a head socket;
  // the second Ashes to Assets goes back to empty.
  assert.deepEqual(plan.inserts.map((i) => [i.socketIndex, i.plugHash, i.clear ?? false]), [[2, 59, true], [0, 51, false], [1, 54, false]]);
  assert.deepEqual(itemModNames(profile(), manifest, 'helm'), ['Weapons Mod', 'Ashes to Assets', 'Ashes to Assets', 'Heavy Ammo Finder']);
});

test('mods: weapon mod sockets take any weapon mod', () => {
  const plan = planMods(profile(), manifest, 'gun', ['Minor Spec']);
  assert.deepEqual(plan.inserts.map((i) => [i.socketIndex, i.plugHash]), [[0, 71]]);
  assert.deepEqual(planMods(profile(), manifest, 'nothing', ['Minor Spec']).problems, ['This item has no mod sockets.']);
});
