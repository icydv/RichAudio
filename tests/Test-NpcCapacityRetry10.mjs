import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {NpcBankResidency10} from '../src/acoustics/vehicle/npc-bank-residency10.mjs';
import {FleetSourceBudget10} from '../src/acoustics/vehicle/fleet-source-budget10.mjs';
import {loadStockNpcAssetIndex,loadStockNpcAssets,measureStockSourcePreparation10} from '../src/acoustics/vehicle/stock-source.mjs';
import {NpcBlockWorker} from '../src/acoustics/vehicle/npc-block-worker.mjs';
import {writeOriginalNpcWorkerPackage} from './fixtures/OriginalNpcBlockWorker.mjs';

const cap=64*1024*1024;
const wait=async predicate=>{
 for(let i=0;i<40;i++){if(predicate())return;await nextTurn();}
 assert(predicate(),'expected coordinator transition');
};
function inputs(t){
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'RichAudio-npc-capacity-'));
 t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
 const {npcManifest}=writeOriginalNpcWorkerPackage(folder);
 const data=JSON.parse(fs.readFileSync(npcManifest)),first=data.vehicles[0];
 for(const model of ['requested','other'])data.vehicles.push({...structuredClone(first),model});
 fs.writeFileSync(npcManifest,JSON.stringify(data));
 return {npcManifest,banks:[...loadStockNpcAssetIndex(npcManifest).vehicles.values()]};
}

async function fixture(t){
 const {banks}=inputs(t);
 const workers=[];let clock=0,frame=0,headroom=5000000;
 const budget=new FleetSourceBudget10(()=>({banks:3,bytes:cap-headroom})),rows=(bank,bytes)=>[{model:bank.model,bytes,exhaustPeak:.25,spareVoices:5}];
 const coord=new NpcBankResidency10({banks,startupBanks:[banks[0]],maximumBytes:10000000,maximumBanks:5,budget,now:()=>clock,
  createWorker(selected,grant){
   const ready=Promise.withResolvers(),closed=Promise.withResolvers(),bank=selected[0];
   const w={bank,grant,ready:ready.promise,closed:false,closeCount:0,supportsBank:b=>b===bank,availableVoices:b=>b===bank?5:0,
    close(){this.closeCount++;return closed.promise;},
    join(){closed.resolve();this.closed=true;},failJoin(){closed.reject(Error('worker closure unproven'));},
    reject(e){ready.reject(e);},succeed(bytes){ready.resolve({banks:rows(bank,bytes),unpreparedBanks:[],bytes});},
    deny(requiredBytes,maximum=grant.bytes){ready.resolve({banks:[],bytes:0,unpreparedBanks:[{model:bank.model,reason:'bytes',maximum,...(requiredBytes===undefined?{}:{requiredBytes})}]});}};
   workers.push(w);if(workers.length===1)w.succeed(250000);return w;
  }});
 await coord.ready;
 const offer=(bank,identity='entity:1:player-model:npc',expiresAt=250,pinned=false)=>coord.observe(bank?{bank,identity,expiresAt}:null,pinned,++frame);
 const start=async(id='target:1')=>{offer(banks[1],id);await wait(()=>workers[0].closeCount);workers[0].join();await wait(()=>workers.length===2);return workers[1];};
 const stop=async()=>{for(const w of workers)w.join();await coord.close();};
 return {coord,budget,banks,workers,offer,start,stop,setHeadroom:n=>{headroom=n;},setClock:n=>{clock=n;}};
}

