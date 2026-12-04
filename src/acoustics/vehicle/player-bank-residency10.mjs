import {SourcePreparationBudgetError10} from './source-preparation-budget10.mjs';

// A preparation has no vehicle cursor. Only an idle producer turn may
// attach its immutable data and untouched voices to a current acquisition.
export class PlayerBankResidency10 {
 constructor({bankBytes,budget,current,idle,victims,retire,install,releasePlan,now,prepare}){
  Object.assign(this,{bankBytes,budget,current,idle,victims,retire,install,releasePlan,now,prepare});
  this.transitions=[];
  this.deniedCapacity=new WeakMap();
  this.peakPlayerRawBytes=this.budget.diagnostics().playerRawPcmBytes??0;
 }
 tracksBank(bank){return this.bankBytes.has(bank);}
 observe(request,frame){
  this.frame=frame;
  if(this.demand?.identity!==request?.identity||this.demand?.bank!==request?.bank){
   this.waiting=null;this.failedIdentity=null;
   if(this.entry){
    this.entry.cancelled=true;
    if(!this.entry.complete)void this.#closeWorker(this.entry).catch(()=>{});
   }
  }
  this.demand=request;
  this.schedule();
 }
 #qualified(request){
  const next=this.demand;
  return request&&next?.bank===request.bank&&next.identity===request.identity&&
   next.context==='player'&&Number.isFinite(next.expiresAt)&&next.expiresAt>this.now()&&this.current(request);
 }
 #record(event,request,details={}){
  const {residentBytes,reservedBytes,chargedBytes,chargedBanks}=this.budget.diagnostics();
  this.transitions.push({event,frame:this.frame,atMs:this.now(),bank:request.bank.model,model:request.model,
   identity:request.identity,context:request.context,residentBytes,reservedBytes,chargedBytes,chargedBanks,...details});
  if(this.transitions.length>128)this.transitions.shift();
 }
 #wait(request,reason,details={}){
  if(this.waiting?.reason===reason&&this.waiting.identity===request.identity&&
     Object.keys(details).every(key=>this.waiting[key]===details[key]))return;
  this.waiting={identity:request.identity,bank:request.bank.model,model:request.model,reason,...details};
  this.#record(reason,request,details);
 }
 schedule(){
  if(this.closed||this.closeError||this.scheduled||this.entry&&!this.entry.complete||(!this.entry&&!this.demand))return;
  this.scheduled=setImmediate(()=>{
   this.scheduled=null;
   if(this.closed||!this.idle())return;
   if(this.entry)this.#complete(this.entry);
   const request=this.demand;
   if(!this.entry&&!this.closeError&&this.#qualified(request)&&request.identity!==this.failedIdentity)this.#start(request);
  });
 }
 #start(request){
  if(this.budget.preparing){this.#wait(request,'bank-preparation-in-progress');return;}
  const charge=this.bankBytes.get(request.bank);
  if(!charge)return;
  const measured=typeof charge==='number'?charge:charge.knownBytes;
  const minimum=measured??charge.minimumPlanBytes;
  const preferred=measured??charge.maximumPlanBytes;
  const outgoing=[];
  let free=this.budget.remaining();
  for(const victim of this.victims(request)){
   if(free.bytes>=preferred&&free.banks>=1)break;
   outgoing.push(victim);
   free={bytes:free.bytes+victim.bytes,banks:free.banks+1};
  }
  const requiredBytes=Math.min(preferred,free.bytes),denied=this.deniedCapacity.get(request.bank)??0;
  if(free.bytes<minimum||free.banks<1||requiredBytes<=denied){
   this.#wait(request,'player-preparation-capacity',{requiredBytes:Math.max(minimum,denied+1),availableBytes:free.bytes,availableBanks:free.banks});return;
  }
  let reservation;
  try{
   for(const victim of outgoing){
    this.retire(victim.bank);
    this.#record('retired-plan',request,{retiredBank:victim.bank.model,retiredBytes:victim.bytes});
   }
   reservation=this.budget.reserve('player',requiredBytes,1);
   if(!reservation)throw Error('Unable to reserve the verified player plan');
   this.#wait(request,'player-bank-preparing',{requiredBytes});
   const startedAt=this.now(),worker=this.prepare(request,requiredBytes);
   const entry=this.entry={worker,reservation,request,startedAt,charge,complete:false};
   this.#rawUsage();
   entry.task=this.#awaitWorker(entry);
  }catch(error){
   if(reservation)this.budget.cancel(reservation);
   this.failedIdentity=request.identity;
   this.#wait(request,'player-preparation-failed',{detail:error.message});
  }
 }
 async #awaitWorker(entry){
  try{entry.receipt=await entry.worker.ready;entry.observedAt=this.now();}
  catch(error){entry.error=error;}
  try{await this.#closeWorker(entry);}
  catch(error){entry.closeError=error;}
  entry.complete=true;
  if(this.closed&&entry.closeError&&this.entry===entry)this.#complete(entry);
  else this.schedule();
 }
 #closeWorker(entry){
  return entry.closing??=(async()=>{
   const began=this.now();
   try{await entry.worker.close();}
   finally{entry.workerCloseMs=this.now()-began;}
  })();
 }
 #complete(entry){
  const {request,receipt,reservation}=entry;
  if(entry.closeError){
   receipt?.discard();
   this.closeError=entry.closeError;this.uncertainRawBytes=entry.charge?.pcmBytes??0;
   this.#wait(request,'player-worker-close-unproven');
   this.failedIdentity=request.identity;
   this.entry=null;
   return;
  }
  const installStarted=this.now();
  const workerMs=receipt?.workerMs??null,receiptMs=receipt?.receiptMs??null;
  const measures={workerMs,receiptMs,workerCloseMs:entry.workerCloseMs,
   ...(receipt?.rawBytes?{rawLoadMs:receipt.rawLoadMs,rawBytes:receipt.rawBytes,timelineBytes:receipt.timelineBytes,
    receiptMetadataBytes:receipt.receiptMetadataBytes,readScratchPcmBytes:receipt.readScratchPcmBytes}:{}),
   workerStartupMs:receiptMs===null||!Number.isFinite(entry.observedAt)?null:
    Math.max(0,entry.observedAt-entry.startedAt-workerMs-receiptMs),
   readyToInstallMs:Number.isFinite(entry.observedAt)?installStarted-entry.observedAt:null};
  let plan,adopted=false,preparedVoices=null,error=entry.error;
  try{
   if(!entry.cancelled&&this.#qualified(request)&&receipt){
    const batch=receipt.materializeWithVoices?.();
    plan=batch?.plan??receipt.materialize();
    if(batch)Object.assign(measures,{importMs:batch.importMs,constructorMs:batch.constructorMs});
    const measured=typeof entry.charge==='number'?entry.charge:entry.charge.knownBytes;
    if(!Number.isSafeInteger(plan.bytes)||plan.bytes<1||plan.bytes>reservation.bytes||
       (measured!==undefined&&plan.bytes!==measured))throw Error('Prepared player plan differs from measured reservation');
    if(typeof entry.charge==='object')entry.charge.knownBytes=plan.bytes;
    if(this.#qualified(request)){
     const publishAt=this.now();
     const attached=this.budget.publishPlayer(reservation,plan.bytes,()=>this.install(request,plan,()=>this.#qualified(request),batch?.voices));
     if(batch)measures.publishMs=this.now()-publishAt;
     if(attached!==false){
      preparedVoices=attached??null;
      adopted=true;
      this.demand=null;this.waiting=null;
     }
    }
   }
  }catch(problem){error=problem;}
  finally{
   if(!adopted&&plan)this.releasePlan(plan);
   receipt?.discard();
   if(!adopted)this.budget.cancel(reservation);
   this.entry=null;
  }
  if(adopted)this.#record('resident',request,{...measures,installMs:this.now()-installStarted,preparedVoices});
  else if(!entry.cancelled&&error&&this.#qualified(request)){
   if(typeof entry.charge==='object'&&error instanceof SourcePreparationBudgetError10&&error.kind==='bytes'){
    this.deniedCapacity.set(request.bank,reservation.bytes);
    this.#wait(request,'player-preparation-capacity',{...measures,attemptedBytes:reservation.bytes});
   }else{
    this.failedIdentity=request.identity;
    this.#wait(request,'player-preparation-failed',{...measures,detail:error.message});
   }
  }else this.#record('lease-lost-before-admission',request,measures);
 }
 #rawUsage(){
  const {playerRawPcmBytes:residentPlayerRawBytes,reservationRole}=this.budget.diagnostics();
  const reservedPlayerRawBytes=reservationRole==='player'?(this.entry?.charge?.pcmBytes??this.uncertainRawBytes??0):0;
  this.peakPlayerRawBytes=Math.max(this.peakPlayerRawBytes,residentPlayerRawBytes+reservedPlayerRawBytes);
  return {residentPlayerRawBytes,reservedPlayerRawBytes,peakPlayerRawBytes:this.peakPlayerRawBytes};
 }
 diagnostics({history=false}={}){
  return {...this.budget.diagnostics(),...this.#rawUsage(),waiting:this.waiting??null,
   knownBanks:this.bankBytes.size,preparing:!!this.entry&&!this.entry.complete,
   ...(history?{transitions:this.transitions.slice()}:{} )};
 }
 close(){
  return this.closeTask??=(async()=>{
   this.closed=true;this.demand=null;clearImmediate(this.scheduled);
   const entry=this.entry;
   if(entry){
    try{await this.#closeWorker(entry);}
    catch(error){this.closeError=error;throw error;}
    await entry.task;
    this.#complete(entry);
   }
   if(this.closeError)throw this.closeError;
  })();
 }
}
