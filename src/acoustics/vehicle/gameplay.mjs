// Continuous stock producer. The audio callback remains the existing native ring.
import {ListenerPlayout} from '../streaming/listener-playout.mjs';
import {conditionalStockScene,validated} from '../engine/contracts.mjs';
import {createStockVehiclePipeline} from './pipeline.mjs';
import {vehicleDistanceSceneOptions} from './distance-presentation.mjs';
import {AcousticQualityController} from '../streaming/acoustic-quality.mjs';
import {inBox} from '../research/local-geometry.mjs';
import {resolveLatencyProfile} from './latency-profile.mjs';
import {isQualifiedStaticScene,staticSceneMetadata} from '../world/scene.mjs';
import {isSceneUnion03,sceneUnionMetadata03} from '../world/scene-union03.mjs';
import {StationaryEmissionController} from './stationary-emission.mjs';
import {StockSourcePreparation05,stockSourceIdentity05} from './source-preparation05.mjs';
import {PreparedNpcAdmission10} from './prepared-npc-admission10.mjs';
import {PlayerBankResidency10} from './player-bank-residency10.mjs';
import {AirflowSourceStreet01,airflowSeedStreet01} from './airflow-street01.mjs';
import {isInstalledStaticScene01,installedStaticSceneMetadata01,restrictInstalledSourceScopes01} from '../world/installed-static-scene01.mjs';
import {installedSourceAwareLimits01} from '../world/installed-source-aware-workset01.mjs';
import {registerPreparedSoundMapGeometry01} from '../streaming/soundmap-telemetry.mjs';
import {batiExhaustPathGain} from './bati-powertrain-voicing.mjs';
import {isVerifiedStockBank,releaseStockSourcePreparation10} from './stock-source.mjs';
import {stockPopsMatchContext} from './stock-events.mjs';
const FS=48000,BLOCK=512,MAX=2,unit=v=>{const n=Math.hypot(...v);if(n<1e-8)throw Error('orientation discontinuity');return v.map(x=>x/n);};
const stockX80Model=0x7e8f677f;
const stockX80AwcSha256='e58e4cffcdc7becca9c4db718b5be4837a4c70eda612090945b4a95855d0b4c4';
const sameVehicle01=(a,b)=>a?.valid&&b.valid&&a.generation===b.generation&&a.model===b.model&&a.context===b.context;
const voiceIdentity01=v=>`${v.id}:${v.generation}:${v.model}:${v.context}`+(v.acquisition01===undefined?'':':'+v.acquisition01);
const stockStartupKey=(fleet,bank,model,context,options)=>fleet&&model!==stockX80Model&&!options.x80LoadResponse&&!options.exhaustEvents?bank:model+':'+context;

function freshVelocitySample(bracket,now){
 const {snapshot,v}=bracket,listener=snapshot.frame.listener;
 const expiry=snapshot.observationExpiresAt+(v.observationTicks-listener.observationTicks)*1000/listener.clockFrequency;
 return v.running&&listener.valid&&!listener.paused&&now<Math.min(expiry,snapshot.wallExpires);
}
function x80SpeedTrend(left,right,now,allowCoalesced,boundPowertrain=false){
 if(!right||!freshVelocitySample(left,now)||!freshVelocitySample(right,now))return;
 const gap=right.sequence-left.sequence;
 // Coalesced fleet snapshots can still bracket the same certified vehicle
 // acquisition. Without that identity, require consecutive observations.
 const sameAcquisition=allowCoalesced&&Number.isSafeInteger(left.v.acquisition01)&&left.v.acquisition01===right.v.acquisition01;
 const samePowertrain=boundPowertrain&&sameVehicle01(left.v,right.v)&&left.v.id===right.v.id&&
  left.v.powertrainRevision>0&&left.v.powertrainRevision===right.v.powertrainRevision;
 if(boundPowertrain&&!samePowertrain||gap!==1&&!((sameAcquisition||samePowertrain)&&gap>1&&gap<=8))return;
 const clock=left.snapshot.frame.listener.clockFrequency;
 if(right.snapshot.frame.listener.clockFrequency!==clock)return;
 const dt=(right.v.observationTicks-left.v.observationTicks)/clock;
 if(dt<.010||dt>.25)return;
 return (Math.hypot(...right.v.velocity)-Math.hypot(...left.v.velocity))/dt;
}
function smoothRange(value,start,end){
 const u=Math.max(0,Math.min(1,(value-start)/(end-start)));
 return u*u*(3-2*u);
}
function x80Excitation(v){
 if(v.lift)return {amount:.05,basis:'inferred-lift-from-rev-ratio'};
 if(v.x80SpeedTrend===undefined)return {amount:.34,basis:'velocity-bracket-unavailable'};
 // An authored excitation cue from motion in native units. The rolling
 // factor suppresses the acceleration cue while the vehicle is stationary.
 const rolling=smoothRange(Math.hypot(...v.velocity),.5,5);
 const rising=smoothRange(v.x80SpeedTrend,.8,4);
 return {amount:.34+rolling*(.26+.30*rising),basis:'estimated-from-native-velocity-bracket'};
}