test('an exact measured charge defers across aliases and wakes only after a sufficient grant',async t=>{
 const f=await fixture(t),[,bank]=f.banks;
 const rejected=await f.start();
 rejected.deny(5436328,3514064);await wait(()=>rejected.closeCount);
 assert.equal(f.budget.diagnostics().reservedBytes,5000000);rejected.join();
 await wait(()=>f.budget.diagnostics().reservedBytes===0);
 const d=f.coord.diagnostics({history:true});
 assert.deepEqual(d.failedBanks,[]);assert.equal(d.capacityDeferrals[0].knownRequiredBytes,5436328);
 assert.equal(d.capacityDeferrals[0].grantedBytes,5000000);
 for(const headroom of [5000000,3000000,5200000]){
  f.setHeadroom(headroom);f.offer(bank,'same-handle:2:alias');await nextTurn();
  assert.equal(f.workers.length,2);assert.equal(f.coord.canWait(bank),false);
 }
 f.setHeadroom(5436328);f.offer(bank,'same-handle:2:alias');await wait(()=>f.workers.length===3);
 f.workers[2].succeed(5436328);await wait(()=>f.coord.supportsBank(bank));
 const accepted=f.coord.diagnostics({history:true}).transitions.at(-1);
 assert.equal(accepted.identity,'same-handle:2:alias');assert.equal(accepted.grantedBytes,5436328);
 assert.equal(f.budget.diagnostics().chargedBytes,cap);await f.stop();
});

test('a bounded denial without exact required bytes waits for a higher effective grant, across owner close and contention',async t=>{
 const f=await fixture(t),[,bank]=f.banks;
 const worker=await f.start();
 worker.deny(undefined,16000);await wait(()=>worker.closeCount);f.setHeadroom(7000000);
 f.offer(bank,'target:1');assert.equal(f.workers.length,2);
 assert.equal(f.budget.reserve('player',1,1),null,'uncertain/in-flight owner still owns its whole grant');
 // Hold capacity unchanged through the join, then publish a competing owner reservation.
 f.setHeadroom(5000000);worker.join();await wait(()=>f.budget.diagnostics().reservedBytes===0);
 assert.equal(f.coord.diagnostics().capacityDeferrals[0].knownRequiredBytes,null);
 f.setHeadroom(6500000);const competing=f.budget.reserve('player',2000000,1);assert(competing);
 f.offer(bank,'target:1');await nextTurn();assert.equal(f.workers.length,2);
 f.budget.cancel(competing);f.offer(bank,'target:1');await wait(()=>f.workers.length===3);
 assert.equal(f.workers[2].grant.bytes,6500000);f.workers[2].succeed(6000000);
 await wait(()=>f.coord.supportsBank(bank));await f.stop();
});

test('an expired acquisition and a stale worker cannot revive after headroom returns',async t=>{
 const f=await fixture(t),[,bank]=f.banks;
 const denied=await f.start();denied.deny(6200000);await wait(()=>denied.closeCount);
 f.setHeadroom(7000000);f.setClock(250);denied.join();await wait(()=>f.budget.diagnostics().reservedBytes===0);
 await nextTurn();assert.equal(f.workers.length,2);
 f.offer(bank,'same-handle:2',500);await wait(()=>f.workers.length===3);
 const stale=f.workers[2];f.offer(null);f.offer(bank,'same-handle:2',500);
 stale.succeed(6200000);await wait(()=>stale.closeCount);stale.join();
 await wait(()=>f.workers.length===4);assert.equal(f.coord.supportsBank(bank),false);
 f.workers[3].succeed(6200000);await wait(()=>f.coord.supportsBank(bank));
 assert.equal(f.coord.diagnostics({history:true}).transitions.filter(r=>r.event==='resident'&&r.model===bank.model).length,1);await f.stop();
});

test('frozen source faults remain sticky across headroom gains, including errors with budget-like text',async t=>{
 const f=await fixture(t),[,bank]=f.banks;
 const bad=await f.start();bad.reject(Error('source binding differs: bytes did not fit preparation budget'));
 await wait(()=>bad.closeCount);bad.join();await wait(()=>f.coord.diagnostics().failedBanks.length);
 f.setHeadroom(9000000);f.offer(bank,'new generation');await nextTurn();
 assert.equal(f.coord.canWait(bank),false);assert.equal(f.workers.length,2);await f.stop();
});

