import {interiorObservationKey01} from './interior-activation01.mjs';
// One persistent off-producer derived-cache worker. Pending observations are
// coalesced into one latest window, never a growing queue or PCM delay.
import {Worker} from 'node:worker_threads';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {bindInstalledStaticSceneWorker01,installedStaticSceneMetadata01} from './installed-static-scene01.mjs';
import {requireWorld,vector,freeze} from './contracts.mjs';
import {emitterWorkloadSample,InstalledSceneReadinessPolicy01,sceneReadinessScope01,sceneReadinessRequestClass01,sceneReadinessMode01,sceneDispatchCadence01} from './scene-readiness-policy01.mjs';
import {createSceneWorkerProgress01,snapshotSceneWorkerProgress01} from './scene-worker-progress01.mjs';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),interval=500;
const epoch=x=>typeof x==='string'&&x.length<=40&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(x)&&Number.isFinite(Date.parse(x));
const reason=e=>String(e?.message??e).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,240);
const diagnosticLimit01=64;
const clock01=()=>({kind:'node-process-performance',processId:process.pid,timeOrigin:performance.timeOrigin});
// Profiles contain bounded measurements, never geometry, cache paths or poses.
function metrics01(value,depth=0){
 requireWorld(value&&typeof value==='object'&&!Array.isArray(value)&&depth<=4&&Object.keys(value).length<=96,'bounded installed worker profile');
 const out={};for(const [key,item] of Object.entries(value)){
  requireWorld(key.length<=80,'bounded installed worker profile key');
  if(item===null||typeof item==='boolean'||typeof item==='string'&&item.length<=160)out[key]=item;
  else if(typeof item==='number'){requireWorld(Number.isFinite(item)&&item>=0,'finite installed worker profile measurement');out[key]=item;}
  else out[key]=metrics01(item,depth+1);
 }return out;
}
// Diagnostic data does not grant scene authority. It remains separate from the
// numeric timing profile and contains no coordinates or geometry buffers.
function residency01(value){
 requireWorld(value?.schema===1&&value.historyLimit===128&&Array.isArray(value.events)&&value.events.length<=128&&Buffer.byteLength(JSON.stringify(value))<=262144,'bounded installed cache residency diagnostics');
 const visit=(x,depth=0)=>{requireWorld(depth<=6,'bounded cache diagnostic nesting');if(x===null||typeof x==='boolean')return;if(typeof x==='number'){requireWorld(Number.isFinite(x)&&x>=0,'finite cache diagnostic');return;}if(typeof x==='string'){requireWorld(x.length<=192&&!/[\\/\u0000-\u001f]/.test(x),'cache diagnostic identity or reason');return;}if(Array.isArray(x)){requireWorld(x.length<=128,'bounded cache diagnostic array');for(const item of x)visit(item,depth+1);return;}requireWorld(x&&typeof x==='object'&&Object.keys(x).length<=96,'bounded cache diagnostic object');for(const [key,item]of Object.entries(x)){requireWorld(key.length<=80&&!['positions','vertices','coordinates','bodyBytes','filePath'].includes(key),'metadata-only cache diagnostic');visit(item,depth+1);}};
 visit(value);let previous=0;for(const event of value.events){requireWorld(Number.isSafeInteger(event.sequence)&&event.sequence>previous,'ordered cache diagnostic events');previous=event.sequence;}return structuredClone(value);
}
export class InstalledSceneService01 {
 #interiorKey01=null;#consumerInteriorKey01=null;
 #metadataResumeUrgent01=false;#metadataVersion01=0;#workerProgress01=null;#closingRequest01=null;
 #consumer01=null;#receipts01=new WeakMap();#readiness01=new InstalledSceneReadinessPolicy01();#expiryTimer01=null;#lastConsumerAt01=-Infinity;#consumerWorkloadKey01='default';#consumerWorkloadRevision01=0;
 constructor({config,session,onScene=()=>{},onStatus=()=>{},includeStatusHistory=true,phaseDiagnostics01=false,unmanagedIntervalMs01=interval}={}){
  requireWorld(Number.isInteger(unmanagedIntervalMs01)&&unmanagedIntervalMs01>=150&&unmanagedIntervalMs01<=interval,'bounded unmanaged viewer dispatch cadence');
  this.unmanagedIntervalMs01=unmanagedIntervalMs01;
  requireWorld(typeof includeStatusHistory==='boolean','explicit installed status history demand');
  this.includeStatusHistory=includeStatusHistory;
  requireWorld(typeof phaseDiagnostics01==='boolean','explicit optional worker phase diagnostics');if(phaseDiagnostics01)this.#workerProgress01=createSceneWorkerProgress01();
  requireWorld(config&&typeof config.manifestPath==='string'&&typeof config.catalogPath==='string'&&(hex(config.catalogSHA256)||config.catalogSHA256==null&&hex(config.expectedGameSHA256))&&(config.expectedGameSHA256===undefined||hex(config.expectedGameSHA256))&&/^[a-f0-9]{32}$/.test(session)&&typeof onScene==='function'&&typeof onStatus==='function','bound installed scene service configuration');
  const maximumResidentResources=config.maximumResidentResources??8;
  requireWorld(Number.isInteger(maximumResidentResources)&&maximumResidentResources>=1&&maximumResidentResources<=16,'bounded installed scene resident resources');
  requireWorld(config.initialObservationPath===undefined||typeof config.initialObservationPath==='string'&&hex(config.expectedGameSHA256),'bound priority output configuration');
  requireWorld(config.privateRoot===undefined||typeof config.privateRoot==='string'&&path.isAbsolute(config.privateRoot)&&path.resolve(config.privateRoot).split(path.sep).includes('.local'),'explicit private derived-cache reuse root');
  requireWorld(config.expectedCatalogSHA256===undefined||hex(config.expectedCatalogSHA256),'bound expected current catalogue');
  requireWorld(config.expectedManifestSHA256===undefined||hex(config.expectedManifestSHA256)&&(hex(config.catalogSHA256)||hex(config.expectedCatalogSHA256)),'exact installed metadata binding');
  requireWorld(config.resourceIds===undefined||hex(config.expectedManifestSHA256)&&hex(config.catalogSHA256)&&Array.isArray(config.resourceIds)&&
   config.resourceIds.length>0&&config.resourceIds.length<=32&&new Set(config.resourceIds).size===config.resourceIds.length&&
   config.resourceIds.every(id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)),'bounded retained exterior resource selection');
  this.config={...(config.expectedCatalogSHA256===undefined?{}:{expectedCatalogSHA256:config.expectedCatalogSHA256}),manifestPath:config.manifestPath,catalogPath:config.catalogPath,...(config.privateRoot===undefined?{}:{privateRoot:path.resolve(config.privateRoot)}),...(config.catalogSHA256==null?{}:{catalogSHA256:config.catalogSHA256}),...(config.expectedGameSHA256===undefined?{}:{expectedGameSHA256:config.expectedGameSHA256}),...(config.initialObservationPath===undefined?{}:{initialObservationPath:config.initialObservationPath}),...(config.expectedManifestSHA256===undefined?{}:{expectedManifestSHA256:config.expectedManifestSHA256}),...(config.resourceIds===undefined?{}:{resourceIds:[...config.resourceIds]}),maximumResidentResources};this.catalogBinding=config.catalogSHA256??null;this.bindingEpoch=0;this.session=session;this.onScene=onScene;this.onStatus=onStatus;this.priorityPending=false;this.priorityAccepted=false;this.priorityRejections=0;this.lastPriorityAttempt=-Infinity;
  this.closed=false;this.failed=false;this.ready=false;this.state='preparing/indexing';this.failure=null;this.active=null;this.pending=null;this.latestGeneration=null;this.serial=0;this.lastDispatch=-Infinity;this.dispatchTimer=null;this.operationTimer=null;this.closePromise=null;this.exited=false;this.exitCode=null;this.baseStatus={stage:'preparing/indexing',installedWorldVerified:false,genuineResourceVerified:false,runtimeActivationVerified:false,preparation:{completedEligibleTiles:0,eligibleTiles:0,totalTiles:0},actualWorldCoverage:'unmeasured'};
  this.clock01=clock01();this.clockVerified01=false;this.diagnostics01=[];this.cacheResidencyDiagnostics01=null;
  this.stats={workersStarted:0,workersJoined:0,requests:0,dispatched:0,coalesced:0,publications:0,staleResults:0,generationDiscards:0,pendingExpired:0,workerExpiredResults:0,staticPreparationCompletions:0,staticPreparationExpiredObservations:0,maximumStaticPreparationMs:0,expiredBeforeAdoption:0,expiredDuringAdoption:0,cacheNotReadyResults:0,callbackFailures:0,failures:0,maximumAdmissionMs:0,maximumValidationMs:0,maximumWorkerPreparationMs:0,maximumPublicationCallbackMs:0,maximumRequestWaitMs:0,maximumDispatchToWorkerMs:0,maximumWorkerTransportMs:0,maximumPostMessageMs:0,minimumDispatchIntervalMs:null,createdAt01:performance.now(),firstReadyAt01:null,firstInternallyValidatedAt01:null,firstInternalNonemptyAt01:null,firstInternalNonemptyRequestId01:null,firstPublishedAt01:null,firstPublishedNonemptyAt01:null,pcmQueueFramesAdded:0};
  let joined;this.exitPromise=new Promise(resolve=>joined=resolve);this.joined=joined;
  this.#emit();
  try{
   this.worker=new Worker(new URL('./installed-scene-worker01.mjs',import.meta.url),{workerData:{schema:1,config:this.config,session,parentClock01:this.clock01,progressBuffer01:this.#workerProgress01},resourceLimits:{maxOldGenerationSizeMb:512,maxYoungGenerationSizeMb:64,stackSizeMb:8}});this.stats.workersStarted++;this.worker.unref();
   this.adopter=bindInstalledStaticSceneWorker01(this.worker,{session});
   this.worker.on('message',m=>this.#message(m));this.worker.on('error',error=>this.#fail('worker-error: '+reason(error)));
   this.worker.on('exit',code=>{this.exited=true;this.exitCode=code;this.stats.workersJoined++;clearTimeout(this.operationTimer);this.operationTimer=null;this.joined(code);if(!this.closed&&!this.failed)this.#fail('worker-exited-without-close');this.#emit();});
   this.operationTimer=setTimeout(()=>this.#fail('worker-initialization-timeout'),10000);
  }catch(error){this.exited=true;this.joined(null);this.#fail('worker-start-failed: '+reason(error));}
 }
  statusSummary(){return {...this.baseStatus,environmentalReadiness01:this.readinessSnapshot01(),initialPreparationPriority:{configured:!!this.config.initialObservationPath,pending:this.priorityPending,accepted:this.priorityAccepted,rejections:this.priorityRejections,activationAuthority:false},stage:this.failed?'failed':this.closed?'stopped':this.baseStatus.stage,worker:{kind:'persistent-derived-cache-worker',state:this.state,ready:this.ready,closed:this.closed,failed:this.failed,failure:this.failure,inFlight:this.active!==null,pendingLatest:this.pending!==null,rateLimitHz:this.#consumer01?4:1000/this.unmanagedIntervalMs01,shortInteriorRateLimitHz:this.#consumer01?1000/sceneDispatchCadence01({interiorActivation01:true,durationMs:250}).minimum:null,defaultRateLimitHz:2,maxOldGenerationMiB:512,cacheIoOffProducer:true,archiveDecode:false,catalogSHA256:this.catalogBinding,bindingEpoch:this.bindingEpoch,workerExited:this.exited,...this.stats}};}
  snapshot(){const summary=this.statusSummary();return {...summary,environmentalReadiness01:this.#consumer01?this.#readiness01.snapshot():summary.environmentalReadiness01,cacheResidencyDiagnostics01:this.cacheResidencyDiagnostics01===null?null:structuredClone(this.cacheResidencyDiagnostics01),sceneDeliveryDiagnostics01:{schema:1,clock:{...this.clock01,verified:this.clockVerified01},historyLimit:diagnosticLimit01,recent:structuredClone(this.diagnostics01)}};}
  readinessSnapshot01(){return this.#consumer01?this.#readiness01.summary():{schema:1,state:'unmanaged',managed:false,active:null};}
  bindConsumer01(consumer){requireWorld(consumer&&typeof consumer==='object'&&typeof consumer.invalidateInstalledScene01==='function'&&(!this.#consumer01||this.#consumer01===consumer),'one bound installed-scene consumer');requireWorld(!this.closed&&!this.failed,'active installed scene service');this.#consumer01=consumer;return this.#readiness01.snapshot();}
  #receipt01(receipt){const ticket=this.#receipts01.get(receipt);requireWorld(this.#consumer01&&ticket&&ticket.receipt===receipt&&this.clockVerified01&&receipt.clock01.kind===this.clock01.kind&&receipt.clock01.processId===this.clock01.processId&&receipt.clock01.timeOrigin===this.clock01.timeOrigin,'original source-bound installed consumer receipt');return ticket;}
  #consumerClockAt01(at){requireWorld(Number.isFinite(at)&&at>=this.stats.createdAt01&&at>=this.#lastConsumerAt01&&at<=performance.now(),'compatible nondecreasing installed consumer clock');this.#lastConsumerAt01=at;}
  #refreshReadiness01(at=performance.now()){this.#readiness01.refresh01(at,{active:this.active,pending:this.pending,lastDispatch:this.lastDispatch});}
  discardConsumerCandidate01(receipt,at,reason){const ticket=this.#receipt01(receipt);requireWorld(typeof reason==='string'&&reason.length>0&&reason.length<=160&&!/[\u0000-\u001f]/.test(reason),'bounded installed consumer discard reason');if(ticket.discarded||ticket.outcome)return this.#readiness01.summary();if(this.#readiness01.stopAt===null)this.tickConsumer01(at);else requireWorld(Number.isFinite(at)&&at>=receipt.admittedAt&&at>=this.#readiness01.stopAt&&at<=performance.now(),'compatible installed consumer discard clock');requireWorld(at>=receipt.admittedAt,'consumer discard follows verified admission');this.#readiness01.discard(ticket,Math.min(at,this.#readiness01.stopAt??at),reason);return this.#readiness01.summary();}
  updateConsumerWorkload01(key,at=performance.now()){this.#consumerClockAt01(at);requireWorld(typeof key==='string'&&key.length>0&&key.length<=256&&!/[\u0000-\u001f]/.test(key),'bounded installed consumer workload key');if(this.#consumerWorkloadKey01!==key){this.#consumerWorkloadKey01=key;this.#consumerWorkloadRevision01++;this.#readiness01.resetWorkload(at);this.#reschedule01();}return this.readinessSnapshot01();}
  evaluateConsumerCandidate01(receipt,at){this.#consumerClockAt01(at);const ticket=this.#receipt01(receipt);this.tickConsumer01(at);const sameCost=ticket.metadataVersion01===this.#metadataVersion01&&ticket.consumerWorkloadKey===this.#consumerWorkloadKey01&&ticket.consumerWorkloadRevision===this.#consumerWorkloadRevision01&&ticket.requestClass01===this.latestRequestClass01;ticket.learningScopeValid=sameCost;ticket.currentScopeValid=(this.baseStatus.cacheTimings?.metadataPreparing01!==true||this.baseStatus.cacheTimings?.metadataProofCurrent01===true)&&(!ticket.interiorKey01||ticket.interiorKey01===this.#interiorKey01)&&ticket.metadataVersion01===this.#metadataVersion01&&!ticket.discarded&&!this.closed&&!this.failed&&this.#readiness01.stopAt===null&&receipt.generation===this.latestGeneration&&receipt.catalogSHA256===this.catalogBinding&&receipt.bindingEpoch===this.bindingEpoch&&(sameCost||!!this.#readiness01.active);if(!ticket.currentScopeValid){ticket.decision=Object.freeze({permitted:false,reason:ticket.discarded?'consumer-candidate-discarded':this.closed||this.failed?'reader-not-active':'consumer-source-binding-changed',state:this.#readiness01.state,budget:null});return ticket.decision;}requireWorld(at>=receipt.admittedAt,'consumer time follows verified admission');let decision=this.#readiness01.evaluate(ticket,at,{active:this.active,pending:this.pending,lastDispatch:this.lastDispatch});if(decision.permitted&&!sameCost)decision=Object.freeze({...decision,renewalQualified:false,reason:'active-replacement-renewal-at-risk'});ticket.decision=decision;return decision;}
  recordConsumerOutcome01(receipt,result){const ticket=this.#receipt01(receipt);requireWorld(!ticket.outcome&&!ticket.discarded&&result&&['queuedAt','applicationAt','completedAt','queueMilliseconds','applicationMilliseconds'].every(k=>Number.isFinite(result[k])&&result[k]>=0)&&result.queuedAt>=receipt.admittedAt&&result.completedAt>=result.applicationAt&&result.applicationAt>=result.queuedAt&&typeof result.applied==='boolean','one measured installed consumer outcome');this.#consumerClockAt01(result.completedAt);requireWorld(!result.applied||ticket.decision?.permitted===true,'installed consumer mutation requires activation decision');ticket.currentScopeValid=ticket.currentScopeValid!==false&&(!ticket.interiorKey01||ticket.interiorKey01===this.#interiorKey01)&&!this.closed&&!this.failed&&this.#readiness01.stopAt===null&&receipt.generation===this.latestGeneration&&receipt.bindingEpoch===this.bindingEpoch&&receipt.catalogSHA256===this.catalogBinding;ticket.outcome=true;const measured={...result,applied:result.applied&&ticket.currentScopeValid,applicationMilliseconds:Math.max(result.applicationMilliseconds,result.completedAt-result.applicationAt)};this.#refreshReadiness01(result.completedAt);const outcome=this.#readiness01.outcome(ticket,measured);if(outcome.invalidate)this.invalidateConsumer01(outcome.reason,result.completedAt);else if(measured.applied){this.#consumerInteriorKey01=ticket.interiorKey01;this.worker.postMessage({schema:1,type:'consumer-proof',session:this.session,catalogSHA256:this.catalogBinding,bindingEpoch:this.bindingEpoch,consumerRequestId:receipt.requestId,selectionProof01:ticket.evidence});this.#armExpiry01(receipt);this.#reschedule01();}return this.#readiness01.summary();}
  #armExpiry01(receipt){clearTimeout(this.#expiryTimer01);this.#expiryTimer01=setTimeout(()=>{this.#expiryTimer01=null;this.tickConsumer01(performance.now());if(this.#readiness01.active?.requestId===receipt.requestId)this.#armExpiry01(receipt);this.#emit();},Math.max(1,Math.ceil(receipt.expiresAt-performance.now())));this.#expiryTimer01.unref?.();}
  tickConsumer01(at,{generation}={}){this.#consumerClockAt01(at);this.#refreshReadiness01(at);if(generation!==undefined&&this.#readiness01.active&&generation!==this.#readiness01.active.generation)this.invalidateConsumer01('consumer-generation-changed',at);const result=this.#readiness01.tick(at);if(result.fallback){this.#consumerInteriorKey01=null;clearTimeout(this.#expiryTimer01);this.#expiryTimer01=null;this.#consumer01?.invalidateInstalledScene01(result.reason,at);}return {...result,state:this.#readiness01.state,active:!!this.#readiness01.active};}
  invalidateConsumer01(reason,at=performance.now()){requireWorld(typeof reason==='string'&&reason.length<=160&&Number.isFinite(at)&&at>=0,'bounded installed consumer invalidation');this.#consumerInteriorKey01=null;clearTimeout(this.#expiryTimer01);this.#expiryTimer01=null;this.#readiness01.invalidate(reason,at);this.#consumer01?.invalidateInstalledScene01(reason,at);this.#emit();}
  beginStop01(at=performance.now(),reason='stop-intent'){if(this.#readiness01.stopAt!==null)return this.#readiness01.summary();this.#consumerClockAt01(at);requireWorld(typeof reason==='string'&&reason.length<=160,'bounded installed scene stop intent');if(this.#readiness01.stopAt!==null)return this.#readiness01.summary();this.tickConsumer01(at);this.#readiness01.stop(at,reason);clearTimeout(this.#expiryTimer01);this.#expiryTimer01=null;this.#finish(this.pending?.diagnostic01,'discarded-after-stop-intent',at);this.pending=null;clearTimeout(this.dispatchTimer);this.dispatchTimer=null;this.#consumer01?.invalidateInstalledScene01(reason,at);this.#emit();return this.#readiness01.summary();}
  #reschedule01(){clearTimeout(this.dispatchTimer);this.dispatchTimer=null;this.#schedule();}
 #record(observation){const record={schema:1,requestId:observation.requestId,generation:observation.request.generation,geometryTimeMs:observation.request.geometryTimeMs,durationMs:observation.request.durationMs,requestedAt:observation.requestedAt,expiresAt:observation.expiresAt,outcome:'pending'};this.diagnostics01.push(record);if(this.diagnostics01.length>diagnosticLimit01)this.diagnostics01.shift();return record;}
 #finish(record,outcome,at=performance.now()){if(record){record.outcome=outcome;record.completedAt=at;record.finalAgeMilliseconds=at-record.requestedAt;record.freshnessRemainingMilliseconds=Math.max(0,record.expiresAt-at);}}
 #profile(active,message,receivedAt){
  const diagnostic=active.diagnostic01,profile=metrics01(message.workerProfile01);
  requireWorld(profile.startedAt>=active.dispatchedAt&&profile.finishedAt>=profile.startedAt&&profile.finishedAt<=message.sentAt01&&Number.isFinite(message.workerPreparationMilliseconds)&&message.workerPreparationMilliseconds===profile.finishedAt-profile.startedAt,'installed worker processing timing');
  if(message.cacheResidency01!==undefined){const evidence=residency01(message.cacheResidency01);diagnostic.cacheResidencyLastSequence=evidence.events.at(-1)?.sequence??0;diagnostic.cacheResidencyBindingEpoch=message.bindingEpoch;if(message.bindingEpoch===this.bindingEpoch&&message.catalogSHA256===this.catalogBinding)this.cacheResidencyDiagnostics01={bindingEpoch:message.bindingEpoch,catalogSHA256:message.catalogSHA256,...evidence};else diagnostic.cacheResidencyIgnoredForCurrentBinding=true;}
  diagnostic.receivedAt=receivedAt;diagnostic.workerProfile01=profile;diagnostic.workerPreparationMilliseconds=message.workerPreparationMilliseconds;diagnostic.dispatchToWorkerMilliseconds=profile.startedAt-active.dispatchedAt;diagnostic.workerTransportMilliseconds=receivedAt-message.sentAt01;
  this.stats.maximumStaticPreparationMs=Math.max(this.stats.maximumStaticPreparationMs,profile.staticPreparationMilliseconds??0);this.stats.maximumWorkerPreparationMs=Math.max(this.stats.maximumWorkerPreparationMs,message.workerPreparationMilliseconds);this.stats.maximumDispatchToWorkerMs=Math.max(this.stats.maximumDispatchToWorkerMs,diagnostic.dispatchToWorkerMilliseconds);this.stats.maximumWorkerTransportMs=Math.max(this.stats.maximumWorkerTransportMs,diagnostic.workerTransportMilliseconds);return profile;
 }
 #emit(){this.#refreshReadiness01();try{this.onStatus(this.includeStatusHistory?this.snapshot():this.statusSummary());}catch{this.stats.callbackFailures++;}}
 #fail(message){if(this.failed||this.closed)return;const failedActive=this.active,failedPending=this.pending;this.beginStop01(performance.now(),'reader-failed');this.failed=true;this.failure=reason(message);this.state='failed';this.stats.failures++;this.#finish(failedActive?.diagnostic01,'failed');this.#finish(failedPending?.diagnostic01,'failed');this.pending=null;this.active=null;this.priorityPending=false;clearTimeout(this.dispatchTimer);clearTimeout(this.operationTimer);this.dispatchTimer=this.operationTimer=null;this.adopter?.close();this.#emit();if(this.worker&&!this.exited)void this.worker.terminate().catch(()=>{});}
 bindPreparationEpoch01(value){
  if(this.closed||this.failed||this.config.catalogSHA256!==undefined||!epoch(value))return false;
  if(this.validationEpochUtc01===value)return true;
  if(this.validationEpochUtc01!==undefined){this.#fail('changed-normal-preparation-epoch');return false;}
  this.validationEpochUtc01=value;this.ready=false;
  try{this.worker.postMessage({schema:1,type:'preparation-epoch',session:this.session,catalogSHA256:this.catalogBinding,validationEpochUtc01:value});return true;}catch(error){this.#fail('worker-epoch-command-failed: '+reason(error));return false;}
 }
 observeInitial01({sequence,generation,geometryTimeMs,sourceAgeMs,listener,sources=[]}={}){
  if(this.closed||this.failed||this.priorityAccepted||this.priorityPending||this.priorityRejections>=8||performance.now()-this.lastPriorityAttempt<1000||!this.config.initialObservationPath)return false;
  if(!Number.isSafeInteger(sequence)||sequence<0||!Number.isSafeInteger(generation)||generation<1||!Number.isFinite(geometryTimeMs)||geometryTimeMs<0||!Number.isFinite(sourceAgeMs)||sourceAgeMs<0||sourceAgeMs>500||!Array.isArray(sources)||sources.length>2)return false;
  try{listener=vector(listener);sources=sources.map(vector);this.lastPriorityAttempt=performance.now();this.priorityPending=true;this.worker.postMessage({schema:1,type:'initial-observation',session:this.session,catalogSHA256:this.catalogBinding,record:{Schema:1,Kind:'RichAudioInitialWorldObservation01',GameExecutableSHA256:this.config.expectedGameSHA256,session:this.session,sequence,generation,geometryTimeMs,sourceAgeMs,listener,sources,origin:'normal-gameplay-observation',receivedUtc:new Date().toISOString()}});return true;}
  catch{this.priorityPending=false;this.priorityRejections++;return false;}
 }
 withdrawCameraInterior01(at=performance.now()){
  this.#interiorKey01=null;
  if(this.#consumerInteriorKey01)this.invalidateConsumer01('interior-observation-changed',at);
 }
 updateWindow({listener,sources=[],sourceLayout=null,generation,geometryTimeMs,durationMs=1000,radius=32,maximumSurfaces=2048,adaptiveRadius=true,engine={},cameraInterior01,surroundingWorkset01=false,localSurfaceTarget01,prepareSoundMapGeometry01=!this.#consumer01,sourceAwareWorkset01=false}={}){
  requireWorld(!this.closed&&!this.failed&&this.#readiness01.stopAt===null,'active installed scene service');listener=vector(listener);requireWorld(Array.isArray(sources)&&sources.length<=15,'bounded installed source window');sources=sources.map(vector);
  requireWorld(Number.isSafeInteger(generation)&&generation>0&&(this.latestGeneration===null||generation>=this.latestGeneration)&&Number.isFinite(geometryTimeMs)&&geometryTimeMs>=0&&Number.isFinite(durationMs)&&durationMs>0&&durationMs<=1000&&engine&&typeof engine==='object'&&!Array.isArray(engine),'fresh bounded installed scene request');
  requireWorld(Number.isFinite(radius)&&radius>=1&&radius<=32&&Number.isInteger(maximumSurfaces)&&maximumSurfaces>=1&&maximumSurfaces<=4096&&(localSurfaceTarget01===undefined||Number.isInteger(localSurfaceTarget01)&&localSurfaceTarget01>=64&&localSurfaceTarget01<=maximumSurfaces)&&typeof adaptiveRadius==='boolean'&&typeof prepareSoundMapGeometry01==='boolean'&&typeof surroundingWorkset01==='boolean','bounded installed acoustic workset');
  requireWorld(typeof sourceAwareWorkset01==='boolean'&&(!sourceAwareWorkset01||!this.config.resourceIds&&
   !interiorObservationKey01(cameraInterior01)&&Array.isArray(sourceLayout)&&sourceLayout.every(row=>row&&typeof row==='object')),
   'source-aware cells need identified emitters and the complete exterior metadata view');
  const sample=sourceLayout===null?null:emitterWorkloadSample(sourceLayout,sources);
  const sourceLayoutKey=sample?.layoutKey??null,poseKey=sample?.poseKey??null;
  const moving=!!sample && (sample.moving || this.lastLayoutKey===sourceLayoutKey && this.lastPoseKey!==poseKey);
  this.lastLayoutKey=sourceLayoutKey;this.lastPoseKey=poseKey;
  const engineCopy=structuredClone(engine);requireWorld(Buffer.byteLength(JSON.stringify(engineCopy))<=16384,'bounded installed scene processing settings');
  const requestedAt=performance.now(),requestId=++this.serial;
  const interiorKey=interiorObservationKey01(cameraInterior01);
  const interiorActivation01=interiorKey&&this.catalogBinding&&cameraInterior01.epoch&&cameraInterior01.epoch===this.validationEpochUtc01&&
   Number.isFinite(cameraInterior01.durationMs)&&cameraInterior01.durationMs>0&&cameraInterior01.durationMs<=1000
   ?{...cameraInterior01,origin:[...cameraInterior01.origin],catalogSHA256:this.catalogBinding,session:this.session,generation}:null;
  if(interiorActivation01){
   this.#interiorKey01=interiorKey;
   if(this.#consumerInteriorKey01&&this.#consumerInteriorKey01!==interiorKey)
    this.invalidateConsumer01('interior-observation-changed',requestedAt);
  }else this.withdrawCameraInterior01(requestedAt);
  if(interiorActivation01)durationMs=Math.min(durationMs,interiorActivation01.durationMs);
  if(this.latestGeneration!==null&&generation!==this.latestGeneration)this.invalidateConsumer01('source-generation-changed',requestedAt);this.#readiness01.observation(requestedAt,generation);this.latestGeneration=generation;this.stats.requests++;if(this.pending){this.stats.coalesced++;this.#finish(this.pending.diagnostic01,'coalesced-before-dispatch',requestedAt);}
  this.pending={requestId,requestedAt,expiresAt:requestedAt+durationMs,request:{listener,sources,sourceLayoutKey,generation,geometryTimeMs,durationMs,radius,maximumSurfaces,adaptiveRadius,engine:engineCopy,interiorActivation01,surroundingWorkset01,localSurfaceTarget01,prepareSoundMapGeometry01,
   ...(sourceAwareWorkset01?{sourceAwareWorkset01,sourceLayout:sourceLayout.map(({vehicle,role,moving,authority01})=>({vehicle,role,moving,...(authority01?{authority01:{...authority01}}:{})}))}:{})}};this.pending.transfer=this.adopter.retainedTransfer(this.pending.request,moving,poseKey);
  this.pending.supportTransferKey=this.pending.transfer?.key??null;
  this.pending.cadence01=sceneDispatchCadence01(this.pending.request);this.pending.requestClass01=this.pending.supportTransferKey??sceneReadinessRequestClass01(this.pending.request);if(this.latestRequestClass01&&this.latestRequestClass01!==this.pending.requestClass01){this.#readiness01.resetWorkload(requestedAt);clearTimeout(this.dispatchTimer);this.dispatchTimer=null;}this.latestRequestClass01=this.pending.requestClass01;this.pending.consumerWorkloadKey=this.#consumerWorkloadKey01;this.pending.consumerWorkloadRevision=this.#consumerWorkloadRevision01;this.pending.diagnostic01=this.#record(this.pending);this.#schedule();
  return {requestId,requestedAt,expiresAt:requestedAt+durationMs,coalescedLatest:true};
 }
 #sourceCurrent01(row,at){
  return !row.authority01||at<row.authority01.expiresAt&&(this.#consumer01?.installedSourceAuthorityCurrent01?.(row,at)??true);
 }
 #filterSourceRequest01(pending,at){
  const request=pending.request;
  if(!request.sourceAwareWorkset01)return;
  const sourceLayout=[],sources=[];
  for(const [index,row] of request.sourceLayout.entries())if(this.#sourceCurrent01(row,at)){
   sourceLayout.push(row);sources.push(request.sources[index]);
  }
  pending.diagnostic01.withheldSourceEmittersAtDispatch01=request.sourceLayout.length-sourceLayout.length;
  if(sourceLayout.length===request.sourceLayout.length)return;
  pending.request={...request,sources,sourceLayout,sourceLayoutKey:emitterWorkloadSample(sourceLayout,sources).layoutKey};
  pending.requestClass01=sceneReadinessRequestClass01(pending.request);
  this.latestRequestClass01=pending.requestClass01;
  this.#readiness01.resetWorkload(at);
 }
 #schedule(){const now=performance.now();this.#refreshReadiness01(now);if(this.closed||this.failed||this.#readiness01.stopAt!==null||!this.ready||this.active||!this.pending||this.dispatchTimer!==null)return;const eligible=this.#metadataResumeUrgent01&&this.#consumer01?Math.max(now,this.lastDispatch+this.pending.cadence01.minimum):this.#consumer01?this.#readiness01.dispatchAt(now,this.lastDispatch,this.pending):Math.max(now,this.lastDispatch+this.unmanagedIntervalMs01);this.scheduledEligibility01=eligible;const delay=eligible-now;if(delay>0){this.dispatchTimer=setTimeout(()=>{this.dispatchTimer=null;this.#dispatch();},Math.ceil(delay));}else this.#dispatch();}
 #dispatch(){if(this.closed||this.failed||this.#readiness01.stopAt!==null||!this.ready||this.active||!this.pending)return;const now=performance.now(),minimum=this.#consumer01?this.pending.cadence01.minimum:this.unmanagedIntervalMs01;if(now-this.lastDispatch<minimum){this.#schedule();return;}const pending=this.pending;this.pending=null;
  if(now>=pending.expiresAt){this.stats.pendingExpired++;this.#finish(pending.diagnostic01,'expired-before-dispatch',now);this.#emit();return;}
  this.#filterSourceRequest01(pending,now);
  const env=this.#readiness01.envelope();if(this.#consumer01&&this.#readiness01.active&&env&&now+env.processingMilliseconds>=pending.expiresAt){this.#finish(pending.diagnostic01,'insufficient-successor-request-budget',now);this.#emit();return;}
  if(Number.isFinite(this.lastDispatch)){const elapsed=now-this.lastDispatch;this.stats.minimumDispatchIntervalMs=this.stats.minimumDispatchIntervalMs===null?elapsed:Math.min(this.stats.minimumDispatchIntervalMs,elapsed);}this.#readiness01.dispatch(now,this.scheduledEligibility01);this.lastDispatch=now;this.#metadataResumeUrgent01=false;this.active=pending;this.state='loading-cached-regions';this.stats.dispatched++;
  pending.dispatchedAt=now;pending.diagnostic01.dispatchedAt=now;pending.diagnostic01.dispatchEligibleAt=this.scheduledEligibility01;pending.diagnostic01.requestWaitMilliseconds=now-pending.requestedAt;pending.diagnostic01.outcome='dispatched';this.stats.maximumRequestWaitMs=Math.max(this.stats.maximumRequestWaitMs,now-pending.requestedAt);
  this.#refreshReadiness01(now);
  this.operationTimer=setTimeout(()=>this.#fail('worker-window-timeout'),5000);
  // Keep the original classification of the observed request. A new full
  // publication can supersede the retained base before this dispatch.
  try{this.worker.postMessage({schema:1,type:'window',session:this.session,catalogSHA256:this.catalogBinding,requestId:pending.requestId,retainedSupportRequest:this.adopter.retainedSupportRequest(),requestedAt:pending.requestedAt,expiresAt:pending.expiresAt,dispatchedAt:now,request:pending.request});}catch(error){this.#fail('worker-command-failed: '+reason(error));}
 }
 async #message(message){
  if(this.closed){this.#retainClosingProfile01(message);return;}if(this.failed)return;
  const receivedAt=performance.now();let processingDiagnostic=null;
  try{
   requireWorld(message?.schema===1&&message.session===this.session&&Number.isSafeInteger(message.bindingEpoch)&&(message.bindingEpoch>=this.bindingEpoch||message.type==='delivery-timing')&&(message.catalogSHA256===null||hex(message.catalogSHA256))&&(this.config.catalogSHA256===undefined||message.catalogSHA256===this.config.catalogSHA256||message.type==='failed'&&message.catalogSHA256===null),'installed scene worker message identity');
   requireWorld(message.clock01?.kind===this.clock01.kind&&message.clock01.processId===this.clock01.processId&&message.clock01.timeOrigin===this.clock01.timeOrigin&&Number.isFinite(message.sentAt01)&&message.sentAt01>=0&&message.sentAt01<=receivedAt,'verified shared installed worker performance clock');this.clockVerified01=true;
   if(message.type==='delivery-timing'){
    requireWorld(Number.isSafeInteger(message.requestId)&&message.requestId>0&&message.requestId<=this.serial&&Number.isFinite(message.postMessageMilliseconds)&&message.postMessageMilliseconds>=0,'bounded installed worker delivery timing');
    const record=this.diagnostics01.find(x=>x.requestId===message.requestId);
    if(record){requireWorld(record.dispatchedAt!==undefined,'dispatched installed worker timing');record.postMessageMilliseconds=message.postMessageMilliseconds;}
    this.stats.maximumPostMessageMs=Math.max(this.stats.maximumPostMessageMs,message.postMessageMilliseconds);return;
   }
   if(this.#readiness01.stopAt!==null){if(this.active&&message.requestId===this.active.requestId&&['scene','expired','static-prepared'].includes(message.type)){this.#profile(this.active,message,receivedAt);this.#finish(this.active.diagnostic01,'discarded-after-stop-intent',receivedAt);this.active=null;clearTimeout(this.operationTimer);this.operationTimer=null;this.#readiness01.totals.postStopResults++;}this.#emit();return;}
   if(message.type==='consumer-proof-status'){requireWorld(Number.isSafeInteger(message.consumerRequestId)&&typeof message.proofCurrent==='boolean','bounded current active-proof response');if(message.bindingEpoch===this.bindingEpoch&&message.catalogSHA256===this.catalogBinding&&this.#readiness01.active?.requestId===message.consumerRequestId&&!message.proofCurrent)this.invalidateConsumer01('active-source-proof-revoked',receivedAt);return;}
   if(message.type==='initial-observation-result'){this.priorityPending=false;this.priorityAccepted=message.result?.accepted===true;if(!this.priorityAccepted)this.priorityRejections++;this.#emit();return;}
   if(message.type==='failed'){this.#fail('worker-'+message.phase+': '+reason(message.reason));return;}
   if(this.config.catalogSHA256===undefined&&(message.type==='scene'||message.type==='expired'||message.type==='static-prepared'||message.type==='ready'||message.ready===true))requireWorld(epoch(this.validationEpochUtc01)&&message.validationEpochUtc01===this.validationEpochUtc01,'current normal archive-validation epoch');
   if(message.type==='ready'||message.type==='status'){
    this.#metadataVersion01=message.metadataVersion01??0;const wasReady=this.ready;if(message.bindingEpoch!==this.bindingEpoch||message.catalogSHA256!==this.catalogBinding){this.cacheResidencyDiagnostics01=null;if(this.#readiness01.active)this.invalidateConsumer01('catalogue-or-epoch-changed',receivedAt);}this.bindingEpoch=message.bindingEpoch;this.catalogBinding=message.catalogSHA256;this.baseStatus=message.status;this.ready=message.ready===true||message.type==='ready';
    const metadata=message.status?.cacheTimings,geometry=message.status?.coverageStates?.geometry;
    this.#readiness01.metadataProofCost01(metadata?.metadataProofCheckMilliseconds01,metadata?.metadataPreparing01===true||geometry?.pending>geometry?.failed);
    if(wasReady&&!this.ready){clearTimeout(this.dispatchTimer);this.dispatchTimer=null;}
    if(this.ready)this.stats.firstReadyAt01??=receivedAt;
    if(!wasReady&&!this.active){clearTimeout(this.operationTimer);this.operationTimer=null;}
    if(!wasReady&&this.ready&&this.#consumer01)this.#metadataResumeUrgent01=true;this.state=this.active?'loading-cached-regions':this.ready?'idle':'preparing/indexing';this.#emit();this.#schedule();return;
   }
   if(message.type==='not-ready'){
    requireWorld(this.active&&message.requestId===this.active.requestId,'matching pending installed scene cache request');processingDiagnostic=this.active.diagnostic01;this.#profile(this.active,message,receivedAt);clearTimeout(this.operationTimer);this.operationTimer=null;const active=this.active;this.active=null;this.ready=false;this.baseStatus=message.status;this.state='preparing/indexing';this.stats.cacheNotReadyResults++;this.#finish(active.diagnostic01,'cache-not-ready',receivedAt);
    // Metadata preparation did not consume the observation. Keep only the
    // latest still-fresh one, with unchanged acquisition and expiry times.
    // A new transport ID preserves the worker's strict command ordering.
    if(!this.pending&&active.expiresAt>receivedAt&&active.request.generation===this.latestGeneration){this.pending={...active,requestId:++this.serial};delete this.pending.dispatchedAt;this.pending.diagnostic01=this.#record(this.pending);}
    this.#emit();return;
   }
   requireWorld((message.type==='scene'||message.type==='expired'||message.type==='static-prepared')&&this.ready&&this.active&&message.requestId===this.active.requestId,'matching installed scene worker request');
   const diagnostic=this.active.diagnostic01;processingDiagnostic=diagnostic;const profile=this.#profile(this.active,message,receivedAt);
   if(message.bindingEpoch!==this.bindingEpoch||message.catalogSHA256!==this.catalogBinding||message.preparedScene?.supportReference&&message.metadataVersion01!==this.#metadataVersion01){this.stats.generationDiscards++;this.#finish(diagnostic,'binding-discarded',receivedAt);this.active=null;clearTimeout(this.operationTimer);this.operationTimer=null;this.#emit();this.#schedule();return;}
   if(message.preparedScene?.packedFaces){
    const owner=this.active, request=owner.request, epoch=this.validationEpochUtc01;
    requireWorld(!owner.unpackingFaces&&message.type==='scene'&&request.engine?.installedReflectionTrains===true&&
     profile.activeSurfaces===message.preparedScene.metadata.activeSurfaces,'one packed installed window per request');
    owner.unpackingFaces=true;
    const bindingCurrent=()=>this.ready&&message.bindingEpoch===this.bindingEpoch&&message.catalogSHA256===this.catalogBinding&&
     epoch===this.validationEpochUtc01&&message.metadataVersion01===this.#metadataVersion01;
    const current=()=>!this.closed&&!this.failed&&this.#readiness01.stopAt===null&&this.active===owner&&bindingCurrent()&&
     performance.now()<owner.expiresAt&&request.generation===this.latestGeneration&&
     (!request.interiorActivation01||interiorObservationKey01(request.interiorActivation01)===this.#interiorKey01);
    const expected={catalogSHA256:this.catalogBinding,requestId:owner.requestId,bindingEpoch:this.bindingEpoch,...request};
    const unpack=await this.adopter.unpack(message,expected,current);
    if(this.closed||this.failed||this.active!==owner)return;
    const stopped=this.#readiness01.stopAt!==null;
    if(!unpack||stopped||!bindingCurrent()){
     const at=performance.now(),expired=at>=owner.expiresAt;
     const reason=stopped?'discarded-after-stop-intent':!bindingCurrent()?'binding-discarded':
      expired?'expired-before-adoption':'generation-discarded';
     if(stopped)this.#readiness01.totals.postStopResults++;
     else if(reason==='expired-before-adoption'){this.stats.staleResults++;this.stats.expiredBeforeAdoption++;}
     else this.stats.generationDiscards++;
     this.#finish(diagnostic,reason,at);
     this.active=null;clearTimeout(this.operationTimer);this.operationTimer=null;
     this.#emit();this.#schedule();return;
    }
    diagnostic.surfaceUnpack=unpack;
   }
   if(profile.qualifiedResourceCount>0&&Number.isFinite(profile.windowCompletedAt))this.stats.firstInternallyValidatedAt01??=profile.windowCompletedAt;
   if(profile.genuineResourceVerified&&profile.activeSurfaces>0&&Number.isFinite(profile.windowCompletedAt)){this.stats.firstInternalNonemptyAt01??=profile.windowCompletedAt;this.stats.firstInternalNonemptyRequestId01??=message.requestId;}
   clearTimeout(this.operationTimer);this.operationTimer=null;const active=this.active;this.active=null;this.state='idle';this.baseStatus=message.status;
   if(message.type==='static-prepared'){this.stats.staticPreparationCompletions++;this.stats.staticPreparationExpiredObservations++;diagnostic.supersededPreparation=active.request.generation!==this.latestGeneration;this.#finish(diagnostic,'static-prepared-observation-expired',receivedAt);this.#emit();this.#schedule();return;}
   if(message.type==='expired')this.stats.workerExpiredResults++;
   const before=performance.now();
   if(active.request.generation!==this.latestGeneration||(active.request.interiorActivation01&&interiorObservationKey01(active.request.interiorActivation01)!==this.#interiorKey01)){this.stats.generationDiscards++;this.#finish(diagnostic,'generation-discarded',before);this.#emit();this.#schedule();return;}
   if(message.type==='expired'||before>=active.expiresAt){this.stats.staleResults++;this.stats.expiredBeforeAdoption++;this.#finish(diagnostic,message.type==='expired'?'expired-in-worker':'expired-before-adoption',before);this.#emit();this.#schedule();return;}
   requireWorld(message.soundMapGeometryRequested01===active.request.prepareSoundMapGeometry01&&profile.soundMapGeometryRequested01===active.request.prepareSoundMapGeometry01&&profile.soundMapGeometryStatus01===(active.request.prepareSoundMapGeometry01?'prepared':'not-requested')&&(active.request.prepareSoundMapGeometry01||profile.soundMapPreparationMilliseconds===0),'SoundMap geometry demand/result binding');const sm=message.preparedSoundMapGeometry;if(active.request.prepareSoundMapGeometry01)requireWorld(sm?.kind==='RichAudioPreparedSoundMapGeometry01'&&sm.requestId===active.requestId&&sm.bindingEpoch===this.bindingEpoch&&sm.packetDigest===message.packetDigest&&sm.sourceCatalogueSHA256===this.catalogBinding&&sm.surfaceCount===profile.activeSurfaces&&sm.bodyBytes instanceof Uint8Array&&sm.bodyBytes.byteLength>2&&hex(sm.bodySHA256),'Requested source-bound SoundMap geometry missing or mismatched');else requireWorld(sm===null&&profile.soundMapGeometryRequested01===false,'Unexpected unrequested SoundMap geometry');
   diagnostic.validationStartedAt=before;
   const scene=this.adopter.adopt(message,{catalogSHA256:this.catalogBinding,requestId:active.requestId,bindingEpoch:this.bindingEpoch,...active.request});
   const admittedAt=performance.now(),validationMs=admittedAt-before;diagnostic.admittedAt=admittedAt;diagnostic.validationMilliseconds=validationMs;this.stats.maximumValidationMs=Math.max(this.stats.maximumValidationMs,validationMs);
   if(admittedAt>=active.expiresAt){this.stats.staleResults++;this.stats.expiredDuringAdoption++;this.#finish(diagnostic,'expired-during-adoption',admittedAt);this.#emit();this.#schedule();return;}
   if(active.request.sourceAwareWorkset01)diagnostic.withheldSourceEmittersAtReturn01=
    active.request.sourceLayout.filter(row=>!this.#sourceCurrent01(row,admittedAt)).length;
   const admissionMs=admittedAt-active.requestedAt;this.stats.maximumAdmissionMs=Math.max(this.stats.maximumAdmissionMs,admissionMs);
   this.#finish(diagnostic,'published',admittedAt);
   const receipt=Object.freeze({requestedAt:active.requestedAt,admittedAt,admissionMs,validationMs,expiresAt:active.expiresAt,requestId:active.requestId,generation:active.request.generation,geometryTimeMs:active.request.geometryTimeMs,durationMs:active.request.durationMs,cameraInteriorKey01:interiorObservationKey01(active.request.interiorActivation01),catalogSHA256:this.catalogBinding,bindingEpoch:this.bindingEpoch,packetDigest:message.packetDigest,prepareSoundMapGeometry01:active.request.prepareSoundMapGeometry01,preparedSoundMapGeometry:message.preparedSoundMapGeometry,workerPreparationMilliseconds:message.workerPreparationMilliseconds,workerMemory:Object.freeze({...message.memory}),lifecycle01:freeze(structuredClone(diagnostic)),clock01:Object.freeze({...this.clock01,verified:true})});
   const metadata=installedStaticSceneMetadata01(scene),ticket={receipt,request:active.request,cadence01:active.cadence01,dispatchedAt:active.dispatchedAt,profile:freeze(structuredClone(profile)),evidence:freeze(structuredClone(scene.observationModel.evidence)),warm:metadata.activeSurfaces>0&&sceneReadinessMode01(profile)==='warm',sampled:false,outcome:false};ticket.interiorKey01=ticket.evidence.find(e=>e.interiorKey)?.interiorKey??null;
   ticket.metadataVersion01=message.metadataVersion01??0;
   const expectedTransfer=active.transfer;
   const matchedTransfer=expectedTransfer&&expectedTransfer.base===message.preparedScene?.supportReference?.requestId;
   ticket.supportTransferKey=matchedTransfer?expectedTransfer.key:null;
   ticket.movingPoseKey=matchedTransfer?expectedTransfer.movingPoseKey:null;
   ticket.requestClass01=expectedTransfer&&!matchedTransfer?sceneReadinessRequestClass01(active.request):active.requestClass01;
   ticket.consumerWorkloadKey=active.consumerWorkloadKey;ticket.consumerWorkloadRevision=active.consumerWorkloadRevision;
   ticket.scopeId=sceneReadinessScope01({receipt,supportTransferKey:ticket.supportTransferKey,request:active.request,metadata,evidence:scene.observationModel.evidence,profile,worksetAnchor:scene.tile.listenerAnchor,consumerWorkloadKey:ticket.consumerWorkloadKey,consumerWorkloadRevision:ticket.consumerWorkloadRevision});this.#receipts01.set(receipt,ticket);if(metadata.activeSurfaces>0)this.#readiness01.candidate(ticket,admittedAt);
   // Dispatch a useful successor before a potentially slow control callback.
   this.#schedule();const callbackAt=performance.now();this.onScene(scene,receipt);const callbackMs=performance.now()-callbackAt;diagnostic.publicationCallbackMilliseconds=callbackMs;this.stats.maximumPublicationCallbackMs=Math.max(this.stats.maximumPublicationCallbackMs,callbackMs);this.stats.publications++;this.stats.firstPublishedAt01??=admittedAt;if(profile.activeSurfaces>0)this.stats.firstPublishedNonemptyAt01??=admittedAt;this.#emit();this.#schedule();
  }catch(error){this.#finish(processingDiagnostic,'result-rejected');this.#fail('worker-result-rejected: '+reason(error));}
 }
 #retainClosingProfile01(message){
  const active=this.#closingRequest01;if(!active||this.exited||!['scene','expired','static-prepared','not-ready'].includes(message?.type)||message.requestId!==active.requestId)return;
  try{
   const receivedAt=performance.now();requireWorld(message.schema===1&&message.session===this.session&&message.bindingEpoch===this.bindingEpoch&&message.catalogSHA256===this.catalogBinding&&message.clock01?.kind===this.clock01.kind&&message.clock01.processId===this.clock01.processId&&message.clock01.timeOrigin===this.clock01.timeOrigin&&Number.isFinite(message.sentAt01)&&message.sentAt01<=receivedAt,'owned closing worker diagnostic identity');
   this.#profile(active,message,receivedAt);active.diagnostic01.postStopDiagnostic01={type:message.type,receivedAt,sentAt:message.sentAt01,applicationAllowed:false};this.#closingRequest01=null;
  }catch{active.diagnostic01.postStopDiagnosticRejected01=true;}
 }
 workerProgressSnapshot01(){return snapshotSceneWorkerProgress01(this.#workerProgress01);}
 close({budgetMilliseconds=2000}={}){
  requireWorld(Number.isFinite(budgetMilliseconds)&&budgetMilliseconds>=100&&budgetMilliseconds<=10000,'bounded installed scene close');if(this.closePromise)return this.closePromise;
  this.beginStop01(performance.now(),'service-close');this.#closingRequest01=this.active;this.closed=true;this.state='stopping';this.#finish(this.active?.diagnostic01,'cancelled');this.#finish(this.pending?.diagnostic01,'cancelled');this.pending=null;this.active=null;this.priorityPending=false;clearTimeout(this.dispatchTimer);clearTimeout(this.operationTimer);this.dispatchTimer=this.operationTimer=null;this.#emit();
  this.adopter?.close();
  this.closePromise=(async()=>{
   const began=performance.now();let timer;
   const wait=ms=>Promise.race([this.exitPromise.then(()=>true),new Promise(resolve=>timer=setTimeout(()=>resolve(false),Math.max(1,ms)))]).finally(()=>clearTimeout(timer));
   if(this.worker&&!this.exited)try{this.worker.postMessage({schema:1,type:'close',session:this.session,catalogSHA256:this.catalogBinding});}catch{}
   let joined=this.exited||await wait(Math.min(500,budgetMilliseconds/2));
   if(!joined&&this.worker){void this.worker.terminate().catch(()=>{});joined=await wait(Math.max(1,budgetMilliseconds-(performance.now()-began)));}
   this.#closingRequest01=null;this.state=joined?'stopped':'stopped-closure-unknown';this.#readiness01.stopped(performance.now());this.#emit();return {closed:true,workerJoined:joined,workerExitCode:this.exitCode,elapsedMilliseconds:performance.now()-began,controlClosureUnknown:!joined,archiveDecode:false};
  })();return this.closePromise;
 }
}
