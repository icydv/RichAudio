// Original finite supports only. Product-size indexing must preserve every
// exact contact, opening, ambiguity and unknown region of the existing solver.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createTile,querySegment,coordinateSpace,timeUnit,maximumIndexedSurfaces} from '../src/acoustics/research/local-geometry.mjs';
import {AcousticAcceleration} from '../src/acoustics/streaming/acoustic-backend.mjs';
import * as geometry from '../src/acoustics/research/local-geometry.mjs';
function input(count=1024){return {schemaVersion:1,id:'indexed-original-world01',coordinateSpace,timeUnit,
 bounds:{min:[-128,-128,-8],max:[128,128,8]},listenerAnchor:[0,0,1],coverage:'complete-synthetic',
 surfaces:Array.from({length:count},(_,i)=>({id:'surface-'+i.toString().padStart(5,'0'),coordinateSpace,
  center:[(i%32-15.5)*6,(Math.floor(i/32)-15.5)*6,0],normal:i%7===0?[1,0,0]:[0,0,1],u:i%7===0?[0,1,0]:[1,0,0],half:[1,1],
  motion:'static',reflectiveSide:'both',provenance:{kind:'synthetic',reference:'original-indexed-world01'},confidence:1,version:1,observedAt:0,validUntil:60000,
  ...(i===1?{openings:[{min:[-.2,-.2],max:[.2,.2]}]}:{}),...(i===2?{footprint:[[-1,-1],[1,-1],[0,1]]}:{} )})),
 missingRegions:[{id:'explicit-unknown',bounds:{min:[-2,-2,-2],max:[2,2,2]},reason:'original-unknown-region'}],
 version:1,createdAt:0,validUntil:60000,build:'original-v1',session:'indexed-world01',interior:'outside',dynamicEpoch:0};}
const exact=({surfaceTests,...rest})=>rest;
test('a fleet visibility batch preserves each leg, endpoint contact and unknown independently',()=>{
 const data=input(256);
 data.missingRegions=Array.from({length:40},(_,i)=>({id:'gap-'+i,
  bounds:{min:[i-20,-1,-1],max:[i-19,1,1]},reason:'test-gap'}));
 const tile=createTile(data,{maximumSurfaces:512,maximumMissingRegions:64});
 const source=[-100,-92,1],listener=[8,4,0],legs=[];
 for(const surface of tile.surfaces.slice(0,60)){
  legs.push({a:source,b:surface.center},{a:surface.center,b:listener},
   {a:surface.corners[0],b:surface.corners[1]});
 }
 const reference=legs.map(({a,b})=>querySegment(tile,a,b));
 geometry.prepareBatchVisibility(tile);
 assert.deepEqual(geometry.querySegments(tile,legs),reference);
 assert.deepEqual(geometry.querySegments(tile,[...legs].reverse()),reference.reverse());
 assert.deepEqual(geometry.querySegments(tile,[]),[]);
 assert.throws(()=>geometry.querySegments(tile,[{a:source,b:source}]),/segment extent/);
});
test('indexed visibility reads candidate contacts and gaps without materializing object lists',()=>{
 const data=input(256);
 data.missingRegions=Array.from({length:40},(_,index)=>({id:'gap-'+index,
  bounds:{min:[index-20,-1,-1],max:[index-19,1,1]},reason:'test-gap'}));
 const tile=createTile(data,{maximumSurfaces:512,maximumMissingRegions:64});
 const face=tile.surfaces[3];
 const legs=[{a:[face.center[0],face.center[1],-2],b:[face.center[0],face.center[1],2]},
  {a:[-20,0,0],b:[20,0,0]}];
 const expected=legs.map(({a,b})=>querySegment(tile,a,b));
 assert(expected[0].hits.some(hit=>hit.id===face.id));
 assert.equal(expected[1].unknown.length,40);
 const indexedObjects=new Set([...tile.surfaces,...tile.missingRegions]);
 const map=Array.prototype.map;
 for(const kind of ['tree','flat']){
  if(kind==='flat')geometry.prepareBatchVisibility(tile);
  let materialized=0;
  Array.prototype.map=function(...args){
   const result=Reflect.apply(map,this,args);
   if(result.some(value=>indexedObjects.has(value)))materialized++;
   return result;
  };
  let actual;
  try{actual=geometry.querySegments(tile,legs);}
  finally{Array.prototype.map=map;}
  assert.deepEqual(actual,expected);
  assert.equal(materialized,0,kind+' should use ordered indices without allocating a candidate object list');
 }
});

