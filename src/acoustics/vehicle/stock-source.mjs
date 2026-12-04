// Private decoded game PCM -> bounded source buffers. No spatial renderer,
// synthetic oscillator, native voice interception or audio endpoint.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {deserialize,serialize} from 'node:v8';
import {Worker,isMainThread,workerData} from 'node:worker_threads';
import {indexPlayerBank10,indexedPlayerPcm10,isOwnedPlayerAsset10,
 playerReadRequest10,readPlayerDemand10,installPlayerPcm10,releasePlayerPcm10,discardPlayerPcm10,bindPlayerLayers10,
 readIndexedPlayerBody10,validatePlayerIndexPack10,writeIndexedPlayerLibrary10} from './indexed-player-pcm10.mjs';
export {indexedPlayerPcm10};
const indexedPlayerBanks=new WeakSet();
export const isIndexedStockPlayerBank=bank=>indexedPlayerBanks.has(bank);
import {StockGrainVoice,prepareStockGrain10,measureStockGrainPreparation10,releaseStockGrainPreparation10,
 exportSharedStockGrain10,importSharedStockGrain10,exportStockInitialMatches10,importStockInitialMatches10,
 grainPreparationLimits10,stockResamplingPeakBound} from './stock-grain.mjs';
import {isMixedStockPcmRate,retainVerifiedStockResamplingAsset} from './stock-resampler.mjs';
import {StockExhaustEvents,stockPopsMatchContext} from './stock-events.mjs';
import {SourcePreparationBudgetError10} from './source-preparation-budget10.mjs';
export {loadStockExhaustPops} from './stock-events.mjs';
export {StockGrainVoice,NativePcmVoice} from './stock-grain.mjs';
export {warmStockSourceJit10} from './stock-source-preparation10.mjs';
const FS=48000,clamp=x=>Math.max(0,Math.min(1,x));
const check=(ok,message)=>{if(!ok)throw Error(message);};
const verifiedVehicleBanks=new WeakSet(),indexedPlanOwners=new WeakMap();
const indexedNpcBanks=new WeakMap();
const sourcePreparations10=new WeakMap();
export const sourcePreparationLimits10=Object.freeze({maximumBanks:8,maximumBytes:grainPreparationLimits10.maximumBytes,maximumConcurrentPreparations:1});
export const isVerifiedStockBank=bank=>verifiedVehicleBanks.has(bank);
export const isIndexedStockNpcBank=bank=>indexedNpcBanks.has(bank);
const validModel=model=>typeof model==='string'&&/^[a-zA-Z0-9_:-]{1,64}$/.test(model);
export const stockModels=Object.freeze(['bati','lectro','prototipo','schafter3']);
const nativePcmRates=new Set([24000,32000,48000]);
export const supportsStockPcmRate=rate=>nativePcmRates.has(rate)||isMixedStockPcmRate(rate);
const layerQuality=(asset,requested)=>requested==='linear'&&isMixedStockPcmRate(asset.sampleRate)?'bandlimited':requested;
export const stockRoles=Object.freeze(['engine','exhaust']);
export const stockModes=Object.freeze(['idle','accel','decel']);
export const installedGranularGraphContract='installed-granular-graph-v1';
// Preserve the original in-memory analytical fixture seam, without letting a
// copied decoded bank regain verification by changing its model to a demo ID.
const analyticFixture=vehicle=>stockModels.includes(vehicle?.model)&&vehicle.provenance===undefined&&
  stockRoles.every(role=>stockModes.every(mode=>{const a=vehicle.layers?.[role]?.[mode];return a?.samples instanceof Float32Array&&
    a.file===undefined&&a.sha256===undefined&&a.sourceFormat===undefined;}));

function stockPlanLayers10(vehicle,atlas,maximumBytes,prepare){
 check(Number.isSafeInteger(maximumBytes)&&maximumBytes>0&&maximumBytes<=sourcePreparationLimits10.maximumBytes,'bounded source preparation memory required');
 const modes=vehicle.audioContext==='npc'?['idle','accel']:stockModes,entries=[],unique=[],peaks={};let bytes=0;
 try{
  for(const role of stockRoles){
   let peak=0;
   for(const mode of modes){
    const asset=vehicle.layers[role][mode],regions=atlas?.[role]?.[mode]??null;
    let item=unique.find(x=>x.asset===asset&&x.regions===regions);
    if(!item){
     if(bytes>=maximumBytes)throw new SourcePreparationBudgetError10('bytes',maximumBytes);
     const preparation10=prepare(asset,{regions,maximumBytes:maximumBytes-bytes},unique.length);
     item={asset,regions,preparation10,nativePeak:asset.nativePeak};
     unique.push(item);bytes+=preparation10.bytes;
     if(bytes>maximumBytes)throw new SourcePreparationBudgetError10('bytes',maximumBytes);
    }
    entries.push({role,mode,...item});
    peak=Math.max(peak,item.preparation10.bandlimitedPeak??asset.nativePeak??asset.samples.reduce((p,v)=>Math.max(p,Math.abs(v)),0));
   }
   peaks[role]=peak;
  }
 }catch(error){
  for(const row of unique)releaseStockGrainPreparation10(row.preparation10);
  throw error;
 }
 return {entries,unique,bytes,modes,peaks};
}
function storeStockSourcePreparation10(vehicle,atlas,{entries,unique,bytes,modes,peaks}){
 const token=Object.freeze({kind:'RichAudioStockSourcePreparation10',bytes,grainPlans:unique.length,npc:vehicle.audioContext==='npc',
  voiceTextures:Object.freeze(entries.map(e=>e.preparation10.textureEnabled)),sourceFramesAdvanced:0,pcmQueueFramesAdded:0});
 sourcePreparations10.set(token,{vehicle,model:vehicle.model,audioContext:vehicle.audioContext,atlas,modes,entries,peaks});return token;
}
/** Pure startup data. This does not construct a source, consume observations or
 * emit samples. Each later source starts with its own untouched playback state. */
