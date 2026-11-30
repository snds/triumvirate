// Browser-side safety headers for every response, set before the Access gate so its 403 pages get
// them too. They don't replace the gate; they stop a few tricks that work even when the gate holds:
// another site framing the app to trick a click (clickjacking), the browser guessing a file's type,
// and full page addresses leaking to the sites you follow links to.
import type { MiddlewareHandler } from 'hono';

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Bungie images (some are SVG) are served from our own address. If one ever held script, opening it
  // directly would run it as this app; `sandbox` stops that, and images still draw normally in pages.
  if (c.req.path.startsWith('/api/bungie-img/')) c.header('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  else if (!c.res.headers.has('Content-Security-Policy')) c.header('Content-Security-Policy', "frame-ancestors 'none'");
};
