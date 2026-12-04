import {MessageChannel,Worker,isMainThread,parentPort,receiveMessageOnPort,workerData} from 'node:worker_threads';
import {createHash} from 'node:crypto';
import {NpcSharedCompletion01} from './npc-shared-completion01.mjs';
import {NpcJoinDiagnostic01,bindNpcJoinWorker01} from './npc-join-diagnostic01.mjs';
import {StockVehicleSource,indexedNpcWorkerBank10,isIndexedStockNpcBank,isVerifiedStockBank,loadIndexedNpcWorkerBanks10,loadStockNpcAssets,measureStockSourcePreparation10,prepareStockSource10,sourcePreparationLimits10,warmStockSourceJit10} from './stock-source.mjs';
import {SourcePreparationBudgetError10} from './source-preparation-budget10.mjs';

const blockFrames=512,slotCount=5,roles=['engine','exhaust'];
const allSlots=Array.from({length:slotCount},(_,index)=>index);
const check=(ok,message)=>{if(!ok)throw Error(message);};
function bankSignature(bank){
 const layers=roles.flatMap(role=>['idle','accel'].map(mode=>{
  const layer=bank.layers[role][mode];
  return [role,mode,layer.sha256,layer.sampleRate,layer.frames,layer.playbackState,layer.intervals,layer.sustain];
 }));
 // Two manifests can describe different grain boundaries in identical PCM.
 return createHash('sha256').update(JSON.stringify([bank.model,bank.audioContext,bank.provenance,layers])).digest('hex');
}
function outputChannels(buffer,slots=allSlots){
 const result=Array(slotCount);
 for(const slot of slots)result[slot]=roles.map((_,channel)=>
  new Float32Array(buffer,Float32Array.BYTES_PER_ELEMENT*blockFrames*(slot*2+channel),blockFrames));
 return result;
}

function prepareBank(bank,options,maximumBytes,voiceCount){
 const plan=prepareStockSource10(bank,{maximumBytes});
 warmStockSourceJit10(plan);
 const create=()=>new StockVehicleSource(bank,{...options,preparation10:plan});
 const scratch=[new Float32Array(blockFrames),new Float32Array(blockFrames)];
 for(const lift of [false,true])for(const operatingPoint of [.5,.12,.3,.75,.5,.16,.4,.85]){
  const disposable=create();disposable.prepareInitialMatches01();
  for(let i=0;i<3;i++)disposable.renderInto({operatingPoint,load:lift?.05:.9,lift,running:true},...scratch);
 }
 return {create,untouched:Array.from({length:voiceCount},create),bytes:plan.bytes,
  exhaustPeak:Math.max(...Object.values(bank.layers.exhaust).map(layer=>layer.nativePeak))};
}

