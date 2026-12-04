const identity=v=>v.id+'/'+v.generation+'/'+v.model+'/'+v.context;

export class PendingOperating10 {
 constructor(session,record){this.session=session;this.record=record;this.pending=new Map();}
 pose(frame){
  this.frame=frame;
  this.current=new Set(frame?.listener.valid&&!frame.listener.paused?
   frame.vehicles.filter(v=>v.valid&&v.model===0xf9300cc5).map(identity):[]);
  for(const [key,item] of this.pending)if(!this.current.has(key)){
   this.record?.('withdrawn',item.batch,item.batch.samples[0]);this.pending.delete(key);
  }
 }
 offer({batch,hostWriteBeforeQpc}){
  if(batch?.session!==this.session||!Number.isSafeInteger(batch.sequence)||
     !Array.isArray(batch.samples)||!batch.samples.length||batch.samples.length>2)return;
  for(const sample of batch.samples){
   if(!sample)continue;
   this.record?.('offered',batch,sample);
   const key=identity(sample),prior=this.pending.get(key);
   if(!this.current?.has(key)||!Number.isSafeInteger(batch.poseSequence)||batch.poseSequence>this.frame.listener.sequence||
      !Number.isSafeInteger(sample.observedQpc)||!Number.isSafeInteger(sample.expiresQpc)||
      sample.expiresQpc<=hostWriteBeforeQpc||prior&&(prior.batch.sequence>=batch.sequence||prior.batch.samples[0].observedQpc>=sample.observedQpc)){
    this.record?.('rejected',batch,sample);continue;
   }
   if(prior)this.record?.(prior.batch.samples[0].expiresQpc<=hostWriteBeforeQpc?'expired':'superseded',prior.batch,prior.batch.samples[0]);
   this.pending.set(key,{batch:{...batch,samples:[sample]},hostWriteBeforeQpc});
   this.record?.('pending',batch,sample);
  }
 }
 take(nowQpc){
  const ready=[];
  for(const item of this.pending.values()){
   if(item.batch.samples[0].expiresQpc>Math.max(nowQpc,item.hostWriteBeforeQpc))ready.push(item);
   else this.record?.('expired',item.batch,item.batch.samples[0]);
  }
  this.pending.clear();
  return ready.sort((a,b)=>a.batch.sequence-b.batch.sequence);
 }
}

// Coordinates stay in the original host QPC domain. Only already received
// knots for a current spatial acquisition can drive a new dry block.
export class OperatingControls10 {
 constructor(session){this.session=session;this.scopes=new Map();this.accepted=0;this.used=0;this.fallbacks=0;}
 pose(snapshot){
  const next=new Map();
  if(snapshot?.frame.listener.valid&&!snapshot.frame.listener.paused)
   for(const v of snapshot.frame.vehicles)if(v.valid&&v.model===0xf9300cc5){
    const key=identity(v),prior=this.scopes.get(key);
    next.set(key,prior?.acquisition===v.acquisition01?prior:{acquisition:v.acquisition01,knots:[],
     firstPose:snapshot.frame.listener.sequence,firstTicks:v.observationTicks});
   }
  this.scopes=next;this.parent=snapshot;
 }
 accept(batch,nowQpc){
  const parent=this.parent;
  if(batch?.session!==this.session||!parent||!Number.isSafeInteger(batch.poseSequence)||batch.poseSequence>parent.frame.listener.sequence||
      !Number.isSafeInteger(batch.sequence)||batch.sequence<=0||
      batch.clockFrequency!==parent.frame.listener.clockFrequency||!Array.isArray(batch.samples)||
      !batch.samples.length||batch.samples.length>2||!Number.isSafeInteger(nowQpc))return false;
  const applicable=[];
  for(const s of batch.samples){
   if(!s)return false;
   const scope=this.scopes.get(identity(s)),v=parent.vehiclesById?.get(s.id),previous=scope?.knots.at(-1);
   if(!scope||!v?.valid||scope.acquisition!==v.acquisition01||batch.poseSequence<scope.firstPose||applicable.some(x=>x[0]===scope)||
      ![s.beforeQpc,s.afterQpc,s.observedQpc,s.expiresQpc].every(Number.isSafeInteger)||
      s.beforeQpc<scope.firstTicks||s.afterQpc<s.beforeQpc||s.afterQpc-s.beforeQpc>batch.clockFrequency/100||
      s.observedQpc!==s.beforeQpc+Math.floor((s.afterQpc-s.beforeQpc)/2)||s.expiresQpc<=s.observedQpc||
      s.expiresQpc-s.observedQpc>batch.clockFrequency/4||nowQpc>=s.expiresQpc||s.afterQpc>nowQpc||
      previous&&(s.observedQpc<=previous.observedQpc||batch.sequence<=previous.sequence)||
      !Number.isFinite(s.operatingPoint)||s.operatingPoint<0||s.operatingPoint>1||typeof s.running!=='boolean')return false;
   applicable.push([scope,s]);
  }
  for(const [scope,s] of applicable){
   scope.knots.push({...s,sequence:batch.sequence,poseSequence:batch.poseSequence});
   if(scope.knots.length>32)scope.knots.shift();
  }
  this.accepted+=applicable.length;return true;
 }
 select(v,emissionQpc,nowQpc,frequency){
  const scope=this.scopes.get(identity(v));
  if(!scope||scope.acquisition!==v.acquisition01||!Number.isSafeInteger(emissionQpc)||!Number.isSafeInteger(nowQpc))return null;
  let right=null;
  for(let i=scope.knots.length-1;i>=0;i--){
   const left=scope.knots[i];
   if(left.afterQpc>nowQpc||left.expiresQpc<=Math.max(emissionQpc,nowQpc))continue;
   if(left.observedQpc>emissionQpc){right=left;continue;}
   if(left.observedQpc===emissionQpc)right=null;
   if(right&&right.observedQpc-left.observedQpc>frequency/4)return null;
   const mix=right?(emissionQpc-left.observedQpc)/(right.observedQpc-left.observedQpc):0;
   return {operatingPoint:left.operatingPoint+(right?(right.operatingPoint-left.operatingPoint)*mix:0),
    running:left.running,lift:!!right&&right.operatingPoint<left.operatingPoint-.002,
    left,right,mix,observedQpc:left.observedQpc,expiresQpc:Math.min(left.expiresQpc,right?.expiresQpc??Infinity)};
  }
  return null;
 }
}