export function prepareStockSource10(vehicle,{atlas=null,maximumBytes=sourcePreparationLimits10.maximumBytes}={}){
 check(verifiedVehicleBanks.has(vehicle)||analyticFixture(vehicle),'verified model or explicit analytical fixture required');
 return storeStockSourcePreparation10(vehicle,atlas,stockPlanLayers10(vehicle,atlas,maximumBytes,prepareStockGrain10));
}
export function measureStockSourcePreparation10(vehicle,{atlas=null}={}){
 check(verifiedVehicleBanks.has(vehicle)||analyticFixture(vehicle),'verified model or explicit analytical fixture required');
 return stockPlanLayers10(vehicle,atlas,sourcePreparationLimits10.maximumBytes,
  (asset,options)=>({bytes:measureStockGrainPreparation10(asset,options)})).bytes;
}
// The residency owner calls this only after releasing every claimed voice.
// Live raw asset PCM and the renderer's independent histories are not owned here.
export function releaseStockSourcePreparation10(plan){
 const prepared=sourcePreparations10.get(plan);
 if(!prepared)return false;
 sourcePreparations10.delete(plan);
 for(const token of new Set(prepared.entries.map(entry=>entry.preparation10)))releaseStockGrainPreparation10(token);
 const owner=indexedPlanOwners.get(plan);
 if(owner){verifiedVehicleBanks.delete(owner);releasePlayerPcm10(owner);indexedPlanOwners.delete(plan);}
 return true;
}
export function isStockSourcePreparationFor10(plan,bank){
 return !!bank&&sourcePreparations10.get(plan)?.vehicle===bank;
}

const playerPreparationKind10='RichAudioSharedPlayerPreparation10';
const playerPreparationOptions10=new Set(['sourceGain','pressureShares','pressureSharesByState','resampling']);
const verifiedPlayerImport10=Symbol('verified player import');
const detachPreparationStorage10=buffer=>{
 if(buffer instanceof ArrayBuffer&&buffer.byteLength)buffer.transferToFixedLength(0);
};
const playerSharedLayer10=asset=>asset?.samples instanceof Float32Array&&
 asset.samples.buffer instanceof SharedArrayBuffer&&asset.samples.byteOffset===0&&asset.samples.length===asset.frames&&
 asset.samples.byteLength===asset.samples.buffer.byteLength&&typeof asset.sha256==='string'&&/^[a-f0-9]{64}$/i.test(asset.sha256)&&
 Number.isFinite(asset.nativePeak)&&asset.nativePeak>=0&&asset.nativePeak<=1&&Array.isArray(asset.intervals)&&asset.intervals.length>1;

function sharedPlayerDescription10(bank,owned=false){
 const layers={},bindings=[],descriptors=new Map();
 for(const role of stockRoles){
  layers[role]={};
  for(const mode of stockModes){
   const asset=bank.layers[role][mode];
   check(owned?isOwnedPlayerAsset10(asset):playerSharedLayer10(asset),'prepared shared player PCM required');
   let descriptor=descriptors.get(asset);
   if(!descriptor){
    const {samples,frames,sampleRate,sha256,intervals,sustain,nativePeak,playbackState}=asset;
    descriptor={samples,frames,sampleRate,sha256,intervals,sustain,nativePeak,playbackState};
    descriptors.set(asset,descriptor);
   }
   layers[role][mode]=descriptor;
   bindings.push({role,mode,asset,descriptor});
  }
 }
 return {description:{model:bank.model,audioContext:bank.audioContext,layers},bindings};
}

// The private helper isolate is fed only by startPlayerSourcePreparation10.
// It owns the new timeline buffers and sees only borrowed verified sample PCM.
export function buildPlayerSourcePreparationTransfer10(input){
 check(!isMainThread&&workerData===input&&input.kind===playerPreparationKind10,'owned player preparation worker required');
 const began=performance.now(),{options,maximumBytes,readRequest}=input;
 let {bank}=input,raw=null;
 if(readRequest){
  const demand=readPlayerDemand10(readRequest,maximumBytes);
  ({raw}=demand);
  bank={model:readRequest.model,audioContext:readRequest.audioContext,layers:bindPlayerLayers10(demand.layers,raw)};
 }else for(const role of stockRoles)for(const mode of stockModes)
  check(playerSharedLayer10(bank.layers[role][mode]),'prepared shared player PCM required');
 const rawLoadMs=performance.now()-began;
 verifiedVehicleBanks.add(bank);
 const plan=prepareStockSource10(bank,{maximumBytes});
 const scratch=stockRoles.map(()=>new Float32Array(512));
 for(const lift of [false,true])for(const operatingPoint of [.12,.3,.5,.75]){
  const disposable=new StockVehicleSource(bank,{...options,preparation10:plan});
  disposable.prepareInitialMatches01();
  disposable.renderInto({operatingPoint,load:lift?.05:.9,lift,running:true},...scratch,1);
 }
 const tokens=[...new Set(sourcePreparations10.get(plan).entries.map(entry=>entry.preparation10))];
 const timelines=[];
 const grains=tokens.map(token=>{
  const {timeline,...metadata}=exportSharedStockGrain10(token);
  check(timeline instanceof ArrayBuffer,'private transferable player timeline required');
  timelines.push(timeline);
  return metadata;
 });
 const matches=exportStockInitialMatches10(tokens);
 const serialized=serialize({bytes:plan.bytes,grains,matches});
 const metadata=serialized.byteOffset===0&&serialized.byteLength===serialized.buffer.byteLength?serialized.buffer:
  serialized.buffer.slice(serialized.byteOffset,serialized.byteOffset+serialized.byteLength);
 return {metadata,timelines,...(raw?{raw,rawLoadMs}:{}),workerMs:performance.now()-began};
}

