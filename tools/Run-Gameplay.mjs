import {bindCameraInterior01,interiorObservationKey01} from '../src/acoustics/world/interior-activation01.mjs';
// Continuous owned producer. Separate authored startup JIT PCM is discarded.
// Playback uses verified stock banks; no WASAPI, game API or archive decode.
import fs from 'node:fs';import path from 'node:path';import readline from 'node:readline';import {performance} from 'node:perf_hooks';
import {loadStockCatalogAssets,loadStockPlayerAssetIndex,indexedPlayerPcm10,loadStockNpcAssetIndex,loadStockNpcAssets,loadStockExhaustPops,StockVehicleSource,measureStockSourcePreparation10,prepareStockSource10,sourcePreparationLimits10,stockRoles,stockModes} from '../src/acoustics/vehicle/stock-source.mjs';
import {authoredStartupBank10,fleetStartupPairs10,prepareStockSourcesForStartup10} from '../src/acoustics/vehicle/stock-source-preparation10.mjs';
import {SourcePreparationBudgetError10} from '../src/acoustics/vehicle/source-preparation-budget10.mjs';
import {loadInstalledStockRegistry} from '../src/acoustics/vehicle/installed-stock-registry.mjs';
import {openRuntimeGameSetup} from '../src/acoustics/setup/runtime-game-setup.mjs';
import {applyPreparedSourceGains} from '../src/acoustics/setup/prepared-audio-selection.mjs';
import {StockGameplay} from '../src/acoustics/vehicle/gameplay.mjs';
import {OperatingControls10,PendingOperating10} from '../src/acoustics/vehicle/operating-controls10.mjs';
import {transientFixtureScene} from '../src/acoustics/events/fixture-scenes.mjs';
import {acousticScene} from '../src/acoustics/engine/contracts.mjs';
import {createTile,prepareBatchVisibility} from '../src/acoustics/research/local-geometry.mjs';
import {resolveLatencyProfile,validateStreetLatencySelection01} from '../src/acoustics/vehicle/latency-profile.mjs';
import {encodeVehicleRa07} from '../src/acoustics/vehicle/pipeline.mjs';
import {observationCoordinates,observedAcousticScene} from '../src/acoustics/engine/observed-geometry.mjs';
import {vehicleDistanceSceneOptions} from '../src/acoustics/vehicle/distance-presentation.mjs';
import {SoundMapTelemetry,installedSoundMapGeometryState01} from '../src/acoustics/streaming/soundmap-telemetry.mjs';import {SoundMapClient} from './soundmap/producer-client.mjs';
import {collectLiveVehicleVoices} from './soundmap/live-vehicle-voices.mjs';
import {InstalledSceneService01} from '../src/acoustics/world/installed-scene-service01.mjs';
import {installedStaticSceneMetadata01} from '../src/acoustics/world/installed-static-scene01.mjs';
import {readWorldPreparationCache01} from '../src/acoustics/world/world-preparation-cache01.mjs';
import {normalQualification01,openNormalQualificationEvidence01} from '../src/acoustics/world/normal-qualification01.mjs';
import {ClockedFleetEvidence02} from '../src/acoustics/vehicle/clocked-fleet-evidence02.mjs';
import {enableStockGrainTiming04} from '../src/acoustics/vehicle/stock-grain.mjs';
import {prepareStockResamplingPeakBound} from '../src/acoustics/vehicle/stock-resampler.mjs';
import {PowertrainVoiceEvidence, powertrainPathBlock} from '../src/acoustics/vehicle/powertrain-voice-evidence.mjs';
import {powertrainRegistry,stockX80PowertrainRegistry,stockX80PowertrainVoice,validatePowertrainWorld} from '../src/acoustics/vehicle/powertrain-registry.mjs';
const args=process.argv.slice(2);if(args.length!==4||args[0]!=='--manifest'||args[2]!=='--session')throw Error('owned manifest/session required');
const manifest=path.resolve(args[1]),root=path.dirname(manifest),config=JSON.parse(fs.readFileSync(manifest,'utf8')),session=args[3];
if(Object.hasOwn(config,'authoredStockComponents')||Object.hasOwn(config,'authoredFiniteSources'))
 throw Error('This build requires ordinary stock sources or supported authored wheel inputs');
const privatePowertrain=validatePowertrainWorld(config);
const powertrainTarget=config.powertrainVoice===stockX80PowertrainVoice?config.eligible[0]:null;
if(config.x80ExhaustPopManifest!==undefined&&powertrainTarget?.context!=='player')
 throw Error('X80 exhaust event assets require an explicitly bound player test');
const latencyProfile=resolveLatencyProfile(config.latencyProfile);
if(latencyProfile.id==='low-latency-01'&&(config.demoProfile!=='PLAYABLE-13'||config.eligible?.length!==1||config.eligible[0].model!==0xf9300cc5||config.eligible[0].context!=='player'))throw Error('LOW-LATENCY-01 requires the Bati-player demonstration package');
validateStreetLatencySelection01(config);
const fleet=config.vehicleSourcePolicy==='catalogue-fleet-01';
const useNpcBlockWorker=config.fleetNpcSynthesis==='same-block-worker';
if(config.fleetNpcSynthesis!==undefined&&(!useNpcBlockWorker||!fleet||latencyProfile.id!=='street-01'||privatePowertrain))throw Error('Same-block NPC synthesis requires the street fleet');
const preparedOnlyFleet=config.fleetSourceAdmission==='prepared-only';
const operatingFeed=config.operatingControlFeed===true;
if(config.operatingControlFeed!==undefined&&typeof config.operatingControlFeed!=='boolean'||
   operatingFeed&&(!preparedOnlyFleet||privatePowertrain||config.worldPreparationObservation===true))
 throw Error('independent operating feed requires the prepared fleet');
if(config.fleetSourceAdmission!==undefined&&(!preparedOnlyFleet||!useNpcBlockWorker))
 throw Error('Prepared-only admission requires the ordinary fleet and an NPC worker');
const clockedEvidence=config.outputSink==='environment-observation'&&config.clockedFleetEvidence02===true&&process.env.RICHAUDIO_CLOCKED_FLEET_EVIDENCE02==='1'?
 new ClockedFleetEvidence02(root,session):null;
const pcmDiagnostic=clockedEvidence&&process.env.RICHAUDIO_CLOCKED_PCM_STAGE_TRACE01==='1'?
 new (await import('../src/acoustics/vehicle/clocked-pcm-diagnostic01.mjs')).ClockedPcmDiagnostic01(clockedEvidence.directory,session,
  {capture:process.env.RICHAUDIO_CLOCKED_PCM_REPLAY01==='1'}):null;
pcmDiagnostic?.mark('producer-startup-enter');
const npcPartitions=config.clockedNpcSynthesisPartitions;
if(npcPartitions!==undefined&&(npcPartitions!==2||!useNpcBlockWorker||!clockedEvidence))
 throw Error('Two NPC partitions require the private clocked fleet');
const npcReplyMode=config.clockedNpcReplyMode;
if(npcReplyMode!==undefined&&(!['port-event','port-pull','shared-latch'].includes(npcReplyMode)||!useNpcBlockWorker||!clockedEvidence||
   npcReplyMode==='shared-latch'&&npcPartitions!==undefined))
 throw Error('NPC reply experiments require the private clocked fleet and shared completion requires one worker');
const npcJoinDiagnostic=process.env.RICHAUDIO_CLOCKED_NPC_JOIN_DIAGNOSTIC==='1';
if(npcJoinDiagnostic&&(!clockedEvidence||!useNpcBlockWorker||!['port-event','port-pull'].includes(npcReplyMode)))
 throw Error('NPC join diagnostics require a private clocked NPC reply port');
const npcResidency=config.fleetNpcResidency;
if(npcResidency!==undefined&&(!preparedOnlyFleet||!npcResidency||Object.keys(npcResidency).length!==1||
   !Array.isArray(npcResidency.startupBanks)||npcResidency.startupBanks.length<1||npcResidency.startupBanks.length>sourcePreparationLimits10.maximumBanks||
   npcResidency.startupBanks.some(model=>typeof model!=='string'||!/^[a-zA-Z0-9_:-]{1,64}$/.test(model))||
   new Set(npcResidency.startupBanks).size!==npcResidency.startupBanks.length||npcPartitions!==undefined||
   npcJoinDiagnostic||config.x80ExhaustPopManifest!==undefined))
 throw Error('NPC residency requires bounded exact startup banks and one prepared synthesis worker');
const playerResidency=config.fleetPlayerResidency===true;
if(config.fleetPlayerResidency!==undefined&&(!playerResidency||!npcResidency||privatePowertrain))
 throw Error('Player residency requires the bounded prepared fleet and NPC residency');
const startupPlayerModels=config.startupPlayerModels;
if(startupPlayerModels!==undefined&&(!playerResidency||config.startupPlayerModel!==undefined||config.clockedX80StartupFirst!==undefined))
 throw Error('Declared startup player cohort requires player residency and a single startup policy');
const npcBoundary=npcJoinDiagnostic?{
 frames:new Uint32Array(16384),wake:new BigInt64Array(16384),
 ingress:new BigInt64Array(16384),render:new BigInt64Array(16384),blocks:0
}:null;
const qualification=normalQualification01(config,root,session);
const clockedMap=clockedEvidence&&process.env.RICHAUDIO_CLOCKED_SOUNDMAP==='1'?
 new (await import('./soundmap/clocked-map-recorder.mjs')).ClockedMapRecorder(clockedEvidence.directory,session):null;
const inside=relative=>{const p=path.resolve(root,relative);if(!p.startsWith(root+path.sep))throw Error('package path escaped');return p;};
pcmDiagnostic?.mark('source-registry-enter');
const indexedPlayer=config.stockPcmBindingMode==='role-manifests-01';
if(config.stockPcmBindingMode!==undefined&&(!indexedPlayer||!playerResidency))
 throw Error('Indexed stock PCM requires bounded player and NPC residency');
const gameSetup=await openRuntimeGameSetup(root,config);
let preparedPlacementFixture=null;
if(config.preparedPlacementFixture!==undefined){
 if(config.preparedPlacementFixture!==true||process.env.RICHAUDIO_PREPARED_PLACEMENT_FIXTURE!=='1'||
    !clockedEvidence||!gameSetup||config.acousticWorld!==false||
    config.worldPreparationObservation===true||config.demoProfile||privatePowertrain)
  throw Error('Prepared placement requires the offline compiled fixture');
 const {openPreparedPlacementScene}=await import('../src/acoustics/setup/prepared-placement-scene.mjs');
 preparedPlacementFixture=openPreparedPlacementScene(gameSetup,{session,engine:vehicleDistanceSceneOptions('authored-detail-loss-v1')});
}
const audioInputs=gameSetup?.opened??{playerManifest:inside(config.playerManifest),npcManifest:inside(config.npcManifest),
 catalog:inside(config.catalog),catalogSha256:config.catalogSha256,atlas:inside(config.atlas),profiles:inside(config.profiles)};
