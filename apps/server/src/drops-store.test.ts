import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recentDrops } from '@triumvirate/core';
import { createDropsStore } from './drops-store.ts';

test('starts from the saved digests, then dates new arrivals and keeps them on disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'drops-'));
  await mkdir(join(dir, 'digests'));
  await writeFile(join(dir, 'digests', '2026-11-28.json'), JSON.stringify({ date: '2026-11-28', builtAt: '2026-11-28T15:00:00.000Z', seen: ['10', '20'] }));
  await writeFile(join(dir, 'digests', '2026-11-29.json'), JSON.stringify({ date: '2026-11-29', builtAt: '2026-11-29T15:00:00.000Z', seen: ['10', '20', '30'] }));
  const s = createDropsStore(dir);
  const now = new Date('2026-11-30T12:00:00Z');
  assert.deepEqual(await s.record(['10', '20', '30'], now), []);
  assert.deepEqual(await s.record(['10', '20', '30', '40', '5'], new Date('2026-11-30T13:00:00Z')), ['40']);
  const again = await createDropsStore(dir).read();
  assert.deepEqual(recentDrops(again!, new Date('2026-11-23T00:00:00Z')).map((d) => d.instanceId), ['40', '30']);
});
