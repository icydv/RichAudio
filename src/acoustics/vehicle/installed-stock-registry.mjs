// Exact installed graph -> already verified PCM bank. No class/name fallback.
import fs from 'node:fs';
import {preparedAudioSelection} from '../setup/prepared-audio-selection.mjs';
import {verifySharedRoleRel} from './shared-role-rel-proof.mjs';
import {installedRoleControls,installedRoleControlsSha256} from './installed-role-controls.mjs';
import {verifyInstalledSlotSwap} from './installed-role-variation.mjs';
import {projectRegisteredWavepacks} from './registered-wavepack-projection.mjs';
import {stockPopsMatchBank} from './stock-events.mjs';
import {createHash} from 'node:crypto';
import {isCompactPlayerBank10} from './indexed-player-pcm10.mjs';
import {supportsStockPcmRate,installedGranularGraphContract,isIndexedStockPlayerBank,isIndexedStockNpcBank,isVerifiedStockBank,StockVehicleSource} from './stock-source.mjs';
import {StockSourceDataPreparation10} from './stock-source-preparation10.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/i.test(s);
const parseId=s=>typeof s==='string'&&/^(?:0x)?[a-f0-9]{8}$/i.test(s)?parseInt(s,16):null;
const id=s=>{const value=parseId(s);if(value===null)throw Error('exact stream/model hash required');return value;};
const route=s=>{if(typeof s!=='string'||!s)return null;return s.replaceAll('\\','/').toLowerCase();};
const channelRoles=[['engine','accel'],['exhaust','accel'],['engine','decel'],['exhaust','decel'],['engine','idle'],['exhaust','idle']];
const legacyNpcStreams={engine_idle:0x1d18b9a1,engine_accel:0x1f7402aa,exhaust_idle:0x179ddcaa,exhaust_accel:0x03ab9171};

function supportedSlotOrder(rows,context,sourceIdentity,allowRepeated){
 const ids=rows.map(row=>row[0]);
 const distinct=new Set(ids).size;
 if(distinct===rows.length)return true;
 if(!allowRepeated||context!=='player'||rows.length!==6||distinct!==4)return false;
 return [2,3].every(index=>JSON.stringify(rows[index])===JSON.stringify(rows[index-2])&&
  sourceIdentity(index)!==null&&sourceIdentity(index)===sourceIdentity(index-2));
}

function bankSignature(bank,context='player'){
 const hasBank=isVerifiedStockBank(bank)||(context==='npc'?isIndexedStockNpcBank(bank):isIndexedStockPlayerBank(bank));
 if(!hasBank||!digest(bank.provenance?.awcSha256))throw Error('loaded, provenance-bound stock bank required');
 if((bank.audioContext??'player')!==context)throw Error('decoded bank context differs');
 const archive=route(bank.provenance.archive),entry=route(bank.provenance.entry);
 if(!archive||!entry)throw Error('decoded stock bank requires an archive and entry path');
 const rows=[],recordsBySlot=[];
 for(const [index,[role,mode]] of channelRoles.entries()){
  if(context==='npc'&&mode==='decel')continue;
  const name=role+'_'+mode,records=bank.streams?.filter(s=>s.name===name),a=bank.layers[role][mode];
  if(records?.length!==1)throw Error('distinct required original stream identities required');
  const record=records[0],streamId=id(record.hash)&0x1fffffff;
  if(!streamId)throw Error('distinct nonzero stock stream required for each channel');
  const asset=record.asset;
  if(asset?.file!==a.file||!digest(asset.sha256)||asset.sha256.toLowerCase()!==a.sha256.toLowerCase())
   throw Error('stock role must bind its exact original stream and PCM');
  if(context==='npc'||bank.graphSourceContract===installedGranularGraphContract){
   const legacy=record.graphChannelIndex===undefined&&streamId===legacyNpcStreams[name];
   if(record.graphChannelIndex!==index&&(!legacy||bank.graphSourceContract===installedGranularGraphContract))
    throw Error('Stock role must bind its exact original graph channel');
  }
  recordsBySlot[index]=asset;
  rows.push([streamId,bank.provenance.awcSha256.toLowerCase(),archive,entry,a.frames,a.sampleRate,a.sourceFormat.codec]);
 }
 const sourceIdentity=index=>{
  const a=recordsBySlot[index];
  return digest(a.sourcePcmSha256)?JSON.stringify([a.sha256.toLowerCase(),a.sourcePcmSha256.toLowerCase(),a.sourceFormat,isCompactPlayerBank10(bank)?a.granularSha256:a.granular]):null;
 };
 if(!supportedSlotOrder(rows,context,sourceIdentity,bank.graphSourceContract===installedGranularGraphContract))
  throw Error('distinct nonzero stock stream required unless both component decel slots reuse their exact accel PCM');
 return JSON.stringify(rows);
}

