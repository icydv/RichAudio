// Original offline acoustic contracts; no game or device dependency.
import {
  coordinateSpace,
  cacheStatus,
  vector,
  unit,
  sub,
  length,
  cross,
  dot,
  isValidatedTileSnapshot01,
  isDeeplyFrozenTileSnapshot01,
} from "../research/local-geometry.mjs";
import { validateCapsuleObstructions } from "./capsule-obstruction.mjs";
import { validPathCoverageRegions01 } from "./path-coverage01.mjs";
export const bounds = Object.freeze({
  sources: 16,
  // Absolute opt-in ceilings. Scene defaults below retain the original budget.
  paths: 64,
  reflectors: 16,
  keys: 4096,
  duration: 60,
  delay: 8,
  speed: 100,
  pcmFrames: 4000000,
});
const scenes = new WeakSet(),
  tracks = new WeakSet(),
  sources = new WeakSet();
// This is traversal provenance, not geometry/material authority. External
// shallow-frozen values still take the full recursive path.
const deeplyFrozenValues01 = new WeakSet();
export const validated = Object.freeze({
  scene: (x) => scenes.has(x),
  track: (x) => tracks.has(x),
  source: (x) => sources.has(x),
});
// Only the installed factory's source-bound Worker receiver uses this path.
// Full geometry/material/config validation has already run on that worker;
// arbitrary caller packets retain the existing validating constructors.
export function adoptSourceBoundAcousticScene01(scene){
 if(!Object.isFrozen(scene)||scene.version!==1||scene.coordinateSpace!==coordinateSpace||!isValidatedTileSnapshot01(scene.tile)||scene.geometryKey!==scene.tile.observationKey||scene.generation!==scene.tile.version||!Object.isFrozen(scene.materials)||!Object.isFrozen(scene.config)||scene.observationModel?.kind!=='conditional-installed-static-model')throw Error('source-bound prepared acoustic scene header');
 scenes.add(scene);return scene;
}
export const requireValue = (ok, message) => {
  if (!ok) throw Error(message);
};
export function copyRadiationByBand(bands) {
  requireValue(Array.isArray(bands)&&bands.length===3&&
    bands.every(v=>Number.isFinite(v)&&v>=0&&v<=1)&&
    bands[0]<=bands[1]&&bands[1]<=bands[2], 'radiation directivity must be three ordered pressure coefficients');
  return Object.freeze([...bands]);
}
export const freeze = (x) => {
  if (x && typeof x === "object" && !deeplyFrozenValues01.has(x)) {
    // createTile already proved this exact complete graph deeply immutable.
    // Reuse that private proof; a header/adoption brand or Object.freeze alone
    // cannot take this path. Scene/material validation still runs in full.
    if(isDeeplyFrozenTileSnapshot01(x)){deeplyFrozenValues01.add(x);return x;}
    let stable = true;const keys=Object.keys(x),values=[];
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(x, key), value = x[key];
      values.push(value);
      freeze(value);
      if (!descriptor || !("value" in descriptor) || descriptor.value !== value ||
          value && typeof value === "object" && !deeplyFrozenValues01.has(value)) stable = false;
    }
    Object.freeze(x);
    // Freezing a Proxy child may change its parent's still-writable graph.
    // Memoize only the graph that actually became frozen, not our old snapshot.
    const finalKeys=Object.keys(x);
    if (stable&&finalKeys.length===keys.length&&keys.every((key,i)=>{const d=Object.getOwnPropertyDescriptor(x,key);return finalKeys[i]===key&&d&&('value'in d)&&d.value===values[i]&&!(d.value&&typeof d.value==='object'&&!deeplyFrozenValues01.has(d.value));})) deeplyFrozenValues01.add(x);
  }
  return x;
};
const id = (x) =>
  requireValue(
    typeof x === "string" && /^[\w.:-]{1,80}$/.test(x),
    "bounded identity required",
  );
