import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
const sha = body => createHash('sha256').update(body).digest('hex');
const {runGameSetup} = await import('../src/acoustics/setup/game-setup.mjs').catch(() => ({}));

function sample(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'richaudio-setup-')));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const configFile = path.join(root, 'config.json'), store = path.join(root, 'store');
  const config = {schema:1, artifacts:[
    {id:'audio', domain:'sound', operation:'pcm-wav', target:'sources/engine.f32', source:{path:'engine.wav'}},
    {id:'map', domain:'map', target:'world/map.json', source:{path:'map.json'}},
  ]};
  const wav = Buffer.alloc(48);
  wav.write('RIFF'); wav.writeUInt32LE(40,4); wav.write('WAVEfmt ',8); wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(24000,24);
  wav.writeUInt32LE(48000,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34);
  wav.write('data',36); wav.writeUInt32LE(4,40); wav.writeInt16LE(16384,44); wav.writeInt16LE(-16384,46);
  fs.writeFileSync(path.join(root,'engine.wav'),wav);
  fs.writeFileSync(path.join(root,'map.json'),'{"scene":1}');
  const save = () => fs.writeFileSync(configFile,JSON.stringify(config));
  save();
  const run = (action,more={})=>runGameSetup({configFile,store,action,...more});
  return {root,config,configFile,store,run,save};
}

test('cold preparation writes decoded PCM, warm reuses both objects, a same-time map edit only invalidates map',async t=>{
  assert.equal(typeof runGameSetup,'function','joint preparation API required');
  const f = sample(t);
  assert.equal((await f.run('check')).state,'NeedsBuild');
  const coldProgress=[];
  const first = await f.run('build',{onProgress:p=>coldProgress.push(p)}); assert.equal(first.state,'Ready',first.reason);
  assert.equal(first.metrics.rebuilt,2);
  const audio = fs.readFileSync(path.join(first.payloadRoot,'sources/engine.f32'));
  assert.equal(audio.readFloatLE(),.5); assert.equal(audio.readFloatLE(4),-.5);
  const mapBytes=Buffer.byteLength('{"scene":1}'),total=mapBytes+audio.length;
  assert.equal(coldProgress[0].requiredPayloadBytes,null,'cold scan has no measured size yet');
  const beforeDecode=coldProgress.find(p=>p.phase==='Preparing'&&p.completed===0);
  assert.equal(beforeDecode.requiredPayloadBytes,mapBytes,'only the scanned copy has a proven size');
  assert.equal(beforeDecode.payloadSizeExact,false);
  const afterDecode=coldProgress.find(p=>p.phase==='Preparing'&&p.completed===1);
  assert.equal(afterDecode.requiredPayloadBytes,total);assert.equal(afterDecode.payloadSizeExact,true);
  assert.equal(afterDecode.confirmedPayloadBytes,audio.length);
  assert.equal(first.preparedPayloadBytes,total);assert.equal(first.reusedPayloadBytes,0);
  const saved=await f.run('check');
  assert.equal(saved.preparedPayloadBytes,total);assert.equal(saved.reusedPayloadBytes,null);
  const warmProgress=[];
  const warm = await f.run('refresh',{onProgress:p=>warmProgress.push(p)}); assert.equal(warm.generationId,first.generationId);
  assert.equal(warm.metrics.rebuilt,0); assert.equal(warm.metrics.reused,2);
  assert.equal(warm.preparedPayloadBytes,total);assert.equal(warm.reusedPayloadBytes,total);
  assert.equal(warmProgress.at(-1).confirmedPayloadBytes,total);
  assert.equal(warmProgress.at(-1).reusedPayloadBytes,total);
  const map = path.join(f.root,'map.json'), stat = fs.statSync(map);
  fs.writeFileSync(map,'{"scene":2}'); fs.utimesSync(map,stat.atime,stat.mtime);
  assert.equal((await f.run('check')).verification,'last-publication');
  assert.equal((await f.run('verify')).state,'NeedsBuild');
  assert.equal((await f.run('acquire-index')).state,'NeedsBuild');
  const delta = await f.run('refresh'); assert.equal(delta.metrics.rebuilt,1);
  assert.equal(delta.preparedPayloadBytes,total);assert.equal(delta.reusedPayloadBytes,audio.length);
  assert.equal(delta.metrics.reused,1); assert.notEqual(delta.generationId,first.generationId);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(delta.payloadRoot,'world/map.json'))),{scene:2});
  assert.equal((await f.run('verify',{policy:'stock-only'})).generationId,delta.generationId);
});

