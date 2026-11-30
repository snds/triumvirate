# Triumvirate threat model

_Written 2026-11-30 during the security audit (framework 16, stage 1). Owner: Sean. Review again when a
new public path, a new outside fetch, or a second user is added._

## What we defend, and from whom

| Field | For this app |
|---|---|
| **Assets** | Sean's Bungie OAuth tokens (act as his Destiny account: move, equip, lock gear), the Anthropic API key (costs money), the Cloudflare Tunnel token, the Web Push private key, the MCP OAuth grants, and his gear and play data |
| **Data classification** | Confidential: the four credentials above. Internal: gear, loadouts, chats, digests. No payment data, no regulated personal data |
| **Adversaries** | (1) anyone on the internet, (2) a device on Sean's home network, (3) a web page or wish list the app or its chat model reads, (4) a compromised dependency or GitHub Action, (5) a stolen phone or laptop with a live Access session |
| **Out of scope** | Bungie, Anthropic and Cloudflare themselves; a compromised Unraid host (it holds everything anyway) |
| **Blast radius budget** | One leaked credential may reach only Sean's own gear and API spend. No credential may reach the Unraid host or other containers |

## Data flow and trust boundaries

```
 Sean's browser / phone ──HTTPS──▶ Cloudflare Access ──tunnel──▶ app container (Unraid) ──▶ bungie.net
                                   (signs Sean in,                │   checks the Access JWT    ──▶ api.anthropic.com
                                    adds a signed JWT)            │   on every request            (chat; the model's
 Claude (claude.ai) ──HTTPS──▶ Cloudflare (bypass for MCP paths) ─┘   except the MCP paths,         web_fetch/search run
                                                                      which check their own         on Anthropic's side)
 Home network ──────────────────────────▶ host port 8095 ─────────────▶ same gate, no JWT = 403   ──▶ wish list URLs (https)
                                                                      .data/ volume: tokens, snapshots, chats, keys
```

Trust boundaries: (B1) internet to Cloudflare, (B2) Cloudflare or the home network to the container,
(B3) the container to outside services, (B4) model output to the browser, (B5) GitHub Actions to the
image that runs on Unraid.

## Threats (STRIDE), ranked

| # | Threat | STRIDE | Rank | Control | Verified by |
|---|---|---|---|---|---|
| T1 | Someone reaches the app without signing in and acts as Sean | Spoofing, Elevation | High | `access.ts`: every request needs a Cloudflare Access JWT, checked for signature, issuer, audience and expiry, plus an email allowlist; server refuses to start on a non-loopback address without it | Read the enforcement point; `access.test.ts` (missing, wrong audience, wrong email, expired) |
| T2 | Internet caller abuses the public MCP OAuth paths (fill disk, push out Sean's Claude client, oversized bodies) | Denial of service | Medium | Body limits, at most 5 redirect addresses of 512 characters, trim never-connected clients first (this audit) | `mcp.test.ts`, fails before the fix |
| T3 | A stranger gets an MCP access token | Spoofing | High | Redirects limited to Claude's hosts and localhost; consent page stays behind Access; PKCE S256; single-use 5-minute codes; tokens stored hashed; refresh rotates | `mcp.test.ts` |
| T4 | Another site frames the consent page or app and tricks a click | Tampering | Medium | `frame-ancestors 'none'` and `X-Frame-Options: DENY` on every response (this audit) | `security-headers.test.ts`, `mcp.test.ts` |
| T5 | A web page the chat model reads makes it leak gear data through an auto-loading image | Information disclosure | Medium | Chat replies render images as links, never `<img>` (this audit) | `chat-markdown.test.ts`, fails before the fix |
| T6 | A web page talks the chat model into moving gear | Tampering | Low | The in-app chat has read tools only; move, equip and lock exist only on the MCP connector, where Claude asks before each one | Read `agent.ts` tool list |
| T7 | A moved or hijacked GitHub Action tag ships code into the image | Tampering (supply chain) | High | Every action pinned to a commit SHA; checkout token not persisted (this audit) | zizmor 1.33.1, now clean |
| T8 | A vulnerable or invented npm package | Tampering (supply chain) | Medium | `pnpm audit`, osv-scanner in CI, new-deps check | Tool output (see audit report) |
| T9 | Tokens read off disk by another process or user | Information disclosure | Low | `tokens.json` and `mcp-auth.json` written 0600 (this audit); MCP tokens stored hashed | `store.test.ts` |
| T10 | A Bungie SVG served from our address runs script | Tampering | Low | Sandboxing CSP on `/api/bungie-img/*`; only `common/` and `img/` paths with image extensions | `security-headers.test.ts` |
| T11 | A container escape or a bug turns into root on Unraid | Elevation | Medium | **Open: the container runs as root** (decision for Sean) | n/a |
| T12 | `cloudflared:latest` and the app's `:latest` tag change under us | Tampering | Low | **Open: pin by digest** (decision for Sean) | n/a |
| T13 | A wish list URL points at a service inside the home network | Information disclosure (SSRF) | Low | Only https; only Sean can add lists (behind Access) | Read `wishlist-cache.ts` |

## Auth decision table

| Route group | Principal | How they prove it | Rule | Enforced at |
|---|---|---|---|---|
| `/healthz` | anyone | nothing | returns "ok", no data | `main.ts`, before the gate |
| Icons, favicon, apple-touch-icon | anyone | nothing | app artwork only | `access.ts` `PUBLIC_PATHS` |
| `/mcp` | Claude on Sean's behalf | Bearer token from the MCP OAuth flow | token hash matches a live grant | `mcp.ts` `bearer()` |
| `/oauth/register`, `/oauth/token`, `/.well-known/oauth-*` | anyone (OAuth plumbing) | nothing / PKCE verifier / refresh token | Claude redirect hosts only; codes single-use; refresh rotates | `mcp.ts` |
| `/oauth/authorize` (consent) | Sean | Cloudflare Access JWT | allowlisted email | `access.ts` |
| Everything else (`/api/*`, `/auth/*`, the web app) | Sean | Cloudflare Access JWT | allowlisted email | `access.ts` |

There is one user, so there are no per-object or per-tenant checks: anyone past the gate is Sean.
That is the design, and the reason the gate must never be removed.

## Accepted risks

None yet. Items T11 and T12 wait on Sean's decision; see the audit report.
