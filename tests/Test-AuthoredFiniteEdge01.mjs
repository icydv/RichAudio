import test from 'node:test';
import assert from 'node:assert/strict';
import {finiteRigidEdgeImpulse01} from '../src/acoustics/engine/finite-edge01.mjs';
import {createFiniteEdgeHistory01,writeFiniteEdgeHistory01,prepareFiniteEdgeMix01,stepFiniteEdgeMix01} from '../src/acoustics/streaming/finite-edge-mix01.mjs';

test('finite rigid edge yields causal signed pressure for the hidden Blade geometry',()=>{
  const r=finiteRigidEdgeImpulse01({source:[17,.75,.48],receiver:[-10,-1.25,1.65],length:7,soundSpeed:343});
  assert(r);
  assert(Math.abs(r.firstDelay- .079066)<2e-6);
  assert(Math.abs(r.lastDelay- .086393)<2e-6);
  assert(r.taps.length<=225&&r.taps.every((tap,i)=>tap.delay>=r.firstDelay-1e-12&&
    tap.delay<=r.lastDelay+1e-12&&(!i||tap.delay>=r.taps[i-1].delay)));
  const actual=[0,0];
  for(const t of r.taps){
    actual[0]+=t.pressure*Math.cos(2*Math.PI*500*t.delay);
    actual[1]-=t.pressure*Math.sin(2*Math.PI*500*t.delay);
  }
  // Independent high-resolution Svensson–Fred–Vanderkooy integral, 1/r normalization.
  assert(Math.hypot(actual[0]+.0203286878, actual[1]-.0113892910)<.00045);
});

test('finite edge integration refuses a point inside the building and clips an exterior apex to the physical endpoint',()=>{
  const sample=(source,receiver)=>finiteRigidEdgeImpulse01({source,receiver,length:7,soundSpeed:343});
  assert.equal(sample([1,-1,1],[-10,-1.25,1.65]),null);
  const r=sample([8,.75,9],[-10,-1.25,9]);
  assert(r);
  assert.equal(r.closest,7);
  assert(Math.abs(r.firstDelay-(Math.hypot(8,.75,2)+Math.hypot(10,1.25,2))/343)<1e-12);
});
import {acousticScene,material} from '../src/acoustics/engine/contracts.mjs';
import {createTile} from '../src/acoustics/research/local-geometry.mjs';
import {VehicleAcousticPipeline as Pipeline,vehicleSampleRate as rate,vehicleBlockFrames as frames} from '../src/acoustics/vehicle/pipeline.mjs';
import {patch,sceneInput} from './fixtures/acoustics-scenes.mjs';

const walls=[patch('north-face',[26,1.25,3.5],[0,1,0],[1,0,0],[16,3.5]),
  patch('west-face',[10,-14.375,3.5],[-1,0,0],[0,1,0],[15.625,3.5])];
const position=(p)=>({position:p,velocity:[0,0,0],forward:[0,1,0],up:[0,0,1],generation:1});
const corner=options=>{
  const surfaces=options?.surfaces??walls;
  const tile=createTile({...sceneInput(),id:'authored-right-angle',bounds:{min:[-50,-40,-5],max:[50,10,12]},
    listenerAnchor:[0,0,1.65],surfaces,missingRegions:options?.missingRegions??[]});
  const rigid=material({reflection:[1,1,1],transmission:[0,0,0]});
  return acousticScene(tile,Object.fromEntries(surfaces.map(s=>[s.id,rigid])),{order:1});
};
const scope={start:[10,1.25,0],end:[10,1.25,7],faceDirection:[1,0,0],sourceIds:['blade']};

async function fixture(mode,scene=corner(),withdraw=false){
  const p=new Pipeline({scene,sourceIds:['bison','blade'],acceleration:'cpu'});
  if(mode){
    p.setAuthoredFiniteEdge01({...scope,mode});
    assert(p.renderer.slots.every(slot=>slot.finiteEdgeMix01===null),
      'The prepared pool must reserve its finite-edge field before the first arrival');
  }
  p.renderer.captureFiniteEdge01=true;
  const bison=[];
  p.renderer.pcmWitness={sampleStride:1,
    path(slot,l,r,frame){if(slot.source.id==='bison')bison.push([frame,l,r]);},output(){}};
  const input={blade:new Float32Array(frames),bison:new Float32Array(frames).fill(.04)};
  const left=new Float32Array(frames),right=new Float32Array(frames),blocks=[];
  try {
    for(let block=0;block<20;block++){
      const frame=block*frames,time=frame/rate;
      if(block===14&&withdraw)p.replaceScene(corner({missingRegions:[{id:'lost-edge',reason:'authored-unknown',
        bounds:{min:[9,1,0],max:[31,4,10]}}]}));
      await p.prepare({time,session:'edge-control',listener:position([0,0,1.65]),
        sources:[{id:'blade',...position([27,2,.48])},{id:'bison',...position([-19,-2.8,1.05])}]},
        {geometryTimeMs:1000*time});
      input.blade.fill(0);
      if(block===2)input.blade[0]=.5;
      p.process(input,left,right);
      blocks.push({left:left.slice(),fields:p.renderer.lastFiniteEdgeBlock01.fields});
    }
    return {blocks,bison};
  } finally {p.close();}
}

