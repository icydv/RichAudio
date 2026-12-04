import assert from 'node:assert/strict';
import test from 'node:test';
import {projectRegisteredWavepacks} from '../src/acoustics/vehicle/registered-wavepack-projection.mjs';

const hex=n=>'0x'+n.toString(16).padStart(8,'0');
const sha='a'.repeat(64),folder='x64/audio/sfx/example';
const archive=pack=>'outer.rpf/dlcpacks/'+pack+'/dlc.rpf';
const member=pack=>archive(pack)+'/'+folder+'/bank.awc';
function manifest(pack,layer,registered){
 const prefix=layer==='base'?archive(pack):'update/update.rpf/dlc_patch/'+pack;
 const device='dlc_'+pack;
 return {pack,layer,device,setupMember:prefix+'/setup2.xml',contentMember:prefix+'/content.xml',setupSha256:sha,contentSha256:sha,
  matchingPatchWaveMembers:[],setupGroups:[{name:'GROUP_STARTUP',sets:['enable']}],wavePacks:[{
   path:device+':/%PLATFORM%/audio/sfx/'+(registered?'example':'different'),enabled:true,disables:[],enables:[{name:'enable',mapChangeSet:'',executionConditions:null}]
  }]};
}
function fixture(){
 const candidates=['one','two'].map(p=>({SourceArchive:archive(p),Path:member(p),ContainerHashInput:'example/bank'}));
 const table=Array.from({length:6},(_,i)=>({index:i,full:hex(0x40000000+i+1),masked:hex(i+1),rawVolume:i*10,matches:1,codec:0,
  frames:8000+i,rate:24000,pcm16Sha256:sha,rawStreamSha256:sha}));
 const links=table.map(s=>({Index:s.index,State:'ambiguous-installed-container',CandidateCount:2,Candidates:candidates,
  AwcSHA256:null,Stream:null,FullRelStreamHash:s.full,MaskedAwcStreamId:s.masked,RawChannelVolume:s.rawVolume}));
 const graph={ParserType:'Dat54GranularSound',Hash:'12345678',SourceRel:'sound.rel',ChannelLinks:links};
 const original={InputBinding:{GameExecutableSHA256:sha,CodeWalkerCoreSHA256:sha},DlcNames:['one','two'],
  Vehicles:[{Model:'example',ModelHash:'00000007',Sounds:{EngineAccel:graph}}]};
 const spec={schema:1,baseSha256:sha,gameSha256:sha,parserSha256:sha,manifests:['one','two'].flatMap(pack=>
  ['base','patch'].map(layer=>manifest(pack,layer,pack==='two'))),roles:[{context:'player',aliases:[7],graph:graph.Hash,source:graph.SourceRel,
   member:member('two'),archive:archive('two'),awcSha256:sha,archiveSha256:sha,table}]};
 return {original,spec};
}
test('active base and patch declarations under one device select the corresponding original member in every slot',()=>{
 const {original,spec}=fixture(),r=projectRegisteredWavepacks(original,sha,spec);
 assert.deepEqual([...r.allowed.keys()],['7:player']);
 for(const s of r.catalogue.Vehicles[0].Sounds.EngineAccel.ChannelLinks){
  assert.equal(s.CandidateCount,1);assert.equal(s.Candidates[0].Path,member('two'));
  assert.equal(s.Stream.StreamId,hex(s.Index+1));assert.equal(s.Stream.Frames,8000+s.Index);
 }
 assert.equal(original.Vehicles[0].Sounds.EngineAccel.ChannelLinks[0].CandidateCount,2);
});
const rejects=[
 ['both devices registered',s=>s.manifests.filter(m=>m.pack==='one').forEach(m=>m.wavePacks[0].path='dlc_one:/%PLATFORM%/audio/sfx/example')],
 ['conditional enable',s=>s.manifests[2].wavePacks[0].enables[0].executionConditions=['optional']],
 ['missing startup enable',s=>s.manifests[3].setupGroups[0].sets=[]],
 ['missing patch layer',s=>s.manifests.pop()],
 ['same model-role twice',s=>s.roles[0].aliases.push(7)],
 ['outside model roster',s=>s.roles[0].aliases=[8]],
 ['inactive pack',(_,c)=>c.DlcNames=['one']],
 ['different physical member',s=>s.roles[0].member=member('one')],
 ['conflicting original candidates',(_,c)=>{const l=c.Vehicles[0].Sounds.EngineAccel.ChannelLinks[0];l.Candidates=[l.Candidates[0],l.Candidates[0]];}],
 ['changed selected graph',s=>s.roles[0].graph='22222222'],
 ['changed stream reference',s=>s.roles[0].table[1].full=hex(44)],
 ['changed source PCM evidence',s=>s.roles[0].table[1].rawStreamSha256='b'.repeat(64)],
 ['changed raw channel volume',s=>s.roles[0].table[1].rawVolume++]
];
for(const [reason,mutate] of rejects)test('registered projection refuses '+reason,()=>{
 const {original,spec}=fixture();mutate(spec,original);assert.throws(()=>projectRegisteredWavepacks(original,sha,spec),/registered wavepack/);
});
