import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTools, enrichBuilds, serverToolStatus, toMessages, WRITE_TOOLS, type AgentActions, type AgentContext, type ChatImage } from './agent.ts';

const ctx: AgentContext = {
  displayName: 'Guardian',
  characters: [{ id: 'c1', className: 'Warlock', classType: 2, light: 2010, lastPlayed: '2026-11-24' }],
  items: [
    { location: 'Vault', owner: 'vault', name: 'Sunshot', type: 'Hand Cannon', bucket: 'Energy Weapons', equipped: false,
      itemHash: 1, instanceId: 'a', tier: 'Exotic', itemType: 3, classType: 3, locked: false, damage: 'Solar',
      intrinsic: { name: 'Sunburn', active: true, description: 'Kills cause explosions.' },
      perks: [[{ name: 'Sun Blast', active: true, description: 'Explodes.' }]], appraisal: { verdict: 'unrated', pve: false, pvp: false, rollCount: 0 } },
    { location: 'Vault', owner: 'vault', name: 'Fatebringer', type: 'Hand Cannon', bucket: 'Kinetic Weapons', equipped: false,
      itemHash: 2, instanceId: 'b', tier: 'Legendary', itemType: 3, classType: 3, locked: false, damage: 'Kinetic',
      appraisal: { verdict: 'god', pve: true, pvp: false, rollCount: 9 } },
  ],
  cleanup: [],
};
const tools = Object.fromEntries(buildTools(() => ctx).map((t) => [t.name, t]));
// Each tool's input type differs; tests call them through one loose signature.
const run = async (name: string, input: object) =>
  JSON.parse(String(await (tools[name]!.run as (i: object) => Promise<unknown>)(input)));

test('search_items matches every word and filters by verdict', async () => {
  const solar = await run('search_items', { query: 'solar hand' });
  assert.deepEqual(solar.items.map((i: { name: string }) => i.name), ['Sunshot']);
  const god = await run('search_items', { query: '', verdict: 'god' });
  assert.deepEqual(god.items.map((i: { name: string }) => i.name), ['Fatebringer']);
});

test('get_item returns perks, and a clear error for an unknown id', async () => {
  const item = await run('get_item', { id: 'a' });
  assert.deepEqual(item.perks, [['Sun Blast (slotted)']]);
  const missing = await run('get_item', { id: 'zzz' });
  assert.match(missing.error, /No item/);
});

test('inventory_summary lists exotics and counts', async () => {
  const s = await run('inventory_summary', {});
  assert.equal(s.itemCounts.Vault, 2);
  assert.deepEqual(s.exotics.map((i: { name: string }) => i.name), ['Sunshot']);
});

test('enrichBuilds adds subclass icons and drops items the player does not own', () => {
  const c: AgentContext = {
    ...ctx,
    characters: [{ ...ctx.characters[0]!, stats: [{ name: 'Grenade', value: 100, icon: 'g.png' }] }],
    subclass: { options: new Map(), byName: new Map([['nova bomb', { name: 'Nova Bomb', icon: 'n.png' }]]) },
  };
  const out = enrichBuilds(
    'Try this:\n```build\n{"name":"Nova","super":"nova bomb","aspects":["Made Up"],"weapons":[{"id":"a"},{"id":"nope"}],"statPriority":["Grenade"]}\n```',
    c,
  );
  const json = JSON.parse(/```build\n(.*)\n```/.exec(out)![1]!);
  assert.deepEqual(json.super, { name: 'Nova Bomb', icon: 'n.png' }); // JSON drops undefined
  assert.deepEqual(json.aspects, [{ name: 'Made Up' }]);
  assert.deepEqual(json.weapons, [{ id: 'a' }]);
  assert.deepEqual(json.statPriority, [{ name: 'Grenade', icon: 'g.png' }]);
});

test('subclass_options explains when data is missing', async () => {
  const r = await run('subclass_options', { class: 'Warlock', element: 'Void' });
  assert.match(r.error, /loading/);
});

test('get_item names the exotic perk and what slotted perks do', async () => {
  const item = await run('get_item', { id: 'a' });
  assert.deepEqual(item.exoticPerk, { name: 'Sunburn', does: 'Kills cause explosions.' });
  assert.deepEqual(item.slottedPerks, [{ name: 'Sun Blast', does: 'Explodes.' }]);
});

