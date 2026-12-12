// Static finite triangle queries for a bounded, conditional offline model.
// Geometry that might belong to an alternate layer vetoes a clear result.
const eps = 1e-8;
const validPoint = p => Array.isArray(p) && p.length === 3 &&
  p.every(x => Number.isFinite(x) && Math.abs(x) <= 1e8);
const contains = (box, p) => p.every((x,i) => x >= box.min[i] && x <= box.max[i]);
function checkedBox(box) {
  if (!validPoint(box.min) || !validPoint(box.max) || !contains(box,box.min))
    throw new Error('finite visibility bounds');
  return {min:box.min.slice(), max:box.max.slice()};
}

function slab(minX,minY,minZ,maxX,maxY,maxZ,x,y,z,ix,iy,iz) {
  let near = 0, far = 1;
  if (ix === 0) {
    if (x < minX-eps || x > maxX+eps) return false;
  } else {
    const a = (minX-eps-x)*ix, b = (maxX+eps-x)*ix;
    near = Math.max(near, Math.min(a,b));
    far = Math.min(far, Math.max(a,b));
    if (near > far) return false;
  }
  if (iy === 0) {
    if (y < minY-eps || y > maxY+eps) return false;
  } else {
    const a = (minY-eps-y)*iy, b = (maxY+eps-y)*iy;
    near = Math.max(near, Math.min(a,b));
    far = Math.min(far, Math.max(a,b));
    if (near > far) return false;
  }
  if (iz === 0) return z >= minZ-eps && z <= maxZ+eps;
  const a = (minZ-eps-z)*iz, b = (maxZ+eps-z)*iz;
  return Math.max(near, Math.min(a,b)) <= Math.min(far, Math.max(a,b));
}

// Clip the in-plane interval in barycentric coordinates. A segment on the
// infinite plane but outside the actual triangle is not ambiguous.
function coplanar(start, end, data, o, nx, ny, nz) {
  const denom = nx*nx+ny*ny+nz*nz;
  const bary = p => {
    const x=p[0]-data[o], y=p[1]-data[o+1], z=p[2]-data[o+2];
    const px=ny*z-nz*y, py=nz*x-nx*z, pz=nx*y-ny*x;
    const a=(px*data[o+6]+py*data[o+7]+pz*data[o+8])/denom;
    const b=-(px*data[o+3]+py*data[o+4]+pz*data[o+5])/denom;
    return [a,b,1-a-b];
  };
  const a=bary(start), b=bary(end);
  let lo=0, hi=1;
  for (let k=0;k<3;k++) {
    if (a[k]<-eps && b[k]<-eps) return false;
    if (a[k]<-eps) lo=Math.max(lo,(-eps-a[k])/(b[k]-a[k]));
    if (b[k]<-eps) hi=Math.min(hi,(-eps-a[k])/(b[k]-a[k]));
  }
  return lo<=hi;
}

