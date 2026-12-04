import fs from 'node:fs';
import {isMixedStockPcmRate} from './stock-resampler.mjs';
import path from 'node:path';
import {endianness} from 'node:os';
import {createHash} from 'node:crypto';
import {SourcePreparationBudgetError10} from './source-preparation-budget10.mjs';

const records=new WeakMap(), ownedAssets=new WeakSet();
const roles=['engine','exhaust'],modes=['idle','accel','decel'];
const maxPackBytes=128*1024*1024,maxBodyBytes=8*1024*1024;
const check=(value,message)=>{if(!value)throw Error(message);};
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const relative=value=>typeof value==='string'&&!path.isAbsolute(value)&&
 value.split(/[\\/]/).every(part=>part&&part!=='.'&&part!=='..'&&!part.includes(':'));
const flat=layers=>roles.flatMap(role=>modes.map(mode=>layers[role][mode]));
const grouped=fn=>Object.fromEntries(roles.map(role=>[role,Object.fromEntries(modes.map(mode=>[mode,fn(role,mode)]))]));
const packName=sha=>'player-bodies-'+sha+'.index';
export const isOwnedPlayerAsset10=asset=>ownedAssets.has(asset);
export const isCompactPlayerBank10=bank=>Boolean(records.get(bank)?.pack);

function playerPlanCharge10(layers) {
 let bytes=0,minimumPlanBytes=0,maximumPlanBytes=0;
 for(const layer of flat(layers)){
  const {frames,intervals,sustain}=layer;
  check(Array.isArray(intervals)&&intervals.length>1,'indexed player intervals required');
  check(relative(layer.file),'private source path escaped manifest');
  const count=intervals.length,intervalChars=JSON.stringify(intervals).length,featureChars=JSON.stringify(sustain?.intervals??null).length;
  const arrayBytes=frames*4+(frames+1)*8+(isMixedStockPcmRate(layer.sampleRate)?8:0);
  bytes+=frames*4;
  minimumPlanBytes+=arrayBytes+count*128+8*(intervalChars+featureChars);
  // A generated interval/feature row holds at most four finite binary64
  // numbers, fixed property names and a boolean. Supplied features are
  // serialized unchanged by the grain plan, and charged a second time there.
  maximumPlanBytes+=arrayBytes+count*128+8*(intervalChars+featureChars+count*192+2+
    (sustain?.intervals?featureChars:count*192+2));
 }
 return {bytes,minimumPlanBytes,maximumPlanBytes};
}

function compactPlayerMetadata10(bank,body,charge) {
 const {layers,streams,...properties}=bank;
 const stripLayer=({granular,intervals,sustain,...layer})=>{
  const {intervals:features,...sustainBinding}=sustain??{};
  return {...layer,playerPlayback:{intervalSha256:sha256(JSON.stringify(intervals)),
   featureSha256:sha256(JSON.stringify(features??null)),sustain:sustain?sustainBinding:null}};
 };
 const stripStream=({asset:{granular,...asset},...stream})=>({...stream,
  asset:{...asset,granularSha256:sha256(JSON.stringify(granular??null))}});
 return {...properties,layers:grouped((role,mode)=>stripLayer(layers[role][mode])),
  streams:streams.map(stripStream),playerBody:body,playerPreparation:charge};
}

export function validatePlayerIndexPack10(manifest) {
 const pack=manifest.playerIndex;
 check(pack?.schema===1&&digest(pack.sha256)&&pack.file===packName(pack.sha256)&&Number.isSafeInteger(pack.bytes)&&
  pack.bytes>0&&pack.bytes<=maxPackBytes,'invalid indexed player body pack');
 let end=0;
 for(const {playerBody:body} of manifest.vehicles){
  check(body?.offset===end&&digest(body.sha256)&&Number.isSafeInteger(body.bytes)&&body.bytes>0&&
   body.bytes<=maxBodyBytes,'invalid indexed player body extent');
  end+=body.bytes;
 }
 check(end===pack.bytes,'indexed player body inventory differs');
 return pack;
}

