// Offline restartable decode of selected exact installed granular bank graphs.
// The per-job completion file is published only after the normal loaders agree.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {loadStockCatalogAssets,loadStockNpcAssets} from '../src/acoustics/vehicle/stock-source.mjs';
import {describeInstalledStockGraph,loadInstalledStockRegistry} from '../src/acoustics/vehicle/installed-stock-registry.mjs';

const run=promisify(execFile);
const repo=path.resolve(import.meta.dirname,'..'),privateRoot=path.join(repo,'.local');
const decoder=path.join(import.meta.dirname,'Decode-StockVehicleAudio.ps1');
const implementationFiles=[fileURLToPath(import.meta.url),decoder,
 path.join(import.meta.dirname,'StockNpcGraphDecode.psm1'),
 path.join(import.meta.dirname,'StockPcmDecode.cs'),
 path.join(repo,'src/acoustics/startup/CodeWalkerInitialization01.psm1'),
 path.join(repo,'src/acoustics/vehicle/stock-source.mjs'),
 path.join(repo,'src/acoustics/vehicle/installed-stock-registry.mjs')];
const digest=value=>/^[a-f0-9]{64}$/i.test(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const encoded=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const requireThat=(condition,reason)=>{if(!condition)throw Error(reason);};
const boundedInteger=(n,minimum,maximum)=>Number.isInteger(n)&&n>=minimum&&n<=maximum;
const canonical=value=>process.platform==='win32'?value.toLowerCase():value;
const inside=(root,file)=>canonical(file).startsWith(canonical(root+path.sep));
const exactHash=(actual,expected)=>digest(actual)&&digest(expected)&&actual.toLowerCase()===expected.toLowerCase();

function rejectLinked(file){
 for(let candidate=file;;candidate=path.dirname(candidate)){
  if(fs.existsSync(candidate))requireThat(canonical(fs.realpathSync.native(candidate))===canonical(candidate),'Linked input or output refused');
  if(candidate===path.dirname(candidate))break;
 }
 return file;
}
function readBound(file,maximumBytes){
 rejectLinked(file);
 const stat=fs.statSync(file);
 requireThat(stat.isFile()&&stat.size>0&&stat.size<=maximumBytes,'Bounded input file required');
 return fs.readFileSync(file);
}
function parse(bytes){return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}
async function hashArchive(file){
 rejectLinked(file);
 const digest=createHash('sha256');
 for await(const chunk of fs.createReadStream(file))digest.update(chunk);
 return digest.digest('hex');
}

function selectedGraphs(catalogue,requests){
 const models=new Map();
 for(const row of catalogue.Vehicles){
  requireThat(/^(?:0x)?[a-f0-9]{8}$/i.test(row.ModelHash),'Exact catalogue model hash required');
  const hash=parseInt(row.ModelHash,16);
  requireThat(!models.has(hash),'Duplicate catalogue model hash');
  models.set(hash,row);
 }
 const jobs=new Map(),unavailable=[],seen=new Set();
 for(const request of requests){
  const {modelHash,context}=request;
  requireThat(boundedInteger(modelHash,1,0xffffffff)&&['player','npc'].includes(context),'Exact model and source role required');
  const key=modelHash+':'+context;
  if(seen.has(key))continue;
  seen.add(key);
  const model=models.get(modelHash),graph=describeInstalledStockGraph(model,context);
  if(!graph){
   unavailable.push({model:model?.Model??null,modelHash,context,reason:model?'unsupported-or-unverified-granular-graph':'unknown-installed-model'});
   continue;
  }
  const signature=context+':'+graph.signature;
  if(!jobs.has(signature))jobs.set(signature,{...graph,context,models:[]});
  jobs.get(signature).models.push({model:model.Model,modelHash});
 }
 // Use one canonical origin from the pinned catalogue, independent of which
 // aliases were requested in this invocation.
 const unresolved=new Set(jobs.keys()),contexts=new Set([...jobs.values()].map(job=>job.context));
 for(const [modelHash,model] of models){
  if(!unresolved.size)break;
  for(const context of contexts){
   const graph=describeInstalledStockGraph(model,context);
   if(!graph)continue;
   const signature=context+':'+graph.signature;
   if(unresolved.delete(signature))Object.assign(jobs.get(signature),{model:model.Model,modelHash});
  }
 }
 return {jobs:[...jobs.values()],unavailable};
}

async function decodeOnWindows({gameRoot,codeWalkerRoot,catalogFile,catalogSha256,job,requestFile,outputRoot,timeoutMs}){
 const powershell=path.join(process.env.WINDIR??'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 // A PowerShell 7 parent can put its Core-only modules ahead of the built-in
 // Windows PowerShell modules. Let the child construct its own module path.
 const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>name.toLowerCase()!=='psmodulepath'));
 await run(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',decoder,
  '-GameRoot',gameRoot,'-CodeWalkerRoot',codeWalkerRoot,'-BankManifest',requestFile,
  '-OutputRoot',outputRoot,'-InstalledCatalog',catalogFile,'-InstalledCatalogSha256',catalogSha256,
  ...(job.context==='npc'?['-Npc']:[])],{env,timeout:timeoutMs,windowsHide:true,maxBuffer:256*1024});
}

