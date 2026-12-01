import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { createStore } from './store.ts';
import { chatTitle } from './chats.ts';

const cfg = { apiKey: 'k', clientId: '123', clientSecret: 's' };

test('saves, lists newest first, reopens, and deletes chats', async () => {
  const app = createApp(cfg, createStore(await mkdtemp(join(tmpdir(), 'tri-'))), { wishList: async () => new Map() });
  const put = (id: string, q: string) => app.request(`/api/chats/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ turns: [{ role: 'user', content: q }, { role: 'assistant', content: 'ok' }] }),
  });
  assert.equal((await put('chat-aaaaaa', 'First question')).status, 200);
  await new Promise((f) => setTimeout(f, 5));
  assert.equal((await put('chat-bbbbbb', 'Second question')).status, 200);
  const list = await (await app.request('/api/chats')).json();
  assert.deepEqual(list.map((c: { title: string }) => c.title), ['Second question', 'First question']);
  assert.equal(list[0].turnCount, 2);
  const chat = await (await app.request('/api/chats/chat-aaaaaa')).json();
  assert.equal(chat.turns[0].content, 'First question');
  await app.request('/api/chats/chat-aaaaaa', { method: 'DELETE' });
  assert.equal((await app.request('/api/chats/chat-aaaaaa')).status, 404);
  assert.equal((await put('../etc', 'x')).status, 404); // not a route at all
  assert.equal((await put('BAD!id', 'x')).status, 400);
});

test('titles come from the first question, shortened', () => {
  assert.equal(chatTitle([{ role: 'user', content: '  What   should I\n dismantle? ' }]), 'What should I dismantle?');
  assert.ok(chatTitle([{ role: 'user', content: 'x'.repeat(100) }]).length <= 70);
});

test('stores chat images, archives chats, and deletes images with their chat', async () => {
  const app = createApp(cfg, createStore(await mkdtemp(join(tmpdir(), 'tri-'))), { wishList: async () => new Map() });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const up = await app.request('/api/chat-images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
  assert.equal(up.status, 200);
  const img = await up.json();
  assert.equal(img.mediaType, 'image/png');
  const got = await app.request(`/api/chat-images/${img.id}`);
  assert.equal(got.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), png);
  // Not an image: refused whatever the header says.
  assert.equal((await app.request('/api/chat-images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: '<svg/>' })).status, 415);
  assert.equal((await app.request('/api/chat-images/..%2Fchats')).status, 404);

  await app.request('/api/chats/chat-cccccc', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ turns: [{ role: 'user', content: 'What is this?', images: [img] }, { role: 'assistant', content: 'A gun.' }] }),
  });
  const patch = await app.request('/api/chats/chat-cccccc', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: true }) });
  assert.equal((await patch.json()).archived, true);
  const [listed] = await (await app.request('/api/chats')).json();
  assert.equal(listed.archived, true);
  assert.deepEqual((await (await app.request('/api/chats/chat-cccccc')).json()).turns[0].images, [img]);
  await app.request('/api/chats/chat-cccccc', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: false }) });
  assert.equal((await (await app.request('/api/chats')).json())[0].archived, undefined);
  await app.request('/api/chats/chat-cccccc', { method: 'DELETE' });
  assert.equal((await app.request(`/api/chat-images/${img.id}`)).status, 404);
});