function ownNpcSources({session,npcManifest,descriptors,bankPool,buffer,partitions=1,partition=0,replyPort,sharedMetadata,joinTimingBuffer,maximumPreparationBytes,maximumBanks,preparedFirstVoice}){
 const reply=replyPort??parentPort;
 const shared=sharedMetadata?new NpcSharedCompletion01(session,sharedMetadata):null;
 const workerClock=joinTimingBuffer?bindNpcJoinWorker01(joinTimingBuffer,partitions,partition):null;
 // A mixed partition owns banks, not slot numbers. Its shared output views
 // may address any slot, but each round grants that slot to only one owner.
 const ownedSlots=bankPool?allSlots:allSlots.filter(slot=>slot%partitions===partition);
 const partitionIdentity=partitions===2?{partition}:{};
 // The main registry established the game graph. Verify the selected recorded
 // layers in this isolate before allocating any playback state.
 const selected=descriptors.slice(0,maximumBanks),startup=performance.now();
 const assets=selected.every(row=>row.read)?loadIndexedNpcWorkerBanks10(npcManifest,selected.map(row=>row.read)):
  loadStockNpcAssets(npcManifest,{models:selected.map(({model})=>model)});
 const voiceCount=preparedFirstVoice?1:ownedSlots.length,plans=new Map(),unpreparedBanks=[];
 let bytes=0;
 for(const {model,signature,options} of descriptors){
  const bank=assets.vehicles.get(model);
  try{
   if(!bank)throw new SourcePreparationBudgetError10('banks',maximumBanks);
   check(bank.audioContext==='npc'&&bankSignature(bank)===signature,'NPC source bytes differ');
   if(bytes>=maximumPreparationBytes)throw new SourcePreparationBudgetError10('bytes',maximumPreparationBytes);
   const plan=prepareBank(bank,options,maximumPreparationBytes-bytes,voiceCount);
   plans.set(model,plan);bytes+=plan.bytes;
  }catch(error){
   if(!bankPool||!(error instanceof SourcePreparationBudgetError10))throw error;
   const rejection={model,reason:error.kind,maximum:error.maximum};
   // The failed grain reports its remaining allowance. Only the complete
   // verified bank measurement can establish the exact charge for a retry.
   if(error.kind==='bytes'){
    try{rejection.requiredBytes=measureStockSourcePreparation10(bank);}
    catch(measurementError){
     if(!(measurementError instanceof SourcePreparationBudgetError10))throw measurementError;
     if(measurementError.kind!=='bytes')Object.assign(rejection,{reason:measurementError.kind,maximum:measurementError.maximum});
    }
   }
   unpreparedBanks.push(rejection);
  }
 }
 const active=Array(slotCount).fill(null),outputs=outputChannels(buffer,ownedSlots),refills=[];
 let refillScheduled=false;
 const scheduleRefill=()=>{
  if(refillScheduled||!refills.length)return;
  refillScheduled=true;
  setImmediate(()=>{
   const model=refills.shift(),plan=plans.get(model);
   plan.untouched.push(plan.create());
   parentPort.postMessage({session,refilledBank:model});
   refillScheduled=false;scheduleRefill();
  });
 };
 let nextRound=0;
 shared?.initializeWriter();
 const renderRequest=request=>{
  check(request.session===session&&request.round===nextRound++&&request.slots.length===slotCount,'out-of-order NPC synthesis round');
  workerClock?.(request.round,'workerRequestNs');
  if(partitions===2)check(request.partition===partition&&request.slots.every((command,slot)=>!command||
   (bankPool?plans.has(command.bankModel):slot%partitions===partition)),
   'NPC synthesis partition scope');
  const voices=[],began=performance.now();
  for(const i of ownedSlots){
   const command=request.slots[i];
   if(!command){active[i]=null;continue;}
   const {identity,generation,sourceFrame,control}=command,model=bankPool?command.bankModel:descriptors[0].model;
   check(typeof identity==='string'&&identity.length>0&&identity.length<256&&Number.isSafeInteger(generation)&&generation>=1,'invalid NPC lifetime');
   let record=active[i];
   if(!record||record.identity!==identity||record.generation!==generation){
    check(sourceFrame===0,'NPC replacement must begin at zero');
    const plan=plans.get(model),voice=plan?.untouched.pop();
    if(preparedFirstVoice||bankPool)check(voice&&voice.frame===0&&voice.stats.frames===0,'unprepared NPC voice rejected');
    if(bankPool)refills.push(model);
    record={identity,generation,model,source:voice??plan.create()};active[i]=record;
   }
   check(record.model===model&&record.source.frame===sourceFrame,'NPC source bank or clock drift');
   if(control)record.source.renderInto(control,...outputs[i]);
   voices.push({index:i,identity,generation,from:sourceFrame,frame:record.source.frame,peak:record.source.stats.peak,
    initialReuses:sourceFrame===0&&control?record.source.initialMatchReuses01():0});
  }
  workerClock?.(request.round,'workerRenderedNs');
  const receipt={session,round:request.round,voices,began,finished:performance.now(),...partitionIdentity};
  workerClock?.(request.round,'workerPublishEnteredNs');
  if(shared)shared.publish(receipt);
  else reply.postMessage(receipt);
  workerClock?.(request.round,'workerPublishReturnedNs');
  scheduleRefill();
 };
 parentPort.on('message',shared?request=>{
  const signal=shared.signal();
  if(signal<0)return;
  try{
   check(signal===request.round,'NPC shared producer did not consume the preceding round');
   renderRequest(request);
  }catch(error){shared.stop(true);throw error;}
 }:renderRequest);
 parentPort.postMessage({ready:true,session,bytes,outputBytes:buffer.byteLength,prepareMs:performance.now()-startup,
  ...(bankPool?{banks:[...plans].map(([model,plan])=>({model,bytes:plan.bytes,exhaustPeak:plan.exhaustPeak,spareVoices:voiceCount})),unpreparedBanks}:{}),
  ...(preparedFirstVoice?{firstVoiceReady:true}:{}),...partitionIdentity});
}