function deferredPlayerTransfer10(bank,bindings,options,maximumBytes,body,joined){
 let pending=body;
 const discard=()=>{
  if(!pending)return false;
  discardPlayerPcm10(pending.raw);
  for(const buffer of [pending.metadata,...pending.timelines])detachPreparationStorage10(buffer);
  pending=null;
  return true;
 };
 const consume=createVoices=>{
  check(pending,'shared player preparation already consumed');
  if(createVoices||pending.raw)check(joined(),'player preparation worker must be joined before voice reservation');
  const value=pending;pending=null;
  const created=[],started=performance.now();
  // Only this joined receipt can use the verification it just completed.
  // Options were copied before dispatch, and no caller or yield separates
  // verification and the two untouched voice constructors.
  const verifiedImport10=createVoices?{active:true}:null;
  let plan,installedRaw=false;
  try{
   const {bytes,grains,matches}=deserialize(new Uint8Array(value.metadata));
   check(Number.isSafeInteger(bytes)&&bytes>0&&bytes<=maximumBytes&&Array.isArray(grains)&&grains.length===value.timelines.length,
    'exact bounded player plan receipt required');
   if(value.raw){
    installPlayerPcm10(bank,value.raw,{grains});installedRaw=true;verifiedVehicleBanks.add(bank);
    bindings=sharedPlayerDescription10(bank,true).bindings;
   }
   for(const {role,mode,asset,descriptor} of bindings){
    check(bank.layers[role][mode]===asset&&Object.keys(descriptor).every(key=>asset[key]===descriptor[key]),
     'prepared shared player layer binding changed');
   }
   const layout=stockPlanLayers10(bank,null,maximumBytes,(asset,_options,index)=>{
    const token=importSharedStockGrain10(asset,grains[index],value.timelines[index],verifiedImport10);
    created.push(token);
    return token;
   });
   check(bytes===layout.bytes&&layout.unique.length===grains.length,'player plan charge or layer count differs');
   importStockInitialMatches10(created,matches);
   plan=storeStockSourcePreparation10(bank,null,layout);
   if(value.raw)indexedPlanOwners.set(plan,bank);
   if(!createVoices)return plan;
   const importMs=performance.now()-started,voiceOptions={...options,preparation10:plan,[verifiedPlayerImport10]:verifiedImport10};
   const beforeFirst=performance.now(),first=new StockVehicleSource(bank,voiceOptions);
   const beforeSecond=performance.now(),second=new StockVehicleSource(bank,voiceOptions);
   return {plan,voices:[first,second],importMs,constructorMs:[beforeSecond-beforeFirst,performance.now()-beforeSecond]};
  }catch(error){
   if(plan)releaseStockSourcePreparation10(plan);
   else{
    for(const token of created)releaseStockGrainPreparation10(token);
    if(value.raw){
     if(installedRaw){verifiedVehicleBanks.delete(bank);releasePlayerPcm10(bank);}
     discardPlayerPcm10(value.raw);
    }
   }
   for(const buffer of value.timelines)detachPreparationStorage10(buffer);
   throw error;
  }finally{
   if(verifiedImport10)verifiedImport10.active=false;
   detachPreparationStorage10(value.metadata);
  }
 };
 return Object.freeze({materialize:()=>consume(false),materializeWithVoices:()=>consume(true),discard,
  workerMs:body.workerMs,receiptMs:body.receiptMs,...(body.raw?{rawLoadMs:body.rawLoadMs,rawBytes:body.raw.reduce((n,r)=>n+r.samples.byteLength,0),
  timelineBytes:body.timelines.reduce((n,b)=>n+b.byteLength,0),receiptMetadataBytes:body.metadata.byteLength,readScratchPcmBytes:0}:{} )});
}

export function startPlayerSourcePreparation10({bank,options={},maximumBytes=sourcePreparationLimits10.maximumBytes}){
 const indexed=isIndexedStockPlayerBank(bank);
 check((indexed||verifiedVehicleBanks.has(bank))&&(bank.audioContext??'player')==='player','verified player bank required');
 check(options&&typeof options==='object'&&!Array.isArray(options)&&Object.keys(options).every(key=>playerPreparationOptions10.has(key))&&
  (options.resampling===undefined||options.resampling==='linear'),'ordinary linear player preparation options required');
 check(Number.isSafeInteger(maximumBytes)&&maximumBytes>0&&maximumBytes<=sourcePreparationLimits10.maximumBytes,
  'bounded player source preparation required');
 const {description,bindings}=indexed?{}:sharedPlayerDescription10(bank),nonce=randomUUID(),capturedOptions=structuredClone(options);
 const readRequest=indexed?playerReadRequest10(bank):null;
 if(indexed&&indexedPlayerPcm10(bank).minimumPlanBytes>maximumBytes)throw new SourcePreparationBudgetError10('bytes',maximumBytes);
 const worker=new Worker(new URL('./player-source-prepare10.mjs',import.meta.url),
  {workerData:{kind:playerPreparationKind10,nonce,bank:description,readRequest,options:capturedOptions,maximumBytes}});
 const ready=Promise.withResolvers();ready.promise.catch(()=>{});
 let settled=false,closing,joined=false;
 const fail=error=>{
  if(settled)return;
  settled=true;clearTimeout(cutoff);ready.reject(error);
 };
 const close=()=>{
  fail(Error('Player source preparation stopped'));
  return closing??=worker.terminate().then(code=>{joined=true;return code;});
 };
 const cutoff=setTimeout(()=>{fail(Error('Player source preparation deadline exceeded'));void close();},12000);
 worker.on('error',fail);
 worker.on('exit',code=>fail(Error('Player source preparation exited '+code)));
 worker.once('message',message=>{
  const observedAt=performance.now();
  try{
   check(message?.nonce===nonce&&message.kind===playerPreparationKind10,'owned player preparation receipt required');
   if(message.error){
    const {kind,maximum,text}=message.error;
    if(kind==='bytes'||kind==='frames'||kind==='intervals')throw new SourcePreparationBudgetError10(kind,maximum);
    throw Error(text);
   }
   const {metadata,timelines,workerMs,publishedAt,raw,rawLoadMs}=message;
   const rawBytes=indexed?indexedPlayerPcm10(bank).pcmBytes:0;
   check(indexed?Array.isArray(raw)&&raw.length===6&&raw.every((r,i)=>r.samples instanceof Float32Array&&
    r.samples.buffer instanceof ArrayBuffer&&r.samples.buffer.byteLength===readRequest.layers[i].frames*4)&&
    new Set(raw.map(r=>r.samples.buffer)).size===6&&!raw.some(r=>timelines.includes(r.samples.buffer)||metadata===r.samples.buffer):
    raw===undefined,'exact player PCM receipt required');
   check(metadata instanceof ArrayBuffer&&metadata.byteLength>0&&Array.isArray(timelines)&&timelines.length>=1&&timelines.length<=6&&
    timelines.every(timeline=>timeline instanceof ArrayBuffer&&timeline.byteLength>0)&&
    new Set(timelines).size===timelines.length&&
    timelines.reduce((bytes,timeline)=>bytes+timeline.byteLength,metadata.byteLength+rawBytes)<=maximumBytes&&
    Number.isFinite(workerMs)&&workerMs>=0&&message.workerPid===process.pid&&message.timeOrigin===performance.timeOrigin&&
    Number.isFinite(publishedAt)&&publishedAt<=observedAt,
    'bounded transferable player plan receipt required');
   if(settled){discardPlayerPcm10(raw);for(const buffer of [metadata,...timelines])detachPreparationStorage10(buffer);return;}
   settled=true;clearTimeout(cutoff);
   ready.resolve(deferredPlayerTransfer10(bank,bindings,capturedOptions,maximumBytes,
    {metadata,timelines,workerMs,receiptMs:observedAt-publishedAt,raw,rawLoadMs},()=>joined));
  }catch(error){
   if(indexed&&Array.isArray(message?.raw))discardPlayerPcm10(message.raw);
   if(Array.isArray(message?.timelines))for(const buffer of message.timelines)detachPreparationStorage10(buffer);
   detachPreparationStorage10(message?.metadata);fail(error);void close();
  }
 });
 return Object.freeze({ready:ready.promise,close});
}

