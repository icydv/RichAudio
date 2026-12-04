// Opt-in evidence for the private clocked discard producer. No endpoint or game observer.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {deserialize,serialize} from 'node:v8';
import {StreamingRenderer} from '../streaming/causal.mjs';

const framesPerBlock=512;
const firstTransitionBlock=336,lastTransitionBlock=384;
const prefixBlocks=lastTransitionBlock+1;
const maximumEvents=4096;
const maximumMutationCount=prefixBlocks*12;
const maximumCapturedPaths=prefixBlocks*192;
export const maximumReplayBytes=32*1024*1024;
const clock='node-uv-hrtime-nanoseconds';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const mixerSha=()=>sha(fs.readFileSync(new URL('../streaming/causal.mjs',import.meta.url)));
const buffer=view=>Buffer.from(view.buffer,view.byteOffset,view.byteLength);
const check=(ok,message)=>{if(!ok)throw Error(message);};

function copyControl(control){
 return {frame:control.frame,sourceGenerations:{...control.sourceGenerations},paths:control.paths.map(p=>({
  id:p.id,sourceId:p.sourceId,generation:p.generation,emissionFrame:p.emissionFrame,rate:p.rate,
  bands:[...p.bands],pan:p.pan,order:p.order,scatter:p.scatter,
  ...(p.panTrajectory?{panTrajectory:{...p.panTrajectory}}:{}),
 }))};
}
function describeRenderer(renderer){
 return {sourceIds:[...renderer.sources.keys()],historySeconds:renderer.historyFrames/48000,
  maxPathsPerSource:renderer.maxPathsPerSource,pathCapacityPerSource:renderer.pathCapacityPerSource,
  masterGain:renderer.masterGain,historyDiagnostics:renderer.historyDiagnostics!==null,
  generationReleaseGuard:renderer.generationReleaseGuard,sourcePressureGains:renderer.sourcePressureGains,
  continuousRates:renderer.continuousRates,continuousTransitions:renderer.continuousTransitions,
  bandShape:renderer.bandShape??'legacy',spatialOutput:'speakers'};
}
function performanceAnchor(nowNs){
 const beforeHrtimeNs=nowNs().toString(),performanceMs=performance.now();
 return {beforeHrtimeNs,performanceMs,afterHrtimeNs:nowNs().toString()};
}

