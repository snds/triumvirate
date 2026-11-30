import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GONE_AFTER, recentDrops, seedDrops, updateDrops } from './drops.ts';

const now = new Date('2026-11-30T12:00:00Z');
const later = (ms: number) => new Date(now.getTime() + ms);

test('a fresh ledger counts everything owned as old', () => {
  const l = seedDrops(['100', '200'], now);
  assert.equal(l.floor, '200');
  assert.deepEqual(recentDrops(l, new Date(0)), []);
});

test('new ids are dated when first seen; old ids turned up late are not', () => {
  const l = seedDrops(['100', '200'], now);
  // '150' is below the floor: an old vault item a sync missed before, not a drop.
  const r = updateDrops(l, ['100', '200', '150', '300'], later(60_000));
  assert.deepEqual(r.added, ['300']);
  assert.deepEqual(recentDrops(r.ledger, now).map((d) => d.instanceId), ['300']);
  assert.equal(recentDrops(r.ledger, later(120_000)).length, 0);
});

test('a briefly missing item keeps its date; a long gone one is forgotten', () => {
  let l = updateDrops(seedDrops(['100'], now), ['100', '300'], later(1000)).ledger;
  l = updateDrops(l, ['100'], later(2000)).ledger; // 300 dismantled or missed
  assert.deepEqual(recentDrops(l, now), []);
  const back = updateDrops(l, ['100', '300'], later(3000));
  assert.deepEqual(back.added, []);
  assert.equal(recentDrops(back.ledger, now)[0]!.at, later(1000).toISOString());
  const gone = updateDrops(updateDrops(l, ['100'], later(GONE_AFTER + 5000)).ledger, ['100'], later(GONE_AFTER + 6000));
  assert.equal('300' in gone.ledger.seen, false);
});

test('digest history backdates recent arrivals', () => {
  const l = seedDrops(['100', '200', '300', '400'], now, [
    { at: '2026-11-28T15:00:00Z', ids: ['100', '200'] },
    { at: '2026-11-29T15:00:00Z', ids: ['100', '200', '300', '50'] },
  ]);
  assert.equal(l.startedAt, '2026-11-28T15:00:00.000Z');
  assert.deepEqual(recentDrops(l, new Date(0)), [
    { instanceId: '400', at: now.toISOString() },
    { instanceId: '300', at: '2026-11-29T15:00:00.000Z' },
  ]);
  assert.equal('50' in l.seen, false);
});

test('unchanged syncs say so, so nothing is written', () => {
  const l = seedDrops(['100'], now);
  assert.equal(updateDrops(l, ['100'], later(1)).changed, false);
});
