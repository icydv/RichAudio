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

function partition(ids, centres, axis, start, end, target) {
  let left=start, right=end-1;
  while (left<right) {
    let a=left, b=right;
    const pivot=centres[3*ids[(a+b)>>>1]+axis];
    while (a<=b) {
      while (centres[3*ids[a]+axis]<pivot) a++;
      while (centres[3*ids[b]+axis]>pivot) b--;
      if (a<=b) {
        const tmp=ids[a]; ids[a++]=ids[b]; ids[b--]=tmp;
      }
    }
    if (target<=b) right=b;
    else if (target>=a) left=a;
    else return;
  }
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
    const slots=2*2**Math.ceil(Math.log2(Math.max(1,n/8)));
    const boxes=this.#box=new Float64Array(6*slots), ranges=this.#ranges=new Uint32Array(2*slots);
    function build(node, start, end) {
      const at=node*6;
      for (let k=0;k<3;k++) {
        let lo=Infinity, hi=-Infinity;
        for (let i=start;i<end;i++) {
          const j=9*ids[i]+k,x=data[j];
          lo=Math.min(lo,x,x+data[j+3],x+data[j+6]);
          hi=Math.max(hi,x,x+data[j+3],x+data[j+6]);
        }
        boxes[at+k]=lo; boxes[at+k+3]=hi;
      }
      if (end-start<=8) {
        ranges[2*node]=start; ranges[2*node+1]=end;
        return;
      }
      let axis=0;
      for (let k=1;k<3;k++) if (boxes[at+3+k]-boxes[at+k]>boxes[at+3+axis]-boxes[at+axis]) axis=k;
      const mid=(start+end)>>>1;
      partition(ids,centres,axis,start,end,mid);
      build(2*node,start,mid); build(2*node+1,mid,end);
    }
    if (n) build(1,0,n);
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
      if (!end) {stack.push(node*2,node*2+1);continue;}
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
      if (!last) {stack.push(2*node,2*node+1);continue;}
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