function graphSignature(sound,context='player'){
 if(sound?.ParserType!=='Dat54GranularSound'||!Array.isArray(sound.ChannelLinks)||sound.ChannelLinks.length!==channelRoles.length)return null;
 const rows=[];
 for(const [index,link] of sound.ChannelLinks.entries()){
  if(link?.Index!==index||!Array.isArray(link.Candidates))return null;
  const fullId=parseId(link.FullRelStreamHash),streamId=parseId(link.MaskedAwcStreamId);
  if(context==='npc'&&channelRoles[index][1]==='decel'){
   if(link.State!=='unused-channel'||fullId!==0||streamId!==0||link.CandidateCount!==0||link.Candidates.length!==0||link.Stream!==null||link.AwcSHA256!==null)return null;
   continue;
  }
  if(link.State!=='verified-installed-container-and-stream'||link.CandidateCount!==1||link.Candidates.length!==1||!digest(link.AwcSHA256)||!link.Stream)return null;
  const archive=route(link.Candidates[0]?.SourceArchive),entry=route(link.Candidates[0]?.Path);
  if(!archive||!entry||!streamId||streamId!==(fullId&0x1fffffff)||streamId!==parseId(link.Stream.StreamId))return null;
  rows.push([streamId,link.AwcSHA256.toLowerCase(),archive,entry,link.Stream.Frames,link.Stream.SampleRate,link.Stream.Codec]);
 }
 const sourceIdentity=index=>{
  const link=sound.ChannelLinks[index],container=parseId(link.ContainerHash);
  return container===null?null:JSON.stringify([container,parseId(link.FullRelStreamHash)]);
 };
 return supportedSlotOrder(rows,context,sourceIdentity,true)?JSON.stringify(rows):null;
}
const roleGraph=(vehicle,context)=>vehicle?.Sounds?.[context==='npc'?'EngineAccelNPC':'EngineAccel'];

export function describeInstalledStockGraph(vehicle,context){
 if(!['player','npc'].includes(context))throw Error('explicit installed source context required');
 const signature=graphSignature(roleGraph(vehicle,context),context);
 if(signature===null)return null;
 const streams=JSON.parse(signature);
 const [,awcSha256,archive,entry]=streams[0];
 if(!streams.every(([,sha,source,member,frames,rate,codec])=>sha===awcSha256&&source===archive&&member===entry&&
  Number.isInteger(frames)&&frames>4096&&frames<=1920000&&supportsStockPcmRate(rate)&&codec===0))return null;
 return {signature,archive,entry,awcSha256};
}

function indexBanks({library,context,catalogue,models,catalogSha256,projection}){
 const banks=new Map();
 for(const bank of library.vehicles.values()){
  const signature=bankSignature(bank,context);
  if(bank.graphSourceContract===installedGranularGraphContract){
   const pin=bank.provenance;
   const game=catalogue.InputBinding.GameExecutableSHA256;
   const registered=projection?.allowed.get(id(pin.modelHash)+':'+context);
   if(registered&&(route(pin.archive)!==registered.archive||route(pin.entry)!==registered.member||pin.archiveSha256?.toLowerCase()!==registered.archiveSha256||
    pin.awcSha256?.toLowerCase()!==registered.awcSha256||pin.awcRawEntrySha256?.toLowerCase()!==registered.rawAwcSha256))throw Error('Registered physical stock member differs');
   const expectedCatalog=registered?projection.sha256:catalogSha256.toLowerCase();
   if(!digest(game)||game.toLowerCase()!==library.manifest.gameExecutableSha256?.toLowerCase()||
    pin.catalogueSha256?.toLowerCase()!==expectedCatalog||!digest(pin.archiveSha256))
    throw Error('installed graph bank catalogue or executable binding differs');
   const receipts=library.manifest.archiveBindings;
   const matches=Array.isArray(receipts)&&receipts.length<=2048?
    receipts.filter(row=>route(row?.archive)===route(pin.archive)):[];
   const expected=pin.archiveSha256.toLowerCase();
   if(!matches.length||!matches.every(row=>row.unchanged===true&&row.beforeSha256?.toLowerCase()===expected&&
    row.afterSha256?.toLowerCase()===expected))
    throw Error('installed graph bank archive receipt differs');
   const origin=models.get(id(pin.modelHash)),graph=roleGraph(origin,context);
   if(origin?.Model!==bank.model||id(pin.graphHash)!==id(graph?.Hash)||graphSignature(graph,context)!==signature)
    throw Error('decoded PCM differs from its originating installed graph');
  }
  const matches=banks.get(signature)??[];
  matches.push(bank);
  banks.set(signature,matches);
 }
 return banks;
}

