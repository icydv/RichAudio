// Causal adaptation around the unchanged A06 finite-path solver. No future trajectory input.
import { bounds, copyRadiationByBand, requireValue, validated } from "../engine/contracts.mjs";
import { vector, unit, length, dot } from "../research/local-geometry.mjs";
import { candidatePaths, prepareReceiver, finishPath, pathSegments, tileValidUntil,
  roadScatterLimit, roadScatterFromReflection, roadScatterLaterFromReflection, roadScatterEarlyBands, roadScatterSupport } from "../engine/paths.mjs";
import {boundedReflectionProposals,fleetReflectionSelector} from '../engine/fleet-reflections.mjs';
import {authoredCoveredRoadPrefix01,coveredRoadInterpolationDelayFrames01} from '../engine/authored-covered-road01.mjs';
import { BinauralOutput, headArrivalDirection } from './binaural-output.mjs';
import {createFiniteEdgeHistory01,writeFiniteEdgeHistory01,prepareFiniteEdgeMix01,stepFiniteEdgeMix01,
  beginFiniteEdgeBlock01,finishFiniteEdgeBlock01} from './finite-edge-mix01.mjs';
const FS = 48000;
const inFlightBlockFrames=512;
const maximumEndedEmitters=4;
export const streamingHistoryPadding = .5;
const largestHistorySeconds = bounds.delay + streamingHistoryPadding;
const observationRateLimit = 240;
export const maximumPcmHistoryBytes = 128 * 1024 * 1024;
export function pcmHistoryBytes(historySeconds, sourceCount) {
  // Three float band samples, an int sample address and a float64 generation.
  return Math.ceil(historySeconds * FS) * sourceCount *
    (3 * Float32Array.BYTES_PER_ELEMENT + Int32Array.BYTES_PER_ELEMENT + Float64Array.BYTES_PER_ELEMENT);
}
function state(s) {
  requireValue(s && typeof s === "object", "state required");
  const position = vector(s.position),
    velocity = vector(s.velocity ?? [0, 0, 0]),
    forward = unit(s.forward ?? [0, 1, 0]),
    up = unit(s.up ?? [0, 0, 1]);
  requireValue(
    length(velocity) <= 100 && Math.abs(dot(forward, up)) < 1e-6,
    "state speed/orientation",
  );
  const generation = s.generation ?? 1;
  requireValue(
    Number.isSafeInteger(generation) &&
      generation > 0 &&
      generation <= 4294967295,
    "generation",
  );
  const directivity = s.directivity ?? 0;
  const nearFieldRadius = s.nearFieldRadius ?? 0;
  requireValue(
    Number.isFinite(directivity) && directivity >= 0 && directivity <= 1,
    "directivity",
  );
  requireValue(Number.isFinite(nearFieldRadius) && nearFieldRadius >= 0 && nearFieldRadius <= 10, 'finite source radius');
  const motionObservation = Number.isSafeInteger(s.observationTicks) ? s.observationTicks : null;
  const identity = s.motionIdentity ?? s.listenerKind;
  const motionIdentity = typeof identity === "string" && /^[\w:-]{1,64}$/.test(identity) ? identity : null;
  const motionTime = Number.isFinite(s.motionTime) ? s.motionTime : null;
  return {
    position,
    velocity,
    forward,
    up,
    valid: s.valid !== false,
    generation,
    directivity,
    ...(s.radiationByBand !== undefined && {radiationByBand:copyRadiationByBand(s.radiationByBand)}),
    ...(s.roadExhaust === true ? {roadExhaust: true} : {}),
    ...(s.roadScatter === true ? {roadScatter: true} : {}),
    nearFieldRadius,
    emitting: s.emitting !== false,
    motionObservation,
    motionIdentity,
    motionTime,
  };
}
export class CausalSimulation {
  #preparedSceneCandidates01=new WeakMap();
  #listenerKeys=[];
  #sourceKeys=new Map();
  #endedEmissions=new Map();
  #rankedCandidates=null;
  #rankedSelector=null;
  #boundedCandidates=null;
  reflectionPolicy='full';
  setReflectionPolicy(policy){
    requireValue(['full','fleet-ranked-reflections'].includes(policy),'installed reflection policy');
    if(this.reflectionPolicy===policy)return;
    this.reflectionPolicy=policy;
    this.#rankedCandidates=this.#rankedSelector=null;
    this.prepareSequence++;
  }
  #installedPropagation01={directBlocks:0,directWithheldWithKnownHit:0,selectedReflections:0};
  get installedPropagation01(){return {...this.#installedPropagation01};}
  constructor(
    scene,
    { staleAfter = 0.25, extrapolationLimit = 0.05, historySeconds = 2.5, allowMissingScene = false,
      validateSampledMotion = false, preserveSourceHistoryOnListenerCut = false, roadScattering = false,
      scatteredReflectionDelay, headDirections = false } = {},
  ) {
    requireValue(validated.scene(scene) || (allowMissingScene && scene === null), "validated A06 scene required");
    requireValue(
      extrapolationLimit >= 0 &&
        extrapolationLimit <= 0.1 &&
        staleAfter >= extrapolationLimit &&
        staleAfter <= 1 &&
        historySeconds >= (scene?.config.maxDelay ?? 2) + 0.1 &&
        historySeconds <= largestHistorySeconds,
      "history/age budgets",
    );
    this.scene = scene;
    if (headDirections) this.headDirections = true;
    this.validateSampledMotion = validateSampledMotion;
    if(preserveSourceHistoryOnListenerCut)this.preserveSourceHistoryOnListenerCut=true;
    if(roadScattering)this.roadScattering=true;
    if(scatteredReflectionDelay!==undefined){
      requireValue(roadScattering&&Number.isFinite(scatteredReflectionDelay)&&scatteredReflectionDelay>0&&
        scatteredReflectionDelay<=bounds.delay,'scattered reflection flight window');
      this.scatteredReflectionDelay=scatteredReflectionDelay;
    }
    this.staleAfter = staleAfter;
    this.extrapolationLimit = extrapolationLimit;
    this.historySeconds = historySeconds;
    this.records = [];
    this.candidates = scene ? candidatePaths(scene) : [];
    this.geometryEpoch = 0;
    this.previous = new Map();
    this.processingSettings=null;
    this.prepareSequence=0;this.completedPrepareSequence=0;
    // The worker opts in only when a visual update is due. These references are
    // never consumed by the renderer or used to make an acoustic decision.
    this.captureSoundMap=false;this.soundMapState=null;
    this.epoch = 0;
    this.session = null;
    this.stats = {
      observations: 0,
      updates: 0,
      resets: 0,
      staleUpdates: 0,
      missingPast: 0,
      queries: 0,
      surfaceTests: 0,
      rejectedPaths: 0,
      prunedPaths: 0,
      maximumAgeSeconds: 0,
      sceneReplacements: 0,
      inFlightActive: 0,
    };
  }
  prepareInstalledSceneCandidates01(scene) {
    requireValue(validated.scene(scene)&&scene.observationModel?.kind==='conditional-installed-static-model',
      'validated installed scene candidate preparation');
    const settings={...this.processingSettings};
    const candidates=candidatePaths(scene,{maxReflectors:settings.maxReflectors??scene.config.maxReflectors});
    const bounded=this.#boundedForScene01(scene,candidates,settings);
    const capability=Object.freeze({candidateCount:candidates.length});
    this.#preparedSceneCandidates01.set(capability,{scene,settings,candidates,bounded});
    return capability;
  }
  replaceScene(scene, { preserveIdenticalReflectors = false, preparedCandidates01 = null } = {}) {
    requireValue(scene === null || validated.scene(scene), 'validated replacement scene');
    requireValue(!scene || this.historySeconds>=scene.config.maxDelay+.1,'replacement delay exceeds retained history');
    requireValue(typeof preserveIdenticalReflectors === 'boolean', 'explicit coverage-only preservation option');
    if(preserveIdenticalReflectors){
      requireValue(this.scene&&scene&&!this.scene.observationModel&&!scene.observationModel&&
        this.scene.tile?.coverage==='complete-synthetic'&&scene.tile?.coverage==='complete-synthetic'&&
        this.scene.tile.missingRegions.length===0&&scene.tile.missingRegions.length===0&&
        JSON.stringify(this.scene.tile.surfaces)===JSON.stringify(scene.tile.surfaces)&&
        JSON.stringify(this.scene.materials)===JSON.stringify(scene.materials)&&
        JSON.stringify(this.scene.config)===JSON.stringify(scene.config)&&this.scene.coordinateSpace===scene.coordinateSpace,
        'coverage-only preservation requires exactly identical complete finite reflectors, materials and propagation settings');
    }
    // Equal tile geometry and times can carry different coverage regions.
    // Reuse only the same already-validated coverage object.
    const prepared=this.#preparedSceneCandidates01.get(preparedCandidates01);
    if(prepared)this.#preparedSceneCandidates01.delete(preparedCandidates01);
    if (scene?.geometryKey === this.scene?.geometryKey &&
      scene?.observationModel?.workset?.regions01 === this.scene?.observationModel?.workset?.regions01 &&
      !!scene?.config.lateFacadeScatter === !!this.scene?.config.lateFacadeScatter &&
      !!scene?.config.smallCapsuleObstruction === !!this.scene?.config.smallCapsuleObstruction) return;
    const stableInstalledWorld=this.scene?.observationModel?.kind==='conditional-installed-static-model'&&
      scene?.observationModel?.kind==='conditional-installed-static-model'&&
      this.scene.observationModel.sourceCatalogueSHA256===scene.observationModel.sourceCatalogueSHA256&&
      this.scene.tile.id===scene.tile.id;
    this.scene = scene;
    this.authoredFiniteEdge01?.prepareScene(scene);
    const coveredRoadCandidates=this.authoredCoveredRoad01?.prepareScene(scene);
    this.clearEndedEmissions();
    const settings=this.processingSettings;
    const preparedCandidateUsed=!!prepared&&prepared.scene===scene&&
      prepared.settings.maxReflectors===settings?.maxReflectors&&prepared.settings.pathBudget===settings?.pathBudget&&
      prepared.settings.earlyReflections===settings?.earlyReflections&&prepared.settings.boundedProposals===settings?.boundedProposals;
    this.candidates = preparedCandidateUsed?prepared.candidates:
      scene ? candidatePaths(scene,settings?{maxReflectors:settings.maxReflectors}:{}) : [];
    this.#boundedCandidates=preparedCandidateUsed?prepared.bounded:this.#boundedForScene01(scene,this.candidates,settings);
    this.geometryEpoch++;
    // A geometry replacement changes reflector identity, not the existing
    // direct arrival history. Preserve its retarded-time rate/smoothing.
    if(!preserveIdenticalReflectors){const candidates=stableInstalledWorld?new Set((coveredRoadCandidates?.length?[...this.candidates,...coveredRoadCandidates]:this.candidates)
        .map(c=>c.continuityId??c.id)):null;
      for(const [id,value] of this.previous)if(!id.includes(':direct:g')&&(!candidates||!candidates.has(value.candidateId)))this.previous.delete(id);}
    this.stats.sceneReplacements++;
    return preparedCandidateUsed;
  }
  setProcessingSettings({pathBudget,maxReflectors,earlyReflections=true,boundedProposals=false}) {
    requireValue(Number.isInteger(pathBudget)&&pathBudget>=1&&pathBudget<=64&&
      Number.isInteger(maxReflectors)&&maxReflectors>=1&&maxReflectors<=16&&typeof earlyReflections==='boolean'&&
      typeof boundedProposals==='boolean'&&(!boundedProposals||pathBudget===12),'bounded acoustic processing settings');
    const rebuild=this.processingSettings?.maxReflectors!==maxReflectors;
    const changed=rebuild||this.processingSettings?.pathBudget!==pathBudget||this.processingSettings?.earlyReflections!==earlyReflections||
      (this.processingSettings?.boundedProposals===true)!==boundedProposals;
    if(changed)this.prepareSequence++;
    this.processingSettings={pathBudget,maxReflectors,earlyReflections,...(boundedProposals?{boundedProposals:true}:{})};
    if(rebuild&&this.scene)this.candidates=candidatePaths(this.scene,{maxReflectors});
    if(changed)this.#boundedCandidates=this.#boundedForScene01(this.scene,this.candidates,this.processingSettings);
    // Quality/backend changes do not change geometric identity or PCM history.
  }
  #boundedForScene01(scene,candidates,settings){
    return settings?.boundedProposals&&settings.earlyReflections&&candidates.length>settings.pathBudget
      ? boundedReflectionProposals(scene,candidates,settings.pathBudget):null;
  }
  observe(snapshot) {
    requireValue(
      snapshot &&
        Number.isFinite(snapshot.time) &&
        snapshot.time >= 0 &&
        snapshot.time <= 86400,
      "observation time",
    );
    requireValue(
      typeof snapshot.session === "string" &&
        /^[\w:-]{1,64}$/.test(snapshot.session),
      "session",
    );
    const generation = snapshot.generation ?? 1;
    requireValue(
      Number.isSafeInteger(generation) && generation > 0,
      "adapter generation",
    );
    const session = snapshot.session + ":" + generation;
    const changing = this.session !== session;
    const cameraCut = changing && this.preserveSourceHistoryOnListenerCut && this.sourceSession === snapshot.session;
    const previous = !changing || cameraCut ? this.records.at(-1) : null;
    requireValue(
      !previous || snapshot.time - previous.time >= 1 / observationRateLimit - 1e-9,
      "duplicate/out-of-order or excessive-rate observation",
    );
    requireValue(
      Array.isArray(snapshot.sources) && snapshot.sources.length <= 16,
      "source budget",
    );
    const sources = {};
    for (const s of snapshot.sources) {
      requireValue(
        typeof s.id === "string" &&
          /^[\w:-]{1,64}$/.test(s.id) &&
          !sources[s.id],
        "source identity",
      );
      sources[s.id] = state(s);
    }
    const listener = state(snapshot.listener);
    if (snapshot.paused) listener.valid = false;
    if (previous) {
      const check = (track, old, next) => {
        if (
          !old ||
          !next ||
          !old.valid ||
          !next.valid ||
          old.generation !== next.generation
        )
          return;
        // The private powertrain adapter validates raw acquisitions on their
        // own clocks. The render reserve can fill five 10.67 ms blocks in
        // one burst, so their frame index does not measure observed motion.
        const sampled = this.validateSampledMotion && old.motionTime !== null && next.motionTime !== null;
        const elapsed = sampled ? next.motionTime - old.motionTime : snapshot.time - previous.time;
        const distance = length(next.position.map((x, i) => x - old.position[i]));
        const speed = elapsed > 0 ? distance / elapsed : distance <= 1e-9 ? 0 : Infinity;
        if (elapsed < 0 || speed > 100 + 1e-6) {
          const identity = next.motionIdentity ? ` id=${next.motionIdentity}` : "";
          const render = `${previous.time.toFixed(5)}->${snapshot.time.toFixed(5)}`;
          const observation = `${old.motionObservation ?? "?"}->${next.motionObservation ?? "?"}`;
          const query = `${old.motionTime?.toFixed(5) ?? "?"}->${next.motionTime?.toFixed(5) ?? "?"}`;
          throw Error(`undeclared position discontinuity: causal-render ${track}${identity} g=${next.generation} render=${render} obs=${observation} query=${query} speed=${speed.toFixed(2)} basis=${sampled ? "sample" : "frame"}`);
        }
        requireValue(
          dot(old.forward, next.forward) > -0.99 &&
            dot(old.up, next.up) > -0.99,
          "orientation discontinuity requires generation",
        );
      };
      if(!changing)check("listener", previous.listener, listener);
      for (const [id, next] of Object.entries(sources))
        check(`source ${id}`, previous.sources[id], next);
    }
    requireValue(this.epoch < 1000000, "session restart budget");
    if (changing) {
      this.clearEndedEmissions();
      if(!cameraCut){
        this.records = [];
        this.#sourceKeys.clear();
        if(this.preserveSourceHistoryOnListenerCut){
          this.sourceSession=snapshot.session;
          this.sourceEpoch=this.epoch+1;
        }
      }
      this.#listenerKeys=[];
      this.#rankedCandidates=this.#rankedSelector=null;
      this.previous.clear();
      this.session = session;
      this.epoch++;
      this.stats.resets++;
    }
    this.records.push({ time: snapshot.time, listener, sources });
    // The time and generation of an accepted observation are fixed. Each
    // emitter keeps its own sparse history, including gaps and generation cuts.
    const key=(s,epoch)=>Object.freeze({...s,time:snapshot.time,generation:epoch*4294967296+s.generation});
    this.#listenerKeys.push(key(listener,this.epoch));
    for(const [id,s] of Object.entries(sources)){
      let history=this.#sourceKeys.get(id);
      if(!history){history=[];this.#sourceKeys.set(id,history);}
      history.push(key(s,this.sourceEpoch??this.epoch));
    }
    while (
      this.records.length > Math.max(1024,Math.ceil(this.historySeconds*observationRateLimit)+2) ||
      (this.records.length > 2 &&
        this.records[1].time < snapshot.time - this.historySeconds)
    ){
      const expired=this.records.shift();
      if(this.#listenerKeys[0]?.time===expired.time)this.#listenerKeys.shift();
      for(const id of Object.keys(expired.sources)){
        const history=this.#sourceKeys.get(id);
        history.shift();
        if(!history.length)this.#sourceKeys.delete(id);
      }
    }
    this.stats.observations++;
  }
  endEmission(sourceId,terminalPose,lastEmissionFrame,validUntilGeometryMs,authority=null,owner=null) {
    const current=this.records.at(-1),history=this.#sourceKeys.get(sourceId);
    const scene=this.scene,terminalTime=(lastEmissionFrame+1)/FS;
    if(!scene?.tile||!current?.listener.valid||!current.sources[sourceId]?.valid||!history?.length||
      !Number.isInteger(lastEmissionFrame)||lastEmissionFrame<0||
      terminalTime<=current.time||terminalTime-current.time>inFlightBlockFrames/FS+1e-9||
      !Number.isFinite(validUntilGeometryMs)||validUntilGeometryMs<=scene.tile.createdAt||
      authority!==null&&typeof authority!=='function')return null;
    if(this.#endedEmissions.has(sourceId)||this.#endedEmissions.size>=maximumEndedEmitters)return null;
    const source=current.sources[sourceId],terminal=state(terminalPose);
    if(!terminal.valid||terminal.generation!==source.generation||source.roadScatter||
      length(terminal.position.map((v,i)=>v-source.position[i]))>100*(terminalTime-current.time)+1e-6||
      dot(terminal.forward,source.forward)<=-.99||dot(terminal.up,source.up)<=-.99)return null;
    // Take the continuous suffix of the already observed generation. The
    // terminal pose contributes a geometric endpoint, never a new PCM frame.
    const generation=history.at(-1).generation;
    let first=history.length-1;
    while(first>0&&history[first-1].generation===generation&&history[first-1].valid&&
      history[first].time-history[first-1].time<=this.extrapolationLimit+1e-9)first--;
    const keys=history.slice(first);
    keys.push(Object.freeze({...terminal,time:terminalTime,generation}));
    const evidence=Object.freeze({geometryKey:scene.geometryKey,lastEmissionFrame,
      ...(owner?{owner:Object.freeze({...owner})}:{}),
      validUntilGeometryMs:Math.min(validUntilGeometryMs,tileValidUntil(scene.tile))});
    this.#endedEmissions.set(sourceId,{generation,id:sourceId,evidence,authority,track:{keys,discontinuityGuard:.05},
      reclaimAt:lastEmissionFrame/FS+scene.config.maxDelay});
    this.stats.inFlightActive=this.#endedEmissions.size;
    return {generation,evidence};
  }
  clearEndedEmissions(){
    this.#endedEmissions.clear();
    this.stats.inFlightActive=0;
  }
  pruneEndedEmissions(now,geometryTimeMs){
    for(const [id,drain] of this.#endedEmissions)
      if(now>drain.reclaimAt||!Number.isFinite(geometryTimeMs)||drain.authority&&!drain.authority()||
        geometryTimeMs+inFlightBlockFrames*1000/FS>drain.evidence.validUntilGeometryMs)this.#endedEmissions.delete(id);
    this.stats.inFlightActive=this.#endedEmissions.size;
  }
  permitsEndedPath(path){return this.#endedEmissions.get(path.sourceId)?.evidence===path.inFlight;}
  track(kind, id, now) {
    const track=this.#retainedTrack(kind,id,now);
    return track?{...track,keys:track.keys.map(k=>({...k}))}:null;
  }
  #retainedTrack(kind,id,now){
    const history=kind==='listener'?this.#listenerKeys:this.#sourceKeys.get(id);
    if(!history?.length)return null;
    const last = history.at(-1),
      age = now - last.time;
    if (age < -1e-8) throw Error("future observation rejected");
    if (
      age > this.extrapolationLimit + 1e-8 ||
      age > this.staleAfter ||
      !last.valid
    )
      return null;
    const keys=history.slice();
    if (age > 1e-9)
      keys.push({
        ...last,
        time: now,
        position: last.position.map((x, i) => x + last.velocity[i] * age),
      });
    return { keys, discontinuityGuard: 0.05 };
  }
  prepareUpdate(now, { geometryTimeMs } = {}) {
    requireValue(Number.isFinite(now) && now >= 0, "arrival time");
    this.stats.updates++;
    const prepareSequence=++this.prepareSequence,observations=this.stats.observations;
    const latest = this.records.at(-1), paths=[],sourceGenerations={};
    const soundMap=this.captureSoundMap?{now,geometryTimeMs:geometryTimeMs??(this.scene?.tile?this.scene.tile.createdAt+now*1000:null),
      latest,listener:null,sources:[],candidates:[],unavailableSources:[],reason:null}:null;
    if(soundMap)this.soundMapState=soundMap;
    if (!latest){this.availablePaths=0;
      if(soundMap)soundMap.reason='observation-unavailable';
      return {prepareSequence,observations,terminal:{
        frame: Math.round(now * FS),
        paths,
        sourceGenerations,
        stats: { ...this.stats },
        ageSeconds: null,
      }};}
    const age = now - latest.time;
    // Source history identity exists even while the listener presentation buffer
    // warms. Delaying this tag until a listener becomes valid discards real PCM.
    for (const [id, current] of Object.entries(latest.sources))
      sourceGenerations[id] = (this.sourceEpoch??this.epoch) * 4294967296 + current.generation;
    requireValue(age >= -1e-8, "future observation rejected");
    this.stats.maximumAgeSeconds = Math.max(this.stats.maximumAgeSeconds, age);
    const listener = this.#retainedTrack("listener", null, now);
    if(soundMap)soundMap.listener=listener?.keys.at(-1)??null;
    if (!listener || !this.scene) {
      this.clearEndedEmissions();
      if(soundMap){
        soundMap.reason=!listener?'listener-unavailable':'geometry-unavailable';
        for(const id of Object.keys(latest.sources)){
          const track=this.#retainedTrack('source',id,now);
          if(track)soundMap.sources.push({id,...track.keys.at(-1)});
          else soundMap.unavailableSources.push({id,reason:'source-history-unavailable'});
        }
      }
      this.availablePaths=0;
      this.stats.staleUpdates++;
      return {prepareSequence,observations,terminal:{
        frame: Math.round(now * FS),
        paths,
        sourceGenerations,
        stats: { ...this.stats },
        ageSeconds: age,
      }};
    }
    const sources=[],segments=[];
    const preparePath=prepareReceiver(this.scene,listener,now,geometryTimeMs);
    const ranked=this.reflectionPolicy==='fleet-ranked-reflections'&&this.processingSettings?.earlyReflections!==false&&
      this.scene.config.installedReflectionTrains===true&&this.scene.observationModel?.kind==='conditional-installed-static-model';
    if(ranked&&this.#rankedCandidates!==this.candidates){
      this.#rankedCandidates=this.candidates;
      this.#rankedSelector=fleetReflectionSelector(this.scene,this.candidates);
    }
    if(this.#endedEmissions.size)this.pruneEndedEmissions(now,geometryTimeMs??this.scene.tile.createdAt+now*1000);
    const prepareSource=(id,current,track,drain=null)=>{
      if (!track) {if(soundMap)soundMap.unavailableSources.push({id,reason:'source-history-unavailable'});return;}
      if(soundMap)soundMap.sources.push({id,...track.keys.at(-1)});
      const source = { track, directivity: current.directivity, nearFieldRadius: current.nearFieldRadius }, plans=[];
      if (current.roadExhaust) source.roadExhaust = true;
      const baseCandidates=this.#boundedCandidates??
        (ranked?this.#rankedSelector(id,current.generation,track.keys.at(-1).position,listener.keys.at(-1).position,now):this.candidates);
      const coveredRoad=this.authoredCoveredRoad01;
      const late=coveredRoad?.sourceIds.includes(id)?coveredRoad.prepareScene(this.scene):null;
      const candidates=late?.length?[...baseCandidates,...late]:baseCandidates;
      for (const candidate of candidates) {
        if(this.processingSettings?.earlyReflections===false&&candidate.surfaces.length)continue;
        const plan=preparePath(source,candidate),queries=pathSegments(plan),offset=segments.length;
        if(drain&&offset+queries.length>16384)continue;
        segments.push(...queries);
        // A worker-selected support can reach the adjacent finite face as
        // the emitter moves. Report the ordered faces used for this solution.
        plans.push({plan,candidate:plan.candidate??candidate,offset,count:queries.length});
      }
      sources.push({id,track,plans,drain,...(this.roadScattering&&current.roadScatter?{roadScatter:true}:{})});
    };
    for(const [id,current] of Object.entries(latest.sources)){
      if(this.#endedEmissions.get(id)?.generation===sourceGenerations[id])continue;
      prepareSource(id,current,this.#retainedTrack("source",id,now));
    }
    for(const drain of this.#endedEmissions.values())prepareSource(drain.id,drain.track.keys.at(-2),drain.track,drain);
    requireValue(segments.length<=16384,'bounded prepared visibility workload');
    return {prepareSequence,observations,now,age,paths,sourceGenerations,sources,segments,scene:this.scene,geometryEpoch:this.geometryEpoch,soundMap,
      ...(this.authoredFiniteEdge01?{wedgeListener:listener,wedgeGeometryTimeMs:geometryTimeMs}:{})};
  }
  completeUpdate(frame,queries=null) {
    requireValue(frame.prepareSequence===this.prepareSequence&&frame.prepareSequence>this.completedPrepareSequence&&
      frame.observations===this.stats.observations,'superseded or out-of-generation prepared acoustic frame');
    if(frame.terminal){this.completedPrepareSequence=frame.prepareSequence;return frame.terminal;}
    const {now,age,paths,sourceGenerations,sources}=frame;
    requireValue(frame.scene===this.scene&&frame.geometryEpoch===this.geometryEpoch,'out-of-generation prepared acoustic frame');
    this.completedPrepareSequence=frame.prepareSequence;
    let availablePaths=0;
    const installed=frame.scene.observationModel?.kind==='conditional-installed-static-model';
    const evidence=installed&&this.captureInstalledPaths01&&Math.round(now*FS/512)%16===0?{
      frame:Math.round(now*FS),session:frame.scene.tile.session,generation:frame.scene.tile.version,
      observationKey:frame.scene.tile.observationKey,direct:[],reflected:[]}:null;
    const reasons=evidence?new Map(frame.scene.tile.missingRegions.map(r=>[r.id,r.reason])):null;
    const evidenceMaterialBasis=evidence?basis=>basis?.map(m=>({...m,
      observedMaterialId:frame.scene.tile.surfaces.find(s=>s.id===m.surface)?.material.observedId??null}))??null:null;
    for(const {id,track,plans,roadScatter,drain} of sources){
      const eligible=[];
      let laterReturns;
      const parents=roadScatter&&!frame.scene.directPath&&
        (installed||frame.scene.tile.coverage==='complete-synthetic')?new Map():null;
      let solvedSupports;
      for(const {plan,candidate,offset} of plans){
        const p=finishPath(plan,queries,this.stats,offset);
        if(evidence&&candidate.surfaces.length===0&&evidence.direct.length<6){
          evidence.direct.push({sourceId:id,status:p.status,visibility:p.visibility??null,
           source:plan.state?.position??null,listener:plan.listener?.position??null,distance:p.distance??null,delay:p.delay??null,
           arrivalDirection:p.arrivalDirection??null,bands:p.bands??null,materialBasis:evidenceMaterialBasis(p.materialBasis),
           ...(p.coverageLegs01?{coverageLegs01:p.coverageLegs01}:{}),
           knownHits:p.hits?.length??0,uncertainty:[...new Set(p.unmappedRegions?.map(key=>reasons.get(key))??[])]});
        }
        if(installed&&candidate.surfaces.length===0&&p.status==='blocked-no-modelled-path')
          this.#installedPropagation01.directBlocks++;
        if(installed&&candidate.surfaces.length===0&&p.status==='unknown'&&p.hits?.length)
          this.#installedPropagation01.directWithheldWithKnownHit++;
        const visual=frame.soundMap?{sourceId:id,plan,candidate,result:p,reason:p.status,identity:null}:null;
        if(visual)frame.soundMap.candidates.push(visual);
        const support = candidate.continuityId;
        const coveredRoad = this.authoredCoveredRoad01 && support?.startsWith(authoredCoveredRoadPrefix01);
        if (
          p.status !== "renderable" ||
          p.generation !== (drain?.generation??sourceGenerations[id]) ||
          drain&&((!coveredRoad&&p.emissionTime*FS>=drain.evidence.lastEmissionFrame+1)||
            p.visibility==='conditional-direct-unknown-coverage')
        ) {
          this.stats.rejectedPaths++;
          if(visual&&p.status==='renderable')visual.reason='source-generation-unavailable';
          continue;
        }
        if (p.emissionTime < track.keys[0].time - 1e-9) {
          this.stats.missingPast++;
          if(visual)visual.reason='source-history-unavailable';
          continue;
        }
        // Adjacent finite faces can carry the same acoustic arrival. Preserve
        // the read cursor across their shared edge, while reporting the face
        // that actually passed this block's geometry and visibility checks.
        if (support && solvedSupports?.has(support)) {
          this.stats.rejectedPaths++;
          if (visual) visual.reason = 'duplicate-support-arrival';
          continue;
        }
        // Receiver cuts start new arrival cursors. The old cursor releases
        // through the mixer while both still refer to the same emission.
        const receiver = this.preserveSourceHistoryOnListenerCut ? ":receiver" + this.epoch : "";
        const identity = id + receiver + ":" + (support ?? candidate.id) + ":g" + p.generation +
            (this.scene.observationModel && p.order ? this.scene.observationModel.kind==='conditional-installed-static-model'?
              ':world'+this.scene.observationModel.sourceCatalogueSHA256.slice(0,24):':geometry' + this.geometryEpoch : ''),
          previous = this.previous.get(identity);
        let rate =
          previous && now > previous.time
            ? (p.emissionTime - previous.emissionTime) / (now - previous.time)
            : 1;
        if (!Number.isFinite(rate) || rate < 0.25 || rate > 3) {
          this.stats.rejectedPaths++;
          if(visual)visual.reason='emission-rate-outside-budget';
          continue;
        }
        if(coveredRoad&&drain&&p.emissionTime*FS-rate*coveredRoadInterpolationDelayFrames01>=drain.evidence.lastEmissionFrame+1){
          this.stats.rejectedPaths++;
          if(visual)visual.reason='source-generation-unavailable';
          continue;
        }
        this.previous.set(identity, {
          time: now,
          emissionTime: p.emissionTime,
          ...(this.scene.observationModel?.kind==='conditional-installed-static-model'?{candidateId:support??candidate.id}:{}),
        });
        if (support) (solvedSupports ??= new Set()).add(support);
        if(visual){visual.identity=identity;visual.reason='path-budget';}
        const entry={
          id: identity,
          ...(support ? {candidateId: candidate.id} : {}),
          ...(coveredRoad ? {authoredCoveredRoad01:true,interpolationDelayFrames:coveredRoadInterpolationDelayFrames01} : {}),
          sourceId: id,
          generation: p.generation,
          emissionFrame: p.emissionTime * FS,
          rate,
          bands: p.bands,
          pan: p.pan,
          arrivalDirection: p.arrivalDirection,
          ...(this.headDirections && { arrivalHeadDirection: headArrivalDirection(p.arrivalDirection,
            plan.listener.right, plan.listener.forward, plan.listener.up) }),
          ...(this.scene.directPath||this.scene.observationModel?{arrivalOrigin:p.points.at(-1)??plan.state.position}:{}),
          ...(evidence&&p.order?{diagnosticReflection:{source:plan.state.position,listener:plan.listener.position,
            bouncePoints:p.points,materialBasis:evidenceMaterialBasis(p.materialBasis)}}:{}),
          distance: p.distance,
          delay: p.delay,
          order: p.order,
          ...(p.coverageLegs01?{coverageLegs01:p.coverageLegs01}:{}),
          ...(drain?{inFlight:drain.evidence}:{}),
          ...(p.visibility==='conditional-direct-unknown-coverage'?{coverageFallback:'conditional-direct-unknown-coverage'}:{}),
        };
        if(coveredRoad) (laterReturns??=[]).push(entry);
        else {
          eligible.push(entry);
          if(parents&&p.order>0&&roadScatterSupport(plan,p))parents.set(identity,{plan,p});
        }
      }
      const strongestFirst=(a,b)=>Math.max(...b.bands)-Math.max(...a.bands)||a.id.localeCompare(b.id);
      eligible.sort(strongestFirst);
      // Spend only unoccupied path budget on the extra authored returns.
      if(laterReturns)eligible.push(...laterReturns.sort(strongestFirst));
      availablePaths=Math.max(availablePaths,eligible.length);
      const budget=this.processingSettings?.pathBudget??this.scene.config.maxPaths;
      // An explicitly extended scatter window reserves its taps inside the
      // maximum path capacity. Lower settings already have room for them.
      const lateFacadeScatter = !!parents && this.scene.config.lateFacadeScatter === true;
      const reserveScatter = parents && (budget <= 64 - roadScatterLimit ||
        this.scatteredReflectionDelay !== undefined || lateFacadeScatter);
      const scatterCapacity=roadScatterLimit+Number(lateFacadeScatter);
      const specularBudget = reserveScatter
        ? this.processingSettings?.boundedProposals ? budget-scatterCapacity : Math.min(budget,64-scatterCapacity)
        : budget;
      // Explicit quality selection reserves a valid direct contribution rather
      // than allowing stronger reflections to evict its continuous identity.
      if(this.processingSettings){const direct=eligible.findIndex(p=>p.order===0);if(direct>0)eligible.unshift(...eligible.splice(direct,1));}
      const remaining=drain?Math.max(0,specularBudget-paths.filter(p=>p.sourceId===id).length):specularBudget;
      this.stats.prunedPaths += Math.max(
        0,
        eligible.length - remaining,
      );
      const chosen=eligible.slice(0,remaining);
      if(reserveScatter){
        // Prefer one early and the deeper routes as finite supports for
        // quiet later arrivals.
        const reflected=chosen.filter(x=>parents.has(x.id));
        const firstOrder=reflected.find(x=>x.order===1);
        const supports=[...(firstOrder?[firstOrder]:[]),
          ...reflected.filter(x=>x!==firstOrder).sort((a,b)=>b.order-a.order)].slice(0,roadScatterLimit);
        for(const parent of supports){
          const {plan,p}=parents.get(parent.id);
          const result=roadScatterFromReflection(plan,p,this.stats,this.scatteredReflectionDelay);
          // The material already allocates part of the reflected energy to
          // scatter. Geometry can let that energy escape, or the probes can
          // be unqualified. Neither case restores it to the sharp return.
          parent.scatterReferenceBand=parent.bands[0];
          parent.bands=roadScatterEarlyBands(parent.bands);
          const later = lateFacadeScatter && parent === firstOrder
            ? roadScatterLaterFromReflection(plan, p, this.stats, this.scatteredReflectionDelay)
            : null;
          const returns = result ? [result] : [];
          if (later) returns.push(later);
          for (const arrival of returns) {
            const {response,candidate,plan:arrivalPlan}=arrival;
            // Related arrivals share the parent surface scattering allocation.
            const bands = result && later ? response.bands.map(band =>
              band * (arrival === later ? .5 : Math.sqrt(.75))) : response.bands;
            const identity=parent.id+':scatter:'+candidate.id.split(':').at(-1);
            const previous=this.previous.get(identity);
            const rate=previous&&now>previous.time?
              (response.emissionTime-previous.emissionTime)/(now-previous.time):1;
            if(!Number.isFinite(rate)||rate<.25||rate>3)continue;
            this.previous.set(identity,{time:now,emissionTime:response.emissionTime,
              candidateId:candidate.continuityId??plan.candidate.id});
            chosen.push({
              id:identity,candidateId:candidate.id,sourceId:id,generation:response.generation,
              emissionFrame:response.emissionTime*FS,rate,bands,pan:response.pan,
              arrivalDirection:response.arrivalDirection,arrivalOrigin:response.points.at(-1),
              ...(this.headDirections && { arrivalHeadDirection: headArrivalDirection(response.arrivalDirection,
                arrivalPlan.listener.right, arrivalPlan.listener.forward, arrivalPlan.listener.up) }),
              distance:response.distance,delay:response.delay,order:response.order,
              ...(response.coverageLegs01?{coverageLegs01:response.coverageLegs01}:{}),
              scatter:true,scatterReferenceBand:parent.scatterReferenceBand,
              ...(evidence?{diagnosticReflection:{source:arrivalPlan.state.position,listener:arrivalPlan.listener.position,
                bouncePoints:response.points,materialBasis:evidenceMaterialBasis(response.materialBasis)}}:{})
            });
            if(frame.soundMap)frame.soundMap.candidates.push({sourceId:id,plan:arrivalPlan,candidate,result:response,
              reason:'path-budget',identity});
          }
        }
      }
      if(evidence)for(const p of chosen)if(p.order&&evidence.reflected.length<6)evidence.reflected.push({
       sourceId:id,distance:p.distance,delay:p.delay,arrivalDirection:p.arrivalDirection,arrivalOrigin:p.arrivalOrigin,
       bands:p.bands,...(p.coverageLegs01?{coverageLegs01:p.coverageLegs01}:{}),
       ...(p.scatter?{scatter:true}:{}),...p.diagnosticReflection});
      const wedge=this.authoredFiniteEdge01?.path(frame.scene,{sourceId:id,track,listenerTrack:frame.wedgeListener,
        time:now,geometryTimeMs:frame.wedgeGeometryTimeMs,generation:drain?.generation??sourceGenerations[id],
        geometrical:chosen,receiverEpoch:this.epoch,inFlight:drain?.evidence});
      if(wedge){
        paths.push(wedge);
        if(frame.soundMap)frame.soundMap.candidates.push({sourceId:id,identity:wedge.id,wedge});
      }else paths.push(...chosen);
      if(installed)for(const p of chosen)if(p.order>0)this.#installedPropagation01.selectedReflections++;
    }
    // Old path-rate records are bounded independently from telemetry lifetime.
    for (const [id, p] of this.previous)
      if (now - p.time > this.historySeconds) this.previous.delete(id);
    this.availablePaths=availablePaths;
    if(evidence)this.lastInstalledPaths01=evidence;
    return {
      frame: Math.round(now * FS),
      paths,
      sourceGenerations,
      stats: { ...this.stats },
      ageSeconds: age,
    };
  }
  update(now,options={}){return this.completeUpdate(this.prepareUpdate(now,options));}
  async updateAccelerated(now,options,backend,stages){
    const began=stages?performance.now():0,pruned=this.stats.prunedPaths;
    const frame=this.prepareUpdate(now,options);
    if(stages)stages.candidatePreparationMs+=performance.now()-began;
    if(frame.terminal)return this.completeUpdate(frame);
    const visibilityAt=stages?performance.now():0;
    const queries=frame.scene.directPath?null:await backend.query(frame.scene.tile,frame.segments,{generation:frame.geometryEpoch});
    const selectionAt=stages?performance.now():0;
    const control=this.completeUpdate(frame,queries);
    if(stages){
      stages.visibilityMs+=selectionAt-visibilityAt;
      stages.pathSelectionMs+=performance.now()-selectionAt;
      for(const source of frame.sources)stages.proposed+=source.plans.length;
      stages.segments+=frame.segments.length;
      stages.eligible+=control.paths.length+this.stats.prunedPaths-pruned;
      stages.selected+=control.paths.length;
    }
    return control;
  }
}

function writeSourceFrame(sources, write, frame, sampleIndex, lowK, highK) {
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i],
      x = s.input[sampleIndex];
    requireValue(Number.isFinite(x) && Math.abs(x) <= 1, "invalid dry PCM");
    s.low += lowK * (x - s.low);
    s.upper += highK * (x - s.upper);
    let low=s.low, upper=s.upper;
    const poles=s.additionalBandPoles;
    if(poles){
      // Cascaded causal low-passes narrow the high-frequency leakage
      // from strongly weighted lower bands over long routes. Keep the
      // telescoping low + (upper-low) + (dry-upper) reconstruction.
      for(let k=0;k<poles.length;k+=2){
        low=poles[k]+=lowK*(low-poles[k]);
        upper=poles[k+1]+=highK*(upper-poles[k+1]);
      }
    }
    if(s.finiteEdgeHistory01)writeFiniteEdgeHistory01(s.finiteEdgeHistory01,write,x,s.generation,frame);
    s.bands[0][write] = low;
    s.bands[1][write] = upper - low;
    s.bands[2][write] = x - upper;
    s.frames[write] = frame;
    s.generations[write] = s.generation;
  }
}

function advanceArrivalCursor(renderer, slot, frame, measureSpatialSteps) {
  const previousRate = slot.previousReadRate;
  if(renderer.continuousRates){
    slot.rate += renderer.smooth * (slot.rateTarget - slot.rate);
    slot.correction += renderer.smooth * ((slot.correctionLeft > 0 ? slot.correctionTarget : 0) - slot.correction);
  }
  const requestedRate = slot.rate + (renderer.continuousRates||slot.correctionLeft>0?slot.correction:0);
  // Smoothed approach Doppler cannot advance past the next emitted dry
  // sample when distance reaches zero. Bound the cursor slope, not PCM:
  // no future samples, silent fallback, ring reset or added delay buffer.
  const readRate=renderer.continuousRates?Math.min(requestedRate,Math.max(0,frame+1-slot.cursor)):requestedRate;
  if(readRate<requestedRate-1e-12){
    renderer.stats.causalRateBoundFrames++;
    if(renderer.stats.firstCausalRateBoundFrame<0)renderer.stats.firstCausalRateBoundFrame=frame;
    renderer.stats.lastCausalRateBoundFrame=frame;
    renderer.stats.maximumCausalRateReduction=Math.max(renderer.stats.maximumCausalRateReduction,requestedRate-readRate);
  }
  if(measureSpatialSteps&&previousRate!==null)renderer.stats.maximumRateStep = Math.max(renderer.stats.maximumRateStep, Math.abs(readRate - previousRate));
  slot.previousReadRate=readRate;
  slot.cursor = renderer.continuousRates?Math.min(frame+1,slot.cursor+readRate):slot.cursor+readRate;
  if (slot.correctionLeft > 0) slot.correctionLeft--;
}

function advanceArrivalGainAndPan(renderer, slot, gain, target, measureSpatialSteps, frame) {
  // The attack or release envelope is shared by all three bands.
  const oldLow=gain[0], oldMid=gain[1], oldHigh=gain[2];
  let lowGain, midGain, highGain;
  if (slot.releaseLeft) {
    const release=(slot.releaseLeft-1)/slot.releaseLeft;
    lowGain=oldLow*release; midGain=oldMid*release; highGain=oldHigh*release;
  } else if (slot.attackLeft) {
    const attack=1-(slot.attackLeft-1)/slot.attackTotal;
    lowGain=slot.attackTarget[0]*attack; midGain=slot.attackTarget[1]*attack; highGain=slot.attackTarget[2]*attack;
  } else {
    lowGain=oldLow+renderer.smooth*(target[0]-oldLow);
    midGain=oldMid+renderer.smooth*(target[1]-oldMid);
    highGain=oldHigh+renderer.smooth*(target[2]-oldHigh);
  }
  gain[0]=lowGain; gain[1]=midGain; gain[2]=highGain;
  if(measureSpatialSteps)renderer.stats.maximumGainStep=Math.max(renderer.stats.maximumGainStep,
    Math.abs(lowGain-oldLow),Math.abs(midGain-oldMid),Math.abs(highGain-oldHigh));
  if (slot.releaseLeft) slot.releaseLeft--;
  if(slot.attackLeft)slot.attackLeft--;
  const previousPan = slot.pan;
  if(slot.panTrajectoryLeft){
    const proposed=slot.pan+(slot.panTrajectoryFresh?0:slot.panStep),
      residual=slot.panKnown-proposed,
      followed=proposed+renderer.panResidualSmooth*residual,
      low=Math.min(slot.pan,slot.panKnown),high=Math.max(slot.pan,slot.panKnown);
    // A stale residual must not carry a descending trajectory past its
    // known endpoint, or move away from the current genuinely known pan.
    // This bounds the spatial parameter, never clips source/output PCM.
    slot.pan=Math.max(low,Math.min(high,followed));
    if(slot.pan!==followed)renderer.stats.panResidualBoundFrames++;
    slot.panKnown+=slot.panStep;slot.panTrajectoryLeft--;slot.panTrajectoryFresh=false;
    if(Math.abs(residual)>renderer.stats.maximumPanResidual){
      renderer.stats.maximumPanResidual=Math.abs(residual);renderer.stats.maximumPanResidualFrame=frame;
    }
    if(Math.abs(residual)>1e-6){
      renderer.stats.panResidualFrames++;
      if(renderer.stats.firstPanResidualFrame<0)renderer.stats.firstPanResidualFrame=frame;
      renderer.stats.lastPanResidualFrame=frame;
    }
    renderer.stats.panReconstructedFrames++;
  }else slot.pan += renderer.smooth * (slot.panTarget - slot.pan);
  if(measureSpatialSteps)renderer.stats.maximumPanStep = Math.max(renderer.stats.maximumPanStep, Math.abs(slot.pan - previousPan));
}

export class StreamingRenderer {
  #hasSeenPathControl = false;
  #needsSlotSweep = false;
  #steadyPanGains;
  #silentStartupEnd = 0;
  constructor({
    sourceIds = ["beacon"],
    maxPathsPerSource = 12,
    pathCapacityPerSource = maxPathsPerSource,
    historySeconds = 2.5,
    masterGain = 0.7,
    historyDiagnostics = false,
    generationReleaseGuard = false,
    sourcePressureGains = {},
    continuousRates = false,
    continuousTransitions = continuousRates,
    bandShape = 'legacy',
    spatialOutput = 'speakers',
  } = {}) {
    requireValue(
      sourceIds.length >= 1 &&
        sourceIds.length <= 16 &&
        new Set(sourceIds).size === sourceIds.length,
      "sources",
    );
    requireValue(
      Number.isInteger(maxPathsPerSource) &&
        maxPathsPerSource >= 1 &&
        maxPathsPerSource <= 64 &&
        Number.isInteger(pathCapacityPerSource) &&
        pathCapacityPerSource >= maxPathsPerSource &&
        pathCapacityPerSource <= 64 &&
        historySeconds >= 2.1 &&
        historySeconds <= largestHistorySeconds &&
        pcmHistoryBytes(historySeconds,sourceIds.length) <= maximumPcmHistoryBytes &&
        masterGain >= 0 &&
        masterGain <= 1,
      "DSP budgets",
    );
    requireValue(sourcePressureGains && typeof sourcePressureGains === "object" && !Array.isArray(sourcePressureGains) && Object.entries(sourcePressureGains).every(([id,gain]) => sourceIds.includes(id) && Number.isFinite(gain) && gain >= .25 && gain <= 4), "explicit bounded source pressure calibration");
    this.sourcePressureGains = Object.freeze(Object.fromEntries(sourceIds.map(id => [id,sourcePressureGains[id] ?? 1])));
    requireValue(bandShape==='legacy'||bandShape==='steep-four-pole','supported band shape');
    requireValue(['speakers', 'binaural', 'binaural-reference'].includes(spatialOutput), 'supported spatial output');
    if (spatialOutput !== 'speakers') {
      this.spatialOutput = spatialOutput;
      this.binaural = new BinauralOutput(spatialOutput);
    }
    const steeperBands=bandShape==='steep-four-pole';
    if(steeperBands)this.bandShape=bandShape;
    this.frame = 0;
    this.generationReleaseGuard = generationReleaseGuard;
    requireValue(typeof continuousRates==='boolean','continuous rate policy');
    this.continuousRates=continuousRates;
    requireValue(typeof continuousTransitions==='boolean','continuous transition policy');
    this.continuousTransitions=continuousTransitions;
    this.historyDiagnostics = historyDiagnostics
      ? {
          beforeStart: 0,
          future: 0,
          frameTag: 0,
          generationTag: 0,
          zeroWeightUnavailable: 0,
          affectedFrames: 0,
          firstFrame: -1,
          lastFrame: -1,
        }
      : null;
    this.masterGain = masterGain;
    // User output is attenuation of the existing calibrated mix, never a gain
    // boost or a source/emission command. Rings keep advancing while muted.
    this.outputGain=1;this.outputTarget=1;this.outputSmooth=1-Math.exp(-1/(.02*FS));
    this.historyFrames = Math.ceil(historySeconds * FS);
    this.maxPathsPerSource = maxPathsPerSource;
    this.pathCapacityPerSource = pathCapacityPerSource;
    this.pathLimit = sourceIds.length * maxPathsPerSource;
    this.pathCapacity = sourceIds.length * pathCapacityPerSource;
    this.sources = new Map(
      sourceIds.map((id) => [
        id,
        {
          id,
          pressureGain: this.sourcePressureGains[id],
          generation: 100001,
          bands: [
            new Float32Array(this.historyFrames),
            new Float32Array(this.historyFrames),
            new Float32Array(this.historyFrames),
          ],
          frames: new Int32Array(this.historyFrames).fill(-1),
          generations: new Float64Array(this.historyFrames),
          low: 0,
          upper: 0,
          ...(steeperBands && {additionalBandPoles:new Float64Array(6)}),
        },
      ]),
    );
    this.sourceList = [...this.sources.values()];
    // A second bank permits bounded old-path releases while a new path is introduced.
    this.slots = Array.from({ length: this.pathCapacity * 2 }, () => ({
      active: false,
      present: false,
      releaseLeft: 0,
      id: null,
      pathKey: null,
      source: null,
      generation: 0,
      cursor: 0,
      rate: 1,
      rateTarget: 1,
      previousReadRate: null,
      correction: 0,
      correctionTarget: 0,
      correctionLeft: 0,
      gain: new Float64Array(3),
      target: new Float64Array(3),
      pan: 0,
      panTarget: 0,
      panStep: 0,
      panKnown: 0,
      panTrajectoryLeft: 0,
      panTrajectoryFresh: false,
      attackLeft: 0,
      attackTotal: 0,
      attackTarget: this.continuousTransitions?new Float64Array(3):null,
      ...(this.binaural && { binaural: this.binaural.createPath() }),
    }));
    // Quality-capable instances reserve their maximum release banks once. The
    // sample loop visits only occupied slots; changing quality never reallocates
    // a source ring or walks a large mostly empty maximum-capacity pool.
    this.activeSlotIndices = pathCapacityPerSource > 12
      ? new Uint32Array(this.slots.length)
      : null;
    this.activeSlotCount = 0;
    this.smooth = 1 - Math.exp(-1 / (0.01 * FS));
    // This time constant recovers only a missed observation boundary's residual.
    // Known bracketed motion is feedforward, with no100 ms input-motion filter.
    this.panResidualSmooth=1-Math.exp(-1/(.1*FS));
    this.stats = {
      frames: 0,
      peak: 0,
      sumSquares: 0,
      limited: 0,
      missingHistory: 0,
      controlUpdates: 0,
      rejectedControls: 0,
      cursorResets: 0,
      pathOverflow: 0,
      maximumControlAgeFrames: 0,
      maximumPanStep: 0,
      panReconstructedBlocks:0,
      panReconstructedFrames:0,
      panPartialBlocks:0,
      maximumPanResidual:0,
      maximumPanResidualFrame:-1,
      panResidualBoundFrames:0,
      panResidualFrames:0,
      firstPanResidualFrame:-1,
      lastPanResidualFrame:-1,
      panResidualTimeConstantSeconds:.1,
      maximumGainStep: 0,
      maximumRateStep: 0,
      causalRateBoundFrames: 0,
      firstCausalRateBoundFrame: -1,
      lastCausalRateBoundFrame: -1,
      maximumCausalRateReduction: 0,
      ...(this.binaural && { headResponseSupportFrames: this.binaural.extraLatencyFrames,
        headResponseArrayBytes: this.binaural.arrayBytes(this.slots.length) }),
    };
    this.controlFrame = -Infinity;
    this.#steadyPanGains = this.binaural ? null : new Float64Array(this.slots.length * 2);
    this.ownedArrayBytes =
      [...this.sources.values()].reduce(
        (n, s) =>
          n +
          s.bands.reduce((a, b) => a + b.byteLength, 0) +
          s.frames.byteLength +
          s.generations.byteLength + (s.additionalBandPoles?.byteLength ?? 0),
        0,
      ) +
      this.slots.length * (this.continuousTransitions?72:48) + (this.activeSlotIndices?.byteLength ?? 0);
  }
  prepareAuthoredFiniteEdge01(sourceIds) {
    const bytes=(this.historyFrames*4+32)*sourceIds.length;
    requireValue(!this.binaural&&!this.finiteEdgeHistoryPrepared01&&this.ownedArrayBytes+bytes<=maximumPcmHistoryBytes&&
      sourceIds.every(id=>this.sources.has(id)),'Bounded authored speaker history');
    for(const id of sourceIds)this.sources.get(id).finiteEdgeHistory01=createFiniteEdgeHistory01(this.historyFrames);
    // The two kinds of arrival reuse the same slots throughout the passage.
    for(const slot of this.slots)slot.finiteEdgeMix01=null;
    this.finiteEdgeHistoryPrepared01=true;
    this.ownedArrayBytes+=bytes;
  }
  get mixerScratchBytes() {
    return this.#steadyPanGains?.byteLength ?? 0;
  }
  setPathBudget(maxPathsPerSource) {
    requireValue(Number.isInteger(maxPathsPerSource) && maxPathsPerSource >= 1 &&
      maxPathsPerSource <= this.pathCapacityPerSource, "DSP active path budget");
    // Existing paths release through accept's ordinary absent-path mechanism.
    // Source identity, ring contents, cursors and all filter histories survive.
    this.maxPathsPerSource = maxPathsPerSource;
    this.pathLimit = this.sources.size * maxPathsPerSource;
  }
  setOutputPreferences({richAudioEnabled=true,outputLevel=1}={}) {
    requireValue(typeof richAudioEnabled==='boolean'&&Number.isFinite(outputLevel)&&outputLevel>=0&&outputLevel<=1,'bounded owned output preference');
    this.outputTarget=richAudioEnabled?outputLevel:0;
  }
  historyReady(control) {
    return (
      control.paths.length > 0 &&
      control.paths.every((p) => {
        const s = this.sources.get(p.sourceId),
          k = Math.floor(p.emissionFrame),
          f = p.emissionFrame - k;
        return (
          s &&
          [k, ...(f > 0 ? [k + 1] : [])].every(
            (index) =>
              index >= 0 &&
              // process() writes every current dry source sample before any
              // path reads it. The fractional tap at exactly the next current
              // frame is causal even though its tag is not written until that
              // call; samples beyond that frame remain forbidden.
              (index === this.frame
                ? s.generation === p.generation
                : index < this.frame && s.frames[index % this.historyFrames] === index &&
                  s.generations[index % this.historyFrames] === p.generation),
          )
        );
      })
    );
  }
  discardSourcePcm(id) {
    const source = this.sources.get(id);
    requireValue(source, "known source history");
    source.frames.fill(-1);
    source.finiteEdgeHistory01?.poles.fill(0);
    source.low = source.upper = 0;
    source.additionalBandPoles?.fill(0);
  }
  setSourceGeneration(id, generation) {
    const s = this.sources.get(id);
    requireValue(
      s && Number.isSafeInteger(generation) && generation > 0,
      "source generation",
    );
    // A replayed active control cannot reopen a sealed emission generation.
    if(generation<=s.sealedGeneration)return;
    if (s.generation !== generation) {
      s.generation = generation;
      s.generationFrame = this.frame;
      s.low = 0;
      s.upper = 0;
      s.additionalBandPoles?.fill(0);
    }
  }
  sealSourceEmission(id,generation,evidence) {
    const source=this.sources.get(id);
    requireValue(source?.generation===generation,'emission fence must bind the currently written generation');
    // Leave previous samples and their original tags in place. Future
    // zero/sibling/reused-slot writes cannot carry this retired tag.
    source.generation=0;
    source.sealedGeneration=generation;
    source.endedEmission=evidence;
    source.generationFrame=this.frame;
    source.low=source.upper=0;
    source.additionalBandPoles?.fill(0);
    for(const slot of this.slots)if(slot.active&&slot.source===source&&slot.generation===generation)slot.inFlight=true;
  }
  accept(control) {
    requireValue(
      control &&
        Number.isInteger(control.frame) &&
        control.frame <= this.frame &&
        Array.isArray(control.paths) &&
        control.paths.length <= this.pathLimit,
      "causal control snapshot",
    );
    requireValue(control.frame >= this.controlFrame, "out-of-order control");
    const counts = new Map(), identities = new Set();
    for (const p of control.paths) {
      requireValue(p && this.sources.has(p.sourceId) && !identities.has(p.id), "path source/identity");
      identities.add(p.id);
      const count = (counts.get(p.sourceId) ?? 0) + 1;
      requireValue(count <= this.maxPathsPerSource, "per-source path budget");
      counts.set(p.sourceId, count);
    }
    this.controlFrame = control.frame;
    this.stats.controlUpdates++;
    for (const [id, generation] of Object.entries(
      control.sourceGenerations ?? {},
    ))
      if (this.sources.has(id)) this.setSourceGeneration(id, generation);
    // Speaker slots have zero targets and no occupancies until the first
    // nonempty control. Preserve that state without sweeping the reserve.
    const clearExistingSlots = this.#hasSeenPathControl || this.binaural;
    if (control.paths.length > 0) this.#hasSeenPathControl = true;
    else if (!clearExistingSlots) return;
    const speakerIndices = this.binaural ? null : this.activeSlotIndices;
    const previousIndices = this.#needsSlotSweep ? null : speakerIndices;
    // If validation throws after an insertion, the old index can omit that
    // slot. Recover with the full sweep on the next accepted control.
    if (speakerIndices) this.#needsSlotSweep = true;
    let lastOccupied=-1;
    if (clearExistingSlots) {
      const count = previousIndices ? this.activeSlotCount : this.slots.length;
      for (let i=0;i<count;i++) {
        const index = previousIndices ? previousIndices[i] : i;
        const slot=this.slots[index];
        if(slot.active)lastOccupied=index;
        // PCM can end a path before the next control. Clear its previously
        // indexed slot too, including any inactive signed-zero target.
        const target = slot.target;
        target[0] = 0;
        target[1] = 0;
        target[2] = 0;
        slot.present = false;
      }
    }
    let firstFree=0;
    if (this.binaural) this.binaural.choosePaths(control.paths, this.sources);
    for (const p of control.paths) {
      const source=this.sources.get(p.sourceId);
      if(p.generation<=source?.sealedGeneration&&
        (p.generation!==source.sealedGeneration||!p.inFlight||p.inFlight!==source.endedEmission))continue;
      requireValue(
        source &&
          typeof p.id === "string" &&
          Number.isSafeInteger(p.generation) &&
          p.generation > 0 &&
          Number.isFinite(p.emissionFrame) &&
          p.emissionFrame <= control.frame + 1e-6 &&
          p.emissionFrame >= control.frame - this.historyFrames &&
          (p.interpolationDelayFrames===undefined||p.authoredCoveredRoad01===true&&
            p.interpolationDelayFrames===coveredRoadInterpolationDelayFrames01) &&
          Number.isFinite(p.rate) &&
          p.rate >= 0.25 &&
          p.rate <= 3 &&
          Array.isArray(p.bands) &&
          p.bands.length === 3 &&
          p.bands.every((x) => Number.isFinite(x) && x >= 0 && x <= 1) &&
          Number.isFinite(p.pan) &&
          Math.abs(p.pan) <= 1,
        "invalid path control",
      );
      if (this.binaural && p.arrivalHeadDirection !== undefined) requireValue(
        Array.isArray(p.arrivalHeadDirection) && p.arrivalHeadDirection.length === 3 &&
        p.arrivalHeadDirection.every(x => Number.isFinite(x) && Math.abs(x) <= 1 + 1e-6),
        'invalid head-relative arrival direction',
      );
      if(p.panTrajectory)requireValue(p.panTrajectory.frame===control.frame&&Number.isInteger(p.panTrajectory.frames)&&
        p.panTrajectory.frames>=2&&p.panTrajectory.frames<=512&&
        p.panTrajectory.basis==='arrived-observation-brackets'&&p.panTrajectory.start===p.pan&&
        Number.isFinite(p.panTrajectory.end)&&Math.abs(p.panTrajectory.end)<=1,'invalid bracketed pan trajectory');
      // Keep the original first matching/first free slot order without making
      // per-path search callbacks. Stable arrivals need no new suffix removal:
      // pathKey is only consumed when a genuinely fresh slot is introduced.
      const coverageFenced=Boolean(p.coverageLegs01||p.finiteEdge01||p.authoredCoveredRoad01);
      let slot;
      for (let i = 0; i <= lastOccupied; i++) {
        const candidate = this.slots[i];
        if (!candidate.active || candidate.id !== p.id) continue;
        if ((candidate.coverageFenced&&!coverageFenced)||
            (candidate.finiteEdgeMix01&&candidate.finiteEdgeMix01.key!==p.finiteEdge01?.key)) candidate.active = false;
        else slot = candidate;
        break;
      }
      const fresh = !slot,
        pathKey = fresh ? p.id.replace(/:g\d+(?::geometry\d+)?$/,'') : null;
      let replacement = false;
      if (this.continuousTransitions && fresh) for (let i = 0; i <= lastOccupied; i++) {
        const candidate = this.slots[i];
        if (candidate.active && candidate.id !== p.id && candidate.source?.id === p.sourceId && candidate.pathKey === pathKey) {
          replacement = true;
          break;
        }
      }
      if (!slot) {
        // Slots can only be acquired during this control update. Resume the
        // first-free search where the preceding acquisition left off.
        while(firstFree<this.slots.length&&this.slots[firstFree].active)firstFree++;
        if(firstFree<this.slots.length){
          lastOccupied=Math.max(lastOccupied,firstFree);
          slot=this.slots[firstFree++];
        }
      }
      if (!slot) {
        this.stats.pathOverflow++;
        continue;
      }
      // A past-sided linear reconstruction gives the new finite paths one
      // receiver frame of support latency. The physical ray delay is unchanged.
      const requested = p.emissionFrame + (this.frame - control.frame - (p.interpolationDelayFrames??0)) * p.rate;
      // A delayed handoff may extrapolate an approaching path through zero
      // delay. The source has emitted only through the current dry frame.
      const desired = this.continuousRates?Math.min(this.frame,requested):requested;
      if (fresh) {
        slot.active = true;
        slot.id = p.id;
        slot.pathKey=pathKey;
        slot.source = source;
        slot.generation = p.generation;
        slot.cursor = desired;
        slot.gain.fill(0);
        slot.pan = p.pan;
        slot.rate = p.rate;
        slot.previousReadRate=p.rate;
        slot.correction = 0;
        slot.correctionTarget = 0;
        // A revised reflection/source identity replaces one acoustic arrival.
        // Its linear attack is complementary to the old arrival's 20 ms linear
        // release. Independent exponential attacks coherently overshoot unity.
        slot.attackLeft=replacement?960:0;slot.attackTotal=slot.attackLeft;
        if(replacement)slot.attackTarget.set(p.bands);
      }
      const error = desired - slot.cursor;
      if (this.binaural) this.binaural.setPath(slot.binaural, p, fresh || Math.abs(error) > FS * 0.05);
      if (Math.abs(error) > FS * 0.05) {
        slot.gain.fill(0);
        slot.cursor = desired;
        slot.correction = 0;
        slot.correctionTarget = 0;
        this.stats.cursorResets++;
      } else {
        slot.correctionTarget = error / 960;
        if(!this.continuousRates)slot.correction=slot.correctionTarget;
        slot.correctionLeft = 960;
      }
      // Keep the retarded-time cursor and its rate continuous when a new
      // genuine observation changes the next 512-frame control target.
      slot.rateTarget = p.rate;
      if(!this.continuousRates)slot.rate=p.rate;
      slot.target.set(p.bands);
      if(p.finiteEdge01){
        requireValue(source.finiteEdgeHistory01&&!this.binaural&&p.emissionFrame>=0,'Scoped finite-edge history required');
        slot.finiteEdgeMix01=prepareFiniteEdgeMix01(slot.finiteEdgeMix01,p,control.frame,fresh);
        slot.gain.fill(slot.finiteEdgeMix01.previousBound);
      }else if(slot.finiteEdgeMix01)slot.finiteEdgeMix01=null;
      slot.panTarget = p.pan;
      slot.panTrajectoryLeft=0;
      if(this.continuousRates&&p.panTrajectory&&control.frame===this.frame){
        // Feed forward genuinely known motion; do not force a preceding gap's
        // residual to close in one512-sample block. Keep actual pan persistent
        // and recover that residual separately over the bounded100 ms time.
        slot.panTarget=p.panTrajectory.end;
        slot.panStep=(slot.panTarget-p.pan)/(p.panTrajectory.frames-1);
        slot.panKnown=p.pan;
        slot.panTrajectoryLeft=p.panTrajectory.frames;
        slot.panTrajectoryFresh=fresh;
        this.stats.panReconstructedBlocks++;
        if(p.panTrajectory.frames<512)this.stats.panPartialBlocks++;
      }
      slot.present = true;
      slot.coverageFenced = coverageFenced;
      if(p.inFlight||slot.inFlight)slot.inFlight=p.inFlight??null;
      if (this.pcmWitness) {
        slot.witnessOrder = p.order ?? 0;
        if(p.scatter===true||slot.witnessScatter)slot.witnessScatter = p.scatter === true;
      }
      slot.releaseLeft = 0;
    }
    for (let index=0;index<=lastOccupied;index++){
      const slot=this.slots[index];
      if (slot.active && !slot.present) {
        // A proved arrival must be re-authorized by the next control. Keep
        // the stamped source history so independently valid arrivals can use it.
        if(slot.inFlight||slot.coverageFenced){slot.active=false;continue;}
        slot.panTrajectoryLeft=0;
        if (!slot.releaseLeft) slot.releaseLeft = 960;
        // An old-generation release may only read PCM before its generation
        // boundary. Do not let the 20 ms tail cross into another source's tag.
        if(this.generationReleaseGuard && slot.generation!==slot.source.generation){
          const rate=this.continuousRates?
            Math.max(.25,slot.rate,slot.rateTarget)+Math.max(0,slot.correction,slot.correctionTarget):
            Math.max(.25,slot.rate+(slot.correctionLeft>0?slot.correction:0));
          slot.releaseLeft=Math.max(1,Math.min(slot.releaseLeft,
            Math.floor((slot.source.generationFrame-slot.cursor-1)/rate)));
        }
      }
    }
    if (this.activeSlotIndices) {
      this.activeSlotCount = 0;
      for (let i = 0; i <= lastOccupied; i++)
        if (this.slots[i].active) this.activeSlotIndices[this.activeSlotCount++] = i;
    }
    if (speakerIndices) this.#needsSlotSweep = false;
  }
  #writeSilentStartup(left, right, frames) {
    const start = this.frame, end = start + frames;
    if (this.pcmWitness || this.#hasSeenPathControl ||
        this.outputGain !== this.outputTarget || end > this.historyFrames) return false;
    for (const source of this.sourceList) {
      const {input} = source;
      if (source.generationFrame !== undefined || !(input.buffer instanceof ArrayBuffer)) return false;
      // Only +0 has the exact initial filter and sample representation. In
      // particular, an invalid sample must reach the ordered writer so it can
      // stop at the original source/frame boundary.
      const bits = new Uint32Array(input.buffer, input.byteOffset, frames);
      for (let i = 0; i < frames; i++) if (bits[i] !== 0) return false;
    }
    if (this.binaural && !this.binaural.advanceSilentStartup(frames)) return false;
    // This prefix is contiguous from frame zero and has never run the scalar
    // writer. Unwritten bands, finite-edge PCM and poles already contain +0.
    // Publish the same absolute tags and leave the rest of each ring alone.
    const first = this.sourceList[0].frames;
    for (let frame = start; frame < end; frame++) first[frame] = frame;
    const addresses = first.subarray(start, end);
    for (const source of this.sourceList) {
      if (source.frames !== first) source.frames.set(addresses, start);
      source.generations.fill(source.generation, start, end);
      if (source.finiteEdgeHistory01) source.finiteEdgeHistory01.generation = source.generation;
    }
    const sample = 0 * this.masterGain;
    left.fill(sample, 0, frames);
    right.fill(sample, 0, frames);
    if (this.captureFiniteEdge01) this.lastFiniteEdgeBlock01 = {frame:start, fields:[]};
    this.#silentStartupEnd = this.frame = end;
    this.stats.frames += frames;
    return true;
  }
  process(inputs, left, right, frames = left.length, localStereo = null) {
    const diagnostic=this.pcmDiagnostic01;
    diagnostic?.mark('renderer-process-enter');
    requireValue(
      left instanceof Float32Array &&
        right instanceof Float32Array &&
        left !== right &&
        Number.isInteger(frames) &&
        frames > 0 &&
        frames <= 512 &&
        frames <= left.length &&
        frames <= right.length,
      "DSP output buffers",
    );
    const overlaps = (a, b) =>
      a.buffer === b.buffer &&
      a.byteOffset < b.byteOffset + frames * 4 &&
      b.byteOffset < a.byteOffset + frames * 4;
    requireValue(!overlaps(left, right), "overlapping stereo outputs");
    if(localStereo!==null)requireValue(Array.isArray(localStereo)&&localStereo.length===2&&localStereo.every(a=>a instanceof Float32Array&&a.length>=frames&&!overlaps(a,left)&&!overlaps(a,right))&&!overlaps(localStereo[0],localStereo[1]),'independent local stereo input buffers');
    for (let i = 0; i < this.sourceList.length; i++) {
      const s = this.sourceList[i];
      requireValue(
        inputs[s.id] instanceof Float32Array && inputs[s.id].length >= frames,
        "dry source input",
      );
      requireValue(
        !overlaps(inputs[s.id], left) && !overlaps(inputs[s.id], right),
        "overlapping input/output",
      );
      s.input = inputs[s.id];
    }
    if (this.#silentStartupEnd !== null) {
      if (this.frame === this.#silentStartupEnd && localStereo === null &&
          this.#writeSilentStartup(left, right, frames)) {
        diagnostic?.mark('renderer-process-exit');
        return frames;
      }
      // A normal write or a discontinuity ends the virgin prefix for good.
      this.#silentStartupEnd = null;
    }
    const lowK = 1 - Math.exp((-2 * Math.PI * 400) / FS),
      highK = 1 - Math.exp((-2 * Math.PI * 4000) / FS);
    const measureSpatialSteps=this.continuousRates||this.continuousTransitions;
    const sampleStride=this.pcmWitness?.sampleStride;
    const binaural = this.binaural;
    const steadyPanGains = this.#steadyPanGains;
    const observedFields=this.captureFiniteEdge01?
      this.slots.filter(slot=>slot.active&&slot.finiteEdgeMix01):null;
    if(observedFields)for(const slot of observedFields)beginFiniteEdgeBlock01(slot.finiteEdgeMix01);
    if (steadyPanGains) {
      const count = this.activeSlotIndices ? this.activeSlotCount : this.slots.length;
      for (let p = 0; p < count; p++) {
        const slot = this.slots[this.activeSlotIndices ? this.activeSlotIndices[p] : p];
        if (!slot.active) continue;
        // An equal target and no trajectory keep the equal-power gains
        // constant throughout this block, including a retiring path.
        const offset = p * 2;
        if (!slot.panTrajectoryLeft && slot.pan === slot.panTarget) {
          steadyPanGains[offset] = Math.sqrt((1 - slot.pan) / 2);
          steadyPanGains[offset + 1] = Math.sqrt((1 + slot.pan) / 2);
        } else steadyPanGains[offset] = -1;
      }
    }
    for (let j = 0; j < frames; j++) {
      const witness = (sampleStride === 1 || j === 0 || (sampleStride === 16 && j % 16 === 0)) && this.pcmWitness;
      let affected = false;
      const frame = this.frame + j,
        write = frame % this.historyFrames;
      writeSourceFrame(this.sourceList, write, frame, j, lowK, highK);
      let l = 0,
        r = 0;
      const controlAge = frame - this.controlFrame;
      let recordControlAge = controlAge > this.stats.maximumControlAgeFrames;
      const slotCount = this.activeSlotIndices ? this.activeSlotCount : this.slots.length;
      for (let p = 0; p < slotCount; p++) {
        const slot = this.slots[this.activeSlotIndices ? this.activeSlotIndices[p] : p];
        if (!slot.active) continue;
        // These existing typed arrays are stable throughout this synchronous
        // sample step. Cache their references without changing operation order.
        const gain = slot.gain, target = slot.target;
        // Every active path sees the same control age at this frame.
        if (recordControlAge) {
          this.stats.maximumControlAgeFrames = controlAge;
          recordControlAge = false;
        }
        if (controlAge > FS * 0.15 && !slot.releaseLeft) {
          if (slot.coverageFenced) {slot.active=false;continue;}
          slot.target.fill(0);
          slot.releaseLeft = 960;
        }
        if(slot.finiteEdgeMix01){
          stepFiniteEdgeMix01(slot,frame,witness);
          const mix=slot.finiteEdgeMix01;
          l+=mix.left;r+=mix.right;
          if(witness)witness.path(slot,mix.left,mix.right,frame);
          continue;
        }
        advanceArrivalGainAndPan(this, slot, gain, target, measureSpatialSteps, frame);
        const lowGain = gain[0], midGain = gain[1], highGain = gain[2];
        if (
          lowGain < 1e-9 && midGain < 1e-9 && highGain < 1e-9 &&
          slot.target[0] === 0 &&
          slot.target[1] === 0 &&
          slot.target[2] === 0
        ) {
          if (binaural && slot.binaural.mix > 0 && slot.binaural.filter.residual > 1) {
            binaural.stepPath(slot.binaural, 0);
            const { left, right } = slot.binaural;
            l += left;
            r += right;
            if (witness) witness.path(slot, left, right, frame);
          } else slot.active = false;
          continue;
        }
        if(this.continuousRates)requireValue(slot.cursor<=frame,'non-causal source-history cursor');
        const k = Math.floor(slot.cursor),
          f = slot.cursor - k,
          s = slot.source,
          lowBand = s.bands[0], midBand = s.bands[1], highBand = s.bands[2];
        const firstAt = k >= 0 ? k % this.historyFrames : -1;
        const nextAt = firstAt + 1 === this.historyFrames ? 0 : firstAt + 1;
        let x = 0;
        // The normal travelling path has two available causal samples.
        // Preserve the original two additions and signed-zero behavior.
        if (k >= 0 && k < frame && s.frames[firstAt]===k && s.frames[nextAt]===k+1 &&
            s.generations[firstAt]===slot.generation && s.generations[nextAt]===slot.generation) {
          x += (1-f)*(lowBand[firstAt]*lowGain + midBand[firstAt]*midGain + highBand[firstAt]*highGain);
          x += f*(lowBand[nextAt]*lowGain + midBand[nextAt]*midGain + highBand[nextAt]*highGain);
        } else for (let tap = 0; tap < 2; tap++) {
          const index = k + tap,
            weight = tap ? f : 1 - f;
          // Past the final stamped emission, a fractional tap has zero
          // support. Keep the weight of the last stamped tap unchanged.
          if (index > slot.inFlight?.lastEmissionFrame) continue;
          const diag = this.historyDiagnostics;
          if (index < 0 || index > frame) {
            if (diag && weight > 0) {
              diag[index < 0 ? "beforeStart" : "future"]++;
              affected = true;
            }
            continue;
          }
          const at = tap ? nextAt : firstAt;
          if (s.frames[at] !== index || s.generations[at] !== slot.generation) {
            this.stats.missingHistory++;
            if (diag) {
              if (weight === 0) diag.zeroWeightUnavailable++;
              else {
                diag[s.frames[at] !== index ? "frameTag" : "generationTag"]++;
                affected = true;
              }
            }
            continue;
          }
          x +=
            weight *
            (lowBand[at] * lowGain +
              midBand[at] * midGain +
              highBand[at] * highGain);
        }
        x *= s.pressureGain;
        let pathLeft, pathRight;
        if (binaural) {
          binaural.stepPath(slot.binaural, x);
          pathLeft = slot.binaural.left;
          pathRight = slot.binaural.right;
        } else {
          const offset = p * 2, leftGain = steadyPanGains[offset];
          pathLeft = x * (leftGain >= 0 ? leftGain : Math.sqrt((1 - slot.pan) / 2));
          pathRight = x * (leftGain >= 0 ? steadyPanGains[offset + 1] : Math.sqrt((1 + slot.pan) / 2));
        }
        l += pathLeft;
        r += pathRight;
        if (witness) witness.path(slot, pathLeft, pathRight, frame);
        advanceArrivalCursor(this, slot, frame, measureSpatialSteps);
      }
      if (binaural && !binaural.reference) {
        binaural.stepLate();
        l += binaural.left;
        r += binaural.right;
        if (witness) witness.late?.(binaural.left, binaural.right, frame);
      }
      // Rider turbulence is pressure at the listener. It shares the final
      // output envelope/headroom check, with no world path, delay or Doppler.
      if(localStereo!==null){const ll=localStereo[0][j],rr=localStereo[1][j];requireValue(Number.isFinite(ll)&&Number.isFinite(rr)&&Math.abs(ll)<=.25&&Math.abs(rr)<=.25,'bounded local stereo PCM');l+=ll;r+=rr;}
      if(this.outputGain!==this.outputTarget){
        this.outputGain+=this.outputSmooth*(this.outputTarget-this.outputGain);
        if(Math.abs(this.outputTarget-this.outputGain)<1e-9)this.outputGain=this.outputTarget;
      }
      if(this.outputGain!==1){l*=this.outputGain;r*=this.outputGain;}
      l *= this.masterGain;
      r *= this.masterGain;
      const peak = Math.max(Math.abs(l), Math.abs(r));
      this.stats.peak = Math.max(this.stats.peak, peak);
      if (peak > 0.98) {
        l *= 0.98 / peak;
        r *= 0.98 / peak;
        this.stats.limited++;
      }
      left[j] = l;
      right[j] = r;
      if (witness) witness.output(frame, this.outputGain, this.masterGain, peak > .98 ? .98 / peak : 1,
        localStereo?.[0][j] ?? 0, localStereo?.[1][j] ?? 0);
      this.stats.sumSquares += l * l + r * r;
      if (affected && this.historyDiagnostics) {
        const d = this.historyDiagnostics;
        d.affectedFrames++;
        if (d.firstFrame < 0) d.firstFrame = frame;
        d.lastFrame = frame;
      }
    }
    if(observedFields)this.lastFiniteEdgeBlock01={frame:this.frame,fields:observedFields.map(slot=>finishFiniteEdgeBlock01(slot,frames))};
    this.frame += frames;
    this.stats.frames += frames;
    diagnostic?.mark('renderer-process-exit');
    return frames;
  }
  get activePaths() {
    return this.slots.reduce((n, s) => n + (s.active ? 1 : 0), 0);
  }
}
