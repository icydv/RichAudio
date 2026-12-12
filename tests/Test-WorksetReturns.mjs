import test from 'node:test';
import assert from 'node:assert/strict';
import {FiniteVisibility} from '../src/acoustics/world/finite-visibility.mjs';
import {createFiniteField} from '../src/acoustics/engine/finite-arrivals.mjs';
import {ReflectorWorksets} from '../src/acoustics/world/reflector-worksets.mjs';

const bounds={min:[-60,-60,-60],max:[60,60,60]};
const floor=[[-30,-30,0],[30,-30,0],[0,30,0]];
const left=[[-30,-3,0],[30,-3,0],[0,-3,18]];
const right=left.map(([x,y,z])=>[x,-y,z]);
const energy={reflection:[.8,.7,.6],transmission:[0,0,0],basis:'authored-assumption',reference:'test'};
const source={position:[-2,0,1.5],forward:[1,0,0],directivity:0};
const ear={position:[2,0,1.5],velocity:[0,0,0],right:[0,1,0]};
function make(excluded=false){
 const vertices=new Float64Array([floor,left,right].flat(2));
 const index=new FiniteVisibility({vertices,bounds,exclusions:new Uint8Array([0,0,+excluded])});
 const field=createFiniteField({index,bounds,regions:[{id:'area',bounds,kind:'receiver'}],
   materials:[energy,energy,excluded?null:energy]});
 const work=new ReflectorWorksets(field,vertices);
 work.prepare();work.prepareOrders(1.5);
 return work;
}
test('selects first, double and triple reflections from physical finite contacts',()=>{
 const w=make();
 const {paths}=w.query(source,ear,0);
 assert.equal(paths.filter(p=>p.order===1).length,3);
 for(const [ids,y] of [[[1,2],12],[[2,1,2],18]]){
  const p=paths.find(p=>p.faces.join()===ids.join());
  assert.ok(p&&Math.abs(p.distance-Math.hypot(4,y))<1e-8);
  assert.equal(p.coverageLegs01.length,ids.length+1);
 }
});
test('an alternate layer cannot create an audible specular path',()=>{
 const w=make(true);
 const {paths}=w.query(source,ear,0);
 assert.equal(paths.filter(p=>p.order===1).length,2);
 assert.ok(paths.every(p=>!p.faces.includes(2)));
});
test('returns silence beyond prepared coverage and keeps stable identities across cells',()=>{
 const w=make();
 const first=w.query(source,ear,0);
 const next=w.query({...source,position:[-2.1,0,1.5]},ear,.01);
 assert.notEqual(first.cell,next.cell);
 assert.deepEqual(first.paths.map(p=>p.id).sort(),next.paths.map(p=>p.id).sort());
 assert.equal(w.query(source,{...ear,position:[61,0,1]},.02).paths.length,0);
});

test('rejects impossible higher order images before allocating full paths',()=>{
 const w=make();
 const r=w.query({...source,position:[31,0,1.5]},{...ear,position:[35,0,1.5]},0);
 assert.ok(r.earlyRejected>0);
 assert.ok(r.proposals>r.paths.length);
 assert.deepEqual(r.paths.map(p=>p.order),[0]);
});

test('a finite wall can return sound around a screen that blocks the direct path',()=>{
 const screen=[[0,-1,0],[0,1,0],[0,0,4]];
 const vertices=new Float64Array([screen,right].flat(2));
 const index=new FiniteVisibility({vertices,bounds});
 const field=createFiniteField({index,bounds,regions:[{id:'scene',bounds,kind:'receiver'}],materials:[energy,energy]});
 const w=new ReflectorWorksets(field,vertices);
 w.prepare();
 const covered=w.query(source,ear,0,{order:1});
 assert.equal(covered.direct.status,'blocked-no-modelled-path');
 assert.deepEqual(covered.direct.hits.map(h=>h.face),[0]);
 assert.deepEqual(covered.paths.map(p=>p.faces),[[1]]);
 assert.ok(Math.abs(covered.paths[0].distance-Math.sqrt(52))<1e-8);
 const around=w.query({...source,position:[1,0,1.5]},ear,.01,{order:1});
 assert.ok(around.paths.some(p=>p.order===0));
 assert.ok(around.paths.some(p=>p.order===1));
});