// Reserve the ordinary paths before spending spare pressure on the stronger
// exhaust. In a tight passage this keeps the late wall returns in the mix.
function admitRoadExhaust(offered, floor, occupied, weight, reserved, localPressure, stats) {
 const desired = [];
 let baseTotal = localPressure, boostTotal = 0;
 const baseGain = path => floor.get(path) ?? path.bands[0];
 offered.sort((a,b) => Number(a.scatter===true)-Number(b.scatter===true) || a.order-b.order || baseGain(b)-baseGain(a));
 for (const path of offered) {
  const w = weight(path);
  const minimum = baseGain(path) * w;
  if (baseTotal + minimum > .95) {
   stats.headroomPathsOmitted++;
   continue;
  }
  baseTotal += minimum;
  const full = path.bands[0]*w;
  boostTotal += full-minimum;
  desired.push({path,minimum,full});
 }
 // Choose the steady targets without granting permanent priority to taps
 // that happened to arrive before their walls. Preserve five percent for motion.
 const boost = boostTotal ? Math.min(1,Math.max(0,.90-baseTotal)/boostTotal) : 1;
 let attackTotal = 0;
 for (const entry of desired) {
  const target = entry.minimum + boost*(entry.full-entry.minimum);
  entry.funded = Math.min(target,occupied.get(entry.path.id)??0);
  entry.attack = target-entry.funded;
  attackTotal += entry.attack;
 }
 // Retiring and shrinking taps still consume real pressure until they fade.
 // Ramp arriving taps into the space freed each block.
 const attack = attackTotal ? Math.min(1,Math.max(0,.95-reserved)/attackTotal) : 1;
 const admitted = [];
 for (const {path,full,funded,attack:increment} of desired) {
  const pressure = funded + attack*increment;
  if (full > 0 && pressure === 0) { stats.headroomPathsOmitted++; continue; }
  admitted.push(pressure < full ? {...path,bands:path.bands.map(x=>x*(pressure/full))} : path);
 }
 return admitted;
}
const mix=(a,b,u)=>a.map((x,i)=>x+(b[i]-x)*u),distance=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
function validatePowertrainMotion(track, old, current, frequency) {
 if(!old?.valid||!current.valid||old.generation!==current.generation)return;
 const elapsed=(current.observationTicks-old.observationTicks)/frequency;
 if(!(elapsed>0))throw Error(`non-advancing powertrain observation: ${track} g=${current.generation} obs=${old.observationTicks}->${current.observationTicks} qpcHz=${frequency}`);
 const speed=distance(old.position,current.position)/elapsed;
 if(speed>100+1e-6)
  throw Error(`undeclared position discontinuity: input ${track} g=${current.generation} obs=${old.observationTicks}->${current.observationTicks} qpcHz=${frequency} speed=${speed.toFixed(2)}`);
}
const pcmCounters=()=>({nonzeroBlocks:0,peak:0,sumSquares:0});
// Fixed-size diagnostics only: observe the original PCM without changing it.
function observePcmBlock(left,counters,right=null){let peak=0,energy=0;
 for(let i=0;i<left.length;i++){const l=left[i],r=right?right[i]:0;peak=Math.max(peak,Math.abs(l),Math.abs(r));energy+=l*l+r*r;}
 if(peak>0)counters.nonzeroBlocks++;counters.peak=Math.max(counters.peak,peak);counters.sumSquares+=energy;
}
export class StockGameplay {
 #authoredNpcRetirement01=null;
 #installedApplicationPermit01=null;#installedSceneService01=null;#installedSceneStopped01=false;#installedStopAt01=null;
 get installedSceneService01(){return this.#installedSceneService01;}
 get installedSceneStopped01(){return this.#installedSceneStopped01;}
 constructor({registry,profiles,session,now=()=>performance.now(),latencyDiagnostics=false,latencyProfile='baseline',continuityPolicy='baseline',continuousTimingPolicy='baseline',operatingStatePolicy='baseline',stationaryEmissionContract=null,sourcePreparationPolicy='disabled',vehicleSourcePolicy=null,privatePowertrain=false,powertrainTarget=null,roadScattering=privatePowertrain&&powertrainTarget===null,fleetReflectionPolicy='full',spatialOutput='speakers',x80SourceQuality='legacy',x80ExhaustPops=null,npcJoinDiagnostic=false,authoredWheelRoute=null,authoredStockComponents=null}){
  if(!['disabled','explicit-control05'].includes(sourcePreparationPolicy))throw Error('Explicit source preparation policy required');
  if(!['legacy','bandlimited'].includes(x80SourceQuality))throw Error('Unsupported X80 source quality');
  this.x80SourceQuality=x80SourceQuality;
  if(powertrainTarget!==null&&(!privatePowertrain||powertrainTarget.model!==stockX80Model||
    !['player','npc'].includes(powertrainTarget.context)))throw Error('exact private X80 model/context required');
  this.powertrainTarget=privatePowertrain?Object.freeze(powertrainTarget??{model:0xb779a091,context:'player'}):null;
  this.ownedX80=privatePowertrain&&powertrainTarget!==null;
  if(x80ExhaustPops!==null){
   if(privatePowertrain&&!this.ownedX80)throw Error('X80 events require model-bound gameplay audio');
   registry.bindX80ExhaustPops(x80ExhaustPops);
   this.x80ExhaustPops=x80ExhaustPops;
   if(this.ownedX80&&!stockPopsMatchContext(x80ExhaustPops,registry.resolve(powertrainTarget.model,powertrainTarget.context).bank))
    throw Error('bound X80 event bank unavailable');
  }
  if(!['baseline','camera-source-01'].includes(continuityPolicy))throw Error('Explicit vehicle continuity policy required');
  if(!['baseline','arrived-segments-50'].includes(continuousTimingPolicy))throw Error('Explicit continuous timing policy required');
  if(continuousTimingPolicy==='arrived-segments-50'&&continuityPolicy!=='camera-source-01')throw Error('Arrived-segment research requires independent camera/source continuity');
  this.continuityPolicy=continuityPolicy;this.latencyProfile=resolveLatencyProfile(latencyProfile);this.controlDelayMs=this.latencyProfile.controlDelayMs;
  this.continuousTimingPolicy=continuousTimingPolicy;if(continuousTimingPolicy==='arrived-segments-50')this.controlDelayMs=50;
  this.privatePowertrain=privatePowertrain;
  if(roadScattering&&!privatePowertrain)throw Error('Road scattering requires the private one-car renderer');
  this.roadScattering=roadScattering;
  this.powertrainClock=null;
  this.powertrainCameraCut=null;
  this.powertrainTimingByPhase=privatePowertrain?new Map():null;
  if(privatePowertrain)this.controlDelayMs=50;
  if(!['baseline','authored-stationary-emission-01'].includes(operatingStatePolicy)||operatingStatePolicy==='baseline'&&stationaryEmissionContract!==null)throw Error('Explicit authored stationary emission policy required');
  this.operatingEmission=operatingStatePolicy==='baseline'?null:new StationaryEmissionController(stationaryEmissionContract);
  if(this.latencyProfile.id==='street-01'&&(continuityPolicy!=='camera-source-01'||continuousTimingPolicy!=='baseline'))throw Error('STREET-01 latency requires independent camera/source continuity and its exact immutable timing');
  if(vehicleSourcePolicy!==null&&(vehicleSourcePolicy!=='catalogue-fleet-01'||this.latencyProfile.id!=='street-01'))throw Error('Explicit normal catalogue fleet policy required');
  this.catalogueFleet=vehicleSourcePolicy!==null;
  if(typeof npcJoinDiagnostic!=='boolean'||npcJoinDiagnostic&&!this.catalogueFleet)throw Error('NPC join diagnostics require the normal vehicle fleet');
  this.npcJoinDiagnostic=npcJoinDiagnostic;
  // Three emitter slots per voice fit the existing sixteen-source contract.
  this.authoredWheelRoute=authoredWheelRoute;
  if(authoredWheelRoute && (!this.catalogueFleet||privatePowertrain||authoredWheelRoute.capability.session!==session))
   throw Error('Authored wheel route requires its exact fleet session');
  this.authoredStockComponents=authoredStockComponents;
  if(authoredStockComponents && (!this.catalogueFleet||privatePowertrain||authoredWheelRoute||authoredStockComponents.session!==session))
   throw Error('Authored stock components require their exact fleet session and exterior channels');
  this.voiceLimit=this.catalogueFleet?5:MAX;
  this.vehicleLimit=this.catalogueFleet?32:8;
  this.fleetPopulation=null;this.fleetAcquisition=0;
  // Count candidates declined at the source selector before mixing and voice budgeting.
  this.staleContributors=this.catalogueFleet?{frameLease:0,latestVehicle:0,leftBracket:0,rightBracket:0}:null;
  this.registry=registry;this.profiles=profiles;this.now=now;this.session=session;this.settings={quality:'auto',acceleration:'auto',enabled:true,volume:1,reflections:true,mode:'experimental-additive',airflowEnabled:false,airflowLevel:.35};
  // Fixed common observation clock: camera-stationary calibration cannot
  // relabel time while an independently moving vehicle is producing Doppler.
  this.playout=new ListenerPlayout({anchoredClock:true,delayMs:this.controlDelayMs,preserveGenerationHistory:continuityPolicy==='camera-source-01',recoveryPolicy:continuousTimingPolicy==='arrived-segments-50'?'arrived-segments-01':'baseline'});this.snapshots=[];this.sample=null;this.quality=new AcousticQualityController({now});
  this.slots=Array.from({length:this.voiceLimit},(_,i)=>({index:i,identity:null,generation:1,source:null,vehicle:null,score:0,airflow:null,local:[new Float32Array(BLOCK),new Float32Array(BLOCK)]}));
  // Existing engine/exhaust order and calibration remain unchanged. Aero has
  // its own history and enters the same finite propagation/path solver.
  this.ids=this.slots.flatMap(s=>['engine','exhaust'].map(role=>`stock:slot${s.index}:${role}`)).concat(this.slots.map(s=>`stock:slot${s.index}:aero`));
  const authoredExterior=authoredWheelRoute??authoredStockComponents;
  if(authoredExterior){
   // Authored exterior runs reserve unused airflow histories, keeping the usual voice budget.
   const reserved=new Set(Array.from(authoredExterior.ids,(_,i)=>'stock:slot'+i+':aero'));
   this.ids=this.ids.filter(id=>!reserved.has(id)).concat([...authoredExterior.ids]);
  }
  this.direct=conditionalStockScene(this.ids,session,vehicleDistanceSceneOptions('authored-detail-loss-v1'));
  this.pipeline=createStockVehiclePipeline({scene:this.direct,sourceIds:this.ids,masterGain:.175,continuousRates:true,validateSampledMotion:privatePowertrain,reuseStaticSegments:this.catalogueFleet,
    preserveSourceHistoryOnListenerCut:privatePowertrain,
    roadScattering,spatialOutput,
    controlFilter:(c,r)=>this.filter(c,r)});
  if (fleetReflectionPolicy !== 'full') {
    if (!vehicleSourcePolicy || privatePowertrain) throw Error('Ranked reflections require the ordinary vehicle fleet');
    this.pipeline.simulation.setReflectionPolicy(fleetReflectionPolicy);
  }
  this.inputs=Object.fromEntries(this.ids.map(id=>[id,new Float32Array(BLOCK)]));this.left=new Float32Array(BLOCK);this.right=new Float32Array(BLOCK);
  if(authoredExterior)for(const s of this.slots)this.inputs['stock:slot'+s.index+':aero']??=new Float32Array(BLOCK);
  this.localAirflow=[new Float32Array(BLOCK),new Float32Array(BLOCK)];
  this.localAirflowRelease={last:[0,0],remaining:0,from:[0,0]};
  this.airflowState={windBasis:'explicit-still-air-assumption',velocityBasis:'source-observed-velocity; native-unverified uses declared 1 unit/metre assumption',riderActive:false,exteriorSources:0,maximumSynthesisMs:0};
  this.activeLimit=this.voiceLimit;this.lastGood=now();this.consecutiveMisses=0;this.sceneExpiry=-Infinity;this.lastFrame=-1;this.lastGeneration=0;
  this.stats={blocks:0,acceptedFrames:0,rejectedFrames:0,unsupported:0,arrivals:0,retired:0,headroomPathsOmitted:0,deadlineMisses:0,maximumProcessingMs:0,maximumActive:0,sourceBudgetReductions:0,geometryUpdates:0,geometryFallbacks:0,clippingFaults:0};
  this.installedSceneDiagnostics01={queued:0,coalesced:0,discardedBeforeApplication:0,candidates:0,withheld:0,accepted:0,rejected:0,activations:0,renewals:0,continuityFailures:0,transactionOverruns:0,postStopDiscarded:0,maximumApplicationMilliseconds:0,stopAt:null,recent:[]};
  this.#installedSceneService01=null;this.#installedSceneStopped01=false;this.#installedApplicationPermit01=null;this.installedRenderPreparing01=false;this.installedFallbackPending01=null;
  this.stageCounters={validVehicleObservations:0,runningVehicleObservations:0,eligibleVehicleBlocks:0,sourceCreations:0,sourcePlaybackBlocks:0,acousticPathBlocks:0,
   engine:pcmCounters(),exhaust:pcmCounters(),stereo:pcmCounters()};
  this.lifecycle={observedNotRunning:0,scopeRetirements:0,lastRetirements:[]};
  // One sampled block in eight, at most two selected sources. This is lineage
  // metadata only; it does not participate in source selection or DSP.
  this.latencyDiagnostics=latencyDiagnostics;this.lastTiming=null;this.captureTiming=false;this.latencyBrackets=[];
  this.sourcePreparation05=sourcePreparationPolicy==='explicit-control05'?new StockSourcePreparation05({now:()=>this.now(),candidates:()=>this.sourceCandidates05(),createSource:(model,context,options)=>this.registry.createSource(model,context,options)}):null;
  this.startupVoices01=new Map();
  this.preparedFleetBanks10=null;
  this.updatePipelineQuality01();
 }
 updatePipelineQuality01(){
  const settings=this.pipeline.simulation.processingSettings;
  const boundedProposals=!this.privatePowertrain&&this.settings.quality==='performance';
  if(this.pipeline.quality===this.quality.active&&settings?.maxReflectors===16&&settings.earlyReflections===this.settings.reflections&&
     (settings.boundedProposals===true)===boundedProposals)return;
  this.pipeline.setQuality(this.quality.active,{maxReflectors:16,earlyReflections:this.settings.reflections,boundedProposals});
 }
 stockSourceOptions01(bank,model,context){
  const profile=this.profiles?.profiles?.[bank.model];
  const stockX80=this.x80SourceQuality==='bandlimited'&&model===stockX80Model&&context==='player'&&bank.model==='prototipo'&&(bank.audioContext??'player')==='player'&&isVerifiedStockBank(bank)&&
   bank.provenance?.awcSha256?.toLowerCase()===stockX80AwcSha256;
  const pops=this.x80ExhaustPops&&model===stockX80Model&&(bank.audioContext??'player')===context&&stockPopsMatchContext(this.x80ExhaustPops,bank);
  return {sourceGain:profile?.sourceGain??1,...(profile?.pressureSharesByState?{pressureSharesByState:profile.pressureSharesByState}:{}),
   ...(pops?{exhaustEvents:{assets:this.x80ExhaustPops,inferFromControls:true,preserveTail:true}}:{}),
   ...(stockX80?{smoothTextureFallback:true,x80LoadResponse:true,resampling:'bandlimited',retainNativePhrases:true}:{})};
 }
 stockResamplingStartup01(startupPairs){
  if(this.x80SourceQuality!=='bandlimited')return null;
  // Fleet data plans are shared by bank, so an alias may have represented
  // this bank during preparation. The tuned voice still has its own identity.
  const pair=startupPairs.find(({model,context})=>model===stockX80Model&&context==='player')??
   (this.catalogueFleet?{model:stockX80Model,context:'player'}:null);
  if(!pair)return null;
  const {model,context}=pair,{status,bank}=this.registry.resolve(model,context);
  if(status!=='available')return null;
  const {resampling}=this.stockSourceOptions01(bank,model,context);
  return resampling?{pair,bank,resampling}:null;
 }
 requireFleetBankPreparation10(preparedPairs){
  if(!this.catalogueFleet||this.preparedFleetBanks10||this.lastFrame!==-1||this.pipeline.renderer.frame!==0)
   throw Error('one pre-credit fleet bank readiness decision required');
  this.preparedFleetBanks10=new Set(preparedPairs.map(({model,context})=>{
   const resolved=this.registry.resolve(model,context);
   if(resolved.status!=='available'||!resolved.bank)throw Error('prepared fleet bank changed');
   return resolved.bank;
  }));
 }
 requirePreparedFleetVoices10(npc=null,localResidency=false){
  if(!this.catalogueFleet||this.preparedFleetVoices10||!this.preparedFleetBanks10||this.lastFrame!==-1||
     this.pipeline.renderer.frame!==0||this.startupVoices01.size)throw Error('one pre-credit fleet voice readiness policy required');
  this.preparedFleetVoices10=new Map();
  if(this.npcBlockWorker?.bankPool||localResidency)this.preparedLocalRefills10=new Set();
  if(npc)this.preparedNpcAdmission10=new PreparedNpcAdmission10({...npc,session:this.session,current:identity=>this.currentPreparedNpc10(identity)});
 }
 requirePlayerBankResidency10({bankBytes,budget,idle,prepare}){
  if(this.playerBankResidency10||!this.preparedLocalRefills10||this.lastFrame!==-1||this.pipeline.renderer.frame!==0)
   throw Error('one pre-credit player residency policy required');
  this.playerBankResidency10=new PlayerBankResidency10({bankBytes,budget,idle,prepare,now:()=>this.now(),
   current:request=>{
    const present=this.snapshots.at(-1),at=this.now(),vehicle=present?.vehiclesById?.get(request.id);
    return this.settings.enabled&&this.settings.mode==='experimental-additive'&&present?.frame.listener.valid&&!present.frame.listener.paused&&
     at<Math.min(present.wallExpires,present.observationExpiresAt,vehicle?.sourceExpiresAt)&&
     vehicle?.valid&&vehicle.context==='player'&&vehicle.model===request.model&&voiceIdentity01(vehicle)===request.identity&&
     this.registry.resolve(request.model,'player').bank===request.bank;
   },
   victims:request=>{
    const rows=[];
    for(const bank of this.preparedFleetBanks10){
     if(bank===request.bank||!bankBytes.has(bank)||this.slots.some(slot=>slot.source?.vehicle===bank))continue;
     const plan=this.registry.preparedSourcePlan10(bank);
     if(plan)rows.push({bank,bytes:plan.bytes});
    }
    return rows.sort((a,b)=>Number(b.bank===this.lastRetiredPlayerBank10)-Number(a.bank===this.lastRetiredPlayerBank10));
   },
   retire:bank=>{
    if(this.slots.some(slot=>slot.source?.vehicle===bank))throw Error('Cannot retire a live player plan');
    const binding=this.preparedFleetVoices10.get(bank);
    this.preparedLocalRefills10.delete(binding);
    this.preparedFleetVoices10.delete(bank);
    this.startupVoices01.delete(bank);
    this.preparedFleetBanks10.delete(bank);
    const plan=this.registry.removePlayerSourcePlan10(bank);
    if(!plan||!releaseStockSourcePreparation10(plan))throw Error('Retired player plan could not release its allocated arrays');
   },
   install:({bank,model,options},plan,current,voices)=>{
    const create=()=>this.registry.createSource(model,'player',{...options,preparation10:plan});
    const spares=voices??[create(),create()];
    if(spares.length!==2||spares[0]===spares[1]||spares.some(voice=>voice.vehicle!==bank||voice.frame!==0||voice.stats.frames!==0))
     throw Error('prepared player reserve must hold two untouched exact-bank voices');
    if(!current())return false;
    if(this.preparedFleetBanks10.has(bank)||this.preparedFleetVoices10.has(bank)||this.registry.preparedSourcePlan10(bank))
     throw Error('player publication requires a vacant exact-bank binding');
    const binding={model,context:'player',source:spares[0],spares,options,onDemand:true};
    try{
     this.registry.adoptPlayerSourcePlan10(model,plan);
     this.preparedFleetBanks10.add(bank);
     this.preparedFleetVoices10.set(bank,binding);
     return spares.length;
    }catch(error){
     if(this.preparedFleetVoices10.get(bank)===binding)this.preparedFleetVoices10.delete(bank);
     this.preparedFleetBanks10.delete(bank);
     if(this.registry.preparedSourcePlan10(bank)===plan)this.registry.removePlayerSourcePlan10(bank);
     throw error;
    }
   },
   releasePlan:releaseStockSourcePreparation10
  });
 }
 currentPreparedNpc10(identity=null){
  const present=this.snapshots.at(-1),at=this.now(),npc=this.preparedNpcAdmission10;
  if(!present||!present.frame.listener.valid||present.frame.listener.paused||at>=present.wallExpires)return null;
  for(const vehicle of present.frame.vehicles){
   if(!vehicle.valid||vehicle.context!=='npc'||at>=vehicle.sourceExpiresAt)continue;
   const acquired=voiceIdentity01(vehicle);
   if(identity!==null&&acquired!==identity)continue;
   const resolved=this.registry.resolve(vehicle.model,vehicle.context);
   if(resolved.status==='available'&&npc.supports(vehicle,resolved.bank))return acquired;
  }
  return null;
 }
 npcResidencyLease10(present,at){
  const listener=present?.frame.listener;
  return this.settings.enabled&&this.settings.mode==='experimental-additive'&&listener?.valid&&!listener.paused&&
   at<Math.min(present.wallExpires,present.observationExpiresAt);
 }
 npcResidencyRequest10(bank,vehicle,score,expiresAt){
  const snapshot=this.snapshots.at(-1),at=this.now(),listener=snapshot?.frame.listener;
  if(!this.npcResidencyLease10(snapshot,at))return null;
  const id=vehicle.id,identity=voiceIdentity01(vehicle),listenerGeneration=listener.generation;
  const isCurrent=()=>{
   const latest=this.snapshots.at(-1),now=this.now(),current=latest?.vehiclesById?.get(id);
   return this.npcResidencyLease10(latest,now)&&latest.frame.listener.generation===listenerGeneration&&
    current?.valid&&current.context==='npc'&&now<current.sourceExpiresAt&&voiceIdentity01(current)===identity&&
    this.registry.resolve(current.model,'npc').bank===bank;
  };
  if(!isCurrent())return null;
  return {bank,identity,score,expiresAt:Math.min(expiresAt,snapshot.wallExpires,snapshot.observationExpiresAt),isCurrent,
   listenerGeneration,observationSequence:listener.sequence,observationFrame:snapshot.admittedFrame};
 }
 earlyNpcResidencyRequest10(residency){
  const snapshot=this.snapshots.at(-1),at=this.now();
  if(!this.npcResidencyLease10(snapshot,at))return null;
  let demand=null;
  for(const vehicle of snapshot.frame.vehicles){
   if(!vehicle.valid||vehicle.context!=='npc'||at>=vehicle.sourceExpiresAt)continue;
   const resolved=this.registry.resolve(vehicle.model,'npc');
   if(resolved.status!=='available'||!residency.tracksBank(resolved.bank))continue;
   // Let the retrospective selector decide whenever there is a competing
   // verified NPC. A newly seen sole bank may prepare during playout delay.
   if(demand||residency.supportsBank(resolved.bank)||!residency.canWait(resolved.bank))return null;
   demand=this.npcResidencyRequest10(resolved.bank,vehicle,0,vehicle.sourceExpiresAt);
  }
  return demand;
 }
 prepareStartupVoices01(eligible){
  if(this.lastFrame!==-1||this.pipeline.renderer.frame!==0||this.startupVoices01.size||eligible.length>(this.catalogueFleet?8:2))
   throw Error('one bounded normal startup voice preparation');
  const engine=new Float32Array(BLOCK),exhaust=new Float32Array(BLOCK);
  for(const {model,context} of eligible){
   const {bank}=this.registry.resolve(model,context);
   const options=this.stockSourceOptions01(bank,model,context);
   // Exercise fresh role registrations on the prepared bank before credits
   // begin. Continuing one voice exercises steady synthesis, but skips the
   // first engine and exhaust waveform searches on each new source lifetime.
   for(const lift of [false,true]){
    for(const operatingPoint of [.5,.12,.3,.75,.5,.16,.4,.85]){
     const disposable=this.registry.createSource(model,context,options);
     disposable.prepareInitialMatches01();
     const control={operatingPoint,load:lift?.05:.9,lift,running:true};
     for(let block=0;block<3;block++)disposable.renderInto(control,engine,exhaust);
    }
   }
   const key=stockStartupKey(this.catalogueFleet,bank,model,context,options),source=this.registry.createSource(model,context,options);
   this.startupVoices01.set(key,source);
   this.preparedFleetVoices10?.set(key,{model,context,source,...(this.preparedLocalRefills10?{
    spares:[source,this.registry.createSource(model,context,options)],options}:{} )});
  }
  return this.startupVoices01.size;
 }
 refillPreparedLocalVoices10(){
  if(this.preparedLocalRendering10||this.preparedLocalRefillTask10||!this.preparedLocalRefills10?.size||
     this.playerBankResidency10&&!this.playerBankResidency10.idle())return;
  // Refill only an untouched reserve and only outside a credited render.
  // The bank's immutable preparation is already resident on this isolate.
  this.preparedLocalRefillTask10=setImmediate(()=>{
   this.preparedLocalRefillTask10=null;
   if(this.preparedLocalRendering10||this.playerBankResidency10&&!this.playerBankResidency10.idle())return;
   const binding=this.preparedLocalRefills10.values().next().value;
   if(!binding)return;
   try{binding.spares.push(this.registry.createSource(binding.model,binding.context,binding.options));}
   catch{this.stats.preparedLocalRefillFailures=(this.stats.preparedLocalRefillFailures??0)+1;this.preparedLocalRefills10.delete(binding);}
   if(binding.spares.length>=2)this.preparedLocalRefills10.delete(binding);
   this.refillPreparedLocalVoices10();
  });
 }
 // Explicit startup/control work. No accept/render caller starts preparation.
 prepareSources05(options={}){if(!this.sourcePreparation05)throw Error('Opt-in explicit-control05 source preparation required');return this.sourcePreparation05.prepare(options);}
 cancelPreparedSources05(){if(!this.sourcePreparation05)throw Error('Opt-in explicit-control05 source preparation required');this.sourcePreparation05.cancel();return this.sourcePreparation05.diagnostics();}
 sourceCandidates05(){
  const latest=this.snapshots.at(-1);if(!latest||this.now()>=latest.wallExpires||!latest.frame.listener.valid||latest.frame.listener.paused)return [];
  return latest.frame.vehicles.filter(v=>v.valid&&!this.slots.some(s=>s.identity===stockSourceIdentity05(v))).flatMap(v=>{
   const resolved=this.registry.resolve(v.model,v.context);if(resolved.status!=='available')return [];
   const options=this.stockSourceOptions01(resolved.bank,v.model,v.context);
   return [{identity:stockSourceIdentity05(v),vehicleId:v.id,session:this.session,model:v.model,context:v.context,bank:resolved.bank,options,expiresAt:latest.wallExpires}];
  });
 }
 accept(frame,ageMs,validForMs=null){
  try{
   const state=frame.listener;if(frame.version!==1||frame.session!==this.session||!Array.isArray(frame.vehicles)||frame.vehicles.length>this.vehicleLimit||!Number.isFinite(ageMs)||ageMs< -2||ageMs>250||validForMs!==null&&(!Number.isFinite(validForMs)||validForMs<=0||validForMs>252))throw Error('gameplay frame');
   if(this.privatePowertrain&&(frame.vehicles.length>1||frame.vehicles.some(v=>v?.model!==this.powertrainTarget.model||v?.context!==this.powertrainTarget.context)))
    throw Error('single bound contributor required for private powertrain PCM');
   if(state.session!==this.session||state.sequence<=this.lastFrame||state.generation<this.lastGeneration)throw Error('gameplay identity');
   const ids=new Set();for(const v of frame.vehicles){
    if(typeof v.id!=='string'||!/^[\w:-]{1,64}$/.test(v.id)||ids.has(v.id)||!Number.isInteger(v.generation)||v.generation<1||!Number.isInteger(v.model)||v.model<0||v.model>0xffffffff||!['player','npc'].includes(v.context)||typeof v.running!=='boolean'||typeof v.valid!=='boolean'||!Number.isFinite(v.operatingPoint)||v.operatingPoint<0||v.operatingPoint>1)throw Error('vehicle identity/state');
    ids.add(v.id);for(const k of ['position','velocity','forward','up'])if(!Array.isArray(v[k])||v[k].length!==3||v[k].some(x=>!Number.isFinite(x)||Math.abs(x)>100000))throw Error('vehicle vectors');
    for(const k of ['riderAttached','riderViewAttached'])if(v[k]!==undefined&&typeof v[k]!=='boolean')throw Error('observed rider attachment');
    if(!Number.isSafeInteger(v.observationTicks)||Math.abs(v.observationTicks-state.observationTicks)/state.clockFrequency>.05)throw Error('source observation clock');
    if(Math.hypot(...v.velocity)>100||Math.abs(Math.hypot(...v.forward)-1)>1e-4||Math.abs(Math.hypot(...v.up)-1)>1e-4||Math.abs(v.forward.reduce((n,x,i)=>n+x*v.up[i],0))>1e-4)throw Error('vehicle orientation/speed');
   }
   if(frame.vehicles.filter(v=>v.riderAttached===true).length>1)throw Error('one observed local rider');
   this.operatingEmission?.observe(frame);
   const previous=this.playout.lastState;
   const receivedAt=this.now();
   this.playout.add({type:'listener',state,receiptAgeMs:ageMs},this.pipeline.renderer.frame/FS,receivedAt);this.playout.delayTarget=this.controlDelayMs/1000;
   if(this.privatePowertrain){
    validatePowertrainMotion("listener camera",previous,state,state.clockFrequency);
    const oldVehicles=this.snapshots.at(-1)?.frame.vehicles;
    for(const vehicle of frame.vehicles)
     validatePowertrainMotion(`source ${vehicle.id}`,oldVehicles?.find(old=>old.id===vehicle.id&&sameVehicle01(old,vehicle)),vehicle,state.clockFrequency);
   }
   const time=this.playout.records.at(-1).time;
   if(this.privatePowertrain&&this.powertrainClock?.listenerGeneration!==state.generation){
    const receipt=this.playout.records.at(-1);
    // Map the original QPC-relative observation time to its monotonic
    // receipt clock once per camera generation. Keep the source ticks intact.
    this.powertrainClock={listenerGeneration:state.generation,mappedTime:time+receipt.receiptAgeMs/1000,nodeMs:receipt.hostMs};
   }
   // Vehicle observations retain their own identity/pose clock across a camera
   // cut. Only the opt-in policy keeps them; listener interpolation and spatial
   // Doppler history still have an explicit generation boundary.
   const sameRepresentation=previous&&state.clockFrequency===previous.clockFrequency&&state.coordinates===previous.coordinates&&state.units===previous.units&&state.listenerKind===previous.listenerKind;
   if(this.lastGeneration&&state.generation!==this.lastGeneration&&(this.continuityPolicy==='baseline'||!sameRepresentation))this.snapshots=[];
   const copy=structuredClone(frame),snapshot={time,frame:copy,wallExpires:validForMs===null?Infinity:receivedAt+validForMs,observationExpiresAt:receivedAt+250-ageMs,
    admittedFrame:this.pipeline.renderer.frame};
   if(this.privatePowertrain&&this.continuityPolicy==='camera-source-01'){
    const prior=this.snapshots.at(-1),old=prior?.frame.vehicles[0],car=copy.vehicles[0];
    const continuing=sameRepresentation&&prior&&receivedAt<prior.wallExpires&&
      prior.frame.listener.valid&&!prior.frame.listener.paused&&state.valid&&!state.paused&&
      old?.running&&car?.running&&old.id===car.id&&sameVehicle01(old,car)&&
      prior.frame.powertrainRevision===copy.powertrainRevision&&prior.frame.powertrainGate===copy.powertrainGate;
    if(!continuing)this.powertrainCameraCut=null;
    else if(state.generation!==this.lastGeneration){
     // Use the first genuinely arrived receiver and vehicle observation
     // immediately at a cut. While retrospective playout reaches it, retain
     // their exact sampled times, coordinates and original lease.
     const vehicleTime=time+(car.observationTicks-state.observationTicks)/state.clockFrequency;
     this.powertrainCameraCut={time,vehicleTime,listener:copy.listener,receivedAt,ageMs,
       expiresAt:Math.min(snapshot.wallExpires,receivedAt+250-ageMs)};
    }
   }
   if(this.catalogueFleet){
    const previousSnapshot=this.snapshots.at(-1);
    snapshot.vehiclesById=new Map();
    for(const v of copy.vehicles){
     const old=previousSnapshot?.vehiclesById.get(v.id);
     // A newly acquired vehicle may arrive late. A repeat or rollback of
     // already consumed source evidence cannot become a new acquisition.
     const trusted=old?.valid?old:this.snapshots.findLast(s=>s.vehiclesById.get(v.id)?.valid)?.vehiclesById.get(v.id);
     if(v.valid&&trusted&&(v.generation<trusted.generation||
       v.generation===trusted.generation&&v.observationTicks<=trusted.observationTicks))v.valid=false;
     const continuous=sameVehicle01(old,v)&&receivedAt<previousSnapshot.wallExpires&&receivedAt<old.sourceExpiresAt&&v.observationTicks>=old.observationTicks&&
      v.observationTicks-old.observationTicks<=state.clockFrequency/4;
     v.acquisition01=continuous?old.acquisition01:++this.fleetAcquisition;
     const sourceAgeMs=ageMs+(state.observationTicks-v.observationTicks)*1000/state.clockFrequency;
     // The accepted snapshot has an aggregate listener lease. Each source also
     // has its own absolute deadline in the producer's elapsed-time clock.
     v.sourceExpiresAt=receivedAt+250-sourceAgeMs;
     snapshot.vehiclesById.set(v.id,v);
    }
   }
   const priorFrame=this.snapshots.at(-1)?.frame;
   if(this.ownedX80&&priorFrame?.powertrainGate==='voice'&&
      (copy.powertrainGate!=='voice'||copy.powertrainRevision!==priorFrame.powertrainRevision))
    this.cancelX80Events();
   this.snapshots.push(snapshot);while(this.snapshots.length>64)this.snapshots.shift();
   this.lastFrame=state.sequence;this.lastGeneration=state.generation;this.stats.acceptedFrames++;this.tickInstalledScene01();
   if(this.staticSceneBinding?.mode==='installed-static-conditional-partial'){
    const reason=!state.valid||state.paused?'listener-unavailable':
     !this.installedReceiverCovered01(this.pipeline.simulation.scene,state.position)?'outside-active-workset':null;
    if(reason){
     const at=this.now();
     if(this.#installedSceneService01)this.#installedSceneService01.invalidateConsumer01(reason,at);
     else this.invalidateInstalledScene01(reason,at);
    }
   }
   for(const v of copy.vehicles)if(v.valid){this.stageCounters.validVehicleObservations++;if(v.running)this.stageCounters.runningVehicleObservations++;else this.lifecycle.observedNotRunning++;}
   this.sourcePreparation05?.observe(frame.vehicles.filter(v=>v.valid).map(stockSourceIdentity05));
   this.preparedNpcAdmission10?.observe();
  }catch(e){this.stats.rejectedFrames++;throw e;}
 }
 setSettings(s){
  if(!['auto','performance','balanced','quality','max'].includes(s.quality)||!['auto','cpu','gpu'].includes(s.acceleration)||typeof s.enabled!=='boolean'||!Number.isFinite(s.volume)||s.volume<0||s.volume>1||typeof s.reflections!=='boolean'||!['stock-fallback','experimental-additive'].includes(s.mode))throw Error('gameplay settings');
  const airflowEnabled=s.airflowEnabled??false,airflowLevel=s.airflowLevel??.35;
  if(this.authoredWheelRoute && airflowEnabled)throw Error('Authored wheel route reserves exterior channels with airflow off');
  if(this.authoredStockComponents && airflowEnabled)throw Error('Authored stock components reserve exterior channels with airflow off');
  if(typeof airflowEnabled!=='boolean'||!Number.isFinite(airflowLevel)||airflowLevel<0||airflowLevel>1)throw Error('bounded airflow settings');
  const eventPlayback=s.enabled&&s.mode==='experimental-additive'&&s.volume>0;
  if(this.x80ExhaustPops&&this.eventPlayback&&!eventPlayback)this.cancelX80Events();
  this.eventPlayback=eventPlayback;
  this.settings={...s,airflowEnabled,airflowLevel};this.quality.select(s.quality);this.updatePipelineQuality01();this.pipeline.setAcceleration(s.acceleration);
  this.pipeline.renderer.setOutputPreferences({richAudioEnabled:s.enabled&&s.mode==='experimental-additive',outputLevel:s.volume});
  this.updateInstalledConsumerWorkload01();
 }
 cancelX80Events(){
  for(const slot of this.slots)if(slot.source?.events){
   slot.source.events.cancel();
   this.pipeline.renderer.discardSourcePcm('stock:slot'+slot.index+':exhaust');
  }
 }
 // Only the existing validated observed-geometry adapter can produce this scene.
 setQualifiedScene(scene,expiresAt){
  if(!validated.scene(scene)||scene.observationModel?.kind!=='conditional-observed-model'||scene.observationModel.mode!=='live-snapshot'||scene.tile.session!==this.session||!Number.isFinite(expiresAt)||expiresAt<=this.now()||expiresAt-this.now()>1000)throw Error('fresh qualified observed scene required');
  this.#installedSceneService01?.invalidateConsumer01('observed-scene-takes-precedence',this.now());
  this.pipeline.replaceScene(scene);this.sceneExpiry=expiresAt;this.stats.geometryUpdates++;
  this.staticSceneBinding=null;
 }
 // Static installed collision is a separately labelled conditional model.
 // It is never promoted to a fresh observation of doors/interiors/activation.
 bindInstalledSceneService01(service){
  if(this.#installedSceneService01||this.#installedSceneStopped01||!service||!['bindConsumer01','evaluateConsumerCandidate01','recordConsumerOutcome01','discardConsumerCandidate01','tickConsumer01','beginStop01'].every(k=>typeof service[k]==='function'))throw Error('One production installed scene service required');
  this.#installedSceneService01=service;service.bindConsumer01(this);this.updateInstalledConsumerWorkload01();return this;
 }
 detachInstalledSceneService01(service,reason){
  if(this.#installedSceneService01!==service||this.#installedSceneStopped01||this.installedRenderPreparing01)
   throw Error('Installed scene service can only detach between renders');
  service.beginStop01(this.now(),reason);
  this.#installedSceneService01=null;
  this.installedConsumerWorkloadKey01=null;
 }
 updateInstalledConsumerWorkload01(){
  if(!this.#installedSceneService01)return;
  const settings=this.settings,key=[settings.quality,this.quality.active,settings.acceleration,this.pipeline.backend.active,settings.reflections,settings.mode,this.telemetry?.enabled===true].join(':');
  if(key!==this.installedConsumerWorkloadKey01){this.installedConsumerWorkloadKey01=key;this.#installedSceneService01.updateConsumerWorkload01?.(key,this.now());}
 }
 installedReceiverCovered01(scene,position){
  const workset=scene.observationModel?.workset;
  if(workset?.regions01)return workset.regions01.some(region=>region.kind==='receiver'&&inBox(position,region.bounds));
  const radius=workset?.activeRadius,anchor=scene.tile.listenerAnchor;
  return inBox(position,scene.tile.bounds)&&Number.isFinite(radius)&&position.every((v,i)=>Math.abs(v-anchor[i])<=radius);
 }
 stockEmitterPosition01(vehicle,role,model,component){
  // These authored finite components use the body pose while their native
  // emitter positions remain unverified.
  if(component==='pedal'||component==='electric-start')return vehicle.position.slice();
  if(role==='aero')return vehicle.position.map((x,i)=>x+vehicle.up[i]*.7);
  const placement=this.profiles?.emitters?.[model],engine=role==='engine';
  const offset=engine?(placement?.engineOffset??.35):(placement?.exhaustOffset??-.75);
  return vehicle.position.map((x,i)=>x+vehicle.forward[i]*offset+vehicle.up[i]*(engine?.65:.3));
 }
 installedCurrentSourcePositions01(frame,sourceLayout=null,{sourceAwareWorkset01=false}={}){
  const latest=this.snapshots.at(-1);
  const vehicles=this.catalogueFleet?(latest?.frame.listener.sequence===frame.listener.sequence?latest.frame.vehicles:[]):frame.vehicles;
  const bindAuthority=sourceAwareWorkset01&&this.catalogueFleet;
  const at=bindAuthority?this.now():0;
  const sourceExpiry=v=>Math.min(latest.wallExpires,latest.observationExpiresAt,v.sourceExpiresAt);
  if(bindAuthority&&(!latest?.frame.listener.valid||latest.frame.listener.paused||at>=Math.min(latest.wallExpires,latest.observationExpiresAt)))return [];
  const receiver=frame.listener.position;
  const anchorReach=sourceAwareWorkset01?installedSourceAwareLimits01.reach:128;
  const inAnchorReach=position=>position.every((x,i)=>Math.abs(x-receiver[i])<=anchorReach);
  const candidates=vehicles.filter(v=>v.valid&&(sourceAwareWorkset01?
   distance(v.position,receiver)<=installedSourceAwareLimits01.centerReach:inAnchorReach(v.position)));
  const selected=this.catalogueFleet?candidates.flatMap(v=>{
   if(bindAuthority&&at>=sourceExpiry(v))return [];
   const item=this.vehicleCandidate01(v,frame.listener,true,this.registry.resolve(v.model,v.context));
   if(bindAuthority&&item&&!this.installedSourceReady01(item))return [];
   return item?[item]:[];
  }).sort((a,b)=>b.score-a.score).slice(0,this.voiceLimit).map(item=>item.v):candidates.slice(0,2);
  return selected.flatMap(v=>{
   const authority01=bindAuthority?Object.freeze({id:v.id,ticks:v.observationTicks,expiresAt:sourceExpiry(v)}):null;
   const model=this.profiles?.emitters?this.registry.resolve(v.model,v.context).bank?.model:undefined;
   const roles=this.settings.airflowEnabled&&v.model===0xf9300cc5?['engine','exhaust','aero']:['engine','exhaust'];
   return roles.flatMap(role=>{
    const position=this.stockEmitterPosition01(v,role,model);
    if(!inAnchorReach(position))return [];
    sourceLayout?.push({vehicle:voiceIdentity01(v),role,moving:v.velocity.some(component=>component!==0),...(authority01?{authority01}:{})});
    return [position];
   });
  });
 }
 installedSourceReady01({v,resolved,identity}){
  const bank=resolved.bank,residency=this.npcBankResidency10;
  if(residency?.tracksBank(bank)&&!residency.supportsBank(bank))return false;
  const pool=this.npcBlockWorker?.bankPool?this.npcBlockWorker:null;
  const pooled=pool?.supportsBank(bank);
  if(pool&&v.context==='npc'&&!this.preparedFleetBanks10?.has(bank)&&!pooled&&!residency?.tracksBank(bank))return false;
  const prior=this.slots.find(s=>s.identity===identity);
  if(pooled&&!prior&&pool.availableVoices(bank)===0)return false;
  if(!this.preparedFleetVoices10)return true;
  if(this.preparedFallback10&&!this.preparedFallback10(v,identity))return false;
  if(pooled)return true;
  const ready=this.preparedNpcAdmission10?.entry;
  if(prior&&!prior.source?.detachedNpc)return true;
  const options=this.stockSourceOptions01(bank,v.model,v.context);
  if(ready?.identity===identity&&ready.ready&&!ready.withdrawn&&!ready.worker.fault&&(!ready.claimed||prior)&&!options.exhaustEvents)return true;
  if(prior)return false;
  const key=stockStartupKey(this.catalogueFleet,bank,v.model,v.context,options),binding=this.preparedFleetVoices10.get(key);
  const source=binding?.spares?binding.spares[0]:binding?.source;
  return (binding?.model===v.model||key===bank)&&binding?.context===v.context&&source?.vehicle===bank&&source.frame===0&&source.stats.frames===0;
 }
 installedSourceAuthorityCurrent01({vehicle,authority01},at,{requireOriginal=true}={}){
  if(!authority01)return true;
  if(requireOriginal&&at>=authority01.expiresAt)return false;
  const latest=this.snapshots.at(-1),v=latest?.vehiclesById?.get(authority01.id);
  if(!latest?.frame.listener.valid||latest.frame.listener.paused||!v?.valid||at>=Math.min(latest.wallExpires,latest.observationExpiresAt,v.sourceExpiresAt)||
    v.observationTicks<authority01.ticks||voiceIdentity01(v)!==vehicle)return false;
  const resolved=this.registry.resolve(v.model,v.context);
  return resolved.status==='available'&&this.installedSourceReady01({v,resolved,identity:vehicle});
 }
 installedScopeCovered01(scope,scene){
  const v=this.snapshots.at(-1)?.vehiclesById?.get(scope.authority01?.id);
  if(!v)return false;
  const model=this.profiles?.emitters?this.registry.resolve(v.model,v.context).bank?.model:undefined;
  const position=this.stockEmitterPosition01(v,scope.role,model);
  return scene.observationModel.workset.regions01.some(region=>scope.regionIds.includes(region.id)&&inBox(position,region.bounds));
 }
 recordInstalledSceneDiagnostic01(record){
  const recent=this.installedSceneDiagnostics01.recent;recent.push(record);if(recent.length>64)recent.shift();
  this.onInstalledSceneDiagnostic01?.(record);
 }
 discardInstalledCandidate01(pending,reason,at=this.now()){
  const postStop=this.#installedSceneStopped01||this.#installedSceneService01?.readinessSnapshot01().stopIntentAt!=null;
  this.#installedSceneService01?.discardConsumerCandidate01(pending.originalReceipt,at,reason);
  this.installedSceneDiagnostics01.discardedBeforeApplication++;if(postStop)this.installedSceneDiagnostics01.postStopDiscarded++;
  this.recordInstalledSceneDiagnostic01({requestId:pending.receipt.requestId??null,generation:pending.receipt.generation,requestedAt:pending.receipt.requestedAt??null,expiresAt:pending.receipt.expiresAt,queuedAt:pending.queuedAt,discardedAt:at,completedAt:at,applicationAt:null,accepted:false,applied:false,withheld:false,postStop,reason,staticPathPreparation01:pending.staticPathPreparation01});
 }
 invalidateInstalledScene01(reason,at=this.now()){
  const expired=reason==='scene-expired'||reason==='active-scene-expired';
  if(this.pendingInstalledStaticScene01&&!expired){
   const pending=this.pendingInstalledStaticScene01;this.pendingInstalledStaticScene01=null;this.discardInstalledCandidate01(pending,reason,at);
  }
  if(this.staticSceneBinding?.mode!=='installed-static-conditional-partial'&&!this.installedFallbackPending01)return;
  if(expired)this.installedSceneDiagnostics01.continuityFailures++;
  this.staticSceneBinding=null;this.sceneExpiry=-Infinity;
  if(this.installedRenderPreparing01){this.installedFallbackPending01={reason,at};return;}
  if(this.pipeline.simulation.scene!==this.direct){this.pipeline.replaceScene(this.direct);this.stats.geometryFallbacks++;}this.installedFallbackPending01=null;
 }
 tickInstalledScene01(at=this.now()){
  const state=this.#installedSceneService01?.tickConsumer01(at,{generation:this.lastGeneration||undefined});
  // The bound service owns managed invalidation and calls this consumer once.
  if(this.staticSceneBinding?.mode==='installed-static-conditional-partial'&&at>=this.sceneExpiry)this.invalidateInstalledScene01('scene-expired',at);
  const latest=this.snapshots.at(-1);
  if(this.staticSceneBinding?.mode==='installed-static-conditional-partial'&&latest&&
     at>=Math.min(latest.wallExpires,latest.observationExpiresAt)){
   if(this.#installedSceneService01)this.#installedSceneService01.invalidateConsumer01('listener-observation-expired',at);
   else this.invalidateInstalledScene01('listener-observation-expired',at);
  }
  if(this.installedFallbackPending01&&!this.installedRenderPreparing01){if(this.pipeline.simulation.scene!==this.direct){this.pipeline.replaceScene(this.direct);this.stats.geometryFallbacks++;}this.installedFallbackPending01=null;}
  return state;
 }
 beginStopInstalledScene01(at=this.now(),reason='stop-intent'){
  if(this.#installedSceneStopped01)return this.#installedStopAt01;
  // Observe a lease already lost at this exact boundary before stopping can
  // clear its binding. Cleanup cannot erase a pre-stop continuity failure.
  this.tickInstalledScene01(at);
  this.#installedSceneStopped01=true;this.#installedStopAt01=at;this.installedSceneDiagnostics01.stopAt=at;this.#installedSceneService01?.beginStop01(at,reason);this.invalidateInstalledScene01(reason,at);return at;
 }
 setInstalledStaticScene01(scene,{expiresAt,preparedCandidatePaths01=null,staticPathPreparation01=null}={}){
  if(this.#installedSceneStopped01)return false;
  if(this.#installedSceneService01&&this.#installedApplicationPermit01!==scene)throw Error('Production installed mutation requires the consumer readiness gate');
  if(!validated.scene(scene)||!isInstalledStaticScene01(scene))throw Error('Branded installed static scene required');
  const metadata=installedStaticSceneMetadata01(scene),at=this.now();
  if(metadata.session!==this.session||metadata.installedWorldVerified!==false||metadata.runtimeActivationVerified!==false||
   metadata.coverage!=='partial'||!Number.isFinite(expiresAt)||expiresAt<=at||expiresAt-at>1000||
   scene.observationModel?.kind!=='conditional-installed-static-model'||
   JSON.stringify(scene.config.airDbPerMetre)!==JSON.stringify(this.direct.config.airDbPerMetre))throw Error('Conditional installed world binding or freshness');
  const used=this.pipeline.replaceScene(scene,{preparedCandidates01:preparedCandidatePaths01});
  if(staticPathPreparation01){
   staticPathPreparation01.used=used===true;
   staticPathPreparation01.rebuilt=used===false;
  }
  this.staticSceneBinding=Object.freeze({...metadata,mode:'installed-static-conditional-partial'});
  // Replacement may prepare indexes. Its cost belongs inside the original
  // observation lease, including the final consumer boundary.
  const acceptedAt=this.now();
  if(acceptedAt>=expiresAt){this.pipeline.replaceScene(this.direct);this.staticSceneBinding=null;this.sceneExpiry=-Infinity;this.stats.geometryFallbacks++;return false;}
  this.sceneExpiry=expiresAt;this.geometryAnchor={at:acceptedAt,observationMs:scene.tile.validUntil-(expiresAt-acceptedAt)};this.stats.geometryUpdates++;return true;
 }
 queueInstalledStaticScene01(scene,receipt,{prepareStaticPaths01=null}={}){
  if(!isInstalledStaticScene01(scene)||!receipt||!Number.isFinite(receipt.expiresAt)||!Number.isSafeInteger(receipt.generation))throw Error('Bounded prepared installed scene publication');
  if(this.#installedSceneStopped01){this.installedSceneDiagnostics01.postStopDiscarded++;this.recordInstalledSceneDiagnostic01({requestId:receipt.requestId??null,generation:receipt.generation,completedAt:this.now(),accepted:false,postStop:true,reason:'stopped-before-queue'});return false;}
  const metadata=installedStaticSceneMetadata01(scene);
  if(this.#installedSceneService01&&(!Number.isFinite(receipt.requestedAt)||receipt.expiresAt!==receipt.requestedAt+receipt.durationMs||receipt.durationMs!==metadata.durationMs||receipt.geometryTimeMs!==metadata.geometryTimeMs||scene.tile.createdAt!==receipt.geometryTimeMs||scene.tile.validUntil!==receipt.geometryTimeMs+receipt.durationMs))throw Error('Original installed observation headers required');
  // Coalesce control publications; this is never a PCM/observation queue.
  const d=this.installedSceneDiagnostics01;d.queued++;if(this.pendingInstalledStaticScene01){const discarded=this.pendingInstalledStaticScene01;this.pendingInstalledStaticScene01=null;d.coalesced++;this.discardInstalledCandidate01(discarded,'coalesced-before-application');}
  const queuedAt=this.now(),pending={scene,receipt:Object.freeze({...receipt}),originalReceipt:receipt,queuedAt};
  this.pendingInstalledStaticScene01=pending;
  if(prepareStaticPaths01!==null){
   const current=receipt.generation===this.lastGeneration&&queuedAt<receipt.expiresAt&&metadata.activeSurfaces>0;
   const canPrepare=prepareStaticPaths01&&current&&!this.installedRenderPreparing01;
   const state=canPrepare?'prepared':!current?'stale-or-empty':'producer-busy-or-credited';
   const timing=pending.staticPathPreparation01={state,used:false,rebuilt:false};
   if(canPrepare){
    timing.beganAtNodeMs=performance.now();
    pending.preparedCandidatePaths01=this.pipeline.simulation.prepareInstalledSceneCandidates01(scene);
    timing.completedAtNodeMs=performance.now();
    timing.elapsedMs=timing.completedAtNodeMs-timing.beganAtNodeMs;
    timing.candidates=pending.preparedCandidatePaths01.candidateCount;
   }
  }
  return true;
 }
 // Separate qualification for original authored static fixtures. Its finite
 // experiment horizon is never represented as a fresh live observation lease.
 setQualifiedStaticScene(scene,{worldDigest,generation}={}){
  if(!validated.scene(scene)||!isQualifiedStaticScene(scene))throw Error('Qualified static fixture scene required');
  const metadata=staticSceneMetadata(scene);
  if(metadata.session!==this.session||metadata.worldDigest!==worldDigest||metadata.generation!==generation||metadata.authority!=='authored-fixture-only'||metadata.mode!=='offline-static-fixture')throw Error('Static world identity/generation mismatch');
  const at=this.now();this.pipeline.replaceScene(scene);this.staticSceneBinding=metadata;this.sceneExpiry=at+metadata.durationMs;
  this.geometryAnchor={at,observationMs:metadata.geometryTimeOriginMs};this.stats.geometryUpdates++;
 }
 // Explicit offline resource-format integration only. No ordinary gameplay
 // caller invokes this; native event acquisition/ownership remain disabled.
 setPreparedResourceScene03(scene,{worldDigest,generation}={}){
  if(!validated.scene(scene)||!isSceneUnion03(scene))throw Error('Branded prepared resource scene required');
  const metadata=sceneUnionMetadata03(scene),durationMs=metadata.validUntil-metadata.geometryTimeMs;
  if(metadata.session!==this.session||metadata.worldDigest!==worldDigest||metadata.generation!==generation||
   metadata.authority!=='original-parser-resource-fixture'||metadata.installedWorldVerified!==false||
   !Number.isFinite(durationMs)||durationMs<=0||durationMs>60000||
   JSON.stringify(scene.config.airDbPerMetre)!==JSON.stringify(this.direct.config.airDbPerMetre))throw Error('Resource scene identity, horizon or existing distance presentation mismatch');
  const previous=this.pipeline.simulation.scene;
  const preserveIdenticalReflectors=previous?.tile?.coverage==='complete-synthetic'&&scene.tile.coverage==='complete-synthetic'&&
   previous.tile.missingRegions.length===0&&scene.tile.missingRegions.length===0&&!previous.observationModel&&!scene.observationModel&&
   JSON.stringify(previous.tile.surfaces)===JSON.stringify(scene.tile.surfaces)&&JSON.stringify(previous.materials)===JSON.stringify(scene.materials)&&
   JSON.stringify(previous.config)===JSON.stringify(scene.config)&&previous.coordinateSpace===scene.coordinateSpace;
  const at=this.now();this.pipeline.replaceScene(scene,{preserveIdenticalReflectors:!!preserveIdenticalReflectors});
  this.staticSceneBinding=Object.freeze({...metadata,mode:'offline-resource-subset',durationMs,geometryTimeOriginMs:metadata.geometryTimeMs});
  this.sceneExpiry=at+durationMs;this.geometryAnchor={at,observationMs:metadata.geometryTimeMs};this.stats.geometryUpdates++;
 }
 clearPreparedResourceScene03(binding={}){
  if(this.staticSceneBinding?.mode!=='offline-resource-subset')throw Error('Exact prepared resource scene required');
  this.clearQualifiedStaticScene(binding);
 }
 clearQualifiedStaticScene({worldDigest,generation}={}){
  if(!this.staticSceneBinding||this.staticSceneBinding.worldDigest!==worldDigest||this.staticSceneBinding.generation!==generation)throw Error('Exact static world invalidation identity required');
  this.pipeline.replaceScene(this.direct);this.staticSceneBinding=null;this.sceneExpiry=-Infinity;this.stats.geometryFallbacks++;
 }
 filter(control,renderer){
  let paths=[];
  if(control.paths.length){
   // Complementary bands have nonincreasing passive coefficients: their sum is
   // a convex combination of original PCM and its stable lowpass histories.
   // Reserve absolute pressure bounds for old release paths before new paths.
   const weights=s=>.98*s.pressureGain*.175;
   const occupied=new Map();let localPeak=0;if(this.settings.airflowEnabled)for(const channel of this.localAirflow)for(const x of channel)localPeak=Math.max(localPeak,Math.abs(x));let total=localPeak*.175;
   const indices=renderer.activeSlotIndices,count=indices?renderer.activeSlotCount:renderer.slots.length;
   for(let index=0;index<count;index++){
    const slot=renderer.slots[indices?indices[index]:index];
    // A path can finish releasing during PCM after the index was built.
    if(!slot.active)continue;
    const bound=Math.max(slot.gain[0],slot.releaseLeft?0:slot.target[0])*weights(slot.source);
    occupied.set(slot.id,bound);total+=bound;
   }
   let calibrated;
   for(const s of this.slots)if(s.source?.batiExhaustDemand!==undefined)
    (calibrated??=new Map()).set('stock:slot'+s.index+':exhaust',s.source);
   const directDistances=calibrated&&new Map(control.paths.filter(p=>p.order===0&&!p.inFlight).map(p=>[p.sourceId,p.distance]));
   if (calibrated && this.sample?.state) for (const slot of this.slots) {
    const id = 'stock:slot'+slot.index+':exhaust';
    if (slot.source?.roadMix && slot.vehicle && !directDistances.has(id)) {
     const emitter = this.stockEmitterPosition01(slot.vehicle,'exhaust',slot.source.vehicle.model);
     directDistances.set(id,distance(emitter,this.sample.state.position));
    }
   }
   let floor;
   const offered=calibrated?control.paths.map(p=>{
    // Keep the existing passive tap bound at very close camera distances.
    // One multiplier keeps the path's spectral balance and direction intact.
    const source=p.inFlight?null:calibrated.get(p.sourceId);
    if(!source)return p;
    const distance=directDistances.get(p.sourceId)??0;
    const pressure=batiExhaustPathGain(distance,source.batiExhaustDemand,source.batiVoicing);
    const gain=Math.min(pressure,1/(p.scatterReferenceBand??p.bands[0]));
    const result={...p,bands:p.bands.map(b=>Math.min(1,b*gain))};
    if (source.roadMix) {
     (floor??=new Map()).set(result,Math.min(result.bands[0],p.bands[0]));
    }
    return result;
   }):[...control.paths];
   if(floor)paths=admitRoadExhaust(offered,floor,occupied,p=>weights(renderer.sources.get(p.sourceId)),total,localPeak*.175,this.stats);
   if(!floor)for(const p of offered.sort(this.pipeline.simulation.stats.inFlightActive?
    (a,b)=>Number(!!a.inFlight)-Number(!!b.inFlight)||a.order-b.order||b.bands[0]-a.bands[0]:
    (a,b)=>a.order-b.order||b.bands[0]-a.bands[0])){
    const bound=p.bands[0]*weights(renderer.sources.get(p.sourceId)),extra=Math.max(0,bound-(occupied.get(p.id)??0));
    if(total+extra>.95){this.stats.headroomPathsOmitted++;continue;}total+=extra;paths.push(p);
   }
  }
  let result={...control,paths,geometry:{...control.geometry,presentationAxes:[[1,0,0],[0,1,0],[0,0,1]],presentationScale:1,mappedListener:{position:this.sample?.state?.position??[0,0,0]}}};
  if(this.sample?.state)result=this.playout.presentation(result,this.sample,renderer.frame/FS,this.now()).control;
  return result;
 }
 controlTime(renderTime,nodeMs){
  // WASAPI stop/reset/prime emits silence without consuming renderer PCM.
  // Keep the private selection clock following elapsed time through that gap.
  const clock=this.powertrainClock;
  return clock?clock.mappedTime+(nodeMs-clock.nodeMs)/1000:renderTime;
 }
 capPowertrainTarget(time, vehicle=false){
  const latest=this.snapshots.at(-1);
  if(!latest)return time;
  // Preserve both raw observation clocks. The vehicle acquisition can
  // follow the camera acquisition in the same callback. Cap each query at
  // its own arrived observation without changing either lease.
  const listener=latest.frame.listener;
  const car=vehicle?latest.frame.vehicles[0]:null;
  const offset=car?(car.observationTicks-listener.observationTicks)/listener.clockFrequency:0;
  return Math.min(time,latest.time+offset);
 }
 vehiclesAt(time){
  const now=this.now(),latest=this.snapshots.at(-1),stale=this.staleContributors;
  if(!latest)return [];
  if(now>=latest.wallExpires){
   if(stale)for(const v of latest.frame.vehicles)if(v.valid)stale.frameLease++;
   return [];
  }
  let a=null,b=null;for(const s of this.snapshots){if(s.time<=time)a=s;else{b=s;break;}}
  if(!a||time-a.time>.25||!a.frame.listener.valid||a.frame.listener.paused)return [];
  const result=[];for(const identity of latest.frame.vehicles){if(!identity.valid)continue;
   let left=null,right=null,previous=null;
   if(this.catalogueFleet){
    if(now>=identity.sourceExpiresAt){stale.latestVehicle++;continue;}
    // Search only this contiguous acquisition. An invalid or absent sample
    // closes its history even when a later sender reuses the same identity.
    for(let i=this.snapshots.length-1;i>=0;i--){
     const snapshot=this.snapshots[i],v=snapshot.vehiclesById.get(identity.id);
     if(!v?.valid||v.acquisition01!==identity.acquisition01)break;
     const at=snapshot.time+(v.observationTicks-snapshot.frame.listener.observationTicks)/snapshot.frame.listener.clockFrequency;
     if(at<=time){left={time:at,v,sequence:snapshot.frame.listener.sequence,snapshot};break;}
     right={time:at,v,sequence:snapshot.frame.listener.sequence,snapshot};
    }
   }else for(const snapshot of this.snapshots){const v=snapshot.frame.vehicles.find(v=>v.id===identity.id&&v.generation===identity.generation&&v.model===identity.model&&v.context===identity.context&&v.valid);if(!v)continue;
    const at=snapshot.time+(v.observationTicks-snapshot.frame.listener.observationTicks)/snapshot.frame.listener.clockFrequency;
    if(at<=time){previous=left;left={time:at,v,sequence:snapshot.frame.listener.sequence,snapshot};}else{right={time:at,v,sequence:snapshot.frame.listener.sequence,snapshot};break;}}
   if(!left)continue;const old=left.v,next=right?.v;a={time:left.time};b=right;
   if(stale){
    if(now>=old.sourceExpiresAt){stale.leftBracket++;continue;}
    if(next&&now>=next.sourceExpiresAt){stale.rightBracket++;continue;}
   }
   if(b&&!next)continue;
   const dt=next?b.time-a.time:0,u=dt>0?(time-a.time)/dt:0;
   if(next&&(dt>.25||distance(old.position,next.position)/dt>100))continue;
   if(!next&&time-a.time>.05)continue;
   const position=next?mix(old.position,next.position,u):old.position.map((x,i)=>x+old.velocity[i]*(time-a.time));
   const forward=next?unit(mix(old.forward,next.forward,u)):old.forward,up0=next?mix(old.up,next.up,u):old.up,dot=up0.reduce((n,x,i)=>n+x*forward[i],0),up=unit(up0.map((x,i)=>x-dot*forward[i]));
   if(this.captureTiming)this.latencyBrackets.push({id:old.id,generation:old.generation,leftSequence:left.sequence,rightSequence:right?.sequence??null,
    leftObservationTicks:old.observationTicks,rightObservationTicks:next?.observationTicks??null,clockFrequency:this.snapshots.at(-1).frame.listener.clockFrequency,
    observationClockDomain:'host-Stopwatch-QPC',observationBasis:'gameplay-vehicle-pose; native operating interval remains in journal',
    interpolation:next?u:null,operatingPoint:next?old.operatingPoint+(next.operatingPoint-old.operatingPoint)*u:old.operatingPoint});
   result.push({...old,...(this.npcBlockWorker?{mixExpiresAt:Math.min(latest.wallExpires,identity.sourceExpiresAt,old.sourceExpiresAt,next?.sourceExpiresAt??Infinity)}:{}),position,forward,up,velocity:next?mix(old.velocity,next.velocity,u):old.velocity,
    operatingPoint:next?old.operatingPoint+(next.operatingPoint-old.operatingPoint)*u:old.operatingPoint,
    running:this.continuityPolicy==='camera-source-01'?old.running:old.running&&(!next||next.running),lift:next?next.operatingPoint<old.operatingPoint-.002:false,
    riderAttached:old.riderAttached===true&&(!next||next.riderAttached===true),riderViewAttached:old.riderViewAttached===true&&(!next||next.riderViewAttached===true)});
   if(old.model===stockX80Model&&(this.x80ExhaustPops||this.x80SourceQuality==='bandlimited'&&old.context==='player')){
    const selected=result.at(-1);
    selected.x80SpeedTrend=x80SpeedTrend(left,right,now,this.catalogueFleet,this.ownedX80);
    // The private presentation clock stops at the newest arrived vehicle
    // sample. Use its measured previous bracket when there is no future
    // observation. Both samples must remain fresh in the same voice revision.
    if(this.ownedX80&&!right&&previous){
     selected.x80SpeedTrend=x80SpeedTrend(previous,left,now,false,true);
     if(selected.x80SpeedTrend!==undefined)selected.lift=old.operatingPoint<previous.v.operatingPoint-.002;
    }
   }
   const witness=this.pipeline.renderer.pcmWitness;
   if(witness?.controlDeadline){
    const observed=result.at(-1);
    observed.clockedDryDeadlineQpc=witness.controlDeadline(this.snapshots,left.sequence,right?.sequence,old.observationTicks);
    if(this.catalogueFleet){
     observed.clockedSelectionAgeMs=250-(old.sourceExpiresAt-now);
     observed.clockedSelectionMarginMs=Math.min(latest.wallExpires,identity.sourceExpiresAt,old.sourceExpiresAt,next?.sourceExpiresAt??Infinity)-now;
    }
   }
  }return result;
 }
 vehicleCandidate01(v,listener,listenerQualified,resolved){
  if(resolved.status!=='available')return null;
  if(this.preparedFleetBanks10&&!this.preparedFleetBanks10.has(resolved.bank)&&
     !this.preparedNpcAdmission10?.supports(v,resolved.bank)&&!this.npcBankResidency10?.tracksBank(resolved.bank)&&
     !this.playerBankResidency10?.tracksBank(resolved.bank))return null;
  const identity=voiceIdentity01(v);
  const prior=this.slots.some(s=>s.identity===identity);
  if(!listenerQualified&&!prior)return null;
  // An indexed bank's observed distance and running state rank waiting
  // demands only. Playback ranking uses the owning worker's verified PCM.
  const energy=this.npcBankResidency10?.tracksBank(resolved.bank)?
   this.npcBankResidency10.exhaustPeak(resolved.bank)??1:
   Math.max(...Object.values(resolved.bank.layers.exhaust).map(a=>{
    if(a.nativePeak!==undefined)return a.nativePeak;
    if(!this.playerBankResidency10?.tracksBank(resolved.bank))return 0;
    const peak=a.metrics?.Peak;
    return Number.isFinite(peak)&&peak>=0&&peak<=1?peak:1;
   }));
  const score=(v.running?1:.01)*energy/Math.max(1,distance(v.position,listener.position))*(prior?1.5:1);
  return {v,resolved,score,identity};
 }
 // The normal render calls this at its existing block boundary, after the
 // previous asynchronous block has completed. Offline readiness qualification
 // can exercise this same consumer without synthesizing or submitting PCM.
 applyPendingInstalledStaticScene01(){
  this.tickInstalledScene01();
  const pendingScene=this.pendingInstalledStaticScene01;this.pendingInstalledStaticScene01=null;
  if(!pendingScene)return false;
  const start=performance.now(),at=this.now(),d=this.installedSceneDiagnostics01;
  d.candidates++;
  let reason=this.#installedSceneStopped01?'stopped-before-application':pendingScene.receipt.expiresAt<=at?'expired-before-application':pendingScene.receipt.generation!==this.lastGeneration?'source-generation-changed':
    this.pipeline.simulation.scene.observationModel?.kind==='conditional-observed-model'&&this.sceneExpiry>at?'observed-scene-retained':null;
  let soundMapMilliseconds=0,replacementMilliseconds=0,accepted=false,withheld=false,decision=null,validationCompleted=false,withheldSourceEmittersAtApplication01=0;const wasActive=this.staticSceneBinding?.mode==='installed-static-conditional-partial';
  const latest=this.snapshots.at(-1),currentFrame=latest?.frame;
  if(!reason&&(!currentFrame?.listener.valid||currentFrame.listener.paused)){reason='listener-unavailable';withheld=true;}
  if(!reason&&at>=Math.min(latest.wallExpires,latest.observationExpiresAt)){reason='listener-observation-expired';withheld=true;}
  if(!reason&&!this.installedReceiverCovered01(pendingScene.scene,currentFrame.listener.position)){reason='outside-candidate-workset';withheld=true;}
  const originalScene=pendingScene.scene;
  const scene=reason?originalScene:restrictInstalledSourceScopes01(originalScene,scope=>this.installedSourceAuthorityCurrent01(scope,at));
  if(scene!==originalScene)withheldSourceEmittersAtApplication01=originalScene.observationModel.workset.emitterScopes01.length-scene.observationModel.workset.emitterScopes01.length;
  if(!reason&&(withheldSourceEmittersAtApplication01||pendingScene.receipt.lifecycle01?.withheldSourceEmittersAtDispatch01>0)){
   const active=this.pipeline.simulation.scene,scopes=scene.observationModel.workset.emitterScopes01;
   if(wasActive&&this.pipeline.simulation.stats.inFlightActive){reason='stale-source-in-flight-scene-retained';withheld=true;}
   else if(withheldSourceEmittersAtApplication01&&pendingScene.receipt.preparedSoundMapGeometry){reason='stale-source-soundmap-binding';withheld=true;}
   else if(wasActive&&active.observationModel.workset?.emitterScopes01?.some(scope=>scope.authority01&&
    this.installedSourceAuthorityCurrent01(scope,at,{requireOriginal:false})&&this.installedScopeCovered01(scope,active)&&
    !scopes.some(next=>next.vehicle===scope.vehicle&&next.role===scope.role&&this.installedScopeCovered01(next,scene)))){
    reason='stale-source-would-displace-current-coverage';withheld=true;
   }
  }
  if(!reason){
   const {receipt}=pendingScene;
   decision=this.#installedSceneService01?.evaluateConsumerCandidate01(pendingScene.originalReceipt,at)??{permitted:true,reason:null};
   if(this.#installedSceneService01&&(typeof receipt.prepareSoundMapGeometry01!=='boolean'||receipt.prepareSoundMapGeometry01!==!!receipt.preparedSoundMapGeometry))throw Error('Original requested SoundMap preparation/body required');
   // No scene/epoch mutation can occur while the previous block awaits its
   // asynchronous visibility result. Validation and admission costs remain
   // included in this block's measured complete processing duration.
   const soundMapAt=performance.now();if(receipt.preparedSoundMapGeometry)registerPreparedSoundMapGeometry01(scene,receipt.preparedSoundMapGeometry,{requestId:receipt.requestId,bindingEpoch:receipt.bindingEpoch,packetDigest:receipt.packetDigest,catalogSHA256:receipt.catalogSHA256});soundMapMilliseconds=performance.now()-soundMapAt;validationCompleted=true;
   const replaceAt=performance.now(),replacementWallAt=this.now();
   if(receipt.expiresAt<=replacementWallAt)reason='expired-after-soundmap';
   else if(scene.observationModel.workset?.emitterScopes01?.some(scope=>!this.installedSourceAuthorityCurrent01(scope,replacementWallAt))){reason='source-authority-changed-after-soundmap';withheld=true;}
   else{decision=this.#installedSceneService01?.evaluateConsumerCandidate01(pendingScene.originalReceipt,replacementWallAt)??decision;if(!decision.permitted){reason=decision.reason;withheld=true;}else{this.#installedApplicationPermit01=scene;try{accepted=this.setInstalledStaticScene01(scene,{expiresAt:receipt.expiresAt,preparedCandidatePaths01:pendingScene.preparedCandidatePaths01,staticPathPreparation01:pendingScene.staticPathPreparation01});}finally{this.#installedApplicationPermit01=null;}if(!accepted)reason='expired-after-replacement';}}
   replacementMilliseconds=performance.now()-replaceAt;
  }
  const completedAt=this.now(),applicationMilliseconds=performance.now()-start;
  if(accepted&&(completedAt>=pendingScene.receipt.expiresAt||this.#installedSceneStopped01||this.#installedSceneService01&&applicationMilliseconds>BLOCK/FS*1000)){this.invalidateInstalledScene01('invalidated-during-application',completedAt);accepted=false;reason=this.#installedSceneStopped01?'stopped-during-application':completedAt>=pendingScene.receipt.expiresAt?'expired-after-application':'consumer-application-budget-overrun';}
  const record={requestId:pendingScene.receipt.requestId??null,generation:pendingScene.receipt.generation,requestedAt:pendingScene.receipt.requestedAt??null,expiresAt:pendingScene.receipt.expiresAt,queuedAt:pendingScene.queuedAt,applicationAt:at,completedAt,queueMilliseconds:at-pendingScene.queuedAt,soundMapMilliseconds,replacementMilliseconds,applicationMilliseconds,validationCompleted,accepted,applied:accepted,withheld,reason,withheldSourceEmittersAtApplication01,remainingAtApplicationMilliseconds:Math.max(0,pendingScene.receipt.expiresAt-completedAt),activationDecision:decision,producerFrame:this.pipeline.renderer.frame,staticPathPreparation01:pendingScene.staticPathPreparation01};
  const acknowledgeAt=performance.now(),readiness=this.#installedSceneService01?.recordConsumerOutcome01(pendingScene.originalReceipt,record);
  record.acknowledgementMilliseconds=performance.now()-acknowledgeAt;this.tickInstalledScene01();
  record.transactionCompletedAt=this.now();record.transactionMilliseconds=performance.now()-start;
  d.continuityFailures=Math.max(d.continuityFailures,readiness?.counters.validityGaps??0);
  if(this.#installedSceneService01&&record.transactionMilliseconds>BLOCK/FS*1000){this.#installedSceneService01.invalidateConsumer01('consumer-transaction-budget-overrun',record.transactionCompletedAt);d.transactionOverruns++;reason='consumer-transaction-budget-overrun';record.reason=reason;record.transactionBudgetOverrun=true;withheld=false;record.withheld=false;}
  if(accepted&&(reason||this.#installedSceneStopped01||this.staticSceneBinding?.mode!=='installed-static-conditional-partial'||record.transactionCompletedAt>=pendingScene.receipt.expiresAt)){record.revokedAfterApplication=true;accepted=false;record.accepted=false;record.reason=reason??'invalidated-during-acknowledgement';}
  record.remainingAtReturnMilliseconds=Math.max(0,pendingScene.receipt.expiresAt-record.transactionCompletedAt);
  d[accepted?'accepted':withheld?'withheld':this.#installedSceneStopped01?'postStopDiscarded':'rejected']++;if(accepted)d[wasActive?'renewals':'activations']++;d.maximumApplicationMilliseconds=Math.max(d.maximumApplicationMilliseconds,record.transactionMilliseconds);this.recordInstalledSceneDiagnostic01(record);
  return accepted;
 }
 retireSlot(s,reason){
   s.source?.retire?.(reason);
   if(s.source?.detachedNpc)this.preparedNpcAdmission10?.withdraw(s.identity);
   if(this.privatePowertrain){
    // A listener cut can keep a continuing emitter's pressure. Ending
    // the emitter's own acquisition cannot: remove its PCM before any
    // slot reuse or old path release reaches the private output gate.
    for(const role of ['engine','exhaust'])this.pipeline.renderer.discardSourcePcm('stock:slot'+s.index+':'+role);
   }
   if(s.source?.events)this.pipeline.renderer.discardSourcePcm('stock:slot'+s.index+':exhaust');
   if(this.playerBankResidency10&&s.vehicle?.context==='player')this.lastRetiredPlayerBank10=s.source?.vehicle;
   this.lifecycle.scopeRetirements++;this.lifecycle.lastRetirements.push({reason,sourceFrame:s.source?.frame??null,lastQualifiedRunning:s.vehicle?.running??null,engineShutdownInferred:false});if(this.lifecycle.lastRetirements.length>this.voiceLimit)this.lifecycle.lastRetirements.shift();
   s.identity=null;s.source=null;s.vehicle=null;s.airflow=null;this.stats.retired++;
 }
 // Only an owned, deterministic replay supplies this witness. GameplayFrame
 // has no trustworthy orderly-termination event and never calls this entry.
 authorizeAuthoredNpcRetirement01(witness){
  if(!this.catalogueFleet||!witness||witness.session!==this.session||this.#authoredNpcRetirement01)return false;
  const renderer=this.pipeline.renderer,scene=this.pipeline.simulation.scene;
  const latest=this.snapshots.at(-1),prior=this.snapshots.at(-2),source=prior?.vehiclesById.get(witness.id);
  if(!source?.valid||!source.running||source.context!=='npc'||source.generation!==witness.generation||
    source.model!==witness.model||source.observationTicks!==witness.observationTicks||
    prior.frame.listener.sequence!==witness.lastObservationSequence||latest.frame.listener.sequence!==witness.lastObservationSequence+1||
    latest.vehiclesById.has(witness.id)||!prior.frame.listener.valid||prior.frame.listener.paused||
    latest.frame.listener.generation!==prior.frame.listener.generation||!latest.frame.listener.valid||latest.frame.listener.paused||
    this.staticSceneBinding?.mode!=='installed-static-conditional-partial'||scene.geometryKey!==witness.geometryKey||
    witness.lastEmissionFrame!==renderer.frame-1)return false;
  const slot=this.slots.find(s=>s.identity===voiceIdentity01(source));
  const expiresAt=Math.min(prior.wallExpires,prior.observationExpiresAt,source.sourceExpiresAt,this.sceneExpiry);
  if(!slot?.source||!slot.vehicle?.running||slot.source.events||!Number.isFinite(expiresAt)||this.now()>=expiresAt)return false;
  // The authored event closes a stationary trajectory. Without a measured
  // terminal pose, a moving emitter cannot certify its final interval here.
  if(source.velocity.some(x=>x!==0)||slot.vehicle.velocity.some(x=>x!==0)||
    ['position','forward','up'].some(key=>source[key].some((x,i)=>x!==slot.vehicle[key][i])))return false;
  this.#authoredNpcRetirement01={slot,latest,scene,expiresAt,lastEmissionFrame:witness.lastEmissionFrame};
  return true;
 }
 endAuthoredNpcRetirement01(proof){
  const {slot,latest,scene,expiresAt,lastEmissionFrame}=proof;
  const terminal=slot.vehicle,listenerGeneration=latest.frame.listener.generation;
  if(this.snapshots.at(-1)!==latest||this.pipeline.renderer.frame!==lastEmissionFrame+1)return false;
  const anchor=this.geometryAnchor,identity=slot.identity;
  const authority=at=>{
   const start=this.snapshots.indexOf(latest),current=this.snapshots.at(-1);
   if(start<0||at>=Math.min(current.wallExpires,current.observationExpiresAt,this.sceneExpiry,expiresAt)||
    !this.settings.enabled||this.settings.mode!=='experimental-additive'||!this.sample.state||
    this.sample.state.generation!==listenerGeneration||this.pipeline.simulation.scene!==scene||this.geometryAnchor!==anchor||
    this.staticSceneBinding?.mode!=='installed-static-conditional-partial')return false;
   for(let i=start;i<this.snapshots.length;i++){
    const snapshot=this.snapshots[i],receiver=snapshot.frame.listener;
    if(!receiver.valid||receiver.paused||receiver.generation!==listenerGeneration||snapshot.vehiclesById.has(terminal.id))return false;
   }
   return true;
  };
  if(!authority(this.now()))return false;
  const model=slot.source.vehicle.model,scopes=scene.observationModel.workset?.emitterScopes01;
  const owner={id:terminal.id,generation:terminal.generation,model:terminal.model,context:terminal.context,
   acquisition:terminal.acquisition01,slot:slot.index,basis:'authored-orderly-retirement'};
  let sealed=false;
  for(const role of slot.source.componentRoles??['engine','exhaust']){
   const scope=scopes?.find(s=>s.vehicle===identity&&s.role===role);
   if(scopes&&!scope)continue;
   const roleExpiry=Math.min(expiresAt,scope?.authority01?.expiresAt??Infinity);
   if(this.now()>=roleExpiry)continue;
   // The last rendered pose is already in the causal track. Bound the closure
   // to this stamp and never synthesize from a missing source observation.
   const ended=this.pipeline.endEmission('stock:slot'+slot.index+':'+role,{
    position:this.stockEmitterPosition01(terminal,role,model,slot.source.vehicle.component),velocity:terminal.velocity,
    forward:role==='exhaust'?terminal.forward.map(x=>-x):terminal.forward,up:terminal.up,
    generation:slot.generation,valid:true
   },{validUntilGeometryMs:anchor.observationMs+roleExpiry-anchor.at,lastEmissionFrame,
    authority:()=>{const at=this.now();return at<roleExpiry&&authority(at);},owner});
   sealed=ended||sealed;
  }
  return sealed;
 }
 endVirtualizedEmission01(slot,terminal,latest){
  if(this.privatePowertrain||!this.settings.enabled||terminal.context!=='npc'||slot.source?.events||
    this.settings.mode!=='experimental-additive'||!this.sample.state||
    !latest.frame.listener.valid||latest.frame.listener.paused||latest.frame.listener.generation!==this.sample.state.generation||
    this.staticSceneBinding?.mode!=='installed-static-conditional-partial')return;
  const now=this.now(),anchor=this.geometryAnchor;
  const wallExpiry=Math.min(latest.wallExpires,terminal.mixExpiresAt??Infinity,
    terminal.sourceExpiresAt??Infinity,this.sceneExpiry);
  if(!Number.isFinite(wallExpiry)||wallExpiry<=now)return;
  const identity=slot.identity,listenerGeneration=latest.frame.listener.generation,authority=()=>{
   const current=this.snapshots.at(-1);
   const at=this.now();
   const receiver=current?.frame.listener;
   return this.settings.enabled&&this.settings.mode==='experimental-additive'&&Boolean(this.sample.state)&&
    this.staticSceneBinding?.mode==='installed-static-conditional-partial'&&at<wallExpiry&&at<current?.wallExpires&&
    receiver?.valid&&!receiver.paused&&receiver.generation===listenerGeneration&&
    current.frame.vehicles.some(v=>v.valid&&at<v.sourceExpiresAt&&voiceIdentity01(v)===identity);
  };
  const owner={id:terminal.id,generation:terminal.generation,model:terminal.model,context:terminal.context,
   acquisition:terminal.acquisition01??null,slot:slot.index};
  const model=slot.source.vehicle.model;
  for(const role of slot.source.componentRoles??['engine','exhaust']){
   this.pipeline.endEmission('stock:slot'+slot.index+':'+role,{
    position:this.stockEmitterPosition01(terminal,role,model,slot.source.vehicle.component),velocity:terminal.velocity,
    forward:role==='exhaust'?terminal.forward.map(x=>-x):terminal.forward,up:terminal.up,
    generation:slot.generation,valid:true
   },{validUntilGeometryMs:anchor.observationMs+wallExpiry-anchor.at,authority,owner});
  }
 }
 finishLocalAirflow(){
  // Loss of a source/listener cannot chop the last local pressure sample. A
  // finite residual release uses only the last mixed sample, not a fabricated
  // motion/wind observation, and ends within 960 frames without another queue.
  const release=this.localAirflowRelease;
  if(this.settings.airflowEnabled&&!release.remaining&&release.last.some(x=>x!==0)&&
     !this.localAirflow.some(channel=>channel.some(x=>x!==0))){release.remaining=960;release.from=[...release.last];}
  for(let i=0;i<BLOCK&&release.remaining;i++){release.remaining--;for(let c=0;c<2;c++)this.localAirflow[c][i]+=release.from[c]*release.remaining/960;}
  release.last[0]=this.localAirflow[0][BLOCK-1];release.last[1]=this.localAirflow[1][BLOCK-1];this.airflowState.localResidualReleaseFrames=release.remaining;
 }
 async render(){
  const preparation=this.sourcePreparation05;
  if(preparation){if(preparation.rendering)throw Error('One opt-in gameplay render at a time');preparation.rendering=true;}
  if(this.preparedLocalRefills10)this.preparedLocalRendering10=true;
  const npcResidency=this.npcBankResidency10,playerResidency=this.playerBankResidency10;
  npcResidency?.beginBlock();
  let npcDemand=null,playerDemand=null,renderedBlock=false;
  try{
  const diagnostic=this.pcmDiagnostic01;
  diagnostic?.mark('gameplay-render-enter');
  const tail=this.tailLatency04,threadCpu=tail&&process.threadCpuUsage;
  const cpuStart=threadCpu?threadCpu():null,arrivalsBefore=tail?this.stats.arrivals:0;
  const sceneBefore=tail?this.pipeline.simulation.scene:null;
  const matchCount=tail?.count??0,matchMs=tail?.ms??0;
  const start=this.now(),time=this.pipeline.renderer.frame/FS,sourceBlocksBefore=this.stageCounters.sourcePlaybackBlocks;
  const sampleAt=this.now();
  const controlTime=this.controlTime(time,sampleAt);
  const target=controlTime-this.playout.delay;
  let cut=this.powertrainCameraCut;
  if(cut&&(sampleAt<cut.receivedAt||sampleAt>=cut.expiresAt||target>=Math.max(cut.time,cut.vehicleTime))){
   this.powertrainCameraCut=null;
   cut=null;
  }
  const listenerTime=this.privatePowertrain?this.capPowertrainTarget(target)+this.playout.delay:controlTime;
  this.sample=cut&&target<cut.time?{
   state:cut.listener,mode:'arrived-camera-cut',targetTime:cut.time,playoutSeconds:this.playout.delay,
   newestAgeSeconds:controlTime-cut.time,receiptAgeMs:cut.ageMs,extrapolationSeconds:0,
  }:listenerTime<0?{state:null,mode:'warming',targetTime:null}:this.playout.sample(listenerTime,sampleAt);
  diagnostic?.mark('scene-admission-enter');
  this.applyPendingInstalledStaticScene01();
  diagnostic?.mark('scene-admission-exit');
  const afterAdmission=this.now();
  const readyNpc=this.preparedNpcAdmission10?.atBlockStart();
  if(this.preparedNpcAdmission10)this.npcBlockWorker=readyNpc?.worker;
  this.captureTiming=this.latencyDiagnostics&&this.stats.blocks%8===0;this.lastTiming=null;if(this.captureTiming)this.latencyBrackets=[];
  if(this.pipeline.simulation.scene!==this.direct&&this.now()>=this.sceneExpiry){this.pipeline.replaceScene(this.direct);this.staticSceneBinding=null;this.stats.geometryFallbacks++;}
  const listener=this.sample.state&&this.privatePowertrain
   ?{...this.sample.state,motionTime:this.sample.targetTime}
   :this.sample.state??{position:[0,0,0],velocity:[0,0,0],forward:[0,1,0],up:[0,0,1],valid:false,generation:this.lastGeneration||1};
  const independentSource=this.continuityPolicy==='camera-source-01'&&!['missing','stale-wall-clock','clock-invalid','invalid-or-paused','invalid-interval','observation-gap'].includes(this.sample.mode);
  const vehicleTarget=this.privatePowertrain?this.capPowertrainTarget(Math.max(target,cut?.vehicleTime??target),true):this.sample.targetTime;
  let offered=this.sample.state||independentSource?this.vehiclesAt(vehicleTarget):[];
  const emissionOperating=this.operatingEmission?.select(this.snapshots,this.pipeline.renderer.frame,this.now());
  if(this.operatingEmission)offered=emissionOperating&&(this.sample.state||independentSource)?[emissionOperating.vehicle]:[];
  // Offline fallback exercises the prepared admission boundary. While a
  // lifetime is still valid, a withdrawal can park its already prepared
  // voice. True loss of the lifetime still follows ordinary retirement.
  const held=this.preparedFleetVoices10&&this.preparedFallback10?new Set():null;
  const pooledNpc=this.npcBlockWorker?.bankPool?this.npcBlockWorker:null;
  const eligible=[];let unavailable=0;for(const spatialVehicle of offered){if(this.operatingEmission&&!emissionOperating)continue;const v=this.operatingEmission?{...spatialVehicle,operatingPoint:emissionOperating.operatingPoint,running:emissionOperating.running,lift:emissionOperating.lift}:spatialVehicle;
   // Do not create a new source without a qualified listener. A still-valid
   // existing source can advance its dry/grain history through a listener-only
   // gap while the unchanged renderer releases unavailable spatial paths.
   const resolved=this.registry.resolve(v.model,v.context);
   if(resolved.status!=='available'){
    const blockFrame=this.pipeline.renderer.frame;
    const finite=this.sample.state&&this.settings.enabled&&this.settings.mode==='experimental-additive'&&
      this.authoredFiniteSources?.offer(v,blockFrame);
    if(finite){
     const identity=voiceIdentity01(v),prior=this.slots.some(slot=>slot.identity===identity);
     eligible.push({v,identity,finite,resolved:{bank:finite.bank},
      score:finite.peak/Math.max(1,distance(v.position,listener.position))*(prior?1.5:1)});
     continue;
    }
    this.stats.unsupported++;unavailable++;continue;
   }
   if(pooledNpc&&v.context==='npc'&&!this.preparedFleetBanks10?.has(resolved.bank)&&!pooledNpc.supportsBank(resolved.bank)&&
      !npcResidency?.tracksBank(resolved.bank)){
    unavailable++;continue;
   }
   const item=this.vehicleCandidate01(v,listener,!!this.sample.state,resolved);
   if(!item)continue;
   if(npcResidency?.tracksBank(resolved.bank)&&!npcResidency.supportsBank(resolved.bank)){
    if(npcResidency.canWait(resolved.bank)&&(!npcDemand||item.score>npcDemand.score)){
     const request=this.npcResidencyRequest10(resolved.bank,v,item.score,Math.min(v.sourceExpiresAt,v.mixExpiresAt??Infinity));
     if(request)npcDemand=request;
    }
    unavailable++;continue;
   }
   if(pooledNpc?.supportsBank(resolved.bank))item.pooledNpcBank=resolved.bank;
   if(this.preparedFleetVoices10){
    const prior=this.slots.find(s=>s.identity===item.identity);
    if(prior?.source?.detachedNpc&&!item.pooledNpcBank&&readyNpc?.identity!==item.identity){unavailable++;continue;}
    if(held&&!this.preparedFallback10(v,item.identity)){
     if(prior)held.add(item.identity);
     unavailable++;continue;
    }
    if(!prior&&!item.pooledNpcBank){
     const options=this.stockSourceOptions01(resolved.bank,v.model,v.context);
     const key=stockStartupKey(this.catalogueFleet,resolved.bank,v.model,v.context,options);
     const binding=this.preparedFleetVoices10.get(key);
     const source=binding?.spares?binding.spares[0]:binding?.source;
     if(readyNpc?.identity===item.identity&&!readyNpc.claimed&&!options.exhaustEvents)item.readyNpc=readyNpc;
     else if((binding?.model===v.model||key===resolved.bank)&&binding?.context===v.context&&source?.vehicle===resolved.bank&&
        source.frame===0&&source.stats.frames===0)item.readyStartup=binding;
     else{
      if(v.context==='player'&&key===resolved.bank&&!binding&&this.sample.state&&this.settings.enabled&&this.settings.mode==='experimental-additive'&&
         playerResidency?.tracksBank(resolved.bank)&&(!playerDemand||item.score>playerDemand.score))
       playerDemand={bank:resolved.bank,id:v.id,model:v.model,context:v.context,identity:item.identity,options,score:item.score,
        expiresAt:Math.min(v.sourceExpiresAt,v.mixExpiresAt??Infinity)};
      unavailable++;continue;
     }
    }
   }
   eligible.push(item);
  }
  this.stageCounters.eligibleVehicleBlocks+=eligible.length;
  eligible.sort((a,b)=>b.score-a.score);
  const selected=[],voiceLimit=held?Math.min(this.activeLimit,this.slots.length-held.size):this.activeLimit;
  const reservations=pooledNpc||this.preparedFleetVoices10?new Map():null;
  for(const item of eligible){
   if(selected.length>=voiceLimit)break;
   const workerBank=item.pooledNpcBank&&!this.slots.some(slot=>slot.identity===item.identity)?item.pooledNpcBank:null;
   const key=workerBank??item.readyStartup;
   if(key){
    const used=reservations.get(key)??0,capacity=workerBank?pooledNpc.availableVoices(workerBank):item.readyStartup.spares?.length??1;
    if(used>=capacity){unavailable++;continue;}
    reservations.set(key,used+1);
   }
   selected.push(item);
  }
  const preserve=!this.sample.state&&(this.playout.lastState?.paused||this.continuityPolicy==='baseline'&&this.sample.mode==='warming')&&this.sample.mode!=='stale-wall-clock';
  const keep=new Set(preserve?this.slots.map(s=>s.identity):selected.map(x=>x.identity));
  if(held)for(const slot of this.slots){
   const parked=held.has(slot.identity);
   if(parked){
    keep.add(slot.identity);
    if(!slot.preparedHeld10)for(const role of ['engine','exhaust','aero'])
     this.pipeline.renderer.discardSourcePcm('stock:slot'+slot.index+':'+role);
   }
   slot.preparedHeld10=parked;
  }
  if(preserve&&this.preparedNpcAdmission10&&!readyNpc)for(const slot of this.slots)
   if(slot.source?.detachedNpc)keep.delete(slot.identity);
  if(this.catalogueFleet)this.fleetPopulation={discovered:this.snapshots.at(-1)?.frame.vehicles.length??0,qualified:eligible.length,unavailable,virtualized:Math.max(0,eligible.length-selected.length)};
  const authoredRetirement=this.#authoredNpcRetirement01;
  this.#authoredNpcRetirement01=null;
  for(const s of this.slots)if(s.identity&&!keep.has(s.identity)){
   const latest=this.snapshots.at(-1);
   // An invalid sample ends the acquisition but can still describe the same
   // vehicle lifetime. Preserve that reason without reusing its source state.
   const current=latest?.frame.vehicles.find(v=>voiceIdentity01(v)===s.identity||
    (!v.valid&&v.id===s.vehicle?.id&&v.generation===s.vehicle.generation&&v.model===s.vehicle.model&&v.context===s.vehicle.context));
   const reason=latest&&this.now()>=latest.wallExpires?'source-expiry':!current?'source-absent-or-identity-change':!current.valid?'source-invalid':!this.sample.state&&!independentSource?'listener-unavailable':this.catalogueFleet&&eligible.some(item=>item.identity===s.identity)?'voice-budget-virtualized':'source-pose-unavailable';
   if(reason==='voice-budget-virtualized'){
    const terminal=eligible.find(item=>item.identity===s.identity)?.v;
    if(terminal)this.endVirtualizedEmission01(s,terminal,latest);
   }
   const sealed=reason==='source-absent-or-identity-change'&&authoredRetirement?.slot===s&&
    this.endAuthoredNpcRetirement01(authoredRetirement);
   this.retireSlot(s,sealed?'authored-orderly-retirement':reason);
  }
  for(const item of selected){let slot=this.slots.find(s=>s.identity===item.identity);if(!slot){slot=this.slots.find(s=>!s.identity);slot.identity=item.identity;slot.generation++;
    const {model,context}=item.v,bank=item.resolved.bank;
    const sourceOptions=this.stockSourceOptions01(bank,model,context),startupKey=stockStartupKey(this.catalogueFleet,bank,model,context,sourceOptions);
    const preparedVoice=this.startupVoices01.get(startupKey);
    const startupVoice=preparedVoice?.vehicle===bank?preparedVoice:null;
    this.startupVoices01.delete(startupKey);
    if(item.finite)slot.source=this.authoredFiniteSources.claim(item.v,this.pipeline.renderer.frame);
    else if(item.pooledNpcBank)slot.source=pooledNpc.source(item.pooledNpcBank);
    else if(this.preparedFleetVoices10){
     const binding=item.readyStartup;
     if(item.readyNpc)slot.source=this.preparedNpcAdmission10.claim(item.readyNpc);
     else if(binding.spares){slot.source=binding.spares.shift();this.preparedLocalRefills10.add(binding);}
     else{this.preparedFleetVoices10.delete(startupKey);slot.source=binding.source;}
    }else slot.source=(sourceOptions.exhaustEvents?null:this.npcBlockWorker?.source(item.resolved.bank))??startupVoice??this.sourcePreparation05?.take({identity:item.identity,session:this.session,bank:item.resolved.bank,options:sourceOptions})??this.registry.createSource(item.v.model,item.v.context,sourceOptions);
    slot.preparedStartupVoice=startupVoice===slot.source;
    if(playerResidency)slot.onDemandPlayerVoice=item.readyStartup?.onDemand===true;
    slot.airflow=new AirflowSourceStreet01({seed:airflowSeedStreet01(this.session+':'+item.identity)});this.stats.arrivals++;this.stageCounters.sourceCreations++;}
   slot.vehicle=item.v;slot.score=item.score;
  }
  const afterSelection=this.captureCompleteRenderStages01?this.now():0;
  if(this.operatingControls10){
   const anchor=this.playout.observationAnchor,frequency=this.snapshots.at(-1)?.frame.listener.clockFrequency,nowQpc=this.operatingHostNowQpc?.();
   const emission=anchor&&frequency?anchor.ticks+Math.round((time-anchor.time)*frequency):null;
   for(const item of selected){
    const v=item.v,control=this.operatingControls10.select(v,emission,nowQpc,frequency);
    if(control){
     v.dryOperatingControl=control;
     v.clockedDryDeadlineQpc=control.expiresQpc;
     if(this.pipeline.renderer.pcmWitness){
      v.clockedSelectionAgeMs=(nowQpc-control.observedQpc)*1000/frequency;
      v.clockedSelectionMarginMs=(control.expiresQpc-nowQpc)*1000/frequency;
     }
     this.operatingControls10.used++;
     this.operatingSelection10?.(control);
    }else if(v.model===0xf9300cc5)this.operatingControls10.fallbacks++;
   }
  }
  const sourceCpuStart=threadCpu?threadCpu():null;
  let stockSynthesisMs=0,stockInitialMatchReuses=0,npcWorkerMs=0,npcDispatchMs=0,npcJoinMs=0,npcResultAgeMs=0;
  const remote=this.npcBlockWorker?.begin(this.slots,s=>!s.preparedHeld10&&(!!this.sample.state||independentSource&&selected.some(item=>item.identity===s.identity)),
   this.npcJoinDiagnostic?this.pipeline.renderer.frame:undefined);
  const rendered=remote?[]:null;
  const flows=remote&&this.settings.airflowEnabled?new Map():null;
  for(const c of this.localAirflow)c.fill(0);this.airflowState.riderActive=false;this.airflowState.exteriorSources=0;
  const sources=[];for(const s of this.slots){const ids=['engine','exhaust'].map(role=>`stock:slot${s.index}:${role}`),aeroId=`stock:slot${s.index}:aero`;for(const id of [...ids,aeroId])this.inputs[id].fill(0);
   if(!s.source||s.preparedHeld10||!this.sample.state&&(!independentSource||!selected.some(item=>item.identity===s.identity)))continue;const v=s.vehicle;
   if(v.powertrainRevision!==undefined&&s.powertrainRevision!==v.powertrainRevision){
    // The retained grain heads continue following the vehicle while muted.
    // Drop delayed pressure samples from the preceding output revision.
    for(const id of ids)this.pipeline.renderer.discardSourcePcm(id);
    s.powertrainRevision=v.powertrainRevision;
   }
   const stockStart=this.captureCompleteRenderStages01?this.now():0;
   if(s.source.renderAt){
    s.source.renderAt(v,this.pipeline.renderer.frame,this.inputs[ids[0]],this.inputs[ids[1]]);
   }else if(!s.source.detachedNpc){
    const excitation=s.source.x80LoadResponse||s.source.events?x80Excitation(v):null;
    if(excitation)v.sourceExcitation=excitation;
    const dry=v.dryOperatingControl??v;
    const load=s.source.x80LoadResponse?excitation.amount:dry.lift?.05:.9;
    const latest=this.ownedX80?this.snapshots.at(-1)?.frame:null;
    s.source.renderInto({operatingPoint:dry.operatingPoint,load,lift:dry.lift,running:dry.running,
     ...(s.source.events?{exhaustEventLoad:excitation.amount,exhaustEventsEnabled:this.eventPlayback&&
       (!this.ownedX80||latest?.powertrainGate==='voice'&&v.powertrainRevision===latest.powertrainRevision)}:{})},this.inputs[ids[0]],this.inputs[ids[1]]);
   }
   if(this.captureCompleteRenderStages01){
    stockSynthesisMs+=this.now()-stockStart;
    if(sourceBlocksBefore===0)stockInitialMatchReuses+=s.source.initialMatchReuses01?.()??0;
   }
   this.stageCounters.sourcePlaybackBlocks++;if(remote)rendered.push(s);
   else{observePcmBlock(this.inputs[ids[0]],this.stageCounters.engine);observePcmBlock(this.inputs[ids[1]],this.stageCounters.exhaust);}
   const profile=this.profiles?.profiles?.[s.source.vehicle.model];
   for(const [i,role]of ['engine','exhaust'].entries()){
    if(s.source.componentRoles&&!s.source.componentRoles.includes(role))continue;
    const component=s.source.vehicle.component;
    sources.push({id:ids[i],generation:s.generation,position:this.stockEmitterPosition01(v,role,s.source.vehicle.model,component),velocity:v.velocity,
     observationTicks:v.observationTicks,motionIdentity:v.id,motionTime:vehicleTarget,
     forward:v.forward.map(x=>i?-x:x),up:v.up,directivity:component==='pedal'||component==='electric-start'?0:profile?.directivity?.[role]??(i?.65:.1),
     roadExhaust:i===1 && s.source.roadMix,roadScatter:i===1&&this.roadScattering&&s.source.batiVoicing==='bati-road',
     valid:true,emitting:true});}
   if(v.model===0xf9300cc5){const at=this.now(),flow=s.airflow.renderInto({velocity:v.velocity,enabled:this.settings.airflowEnabled,level:this.settings.airflowLevel,riderAttached:v.riderAttached===true,riderViewAttached:v.riderViewAttached===true&&!!this.sample.state,valid:!!this.sample.state},this.inputs[aeroId],...s.local);
    if(flows)flows.set(s,flow);
    this.airflowState.maximumSynthesisMs=Math.max(this.airflowState.maximumSynthesisMs,this.now()-at);this.airflowState.riderActive||=flow.riderActive;
    if(this.settings.airflowEnabled)for(let c=0;c<2;c++)for(let i=0;i<BLOCK;i++)this.localAirflow[c][i]+=s.local[c][i];
    if(this.settings.airflowEnabled){sources.push({id:aeroId,generation:s.generation,position:this.stockEmitterPosition01(v,'aero'),velocity:v.velocity,forward:v.forward,up:v.up,directivity:.15,valid:true,emitting:flow.exteriorActive,observationTicks:v.observationTicks,motionIdentity:v.id,motionTime:vehicleTarget});this.airflowState.exteriorSources++;}
   }
  }
  this.authoredWheelRoute?.prepare(this,listener,sources,vehicleTarget);
  this.authoredStockComponents?.prepare(this,listener,sources,vehicleTarget,offered);
  this.stats.maximumActive=Math.max(this.stats.maximumActive,selected.length);
  if(!remote)this.finishLocalAirflow();
  const currentScene=this.pipeline.simulation.scene,installed=this.staticSceneBinding?.mode==='installed-static-conditional-partial';
  // A warming playout has no rendered pose. The placeholder origin must not
  // revoke a workset already qualified against the real control observation.
  // Installed workset authority belongs to the receiver. Each candidate leg
  // is checked by the finite solver at its actual retarded source position.
  if(this.sample.state&&currentScene!==this.direct&&(installed?!this.installedReceiverCovered01(currentScene,listener.position):
    !inBox(listener.position,currentScene.tile.bounds)||sources.some(s=>!inBox(s.position,currentScene.tile.bounds)))){
   if(installed&&this.#installedSceneService01)this.#installedSceneService01.invalidateConsumer01('outside-active-workset',this.now());
   else{this.pipeline.replaceScene(this.direct);this.staticSceneBinding=null;this.stats.geometryFallbacks++;}
  }
  this.telemetry?.begin(this.pipeline.simulation,this.now());
  const beforePrepare=this.now();
  diagnostic?.mark('propagation-enter');
  const sourceCpu=sourceCpuStart?threadCpu(sourceCpuStart):null;
  let received=false,localFinished=false,expiredIds=null;
  const priorRelease=flows?{last:[...this.localAirflowRelease.last],from:[...this.localAirflowRelease.from],remaining:this.localAirflowRelease.remaining}:null;
  // Join before the first headroom calculation or path application. If one
  // lease expires while geometry is being solved, its old paths release
  // normally while every other emitter keeps its original PCM and controls.
  const beforeApply=remote?async control=>{
   if(!received){
    const waitAt=this.now(),receipt=await this.npcBlockWorker.join(remote,this.slots,this.inputs);
    received=true;npcJoinMs=this.now()-waitAt;npcWorkerMs=receipt.finished-receipt.began;
    npcDispatchMs=receipt.began-remote.sent;npcResultAgeMs=this.now()-receipt.finished;stockSynthesisMs+=npcWorkerMs;
    if(sourceBlocksBefore===0)stockInitialMatchReuses+=receipt.voices.reduce((n,v)=>n+v.initialReuses,0);
   }
   const cutoff=this.now();let removed=false;
   for(const slot of rendered){
    if(!slot.source||cutoff<slot.vehicle.mixExpiresAt)continue;
    expiredIds??=new Set();
    for(const role of ['engine','exhaust','aero']){const id='stock:slot'+slot.index+':'+role;this.inputs[id].fill(0);expiredIds.add(id);}
    this.retireSlot(slot,'source-expiry');removed=true;
   }
   if(!localFinished||removed&&flows){
    if(flows&&expiredIds){
     // Rebuild listener-local pressure in the same slot order and apply the
     // preceding block's residual exactly once, even after a scene fallback.
     for(const channel of this.localAirflow)channel.fill(0);
     this.airflowState.riderActive=false;this.airflowState.exteriorSources=0;
     for(const [s,flow] of flows)if(s.source){
      this.airflowState.riderActive||=flow.riderActive;this.airflowState.exteriorSources++;
      for(let c=0;c<2;c++)for(let i=0;i<BLOCK;i++)this.localAirflow[c][i]+=s.local[c][i];
     }
     Object.assign(this.localAirflowRelease,{last:[...priorRelease.last],from:[...priorRelease.from],remaining:priorRelease.remaining});
    }
    this.finishLocalAirflow();localFinished=true;
   }
   if(this.authoredWheelRoute)expiredIds=this.authoredWheelRoute.fence(this,expiredIds);
   if(this.authoredStockComponents)expiredIds=this.authoredStockComponents.fence(this,expiredIds);
   if(!expiredIds)return control;
   return {...control,paths:control.paths.filter(p=>!expiredIds.has(p.sourceId)),
    sourceGenerations:Object.fromEntries(Object.entries(control.sourceGenerations??{}).filter(([id])=>!expiredIds.has(id)))};
  }:null;
  const installedBefore=this.staticSceneBinding?.mode==='installed-static-conditional-partial';this.installedRenderPreparing01=true;
  const sceneOptions=this.pipeline.simulation.scene===this.direct?{}:
   {geometryTimeMs:this.geometryAnchor.observationMs+this.now()-this.geometryAnchor.at};
  if(installedBefore&&this.pipeline.simulation.stats.inFlightActive){
   const anchor=this.geometryAnchor;
   sceneOptions.inFlightGeometryNow=()=>anchor.observationMs+this.now()-anchor.at;
  }
  try{await this.pipeline.prepare({time,session:this.session,generation:listener.generation,listener,sources},sceneOptions,()=>{this.tickInstalledScene01();return !this.#installedSceneStopped01&&!this.installedFallbackPending01&&(!installedBefore||this.staticSceneBinding?.mode==='installed-static-conditional-partial');},beforeApply);}finally{this.installedRenderPreparing01=false;}
  this.tickInstalledScene01();if(this.#installedSceneStopped01)return [this.left,this.right];
  if(installedBefore&&this.pipeline.simulation.scene===this.direct)await this.pipeline.prepareObserved(time,{},()=>!this.#installedSceneStopped01,beforeApply);
  if(this.#installedSceneStopped01)return [this.left,this.right];
  if(!remote)this.authoredStockComponents?.fence(this);
  if(remote){
   if(!received)throw Error('NPC audio lacks a qualified geometry result');
   for(const s of rendered)if(s.source){
    observePcmBlock(this.inputs['stock:slot'+s.index+':engine'],this.stageCounters.engine);
    observePcmBlock(this.inputs['stock:slot'+s.index+':exhaust'],this.stageCounters.exhaust);
   }
   if(this.npcJoinDiagnostic)this.npcBlockWorker.recordRenderInputs(remote,this.slots);
  }
  this.applyPreparedSourceGains?.(this.registry,this.slots,this.inputs);
  const beforePcm=this.now();
  diagnostic?.mark('propagation-exit');
  diagnostic?.mark('pcm-caller-enter');
  const mixCpuStart=threadCpu?threadCpu():null;
  if(this.pipeline.lastControl.paths.length>0)this.stageCounters.acousticPathBlocks++;
  const before=this.pipeline.renderer.stats.limited;this.pipeline.process(this.inputs,this.left,this.right,BLOCK,null,null,this.settings.airflowEnabled?this.localAirflow:null);
  const mixedAt=tail?this.now():0;
  const mixCpu=mixCpuStart?threadCpu(mixCpuStart):null;
  diagnostic?.mark('stereo-observer-enter');
  observePcmBlock(this.left,this.stageCounters.stereo,this.right);
  diagnostic?.mark('stereo-observer-exit');
  if(this.pipeline.renderer.stats.limited!==before){this.stats.clippingFaults++;throw Error('headroom invariant failed; stock fallback required');}
  diagnostic?.mark('pcm-caller-exit');
  const elapsed=this.now()-start;this.stats.blocks++;this.stats.maximumProcessingMs=Math.max(this.stats.maximumProcessingMs,elapsed);
  if(this.telemetry)try{this.visual=this.telemetry.publish(this.pipeline.simulation,this.pipeline.lastControl,{workerMs:elapsed});}catch{this.visual=null;}
  this.quality.observe({processingMs:elapsed,availablePaths:this.pipeline.lastControl.paths.length,activeBackend:this.pipeline.backend.diagnostics().activeAcceleration??'cpu'});
  this.updatePipelineQuality01();
  if(elapsed>BLOCK/FS*1000){this.stats.deadlineMisses++;this.consecutiveMisses++;this.lastGood=this.now();if(!this.catalogueFleet&&this.consecutiveMisses>=5&&this.activeLimit>1){this.activeLimit=1;this.stats.sourceBudgetReductions++;}}
  else{this.consecutiveMisses=0;if(this.now()-this.lastGood>5000)this.activeLimit=this.voiceLimit;}
  if(this.captureTiming){const selectedIds=new Set(selected.map(s=>s.v.id));this.lastTiming={producerFrameStart:Math.round(time*FS),frames:BLOCK,
   nodeClockDomain:'node-performance-ms',nodeFrequency:1000,renderStartedNodeMs:start,renderCompletedNodeMs:this.now(),processingMs:elapsed,
   sourceTargetTimeSeconds:this.sample.targetTime??null,latestAcceptedSequence:this.lastFrame,controlDelayMs:this.controlDelayMs,
   sourceBrackets:this.latencyBrackets.filter(s=>selectedIds.has(s.id)).slice(0,this.voiceLimit),...(this.operatingEmission?{emissionOperatingState:this.operatingEmission.selected,sourceBracketsScope:'Spatial query history; current emission geometry separately qualified by authored stationary world contract'}:{})};}
  // Retain a second complete method interval, including optional telemetry and
  // quality bookkeeping. It encloses the core interval; do not add them.
  this.lastCompleteRenderMs=this.now()-start;
  if(tail){
   const cpu=cpuStart?threadCpu(cpuStart):null;
   this.lastTailLatency04={renderStartedAt:start,threadCpuMs:cpu?(cpu.user+cpu.system)/1000:null,
    sourceThreadCpuMs:sourceCpu?(sourceCpu.user+sourceCpu.system)/1000:null,mixMs:mixedAt-beforePcm,
    mixThreadCpuMs:mixCpu?(mixCpu.user+mixCpu.system)/1000:null,
    grainMatches:tail.count-matchCount,grainMatchMs:tail.ms-matchMs,sourceArrivals:this.stats.arrivals-arrivalsBefore,
    sceneChanged:sceneBefore!==this.pipeline.simulation.scene};
  }
  this.lastRenderStages01=this.captureCompleteRenderStages01||this.lastCompleteRenderMs>8?{admissionMs:afterAdmission-start,
   sourceAndControlMs:beforePrepare-afterAdmission,propagationMs:beforePcm-beforePrepare,
   pcmMs:elapsed-(beforePcm-start),bookkeepingMs:this.lastCompleteRenderMs-elapsed,
   ...(this.captureCompleteRenderStages01?{sourceSelectionMs:afterSelection-afterAdmission,stockSynthesisMs,stockInitialMatchReuses,npcWorkerMs,npcDispatchMs,npcJoinMs,npcResultAgeMs}:{}),
   firstSourceBlock:sourceBlocksBefore===0&&this.stageCounters.sourcePlaybackBlocks>0}:null;
  this.stats.maximumCompleteRenderMs=Math.max(this.stats.maximumCompleteRenderMs??0,this.lastCompleteRenderMs);
  if(this.lastCompleteRenderMs>8)this.stats.completeRenderHeadroomMisses=(this.stats.completeRenderHeadroomMisses??0)+1;
  if(this.lastCompleteRenderMs>BLOCK/FS*1000)this.stats.completeRenderHardMisses=(this.stats.completeRenderHardMisses??0)+1;
  diagnostic?.mark('gameplay-render-exit');
  renderedBlock=true;
  return [this.left,this.right];
  }finally{
   if(preparation)preparation.rendering=false;
   if(this.preparedLocalRefills10){this.preparedLocalRendering10=false;this.refillPreparedLocalVoices10();}
   if(npcResidency){
    const pinned=this.slots.some(slot=>slot.source?.detachedNpc);
    const early=!pinned&&renderedBlock&&!npcDemand?this.earlyNpcResidencyRequest10(npcResidency):null;
    npcResidency.observe(npcDemand??early,pinned,this.pipeline.renderer.frame);
   }
   playerResidency?.observe(playerDemand,this.pipeline.renderer.frame);
  }
 }
 powertrainPhase(){
  const phases=this.powertrainTimingByPhase,latest=this.snapshots.at(-1)?.frame;
  const generation=latest?.listener.generation,revision=latest?.powertrainRevision;
  if(!phases||revision===undefined)return null;
  const key=generation+':'+revision;
  if(!phases.has(key)&&phases.size<12)phases.set(key,{listenerGeneration:generation,revision,untaggedBlocks:{}});
  return phases.get(key);
 }
 noteUntaggedPowertrainBlock(){
  const phase=this.powertrainPhase();
  if(!phase)return;
  const reason=this.sample?.state?'no-eligible-source':'listener-'+(this.sample?.mode??'unavailable');
  const counts=phase.untaggedBlocks;
  counts[reason]=(counts[reason]??0)+1;
 }
 noteSilentPowertrainBlock(){
  // This is a transport/content observation, not a diagnosis of why the
  // renderer was silent. Distinguish flight time from a missing path offline.
  const phase=this.powertrainPhase();
  if(phase)phase.silentAuthorizedBlocks=(phase.silentAuthorizedBlocks??0)+1;
 }
 powertrainTiming(){
  const phases=this.powertrainTimingByPhase,phase=this.powertrainPhase();
  const receipt=this.playout.records.at(-1),latest=this.snapshots.at(-1)?.frame;
  const car=latest?.vehicles[0],selected=this.slots.find(slot=>slot.source)?.vehicle;
  if(phase&&receipt&&car&&selected&&car.powertrainRevision===selected.powertrainRevision){
   const now=this.now();
   // Estimate current control time from the latest receipt's own mapped
   // observation time and reported age. Both terms below use milliseconds.
   const estimatedControlTimeMs=receipt.time*1000+receipt.receiptAgeMs+now-receipt.hostMs;
   const sample={nodeMs:now,producerFrames:this.pipeline.renderer.frame,
    renderPhaseMs:this.pipeline.renderer.frame*1000/FS-estimatedControlTimeMs,
    latestSequence:car.powertrainSequence,selectedSequence:selected.powertrainSequence,
    selectedAgeBehindLatestMs:(car.observationTicks-selected.observationTicks)*1000/latest.listener.clockFrequency};
   phase.first??=sample;
   phase.last=sample;
  }
  return phases?[...phases.values()]:null;
 }
 diagnostics(){this.tickInstalledScene01();return {...this.stats,environmentalReadiness01:this.#installedSceneService01?.readinessSnapshot01?.()??{state:this.#installedSceneStopped01?'stopped':'unmanaged',active:false,qualified:false},installedSceneDiagnostics01:this.installedSceneDiagnostics01,active:this.slots.filter(s=>s.identity).length,activeLimit:this.activeLimit,mode:this.settings.mode,nativeReplacement:false,
   airflow:{...this.airflowState,enabled:this.settings.airflowEnabled,level:this.settings.airflowLevel,material:'original-procedural',riderPropagation:'local-stereo-no-reflections-no-doppler',exteriorPropagation:'existing-causal-path-renderer-once',sourceStates:this.slots.filter(s=>s.airflow).map(s=>({identity:s.identity,frame:s.airflow.frame,...s.airflow.stats}))},
   lifecycle:{...this.lifecycle,lastRetirements:this.lifecycle.lastRetirements.map(r=>({...r}))},
   stageCounters:{...this.stageCounters,engine:{...this.stageCounters.engine},exhaust:{...this.stageCounters.exhaust},stereo:{...this.stageCounters.stereo}},
   selectedPaths:this.pipeline.lastControl?.paths.length??0,outputPeak:this.pipeline.renderer.stats.peak,...(this.catalogueFleet?{fleetPopulation:this.fleetPopulation}:{}),
   listenerState:this.sample?.mode??'not-observed',
   sourceStates:this.slots.filter(s=>s.source).map(s=>({id:s.vehicle?.id,generation:s.vehicle?.generation,...(this.catalogueFleet?{model:s.vehicle?.model,renderGeneration:s.generation,effectiveProfileObserved:false}:{}),bank:s.source.vehicle.model,context:s.source.npc?'npc':'player',running:s.vehicle?.running??false,
    operatingPoint:s.vehicle?.operatingPoint??null,sourceFrame:s.source.frame,dryPeak:s.source.stats.peak,
    ...(s.source.detachedNpc?{synthesis:'npc-worker'}:{}),
    ...(s.preparedStartupVoice?{preparedStartupVoice:true}:{}),
    ...(s.onDemandPlayerVoice?{onDemandPlayerVoice:true}:{}),
    ...(s.source.events?{exhaustEvents:{...s.source.stats.events}}:{}),
    ...(s.source.x80LoadResponse&&s.vehicle?.sourceExcitation?{sourceExcitation:{...s.vehicle.sourceExcitation}}:{}),
    listenerDistance:this.sample?.state&&s.vehicle?distance(s.vehicle.position,this.sample.state.position):null})),
   geometry:this.pipeline.simulation.scene===this.direct?'conditional-direct-unobserved-space-assumed-clear':this.staticSceneBinding?.mode==='installed-static-conditional-partial'?'installed-static-conditional-partial':this.staticSceneBinding?.mode==='offline-resource-subset'?'qualified-original-resource-subset':this.staticSceneBinding?'qualified-static-authored-fixture':'qualified-observed-partial',installedGeometry:this.staticSceneBinding?.mode==='installed-static-conditional-partial'?this.staticSceneBinding:null,controlDelayMs:this.controlDelayMs,latencyProfile:this.latencyProfile.id,continuityPolicy:this.continuityPolicy,...(this.continuousTimingPolicy==='baseline'?{}:{continuousTimingPolicy:this.continuousTimingPolicy}),...(this.operatingEmission?{operatingEmission:this.operatingEmission.diagnostics()}:{}),sourceHistoryLimitSeconds:2.5,propagationLimitSeconds:2,
   quality:this.quality.diagnostics(),pipeline:this.pipeline.diagnostics(),playout:this.playout.stats,memory:process.memoryUsage(),...(this.sourcePreparation05?{sourcePreparation05:this.sourcePreparation05.diagnostics()}:{}),
   ...(this.preparedFleetVoices10?{sourceAdmission10:{policy:'prepared-only',startupReady:this.preparedFleetVoices10.size,npc:this.preparedNpcAdmission10?.diagnostics()??null}}:{})};}
 close(){
  this.authoredStockComponents?.close(this);
  clearImmediate(this.preparedLocalRefillTask10);this.preparedLocalRefills10?.clear();
  const worker=this.preparedNpcAdmission10?this.preparedNpcAdmission10.close():this.npcBlockWorker?.close();
  const player=this.playerBankResidency10?.close();
  this.beginStopInstalledScene01();const pending=this.sourcePreparation05?.close();this.pipeline.close();
  return player?Promise.all([worker,player,pending]):worker?Promise.all([worker,pending]):pending;
 }
}
