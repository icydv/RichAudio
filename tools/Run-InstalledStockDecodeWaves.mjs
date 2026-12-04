// Restartable bounded queue of exact installed stock graphs. Each wave owns
// an OS lease which vanishes on worker exit. Job and wave evidence is immutable.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {prepareInstalledStockDecodeBatch} from './Prepare-InstalledStockDecodeBatch.mjs';
import {contained} from './Compose-InstalledStockBanks.mjs';
import {readRetainedJobs,revalidateInstalledStockJob} from './Revalidate-InstalledStockJob.mjs';

const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/i.test(s);
const key=j=>j.context+':'+j.modelHash;
const privateRoot=path.resolve(import.meta.dirname,'../.local');
export function validateQueue(queue){
 const groups=new Set(),models=new Set();
 for(const j of queue){
  assert.ok(j.standard===true&&['player','npc'].includes(j.role)&&digest(j.signature)&&j.key===j.role+':'+j.signature);
  assert.ok(!groups.has(j.key),'duplicate queue recipe');groups.add(j.key);
  assert.ok(j.aliases.some(a=>a.modelHash===j.representative.modelHash));
  for(const a of j.aliases){
   const claim=j.role+':'+a.modelHash;assert.ok(Number.isInteger(a.modelHash)&&a.modelHash>0&&a.modelHash<=0xffffffff);
   assert.ok(!models.has(claim),'duplicate model role claim');models.add(claim);
  }
 }
}
async function lease(root,id){
 const name='richaudio-wave-'+hash(root.toLowerCase()+':'+id);
 const address=process.platform==='win32'?'\\\\.\\pipe\\'+name:path.join(os.tmpdir(),name+'.sock');
 const server=net.createServer(s=>s.end());
 try{await new Promise((resolve,reject)=>server.once('error',reject).listen(address,resolve));}
 catch(e){if(e.code==='EADDRINUSE')return null;throw e;}
 return ()=>new Promise(resolve=>server.close(resolve));
}
function validateRows(report,jobs,catalogSha256){
 assert.equal(report.kind,'RichAudioInstalledStockDecodeBatch');assert.equal(report.catalogSha256.toLowerCase(),catalogSha256.toLowerCase());
 assert.equal(report.unavailable.length,0);assert.equal(report.jobs.length,jobs.length);
 for(const [i,j] of jobs.entries()){
  const row=report.jobs[i];assert.equal(row.context,j.role);
  assert.ok(j.aliases.some(a=>a.modelHash===row.modelHash));
  assert.deepEqual(row.models.map(m=>key({...m,context:j.role})),[j.role+':'+j.representative.modelHash]);
  assert.ok(digest(row.id));
  assert.ok(['decoded','reused','failed','invalid-completion','retained-unverified','pending'].includes(row.status));
  if(['decoded','reused'].includes(row.status)){
   assert.ok(digest(row.manifestSha256)&&digest(row.evidenceSha256)&&typeof row.manifest==='string'&&typeof row.evidence==='string');
  }
 }
}
function publish(file,value){
 const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
 try{fs.linkSync(tmp,file);}finally{fs.unlinkSync(tmp);}
}
async function streamDigest(file){
 const h=createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);return h.digest('hex');
}
async function prepareWave(config,jobs,prepare){
 const {batchConfig}=config;
 if(config.history){
  const kept=[],pending=[],archives=new Map();
  for(const group of jobs){
   const candidate=group.aliases.map(a=>config.history.get(group.role+':'+a.name.toLowerCase())).find(Boolean);
   if(candidate)kept.push(await revalidateInstalledStockJob({history:candidate,group,config,archives}));
   else pending.push(group);
  }
  if(kept.length){
   const mix=pending.length?await prepareWave({...config,history:null},pending,prepare):{
    schema:1,kind:'RichAudioInstalledStockDecodeBatch',attempts:0,reuseChecks:0,unavailable:[],
    jobs:[],catalogSha256:config.batchConfig.catalogSha256.toLowerCase(),
    executableSha256:await streamDigest(contained(path.resolve(batchConfig.gameRoot),'GTA5_Enhanced.exe')),
    parserSha256:await streamDigest(contained(path.resolve(batchConfig.codeWalkerRoot),'CodeWalker.Core.dll'))};
   const rows=[...kept,...mix.jobs];return {...mix,reuseChecks:mix.reuseChecks+kept.length,
    jobs:jobs.map(g=>rows.find(j=>g.role===j.context&&j.models.some(m=>m.modelHash===g.representative.modelHash)))};
  }
 }
 const direct=jobs.filter(j=>!j.archive?.includes('.rpf/'));
 const nested=jobs.filter(j=>j.archive?.includes('.rpf/'));
 const invoke=(selected,gameRoot)=>prepare({...batchConfig,gameRoot,maximumJobs:8,maximumReuseChecks:8,
  requests:selected.map(j=>({modelHash:j.representative.modelHash,context:j.role}))});
 if(!nested.length||!config.nestedInput)return invoke(jobs,batchConfig.gameRoot);
 const reports=[],unverified=[];
 if(direct.length)reports.push(await invoke(direct,batchConfig.gameRoot));
 const failed=(group,reason)=>({id:hash('unverified input:'+group.key),context:group.role,model:group.representative.name,
  modelHash:group.representative.modelHash,models:[{model:group.representative.name,modelHash:group.representative.modelHash}],
  status:'failed',inputPreflight:true,reason});
 let trace=null;
 try{
  const input=path.resolve(config.nestedInput);
  contained(privateRoot,path.relative(privateRoot,input).split(path.sep).join('/'));
  const receipt=contained(input,'nested-input-bindings.json'),binding=read(receipt);
  assert.equal(binding.catalogSha256.toLowerCase(),batchConfig.catalogSha256.toLowerCase());
  assert.ok(binding.gameWrites===false&&binding.executableLaunched===false&&binding.beforeSha256===binding.afterSha256);
  const refs=new Map(binding.archives.map(a=>[a.archive,a]));
  assert.equal(refs.size,binding.archives.length);
  const physical=contained(path.resolve(batchConfig.gameRoot),binding.physical);
  const digest=await streamDigest(physical);assert.equal(digest,binding.beforeSha256);
  assert.equal(await streamDigest(contained(path.resolve(batchConfig.gameRoot),'GTA5_Enhanced.exe')),binding.executableSha256);
  assert.equal(await streamDigest(contained(input,'GTA5_Enhanced.exe')),binding.executableSha256);
  assert.equal(await streamDigest(contained(path.resolve(batchConfig.codeWalkerRoot),'CodeWalker.Core.dll')),binding.parserSha256);
  const staged=[],rejected=[];
  const archiveNames=[...new Set(nested.map(j=>j.archive))];
  for(const archive of archiveNames){
   const subset=nested.filter(g=>g.archive===archive);
   try{
    const ref=refs.get(archive);assert.ok(ref&&archive.startsWith(binding.physical+'/')&&ref.physical===binding.physical&&ref.physicalSha256===digest);
    assert.equal(await streamDigest(contained(input,archive)),ref.sha256);
    staged.push(await invoke(subset,input));
   }catch(error){rejected.push(...subset.map(j=>failed(j,error.message)));}
  }
  assert.equal(await streamDigest(physical),digest);
  reports.push(...staged);unverified.push(...rejected);
  trace={physical:binding.physical,sha256:digest,receipt,receiptSha256:await streamDigest(receipt),archives:archiveNames};
 }catch(error){unverified.push(...nested.map(j=>failed(j,error.message)));}
 const rows=[...reports.flatMap(r=>r.jobs),...unverified];
 const first=reports[0]??{schema:1,kind:'RichAudioInstalledStockDecodeBatch',catalogSha256:batchConfig.catalogSha256.toLowerCase(),
  executableSha256:await streamDigest(contained(path.resolve(batchConfig.gameRoot),'GTA5_Enhanced.exe')),
  parserSha256:await streamDigest(contained(path.resolve(batchConfig.codeWalkerRoot),'CodeWalker.Core.dll'))};
 for(const r of reports)for(const field of ['catalogSha256','executableSha256','parserSha256'])assert.equal(r[field],first[field]);
 return {...first,attempts:reports.reduce((n,r)=>n+r.attempts,0),reuseChecks:reports.reduce((n,r)=>n+r.reuseChecks,0),
  unavailable:reports.flatMap(r=>r.unavailable),jobs:jobs.map(j=>rows.find(r=>r.context===j.role&&r.models.some(m=>m.modelHash===j.representative.modelHash))),
  nestedInput:trace};
}
export async function runInstalledStockDecodeWaves(config,{prepare=prepareInstalledStockDecodeBatch,log=console.log}={}){
 const {offset=0,end,first=0,queueFile,queueSha256,batchConfig}=config;
 const root=path.resolve(config.root);
 contained(privateRoot,path.relative(privateRoot,root).split(path.sep).join('/'));
 if(config.reuseHistory)config={...config,history:readRetainedJobs(config.reuseHistory,config.reuseHistorySha256)};
 const bytes=fs.readFileSync(queueFile);assert.equal(hash(bytes),queueSha256.toLowerCase());
 const queue=JSON.parse(bytes).jobs;validateQueue(queue);
 assert.ok(Number.isInteger(offset)&&Number.isInteger(first)&&Number.isInteger(end)&&offset>=0&&first>=offset&&
  (first-offset)%8===0&&end>first&&end<=queue.length&&(end===queue.length||(end-offset)%8===0));
 const audit=fs.mkdtempSync(contained(root,'resume-'));
 const outcomes=[];
 for(let index=first;index<end;index+=8){
  const jobs=queue.slice(index,Math.min(index+8,end)),tag=String(index+1).padStart(4,'0');
  const file=contained(root,'queue-'+tag+'-result.json');
  const close=await lease(root,tag);
  if(!close){outcomes.push({index,status:'owned-by-another-worker'});continue;}
  try{
   let previous=null,checkpointError=null;
   if(fs.existsSync(file)){
    try{previous=read(file);validateRows(previous,jobs,batchConfig.catalogSha256);}
    catch(error){checkpointError=error.message;previous=null;}
   }

   const batch=await prepareWave(config,jobs,prepare);
   validateRows(batch,jobs,batchConfig.catalogSha256);
   const result={...batch,queueOffset:index,requested:jobs.map(j=>j.key)};
   let changed=false;
   if(previous)for(const [i,row] of previous.jobs.entries()){
    const now=result.jobs[i];
    if(['reused','decoded'].includes(row.status)&&(row.id!==now.id||row.manifestSha256!==now.manifestSha256||
     row.evidenceSha256!==now.evidenceSha256||row.manifest!==now.manifest||row.evidence!==now.evidence||now.status!=='reused'))changed=true;
   }
   const status=checkpointError?'invalid-wave-checkpoint':changed?'changed-job-completion':previous?'revalidated':'fresh';
   if(!fs.existsSync(file))publish(file,result);
   const resultFile=contained(audit,'verified-'+tag+'.json');
   publish(resultFile,result);
   const outcome={index,status,checkpointError,wavePath:file,verifiedResult:resultFile,observed:result.jobs.map(j=>({id:j.id,model:j.model,status:j.status,reason:j.reason,
    manifestSha256:j.manifestSha256,evidenceSha256:j.evidenceSha256}))};
   publish(contained(audit,'wave-'+tag+'.json'),outcome);outcomes.push(outcome);
   log(tag,status,result.jobs.reduce((m,j)=>({...m,[j.status]:(m[j.status]??0)+1}),{}));
  }catch(error){
   const outcome={index,status:'wave-failed',reason:error.message};outcomes.push(outcome);
   publish(contained(audit,'failed-'+tag+'.json'),outcome);
  }finally{await close();}
 }
 publish(contained(audit,'summary.json'),{first,end,queueSha256,outcomes});
 return {audit,outcomes};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const result=await runInstalledStockDecodeWaves(read(process.argv[2]));
 if(result.outcomes.some(r=>!['fresh','revalidated'].includes(r.status)||r.observed.some(j=>!['reused','decoded'].includes(j.status))))process.exitCode=1;
}
