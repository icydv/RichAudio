export const coverageRegionLimit01 = 32;

function contains(point, bounds) {
  return point.every((value, axis) => value >= bounds.min[axis] && value <= bounds.max[axis]);
}

export function validPathCoverageRegions01(regions, hull) {
  if (!Array.isArray(regions) || regions.length > coverageRegionLimit01) return false;
  const ids = new Set();
  for (const region of regions) {
    const {id, kind, bounds} = region ?? {};
    if (typeof id !== 'string' || !/^[\w.:-]{1,80}$/.test(id) || ids.has(id) ||
        !['receiver', 'emitter', 'corridor'].includes(kind) ||
        ![bounds?.min, bounds?.max].every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) ||
        !bounds.min.every((value, axis) => value < bounds.max[axis]) ||
        !contains(bounds.min, hull) || !contains(bounds.max, hull)) return false;
    ids.add(id);
  }
  return true;
}

function clippedLegInterval(bounds, a, delta) {
  let lo = 0, hi = 1;
  for (let axis = 0; axis < 3; axis++) {
    const origin = a[axis], step = delta[axis];
    if (step === 0) {
      if (origin < bounds.min[axis] || origin > bounds.max[axis]) return null;
      continue;
    }
    const first = (bounds.min[axis] - origin) / step;
    const last = (bounds.max[axis] - origin) / step;
    lo = Math.max(lo, Math.min(first, last));
    hi = Math.min(hi, Math.max(first, last));
    if (lo > hi) return null;
  }
  return [lo, hi];
}

// A leg is covered only when closed, clipped intervals cover its entire
// parameter range. The containing hull is for broad phase only. Exact shared
// faces need no tolerance, and a gap never grants visibility.
export function sceneRegionLegCoverage01(regions, a, b) {
  const containing = regions.find(region => contains(a, region.bounds) && contains(b, region.bounds));
  if (containing) return {regionIds:[containing.id], uncoveredInterval:null};
  const delta = b.map((value, axis) => value - a[axis]);
  const intervals = [];
  for (const {id, bounds} of regions) {
    const interval = clippedLegInterval(bounds, a, delta);
    if (interval) intervals.push({id, lo:interval[0], hi:interval[1]});
  }
  intervals.sort((left, right) => left.lo - right.lo || right.hi - left.hi);
  const regionIds = [];
  let coveredUntil = 0;
  for (const {id, lo, hi} of intervals) {
    if (lo > coveredUntil) return {regionIds, uncoveredInterval:[coveredUntil, lo]};
    if (hi <= coveredUntil) continue;
    regionIds.push(id);
    coveredUntil = hi;
    if (coveredUntil === 1) return {regionIds, uncoveredInterval:null};
  }
  return {regionIds, uncoveredInterval:[coveredUntil, 1]};
}
