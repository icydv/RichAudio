import assert from 'node:assert/strict';
import test from 'node:test';
import {acousticScene} from '../src/acoustics/engine/contracts.mjs';
import {createTile} from '../src/acoustics/research/local-geometry.mjs';
import {VehicleAcousticPipeline,vehicleBlockFrames as blockFrames,vehicleSampleRate as rate} from '../src/acoustics/vehicle/pipeline.mjs';
import {StreamingRenderer} from '../src/acoustics/streaming/causal.mjs';
import {patch,sceneInput} from './fixtures/acoustics-scenes.mjs';
import {StockGameplay} from '../src/acoustics/vehicle/gameplay.mjs';
import {vehicleDistanceSceneOptions} from '../src/acoustics/vehicle/distance-presentation.mjs';
import {InstalledStaticWorld01} from '../src/acoustics/world/installed-static-scene01.mjs';
import {budgetFrame042,budgetSession042} from './fixtures/AcousticBudget042.mjs';
import {installedSceneFixture01} from './fixtures/InstalledSceneService01.mjs';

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

test('stock gameplay drains only a deliberate observed demotion through the same scene',async()=>{
  const fixture=installedSceneFixture01(),world=new InstalledStaticWorld01(fixture.config);
  const bank={model:'fixture-stock',layers:{engine:{idle:{nativePeak:.05}},exhaust:{idle:{nativePeak:.05}}}};
  const sources=[],registry={resolve:()=>({status:'available',bank}),createSource:()=>{
    const voice={frame:0,vehicle:bank,renderInto(_control,engine,exhaust){
      engine.fill(.025);exhaust.fill(.045);this.frame+=blockFrames;
    }};
    sources.push(voice);return voice;
  }};
  let wall=0;
  const engine=new StockGameplay({registry,session:budgetSession042,now:()=>wall,continuityPolicy:'camera-source-01',
    latencyProfile:'street-01',vehicleSourcePolicy:'catalogue-fleet-01'});
  engine.setSettings({quality:'balanced',acceleration:'cpu',mode:'experimental-additive',reflections:true,enabled:true,volume:1});
  const position=index=>[index*.4,-2-.9*index,1];
  const observed=[],pressure=[];let staleSuccessorWithheld=false;
  engine.pipeline.renderer.pcmWitness={path(slot,l,r,frame){
    if(slot.inFlight?.owner&&(l!==0||r!==0))pressure.push({frame,owner:slot.inFlight.owner.id,
      cursor:slot.cursor,lastEmissionFrame:slot.inFlight.lastEmissionFrame});
  },output(){}};
  try{
    const window=world.window({session:budgetSession042,generation:1,listener:[0,0,1],sources:[position(4),position(5)],
      radius:16,geometryTimeMs:0,durationMs:1000,engine:vehicleDistanceSceneOptions('authored-detail-loss-v1')});
    const receiverOnly=world.window({session:budgetSession042,generation:1,listener:[0,0,1],sources:[],sourceLayout:[],
      sourceAwareWorkset01:true,radius:16,geometryTimeMs:0,durationMs:1000,engine:vehicleDistanceSceneOptions('authored-detail-loss-v1')});
    engine.setInstalledStaticScene01(window,{expiresAt:1000});
    for(let block=0;block<74;block++){
      const t=block*blockFrames/rate;
      wall=t*1000;
      if(block%4===0){
        const frame=budgetFrame042(block/4,t),base=frame.vehicles[0];
        frame.listener={...frame.listener,...pose([0,0,1])};
        frame.vehicles=Array.from({length:6},(_,index)=>({...base,...pose(position(index)),id:'traffic-'+index,
          context:'npc',running:index!==4||block<44,operatingPoint:index!==4||block<44?.58:0}));
        if(block>=64)frame.vehicles=frame.vehicles.filter(v=>v.id!=='traffic-4');
        engine.accept(frame,0,220);
        assert.equal(engine.stats.rejectedFrames,0);
      }
      if(!staleSuccessorWithheld&&engine.pipeline.simulation.stats.inFlightActive){
        engine.queueInstalledStaticScene01(receiverOnly,{expiresAt:1000,generation:1,lifecycle01:{withheldSourceEmittersAtDispatch01:2}});
        assert.equal(engine.applyPendingInstalledStaticScene01(),false);
        assert.equal(engine.installedSceneDiagnostics01.recent.at(-1).reason,'stale-source-in-flight-scene-retained');
        assert.equal(engine.pipeline.simulation.scene,window);
        staleSuccessorWithheld=true;
      }
      await engine.render();
      for(const path of engine.pipeline.lastControl.paths)if(path.inFlight)observed.push({block,path});
    }
    assert(observed.length>0,'the normal virtualized vehicle must produce a retired arrival');
    assert(staleSuccessorWithheld,'exercise stale-reply adoption while legitimate original audio is still in flight');
    assert(observed.every(({block,path})=>block<64&&path.inFlight.owner.id==='traffic-4'&&
      path.inFlight.geometryKey===window.geometryKey));
    assert(pressure.length>0,'the retained arrival must change actual mixer samples');
    assert(pressure.every(p=>p.owner==='traffic-4'&&Math.floor(p.cursor)<=p.lastEmissionFrame&&p.frame>=p.lastEmissionFrame));
    assert.equal(engine.pipeline.simulation.stats.inFlightActive,0,'later observation loss reclaims a retained scope');
    assert(sources.length>=6);
  }finally{await engine.close();world.close();fixture.close();}
});

