// node docs/performance/perf.mjs <dist> [css]: drag-lag and hover-frame measurements on the synthetic fixture (see README).
import fs from 'node:fs'; import path from 'node:path';
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs';
const dist = process.argv[2]; const FX = new URL('./fixture/', import.meta.url).pathname;
const MIME = { '.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.json':'application/json' };
const API = { '/api/inventory': fs.readFileSync(FX+'inventory.json','utf8'), '/api/chats':'[]','/api/community/appraisals':'{}','/api/loadouts':'[]','/api/watch':'{"entries":[],"hits":[]}','/api/status':'{"version":"f","uptime":1}' };
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport:{width:1600,height:1000}, deviceScaleFactor:1, serviceWorkers:'block' });
const page = await ctx.newPage();
page.on('pageerror', e=>console.error('pageerror',e.message));
await page.route('http://app.test/**', async (route) => {
  const u = new URL(route.request().url()); let p = u.pathname;
  if (p.startsWith('/api/bungie-img/')) return route.fulfill({ body: fs.readFileSync(FX+'img/i.png'), contentType:'image/png' });
  if (p.startsWith('/api/')) return route.fulfill({ body: API[p] ?? '{}', contentType:'application/json' });
  if (p==='/'||!path.extname(p)) p='/index.html';
  const f = path.join(dist,p); return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] ?? 'application/octet-stream' }) : route.fulfill({status:404,body:''});
});
if (process.argv[3]) await page.addInitScript((css)=>{document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=css;document.head.append(s);});}, process.argv[3]);
await page.goto('http://app.test/'); await page.waitForSelector('.tile[data-movable]'); await page.waitForTimeout(1500);
const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
console.log('tiles', await page.locator('.tile').count());
// Frame recorder
const startFrames = () => page.evaluate(() => { window.__f=[]; let last=performance.now(); const loop=(t)=>{ window.__f.push(t-last); last=t; if(window.__on) requestAnimationFrame(loop); }; window.__on=true; requestAnimationFrame(loop); });
const stopFrames = () => page.evaluate(() => { window.__on=false; const f=window.__f.slice(1).sort((a,b)=>a-b); const q=(p)=>f[Math.floor(f.length*p)]?.toFixed(1); return { frames:f.length, p50:q(.5), p95:q(.95), max:f.at(-1)?.toFixed(1), over50: f.filter(x=>x>50).length }; });

// 1) Drag lag: pointer vs ghost center, sampled the frame after each move.
const vt = page.locator('.vault .tile[data-movable], [data-drop-zone="vault"] .tile[data-movable]').nth(20);
const b = await vt.boundingBox(); let x=b.x+b.width/2, y=b.y+b.height/2;
await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+10,y+10);
await page.waitForSelector('.drag-ghost'); await startFrames();
const lags=[]; const t0=Date.now();
for (let i=0;i<60;i++){ x+= -12; y+= -6; await page.mouse.move(x,y);
  const c = await page.evaluate(()=>{ const r=document.querySelector('.drag-ghost').getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2]; });
  lags.push(Math.hypot(c[0]-x,c[1]-y)); }
const dragMs=Date.now()-t0; const df = await stopFrames(); await page.mouse.up();
lags.sort((a,b)=>a-b);
console.log('DRAG ghost-to-pointer px  p50', lags[30].toFixed(1), 'p95', lags[57].toFixed(1), 'max', lags[59].toFixed(1), '| 60 moves in', dragMs,'ms | frames', JSON.stringify(df));
await page.waitForTimeout(800);

// 2) Hover sweep across 60 vault tiles, ~40 ms per tile with mouse steps.
const tiles = page.locator('[data-drop-zone="vault"] .tile');
const boxes=[]; for (let i=0;i<60;i++) boxes.push(await tiles.nth(i).boundingBox());
await startFrames(); const t1=Date.now();
for (const bb of boxes){ await page.mouse.move(bb.x+bb.width/2, bb.y+bb.height/2, {steps:3}); }
await page.waitForTimeout(500); // let a hovercard open and settle
for (const bb of boxes.slice(0,20)){ await page.mouse.move(bb.x+bb.width/3, bb.y+bb.height/3, {steps:3}); await page.waitForTimeout(400); }
const hf = await stopFrames();
console.log('HOVER sweep', Date.now()-t1,'ms | frames', JSON.stringify(hf));
await browser.close();
