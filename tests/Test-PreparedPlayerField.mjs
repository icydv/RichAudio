import test from 'node:test';
import assert from 'node:assert/strict';
import {FiniteVisibility} from '../src/acoustics/world/finite-visibility.mjs';
import {createFiniteField} from '../src/acoustics/engine/finite-arrivals.mjs';
import {ReflectorWorksets} from '../src/acoustics/world/reflector-worksets.mjs';
import {StockVehicleSource} from '../src/acoustics/vehicle/stock-source.mjs';
import {PreparedPlayerField} from '../src/acoustics/vehicle/prepared-player-field.mjs';

function fixture(){
 const vertices=new Float64Array([-20,-20,0,20,-20,0,0,20,0]);
 const bounds={min:[-25,-25,-4],max:[25,25,10]};
 const index=new FiniteVisibility({vertices,bounds});
 const material={reflection:[.8,.6,.5],transmission:[0,0,0],basis:'authored-assumption',reference:'fixture'};
 const field=createFiniteField({index,bounds,materials:[material],regions:[{id:'local',kind:'receiver',bounds}]});
 const work=new ReflectorWorksets(field,vertices);
 work.prepare();work.prepareOrders(2);
 const samples=Float32Array.from({length:8192},(_,i)=>.05*Math.cos(i*.083));
 const asset={frames:samples.length,sampleRate:24000,samples,nativePeak:.05};
 const bank={model:'prototipo',layers:Object.fromEntries(['engine','exhaust'].map(role=>
  [role,Object.fromEntries(['idle','accel','decel'].map(mode=>[mode,asset]))]))};
 return new PreparedPlayerField({work,voice:new StockVehicleSource(bank),instance:'one',generation:1});
}
const pose=i=>({instance:'one',generation:1,enabled:true,owns:true,driver:true,observation:i,observedAt:i*512/48,
 validUntil:i*512/48+250,geometryUntil:10000,
 sources:[{position:[1,1,1],forward:[0,1,0],directivity:0},{position:[1,0,1],forward:[0,-1,0],directivity:0,roadExhaust:true}],
 listener:{position:[1,-3,2],velocity:[0,0,0],right:[1,0,0]}});
const controls={running:true,operatingPoint:.42,load:.72,lift:false};
test('keeps a single source clock and withdraws before rendering a different player model',()=>{
 const p=fixture();
 let received=false;
 for(let i=0;i<32;i++){
  const s=pose(i),r=p.process(s,s.observedAt,'prototipo',controls);
  if(r.stems?.[1].some(Boolean))received=true;
  assert.equal(p.voice.frame,512*(i+1));
 }
 assert.ok(received);
 const s=pose(32);
 assert.equal(p.process(s,s.observedAt,'other',controls),null);
 assert.equal(p.process(s,s.observedAt,'prototipo',controls),null);
 assert.equal(p.voice.frame,32*512);
});
test('rejects an unauthorised owner and refuses to keep rendering after source loss',()=>{
 for(const change of [{driver:false},{owns:false},{generation:2},{enabled:false}]){
  const p=fixture(),s=pose(0);
  assert.equal(p.process({...s,...change},0,'prototipo',controls),null);
  assert.equal(p.voice.frame,0);
 }
 const p=fixture();
 assert.equal(p.process(pose(0),0,'prototipo',{...controls,running:false}),null);
 assert.ok(p.field.retired);
});

test('drain keeps travelling pressure without advancing or restarting the voice',()=>{
 const p=fixture();
 for(let i=0;i<12;i++)p.process(pose(i),i*512/48,'prototipo',controls);
 const tail=p.process(pose(12),12*512/48,'prototipo',null,{drain:true});
 assert.ok(tail.stems[1].some(Boolean));
 assert.equal(p.voice.frame,12*512);
 assert.equal(p.process(pose(13),13*512/48,'prototipo',controls),null);
});
