import test from 'node:test';
import assert from 'node:assert/strict';
import {FiniteVisibility} from '../src/acoustics/world/finite-visibility.mjs';

const hull={min:[-20,-20,-20],max:[20,20,20]};
const face=x=>[x,0,0, x,2,0, x,0,2];
const coords=new Float64Array(Array.from({length:31},(_,i)=>face(15-i)).flat());
const setup=(extra={})=>new FiniteVisibility({vertices:coords,bounds:hull,...extra});

test('reports ordered finite crossings through every branch and both windings',()=>{
 const field=setup();
 const from=[-16,.4,.4],to=[16,.4,.4];
 const forward=field.segment(from,to);
 assert.equal(forward.hits.length,31);
 assert.deepEqual(forward.hits.map(h=>h.face),Array.from({length:31},(_,i)=>30-i));
 assert.equal(forward.hits[0].t,1/32);
 assert.equal(field.segment(to,from).hits[30].face,30);
 assert.deepEqual(field.segment([-16,1.2,1.2],[16,1.2,1.2]).hits,[]);
 assert.equal(field.segment([0,.4,.4],[.5,.4,.4]).hits[0].t,0);
 assert.deepEqual(field.overlap({min:[-.8,0,0],max:[.8,.1,.1]}),[15]);
});

test('separates incomplete coverage, competing geometry and coplanar contact',()=>{
 const exclusions=new Uint8Array(31);exclusions[15]=1;
 const field=setup({exclusions,unknown:[{min:[.2,.3,.3],max:[.4,.5,.5]}]});
 const q=field.segment([-.8,.4,.4],[.8,.4,.4]);
 assert.equal(q.hits.length,0);
 assert.deepEqual(q.unknown,['region-0','face-15']);
 assert.deepEqual(field.segment([0,-1,.5],[0,.5,.5]).ambiguous,[15]);
 assert.deepEqual(field.segment([0,-2,.5],[0,-1,.5]).ambiguous,[]);
 assert.ok(field.segment([0,0,22],[0,0,4]).unknown.length);
 assert.throws(()=>field.segment([NaN,0,0],[0,1,1]));
 assert.throws(()=>setup({vertices:new Float64Array(9)}));
});

test('owns the geometry used to build its index',()=>{
 const vertices=coords.slice();
 const field=setup({vertices});
 vertices.fill(22);
 assert.equal(field.segment([-.5,.4,.4],[.5,.4,.4]).hits[0].face,15);
});

test('rotated thin triangles and back faces still block',()=>{
 const vertices=new Float64Array([0,0,0, 0,.0001,0, .0001,0,.0001]);
 const field=new FiniteVisibility({vertices,bounds:hull});
 for(const sign of [1,-1]){
  const offset=.000001*sign;
  const q=field.segment([.00002,.00002,.00002+offset],[.00002,.00002,.00002-offset]);
  assert.equal(q.hits.length,1);
  assert.ok(Math.abs(q.hits[0].t-.5)<1e-8);
 }
});

test('isolates long faces among dense short panels without losing contacts',()=>{
 const vertices=[];
 for(let i=0;i<4096;i++) {
   const x=(i%64)*.2-6,y=Math.floor(i/64)*.2-6;
   vertices.push(x,y,0,x+.1,y,0,x,y+.1,0);
   if(i%23===0)vertices.push(x-4,y,-5,x+4,y,-5,x,y+.01,10);
 }
 const field=new FiniteVisibility({vertices:new Float64Array(vertices),bounds:hull});
 let worst=0;
 for(let i=0;i<64;i++){
   const y=i*.2-5.97;
   const q=field.segment([-10,y,2],[10,y,2]);
   assert.equal(q.hits.length,0);
   worst=Math.max(worst,q.surfaceTests);
 }
 assert.ok(worst<=40,'small ground panels tested for elevated ray '+worst);
});
