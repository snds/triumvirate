import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemSeasonOf, markRecordSeasons, seasonOptions } from './item-season.ts';

const season = {
  seasons: {
    '10': { name: 'Season of the Wish', number: 23, startDate: '2023-11-28T17:00:00Z', passes: [] },
    '11': { name: 'Episode: Heresy', number: 26, startDate: '2025-02-04T17:00:00Z', passes: [] },
    '12': { name: 'Future', number: 99, startDate: '2999-01-01T00:00:00Z', passes: [] },
  },
  passes: {}, artifacts: {}, progressions: {}, ranks: [],
};
const items = {
  1: { itemType: 3, collectibleHash: 101, displayProperties: { name: 'Wish-Keeper' } },
  2: { itemType: 3, collectibleHash: 102, displayProperties: { name: 'Old Gun' } },
  3: { itemType: 3, collectibleHash: 103, displayProperties: { name: 'Plain Gun' } },
} as never;
const extras = {
  1: { seasonHash: 11, watermark: '/w/heresy.png' },
  2: { watermark: '/w/heresy.png' },
  3: {},
};

test('seasons that started, newest first', () => {
  assert.deepEqual(seasonOptions({ season } as never, Date.parse('2026-01-01')).map((s) => s.number), [26, 23]);
});

test('an item takes its own season, then its watermark, else General', () => {
  const of = itemSeasonOf({ items, extras, season } as never);
  assert.equal(of(1), 26);
  assert.equal(of(2), 26);
  assert.equal(of(3), undefined);
});

test('records take a weapon season by name, or a season-named category', () => {
  const rec = (hash: number, name: string) => ({ hash, name, complete: false, redeemed: false, objectives: [], fraction: 0 });
  const screen = {
    catalysts: [{ hash: 1, name: 'Energy', progress: 0, completion: 1, records: [rec(1, 'Wish-Keeper Catalyst')] }],
    patterns: [{ hash: 2, name: 'Primary', progress: 0, completion: 1, records: [rec(2, 'Plain Gun')] }],
    triumphs: [{ hash: 3, name: 'Seasons', progress: 0, completion: 2, nodes: [{ hash: 4, name: 'Season of the Wish', progress: 0, completion: 1, records: [rec(3, 'Wishful')] }], records: [rec(4, 'Evergreen')] }],
    legacy: [],
    nearly: [rec(3, 'Wishful')],
  };
  markRecordSeasons(screen as never, { items, extras, season } as never);
  assert.equal((screen.catalysts[0]!.records[0] as { season?: number }).season, 26);
  assert.equal((screen.patterns[0]!.records[0] as { season?: number }).season, undefined);
  assert.equal((screen.triumphs[0]!.nodes[0]!.records[0] as { season?: number }).season, 23);
  assert.equal((screen.triumphs[0]!.records[0] as { season?: number }).season, undefined);
  assert.equal((screen.nearly[0] as { season?: number }).season, 23);
});