test('menu status and index acquisition read metadata only and expose their evidence',async t=>{
  const f=sample(t),initial=await f.run('build');
  assert.equal(initial.state,'Ready',initial.reason);
  const original=fs.readFileSync,opened=[];
  fs.readFileSync=function(file,...args){
    if(typeof file==='string')opened.push(file);
    return original.call(fs,file,...args);
  };
  try{
    for(const action of ['check','acquire-index']){
      const at=opened.length,result=await f.run(action);
      assert.equal(result.state,'Ready',result.reason);
      assert.equal(result.metrics.inputBytesHashed,0);
      assert.equal(result.preparedSoundObjects,1);assert.equal(result.preparedMapObjects,1);
      assert.equal(result.metrics.setupFileBytesRead,opened.slice(at).reduce((n,file)=>n+fs.statSync(file).size,0));
    }
    assert.equal(opened.some(file=>/\.(f32|wav)$/i.test(file)||file.endsWith('map.json')),false);
  } finally{fs.readFileSync=original;}
});

test('setup rejects case-aliased targets and storage overlapping installation',async t=>{
  const f=sample(t);
  const outside=await f.run('build',{store:path.join(f.root,'game/cache'),gameRoot:path.join(f.root,'game')});
  assert.equal(outside.state,'Failed');assert.equal(fs.existsSync(path.join(f.root,'game')),false);
  f.config.artifacts.push({id:'duplicate',domain:'sound',target:'SOURCES/ENGINE.f32',source:{path:'engine.wav'}});
  f.save();const conflict=await f.run('build');
  assert.equal(conflict.state,'Unsupported');assert.match(conflict.reason,/duplicate/i);
  assert.equal(fs.existsSync(path.join(f.store,'current.json')),false);
});

test('discovered installation remains free of setup files and early menu cancellation fences publication',async t=>{
  const f=sample(t),game=path.join(f.root,'selected-game'),unsafe=path.join(game,'store');
  fs.mkdirSync(game);f.config.gameRoot=game;f.save();
  assert.equal((await f.run('setup',{store:unsafe})).state,'Failed');
  assert.equal(fs.existsSync(unsafe),false);
  fs.mkdirSync(f.store);
  const runId='00b151bde7e641ec9b72b71053ecfa2d',marker=path.join(f.store,'menu-stop-'+runId+'.request');
  fs.writeFileSync(marker,'');
  const stopped=await f.run('setup',{runId,gameRoot:game});
  assert.equal(stopped.state,'Cancelled',stopped.reason);
  assert.equal((await f.run('check',{gameRoot:game})).state,'Cancelled');
  assert.equal(fs.existsSync(path.join(f.store,'current.json')),false);
  assert.equal(fs.existsSync(marker),true);
});

test('cancellation fences old workers, resumes reusable objects and leaves current receipt intact',async t=>{
  const f=sample(t); const good=await f.run('build');
  fs.writeFileSync(path.join(f.root,'map.json'),'{"scene":2}');
  let cancelled=false;
  const stopped=await f.run('refresh',{onProgress:async s=>{
    if(s.phase==='Preparing'&&!cancelled){cancelled=true;assert.equal((await f.run('cancel')).state,'Cancelled');}
  }});
  assert.equal(stopped.state,'Cancelled'); assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'current.json'))).generationId,good.generationId);
  const resumed=await f.run('resume');assert.equal(resumed.state,'Ready',resumed.reason);
  fs.appendFileSync(resumed.receiptPath,' ');
  assert.equal((await f.run('verify')).state,'Corrupt');
  assert.equal((await f.run('refresh')).state,'Corrupt');
  const repair=await f.run('rebuild');assert.equal(repair.state,'Ready',repair.reason);
  assert.equal((await f.run('verify')).state,'Ready');
});

