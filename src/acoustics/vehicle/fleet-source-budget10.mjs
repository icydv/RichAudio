import {sourcePreparationLimits10} from './stock-source.mjs';

const {maximumBytes,maximumBanks}=sourcePreparationLimits10;
const capacity=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;

// The local registry owns player plans. The NPC charge remains here until
// its Worker has closed, even when it is no longer accepting render work.
// A reservation charges an in-progress or delivered, unadopted plan once.
export class FleetSourceBudget10 {
 #pending=null;
 #publishingLocal=null;
 #npc={bytes:0,banks:0};
 #peak=0;
 constructor(localPlans){this.localPlans=localPlans;}
 get preparing(){return this.#pending!==null;}
 remaining(retiredBytes=0,retiredBanks=0){
  const local=this.#publishingLocal??this.localPlans(),pending=this.#pending;
  return {bytes:maximumBytes-local.bytes-this.#npc.bytes-(pending?.bytes??0)+retiredBytes,
   banks:maximumBanks-local.banks-this.#npc.banks-(pending?.banks??0)+retiredBanks};
 }
 reserve(role,bytes,banks){
  if(this.#pending||!['player','npc'].includes(role)||!capacity(bytes,maximumBytes)||!capacity(banks,maximumBanks)||!bytes||!banks)return null;
  const free=this.remaining();
  if(bytes>free.bytes||banks>free.banks||role==='npc'&&this.#npc.bytes)return null;
  const token=this.#pending=Object.freeze({role,bytes,banks});
  this.#peak=Math.max(this.#peak,maximumBytes-free.bytes+bytes);
  return token;
 }
 reserveNpc(byteLimit,bankLimit){
  const free=this.remaining();
  return this.reserve('npc',Math.min(byteLimit,free.bytes),Math.min(bankLimit,free.banks));
 }
 adoptNpc(token,{bytes,banks}){
  if(this.#pending!==token||token.role!=='npc'||!capacity(bytes,token.bytes)||!bytes||!capacity(banks,token.banks)||!banks)
   throw Error('NPC plan exceeds its owned preparation reservation');
  this.#npc={bytes,banks};this.#pending=null;
 }
 // A synchronous registry publication can be observed from the attach call.
 // Until it returns, retain the previous local totals and the full reservation.
 // On refusal or throw, the caller still owns both the staged plan and token.
 publishPlayer(token,bytes,attach){
  if(!token||token!==this.#pending||token.role!=='player'||token.banks!==1||!capacity(bytes,token.bytes)||!bytes||this.#publishingLocal)
   throw Error('exact player preparation reservation required for publication');
  this.#publishingLocal={...this.localPlans()};
  try{
   const adopted=attach();
   if(adopted!==false)this.#pending=null;
   return adopted;
  }finally{this.#publishingLocal=null;}
 }
 releaseNpc(){this.#npc={bytes:0,banks:0};}
 cancel(token){
  if(this.#publishingLocal)throw Error('player publication owns its reservation');
  if(token!==this.#pending||!token)throw Error('exact fleet preparation reservation required');
  this.#pending=null;
 }
 diagnostics(){
  const local=this.#publishingLocal??this.localPlans(),npc=this.#npc,pending=this.#pending;
  const residentBytes=local.bytes+npc.bytes,reservedBytes=pending?.bytes??0,chargedBytes=residentBytes+reservedBytes;
  return {maximumBytes,maximumBanks,playerPlanBytes:local.bytes,playerRawPcmBytes:local.playerRawPcmBytes??0,playerPlans:local.banks,npcPlanBytes:npc.bytes,npcPlans:npc.banks,
   residentBytes,reservedBytes,reservedBanks:pending?.banks??0,reservationRole:pending?.role??null,
   chargedBytes,chargedBanks:local.banks+npc.banks+(pending?.banks??0),peakChargedBytes:Math.max(chargedBytes,this.#peak)};
 }
}
