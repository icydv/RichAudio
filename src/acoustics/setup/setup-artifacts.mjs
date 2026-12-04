import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readWave} from '../recording/analyze.mjs';
import {exportCollision} from '../world/convert-collision.mjs';
import {loadCollisionResource} from '../world/collision-resource.mjs';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const digest = value => typeof value==='string' && /^[0-9a-f]{64}$/.test(value);
export const requireSetup = (ok,msg) => {if(!ok) throw Error(msg);};
export const jsonBytes = value => Buffer.from(JSON.stringify(value));
export const setupReads=new AsyncLocalStorage();
export const readJson = file => JSON.parse(plainBytes(file).toString('utf8').replace(/^\uFEFF/,''));
export function plainPath(file) {
  const full=path.resolve(file);
  const native=fs.realpathSync.native(full);
  requireSetup(process.platform==='win32'?native.toLowerCase()===full.toLowerCase():native===full,'Linked setup path refused: '+file);
  return full;
}
export function plainBytes(file) {
  const full=plainPath(file),size=fs.statSync(full);
  requireSetup(size.isFile() && size.size<=256*1024*1024,'Bounded regular setup file required');
  const bytes=fs.readFileSync(full);
  const io=setupReads.getStore();
  if(io){io.bytes+=bytes.length;io.files++;}
  requireSetup(size.size===bytes.length,'Input changed while reading: '+file);
  return bytes;
}
export function safeTarget(value) {
  requireSetup(typeof value==='string' && value.length<4096 && value.split('/').every(s=>/^[a-z0-9_-][a-z0-9._-]*$/i.test(s) && !s.endsWith('.') && !/^(con|prn|nul|aux|com[0-9]|lpt[0-9])(\.|$)/i.test(s)), 'Invalid relative setup payload path');
  return value;
}
export function mkdir(directory) {
  let ancestor=path.resolve(directory);
  while(!fs.existsSync(ancestor)&&path.dirname(ancestor)!==ancestor)ancestor=path.dirname(ancestor);
  plainPath(ancestor);
  fs.mkdirSync(directory,{recursive:true});return plainPath(directory);
}
export function cleanTemporary(directory,parent) {
  requireSetup(path.dirname(path.resolve(directory))===plainPath(parent) && /^work-[a-f0-9-]+$/.test(path.basename(directory)),'Unexpected staging path');
  fs.rmSync(directory,{recursive:true,force:true});
}