export function indexPlayerBank10(metadata,base,pack=null) {
 const layers=metadata.layers,charge=pack?metadata.playerPreparation:playerPlanCharge10(layers);
 if(pack){
  const values=flat(layers);
  check(values.every(layer=>relative(layer.file)&&layer.intervals===undefined&&layer.sustain===undefined&&layer.granular===undefined&&
    digest(layer.playerPlayback?.intervalSha256)&&digest(layer.playerPlayback?.featureSha256))&&
   charge?.bytes===values.reduce((sum,layer)=>sum+4*layer.frames,0)&&
   Number.isSafeInteger(charge.minimumPlanBytes)&&Number.isSafeInteger(charge.maximumPlanBytes)&&
   charge.minimumPlanBytes>=charge.bytes&&charge.maximumPlanBytes>=charge.minimumPlanBytes&&
   metadata.playerBody.bytes<=charge.minimumPlanBytes&&
   Array.isArray(metadata.streams)&&metadata.streams.every(({asset})=>digest(asset?.granularSha256)&&asset.granular===undefined),
   'invalid compact player descriptor');
 }
 const entry={base,metadata,...charge,pack,resident:null};
 const bank=Object.freeze({...metadata,get layers(){return entry.resident??layers;}});
 records.set(bank,entry);return bank;
}

export function indexedPlayerPcm10(bank) {
 const {bytes,minimumPlanBytes,maximumPlanBytes,resident}=records.get(bank);
 return {pcmBytes:bytes,residentBytes:resident?bytes:0,minimumPlanBytes,maximumPlanBytes};
}

export function playerReadRequest10(bank){
 const entry=records.get(bank);
 check(entry&&!entry.resident,'nonresident indexed player bank required');
 return {base:entry.base,model:bank.model,audioContext:bank.audioContext,
  ...(entry.pack?{pack:entry.pack,descriptor:entry.metadata}:{}),
  layers:flat(entry.metadata.layers).map(({file,frames,sampleRate,sha256,intervals,sustain})=>({file,frames,sampleRate,sha256,intervals,
   sustain:sustain?{state:sustain.state,intervals:sustain.intervals}:null}))};
}

const detach=buffer=>{if(buffer instanceof ArrayBuffer&&buffer.byteLength)buffer.transferToFixedLength(0);};
export function discardPlayerPcm10(raw){for(const row of raw??[])detach(row?.samples?.buffer);}

function readPrivatePlayerBinding10(base,file,fileBytes,view,offset,sha,message) {
 check(relative(file),message+' path escaped manifest');
 const absolute=path.resolve(base,file);
 check(absolute.startsWith(base+path.sep)&&fs.realpathSync.native(absolute)===absolute,message+' path escaped manifest or spelling differs');
 const fd=fs.openSync(absolute,'r');
 try{
  const stat=fs.fstatSync(fd);
  const named=fs.statSync(absolute);
  check(fs.realpathSync.native(absolute)===absolute&&stat.dev===named.dev&&stat.ino===named.ino&&
   stat.isFile()&&stat.size===fileBytes,message+' binding differs');
  let readBytes=0;
  while(readBytes<view.length){
   const count=fs.readSync(fd,view,readBytes,view.length-readBytes,offset+readBytes);
   check(count>0,message+' binding differs');readBytes+=count;
  }
  const current=fs.statSync(absolute);
  check(fs.fstatSync(fd).size===fileBytes&&current.dev===stat.dev&&current.ino===stat.ino&&
   sha256(view)===sha.toLowerCase(),message+' binding differs');
 }finally{fs.closeSync(fd);}
}

function verifyPlayerBody10(descriptor,bytes){
 const pin=descriptor.playerBody;
 const metadata=JSON.parse(bytes.toString('utf8'));
 const actual=compactPlayerMetadata10(metadata,pin,playerPlanCharge10(metadata.layers));
 check(JSON.stringify(actual)===JSON.stringify(descriptor),'player index body descriptor differs');
 return metadata;
}

