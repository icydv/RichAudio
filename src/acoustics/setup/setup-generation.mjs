import fs from 'node:fs';
import path from 'node:path';
import {hash,jsonBytes,digest,plainBytes,plainPath,mkdir,safeTarget,requireSetup} from './setup-artifacts.mjs';
import {fileIdentity} from './setup-freshness.mjs';

export function bindArtifact(job,object,payloadRoot,targets,watchedIdentities) {
  const files=object.files.map(part=>{
    const name=part.file==='main'?job.target:path.posix.join(path.posix.dirname(job.target),part.file);
    const relative=safeTarget(name);
    requireSetup(!targets.has(relative.toLowerCase()),'Two setup artifacts produce '+relative);
    targets.add(relative.toLowerCase());
    const destination=path.join(payloadRoot,relative);
    mkdir(path.dirname(destination));
    const source=path.join(object.directory,part.file);
    // A restored recipe can still verify by digest when its object is an
    // alias of an input. Linking that inode changes the watched change time.
    if(watchedIdentities?.has(fileIdentity(fs.lstatSync(source,{bigint:true}))))
      fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);
    else fs.linkSync(source,destination);
    return {target:relative,sha256:part.sha256,bytes:part.bytes};
  });
  return {id:job.id,domain:job.domain,operation:job.operation,key:job.key,inputSha256:job.inputSha256,
    source:job.source,selected:job.selected,dependencies:job.dependencies,...files[0],files,
    ...(job.installedBank?{installedBank:job.installedBank}:{})};
}

async function roleCapabilities(runtime,rows,artifacts,installation,payloadRoot) {
  if(!runtime||!rows.length)return [];
  const bound=new Set(artifacts.flatMap(a=>a.files.map(f=>f.target)));
  function input(name) {
    const target=safeTarget(runtime[name]);
    requireSetup(bound.has(target),'Missing runtime '+name+' in prepared inputs');
    return path.join(payloadRoot,target);
  }
  const {loadStockPlayerAssetIndex,loadStockNpcAssetIndex}=await import('../vehicle/stock-source.mjs');
  const {loadInstalledStockRegistry}=await import('../vehicle/installed-stock-registry.mjs');
  const registry=loadInstalledStockRegistry({catalogFile:input('catalog'),catalogSha256:runtime.catalogSha256,
    assets:loadStockPlayerAssetIndex(input('playerManifest'),{sustainAtlasFile:input('atlas')}),
    npcAssets:loadStockNpcAssetIndex(input('npcManifest')),
    gameSetup:{policy:'follow-game',payloadRoot,receipt:{rows,artifacts,installation}}});
  return rows.map(row=>{
    const result=registry.resolve(row.modelHash,row.role);
    return {modelHash:row.modelHash,role:row.role,available:result.status==='available',reason:result.reason??null};
  });
}

export async function writeGeneration(plan,artifacts,directory) {
  const record={schema:2,profile:plan.identity.profile,fingerprint:plan.fingerprint,
    gameRoot:plan.identity.gameRoot,
    installation:plan.identity.installed,rows:plan.rows,runtime:plan.runtime,artifacts,
    capabilities:await roleCapabilities(plan.runtime,plan.rows,artifacts,plan.identity.installed,path.join(directory,'payload')),
    held:plan.identity.held,unsupported:plan.identity.unsupported,
    fileSelectionObserved:true,liveMountObserved:false,nativeTakeoverAuthorized:false,
    ...(plan.identity.worldPlacements?{worldPlacements:plan.identity.worldPlacements}:{})};
  const generationId=hash(jsonBytes(record));
  const bytes=jsonBytes({...record,generationId});
  fs.writeFileSync(path.join(directory,'receipt.json'),bytes,{flag:'wx'});
  return {generationId,receiptSha256:hash(bytes)};
}

function payloadInventory(directory) {
  const files=new Set();
  function visit(root,relative) {
    for(const entry of fs.readdirSync(root,{withFileTypes:true})) {
      const name=relative+entry.name;
      safeTarget(name);
      if(entry.isDirectory())visit(plainPath(path.join(root,entry.name)),name+'/');
      else {
        requireSetup(entry.isFile(),'Unexpected prepared payload entry '+name);
        files.add(name);
      }
    }
  }
  visit(plainPath(directory),'');
  return files;
}

export function openGeneration(directory,pin,{indexOnly=false}={}) {
  try {
    const receiptPath=path.join(directory,'receipt.json'),bytes=plainBytes(receiptPath);
    requireSetup(digest(pin.receiptSha256)&&hash(bytes)===pin.receiptSha256,'Published setup receipt digest differs');
    const receipt=JSON.parse(bytes);
    const {generationId,...content}=receipt;
    requireSetup([1,2].includes(receipt.schema) && generationId===pin.generationId && hash(jsonBytes(content))===generationId,'Invalid setup generation identity');
    const payloadRoot=plainPath(path.join(directory,'payload'));
    if(indexOnly)return {generationId,receiptPath,receiptSha256:pin.receiptSha256,payloadRoot,receipt,indexBytesRead:bytes.length};
    const files=payloadInventory(payloadRoot);
    for(const artifact of receipt.artifacts) {
      requireSetup(artifact.target===artifact.files[0]?.target && artifact.sha256===artifact.files[0].sha256,'Invalid primary artifact');
      for(const file of artifact.files) {
        const name=safeTarget(file.target);
        requireSetup(files.delete(name),'Missing or duplicated payload target '+name);
        const data=plainBytes(path.join(payloadRoot,name));
        requireSetup(data.length===file.bytes && hash(data)===file.sha256,'Published setup payload differs: '+name);
      }
    }
    requireSetup(files.size===0,'Unbound files in prepared setup');
    return {generationId,receiptPath,receiptSha256:pin.receiptSha256,payloadRoot,receipt};
  } catch(error) {error.setupState='Corrupt';throw error;}
}

export function openPublished(store,pin,options) {
  requireSetup(digest(pin?.directory),'Invalid setup generation location');
  return openGeneration(path.join(store,'generations',pin.directory),pin,options);
}