const assets=(indexedPlayer?loadStockPlayerAssetIndex:loadStockCatalogAssets)(audioInputs.playerManifest,
 {sustainAtlasFile:audioInputs.atlas,shareSamples:playerResidency,requireBoundCompactIndex:true,
  expectedManifestSha256:gameSetup?audioInputs.playerManifestSha256:config.bindings?.find(pin=>pin.file===config.playerManifest)?.sha256});
const playerOnlyQualification=qualification&&!fleet&&!config.eligible.some(e=>e.context==='npc');
const npcAssets=playerOnlyQualification||privatePowertrain&&powertrainTarget?.context!=='npc'?null:
 (npcResidency?loadStockNpcAssetIndex:loadStockNpcAssets)(audioInputs.npcManifest);
const stockRegistry=loadInstalledStockRegistry({catalogFile:audioInputs.catalog,catalogSha256:audioInputs.catalogSha256,assets,npcAssets,gameSetup});
const profiles=JSON.parse(fs.readFileSync(audioInputs.profiles,'utf8'));
// Resolve the donor at the bank boundary. Every gameplay frame and voice
// identity retains the observed ADDER model and generation.
const registry=powertrainTarget?stockX80PowertrainRegistry(stockRegistry,powertrainTarget):
 privatePowertrain?powertrainRegistry(stockRegistry,config.powertrainVoicing):stockRegistry;
const privateVoice=privatePowertrain?registry.resolve(config.eligible[0].model,config.eligible[0].context):null;
pcmDiagnostic?.mark('source-registry-exit');
// Prepare pure bank data and bounded untouched voices before host readiness.
// The normal eligibility selection still controls when any voice is acquired.
const startupBegan=performance.now();
let startupEligible=config.eligible;
if(config.startupPlayerModel!==undefined){
 const model=config.startupPlayerModel;
 if(!fleet||!Number.isInteger(model)||model<=0||model>0xffffffff)throw Error('Fleet startup player model must be an unsigned model hash');
 startupEligible=[{model,context:'player'},...startupEligible];
}
if(config.clockedX80StartupFirst!==undefined){
 if(!clockedEvidence||!fleet||config.clockedX80StartupFirst!==true)throw Error('X80 startup priority requires a clocked fleet fixture');
 const x80={model:0x7e8f677f,context:'player'};
 if(registry.resolve(x80.model,x80.context).status!=='available')throw Error('Verified X80 player bank unavailable before credits');
 startupEligible=[x80,...startupEligible.filter(pair=>pair.model!==x80.model||pair.context!==x80.context)];
}
const startupPairs=fleet?fleetStartupPairs10(registry,startupEligible,useNpcBlockWorker):startupEligible;
const npcStartupPairs=useNpcBlockWorker?registry.fleetPreparationPairs().filter(pair=>pair.context==='npc'):[];
const mixedNpcWorker=npcResidency||npcStartupPairs.length>1;
// Model-bound event playback still uses its verified local source. Other
// banks in a mixed package hold their plans only in the synthesis worker.
const eventNpcBank=mixedNpcWorker&&config.x80ExhaustPopManifest!==undefined?registry.resolve(0x7e8f677f,'npc').bank:null;
const remoteNpcPairs=npcStartupPairs.filter(pair=>registry.resolve(pair.model,'npc').bank!==eventNpcBank);
if(preparedOnlyFleet&&npcPartitions===2&&remoteNpcPairs.length<2)
 throw Error('Two prepared NPC owners require distinct installed NPC banks');
pcmDiagnostic?.mark('startup-source-preparation-enter');
const localStartupPairs=preparedOnlyFleet||mixedNpcWorker?startupPairs.filter(p=>p.context!=='npc'||
 eventNpcBank&&registry.resolve(p.model,'npc').bank===eventNpcBank):startupPairs;
if(eventNpcBank)localStartupPairs.unshift({model:0x7e8f677f,context:'npc'});
const permittedStartup=gameSetup&&Array.isArray(startupPlayerModels)?
 startupPlayerModels.filter(model=>registry.resolve(model,'player').status==='available'):startupPlayerModels;
const noStartupPlayer=gameSetup&&permittedStartup?.length===0;
const {preparedPairs,...sourceStartupPreparation10}=prepareStockSourcesForStartup10(registry,noStartupPlayer?[]:localStartupPairs,{preparedOnly:fleet,
 startupPlayerModels:noStartupPlayer?undefined:permittedStartup});
if(powertrainTarget&&preparedPairs.length!==1)throw Error('bound X80 bank must fit startup preparation budget before credits');
pcmDiagnostic?.mark('startup-source-preparation-exit');
// Normal product camera changes retain independently observed vehicle history.
// Explicit immutable policy selections and closed demonstration profiles retain
// their declared behavior; source expiry and listener-cut rejection still apply.
const continuityPolicy=config.continuityPolicy??(config.demoProfile?'baseline':'camera-source-01');
function authoredFleetPassage(){
 const passage=transientFixtureScene('passage'),panel=passage.tile.surfaces[0];
 const ceiling={...panel,id:'canopy',center:[0,1,5],normal:[0,0,-1],u:[1,0,0],half:[5,12]};
 // The finite index switches on above 128 supports. A tiled floor also
 // exercises triangular-footprint intersections on the same batch query.
 const floor=Array.from({length:132},(_,i)=>({...panel,id:'z-floor-'+i,
  center:[i%11-5,Math.floor(i/11)-5,0],normal:[0,0,1],u:[1,0,0],half:[.5,.5],
  footprint:[[-.5,-.5],[.5,-.5],[-.5,.5]]}));
 const surfaces=[...passage.tile.surfaces,ceiling,...floor];
 const tile=createTile({...passage.tile,surfaces},{maximumSurfaces:surfaces.length});
 return acousticScene(tile,{...passage.materials,canopy:passage.materials.east},{
  order:2,maxReflectors:16,maxPaths:64,higherOrderPaths:[['east','canopy','west'],['west','canopy','east']]});
}
async function warmNormalControl01(){
 const bank=authoredStartupBank10(),plan=prepareStockSource10(bank),began=performance.now();
 let now=0;
 const fixtureRegistry=privatePowertrain?registry:{resolve:()=>({status:'available',bank}),
  createSource:()=>new StockVehicleSource(bank,{preparation10:plan})};
 const fixture=new StockGameplay({registry:fixtureRegistry,profiles:privatePowertrain?profiles:undefined,session,now:()=>now,
  latencyProfile:latencyProfile.id,continuityPolicy,latencyDiagnostics:true,vehicleSourcePolicy:config.vehicleSourcePolicy,privatePowertrain,powertrainTarget});
 fixture.setSettings({...fixture.settings,acceleration:'cpu'});
 const blocks=fleet?48:privatePowertrain?64:24;
 let silentBlocks=0,maximumReflectedPaths=0,highestReflectionOrder=0;
 try{
  if(!privatePowertrain){
   // Exercise the ordinary no-observation startup path before the host
   // accepts credits. This engine and its encoded packets are disposable.
   fixture.captureCompleteRenderStages01=qualification!==null||clockedEvidence!==null||
    config.outputSink==='environment-observation'&&process.env.RICHAUDIO_DISCARD_DELIVERY_TRACE01==='1';
   if(clockedEvidence)fixture.pipeline.clockedStages={};
   const scratch=Buffer.alloc(4112);
   pcmDiagnostic?.mark('scratch-silent-enter');
   for(;silentBlocks<2;silentBlocks++){
    now=silentBlocks*512/48;
    encodeVehicleRa07(...await fixture.render(),silentBlocks,scratch);
    if(scratch.subarray(16).some(byte=>byte!==0))throw Error('Unexpected PCM in no-observation startup warmup');
   }
   pcmDiagnostic?.mark('scratch-silent-exit');
  }
  // Run the finite solver and stereo path mixer before the first real
  // workset arrives. Only this throwaway engine sees the authored passage.
  if(fleet||config.powertrainWorld){
   const scene=authoredFleetPassage();
   prepareBatchVisibility(scene.tile);
   fixture.pipeline.replaceScene(scene);
   fixture.sceneExpiry=scene.tile.validUntil;
   fixture.geometryAnchor={at:0,observationMs:0};
  }
  for(let i=0;i<blocks;i++){
   now=(i+silentBlocks)*512/48;
   if(i%4===0){
    const observationTicks=Math.round(now*10000);
    fixture.accept({version:1,session,listener:{version:1,session,sequence:i,generation:1,observationTicks,
     clockFrequency:10000000,gameTimeMs:Math.round(now),position:[0,0,1],velocity:[0,0,0],forward:[0,1,0],up:[0,0,1],
     valid:true,paused:false,reason:'valid',coordinates:'gta-native-unscaled',units:'native-unverified',listenerKind:'camera',velocityKind:'unavailable',sourceId:null},
     vehicles:Array.from({length:fleet?fixture.voiceLimit:1},(_,voice)=>{
      const speed=fleet?1+voice:0;
      return {id:'authored-warmup-'+voice,model:privatePowertrain?config.eligible[0].model:0xf9300cc5,context:powertrainTarget?.context??'player',generation:1,observationTicks,
       position:[1-voice*.45,1+voice+speed*now/1000,1],velocity:[0,speed,0],forward:[0,1,0],up:[0,0,1],
       operatingPoint:privatePowertrain?(i<24?.22:i<48?.84:.40):.5+voice*.04,valid:true,running:true};
     })},0);
   }
   // Prime the first diagnostic sample before the owned ring is running.
   if(config.powertrainWorld&&i%32===0)fixture.pipeline.renderer.pcmWitness=passageLevelProbe();
   try{await fixture.render();}
   finally{if(config.powertrainWorld)fixture.pipeline.renderer.pcmWitness=null;}
   const paths=fixture.pipeline.lastControl.paths;
   maximumReflectedPaths=Math.max(maximumReflectedPaths,paths.filter(p=>p.order>0).length);
   for(const p of paths)highestReflectionOrder=Math.max(highestReflectionOrder,p.order);
   if(fleet&&i%8===7)await new Promise(resolve=>setImmediate(resolve));
  }
  return {authoredBlocks:blocks,silentBlocks,authoredSourceBlocks:fixture.stageCounters.sourcePlaybackBlocks,maximumReflectedPaths,highestReflectionOrder,
   actualSourceFramesAdvanced:0,pcmQueueFramesAdded:0,milliseconds:performance.now()-began};
 }finally{await fixture.close();}
}
// The X80 source mode is opt-in until the full fleet meets the render deadline.
// Authored discard fixture only until the game-side takeover can establish
// that these same native events are withdrawn on the owned vehicle.
if(config.x80ExhaustPopManifest!==undefined&&((!clockedEvidence&&!powertrainTarget)||typeof config.x80ExhaustPopManifest!=='string'))
 throw Error('X80 exhaust pops require a bound private X80 path or clocked device-free fixture');