export function readIndexedPlayerBody10(base,pack,descriptor){
 check(fs.realpathSync.native(base)===base,'private source directory binding differs');
 const pin=descriptor.playerBody,storage=new ArrayBuffer(pin.bytes),bytes=Buffer.from(storage);
 try{
  readPrivatePlayerBinding10(base,pack.file,pack.bytes,bytes,pin.offset,pin.sha256,'player index body');
  return verifyPlayerBody10(descriptor,bytes);
 }finally{detach(storage);}
}

export function readPlayerDemand10(request,maximumBytes){
 const expected=request.layers.reduce((sum,row)=>sum+row.frames*4,0);
 if(!Number.isSafeInteger(maximumBytes)||expected>maximumBytes)throw new SourcePreparationBudgetError10('bytes',maximumBytes);
 check(request.layers.length===6&&endianness()==='LE','six little-endian decoded player layers required');
 const base=fs.realpathSync.native(request.base),raw=[];
 check(base===request.base,'private source directory binding differs');
 if(request.pack&&request.descriptor.playerBody.bytes>maximumBytes)throw new SourcePreparationBudgetError10('bytes',maximumBytes);
 const bodyLayers=request.pack?readIndexedPlayerBody10(base,request.pack,request.descriptor).layers:null;
 try{
  for(const {file,frames,sha256} of request.layers){
   const samples=new Float32Array(frames),row={samples,nativePeak:0};raw.push(row);
   readPrivatePlayerBinding10(base,file,frames*4,Buffer.from(samples.buffer),0,sha256,'private source');
   let nativePeak=0;
   for(let i=0;i<samples.length;i++){
    const magnitude=Math.abs(samples[i]);
    if(!(magnitude<=1))throw Error('invalid source sample');
    nativePeak=Math.max(nativePeak,magnitude);
   }
   row.nativePeak=nativePeak;
  }
  let i=0;
  return {raw,bodyLayers,layers:bodyLayers??grouped(()=>request.layers[i++])};
 }catch(error){discardPlayerPcm10(raw);throw error;}
}

export function bindPlayerLayers10(layers,raw){
 check(Array.isArray(raw)&&raw.length===6,'six owned PCM layers required');
 const bound={};
 let index=0;
 for(const role of roles){
  const assets={};
  for(const mode of modes){
   const record=layers[role][mode],row=raw[index++],samples=row?.samples;
   check(samples instanceof Float32Array&&samples.buffer instanceof ArrayBuffer&&samples.byteOffset===0&&
    samples.byteLength===samples.buffer.byteLength&&samples.length===record.frames&&Number.isFinite(row.nativePeak)&&
    row.nativePeak>=0&&row.nativePeak<=1,'owned player PCM extent differs');
   const asset=Object.freeze({...record,samples,nativePeak:row.nativePeak});
   ownedAssets.add(asset);assets[mode]=asset;
  }
  bound[role]=Object.freeze(assets);
 }
 return Object.freeze(bound);
}

function freezeBody(value) {
 if(value&&typeof value==='object'){
  for(const child of Object.values(value))freezeBody(child);
  Object.freeze(value);
 }
 return value;
}