export function loadInstalledStockRegistry({catalogFile,catalogSha256,assets,npcAssets=null,gameSetup=null}){
 if(!digest(catalogSha256)||fs.statSync(catalogFile).size>128*1024*1024)throw Error('bounded digest-pinned catalogue required');
 const bytes=fs.readFileSync(catalogFile);if(hash(bytes)!==catalogSha256.toLowerCase())throw Error('installed catalogue digest differs');
 const c=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
 if(gameSetup?.expectedBuildSha256!==undefined&&(!digest(gameSetup.expectedBuildSha256)||
   c.InputBinding?.GameExecutableSHA256?.toLowerCase()!==gameSetup.expectedBuildSha256.toLowerCase()))throw Error('Selected setup catalogue belongs to a different game build');
 if(c.Schema!==1||c.Stage!=='codewalker-resolved-installation-model'||c.ParserErrorCount!==0||!digest(c.InputBinding?.CodeWalkerCoreSHA256)||
   c.InputBinding.CodeWalkerCoreSHA256.toLowerCase()!==assets.manifest.sourceAssemblies?.CodeWalkerCoreSha256?.toLowerCase()||
   !Array.isArray(c.Vehicles)||c.Vehicles.length>20000)throw Error('matching installed/parser catalogue required');
 const spec=assets.manifest.registeredWavepackProjection??npcAssets?.manifest.registeredWavepackProjection;
 if(assets.manifest.registeredWavepackProjection&&npcAssets?.manifest.registeredWavepackProjection&&
  JSON.stringify(spec)!==JSON.stringify(npcAssets.manifest.registeredWavepackProjection))throw Error('Conflicting registered wavepack evidence');
 const projection=spec?projectRegisteredWavepacks(c,catalogSha256.toLowerCase(),spec):null;
 const models=new Map();
 for(const v of c.Vehicles){
  const modelHash=id(v.ModelHash);if(models.has(modelHash)||typeof v.Model!=='string')throw Error('distinct installed model identity required');
  models.set(modelHash,projection?.models.get(modelHash)??v);
 }
 const banks=indexBanks({library:assets,context:'player',catalogue:c,models,catalogSha256,projection});
 let npcBanks=new Map();if(npcAssets){
  if(!digest(c.InputBinding.GameExecutableSHA256)||c.InputBinding.GameExecutableSHA256.toLowerCase()!==npcAssets.manifest.gameExecutableSha256?.toLowerCase()||c.InputBinding.CodeWalkerCoreSHA256.toLowerCase()!==npcAssets.manifest.sourceAssemblies?.CodeWalkerCoreSha256?.toLowerCase())throw Error('NPC installed game/parser provenance differs');
  npcBanks=indexBanks({library:npcAssets,context:'npc',catalogue:c,models,catalogSha256,projection});
 }
 const npcResolution=sound=>{const signature=graphSignature(sound,'npc'),matches=signature?npcBanks.get(signature):null;
  return Object.freeze(matches?.length===1?{status:'available',bank:matches[0],basis:'exact-installed-four-stream-npc-graph',runtimeSelectionObserved:false}:
   {status:'unavailable',reason:!signature?'incomplete-or-unverified-four-state-npc-graph':matches?.length?'ambiguous-decoded-bank':'npc-bank-not-decoded',runtimeSelectionObserved:false});};
 const entries=new Map(),npcResolved=new Map();
 for(const [modelHash,v] of models){
  const contexts={};for(const context of ['player']){
   const signature=graphSignature(v.Sounds?.[context==='player'?'EngineAccel':'EngineAccelNPC']),matches=signature?banks.get(signature):null;
   contexts[context]=Object.freeze(matches?.length===1?{status:'available',bank:matches[0],basis:'exact-installed-six-stream-graph',runtimeSelectionObserved:false}:
    {status:'unavailable',reason:!signature?'incomplete-or-unverified-six-state-graph':matches?.length?'ambiguous-decoded-bank':'bank-not-decoded',runtimeSelectionObserved:false});
  }
  // NPC graphs are resolved only on an explicit request, not enumerated here.
  entries.set(modelHash,Object.freeze({model:v.Model,modelHash,contexts:Object.freeze(contexts),npcSound:v.Sounds?.EngineAccelNPC}));
 }
 const prepared10=new StockSourceDataPreparation10();
 function resolveBank(modelHash,context){
  if(!Number.isInteger(modelHash)||modelHash<0||modelHash>0xffffffff||!['player','npc'].includes(context))throw Error('unsigned model hash and explicit context required');
  const entry=entries.get(modelHash);
  if(!entry)return {status:'unavailable',reason:'unknown-installed-model'};
  if(context==='player')return Object.freeze({model:entry.model,modelHash,...entry.contexts.player});
  if(!npcResolved.has(modelHash))npcResolved.set(modelHash,Object.freeze({model:entry.model,modelHash,...npcResolution(entry.npcSound)}));
  return npcResolved.get(modelHash);
 }
 function verifyInstalledRole(row,bank){
  const proof=row.installedGraphProof,vehicle=models.get(row.modelHash),pin=bank.provenance;
  if(!proof||bank.graphSourceContract!==installedGranularGraphContract||!vehicle||
     row.model!==vehicle.Model||proof.catalogSha256!==catalogSha256.toLowerCase()||proof.role!==row.role||
     route(proof.archive)!==route(pin.archive)||route(proof.entry)!==route(pin.entry)||proof.awcSha256!==pin.awcSha256.toLowerCase()||
     proof.archiveSha256!==pin.archiveSha256.toLowerCase()||proof.graphHash!==roleGraph(vehicle,row.role)?.Hash?.toLowerCase()||
     proof.sourceModelHash!==undefined&&proof.sourceModelHash!==parseId(pin.modelHash))return false;
  const control=row.audio?.controls?.[0];
  if(!control||row.audio.controls.length!==1||control.id!=='installed-role-graph')return false;
  const data=installedRoleControls(vehicle,row.role);
  const supported=row.classification==='stock'&&!proof.delta||
    parseId(pin.modelHash)===row.modelHash&&verifyInstalledSlotSwap(row,data);
  return supported&&
    control.sha256===installedRoleControlsSha256(vehicle,row.role)&&route(control.path)===route(data.records[3].SourceRel)&&
    (proof.sharedRel?verifySharedRoleRel(row,data,gameSetup):data.records.every(r=>route(r.SourceRel)?.startsWith(route(proof.archive)+'/')))&&
    row.audio.slots.every(s=>s.unused||route(s.path)===route(proof.entry)&&s.sha256===proof.awcSha256);
 }
 const selected=gameSetup&&preparedAudioSelection(gameSetup,verifyInstalledRole);
 const resolve=selected?(model,context)=>selected.resolve(model,context,resolveBank):resolveBank;
 return Object.freeze({catalogSha256:catalogSha256.toLowerCase(),modelCount:entries.size,
  resolve,
  bindX80ExhaustPops(event){
   const player=resolve(0x7e8f677f,'player').bank;
   if(!player||!stockPopsMatchBank(event,player))throw Error('X80 exhaust events require the exact installed player bank');
  },
  fleetPreparationPairs(){
   const pairs=[],seen=new Set();
   for(const model of selected?.selectedModels??entries.keys())for(const context of npcBanks.size?['player','npc']:['player']){
    const {bank}=resolve(model,context);
    if(bank&&!seen.has(bank)){seen.add(bank);pairs.push({model,context});}
   }
   return pairs;
  },
  createSource(modelHash,context,options={}){
   const resolved=this.resolve(modelHash,context);if(resolved.status!=='available')throw Error('native stock source unavailable: '+resolved.reason);
   if(isIndexedStockNpcBank(resolved.bank))throw Error('indexed NPC PCM belongs to its owning worker');
   const plan=options.atlas==null?prepared10.get(resolved.bank):null;
   return new StockVehicleSource(resolved.bank,{...(plan?{preparation10:plan}:{}),...options});
  },
  prepareSource10(modelHash,context){
   const resolved=this.resolve(modelHash,context);if(resolved.status!=='available')throw Error('native stock source unavailable: '+resolved.reason);
   if(isIndexedStockNpcBank(resolved.bank))throw Error('indexed NPC PCM belongs to its owning worker');
   return prepared10.prepare(resolved.bank);
  },
  preparedSourcePlan10(bank){return prepared10.get(bank);},
  adoptPlayerSourcePlan10(modelHash,plan){
   const resolved=resolve(modelHash,'player');
   if(resolved.status!=='available')throw Error('verified player plan unavailable');
   prepared10.adopt(resolved.bank,plan);
  },
  removePlayerSourcePlan10(bank){
   if(!isVerifiedStockBank(bank)||(bank.audioContext??'player')!=='player')throw Error('verified player plan required');
   return prepared10.remove(bank);
  },
  preparationDiagnostics10(){return prepared10.diagnostics();
  }
 });
}