export function loadStockAssets(manifestFile,{sustainAtlasFile=null}={}){
  return readStockAssetLibrary(manifestFile,{sustainAtlasFile},stockModels);
}

/** Generic verified-bank loader. Coverage is declared by its manifest, never
 * supplied by substituting one of the four demonstration banks. */
export function loadStockCatalogAssets(manifestFile,{sustainAtlasFile=null,shareSamples=false,
  expectedManifestSha256,requireBoundCompactIndex=false}={}){
  check(typeof shareSamples==='boolean','explicit player PCM storage');
  return readStockAssetLibrary(manifestFile,{sustainAtlasFile,shareSamples,expectedManifestSha256,requireBoundCompactIndex},null);
}
export function loadStockPlayerAssetIndex(manifestFile,{sustainAtlasFile=null,expectedManifestSha256,requireBoundCompactIndex=false}={}){
 return readStockAssetLibrary(manifestFile,{sustainAtlasFile,indexOnly:true,expectedManifestSha256,requireBoundCompactIndex},null);
}
export function writeStockPlayerAssetIndex(manifestFile,{outputDirectory,sustainAtlasFile=null,manifestData}){
 const library=readStockAssetLibrary(manifestFile,{sustainAtlasFile,indexOnly:true,manifestData},null);
 return writeIndexedPlayerLibrary10(library,outputDirectory);
}

// Startup is the only synchronous PCM installation. Runtime uses the worker.
export function prepareIndexedPlayerSource10(bank,{maximumBytes}){
 check(isIndexedStockPlayerBank(bank),'manifest-indexed player bank required');
 const data=indexedPlayerPcm10(bank);
 if(data.minimumPlanBytes>maximumBytes)throw new SourcePreparationBudgetError10('bytes',maximumBytes);
 const {raw,bodyLayers}=readPlayerDemand10(playerReadRequest10(bank),maximumBytes);
 try{
  installPlayerPcm10(bank,raw,{bodyLayers});verifiedVehicleBanks.add(bank);
  for(const role of stockRoles)for(const mode of stockModes)retainVerifiedStockResamplingAsset(bank.layers[role][mode]);
  const plan=prepareStockSource10(bank,{maximumBytes});
  indexedPlanOwners.set(plan,bank);return plan;
 }catch(error){verifiedVehicleBanks.delete(bank);releasePlayerPcm10(bank);discardPlayerPcm10(raw);throw error;}
}
export function loadStockNpcAssets(manifestFile,{models=null}={}){
  check(models===null||Array.isArray(models)&&models.length>0&&models.length<=sourcePreparationLimits10.maximumBanks&&
    models.every(validModel)&&new Set(models).size===models.length,'distinct requested NPC models within the preparation bound required');
  return readStockAssetLibrary(manifestFile,{sustainAtlasFile:null,models:models===null?null:new Set(models)},null,'npc');
}
// The producer can match these immutable descriptors to the installed graph.
// Only the owning worker loads PCM and can turn a descriptor into a voice.
export function loadStockNpcAssetIndex(manifestFile){
  check(fs.statSync(manifestFile).size<=128*1024*1024,'bounded NPC index manifest required');
  const bytes=fs.readFileSync(manifestFile);
  const manifestData=JSON.parse(bytes.toString('utf8'));
  const result=readStockAssetLibrary(manifestFile,{sustainAtlasFile:null,indexOnly:true,manifestData},null,'npc');
  const pin=Object.freeze({file:path.resolve(manifestFile),bytes:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),gameExecutableSha256:manifestData.gameExecutableSha256});
  for(const bank of result.vehicles.values())indexedNpcBanks.set(bank,pin);
  return result;
}

// The main index already checked the full manifest and froze bank metadata.
// Hand the worker only its bound bank rows. Recheck the exact manifest bytes
// before trusting that projection, and verify every PCM file as usual.
export function indexedNpcWorkerBank10(bank,manifestFile){
  const pin=indexedNpcBanks.get(bank);
  return pin?.file===path.resolve(manifestFile)?{pin,bank}:null;
}