function verifyDecoded({outputRoot,config,job}){
 const manifest=path.join(outputRoot,'manifest.json'),evidence=path.join(outputRoot,'decode-evidence.json');
 const manifestBytes=readBound(manifest,16*1024*1024),evidenceBytes=readBound(evidence,16*1024*1024);
 const manifestSha256=hash(manifestBytes);
 const report=parse(evidenceBytes);
 requireThat(report.complete===true&&report.gameWrites===false&&report.endpointOpened===false,'Complete offline decode receipt required');
 const bankRows=parse(manifestBytes).vehicles;
 requireThat(Array.isArray(bankRows)&&bankRows.length===1,'Single-job decoder manifest required');
 for(const layer of Object.values(bankRows[0].layers).flatMap(Object.values)){
  const file=path.resolve(outputRoot,layer.file);
  requireThat(inside(outputRoot,file),'Decoded PCM escaped its job');
  rejectLinked(file);
 }
 const isNpc=job.context==='npc';
 const library=isNpc?loadStockNpcAssets(manifest):loadStockCatalogAssets(manifest);
 const {catalogFile,catalogSha256}=config;
 const registry=loadInstalledStockRegistry({catalogFile,catalogSha256,
  assets:isNpc?{manifest:library.manifest,vehicles:new Map()}:library,npcAssets:isNpc?library:null});
 const result=registry.resolve(job.modelHash,job.context);
 requireThat(library.vehicles.size===1&&result.bank?.model===job.model&&
  exactHash(result.bank.provenance.archiveSha256,job.archiveSha256),'Decoded bank does not match the pinned job');
 for(const model of job.models)requireThat(registry.resolve(model.modelHash,job.context).bank===result.bank,'Requested stock graph sharing changed');
 return {manifest,evidence,manifestSha256,evidenceSha256:hash(evidenceBytes)};
}

function readCompletion(completion,jobRoot,config,job){
 const saved=parse(readBound(completion,16384));
 requireThat(saved.schema===1&&saved.job===job.id&&/^attempt-[a-zA-Z0-9]{6}$/.test(saved.attempt),'Invalid exact job completion receipt');
 const outputRoot=path.join(jobRoot,saved.attempt,'decoded');
 const verified=verifyDecoded({outputRoot,config,job});
 requireThat(exactHash(verified.manifestSha256,saved.manifestSha256)&&exactHash(verified.evidenceSha256,saved.evidenceSha256),'Retained job binding changed');
 return verified;
}

