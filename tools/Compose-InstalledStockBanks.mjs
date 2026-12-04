// Offline source staging from immutable decode receipts. Every new bank is
// exercised through the actual installed registry and source before admission.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {checkInstalledStockStage} from './Check-InstalledStockStage.mjs';
import {expandRolePcmBindings} from './stock-pcm-package.mjs';
import {loadStockCatalogAssets,loadStockNpcAssets,releaseStockSourcePreparation10,writeStockPlayerAssetIndex} from '../src/acoustics/vehicle/stock-source.mjs';
import {readIndexedPlayerBody10,validatePlayerIndexPack10} from '../src/acoustics/vehicle/indexed-player-pcm10.mjs';
import {loadInstalledStockRegistry} from '../src/acoustics/vehicle/installed-stock-registry.mjs';

const privateRoot=path.resolve(import.meta.dirname,'../.local');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=file=>hash(fs.readFileSync(file));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const pin=file=>({file,sha256:sha(file)});
const canonical=s=>process.platform==='win32'?s.toLowerCase():s;
const isDigest=s=>typeof s==='string'&&/^[0-9a-f]{64}$/i.test(s);
const same=(actual,expected)=>{assert.ok(isDigest(expected));assert.equal(actual.toLowerCase(),expected.toLowerCase());};
const encode=value=>JSON.stringify(value)+'\n';
const inside=(root,file)=>canonical(file).startsWith(canonical(root+path.sep));
export function contained(root,name){
 assert.ok(typeof name==='string'&&name.length>0&&name.split('/').every(s=>/^[\w.-]+$/.test(s)&&!s.endsWith('.')&&!/^(con|nul|prn|aux|com[1-9]|lpt[1-9])(\.|$)/i.test(s)),'invalid relative file');
 const file=path.resolve(root,name);assert.ok(inside(root,file));
 for(let p=file;;p=path.dirname(p)){
  const item=fs.lstatSync(p,{throwIfNoEntry:false});
  if(item){assert.ok(!item.isSymbolicLink(),'linked path refused');assert.equal(canonical(fs.realpathSync.native(p)),canonical(p),'linked path refused');}
  if(p===path.dirname(p))break;
 }
 return file;
}
function saveOnce(file,bytes){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 if(fs.existsSync(file)){assert.equal(sha(file),hash(bytes),'changed immutable output');return;}
 fs.writeFileSync(file,bytes,{flag:'wx'});
}
function implementationPin(){
 const files=new Map();
 function visit(file){
  if(files.has(file))return;
  const source=fs.readFileSync(file,'utf8');files.set(file,hash(source));
  for(const match of source.matchAll(/(?:from\s*|import\s*\()(['"])(\.{1,2}\/[^'"]+\.mjs)\1/g)){
   visit(path.resolve(path.dirname(file),match[2]));
  }
 }
 visit(path.join(import.meta.dirname,'Compose-InstalledStockBanks.mjs'));
 const repo=path.resolve(import.meta.dirname,'..');
 return hash(encode([...files].map(([file,sha256])=>[path.relative(repo,file).split(path.sep).join('/'),sha256]).sort()));
}
function verifyJob(job,queue,cfg,batch){
 const folder=contained(cfg.jobsRoot,job.id);
 assert.match(job.id,/^[0-9a-f]{64}$/);
 const complete=read(contained(folder,'complete.json'));
 assert.equal(complete.job,job.id);assert.match(complete.attempt,/^attempt-[A-Za-z0-9]{6}$/);
 const root=contained(folder,complete.attempt+'/decoded');
 for(const [field,name] of [['manifest','manifest.json'],['evidence','decode-evidence.json']]){
  const file=contained(root,name);assert.equal(canonical(path.resolve(job[field])),canonical(file));
  same(sha(file),complete[field+'Sha256']);same(job[field+'Sha256'],complete[field+'Sha256']);
 }
 const manifest=read(job.manifest),evidence=read(job.evidence),bank=manifest.vehicles[0],npc=job.context==='npc';
 assert.equal(manifest.vehicles.length,1);assert.equal(evidence.vehicles.length,1);
 assert.ok(evidence.complete===true&&evidence.gameWrites===false&&evidence.endpointOpened===false);
 same(manifest.gameExecutableSha256,batch.executableSha256);
 same(manifest.sourceAssemblies.CodeWalkerCoreSha256,batch.parserSha256);
 same(evidence.CodeWalkerCoreSha256,batch.parserSha256);same(bank.provenance.catalogueSha256,cfg.catalogSha256);
 assert.equal(bank.model,job.model);assert.equal((bank.audioContext??'player'),job.context);
 assert.equal(bank.provenance.entry.toLowerCase(),queue.member.toLowerCase());same(bank.provenance.awcSha256,queue.awcSha256);
 const reported=evidence.vehicles[0];assert.equal(reported.model,bank.model);
 same(bank.provenance.awcRawEntrySha256,reported.provenance.awcRawEntrySha256);
 const archives=manifest.archiveBindings;assert.equal(archives.length,1);assert.ok(archives[0].unchanged);
 same(archives[0].beforeSha256,bank.provenance.archiveSha256);same(archives[0].afterSha256,bank.provenance.archiveSha256);
 assert.deepEqual(evidence.archiveBindings,archives);
 assert.equal(bank.streams.length,queue.streams.length);
 const layers=queue.streams.map(s=>{
  const name=s.role.replace('-','_'),[component,mode]=s.role.split('-');
  const stream=bank.streams.find(r=>r.graphChannelIndex===s.index),layer=bank.layers[component][mode];
  assert.equal(stream.name,name);assert.equal(parseInt(stream.hash,16)&0x1fffffff,s.stream);
  assert.equal(layer.frames,s.frames);assert.equal(layer.sampleRate,s.sampleRate);assert.equal(layer.sourceFormat.codec,s.codec);
  assert.deepEqual(stream.asset,layer);same(sha(contained(root,layer.file)),layer.sha256);
  const report=reported.streams.find(row=>row.name===name);
  same(report.floatSha256,layer.sha256);same(report.sourcePcmSha256,layer.sourcePcmSha256);
  assert.ok(report.rawPcmEqualsDecoded&&report.wavPcmEqualsDecoded&&report.floatRoundTripMaximumInt16Error===0);
  return {index:s.index,role:s.role,streamId:s.stream,frames:s.frames,sampleRate:s.sampleRate,codec:s.codec,file:layer.file,sha256:layer.sha256.toLowerCase(),sourcePcmSha256:layer.sourcePcmSha256.toLowerCase()};
 });
 const proofFile=contained(cfg.proofs,job.id+'.json');
 const verification=contained(cfg.proofs,job.id+'-'+cfg.implementation+'.binding.json');
 if(fs.existsSync(verification)){
  const bound=read(verification),proof=read(proofFile);
  assert.deepEqual(bound,{implementation:cfg.implementation,queueSha256:cfg.queueSha256.toLowerCase(),proofSha256:sha(proofFile)});
  assert.equal(proof.jobId,job.id);assert.equal(proof.signature,queue.signature);
  assert.equal(proof.manifest.sha256,sha(job.manifest));assert.equal(proof.evidence.sha256,sha(job.evidence));
  assert.deepEqual(proof.layers,layers);
  return {proof,bank,root,archive:archives[0],verification};
 }
 const lib=npc?loadStockNpcAssets(job.manifest):loadStockCatalogAssets(job.manifest);
 const registry=loadInstalledStockRegistry({catalogFile:cfg.catalogFile,catalogSha256:cfg.catalogSha256,
  assets:npc?{manifest:lib.manifest,vehicles:new Map()}:lib,npcAssets:npc?lib:null});
 const selected=registry.resolve(job.modelHash,job.context).bank;
 assert.equal(selected?.model,job.model);
 for(const alias of queue.aliases)assert.equal(registry.resolve(alias.modelHash,job.context).bank,selected);
 const plan=registry.prepareSource10(job.modelHash,job.context);
 const source=registry.createSource(job.modelHash,job.context);
 const blocks=[],frames=512;
 for(const [operatingPoint,load,lift] of [[.08,0,false],[.35,.65,false],[.72,.85,false],[.55,.15,true]]){
  const control={running:true,operatingPoint,load,lift};
  const engine=new Float32Array(frames),exhaust=new Float32Array(frames);
  source.renderInto(control,engine,exhaust);
  const measured=array=>{
   assert.ok(array.every(Number.isFinite));
   const sumSquares=array.reduce((n,v)=>n+v*v,0);assert.ok(sumSquares>0,'empty source block');
   return {sha256:hash(Buffer.from(array.buffer)),sumSquares,peak:array.reduce((p,v)=>Math.max(p,Math.abs(v)),0)};
  };
  blocks.push({startFrame:source.frame-frames,frames,control,engine:measured(engine),exhaust:measured(exhaust)});
 }
 assert.equal(source.frame,frames*blocks.length);assert.ok(plan.bytes>0);assert.ok(releaseStockSourcePreparation10(plan));
 const proof={schema:1,jobId:job.id,context:job.context,model:job.model,modelHash:job.modelHash,signature:queue.signature,recipe:queue.recipe,
  aliases:queue.aliases.map(({name,modelHash})=>({name,modelHash})),archive:queue.archive,entry:queue.member,awcSha256:queue.awcSha256,
  archiveSha256:bank.provenance.archiveSha256.toLowerCase(),rawEntrySha256:bank.provenance.awcRawEntrySha256.toLowerCase(),
  catalogueSha256:cfg.catalogSha256.toLowerCase(),parserSha256:batch.parserSha256,executableSha256:batch.executableSha256,
  manifest:pin(job.manifest),evidence:pin(job.evidence),layers,planBytes:plan.bytes,grainPlans:plan.grainPlans,pcmBytes:layers.reduce((sum,v)=>sum+4*v.frames,0),
  timelineBytes:layers.reduce((sum,v,i)=>sum+(plan.voiceTextures[i]?(v.frames+1)*8:0),0),sourceBlocks:blocks,sourceSampleRate:48000,renderedFrames:source.frame,gameOpened:false,endpointOpened:false};
 return {proof,bank,root,archive:archives[0],verification};
}

function appendVerifiedBank(original,models,row,archive){
 assert.ok(!models.has(row.model),'duplicate model claim');models.add(row.model);
 const prior=original.archiveBindings.find(r=>r.archive.toLowerCase()===archive.archive.toLowerCase());
 if(prior){same(prior.beforeSha256,archive.beforeSha256);same(prior.afterSha256,archive.afterSha256);}
 else original.archiveBindings.push(archive);
 original.vehicles.push(row);
}

// Each contribution is a verified single-job manifest with PCM paths
// relative to the final role directory. Aggregate without reading its PCM.
export function composeInstalledRoleManifest(contributions,context){
 assert.ok(['player','npc'].includes(context)&&contributions.length>0&&contributions.length<=2048);
 const result={...contributions[0],vehicles:[],archiveBindings:[]},models=new Set();
 for(const m of contributions){
  assert.equal(m.schema,1);assert.equal(m.format,result.format);assert.equal(m.sampleRateBasis,result.sampleRateBasis);
  same(m.gameExecutableSha256,result.gameExecutableSha256);
  assert.deepEqual(m.sourceAssemblies,result.sourceAssemblies);
  assert.equal(m.vehicles.length,1);assert.equal(m.archiveBindings.length,1);
  const [bank]=m.vehicles,[archive]=m.archiveBindings;
  assert.equal(bank.audioContext??'player',context);
  assert.ok(archive.unchanged&&bank.provenance.archive.toLowerCase()===archive.archive.toLowerCase());
  same(archive.beforeSha256,archive.afterSha256);same(archive.beforeSha256,bank.provenance.archiveSha256);
  appendVerifiedBank(result,models,bank,archive);
 }
 return result;
}

export function composeInstalledBanks(cfg){
 for(const key of ['jobsRoot','baseline','queue','catalogFile','output','proofs'])cfg[key]=path.resolve(cfg[key]);
 assert.ok(inside(privateRoot,cfg.output)&&inside(privateRoot,cfg.proofs)&&inside(privateRoot,cfg.jobsRoot),'private staging root required');
 for(const key of ['jobsRoot','output','proofs'])contained(privateRoot,path.relative(privateRoot,cfg[key]).split(path.sep).join('/'));
 cfg.implementation=implementationPin();
 const baseRoot=path.dirname(cfg.baseline);let base=read(cfg.baseline);same(sha(cfg.baseline),cfg.baselineSha256);
 if(base.stockPcmBindingMode==='role-manifests-01'&&!base.bindings.some(pin=>/^sources\/(?:player|npc)\/.*\.f32$/i.test(pin.file)))
  base=expandRolePcmBindings(baseRoot,base);
 if(cfg.compactPlayerIndex===true)assert.ok(base.stockPcmBindingMode==='role-manifests-01'&&base.fleetPlayerResidency===true&&
  base.fleetSourceAdmission==='prepared-only'&&base.vehicleSourcePolicy==='catalogue-fleet-01','Compact player index requires indexed fleet residency');
 same(sha(cfg.catalogFile),cfg.catalogSha256);same(sha(cfg.queue),cfg.queueSha256);
 const queue=read(cfg.queue).jobs,origins=new Map();
 for(const group of queue)for(const a of group.aliases){
  const key=group.role+':'+a.modelHash;assert.ok(!origins.has(key),'duplicate catalogue claim');origins.set(key,group);
 }
 const additions=[],seen=new Set(),bindings=new Map();
 for(const batchFile of cfg.batches){
  const batch=read(batchFile);same(batch.catalogSha256,cfg.catalogSha256);same(batch.executableSha256,base.gameSha256);
  for(const j of batch.jobs.filter(j=>['decoded','reused'].includes(j.status))){
   const target=origins.get(j.context+':'+j.modelHash);assert.ok(target,'unranked bank');
   assert.ok(!seen.has(target.key),'duplicate exact role recipe claim');seen.add(target.key);
   try{
    const result=verifyJob(j,target,cfg,batch);
    const proofFile=contained(cfg.proofs,j.id+'.json');saveOnce(proofFile,encode(result.proof));
    saveOnce(result.verification,encode({implementation:cfg.implementation,queueSha256:cfg.queueSha256.toLowerCase(),proofSha256:sha(proofFile)}));
    additions.push(cfg.verifyOnly?{proof:result.proof,context:j.context,proofFile}:{...result,context:j.context,proofFile});
   }catch(error){
    if(!cfg.withholdFailures)throw error;
    const rejection=contained(cfg.proofs,j.id+'-withheld.json');
    saveOnce(rejection,encode({jobId:j.id,context:j.context,model:j.model,signature:target.signature,reason:error.message}));
   }
  }
 }
 if(cfg.verifyOnly)return {decodedPrepared:additions.length,proofs:additions.map(r=>r.proofFile)};
 additions.sort((a,b)=>a.proof.signature.localeCompare(b.proof.signature)||a.context.localeCompare(b.context));
 function copy(file,name,expected){
  const output=contained(cfg.output,name);same(sha(file),expected);
  assert.ok(!bindings.has(canonical(name)),'duplicate payload file claim');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  if(!fs.existsSync(output))fs.copyFileSync(file,output,fs.constants.COPYFILE_EXCL);
  same(sha(output),expected);bindings.set(canonical(name),{file:name,sha256:expected.toLowerCase()});
 }
 for(const prior of base.bindings)copy(contained(baseRoot,prior.file),prior.file,prior.sha256);
 const result={...base};
 for(const context of ['player','npc']){
  const key=context+'Manifest',original=read(contained(baseRoot,base[key]));
  const compact=context==='player'&&(cfg.compactPlayerIndex===true||original.playerIndex!==undefined);
  if(original.playerIndex!==undefined){
   assert.equal(context,'player','Only player banks have a body pack');
   const pack=validatePlayerIndexPack10(original),directory=path.dirname(contained(baseRoot,base[key]));
   original.vehicles=original.vehicles.map(row=>readIndexedPlayerBody10(directory,pack,row));
   delete original.playerIndex;
   bindings.delete(canonical(path.posix.join(path.posix.dirname(base[key]),pack.file)));
  }
  const models=new Set(original.vehicles.map(v=>v.model));
  for(const added of additions.filter(r=>r.context===context)){
   const row=added.bank;
   for(const layer of Object.values(row.layers).flatMap(Object.values)){
    copy(contained(added.root,layer.file),'sources/'+context+'/'+layer.file,layer.sha256);delete layer.wavFile;
   }
   for(const stream of row.streams)delete stream.asset.wavFile;
   appendVerifiedBank(original,models,row,added.archive);
  }
  result[key]='sources/'+context+'/installed-coverage.json';
  const bytes=encode(original);
  if(bindings.has(canonical(result[key])))result[key]='sources/'+context+'/installed-coverage-'+hash(bytes)+'.json';
  const file=contained(cfg.output,result[key]);
  if(compact){
   const index=writeStockPlayerAssetIndex(file,{outputDirectory:path.dirname(file),manifestData:original,
    sustainAtlasFile:contained(cfg.output,base.atlas)});
   result[key]='sources/player/'+path.basename(index.manifest.file);
   bindings.delete(canonical(base[key]));
   for(const row of [index.manifest,index.body]){
    const name='sources/player/'+path.basename(row.file);
    bindings.set(canonical(name),{file:name,sha256:row.sha256});
   }
  }else{
   saveOnce(file,bytes);
   assert.ok(!bindings.has(result[key]));bindings.set(result[key],{file:result[key],sha256:sha(file)});
  }
 }
 result.bindings=[...bindings.values()].sort((a,b)=>a.file.localeCompare(b.file,'en'));
 const registryEvidence=checkInstalledStockStage({baseRoot,base,output:cfg.output,result,proofs:additions.map(a=>a.proof)});
 saveOnce(contained(cfg.output,'verified-role-mappings.json'),encode(registryEvidence));
 const output=contained(cfg.output,'playable.json');saveOnce(output,encode(result));
 const stage={baseline:pin(cfg.baseline),playable:pin(output),sourceProofs:additions.map(a=>pin(a.proofFile)),bindings:result.bindings.length,decodedPrepared:additions.length};
 saveOnce(contained(cfg.output,'stage-evidence.json'),encode(stage));
 return stage;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const r=composeInstalledBanks(read(process.argv[2]));console.log(JSON.stringify({playable:r.playable,banks:r.decodedPrepared,bindings:r.bindings}));
}
