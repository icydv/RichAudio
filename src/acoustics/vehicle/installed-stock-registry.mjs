// Exact installed graph -> already verified PCM bank. No class/name fallback.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {isVerifiedStockBank,StockVehicleSource} from './stock-source.mjs';
import {StockSourceDataPreparation10} from './stock-source-preparation10.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/i.test(s);
const parseId=s=>typeof s==='string'&&/^(?:0x)?[a-f0-9]{8}$/i.test(s)?parseInt(s,16):null;
const id=s=>{const value=parseId(s);if(value===null)throw Error('exact stream/model hash required');return value;};
const route=s=>{if(typeof s!=='string'||!s)return null;return s.replaceAll('\\','/').toLowerCase();};
const channelRoles=[['engine','accel'],['exhaust','accel'],['engine','decel'],['exhaust','decel'],['engine','idle'],['exhaust','idle']];
const legacyNpcStreams={engine_idle:0x1d18b9a1,engine_accel:0x1f7402aa,exhaust_idle:0x179ddcaa,exhaust_accel:0x03ab9171};

function bankSignature(bank,context='player'){
 if(!isVerifiedStockBank(bank)||!digest(bank.provenance?.awcSha256))throw Error('loaded, provenance-bound stock bank required');
 if((bank.audioContext??'player')!==context)throw Error('decoded bank context differs');
 const archive=route(bank.provenance.archive),entry=route(bank.provenance.entry);
 if(!archive||!entry)throw Error('decoded stock bank requires an archive and entry path');
 const seen=new Set(),rows=[];
 for(const [index,[role,mode]] of channelRoles.entries()){
  if(context==='npc'&&mode==='decel')continue;
  const name=role+'_'+mode,records=bank.streams?.filter(s=>s.name===name),a=bank.layers[role][mode];
  if(records?.length!==1)throw Error('distinct required original stream identities required');
  const record=records[0],streamId=id(record.hash)&0x1fffffff;
  if(!streamId||seen.has(streamId))throw Error('distinct nonzero stock stream required for each channel');
  const asset=record.asset;
  if(asset?.file!==a.file||!digest(asset.sha256)||asset.sha256.toLowerCase()!==a.sha256.toLowerCase())
   throw Error('stock role must bind its exact original stream and PCM');
  if(context==='npc'){
   const legacy=record.graphChannelIndex===undefined&&streamId===legacyNpcStreams[name];
   if(!legacy&&record.graphChannelIndex!==index)throw Error('NPC role must bind its exact original graph channel');
  }
  seen.add(streamId);
  rows.push([streamId,bank.provenance.awcSha256.toLowerCase(),archive,entry,a.frames,a.sampleRate,a.sourceFormat.codec]);
 }
 return JSON.stringify(rows);
}