if(!isMainThread&&workerData?.kind==='same-block-npc')ownNpcSources(workerData);

export class NpcBlockWorker{
 constructor({session,npcManifest,bank,options,banks,startupTimeoutMs=12000,workTimeoutMs=250,partitions=1,replyMode='worker-event',joinDiagnostic=false,
  maximumPreparationBytes=sourcePreparationLimits10.maximumBytes,maximumBanks=sourcePreparationLimits10.maximumBanks,preparedFirstVoice=false},descriptor=null){
  const bankPool=banks!==undefined,bindings=banks??[{bank,options}];
  check(/^[0-9a-f]{32}$/.test(session)&&Array.isArray(bindings)&&bindings.length>0&&
   bindings.every(({bank})=>bank.audioContext==='npc'&&(isVerifiedStockBank(bank)||bankPool&&isIndexedStockNpcBank(bank)))&&
   new Set(bindings.map(({bank})=>bank.model)).size===bindings.length,'verified NPC banks and session required');
  check(Number.isInteger(startupTimeoutMs)&&startupTimeoutMs>0&&startupTimeoutMs<=12000&&
   Number.isInteger(workTimeoutMs)&&workTimeoutMs>0&&workTimeoutMs<=250,'bounded NPC worker deadlines required');
  check(partitions===1||partitions===2,'one or two NPC partitions required');
  check(!bankPool||!preparedFirstVoice&&Math.min(bindings.length,maximumBanks)>=partitions,'one owning worker per NPC bank required');
  check(typeof preparedFirstVoice==='boolean'&&(!preparedFirstVoice||partitions===1)&&Number.isSafeInteger(maximumPreparationBytes)&&
   maximumPreparationBytes>0&&maximumPreparationBytes<=sourcePreparationLimits10.maximumBytes&&
   Number.isInteger(maximumBanks)&&maximumBanks>0&&maximumBanks<=sourcePreparationLimits10.maximumBanks,'bounded NPC worker preparation required');
  check(['worker-event','port-event','port-pull','shared-latch'].includes(replyMode),'bounded NPC reply mode required');
  check(replyMode!=='shared-latch'||partitions===1,'Shared NPC completion requires one worker');
  check(typeof joinDiagnostic==='boolean','explicit NPC join diagnostic selection required');
  this.joinDiagnostic=joinDiagnostic?new NpcJoinDiagnostic01(session,partitions,replyMode):null;
  this.replyMode=replyMode;
  this.replyPorts=[];
  this.replyDelivery=replyMode==='port-event'||replyMode==='port-pull'?
   {polls:0,pulledReplies:0,eventReplies:0,waitedBlocks:0}:null;
  this.sharedCompletion=replyMode==='shared-latch'?new NpcSharedCompletion01(session):null;
  this.sharedMetrics=this.sharedCompletion?{metadataBytes:this.sharedCompletion.storage.byteLength,
   readyReads:0,waitCalls:0,actualWaits:0,changedBeforeWait:0}:null;
  this.session=session;this.bank=bank;this.workTimeoutMs=workTimeoutMs;this.partitions=partitions;
  this.bankPool=bankPool?new Map():null;
  const splitBanks=bankPool&&partitions===2;
  this.bankOwners=splitBanks?new Map():null;
  const banksByModel=new Map(bindings.map(({bank})=>[bank.model,bank]));
  this.pending=null;this.hadVoice=false;this.nextRound=0;this.closing=false;
  const started=performance.now(),rss=process.memoryUsage().rss;
  const buffer=new SharedArrayBuffer(Float32Array.BYTES_PER_ELEMENT*blockFrames*2*slotCount);
  this.channels=outputChannels(buffer);
  this.workers=[];
  const ready=Promise.withResolvers();this.ready=ready.promise;this.rejectReady=ready.reject;
  const startupReports=Array(partitions).fill(null);
  const descriptors=bindings.map(({bank,options},index)=>{
   if(splitBanks&&index<maximumBanks)this.bankOwners.set(bank.model,index%partitions);
   return {model:bank.model,...(index<maximumBanks?{signature:descriptor?.signature??bankSignature(bank),options,
    read:bankPool?indexedNpcWorkerBank10(bank,npcManifest):null}:{})};
  });
  const workerData={kind:'same-block-npc',session,npcManifest,descriptors,bankPool,buffer,maximumPreparationBytes,maximumBanks,preparedFirstVoice,
   ...(this.joinDiagnostic?{joinTimingBuffer:this.joinDiagnostic.workerTimes.buffer}:{}),
   ...(this.sharedCompletion?{sharedMetadata:this.sharedCompletion.storage}:{})};
  this.startTimer=setTimeout(()=>this.fail(Error('NPC startup deadline exceeded')),startupTimeoutMs);
  const startPartition=(partition,budget)=>{
   try{
    const selected=splitBanks?descriptors.filter(({model})=>this.bankOwners.get(model)===partition):descriptors;
    const bankLimit=splitBanks?selected.length:maximumBanks;
    const channel=this.replyDelivery?new MessageChannel():null;
    if(channel)this.replyPorts.push(channel.port1);
    let worker;
    try{
     const data={...workerData,descriptors:selected,maximumPreparationBytes:budget,maximumBanks:bankLimit,partitions,partition};
     worker=new Worker(new URL(import.meta.url),channel?
      {workerData:{...data,replyPort:channel.port2},transferList:[channel.port2]}:{workerData:data});
    }catch(error){channel?.port2.close();throw error;}
    this.workers.push(worker);
    if(channel){
     channel.port1.on('message',message=>{
      if(this.closing)return;
      this.replyDelivery.eventReplies++;
      this.#receive(message,partition,'port-event');
     });
     channel.port1.on('messageerror',error=>this.fail(error));
     channel.port1.on('close',()=>{if(!this.closing)this.fail(Error('NPC reply port closed'));});
    }
    if(partition===0)this.worker=worker;
    worker.on('message',message=>{
     if(this.closing)return;
     if(message?.ready===true){
      if(!this.startTimer||startupReports[partition]||message.session!==session||
         partitions===2&&message.partition!==partition||message.outputBytes!==buffer.byteLength||
         !Number.isSafeInteger(message.bytes)||message.bytes<(bankPool?0:1)||message.bytes>budget||
         preparedFirstVoice&&message.firstVoiceReady!==true||!Number.isFinite(message.prepareMs)||message.prepareMs<0){
       this.fail(Error('NPC worker readiness mismatch'));
       return;
      }
      if(bankPool){
       const {banks,unpreparedBanks}=message;
       const reports=Array.isArray(banks)&&Array.isArray(unpreparedBanks)?[...banks,...unpreparedBanks]:[];
       const expected=new Set(selected.map(({model})=>model));
       if(reports.length!==expected.size||banks.length>bankLimit||
          new Set(reports.map(row=>row?.model)).size!==expected.size||
          !reports.every(row=>expected.has(row?.model))||
          banks.some(row=>!Number.isSafeInteger(row.bytes)||row.bytes<=0||row.spareVoices!==slotCount||
           !Number.isFinite(row.exhaustPeak)||row.exhaustPeak<0||row.exhaustPeak>1)||
          unpreparedBanks.some(row=>!['bytes','banks','frames','intervals'].includes(row.reason)||
           !Number.isSafeInteger(row.maximum)||row.maximum<0||
           row.reason==='bytes'&&row.maximum>budget||row.reason==='banks'&&row.maximum>bankLimit||
           row.requiredBytes!==undefined&&(row.reason!=='bytes'||!Number.isSafeInteger(row.requiredBytes)||
            row.requiredBytes<=row.maximum||row.requiredBytes>sourcePreparationLimits10.maximumBytes))||
          banks.reduce((sum,row)=>sum+row.bytes,0)!==message.bytes){
        this.fail(Error('NPC bank pool readiness differs'));return;
       }
       for(const {model,spareVoices} of banks)this.bankPool.set(banksByModel.get(model),spareVoices);
      }
      startupReports[partition]=message;
      // Prepare one lane at a time and charge the first lane's actual
      // measured plan bytes before giving the remainder to the next.
      if(splitBanks&&partition===0){startPartition(1,budget-message.bytes);return;}
      if(startupReports.some(report=>report===null))return;
      clearTimeout(this.startTimer);this.startTimer=null;
      const poolReceipt=bankPool?{
       banks:startupReports.flatMap((report,lane)=>splitBanks?report.banks.map(row=>({...row,partition:lane})):report.banks),
       unpreparedBanks:[...startupReports.flatMap(report=>report.unpreparedBanks),
        ...(splitBanks?descriptors.slice(maximumBanks).map(({model})=>({model,reason:'banks',maximum:maximumBanks})):[])]
      }:{};
      ready.resolve({ready:true,session,partitions,replyMode,outputBytes:buffer.byteLength,
       ...poolReceipt,
       ...(preparedFirstVoice?{firstVoiceReady:true}:{}),
       ...(this.replyDelivery?{replyDelivery:this.replyDelivery}:{}),
       ...(this.sharedMetrics?{sharedCompletion:this.sharedMetrics}:{}),
       bytes:startupReports.reduce((sum,report)=>sum+report.bytes,0),
       prepareMs:Math.max(...startupReports.map(report=>report.prepareMs)),
       startupMs:performance.now()-started,processRssChangeBytes:process.memoryUsage().rss-rss});
      return;
     }
     if(bankPool&&message?.refilledBank!==undefined){
      const bank=banksByModel.get(message.refilledBank),spares=this.bankPool.get(bank);
      if(this.startTimer||message.session!==session||splitBanks&&this.bankOwners.get(message.refilledBank)!==partition||
         !Number.isInteger(spares)||spares>=slotCount){
       this.fail(Error('NPC spare voice receipt differs'));return;
      }
      this.bankPool.set(bank,spares+1);return;
     }
     if(channel||this.sharedCompletion){this.fail(Error('NPC reply arrived on the control port'));return;}
     this.#receive(message,partition,'worker-event');
    });
    worker.on('error',error=>this.fail(error));
    worker.on('exit',code=>{if(!this.closing)this.fail(Error('NPC worker exited '+code));});
   }catch(error){this.fail(error);}
  };
  for(let partition=0;partition<(splitBanks?1:partitions)&&!this.closing;partition++)startPartition(partition,maximumPreparationBytes);
 }
 #partitionFor(index,command){return this.bankOwners?this.bankOwners.get(command?.bankModel):index%this.partitions;}
 #receive(message,partition,observation){
  const work=this.pending;
  const diagnostic=this.joinDiagnostic;
  if(diagnostic&&work&&!work.received&&message?.session===this.session&&message.round===work.round)
   diagnostic.producer(work.round,partition,'producerObservedNs',observation);
  if(!work||work.received||message?.session!==this.session||message.round!==work.round){
   this.fail(Error('NPC receipt mismatch'));
   return;
  }
  // An elapsed deadline can precede delivery of its event-loop timer.
  if((this.replyDelivery||work.partitions)&&performance.now()-work.sent>=this.workTimeoutMs){
   this.fail(Error('NPC block deadline exceeded'));
   return;
  }
  if(work.partitions){
   if(work.partitions[partition]||message.partition!==partition||!Array.isArray(message.voices)||
      !Number.isFinite(message.began)||!Number.isFinite(message.finished)||message.finished<message.began||
      message.voices.some(voice=>!Number.isInteger(voice?.index)||voice.index<0||voice.index>=slotCount||
        this.#partitionFor(voice.index,work.commands[voice.index])!==partition)){
    this.fail(Error('NPC partition receipt mismatch'));
    return;
   }
   work.partitions[partition]=message;
   diagnostic?.producer(work.round,partition,'producerAcceptedNs');
   if(work.partitions.some(receipt=>receipt===null))return;
   // The last completing partition defines the visible worker interval.
   const [even,odd]=work.partitions,critical=even.finished>=odd.finished?even:odd;
   const voices=[...even.voices,...odd.voices].sort((a,b)=>a.index-b.index);
   message={session:this.session,round:work.round,voices,began:critical.began,finished:critical.finished};
  }else diagnostic?.producer(work.round,partition,'producerAcceptedNs');
  work.received=true;clearTimeout(work.timer);
  diagnostic?.producer(work.round,partition,'producerResolvedNs');
  work.resolve(message);
 }
 fail(error){
  this.fault??=error;
  this.rejectReady(error);
  if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(error);this.pending=null;}
  this.close();
 }
 availableVoices(bank){return this.bankPool?.get(bank)??0;}
 supportsBank(bank){return this.bankPool?.has(bank)===true;}
 source(bank){
  if(this.bankPool){
   const count=this.availableVoices(bank);if(!count||this.closing)return null;
   this.bankPool.set(bank,count-1);
  }else if(bank!==this.bank)return null;
  return {detachedNpc:true,vehicle:bank,npc:true,frame:0,stats:{peak:0}};
 }
 begin(slots,canRender,producerFrame){
  if(this.fault)throw this.fault;
  check(!this.closing&&!this.pending,'NPC rendering already in flight');
  check(slots.length===slotCount,'five fleet slots required');
  const commands=slots.map(slot=>{
   if(!slot.source?.detachedNpc)return null;
   const vehicle=slot.vehicle.dryOperatingControl??slot.vehicle;return {identity:slot.identity,generation:slot.generation,sourceFrame:slot.source.frame,
    ...(this.bankPool?{bankModel:slot.source.vehicle.model}:{}),
    control:canRender(slot)?{operatingPoint:vehicle.operatingPoint,load:vehicle.lift?.05:.9,lift:vehicle.lift,running:vehicle.running}:null};
  });
  const occupied=commands.some(Boolean);
  if(!occupied&&!this.hadVoice)return null;
  this.hadVoice=occupied;
  this.sharedCompletion?.requirePreviousRound(this.nextRound);
  const {promise:response,resolve,reject}=Promise.withResolvers();
  // Shutdown can interrupt the parallel geometry pass before it awaits us.
  response.catch(()=>{});
  const work={round:this.nextRound++,commands,response,resolve,reject,sent:performance.now(),received:false,joining:false,
   partitions:this.partitions===2?[null,null]:null};
  this.pending=work;
  const diagnostic=this.joinDiagnostic;
  diagnostic?.begin(work.round,producerFrame,commands);
  work.timer=setTimeout(()=>this.fail(Error('NPC block deadline exceeded')),this.workTimeoutMs);
  try{
   if(!work.partitions){
    diagnostic?.producer(work.round,0,'dispatchEnteredNs');
    this.worker.postMessage({session:this.session,round:work.round,slots:commands});
    diagnostic?.producer(work.round,0,'dispatchReturnedNs');
   }
   else for(const [partition,worker] of this.workers.entries()){
    const slots=commands.map((command,index)=>this.#partitionFor(index,command)===partition?command:null);
    diagnostic?.producer(work.round,partition,'dispatchEnteredNs');
    worker.postMessage({session:this.session,round:work.round,partition,slots});
    diagnostic?.producer(work.round,partition,'dispatchReturnedNs');
   }
  }catch(error){this.fail(error);throw error;}
  return work;
 }
 async join(work,slots,inputs){
  check(this.pending===work&&!work.joining&&!this.closing,'NPC join has no matching in-flight round');
  work.joining=true;
  const diagnostic=this.joinDiagnostic;
  diagnostic?.join(work.round,'joinEnteredNs');
  if(this.replyMode==='port-pull'&&!work.received){
   // Each port can owe only one reply for this round. Let its normal event
   // finish the join if the expected message has not reached the queue.
   for(const [partition,port] of this.replyPorts.entries()){
    if(this.pending!==work||work.received)break;
    if(work.partitions?.[partition])continue;
    this.replyDelivery.polls++;
    let queued;
    try{queued=receiveMessageOnPort(port);}
    catch(error){this.fail(error);break;}
    if(queued){
     this.replyDelivery.pulledReplies++;
     this.#receive(queued.message,partition,'port-pull');
    }
   }
  }
  if(this.replyDelivery&&this.pending===work&&!work.received)this.replyDelivery.waitedBlocks++;
  let receipt;
  diagnostic?.join(work.round,'joinBeforeWaitNs');
  if(this.sharedCompletion){
   try{
    const remaining=this.workTimeoutMs-(performance.now()-work.sent);
    check(remaining>0,'NPC block deadline exceeded');
    receipt=this.sharedCompletion.readIfReady(work.round,work.commands);
    if(receipt)this.sharedMetrics.readyReads++;
    else{
     this.sharedMetrics.waitCalls++;
     const wait=this.sharedCompletion.wait(work.round,remaining);
     if(wait.async)this.sharedMetrics.actualWaits++;
     else this.sharedMetrics.changedBeforeWait++;
     const outcome=wait.async?await wait.value:wait.value;
     if(this.pending!==work||this.closing)throw this.fault??Error('NPC worker stopped');
     check(outcome!=='timed-out'&&performance.now()-work.sent<this.workTimeoutMs,'NPC block deadline exceeded');
     receipt=this.sharedCompletion.readIfReady(work.round,work.commands);
     check(receipt,'NPC shared completion did not publish before notification');
    }
    check(performance.now()-work.sent<this.workTimeoutMs,'NPC block deadline exceeded');
    diagnostic?.producer(work.round,0,'producerObservedNs','shared-latch');
    diagnostic?.producer(work.round,0,'producerAcceptedNs');
   }catch(error){this.fail(error);throw error;}
  }else receipt=await work.response;
  diagnostic?.join(work.round,'joinWokeNs');
  check(this.pending===work&&!this.closing,'NPC round stopped before copy');
  let seen=0;
  for(const voice of receipt.voices){
   const slot=slots[voice.index],command=work.commands[voice.index];
   check(command&&voice.identity===command.identity&&voice.generation===command.generation&&voice.from===command.sourceFrame&&
    voice.frame===voice.from+(command.control?blockFrames:0)&&slot?.identity===voice.identity&&slot.generation===voice.generation&&slot.source?.detachedNpc&&
    (!this.bankPool||slot.source.vehicle.model===command.bankModel)&&
    Number.isFinite(voice.peak)&&voice.peak<=.98+1e-12&&voice.peak>=0,'NPC response owner changed');
   const bit=1<<voice.index;check(!(seen&bit),'duplicate NPC receipt');seen|=bit;
  }
  check(seen===work.commands.reduce((mask,c,i)=>c?mask|(1<<i):mask,0),'incomplete NPC receipt');
  diagnostic?.join(work.round,'admittedNs');
  for(const voice of receipt.voices){
   const slot=slots[voice.index];slot.source.frame=voice.frame;slot.source.stats.peak=voice.peak;
   if(work.commands[voice.index].control)for(let j=0;j<roles.length;j++)
    inputs['stock:slot'+voice.index+':'+roles[j]].set(this.channels[voice.index][j]);
  }
  diagnostic?.copied(work.round,receipt.voices);
  if(this.sharedCompletion){
   clearTimeout(work.timer);
   work.received=true;
   diagnostic?.producer(work.round,0,'producerResolvedNs');
   work.resolve(receipt);
  }
  this.pending=null;return receipt;
 }
 recordRenderInputs(work,slots){this.joinDiagnostic?.renderInputs(work.round,work.commands,slots);}
 joinDiagnostics(){return this.joinDiagnostic?.snapshot()??null;}
 close(){
  if(!this.closing){
   this.closing=true;clearTimeout(this.startTimer);this.startTimer=null;
   const error=this.fault??Error('NPC worker stopped');this.rejectReady(error);
   if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(error);this.pending=null;}
   this.sharedCompletion?.stop(!!this.fault);
   for(const port of this.replyPorts)port.close();
   this.terminated=this.workers.length===1?this.worker.terminate():Promise.all(this.workers.map(worker=>worker.terminate()));
  }
  return this.terminated;
 }
}

// Resolve the immutable bank signature before the producer starts rendering.
export function deferPreparedNpcWorker10(options){
 const {bank}=options;
 check(isVerifiedStockBank(bank)&&bank.audioContext==='npc','verified deferred NPC bank required');
 const descriptor={model:bank.model,signature:bankSignature(bank)};
 return ()=>new NpcBlockWorker({...options,preparedFirstVoice:true},descriptor);
}