test('actual tagged-history pipeline renders a hidden edge and preserves the independent near voice',async()=>{
  const on=await fixture('edge'),off=await fixture('geometric'),ordinary=await fixture(null);
  assert.deepEqual(on.bison,off.bison);
  assert.deepEqual(on.bison,ordinary.bison);
  const positive=on.blocks.findIndex(row=>row.fields.some(f=>f.components[2].nonzeroFrames>0));
  assert.equal(positive,Math.floor((2*frames+.079066*rate)/frames));
  assert(on.blocks[positive].fields.every(f=>!f.directVisible&&f.components[0].nonzeroFrames===0));
  assert.notDeepEqual(on.blocks[positive].left,off.blocks[positive].left);
  assert(off.blocks.every(row=>row.fields.every(f=>f.components[2].nonzeroFrames===0)));
  assert.deepEqual(off.blocks.map(row=>row.left),ordinary.blocks.map(row=>row.left));
});

test('an unresolved leg and a coplanar seam never gain edge authority',async()=>{
  const seam=[patch('half-east',[10,-2.25,3.5],[-1,0,0],[0,1,0],[3.5,3.5]),
    patch('half-west',[10,4.75,3.5],[-1,0,0],[0,1,0],[3.5,3.5])];
  for(const scene of [
    corner({surfaces:seam}),
    corner({surfaces:[...walls,patch('unrelated',[15,2,1],[1,0,0],[0,1,0],[1,1])]}),
    corner({missingRegions:[{id:'unresolved',reason:'authored-unknown',bounds:{min:[11,1.5,0],max:[20,3,2]}}]}),
  ]){
    const result=await fixture('edge',scene);
    assert(result.blocks.every(row=>row.fields.length===0));
  }
  const withLoss=await fixture('edge',corner(),true);
  assert(withLoss.blocks.some(row=>row.fields.length>0));
  assert(withLoss.blocks.slice(14).every(row=>row.fields.length===0));
});

test('a silent finite-edge generation reads no taps and never hides a preceding generation',()=>{
  const history=createFiniteEdgeHistory01(64), stamps=new Int32Array(64).fill(-1), generations=new Float64Array(64);
  let reads=0;
  const source={finiteEdgeHistory01:history,pressureGain:1,generations,get frames(){reads++;return stamps;}};
  const field=generation=>prepareFiniteEdgeMix01(null,{generation,bands:[1,1,1],finiteEdge01:{
    key:'test-edge',components:[[],[],[{delay:2/48000,left:1,right:-.5}]],evidence:{}
  }},0,true);
  const stamp=(frame,generation,value)=>{
    const at=frame%64;
    stamps[at]=frame;generations[at]=generation;
    writeFiniteEdgeHistory01(history,at,value,generation,frame);
  };
  stamp(0,1,0);
  const first={source,generation:1,finiteEdgeMix01:field(1)};
  stepFiniteEdgeMix01(first,2,false);
  assert.equal(reads,0,'no source reads before the current generation emits pressure');
  assert.equal(first.finiteEdgeMix01.left,0);

  stamp(1,1,.5);
  stepFiniteEdgeMix01(first,2,true);
  assert.equal(reads,0,'pressure emitted at frame 1 cannot yet reach the receiver');
  assert.equal(first.finiteEdgeMix01.left,0);
  stepFiniteEdgeMix01(first,3,true);
  const pressure=first.finiteEdgeMix01.left;
  assert(pressure>0);
  assert.equal(first.finiteEdgeMix01.firstTap,1);
  stamp(3,2,0);
  const next={source,generation:2,finiteEdgeMix01:field(2)};
  reads=0;
  stepFiniteEdgeMix01(next,3,false);
  assert.equal(reads,0,'a quiet replacement generation must also skip its own unused taps');
  assert.equal(next.finiteEdgeMix01.left,0);
  first.inFlight={lastEmissionFrame:1};
  stepFiniteEdgeMix01(first,3,true);
  assert.equal(first.finiteEdgeMix01.left,pressure,'the original pressure may still arrive in flight');
  assert.equal(first.finiteEdgeMix01.lastTap,1);
});