test('published source selection follows profile switches and removes vanished dependent objects',async t=>{
  const f=sample(t); const a=await f.run('build',{profile:'Vanilla'});
  f.config.artifacts[0].variants=[{profile:'Mods',source:{path:'custom.wav'}}]; f.save();
  const custom=fs.readFileSync(path.join(f.root,'engine.wav'));custom.writeInt16LE(1,44);fs.writeFileSync(path.join(f.root,'custom.wav'),custom);
  const b=await f.run('switch',{profile:'Mods'});assert.equal(b.metrics.rebuilt,1);assert.equal(b.metrics.reused,1);
  assert.equal((await f.run('verify',{profile:'Vanilla'})).state,'NeedsBuild');
  const back=await f.run('switch',{profile:'Vanilla'});assert.equal(back.metrics.rebuilt,0);
  assert.equal(sha(fs.readFileSync(path.join(a.payloadRoot,'sources/engine.f32'))),sha(fs.readFileSync(path.join(back.payloadRoot,'sources/engine.f32'))));
  f.config.artifacts.shift(); f.save();
  const removed=await f.run('refresh',{profile:'Vanilla'});assert.equal(removed.metrics.removed,1);
  assert.equal(fs.existsSync(path.join(removed.payloadRoot,'sources/engine.f32')),false);
});

test('an interrupted full rebuild reuses its new checkpoint and rebuilds the outstanding object',async t=>{
  const f=sample(t),ready=await f.run('build'),read=file=>JSON.parse(fs.readFileSync(file));
  const [audio,map]=ready.receipt.artifacts.map(a=>path.join(f.store,'recipes',a.key+'.json'));
  const before=[read(audio),read(map)];
  const stopped=await f.run('rebuild',{onProgress:async pulse=>{
    if(pulse.phase==='Preparing'&&pulse.completed===1)await f.run('cancel');
  }});
  assert.equal(stopped.state,'Cancelled');
  const first=read(audio);
  assert.notEqual(first.object,before[0].object);
  assert.deepEqual(read(map),before[1]);
  const resumed=await f.run('resume');
  assert.equal(resumed.state,'Ready',resumed.reason);
  assert.equal(resumed.metrics.reused,1);
  assert.equal(resumed.metrics.rebuilt,1);
  assert.deepEqual(read(audio),first);
  assert.notEqual(read(map).object,before[1].object);
  assert.equal(read(map).rebuild,first.rebuild);
  assert.equal(resumed.generationId,ready.generationId);
});

test('Refresh separates a restored object that aliases a watched input',async t=>{
  const f=sample(t),initial=await f.run('setup');
  assert.equal(initial.state,'Ready',initial.reason);
  const map=initial.receipt.artifacts.find(artifact=>artifact.id==='map');
  const point=JSON.parse(fs.readFileSync(path.join(f.store,'recipes',map.key+'.json')));
  const object=path.join(f.store,'objects',point.object,'main');
  const input=path.join(f.root,'map.json');
  fs.unlinkSync(object);
  fs.linkSync(input,object);
  const watched=fs.statSync(input,{bigint:true});
  const wav=path.join(f.root,'engine.wav'),changed=fs.readFileSync(wav);
  changed.writeInt16LE(8192,44);
  fs.writeFileSync(wav,changed);

  const refreshed=await f.run('refresh');
  assert.equal(refreshed.state,'Ready',refreshed.reason);
  assert.equal(refreshed.metrics.reused,1);
  assert.equal(refreshed.metrics.rebuilt,1);
  const published=path.join(refreshed.payloadRoot,map.target);
  assert.notEqual(fs.statSync(published,{bigint:true}).ino,watched.ino);
  assert.equal(fs.statSync(input,{bigint:true}).ctimeNs,watched.ctimeNs);
  assert.equal((await f.run('acquire-index')).state,'Ready');
  assert.equal(fs.readFileSync(published,'utf8'),'{"scene":1}');
  assert.equal(fs.readFileSync(path.join(initial.payloadRoot,map.target),'utf8'),'{"scene":1}');

  const audio=refreshed.receipt.artifacts.find(artifact=>artifact.id==='audio');
  const audioPoint=JSON.parse(fs.readFileSync(path.join(f.store,'recipes',audio.key+'.json')));
  const owned=path.join(f.store,'objects',audioPoint.object,'main');
  assert.equal(fs.statSync(path.join(refreshed.payloadRoot,audio.target),{bigint:true}).ino,
    fs.statSync(owned,{bigint:true}).ino);
});