export function material({
  reflection,
  transmission = [0, 0, 0],
  basis = "authored-assumption",
  reference = "illustrative-v1",
} = {}) {
  id(reference);
  requireValue(
    ["authored-assumption", "measured"].includes(basis),
    "material provenance",
  );
  for (const a of [reflection, transmission])
    requireValue(
      Array.isArray(a) &&
        a.length === 3 &&
        a.every((x) => Number.isFinite(x) && x >= 0 && x <= 1),
      "three energy coefficients required",
    );
  requireValue(
    reflection.every((x, i) => x + transmission[i] <= 1 + 1e-12),
    "reflection plus transmission exceeds energy budget",
  );
  // This bounded complementary-band approximation supports monotonically decreasing spectra.
  for (const a of [reflection, transmission])
    requireValue(
      a[0] >= a[1] && a[1] >= a[2],
      "nonincreasing band coefficients required",
    );
  return freeze({
    reflection: [...reflection],
    transmission: [...transmission],
    absorption: reflection.map((x, i) => 1 - x - transmission[i]),
    basis,
    reference,
    scattering: "not-modelled",
  });
}
function engineConfiguration(engineOptions) {
  const { higherOrderPaths, ...baseOptions } = engineOptions;
  const config = {
    soundSpeed: 343, referenceDistance: 1, airDbPerMetre: [0.0001, 0.001, 0.01],
    order: 1, maxPaths: 12, maxReflectors: 8, maxDelay: 2, updateHz: 40, ...baseOptions,
  };
  requireValue(Number.isFinite(config.soundSpeed)&&config.soundSpeed>=250&&config.soundSpeed<=450,'sound speed');
  if (config.surfaceRoughnessRmsMetres !== undefined)
    requireValue(Number.isFinite(config.surfaceRoughnessRmsMetres) && config.surfaceRoughnessRmsMetres >= 0,
      'surface roughness must be a finite nonnegative RMS height');
  if (config.lateFacadeScatter !== undefined)
    requireValue(typeof config.lateFacadeScatter === 'boolean', 'late facade scattering setting');
  if (config.smallCapsuleObstruction !== undefined)
    requireValue(typeof config.smallCapsuleObstruction === 'boolean', 'small capsule obstruction setting');
  requireValue(Number.isFinite(config.referenceDistance)&&config.referenceDistance>0&&config.referenceDistance<=10,'reference distance');
  requireValue([0,1,2].includes(config.order)&&Number.isInteger(config.maxPaths)&&config.maxPaths>=1&&config.maxPaths<=bounds.paths,'path/order budget');
  requireValue(Number.isInteger(config.maxReflectors)&&config.maxReflectors>=1&&config.maxReflectors<=bounds.reflectors,'reflector budget');
  requireValue(Number.isFinite(config.maxDelay)&&config.maxDelay>0&&config.maxDelay<=bounds.delay&&[20,40,80,100].includes(config.updateHz),'delay/update budget');
  requireValue(Array.isArray(config.airDbPerMetre)&&config.airDbPerMetre.length===3&&config.airDbPerMetre.every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&
    config.airDbPerMetre[0]<=config.airDbPerMetre[1]&&config.airDbPerMetre[1]<=config.airDbPerMetre[2],'air band loss');
  if (higherOrderPaths !== undefined) {
    requireValue(Array.isArray(higherOrderPaths) && higherOrderPaths.length <= 16,
      'bounded explicit higher-order paths required');
    if (higherOrderPaths.length) {
      requireValue(config.order === 2, 'explicit higher-order paths require order 2');
      const sequences = new Set();
      config.higherOrderPaths = Array.from(higherOrderPaths, sequence => {
        requireValue(Array.isArray(sequence) && sequence.length >= 3 && sequence.length <= 10 &&
          Array.from(sequence).every((surfaceId, i) => typeof surfaceId === 'string' &&
            (i === 0 || surfaceId !== sequence[i - 1])), 'bounded higher-order surface sequence required');
        const key = JSON.stringify(sequence);
        requireValue(!sequences.has(key), 'duplicate higher-order surface sequence');
        sequences.add(key);
        return [...sequence];
      });
    }
  }
  return config;
}