// Bin centroid candidates along each axis, but score the full face bounds.
// Large crossing faces can otherwise keep entire streets of small faces active.
function hierarchy(ids,data,centres) {
  const bins=12, slots=Math.max(2,2*ids.length+2);
  const boxes=new Float64Array(6*slots), ranges=new Uint32Array(2*slots);
  const faceBounds=new Float64Array(ids.length*6);
  const scratch=new Float64Array(bins*6), counts=new Uint32Array(bins);
  const leftCost=new Float64Array(bins), min=new Float64Array(3), max=new Float64Array(3);
  let last=1;
  for (let i=0;i<ids.length;i++) for (let k=0;k<3;k++) {
    const j=9*i+k,x=data[j];
    faceBounds[6*i+k]=Math.min(x,x+data[j+3],x+data[j+6]);
    faceBounds[6*i+k+3]=Math.max(x,x+data[j+3],x+data[j+6]);
  }
  function include(dst,k,src,j) {
    dst[k]=Math.min(dst[k],src[j]);dst[k+3]=Math.max(dst[k+3],src[j+3]);
    dst[k+1]=Math.min(dst[k+1],src[j+1]);dst[k+4]=Math.max(dst[k+4],src[j+4]);
    dst[k+2]=Math.min(dst[k+2],src[j+2]);dst[k+5]=Math.max(dst[k+5],src[j+5]);
  }
  function reset(dst,k) {
    dst[k]=dst[k+1]=dst[k+2]=Infinity;
    dst[k+3]=dst[k+4]=dst[k+5]=-Infinity;
  }
  function area(k) {
    const x=boxes[k+3]-boxes[k],y=boxes[k+4]-boxes[k+1],z=boxes[k+5]-boxes[k+2];
    return x*y+y*z+x*z;
  }
  function build(node,start,end,depth) {
    const at=node*6;
    reset(boxes,at);
    min.fill(Infinity);max.fill(-Infinity);
    for (let i=start;i<end;i++) {
      const h=ids[i];
      include(boxes,at,faceBounds,h*6);
      for (let k=0;k<3;k++) {
        const x=centres[h*3+k];
        min[k]=Math.min(min[k],x);max[k]=Math.max(max[k],x);
      }
    }
    if (end-start<=5) {
      ranges[node*2]=start;ranges[node*2+1]=end;
      return;
    }
    let best=Infinity, axis=-1, cut=0;
    for (let k=0;k<3&&depth<42;k++) {
      const span=max[k]-min[k];
      if (span<1e-10) continue;
      const scale=bins/span;
      counts.fill(0);
      for (let b=0;b<bins;b++) reset(scratch,b*6);
      for (let i=start;i<end;i++) {
        const h=ids[i], b=Math.min(bins-1,Math.floor((centres[h*3+k]-min[k])*scale));
        counts[b]++;
        include(scratch,6*b,faceBounds,h*6);
      }
      let n=0;
      reset(boxes,0);
      for (let b=0;b<bins-1;b++) {
        n+=counts[b];
        include(boxes,0,scratch,6*b);
        leftCost[b]=area(0)*n;
      }
      n=0;
      reset(boxes,0);
      for (let b=bins-1;b>0;b--) {
        n+=counts[b];
        include(boxes,0,scratch,6*b);
        const score=area(0)*n+leftCost[b-1];
        if (score<best) {
          best=score;axis=k;cut=min[k]+b/scale;
        }
      }
    }
    let mid=start;
    if (axis>=0) for (let i=start;i<end;i++) {
      const h=ids[i];
      if (centres[h*3+axis]<cut) {ids[i]=ids[mid];ids[mid++]=h;}
    }
    if (mid===start||mid===end) mid=(start+end)>>>1;
    const child=last+1;
    last+=2;
    ranges[node*2]=child;
    build(child,start,mid,depth+1);
    build(child+1,mid,end,depth+1);
  }
  if (ids.length) build(1,0,ids.length,0);
  return {boxes:boxes.slice(0,(last+1)*6),ranges:ranges.slice(0,(last+1)*2)};
}

export class FiniteVisibility {
  #data; #order; #box; #ranges; #exclusions; #bounds; #unknown;
  constructor({vertices,bounds,exclusions=null,unknown=[]}) {
    this.#bounds=checkedBox(bounds);
    if (!(vertices instanceof Float64Array) || vertices.length%9 || vertices.length>9*2000000 ||
        !Array.isArray(unknown) || unknown.length>65536) throw new Error('bounded triangle inventory');
    const n=vertices.length/9;
    if (exclusions && (!(exclusions instanceof Uint8Array) || exclusions.length!==n))
      throw new Error('one exclusion flag per triangle');
    this.#unknown=unknown.map(checkedBox);
    this.#exclusions=exclusions ? exclusions.slice() : new Uint8Array(n);
    const data=this.#data=vertices.slice(), ids=this.#order=new Uint32Array(n);
    const centres=new Float64Array(n*3);
    for (let i=0;i<n;i++) {
      ids[i]=i;
      for (let k=0;k<3;k++) {
        const j=9*i+k,x=data[j],y=data[j+3],z=data[j+6];
        if (!(Math.max(Math.abs(x),Math.abs(y),Math.abs(z))<=1e8)) throw new Error('triangle coordinates');
        centres[i*3+k]=(x+y+z)/3;
        data[j+3]=y-x; data[j+6]=z-x;
      }
      const j=9*i;
      if (Math.hypot(data[j+4]*data[j+8]-data[j+5]*data[j+7],
        data[j+5]*data[j+6]-data[j+3]*data[j+8],data[j+3]*data[j+7]-data[j+4]*data[j+6])<1e-12)
        throw new Error('degenerate triangle');
    }
    const tree=hierarchy(ids,data,centres);
    this.#box=tree.boxes;this.#ranges=tree.ranges;
  }