export class ClockedPcmDiagnostic01 {
 constructor(directory,session,{capture=false,nowNs=process.hrtime.bigint}={}){
  check(/^[a-f0-9]{32}$/.test(session)&&path.basename(directory)===session&&
   path.resolve(directory).split(path.sep).includes('.local'),'Private clocked PCM diagnostic directory required');
  this.directory=directory;
  this.session=session;
  this.pid=process.pid;
  this.capture=capture;
  this.nowNs=nowNs;
  this.initialAnchor=performanceAnchor(nowNs);
  this.times=new BigInt64Array(maximumEvents);
  this.stages=new Array(maximumEvents);
  this.blocks=new Int16Array(maximumEvents);
  this.length=0;
  this.omitted=0;
  this.block=-1;
  this.timing=true;
  this.clockReplies=[];
  this.responded=0;
 }
 mark(stage){
  if(!this.timing)return;
  if(this.length===maximumEvents){this.omitted++;return;}
  const index=this.length++;
  this.times[index]=this.nowNs();
  this.stages[index]=stage;
  this.blocks[index]=this.block;
 }
 beginBlock(block){
  this.block=block;
  this.timing=block===0||block>=firstTransitionBlock&&block<=lastTransitionBlock;
  this.mark('producer-block-enter');
 }
 endBlock(){
  this.mark('producer-block-exit');
  this.timing=false;
 }
 clockReply(token,receivedNs){
  if(!Number.isInteger(token)||token<1||token>8||(this.responded&(1<<token))||
     typeof receivedNs!=='bigint'||receivedNs<0n)return null;
  this.responded|=1<<token;
  const hrtimeNs=receivedNs.toString();
  this.clockReplies.push({token,hrtimeNs});
  return 'clock01|'+token+'|'+this.pid+'|'+hrtimeNs+'|'+this.session+'\n';
 }
 attach(renderer){
  renderer.pcmDiagnostic01=this;
  if(!this.capture)return;
  check(!renderer.binaural&&!renderer.pcmWitness&&renderer.frame===0&&renderer.stats.controlUpdates===0,
   'PCM prefix capture requires an untouched speaker renderer without a witness');
  const options=describeRenderer(renderer);
  const stride=(options.sourceIds.length+4)*framesPerBlock;
  const initial={outputGain:renderer.outputGain,outputTarget:renderer.outputTarget};
  this.replay={options,stride,initial,samples:new Float32Array(stride*prefixBlocks),rows:[],
   pending:[],mutationCount:0,pathCount:0,closed:false,rejection:null,activeRow:null};
  // Capture commands that can mutate the real mixer before its next sample.
  // Called on the diagnostic instance only. Accept keeps its original order.
  for(const method of ['accept','setPathBudget','setOutputPreferences','discardSourcePcm']){
   const original=renderer[method];
   renderer[method]=(...args)=>{
    const result=original.apply(renderer,args);
    const replay=this.replay;
    if(replay.closed||replay.rejection)return result;
    const pathCount=method==='accept'?args[0].paths.length:0;
    if(++replay.mutationCount>maximumMutationCount||(replay.pathCount+=pathCount)>maximumCapturedPaths){
     replay.rejection='bounded-renderer-mutation-capacity-exceeded';
     return result;
    }
    this.mark('capture-mutation-enter');
    replay.pending.push({method,value:method==='accept'?copyControl(args[0]):
     method==='setOutputPreferences'?{...args[0]}:args[0]});
    this.mark('capture-mutation-exit');
    return result;
   };
  }
 }
 captureInput(renderer,inputs,frames,localStereo){
  const replay=this.replay;
  if(!replay||replay.closed||replay.rejection)return;
  this.mark('capture-input-enter');
  if(frames!==framesPerBlock||this.block!==replay.rows.length||
     renderer.frame!==this.block*framesPerBlock||replay.activeRow!==null||renderer.pcmWitness){
   replay.rejection='renderer-prefix-became-inexact';
   this.mark('capture-input-exit');
   return;
  }
  let offset=replay.stride*this.block;
  for(const id of replay.options.sourceIds){
   const input=inputs[id];
   if(!(input instanceof Float32Array)||input.length<frames){
    replay.rejection='invalid-source-input';
    this.mark('capture-input-exit');
    return;
   }
   replay.samples.set(input.subarray(0,frames),offset);
   offset+=frames;
  }
  if(localStereo!==null){
   if(!Array.isArray(localStereo)||localStereo.length!==2||
      localStereo.some(input=>!(input instanceof Float32Array)||input.length<frames)){
    replay.rejection='invalid-local-stereo-input';
    this.mark('capture-input-exit');
    return;
   }
   for(const channel of localStereo){
    replay.samples.set(channel.subarray(0,frames),offset);
    offset+=frames;
   }
  }else offset+=2*frames;
  replay.activeRow={block:this.block,mutations:replay.pending,localStereo:localStereo!==null,offset};
  replay.pending=[];
  this.mark('capture-input-exit');
 }
 captureOutput(left,right){
  const replay=this.replay;
  if(!replay||replay.closed||replay.rejection||!replay.activeRow)return;
  this.mark('capture-output-enter');
  const {block,mutations,localStereo,offset}=replay.activeRow;
  replay.samples.set(left.subarray(0,framesPerBlock),offset);
  replay.samples.set(right.subarray(0,framesPerBlock),offset+framesPerBlock);
  replay.rows.push({block,mutations,localStereo});
  replay.activeRow=null;
  if(replay.rows.length===prefixBlocks)replay.closed=true;
  this.mark('capture-output-exit');
 }
 close(reason,gcIntervals=[]){
  fs.mkdirSync(this.directory,{recursive:true});
  const events=this.stages.slice(0,this.length).map((stage,i)=>({
   block:this.blocks[i],stage,hrtimeNs:this.times[i].toString(),
  }));
  const record={schema:1,kind:'RichAudioClockedPcmStageTrace01',session:this.session,pid:this.pid,node:process.version,
   clock,scope:'Producer wall-clock phase boundaries. Native scheduling requires a separately aligned host trace.',
   window:{startup:true,firstBlock:0,transitionFirst:firstTransitionBlock,transitionLast:lastTransitionBlock},
   reason,omittedEvents:this.omitted,events,clockReplies:this.clockReplies,performanceAnchors:[this.initialAnchor,performanceAnchor(this.nowNs)],
   gcIntervals,captureRequested:this.capture,replayRejectedReason:this.replay?.rejection??null};
  fs.writeFileSync(path.join(this.directory,'pcm-stage-trace01.json'),JSON.stringify(record,null,2),{flag:'wx'});
  const replay=this.replay;
  if(!replay||replay.rejection||!replay.rows.length)return;
  const capture={schema:1,session:this.session,node:process.version,rendererSHA256:mixerSha(),
   options:replay.options,initial:replay.initial,stride:replay.stride,rows:replay.rows,
   samples:replay.samples.slice(0,replay.rows.length*replay.stride)};
  const raw=serialize(capture);
  check(raw.byteLength<=maximumReplayBytes,'Clocked PCM prefix exceeds its retained file bound');
  const receipt={schema:1,kind:'RichAudioClockedPcmExactPrefix01',session:this.session,node:process.version,
   rendererSHA256:capture.rendererSHA256,sha256:sha(raw),bytes:raw.byteLength,firstBlock:0,lastBlock:replay.rows.length-1,
   completeTargetWindow:replay.rows.length===prefixBlocks,
   scope:'Exact mixer inputs and PCM from block zero. Replay measures isolated work without original host or OS scheduling.'};
  fs.writeFileSync(path.join(this.directory,'pcm-replay01.bin'),raw,{flag:'wx'});
  fs.writeFileSync(path.join(this.directory,'pcm-replay01.json'),JSON.stringify(receipt,null,2),{flag:'wx'});
 }
}

