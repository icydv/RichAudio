import {cross,dot,onPatch,sub} from '../research/local-geometry.mjs';
import {preparePathGeometry, finishPathGeometry, reflectionPlaneId, sharedReflectionEdge,
  distanceToReflectionEdge} from '../engine/paths.mjs';

// Fixed worker-side ceilings. Plane sequences are tested before any face is
// admitted to the existing 16-reflector workset. No triangle permutation tree.
const pairPlanes = 24, triplePlanes = 8, facesPerPlane = 32, visiblePerOrder = 24;

function distanceToFaceBounds(position, bounds) {
  let squared = 0;
  for (let i = 0; i < 3; i++) {
    const d = Math.max(bounds.min[i] - position[i], position[i] - bounds.max[i], 0);
    squared += d * d;
  }
  return Math.sqrt(squared);
}

const faceBounds = new WeakMap();
function boundsFor(surface) {
  // Retimed worker tiles reuse these immutable support coordinates.
  let bounds = faceBounds.get(surface.corners);
  if (!bounds) {
    const points = surface.footprint?.map(([u,v]) => surface.center.map((x,i) =>
      x + u * surface.u[i] + v * surface.v[i])) ?? surface.corners;
    bounds = {points,min:[0,1,2].map(i=>Math.min(...points.map(p=>p[i]))),
      max:[0,1,2].map(i=>Math.max(...points.map(p=>p[i]))),
      area:surface.footprint ? surface.footprint.reduce((sum,[u,v],i,polygon)=>{
        const next=polygon[(i+1)%polygon.length];
        return sum+(u*next[1]-v*next[0])/2;
      },0) : 4*surface.half[0]*surface.half[1]};
    faceBounds.set(surface.corners, bounds);
  }
  return bounds;
}


function sharedShallowWallEdge(face, other) {
  // Nominate a separate face only across a real, sub-degree wall bend.
  // This does not change coplanar path identity or accept a reflection.
  if (Math.abs(dot(face.normal,other.normal)) < Math.cos(Math.PI/360)) return null;
  const {points: first} = boundsFor(face), {points: second,min,max} = boundsFor(other);
  const inside = p => p.every((v,i)=>v >= min[i]-1e-8 && v <= max[i]+1e-8);
  const same = (a,b) => a.every((v,i)=>Math.abs(v-b[i])<=1e-8);
  for (const [i,a] of first.entries()) {
    const b = first[(i+1)%first.length];
    if (!inside(a) || !inside(b)) continue;
    for (const [j,p] of second.entries()) {
      const q = second[(j+1)%second.length];
      if (!(same(a,p)&&same(b,q) || same(a,q)&&same(b,p))) continue;
      const across = cross(face.normal,sub(b,a));
      if (dot(sub(face.center,a),across)*dot(sub(other.center,a),across)>=0) continue;
      if (reflectionPlaneId(face)!==reflectionPlaneId(other)) return [a,b];
    }
  }
  return null;
}
function apparentArea(face,area,point) {
  const x=point[0]-face.center[0], y=point[1]-face.center[1], z=point[2]-face.center[2];
  const distance=Math.max(.25, Math.hypot(x,y,z));
  return area*Math.abs(x*face.normal[0]+y*face.normal[1]+z*face.normal[2])/(distance**3);
}

function rankedPlanes(tile, sources, listener) {
  const planes = new Map();
  for (const face of tile.surfaces) {
    const id = reflectionPlaneId(face), bounds = boundsFor(face);
    const distance = distanceToFaceBounds(listener,bounds) +
      Math.min(...sources.map(p=>distanceToFaceBounds(p,bounds)));
    let plane = planes.get(id);
    if (!plane) {
      plane = {id, distance:Infinity, prominence:0, side:Math.abs(face.normal[2]) < .7, members:[]};
      planes.set(id, plane);
    }
    plane.distance = Math.min(plane.distance,distance);
    plane.prominence += Math.sqrt(apparentArea(face,bounds.area,listener) *
      Math.max(...sources.map(p=>apparentArea(face,bounds.area,p))));
    plane.members.push({face,distance});
  }
  const ranked = [...planes.values()].sort((a,b)=>a.distance-b.distance || a.id.localeCompare(b.id));
  for (const plane of ranked) {
    plane.faces = plane.members.sort((a,b)=>a.distance-b.distance || a.face.id.localeCompare(b.face.id))
      .slice(0,facesPerPlane).map(s=>s.face);
  }
  return ranked;
}