export function loadIndexedNpcWorkerBanks10(manifestFile,requests){
  const {pin}=requests[0];
  check(requests.length<=sourcePreparationLimits10.maximumBanks&&pin.file===path.resolve(manifestFile)&&
    requests.every(row=>row.pin.file===pin.file&&row.pin.sha256===pin.sha256&&row.pin.bytes===pin.bytes&&
      row.pin.gameExecutableSha256===pin.gameExecutableSha256),'exact indexed NPC worker projection required');
  check(fs.statSync(manifestFile).size===pin.bytes&&
    createHash('sha256').update(fs.readFileSync(manifestFile)).digest('hex')===pin.sha256,'NPC index manifest binding differs');
  const manifestData={schema:1,gameExecutableSha256:pin.gameExecutableSha256,vehicles:requests.map(({bank})=>bank)};
  return readStockAssetLibrary(manifestFile,{sustainAtlasFile:null,manifestData},null,'npc');
}
function freezeIndexedMetadata(value){
  if(value&&typeof value==='object'){
    for(const item of Object.values(value))freezeIndexedMetadata(item);
    Object.freeze(value);
  }
  return value;
}
function readStockPcm(file,record,shareSamples){
  check(fs.realpathSync.native(file)===file,'private source path escaped manifest or spelling differs');
  check(fs.statSync(file).size===record.frames*4,'private source binding differs');
  const bytes=fs.readFileSync(file),hash=createHash('sha256').update(bytes).digest('hex');
  check(hash.toLowerCase()===record.sha256.toLowerCase()&&bytes.length===record.frames*4,'private source binding differs');
  let nativePeak=0;
  const samples=shareSamples?new Float32Array(new SharedArrayBuffer(record.frames*Float32Array.BYTES_PER_ELEMENT)):
    new Float32Array(record.frames);
  for(let i=0;i<samples.length;i++){
    samples[i]=bytes.readFloatLE(i*4);
    check(Number.isFinite(samples[i])&&Math.abs(samples[i])<=1,'invalid source sample');
    nativePeak=Math.max(nativePeak,Math.abs(samples[i]));
  }
  return {samples,nativePeak};
}
function readStockAssetLibrary(manifestFile,{sustainAtlasFile,models=null,indexOnly=false,shareSamples=false,expectedManifestSha256,requireBoundCompactIndex=false,manifestData},allowedModels,context='player'){
  const base=fs.realpathSync.native(path.dirname(path.resolve(manifestFile)));
  const readJson=(file,pin)=>{
    if(indexOnly)check(fs.statSync(file).size<=128*1024*1024,'bounded source index metadata required');
    const data=fs.readFileSync(file);
    const parsed=JSON.parse(data.toString('utf8'));
    if(pin!==undefined||parsed.playerIndex!==undefined&&requireBoundCompactIndex)
      check(typeof pin==='string'&&createHash('sha256').update(data).digest('hex')===pin.toLowerCase(),'bound player manifest differs');
    return parsed;
  };
  const manifest=manifestData??readJson(manifestFile,expectedManifestSha256);
  check(manifest.schema===1&&Array.isArray(manifest.vehicles)&&manifest.vehicles.length>=1&&manifest.vehicles.length<=2048,'verified private decoder manifest required');
  const npc=context==='npc',modes=npc?['idle','accel']:stockModes;
  if(npc)check(/^[a-f0-9]{64}$/i.test(manifest.gameExecutableSha256),'NPC decoded game binding required');
  const compact=manifest.playerIndex!==undefined;
  check(!compact||!npc&&(!requireBoundCompactIndex||indexOnly),'compact player manifest requires indexed player playback');
  const pack=compact?validatePlayerIndexPack10(manifest):null;
  const needsLegacyIntervals=!npc&&!compact&&manifest.vehicles.some(bank=>bank.graphSourceContract!==installedGranularGraphContract);
  const atlas=needsLegacyIntervals?readJson(path.join(base,'analysis-intervals.json')):null;
  const sustain=!compact&&sustainAtlasFile?readJson(sustainAtlasFile):null;
  check(sustain===null||sustain.schema===1&&Array.isArray(sustain.streams),'bound private sustain atlas required');
  const vehicles=new Map(),names=new Set();
  for(const v of manifest.vehicles){
    check(validModel(v.model)&&(!allowedModels||allowedModels.includes(v.model))&&!names.has(v.model),'exact distinct requested vehicle identity');
    names.add(v.model);
    check((v.audioContext??'player')===context&&(!npc||v.sourceContract==='npc-four-state-v1'),'explicit source context/contract required');
    check(v.graphSourceContract===undefined||v.graphSourceContract===installedGranularGraphContract,'unsupported installed graph source contract');
    if(models&&!models.has(v.model))continue;
    const graphBound=v.graphSourceContract===installedGranularGraphContract;
    const retained=compact&&!indexOnly?readIndexedPlayerBody10(base,pack,v):v;
    const layers={};
    for(const role of stockRoles){layers[role]={};if(npc)check(!v.layers?.[role]?.decel,'four-state source must not conceal decel material');for(const mode of modes){
      const record=retained.layers?.[role]?.[mode];check(record&&record.channels===1&&record.sourceFormat?.codec===0,'verified mono PCM0 layer required');
      check(supportsStockPcmRate(record.sampleRate)&&(record.sourceFormat.sampleRate===undefined||record.sourceFormat.sampleRate===record.sampleRate)&&Number.isInteger(record.frames)&&
        record.frames>4096&&record.frames<=grainPreparationLimits10.maximumFrames,'bounded native source format');
      const file=path.resolve(base,record.file);check(file.startsWith(base+path.sep),'private asset path escaped manifest');
      check(typeof record.sha256==='string'&&/^[a-f0-9]{64}$/i.test(record.sha256),'private source digest required');
      if(indexOnly)check(record.samples===undefined&&record.samplesFloat32===undefined&&record.nativePeak===undefined,'indexed source must contain only decoded metadata');
      if(compact){
        layers[role][mode]=indexOnly?record:Object.assign({...record},readStockPcm(file,record,shareSamples));
        if(!indexOnly)retainVerifiedStockResamplingAsset(layers[role][mode]);
        continue;
      }
      const intervals=atlas?.streams.find(s=>s.model===v.model&&s.layer===role&&s.state===mode);
      if(mode!=='idle'&&!npc&&!graphBound)check(intervals?.file===record.file&&intervals.frames===record.frames&&intervals.sampleRate===record.sampleRate&&intervals.candidateIntervals?.length>1,'verified offset-bounded playback intervals required');
      const texture=sustain?.streams.find(s=>s.model===v.model&&s.role===role&&s.state===mode);
      if(sustain&&(!graphBound||texture))check(texture?.file===record.file&&texture.sha256.toUpperCase()===record.sha256.toUpperCase()&&texture.frames===record.frames&&texture.sampleRate===record.sampleRate,'sustain atlas source binding differs');
      let spans=intervals?.candidateIntervals??null;
      if(mode==='idle'||npc||graphBound){
        // Retained ordered PCM offsets provide cycle-span evidence for idle as
        // well as moving recordings. Their meaning is not recovered crank RPM
        // or a claim about the native idle playback algorithm.
        const offsets=record.granular?.grains?.map(g=>g.UnkUint1);
        check(offsets?.length>2&&offsets.every((n,i)=>Number.isInteger(n)&&n>=0&&n<=record.frames&&(!i||n>offsets[i-1])),'ordered retained granular offsets required');
        spans=offsets.slice(0,-1).map((startFrame,i)=>({startFrame,endFrame:offsets[i+1]}));
        if(texture)check(texture.intervals?.length===spans.length&&texture.intervals.every((r,i)=>r.index===i&&r.startFrame===spans[i].startFrame&&r.endFrame===spans[i].endFrame),'idle sustain atlas must bind retained source offsets exactly');
      }
      const layer={...record,intervals:spans,sustain:texture,...(npc?{playbackState:mode}:{})};
      if(!indexOnly){
        Object.assign(layer,readStockPcm(file,record,shareSamples));
        retainVerifiedStockResamplingAsset(layer);
      }
      layers[role][mode]=layer;
    }}
    let bank=compact&&indexOnly?v:{...retained,layers};
    if(indexOnly&&!npc){bank=indexPlayerBank10(freezeIndexedMetadata(bank),base,pack);indexedPlayerBanks.add(bank);}
    else if(indexOnly)freezeIndexedMetadata(bank);
    else verifiedVehicleBanks.add(Object.freeze(bank));
    vehicles.set(v.model,bank);
  }
  if(models)check(vehicles.size===models.size,'requested NPC model is absent from verified manifest');
  if(allowedModels)check(vehicles.size===allowedModels.length,'four verified stock vehicles required');
  if(pack)Object.freeze(pack);
  return {manifest,base,vehicles};
}

