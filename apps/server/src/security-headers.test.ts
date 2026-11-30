import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { securityHeaders } from './security-headers.ts';

const app = new Hono();
app.use('*', securityHeaders);
app.get('/api/bungie-img/*', (c) => c.body('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 200, { 'Content-Type': 'image/svg+xml' }));
app.get('/', (c) => c.html('<p>app</p>'));
app.get('/denied', (c) => c.text('no', 403));

test('every page refuses framing, sniffing, and full referrers', async () => {
  for (const path of ['/', '/denied']) {
    const res = await app.request(path);
    assert.equal(res.headers.get('x-frame-options'), 'DENY', path);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', path);
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/, path);
  }
});

test('a Bungie SVG opened directly cannot run script as this app', async () => {
  const res = await app.request('/api/bungie-img/common/destiny2_content/icons/x.svg');
  assert.match(res.headers.get('content-security-policy') ?? '', /\bsandbox\b/);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
});
