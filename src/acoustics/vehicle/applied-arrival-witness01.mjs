import {createHash} from 'node:crypto';
import {vehicleBlockFrames,vehicleSampleRate} from './pipeline.mjs';

const groups=['direct','reflected','release'];
const maximumRetainedBlocks=2048;

function outputSample(left,right,gain,master,stereo) {
  if(gain!==1){left*=gain;right*=gain;}
  left*=master;
  right*=master;
  const peak=Math.max(Math.abs(left),Math.abs(right));
  if(peak>.98){left*=.98/peak;right*=.98/peak;}
  stereo[0]=left;
  stereo[1]=right;
}

// Private discard-fixture observer. It receives the already mixed path
// terms from the original renderer, with the active cursor before advance.
// Nothing here creates, removes, modifies or replays an audio path.
export class AppliedArrivalWitness01 {
  constructor(engine,{vehicleId,maximumBlocks=maximumRetainedBlocks,downstream=null}={}) {
    if(!/^[\w:.-]{1,64}$/.test(vehicleId??'')||!Number.isInteger(maximumBlocks)||
      maximumBlocks<1||maximumBlocks>maximumRetainedBlocks)throw Error('Bounded applied-arrival witness required');
    this.engine=engine;
    this.vehicleId=vehicleId;
    this.maximumBlocks=maximumBlocks;
    this.downstream=downstream;
    this.rows=[];
    this.omittedBlocks=0;
    this.previousPaths=new Map();
    this.packetSamples=new Float32Array(vehicleBlockFrames*2);
    this.outputStereo=new Float32Array(2);
    this.pressures=new Float64Array(6);
    this.sums=new Float64Array(10);
    this.pressureEnergy=new Float64Array(3);
    this.pressurePeak=new Float64Array(3);
    this.ablationChanged=new Uint32Array(4);
    this.ablationEnergy=new Float64Array(4);
    this.frameCount=0;
  }

  get sampleStride(){return this.rows.length<this.maximumBlocks?1:undefined;}

  beginBlock(frame) {
    const {pipeline,slots}=this.engine;
    const voice=slots.find(v=>v.source&&v.vehicle?.id===this.vehicleId);
    const control=new Map(pipeline.lastControl?.paths.map(p=>[p.id,p]));
    const scene=pipeline.simulation.scene;
    const prefix=voice?'stock:slot'+voice.index+':':null;
    const nextPaths=new Map();
    this.activePaths=new Map();
    for(const slot of pipeline.renderer.slots){
      if(!slot.active)continue;
      const applied=slot.present&&control.get(slot.id);
      let identity=this.previousPaths.get(slot.id);
      const priorLifetime=identity?.generation===slot.generation&&identity.sourceId===slot.source.id;
      const retiredOwner=applied?.inFlight?.owner;
      const ownerHasSource=retiredOwner?.id===this.vehicleId&&slot.source.id.startsWith('stock:slot'+retiredOwner.slot+':');
      if(!priorLifetime&&(ownerHasSource||voice&&slot.source.id.startsWith(prefix)&&slot.generation%4294967296===voice.generation)){
        const v=ownerHasSource?retiredOwner:voice.vehicle;
        const rolePrefix=ownerHasSource?'stock:slot'+retiredOwner.slot+':':prefix;
        identity={vehicle:v.id,model:v.model,context:v.context,observedGeneration:v.generation,
          acquisition:v.acquisition??v.acquisition01??null,generation:slot.generation,sourceId:slot.source.id,
          role:slot.source.id.slice(rolePrefix.length),order:slot.witnessOrder??0,scatter:slot.witnessScatter===true};
      }
      if(!identity||identity.generation!==slot.generation||identity.sourceId!==slot.source.id)continue;
      if(applied)Object.assign(identity,{candidateId:applied.candidateId??null,geometryKey:scene.geometryKey??null,
        geometryBasis:scene.observationModel?.kind??scene.directPath?.mode??null,
        solverEmissionFrame:applied.emissionFrame,solverDelayMs:applied.delay===undefined?null:applied.delay*1000,
        solverDistance:applied.distance??null,solverRate:applied.rate,admittedBands:applied.bands,
        coverageFallback:applied.coverageFallback??null,
        ...(applied.interpolationDelayFrames!==undefined?{interpolationDelayFrames:applied.interpolationDelayFrames}:{}),
        ...(applied.finiteEdge01?{finiteEdgeField:applied.finiteEdge01.evidence}:{}),
        ...(applied.inFlight?{inFlight:applied.inFlight}:{})});
      nextPaths.set(slot.id,identity);
      this.activePaths.set(slot,{...identity,id:slot.id,
        firstAppliedArrivalFrame:null,lastAppliedArrivalFrame:null,emissionCursorFirst:null,emissionCursorLast:null,
        minimumDelayFrames:Infinity,maximumDelayFrames:-Infinity,minimumPan:Infinity,maximumPan:-Infinity,
        nonzeroFrames:0,presentFrames:0,releasingFrames:0,sumSquares:0,peak:0});
    }
    this.previousPaths=nextPaths;
    this.firstFrame=frame;
    this.limitedFrames=0;
    this.pressureEnergy.fill(0);
    this.pressurePeak.fill(0);
    this.ablationChanged.fill(0);
    this.ablationEnergy.fill(0);
  }