function graphSignature(sound,context='player'){
 if(sound?.ParserType!=='Dat54GranularSound'||!Array.isArray(sound.ChannelLinks)||sound.ChannelLinks.length!==channelRoles.length)return null;
 const seen=new Set(),rows=[];
 for(const [index,link] of sound.ChannelLinks.entries()){
  if(link?.Index!==index||!Array.isArray(link.Candidates))return null;
  const fullId=parseId(link.FullRelStreamHash),streamId=parseId(link.MaskedAwcStreamId);
  if(context==='npc'&&channelRoles[index][1]==='decel'){
   if(link.State!=='unused-channel'||fullId!==0||streamId!==0||link.CandidateCount!==0||link.Candidates.length!==0||link.Stream!==null||link.AwcSHA256!==null)return null;
   continue;
  }
  if(link.State!=='verified-installed-container-and-stream'||link.CandidateCount!==1||link.Candidates.length!==1||!digest(link.AwcSHA256)||!link.Stream)return null;
  const archive=route(link.Candidates[0]?.SourceArchive),entry=route(link.Candidates[0]?.Path);
  if(!archive||!entry||!streamId||streamId!==(fullId&0x1fffffff)||streamId!==parseId(link.Stream.StreamId)||seen.has(streamId))return null;
  seen.add(streamId);
  rows.push([streamId,link.AwcSHA256.toLowerCase(),archive,entry,link.Stream.Frames,link.Stream.SampleRate,link.Stream.Codec]);
 }
 return JSON.stringify(rows);
}
export function loadInstalledStockRegistry({catalogFile,catalogSha256,assets,npcAssets=null}){
 if(!digest(catalogSha256)||fs.statSync(catalogFile).size>128*1024*1024)throw Error('bounded digest-pinned catalogue required');
 const bytes=fs.readFileSync(catalogFile);if(hash(bytes)!==catalogSha256.toLowerCase())throw Error('installed catalogue digest differs');
 const c=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
 if(c.Schema!==1||c.Stage!=='codewalker-resolved-installation-model'||c.ParserErrorCount!==0||!digest(c.InputBinding?.CodeWalkerCoreSHA256)||
   c.InputBinding.CodeWalkerCoreSHA256.toLowerCase()!==assets.manifest.sourceAssemblies?.CodeWalkerCoreSha256?.toLowerCase()||
   !Array.isArray(c.Vehicles)||c.Vehicles.length>20000)throw Error('matching installed/parser catalogue required');
 const banks=new Map();for(const bank of assets.vehicles.values()){
  const signature=bankSignature(bank),existing=banks.get(signature)??[];existing.push(bank);banks.set(signature,existing);
 }
 const npcBanks=new Map();if(npcAssets){
  if(!digest(c.InputBinding.GameExecutableSHA256)||c.InputBinding.GameExecutableSHA256.toLowerCase()!==npcAssets.manifest.gameExecutableSha256?.toLowerCase()||c.InputBinding.CodeWalkerCoreSHA256.toLowerCase()!==npcAssets.manifest.sourceAssemblies?.CodeWalkerCoreSha256?.toLowerCase())throw Error('NPC installed game/parser provenance differs');
  for(const bank of npcAssets.vehicles.values()){const signature=bankSignature(bank,'npc'),matches=npcBanks.get(signature)??[];matches.push(bank);npcBanks.set(signature,matches);}
 }
 const npcResolution=sound=>{const signature=graphSignature(sound,'npc'),matches=signature?npcBanks.get(signature):null;
  return Object.freeze(matches?.length===1?{status:'available',bank:matches[0],basis:'exact-installed-four-stream-npc-graph',runtimeSelectionObserved:false}:
   {status:'unavailable',reason:!signature?'incomplete-or-unverified-four-state-npc-graph':matches?.length?'ambiguous-decoded-bank':'npc-bank-not-decoded',runtimeSelectionObserved:false});};
 const entries=new Map(),npcResolved=new Map();
 for(const v of c.Vehicles){
  const modelHash=id(v.ModelHash);if(entries.has(modelHash)||typeof v.Model!=='string')throw Error('distinct installed model identity required');
  const contexts={};for(const context of ['player']){
   const signature=graphSignature(v.Sounds?.[context==='player'?'EngineAccel':'EngineAccelNPC']),matches=signature?banks.get(signature):null;
   contexts[context]=Object.freeze(matches?.length===1?{status:'available',bank:matches[0],basis:'exact-installed-six-stream-graph',runtimeSelectionObserved:false}:
    {status:'unavailable',reason:!signature?'incomplete-or-unverified-six-state-graph':matches?.length?'ambiguous-decoded-bank':'bank-not-decoded',runtimeSelectionObserved:false});
  }
  // NPC graphs are resolved only on an explicit request, not enumerated here.
  entries.set(modelHash,Object.freeze({model:v.Model,modelHash,contexts:Object.freeze(contexts),npcSound:v.Sounds?.EngineAccelNPC}));
 }
 const prepared10=new StockSourceDataPreparation10();
 function resolve(modelHash,context){
  if(!Number.isInteger(modelHash)||modelHash<0||modelHash>0xffffffff||!['player','npc'].includes(context))throw Error('unsigned model hash and explicit context required');
  const entry=entries.get(modelHash);
  if(!entry)return {status:'unavailable',reason:'unknown-installed-model'};
  if(context==='player')return Object.freeze({model:entry.model,modelHash,...entry.contexts.player});
  if(!npcResolved.has(modelHash))npcResolved.set(modelHash,Object.freeze({model:entry.model,modelHash,...npcResolution(entry.npcSound)}));
  return npcResolved.get(modelHash);
 }
 return Object.freeze({catalogSha256:catalogSha256.toLowerCase(),modelCount:entries.size,
  resolve,
  fleetPreparationPairs(){
   const pairs=[],seen=new Set();
   for(const model of entries.keys())for(const context of npcBanks.size?['player','npc']:['player']){
    const {bank}=resolve(model,context);
    if(bank&&!seen.has(bank)){seen.add(bank);pairs.push({model,context});}
   }
   return pairs;
  },
  createSource(modelHash,context,options={}){
   const resolved=this.resolve(modelHash,context);if(resolved.status!=='available')throw Error('native stock source unavailable: '+resolved.reason);
   const plan=options.atlas==null?prepared10.get(resolved.bank):null;
   return new StockVehicleSource(resolved.bank,{...(plan?{preparation10:plan}:{}),...options});
  },
  prepareSource10(modelHash,context){
   const resolved=this.resolve(modelHash,context);if(resolved.status!=='available')throw Error('native stock source unavailable: '+resolved.reason);
   return prepared10.prepare(resolved.bank);
  },
  preparationDiagnostics10(){return prepared10.diagnostics();
  }
 });
}
