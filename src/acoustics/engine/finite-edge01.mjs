// First-order finite rigid right-angle edge. Pressure convention delta(t-r/c)/r.
// Svensson, Fred & Vanderkooy (1999), DOI 10.1121/1.428071, finite line-source integral.
const exterior=1.5*Math.PI, nu=2/3, tau=2*Math.PI;
export const finiteEdgeMaximumTaps01=225;
const stepSeconds=6/48000, gauss=1/Math.sqrt(3), zoneEpsilon=1e-12;
const angle=(x,y)=>{const a=Math.atan2(y,x);return a<0?a+tau:a;};
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const point=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);

export function finiteRigidEdgeImpulse01({source,receiver,length,soundSpeed,right=null}, {withEdge=true}={}) {
  if(!point(source)||!point(receiver)||(right!==null&&!point(right))||
      !(length>0&&length<=12)||!(soundSpeed>=100&&soundSpeed<=600))return null;
  const rs=Math.hypot(source[0],source[1]), rr=Math.hypot(receiver[0],receiver[1]);
  if(rs<.4||rr<.4)return null;
  const sAngle=angle(source[0],source[1]),rAngle=angle(receiver[0],receiver[1]);
  if(!(sAngle>0&&sAngle<exterior&&rAngle>0&&rAngle<exterior))return null;

  const zs=source[2],zr=receiver[2],dz=zr-zs;
  const apex=(rr*zs+rs*zr)/(rs+rr),closest=clamp(apex,0,length);
  const distanceAt=z=>Math.hypot(rs,z-zs)+Math.hypot(rr,z-zr);
  const min=distanceAt(closest),max=Math.max(distanceAt(0),distanceAt(length));
  const info={sourceAngle:sAngle,receiverAngle:rAngle,apex,closest,firstDelay:min/soundSpeed,lastDelay:max/soundSpeed,
    directBoundary:Math.abs(Math.abs(sAngle-rAngle)-Math.PI)<=zoneEpsilon};
  if(!withEdge)return {...info,taps:[]};
  const cells=Math.max(1,Math.ceil((max-min)/(soundSpeed*stepSeconds)));
  if(cells+1>finiteEdgeMaximumTaps01||max/soundSpeed>2)return null;
  const step=(max-min)/cells;
  const taps=Array.from({length:cells+1},(_,i)=>({delay:(min+i*step)/soundSpeed,pressure:0,left:0,right:0}));
  const uAt=z=>Math.asinh((z-zs)/rs)+Math.asinh((z-zr)/rr);
  const a=uAt(0),b=uAt(length),branch=[];
  if(a<0)branch.push({sign:-1,from:Math.max(0,-b),to:-a});
  if(b>0)branch.push({sign:1,from:Math.max(0,a),to:b});
  const base2=(rs+rr)**2+dz*dz,base=Math.sqrt(base2),twoproduct=2*Math.sqrt(rs*rr);
  const directionTerms=[Math.PI+sAngle+rAngle,Math.PI+sAngle-rAngle,Math.PI-sAngle+rAngle,Math.PI-sAngle-rAngle]
    .map(phi=>Math.atan2(Math.sin(nu*phi),Math.cos(nu*phi)))
    .filter(phi=>Math.abs(phi)>zoneEpsilon&&Math.PI-Math.abs(phi)>zoneEpsilon)
    .map(phi=>({scale:-Math.sign(phi)/tau,tan:Math.abs(Math.tan(phi/2))}));
  // In u(z)=asinh((z-zs)/rs)+asinh((z-zr)/rr), dz/(m*l)=du/L.
  // atan2(tanh(nu*u/2),abs(tan(phi/2))) integrates the singular angular term
  // as a bounded signed measure. At exactly phi=0 use its symmetric limit.
  for(const {sign,from,to} of branch){
    const xs=Math.tanh(nu*from/2),xe=Math.tanh(nu*to/2);
    let x0=xs;
    for(let i=0;i<cells;i++){
      const d0=min+i*step,d1=i+1===cells?max:d0+step;
      const u1=2*Math.asinh(Math.sqrt(Math.max(0,(d1-base)*(d1+base)))/twoproduct);
      const x1=clamp(Math.tanh(nu*u1/2),xs,xe);
      if(x1>x0)for(const term of directionTerms){
        const h0=Math.atan2(x0,term.tan),h1=Math.atan2(x1,term.tan);
        const radius=(h1-h0)/2,center=(h1+h0)/2;
        if(!(radius>0))continue;
        // Two nodes per short delay cell, deposited linearly to the two
        // endpoints. The signed pressure and first delay moment are retained.
        for(const offset of [-gauss,gauss]){
          const x=clamp(term.tan*Math.tan(center+radius*offset),x0,x1);
          const u=sign*2*Math.atanh(x)/nu,v=twoproduct*Math.sinh(u/2);
          const d=Math.sqrt(base2+v*v),p=term.scale*radius/d;
          const t=clamp((d-d0)/step,0,1);
          let pan=0;
          if(right){
            const horizontal2=(rs+rr)**2+v*v;
            const plus=rs+rr*Math.cosh(u),minus=rr*Math.sinh(u);
            const z=clamp(zs+rs*(plus*dz+minus*d)/horizontal2,0,length);
            pan=clamp((-receiver[0]*right[0]-receiver[1]*right[1]+(z-zr)*right[2])/Math.hypot(rr,z-zr),-1,1);
          }
          const l=p*Math.sqrt((1-pan)/2),r=p*Math.sqrt((1+pan)/2);
          taps[i].pressure+=(1-t)*p;taps[i+1].pressure+=t*p;
          taps[i].left+=(1-t)*l;taps[i+1].left+=t*l;
          taps[i].right+=(1-t)*r;taps[i+1].right+=t*r;
        }
      }
      x0=x1;
    }
  }
  return {...info,taps};
}