const x80ExhaustPops=config.x80ExhaustPopManifest===undefined?null:loadStockExhaustPops(inside(config.x80ExhaustPopManifest));
let authoredWheelRoute=null;
if(config.authoredWheelRoute!==undefined){
 if(!clockedEvidence||!preparedOnlyFleet||!useNpcBlockWorker||privatePowertrain||config.worldPreparationObservation)
  throw Error('An authored wheel route requires the prepared device-free fleet');
 const {AuthoredWheelRoute}=await import('../src/acoustics/vehicle/components/authored-wheel-route.mjs');
 authoredWheelRoute=new AuthoredWheelRoute(session,config.authoredWheelRoute);
}
const engine=new StockGameplay({registry,profiles,authoredWheelRoute,session,latencyDiagnostics:true,latencyProfile:latencyProfile.id,continuityPolicy,vehicleSourcePolicy:config.vehicleSourcePolicy,privatePowertrain,powertrainTarget,fleetReflectionPolicy:config.fleetReflectionPolicy,x80SourceQuality:config.x80SourceQuality,x80ExhaustPops,npcJoinDiagnostic}),allowed=new Set(config.eligible.map(p=>p.model+':'+p.context));
if(gameSetup)engine.applyPreparedSourceGains=applyPreparedSourceGains;
if(operatingFeed)engine.operatingControls10=new OperatingControls10(session);
// The resampling bound scans the loaded PCM once, even when the separate
// grain-data preparation has to fall back to a cold source constructor.
const requestedTuning=engine.stockResamplingStartup01(startupPairs);
const tunedStartup=fleet&&requestedTuning&&!preparedPairs.some(pair=>registry.resolve(pair.model,pair.context).bank===requestedTuning.bank)?null:requestedTuning;
const tunedStartupPair=tunedStartup?.pair;
let sourceResamplingPreparation;
if(tunedStartup){
 const {bank,resampling}=tunedStartup;
 const began=performance.now(),targetPeakBounds={engine:.98,exhaust:.86},maximumPeakBounds={engine:0,exhaust:0};
 for(const role of stockRoles)for(const mode of stockModes){
  const bound=prepareStockResamplingPeakBound(bank.layers[role][mode],resampling,targetPeakBounds[role]);
  if(!Number.isFinite(bound)||bound>targetPeakBounds[role])throw Error('certified X80 '+role+' resampling peak unavailable before source startup');
  maximumPeakBounds[role]=Math.max(maximumPeakBounds[role],bound);
 }
 sourceResamplingPreparation={quality:resampling,layers:stockRoles.length*stockModes.length,maximumPeakBounds,milliseconds:performance.now()-began};
}
const fleetReflectionTrains=fleet&&config.acousticWorld?.installedReflectionTrains===true;
// The host has already read the user's acceleration setting. Give device
// discovery its own startup time, before a dense workset needs its first
// visibility query. The ordinary auto selector still measures actual batches.
const startupAcceleration=process.env.RICHAUDIO_FLEET_STARTUP_ACCELERATION;
if(fleetReflectionTrains&&['auto','gpu'].includes(startupAcceleration)){
 engine.pipeline.setAcceleration(startupAcceleration);
 engine.pipeline.backend.start();
}
let npcBlockReady=null,preparedNpc=null,remotePreparedPairs=[];
const fleetSourceBudget10=playerResidency?
 new (await import('../src/acoustics/vehicle/fleet-source-budget10.mjs')).FleetSourceBudget10(()=>registry.preparationDiagnostics10()):null;
if(useNpcBlockWorker&&(!gameSetup||npcStartupPairs.length)){
 const pairs=mixedNpcWorker?remoteNpcPairs:(preparedOnlyFleet?npcStartupPairs:preparedPairs.filter(pair=>pair.context==='npc'));
 const {NpcBlockWorker,deferPreparedNpcWorker10}=await import('../src/acoustics/vehicle/npc-block-worker.mjs');
 const common={session,npcManifest:audioInputs.npcManifest,partitions:npcPartitions??1,
  replyMode:npcReplyMode??'worker-event',joinDiagnostic:npcJoinDiagnostic};
 const used=sourceStartupPreparation10.sourcePreparation10,maximumBytes=used.maximumBytes-used.bytes,maximumBanks=used.maximumBanks-used.banks;
 if(npcResidency){
  const {NpcBankResidency10}=await import('../src/acoustics/vehicle/npc-bank-residency10.mjs');
  const knownBanks=pairs.map(({model,context})=>registry.resolve(model,context).bank);
  let startupBanks=npcResidency.startupBanks.map(model=>knownBanks.find(bank=>bank.model===model));
  if(gameSetup){
   startupBanks=startupBanks.filter(Boolean);
   if(!startupBanks.length)startupBanks=knownBanks.slice(0,1);
  }
  const createWorker=(banks,reservation)=>new NpcBlockWorker({...common,
   maximumBanks:reservation?.banks??maximumBanks,maximumPreparationBytes:reservation?.bytes??maximumBytes,
   banks:banks.map(bank=>({bank,options:engine.stockSourceOptions01(bank)}))});
  engine.npcBlockWorker=engine.npcBankResidency10=new NpcBankResidency10({
   banks:knownBanks,startupBanks,maximumBytes,maximumBanks,createWorker,now:()=>engine.now(),budget:fleetSourceBudget10});
  npcBlockReady=await engine.npcBlockWorker.ready;
 }else if(mixedNpcWorker){
  if(maximumBytes>0&&maximumBanks>0){
   const banks=pairs.map(({model,context})=>{
    const {bank}=registry.resolve(model,context);return {bank,options:engine.stockSourceOptions01(bank)};
   });
   engine.npcBlockWorker=new NpcBlockWorker({...common,banks,maximumBanks,maximumPreparationBytes:maximumBytes});
   npcBlockReady=await engine.npcBlockWorker.ready;
   const readyModels=new Set(npcBlockReady.banks.map(({model})=>model));
   remotePreparedPairs=pairs.filter(({model,context})=>readyModels.has(registry.resolve(model,context).bank.model));
  }else{
   npcBlockReady={ready:false,banks:[],bytes:0,unpreparedBanks:pairs.map(({model,context})=>({
    model:registry.resolve(model,context).bank.model,reason:maximumBanks<=0?'banks':'bytes',maximum:0}))};
  }
 }else if(pairs.length){
  const {bank}=registry.resolve(pairs[0].model,'npc');
  const workerOptions={...common,bank,options:engine.stockSourceOptions01(bank)};
  if(preparedOnlyFleet){
   if(maximumBytes>0&&maximumBanks>0)preparedNpc={...pairs[0],bank,maximumBytes,
    createWorker:deferPreparedNpcWorker10({...workerOptions,maximumPreparationBytes:maximumBytes})};
  }else{
   engine.npcBlockWorker=new NpcBlockWorker(workerOptions);
   npcBlockReady=await engine.npcBlockWorker.ready;
  }
 }
}
if(fleet)engine.requireFleetBankPreparation10([...preparedPairs,...remotePreparedPairs]);
if(preparedOnlyFleet)engine.requirePreparedFleetVoices10(preparedNpc,Boolean(gameSetup&&playerResidency));
if(playerResidency){
 const {startPlayerSourcePreparation10}=await import('../src/acoustics/vehicle/player-source-prepare10.mjs');
 const bankBytes=new Map();
 for(const {model,context} of localStartupPairs){
  if(context!=='player')continue;
  const {bank}=registry.resolve(model,context);
  // Special event and bandlimited sources retain their existing bound startup policy.
  if(bank.model==='prototipo'||bankBytes.has(bank))continue;
  if(indexedPlayer){
   const charge=indexedPlayerPcm10(bank);
   if(charge.minimumPlanBytes<=sourcePreparationLimits10.maximumBytes)
    bankBytes.set(bank,{...charge,knownBytes:registry.preparedSourcePlan10(bank)?.bytes});
   else if(!sourceStartupPreparation10.unpreparedBanks.some(row=>row.context==='player'&&row.bank===bank.model))
    sourceStartupPreparation10.unpreparedBanks.push({bank:bank.model,context:'player',reason:'bytes',
     maximum:sourcePreparationLimits10.maximumBytes,fallback:'native-plan-unavailable'});
   continue;
  }
  try{bankBytes.set(bank,registry.preparedSourcePlan10(bank)?.bytes??measureStockSourcePreparation10(bank));}
  catch(error){
   if(!(error instanceof SourcePreparationBudgetError10))throw error;
   // Keep the existing startup rejection visible without treating a plan
   // that cannot fit even alone as eligible for an on-demand replacement.
   if(!sourceStartupPreparation10.unpreparedBanks.some(row=>row.context==='player'&&row.bank===bank.model))
    sourceStartupPreparation10.unpreparedBanks.push({bank:bank.model,context:'player',reason:error.kind,maximum:error.maximum,fallback:'native-plan-unavailable'});
  }
 }
 engine.requirePlayerBankResidency10({bankBytes,budget:fleetSourceBudget10,
  idle:()=>!busy&&!stopped&&credits===0&&!pendingSnapshot,
  prepare:({bank,options},maximumBytes)=>startPlayerSourcePreparation10({bank,options,maximumBytes})});
}
pcmDiagnostic?.mark('scratch-warmup-enter');
const normalControlWarmup=latencyProfile.id==='street-01'||privatePowertrain?await warmNormalControl01():null;
pcmDiagnostic?.mark('scratch-warmup-exit');
const warmNormalVoices=latencyProfile.id==='street-01'||privatePowertrain;
let startupVoicePairs=fleet?(useNpcBlockWorker&&!mixedNpcWorker?preparedPairs.filter(p=>p.context!=='npc'):preparedPairs):
 warmNormalVoices&&!sourceStartupPreparation10.unpreparedBanks.length?startupPairs:[];
// The tuned source still shares its bank's native timing tables when the
// grain-plan budget is full. Warm one untouched voice within the same cap.
if(tunedStartupPair&&!startupVoicePairs.includes(tunedStartupPair)&&startupVoicePairs.length<(fleet?8:2))
 startupVoicePairs=[...startupVoicePairs,tunedStartupPair];
