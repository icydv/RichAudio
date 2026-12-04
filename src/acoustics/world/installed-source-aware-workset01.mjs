import {digest,freeze,requireWorld,vector} from './contracts.mjs';
import {inBox,maximumInstalledIndexedSide01} from '../research/local-geometry.mjs';

export const installedSourceAwareLimits01=Object.freeze({regions:32,reach:512,centerReach:500,nearReach:128,corridorStep:16,farStep:24,corridorHalfWidth:8});
const broadPhasePadding=32;
const boxAround=(position,radius)=>({
 min:position.map(v=>v-radius),max:position.map(v=>v+radius)
});
const envelopeOf=boxes=>({
 min:[0,1,2].map(axis=>Math.min(...boxes.map(box=>box.min[axis]))),
 max:[0,1,2].map(axis=>Math.max(...boxes.map(box=>box.max[axis])))
});
const spanBetween=(a,b,padding,limit)=>({
 min:a.map((v,i)=>Math.max(limit.min[i],Math.min(v,b[i])-padding)),
 max:a.map((v,i)=>Math.min(limit.max[i],Math.max(v,b[i])+padding))
});
const overlaps=(a,b)=>a.min.every((v,i)=>v<=b.max[i]&&a.max[i]>=b.min[i]);
const paddedEnvelope=box=>({min:box.min.map(v=>v-broadPhasePadding),max:box.max.map(v=>v+broadPhasePadding)});

// These cells are independently queried volumes, not a conservative hull
// that makes empty space authoritative. The listener and original emitter
// positions still drive propagation and can be outside the admitted union.
export function planInstalledSourceAwareWorkset01({listener,sources,sourceLayout,radius}){
 listener=vector(listener);sources=sources.map(vector);
 requireWorld(Number.isFinite(radius)&&radius>=1&&radius<=32&&Array.isArray(sourceLayout)&&
  sourceLayout.length===sources.length&&sources.length<=15,'bounded source-aware workset input');
 const reach=boxAround(listener,installedSourceAwareLimits01.reach),nearReach=boxAround(listener,installedSourceAwareLimits01.nearReach);
 const local={id:'receiver',kind:'receiver',bounds:boxAround(listener,radius)},regions01=[local],groups=new Map();
 const emitterScopes01=sourceLayout.map((row,sourceIndex)=>{
  requireWorld(typeof row?.vehicle==='string'&&row.vehicle.length>0&&row.vehicle.length<=256&&
   ['engine','exhaust','aero'].includes(row.role)&&typeof row.moving==='boolean','identified source-aware emitter');
  let emitters=groups.get(row.vehicle);
  if(!emitters){emitters=[];groups.set(row.vehicle,emitters);}
  requireWorld(!emitters.some(v=>v.role===row.role),'unique source-aware vehicle role');
  const authority01=row.authority01;
  requireWorld(authority01===undefined||authority01&&typeof authority01.id==='string'&&authority01.id.length>0&&authority01.id.length<=128&&
   Number.isSafeInteger(authority01.ticks)&&authority01.ticks>=0&&Number.isFinite(authority01.expiresAt)&&authority01.expiresAt>0,
   'bounded original source observation authority');
  const emitter={sourceIndex,vehicle:row.vehicle,role:row.role,position:sources[sourceIndex],regionIds:[],
   ...(authority01?{authority01:{id:authority01.id,ticks:authority01.ticks,expiresAt:authority01.expiresAt}}:{})};
  emitters.push(emitter);
  return emitter;
 });
 for(const emitters of groups.values()){
  if(emitters.every(e=>inBox(e.position,local.bounds))){
   for(const emitter of emitters)emitter.regionIds=[local.id];
   continue;
  }
  if(!emitters.every(e=>inBox(e.position,reach)))continue;
  const extended=emitters.some(e=>!inBox(e.position,nearReach)),limit=extended?reach:nearReach;
  const padding=installedSourceAwareLimits01.corridorHalfWidth;
  const {position:outlet,sourceIndex:index}=emitters[0],endpoint=envelopeOf(emitters.map(e=>boxAround(e.position,0)));
  if(endpoint.min.some((v,i)=>endpoint.max[i]-v>16))continue;
  const emitterRegion={id:'emitter:'+index,kind:'emitter',bounds:spanBetween(endpoint.min,endpoint.max,padding,limit)};
  const delta=outlet.map((v,i)=>v-listener[i]),extent=Math.max(...delta.map(Math.abs)),at=f=>listener.map((v,i)=>v+delta[i]*f);
  const split=Math.min(1,installedSourceAwareLimits01.nearReach/Math.max(extent,1));
  const steps=Math.max(1,Math.ceil(extent*split/installedSourceAwareLimits01.corridorStep));
  const farSteps=Math.ceil(extent*(1-split)/installedSourceAwareLimits01.farStep);
  const corridor=[],knots=Array.from({length:steps+1},(_,i)=>split*i/steps);
  for(let i=1;i<=farSteps;i++)knots.push(split+(1-split)*i/farSteps);
  for(let i=0;i+1<knots.length;i++){
   const box=spanBetween(at(knots[i]),at(knots[i+1]),padding,limit);
   if(inBox(box.min,local.bounds)&&inBox(box.max,local.bounds))continue;
   corridor.push({id:'corridor:'+index+':'+i,kind:'corridor',bounds:box});
  }
  if(regions01.length+1+corridor.length>installedSourceAwareLimits01.regions)continue;
  const candidate=envelopeOf([...regions01,emitterRegion,...corridor].map(region=>region.bounds));
  if((!inBox(candidate.min,nearReach)||!inBox(candidate.max,nearReach))&&
     candidate.min.some((v,i)=>candidate.max[i]-v+2*broadPhasePadding>maximumInstalledIndexedSide01))continue;
  regions01.push(emitterRegion,...corridor);
  for(const emitter of emitters)emitter.regionIds=[local.id,emitterRegion.id,...corridor.map(c=>c.id)];
 }
 const box=envelopeOf(regions01.map(region=>region.bounds));
 const bounds=inBox(box.min,nearReach)&&inBox(box.max,nearReach)?nearReach:paddedEnvelope(box);
 return freeze({regions01,emitterScopes01,box,bounds});
}

