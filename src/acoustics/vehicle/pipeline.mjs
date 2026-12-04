// Offline/source-worker adapter. No endpoint, listener transport or host changes.
import { CausalSimulation, StreamingRenderer, maximumPcmHistoryBytes,
  pcmHistoryBytes, streamingHistoryPadding } from '../streaming/causal.mjs';
import { AcousticAcceleration } from '../streaming/acoustic-backend.mjs';
import { qualityPresets, qualityReflectors } from '../streaming/acoustic-quality.mjs';
import { stockExteriorPressureGains } from './stock-pressure.mjs';
import { roadScatterLimit } from '../engine/paths.mjs';
import {AuthoredFiniteEdge01} from '../engine/authored-finite-edge01.mjs';
import {AuthoredCoveredRoad01} from '../engine/authored-covered-road01.mjs';

export const vehicleSampleRate = 48000;
export const vehicleBlockFrames = 512;

// Stock integration entry point: the exact balance/headroom selected by the
// user, independent of unchanged generic and historical audition defaults.
export function createStockVehiclePipeline(options = {}) {
  if (Object.hasOwn(options, 'sourcePressureGains')) throw Error('stock pressure calibration is supplied by the selected shared profile');
  return new VehicleAcousticPipeline({ ...options, sourcePressureGains: stockExteriorPressureGains(options.sourceIds) });
}