// Reserve room for walls amongst finely triangulated terrain. All orientations
// remain eligible and every bounce is subsequently tested on its finite face.
function shortlist(planes, count) {
  const prominent = [...planes].sort((a,b)=>b.prominence-a.prominence || a.id.localeCompare(b.id));
  const quarter = Math.floor(count/4);
  return [...new Set([...prominent.filter(p=>p.side).slice(0,quarter),
    ...planes.filter(p=>p.side).slice(0,quarter),...prominent.slice(0,quarter),...planes])].slice(0,count);
}

function estimatedPressure(faces, materials, distance, air) {
  const bands = [1,1,1];
  for (const face of faces) {
    const material = materials[face.id];
    if (!material) return 0;
    for (let i = 0; i < 3; i++) bands[i] *= Math.sqrt(material.reflection[i]);
  }
  return Math.max(...bands.map((gain,i)=>gain * 10 ** (-air[i]*distance/20))) / Math.max(1,distance);
}

export function discoverInstalledReflectionTrains(tile, poses, listener, materials, engine) {
  const sources = poses.length ? poses : [listener], ranked = rankedPlanes(tile,sources,listener);
  const pairs = shortlist(ranked,pairPlanes), triples = shortlist(ranked,triplePlanes);
  const proposals = shortlist(ranked,128).map(p=>[p]);
  for (const a of pairs) for (const b of pairs) if (a!==b) proposals.push([a,b]);
  for (const a of triples) for (const b of triples) if (a!==b)
    for (const c of triples) if (b!==c) proposals.push([a,b,c]);
  const stats = {planes:ranked.length,pairPlanes:pairs.length,triplePlanes:triples.length,
    proposed:[0,0,0,0],finite:[0,0,0,0],tested:[0,0,0,0],qualified:[0,0,0,0],admitted:[0,0,0,0],
    knownHit:[0,0,0,0],ambiguous:[0,0,0,0],unknown:[0,0,0,0],unknownByReason:[{},{},{},{}],
    visibilitySegments:0,surfaceTests:0,geometryMs:0,visibilityMs:0};
  const report = {finiteCandidates:0,testedCandidates:0,knownHit:0,ambiguous:0,unknown:0,
    qualified:0,unknownByReason:{},multiBounce:stats};
  const model = {tile,config:engine,observationModel:{kind:'conditional-installed-static-model',
    visibilityAssumption:'unobserved-space-assumed-clear'}};
  const maxDistance = (engine.maxDelay ?? 2) * (engine.soundSpeed ?? 343);
  const air = engine.airDbPerMetre ?? [.0001,.001,.01];
  const visibility = {queries:0,surfaceTests:0}, routes = new Map(), reasons = new Map(tile.missingRegions.map(r=>[r.id,r.reason]));
  const compare = (a,b)=>b.pressure-a.pressure || a.key.localeCompare(b.key);
  for (const source of sources) {
    const start = performance.now(), pending = [[],[],[],[]];
    for (const sequence of proposals) {
      const order = sequence.length;
      stats.proposed[order]++;
      const representatives = sequence.map(p=>p.faces[0]);
      const plan = preparePathGeometry(model,source,listener,representatives,
        (i,point)=>sequence[i].faces.find(face=>onPatch(face,point)));
      if (plan.status!=='prepared-geometry' || plan.distance>maxDistance) continue;
      // Different members of a plane bucket can have tiny numeric differences.
      // Solve on the actual supporting faces again before querying visibility.
      const exact = plan.surfaces.every((s,i)=>s===representatives[i]) ? plan :
        preparePathGeometry(model,source,listener,plan.surfaces);
      if (exact.status!=='prepared-geometry' || exact.distance>maxDistance) continue;
      const pressure = estimatedPressure(exact.surfaces,materials,exact.distance,air);
      if (!pressure) continue;
      const ids = exact.surfaces.map(s=>s.id);
      pending[order].push({plan:exact,ids,key:ids.join('>'),pressure});
      stats.finite[order]++;
    }
    stats.geometryMs += performance.now() - start;
    const visibilityStart = performance.now();
    for (let order=1;order<=3;order++) {
      const best = pending[order].sort(compare).slice(0,visiblePerOrder);
      for (const route of best) {
        stats.tested[order]++;
        const result = finishPathGeometry(route.plan,null,visibility);
        if (result.status!=='clear') {
          if(result.hits?.length) stats.knownHit[order]++;
          if(result.ambiguousContact) stats.ambiguous[order]++;
          if(result.status==='unknown') {
            stats.unknown[order]++;
            const byReason=stats.unknownByReason[order];
            for(const reason of new Set(result.unmappedRegions.map(id=>reasons.get(id))))
              byReason[reason]=(byReason[reason]??0)+1;
          }
          continue;
        }
        stats.qualified[order]++;
        const held=routes.get(route.key);
        if(!held || held.pressure<route.pressure) routes.set(route.key,route);
      }
    }
    stats.visibilityMs += performance.now() - visibilityStart;
  }
  stats.visibilitySegments=visibility.queries;
  stats.surfaceTests=visibility.surfaceTests;
  report.finiteCandidates=stats.finite[1]; report.testedCandidates=stats.tested[1]; report.qualified=stats.qualified[1];
  report.knownHit=stats.knownHit[1]; report.ambiguous=stats.ambiguous[1];
  report.unknown=stats.unknown[1]; report.unknownByReason=stats.unknownByReason[1];
  const ids = new Set(), sequences = [], admitted = [];
  const available=[...routes.values()].sort(compare);
  for (const route of available) {
    const order=route.ids.length;
    if (sequences.length>=63) break;
    if (order===3 && stats.admitted[3]>=16) continue;
    const added=route.ids.filter(id=>!ids.has(id));
    if (ids.size+new Set(added).size>(engine.maxReflectors??8)) continue;
    for (const id of added) ids.add(id);
    sequences.push(route.ids);
    admitted.push(route);
    stats.admitted[order]++;
  }
  // A moving bounce can cross a shared mesh edge within this worker lease.
  // Spend spare support capacity only. A neighbour creates no new path and
  // becomes audible only when the retarded solver finds its finite footprint.
  const limit=engine.maxReflectors??8;
  stats.continuitySupports=0;
  if(ids.size<limit && admitted.length) {
    const byPlane=new Map(ranked.map(plane=>[plane.id,plane.faces])), neighbours=new Map();
    for(const {plan,pressure} of admitted) {
      for(const [i,face] of plan.surfaces.entries()) {
        for(const other of byPlane.get(reflectionPlaneId(face))) {
          if(ids.has(other.id)) continue;
          const edge=sharedReflectionEdge(face,other);
          if(!edge) continue;
          const score=distanceToReflectionEdge(plan.points[i],edge)/pressure;
          neighbours.set(other.id,Math.min(score,neighbours.get(other.id)??Infinity));
        }
      }
    }
    for(const [id] of [...neighbours].sort(([a,x],[b,y])=>x-y||a.localeCompare(b))) {
      if(ids.size===limit) break;
      ids.add(id); stats.continuitySupports++;
    }
  }
  // Adjacent triangles on a slightly bent wall have distinct planes. Keep a
  // bounded independent route in spare capacity instead of expanding either
  // finite footprint or treating the two faces as one continuous mixer path.
  stats.shallowWallSequences=0;
  const wallReturns=admitted.filter(route=>route.ids.length===1 && Math.abs(route.plan.surfaces[0].normal[2])<.7);
  if (ids.size<limit && sequences.length<63 && wallReturns.length) {
    const wallFaces=tile.surfaces.filter(face=>Math.abs(face.normal[2])<.7);
    const seedIds=new Set(sequences.filter(route=>route.length===1).map(route=>route[0]));
    const alternate=new Map();
    for (const {plan,pressure} of wallReturns) {
      const [face]=plan.surfaces;
      for (const other of wallFaces) {
        if (seedIds.has(other.id)) continue;
        const edge=sharedShallowWallEdge(face,other);
        if (!edge) continue;
        const score=distanceToReflectionEdge(plan.points[0],edge)/pressure;
        alternate.set(other.id,Math.min(score,alternate.get(other.id)??Infinity));
      }
    }
    for (const [id] of [...alternate].sort(([a,x],[b,y])=>x-y||a.localeCompare(b))) {
      if (sequences.length===63) break;
      if (!ids.has(id) && ids.size===limit) continue;
      ids.add(id);
      sequences.push([id]);
      stats.shallowWallSequences++;
    }
  }
  return {ids:[...ids],sequences,report};
}