export class StockVehicleSource {
  constructor(vehicle,{sourceGain=1,atlas=null,pressureShares={engine:.5,exhaust:.5},pressureSharesByState=null,exhaustEvents=null,preparation10=null,smoothTextureFallback=false,loadPressure=null,x80LoadResponse=false,resampling='linear',retainNativePhrases=false,[verifiedPlayerImport10]:verifiedImport10=null}={}){
    check((verifiedVehicleBanks.has(vehicle)||analyticFixture(vehicle))&&Number.isFinite(sourceGain)&&sourceGain>0&&sourceGain<=2,'verified model or explicit analytical fixture and bounded shared source calibration');
    const prepared=preparation10===null?null:sourcePreparations10.get(preparation10);
    check(preparation10===null||prepared&&prepared.vehicle===vehicle&&prepared.model===vehicle.model&&prepared.audioContext===vehicle.audioContext&&prepared.atlas===atlas&&prepared.entries.every(e=>vehicle.layers[e.role][e.mode]===e.asset&&e.asset.nativePeak===e.nativePeak),'exact branded source preparation required');
    this.npc=vehicle.audioContext==='npc';this.modes=this.npc?Object.freeze(['idle','accel']):stockModes;
    check(typeof x80LoadResponse==='boolean'&&(!x80LoadResponse||!this.npc&&vehicle.model==='prototipo'&&loadPressure===null),'distinct X80 player load response required');
    if(x80LoadResponse)this.x80LoadResponse=new X80LoadResponse();
    const shareStates=pressureSharesByState?[pressureSharesByState.idle,pressureSharesByState.load,pressureSharesByState.lift]:[pressureShares,pressureShares,pressureShares];
    check(shareStates.every(s=>s&&stockRoles.every(role=>Number.isFinite(s[role])&&s[role]>0&&s[role]<1)&&Math.abs(s.engine+s.exhaust-1)<1e-12),'explicit pressure shares must sum to one');
    this.shareStates=shareStates.map(s=>Object.freeze({...s}));
    if(loadPressure!==null){
      check(loadPressure&&stockRoles.every(role=>Number.isFinite(loadPressure[role])&&loadPressure[role]>0&&loadPressure[role]<=1),
        'bounded unloaded engine/exhaust load pressure required');
      this.loadPressure={unloaded:stockRoles.map(role=>loadPressure[role]),position:1};
    }
    this.pressureShares=Object.freeze({...pressureShares});
    this.pressureSharesByState=pressureSharesByState?Object.freeze({idle:this.shareStates[0],load:this.shareStates[1],lift:this.shareStates[2]}):null;
    this.inputBounds=Object.fromEntries(stockRoles.map(role=>{
      const peak=(resampling==='linear'?prepared?.peaks[role]:null)??
        Math.max(...this.modes.map(mode=>stockResamplingPeakBound(vehicle.layers[role][mode],layerQuality(vehicle.layers[role][mode],resampling))));
      const bound=sourceGain*Math.max(...this.shareStates.map(s=>s[role]))*peak;
      check(bound<=.98,'calibrated native PCM exceeds declared individual input budget');return [role,bound];}));
    this.vehicle=vehicle;this.gain=sourceGain;this.frame=0;this.envelope=0;this.position=.1;
    this.weights=this.npc?[1,0]:[1,0,0];this.voices={};this.stats={frames:0,peak:0,maximumStep:0,modeledRpm:false,oscillatorSamples:0,
      energy:{engine:{actual:0,reference:0},exhaust:{actual:0,reference:0}},
      transitions:{basis:'role-local weighted native-interval rate; entering PCM waveform alignment; not crank RPM or native state semantics',
        phaseAlignments:0,alignmentRequests:0,roles:Object.fromEntries(stockRoles.map(role=>[role,{alignments:0,alignmentRequests:0,skippedVoiceFrames:0,
          minimumCommonRateHz:Infinity,maximumCommonRateHz:0,maximumRateStepHz:0}]))}};
    if(this.x80LoadResponse)this.stats.energyReferenceBasis='pre-colour weighted grain energy with the applied load pressure, plus any one-shot mixed into exhaust';
    this.previous={engine:0,exhaust:0};this.commonRates={engine:null,exhaust:null};
    if(exhaustEvents){check(vehicle.model==='prototipo'&&(!this.npc||verifiedVehicleBanks.has(vehicle)&&exhaustEvents.inferFromControls),
      'verified native pops must not be substituted across vehicles or contexts');
      if((exhaustEvents.inferFromControls||exhaustEvents.preserveTail)&&verifiedVehicleBanks.has(vehicle))
        check(stockPopsMatchContext(exhaustEvents.assets,vehicle),'native pops must match the decoded X80 event context');
      this.events=new StockExhaustEvents({...exhaustEvents,resampling,bedPeakBound:this.inputBounds.exhaust,roleGainBound:sourceGain*Math.max(...this.shareStates.map(s=>s.exhaust))});this.stats.events=this.events.stats;}
    for(const role of stockRoles)this.voices[role]=Object.fromEntries(this.modes.map(mode=>[mode,new StockGrainVoice(vehicle.layers[role][mode],{regions:atlas?.[role]?.[mode],smoothTextureFallback,resampling:layerQuality(vehicle.layers[role][mode],resampling),retainNativePhrases,verifiedImport10,
      ...(prepared?{preparation10:prepared.entries.find(e=>e.role===role&&e.mode===mode).preparation10}:{})})]));
    if(this.npc)this.stats.transitionPolicy='authored: follow operating point through accel PCM on lift; blend to recorded idle below .28; no decel voice or native scheduling claim';
  }
  prepareInitialMatches01(){
    for(const role of stockRoles)for(const mode of this.modes)this.voices[role][mode].prepareInitialMatch01();
  }
  initialMatchReuses01(){
    let total=0;
    for(const role of stockRoles)for(const mode of this.modes)if(this.voices[role][mode].reusedInitialMatch01)total++;
    return total;
  }
  // The optional event buffer separates the calibrated one-shot from the
  // continuous tailpipe. The caller owns vehicle/emitter identity and lifetime.
  renderInto(control,engine,exhaust,frames=engine.length,eventOutput=null){
    check(Number.isFinite(control.operatingPoint)&&control.operatingPoint>=0&&control.operatingPoint<=1&&
      Number.isFinite(control.load)&&control.load>=0&&control.load<=1&&typeof control.running==='boolean'&&
      (control.lift===undefined||typeof control.lift==='boolean'),'authored normalized operating state');
    const x80Response=this.x80LoadResponse;
    if(x80Response)check(control.gear===undefined||Number.isInteger(control.gear)&&control.gear>=-1&&control.gear<=12,'bounded X80 gear observation');
    const outputs=eventOutput===null?[engine,exhaust]:[engine,exhaust,eventOutput];
    check(Number.isInteger(frames)&&frames>0&&frames<=512&&outputs.every(output=>output instanceof Float32Array&&output.length>=frames),'caller-owned source buffers');
    const overlaps=(left,right,bytes)=>left.buffer===right.buffer&&left.byteOffset+frames*4>right.byteOffset&&right.byteOffset+bytes>left.byteOffset;
    check(!overlaps(engine,exhaust,frames*4)&&
      (eventOutput===null||!overlaps(eventOutput,engine,frames*4)&&!overlaps(eventOutput,exhaust,frames*4)),'source outputs must not alias');
    for(const role of stockRoles)for(const mode of this.modes){const samples=this.voices[role][mode].samples;
      for(const output of outputs)check(!overlaps(output,samples,samples.byteLength),'source output must not overwrite verified PCM');}
    for(const asset of this.events?.boundAssets??[])for(const output of outputs){const samples=asset.samplesFloat32??asset.samples;
      check(!overlaps(output,samples,samples.byteLength),'output must not overwrite verified finite event PCM');}
    const events=control.exhaustEventsEnabled===false?null:this.events;
    if(eventOutput!==null)eventOutput.fill(0,0,frames);
    if(events)events.observe(control.exhaustEventLoad===undefined?control:{...control,load:control.exhaustEventLoad},this.frame,frames);
    x80Response?.observe(control);
    const idle=1-clamp((control.operatingPoint-.08)/.2);
    const decel=control.lift?1:x80Response&&control.lift===false?0:clamp((.25-control.load)/.2);
    const target=this.npc?[idle,1-idle]:[idle,(1-idle)*(1-decel),(1-idle)*decel];
    const loadPressure=this.loadPressure;
    // Load above the existing decel crossover previously selected the same
    // accel layer at identical revs. Shape its excitation independently of
    // grain rate. Full load keeps the original pressure bound.
    const effort=loadPressure?clamp((control.load-.25)/.60):0;
    const targetLoad=effort*effort*(3-2*effort);
    const a=1-Math.exp(-1/(FS*.04)),e=1-Math.exp(-1/(FS*.025));
    const modeCoefficient=x80Response&&control.lift?overrunCrossfade:a;
    // The target is constant within this block. A weight at zero can enter
    // only on its first sample, so preserve the old weights just once.
    const weights=this.weights,previousWeights=weights.slice(),entering=[],addresses=[.5,0,0];
    // Resolve the current readers and pressure shares once per block. Keep
    // sample updates and accumulation in their original mode and role order.
    const readers=stockRoles.map(role=>this.modes.map(mode=>this.voices[role][mode]));
    const shares=stockRoles.map(role=>this.shareStates.map(state=>state[role]));
    const roleEnergy=stockRoles.map(role=>this.stats.energy[role]);
    const transitions=stockRoles.map(role=>this.stats.transitions.roles[role]);
    const fixedRates=stockRoles.map(role=>this.modes.map((mode,index)=>{
      const voice=this.voices[role][mode];
      return index===0||voice.intervals.length===1&&voice.rateAt===StockGrainVoice.prototype.rateAt?
        voice.rateAt(.5):null;
    }));
    for(let i=0;i<frames;i++){
      this.position+=a*(control.operatingPoint-this.position);this.envelope+=e*((control.running?1:0)-this.envelope);
      if(loadPressure)loadPressure.position+=a*(targetLoad-loadPressure.position);
      x80Response?.advance();
      let weightTotal=0;
      for(let m=0;m<weights.length;m++){
        weights[m]+=modeCoefficient*(target[m]-weights[m]);
        // Complete only numerically negligible IIR tails. This is floating-
        // point completion, not an audible gate or another smoothing preset.
        if(target[m]===0&&weights[m]<Number.EPSILON)weights[m]=0;
        if(i===0&&previousWeights[m]===0&&weights[m]>0)entering.push(m);
        weightTotal+=weights[m];
      }
      addresses[1]=this.position;addresses[2]=1-this.position;
      for(let roleIndex=0;roleIndex<2;roleIndex++){
        const role=stockRoles[roleIndex],output=roleIndex?exhaust:engine;
        const voices=readers[roleIndex];
        let weightedRate=this.weights[0]*fixedRates[roleIndex][0];
        for(let m=1;m<this.weights.length;m++){
          if(this.weights[m]>0)weightedRate+=this.weights[m]*(fixedRates[roleIndex][m]??voices[m].rateAt(addresses[m]));
        }
        const rate=weightedRate/weightTotal,transition=transitions[roleIndex];
        transition.minimumCommonRateHz=Math.min(transition.minimumCommonRateHz,rate);
        transition.maximumCommonRateHz=Math.max(transition.maximumCommonRateHz,rate);
        const previousRate=roleIndex?this.commonRates.exhaust:this.commonRates.engine;
        if(previousRate!==null)transition.maximumRateStepHz=Math.max(transition.maximumRateStepHz,Math.abs(rate-previousRate));
        if(roleIndex)this.commonRates.exhaust=rate;else this.commonRates.engine=rate;
        if(i===0&&entering.length){
          let dominant=0;for(let m=0;m<previousWeights.length;m++)if(previousWeights[m]>previousWeights[dominant])dominant=m;
          const reference=voices[dominant];
          // Register before rendering this sample. Every active head then
          // consumes the same interval-rate increment, independently per role.
          for(const m of entering){transition.alignmentRequests++;this.stats.transitions.alignmentRequests++;
            if(voices[m].alignTo(reference,addresses[m],rate)){transition.alignments++;this.stats.transitions.phaseAlignments++;}}
        }
        const unloaded=loadPressure?.unloaded[roleIndex];
        const accelerationPressure=x80Response?x80Response.pressure(roleIndex):loadPressure?unloaded+(1-unloaded)*loadPressure.position:1;
        const decelerationPressure=x80Response?x80Roles[roleIndex].overrunPressure:1;
        let sum=0,expected=0;for(let m=0;m<this.modes.length;m++){
          if(this.weights[m]===0){transition.skippedVoiceFrames++;continue;}
          const voice=voices[m],share=shares[roleIndex][m]*(m===1?accelerationPressure:m===2?decelerationPressure:1);
          sum+=this.weights[m]*share*voice.next(addresses[m],rate);expected+=this.weights[m]*share*share*voice.lastExpectedEnergy;
        }
        // Declared pressure shares retain an explicit two-emitter budget.
        // Native REL numeric fields are not interpreted as amplitude gains.
        if(x80Response)sum=x80Response.colour(roleIndex,sum,weights[1]);
        const sourceEnvelope=this.gain*this.envelope;
        let value=sum*this.gain*this.envelope;
        let referenceEnergy=expected*sourceEnvelope**2;
        // Inferred events can only start at observe(), on the control edge
        // above. Authored events can still start partway through this block.
        if(role==='exhaust'&&events&&(!events.inference||events.active)){
          let eventShare=0;for(let m=0;m<this.weights.length;m++)eventShare+=this.weights[m]*this.shareStates[m][role];
          if(this.events.preserveTail){
            const event=this.events.next(this.frame,eventShare*this.gain);
            if(eventOutput!==null)eventOutput[i]=event;
            else{referenceEnergy+=2*value*event+event*event;value+=event;}
          }else{
            const event=this.events.next(this.frame)*eventShare;
            if(eventOutput!==null)eventOutput[i]=event*this.gain*this.envelope;
            else{
              value=(sum+event)*this.gain*this.envelope;
              referenceEnergy=(expected+(2*sum*event+event*event))*sourceEnvelope**2;
            }
          }
        }
        check(Number.isFinite(value)&&Math.abs(value)<=.98+1e-12,'source PCM bound');
        output[i]=value;this.stats.peak=Math.max(this.stats.peak,Math.abs(value));
        roleEnergy[roleIndex].actual+=value*value;roleEnergy[roleIndex].reference+=referenceEnergy;
        const previousPressure=roleIndex?this.previous.exhaust:this.previous.engine;
        this.stats.maximumStep=Math.max(this.stats.maximumStep,Math.abs(value-previousPressure));
        if(roleIndex)this.previous.exhaust=value;else this.previous.engine=value;
      }
      this.frame++;
    }
    this.stats.frames+=frames;return this.stats;
  }
}

