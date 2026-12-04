const SOURCE_GENERATION_STRIDE = 2 ** 32;
const BLOCK_FRAMES = 512;
const MAXIMUM_VOICES = 5;

// Read from the completed producer block. Retained gain ramps are renderer
// history; only present paths in the current source generation qualify here.
export function collectLiveVehicleVoices(engine, audioFrame) {
  const {renderer,lastControl} = engine.pipeline;
  if (lastControl?.frame !== audioFrame || renderer.frame !== audioFrame + BLOCK_FRAMES) return undefined;

  const applied = new Map();
  for (const path of renderer.slots) {
    if (!path.active || !path.present) continue;
    const source = path.source.id;
    if (path.generation === lastControl.sourceGenerations[source]) applied.set(source, path.generation);
  }

  const voices = [];
  for (const slot of engine.slots) {
    if (slot.index >= MAXIMUM_VOICES || !slot.vehicle || !slot.source) continue;
    const {id,model,context,generation,operatingPoint} = slot.vehicle;
    const engineId = `stock:slot${slot.index}:engine`, exhaustId = `stock:slot${slot.index}:exhaust`;
    const appliedRoles = [];
    if (applied.get(engineId) % SOURCE_GENERATION_STRIDE === slot.generation) appliedRoles.push('engine');
    if (applied.get(exhaustId) % SOURCE_GENERATION_STRIDE === slot.generation) appliedRoles.push('exhaust');
    voices.push({vehicle:id,model,context,observedGeneration:generation,renderGeneration:slot.generation,
      operatingPoint,voice:slot.source.vehicle.model,engine:engineId,exhaust:exhaustId,appliedRoles});
  }
  return voices;
}
