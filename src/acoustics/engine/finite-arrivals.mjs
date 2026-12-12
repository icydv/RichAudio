import {add,sub,cross,scale,dot,unit,length} from '../research/local-geometry.mjs';
import {preparePathGeometry,finishPath,imageFor,reflectionPlaneId} from './paths.mjs';
import {validPathCoverageRegions01} from './path-coverage01.mjs';

const point=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
const axis=p=>point(p)&&Math.abs(length(p)-1)<1e-5;
const band=a=>point(a)&&a.every(n=>n>=0&&n<=1);

export function triangleSupport(id, points) {
  if (!Number.isInteger(id)||id<0||!Array.isArray(points)||points.length!==3||!points.every(point))
    throw new Error('finite triangle required');
  const [a,b,c]=points;
  const normal=unit(cross(sub(b,a),sub(c,a)));
  const center=scale(add(add(a,b),c),1/3);
  const u=unit(sub(b,a)), v=cross(normal,u);
  const footprint=points.map(p=>[dot(sub(p,center),u),dot(sub(p,center),v)]);
  const half=[0,1].map(k=>Math.max(...footprint.map(p=>Math.abs(p[k]))));
  const face={id,normal,center,u,v,half,footprint,openings:[],reflectiveSide:'both'};
  face.plane=reflectionPlaneId(face);
  return face;
}

// Keep contact identity even when many triangles share an acoustic assumption.
// The caller supplies the corresponding ordered, immutable mesh and material table.
export function createFiniteField({index,bounds,regions,materials,maxDistance=70}) {
  if (!index || typeof index.segment!=='function' || !validPathCoverageRegions01(regions,bounds) ||
      !regions.length || !Array.isArray(materials) || !(maxDistance>0&&maxDistance<=343))
    throw new Error('finite region, visibility index and material bindings required');
  const seen=new Set();
  for (const m of materials) if (m && !seen.has(m)) {
    if (!band(m.reflection)||!band(m.transmission)||!m.reference||!m.basis||
      m.reflection.some((e,k)=>e+m.transmission[k]>1)) throw new Error('invalid surface energy');
    seen.add(m);
  }
  return {index,tile:{bounds,coverage:'partial',missingRegions:[],surfaces:[]},
    config:{referenceDistance:1,soundSpeed:343,airDbPerMetre:[.0001,.001,.01],maxDelay:maxDistance/343},
    observationModel:{kind:'conditional-retained-geometry',visibilityAssumption:'unobserved-space-assumed-clear',
      runtimeActivationVerified:false,workset:{regions01:regions}},materials};
}

// Emission-domain solution for a linearly moving receiver. The source state is
// evaluated at emission. Reflecting the source leaves the speed of sound intact.
export function flightSeconds(image,ear,velocity) {
  const x=image[0]-ear[0], y=image[1]-ear[1], z=image[2]-ear[2];
  const a=343*343-dot(velocity,velocity),b=x*velocity[0]+y*velocity[1]+z*velocity[2];
  return (Math.sqrt(b*b+a*(x*x+y*y+z*z))-b)/a;
}

export function finiteArrival(field,source,receiver,surfaces,emission) {
  if (!point(source.position)||!axis(source.forward)||!point(receiver.position)||!axis(receiver.right)||
      !point(receiver.velocity)||length(receiver.velocity)>100||!Number.isFinite(emission)||
      !Number.isFinite(source.directivity)||source.directivity<0||source.directivity>1||
      (source.radiationByBand&&!band(source.radiationByBand))||surfaces.length>3)
    throw new Error('invalid finite arrival input');
  const delay=flightSeconds(imageFor(source.position,surfaces),receiver.position,receiver.velocity);
  if (delay>field.config.maxDelay) return {status:'delay-budget'};
  if (delay<1e-7) return {status:'coincident'};
  const position=add(receiver.position,scale(receiver.velocity,delay));
  const geometry=preparePathGeometry(field,source.position,position,surfaces);
  if (geometry.status!=='prepared-geometry') return geometry;
  const queries=[];
  for (let i=1;i<geometry.vertices.length;i++) {
    const q=field.index.segment(geometry.vertices[i-1],geometry.vertices[i]);
    for (const hit of q.hits) hit.id=hit.face;
    queries.push(q);
  }
  const identity=surfaces.length?surfaces.map(s=>s.plane).join('/'):'direct';
  const path=finishPath({status:'prepared-path',scene:field,source,listener:{position,right:receiver.right},
    arrivalTime:emission+delay,candidate:{id:identity,surfaces},state:source,emission,
    residual:Math.abs(delay-geometry.distance/343),geometry},queries);
  if (path.status==='renderable') {
    path.geometryEvidence='retained-physical-model';
    path.visibility='conditional-retained-path';
    path.runtimeActivationVerified=false;
  }
  path.receiver=position;
  path.faces=surfaces.map(s=>s.id);
  path.surfaceTests=queries.reduce((sum,q)=>sum+q.surfaceTests,0);
  return path;
}