const recipeFiles = {
  copy:[], 'role-binding':[], 'json-index':[], installed:[],
  'pcm-wav':['../recording/analyze.mjs'],
  'normalized-collision':['../world/convert-collision.mjs','../world/collision-mesh.mjs','../world/analytic-primitives01.mjs','../world/native-support-bounds-completion01.mjs','../world/collision-resource.mjs']
};
export function recipeDigest(operation) {
  requireSetup(Object.hasOwn(recipeFiles,operation),'Unsupported setup conversion '+operation);
  return hash(jsonBytes([operation,...['setup-artifacts.mjs',...recipeFiles[operation]].map(f=>hash(plainBytes(path.resolve(import.meta.dirname,f))))]));
}
function outputPin(file,bytes) {return {file,bytes:bytes.length,sha256:hash(bytes)};}
function readRecipe(pointer,rebuild) {
  if(!fs.existsSync(pointer))return null;
  try{
    const pin=readJson(pointer);
    return !rebuild||pin.rebuild===rebuild?pin:null;
  }catch(error){
    if(rebuild)return null;
    throw error;
  }
}
export function hasPreparedRecipe(store,key,rebuild) {
  const pointer=path.join(store,'recipes',key+'.json');
  return rebuild?Boolean(readRecipe(pointer,rebuild)):fs.existsSync(pointer);
}
function checkedSource(job) {
  const bytes=plainBytes(job.source.path);
  requireSetup(hash(bytes)===job.source.sha256,'Selected file changed during preparation: '+job.id);
  return bytes;
}
function verifiedObject(directory,key) {
  const record=readJson(path.join(directory,'object.json'));
  requireSetup(record.schema===1 && record.key===key && Array.isArray(record.files) && record.files.length>0,'Invalid cache object receipt');
  const known=new Set();
  for(const entry of record.files) {
    requireSetup(/^(?:main|chunk-[0-9]{6}\.racmesh|preparation\.json|(?:engine|exhaust)_(?:accel|decel|idle)\.f32)$/.test(entry.file) &&
      !known.has(entry.file),'Unexpected setup object output');
    known.add(entry.file);
    const bytes=plainBytes(path.join(directory,entry.file));
    requireSetup(bytes.length===entry.bytes && hash(bytes)===entry.sha256,'Corrupt prepared object '+key);
  }
  requireSetup(record.files[0].file==='main','Missing primary setup object output');
  return {directory,...record};
}
async function writeObject(job,directory,dependencies,installedOutputs) {
  let outputs;
  if(installedOutputs){
    requireSetup(job.installedBank&&installedOutputs instanceof Map&&installedOutputs.size===job.partNames.length+1&&
      ['main',...job.partNames].every(name=>Buffer.isBuffer(installedOutputs.get(name))),'Incomplete verified installed bank');
    outputs=['main',...job.partNames].map(name=>[name,installedOutputs.get(name)]);
  } else if(job.operation==='normalized-collision') {
    const input=path.join(directory,'normalized.json');
    fs.writeFileSync(input,checkedSource(job),{flag:'wx'});
    const result=exportCollision(input,directory);
    const resource=loadCollisionResource(result.index,{expectedSHA256:result.indexSHA256});
    resource.verifyIntegrity();
    outputs=[['main',plainBytes(result.index)],...resource.index.chunks.map(c=>[c.file,plainBytes(path.join(path.dirname(result.index),c.file))])];
    fs.unlinkSync(input);
    const generated=path.dirname(result.index);
    requireSetup(path.dirname(generated)===directory && /^[0-9a-f]{24}$/.test(path.basename(generated)),'Invalid collision output');
    fs.rmSync(generated,{recursive:true});
  } else {
    let bytes;
    if(job.operation==='pcm-wav') {
      const wave=readWave(plainPath(job.source.path));
      requireSetup(wave.channels===1 && wave.frames>0 && wave.sha256===job.source.sha256,'Bound mono source WAV required');
      requireSetup(!job.stream || (wave.frames===job.stream.frames && wave.sampleRate===job.stream.rate),'Selected WAV rate or frame count differs from the stream');
      bytes=Buffer.allocUnsafe(wave.frames*4);
      for(let i=0;i<wave.frames;i++) {
        requireSetup(Number.isFinite(wave.samples[i]),'Non-finite source sample');
        bytes.writeFloatLE(wave.samples[i],i*4);
      }
    } else if(job.operation==='installed') {
      const result=await job.materialize({directory,dependencies});
      bytes=typeof result==='string'?plainBytes(result):result;
      requireSetup(Buffer.isBuffer(bytes),'Installed preparer returned no bound output');
    } else if(job.operation==='role-binding') bytes=jsonBytes(job.row);
    else if(job.operation==='json-index') bytes=jsonBytes(JSON.parse(checkedSource(job).toString('utf8').replace(/^\uFEFF/,'')));
    else bytes=checkedSource(job);
    outputs=[['main',bytes]];
  }
  const files=outputs.map(([file,bytes])=>{
    fs.writeFileSync(path.join(directory,file),bytes,{flag:'wx'});
    return outputPin(file,bytes);
  });
  fs.writeFileSync(path.join(directory,'object.json'),jsonBytes({schema:1,key:job.key,files}),{flag:'wx'});
  return verifiedObject(directory,job.key);
}

// A repair publishes new cache storage before replacing its tiny recipe pointer.
// Existing generations keep their own verified immutable file links.
export async function prepareArtifact(job,store,stage,{force=false,rebuild,dependencies=new Map(),installedOutputs}={}) {
  const objects=mkdir(path.join(store,'objects')),recipes=mkdir(path.join(store,'recipes'));
  const pointer=path.join(recipes,job.key+'.json');
  const pin=force?null:readRecipe(pointer,rebuild);
  if(pin) {
    requireSetup(digest(pin.object) && digest(pin.receipt),'Invalid object pointer');
    const directory=path.join(objects,pin.object);
    requireSetup(hash(plainBytes(path.join(directory,'object.json')))===pin.receipt,'Object receipt differs');
    return {...verifiedObject(directory,job.key),reused:true};
  }
  const directory=mkdir(path.join(stage,'object-'+randomUUID()));
  const prepared=await writeObject(job,directory,dependencies,installedOutputs);
  const receipt=hash(plainBytes(path.join(directory,'object.json')));
  // New storage also repairs damaged physical files shared by older generations.
  const object=hash(jsonBytes([receipt,randomUUID()]));
  const target=path.join(objects,object);
  fs.renameSync(directory,target);
  const temp=pointer+'.'+randomUUID();
  fs.writeFileSync(temp,jsonBytes({object,receipt,...(rebuild?{rebuild}:{})}),{flag:'wx'});fs.renameSync(temp,pointer);
  return {...prepared,directory:target,reused:false};
}
