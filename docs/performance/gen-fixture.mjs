// Synthetic inventory for docs/performance/perf.mjs: 3 characters + a 550-item vault, no account data.
import fs from 'node:fs';
const buckets = [['Kinetic Weapons',1498876634,3],['Energy Weapons',2465295065,3],['Power Weapons',953998645,3],['Helmet',3448274439,2],['Gauntlets',3551918588,2],['Chest Armor',14239492,2],['Leg Armor',20886954,2],['Class Armor',1585787867,2]];
const tiers=['Legendary','Legendary','Legendary','Exotic','Rare'];
const dmg=['Kinetic','Solar','Arc','Void','Stasis','Strand'];
const chars=[0,1,2].map(i=>({id:'c'+i,className:['Titan','Hunter','Warlock'][i],classType:i,light:2000,lastPlayed:new Date(Date.now()-i*1e6).toISOString()}));
let n=0; const items=[];
const mk=(owner,location,b,equipped)=>{const t=tiers[n%5];items.push({location,owner,name:'Item '+n,type:b[2]===3?'Auto Rifle':b[0],bucket:b[0],bucketHash:b[1],power:1900+(n%100),equipped,itemHash:1000+n%300,instanceId:String(100000+n),icon:'/api/bungie-img/i.png',tier:t,itemType:b[2],classType:b[2]===2?n%3:3,damage:b[2]===3?dmg[n%6]:undefined,locked:n%4===0,movable:true,masterworked:n%7===0,gearTier:n%5+1,appraisal:n%3?{verdict:['god','good','meh'][n%3],pve:true,pvp:false,rollCount:2}:undefined});n++;};
for(const c of chars) for(const b of buckets){mk(c.id,c.className,b,true);for(let k=0;k<9;k++)mk(c.id,c.className,b,false);}
for(let k=0;k<550;k++) mk('vault','Vault',buckets[k%8],false);
const inv={signedIn:true,displayName:'Fixture',syncedAt:new Date().toISOString(),manifestVersion:'x',agentEnabled:false,characters:chars,account:{currencies:[],vault:{used:550,capacity:700}},items,cleanup:[]};
fs.mkdirSync(new URL('./fixture/img/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./fixture/inventory.json', import.meta.url),JSON.stringify(inv));
console.log(items.length);
// One plain 96x96 blue square stands in for every item's art.
import zlib from 'node:zlib';
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = ~0; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(96, 0); ihdr.writeUInt32BE(96, 4); ihdr.set([8, 6, 0, 0, 0], 8);
const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(96).fill([40, 90, 160, 255]).flat())]);
fs.writeFileSync(new URL('./fixture/img/i.png', import.meta.url), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(96).fill(row)))), chunk('IEND', Buffer.alloc(0))]));