test('community tools read the crawl, mark owned gear, and say when there is no data', async () => {
  const c: AgentContext = {
    ...ctx,
    items: [...ctx.items, { location: 'Vault', owner: 'vault', name: 'Nothing Manacles', type: 'Gauntlets', bucket: 'Gauntlets', equipped: false,
      itemHash: 3, instanceId: 'n', tier: 'Exotic', itemType: 2, classType: 2, locked: false }],
    community: {
      builds: async () => ({ builtAt: 'now', samples: 50, usage: [
        { classType: 2, activity: 'endgame', exotic: 3, name: 'Nothing Manacles', players: 9, share: 0.123, stats: ['Grenade', 'Weapons', 'Health'], subclass: 'Voidwalker' },
        { classType: 1, activity: 'endgame', exotic: 4, name: 'Star-Eater Scales', players: 20, share: 0.3, stats: ['Super'] },
      ] }),
      weapons: async () => ({ builtAt: 'now', samples: 50, weapons: [
        { itemHash: 2, name: 'Fatebringer', type: 'Hand Cannon', tier: 'Legendary', copies: 7, share: 0.07 },
      ] }),
    },
  };
  const t = Object.fromEntries(buildTools(() => c).map((x) => [x.name, x]));
  const call = async (name: string, input: object) => JSON.parse(String(await (t[name]!.run as (i: object) => Promise<unknown>)(input)));
  const b = await call('community_builds', { class: 'Warlock' });
  assert.deepEqual(b.builds, [{ exotic: 'Nothing Manacles', activity: 'endgame', players: 9, sharePct: 12.3, subclass: 'Voidwalker', topStats: ['Grenade', 'Weapons', 'Health'], owned: 'n' }]);
  const w = await call('community_weapons', { activity: 'pve-endgame' });
  assert.equal(w.weapons[0].sharePct, 7);
  assert.deepEqual(w.weapons[0].yours.map((i: { id: string }) => i.id), ['b']);
  // No crawl: a clear message pointing at the web.
  const none = await run('community_builds', { class: 'Warlock' });
  assert.match(none.error, /Search the web/);
});

test('server tool status names the search or the site', () => {
  assert.equal(serverToolStatus({ name: 'web_search', json: '{"query":"wavesplitter build"}' }), 'Searching the web for "wavesplitter build"');
  assert.equal(serverToolStatus({ name: 'web_fetch', json: '{"url":"https://www.light.gg/db/items/1"}' }), 'Reading light.gg');
  assert.equal(serverToolStatus({ name: 'web_search', json: '{"que' }), 'Searching the web');
  assert.equal(serverToolStatus({ name: 'code_execution', json: '{}' }), 'Sorting through search results');
});

test('sends attached screenshots as image blocks, newest first within the limit', async () => {
  const img = (id: string) => ({ id, mediaType: 'image/png' as const });
  const load = async (i: ChatImage) => (i.id === 'img-missing' ? undefined : { data: `b64-${i.id}`, mediaType: i.mediaType });
  const old = Array.from({ length: 8 }, (_, n) => img(`img-old${n}`));
  const msgs = await toMessages([
    { role: 'user', content: 'first', images: old },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: '', images: [img('img-new'), img('img-missing')] },
  ], load);
  assert.equal(msgs[1]!.content, 'ok');
  const last = msgs[2]!.content as { type: string; text?: string; source?: { data: string } }[];
  assert.equal(last[0]!.source!.data, 'b64-img-new');
  // A blank message with a picture still asks something; a lost file is mentioned, not dropped silently.
  assert.match(last.at(-1)!.text!, /A screenshot was attached here earlier\.\]\nWhat do you see/);
  const first = msgs[0]!.content as { type: string; text?: string }[];
  assert.equal(first.filter((b) => b.type === 'image').length, 7); // 8 total, the newest one used a slot
  assert.match(first.at(-1)!.text!, /^\[A screenshot was attached/);
});

test('gear tools: call the actions, say what they do, report refusals as data, and flag a change', async () => {
  const calls: unknown[][] = [];
  const actions = new Proxy({}, {
    get: (_, name) => async (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (name === 'setMods') throw new Error('Subclass and mod changes only work in orbit.');
      return { ok: true };
    },
  }) as AgentActions;
  const status: string[] = [];
  let changed = 0;
  const tools = buildTools(() => ({ ...ctx, actions }), (s) => status.push(s), () => changed++);
  const byName = new Map(tools.map((t) => [t.name, t]));
  // Every tool that changes gear is marked for MCP, and every marked name is a real tool.
  for (const name of WRITE_TOOLS) assert.ok(byName.has(name), name);

  const eq = await byName.get('equip_items')!.run({ ids: ['6917529123456789'], characterId: 'c1' } as never);
  assert.deepEqual(JSON.parse(eq as string), { ok: true });
  assert.deepEqual(calls[0], ['equip', ['6917529123456789'], 'c1']);
  assert.match(status.at(-1)!, /Equipping .* on your Warlock/);
  assert.equal(changed, 1);

  const mods = await byName.get('set_mods')!.run({ id: '1', mods: ['Grenade Mod'] } as never);
  assert.match(JSON.parse(mods as string).error, /orbit/);

  await byName.get('list_loadouts')!.run({} as never);
  assert.equal(changed, 1, 'reading loadouts changes nothing');

  // Without actions (tests, read-only callers) the tools say so instead of throwing.
  const readOnly = buildTools(() => ctx).find((t) => t.name === 'set_subclass')!;
  assert.match(JSON.parse(await readOnly.run({ characterId: 'c1', setup: {} } as never) as string).error, /isn't available/);
});

test('inventory_summary gives character ids, which the gear tools need', async () => {
  const out = JSON.parse(await buildTools(() => ctx).find((t) => t.name === 'inventory_summary')!.run({} as never) as string);
  assert.equal(out.characters[0].id, 'c1');
});
