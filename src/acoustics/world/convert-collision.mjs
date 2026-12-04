import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {convertCollision,encodeChunk,sha256,meshLimits} from './collision-mesh.mjs';
import {collectAnalyticPrimitives01,analyticPrimitiveRevision01} from './analytic-primitives01.mjs';
import {nativeSupportFromBounds01} from './native-support-bounds-completion01.mjs';
function analyticIndex(raw,index,normalizedSHA256){
 if(raw.source?.sha256!==index.source?.sha256||raw.source?.entry!==index.source?.entry||raw.source?.archive!==index.source?.archive)throw Error('Retained normalizer and collision index source identity');
 const analyticPrimitives01=collectAnalyticPrimitives01(raw),byKey=new Map(analyticPrimitives01.primitives.map(p=>[p.node+':'+p.polygon+':'+p.sourceFamily,p]));
 return {...index,analyticPrimitives01,analyticDerivation01:{revision:analyticPrimitiveRevision01,normalizedSHA256,nativeSourceSHA256:raw.source.sha256,archiveDecoded:false},unknownRegions:index.unknownRegions.map(region=>{const p=byKey.get(region.node+':'+region.polygon+':'+region.family);return p?{...region,bounds:p.bounds,basis:'analytic-envelope-transformed',compactAnalyticPrimitive01:p.node+':'+p.polygon+':'+p.sourceFamily}:region;})};
}
export function exportCollision(input,output){
 const stat=fs.statSync(input);if(stat.size>meshLimits.bytes)throw Error('input byte limit');
 const inputBytes=fs.readFileSync(input);if(inputBytes.length>meshLimits.bytes)throw Error('input byte limit');
 const raw=JSON.parse(inputBytes.toString('utf8').replace(/^\uFEFF/,''));
 const {nativeIndexedBounds,...converted}=convertCollision(raw,{trackNativeBounds:true});const resourceId=sha256(Buffer.from(JSON.stringify([raw.source.archive,raw.source.entry,raw.source.sha256]))).slice(0,24);
 const directory=path.join(path.resolve(output),resourceId);fs.mkdirSync(directory);const records=[];
 // Publish the index last. Partial directories have no usable index and are not a cache hit.
 for(const chunk of converted.chunks){const bytes=encodeChunk(chunk.triangles),filename=`chunk-${String(chunk.id).padStart(6,'0')}.racmesh`;fs.writeFileSync(path.join(directory,filename),bytes,{flag:'wx'});records.push({id:chunk.id,file:filename,count:chunk.count,bounds:chunk.bounds,bytes:bytes.length,sha256:sha256(bytes)});}
 const normalizedSHA256=sha256(inputBytes),{nativeTriangles,boxPolygons}=converted.counts;
 const support=nativeSupportFromBounds01(raw.source.sha256,normalizedSHA256,records,nativeIndexedBounds,nativeTriangles,boxPolygons);
 const index=analyticIndex(raw,{...converted,chunks:records,nativeSupportBounds01:support},normalizedSHA256),indexBytes=Buffer.from(JSON.stringify(index));if(indexBytes.length>67108864||records.reduce((s,r)=>s+r.bytes,0)>meshLimits.bytes)throw Error('export byte limit');fs.writeFileSync(path.join(directory,'index.pending'),indexBytes,{flag:'wx'});fs.renameSync(path.join(directory,'index.pending'),path.join(directory,'index.json'));
 return {resourceId,index:path.join(directory,'index.json'),indexSHA256:sha256(indexBytes),counts:index.counts,unsupported:index.unsupported,coverage:index.coverage,coordinateSpace:index.coordinateSpace,placement:index.placement,chunks:records.length};
}
// Derived-cache upgrade only: original index/chunks/receipts stay untouched.
// The new index reuses those exact chunk paths and records the normalized file
// digest, native source identity and base-index derivation explicitly.
export function upgradeCollisionAnalyticIndex01(input,indexPath,expectedIndexSHA256,{maximumOutputBytes=67108864}={}){
 const file=path.resolve(indexPath),baseBytes=fs.readFileSync(file);if(baseBytes.length>67108864||sha256(baseBytes)!==expectedIndexSHA256)throw Error('Pinned base collision index required');
 const original=JSON.parse(baseBytes.toString('utf8'));if(original.analyticPrimitives01?.revision===analyticPrimitiveRevision01)return {index:file,indexSHA256:expectedIndexSHA256,reused:true,counts:original.analyticPrimitives01.counts};
 const rawBytes=fs.readFileSync(input);if(rawBytes.length>meshLimits.bytes)throw Error('Bounded retained normalizer required');const raw=JSON.parse(rawBytes.toString('utf8').replace(/^\uFEFF/,'')),updated=analyticIndex(raw,original,sha256(rawBytes));if(updated.analyticPrimitives01.counts.candidatePolygons===0)return {index:file,indexSHA256:expectedIndexSHA256,reused:true,reason:'no-analytic-candidates',counts:updated.analyticPrimitives01.counts,bytesWritten:0};updated.analyticDerivation01.baseIndexPath=file;updated.analyticDerivation01.baseIndexSHA256=expectedIndexSHA256;
 const bytes=Buffer.from(JSON.stringify(updated));if(bytes.length>67108864||bytes.length>maximumOutputBytes)throw Error('Compact analytic index byte budget');const hash=sha256(bytes),target=path.join(path.dirname(file),'index-analytic01-'+hash+'.json');let bytesWritten=0;
 if(fs.existsSync(target)){if(sha256(fs.readFileSync(target))!==hash)throw Error('Existing analytic upgrade differs');}
 else{const pending=target+'.pending-'+process.pid;fs.writeFileSync(pending,bytes,{flag:'wx'});fs.renameSync(pending,target);bytesWritten=bytes.length;}
 return {index:target,indexSHA256:hash,reused:false,baseIndexPath:file,baseIndexSHA256:expectedIndexSHA256,normalizedPath:path.resolve(input),normalizedSHA256:sha256(rawBytes),counts:updated.analyticPrimitives01.counts,bytesWritten,archiveDecoded:false};
}
const normalizedName=/^[a-f0-9]{24}\.normalized\.json$/;
const poolLimits={workers:4,requestBytes:16384,fileBytes:4*1024**2,totalBytes:384*1024**2,replyBytes:65536};

