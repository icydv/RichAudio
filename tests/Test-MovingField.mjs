import test from 'node:test';
import assert from 'node:assert/strict';
import {MovingField} from '../src/acoustics/streaming/moving-field.mjs';
import {createFiniteField} from '../src/acoustics/engine/finite-arrivals.mjs';
import {FiniteVisibility} from '../src/acoustics/world/finite-visibility.mjs';
import {ReflectorWorksets} from '../src/acoustics/world/reflector-worksets.mjs';

const bounds={min:[-32,-32,-32],max:[32,32,32]},vertices=new Float64Array([-10,-10,0,10,-10,0,0,10,0]);
const index=new FiniteVisibility({vertices,bounds});
const field=createFiniteField({bounds,index,regions:[{id:'local',bounds,kind:'receiver'}],
 materials:[{reflection:[.8,.7,.6],transmission:[0,0,0],basis:'assumed',reference:'wall'}]});
const bank=new ReflectorWorksets(field,vertices);
bank.prepare();bank.prepareOrders(2);
const frame=i=>({observation:i,instance:'one',generation:1,enabled:true,owns:true,driver:true,observedAt:i*512/48,
 validUntil:i*512/48+250,geometryUntil:5000,
 sources:[{position:[2,0,1],forward:[0,1,0],directivity:0},{position:[2,-1,1],forward:[0,-1,0],directivity:0,roadExhaust:true}],
 listener:{position:[-2,0,1],right:[0,1,0],velocity:[0,0,0]}});
const newRun=()=>new MovingField({bank,generation:1,instance:'one',gains:[1,1]});
const signal=new Float32Array(512).fill(.2);
function advance(run,s,now=s.observedAt){return run.render(s,now,[signal,signal]);}
test('retires the generation on discontinuity without replaying valid old audio',()=>{
 for(const change of [{driver:false},{owns:false},{enabled:false},{instance:'two'},{generation:2},{geometryUntil:20},
   {observedAt:1000},{observation:1},{validUntil:30},{listener:{...frame(3).listener,position:[40,0,1]}}]){
  const run=newRun();
  advance(run,frame(0));advance(run,frame(1));
  assert.ok(advance(run,frame(2)).stems[0].some(Boolean));
  assert.equal(advance(run,{...frame(3),...change},32),null);
  assert.equal(advance(run,frame(4)),null);
 }
});

test('keeps the original expiry on pressure already travelling',()=>{
 const run=newRun();
 assert.equal(advance(run,frame(0)).stems,null);
 const first=advance(run,frame(1));
 assert.equal(first.stems[0].some(Boolean),false);
 assert.equal(first.stems[1].some(Boolean),false);
 const r=advance(run,frame(2));
 assert.equal(r.stems.deadline,250);
 assert.equal(r.results.length,2);
 assert.ok(r.stems[1].some(Boolean));
 assert.ok(r.stems[0].some(Boolean));
 assert.equal(advance(run,frame(3),152),null);
});
