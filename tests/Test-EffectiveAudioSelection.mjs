import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const moduleFile = new URL('../src/acoustics/vehicle/effective-audio-selection.mjs', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ids = ['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];

function setup(t) {
 const dir = fs.mkdtempSync(path.resolve(import.meta.dirname,'../.local/effective-audio-'));
 t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
 function write(file, value) {
  const bytes = typeof value === 'string' ? value : JSON.stringify(value);
  fs.writeFileSync(path.join(dir,file),bytes);
  return {path:file,sha256:hash(bytes)};
 }
 const ctrl = write('baseline.rel','graph: engine,exhaust; route master; gain 1; exhaust event A');
 const awc = write('baseline.awc','two genuine authored members');
 function role(modelHash, model, role) {
  return {modelHash,model,role,audio:{recipe:'granular',controls:[{id:'audible-graph',...ctrl}],
   slots:ids.map((id,i)=>role==='npc'&&[2,3].includes(i) ? {id,unused:true}
    : {id,...awc,streamId:i+1,rate:48000,frames:1200,codec:0})}};
 }
 const rows = [role(11,'one','player'),role(11,'one','npc'),role(22,'two','player')];
 const profile={stock:write('stock.json',{schema:1,rows}),layers:[],uncertainties:[]};
 const layer=(id,order,rows)=>({id,order,path:write(id+'.json',{schema:1,rows}).path});
 return {dir,profile,rows,layer,write};
}
async function read(dir,profile){
 assert.ok(fs.existsSync(moduleFile),'effective audio profile reader is available');
 const {loadEffectiveAudioProfile} = await import(moduleFile);
 return loadEffectiveAudioProfile({root:dir,profile});
}
const one = (result,hash,role) => result.rows.find(r=>r.modelHash===hash && r.role===role);

test('stock, cosmetic and byte-identical replacement compare exact audible bytes independent of origin',async t=>{
 const {dir,profile,rows,layer,write}=setup(t);
 let stock=await read(dir,profile);
 assert.deepEqual(stock.rows.map(r=>r.classification),['stock','stock','stock']);
 profile.layers=[layer('paint',1,[])];
 const copy=structuredClone(rows[0]);
 const other=write('override.awc',fs.readFileSync(path.join(dir,'baseline.awc'),'utf8'));
 copy.audio.slots.forEach(s=>Object.assign(s,other));
 profile.layers.push(layer('copy',2,[copy]));
 const seen=await read(dir,profile), p=one(seen,11,'player');
 assert.equal(p.classification,'stock'); assert.equal(p.selectedLayer,'copy');
 assert.equal(p.signature,one(stock,11,'player').signature); assert.equal(p.audio.slots[0].path,'override.awc');
 assert.equal(seen.liveMountObserved,false); assert.notEqual(seen.fingerprint,stock.fingerprint);
});

test('selected control changes, slot swaps and same-size bank edits change identity; unaffected sibling remains stock',async t=>{
 const {dir,profile,rows,layer,write}=setup(t);
 const custom=structuredClone(rows[0]);
 custom.audio.controls=[{id:'audible-graph',path:write('control.rel','graph: engine,exhaust; route rear; gain 2; exhaust event B').path}];
 const reroute=layer('reroute',2,[custom]);profile.layers=[reroute];
 const first=await read(dir,profile); assert.equal(one(first,11,'player').classification,'custom');
 assert.equal(one(first,11,'npc').classification,'stock');
 const swap=structuredClone(rows[0]);[swap.audio.slots[0].streamId,swap.audio.slots[1].streamId]=[2,1];
 profile.layers=[layer('swap',3,[swap]),reroute];
 const s=one(await read(dir,profile),11,'player');assert.equal(s.selectedLayer,'swap');assert.equal(s.classification,'custom');
 const body=write('packed.awc','1234');swap.audio.slots[3].path=body.path;delete swap.audio.slots[3].sha256;
 profile.layers=[layer('swap',3,[swap])];const a=await read(dir,profile);
 const f=path.join(dir,body.path),mt=fs.statSync(f).mtime;write(body.path,'5678');fs.utimesSync(f,mt,mt);
 const b=await read(dir,profile);assert.notEqual(one(a,11,'player').signature,one(b,11,'player').signature);
});

test('add-on stock donor preserves independent model and role, conflicting equal order and dynamic scope return unknown',async t=>{
 const {dir,profile,rows,layer,write}=setup(t);
 const addon={...rows[0],modelHash:33,model:'three'};
 const c=structuredClone(rows[0]);c.audio.controls=[{id:'audible-graph',...write('route.rel','revised')}];
 profile.layers=[layer('pack',1,[addon,c]),layer('tied',1,[rows[0]])];
 profile.uncertainties=[{modelHash:11,role:'npc',reason:'dynamic-script'}];
 const r=await read(dir,profile);
 assert.equal(one(r,33,'player').modelHash,33); assert.equal(one(r,33,'player').stockDonorModelHash,11);
 assert.equal(one(r,33,'player').classification,'stock'); assert.equal(one(r,11,'player').classification,'unknown');
 assert.equal(one(r,11,'npc').basis,'dynamic-script'); assert.equal(one(r,22,'player').classification,'stock');
 profile.layers=[layer('unordered',null,[c])];assert.equal(one(await read(dir,profile),11,'player').classification,'unknown');
});

test('incomplete, escaped and corrupted evidence cannot grant stock',async t=>{
 const {dir,profile,rows,layer,write}=setup(t);
 const row=structuredClone(rows[0]);
 row.audio.slots[2].path='lost.awc'; profile.layers=[layer('missing',1,[row])];
 assert.equal(one(await read(dir,profile),11,'player').classification,'unknown');
 row.audio.slots[2].path='../outside';profile.layers=[layer('escape',1,[row])];
 await assert.rejects(()=>read(dir,profile),/contain|relative|path/i);
 profile.layers=[];write('baseline.rel','changed');
 assert.equal(one(await read(dir,profile),11,'player').classification,'unknown');
 profile.stock.sha256='0'.repeat(64);await assert.rejects(()=>read(dir,profile),/stock|trust|digest/i);
});