test('prepared batch indices are context bound and own their finite work storage',()=>{
 const data=input(256),tile=createTile(data,{maximumSurfaces:512});
 const received=structuredClone(tile),tree=structuredClone(geometry.preparedTileIndexTransfer01(tile));
 function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}}
 freeze(received);freeze(tree);geometry.adoptSourceBoundTileTransfer01(received,tree);
 const first=geometry.prepareBatchVisibility(tile),second=geometry.prepareBatchVisibility(tile);
 assert.ok(first.surfaces instanceof Float64Array);
 first.surfaces.fill(0);
 assert.notDeepEqual(first.surfaces,second.surfaces);
 assert.throws(()=>geometry.adoptSourceBoundBatchVisibility(received,{...second,observationKey:'wrong'}),/batch visibility/);
 assert.throws(()=>geometry.adoptSourceBoundBatchVisibility(received,first),/batch visibility/);
 geometry.adoptSourceBoundBatchVisibility(received,second);
 second.surfaces.fill(0);
 const face=tile.surfaces[0],legs=[{a:face.corners[0],b:face.corners[1]}];
 assert.deepEqual(geometry.querySegments(received,legs),legs.map(({a,b})=>querySegment(tile,a,b)));
});
test('large spatial worksets preserve exact predicates while the research default remains bounded',()=>{
 const original=input();assert.throws(()=>createTile(original),/surface limit/);assert.throws(()=>createTile(original,{maximumSurfaces:maximumIndexedSurfaces+1}));
 const tile=createTile(original,{maximumSurfaces:2048}),all=tile.surfaces.map((_,i)=>i),segments=[];
 let seed=37;const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
 for(let i=0;i<240;i++)segments.push({a:[rand()*240-120,rand()*240-120,rand()*12-6],b:[rand()*240-120,rand()*240-120,rand()*12-6]});
 for(const s of tile.surfaces.slice(0,50)){
  segments.push({a:s.center.map((x,i)=>x-s.normal[i]*2),b:s.center.map((x,i)=>x+s.normal[i]*2)});
  segments.push({a:s.corners[0],b:s.corners[1]});
  segments.push({a:s.center.map((x,i)=>x-s.normal[i]*1e-9),b:s.center.map((x,i)=>x+s.normal[i]*2)});
 }
 geometry.prepareBatchVisibility(tile);
 const batch=geometry.querySegments(tile,segments);
 let indexedTests=0;for(const [i,ray] of segments.entries()){const got=querySegment(tile,ray.a,ray.b),reference=querySegment(tile,ray.a,ray.b,{surfaceIndices:all});assert.deepEqual(batch[i],got);assert.deepEqual(exact(got),exact(reference));indexedTests+=got.surfaceTests;}
 assert.ok(indexedTests<segments.length*tile.surfaces.length*.1,'index must avoid most exact finite-surface tests without losing contacts');
 assert.equal(Object.isFrozen(tile),true);assert.equal(tile.surfaces.length,1024);
});
test('a legacy hardware helper never receives an oversized mask or a truncated large workset',async()=>{
 let dispatches=0;const client={closed:false,async capability(){return {supported:true,hardware:true,maximumSurfaces:128,visibilityProtocol:1};},async dispatch(request){if(request.generation===0){assert.equal(request.surfaces.length,1);return {masks:new Uint32Array([1,0,0,0]),metrics:{roundTripMs:0}};}dispatches++;throw Error('no oversized submission');},close(){this.closed=true;}};
 const tile=createTile(input(),{maximumSurfaces:2048}),backend=new AcousticAcceleration({mode:'gpu',clientFactory:()=>client});await backend.ready();
 const rays=[{a:[-100,-100,-4],b:[100,100,4]}];
 try{const got=await backend.query(tile,rays,{generation:1});assert.deepEqual(got,rays.map(r=>querySegment(tile,r.a,r.b)));assert.equal(tile.surfaces.length,1024);assert.equal(dispatches,0);assert.equal(backend.diagnostics().activeAcceleration,'cpu');assert.match(backend.diagnostics().fallbackReason,/extended-global-mask/);}finally{backend.close();}
});
