import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import test from 'node:test';
import {FleetSourceBudget10} from '../src/acoustics/vehicle/fleet-source-budget10.mjs';
import {PlayerBankResidency10} from '../src/acoustics/vehicle/player-bank-residency10.mjs';

const bank = model => Object.freeze({model});
const sentinel=bank('driftsentinel2'), burrito=bank('burrito'), sibling=bank('bison');
const required=new Map([[sentinel,20521484],[burrito,20523596],[sibling,29343208]]);

function fixture({expireAtInstall=false}={}){
 const resident=new Map([[sentinel,required.get(sentinel)],[sibling,required.get(sibling)]]);
 const budget=new FleetSourceBudget10(()=>({
  bytes:[...resident.values()].reduce((n,bytes)=>n+bytes,0),banks:resident.size+Number(resident.has(sibling))
 }));
 const pool=budget.reserve('npc',16293408,4);
 assert.ok(pool);budget.adoptNpc(pool,{bytes:16293408,banks:4});
 const evicted=[],workers=[],installed=[],disposed=[],attachedVoices=[];
 let demand=null,clock=0,idle=true,pinned=new Set([sibling]);
 const resid=new PlayerBankResidency10({bankBytes:required,budget,
  current:request=>demand?.identity===request.identity&&demand.bank===request.bank&&demand.expiresAt>clock,
  idle:()=>idle,
  victims:request=>[...resident].filter(([b])=>b!==request.bank&&!pinned.has(b)).map(([bank,bytes])=>({bank,bytes})),
  retire:bank=>{evicted.push(bank.model);assert(resident.delete(bank));},
  install:(request,plan,current,voices)=>{
   if(expireAtInstall)clock=request.expiresAt;
   if(!current())return false;
   resident.set(request.bank,plan.bytes);installed.push(request.identity);
   attachedVoices.push(voices);
  },
  releasePlan:plan=>disposed.push(plan),
  now:()=>clock,
  prepare:request=>{
   const ready=Promise.withResolvers(), closed=Promise.withResolvers();
   const work={request,finish:ready.resolve,fail:ready.reject,finishClose:closed.resolve,failClose:closed.reject,
    closeCalled:0,materialized:0,discarded:0};
   work.complete=()=>work.finish({
    materialize(){work.materialized++;return {bytes:required.get(request.bank)};},
    discard(){work.discarded++;},workerMs:30
   });
   workers.push(work);return {ready:ready.promise,close(){work.closeCalled++;return closed.promise;}};
  }
 });
 const offer=(b,identity,model=1,expiresAt=250)=>{
  demand=b?{bank:b,identity,model,expiresAt,context:'player',options:{}}:null;
  resid.observe(demand,Math.round(clock*48));
 };
 return {resid,budget,resident,evicted,workers,installed,disposed,attachedVoices,offer,setClock:at=>{clock=at;},
  setIdle:value=>{idle=value;},pinAll:()=>{pinned=new Set(resident.keys());}};
}

test('one exact player plan swaps with outgoing plus NPC charges and returns from an untouched plan',async()=>{
 const f=fixture();
 assert.equal(f.budget.diagnostics().residentBytes,66158100);
 f.offer(burrito,'car-2:1:2948279460:player',2948279460);
 await nextTurn();
 assert.deepEqual(f.evicted,['driftsentinel2']);
 assert.equal(f.budget.diagnostics().reservedBytes,20523596);
 assert.equal(f.budget.diagnostics().chargedBytes,66160212);
 assert.equal(f.budget.reserveNpc(17244172,5),null);
 f.workers[0].complete();
 await nextTurn();
 assert.equal(f.workers[0].closeCalled,1);
 assert.equal(f.installed.length,0);
 f.workers[0].finishClose();
 await nextTurn();await nextTurn();
 assert.deepEqual(f.installed,['car-2:1:2948279460:player']);
 assert.equal(f.budget.diagnostics().reservedBytes,0);
 f.offer(sentinel,'car-1:2:873639469:player',873639469);
 await nextTurn();
 assert.deepEqual(f.evicted,['driftsentinel2','burrito']);
 f.workers[1].complete();f.workers[1].finishClose();
 await nextTurn();await nextTurn();
 assert.equal(f.budget.diagnostics().residentBytes,66158100);
 assert.equal(f.installed.at(-1),'car-1:2:873639469:player');
 await f.resid.close();
});

