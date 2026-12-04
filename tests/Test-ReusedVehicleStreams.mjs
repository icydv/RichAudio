import assert from 'node:assert/strict';
import test from 'node:test';
import {describeInstalledStockGraph} from '../src/acoustics/vehicle/installed-stock-registry.mjs';
const hex=n=>'0x'+n.toString(16).padStart(8,'0');
function fixture(ids){
 const links=ids.map((n,i)=>({Index:i,FullRelStreamHash:hex(n+0x20000000),MaskedAwcStreamId:hex(n),ContainerHash:'0x00000030',
  State:'verified-installed-container-and-stream',CandidateCount:1,Candidates:[{SourceArchive:'base.rpf',Path:'base.rpf/bank.awc'}],
  AwcSHA256:'a'.repeat(64),Stream:{StreamId:hex(n),Frames:8200+n,SampleRate:32000,Codec:0}}));
 return {Sounds:{EngineAccel:{ParserType:'Dat54GranularSound',ChannelLinks:links}}};
}
test('paired engine and exhaust accel/decel reuse retains six original slot identities',()=>{
 const model=fixture([1,2,1,2,3,4]),d=describeInstalledStockGraph(model,'player');
 assert.ok(d);assert.deepEqual(JSON.parse(d.signature).map(stream=>stream[0]),[1,2,1,2,3,4]);
 for(const ids of [[1,2,1,3,4,5],[1,2,2,1,3,4],[1,1,1,1,3,3],[1,2,1,2,3,3]]){
  assert.equal(describeInstalledStockGraph(fixture(ids),'player'),null);
 }
 for(const change of [s=>s.FullRelStreamHash=hex(1),s=>s.ContainerHash=hex(8),s=>s.Stream.Frames++,s=>s.Candidates[0].Path='base.rpf/other.awc']){
  const changed=structuredClone(model);change(changed.Sounds.EngineAccel.ChannelLinks[2]);assert.equal(describeInstalledStockGraph(changed,'player'),null);
 }
});