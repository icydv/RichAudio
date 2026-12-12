import {cross,sub,dot,length,scale,unit,inBox} from '../research/local-geometry.mjs';
import {finiteArrival,triangleSupport} from '../engine/finite-arrivals.mjs';

// Preparation builds overlapping candidate lists. The visibility index always
// contains the entire resident hull, including ineligible reflectors.
const step=16, stride=16;
const key=(x,y)=>x+':'+y;

function finiteContact(planes,i,x,y,z) {
  const p=planes;
  const a=x*p[i+4]+y*p[i+5]+z*p[i+6]+p[i+7];
  if (a < -1e-8 || a > 1+1e-8) return false;
  const b=x*p[i+8]+y*p[i+9]+z*p[i+10]+p[i+11];
  return b>=-1e-8 && a+b<=1+1e-8;
}

function nominate(planes,indices,x,y,z) {
  const scored=[];
  for (const k of indices) {
    const i=k*stride;
    const d=(x-planes[i+12])**2+(y-planes[i+13])**2+(z-planes[i+14])**2;
    const area=planes[i+15];
    const gap=Math.abs(x*planes[i]+y*planes[i+1]+z*planes[i+2]+planes[i+3]);
    const score=area/((d+area*.25+2)*(gap+3));
    scored.push({k,score});
  }
  scored.sort((a,b)=>b.score-a.score||a.k-b.k);
  return scored;
}

// A valid sequence must first intersect its final finite face when unfolded.
// This broad phase only removes impossible images. Surviving paths still go
// through the per-leg solver, including all competing and unknown triangles.
function possibleSequence(p,source,ear,sound,limit,a,b,c) {
  let x=source[0],y=source[1],z=source[2],i;
  const n=c===null?2:3;
  for (let j=0;j<n;j++) {
    i=(j===0?a:j===1?b:c)*stride;
    const d=2*(x*p[i]+y*p[i+1]+z*p[i+2]+p[i+3]);
    x-=d*p[i];y-=d*p[i+1];z-=d*p[i+2];
  }
  const l=ear.position,v=ear.velocity;
  x-=l[0];y-=l[1];z-=l[2];
  const b0=x*v[0]+y*v[1]+z*v[2];
  const dt=(Math.sqrt(b0*b0+sound*(x*x+y*y+z*z))-b0)/sound;
  if (dt>limit+1e-8) return false;
  const rx=l[0]+dt*v[0],ry=l[1]+dt*v[1],rz=l[2]+dt*v[2];
  x-=dt*v[0];y-=dt*v[1];z-=dt*v[2];
  const den=x*p[i]+y*p[i+1]+z*p[i+2];
  if (Math.abs(den)<1e-7) return true;
  const t=-(rx*p[i]+ry*p[i+1]+rz*p[i+2]+p[i+3])/den;
  return t>=0&&t<=1&&finiteContact(p,i,rx+t*x,ry+t*y,rz+t*z);
}

export class ReflectorWorksets {
  constructor(field,vertices,{minimumArea=.2,maxFaces=250000,maxReferences=12000000}={}) {
    if (!(vertices instanceof Float64Array)||field.materials.length*9!==vertices.length ||
        !(minimumArea>=0) || !(maxFaces>=1&&maxFaces<=1000000) || !(maxReferences>=1&&maxReferences<=30000000))
      throw new Error('bounded reflector inventory');
    this.field=field;
    this.vertices=vertices;
    this.minimumArea=minimumArea;
    this.maxFaces=maxFaces;
    this.maxReferences=maxReferences;
    this.cells=new Map();
    this.faces=new Map();
    this.ready=false;
  }

  face(k) {
    let f=this.faces.get(k);
    if (!f) {
      const id=this.ids[k];
      const points=[0,3,6].map(j=>Array.from(this.vertices.subarray(id*9+j,id*9+j+3)));
      f=triangleSupport(id,points);
      this.faces.set(k,f);
    }
    return f;
  }