test('a prepared completion cannot adopt the old role acquisition after rapid handle reuse',async()=>{
 const f=fixture();
 f.offer(burrito,'same-handle:1:burrito:player',2948279460);
 await nextTurn();
 f.offer(burrito,'same-handle:2:speedo:player',3484649228);
 f.workers[0].complete();
 await nextTurn();
 assert.equal(f.budget.diagnostics().reservedBytes,20523596);
 f.workers[0].finishClose();
 await nextTurn();await nextTurn();
 assert.equal(f.workers[0].materialized,0);
 assert.equal(f.workers[0].discarded,1);
 assert.equal(f.installed.length,0);
 assert.equal(f.workers[1].request.model,3484649228);
 f.workers[1].complete();f.workers[1].finishClose();
 await nextTurn();await nextTurn();
 assert.deepEqual(f.installed,['same-handle:2:speedo:player']);
 await f.resid.close();
});

test('a pinned victim, insufficient space and the NPC reservation keep the last safe state',async()=>{
 const f=fixture();f.pinAll();
 f.offer(burrito,'player-busy');
 await nextTurn();
 assert.deepEqual(f.evicted,[]);assert.equal(f.workers.length,0);
 assert.equal(f.resid.diagnostics().waiting.reason,'player-preparation-capacity');
 assert.equal(f.resid.diagnostics().waiting.requiredBytes,20523596);
 assert.equal(f.resid.diagnostics().waiting.availableBytes,950764);
 f.budget.releaseNpc();
 const npc=f.budget.reserveNpc(17244172,5);
 assert.ok(npc);
 f.offer(burrito,'player-await-npc');
 await nextTurn();
 assert.equal(f.resid.diagnostics().waiting.reason,'bank-preparation-in-progress');
 assert.deepEqual(f.evicted,[]);
 f.budget.cancel(npc);
 f.setClock(251);f.setIdle(false);f.offer(null);
 await f.resid.close();
});

test('a player lease expiring during the idle install never makes the prepared bank resident',async()=>{
 const f=fixture({expireAtInstall:true});
 f.offer(burrito,'expiring-player');
 await nextTurn();
 f.workers[0].complete();f.workers[0].finishClose();
 await nextTurn();await nextTurn();
 assert.deepEqual(f.installed,[]);
 assert.equal(f.disposed.length,1);
 assert.equal(f.budget.diagnostics().reservedBytes,0);
 assert.equal(f.resid.diagnostics({history:true}).transitions.at(-1).event,'lease-lost-before-admission');
 await f.resid.close();
});

test('a joined receipt can provide two untouched voices and measured import before final publication',async()=>{
 const f=fixture(),voices=[{frame:0},{frame:0}];
 f.offer(burrito,'joined-player');
 await nextTurn();
 const worker=f.workers[0];
 worker.finish({workerMs:30,receiptMs:.2,
  materialize(){assert.fail('ordinary revalidation bypasses the verified receipt batch');},
  materializeWithVoices(){
   assert.equal(f.budget.diagnostics().reservedBytes,required.get(burrito));
   return {plan:{bytes:required.get(burrito)},voices,importMs:5,constructorMs:[.4,.3]};
  },discard(){worker.discarded++;}
 });
 await nextTurn();
 assert.equal(f.installed.length,0);
 worker.finishClose();
 await nextTurn();await nextTurn();
 assert.equal(f.attachedVoices[0],voices);
 assert.equal(worker.discarded,1);
 const resident=f.resid.diagnostics({history:true}).transitions.at(-1);
 assert.equal(resident.event,'resident');
 assert.equal(resident.receiptMs,.2);
 assert.equal(resident.importMs,5);
 assert.deepEqual(resident.constructorMs,[.4,.3]);
 assert.equal(f.budget.diagnostics().reservedBytes,0);
 await f.resid.close();
});