export async function prepareInstalledStockDecodeBatch(config,{decodeJob=decodeOnWindows,beforeJob,onJob}={}){
 const {maximumJobs=4,maximumReuseChecks=32,timeoutMs=120000,requests}=config;
 requireThat(config.schema===1&&boundedInteger(maximumJobs,1,8)&&boundedInteger(maximumReuseChecks,1,64)&&
  boundedInteger(timeoutMs,5000,180000)&&Array.isArray(requests)&&boundedInteger(requests.length,1,40000),'Bounded decode batch configuration required');
 const outputRoot=rejectLinked(path.resolve(config.outputRoot));
 const gameRoot=rejectLinked(path.resolve(config.gameRoot)),codeWalkerRoot=rejectLinked(path.resolve(config.codeWalkerRoot));
 requireThat(inside(privateRoot,outputRoot)&&!inside(gameRoot,outputRoot)&&!inside(codeWalkerRoot,outputRoot)&&
  ![gameRoot,codeWalkerRoot].some(root=>canonical(root)===canonical(outputRoot)),'Private output outside installed inputs required');
 const catalogFile=path.resolve(config.catalogFile),bytes=readBound(catalogFile,128*1024*1024),catalogSha256=hash(bytes);
 requireThat(exactHash(catalogSha256,config.catalogSha256),'Installed catalogue digest differs');
 const catalogue=parse(bytes);
 requireThat(catalogue.Schema===1&&catalogue.Stage==='codewalker-resolved-installation-model'&&catalogue.ParserErrorCount===0&&
  catalogue.ModsFolderResolutionEnabled===false&&Array.isArray(catalogue.Vehicles)&&catalogue.Vehicles.length<=20000,'Stock-only installed catalogue required');
 const executableSha256=hash(readBound(path.join(gameRoot,'GTA5_Enhanced.exe'),128*1024*1024));
 const parserSha256=hash(readBound(path.join(codeWalkerRoot,'CodeWalker.Core.dll'),64*1024*1024));
 requireThat(exactHash(executableSha256,catalogue.InputBinding.GameExecutableSHA256)&&
  exactHash(parserSha256,catalogue.InputBinding.CodeWalkerCoreSHA256),'Current executable or parser binding differs');
 const implementation=implementationFiles.map(file=>hash(readBound(file,1024*1024)));
 const boundConfig={gameRoot,codeWalkerRoot,catalogFile,catalogSha256,timeoutMs};
 const binding={schema:1,kind:'RichAudioInstalledStockDecodeBatch',catalogSha256,executableSha256,parserSha256};
 const {jobs,unavailable}=selectedGraphs(catalogue,requests);
 const result=[],archives=new Map();
 let attempts=0,reuseChecks=0;
 for(const job of jobs){
  await beforeJob?.();
  job.id=hash(encoded([catalogSha256,executableSha256,parserSha256,implementation,job.context,job.signature,job.modelHash]));
  const row={id:job.id,model:job.model,modelHash:job.modelHash,context:job.context,models:job.models,status:'pending'};
  result.push(row);
  try{
   const jobRoot=rejectLinked(path.join(outputRoot,job.id)),completion=path.join(jobRoot,'complete.json');
   const previous=fs.existsSync(completion);
   if(previous){
    if(reuseChecks>=maximumReuseChecks){row.status='retained-unverified';continue;}
    reuseChecks++;
    row.status='invalid-completion';
   }else{
    if(attempts>=maximumJobs)continue;
    attempts++;
    row.status='failed';
   }
   requireThat(/^(?:[\w.-]+\/)*[\w.-]+\.rpf$/i.test(job.archive)&&job.archive.split('/').every(part=>!part.endsWith('.'))&&
    job.entry.startsWith(job.archive+'/')&&job.entry.endsWith('.awc'),'Exact relative stock archive route required');
   if(!archives.has(job.archive)){
    // Recheck each physical archive at most once per bounded invocation.
    archives.set(job.archive,await hashArchive(path.resolve(gameRoot,job.archive)));
   }
   job.archiveSha256=archives.get(job.archive);
   if(previous){
    Object.assign(row,readCompletion(completion,jobRoot,boundConfig,job),{status:'reused'});
    continue;
   }
   fs.mkdirSync(jobRoot,{recursive:true});
   const attempt=fs.mkdtempSync(path.join(jobRoot,'attempt-'));
   const request={model:job.model,modelHash:job.modelHash.toString(16).padStart(8,'0'),archive:job.archive,entry:job.entry,
    archiveSha256:job.archiveSha256,awcSha256:job.awcSha256,provenance:'digest-pinned installed granular graph'};
   const requestFile=path.join(attempt,'request.json'),decoded=path.join(attempt,'decoded');
   fs.writeFileSync(requestFile,encoded({banks:[request]}),{flag:'wx'});
   await decodeJob({...boundConfig,job,request,requestFile,outputRoot:decoded});
   const verified=verifyDecoded({outputRoot:decoded,config:boundConfig,job});
   const candidate=path.join(attempt,'complete.json');
   fs.writeFileSync(candidate,encoded({schema:1,job:job.id,attempt:path.basename(attempt),
    manifestSha256:verified.manifestSha256,evidenceSha256:verified.evidenceSha256}),{flag:'wx'});
   let status='decoded';
   try{fs.linkSync(candidate,completion);}
   catch(error){if(error.code!=='EEXIST')throw error;status='reused';}
   Object.assign(row,readCompletion(completion,jobRoot,boundConfig,job),{status});
  }catch(error){
   if(row.status==='pending')row.status='failed';
   row.reason=(error.stderr?.trim()||error.message).slice(0,1200);
  }finally{
   await onJob?.(row,binding);
  }
 }
 return {...binding,
  runtimeSelectionObserved:false,attempts,reuseChecks,jobs:result,unavailable};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const args=process.argv.slice(2);
 requireThat(args.length===2&&args[0]==='--config','Supply --config <private decode batch JSON>');
 const summary=await prepareInstalledStockDecodeBatch(parse(readBound(path.resolve(args[1]),4*1024*1024)));
 console.log(JSON.stringify(summary,null,2));
 if(summary.jobs.some(job=>job.status==='failed'||job.status==='invalid-completion'))process.exitCode=1;
}