function restorePlayerControls10(layers,grains) {
 check(Array.isArray(grains)&&grains.length===6,'six verified player controls required');
 let index=0;
 return grouped((role,mode)=>{
  const {playerPlayback,...layer}=layers[role][mode];
  const {intervalSignature,featureSignature}=grains[index++];
  check(typeof intervalSignature==='string'&&typeof featureSignature==='string'&&
   sha256(intervalSignature)===playerPlayback.intervalSha256&&sha256(featureSignature)===playerPlayback.featureSha256,
   'player control digest differs');
  const features=JSON.parse(featureSignature);
  return {...layer,intervals:JSON.parse(intervalSignature),sustain:playerPlayback.sustain===null?undefined:
   {...playerPlayback.sustain,...(features===null?{}:{intervals:features})}};
 });
}
export function installPlayerPcm10(bank,raw,{bodyLayers,grains}={}) {
 const entry=records.get(bank);
 check(entry&&!entry.resident,'indexed player PCM already resident');
 // The worker reads and detaches the body before allocating sample storage.
 // Its existing grain receipt carries the control strings. The descriptor
 // independently authenticates them before the main isolate restores them.
 const layers=entry.pack?freezeBody(bodyLayers??restorePlayerControls10(entry.metadata.layers,grains)):entry.metadata.layers;
 entry.resident=bindPlayerLayers10(layers,raw);
}

export function releasePlayerPcm10(bank){
 const entry=records.get(bank);
 if(!entry?.resident)return false;
 discardPlayerPcm10(flat(entry.resident));entry.resident=null;return true;
}

function publish(destination,temporary,sha,bytes){
 try{fs.linkSync(temporary,destination);}
 catch(error){
  if(error.code!=='EEXIST')throw error;
  check(fs.realpathSync.native(destination)===destination&&fs.statSync(destination).size===bytes&&
   sha256(fs.readFileSync(destination))===sha,'existing player index generation differs');
 }
 return {file:destination,sha256:sha,bytes};
}

export function writeIndexedPlayerLibrary10(library,outputDirectory) {
 const output=fs.realpathSync.native(path.resolve(outputDirectory));
 const scratch=fs.mkdtempSync(path.join(output,'.player-index-'));
 const bodyScratch=path.join(scratch,'body'),manifestScratch=path.join(scratch,'descriptor');
 try{
  const generation=createHash('sha256'),vehicles=[];
  let bytes=0;
  const fd=fs.openSync(bodyScratch,'wx');
  try{
   for(const bank of library.vehicles.values()){
    const entry=records.get(bank);
    check(entry&&!entry.pack&&!entry.resident,'verified legacy player metadata required to write an index');
    const body=Buffer.from(JSON.stringify(entry.metadata));
    check(body.length>0&&body.length<=maxBodyBytes&&body.length<=entry.minimumPlanBytes&&
     bytes+body.length<=maxPackBytes,'bounded player index body pack required');
    const row={offset:bytes,bytes:body.length,sha256:sha256(body)};
    const {bytes:pcm,minimumPlanBytes,maximumPlanBytes}=entry;
    vehicles.push(compactPlayerMetadata10(entry.metadata,row,{bytes:pcm,minimumPlanBytes,maximumPlanBytes}));
    let written=0;
    while(written<body.length){
     const count=fs.writeSync(fd,body,written,body.length-written);
     check(count>0,'could not write player index body');written+=count;
    }
    bytes+=body.length;generation.update(body);
   }
   fs.fsyncSync(fd);
  }finally{fs.closeSync(fd);}
  const sha=generation.digest('hex'),file=packName(sha);
  const descriptor={...library.manifest,vehicles,playerIndex:{schema:1,file,bytes,sha256:sha}};
  validatePlayerIndexPack10(descriptor);
  const body=publish(path.join(output,file),bodyScratch,sha,bytes);
  const metadata=Buffer.from(JSON.stringify(descriptor)+'\n'),pin=sha256(metadata);
  const manifestFd=fs.openSync(manifestScratch,'wx');
  try{fs.writeFileSync(manifestFd,metadata);fs.fsyncSync(manifestFd);}
  finally{fs.closeSync(manifestFd);}
  const manifest=publish(path.join(output,'installed-player-index-'+pin+'.json'),manifestScratch,pin,metadata.length);
  return {manifest,body};
 }finally{
  for(const file of [manifestScratch,bodyScratch])if(fs.existsSync(file))fs.unlinkSync(file);
  fs.rmdirSync(scratch);
 }
}