test('a worker failure holds the reservation until the one close proof',async()=>{
 const f=fixture();
 f.offer(burrito,'failed-player');
 await nextTurn();
 const worker=f.workers[0];
 worker.fail(Error('verified test preparation failed'));
 await nextTurn();
 assert.equal(worker.closeCalled,1);
 assert.equal(f.budget.diagnostics().reservedBytes,required.get(burrito));
 worker.finishClose();
 await nextTurn();await nextTurn();
 assert.equal(f.budget.diagnostics().reservedBytes,0);
 assert.deepEqual(f.installed,[]);
 assert.equal(f.resid.diagnostics().waiting.reason,'player-preparation-failed');
 await f.resid.close();
 assert.equal(worker.closeCalled,1);
});

test('STOP cancels staged work once and releases its reservation only after worker join',async()=>{
 const f=fixture();
 f.offer(burrito,'staged-player');
 await nextTurn();
 const worker=f.workers[0];
 const stopping=f.resid.close();
 worker.fail(Error('test worker stopped'));
 await nextTurn();
 assert.equal(worker.closeCalled,1);
 assert.equal(f.budget.diagnostics().reservedBytes,required.get(burrito));
 worker.finishClose();
 await stopping;
 assert.equal(worker.closeCalled,1);
 assert.equal(f.budget.diagnostics().reservedBytes,0);
 assert.deepEqual(f.installed,[]);
});

test('unproven worker closure discards the receipt but cannot return its reservation',async()=>{
 const f=fixture();
 f.offer(burrito,'uncertain-player');
 await nextTurn();
 const worker=f.workers[0];
 worker.complete();
 await nextTurn();
 worker.failClose(Error('worker closure unproven'));
 await nextTurn();await nextTurn();
 assert.equal(worker.closeCalled,1);
 assert.equal(worker.materialized,0);
 assert.equal(worker.discarded,1);
 assert.deepEqual(f.installed,[]);
 assert.equal(f.budget.diagnostics().reservedBytes,required.get(burrito));
 assert.equal(f.resid.diagnostics().waiting.reason,'player-worker-close-unproven');
 await assert.rejects(f.resid.close(),/worker closure unproven/);
 assert.equal(worker.closeCalled,1);
 assert.equal(f.budget.diagnostics().reservedBytes,required.get(burrito));
});

test('withdrawal cancels a completed acquisition even when exactly the same demand returns before join',async()=>{
 const f=fixture();
 f.offer(burrito,'reacquired');await nextTurn();
 f.offer(null);f.offer(burrito,'reacquired');
 const first=f.workers[0];assert.equal(first.closeCalled,1);
 first.complete();first.finishClose();await nextTurn();await nextTurn();
 assert.equal(first.materialized,0);assert.equal(first.discarded,1);assert.equal(f.installed.length,0);
 assert.equal(f.workers.length,2);f.workers[1].complete();f.workers[1].finishClose();
 await nextTurn();await nextTurn();assert.deepEqual(f.installed,['reacquired']);await f.resid.close();
});

test('a metadata estimate uses available capacity, caches an exact success and retries a short grant only after capacity grows',async()=>{
 const limit=64*1024*1024, bank={model:'range'},charge={minimumPlanBytes:1200,maximumPlanBytes:3000,pcmBytes:380};
 let free=1500,attempts=0,installed=0,now=10;
 const budget=new FleetSourceBudget10(()=>({bytes:limit-free,banks:1,playerRawPcmBytes:0}));
 const {SourcePreparationBudgetError10}=await import('../src/acoustics/vehicle/source-preparation-budget10.mjs');
 const residency=new PlayerBankResidency10({bankBytes:new Map([[bank,charge]]),budget,current:()=>true,idle:()=>true,
  victims:()=>[],retire:()=>assert.fail('active banks must remain untouched'),releasePlan:()=>{},now:()=>now,
  prepare:(_request,maximumBytes)=>{
   attempts++;
   const ready=maximumBytes<1850?Promise.reject(new SourcePreparationBudgetError10('bytes',maximumBytes)):
    Promise.resolve({materialize:()=>({bytes:1850}),discard(){}});
   return {ready,close:()=>Promise.resolve()};
  },install(){installed++;}});
 const request={bank,model:9,identity:'one',context:'player',expiresAt:100};
 residency.observe(request,0);await nextTurn();await nextTurn();
 assert.equal(attempts,1);assert.equal(installed,0);assert.equal(budget.diagnostics().reservedBytes,0);
 for(let i=0;i<3;i++){residency.observe(request,i+1);await nextTurn();}
 assert.equal(attempts,1);
 free=2000;residency.observe(request,4);await nextTurn();await nextTurn();
 assert.equal(installed,1);assert.equal(attempts,2);assert.equal(charge.knownBytes,1850);
 await residency.close();
});