export function validateInstalledSourceAwareWorkset01(workset,request,tile,resources){
 const present=workset?.regions01!==undefined;
 requireWorld(present===Boolean(request.sourceAwareWorkset01),'bounded source-aware installed workset demand');
 if(!present)return;
 const expected=planInstalledSourceAwareWorkset01(request);
 const knownResources=new Set(resources.map(item=>item.resourceId));
 requireWorld(Array.isArray(workset.regionEvidence01)&&workset.regionEvidence01.length===expected.regions01.length&&
  workset.regionEvidence01.every((proof,i)=>{
   const region=expected.regions01[i];
   return proof?.regionId===region.id&&Array.isArray(proof.resourceIds)&&proof.resourceIds.length<=16&&
    new Set(proof.resourceIds).size===proof.resourceIds.length&&proof.resourceIds.every(id=>knownResources.has(id))&&
    Array.isArray(proof.unknownRegionIds)&&
    digest(proof.unknownRegionIds)===digest(tile.missingRegions.filter(item=>overlaps(item.bounds,region.bounds)).map(item=>item.id));
  }),'bounded source-aware region provenance');
 const admittedRegions=expected.regions01.filter((_,i)=>workset.regionEvidence01[i].resourceIds.length);
 const admittedIds=new Set(admittedRegions.map(r=>r.id));
 const emitters=expected.emitterScopes01.map(emitter=>({...emitter,regionIds:emitter.regionIds.filter(id=>admittedIds.has(id))}));
 requireWorld(digest(workset.regions01)===digest(admittedRegions)&&
  digest(workset.emitterScopes01)===digest(emitters)&&
  digest(tile.bounds)===digest(expected.bounds)&&digest(tile.listenerAnchor)===digest(request.listener)&&
  workset.activeRadius===request.radius,'exact region and emitter binding');
}