  path(slot,left,right,frame) {
    if(frame%vehicleBlockFrames===0)this.downstream?.path(slot,left,right,frame);
    if(this.sampleStride!==1)return;
    if(!this.activePaths)this.beginBlock(frame);
    const path=this.activePaths.get(slot);
    const releasing=!slot.present||slot.releaseLeft>0;
    const field=slot.finiteEdgeMix01;
    this.addTerm(left,right,path?(field?-2:releasing?2:path.order>0?1:0):-1);
    if(!path||left===0&&right===0)return;
    const cursor=field?field.lastTap:slot.cursor,delay=frame-cursor;
    if(delay<0)throw Error('Applied arrival read from future PCM');
    path.firstAppliedArrivalFrame??=frame;
    path.lastAppliedArrivalFrame=frame;
    path.emissionCursorFirst??=cursor;
    path.emissionCursorLast=cursor;
    path.minimumDelayFrames=Math.min(path.minimumDelayFrames,delay);
    path.maximumDelayFrames=Math.max(path.maximumDelayFrames,field?frame-field.firstTap:delay);
    path.minimumPan=Math.min(path.minimumPan,slot.pan);
    path.maximumPan=Math.max(path.maximumPan,slot.pan);
    path.nonzeroFrames++;
    if(!releasing)path.presentFrames++;
    else path.releasingFrames++;
    path.sumSquares+=left*left+right*right;
    path.peak=Math.max(path.peak,Math.abs(left),Math.abs(right));
  }

  addTerm(left,right,group) {
    const sums=this.sums;
    // Preserve the renderer's original addition order for each internal
    // ablation. Never subtract already-rounded audio or adjust its level.
    sums[0]+=left;sums[1]+=right;
    if(group!==0){sums[2]+=left;sums[3]+=right;}
    if(group!==1){sums[4]+=left;sums[5]+=right;}
    if(group!==2){sums[6]+=left;sums[7]+=right;}
    if(group===-1){sums[8]+=left;sums[9]+=right;}
    else if(group>=0){this.pressures[group*2]+=left;this.pressures[group*2+1]+=right;}
  }

  late(left,right,frame) {
    if(frame%vehicleBlockFrames===0)this.downstream?.late?.(left,right,frame);
    if(this.sampleStride!==1)return;
    if(!this.activePaths)this.beginBlock(frame);
    this.addTerm(left,right,-1);
  }

  output(frame,gain,master,limiter,localLeft,localRight) {
    if(frame%vehicleBlockFrames===0)this.downstream?.output(frame,gain,master,limiter,localLeft,localRight);
    if(this.sampleStride!==1)return;
    if(!this.activePaths)this.beginBlock(frame);
    const i=this.frameCount++,sums=this.sums;
    if(frame!==this.firstFrame+i||i>=vehicleBlockFrames)throw Error('Applied arrival witness frame discontinuity');
    this.limitedFrames+=Number(limiter!==1);
    const stereo=this.outputStereo;
    outputSample(sums[0]+localLeft,sums[1]+localRight,gain,master,stereo);
    const left=stereo[0],right=stereo[1];
    this.packetSamples[2*i]=left;this.packetSamples[2*i+1]=right;
    const scale=gain*master*limiter;
    for(let group=0;group<groups.length;group++){
      const l=this.pressures[group*2]*scale,r=this.pressures[group*2+1]*scale;
      this.pressureEnergy[group]+=l*l+r*r;
      this.pressurePeak[group]=Math.max(this.pressurePeak[group],Math.abs(l),Math.abs(r));
    }
    for(let i=0;i<4;i++){
      const offset=2*(i+1);
      outputSample(sums[offset]+localLeft,sums[offset+1]+localRight,gain,master,stereo);
      const l=stereo[0],r=stereo[1];
      this.ablationChanged[i]+=Number(l!==left||r!==right);
      this.ablationEnergy[i]+=(left-l)**2+(right-r)**2;
    }
    sums.fill(0);
    this.pressures.fill(0);
  }

  record(packet) {
    if(this.rows.length>=this.maximumBlocks){this.omittedBlocks++;return null;}
    const block=packet.readUInt32LE(4);
    if(this.frameCount!==vehicleBlockFrames||this.firstFrame!==block*vehicleBlockFrames)
      throw Error('Applied arrival witness did not cover its full PCM packet');
    let pcmMismatchedFrames=0;
    for(let i=0;i<vehicleBlockFrames;i++)
      pcmMismatchedFrames+=Number(!Object.is(packet.readFloatLE(16+i*8),this.packetSamples[2*i])||
        !Object.is(packet.readFloatLE(20+i*8),this.packetSamples[2*i+1]));
    const stereoRms=sum=>Math.sqrt(sum/(2*vehicleBlockFrames));
    const paths=[];
    for(const path of this.activePaths.values()){
      if(!path.nonzeroFrames)continue;
      const {sumSquares,...evidence}=path;
      paths.push({...evidence,rmsBeforeOutputGain:stereoRms(sumSquares)});
    }
    const pressure=Object.fromEntries(groups.map((group,i)=>[group,{rms:stereoRms(this.pressureEnergy[i]),peak:this.pressurePeak[i]}]));
    const ablation=Object.fromEntries([...groups,'target'].map((group,i)=>[group,
      {changedFrames:this.ablationChanged[i],rmsDelta:stereoRms(this.ablationEnergy[i])}]));
    const row={block,frame:this.firstFrame,checkedFrames:vehicleBlockFrames,pcmMismatchedFrames,
      pcmSHA256:createHash('sha256').update(packet.subarray(16)).digest('hex'),limitedFrames:this.limitedFrames,paths,pressure,ablation};
    this.rows.push(row);
    this.activePaths=null;
    this.frameCount=0;
    return row;
  }

  summary() {
    return {schema:1,vehicleId:this.vehicleId,maximumBlocks:this.maximumBlocks,blocks:this.rows.length,
      omittedBlocks:this.omittedBlocks,sampleRate:vehicleSampleRate,
      pcmMismatchedFrames:this.rows.reduce((n,row)=>n+row.pcmMismatchedFrames,0),rows:this.rows};
  }
}
