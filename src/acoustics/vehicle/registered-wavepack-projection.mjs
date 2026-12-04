// Reproduce a small decoder catalogue from the original ambiguous links and an
// independently inspected, package-bound projection of the installed DLC manifests.
import {createHash} from 'node:crypto';

const check=(condition,message)=>{if(!condition)throw Error('registered wavepack: '+message);};
const norm=x=>typeof x==='string'?x.toLowerCase().replaceAll('\\','/'):'';
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/i.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
const intId=x=>typeof x==='string'&&/^(?:0x)?[a-f0-9]{8}$/i.test(x)?parseInt(x,16):null;

function isRegistered(manifests,archive,folder,selectedDlc){
 const match=/^(\w+\.rpf)\/dlcpacks\/(\w+)\/dlc\.rpf$/.exec(archive);
 check(match&&selectedDlc.has(match[2]),'unknown outer DLC archive');
 const pack=match[2],rows=manifests.filter(r=>norm(r.pack)===pack);
 check(rows.length===2&&new Set(rows.map(r=>r.layer)).size===2,'both base and patch required');
 check(new Set(rows.map(r=>norm(r.device))).size===1,'ambiguous device');
 const states=rows.map(row=>{
  const prefix=row.layer==='base'?archive:row.layer==='patch'?'update/update.rpf/dlc_patch/'+pack:null;
  check(prefix&&norm(row.setupMember)===prefix+'/setup2.xml'&&norm(row.contentMember)===prefix+'/content.xml'&&
   digest(row.setupSha256)&&digest(row.contentSha256)&&row.matchingPatchWaveMembers?.length===0,'unverified declaration layer');
  const route=norm(row.device)+':/'+folder;
  const entries=row.wavePacks.filter(w=>norm(w.path).replace('/%platform%/','/x64/')===route);
  if(!entries.length)return false;
  const [w]=entries;
  const groups=row.setupGroups.filter(g=>g.name==='GROUP_STARTUP');
  check(entries.length===1&&groups.length===1&&w.enables?.length===1&&w.disables?.length===0&&w.enabled===true&&
   w.enables[0].executionConditions===null&&w.enables[0].mapChangeSet===''&&
   groups[0].sets.some(n=>norm(n)===norm(w.enables[0].name)),'conditional or conflicting wavepack');
  return true;
 });
 check(states[0]===states[1],'base/patch disagreement');
 return states[0];
}

export function projectRegisteredWavepacks(original,baseSha256,spec){
 check(spec?.schema===1&&digest(baseSha256)&&spec.baseSha256===baseSha256&&
  norm(spec.gameSha256)===norm(original.InputBinding.GameExecutableSHA256)&&
  norm(spec.parserSha256)===norm(original.InputBinding.CodeWalkerCoreSHA256),'catalogue, game or parser differs');
 check(Array.isArray(spec.roles)&&spec.roles.length>0&&spec.roles.length<=32&&
  Array.isArray(spec.manifests)&&spec.manifests.length>0&&spec.manifests.length<=64,'unbounded role registrations');
 const targetIds=new Set(spec.roles.flatMap(r=>r.aliases)),models=new Map(),allowed=new Map();
 check(targetIds.size>0&&targetIds.size<=64,'unbounded model list');
 for(const v of original.Vehicles){
  const id=intId(v.ModelHash);
  if(targetIds.has(id))models.set(id,structuredClone(v));
 }
 const selectedDlc=new Set(original.DlcNames.map(norm));
 for(const r of spec.roles){
  const npc=r.context==='npc',field=npc?'EngineAccelNPC':'EngineAccel',indices=npc?[0,1,4,5]:[0,1,2,3,4,5];
  check((npc||r.context==='player')&&r.table?.length===indices.length&&digest(r.awcSha256)&&digest(r.archiveSha256),'incomplete stream table');
  for(const id of r.aliases){
   const model=models.get(id),graph=model?.Sounds?.[field],key=id+':'+r.context;
   check(!allowed.has(key)&&graph?.ParserType==='Dat54GranularSound'&&norm(graph.Hash)===norm(r.graph)&&norm(graph.SourceRel)===norm(r.source)&&graph.ChannelLinks?.length===6,'wrong or duplicate model role');
   for(const i of indices){
    const link=graph.ChannelLinks[i],stream=r.table.find(s=>s.index===i);
    check(link.Index===i&&link.State==='ambiguous-installed-container'&&link.CandidateCount===2&&link.Candidates?.length===2&&
     link.AwcSHA256===null&&link.Stream===null&&stream&&stream.matches===1&&link.FullRelStreamHash===stream.full&&link.MaskedAwcStreamId===stream.masked&&
     link.RawChannelVolume===stream.rawVolume&&intId(stream.masked)===(intId(stream.full)&0x1fffffff)&&
     stream.codec===0&&Number.isSafeInteger(stream.frames)&&stream.frames>4096&&stream.frames<=1920000&&
     Number.isInteger(stream.rate)&&stream.rate>0&&digest(stream.pcm16Sha256)&&norm(stream.pcm16Sha256)===norm(stream.rawStreamSha256),'changed channel, stream or control metadata');
    const paths=link.Candidates.map(c=>norm(c.Path)),archives=link.Candidates.map(c=>norm(c.SourceArchive));
    check(new Set(archives).size===2&&new Set(paths).size===2,'candidate identity collision');
    const winners=link.Candidates.filter((c,j)=>{
     const arc=archives[j],p=paths[j],folder=p.slice(arc.length+1,p.lastIndexOf('/')),name=p.slice(p.lastIndexOf('/')+1,-4);
     check(p.startsWith(arc+'/')&&p.endsWith('.awc')&&folder.startsWith('x64/audio/sfx/')&&
      norm(c.ContainerHashInput)===folder.split('/').at(-1)+'/'+name,'container path mismatch');
     return isRegistered(spec.manifests,arc,folder,selectedDlc);
    });
    check(winners.length===1&&norm(winners[0].Path)===r.member&&norm(winners[0].SourceArchive)===r.archive,'registration did not select the requested member');
    Object.assign(link,{State:'verified-installed-container-and-stream',CandidateCount:1,Candidates:[winners[0]],AwcSHA256:r.awcSha256,
     Stream:{StreamId:stream.masked,Frames:stream.frames,SampleRate:stream.rate,Codec:stream.codec}});
   }
   allowed.set(key,r);
  }
 }
 const catalogue={Schema:1,Stage:'codewalker-resolved-installation-model',ParserErrorCount:0,ModsFolderResolutionEnabled:false,
  InputBinding:original.InputBinding,Vehicles:[...models.values()],ProjectionSource:{baseSha256,registrationSha256:hash(JSON.stringify(spec))}};
 const bytes=Buffer.from(JSON.stringify(catalogue)+'\n');
 return {catalogue,bytes,sha256:hash(bytes),models,allowed};
}
