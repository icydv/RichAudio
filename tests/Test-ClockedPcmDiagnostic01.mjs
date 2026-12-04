import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {writeOriginalNpcWorkerPackage} from './fixtures/OriginalNpcBlockWorker.mjs';
import {StreamingRenderer} from '../src/acoustics/streaming/causal.mjs';

const session='0123456789abcdef0123456789abcdef';
const frames=512;
function controls(frame,{generation=1,pan=.25,release=false}={}){
 return {frame,sourceGenerations:{beacon:generation},paths:release?[]:[
  {id:'direct:g'+generation,sourceId:'beacon',generation,emissionFrame:frame,rate:1,bands:[.25,.2,.15],pan},
  {id:'wall:g'+generation,sourceId:'beacon',generation,emissionFrame:frame-29,rate:1,bands:[.12,.08,.03],pan:-pan,order:1},
 ]};
}
const makeRenderer=()=>new StreamingRenderer({pathCapacityPerSource:64,maxPathsPerSource:12,
 generationReleaseGuard:true,continuousRates:true,historyDiagnostics:true});
function folder(t){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'RichAudio-pcm-diagnostic-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 return path.join(temp,'.local','gameplay',session);
}

test('empty speaker controls skip untouched slots and preserve release after the first path',()=>{
 const renderer=new StreamingRenderer({sourceIds:['beacon'],maxPathsPerSource:12,pathCapacityPerSource:64});
 const slots=renderer.slots;
 let slotReads=0;
 renderer.slots=new Proxy(slots,{get(target,key,receiver){
  if(key==='length')slotReads++;
  return Reflect.get(target,key,receiver);
 }});
 renderer.accept({frame:0,sourceGenerations:{beacon:2},paths:[]});
 assert.equal(slotReads,0);
 assert.equal(renderer.controlFrame,0);
 assert.equal(renderer.stats.controlUpdates,1);
 assert.equal(renderer.sources.get('beacon').generation,2);
 const zero=new Float32Array(frames),left=new Float32Array(frames),right=new Float32Array(frames);
 renderer.process({beacon:zero},left,right,frames);
 const beforeSecondControl=slotReads;
 renderer.accept({frame:frames,sourceGenerations:{beacon:3},paths:[]});
 assert.equal(slotReads,beforeSecondControl);
 assert.equal(renderer.controlFrame,frames);
 assert.equal(renderer.stats.controlUpdates,2);
 assert.equal(renderer.sources.get('beacon').generation,3);
 assert(left.every(value=>value===0)&&right.every(value=>value===0));
 renderer.slots=slots;
 renderer.accept({frame:frames,sourceGenerations:{beacon:3},paths:[
  {id:'first:g3',sourceId:'beacon',generation:3,emissionFrame:frames,rate:1,bands:[.6,.4,.2],pan:0,order:0}
 ]});
 assert.equal(renderer.slots[0].id,'first:g3');
 assert.equal(renderer.activeSlotCount,1);
 renderer.accept({frame:frames,sourceGenerations:{beacon:3},paths:[]});
 assert.equal(renderer.slots[0].releaseLeft,960);
});

test('actual renderer marks entry and exit around its PCM and witness work',()=>{
 const renderer=makeRenderer(),order=[];
 const left=new Float32Array(frames),right=new Float32Array(frames),dry=new Float32Array(frames).fill(.04);
 renderer.pcmDiagnostic01={mark:event=>order.push(event)};
 renderer.pcmWitness={path(){},output(){order.push('witness');}};
 renderer.accept(controls(0));
 renderer.process({beacon:dry},left,right,frames);
 assert.deepEqual(order,['renderer-process-enter','witness','renderer-process-exit']);
 assert(right.some(value=>value!==0));
});

