import {sampleRate} from '../engine/renderer.mjs';

const frames=512, length=16384, mask=length-1;
const lowPole=1-Math.exp(-2*Math.PI*400/sampleRate);
const highPole=1-Math.exp(-2*Math.PI*4000/sampleRate);
const empty=()=>new Float32Array(frames);
const clamp=x=>Math.max(0,Math.min(1,x));
const ramp=x=>x*x*(3-2*x);
const close=(a,b)=>a.order===b.order&&Math.abs(a.delay-b.delay)*sampleRate<frames*.48;
function neighbours(a,b) {
  if (!a.arrivalDirection||!b.arrivalDirection) return false;
  const p=a.arrivalDirection,q=b.arrivalDirection;
  return p[0]*q[0]+p[1]*q[1]+p[2]*q[2]>.992 && Math.abs(a.delay-b.delay)*sampleRate<70;
}

// Exact plane sequences take precedence. Across a triangulation seam permit
// a one-to-one handover to a nearby path with matching order and direction.
function successors(before,after) {
  const paired=new Int16Array(before.length).fill(-1);
  const used=new Uint8Array(after.length);
  for (let pass=0;pass<2;pass++) for (let i=0;i<before.length;i++) {
    if (paired[i]!==-1) continue;
    let best=Infinity, match=-1;
    const a=before[i];
    for (let j=0;j<after.length;j++) {
      const b=after[j];
      if (used[j] || !close(a,b) || (pass===0?a.id!==b.id:!neighbours(a,b))) continue;
      const d=Math.abs(a.delay-b.delay);
      if (d<best) {match=j;best=d;}
    }
    if (match!==-1) {paired[i]=match;used[match]=1;}
  }
  return {paired,used};
}

function checkPath(p) {
  if (!Number.isInteger(p.order)||p.order<0||p.order>3||!Number.isFinite(p.pan)||
      Math.abs(p.pan)>1||!(p.delay>=0&&p.delay*sampleRate<length-frames-2)||
      !Array.isArray(p.bands)||p.bands.length!==3||!p.bands.every(x=>Number.isFinite(x)&&Math.abs(x)<=1))
    throw new Error('invalid physical arrival');
}

// One block of lookahead is kept separate from physical travel time. The
// pending block is emitted once into signed pressure queues, never replayed
// when a reflector leaves or re-enters the workset.
export class ArrivalHistory {
  constructor(gains) {
    if (!Array.isArray(gains)||!gains.length||gains.length>2||
        !gains.every(g=>Number.isFinite(g)&&g>=0&&g<=4)) throw new Error('explicit role gains');
    this.voices=gains.map(gain=>({gain,low:empty(),mid:empty(),high:empty()}));
    this.queues=Array.from({length:4},()=>new Float64Array(2*length));
    this.deadlines=new Float64Array(length);
    this.clear();
  }
  clear() {
    for (const q of this.queues) q.fill(0);
    this.deadlines.fill(0);
    this.cursor=0;
    this.pending=false;
    for (const v of this.voices) {
      v.paths=[];v.lo=0;v.hi=0;v.linked=[];v.expiry=0;
    }
  }
  next(dry,paths,expiry=Infinity) {
    if (dry.length!==this.voices.length||paths.length!==dry.length||!(expiry>0))
      throw new Error('source inventory and validity required');
    for (let i=0;i<dry.length;i++) {
      if (dry[i].length!==frames||paths[i].length>64) throw new Error('bounded emission block required');
      for (const p of paths[i]) checkPath(p);
    }
    for (let i=0;i<this.voices.length;i++) {
      const v=this.voices[i],x=dry[i],incoming=paths[i];
      const {paired,used}=successors(v.paths,incoming);
      for (let j=0;j<v.paths.length;j++) {
        const path=v.paths[j];
        this.deposit(v,path,paired[j]<0?null:incoming[paired[j]],!v.linked[j]);
      }
      for (let j=0;j<frames;j++) {
        const a=x[j];
        if (!Number.isFinite(a)||Math.abs(a)>1) throw new Error('invalid source sample');
        v.lo+=lowPole*(a-v.lo);
        v.hi+=highPole*(a-v.hi);
        v.low[j]=v.lo;
        v.mid[j]=v.hi-v.lo;
        v.high[j]=a-v.hi;
      }
      v.paths=incoming;
      v.linked=used;
      v.expiry=expiry;
    }
    if (!this.pending) {this.pending=true;return null;}
    const result=[];
    for (const q of this.queues) {
      const offset=(this.cursor&mask)*2;
      result.push(new Float32Array(q.subarray(offset,offset+frames*2)));
      q.fill(0,offset,offset+frames*2);
    }
    let deadline=Infinity;
    // The 512-frame packet, 1056-frame prime and 480-frame callbacks meet
    // on 32-frame boundaries. For each group keep its latest permissible
    // start, computed from the original deadlines of the actual arrivals.
    const sliceStarts=new Float64Array(frames/32).fill(Infinity);
    for (let j=0;j<frames;j++) {
      const slot=(this.cursor+j)&mask;
      if (this.deadlines[slot]) {
        deadline=Math.min(deadline,this.deadlines[slot]);
        const group=j>>>5;
        sliceStarts[group]=Math.min(sliceStarts[group],this.deadlines[slot]-((j&31)+1)*1000/sampleRate);
      }
      this.deadlines[slot]=0;
    }
    result.deadline=deadline;
    result.sliceStarts=sliceStarts;
    this.cursor+=frames;
    return result;
  }

  deposit(v,a,next,opening) {
    const b=next??a;
    const q=this.queues[a.order];
    const delay=a.delay*sampleRate, slope=(b.delay-a.delay)*sampleRate/frames;
    const l0=Math.sqrt((1-a.pan)*.5),r0=Math.sqrt((1+a.pan)*.5);
    const dl=Math.sqrt((1-b.pan)*.5)-l0,dr=Math.sqrt((1+b.pan)*.5)-r0;
    const low=a.bands[0],mid=a.bands[1],high=a.bands[2];
    const db=b.bands[0]-low,dm=b.bands[1]-mid,dh=b.bands[2]-high;
    // Delay slope carries Doppler. Compensate sample density when scattering
    // pressure from the emission grid into fractional arrival frames.
    const gain=v.gain*(1+slope);
    for (let j=0;j<frames;j++) {
      const f=j/frames;
      const weight=(opening?ramp(clamp(2*f)):1)*(next?1:ramp(clamp(2*(1-f))));
      const a0=gain*weight*((low+db*f)*v.low[j]+(mid+dm*f)*v.mid[j]+(high+dh*f)*v.high[j]);
      if (!a0) continue;
      const left=a0*(l0+dl*f),right=a0*(r0+dr*f);
      const position=delay+j*(1+slope),base=Math.floor(position),u=position-base;
      const k=(this.cursor+base)&mask,h=(k+1)&mask;
      q[k*2]+=(1-u)*left;q[k*2+1]+=(1-u)*right;
      q[h*2]+=u*left;q[h*2+1]+=u*right;
      if (v.expiry!==Infinity) {
        this.deadlines[k]=Math.min(this.deadlines[k]||Infinity,v.expiry);
        if (u) this.deadlines[h]=Math.min(this.deadlines[h]||Infinity,v.expiry);
      }
    }
  }
}