export class VehicleAcousticPipeline {
  constructor({ scene, sourceIds = ['beacon'], quality = 'quality', acceleration = 'cpu', masterGain = 0.7,
    directStem = false, sourcePressureGains = {}, continuousRates = false, controlFilter = null,
    validateSampledMotion = false, reuseStaticSegments = false, preserveSourceHistoryOnListenerCut = false, roadScattering = false,
    scatteredReflectionDelay, bandShape = 'legacy', spatialOutput = 'speakers' } = {}) {
    if (!(quality in qualityPresets)) throw Error('explicit acoustic quality required');
    // The initial validated scene sets the immutable capacity of both clocks.
    // Replacing geometry never reallocates a live emission ring.
    const historySeconds = Math.max(2.5, (scene?.config.maxDelay ?? 2) + streamingHistoryPadding);
    if(pcmHistoryBytes(historySeconds,sourceIds.length)*(directStem?2:1)>maximumPcmHistoryBytes)
      throw Error('vehicle pipeline PCM history budget');
    this.simulation = new CausalSimulation(scene, {historySeconds,validateSampledMotion,preserveSourceHistoryOnListenerCut,
      roadScattering,scatteredReflectionDelay,headDirections:spatialOutput!=='speakers'});
    this.backend = new AcousticAcceleration({ mode: acceleration, reuseStaticSegments });
    this.renderer = new StreamingRenderer({ sourceIds, maxPathsPerSource: qualityPresets[quality],
      pathCapacityPerSource: 64, masterGain, historySeconds, historyDiagnostics: true, generationReleaseGuard: true, sourcePressureGains, continuousRates, bandShape, spatialOutput });
    this.directRenderer = directStem ? new StreamingRenderer({ sourceIds, maxPathsPerSource: 1,
      masterGain, historySeconds, historyDiagnostics: true, generationReleaseGuard: true, sourcePressureGains, bandShape, spatialOutput }) : null;
    this.setQuality(quality);
    this.lastControl = null;
    if(controlFilter!==null&&typeof controlFilter!=='function')throw Error('control filter required');this.controlFilter=controlFilter;
  }
  setQuality(quality,{maxReflectors=qualityReflectors[quality],earlyReflections=true,boundedProposals=false}={}) {
    if (!(quality in qualityPresets)) throw Error('explicit acoustic quality required');
    this.quality = quality;
    const pathBudget=qualityPresets[quality];
    this.simulation.setProcessingSettings({pathBudget,maxReflectors,earlyReflections,boundedProposals});
    const scatterCapacity = roadScatterLimit + Number(this.simulation.scene?.config.lateFacadeScatter === true);
    this.renderer.setPathBudget(!boundedProposals && this.simulation.roadScattering && pathBudget <= 64 - scatterCapacity
      ? pathBudget + scatterCapacity : pathBudget);
  }
  setAcceleration(mode) { this.backend.setMode(mode); }
  setAuthoredFiniteEdge01(options) {
    if(this.directRenderer||this.simulation.authoredFiniteEdge01)throw Error('Single authored speaker comparison required');
    const edge=new AuthoredFiniteEdge01(options);
    this.renderer.prepareAuthoredFiniteEdge01(edge.sourceIds);
    this.simulation.authoredFiniteEdge01=edge;
  }
  setAuthoredCoveredRoad01(options) {
    if(this.simulation.authoredCoveredRoad01||this.renderer.frame!==0)throw Error('Covered-road scope must be set before rendering');
    const scope=new AuthoredCoveredRoad01(options);
    if(scope.sourceIds.some(id=>!this.renderer.sources.has(id)))throw Error('Unknown covered-road source');
    this.simulation.authoredCoveredRoad01=scope;
    scope.prepareScene(this.simulation.scene);
  }
  endEmission(sourceId,terminalPose,{validUntilGeometryMs,authority=null,owner=null,lastEmissionFrame=this.renderer.frame-1}={}) {
    const old=this.renderer.sources.get(sourceId),generation=old?.generation;
    if(!generation||this.lastControl?.sourceGenerations?.[sourceId]!==generation||this.directRenderer)return false;
    const finalFrame=this.renderer.frame-1,at=finalFrame%old.frames.length;
    if(lastEmissionFrame!==finalFrame||old.frames[at]!==finalFrame||old.generations[at]!==generation)return false;
    const ended=this.simulation.endEmission(sourceId,terminalPose,finalFrame,validUntilGeometryMs,authority,owner);
    if(ended===null)return false;
    this.renderer.sealSourceEmission(sourceId,ended.generation,ended.evidence);
    return true;
  }
  replaceScene(scene, options) {
    const previousLateScatter = this.simulation.scene?.config.lateFacadeScatter === true;
    const result=this.simulation.replaceScene(scene, options);
    if (this.simulation.roadScattering && previousLateScatter !== (this.simulation.scene?.config.lateFacadeScatter === true)) {
      const {maxReflectors, earlyReflections, boundedProposals} = this.simulation.processingSettings;
      this.setQuality(this.quality, {maxReflectors, earlyReflections, boundedProposals});
    }
    return result;
  }
  // Called on the source/control worker. GPU preparation is never in process().
  async prepare(snapshot, options = {}, acceptControl = () => true, beforeApply = null) {
    if(this.clockedStages)Object.assign(this.clockedStages,{
      candidatePreparationMs:0,visibilityMs:0,pathSelectionMs:0,pathApplicationMs:0,stereoMixMs:0,
      proposed:0,segments:0,eligible:0,selected:0
    });
    this.simulation.observe(snapshot);
    return this.prepareObserved(snapshot.time, options, acceptControl, beforeApply);
  }
  // Re-evaluate geometry for the already observed block after an asynchronous
  // invalidation. Do not append another source observation or advance grains.
  async prepareObserved(time, options = {}, acceptControl = () => true, beforeApply = null) {
    const stages=this.clockedStages;
    const diagnostic=this.pcmDiagnostic01;
    const hadEndedEmissions=this.simulation.stats.inFlightActive>0;
    let control = await this.simulation.updateAccelerated(time, options, this.backend, stages);
    if (!acceptControl()) return false;
    if(beforeApply){
      control=await beforeApply(control);
      if(!acceptControl())return false;
    }
    if(hadEndedEmissions&&options.inFlightGeometryNow){
      this.simulation.pruneEndedEmissions(time,options.inFlightGeometryNow());
      if(control.paths.some(p=>p.inFlight&&!this.simulation.permitsEndedPath(p)))
        control={...control,paths:control.paths.filter(p=>!p.inFlight||this.simulation.permitsEndedPath(p))};
    }
    const began=stages?performance.now():0;
    diagnostic?.mark('path-filter-enter');
    if(this.controlFilter)control=this.controlFilter(control,this.renderer);
    diagnostic?.mark('path-filter-exit');
    diagnostic?.mark('renderer-accept-enter');
    this.renderer.accept(control);
    diagnostic?.mark('renderer-accept-exit');
    if (this.directRenderer) this.directRenderer.accept({ ...control, paths: control.paths.filter(p => p.order === 0) });
    this.lastControl = control;
    if(stages)stages.pathApplicationMs+=performance.now()-began;
    return control;
  }
  // Existing bounded synchronous PCM renderer: caller supplies all buffers.
  process(inputs, left, right, frames = left.length, directLeft = null, directRight = null, localStereo = null) {
    const diagnostic=this.pcmDiagnostic01;
    diagnostic?.mark('pipeline-pcm-enter');
    if (this.directRenderer && (!(directLeft instanceof Float32Array) || !(directRight instanceof Float32Array) ||
      directLeft.length < frames || directRight.length < frames || directLeft === directRight ||
      directLeft === left || directLeft === right || directRight === left || directRight === right))
      throw Error('independent caller-owned direct-stem buffers required');
    const began=this.clockedStages?performance.now():0;
    diagnostic?.captureInput(this.renderer,inputs,frames,localStereo);
    this.renderer.process(inputs, left, right, frames, localStereo);
    diagnostic?.captureOutput(left,right);
    if (this.directRenderer) {
      this.directRenderer.process(inputs, directLeft, directRight, frames);
    }
    if(this.clockedStages)this.clockedStages.stereoMixMs=performance.now()-began;
    diagnostic?.mark('pipeline-pcm-exit');
  }
  diagnostics() {
    return { quality: this.quality, simulation: { ...this.simulation.stats }, renderer: { ...this.renderer.stats },
      history: this.renderer.historyDiagnostics, sourceHistoryBytes: this.renderer.ownedArrayBytes,
      mixerScratchBytes: this.renderer.mixerScratchBytes + (this.directRenderer?.mixerScratchBytes ?? 0),
      backend: this.backend.diagnostics(), directStemHistoryBytes: this.directRenderer?.ownedArrayBytes ?? 0,
      sourcePressureGains: this.renderer.sourcePressureGains,
      ...(this.renderer.binaural && { spatialOutput: this.renderer.spatialOutput }),
      ...(this.renderer.bandShape && {bandShape:this.renderer.bandShape}) };
  }
  close() { this.backend.close(); }
}

