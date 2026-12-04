import {createHash} from 'node:crypto';

// Preserve raw REL controls, references, graph routing and channel order.
// These bytes identify a verified role. The stored values are not calibrated
// playback gains and must never be interpreted as such.
export function installedRoleControls(vehicle, role) {
  if (!['player','npc'].includes(role)) throw Error('Explicit installed sound role required');
  const suffix=role==='npc'?'NPC':'';
  const records=[vehicle.VehicleAudioRecord,vehicle.EngineRecord,vehicle.GranularRecord,
    vehicle.Sounds?.['EngineAccel'+suffix],vehicle.Sounds?.['ExhaustAccel'+suffix]];
  if (records.some(record=>!record?.SourceRel || !record?.Hash)) throw Error('Incomplete installed role graph');
  return {schema:1,role,assignment:[vehicle.AudioIdentifier,vehicle.AudioIdentifierHash,vehicle.AudioSelectionBasis],records};
}

export function installedRoleControlsSha256(vehicle,role) {
  return createHash('sha256').update(JSON.stringify(installedRoleControls(vehicle,role))).digest('hex');
}
