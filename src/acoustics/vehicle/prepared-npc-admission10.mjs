import {setImmediate as nextTurn} from 'node:timers/promises';
import {isVerifiedStockBank,sourcePreparationLimits10} from './stock-source.mjs';

// One untouched voice is prepared and retained by the worker that renders it.
// Only the producer's block boundary can adopt or retire a published owner.
export class PreparedNpcAdmission10 {
 constructor({session,bank,model,context,maximumBytes,createWorker,current}){
  if(!isVerifiedStockBank(bank)||bank.audioContext!=='npc'||context!=='npc'||!Number.isInteger(model)||
     !Number.isSafeInteger(maximumBytes)||maximumBytes<1||maximumBytes>sourcePreparationLimits10.maximumBytes||
     typeof createWorker!=='function'||typeof current!=='function')throw Error('verified bounded NPC preparation required');
  Object.assign(this,{session,bank,model,maximumBytes,createWorker,current});
  this.entry=null;this.closed=false;this.blockedIdentity=null;
  this.stats={requested:0,ready:0,discarded:0,failures:0,claimed:0,last:null};
 }
 supports(vehicle,bank){return bank===this.bank&&vehicle.context==='npc';}
 observe(){
  if(this.closed||this.entry)return;
  const identity=this.current();
  if(!identity||identity===this.blockedIdentity)return;
  const entry={identity,worker:null,ready:false,claimed:false,withdrawn:false};
  this.entry=entry;this.stats.requested++;
  entry.task=this.#prepare(entry);
 }
 async #prepare(entry){
  // The accepted observation is on the producer's credit path. Start the
  // isolated owner on a later turn, without awaiting it from that path.
  await nextTurn();
  try{
   if(!this.closed&&this.current(entry.identity)){
    const started=performance.now();
    const worker=entry.worker=this.createWorker();
    const spawnMs=performance.now()-started;
    const receipt=await worker.ready;
    if(worker.bank!==this.bank||receipt.session!==this.session||receipt.firstVoiceReady!==true||
       !Number.isSafeInteger(receipt.bytes)||receipt.bytes<1||receipt.bytes>this.maximumBytes)
     throw Error('prepared NPC owner binding or byte budget differs');
    this.stats.last={identity:entry.identity,spawnMs,elapsedMs:performance.now()-started,
     workerPreparationMs:receipt.prepareMs,bytes:receipt.bytes};
    if(!this.closed&&!worker.fault&&this.current(entry.identity)){
     entry.ready=true;this.stats.ready++;return;
    }
   }
   this.stats.discarded++;
  }catch{
   if(!this.closed){this.stats.failures++;this.blockedIdentity=entry.identity;}
  }
  await this.#retire(entry);
 }
 #retire(entry){
  return entry.retiring??=(async()=>{
   try{await entry.worker?.close();}
   catch(error){this.closed=true;this.closeError=error;this.stats.failures++;}
   finally{if(this.entry===entry)this.entry=null;}
  })();
 }
 atBlockStart(){
  const entry=this.entry;
  if(!entry?.ready||this.closed)return null;
  if(!entry.withdrawn&&!entry.worker.fault&&this.current(entry.identity))return entry;
  if(entry.worker.fault){this.blockedIdentity=entry.identity;this.stats.failures++;}
  if(entry.claimed)this.blockedIdentity=entry.identity;
  // Termination does not run preparation or block another source's render.
  void this.#retire(entry);
  return null;
 }
 claim(entry){
  if(this.entry!==entry||!entry.ready||entry.claimed)throw Error('prepared NPC voice is no longer available');
  entry.claimed=true;this.stats.claimed++;
  return entry.worker.source(this.bank);
 }
 withdraw(identity){if(this.entry?.identity===identity){this.entry.withdrawn=true;this.blockedIdentity=identity;}}
 diagnostics(){return {...this.stats,preparing:!!this.entry&&!this.entry.ready,maximumBytes:this.maximumBytes};}
 async close(){
  this.closed=true;
  const entry=this.entry;
  if(entry){await this.#retire(entry);await entry.task;}
  if(this.closeError)throw this.closeError;
 }
}