test('synchronous publication has one coherent charge before, inside and after player adoption',()=>{
 const limit=64*1024*1024,actual=1200;
 const local={bytes:limit-2000,banks:7,playerRawPcmBytes:500},budget=new FleetSourceBudget10(()=>local);
 const grant=budget.reserve('player',2000,1);assert(grant);
 const sample=()=>{const d=budget.diagnostics();return [d.chargedBytes,d.chargedBanks,d.reservedBytes,d.reservationRole,d.playerRawPcmBytes];};
 const staging=[limit,8,2000,'player',500];
 assert.deepEqual(sample(),staging);
 const result=budget.publishPlayer(grant,actual,()=>{
  assert.deepEqual(sample(),staging);
  local.bytes+=actual;local.banks++;local.playerRawPcmBytes+=100;
  assert.deepEqual(sample(),staging,'the new bank still belongs to the one publishing reservation');
  assert.deepEqual(budget.remaining(),{bytes:0,banks:0});
  assert.equal(budget.reserveNpc(1,1),null);
  assert.throws(()=>budget.cancel(grant),/publication/);
  return 2;
 });
 assert.equal(result,2);assert.deepEqual(sample(),[limit-800,8,0,null,600]);
 assert.equal(budget.diagnostics().peakChargedBytes,limit);
});

test('a rejected or rolled-back publication retains its exact reservation through object cleanup',()=>{
 const local={bytes:100,banks:1},budget=new FleetSourceBudget10(()=>local),token=budget.reserve('player',2000,1);
 assert.equal(budget.publishPlayer(token,1500,()=>false),false);assert.equal(budget.diagnostics().chargedBytes,2100);
 assert.throws(()=>budget.publishPlayer(token,1500,()=>{throw Error('publication rejected');}),/publication rejected/);
 assert.equal(budget.diagnostics().chargedBytes,2100);
 assert.equal(budget.reserveNpc(10,1),null);budget.cancel(token);
 assert.equal(budget.diagnostics().chargedBytes,100);
});

test('failed gameplay publication removes only its exact staged plan and voices',async()=>{
 const {StockGameplay}=await import('../src/acoustics/vehicle/gameplay.mjs');
 const target={model:'target'},sibling={model:'sibling'},staged={bytes:123},existing={bytes:456};
 const siblingVoice={},plans=new Map([[sibling,existing]]),removed=[];
 const voices=new Map([[sibling,siblingVoice]]),store=voices.set.bind(voices);
 voices.set=(bank,value)=>{store(bank,value);if(bank===target)throw Error('interrupted voice publication');return voices;};
 const registry={preparedSourcePlan10:bank=>plans.get(bank),adoptPlayerSourcePlan10:(_model,plan)=>plans.set(target,plan),
  removePlayerSourcePlan10:bank=>{removed.push(bank);plans.delete(bank);}};
 const engine={registry,preparedLocalRefills10:new Set(),preparedFleetBanks10:new Set([sibling]),preparedFleetVoices10:voices,
  lastFrame:-1,pipeline:{renderer:{frame:0}},now:()=>0,slots:[]};
 const budget=new FleetSourceBudget10(()=>({banks:plans.size,bytes:[...plans.values()].reduce((n,p)=>n+p.bytes,0)}));
 StockGameplay.prototype.requirePlayerBankResidency10.call(engine,{bankBytes:new Map(),budget,idle:()=>true,prepare(){}});
 const pair=[0,1].map(()=>({vehicle:target,frame:0,stats:{frames:0}})),grant=budget.reserve('player',123,1);
 assert.throws(()=>budget.publishPlayer(grant,123,()=>engine.playerBankResidency10.install({model:1,bank:target},staged,()=>true,pair)),/interrupted voice publication/);
 assert.deepEqual(removed,[target]);assert.deepEqual([...plans],[[sibling,existing]]);
 assert.deepEqual([...voices],[[sibling,siblingVoice]]);assert.deepEqual([...engine.preparedFleetBanks10],[sibling]);
 assert.equal(budget.diagnostics().reservedBytes,123);budget.cancel(grant);
});