const voicePreparationStarted=performance.now();
const startupVoices=startupVoicePairs.length?engine.prepareStartupVoices01(startupVoicePairs):0;
const startupVoiceMilliseconds=performance.now()-voicePreparationStarted;
const startupVoiceBindings=startupVoicePairs.map(({model,context})=>({model,context,bank:registry.resolve(model,context).bank.model}));
if(powertrainTarget&&startupVoices!==1)throw Error('untouched X80 voice preparation required before credits');
if(sourceResamplingPreparation)sourceResamplingPreparation.untouchedVoicePrepared=startupVoicePairs.includes(tunedStartupPair);
const powertrainVoiceEvidence=privatePowertrain?new PowertrainVoiceEvidence():null;
const startupDevice=fleetReflectionTrains?{
 hostSelection:startupAcceleration??null,initializationAttempts:engine.pipeline.backend.attempts,
 hardwareReady:engine.pipeline.backend.warmupMs!==null,initializationMs:engine.pipeline.backend.initializationMs,
 warmupMs:engine.pipeline.backend.warmupMs
}:null;
const installedSceneEngine={
 order:2,maxPaths:64,maxReflectors:16,...vehicleDistanceSceneOptions('authored-detail-loss-v1'),
 ...(config.powertrainWorld===true||fleetReflectionTrains||clockedEvidence&&config.acousticWorld?.installedReflectionTrains===true
  ?{installedReflectionTrains:true}:{}),
};
let taggedPowertrainPaths=null;
let passageLevels=null;
// Sample 32 stereo instants in one block per ~0.5 s. Each group sums the
// actual mixed terms, including release tails, before calculating RMS.
function passageLevelProbe(){
 const pressure=new Float64Array(4),energy=new Float64Array(2);
 let count=0;
 return {sampleStride:16,path(slot,left,right){
  const index=slot.id.includes(':direct:g')?0:2;
  pressure[index]+=left;pressure[index+1]+=right;
 },output(_frame,gain,master,limiter){
  const scale=gain*master*limiter;
  for(let i=0;i<2;i++)energy[i]+=(pressure[2*i]**2+pressure[2*i+1]**2)*scale**2;
  pressure.fill(0);count++;
 },levels(){return {samples:count,directStereoRms:Math.sqrt(energy[0]/Math.max(1,2*count)),
  reflectedStereoRms:Math.sqrt(energy[1]/Math.max(1,2*count))};}};
}
clockedEvidence?.ready({...(npcBlockReady?{npcBlockReady}:{}),milliseconds:performance.now()-startupBegan,startupVoices,startupVoiceMilliseconds,startupVoiceBindings,...sourceStartupPreparation10,sourceResamplingPreparation,normalControlWarmup,startupDevice});
engine.pipeline.simulation.captureInstalledPaths01=config.acousticPathEvidence01===true;
let credits=0,busy=false,stopped=false,sequence=0,pendingSnapshot=null,pendingSettings=null,pendingGeometry=null,clock=null,lastFrame=null,latestGeometryRevision=0,latencyRows=0,latencyRowsOmitted=0;
let creditsReceived=0,rendersStarted=0,packetsProduced=0,packetsWritten=0,settleTerminalPump=null,pumpTerminalFault=null;
const operatingRows=operatingFeed&&clockedEvidence&&process.env.RICHAUDIO_OPERATING_DELIVERY_TRACE10==='1'?[]:null;
const operatingReadback=operatingRows?(state,batch,sample)=>{
 if(operatingRows.length<65536)operatingRows.push({state,block:sequence,sequence:batch.sequence,poseSequence:batch.poseSequence,
  context:sample.context,id:sample.id,generation:sample.generation,observedQpc:sample.observedQpc,expiresQpc:sample.expiresQpc});
}:null;
const pendingOperating=operatingFeed?new PendingOperating10(session,operatingReadback):null;
if(operatingReadback)engine.operatingSelection10=(control)=>{
 operatingReadback('selected-left',control.left,control.left);
 if(control.right)operatingReadback('selected-right',control.right,control.right);
};
if(operatingFeed)engine.operatingHostNowQpc=()=>clock?Math.floor(clock.ticks+(performance.now()-clock.at)*clock.frequency/1000):null;
let appliedSettings=null;
const traceDelivery=(privatePowertrain||config.outputSink==='environment-observation')&&process.env.RICHAUDIO_DISCARD_DELIVERY_TRACE01==='1';
engine.captureCompleteRenderStages01=qualification!==null||traceDelivery||clockedEvidence!==null;
if(clockedEvidence)engine.pipeline.clockedStages={};
if(clockedEvidence&&process.env.RICHAUDIO_CLOCKED_PCM_WITNESS==='1')clockedEvidence.enablePcmWitness(engine.pipeline.renderer);
const appliedArrivalTarget=process.env.RICHAUDIO_CLOCKED_APPLIED_ARRIVALS01;
if(appliedArrivalTarget&&(!clockedEvidence||!fleet||privatePowertrain||config.worldPreparationObservation===true))
 throw Error('Applied arrival tracing requires a private clocked discard fleet');
const appliedArrivalWitness=appliedArrivalTarget?
 new (await import('../src/acoustics/vehicle/applied-arrival-witness01.mjs')).AppliedArrivalWitness01(engine,
  {vehicleId:appliedArrivalTarget,downstream:clockedEvidence.pcmWitness}):null;
