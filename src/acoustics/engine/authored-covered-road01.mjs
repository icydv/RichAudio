import { validated } from './contracts.mjs';

export const authoredCoveredRoadPrefix01 = 'r:authored-covered-road:';
export const coveredRoadInterpolationDelayFrames01 = 1;
const noCandidates = Object.freeze([]);
const maxFacesPerPlane = 32;
const tolerance = 1e-8;

const orderedPair = value => Array.isArray(value) && value.length === 2 &&
  value.every(Number.isFinite) && value[0] < value[1];

function onPlane(face, axis, coordinate) {
  return face.motion === 'static' && Math.abs(face.center[axis] - coordinate) <= tolerance &&
    face.normal.every((n, i) => i === axis ? Math.abs(Math.abs(n) - 1) <= tolerance : Math.abs(n) <= tolerance);
}

function overlaps(face, axis, span) {
  const points = face.footprint?.map(([u, v])=>face.center[axis] + u*face.u[axis] + v*face.v[axis]) ??
    face.corners.map(point=>point[axis]);
  return Math.min(...points) < span[1] && Math.max(...points) > span[0];
}

// The map contains candidates only. Their actual contacts, path length,
// material and clearance are resolved by the normal retarded-time solver.
export class AuthoredCoveredRoad01 {
  #scenes = new WeakMap();

  constructor({sourceIds, floorZ, roofZ, portals, sideWalls}) {
    if (!Array.isArray(sourceIds) || sourceIds.length < 1 || sourceIds.length > 2 ||
        new Set(sourceIds).size !== sourceIds.length || !sourceIds.every(id=>typeof id === 'string') ||
        !orderedPair([floorZ,roofZ]) || !orderedPair(portals) || !orderedPair(sideWalls))
      throw Error('Bounded authored covered-road scope required');
    this.sourceIds = Object.freeze([...sourceIds]);
    this.floorZ = floorZ;
    this.roofZ = roofZ;
    this.portals = Object.freeze([...portals]);
    this.sideWalls = Object.freeze([...sideWalls]);
  }

  prepareScene(scene) {
    if (!scene?.tile || !validated.scene(scene)) return noCandidates;
    const known = this.#scenes.get(scene);
    if (known) return known;
    const candidates = this.#findCandidates(scene);
    this.#scenes.set(scene,candidates);
    return candidates;
  }

  #findCandidates(scene) {
    const tile = scene.tile;
    if (tile.coverage !== 'complete-synthetic' && !scene.observationModel?.workset?.regions01)
      return noCandidates;
    if (!this.sideWalls.every(y=>tile.surfaces.some(face=>onPlane(face,1,y)&&overlaps(face,0,this.portals))))
      return noCandidates;
    const floor = tile.surfaces.filter(face=>onPlane(face,2,this.floorZ)&&overlaps(face,1,this.sideWalls));
    const roof = tile.surfaces.filter(face=>onPlane(face,2,this.roofZ)&&overlaps(face,0,this.portals)&&overlaps(face,1,this.sideWalls));
    if ([floor,roof].some(faces=>!faces.length||faces.length>maxFacesPerPlane)) return noCandidates;
    const groups = [Object.freeze(floor),Object.freeze(roof)];
    const candidates = [];
    for (const order of [4,5]) for (const first of [0,1]) {
      const supports = Object.freeze(Array.from({length:order},(_,i)=>groups[(i+first)%2]));
      const surfaces = Object.freeze(supports.map(group=>group[0]));
      candidates.push(Object.freeze({
        id:'r:'+surfaces.map(face=>face.id).join('>'),
        surfaces,
        adjacentFaces:supports,
        continuityId:authoredCoveredRoadPrefix01+(first ? 'roof' : 'floor')+':'+order,
      }));
    }
    return Object.freeze(candidates);
  }
}
