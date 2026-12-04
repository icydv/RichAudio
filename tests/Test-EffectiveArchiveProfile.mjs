import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {writePlainRpf as rpf} from './fixtures/EffectiveArchiveProfile.mjs';
import {loadEffectiveAudioProfile,resolveEffectiveAudio} from '../src/acoustics/vehicle/effective-audio-selection.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const slots=['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
const archive='update/x64/dlcpacks/test/dlc.rpf';

function fixture(t,actualGame=null) {
  const parent=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(parent,'ra-archive-profile-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(root)),parent);
    assert.ok(path.basename(root).startsWith('ra-archive-profile-'));
    fs.rmSync(root,{force:true,recursive:true});
  });
  function write(name,bytes) {
    const file=path.join(root,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,bytes);
    return {path:name,sha256:sha(bytes)};
  }
  function json(name,value) {return write(name,Buffer.from(JSON.stringify(value)));}
  const buildBytes=actualGame?fs.readFileSync(path.join(actualGame,'GTA5_Enhanced.exe')):Buffer.from('Authored Enhanced mirror fixture');
  write('game/GTA5_Enhanced.exe',buildBytes);
  function enable() {
    for (const [name,marker] of [['OpenRPF.asi','Authored inert OpenRPF marker'],['dinput8.dll','Authored inert ASI loader marker']])
      write('game/'+name,actualGame?fs.readFileSync(path.join(actualGame,name)):Buffer.from(marker));
  }
  const scopes=['player','npc'].map(role=>({modelHash:101,model:'one',role}));
  function version(name,gain,cosmetic=false,omitGraph=false) {
    const bank=Buffer.from('projected original authored PCM'), gains=Buffer.from(JSON.stringify({gain}));
    const npcGains=Buffer.from('npc original controls');
    const inner=[['bank.awc',bank],['npc.rel',npcGains,true]];
    if(!omitGraph)inner.push(['player.rel',gains,true]);
    const outer=rpf([['media.rpf',rpf(inner)],['paint.dat',Buffer.from(cosmetic?'silver':'yellow')]]);
    const rows=scopes.map(row=>{
      const member=(id,filename,bytes)=>({id,member:['media.rpf',filename],...write('projection/'+name+'/'+filename,bytes)});
      const control=row.role==='player'?member('engine-graph','player.rel',gains):member('engine-graph','npc.rel',npcGains);
      return {...row,audio:{recipe:'granular',controls:[control],slots:slots.map((id,index)=>{
        if (row.role==='npc' && [2,3].includes(index))return {id,unused:true};
        return {...member(id,'bank.awc',bank),streamId:index+1,frames:1000,rate:24000,codec:0};
      })}};
    });
    return {outer,rows,...json(name+'.json',{schema:1,rows}),archiveSha256:sha(outer)};
  }
  const stock=version('stock',1),custom=version('custom',2),paint=version('paint',1,true),missing=version('missing',2,false,true);
  write('game/'+archive,stock.outer);
  const registry={schema:1,logicalArchive:archive,rule:actualGame?'enhanced-openrpf-0.1-mirror-v1':'authored-openrpf-mirror-v1',
    expectedBuildSha256:sha(buildBytes),stockArchiveSha256:stock.archiveSha256,scopes,
    closedFiles:[{path:'GTA5_Enhanced.exe',sha256:sha(buildBytes)},{path:archive,sha256:stock.archiveSha256}],
    projections:[custom,paint,missing].map(({archiveSha256,path,sha256})=>({archiveSha256,path,sha256}))};
  const profile={stock:{path:stock.path,sha256:stock.sha256},
    archiveMount:{registry:json('registry.json',registry),gameRoot:'game'}};
  return {root,write,enable,stock,custom,paint,missing,registry,profile,
    read:()=>loadEffectiveAudioProfile({root,profile}),
    setArchive:bytes=>write('game/mods/'+archive,bytes),
    saveRegistry:()=>{profile.archiveMount.registry=json('registry.json',registry);}};
}
test('physical nested RPF member and whole-archive mirror bind stock, copy, cosmetic and changed controls',t=>{
  const f=fixture(t);
  const baseline=f.read();
  assert.deepEqual(baseline.rows.map(r=>r.classification),['stock','stock']);
  assert.equal(baseline.rows[0].physicalMembers[0].archive,archive);
  f.enable();f.setArchive(f.stock.outer);
  const same=f.read();
  assert.equal(same.rows[0].selectedLayer,'openrpf-mirror');
  assert.equal(same.rows[0].signature,baseline.rows[0].signature);
  assert.equal(same.rows[0].physicalMembers[0].archive,'mods/'+archive);
  f.setArchive(f.paint.outer);
  assert.deepEqual(f.read().rows.map(r=>r.classification),['stock','stock']);
  f.setArchive(f.custom.outer);
  const changed=f.read();
  assert.deepEqual(changed.rows.map(r=>r.classification),['custom','stock']);
  assert.equal(changed.rows[0].physicalMembers[1].sha256,baseline.rows[0].physicalMembers[1].sha256);
  assert.deepEqual(changed.rows[0].physicalMembers[0].members,['media.rpf','player.rel']);
  assert.notEqual(changed.rows[0].physicalMembers[0].sha256,baseline.rows[0].physicalMembers[0].sha256);
  assert.ok(changed.watchFiles.includes(path.join(f.root,'game','mods',archive)));
  assert.equal(changed.liveMountObserved,false);
  assert.equal(changed.nativeTakeoverAuthorized,false);
  f.profile.archiveMount.profile='Vanilla';
  const reference=f.read();
  assert.equal(reference.referenceMount.basis,'explicit-vanilla-reference');
  assert.equal(reference.archiveMount.basis,'whole-archive-mirror');
  assert.deepEqual(reference.rows.map(r=>[r.classification,r.referenceClassification]),[['unknown','stock'],['stock','stock']]);
  assert.equal(reference.rows[0].basis,'active-audio-differs-from-vanilla-reference');
  assert.equal(reference.rows[0].audio,null);
  fs.unlinkSync(path.join(f.root,'game','mods',archive));
  assert.equal(f.read().rows[0].signature,baseline.rows[0].signature);
});
test('missing winning members, unrecognised archive bytes, new loaders and mismatched build remain held',t=>{
  const f=fixture(t);f.enable();f.setArchive(f.missing.outer);
  assert.deepEqual(f.read().rows.map(r=>r.classification),['unknown','stock']);
  const replaced=Buffer.from(f.custom.outer);replaced[replaced.length-1]^=1;
  const target=path.join(f.root,'game','mods',archive);
  f.setArchive(f.custom.outer);const previous=fs.statSync(target);
  f.setArchive(replaced);fs.utimesSync(target,previous.atime,previous.mtime);
  assert.equal(f.read().rows[0].basis,'unverified-winning-archive-projection');
  f.setArchive(f.custom.outer);
  f.write('game/scripts/unknown.lua','authored dynamic indicator');
  assert.deepEqual(f.read().rows.map(r=>r.classification),['unknown','unknown']);
  f.profile.archiveMount.profile='Vanilla';
  const requested=f.read();
  assert.equal(requested.referenceMount.basis,'explicit-vanilla-reference');
  assert.equal(requested.archiveMount.state,'unknown');
  assert.deepEqual(requested.rows.map(r=>[r.classification,r.referenceClassification]),[['unknown','stock'],['unknown','stock']]);
  f.write('game/GTA5_Enhanced.exe','other build');
  assert.equal(f.read().rows[0].classification,'unknown');
});
test('stock assignment changed to a different known stock model is custom, while an add-on may reuse that donor',()=>{
  const role=(modelHash,gain)=>({model:'model'+modelHash,modelHash,role:'player',audio:{recipe:'granular',
    controls:[{id:'gain',path:'gain',sha256:sha(gain)}],slots:slots.map((id,i)=>({id,path:'bank',sha256:sha('PCM'),streamId:i+1,rate:24000,frames:200,codec:0}))}});
  const result=resolveEffectiveAudio({stock:[role(1,'quiet'),role(2,'loud')],layers:[{id:'redirect',order:1,rows:[role(1,'loud'),role(3,'loud')]}]});
  assert.deepEqual(result.rows.map(r=>r.classification),['custom','stock','stock']);
  assert.equal(result.rows[2].stockDonorModelHash,2);
});

if (process.env.RICHAUDIO_MIRROR_TEST_BUILD_ROOT) test('exact Enhanced 1158.16 executable and OpenRPF 0.1 loader pair select the authored archive in a closed disposable copy',t=>{
  const f=fixture(t,process.env.RICHAUDIO_MIRROR_TEST_BUILD_ROOT);
  f.enable();f.setArchive(f.custom.outer);
  const result=f.read();
  assert.equal(result.archiveMount.rule,'enhanced-openrpf-0.1-mirror-v1');
  assert.equal(result.archiveMount.basis,'whole-archive-mirror');
  assert.equal(result.archiveMount.observations.find(r=>r.path==='openrpf.asi').sha256,'57d6cc782d8608c32b5b43b74882a3ad162796e0215c58b8fcb2f7c7d9e9d3a8');
  assert.deepEqual(result.rows.map(r=>r.classification),['custom','stock']);
  assert.equal(result.nativeTakeoverAuthorized,false);
});

