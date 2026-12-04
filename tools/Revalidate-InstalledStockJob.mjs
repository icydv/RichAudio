// Retained decode output can outlive a change in the source validator. Bind
// the original immutable completion, physical input and current role resolver.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {contained} from './Compose-InstalledStockBanks.mjs';
import {loadStockCatalogAssets,loadStockNpcAssets} from '../src/acoustics/vehicle/stock-source.mjs';
import {loadInstalledStockRegistry} from '../src/acoustics/vehicle/installed-stock-registry.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const fileSha=file=>sha(fs.readFileSync(file));
const match=(a,b)=>{assert.match(a,/^[a-f0-9]{64}$/i);assert.equal(a.toLowerCase(),b.toLowerCase());};
export async function digestFile(file){
 const h=createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);return h.digest('hex');
}
export function readRetainedJobs(file,digest){
 match(fileSha(file),digest);
 const jobs=new Map();
 for(const row of read(file).rows){
  assert.match(row.job,/^[a-f0-9]{64}$/);assert.ok(!jobs.has(row.context+':'+row.model.toLowerCase()));
  jobs.set(row.context+':'+row.model.toLowerCase(),row);
 }
 return jobs;
}
export async function revalidateInstalledStockJob({history,group,config,archives}){
 const {batchConfig}=config;
 const j={id:history.job,context:group.role,model:history.model,modelHash:group.aliases.find(a=>a.name.toLowerCase()===history.model.toLowerCase())?.modelHash,models:[{model:group.representative.name,modelHash:group.representative.modelHash}],status:'invalid-completion'};
 try{
  const dir=contained(path.resolve(batchConfig.outputRoot),j.id),completion=read(contained(dir,'complete.json'));
  assert.equal(completion.schema,1);assert.equal(completion.job,j.id);assert.match(completion.attempt,/^attempt-[a-zA-Z0-9]{6}$/);
  const root=contained(dir,completion.attempt+'/decoded'),manifest=contained(root,'manifest.json'),evidenceFile=contained(root,'decode-evidence.json');
  const sourceProof=contained(path.resolve(config.reuseProofs),j.id+'.json');match(fileSha(sourceProof),history.proofSha256);
  const proof=read(sourceProof);assert.equal(proof.jobId,j.id);assert.equal(proof.signature,group.signature);assert.equal(proof.model,j.model);
  j.modelHash=proof.modelHash;assert.ok(group.aliases.some(a=>a.modelHash===j.modelHash));assert.equal(proof.context,j.context);
  match(fileSha(manifest),completion.manifestSha256);match(fileSha(evidenceFile),completion.evidenceSha256);
  match(proof.manifest.sha256,completion.manifestSha256);match(proof.evidence.sha256,completion.evidenceSha256);
  const e=read(evidenceFile);assert.ok(e.complete===true&&e.endpointOpened===false&&e.gameWrites===false);
  const inputRoot=path.resolve(batchConfig.gameRoot),archive=contained(inputRoot,group.archive);
  if(!archives.has(archive))archives.set(archive,await digestFile(archive));
  match(archives.get(archive),history.archiveSha256);match(proof.archiveSha256,history.archiveSha256);
  match(fileSha(contained(inputRoot,'GTA5_Enhanced.exe')),proof.executableSha256);
  match(fileSha(contained(path.resolve(batchConfig.codeWalkerRoot),'CodeWalker.Core.dll')),proof.parserSha256);
  match(batchConfig.catalogSha256,proof.catalogueSha256);assert.equal(e.vehicles.length,1);
  const manifestJson=read(manifest);assert.equal(manifestJson.vehicles.length,1);
  for(const layer of Object.values(manifestJson.vehicles[0].layers).flatMap(Object.values))contained(root,layer.file);
  const npc=j.context==='npc',lib=npc?loadStockNpcAssets(manifest):loadStockCatalogAssets(manifest);
  const registry=loadInstalledStockRegistry({catalogFile:batchConfig.catalogFile,catalogSha256:batchConfig.catalogSha256,
   assets:npc?{manifest:lib.manifest,vehicles:new Map()}:lib,npcAssets:npc?lib:null});
  const bank=registry.resolve(j.modelHash,j.context).bank;
  assert.equal(bank?.model,j.model);assert.equal(bank.provenance.entry.toLowerCase(),group.member.toLowerCase());match(bank.provenance.awcSha256,group.awcSha256);
  for(const alias of group.aliases)assert.equal(registry.resolve(alias.modelHash,j.context).bank,bank);
  return {...j,status:'reused',manifest,evidence:evidenceFile,manifestSha256:completion.manifestSha256,evidenceSha256:completion.evidenceSha256,
   reuseBasis:'original-completion-current-physical-source-and-role-validator',originalGeneration:history.originalGeneration,proofSha256:history.proofSha256};
 }catch(error){return {...j,reason:error.message};}
}