if(appliedArrivalWitness)engine.pipeline.renderer.pcmWitness=appliedArrivalWitness;
if(clockedEvidence&&process.env.RICHAUDIO_CLOCKED_TAIL04==='1')engine.tailLatency04=enableStockGrainTiming04();
if(pcmDiagnostic){
 pcmDiagnostic.attach(engine.pipeline.renderer);
 engine.pipeline.pcmDiagnostic01=pcmDiagnostic;
 engine.pcmDiagnostic01=pcmDiagnostic;
}
let deliveryDrops=0;
function delivery(phase,id,at,began=0,render=0){
 if(process.stderr.writableLength>=4096){deliveryDrops++;return;}
 // A short best-effort record. Never await diagnostic backpressure.
 process.stderr.write(`delivery01|${phase}|${id}|${at}|${began}|${render}|${credits}|${deliveryDrops}\n`);
}
let viewer=false,viewerClient=null,soundMapRecordingRequest01=false,soundMapBackgroundRequest01=false;engine.telemetry=new SoundMapTelemetry({enabled:!!clockedMap});
if(clockedMap&&appliedArrivalWitness){
 // The normal 16-block sampling cadence can skip a short retained arrival.
 // Only the private verifier enables a per-block opportunity, and it still
 // leaves a busy or full recorder alone rather than blocking the producer.
 const telemetry=engine.telemetry,begin=telemetry.begin.bind(telemetry);
 telemetry.begin=(simulation,now)=>{
  if(simulation.stats.inFlightActive&&appliedArrivalWitness.sampleStride===1&&
     !clockedMap.busy&&!clockedMap.full&&!clockedMap.error){
   telemetry.skipSample=false;
   telemetry.lastCaptureMs=-Infinity;
  }
  return begin(simulation,now);
 };
}
let privateMapAvailable=false;
const soundMapRequired01=()=>(viewer&&(!privatePowertrain||privateMapAvailable))||soundMapRecordingRequest01||soundMapBackgroundRequest01||!!clockedMap;
const soundMapDemandStatus01=()=>({viewer,recordingRequested:soundMapRecordingRequest01,backgroundRequested:soundMapBackgroundRequest01,required:soundMapRequired01(),geometry:soundMapRequired01()?installedSoundMapGeometryState01(engine.pipeline.simulation.scene):'not-requested',recordingStartedByProducer:false});
const evidence=qualification?openNormalQualificationEvidence01(root,session,error=>{process.exitCode=1;setImmediate(()=>finish(error));}):null;
let latestSceneDecision01=null,latestPreparedScene01=null;
const mapObservation=config.worldPreparationObservation===true;
let appliedMap=null,startMapScene=null,retiringMapScene=null,mapProof=null,mapLookup=null,mapWorkerClosureUnknown=false;
const mapDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const sameAppliedWindow=(a,b)=>a&&b&&a.requestId===b.requestId&&a.bindingEpoch===b.bindingEpoch&&a.generation===b.generation;
engine.onInstalledSceneDiagnostic01=record=>{
 evidence?.record({type:'consumer-scene-decision',...record});
 clockedEvidence?.sceneApplication01(record);
 if(record.requestId===latestPreparedScene01?.requestId)latestSceneDecision01={requestId:record.requestId,reason:record.reason};
};
const packet=Buffer.alloc(4112),log=v=>{
 evidence?.record(v);
 process.stderr.write(JSON.stringify(v)+'\n');
};
let installedScenes=null,worldStatus={stage:'partial/unsupported',installedWorldVerified:false,genuineResourceVerified:false,reason:config.demoProfile?'closed-demonstration-profile':'world-cache-not-prepared',preparation:{completedEligibleTiles:0,eligibleTiles:0,totalTiles:0}};
let processingOverrunRows=0,processingOverrunRowsOmitted=0,worldAdmissionRows=0,worldAdmissionRowsOmitted=0;
// The normal plugin's existing warmup supervisor owns discovery/decoding. This
// worker consumes that same persisted cache independently of PCM credits. No
// archive decode or cache read is performed by pump() or an audio callback.
if(!config.demoProfile&&config.acousticWorld!==false){
 const c=config.acousticWorld??{},worldRoot=c.cacheRoot??'.local/plugin-world-warmup';
 const retained=c.retainedManifestSHA256===undefined?{}:{
  expectedManifestSHA256:c.retainedManifestSHA256,catalogSHA256:c.catalogSHA256,resourceIds:c.resourceIds,
 };
 // A prepared package can explicitly reuse its supervisor's private cache.
 // Its two relative metadata paths cannot escape that declared cache root.
 const privateCacheRoot=c.privateCacheRoot===undefined?root:path.resolve(c.privateCacheRoot);
 if(c.privateCacheRoot!==undefined&&(!path.isAbsolute(c.privateCacheRoot)||!privateCacheRoot.split(path.sep).includes('.local')))throw Error('explicit private installed-world cache root');
 const derivedCacheRoot=c.derivedCacheRoot===undefined?undefined:path.resolve(c.derivedCacheRoot);
 if(c.derivedCacheRoot!==undefined&&(!path.isAbsolute(c.derivedCacheRoot)||!derivedCacheRoot.split(path.sep).includes('.local')))throw Error('explicit private derived-world cache root');
 const worldInside=relative=>{if(typeof relative!=='string'||path.isAbsolute(relative))throw Error('relative installed cache metadata path');const p=path.resolve(privateCacheRoot,relative);if(!p.startsWith(privateCacheRoot+path.sep))throw Error('installed cache metadata escaped');return p;};
 // Match the bounded query's maximum resource count so a repeated dense
 // workset can warm instead of evicting its own sources on every scan.
 const standardWorldConfig=()=>({manifestPath:worldInside(c.manifestPath??worldRoot+'/geometry/manifest.json'),catalogPath:worldInside(c.catalogPath??worldRoot+'/resolved/resolved-catalog.json'),expectedGameSHA256:config.gameSha256,
  ...retained,
  ...(c.catalogSHA256?{expectedCatalogSHA256:c.catalogSHA256}:{}),...(derivedCacheRoot?{privateRoot:derivedCacheRoot}:{}),...(!qualification&&(c.initialObservationPath!==undefined||c.privateCacheRoot===undefined)?{initialObservationPath:worldInside(c.initialObservationPath??worldRoot+'/geometry/initial-observation01.json')}:{ }),maximumResidentResources:16});
 const startReader=worldConfig=>{
 installedScenes=new InstalledSceneService01({config:worldConfig,session,includeStatusHistory:false,onStatus:s=>{
  worldStatus={stage:s.stage,installedWorldVerified:false,genuineResourceVerified:s.genuineResourceVerified===true,preparation:s.preparation??{completedEligibleTiles:0,eligibleTiles:0,totalTiles:0},
   reason:s.reason??s.failure??s.worker?.failure??null,residentResources:s.residentResources??0,resourceLoads:s.resourceLoads??0,controller:s.worker??s.controller??null,coverageStates:s.coverageStates??null,initialPreparationPriority:s.initialPreparationPriority??null,localReadiness:s.localReadiness??null,cacheTimings:s.cacheTimings??null};
  if(qualification&&s.worker?.failed&&!stopped)setImmediate(()=>finish(Error(s.worker.failure??'installed world worker failed'),'world-worker-fault'));
 },onScene:(scene,receipt)=>{
  const metadata=installedStaticSceneMetadata01(scene),profile=receipt.lifecycle01.workerProfile01;
  clockedEvidence?.sceneCandidate(receipt, metadata);
  latestPreparedScene01={requestId:receipt.requestId,generation:receipt.generation,epoch:installedScenes.validationEpochUtc01,catalogue:receipt.catalogSHA256,
   interiorKey:receipt.cameraInteriorKey01,expiresAt:receipt.expiresAt,
   surfaces:metadata.activeSurfaces,reason:metadata.localReadiness.firstBlocker==='placement-or-activation-withheld'?
    ['conditional-mapgroup-activation-unknown','collision-layer-activation-unknown','unresolved-interior-activation'].find(r=>metadata.uncertaintyByReason01[r]>0)??metadata.localReadiness.firstBlocker:
    metadata.localReadiness.firstBlocker};
  if(worldAdmissionRows<2400&&process.stderr.writableLength<16384){log({type:'installed-world-producer-admission',requestId:receipt.requestId,nodeAtMs:traceDelivery?performance.now():undefined,validationMs:receipt.validationMs,elapsedSinceRequestMs:receipt.admissionMs,workerPreparationMs:receipt.workerPreparationMilliseconds,prepareSoundMapGeometry01:receipt.prepareSoundMapGeometry01,soundMapPreparationMilliseconds:profile?.soundMapPreparationMilliseconds??null,scope:'validation is on producer; worker preparation is concurrent, not additive audio latency',
   ...(config.acousticPathEvidence01===true?{generation:receipt.generation,localReadiness:metadata.localReadiness,interiorSurfaceCount:metadata.interiorSurfaceCount01,uncertainty:metadata.uncertaintyByReason01,resources:scene.observationModel.evidence,
    stages:{staticMs:profile.staticPreparationMilliseconds,queryMs:profile.staticPreparation?.resourceQueryMs,windowMs:profile.windowMilliseconds,encodeMs:profile.encodeMilliseconds,transferMs:profile.transferPreparationMilliseconds,transportMs:receipt.lifecycle01.workerTransportMilliseconds}}:{})});worldAdmissionRows++;}else worldAdmissionRowsOmitted++;
  evidence?.record({type:'source-proof',requestId:receipt.requestId,observationKey:scene.tile.observationKey,listenerAnchor:scene.tile.listenerAnchor,
   localReadiness:installedStaticSceneMetadata01(scene).localReadiness,
   catalogue:receipt.catalogSHA256,proofEpoch:qualification.epoch,surfaces:scene.tile.surfaces.length,resources:scene.observationModel.evidence});
  // An observed live snapshot remains authoritative until its own lease ends.
  if(engine.pipeline.simulation.scene.observationModel?.kind==='conditional-observed-model'&&engine.sceneExpiry>performance.now())return;
  if(!scene.tile.surfaces.length)return;
  engine.queueInstalledStaticScene01(scene,receipt,{prepareStaticPaths01:!busy&&credits===0});
 }});
 return engine.bindInstalledSceneService01(installedScenes);
 };
 if(mapObservation)startMapScene=(proof,workspace)=>{
  startReader({...workspace,expectedGameSHA256:config.gameSha256,expectedManifestSHA256:proof.manifest,
   expectedCatalogSHA256:proof.catalogue,maximumResidentResources:16});
 };
 else await startReader(standardWorldConfig());
}
function updateMapPreparationProof(frame){
 if(!startMapScene||mapWorkerClosureUnknown)return;
 const {worldPreparationStartedUtc:epoch,worldPreparationManifestSha256:manifest,
  worldPreparationCatalogueSha256:catalogue,worldPreparationRevision:revision}=frame;
 const valid=epoch&&mapDigest(manifest)&&mapDigest(catalogue)&&Number.isSafeInteger(revision)&&revision>0;
 const same=valid&&mapProof?.revision===revision&&mapProof.epoch===epoch&&mapProof.manifest===manifest&&mapProof.catalogue===catalogue;
 if(!same&&installedScenes){
  const previous=installedScenes;
  engine.detachInstalledSceneService01(previous,'map-preparation-proof-changed');
  installedScenes=null;
  retiringMapScene=previous.close().then(result=>{
   mapWorkerClosureUnknown=!result.workerJoined;
  },()=>{mapWorkerClosureUnknown=true;}).finally(()=>{retiringMapScene=null;});
 }
 if(!same)mapProof=valid?{epoch,manifest,catalogue,revision}:null;
 if(!mapProof||installedScenes||retiringMapScene||mapLookup?.pending)return;
 if(mapLookup?.proof!==mapProof){
  const lookup={proof:mapProof,pending:true,workspace:null};
  mapLookup=lookup;
  void readWorldPreparationCache01(root,config).then(workspace=>{
   lookup.workspace=workspace;
   if(!workspace&&lookup.proof===mapProof)worldStatus.reason='map-workspace-not-configured';
  },()=>{if(lookup.proof===mapProof)worldStatus.reason='map-workspace-binding-unverified';}).finally(()=>{lookup.pending=false;});
  return;
 }
 if(mapLookup.workspace)startMapScene(mapProof,mapLookup.workspace);
}
let measurementReady=null,readinessStreak=null;
function checkMeasurementReadiness(d){
 const anchor=qualification?.anchor, accepted=lastFrame;
 if(!anchor||measurementReady||stopped)return;
 const at=performance.now(),frame=accepted?.frame,listener=frame?.listener;
 const age=listener?accepted.age+at-accepted.at:Infinity;
 const camera=listener?.valid&&!listener.paused&&age<=250&&(accepted.validUntil===null||at<accepted.validUntil);
 const nearby=camera&&Math.hypot(...listener.position.map((v,i)=>v-anchor.position[i]))<=anchor.radius;
 const vehicle=nearby&&frame.vehicles.find(v=>v.model===0xf9300cc5&&v.context==='player'&&v.valid&&v.running&&v.riderAttached&&
  age+(listener.observationTicks-v.observationTicks)*1000/listener.clockFrequency<=250);
 const scene=d.installedGeometry?.activeSurfaces>0&&engine.pipeline.simulation.scene.observationModel?.evidence?.some(row=>row.resourceId===anchor.resourceId);
 const source=vehicle&&d.sourceStates.find(s=>s.id===vehicle.id&&s.generation===vehicle.generation&&s.context==='player'&&s.running&&s.dryPeak>0);
 if(!source||!scene){readinessStreak=null;return;}
 if(readinessStreak?.id!==vehicle.id||readinessStreak?.generation!==vehicle.generation)readinessStreak={id:vehicle.id,generation:vehicle.generation,count:0,sequence:-1,sourceFrame:-1};
 if(readinessStreak.sequence===listener.sequence||source.sourceFrame<=readinessStreak.sourceFrame)return;
 readinessStreak.sequence=listener.sequence;
 readinessStreak.sourceFrame=source.sourceFrame;
 if(++readinessStreak.count<3)return;
 measurementReady={at,utc:new Date().toISOString(),sequence:listener.sequence,renderSequence:(sequence-1)>>>0,position:listener.position,resourceId:anchor.resourceId,
  vehicleId:vehicle.id,vehicleGeneration:vehicle.generation,activeSurfaces:d.installedGeometry.activeSurfaces,proofEpoch:qualification.epoch};
 log({type:'phase1-measurement-ready',...measurementReady});
}
function status(){const d=engine.diagnostics(),b=d.pipeline.backend,q=d.quality,readiness=d.environmentalReadiness01;
 checkMeasurementReadiness(d);
 const mapRemainingMs=appliedMap&&sameAppliedWindow(readiness.active,appliedMap.active)&&!stopped?
  Math.floor(appliedMap.expiresAt-performance.now()):0;
 const taggedVehicle=config.powertrainWorld?engine.slots.find(slot=>slot.source)?.vehicle:null;
 const currentTaggedPaths=taggedPowertrainPaths&&taggedVehicle&&taggedPowertrainPaths.vehicleId===taggedVehicle.id&&
  taggedPowertrainPaths.vehicleGeneration===taggedVehicle.generation&&taggedPowertrainPaths.revision===taggedVehicle.powertrainRevision&&
  taggedPowertrainPaths.observationKey===engine.pipeline.simulation.scene?.tile?.observationKey?taggedPowertrainPaths:null;
 const consumerWorldStage=readiness.state==='active'?(readiness.renewalQualified?'active-conditional-local-scene':'active-local-scene-renewal-at-risk'):readiness.state==='lost'?'local-scene-continuity-lost':['stopping','stopped'].includes(readiness.state)?readiness.state:readiness.managed?'preparing-local-scene':worldStatus.stage;
 const descriptor=path.join(root,'.local/soundmap/service.json');
 if(privatePowertrain){
  const available=fs.existsSync(descriptor);
  if(privateMapAvailable!==available){
   privateMapAvailable=available;
   engine.telemetry.enabled=soundMapRequired01();
   engine.updateInstalledConsumerWorkload01();
  }
 }
 try{if(soundMapRequired01()&&(!viewerClient||viewerClient.closed)&&fs.existsSync(descriptor))viewerClient=new SoundMapClient(descriptor);if(!soundMapRequired01()&&viewerClient){viewerClient.close().catch(()=>{});viewerClient=null;}}catch{}
 log({type:'gameplay-status',status:{featureProfile:'STREET-01-main',requestedQuality:q.requestedQuality,activeQuality:q.activeQuality,pathBudget:engine.pipeline.renderer.maxPathsPerSource,
  ...(appliedSettings?{appliedSettings}:{}),
  ...(mapRemainingMs>0?{appliedMap:{...appliedMap.receipt,validUntilUnixMs:Date.now()+mapRemainingMs}}:{}),
  requestedAcceleration:b.requestedAcceleration,activeAcceleration:b.activeAcceleration,gpuDevice:b.gpuDevice,gpuCapability:b.gpuResultsApplied>0?'hardware-directcompute':'unestablished',gpuResultsApplied:b.gpuResultsApplied??b.totals?.gpuResultsApplied??0,
  droppedResults:b.droppedResults??b.totals?.droppedResults??0,qualityDeadlineMisses:d.deadlineMisses,activeSources:d.active,activeVehicles:d.active,activeEmitters:d.active*2+(d.airflow?.exteriorSources??0),sourceBudget:d.activeLimit,
  integrationMode:d.mode,nativeReplacement:false,continuityPolicy,geometryMode:d.geometry,processingMaximumMs:d.maximumProcessingMs,
  completeRenderMaximumMs:d.maximumCompleteRenderMs??0,completeRenderHeadroomMisses:d.completeRenderHeadroomMisses??0,completeRenderHardMisses:d.completeRenderHardMisses??0,
  processingOverrunRows,processingOverrunRowsOmitted,worldAdmissionRows,worldAdmissionRowsOmitted,sourceHistoryBytes:d.pipeline.sourceHistoryBytes,memoryBytes:d.memory.rss,
  clippedSamples:0,limitedSamples:d.pipeline.renderer.limited,missingHistory:d.pipeline.renderer.missingHistory,headroomPathsOmitted:d.headroomPathsOmitted,
  richAudioEnabled:engine.settings.enabled,outputLevel:engine.settings.volume,earlyReflections:engine.settings.reflections,airflowEnabled:engine.settings.airflowEnabled,airflowLevel:engine.settings.airflowLevel,airflow:d.airflow,acousticWorld:{...worldStatus,stage:consumerWorldStage,preparationStage:worldStatus.stage,cacheLocalReadiness:worldStatus.localReadiness,localReadiness:{state:readiness.state,renewalQualified:readiness.renewalQualified===true},environmentalReadiness01:readiness},
  soundMapDemand01:soundMapDemandStatus01(),
  listenerState:d.listenerState,selectedPaths:d.selectedPaths,reflectionPathsSelected:engine.pipeline.lastControl?.paths.filter(p=>p.order>0).length??0,
  phase1MeasurementReady:measurementReady,directUnknownFallbackPaths:engine.pipeline.lastControl?.paths.filter(p=>p.coverageFallback==='conditional-direct-unknown-coverage').length??0,
  installedScene:d.installedGeometry?{activeSurfaces:d.installedGeometry.activeSurfaces,surroundingSurfaces:d.installedGeometry.surroundingSurfaces01,selectedResources:d.installedGeometry.selectedResources,omittedSurfaces:d.installedGeometry.omittedSurfaces,requestedRadius:d.installedGeometry.requestedRadius,activeRadius:d.installedGeometry.activeRadius,worksetLimited:d.installedGeometry.worksetLimited,coverage:d.installedGeometry.coverage,sourceCatalogueSHA256:d.installedGeometry.sourceCatalogueSHA256,runtimeActivationVerified:false}:null,
  installedPropagation:{...engine.pipeline.simulation.installedPropagation01,
   ...(config.acousticPathEvidence01===true&&d.installedGeometry?{paths:config.powertrainWorld?currentTaggedPaths:engine.pipeline.simulation.lastInstalledPaths01??null,
    reflectionSearch:d.installedGeometry.reflectionSearch01,uncertainty:d.installedGeometry.uncertaintyByReason01,
    unpreparedExterior:d.installedGeometry.unpreparedExterior01}:{} )},
  outputPeak:d.outputPeak,sourceStates:gameSetup?d.sourceStates.map(s=>({...s,selection:registry.resolve(s.model,s.context).selection})):d.sourceStates,
  ...(gameSetup?{gameSetup:{profile:gameSetup.profile,policy:gameSetup.policy,generationId:gameSetup.generationId,receiptSha256:gameSetup.receiptSha256,
   audioIndex:gameSetup.audioIndex,setupReceiptBytesRead:gameSetup.indexBytesRead,setupFilesBytesRead:gameSetup.metrics.setupFileBytesRead,
   liveMountObserved:false,nativeAssignments:0}}:{}),
  stageCounters:d.stageCounters,...(fleet?{fleetPopulation:d.fleetPopulation,lifecycle:d.lifecycle}:{}),
  ...(engine.npcBankResidency10?{npcBankResidency:engine.npcBankResidency10.diagnostics()}:{}),
  ...(engine.playerBankResidency10?{playerBankResidency:engine.playerBankResidency10.diagnostics()}:{}),
  ...(privatePowertrain?{playoutTiming:engine.powertrainTiming()}:{}),
  ...(config.powertrainWorld?{passageSample:{producerBlock:sequence,nodeMs:performance.now(),
   camera:engine.sample?.state?.position??null,revRatio:taggedVehicle?.operatingPoint??null,
   outputRevision:taggedVehicle?.powertrainRevision??null,reflectedOrders:currentTaggedPaths?.selectedByOrder??null,
   observationKey:engine.pipeline.simulation.scene?.tile?.observationKey??null,
   stage:consumerWorldStage,completeRenderHardMisses:d.completeRenderHardMisses??0,levels:passageLevels}}:{}),
  ...(powertrainVoiceEvidence?{powertrainEvidenceFrame:sequence}:{}),
  fallbackReason:d.geometry==='conditional-direct-unobserved-space-assumed-clear'?'Additive; conditional direct sound without collision coverage':b.fallbackReason,
  controlDelayMs:d.controlDelayMs,propagationLimitSeconds:2,arrivals:d.arrivals,retired:d.retired,latencyRows,latencyRowsOmitted,...(latencyProfile.id==='baseline'?{}:{latencyProfile:latencyProfile.id,producerCreditBlocks:latencyProfile.producerCreditBlocks})}});
 // A full high-rev trace and a mapped reflection snapshot can exceed the
 // diagnostic pipe's per-record bound together. Both belong to this status.
 if(powertrainVoiceEvidence)log({type:'powertrain-voice-evidence',frame:sequence,voice:powertrainVoiceEvidence.report()});
}
function finish(error,reason=error?'producer-fault':'graceful-stop'){if(stopped)return;const stopAt=performance.now();stopped=true;
 const pumpClosed=busy?new Promise(resolve=>{settleTerminalPump=resolve;}):null;
 engine.beginStopInstalledScene01(stopAt,error?'producer-error':'stop-intent');
 const world=installedScenes;installedScenes=null;
 if(viewerClient){viewerClient.close().catch(()=>{});viewerClient=null;}viewer=false;soundMapRecordingRequest01=false;soundMapBackgroundRequest01=false;status();if(error){log({type:'gameplay-error',code:error.message});process.exitCode=1;}if(qualification)log({type:'producer-terminal',reason,error:error?.message??null,worldWorkerOwned:world!==null});input.close();process.stdin.pause();
 void (async()=>{
  // An unfinished render must observe stopped before submitting PCM. Keep
  // its bounded worker and any underway stdout callback alive until it settles.
  if(pumpClosed)await pumpClosed;
  try{await engine.close();if(useNpcBlockWorker)log({type:'npc-render-worker-joined'});}
  catch(e){log({type:'producer-close-failed',reason:e.message});process.exitCode=1;}
 if(clockedMap)try{await clockedMap.close();}
 catch(e){log({type:'clocked-map-close-failed',reason:e.message});process.exitCode=1;}
 try{if(world){const r=await world.close();log({type:'installed-world-worker-closed',stopAt,...r});if(!r.workerJoined)process.exitCode=1;}}
 catch(e){log({type:'installed-world-worker-close-failed',stopAt,reason:e.message});process.exitCode=1;}
 finally{
  log({type:'producer-pcm-terminal',session,reason,creditsReceived,rendersStarted,packetsProduced,packetsWritten,
   creditsCancelled:creditsReceived-packetsProduced,pumpFault:pumpTerminalFault});
  if(retiringMapScene)await retiringMapScene;if(mapWorkerClosureUnknown)process.exitCode=1;evidence?.close();
  try{pcmDiagnostic?.close(reason,clockedEvidence.gcIntervals);}
  catch(e){process.exitCode=1;log({type:'gameplay-error',code:e.message});}
  if(npcBoundary)try{
   const encode=n=>n===0n?null:n.toString();
   const blocks=Array.from({length:Math.min(npcBoundary.blocks,npcBoundary.frames.length)},(_,sequence)=>({
    sequence,producerFrame:npcBoundary.render[sequence]===0n?null:npcBoundary.frames[sequence],
    wakeNs:encode(npcBoundary.wake[sequence]),observationAdmittedNs:encode(npcBoundary.ingress[sequence]),
    renderInvokedNs:encode(npcBoundary.render[sequence])
   }));
   const worker=engine.npcBlockWorker.joinDiagnostics();
   fs.writeFileSync(path.join(clockedEvidence.directory,'clocked-npc-join.json'),JSON.stringify({
    ...worker,producerPid:process.pid,blocks,omittedBlocks:npcBoundary.blocks-blocks.length
   }),{flag:'wx'});
  }catch(e){process.exitCode=1;log({type:'gameplay-error',code:e.message});}
  try{
   if(operatingRows)fs.writeFileSync(path.join(clockedEvidence.directory,'operating-delivery.json'),JSON.stringify(operatingRows),{flag:'wx'});
   if(appliedArrivalWitness)fs.writeFileSync(path.join(clockedEvidence.directory,'clocked-applied-arrivals.json'),
    JSON.stringify({session,reason,...appliedArrivalWitness.summary()}),{flag:'wx'});
   if(clockedEvidence&&engine.npcBankResidency10)fs.writeFileSync(path.join(clockedEvidence.directory,'npc-bank-residency.json'),
    JSON.stringify({session,reason,...engine.npcBankResidency10.diagnostics({history:true})}),{flag:'wx'});
   if(clockedEvidence&&engine.playerBankResidency10)fs.writeFileSync(path.join(clockedEvidence.directory,'player-bank-residency.json'),
    JSON.stringify({session,reason,...engine.playerBankResidency10.diagnostics({history:true})}),{flag:'wx'});
   clockedEvidence?.close(reason,error);
  }catch(e){process.exitCode=1;log({type:'gameplay-error',code:e.message});}
 }})();
}
async function pump(){if(busy||stopped||credits<=0)return;busy=true;
 const traceNpcBlock=npcBoundary!==null&&sequence<npcBoundary.frames.length;
 if(npcBoundary)npcBoundary.blocks=sequence+1;
 if(traceNpcBlock)npcBoundary.wake[sequence]=process.hrtime.bigint();
 pcmDiagnostic?.beginBlock(sequence);
 try{
  const startedAt=clockedEvidence?performance.now():0;
  clockedEvidence?.begin(startedAt);
  if(traceDelivery)delivery('b',sequence,performance.now());
  const settings=pendingSettings;
  if(settings){pendingSettings=null;engine.setSettings(settings.preferences);}
  if(pendingSnapshot){const m=pendingSnapshot;pendingSnapshot=null;const now=performance.now(),s=m.frame.listener;
   if(!clock)clock={ticks:s.observationTicks+m.ageMs*s.clockFrequency/1000,at:now,frequency:s.clockFrequency};
   if(s.clockFrequency!==clock.frequency)throw Error('producer observation clock changed');
   const age=Math.max(m.ageMs,(clock.ticks+(now-clock.at)*clock.frequency/1000-s.observationTicks)*1000/clock.frequency);
   const remaining=m.validForMs===undefined?null:m.validForMs-(now-m.receivedAt);
   if(age<=250&&(remaining===null||remaining>0)){
    const proofEpoch=qualification?qualification.acceptLaunch(m.frame.worldPreparationStartedUtc):m.frame.worldPreparationStartedUtc;
    if(mapObservation)updateMapPreparationProof(m.frame);
    // The older observation actually selected by interpolation identifies this PCM.
    if(config.powertrainVoice&&m.frame.vehicles.length===1){
     m.frame.vehicles[0].powertrainSequence=s.sequence;
     m.frame.vehicles[0].powertrainRevision=m.frame.powertrainRevision;
    }
    engine.accept(m.frame,age,remaining);
    if(preparedPlacementFixture&&s.valid&&!s.paused){
     const {scene,metadata,placed,withheld}=preparedPlacementFixture;
     preparedPlacementFixture=null;
     if(scene)engine.setPreparedResourceScene03(scene,metadata);
     log({type:'prepared-placement-fixture',generationId:gameSetup.generationId,worldDigest:metadata?.worldDigest??null,
      observationKey:scene?.tile.observationKey??null,surfaces:scene?.tile.surfaces.length??0,placed,withheld,liveMountObserved:false});
    }
    engine.operatingControls10?.pose(engine.snapshots.at(-1));
    if(traceNpcBlock)npcBoundary.ingress[sequence]=process.hrtime.bigint();
    lastFrame={frame:m.frame,age,at:now,validUntil:remaining===null?null:now+remaining,receivedAt:m.receivedAt,hostWriteBeforeQpc:m.hostWriteBeforeQpc??null,hostQpcFrequency:m.hostQpcFrequency??null};
    powertrainVoiceEvidence?.accept(m.frame);
    evidence?.record({type:'normal-gameplay-observation',at:now,ageMs:age,validForMs:remaining,frame:m.frame});
    if(installedScenes&&!installedScenes.failed&&!installedScenes.closed&&(!s.valid||s.paused))installedScenes.withdrawCameraInterior01(now);
    if(installedScenes&&!installedScenes.failed&&!installedScenes.closed&&s.valid&&!s.paused){
     installedScenes.bindPreparationEpoch01(proofEpoch);
     // Initial cache priority stays local. The installed path workset request
     // below has its own source selection and does not use this warmup list.
     const sources=m.frame.vehicles.filter(v=>v.valid&&v.position.every((x,i)=>Math.abs(x-s.position[i])<=128)).slice(0,2).map(v=>v.position);
     installedScenes.observeInitial01({sequence:s.sequence,generation:s.generation,geometryTimeMs:now,sourceAgeMs:age,listener:s.position,sources});
     const cameraInterior01=bindCameraInterior01(m.frame,age,remaining,proofEpoch);
     if(!installedScenes.failed){
      const sourceAwareWorkset01=fleet&&!cameraInterior01&&config.acousticWorld?.resourceIds===undefined;
      const sourceLayout=[],positions=engine.installedCurrentSourcePositions01(m.frame,sourceLayout,{sourceAwareWorkset01});
      installedScenes.updateWindow({listener:s.position,sources:positions,sourceLayout,generation:s.generation,geometryTimeMs:now,durationMs:1000,cameraInterior01,surroundingWorkset01:true,sourceAwareWorkset01,maximumSurfaces:4096,localSurfaceTarget01:cameraInterior01?.durationMs<=250?192:640,prepareSoundMapGeometry01:soundMapRequired01(),engine:installedSceneEngine});
     }
    }
   }
  }
  if(pendingOperating)for(const {batch,hostWriteBeforeQpc} of pendingOperating.take(engine.operatingHostNowQpc())){
   const accepted=engine.operatingControls10.accept(batch,Math.max(hostWriteBeforeQpc,engine.operatingHostNowQpc()));
   operatingReadback?.(accepted?'accepted':'rejected-at-render',batch,batch.samples[0]);
  }
  if(pendingGeometry){const value=pendingGeometry;pendingGeometry=null;try{geometry(value);}catch(e){log({type:'geometry-rejected',reason:e.message});}}
  const nonzeroBefore=clockedEvidence||config.powertrainVoice?engine.stageCounters.stereo.nonzeroBlocks:0;
  const playbackBefore=engine.stageCounters.sourcePlaybackBlocks;
  const controlIngressMs=clockedEvidence?performance.now()-startedAt:0;
  if(clockedMap)engine.telemetry.skipSample=!viewer&&!soundMapRecordingRequest01&&!soundMapBackgroundRequest01&&
    (sequence%16!==0||clockedMap.busy||clockedMap.full);
  const probe=config.powertrainWorld&&sequence%32===0?passageLevelProbe():null;
  if(probe)engine.pipeline.renderer.pcmWitness=probe;
  const controlBefore=mapObservation?engine.pipeline.lastControl:null;
  let channels;
  pcmDiagnostic?.mark('producer-render-call');
  rendersStarted++;
  if(traceNpcBlock){
   npcBoundary.frames[sequence]=engine.pipeline.renderer.frame;
   npcBoundary.render[sequence]=process.hrtime.bigint();
  }
  try{channels=await engine.render();}
  finally{if(probe)engine.pipeline.renderer.pcmWitness=null;}
  pcmDiagnostic?.mark('producer-render-return');
  if(stopped)return;
  if(probe){
   const v=engine.slots.find(slot=>slot.source)?.vehicle;
   passageLevels={producerBlock:sequence,revRatio:v?.operatingPoint??null,outputRevision:v?.powertrainRevision??null,
    camera:engine.sample?.state?.position??null,observationKey:engine.pipeline.simulation.scene?.tile?.observationKey??null,
    ...probe.levels()};
  }
  if(powertrainVoiceEvidence&&engine.stageCounters.sourcePlaybackBlocks>playbackBefore)powertrainVoiceEvidence.render(engine,channels);
  const beforeFraming=clockedEvidence?performance.now():0;
  pcmDiagnostic?.mark('framing-enter');
  credits--;encodeVehicleRa07(...channels,sequence,packet);sequence=(sequence+1)>>>0;
  packetsProduced++;
  // This route computes real paths but has no audio delivery contract.
  // Gain smoothing and retained renderer history must never escape its sink.
  if(mapObservation)packet.fill(0,16);
  if(config.powertrainVoice&&engine.stageCounters.sourcePlaybackBlocks>playbackBefore){
   const vehicle=engine.slots.find(slot=>slot.source)?.vehicle,used=vehicle?.powertrainSequence;
   if(!Number.isInteger(used)||used<0||used>=0xffffffff)throw Error('powertrain PCM missing source observation');
   // This tag is the selected live control lease for the rendered block,
   // not the emission time of delayed acoustic pressure. The renderer
   // reads only its matching source generation and flushes on revision or
   // acquisition changes. A bounded block of actual silence can advance
   // the transport; the endpoint still requires nonzero PCM to engage.
   packet.writeUInt32LE(used+1,12);
   if(engine.stageCounters.stereo.nonzeroBlocks===nonzeroBefore)engine.noteSilentPowertrainBlock();
   else if(config.powertrainWorld&&config.acousticPathEvidence01){
    const sample=powertrainPathBlock(engine.pipeline,packet.readUInt32LE(4),vehicle);
    if(sample)taggedPowertrainPaths=sample;
   }
  }else if(privatePowertrain)engine.noteUntaggedPowertrainBlock();
  pcmDiagnostic?.mark('framing-exit');
  pcmDiagnostic?.mark('clocked-evidence-enter');
  appliedArrivalWitness?.record(packet);
  clockedEvidence?.block(engine,performance.now()-beforeFraming,controlIngressMs,engine.stageCounters.stereo.nonzeroBlocks>nonzeroBefore,packet);
  pcmDiagnostic?.mark('clocked-evidence-exit');
  evidence?.record({type:'complete-render-block',sequence:(sequence-1)>>>0,completeRenderMs:engine.lastCompleteRenderMs,
   stages:engine.lastRenderStages01});
  if(traceDelivery&&engine.lastRenderStages01?.firstSourceBlock)
   log({type:'first-source-render',sequence:(sequence-1)>>>0,completeRenderMs:engine.lastCompleteRenderMs,stages:engine.lastRenderStages01});
  if(engine.lastCompleteRenderMs>8){if(processingOverrunRows<2400&&process.stderr.writableLength<16384){log({type:'complete-render-overrun',sequence:(sequence-1)>>>0,producerFrameStart:((sequence-1)>>>0)*512,completeRenderMs:engine.lastCompleteRenderMs,hardDeadlineMs:512/48,headroomTargetMs:8,hardMiss:engine.lastCompleteRenderMs>512/48,geometryModel:engine.pipeline.simulation.scene.observationModel?.kind??'conditional-direct',stages:engine.lastRenderStages01});processingOverrunRows++;}else processingOverrunRowsOmitted++;}
  const visual=viewerClient&&engine.visual;
  const outputSequence=(sequence-1)>>>0;
  const outputAt=traceDelivery?performance.now():0;
  if(traceDelivery)delivery('w',outputSequence,outputAt,0,engine.lastCompleteRenderMs);
  const mapActive=mapObservation&&installedScenes?.readinessSnapshot01().active;
  const mapScene=mapActive&&engine.staticSceneBinding;
  const mapControl=mapScene&&engine.pipeline.lastControl;
  const mapListener=mapControl&&engine.sample?.state;
  pcmDiagnostic?.mark('stdout-write-enter');
  await new Promise((resolve,reject)=>process.stdout.write(packet,e=>{
   pcmDiagnostic?.mark('stdout-callback');
   if(e)reject(e);else resolve();
  }));
  packetsWritten++;
  pcmDiagnostic?.mark('stdout-resumed');
  if(mapObservation){
   appliedMap=null;
   const at=performance.now();
   if(!stopped&&mapControl&&mapControl!==controlBefore&&mapScene===engine.staticSceneBinding&&mapProof&&
      mapListener?.valid&&!mapListener.paused&&mapListener.generation===mapActive.generation&&
      lastFrame?.frame.listener.valid&&!lastFrame.frame.listener.paused&&lastFrame.age+at-lastFrame.at<=250&&
      (lastFrame.validUntil===null||at<lastFrame.validUntil)&&
      sameAppliedWindow(mapActive,installedScenes.readinessSnapshot01().active)&&mapScene.activeSurfaces>0&&
      mapScene.sourceCatalogueSHA256===mapActive.catalogSHA256&&engine.settings.enabled===false&&engine.settings.volume===0){
    const expiresAt=Math.min(mapActive.expiresAt,lastFrame.at+250-lastFrame.age,lastFrame.validUntil??Infinity);
    appliedMap={active:mapActive,expiresAt,receipt:{session,epoch:installedScenes.validationEpochUtc01,
     catalogueSha256:mapActive.catalogSHA256,manifestSha256:mapProof.manifest,preparationRevision:mapProof.revision,
     requestId:mapActive.requestId,generation:mapActive.generation,
     blockSequence:outputSequence,activeSurfaces:mapScene.activeSurfaces,reflectionPaths:mapControl.paths.filter(p=>p.order>0).length,
     mountedWorldVerified:false}};
   }
  }
  if(settings&&!stopped)appliedSettings=settings.revision===null?null:{session,revision:settings.revision,blockSequence:outputSequence};
  clockedEvidence?.delivered(performance.now());
  if(clockedMap)clockedMap.offer(engine,outputSequence,packet);
  if(traceDelivery)delivery('d',outputSequence,performance.now(),outputAt);
  if(visual?.soundMapFrame&&viewerClient)try{
   const frame=visual.soundMapFrame,listener=lastFrame?.frame.listener;
   const epoch=installedScenes?.validationEpochUtc01,catalogue=installedScenes?.catalogBinding;
   const now=performance.now(),ageMs=lastFrame?lastFrame.age+now-lastFrame.at:Infinity;
   const remainingMs=lastFrame?.validUntil==null?null:lastFrame.validUntil-now;
   const current=epoch&&catalogue&&listener?.valid&&!listener.paused&&ageMs<=250&&(remainingMs===null||remainingMs>0);
   const interior=current?bindCameraInterior01(lastFrame.frame,ageMs,remainingMs,epoch):null;
   const interiorKey=interiorObservationKey01(interior);
   const candidate=latestPreparedScene01,decision=latestSceneDecision01;
   const matching=candidate&&candidate.epoch===epoch&&candidate.catalogue===catalogue&&candidate.generation===listener?.generation&&candidate.interiorKey===interiorKey;
   const active=installedScenes?.readinessSnapshot01().active;
   const appliedScene=engine.pipeline.simulation.scene;
   const rendererInstalled=appliedScene.observationModel?.kind==='conditional-installed-static-model';
   const appliedInterior=rendererInstalled&&installedStaticSceneMetadata01(appliedScene).interiorSurfaceCount01>0?
    appliedScene.observationModel.evidence.find(e=>e.interiorKey)?.interiorKey??null:null;
   const rendererDecision01=rendererInstalled&&active&&active.expiresAt>now&&active.generation===listener?.generation&&(!appliedInterior||appliedInterior===interiorKey)?
    {state:'admitted',reason:null,scope:appliedInterior?'camera-bound interior':'exterior',remainingMs:active.expiresAt-now}:
    matching?candidate.expiresAt<=now?{state:'expired',reason:'prepared-scene-lease-ended'}:
    !candidate.surfaces?{state:'withheld',reason:candidate.reason??'no-supported-surfaces-in-window',remainingMs:candidate.expiresAt-now}:
    {state:'prepared',reason:decision?.requestId===candidate.requestId?decision.reason:'awaiting-consumer-decision',remainingMs:candidate.expiresAt-now}:null;
   const worldContext01=current?{epoch,catalogue,ownerSession:session,generation:listener.generation,position:listener.position,ageMs,
    interior,interiorKey,rendererDecision01}:null;
   const renderedVoices=config.powertrainWorld?engine.slots.filter(slot=>slot.source&&slot.vehicle).map(slot=>({
    vehicle:'ADDER',model:slot.vehicle.model,context:slot.vehicle.context,observedGeneration:slot.vehicle.generation,
    voice:'Bati development',operatingPoint:slot.vehicle.operatingPoint,
    engine:'stock:slot'+slot.index+':engine',exhaust:'stock:slot'+slot.index+':exhaust',
   })):undefined;
   const liveVehicleVoices=!config.powertrainWorld&&frame.audioFrame===outputSequence*512?
    collectLiveVehicleVoices(engine,frame.audioFrame):undefined;
   viewerClient.offer({...frame,worldContext01,renderedVoices,liveVehicleVoices},visual.soundMapGeometry);
  }catch{}
  if(engine.lastTiming){
   // The host's existing bounded diagnostic writer receives this on its stderr
   // worker. stdout completion is pipe completion, never endpoint submission.
   const row={type:'producer-block-timing',...engine.lastTiming,stdoutCompletedNodeMs:performance.now(),snapshotReceiptNodeMs:lastFrame?.receivedAt??null,
    snapshotAcceptedNodeMs:lastFrame?.at??null,snapshotHostWriteBeforeQpc:lastFrame?.hostWriteBeforeQpc??null,snapshotHostQpcFrequency:lastFrame?.hostQpcFrequency??null};
   const text=JSON.stringify(row);if(latencyRows<1500&&text.length<=1900&&process.stderr.writableLength<16384){process.stderr.write(text+'\n');latencyRows++;}else latencyRowsOmitted++;
  }
 }catch(e){if(stopped){pumpTerminalFault=e.message;process.exitCode=1;}else finish(e);}finally{
  pcmDiagnostic?.endBlock();busy=false;
  if(settleTerminalPump){settleTerminalPump();settleTerminalPump=null;}
  if(credits>0&&!stopped)setImmediate(pump);
  else if(!stopped&&engine.playerBankResidency10){
   engine.playerBankResidency10.schedule();
   engine.refillPreparedLocalVoices10();
  }
 }
}
function geometry(message){
 if(!lastFrame||message.schema!==1||message.session!==session||message.gameSha256!==config.gameSha256||message.clockBasis!=='absolute-qpc-ms'||!Number.isInteger(message.revision)||message.revision<=latestGeometryRevision)throw Error('geometry source binding');
 // Gameplay source coordinates are native world coordinates. Accept only the
 // corresponding explicit metre assumption; never mix a local tile transform.
 const coordinates=message.input?.coordinates;
 if(JSON.stringify(coordinates?.originNative)!=='[0,0,0]'||coordinates?.metresPerNativeUnit!==1||JSON.stringify(coordinates?.axes)!=='[[1,0,0],[0,1,0],[0,0,1]]')throw Error('geometry world coordinate mapping');
 const nowMs=lastFrame.frame.listener.observationTicks/lastFrame.frame.listener.clockFrequency*1000+lastFrame.age+performance.now()-lastFrame.at;
 const scene=observedAcousticScene({...message.input,coordinates:observationCoordinates(message.input.coordinates),mode:'live-snapshot',context:{session,build:config.gameVersion,interior:message.interior,revision:message.revision,nowMs},
  visibilityAssumption:'unobserved-space-assumed-clear',motionAssumption:'static-during-snapshot',engine:{order:2,maxPaths:64,maxReflectors:16,...vehicleDistanceSceneOptions('authored-detail-loss-v1')}});
 engine.setQualifiedScene(scene,performance.now()+Math.min(1000,scene.tile.validUntil-nowMs));engine.geometryAnchor={at:performance.now(),observationMs:nowMs};latestGeometryRevision=message.revision;
}
const input=readline.createInterface({input:process.stdin,terminal:false});
input.on('line',line=>{if(stopped)return;const receivedNs=pcmDiagnostic?process.hrtime.bigint():null;try{if(line.length>131072)throw Error('producer command size');const m=JSON.parse(line);
 if(m.type==='diagnostic-clock-sample'&&pcmDiagnostic){
  const reply=pcmDiagnostic.clockReply(m.token,receivedNs);
  if(reply)process.stderr.write(reply);
  return;
 }
 if(m.type==='credit'){const cap=latencyProfile.startupBlocks;if(!Number.isInteger(m.blocks)||m.blocks<1||m.blocks>cap||credits+m.blocks>cap)throw Error('bounded PCM credits');credits+=m.blocks;
  creditsReceived+=m.blocks;
  const prep=engine.pendingInstalledStaticScene01?.staticPathPreparation01;
  if(prep?.state==='prepared'&&prep.firstObservedCreditAtNodeMs===undefined)prep.firstObservedCreditAtNodeMs=performance.now();
  clockedEvidence?.credit(m.blocks,performance.now());
  if(traceDelivery&&Number.isSafeInteger(m.deliveryId))delivery('c',m.deliveryId,performance.now());
 }
 else if(m.type==='settings'){
  if(m.revision!==undefined&&(!Number.isSafeInteger(m.revision)||m.revision<1))throw Error('Invalid gameplay settings revision');
  const previousDemand01=(viewer?1:0)|(soundMapRecordingRequest01?2:0)|(soundMapBackgroundRequest01?4:0);for(const key of ['soundMapVisible','soundMapRecording','soundMapBackgroundTelemetry'])if(m[key]!==undefined&&typeof m[key]!=='boolean')throw Error('Boolean SoundMap demand required');
  pendingSettings={revision:m.revision??null,preferences:{quality:m.quality,acceleration:m.acceleration,enabled:m.enabled,volume:m.volume,
   reflections:m.reflections,mode:m.mode,airflowEnabled:m.airflowEnabled,airflowLevel:m.airflowLevel}};
  if(m.soundMapVisible!==undefined)viewer=m.soundMapVisible;if(m.soundMapRecording!==undefined)soundMapRecordingRequest01=m.soundMapRecording;if(m.soundMapBackgroundTelemetry!==undefined)soundMapBackgroundRequest01=m.soundMapBackgroundTelemetry;engine.telemetry.enabled=soundMapRequired01();engine.updateInstalledConsumerWorkload01();if(previousDemand01!==((viewer?1:0)|(soundMapRecordingRequest01?2:0)|(soundMapBackgroundRequest01?4:0))&&process.stderr.writableLength<16384)log({type:'soundmap-demand-changed',...soundMapDemandStatus01()});
 }
 else if(m.type==='snapshot'){if(!Array.isArray(m.frame?.vehicles)||m.frame.vehicles.length>engine.vehicleLimit||!fleet&&m.frame.vehicles.some(v=>v.valid&&!allowed.has(v.model+':'+v.context))||m.validForMs!==undefined&&(!Number.isFinite(m.validForMs)||m.validForMs<=0||m.validForMs>252))throw Error('unprepared source identity or expiry');pendingSnapshot={...m,receivedAt:performance.now()};pendingOperating?.pose(m.frame);}
 else if(m.type==='operating'&&pendingOperating&&Number.isSafeInteger(m.hostWriteBeforeQpc)&&m.hostWriteBeforeQpc>0)pendingOperating.offer(m);
 else if(m.type==='geometry'){if(!qualification&&!config.preparedPlacementFixture)pendingGeometry=m.value;}
 else if(m.type==='stop'){finish(null,'host-stop-command');return;}else throw Error('producer command');pump();
 }catch(e){finish(e);}});