const responseSmoothing = seconds => 1 - Math.exp(-1 / (FS * seconds));
const smooth = value => value * value * (3 - 2 * value);

const attack = responseSmoothing(.014);
const release = responseSmoothing(.045);
const overrunPressureRelease = responseSmoothing(.010);
const overrunCrossfade = responseSmoothing(.020);
const cutAttack = .012 * FS;
const cutHold = .04 * FS;
const cutEnd = .13 * FS;
const x80Roles = [
  {unloadedPressure: .80, unloadedColour: .53, loadedColour: .12, cutoff: 1800, torqueCut: .32, overrunPressure: .80},
  {unloadedPressure: .42, unloadedColour: .80, loadedColour: -.17, cutoff: 1450, torqueCut: .74, overrunPressure: .54},
].map(role => ({...role, filter: 1 - Math.exp(-2 * Math.PI * role.cutoff / FS)}));

// The native grain reader owns phase and pitch. This response controls how
// much of the recorded attack and pulse edge comes through with load.
class X80LoadResponse {
  constructor() {
    this.effort = 1;
    this.target = 1;
    this.filtered = [0, 0];
    this.cut = 0;
    this.shiftAge = cutEnd;
    this.previousGear = 0;
    this.previousLoad = 0;
    this.previousRevs = 0;
    this.release = release;
  }

