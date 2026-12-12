import assert from 'node:assert/strict';
import test from 'node:test';
import {FiniteVisibility} from '../src/acoustics/world/finite-visibility.mjs';
import {createFiniteField,finiteArrival,triangleSupport} from '../src/acoustics/engine/finite-arrivals.mjs';

const bounds={min:[-20,-20,-20],max:[20,20,20]};
const hard={reflection:[.81,.49,.25],transmission:[0,0,0],basis:'authored-assumption',reference:'fixture'};
const floor=[[-9,-9,0],[9,-9,0],[0,12,0]];
const wall=[[-1,-3,.1],[-1,3,.1],[-1,0,5]];
const segments=[{bounds,id:'near',kind:'receiver'}];
function scene(faces,flags=null,regions=segments){
 const vertices=new Float64Array(faces.flat(2));
 const index=new FiniteVisibility({vertices,bounds,exclusions:flags});
 return createFiniteField({index,bounds,regions,materials:faces.map(()=>hard)});
}
const speaker={position:[-2,0,1.5],forward:[1,0,0],directivity:0};
const ear={position:[2,0,1.5],velocity:[0,0,0],right:[1,0,0]};
const support=triangleSupport(0,floor);
const solve=(field,sequence=[],listener=ear)=>finiteArrival(field,speaker,listener,sequence,0);

test('one finite bounce takes five metres and uses reflected energy once',()=>{
 const f=scene([floor]),p=solve(f,[support]);
 assert.equal(p.status,'renderable');
 assert.equal(p.distance,5);
 assert.equal(p.delay,5/343);
 assert.deepEqual(p.points,[[0,0,0]]);
 assert.equal(p.coverageLegs01.length,2);
 assert.ok(Math.abs(p.bands[0]-.9/5*10**(-.0001*5/20))<1e-10);
 assert.equal(solve(f).distance,4);
 const moving=solve(f,[],{...ear,velocity:[7,0,0]});
 assert.ok(Math.abs(moving.delay-4/336)<1e-10);
 assert.ok(Math.abs(moving.retardedResidual)<1e-10);
 assert.equal(solve(f,[support],{...ear,right:[-1,0,0]}).pan,-p.pan);
});

test('applies occlusion and uncertainty on source and receiver legs independently',()=>{
 for(const sign of [-1,1]){
  const block=wall.map(([x,y,z])=>[sign*x,y,z]);
  const field=scene([floor,block]);
  assert.equal(solve(field).status,'blocked-no-modelled-path');
  assert.equal(solve(field,[support]).status,'blocked-reflection');
  const other=scene([floor,block],new Uint8Array([0,1]));
  assert.equal(solve(other).status,'unknown');
  assert.equal(solve(other,[support]).status,'unknown');
 }
 const split=[{id:'a',kind:'receiver',bounds:{min:[-10,-10,-1],max:[-.01,10,10]}},
  {id:'b',kind:'emitter',bounds:{min:[0,-10,-1],max:[10,10,10]}}];
 assert.equal(solve(scene([floor],null,split)).status,'coverage-unavailable');
});

test('refuses an image that lands beyond its physical triangle',()=>{
 const small=floor.map(([x,y,z])=>[x+12,y,z]);
 assert.equal(solve(scene([small]),[triangleSupport(0,small)]).status,'outside-finite-patch-or-opening');
});

test('does not manufacture a return for an unassigned material',()=>{
 const field=scene([floor]);
 field.materials[0]=null;
 assert.equal(solve(field,[support]).status,'material-unknown');
 assert.equal(solve(field).status,'renderable');
});

test('a calculated return never asserts observed activation or installed freshness',()=>{
 const path=solve(scene([floor]),[support]);
 assert.equal(path.geometryEvidence,'retained-physical-model');
 assert.equal(path.visibility,'conditional-retained-path');
 assert.equal(path.runtimeActivationVerified,false);
});