input.on('close',()=>{if(!stopped)finish(null,'host-control-eof');});process.on('SIGTERM',()=>finish(null,'process-signal-SIGTERM'));process.on('SIGINT',()=>finish(null,'process-signal-SIGINT'));
const timer=setInterval(()=>{if(!stopped)status();},500);timer.unref();
if(qualification)setTimeout(()=>finish(Error('normal qualification cutoff reached'),'coordinator-cutoff'),Math.max(1,qualification.stopBy-Date.now())).unref();
pcmDiagnostic?.mark('producer-ready');
log({type:'gameplay-ready',featureProfile:'STREET-01-main',...(privatePowertrain?{
 powertrainVoice:config.powertrainVoice,observedModel:privateVoice.modelHash,voiceModel:privateVoice.bank.model,
 ...(powertrainTarget?{observedContext:powertrainTarget.context,exhaustEventsPrepared:true}:{}),
 voiceAwcSha256:privateVoice.bank.provenance.awcSha256
}:{}),...sourceStartupPreparation10,...(mixedNpcWorker?{npcBlockReady}:{}),sourceResamplingPreparation,startupVoices,normalControlWarmup,startupDevice,mode:'experimental-additive',nativeSuppression:false,airflowImplemented:true,airflowEnabled:engine.settings.airflowEnabled,installedWorldQualified:false});
