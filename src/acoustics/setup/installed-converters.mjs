import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {contained} from '../../../tools/Compose-InstalledStockBanks.mjs';
import {loadCollisionResource} from '../world/collision-resource.mjs';
import {hash,jsonBytes,readJson,plainBytes,mkdir,plainPath,requireSetup} from './setup-artifacts.mjs';
import {installedPreparationCap,installedWaveGroups,repo} from './installed-recipe.mjs';

const run=promisify(execFile);
export const powershell=path.join(process.env.SystemRoot??'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
const minimalEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='psmodulepath'));

function save(directory,name,data) {
  const file=path.join(directory,name);
  fs.writeFileSync(file,jsonBytes(data),{flag:'wx'});
  return file;
}

// The legacy extractors accept only a checkout-private directory. Keep their
// random attempts and private WAV intermediates out of the published generation.
export async function inConversionScratch(recipe,inputRoots,convert,scratchParent=os.tmpdir()) {
  const privateRoot=plainPath(scratchParent);
  for(const input of inputRoots){
    const rel=path.relative(input,privateRoot);
    requireSetup(path.isAbsolute(rel)||rel.startsWith('..'+path.sep),'Converter scratch overlaps installed inputs');
  }
  const workspace=fs.mkdtempSync(path.join(privateRoot,'ig-'));
  try {
    for(const [name,sha256] of recipe.files) {
      const bytes=plainBytes(contained(repo,name));
      requireSetup(hash(bytes)===sha256,'Converter changed before execution');
      const file=contained(workspace,name);
      mkdir(path.dirname(file));fs.writeFileSync(file,bytes,{flag:'wx'});
    }
    return await convert(mkdir(path.join(workspace,'.local','work')),workspace);
  }
  finally {
    const real=fs.realpathSync.native(workspace);
    requireSetup(path.dirname(real).toLowerCase()===fs.realpathSync.native(privateRoot).toLowerCase() &&
      /^ig-[a-z0-9]{6}$/i.test(path.basename(real)),'Refuse unexpected converter scratch');
    fs.rmSync(real,{recursive:true});
  }
}

export async function decodeRole(scratch,workspace,{gameRoot,codeWalkerRoot,catalogFile,catalogSha256,buildSha256,group,archiveSha256}) {
  const jobsRoot=mkdir(path.join(scratch,'jobs')),proofs=mkdir(path.join(scratch,'proofs'));
  const queue=save(scratch,'queue.json',{jobs:[group]}),queueSha256=hash(plainBytes(queue));
  const batchConfig={schema:1,gameRoot,codeWalkerRoot,catalogFile,catalogSha256,outputRoot:jobsRoot,timeoutMs:180000};
  const request=save(scratch,'wave.json',{offset:0,first:0,end:1,root:scratch,queueFile:queue,queueSha256,batchConfig});
  await run(process.execPath,[path.join(workspace,'tools/Run-InstalledStockDecodeWaves.mjs'),request],{windowsHide:true,maxBuffer:1024*1024});
  const batchFile=path.join(scratch,'queue-0001-result.json'),batch=readJson(batchFile);
  requireSetup(batch.attempts===1 && batch.reuseChecks===0 && batch.jobs.length===1 && batch.jobs[0].status==='decoded','Expected fresh installed role decode');
  const baseline=save(scratch,'baseline.json',{gameSha256:buildSha256});
  const {composeInstalledBanks}=await import(pathToFileURL(path.join(workspace,'tools/Compose-InstalledStockBanks.mjs')).href);
  const prepared=composeInstalledBanks({jobsRoot,proofs,baseline,baselineSha256:hash(plainBytes(baseline)),queue,queueSha256,
    catalogFile,catalogSha256,batches:[batchFile],output:path.join(scratch,'compose'),verifyOnly:true});
  requireSetup(prepared.decodedPrepared===1,'Installed role proof missing');
  return bankOutputs(prepared.proofs[0],batch.jobs[0],group,archiveSha256);
}

function bankOutputs(proofFile,row,group,archiveSha256,partPaths=false) {
  const proof=readJson(proofFile),manifest=readJson(row.manifest);
  requireSetup(proof.archiveSha256===archiveSha256 && proof.context===group.role && proof.modelHash===group.representative.modelHash,
    'Physical installed decode differs from plan');
  requireSetup(proof.planBytes<=installedPreparationCap,'Installed bank exceeds the 64 MiB preparation cap');
  const bytes=new Map(),decodedRoot=path.dirname(row.manifest);
  const outputDirectory='banks/'+group.representative.modelHash+'/';
  function publishedLayer(layer) {
    const name=path.posix.basename(layer.file);
    requireSetup(/^(engine|exhaust)_(accel|decel|idle)\.f32$/.test(name),'Unexpected installed PCM filename');
    return outputDirectory+name;
  }
  delete manifest.privateRoot;
  for (const bank of manifest.vehicles) {
    for (const layer of Object.values(bank.layers).flatMap(Object.values)) {
      const data=plainBytes(contained(decodedRoot,layer.file));
      requireSetup(hash(data)===layer.sha256.toLowerCase(),'Installed PCM changed after composition');
      bytes.set(partPaths?path.posix.basename(layer.file):layer.file,data);
      if(partPaths)layer.file=publishedLayer(layer);
      delete layer.wavFile;
    }
    for (const stream of bank.streams) {
      if(partPaths)stream.asset.file=publishedLayer(stream.asset);
      delete stream.asset.wavFile;
    }
  }
  bytes.set(partPaths?'main':'manifest.json',jsonBytes(manifest));
  const {manifest:inputManifest,evidence:inputEvidence,...summary}=proof;
  bytes.set('preparation.json',jsonBytes(summary));
  return bytes;
}