// This is an explicit propagation assumption, not a tile or an observation.
// It can render only the separately authorised original owned beacon. No
// visibility queries, fabricated surfaces or observation clock are attached.
export function conditionalDirectScene({calibration,modelBounds,listenerSession,contextEpoch,sourceId,visibilityAssumption,engine={}}) {
  requireValue(calibration?.basis==='declared-demonstration-scale'&&calibration.physicalCalibration==='unverified'&&
    visibilityAssumption==='unobserved-space-assumed-clear'&&sourceId==='beacon-0'&&
    /^[a-f0-9]{32}$/.test(listenerSession)&&Number.isSafeInteger(contextEpoch)&&contextEpoch>0,'explicit original-beacon direct context required');
  const min=vector(modelBounds?.min),max=vector(modelBounds?.max);
  requireValue(min.every((x,i)=>max[i]>x&&max[i]-x<=256),'bounded conditional propagation region');
  const directPath=freeze({mode:'listener-only-conditional-direct',sourceId,rights:'original-generated',visibilityAssumption,
    calibration,listenerSession,contextEpoch,geometryPresent:false,observationEvidence:[]});
  const result=freeze({version:1,tile:null,materials:{},config:engineConfiguration({...engine,order:0}),coordinateSpace,
    geometryKey:'listener-direct:'+listenerSession+':'+contextEpoch,generation:contextEpoch,observationModel:null,directPath,modelBounds:{min,max}});
  scenes.add(result);return result;
}

// Explicit stock-source fallback: no collision coverage or clear line of sight
// is asserted. Native coordinates use the declared1unit/metre assumption.
export function conditionalStockScene(sourceIds,session,engine={}) {
  requireValue(Array.isArray(sourceIds)&&sourceIds.length>0&&sourceIds.length<=16&&
    new Set(sourceIds).size===sourceIds.length&&sourceIds.every(s=>/^stock:[\w:-]+:(engine|exhaust|aero)$/.test(s))&&/^[a-f0-9]{32}$/.test(session),'owned stock conditional context');
  const result=freeze({version:1,tile:null,materials:{},config:engineConfiguration({...engine,order:0}),coordinateSpace,
    geometryKey:'stock-direct:'+session,generation:1,observationModel:null,
    directPath:{mode:'listener-only-conditional-direct',sourceIds:[...sourceIds],rights:'private-decoded-game-assets',visibilityAssumption:'unobserved-space-assumed-clear',geometryPresent:false},
    modelBounds:{min:[-1000000,-1000000,-1000000],max:[1000000,1000000,1000000]}});
  scenes.add(result);return result;
}