function convertRequest(output,id,input){
 try{
  return {id,ok:true,result:exportCollision(path.join(output,input),output)};
 }catch(error){
  process.stderr.write((error.stack??String(error))+'\n');
  return {id,ok:false};
 }
}

async function runBatch(output){
 const {createInterface}=await import('node:readline');
 const input=createInterface({input:process.stdin,crlfDelay:Infinity});
 let sequence=0;
 try{
  for await(const line of input){
   if(sequence>=256||line.length>256)throw Error('Collision batch request bound');
   const request=JSON.parse(line.replace(/^\uFEFF/,''));
   if(request?.id!==sequence||typeof request.input!=='string'||!normalizedName.test(request.input))
    throw Error('Collision batch request sequence or normalized filename');
   const reply=convertRequest(output,sequence,request.input);
   const text=JSON.stringify(reply);
   if(text.length>meshLimits.bytes)throw Error('Collision batch reply bound');
   process.stdout.write(text+'\n');
   sequence++;
  }
 }finally{input.close();}
}

async function readPoolNames(output){
 const chunks=[];
 let bytes=0;
 for await(const chunk of process.stdin){
  bytes+=chunk.length;
  if(bytes>poolLimits.requestBytes)throw Error('Collision pool request byte limit');
  chunks.push(chunk);
 }
 const names=JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,''));
 if(!Array.isArray(names)||names.length<2||names.length>256||new Set(names).size!==names.length)
  throw Error('Collision pool resource list bound or duplicate');
 let total=0;
 for(const name of names){
  if(typeof name!=='string'||!normalizedName.test(name))throw Error('Collision pool normalized filename');
  const stat=fs.lstatSync(path.join(output,name));
  total+=stat.size;
  if(!stat.isFile()||stat.size<1||stat.size>poolLimits.fileBytes||total>poolLimits.totalBytes)
   throw Error('Collision pool normalized file bound');
 }
 return names;
}

async function runPool(output){
 const names=await readPoolNames(output),replies=new Array(names.length),workers=[],completedWorkers=new Set();
 let next=0;
 function startLane(){
  return new Promise((resolve,reject)=>{
   const worker=new Worker(new URL(import.meta.url),{
    workerData:{collisionConverterPool:true,output},
    resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:32,stackSizeMb:4},
   });
   workers.push(worker);
   let id;
   function assign(){
    if(next===names.length){id=null;resolve();return;}
    id=next++;
    worker.postMessage({id,input:names[id]});
   }
   worker.on('error',reject);
   worker.on('exit',code=>reject(Error('Collision pool worker exited '+code)));
   worker.on('message',reply=>{
    try{
     if(id===null||reply?.id!==id||typeof reply.ok!=='boolean'||replies[id])throw Error('Collision pool reply sequence');
     const line=JSON.stringify(reply);
     if(Buffer.byteLength(line)>poolLimits.replyBytes)throw Error('Collision pool reply byte limit');
     replies[id]=line;
     completedWorkers.add(worker.threadId);
     assign();
    }catch(error){reject(error);}
   });
   assign();
  });
 }
 try{
  await Promise.all(Array.from({length:Math.min(poolLimits.workers,names.length)},startLane));
 }finally{
  const closed=await Promise.allSettled(workers.map(worker=>worker.terminate()));
  if(closed.some(worker=>worker.status!=='fulfilled'))throw Error('Collision pool worker did not join');
 }
 for(const line of replies){
  if(!process.stdout.write(line+'\n'))await once(process.stdout,'drain');
 }
 process.stderr.write(`collisionPool01|${replies.length}|${completedWorkers.size}\n`);
}

if(!isMainThread&&workerData?.collisionConverterPool){
 parentPort.on('message',({id,input})=>parentPort.postMessage(convertRequest(workerData.output,id,input)));
}else if(isMainThread&&process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 if(process.argv.length!==4)throw Error('usage: node convert-collision.mjs <private-normalized.json> <existing-private-output-directory>');
 const [, ,input,output]=process.argv;
 if(input==='--batch-stream'||input==='--batch-pool'){
  const run=input==='--batch-pool'?runPool:runBatch;
  run(output).catch(error=>{
   process.stdin.pause();
   process.stderr.write((error.stack??String(error))+'\n');
   process.exitCode=1;
  });
 }else process.stdout.write(JSON.stringify(exportCollision(input,output))+'\n');
}