  prepare() {
    if (this.planes) throw new Error('prepare each generation once');
    const hull=this.field.tile.bounds;
    const maxLength=this.field.config.maxDelay*343;
    // Every bounce lies inside the sphere about the source/receiver midpoint
    // of radius half the path length. Account for receiver travel during flight.
    const margin=maxLength*(1+100/343)*.5;
    const ox=Math.floor(hull.min[0]/step), oy=Math.floor(hull.min[1]/step);
    const ex=Math.floor(hull.max[0]/step), ey=Math.floor(hull.max[1]/step);
    if ((ex-ox+1)*(ey-oy+1)>4096) throw new Error('workset cell limit');
    for (let x=ox;x<=ex;x++) for (let y=oy;y<=ey;y++)
      this.cells.set(key(x,y),{x,y,indices:[]});
    const ids=this.ids=new Uint32Array(Math.min(this.maxFaces,this.field.materials.length));
    const p=this.planes=new Float64Array(ids.length*stride);
    let faces=0,belowArea=0,unassigned=0,references=0;
    for (let id=0;id<this.field.materials.length;id++) {
      const material=this.field.materials[id];
      if (!material || !material.reflection.some(x=>x>0)) {unassigned++;continue;}
      const pts=[0,3,6].map(j=>Array.from(this.vertices.subarray(id*9+j,id*9+j+3)));
      const [a,b,c]=pts, ab=sub(b,a), ac=sub(c,a), normal=cross(ab,ac);
      const area=.5*length(normal);
      if (area<this.minimumArea || area<1e-8) {belowArea++;continue;}
      if (faces>=ids.length) throw new Error('reflector count limit');
      const n=unit(normal), u=scale(cross(ac,n),.5/area), v=scale(cross(n,ab),.5/area);
      const i=stride*faces;
      p.set([...n,-dot(n,a),...u,-dot(u,a),...v,-dot(v,a),
        ...a.map((value,j)=>(value+b[j]+c[j])/3),area],i);
      ids[faces]=id;
      const x0=Math.max(ox,Math.floor((Math.min(a[0],b[0],c[0])-margin)/step));
      const x1=Math.min(ex,Math.floor((Math.max(a[0],b[0],c[0])+margin)/step));
      const y0=Math.max(oy,Math.floor((Math.min(a[1],b[1],c[1])-margin)/step));
      const y1=Math.min(ey,Math.floor((Math.max(a[1],b[1],c[1])+margin)/step));
      for (let x=x0;x<=x1;x++) for (let y=y0;y<=y1;y++) {
        if (++references>this.maxReferences) throw new Error('workset reference limit');
        this.cells.get(key(x,y)).indices.push(faces);
      }
      faces++;
    }
    let maximum=0;
    for (const cell of this.cells.values()) {
      maximum=Math.max(maximum,cell.indices.length);
      cell.indices=Uint32Array.from(cell.indices);
    }
    this.ready=true;
    return {faces,references,maximum,unassigned,belowArea,cells:this.cells.size,
      typedBytes:p.byteLength+ids.byteLength+references*4};
  }

  // Worker preparation for the second and third order search. Reserve planes
  // in each orientation, including lateral faces among large ground triangles.
  prepareOrders(z) {
    if (!this.ready || !Number.isFinite(z)) throw new Error('prepared geometry required');
    const p=this.planes;
    for (const cell of this.cells.values()) {
      const choices=new Set();
      for (const [a,b] of [[.5,.5],[0,0],[1,0],[0,1],[1,1]]) {
        const ranked=nominate(p,cell.indices,(cell.x+a)*step,(cell.y+b)*step,z);
        const bins=[0,0,0];
        for (const {k} of ranked) {
          const i=k*stride;
          const j=Math.abs(p[i+2])>.75?0:Math.abs(p[i])>.7?1:2;
          if (bins[j]<10) {choices.add(k);bins[j]++;}
          if (bins[0]+bins[1]+bins[2]===30) break;
        }
      }
      cell.prominent=Array.from(choices);
    }
  }

