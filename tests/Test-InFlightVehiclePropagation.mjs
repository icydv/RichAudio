import assert from 'node:assert/strict';
import test from 'node:test';
import {acousticScene} from '../src/acoustics/engine/contracts.mjs';
import {createTile} from '../src/acoustics/research/local-geometry.mjs';
import {VehicleAcousticPipeline,vehicleBlockFrames as blockFrames,vehicleSampleRate as rate} from '../src/acoustics/vehicle/pipeline.mjs';
import {StreamingRenderer} from '../src/acoustics/streaming/causal.mjs';
import {patch,sceneInput} from './fixtures/acoustics-scenes.mjs';

const retiredAt=1536, emittedAt=1500, arrivalAt=5340, source='exhaust', sibling='sibling';
const pose=(position,generation=1)=>({position,generation,velocity:[0,0,0],forward:[0,1,0],up:[0,0,1]});
const targetPosition=[-13.72,0,1], receiverPosition=[13.72,0,1];
const tile=sceneInput('open-road');
const fixture=(id=tile.id)=>acousticScene(createTile({...tile,id,surfaces:[]}),{});

async function run({end=false,keep=false,reuse=false,loseScene=false,loseListener=false,expire=false,
  revoke=false,reflection=false,churn=false,reopen=false,finalFraction=false}={}) {
  const wall=patch('flight-reflector',[0,0,2],[0,1,0],[1,0,0],[18,2]);
  const scene=reflection?acousticScene(createTile({...tile,surfaces:[wall]}),
    {'flight-reflector':{reflection:[.64,.49,.25],transmission:[0,0,0],basis:'authored-assumption'}}):fixture();
  const receiver=reflection?[8.232,10.976,1]:receiverPosition;
  const emitter=finalFraction?[receiver[0]-343*3072.5/rate,0,1]:reflection?[-8.232,10.976,1]:targetPosition;
  const impulse=finalFraction?retiredAt-1:emittedAt;
  const engine=new VehicleAcousticPipeline({scene,sourceIds:[source,sibling],continuousRates:true,acceleration:'cpu'});
  const input={exhaust:new Float32Array(blockFrames),sibling:new Float32Array(blockFrames)};
  const left=new Float32Array(blockFrames),right=new Float32Array(blockFrames);
  const pcm=new Float32Array(25*blockFrames*2), latest=new Map(), siblingTerms=[];
  engine.renderer.pcmWitness={sampleStride:1,path(slot,l,r,frame){
    if(slot.source.id===source&&(!reflection||slot.witnessOrder===1)&&(l!==0||r!==0))
      latest.set(frame,{generation:slot.generation,cursor:slot.cursor,l,r});
    if(slot.source.id===sibling)siblingTerms.push([frame,l,r]);
  },output(){}};
  let admitted, arrival, competing, authority=true, maximumRetained=0;
  try {
    for(let frame=0;frame<25*blockFrames;frame+=blockFrames){
      if(end&&frame===retiredAt)admitted=engine.endEmission?.(source,pose(emitter),{
        validUntilGeometryMs:expire?80:250,authority:()=>authority});
      if(churn&&frame===4096)competing=engine.endEmission(source,pose(emitter,2),{validUntilGeometryMs:250});
      if(loseScene&&frame===4096)engine.replaceScene(fixture('replacement'));
      const sources=[{id:sibling,...pose([9,2,1])}];
      if(keep||frame<retiredAt)sources.push({id:source,...pose(emitter)});
      if(reuse&&frame>=2048&&(!churn||frame<4096))sources.push({id:source,...pose(emitter,2)});
      if(churn&&frame>=4608)sources.push({id:source,...pose(emitter,3)});
      await engine.prepare({time:frame/rate,session:'flight',listener:{...pose(receiver),valid:!loseListener||frame<4096},sources},
        {geometryTimeMs:1000*frame/rate,inFlightGeometryNow:()=>1000*frame/rate},()=>true,async control=>{
          if(revoke&&frame===5120)authority=false;
          return control;
        });
      if(reopen&&frame===5120){
        const exact=engine.lastControl;
        engine.renderer.accept({...exact,paths:exact.paths.map(p=>({...p,inFlight:undefined})),
          sourceGenerations:{...exact.sourceGenerations,[source]:4294967297}});
      }
      input.exhaust.fill(0);
      input.sibling.fill(.04);
      if(frame<=impulse&&impulse<frame+blockFrames)input.exhaust[impulse-frame]=.25;
      if(frame>=retiredAt)input.exhaust.fill(.4); // Poison every frame after the fence.
      if(keep)input.exhaust.fill(0,Math.max(0,retiredAt-frame));
      if(!end&&!keep&&!reuse&&frame>=retiredAt)input.exhaust.fill(0);
      engine.process(input,left,right);
      maximumRetained=Math.max(maximumRetained,engine.diagnostics().simulation.inFlightActive??0);
      if(frame<=arrivalAt&&arrivalAt<frame+blockFrames)
        arrival=engine.lastControl.paths.find(p=>p.sourceId===source&&p.generation%4294967296===1&&(!reflection||p.order===1));
      for(let i=0;i<blockFrames;i++){pcm[2*(frame+i)]=left[i];pcm[2*(frame+i)+1]=right[i];}
    }
    return {pcm,latest,siblingTerms,arrival,admitted,competing,originalGeometry:scene.geometryKey,maximumRetained,
      finalRetained:engine.diagnostics().simulation.inFlightActive};
  }finally{engine.close();}
}

