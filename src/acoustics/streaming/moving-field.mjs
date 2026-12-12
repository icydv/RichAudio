import {ArrivalHistory} from './arrival-history.mjs';
import {inBox} from '../research/local-geometry.mjs';

const finite=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);

// Offline field owner. Selection and visibility run on the producer, never in
// the device callback. Loss retires this instance including all pending sound.
export class MovingField {
  constructor({bank,generation,instance,gains,search={}}) {
    if (!bank.ready || !Number.isSafeInteger(generation)||generation<1||
        typeof instance!=='string'||!instance.length) throw new Error('explicit prepared owner');
    this.bank=bank;
    this.generation=generation;
    this.instance=instance;
    this.gains=gains.slice();
    this.search={...search};
    this.history=new ArrivalHistory(gains);
    this.retired=false;
    this.frame=0;
    this.last=null;
  }

  withdraw() {
    this.retired=true;
    this.history.clear();
    this.last=null;
    return null;
  }

  accepts(s,now) {
    if (this.retired||!s||s.enabled!==true||s.owns!==true||s.driver!==true||
        this.generation!==s.generation||this.instance!==s.instance||
        !Number.isSafeInteger(s.observation)||s.observation<0||
        ![now,s.observedAt,s.validUntil,s.geometryUntil].every(Number.isFinite)||
        now<s.observedAt||now-s.observedAt>105||s.validUntil-s.observedAt>250.00001||
        Math.min(s.validUntil,s.geometryUntil)<=now||
        !Array.isArray(s.sources)||s.sources.length!==this.gains.length||
        !finite(s.listener?.position)||!s.sources.every(a=>finite(a?.position))) return false;
    const positions=[s.listener.position,...s.sources.map(a=>a.position)];
    if (!positions.every(p=>inBox(p,this.bank.field.tile.bounds))) return false;
    if (!this.last) return true;
    const dt=s.observedAt-this.last.observedAt;
    return s.observation>this.last.observation&&dt>0&&dt<=120&&
      positions.every((p,i)=>distance(p,this.last.positions[i])<=1.2+dt*.10);
  }

  render(s,now,dry) {
    if (!this.accepts(s,now)) return this.withdraw();
    try {
      const results=s.sources.map(a=>this.bank.query(a,s.listener,this.frame/48000,this.search));
      const stems=this.history.next(dry,results.map(r=>r.paths),Math.min(s.validUntil,s.geometryUntil));
      if (stems&&stems.deadline<=now) return this.withdraw();
      this.last={observedAt:s.observedAt,observation:s.observation,
        positions:[s.listener.position.slice(),...s.sources.map(a=>a.position.slice())]};
      const frame=this.frame;
      this.frame+=512;
      return {stems,results,frame};
    } catch (error) {
      this.withdraw();
      throw error;
    }
  }
}