test('an exact prefix replay keeps control order, gain, local stereo and old source history',async t=>{
 const {ClockedPcmDiagnostic01,replayClockedPcm01}=await import('../src/acoustics/vehicle/clocked-pcm-diagnostic01.mjs');
 const directory=folder(t),renderer=makeRenderer(),baseline=makeRenderer();
 const diagnostic=new ClockedPcmDiagnostic01(directory,session,{capture:true});
 diagnostic.attach(renderer);
 const left=new Float32Array(frames),right=new Float32Array(frames);
 const refLeft=new Float32Array(frames),refRight=new Float32Array(frames);
 const dry=new Float32Array(frames),local=[new Float32Array(frames),new Float32Array(frames)];
 for(let block=0;block<12;block++){
  const frame=block*frames,generation=block<6?1:2;
  for(let i=0;i<frames;i++)dry[i]=((i*11+block*7)%49-24)/256;
  local[0].fill(block===7?.013:0);
  local[1].fill(block===7?-.009:0);
  diagnostic.beginBlock(block);
  for(const current of [renderer,baseline]){
   if(block===2)current.setOutputPreferences({richAudioEnabled:true,outputLevel:.6});
   if(block===3)current.setPathBudget(8);
   current.accept(controls(frame,{generation,pan:block%2===0?.4:-.3,release:block===5}));
   if(block===4)current.accept(controls(frame,{generation,pan:-.5}));
   if(block===9)current.discardSourcePcm('beacon');
  }
  diagnostic.captureInput(renderer,{beacon:dry},frames,block===7?local:null);
  renderer.process({beacon:dry},left,right,frames,block===7?local:null);
  diagnostic.captureOutput(left,right);
  diagnostic.endBlock();
  baseline.process({beacon:dry},refLeft,refRight,frames,block===7?local:null);
  assert.deepEqual(left,refLeft);
  assert.deepEqual(right,refRight);
  dry.fill(.8);
 }
 diagnostic.close('test-complete');
 const receipt=JSON.parse(fs.readFileSync(path.join(directory,'pcm-replay01.json'),'utf8'));
 const bytes=fs.readFileSync(path.join(directory,'pcm-replay01.bin'));
 const run=replayClockedPcm01(bytes,receipt);
 assert.equal(run.verifiedBlocks,12);
 assert.equal(run.firstBlock,0);
 assert.equal(run.lastBlock,11);
 assert.throws(()=>replayClockedPcm01(Buffer.from(bytes).fill(0,32,64),receipt),/digest/);
});

test('stage scope records only its fixed window and echoes each bounded clock token once',async t=>{
 const {ClockedPcmDiagnostic01}=await import('../src/acoustics/vehicle/clocked-pcm-diagnostic01.mjs');
 const directory=folder(t);
 let tick=100n;
 const diagnostic=new ClockedPcmDiagnostic01(directory,session,{nowNs:()=>tick++});
 diagnostic.mark('startup');
 for(const block of [0,1,335,336,360,384,385]){
  diagnostic.beginBlock(block);
  diagnostic.mark('mid');
  diagnostic.endBlock();
 }
 assert.equal(diagnostic.clockReply(3,321n),'clock01|3|'+process.pid+'|321|'+session+'\n');
 assert.equal(diagnostic.clockReply(3,322n),null);
 assert.equal(diagnostic.clockReply(9,323n),null);
 diagnostic.close('test-complete');
 const trace=JSON.parse(fs.readFileSync(path.join(directory,'pcm-stage-trace01.json'),'utf8'));
 assert.equal(trace.session,session);
 assert.equal(trace.pid,process.pid);
 assert.equal(trace.clock,'node-uv-hrtime-nanoseconds');
 assert.deepEqual(trace.events.filter(e=>e.stage==='mid').map(e=>e.block),[0,336,360,384]);
 assert(trace.events.every((e,i)=>i===0||BigInt(e.hrtimeNs)>BigInt(trace.events[i-1].hrtimeNs)));
 assert.equal(fs.existsSync(path.join(directory,'pcm-replay01.bin')),false);
});

