// Offline research helper: measure signed amplitude and phase around a tracked
// order in existing PCM, and reconstruct only the selected harmonics.
// This is not a runtime engine voice, a normaliser or a stock mixer model.
export function reconstructMeasuredOrders(raw, {
 sampleRate: rate, referenceFrequencyHz, orderRatio=1, leadFrames=0, orders=[1], periods=6
}={}) {
 if (!(raw instanceof Float32Array) || raw.length<2 || raw.length>4_000_000 ||
     !Number.isInteger(rate) || rate<8000 || rate>192000 ||
     typeof referenceFrequencyHz!=='function' || !Number.isFinite(orderRatio) || orderRatio<=0 ||
     !Number.isSafeInteger(leadFrames) || leadFrames<0 || leadFrames>raw.length ||
     !Array.isArray(orders) || orders.length<1 || orders.length>8 ||
     new Set(orders).size!==orders.length ||
     orders.some(o=>!Number.isInteger(o)||o<1||o>32) ||
     !Number.isFinite(periods) || periods<2 || periods>16) {
  throw new RangeError('Bounded offline order-analysis inputs required');
 }
 const maxOrder=Math.max(...orders);
 const frequencyAt=i=>{
  const hz=referenceFrequencyHz(Math.max(0,i-leadFrames)/rate);
  if(!Number.isFinite(hz)||orderRatio*hz<10||orderRatio*hz*maxOrder>=rate/2) throw new RangeError('Order frequency outside analysis band');
  return hz;
 };
 if(raw.some(x=>!Number.isFinite(x))) throw new RangeError('Finite signed input required');
 const n=raw.length,two=Math.PI*2;
 const phase=new Float64Array(n),out=new Float32Array(n);
 for(let i=1;i<n;i++)phase[i]=phase[i-1]+two*orderRatio*frequencyAt(i)/rate;
 for(const order of orders){
  const re=new Float64Array(n),im=new Float64Array(n);
  for(let i=0;i<n;i++){re[i]=Math.cos(order*phase[i]);im[i]=Math.sin(order*phase[i]);}
  let prevA=0,prevB=0;
  for(let center=0;center<n+128;center+=128){
   const start=Math.max(0,Math.min(n-1,center));
   const radius=Math.round(periods*.5*rate/(orderRatio*frequencyAt(start)));
   let r=0,h=0,s=0;
   for(let j=Math.max(0,start-radius);j<Math.min(n,start+radius);j++){
    const w=.5+.5*Math.cos(Math.PI*(j-start)/radius);
    r+=raw[j]*re[j]*w;h+=raw[j]*im[j]*w;s+=w;
   }
   const a=2*r/s,b=2*h/s;
   if(center)for(let j=center-128;j<Math.min(center,n);j++){
    const u=(j-center+128)/128;
    out[j]+=re[j]*(prevA+(a-prevA)*u)+im[j]*(prevB+(b-prevB)*u);
   }
   prevA=a;prevB=b;
  }
 }
 return out;
}