export function acousticScene(tile, materials = {}, options = {}) {
  const { observationModel = null, ...engineOptions } = options;
  if (observationModel) {
    const installedStatic=observationModel.kind==='conditional-installed-static-model';
    requireValue((observationModel.kind === 'conditional-observed-model'||installedStatic) &&
      observationModel.visibilityAssumption === 'unobserved-space-assumed-clear' &&
      observationModel.motionAssumption === 'static-during-snapshot' &&
      observationModel.calibration?.basis === 'declared-demonstration-scale' &&
      Number.isFinite(observationModel.calibration.metresPerNativeUnit) &&
      observationModel.calibration.metresPerNativeUnit > 0 &&
      (installedStatic?observationModel.mode==='installed-static-model'&&observationModel.staticGeometryOnly===true&&observationModel.runtimeActivationVerified===false&&observationModel.installedWorldVerified===false&&/^[a-f0-9]{64}$/.test(observationModel.sourceCatalogueSHA256):['live-snapshot','historical-replay'].includes(observationModel.mode)),
    'explicit observed-model assumptions required');
    requireValue(tile.coverage === 'partial', 'observed coverage must remain partial');
    const regions = observationModel.workset?.regions01;
    if (regions !== undefined)
      requireValue(installedStatic && validPathCoverageRegions01(regions, tile.bounds), 'bounded installed path coverage regions');
  }
  const c = {
    ...tile,
    now: tile.createdAt,
    listener: tile.listenerAnchor,
    maxListenerMove: 0,
  };
  requireValue(
    tile.coordinateSpace === coordinateSpace && cacheStatus(tile, c).valid,
    "validated metre geometry required; no implicit GTA scale",
  );
  const config=engineConfiguration(engineOptions);
  const surfaceIds = new Set(tile.surfaces.map(s => s.id));
  if (observationModel?.capsuleObstructions !== undefined) {
    requireValue(config.smallCapsuleObstruction === true &&
      observationModel.kind === 'conditional-installed-static-model', 'installed capsule obstruction model');
    validateCapsuleObstructions(observationModel.capsuleObstructions,tile);
  }
  if (config.installedReflectionTrains === true) {
    const supports = observationModel?.reflectionSurfaceIds, routes = observationModel?.reflectionSequences;
    requireValue(observationModel?.kind==='conditional-installed-static-model' && config.order===2 &&
      !config.higherOrderPaths?.length && Array.isArray(supports) && supports.length<=bounds.reflectors &&
      new Set(supports).size===supports.length && supports.every(id=>surfaceIds.has(id)) &&
      Array.isArray(routes) && routes.length<=bounds.paths-1 &&
      routes.every(route=>Array.isArray(route) && route.length>=1 && route.length<=3 &&
        route.every((id,i)=>supports.includes(id) && (i===0 || id!==route[i-1]))) &&
      new Set(routes.map(route=>route.join('>'))).size===routes.length && routes.filter(r=>r.length===3).length<=16,
      'bounded installed reflection trains require discovered finite supports');
  }
  requireValue((config.higherOrderPaths ?? []).every(sequence => sequence.every(surfaceId => surfaceIds.has(surfaceId))),
    'higher-order paths require existing finite surface identities');
  const checked = {};
  for (const s of tile.surfaces)
    checked[s.id] = materials[s.id] ? material(materials[s.id]) : null;
  requireValue(
    tile.surfaces.every((s) => s.motion === "static" || (observationModel && s.motion === "unknown")),
    "moving reflectors require another propagation model",
  );
  const result = freeze({
    version: 1,
    tile,
    materials: checked,
    config,
    coordinateSpace,
    geometryKey: tile.observationKey,
    generation: tile.version,
    observationModel: observationModel ? structuredClone(observationModel) : null,
  });
  scenes.add(result);
  return result;
}
export function trajectory(keys, { discontinuityGuard = 0.05 } = {}) {
  requireValue(
    Number.isFinite(discontinuityGuard) &&
      discontinuityGuard >= 0.05 &&
      discontinuityGuard <= 1,
    "discontinuity guard",
  );
  requireValue(
    Array.isArray(keys) && keys.length >= 1 && keys.length <= bounds.keys,
    "trajectory count",
  );
  const out = keys.map((k, i) => {
    requireValue(
      Number.isFinite(k.time) &&
        k.time >= 0 &&
        k.time <= bounds.duration &&
        (!i || k.time > keys[i - 1].time),
      "trajectory timestamp",
    );
    requireValue(
      Number.isSafeInteger(k.generation ?? 1) && (k.generation ?? 1) > 0,
      "trajectory generation",
    );
    const forward = unit(k.forward ?? [0, 1, 0]),
      up = unit(k.up ?? [0, 0, 1]);
    requireValue(
      Math.abs(dot(forward, up)) < 1e-8,
      "listener orientation must be orthogonal",
    );
    return {
      ...k,
      ...(k.radiationByBand !== undefined && {radiationByBand:copyRadiationByBand(k.radiationByBand)}),
      position: vector(k.position),
      forward,
      up,
      valid: k.valid !== false,
      generation: k.generation ?? 1,
    };
  });
  requireValue(out[0].time === 0, "trajectory must start at zero");
  for (let i = 0; i < out.length; i++) {
    const a = out[i],
      b = out[i + 1];
    const v =
      b && a.generation === b.generation
        ? sub(b.position, a.position).map((x) => x / (b.time - a.time))
        : [0, 0, 0];
    requireValue(
      length(v) <= bounds.speed,
      "unlabelled teleport or excessive velocity",
    );
    if (a.velocity)
      requireValue(
        length(sub(vector(a.velocity), v)) < 1e-6,
        "velocity disagrees with position trajectory",
      );
    a.velocity = v;
    if (b)
      requireValue(
        dot(a.forward, b.forward) > -0.99 && dot(a.up, b.up) > -0.99,
        "orientation discontinuity",
      );
  }
  const result = freeze({ version: 1, keys: out, discontinuityGuard });
  tracks.add(result);
  return result;
}
export function pose(track, t) {
  return sampleTrack(track, t, false);
}
export function trackPosition(track, t, output) {
  return sampleTrack(track, t, true, output);
}
const sameAxis = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const sampledIntervals=new WeakMap();
const interpolateAxis=(a,b,u)=>[
  a[0]+(b[0]-a[0])*u,
  a[1]+(b[1]-a[1])*u,
  a[2]+(b[2]-a[2])*u,
];
function sampleTrack(track, t, positionOnly, positionOutput) {
  const keys = track.keys;
  let hi=keys.length-1,lo=hi;
  if(t<keys[hi].time||!Number.isFinite(t)){
    // Successive retarded estimates usually land in the same interpolation
    // interval. Recheck both endpoints before using the previous lookup.
    lo=sampledIntervals.get(track)??0;
    if(!(lo<hi&&keys[lo].time<=t&&t<keys[lo+1].time)){
      lo=0;
      while(lo<hi){
        const mid=Math.ceil((lo+hi)/2);
        if(keys[mid].time<=t)lo=mid;
        else hi=mid-1;
      }
      sampledIntervals.set(track,lo);
    }
  }
  const a = keys[lo],
    b = keys[lo + 1];
  const u = b ? Math.max(0, Math.min(1, (t - a.time) / (b.time - a.time))) : 0;
  const continuous = b && a.generation === b.generation;
  let position;
  if (positionOutput) {
    // The retarded-time solver consumes this position before its next sample.
    position = positionOutput;
    for (let axis = 0; axis < 3; axis++)
      position[axis] = continuous
        ? a.position[axis] + (b.position[axis] - a.position[axis]) * u
        : a.position[axis];
  } else {
    position = continuous ? interpolateAxis(a.position,b.position,u) : [...a.position];
  }
  // A fixed axis and a non-antipodal turn keep the basis nondegenerate.
  // A missing observation can leave an unchecked turn in raw source history.
  // Preserve its full basis check. The accepted emission always uses pose().
  if (positionOnly) {
    if (!continuous) return position;
    const fixedUp = sameAxis(a.up, b.up), fixedForward = sameAxis(a.forward, b.forward);
    if (fixedUp && (fixedForward || dot(a.forward, b.forward) > -.99) ||
        fixedForward && dot(a.up, b.up) > -.99) return position;
  }
  const forward = continuous
    ? unit(interpolateAxis(a.forward,b.forward,u))
    : a.forward;
  const up = continuous
    ? unit(interpolateAxis(a.up,b.up,u))
    : a.up;
  const right = unit(cross(forward, up));
  if (positionOnly) return position;
  let valid = a.valid;
  for (let i = Math.max(0, lo - 1); i <= Math.min(keys.length - 2, lo + 1); i++)
    if (
      keys[i].generation !== keys[i + 1].generation &&
      Math.abs(t - keys[i + 1].time) <= track.discontinuityGuard
    )
      valid = false;
  return {
    position,
    velocity: continuous ? a.velocity : [0, 0, 0],
    forward,
    up,
    right,
    valid,
    generation: a.generation,
    ...(a.radiationByBand && {radiationByBand:continuous&&b.radiationByBand?
      interpolateAxis(a.radiationByBand,b.radiationByBand,u):a.radiationByBand}),
  };
}
export function ownedSource({
  id: identity,
  pcm,
  sampleRate = 48000,
  track,
  directivity = 0,
  rights = "original-generated",
} = {}) {
  id(identity);
  requireValue(
    sampleRate === 48000 &&
      pcm instanceof Float32Array &&
      pcm.length > 0 &&
      pcm.length <= bounds.pcmFrames,
    "bounded mono 48k PCM required",
  );
  requireValue(
    ["original-generated", "licensed-owned"].includes(rights),
    "explicit source rights required",
  );
  requireValue(
    Number.isFinite(directivity) && directivity >= 0 && directivity <= 1,
    "directivity",
  );
  requireValue(tracks.has(track), "validated source trajectory");
  for (const x of pcm)
    requireValue(
      Number.isFinite(x) && Math.abs(x) <= 1,
      "nonfinite or excessive dry PCM",
    );
  // Copy once off the processing path. The renderer subsequently owns its immutable-use bands.
  const result = Object.freeze({
    id: identity,
    pcm: new Float32Array(pcm),
    sampleRate,
    track,
    directivity,
    rights,
  });
  sources.add(result);
  return result;
}
