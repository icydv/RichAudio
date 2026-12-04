// Private candidate module for same-block NPC reply metadata.
export const npcSharedSlotCount=5;
const identityCapacity=256;
const headerWords=12; // signal, 128-bit session, mask, five lengths, padding
const slotFields=5; // generation, from, frame, peak, initialReuses
const floatFields=2+npcSharedSlotCount*slotFields; // began and finished preceding slot fields
const floatOffset=headerWords*Int32Array.BYTES_PER_ELEMENT;
const identityOffset=floatOffset+floatFields*Float64Array.BYTES_PER_ELEMENT;
export const npcSharedCompletionBytes=identityOffset+
 npcSharedSlotCount*identityCapacity*Uint16Array.BYTES_PER_ELEMENT;
const maxRound=0x7ffffffe;
const stopped=-1,fault=-2;
const requireValue=(condition,reason)=>{if(!condition)throw Error(reason);};
const boundedRound=round=>Number.isSafeInteger(round)&&round>=0&&round<=maxRound;

export class NpcSharedCompletion01{
 constructor(session,storage){
  requireValue(/^[0-9a-f]{32}$/.test(session)&&typeof Atomics.waitAsync==='function','NPC shared completion unavailable');
  this.session=session;
  this.storage=storage??new SharedArrayBuffer(npcSharedCompletionBytes);
  requireValue(this.storage instanceof SharedArrayBuffer&&this.storage.byteLength===npcSharedCompletionBytes,
   'Invalid NPC shared completion storage');
  this.header=new Int32Array(this.storage,0,headerWords);
  this.values=new Float64Array(this.storage,floatOffset,floatFields);
  this.identities=new Uint16Array(this.storage,identityOffset);
  this.sessionWords=Int32Array.from(session.match(/.{8}/g),word=>Number.parseInt(word,16));
 }
 signal(){return Atomics.load(this.header,0);}
 initializeWriter(){
  this.header.set(this.sessionWords,1);
 }
 requirePreviousRound(round){
  requireValue(boundedRound(round)&&this.signal()===round,'NPC shared round is not owned by the producer');
 }
 publish({session,round,voices,began,finished}){
  const signal=this.signal();
  if(signal<0)return false;
  requireValue(session===this.session&&Array.isArray(voices)&&voices.length<=npcSharedSlotCount,
   'Invalid NPC shared publication owner or membership');
  requireValue(boundedRound(round)&&signal===round,'Out-of-order NPC shared publication');
  let mask=0;
  for(const {index,identity,generation,from,frame,peak,initialReuses} of voices){
   requireValue(Number.isInteger(index)&&index>=0&&index<npcSharedSlotCount&&!(mask&(1<<index))&&
    typeof identity==='string'&&identity.length>0&&identity.length<identityCapacity,
    'Invalid NPC shared slot, duplicate, or identity');
   mask|=1<<index;
   const offset=index*identityCapacity;
   for(let i=0;i<identity.length;i++)this.identities[offset+i]=identity.charCodeAt(i);
   this.header[6+index]=identity.length;
   const row=2+index*slotFields;
   this.values[row]=generation;
   this.values[row+1]=from;
   this.values[row+2]=frame;
   this.values[row+3]=peak;
   this.values[row+4]=initialReuses;
  }
  this.header[5]=mask;
  this.values[0]=began;
  this.values[1]=finished;
  // Own the write phase until the exact round CAS succeeds. The acquire load
  // in readIfReady precedes all reads of this metadata and the separate PCM.
  const previous=Atomics.compareExchange(this.header,0,round,round+1);
  if(previous<0)return false;
  requireValue(previous===round,'NPC shared publication moved before commit');
  Atomics.notify(this.header,0,1);
  return true;
 }
 readIfReady(round,commands){
  requireValue(boundedRound(round)&&Array.isArray(commands)&&commands.length===npcSharedSlotCount,'Invalid NPC shared read round or slots');
  const signal=this.signal();
  if(signal===round)return null;
  if(signal<0)throw Error(signal===fault?'NPC shared worker fault':'NPC shared worker stopped');
  requireValue(signal===round+1,'NPC shared receipt round mismatch');
  requireValue(this.sessionWords.every((word,index)=>word===this.header[1+index]),'NPC shared session mismatch');
  const expected=commands.reduce((mask,command,index)=>command?mask|(1<<index):mask,0);
  requireValue(this.header[5]===expected,'Incomplete NPC shared receipt');
  const began=this.values[0],finished=this.values[1];
  requireValue(Number.isFinite(began)&&began>=0&&Number.isFinite(finished)&&finished>=began,
   'Invalid NPC shared timing');
  const voices=[];
  for(const [index,command] of commands.entries()){
   if(!command)continue;
   const {identity}=command,indexStart=index*identityCapacity;
   requireValue(typeof identity==='string'&&identity.length>0&&identity.length<identityCapacity&&
    identity.length===this.header[6+index],'NPC shared lifetime identity mismatch');
   for(let letter=0;letter<identity.length;letter++)
    requireValue(this.identities[indexStart+letter]===identity.charCodeAt(letter),'NPC shared lifetime identity mismatch');
   const row=2+index*slotFields,generation=this.values[row],from=this.values[row+1],
    frame=this.values[row+2],peak=this.values[row+3],initialReuses=this.values[row+4];
   requireValue(Number.isSafeInteger(generation)&&generation===command.generation&&
    Number.isSafeInteger(from)&&from>=0&&from===command.sourceFrame&&
    Number.isSafeInteger(frame)&&frame===from+(command.control?512:0)&&
    Number.isFinite(peak)&&peak>=0&&peak<=.98+1e-12&&
    Number.isSafeInteger(initialReuses)&&initialReuses>=0,'NPC shared source cursor or peak mismatch');
   voices.push({index,identity,generation,from,frame,peak,initialReuses});
  }
  return {session:this.session,round,voices,began,finished};
 }
 wait(round,remaining){
  requireValue(boundedRound(round)&&Number.isFinite(remaining)&&remaining>0&&remaining<=250,
   'Bounded NPC shared wait required');
  return Atomics.waitAsync(this.header,0,round,remaining);
 }
 stop(isFault=false){
  const terminal=isFault?fault:stopped;
  // One valid publication can race this close, and another terminal can
  // already have won. Preserve that first terminal reason.
  for(let attempt=0;attempt<2;attempt++){
   const before=this.signal();
   if(before<0||Atomics.compareExchange(this.header,0,before,terminal)===before)break;
  }
  Atomics.notify(this.header,0,1);
 }
}
