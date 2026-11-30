import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore, type Snapshot } from './store.ts';

const snap = (t: string) => ({ syncedAt: t, membershipType: 3, membershipId: '1', displayName: 'x', profile: {} }) as unknown as Snapshot;

test('returns the newest snapshot and caps how many are kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tri-'));
  const store = createStore(dir);
  assert.equal(await store.latestSnapshot(), undefined);
  for (let i = 0; i < 55; i++) {
    await store.saveSnapshot(snap(new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()));
  }
  assert.equal((await store.latestSnapshot())?.syncedAt, '2026-01-01T00:54:00.000Z');
  assert.equal((await readdir(join(dir, 'snapshots'))).length, 50);
});

test('token file round-trips and clears', async () => {
  const store = createStore(await mkdtemp(join(tmpdir(), 'tri-')));
  await store.writeTokens({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: 1, refreshExpiresAt: 2, bungieMembershipId: 'm' });
  assert.equal((await store.readTokens())?.accessToken, 'a');
  await store.clearTokens();
  assert.equal(await store.readTokens(), undefined);
});

test('the Bungie token file is readable by its owner only', { skip: process.platform === 'win32' }, async () => {
  const { mkdtemp, stat } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'store-'));
  const store = createStore(dir);
  await store.writeTokens({ accessToken: 'a', refreshToken: 'r', expiresAt: 0, refreshExpiresAt: 0 } as never);
  assert.equal((await stat(join(dir, 'tokens.json'))).mode & 0o077, 0, 'group/other can read the tokens');
  await store.writeTokens({ accessToken: 'b', refreshToken: 'r', expiresAt: 0, refreshExpiresAt: 0 } as never);
  assert.equal((await stat(join(dir, 'tokens.json'))).mode & 0o077, 0, 'a rewrite widened the mode');
});