  query(source,ear,emission,{order=3,pairLimit=14,tripleLimit=6,maximum=24}={}) {
    if (!this.ready) throw new Error('unprepared generation');
    if (![order,pairLimit,tripleLimit,maximum].every(Number.isInteger) ||
        order<0||order>3||pairLimit<0||pairLimit>24||tripleLimit<0||tripleLimit>8||
        maximum<1||maximum>64) throw new Error('reflection search budget');
    const a=source.position,b=ear.position,v=ear.velocity;
    const paths=[], refused={};
    const stats={paths,refused,tests:0,proposals:0,earlyRejected:0,capacity:0};
    if (!inBox(a,this.field.tile.bounds)||!inBox(b,this.field.tile.bounds)) {
      refused.outside=1;
      return stats;
    }
    const x=(a[0]+b[0])/2,y=(a[1]+b[1])/2,z=(a[2]+b[2])/2;
    const cellKey=key(Math.floor(x/step),Math.floor(y/step)),cell=this.cells.get(cellKey);
    stats.cell=cellKey;
    const seen=new Set(),singles=[];
    const consider=faces=>{
      stats.proposals++;
      const candidate=finiteArrival(this.field,source,ear,faces,emission);
      stats.tests+=candidate.surfaceTests??0;
      if (candidate.status!=='renderable') {
        if (!faces.length) stats.direct=candidate;
        refused[candidate.status]=(refused[candidate.status]??0)+1;
        return;
      }
      if (seen.has(candidate.id)) return;
      seen.add(candidate.id);
      paths.push(candidate);
    };
    consider([]);
    if (!order) return stats;
    const p=this.planes, limit=this.field.config.maxDelay;
    const sound=343*343-dot(v,v);
    const sx=a[0],sy=a[1],sz=a[2],lx=b[0],ly=b[1],lz=b[2];
    const vx=v[0],vy=v[1],vz=v[2];
    // Exact image and finite barycentric rejection before the full path solver.
    for (let j=0;j<cell.indices.length;j++) {
      const k=cell.indices[j],i=k*stride;
      const nx=p[i],ny=p[i+1],nz=p[i+2];
      const ds=sx*nx+sy*ny+sz*nz+p[i+3];
      const dx=sx-lx-2*nx*ds,dy=sy-ly-2*ny*ds,dz=sz-lz-2*nz*ds;
      const d=dx*vx+dy*vy+dz*vz;
      const dt=(Math.sqrt(d*d+sound*(dx*dx+dy*dy+dz*dz))-d)/sound;
      if (dt>limit) continue;
      const rx=lx+dt*vx,ry=ly+dt*vy,rz=lz+dt*vz;
      const dr=rx*nx+ry*ny+rz*nz+p[i+3];
      if (ds*dr<=1e-8) continue;
      const t=dr/(dr+ds);
      if (!finiteContact(p,i,rx+t*(dx-dt*vx),ry+t*(dy-dt*vy),rz+t*(dz-dt*vz))) continue;
      singles.push(k);
      consider([this.face(k)]);
    }
    stats.firstCandidates=singles.length;
    if (order>1&&pairLimit>0) {
      if (!cell.prominent) throw new Error('higher orders require preparation');
      const picks=nominate(p,new Set([...cell.prominent,...singles]),x,y,z);
      const selected=[],planes=new Set();
      for (const {k} of picks) {
        const f=this.face(k);
        if (planes.has(f.plane)) continue;
        selected.push(k);planes.add(f.plane);
        if (selected.length>=pairLimit) break;
      }
      const more=selected.slice(0,tripleLimit);
      const propose=(f,g,h)=>{
        if (!possibleSequence(p,a,ear,sound,limit,f,g,h)) {
          stats.earlyRejected++;
          stats.proposals++;
          return;
        }
        const seq=[this.face(f),this.face(g)];
        if (h!==null) seq.push(this.face(h));
        consider(seq);
      };
      for (const f of selected) for (const g of selected) if (f!==g) propose(f,g,null);
      if (order===3) for (const f of more) for (const g of more) if (f!==g)
        for (const h of more) if (g!==h) propose(f,g,h);
    }
    if (paths.length>maximum) {
      paths.sort((a,b)=>Number(a.order>0)-Number(b.order>0)||Math.max(...b.bands)-Math.max(...a.bands));
      stats.capacity=paths.length-maximum;
      paths.length=maximum;
    }
    return stats;
  }
}
