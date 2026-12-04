import test from 'node:test';
import assert from 'node:assert/strict';
import {bicyclePedalEvent} from '../src/acoustics/vehicle/pedal-variants.mjs';

const child='0xa5aa1707';
const candidates=['bike_one','bike_two'].flatMap((model,index)=>[
  {model,modelHash:(0x70+index).toString(16).padStart(8,'0'),field:'Pedal',selector:'0x28a67291',rel:child,stream:'0x18cf1971',fullFilename:'0xf8cf1971',variant:0}
]);
const spec={model:0x71,role:'pedal',state:child};
test('pedal events bind an explicit selected child on the observed bicycle',()=>{
  const actual=bicyclePedalEvent(spec,()=>candidates);
  assert.equal(actual.model,'bike_two');
  assert.equal(actual.row,candidates[1]);
});
test('unknown, duplicated or mismatched pedal selections cannot emit a substitute',()=>{
  for(const bad of [{model:0x72},{role:'bell'},{state:'random'},{state:'0x12345678'}])
    assert.throws(()=>bicyclePedalEvent({...spec,...bad},()=>candidates));
  assert.throws(()=>bicyclePedalEvent(spec,()=>[...candidates,candidates[1]]));
  assert.throws(()=>bicyclePedalEvent(spec,()=>[{...candidates[1],fullFilename:'0x00000000'}]));
});