export async function decodeBankWave(scratch,workspace,{gameRoot,codeWalkerRoot,catalogFile,catalogSha256,buildSha256,
  items,beforeJob,accept}) {
  requireSetup(items.length>0&&items.length<=installedWaveGroups,'Installed decode wave exceeds its job limit');
  const jobsRoot=mkdir(path.join(scratch,'jobs')),proofs=mkdir(path.join(scratch,'proofs'));
  // Only the pinned canonical origin enters the decode recipe. Adding or
  // removing a consumer of this PCM never changes the verified bank object.
  const groups=items.map(({group})=>({...group,aliases:[group.representative]}));
  const queue=save(scratch,'queue.json',{jobs:groups}),queueSha256=hash(plainBytes(queue));
  const baseline=save(scratch,'baseline.json',{gameSha256:buildSha256}),baselineSha256=hash(plainBytes(baseline));
  const from=rel=>import(pathToFileURL(path.join(workspace,'tools',rel)).href);
  const {runInstalledStockDecodeWaves}=await from('Run-InstalledStockDecodeWaves.mjs');
  const {prepareInstalledStockDecodeBatch}=await from('Prepare-InstalledStockDecodeBatch.mjs');
  const {composeInstalledBanks}=await from('Compose-InstalledStockBanks.mjs');
  const byOrigin=new Map(items.map((item,i)=>[item.group.role+':'+item.group.representative.modelHash,{item,i}]));
  const completed=new Set(),batchConfig={schema:1,gameRoot,codeWalkerRoot,catalogFile,catalogSha256,outputRoot:jobsRoot,timeoutMs:180000};
  const outcome=await runInstalledStockDecodeWaves({root:scratch,first:0,end:groups.length,queueFile:queue,queueSha256,batchConfig},{
    log:()=>{},
    prepare:config=>prepareInstalledStockDecodeBatch(config,{beforeJob,async onJob(row,binding){
      if(!['decoded','reused'].includes(row.status))return;
      await beforeJob();
      const {item,i}=byOrigin.get(row.context+':'+row.modelHash);
      const batch=save(scratch,'completed-'+i+'.json',{...binding,jobs:[row]});
      // Composition verifies the ordered streams, decoded PCM and a real
      // prepared source before Setup can save this immutable object.
      const prepared=composeInstalledBanks({jobsRoot,proofs,baseline,baselineSha256,queue,queueSha256,
        catalogFile,catalogSha256,batches:[batch],output:path.join(scratch,'compose'),verifyOnly:true});
      requireSetup(prepared.decodedPrepared===1,'Installed bank proof missing');
      await accept(item.id,bankOutputs(prepared.proofs[0],row,item.group,item.archiveSha256,true),row.status);
      completed.add(item.id);
    }})
  });
  await beforeJob();
  const result=outcome.outcomes[0];
  const failed=result?.observed?.filter(row=>!['decoded','reused'].includes(row.status));
  requireSetup(completed.size===items.length&&result?.status==='fresh',
    'Installed decode wave did not complete: '+(result?.reason??failed?.map(row=>row.model+': '+row.reason).join(' / ')));
}

export async function convertMap(scratch,workspace,{gameRoot,codeWalkerRoot,map,archiveSha256,parserSha256}) {
  const env=minimalEnv(),pathKey=Object.keys(env).find(key=>key.toUpperCase()==='PATH')??'Path';
  env[pathKey]=path.dirname(process.execPath)+path.delimiter+(env[pathKey]??'');
  await run(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
    path.join(workspace,'tools/Export-InstalledCollision.ps1'),'-GameRoot',gameRoot,'-CodeWalkerRoot',codeWalkerRoot,
    '-Archive',map.archive,'-EntryPath',map.member,'-OutputRoot',scratch,'-LoadKeys','-HashArchive'],
    {windowsHide:true,env,maxBuffer:4*1024*1024});
  const receipt=readJson(path.join(scratch,'receipt.json'));
  requireSetup(receipt.Archive===map.archive && receipt.Entry===map.member && receipt.SourceSHA256===map.memberSha256 &&
    receipt.BeforeSHA256===archiveSha256 && receipt.AfterSHA256===archiveSha256 && receipt.ArchiveUnchanged &&
    receipt.ParserSHA256===parserSha256,'Installed map extraction differs from selected member');
  const index=contained(scratch,receipt.Result.resourceId+'/index.json');
  const resource=loadCollisionResource(index,{expectedSHA256:receipt.Result.indexSHA256});
  resource.verifyIntegrity();
  requireSetup(resource.index.chunks.length===map.chunks,'Unexpected installed map partition count');
  const bytes=new Map([['index.json',plainBytes(index)]]);
  for(const chunk of resource.index.chunks)bytes.set(chunk.file,plainBytes(contained(path.dirname(index),chunk.file)));
  return bytes;
}