export function replayClockedPcm01(raw,receipt,{measure=false}={}){
 check(Buffer.isBuffer(raw)&&raw.byteLength<=maximumReplayBytes&&receipt?.kind==='RichAudioClockedPcmExactPrefix01'&&
  receipt.bytes===raw.byteLength&&sha(raw)===receipt.sha256,'Clocked PCM replay digest or bounds mismatch');
 const capture=deserialize(raw);
 check(capture?.schema===1&&capture.session===receipt.session&&capture.node===process.version&&
  capture.node===receipt.node&&capture.rendererSHA256===receipt.rendererSHA256&&capture.rendererSHA256===mixerSha(),
  'Pinned renderer, session and Node version required');
 const ids=capture.options.sourceIds,rows=capture.rows;
 check(Array.isArray(ids)&&ids.length>=1&&ids.length<=16&&
  Array.isArray(rows)&&rows.length>=1&&rows.length<=prefixBlocks&&receipt.firstBlock===0&&receipt.lastBlock===rows.length-1&&
  capture.stride===(ids.length+4)*framesPerBlock&&capture.samples instanceof Float32Array&&
  capture.samples.length===capture.stride*rows.length,'Bounded contiguous PCM prefix required');
 const renderer=new StreamingRenderer(capture.options),left=new Float32Array(framesPerBlock),right=new Float32Array(framesPerBlock);
 renderer.outputGain=capture.initial.outputGain;
 renderer.outputTarget=capture.initial.outputTarget;
 const replayDigest=createHash('sha256'),processTimes=[];
 let mutationCount=0;
 for(const [index,row] of rows.entries()){
  check(row.block===index&&renderer.frame===index*framesPerBlock&&Array.isArray(row.mutations)&&
   typeof row.localStereo==='boolean','Clocked PCM replay block or frame mismatch');
  for(const {method,value} of row.mutations){
   check(++mutationCount<=maximumMutationCount&&
    ['accept','setPathBudget','setOutputPreferences','discardSourcePcm'].includes(method),'Unsupported PCM replay mutation');
   renderer[method](value);
  }
  let offset=index*capture.stride;
  const next=()=>{const from=offset;offset+=framesPerBlock;return capture.samples.subarray(from,offset);};
  const inputs=Object.fromEntries(ids.map(id=>[id,next()]));
  const local=[next(),next()];
  const began=measure?process.hrtime.bigint():null;
  renderer.process(inputs,left,right,framesPerBlock,row.localStereo?local:null);
  if(measure)processTimes.push({block:index,processNs:(process.hrtime.bigint()-began).toString()});
  check(buffer(left).equals(buffer(next()))&&buffer(right).equals(buffer(next())),
   'Clocked PCM replay differs at block '+index);
  replayDigest.update(buffer(left)).update(buffer(right));
 }
 return {verifiedBlocks:rows.length,firstBlock:0,lastBlock:rows.length-1,pcmSHA256:replayDigest.digest('hex'),
  ...(measure?{processTimes}:{}),scope:'Bitwise producer PCM replay with captured state progression. No scheduler, host, ring or device equivalence.'};
}
