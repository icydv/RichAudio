// Read-only timing evidence on a separate buffer. The PCM/receipt protocol
// never waits for these stamps, including the postMessage return stamp.
const capacity=16384,slots=5;
const workerFields=['workerRequestNs','workerRenderedNs','workerPublishEnteredNs','workerPublishReturnedNs'];
const producerFields=['dispatchEnteredNs','dispatchReturnedNs','producerObservedNs','producerAcceptedNs','producerResolvedNs'];
const joinFields=['joinEnteredNs','joinBeforeWaitNs','joinWokeNs','admittedNs','copiedNs','renderInputsReadyNs'];
const sourcesPerSlot=3;
const observations=[null,'worker-event','port-event','port-pull','shared-latch'];
const now=()=>process.hrtime.bigint();

export function bindNpcJoinWorker01(buffer,partitions,partition){
 const stamps=new BigInt64Array(buffer);
 return (round,field)=>{
  if(round>=0&&round<capacity)
   Atomics.store(stamps,(round*partitions+partition)*workerFields.length+workerFields.indexOf(field),now());
 };
}

export class NpcJoinDiagnostic01{
 constructor(session,partitions,replyMode){
  this.session=session;this.partitions=partitions;this.replyMode=replyMode;this.rounds=0;
  this.workerTimes=new BigInt64Array(new SharedArrayBuffer(capacity*partitions*workerFields.length*8));
  this.producerTimes=new BigInt64Array(capacity*partitions*producerFields.length);
  this.joinTimes=new BigInt64Array(capacity*joinFields.length);
  this.frames=new Float64Array(capacity);this.frames.fill(-1);
  this.sources=new Float64Array(capacity*slots*sourcesPerSlot);
  this.sourceStates=new Uint8Array(capacity*slots);
  this.observations=new Uint8Array(capacity*partitions);
 }
 begin(round,frame,commands){
  this.rounds=round+1;
  if(round>=capacity)return;
  if(Number.isSafeInteger(frame)&&frame>=0)this.frames[round]=frame;
  for(let slot=0;slot<slots;slot++){
   const command=commands[slot];
   if(!command)continue;
   const index=round*slots+slot,base=index*sourcesPerSlot;
   this.sourceStates[index]=command.control?2:1;
   this.sources[base]=command.generation;
   this.sources[base+1]=command.sourceFrame;
   this.sources[base+2]=command.sourceFrame;
  }
 }
 producer(round,partition,field,observation){
  if(round>=capacity)return;
  const index=round*this.partitions+partition;
  this.producerTimes[index*producerFields.length+producerFields.indexOf(field)]=now();
  if(observation)this.observations[index]=observations.indexOf(observation);
 }
 join(round,field){
  if(round<capacity)this.joinTimes[round*joinFields.length+joinFields.indexOf(field)]=now();
 }
 copied(round,voices){
  if(round>=capacity)return;
  this.join(round,'copiedNs');
  for(const voice of voices)this.sources[(round*slots+voice.index)*sourcesPerSlot+2]=voice.frame;
 }
 renderInputs(round,commands,currentSlots){
  if(round>=capacity)return;
  this.join(round,'renderInputsReadyNs');
  for(let slot=0;slot<slots;slot++){
   const command=commands[slot],current=currentSlots[slot];
   if(command?.control&&current.source?.detachedNpc&&current.identity===command.identity&&current.generation===command.generation)
    this.sourceStates[round*slots+slot]=3;
  }
 }
 snapshot(){
  const count=Math.min(this.rounds,capacity),rounds=[];
  let verifiedPartitions=0,inconsistentPartitions=0,incompletePartitions=0,missingPublishReturns=0;
  const encode=n=>n===0n?null:n.toString();
  for(let round=0;round<count;round++){
   const partitions=[];
   for(let partition=0;partition<this.partitions;partition++){
    const index=round*this.partitions+partition;
    const worker=workerFields.map((_,i)=>Atomics.load(this.workerTimes,index*workerFields.length+i));
    const producer=producerFields.map((_,i)=>this.producerTimes[index*producerFields.length+i]);
    // The original request/receipt brackets the worker clock without a probe
    // message. A consumer can observe the reply before the send call returns.
    const bracket=[producer[0],worker[0],worker[1],worker[2],producer[2],producer[3]];
    if(!bracket.every(n=>n>0n))incompletePartitions++;
    else if(bracket.every((n,i)=>i===0||n>=bracket[i-1])&&(!worker[3]||worker[3]>=worker[2]))verifiedPartitions++;
    else inconsistentPartitions++;
    if(worker[2]&&!worker[3])missingPublishReturns++;
    partitions.push({partition,producerObservation:observations[this.observations[index]],
     ...Object.fromEntries(producerFields.map((name,i)=>[name,encode(producer[i])])),
     ...Object.fromEntries(workerFields.map((name,i)=>[name,encode(worker[i])]))});
   }
   const sources=[];
   for(let slot=0;slot<slots;slot++){
    const index=round*slots+slot,state=this.sourceStates[index];
    if(!state)continue;
    const base=index*sourcesPerSlot;
    sources.push({slot,generation:this.sources[base],from:this.sources[base+1],to:this.sources[base+2],
     renderRequested:state>=2,rendered:this.joinTimes[round*joinFields.length+joinFields.indexOf('copiedNs')]===0n?null:state>=2,
     rendererInputRetained:this.joinTimes[round*joinFields.length+joinFields.indexOf('renderInputsReadyNs')]===0n?null:state===3});
   }
   rounds.push({round,producerFrame:this.frames[round]<0?null:this.frames[round],sources,partitions,
    ...Object.fromEntries(joinFields.map((name,i)=>[name,encode(this.joinTimes[round*joinFields.length+i])]))});
  }
  return {schema:1,session:this.session,replyMode:this.replyMode,clock:'node-uv-hrtime-nanoseconds',
   clockCheck:{basis:'same-process monotonic clock checked within each dispatched request and observed/accepted receipt',
    verifiedPartitions,inconsistentPartitions,incompletePartitions,missingPublishReturns},
   capacity,sharedBytes:this.workerTimes.byteLength,omittedRounds:this.rounds-count,rounds};
 }
}
