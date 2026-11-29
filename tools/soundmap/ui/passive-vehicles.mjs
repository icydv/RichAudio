export const PASSIVE_LEASE_MS = 500;

export function validNearbyVehicles(vehicles) {
  const fields = ['model', 'position', 'playerDriver', 'offsetMs'];
  return Array.isArray(vehicles) && vehicles.length <= 8 && vehicles.every(vehicle =>
    vehicle && Object.keys(vehicle).length === fields.length && fields.every(key => Object.hasOwn(vehicle, key)) &&
    Number.isInteger(vehicle.model) && vehicle.model >= 0 && vehicle.model <= 0xffffffff &&
    Array.isArray(vehicle.position) && vehicle.position.length === 3 &&
    vehicle.position.every(n => Number.isFinite(n) && Math.abs(n) <= 100000) &&
    typeof vehicle.playerDriver === 'boolean' && Number.isFinite(vehicle.offsetMs) && Math.abs(vehicle.offsetMs) <= 50);
}

// Offset is measured on the same clock as the camera; a request or poll does not renew it.
export function freshNearbyVehicles(vehicles, cameraAgeMs, cameraValid) {
  return cameraValid && cameraAgeMs <= PASSIVE_LEASE_MS
    ? vehicles.filter(vehicle => cameraAgeMs - vehicle.offsetMs <= PASSIVE_LEASE_MS)
    : [];
}
