import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {world,tileInput,clone} from './fixtures/WorldFixtures.mjs';
import {compatibility,digest,loadedView,validateTile,connectivityContract} from '../src/acoustics/research/world-cache-format.mjs';
import {buildPersistentTile} from '../src/acoustics/research/world-cache-build.mjs';
import {BoundedTileStore,encodeTile,decodeTile} from '../src/acoustics/research/world-cache-store.mjs';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'richaudio-cache-owned-'));fs.mkdirSync(path.join(root,'.local'));
function store(options){const dir=fs.mkdtempSync(path.join(root,'.local','cache-'));return new BoundedTileStore(root,dir,options);}
const tile=()=>buildPersistentTile(tileInput()).tile;
const raw=text=>{const b=Buffer.from(text),h=createHash('sha256').update(b).digest('hex');return Buffer.concat([Buffer.from('RichAudio-Acoustic-Tile\n1\n'+h+'\n'+b.length+'\n'),b]);};
test('two original inferred patches serialize and recover without losing uncertainty',()=>{const t=tile(),s=store(),put=s.put(t),r=s.get(put.key,world());assert.equal(r.status,'loaded');assert.deepEqual(r.view.tile,t);assert.equal(r.view.knowledge,'historical');assert.equal(r.view.current,false);assert.equal(r.view.authoritative,false);assert.equal(r.view.tile.patches[0].material,'unknown');assert.equal(r.view.tile.groups[0].streamingGeneration,'unavailable');assert.equal(r.collisionQueries,0);assert.equal(r.reconstructionCalls,0);});
test('cache serialization is deterministic and checksum is verified',()=>{const t=tile(),a=encodeTile(t);assert.deepEqual(a,encodeTile(t));assert.deepEqual(decodeTile(a),t);a[a.length-10]^=1;assert.throws(()=>decodeTile(a),/checksum/);});
test('matching runtime fingerprints never prove every installed map mod detected',()=>{const a=world();a.evidence='partial-runtime';a.environment='story-mode';const t=clone(tile());t.world=a;const r=loadedView(t,clone(a));assert.equal(r.compatibility,'uncertain');assert.equal(r.knowledge,'historical');assert.equal(r.authoritative,false);});
test('1 unmodified declared synthetic world permits historical reuse only',()=>{const r=compatibility(world(),world(),'tile-a');assert.equal(r.state,'compatible-declared');assert.equal(loadedView(tile(),world()).current,false);});
for(const [label,changed] of [['2 added building','building-v2'],['3 removed building','removed'],['4 new tunnel','tunnel'],['5 road elevation','road-height']])test(label+' invalidates affected tile and preserves unrelated historical data',()=>{const a=world(),b=world();a.resources.push({id:'local-map',fingerprint:digest('v1'),scope:['tile-a']});b.resources.push({id:'local-map',fingerprint:digest(changed),scope:['tile-a']});assert.equal(compatibility(a,b,'tile-a').state,'invalid');assert.equal(compatibility(a,b,'tile-b').state,'compatible-declared');});
test('6 replacement map cannot silently share the prior identity',()=>{const a=world(),b=world();b.mapFamily='replacement-world';assert.notEqual(digest(a),digest(b));assert.equal(compatibility(a,b,'tile-a').state,'invalid');});
test('7 new interior invalidates environment-scoped records',()=>{const b=world();b.interior='new-interior';assert.equal(compatibility(world(),b,'tile-a').state,'invalid');});
test('8 change without manifest update remains uncertain for real installations',()=>{const a=world();a.evidence='partial-runtime';a.environment='story-mode';assert.equal(compatibility(a,clone(a),'tile-a').state,'uncertain');});
test('9 static permanence cannot be fabricated for potentially moving/destructible observations',()=>{const t=clone(tile());t.patches[0].permanence='static-verified';assert.throws(()=>validateTile(t));});
test('10 visual-only geometry is not synthesized when collision samples are absent',()=>{const i=tileInput();i.groups[0].Samples=[];i.groups[0].TraceCalls=0;i.groups[0].Completion='stopped';assert.throws(()=>buildPersistentTile(i),/unqualified/);});
test('incompatible build/schema/algorithm/coordinate records are rejected',()=>{for(const [k,v] of [['build','different'],['schema',2],['algorithm','v2'],['coordinates','metres']]){const b=world();b[k]=v;assert.throws(()=>compatibility(world(),b,'tile-a'));}});
test('declared resource change with unknown scope invalidates every affected world candidate conservatively',()=>{const b=world();b.resources[0].fingerprint=digest('changed');assert.equal(compatibility(world(),b,'tile-b').state,'invalid');});
test('loading incompatible but well-formed identity returns invalid, not current geometry',()=>{const s=store(),p=s.put(tile()),w=world();w.mapFamily='other';const r=s.get(p.key,w);assert.equal(r.status,'incompatible');assert.equal(r.view.knowledge,'invalid');assert.equal(r.view.authoritative,false);});
test('missing, malformed and truncated cache files fail gracefully',()=>{const s=store();assert.equal(s.get('0'.repeat(64),world()).status,'missing');assert.equal(s.get('../bad',world()).status,'rejected');for(const bytes of [Buffer.alloc(0),Buffer.from('garbage'),encodeTile(tile()).subarray(0,100)])assert.throws(()=>decodeTile(bytes));});
test('unsupported header versions and oversized buffers are rejected before unbounded parsing',()=>{assert.throws(()=>decodeTile(Buffer.alloc(262145)));const a=encodeTile(tile());a[a.indexOf(10)+1]=50;assert.throws(()=>decodeTile(a));});
test('a checksum-valid malicious document still faces schema and executable-key rejection',()=>{for(const mutate of [t=>t.version=2,t=>t.authoritative=true,t=>t.patches[0].center=[NaN,0,0],t=>t.patches[0].sourceIds[0]='wrong',t=>t.world.environment='C:/private',t=>t.patches[0].footprint.push(...Array(10).fill([0,0,0]))]){const t=clone(tile());mutate(t);assert.throws(()=>encodeTile(t));assert.throws(()=>decodeTile(raw(JSON.stringify(t))));}assert.throws(()=>decodeTile(raw('{"__proto__":{"polluted":true}}')),/unsafe/);assert.throws(()=>decodeTile(raw('['.repeat(20)+'0'+']'.repeat(20))),/nesting/);assert.equal({}.polluted,undefined);});
test('atomic interrupted writes remain pending and never appear as loaded cache',()=>{const s=store(),p=s.put(tile(),{interruptBeforePublish:true});assert.equal(p.published,false);assert.equal(s.get(p.key,world()).status,'missing');assert.equal(fs.readdirSync(s.directory).filter(x=>x.endsWith('.pending')).length,1);});
test('immutable records reject overwrites without modifying original data',()=>{const s=store(),t=tile(),p=s.put(t),bytes=fs.readFileSync(path.join(s.directory,p.key+'.ratile'));assert.throws(()=>s.put(t),/exists/);assert.deepEqual(fs.readFileSync(path.join(s.directory,p.key+'.ratile')),bytes);});
test('file and byte quotas include pending/corrupt entries',()=>{const s=store({maxFiles:1});s.put(tile());const t=clone(tile());t.id='tile-b';assert.throws(()=>s.put(t),/budget/);const small=store({maxBytes:1024});assert.throws(()=>small.put(tile()),/budget/);});
test('LRU memory residency is bounded independently from on-disk tiles',()=>{const s=store({resident:1});for(const name of ['tile-a','tile-b','tile-c']){const t=buildPersistentTile(tileInput(name)).tile,p=s.put(t);assert.equal(s.get(p.key,world()).status,'loaded');assert.equal(s.resident.size,1);}assert.equal(s.inventory().files,3);});
test('symlink/junction and public paths are rejected without following their targets',()=>{
 assert.throws(()=>new BoundedTileStore(root,path.join(root,'public')),/private \.local path required/);
 const directory=fs.mkdtempSync(path.join(root,'.local','own-'));
 const linkedDirectory=path.join(root,'.local','link');
 const windows=process.platform==='win32';
 fs.symlinkSync(directory,linkedDirectory,windows?'junction':'dir');
 try{assert.throws(()=>new BoundedTileStore(root,linkedDirectory),/linked storage path rejected/);}
 finally{fs.unlinkSync(linkedDirectory);}

 const cache=store(),key='0'.repeat(64);
 const danglingEntry=path.join(cache.directory,key+'.ratile');
 // Windows junctions exercise the same link guard without file-symlink privileges.
 fs.symlinkSync(path.join(directory,'missing'),danglingEntry,windows?'junction':'file');
 try{
  assert.equal(fs.lstatSync(danglingEntry).isSymbolicLink(),true);
  assert.equal(fs.existsSync(danglingEntry),false,'the link target must be absent');
  const result=cache.get(key,world());
  assert.equal(result.status,'rejected');
  assert.match(result.reason,/linked storage path rejected/);
 }finally{fs.unlinkSync(danglingEntry);}
});
test('immutable historical views cannot be silently promoted',()=>{const r=loadedView(tile(),world());assert.throws(()=>r.current=true);assert.throws(()=>r.tile.patches[0].basis='authoritative');});
test('cached support cannot widen the original fit rule, collapse to a point or self-cross',()=>{for(const mutate of [p=>p.planeTolerance=.1,p=>p.footprint=p.footprint.map(()=>[...p.center]),p=>p.footprint=[p.footprint[0],p.footprint[2],p.footprint[1],p.footprint[3]]]){const t=clone(tile());mutate(t.patches[0]);assert.throws(()=>decodeTile(raw(JSON.stringify(t))));}});
test('wider-area connectivity contract refuses to invent a city from sparse patches',()=>{const c={version:1,worldKey:digest(world()),nodes:[],links:[],coverage:'unknown'};assert.equal(connectivityContract(c).links.length,0);c.nodes.push({id:'road-node'});assert.throws(()=>connectivityContract(c));});
test('cache loader dependency path contains no reconstruction, game APIs or executable deserialization',()=>{const code=fs.readFileSync(new URL('../src/acoustics/research/world-cache-store.mjs',import.meta.url),'utf8');assert(!/world-cache-build|fitPlane|independentPatch|World\.|NativeFunction|eval\(|new Function|child_process/.test(code));assert.match(code,/JSON\.parse/);});
test('publication screening rejects private cache envelopes even with a misleading extension',()=>{
 const dir=fs.mkdtempSync(path.join(root,'.local','audit-')),git=(...args)=>execFileSync('git',args,{cwd:dir,stdio:'pipe'});
 git('init');fs.writeFileSync(path.join(dir,'README.md'),'Original synthetic publication fixture.\n');git('add','README.md');git('-c','user.name=RichAudio Development','-c','user.email=noreply@richaudio.invalid','commit','-m','Original fixture');
 const auditor=fileURLToPath(new URL('../tools/Audit-Repository.mjs',import.meta.url)),run=()=>spawnSync(process.execPath,[auditor,'--current'],{cwd:dir,encoding:'utf8'});assert.equal(run().status,0);
 fs.writeFileSync(path.join(dir,'innocent.txt'),encodeTile(tile()));fs.writeFileSync(path.join(dir,'hidden.ratile'),'Original synthetic placeholder');fs.writeFileSync(path.join(dir,'unfinished.pending'),'Original synthetic placeholder');git('add','innocent.txt','hidden.ratile','unfinished.pending');
 const result=run();assert.equal(result.status,2);const summary=JSON.parse(result.stdout);assert.equal(summary.counts['binary-or-restricted-asset-review'],3);assert.equal(summary.pushAllowed,false);
});