  observe(control) {
    this.target = smooth(clamp((control.load - .25) / .60));
    this.release = control.lift ? overrunPressureRelease : release;
    const gear = control.running ? (control.gear ?? 0) : 0;
    if (this.shiftAge >= cutEnd && this.previousGear > 0 && gear === this.previousGear + 1 &&
        this.previousLoad >= .6 && this.previousRevs >= .60) this.shiftAge = 0;
    if (!control.running) {
      this.shiftAge = cutEnd;
      this.cut = 0;
    }
    this.previousGear = gear;
    this.previousLoad = control.load;
    this.previousRevs = control.operatingPoint;
  }

  advance() {
    this.effort += (this.target - this.effort) * (this.target > this.effort ? attack : this.release);
    if (this.shiftAge >= cutEnd) { this.cut = 0; return; }
    const age = this.shiftAge++;
    this.cut = age < cutAttack ? smooth(age / cutAttack) : 1 - smooth(clamp((age - cutHold) / (cutEnd - cutHold)));
  }

  pressure(roleIndex) {
    const role = x80Roles[roleIndex];
    return (role.unloadedPressure + (1 - role.unloadedPressure) * this.effort) * (1 - role.torqueCut * this.cut);
  }

  colour(roleIndex, raw, accelerationWeight) {
    const role = x80Roles[roleIndex];
    const low = this.filtered[roleIndex] += role.filter * (raw - this.filtered[roleIndex]);
    const mix = accelerationWeight * (role.unloadedColour + (role.loadedColour - role.unloadedColour) * this.effort);
    // The low-pass has unity DC gain and bounded input, so this normalises the
    // high shelf with its worst-case peak bound instead of clipping pulses.
    return (raw + mix * (low - raw)) / (1 + 2 * Math.max(0, -mix));
  }
}