test('normal vehicle pipeline delivers the exact 1,500 to 5,340 pulse after an explicit end',async()=>{
  const held=await run({keep:true}), withdrawn=await run(), ended=await run({end:true});
  assert.equal(held.latest.keys().next().value,arrivalAt);
  assert.equal(withdrawn.latest.has(arrivalAt),false);
  assert.equal(ended.latest.keys().next().value,arrivalAt);
  assert.equal(ended.admitted,true);
  assert.equal(ended.arrival.inFlight.lastEmissionFrame,retiredAt-1);
  assert.equal(ended.arrival.inFlight.geometryKey,ended.originalGeometry);
  const lastEligibleArrival=retiredAt-1+arrivalAt-emittedAt;
  assert.deepEqual(ended.pcm.slice(0,2*(lastEligibleArrival+1)),held.pcm.slice(0,2*(lastEligibleArrival+1)),
    'combined PCM remains exact through the last original emission tap');
  assert.deepEqual(ended.siblingTerms,held.siblingTerms,'unaffected sibling contribution remains exact throughout');
  const last=[...ended.latest.keys()].at(-1);
  assert(last<=lastEligibleArrival+1);
  if(last>lastEligibleArrival)assert(Math.abs(ended.latest.get(last).l)<1e-12,'only the fractional last eligible tap can spill');
  assert.equal(ended.maximumRetained,1);
  assert.equal(ended.finalRetained,0);
});

test('qualified drain survives slot reuse and never reads any new generation samples',async()=>{
  const reused=await run({end:true,reuse:true});
  assert(reused.latest.has(arrivalAt));
  assert.equal(reused.latest.get(arrivalAt).generation%4294967296,1);
  assert(Math.abs(reused.latest.get(arrivalAt).cursor-emittedAt)<1e-9);
  const later=[...reused.latest].find(([frame,p])=>frame>arrivalAt&&p.generation%4294967296===2);
  assert(later&&later[0]>=2048+3840);
  assert.equal(reused.finalRetained,0);
});

test('the same 80 ms reflected pulse drains through a finite face and known history',async()=>{
  const held=await run({keep:true,reflection:true}),ended=await run({end:true,reflection:true});
  const emitted=ended.latest.get(arrivalAt);
  assert(emitted&&Math.abs(emitted.cursor-emittedAt)<1e-9);
  assert.deepEqual(emitted,held.latest.get(arrivalAt));
  assert.equal(ended.arrival.order,1);
  assert.equal(ended.arrival.inFlight.geometryKey,ended.originalGeometry);
  assert.match(ended.arrival.id,/flight-reflector/);
});

test('a second retirement in a reused slot cannot replace its already retained generation',async()=>{
  const churned=await run({end:true,reuse:true,churn:true});
  assert.equal(churned.competing,false);
  assert.equal(churned.maximumRetained,1);
  assert.equal(churned.finalRetained,0);
  assert.equal(churned.latest.get(arrivalAt).generation%4294967296,1);
});

test('a normal path control cannot reopen an already sealed write generation',async()=>{
  const reopened=await run({end:true,reopen:true});
  assert.equal(reopened.admitted,true);
  assert.equal(reopened.latest.has(arrivalAt),false);
});

test('a block boundary inside the fractional last tap retains only the tagged sample',async()=>{
  const ended=await run({end:true,finalFraction:true,reuse:true});
  const last=ended.latest.get(4608);
  assert(last&&last.generation%4294967296===1&&Math.abs(last.cursor-1535.5)<1e-8);
  assert(Math.max(last.l,last.r)>0&&Math.min(last.l,last.r)>=0);
  assert.equal(ended.latest.has(4609),false);
});

test('a final weighted tap crossing the history ring boundary never reads the successor',()=>{
  const renderer=new StreamingRenderer({sourceIds:[source],continuousRates:true,historyDiagnostics:true});
  const ring=renderer.historyFrames,firstGeneration=1,nextGeneration=2;
  const left=new Float32Array(2),right=new Float32Array(2);
  renderer.frame=ring-2;
  renderer.setSourceGeneration(source,firstGeneration);
  renderer.process({[source]:Float32Array.of(0,.25)},left,right);
  const lastEmissionFrame=ring-1,s=renderer.sources.get(source);
  const proof={lastEmissionFrame};
  renderer.sealSourceEmission(source,firstGeneration,proof);
  renderer.accept({frame:ring,sourceGenerations:{[source]:nextGeneration},paths:[{
    id:'ring:g1',sourceId:source,generation:firstGeneration,emissionFrame:ring-.5,rate:1,
    bands:[1,1,1],pan:0,inFlight:proof,
  }]});
  renderer.process({[source]:Float32Array.of(-.75,-.75)},left,right);
  assert.equal(s.frames[0],ring);
  assert.equal(s.generations[0],nextGeneration);
  assert.equal(s.frames[ring-1],lastEmissionFrame);
  assert.equal(s.generations[ring-1],firstGeneration);
  assert(left[0]>0&&right[0]>0);
  assert.equal(left[1],0);
  assert.equal(right[1],0);
  assert.equal(renderer.historyDiagnostics.affectedFrames,0);
});

test('scene loss, receiver loss and old lease expiry remove the drain before it reaches the output',async()=>{
  for(const loss of [{loseScene:true},{loseListener:true},{expire:true},{revoke:true}]){
    const ended=await run({end:true,...loss});
    assert.equal(ended.admitted,true);
    assert.equal(ended.latest.has(arrivalAt),false);
    assert.equal(ended.finalRetained,0);
  }
});
