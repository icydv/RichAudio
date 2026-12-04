import {isIndexedStockNpcBank,sourcePreparationLimits10} from './stock-source.mjs';

// A bounded rejection refers to the worker's actual grant at dispatch. Free
// space sampled at completion can differ after an unrelated player turnover.
class NpcCapacityDenial extends Error{
 constructor(details){super('requested NPC bank did not fit preparation budget');this.details=details;}
}

// Only an NPC-free block boundary can relinquish this one-worker owner.
// Released path generations retain their PCM inside the acoustic renderer.
export class NpcBankResidency10{
 constructor({banks,startupBanks,maximumBytes,maximumBanks,createWorker,now,budget=null}){
  if(!Array.isArray(banks)||!banks.length||!banks.every(isIndexedStockNpcBank)||
     !Array.isArray(startupBanks)||!startupBanks.length||new Set(startupBanks).size!==startupBanks.length||
     startupBanks.some(bank=>!banks.includes(bank))||startupBanks.length>maximumBanks||
     !Number.isSafeInteger(maximumBytes)||maximumBytes<1||maximumBytes>sourcePreparationLimits10.maximumBytes||
     !Number.isInteger(maximumBanks)||maximumBanks<1||maximumBanks>sourcePreparationLimits10.maximumBanks||
     typeof createWorker!=='function'||typeof now!=='function')throw Error('bounded exact NPC bank residency required');
  Object.assign(this,{known:new Set(banks),maximumBytes,maximumBanks,createWorker,now,budget});
  this.bankPool=new Map();
  this.resident=[];
  this.failed=new Map();this.deferred=new Map();
  this.closures=new WeakMap();this.ownerSequence=0;this.acquisition=0;
  this.transitions=[];
  this.owner=null;this.preparing=null;this.retiring=null;this.closed=false;
  this.demand=null;this.pinned=false;this.frame=0;
  this.ready=this.#open(startupBanks);
 }
 tracksBank(bank){return this.known.has(bank);}
 canWait(bank){
  if(this.closed||this.terminalError||!this.tracksBank(bank)||this.failed.has(bank))return false;
  return !this.deferred.has(bank)||this.preparingRequest?.bank===bank||this.#allowsRetry(bank,this.#availableGrant());
 }
 supportsBank(bank){return this.owner?.supportsBank(bank)===true;}
 availableVoices(bank){return this.owner?.availableVoices(bank)??0;}
 exhaustPeak(bank){return this.bankPool.get(bank)?.exhaustPeak;}
 source(bank){return this.owner?.source(bank)??null;}
 beginBlock(){this.rendering=true;}
 begin(...args){return this.owner?.begin(...args)??null;}
 join(...args){return this.owner.join(...args);}
 recordRenderInputs(...args){this.owner?.recordRenderInputs(...args);}
 #record(event,bank=this.demand?.bank,identity=this.demand?.identity,details={}){
  this.transitions.push({event,frame:this.frame,atMs:this.now(),model:bank?.model??null,identity:identity??null,
   banks:this.resident.map(row=>({...row})),planBytes:this.#planBytes(),...details});
  if(this.transitions.length>64)this.transitions.shift();
 }
 #planBytes(){return this.resident.reduce((bytes,row)=>bytes+row.bytes,0);}
 #qualifies(request){
  return request&&this.tracksBank(request.bank)&&!this.failed.has(request.bank)&&!this.terminalError&&!this.supportsBank(request.bank)&&
   Number.isFinite(request.expiresAt)&&request.expiresAt>this.now()&&(!request.isCurrent||request.isCurrent());
 }
 #current(request){
  return this.#qualifies(this.demand)&&this.demand.acquisition===request.acquisition;
 }
 #availableGrant(){
  if(!this.budget)return {bytes:this.maximumBytes,banks:this.maximumBanks};
  if(this.budget.preparing)return null;
  const free=this.budget.remaining(this.#planBytes(),this.resident.length);
  return {bytes:Math.min(this.maximumBytes,free.bytes),banks:Math.min(this.maximumBanks,free.banks)};
 }
 #allowsRetry(bank,grant){
  if(!grant||grant.bytes<1||grant.banks<1)return false;
  const prior=this.deferred.get(bank);
  if(!prior)return true;
  if(prior.reason==='banks')return grant.banks>prior.grantedBanks;
  return prior.knownRequiredBytes===null?grant.bytes>prior.grantedBytes:grant.bytes>=prior.knownRequiredBytes;
 }
 #turnoverCapacity(){return this.#allowsRetry(this.demand?.bank,this.#availableGrant());}
 #closeWorker(worker){
  if(!worker)return Promise.resolve();
  let closing=this.closures.get(worker);
  if(!closing){
   closing=Promise.resolve().then(()=>worker.close()).catch(error=>{this.terminalError=error;throw error;});
   this.closures.set(worker,closing);
  }
  return closing;
 }
 async #open(banks,request=null){
  const reservation=this.budget?.reserveNpc(this.maximumBytes,this.maximumBanks);
  if(this.budget&&!reservation)return null;
  const grant={grantedBytes:reservation?.bytes??this.maximumBytes,grantedBanks:reservation?.banks??this.maximumBanks,
   ownerSequence:++this.ownerSequence};
  let worker,adopted=false;
  try{
   worker=this.preparing=this.createWorker(banks,reservation);this.preparingRequest=request;
   if(worker.workers)grant.workerThreadIds=worker.workers.map(w=>w.threadId);
   if(request)this.#record('preparing',request.bank,request.identity,{...grant,...this.#requestEvidence(request)});
   const result=await worker.ready;
   if(this.closed)return null;
   // A verified capacity fact belongs to the exact bank and grant. A superseded
   // acquisition can contribute this fact, but can never install a ready owner.
   if(request&&result.bytes===0&&Array.isArray(result.banks)&&result.banks.length===0&&result.unpreparedBanks?.length===1){
    const row=result.unpreparedBanks[0];
    if(row?.model===request.bank.model&&['bytes','banks'].includes(row.reason)&&
       Number.isSafeInteger(row.maximum)&&row.maximum>=0&&row.maximum<=(row.reason==='bytes'?grant.grantedBytes:grant.grantedBanks)&&
       (row.requiredBytes===undefined||row.reason==='bytes'&&Number.isSafeInteger(row.requiredBytes)&&
        row.requiredBytes>grant.grantedBytes&&row.requiredBytes<=sourcePreparationLimits10.maximumBytes))
     throw new NpcCapacityDenial({...grant,reason:row.reason,workerMaximum:row.maximum,knownRequiredBytes:row.requiredBytes??null});
   }
   if(request&&!this.#current(request))return null;
   if(!Array.isArray(result.banks)||result.banks.length!==banks.length||
      banks.some(bank=>!result.banks.some(row=>row.model===bank.model))||result.unpreparedBanks?.length||
      !Number.isSafeInteger(result.bytes)||result.bytes<1||result.bytes>grant.grantedBytes||result.banks.length>grant.grantedBanks)
    throw Error('requested NPC bank did not fit preparation budget or readiness receipt differs');
   if(reservation)this.budget.adoptNpc(reservation,{bytes:result.bytes,banks:result.banks.length});
   this.owner=worker;this.ownerGrant=grant;this.resident=result.banks;
   for(const bank of banks)this.bankPool.set(bank,result.banks.find(row=>row.model===bank.model));
   if(request)this.deferred.delete(request.bank);
   adopted=true;this.#record('resident',request?.bank,request?.identity,{...grant,
    ...(request?{...this.#requestEvidence(this.demand),startupMs:result.startupMs,prepareMs:result.prepareMs}:{})});
   return result;
  }finally{
   if(!adopted){
    await this.#closeWorker(worker);
    if(reservation)this.budget.cancel(reservation);
   }
   this.preparing=null;this.preparingRequest=null;
  }
 }
 #requestEvidence(request){
  return {observationSequence:request.observationSequence,observationFrame:request.observationFrame,
   listenerGeneration:request.listenerGeneration,leaseExpiresAt:request.expiresAt};
 }
 observe(request,pinned,frame){
  this.rendering=false;this.pinned=pinned;this.frame=frame;
  const candidate=this.#qualifies(request)?request:null;
  const changed=candidate?.identity!==this.demand?.identity||candidate?.bank!==this.demand?.bank||candidate?.listenerGeneration!==this.demand?.listenerGeneration||
   this.demand&&this.demand.expiresAt<=this.now();
  if(changed){
   this.acquisition++;
   if(candidate)this.#record('waiting',candidate.bank,candidate.identity,this.#requestEvidence(candidate));
   if(this.preparingRequest)void this.#closeWorker(this.preparing).catch(()=>{});
  }
  this.demand=candidate?{...candidate,acquisition:this.acquisition}:null;
  this.#schedule();
 }
 #schedule(){
  if(this.closed||this.scheduled||this.turn||this.preparing||this.retiring||this.owner?.pending||this.rendering||this.pinned||!this.#qualifies(this.demand)||!this.#turnoverCapacity())return;
  this.scheduled=setImmediate(()=>{
   this.scheduled=null;
   const request=this.demand;
   if(this.closed||this.rendering||this.pinned||this.owner?.pending||!this.#qualifies(request)||!this.#turnoverCapacity())return;
   this.turn=this.#replace(request).finally(()=>{this.turn=null;this.#schedule();});
  });
 }
 async #replace(request){
  try{
   if(this.owner){
    const old=this.retiring=this.owner;
    this.owner=null;this.bankPool.clear();this.#record('closing',request.bank,request.identity,this.ownerGrant);
    await this.#closeWorker(old);
    this.budget?.releaseNpc();
    this.retiring=null;this.resident=[];this.#record('closed',request.bank,request.identity,this.ownerGrant);this.ownerGrant=null;
   }
   if(this.closed||!this.#current(request)||!this.#turnoverCapacity())return;
   const ready=await this.#open([request.bank],request);
   if(!ready&&!this.closed)this.#record('lease-lost-before-admission',request.bank,request.identity);
  }catch(error){
   if(this.closed)return;
   if(this.terminalError||this.retiring){this.terminalError=error;this.#record('worker-close-unproven',request.bank,request.identity);return;}
   if(error instanceof NpcCapacityDenial){
    const details={...error.details,identity:request.identity};
    this.deferred.set(request.bank,details);this.#record('capacity-deferred',request.bank,request.identity,details);return;
   }
   if(!this.#current(request)){this.#record('lease-lost-before-admission',request.bank,request.identity);return;}
   this.failed.set(request.bank,error.message);
   this.#record('preparation-failed',request.bank,request.identity);
  }
 }
 diagnostics({history=false}={}){
  const shared=this.budget?.diagnostics();
  const planBytes=this.#planBytes(),localPlanBytes=shared?.playerPlanBytes??sourcePreparationLimits10.maximumBytes-this.maximumBytes;
  return {policy:'one-owner-quiescent-turnover',pinned:this.pinned,knownBanks:this.known.size,
   residentBanks:this.resident.map(row=>({...row,spareVoices:this.owner?.availableVoices([...this.bankPool.keys()].find(bank=>bank.model===row.model))??0})),
   planBytes,localPlanBytes,combinedPlanBytes:planBytes+localPlanBytes,combinedMaximumBytes:sourcePreparationLimits10.maximumBytes,
   maximumBytes:this.maximumBytes,maximumBanks:this.maximumBanks,
   reservedPreparationBytes:shared?(shared.reservationRole==='npc'?shared.reservedBytes:0):(this.preparing?this.maximumBytes:0),
   ownerCount:Number(!!(this.owner||this.preparing||this.retiring)),waitingModel:this.demand?.bank.model??null,
   capacityDeferrals:[...this.deferred].map(([bank,details])=>({model:bank.model,...details})),
   failedBanks:[...this.failed].map(([bank,reason])=>({model:bank.model,reason})),
   ...(history?{transitions:this.transitions.slice()}:{} )};
 }
 close(){
  return this.closeTask??=(async()=>{
   this.closed=true;this.demand=null;clearImmediate(this.scheduled);
   await Promise.all([this.#closeWorker(this.owner),this.#closeWorker(this.preparing),this.#closeWorker(this.retiring)]);
   await Promise.allSettled([this.ready,this.turn]);
   if(this.terminalError)throw this.terminalError;
   this.budget?.releaseNpc();
   this.owner=null;this.bankPool.clear();this.resident=[];this.pinned=false;
   this.#record('shutdown-closed',null,null);
  })();
 }
}