async function authoredRetirement({witness=true,stampOffset=0,reuse=null,after=null,shortLease=false}={}){
  const fixture=installedSceneFixture01(),world=new InstalledStaticWorld01(fixture.config);
  const bank={model:'fixture-stock',layers:{engine:{idle:{nativePeak:.05}},exhaust:{idle:{nativePeak:.05}}}};
  const registry={resolve:()=>({status:'available',bank}),createSource:()=>({vehicle:bank,frame:0,
    renderInto(_state,engine,exhaust){engine.fill(.012);exhaust.fill(-.013);this.frame+=blockFrames;}})};
  let wall=0,accepted=false;
  const engine=new StockGameplay({registry,session:budgetSession042,now:()=>wall,continuityPolicy:'camera-source-01',
    latencyProfile:'street-01',vehicleSourcePolicy:'catalogue-fleet-01'});
  engine.setSettings({quality:'balanced',acceleration:'cpu',mode:'experimental-additive',reflections:true,enabled:true,volume:1});
  const boundary=24,oldPosition=[0,-8,1],nearPosition=[0,-2,1],receiver=[0,0,1];
  engine.activeLimit=2;
  const rows=[],near=[];
  const scene=world.window({session:budgetSession042,generation:1,listener:receiver,sources:[oldPosition,nearPosition],
    radius:16,geometryTimeMs:0,durationMs:1000,engine:vehicleDistanceSceneOptions('authored-detail-loss-v1')});
  engine.setInstalledStaticScene01(scene,{expiresAt:1000});
  let nearPrefix;
  try{
    for(let block=0;block<boundary+16;block++){
      const frame=block*blockFrames, t=frame/rate;
      wall=t*1000;
      const packet=budgetFrame042(block,t),base=packet.vehicles[0];
      packet.listener={...packet.listener,...pose(receiver)};
      const nearVehicle={...base,...pose(nearPosition),id:'near',context:'npc'};
      const oldVehicle={...base,...pose(oldPosition),id:'ended',context:'npc'};
      packet.vehicles=[nearVehicle];
      if(block<boundary)packet.vehicles.push(oldVehicle);
      if(reuse==='different-handle')packet.vehicles.push({...oldVehicle,...pose([0,-13,1],2),id:'successor'});
      if(reuse==='same-handle'&&block>=boundary+1)packet.vehicles.push({...oldVehicle,generation:2});
      engine.accept(packet,0,shortLease&&block===boundary-1?27:220);
      if(block===boundary&&witness){
        const old=engine.snapshots.at(-2).frame.vehicles.find(v=>v.id==='ended');
        const evidence={session:budgetSession042,id:old.id,generation:old.generation,model:old.model,
          observationTicks:old.observationTicks,lastObservationSequence:block-1,
          lastEmissionFrame:frame-1+stampOffset,geometryKey:scene.geometryKey};
        accepted=engine.authorizeAuthoredNpcRetirement01?.(evidence)??false;
      }
      if(block===boundary+1&&after==='geometry')engine.invalidateInstalledScene01('fixture-corridor-revoked',wall);
      if(block===boundary+1&&after==='reanchor')engine.setInstalledStaticScene01(scene,{expiresAt:wall+1000});
      if(block===boundary+1&&after==='fallback')engine.setSettings({...engine.settings,mode:'stock-fallback'});
      if(block>=boundary)engine.pipeline.renderer.pcmWitness={sampleStride:1,path(slot,left,right,sample){
        if(slot.source.id.startsWith(nearPrefix))near.push([sample,slot.id,left,right]);
        if(slot.inFlight?.owner?.id==='ended'&&(left||right))rows.push({block,sample,left,right,cursor:slot.cursor,
          generation:slot.generation,sourceGeneration:slot.source.generation,proof:slot.inFlight});
      },output(){}};
      await engine.render();
      if(block===boundary-1)nearPrefix='stock:slot'+engine.slots.find(slot=>slot.vehicle?.id==='near').index+':';
    }
    return {accepted,rows,near,boundary};
  }finally{await engine.close();world.close();fixture.close();}
}

test('the ordinary fleet can drain an exact authored retirement while nearby PCM stays bitwise equal',async()=>{
  const dry=await authoredRetirement({witness:false}),supported=await authoredRetirement();
  assert.equal(supported.accepted,true,'the prior source, scene, observation and final frame authorize a bounded drain');
  assert.equal(dry.rows.length,0);
  assert(supported.rows.length>0);
  assert(supported.rows.every(p=>p.proof.lastEmissionFrame===supported.boundary*blockFrames-1&&
    p.cursor<p.proof.lastEmissionFrame+1&&p.sourceGeneration===0));
  assert.deepEqual(supported.near,dry.near);
});

test('retirement hard failures leave the authored drain closed',async()=>{
  const stale=await authoredRetirement({stampOffset:-1});
  assert.equal(stale.accepted,false);
  assert.equal(stale.rows.length,0);
  for(const options of [{reuse:'same-handle'},{after:'geometry'},{after:'reanchor'},{after:'fallback'},{shortLease:true}]){
    const run=await authoredRetirement(options);
    assert.equal(run.accepted,true);
    assert(run.rows.length>0);
    assert(run.rows.every(row=>row.block===run.boundary),JSON.stringify(options));
  }
});

test('a separate NPC can reuse a retired slot without retagging the already emitted samples',async()=>{
  const control=await authoredRetirement(),reuse=await authoredRetirement({reuse:'different-handle'});
  assert.equal(reuse.accepted,true);
  assert(reuse.rows.some(row=>row.sourceGeneration>row.generation));
  const comparable=({sourceGeneration,...row})=>row;
  assert.deepEqual(reuse.rows.map(comparable),control.rows.map(comparable));
  assert.deepEqual(reuse.near,control.near);
});