test('a watched file change while writing the Ready transaction preserves the prior pointer',async t=>{
  const f=sample(t),initial=await f.run('setup');
  assert.equal(initial.state,'Ready',initial.reason);
  const input=path.join(f.root,'map.json');
  fs.writeFileSync(input,'{"scene":2}');
  const write=fs.writeFileSync;
  let changed=false;
  fs.writeFileSync=function(file,data,...args){
    const result=write.call(fs,file,data,...args);
    if(typeof file==='string' && path.dirname(file)===path.join(f.store,'transactions') &&
        path.basename(file).startsWith('writing-') && JSON.parse(data).state==='Ready'){
      write.call(fs,input,'{"scene":77}');
      changed=true;
    }
    return result;
  };
  let attempt;
  try{attempt=await f.run('refresh');}
  finally{fs.writeFileSync=write;}
  assert.equal(changed,true,'the change reached the commit boundary');
  assert.equal(attempt.state,'Failed',attempt.reason);
  assert.match(attempt.reason,/inputs changed/i);
  const pointer=JSON.parse(fs.readFileSync(path.join(f.store,'current.json')));
  assert.equal(pointer.generationId,initial.generationId);
  assert.equal((await f.run('acquire-index')).state,'NeedsBuild');
  assert.equal(fs.readFileSync(path.join(initial.payloadRoot,'world/map.json'),'utf8'),'{"scene":1}');
  const recovered=await f.run('refresh'),clean=await f.run('setup',{store:path.join(f.root,'clean')});
  assert.equal(recovered.state,'Ready',recovered.reason);
  assert.equal(clean.state,'Ready',clean.reason);
  assert.equal(recovered.generationId,clean.generationId);
  assert.deepEqual(recovered.receipt,clean.receipt);
});

test('acquisition recovers when the Ready journal was committed before the discovery pointer',async t=>{
  const f=sample(t),initial=await f.run('setup');
  assert.equal(initial.state,'Ready',initial.reason);
  fs.writeFileSync(path.join(f.root,'map.json'),'{"scene":2}');
  const rename=fs.renameSync;
  const pointerFile=path.join(f.store,'current.json');
  let interrupted=false;
  fs.renameSync=function(from,to,...args){
    if(to===pointerFile){interrupted=true;throw Error('Interrupted discovery publication');}
    return rename.call(fs,from,to,...args);
  };
  let attempt;
  try{attempt=await f.run('refresh');}
  finally{fs.renameSync=rename;}
  assert.equal(interrupted,true);
  assert.equal(attempt.state,'Failed');
  assert.equal(JSON.parse(fs.readFileSync(pointerFile)).generationId,initial.generationId);
  const acquired=await f.run('acquire-index');
  assert.equal(acquired.state,'Ready',acquired.reason);
  assert.notEqual(acquired.generationId,initial.generationId);
  assert.equal(JSON.parse(fs.readFileSync(pointerFile)).generationId,acquired.generationId);
  assert.equal(fs.readFileSync(path.join(acquired.payloadRoot,'world/map.json'),'utf8'),'{"scene":2}');
});