  get bytes() {
    return this.#data.byteLength+this.#order.byteLength+this.#box.byteLength+
      this.#ranges.byteLength+this.#exclusions.byteLength;
  }

  overlap(bounds) {
    const {min,max}=checkedBox(bounds), result=[], stack=this.#order.length?[1]:[];
    const b=this.#box, range=this.#ranges, data=this.#data;
    while (stack.length) {
      const node=stack.pop(), o=node*6;
      if (min[0]>b[o+3] || min[1]>b[o+4] || min[2]>b[o+5] ||
          max[0]<b[o] || max[1]<b[o+1] || max[2]<b[o+2]) continue;
      const end=range[node*2+1];
      if (!end) {stack.push(range[2*node],range[2*node]+1);continue;}
      faces: for (let i=range[node*2];i<end;i++) {
        const face=this.#order[i];
        for (let k=0;k<3;k++) {
          const j=face*9+k, x=data[j];
          if (min[k]>Math.max(x,x+data[j+3],x+data[j+6]) ||
              max[k]<Math.min(x,x+data[j+3],x+data[j+6])) continue faces;
        }
        result.push(face);
      }
    }
    return result;
  }

  segment(start,end) {
    if (!validPoint(start)||!validPoint(end)) throw new Error('finite segment');
    const x=start[0],y=start[1],z=start[2],dx=end[0]-x,dy=end[1]-y,dz=end[2]-z;
    const ix=dx?1/dx:0, iy=dy?1/dy:0, iz=dz?1/dz:0;
    const q={hits:[],unknown:[],ambiguous:[],surfaceTests:0};
    if (!contains(this.#bounds,start)||!contains(this.#bounds,end)) {
      q.unknown.push('outside-workset');
      return q;
    }
    for (let i=0;i<this.#unknown.length;i++) {
      const {min:a,max:b}=this.#unknown[i];
      if (slab(a[0],a[1],a[2],b[0],b[1],b[2],x,y,z,ix,iy,iz)) q.unknown.push('region-'+i);
    }
    const stack=this.#order.length?[1]:[], b=this.#box, ranges=this.#ranges, d=this.#data;
    while (stack.length) {
      const node=stack.pop(), at=node*6;
      if (!slab(b[at],b[at+1],b[at+2],b[at+3],b[at+4],b[at+5],x,y,z,ix,iy,iz)) continue;
      const last=ranges[2*node+1];
      if (!last) {stack.push(ranges[2*node],ranges[2*node]+1);continue;}
      for (let i=ranges[2*node];i<last;i++) {
        q.surfaceTests++;
        const face=this.#order[i],o=9*face;
        const ax=d[o+3],ay=d[o+4],az=d[o+5],bx=d[o+6],by=d[o+7],bz=d[o+8];
        const tx=x-d[o],ty=y-d[o+1],tz=z-d[o+2];
        const px=dy*bz-dz*by,py=dz*bx-dx*bz,pz=dx*by-dy*bx;
        const det=ax*px+ay*py+az*pz;
        if (Math.abs(det)<1e-8) {
          const nx=ay*bz-az*by,ny=az*bx-ax*bz,nz=ax*by-ay*bx;
          const tolerance=eps*Math.hypot(nx,ny,nz);
          if (Math.abs(det)<=tolerance && Math.abs(tx*nx+ty*ny+tz*nz)<=2*tolerance) {
            if (coplanar(start,end,d,o,nx,ny,nz)) q.ambiguous.push(face);
            continue;
          }
          if (!det) continue;
        }
        const u=(tx*px+ty*py+tz*pz)/det;
        if (u < -eps || u > 1+eps) continue;
        const qx=ty*az-tz*ay,qy=tz*ax-tx*az,qz=tx*ay-ty*ax;
        const v=(dx*qx+dy*qy+dz*qz)/det;
        if (v < -eps || u+v > 1+eps) continue;
        const t=(bx*qx+by*qy+bz*qz)/det;
        if (t < -eps || t > 1+eps) continue;
        if (this.#exclusions[face]) q.unknown.push('face-'+face);
        else q.hits.push({face,t:Math.max(0,Math.min(1,t)),point:[x+t*dx,y+t*dy,z+t*dz]});
      }
    }
    if (q.hits.length>1) q.hits.sort((a,b)=>a.t-b.t||a.face-b.face);
    return q;
  }
}