// RA07-compatible frame construction for future owned producer substitution.
// This is framing only; it does not claim host/credit/live integration.
export function encodeVehicleRa07(left, right, sequence, packet = Buffer.alloc(4112)) {
  if (!(left instanceof Float32Array) || !(right instanceof Float32Array) || left.length !== 512 || right.length !== 512 ||
      !Number.isInteger(sequence) || sequence < 0 || sequence > 0xffffffff || !Buffer.isBuffer(packet) || packet.length !== 4112)
    throw Error('bounded RA07 frame required');
  packet.write('RA07', 0, 'ascii'); packet.writeUInt32LE(sequence, 4); packet.writeUInt32LE(512, 8); packet.writeUInt32LE(0, 12);
  for (let i = 0; i < 512; i++) {
    if (![left[i], right[i]].every(x => Number.isFinite(x) && Math.abs(x) <= 1)) throw Error('bounded RA07 PCM required');
    packet.writeFloatLE(left[i], 16 + i * 8); packet.writeFloatLE(right[i], 20 + i * 8);
  }
  return packet;
}

// IEEE float WAV retains quiet physical tails without independent normalisation.
export function encodeVehicleWav(channels) {
  if (!Array.isArray(channels) || channels.length !== 2 || !channels.every(c => c instanceof Float32Array &&
    c.length === channels[0].length && c.length > 0 && c.length <= 2880000)) throw Error('bounded stereo WAV required');
  const frames = channels[0].length, bytes = frames * 8, out = Buffer.alloc(44 + bytes);
  out.write('RIFF', 0); out.writeUInt32LE(bytes + 36, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(3, 20); out.writeUInt16LE(2, 22); out.writeUInt32LE(48000, 24); out.writeUInt32LE(384000, 28);
  out.writeUInt16LE(8, 32); out.writeUInt16LE(32, 34); out.write('data', 36); out.writeUInt32LE(bytes, 40);
  for (let i = 0; i < frames; i++) for (let c = 0; c < 2; c++) {
    const sample = channels[c][i];
    if (!Number.isFinite(sample) || Math.abs(sample) > 1) throw Error('bounded WAV sample required');
    out.writeFloatLE(sample, 44 + i * 8 + c * 4);
  }
  return out;
}
