import {finiteEdgeMaximumTaps01} from '../engine/finite-edge01.mjs';

const sampleRate=48000, blockFrames=512;
// Shared received-band approximation for both authored takes. The four
// nonnegative one-pole kernels have unity total mass, so source peak bounds
// remain valid. Every direct, reflected and edge read uses this same history.
const pole=1-Math.exp(-2*Math.PI*2300/sampleRate);
const names=['direct','specular','diffracted'];

export function createFiniteEdgeHistory01(frames) {
  return {pcm:new Float32Array(frames),poles:new Float64Array(4),generation:0,firstPressureFrame:Infinity};
}

export function writeFiniteEdgeHistory01(history,at,sample,generation,frame) {
  if(history.generation!==generation){
    history.generation=generation;
    history.firstPressureFrame=Infinity;
    history.poles.fill(0);
  }
  for(let i=0;i<4;i++){
    history.poles[i]+=pole*(sample-history.poles[i]);
    sample=history.poles[i];
  }
  history.pcm[at]=sample;
  if(history.firstPressureFrame===Infinity&&history.pcm[at]!==0)history.firstPressureFrame=frame;
}

export function prepareFiniteEdgeMix01(previous,path,frame,fresh) {
  const config=path.finiteEdge01;
  if(!config||typeof config.key!=='string'||config.components?.length!==3||
    config.components[0].length>1||config.components[1].length>1||config.components[2].length>finiteEdgeMaximumTaps01)
    throw Error('Bounded finite-edge field controls required');
  const same=!fresh&&previous?.key===config.key&&previous.generation===path.generation&&previous.frame+blockFrames===frame;
  const before=same?previous.target:config.components;
  let minimumDelayFrames=Infinity;
  const blends=config.components.map((part,k)=>{
    const older=before[k],table=[];
    for(let i=0;i<Math.max(older.length,part.length);i++){
      const old=older[i],next=part[i];
      const a=old??next,b=next??old;
      if(![a,b].every(t=>Number.isFinite(t.delay)&&t.delay>=0&&t.delay<=2&&
        Number.isFinite(t.left)&&Number.isFinite(t.right)&&Math.abs(t.left)<=1&&Math.abs(t.right)<=1))
        throw Error('Invalid finite-edge read');
      if(!(old?.left||old?.right||next?.left||next?.right))continue;
      const startDelay=a.delay*sampleRate,change=(b.delay-a.delay)*sampleRate;
      // Use the mixer's actual rounded delay expression at both ends.
      // Every interpolated tap is at least this old within the block.
      minimumDelayFrames=Math.min(minimumDelayFrames,startDelay,startDelay+change);
      table.push(startDelay,change,
        old?.left??0,(next?.left??0)-(old?.left??0),old?.right??0,(next?.right??0)-(old?.right??0));
    }
    return Float64Array.from(table);
  });
  return {frame,generation:path.generation,minimumDelayFrames,previousBound:same?previous.bound:path.bands[0],bound:path.bands[0],
    key:config.key,target:config.components,evidence:config.evidence,blends,
    left:0,right:0,firstTap:Infinity,lastTap:-1,componentLeft:new Float64Array(3),componentRight:new Float64Array(3),
    diagnostics:null};
}

export function beginFiniteEdgeBlock01(field) {
  field.diagnostics=names.map(kind=>({kind,energy:0,nonzeroFrames:0,firstLeft:0,firstRight:0,peak:0}));
}

export function finishFiniteEdgeBlock01(slot,frames) {
  const field=slot.finiteEdgeMix01;
  if(!field?.diagnostics)return null;
  const components=field.diagnostics.map(({energy,...data})=>({...data,rms:Math.sqrt(energy/(2*frames))}));
  field.diagnostics=null;
  return {id:slot.id,sourceId:slot.source.id,generation:slot.generation,...field.evidence,components};
}

export function stepFiniteEdgeMix01(slot,frame,witness) {
  const field=slot.finiteEdgeMix01,source=slot.source,history=source.finiteEdgeHistory01;
  const maxFrame=slot.inFlight?.lastEmissionFrame??frame;
  if(witness){field.firstTap=Infinity;field.lastTap=-1;}
  // With no eligible pressure in this generation every causal read is zero.
  // Older in-flight generations still use the stamped history below.
  const latestEligible=Math.min(maxFrame,Math.ceil(frame-field.minimumDelayFrames));
  if(history.generation===slot.generation&&history.firstPressureFrame>latestEligible){
    field.left=0;field.right=0;
    if(field.diagnostics||witness){field.componentLeft.fill(0);field.componentRight.fill(0);}
    return;
  }
  const pcm=history.pcm,f=Math.min(1,(frame-field.frame+1)/blockFrames);
  let left=0,right=0;
  for(let branch=0;branch<3;branch++){
    const table=field.blends[branch];
    let l=0,r=0;
    for(let i=0;i<table.length;i+=6){
      const cursor=frame-(table[i]+f*table[i+1]),k=Math.floor(cursor);
      if(k<0||k>maxFrame)continue;
      const u=cursor-k,a=k%pcm.length,b=a+1===pcm.length?0:a+1;
      const goodA=source.frames[a]===k&&source.generations[a]===slot.generation;
      const goodB=u!==0&&k<maxFrame&&source.frames[b]===k+1&&source.generations[b]===slot.generation;
      const first=goodA?(1-u)*pcm[a]:0,last=goodB?u*pcm[b]:0;
      const sample=first+last;
      const wL=table[i+2]+f*table[i+3],wR=table[i+4]+f*table[i+5];
      l+=sample*wL;r+=sample*wR;
      if(witness&&(wL!==0||wR!==0)){
        if(first){field.firstTap=Math.min(field.firstTap,k);field.lastTap=Math.max(field.lastTap,k);}
        if(last){field.firstTap=Math.min(field.firstTap,k+1);field.lastTap=Math.max(field.lastTap,k+1);}
      }
    }
    l*=source.pressureGain;r*=source.pressureGain;
    left+=l;right+=r;
    if(field.diagnostics||witness){
      field.componentLeft[branch]=l;field.componentRight[branch]=r;
      const row=field.diagnostics?.[branch];
      if(row){
        row.energy+=l*l+r*r;row.peak=Math.max(row.peak,Math.abs(l),Math.abs(r));
        if(l!==0||r!==0)row.nonzeroFrames++;
        if(frame===field.frame){row.firstLeft=l;row.firstRight=r;}
      }
    }
  }
  field.left=left;field.right=right;
}