test('clocked producer joins the bounded clock echo, process phases and exact output packet',async t=>{
 const directory=folder(t),packageRoot=path.resolve(directory,'../../package');
 const pkg=writeOriginalNpcWorkerPackage(packageRoot);
 fs.writeFileSync(pkg.manifest,JSON.stringify({...pkg.config,acousticWorld:false,
  outputSink:'environment-observation',clockedFleetEvidence02:true}));
 const producer=fileURLToPath(new URL('../tools/Run-Gameplay.mjs',import.meta.url));
 const child=spawn(process.execPath,[producer,'--manifest',pkg.manifest,'--session',session],{
  windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,
   RICHAUDIO_CLOCKED_FLEET_EVIDENCE02:'1',RICHAUDIO_CLOCKED_PCM_STAGE_TRACE01:'1',
   RICHAUDIO_CLOCKED_PCM_REPLAY01:'1',RICHAUDIO_CLOCKED_PCM_WITNESS:'',
   RICHAUDIO_CLOCKED_SOUNDMAP:'',RICHAUDIO_CLOCKED_TAIL04:'',RICHAUDIO_FLEET_STARTUP_ACCELERATION:'cpu'},
 });
 const stderr=createInterface({input:child.stderr}),echoes=[],log=[],packets=[];
 let outputBytes=0,stopping=false,timeout;
 try{
  await new Promise((resolve,reject)=>{
   child.once('error',reject);
   child.stdin.on('error',reject);
   stderr.on('line',line=>{
    log.push(line);
    if(line.startsWith('clock01|'))echoes.push(line.split('|'));
    if(line.startsWith('{"type":"gameplay-ready"')){
     child.stdin.write('{"type":"diagnostic-clock-sample","token":2}\n'+
      '{"type":"diagnostic-clock-sample","token":2}\n'+
      '{"type":"diagnostic-clock-sample","token":9}\n{"type":"credit","blocks":1}\n');
    }
   });
   child.stdout.on('data',chunk=>{
    packets.push(chunk);outputBytes+=chunk.length;
    if(outputBytes>=4112&&!stopping){
     stopping=true;
     child.stdin.end('{"type":"stop"}\n');
    }
   });
   child.once('close',(code,signal)=>{
    if(code!==0||signal)reject(Error('Authored producer failed: '+code+' '+signal+'\n'+log.join('\n')));
    else resolve();
   });
   timeout=setTimeout(()=>reject(Error('Authored diagnostic producer did not finish')),9000);
  });
  const packet=Buffer.concat(packets);
  assert.equal(packet.length,4112);
  assert.equal(packet.subarray(0,4).toString('ascii'),'RA07');
  assert.equal(packet.readUInt32LE(4),0);
  assert.equal(packet.readUInt32LE(8),512);
  assert.equal(echoes.length,1);
  assert.deepEqual(echoes[0].slice(0,3),['clock01','2',String(child.pid)]);
  assert.equal(echoes[0][4],session);
  const proofDirectory=path.join(packageRoot,'.local','gameplay',session);
  const marker=JSON.parse(fs.readFileSync(path.join(proofDirectory,'pcm-stage-trace01.json'),'utf8'));
  assert.equal(marker.pid,child.pid);
  assert.deepEqual(marker.clockReplies,[{token:2,hrtimeNs:echoes[0][3]}]);
  assert(marker.events.some(row=>row.block===-1&&row.stage==='scratch-warmup-enter'));
  const events=marker.events.filter(row=>row.block===0).map(row=>row.stage);
  const boundaries=['producer-render-call','propagation-enter','path-filter-enter','path-filter-exit',
   'renderer-accept-enter','renderer-accept-exit','propagation-exit','pcm-caller-enter','pipeline-pcm-enter','capture-input-enter',
   'renderer-process-enter','renderer-process-exit','pipeline-pcm-exit','stereo-observer-enter',
   'stereo-observer-exit','pcm-caller-exit','producer-render-return','framing-enter','framing-exit',
   'stdout-write-enter','stdout-callback','producer-block-exit'];
  for(let i=1;i<boundaries.length;i++)
   assert(events.indexOf(boundaries[i-1])>=0&&events.indexOf(boundaries[i])>events.indexOf(boundaries[i-1]),
    'Producer phase missing or out of order: '+boundaries[i-1]+' / '+boundaries[i]);
  const {replayClockedPcm01}=await import('../src/acoustics/vehicle/clocked-pcm-diagnostic01.mjs');
  const receipt=JSON.parse(fs.readFileSync(path.join(proofDirectory,'pcm-replay01.json'),'utf8'));
  assert.equal(replayClockedPcm01(fs.readFileSync(path.join(proofDirectory,'pcm-replay01.bin')),receipt).verifiedBlocks,1);
 }finally{
  clearTimeout(timeout);
  stderr.close();
  if(child.exitCode===null&&child.signalCode===null){
   const closed=new Promise(resolve=>child.once('close',resolve));
   child.kill();await closed;
  }
 }
});