test('unproven worker closure quarantines its reservation; Stop joins each owner only once',async t=>{
 const f=await fixture(t),[,bank]=f.banks;const w=await f.start();
 w.deny(6000000);await wait(()=>w.closeCount);w.failJoin();
 await wait(()=>f.coord.canWait(bank)===false);f.setHeadroom(7000000);f.offer(bank,'replacement');
 await assert.rejects(f.coord.close(),/closure unproven/);assert.equal(w.closeCount,1);
 assert.equal(f.budget.diagnostics().reservedBytes,5000000);assert.equal(f.workers.length,2);
});

test('Stop cancels prepared work and releases its grant only after the incoming worker joins',async t=>{
 const f=await fixture(t),w=await f.start();const stopping=f.coord.close();
 w.reject(Error('NPC worker stopped'));await wait(()=>w.closeCount);
 assert.equal(f.budget.diagnostics().reservedBytes,5000000);w.join();await stopping;await f.coord.close();
 assert.equal(w.closeCount,1);assert.equal(f.budget.diagnostics().reservedBytes,0);assert.equal(f.coord.supportsBank(w.bank),false);
});

test('real source worker identifies a byte shortage separately from corrupt bytes',async t=>{
 const {banks,npcManifest}=inputs(t),bank=banks[0],exact=measureStockSourcePreparation10(loadStockNpcAssets(npcManifest,{models:[bank.model]}).vehicles.get(bank.model));
 const launch=()=>new NpcBlockWorker({session:'c'.repeat(32),npcManifest,banks:[{bank,options:{}}],maximumBanks:1,maximumPreparationBytes:exact-1000});
 const short=launch();
 try{const result=await short.ready;assert.equal(result.banks.length,0);assert.equal(result.unpreparedBanks[0].requiredBytes,exact);assert.equal(result.unpreparedBanks[0].reason,'bytes');}
 finally{await short.close();}
 const file=path.join(path.dirname(npcManifest),bank.layers.engine.idle.file),content=fs.readFileSync(file);content[0]^=1;fs.writeFileSync(file,content);
 const faulty=launch();try{await assert.rejects(faulty.ready,/binding differs/);}finally{await faulty.close();}
});

test('a grant that grows during incoming closure can service the current acquisition only after join',async t=>{
 const f=await fixture(t),w=await f.start();
 w.deny(6200000);await wait(()=>w.closeCount);
 f.setHeadroom(6300000);await nextTurn();assert.equal(f.workers.length,2);
 w.join();await wait(()=>f.workers.length===3);
 assert.equal(f.workers[2].grant.bytes,6300000);f.workers[2].succeed(6200000);
 await wait(()=>f.coord.supportsBank(f.banks[1]));await f.stop();
});

test('an unconfirmed join rejects Stop even when an incoming worker never reports readiness',async t=>{
 const f=await fixture(t),w=await f.start(),stopping=f.coord.close();
 await wait(()=>w.closeCount);w.failJoin();
 const result=await Promise.race([stopping.then(()=>null,e=>e.message),nextTurn().then(()=>null)]);
 assert.equal(result,'worker closure unproven');assert.equal(f.budget.diagnostics().reservedBytes,5000000);
 w.reject(Error('late cancellation'));await nextTurn();
});


test('a verified grant denial racing supersession still defers the bank for the new generation',async t=>{
 const f=await fixture(t),[,bank]=f.banks,w=await f.start('old');
 f.offer(bank,'new');
 w.deny(6000000);await wait(()=>w.closeCount);w.join();
 await wait(()=>f.budget.diagnostics().reservedBytes===0);
 f.offer(bank,'new');await nextTurn();
 assert.equal(f.workers.length,2);assert.equal(f.coord.canWait(bank),false);
 f.setHeadroom(6100000);f.offer(bank,'new');await wait(()=>f.workers.length===3);
 f.workers[2].succeed(6000000);await wait(()=>f.coord.supportsBank(bank));
 assert.equal(f.coord.diagnostics({history:true}).transitions.at(-1).identity,'new');await f.stop();
});
