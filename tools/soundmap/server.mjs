import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {SessionRecorder,privateDirectory,replayFrame,LIMITS} from './recorder.mjs';
import {PassiveListener} from './passive.mjs';
import {SOUND_MAP_WIRE,geometryWireBudget} from './ui/wire-limits.mjs';
import {validLiveVehicleVoices} from './ui/model.mjs';
import {createOperatorMap01} from './operator-map01.mjs';

const ui=path.join(path.dirname(fileURLToPath(import.meta.url)),'ui');
const wireContract=fileURLToPath(new URL('../../src/acoustics/streaming/soundmap-wire.mjs',import.meta.url));
const equal=(a,b)=>typeof a==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
async function body(req,limit){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw Error('Request byte bound');chunks.push(chunk);}return Buffer.concat(chunks);}
export async function startSoundMap({root=path.resolve('.'),port=17833,now=Date.now,ownerId=null,installedContext=null,viewOnly=false,viewOnlyMap=false,passiveOnly=false,worldAtlas=null,sourceReceipt=null,sourceMonitor=null,renderedReplay=null,onClosed=()=>{}}={}) {
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('Port bound');
  if(passiveOnly&&(!ownerId||viewOnlyMap||installedContext||worldAtlas||renderedReplay))throw Error('Passive SoundMap requires an owner and no additional providers');
  if(renderedReplay||passiveOnly)viewOnly=true;
  if(ownerId!==null&&(typeof ownerId!=='string'||!/^[a-f0-9]{32}$/.test(ownerId)))throw Error('Owner identity bound');
  const privateRoot=privateDirectory(root),token=randomBytes(32).toString('hex'),recorder=passiveOnly?null:new SessionRecorder(privateRoot,{now});
  // Passive presentation needs only the pure shared wire contract. Load the
  // opt-in cache adapter only after trusted local code publishes one.
  if(viewOnlyMap&&(!viewOnly||!ownerId||!installedContext))throw Error('View-only map requires an owned service and bound context');
  const contextModule=installedContext?await import('./installed-world-context01.mjs'):null;
  if(sourceReceipt&&(!viewOnlyMap||!contextModule?.isBoundMapProofReceipt01(sourceReceipt,installedContext,ownerId)))throw Error('Verified owned atlas source receipt required');
  const operator=sourceReceipt?.operatorControlled===true?createOperatorMap01(now):null;
  if(operator&&(!worldAtlas||typeof sourceMonitor!=='function'))throw Error('Operator session requires a pinned atlas and current source monitor');
  let sourceCheck={live:false,checkedAt:null,reason:null},sourceCheckedMonotonic=-Infinity;
  function refreshSource(){
    if(sourceCheck.reason)return;
    try{sourceMonitor();sourceCheck={live:true,checkedAt:now(),reason:null};sourceCheckedMonotonic=performance.now();}
    catch(error){sourceCheck={...sourceCheck,live:false,reason:String(error.message).slice(0,300)};}
  }
  if(operator){refreshSource();if(!sourceCheck.live)throw Error(sourceCheck.reason);}
  // The sealed camera-only entry point must name its exact atlas explicitly.
  // Ordinary SoundMap startup uses the prepared workspace atlas, if present.
  // Minimal passive packages omit the installed-world modules altogether.
  const atlasPointer=!passiveOnly&&!viewOnlyMap&&!renderedReplay&&fs.lstatSync(path.resolve(root,'.local','soundmap','world-atlas.json'),{throwIfNoEntry:false});
  const atlasModule=worldAtlas||atlasPointer?await import('./world-atlas01.mjs'):null;
  const atlasConfig=worldAtlas??(atlasPointer?await atlasModule.configuredWorldAtlas01(root):null);
  const atlas=atlasConfig?await atlasModule.openWorldAtlas01({...atlasConfig,installedContext,sourceReceipt,now,
    sourceHealth:operator?()=>({...sourceCheck,live:sourceCheck.live&&performance.now()-sourceCheckedMonotonic<=45000}):null}):null;
  const worldContext=contextModule&&!atlas?new contextModule.InstalledWorldContext01(installedContext,{viewOnlyMap}):null;
  const passive=new PassiveListener(now,{viewOnlyMap});
  const passiveContext=sample=>viewOnlyMap?contextModule.passiveWorldContext01(sample,installedContext,now()):null;
  let cacheFeed=null,cacheLoading=null,cacheEpoch=0,cacheRevision=0,cacheReason='not-supplied',requestClose;
  const emptyCacheStatus=()=>({available:false,generation:null,revision:cacheRevision,reason:cacheReason,clockQualified:true,ageMs:null,geometryTimeMs:null,authority:'original-authored-fixture-only',installedWorldVerified:false,viewerCanPublishAcoustics:false});
  const cacheWorld={
    async publish(packet){const epoch=++cacheEpoch;const module=await(cacheLoading??=import('./cache-world041.mjs'));if(epoch!==cacheEpoch||closing)return {...this.status(),publicationWithdrawn:true};cacheFeed??=new module.CachedWorldFeed041(now);return cacheFeed.publish(packet);},
    status(){return cacheFeed?.status()??emptyCacheStatus();},
    snapshot(generation=''){return cacheFeed?.snapshot(generation)??{packet:null,status:emptyCacheStatus()};},
    clear(reason='withdrawn'){if(typeof reason!=='string'||!/^[A-Za-z0-9_.:-]{1,80}$/.test(reason))throw Error('Bounded withdrawal reason');cacheEpoch++;cacheRevision++;cacheReason=reason;return cacheFeed?.clear(reason)??emptyCacheStatus();},
    invalidate(worldDigest){if(typeof worldDigest!=='string'||!/^[a-f0-9]{64}$/.test(worldDigest))throw Error('Explicit next inventory digest');cacheEpoch++;cacheRevision++;cacheReason='resource-inventory-changed';return cacheFeed?.invalidate(worldDigest)??emptyCacheStatus();}
  };
  let frame=null,receivedAt=0,sessionId=null,streamId=null,sequence=-1,replay=null,lastHost=null,stopping=null;
  const geometry=new Map(),geometrySizes=new Map(),stats={accepted:0,droppedUpdates:0,invalidUpdates:0,sessionChanges:0,geometryCacheEvictions:0};let geometryCacheBytes=0;
  let boundPort;
  const status=()=>({viewOnly,viewOnlyMap,...(passiveOnly?{passiveOnly}:{}),operatorMap:operator?.status()??null,worldAtlas:atlas?.status()??null,connected:!!frame&&now()-receivedAt<=1500,sessionId,streamId,ageMs:frame?now()-receivedAt:null,...stats,geometryCacheBytes,geometryCacheMaximumBytes:SOUND_MAP_WIRE.serviceGeometryCacheBytes,geometryCacheCount:geometry.size,
    passive:passive.status(),cacheWorld:cacheWorld.status(),recording:recorder?.status()??null,replay:replay?{id:replay.id,durationMs:replay.durationMs}:null,
    audio:{hostConnected:!!lastHost&&now()-lastHost.receivedAt<1500,host:lastHost?.info??null}});
  const server=http.createServer(async(req,res)=>{
    const origin='http://127.0.0.1:'+boundPort;
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'");
    const send=(value,code=200)=>{res.statusCode=code;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    try {
      const url=new URL(req.url,origin),route=url.pathname;
      if(req.headers.host!=='127.0.0.1:'+boundPort||req.headers.origin&&req.headers.origin!==origin||route.startsWith('/api/')&&req.headers['sec-fetch-site']==='cross-site'){send({error:'Same-origin localhost only'},403);return;}
      if(route==='/api/session'&&req.method==='GET'){send({token});return;}
      if(route.startsWith('/api/')&&!equal(req.headers['x-richaudio-token'],token)){send({error:'Session capability required'},403);return;}
      if(passiveOnly&&route.startsWith('/api/')){
        if(route==='/api/recordings'&&req.method==='GET'){send({recordings:[]});return;}
        if(!['GET /api/status','GET /api/frame','GET /api/world-context','POST /api/passive','POST /api/service/stop'].includes(req.method+' '+route)){send({error:'Passive SoundMap accepts observations only'},403);return;}
      }
      if(renderedReplay&&req.method==='POST'&&!['/api/replay/open','/api/replay/close'].includes(route)){send({error:'Rendered replay only'},403);return;}
      if((viewOnlyMap||viewOnly&&atlas)&&route.startsWith('/api/')&&!['GET /api/status','GET /api/frame','GET /api/world-context','POST /api/passive','POST /api/service/stop'].includes(req.method+' '+route)&&
       !(atlas&&req.method==='GET'&&['/api/atlas/index','/api/atlas/page','/api/atlas/coverage'].includes(route))&&
       !(operator&&req.method==='POST'&&['/api/atlas/metrics','/api/operator/stop'].includes(route))){send({error:'Map qualification accepts camera observations only'},403);return;}
      if(viewOnly&&req.method==='POST'&&(route.startsWith('/api/record/')||route.startsWith('/api/host/'))){send({error:'SoundMap is view only'},403);return;}
      let value=null;
      if(req.method==='POST'&&route!=='/api/host/pcm'){
        if(!String(req.headers['content-type']).startsWith('application/json'))throw Error('JSON content type required');
        value=JSON.parse((await body(req,passiveOnly?8192:route==='/api/telemetry'?LIMITS.telemetryBytes:LIMITS.frameBytes)).toString('utf8')||'{}');
      }
      if(route==='/api/status'&&req.method==='GET')send(status());
      else if(route==='/api/frame'&&req.method==='GET'){
        const g=frame?geometry.get(frame.geometryGeneration):null;
        const camera=passive.snapshot(),mapContext=passiveContext(camera);
        send({mode:'live',frame,passive:camera,mapContext,atlasContext:atlas?.context(viewOnlyMap?mapContext:frame)??null,cacheWorld:cacheWorld.snapshot(url.searchParams.get('cacheWorldGeneration')??''),geometry:g&&url.searchParams.get('geometryGeneration')!==g.generation?g:null,status:status()});
      }else if(route==='/api/world-context'&&req.method==='GET'){
        const sample=viewOnlyMap?passiveContext(passive.snapshot()):frame;
        send(atlas?.context(sample)??worldContext?.snapshot(sample,url.searchParams.get('generation'))??{state:'context-not-configured',tiles:[]});
      }else if(atlas&&req.method==='GET'&&route==='/api/atlas/index'){
        res.setHeader('Content-Type','application/json');res.end(atlas.index);
      }else if(atlas&&req.method==='GET'&&route==='/api/atlas/page'){
        const result=await atlas.mesh(url.searchParams.get('name'));
        if(!result.bytes){send({error:result.error},result.code);return;}
        res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Length',result.bytes.length);res.end(result.bytes);
      }else if(atlas&&req.method==='GET'&&route==='/api/atlas/coverage'){
        const value=atlas.coverage(url.searchParams.get('tile'));
        if(!value){send({error:'No located retained geometry in this atlas cell'},404);return;}
        send(value);
      }else if(operator&&req.method==='POST'&&route==='/api/atlas/metrics'){
        if(!operator.accept(value)){send({error:'Bounded viewer metrics required'},400);return;}
        send({accepted:true});
      }else if(operator&&req.method==='POST'&&route==='/api/operator/stop'){
        if(!value||Object.keys(value).length!==1||value.end!==true){send({error:'Explicit operator stop required'},400);return;}
        send({stopRequestedAt:operator.stop()});
      }else if(route==='/api/cache-world'&&req.method==='GET'){
        send(cacheWorld.snapshot(url.searchParams.get('generation')??''));
      }else if(route==='/api/passive'&&req.method==='POST'){
        send(passive.accept(value));
      }else if(route==='/api/service/stop'&&req.method==='POST'){
        if(ownerId===null||!equal(value.ownerId,ownerId)){send({error:'Owned service required'},403);return;}
        send({stopping:true});setImmediate(()=>requestClose());
      }else if(route==='/api/telemetry'&&req.method==='POST'){
        const f=value.frame,g=value.geometry;
        if(!f||f.schemaVersion!==1||typeof f.sessionId!=='string'||f.sessionId.length>256||f.streamId!==undefined&&(typeof f.streamId!=='string'||f.streamId.length>128)||!Number.isSafeInteger(f.audioFrame)||f.audioFrame<0||!Number.isSafeInteger(f.sequence)||!Array.isArray(f.paths)||f.paths.length>512)throw Error('Telemetry schema/bounds');
        if(f.liveVehicleVoices!==undefined&&!validLiveVehicleVoices(f.liveVehicleVoices,f.sources))throw Error('Invalid live vehicle voices');
        if(Buffer.byteLength(JSON.stringify(f))>SOUND_MAP_WIRE.frameBytes)throw Error('Telemetry frame byte budget');
        let geometrySize=0;if(g){const budget=geometryWireBudget(g);geometrySize=Buffer.byteLength(JSON.stringify(g));if(g.schemaVersion!==1||g.sessionId!==f.sessionId||typeof g.generation!=='string'||g.generation!==f.geometryGeneration||!Array.isArray(g.surfaces)||g.surfaces.length>budget.surfaces||geometrySize>budget.bytes)throw Error('Geometry schema/byte/surface bounds');}
        if(f.sessionId!==sessionId||(f.streamId??null)!==streamId){
          const initialQualification=sessionId==='uninitialised'&&frame?.listenerSessionId===null&&(f.streamId??null)===streamId&&f.sessionId!=='uninitialised'&&typeof f.listenerSessionId==='string';
          if(initialQualification&&f.sequence<=sequence){stats.droppedUpdates++;recorder.event('stale-telemetry',{sessionId:f.sessionId,sequence:f.sequence,lastAccepted:sequence});send({accepted:false,reason:'old-sequence'});return;}
          const reason=initialQualification?'listener-initialised':sessionId!==null&&(f.streamId??null)!==streamId?'stream-change':'session-change';
          recorder.event(reason,{previous:sessionId,current:f.sessionId,previousStreamId:streamId,streamId:f.streamId??null});
          if(!initialQualification&&sessionId!==null&&recorder.active)recorder.stop(reason);
          geometry.clear();geometrySizes.clear();geometryCacheBytes=0;sessionId=f.sessionId;streamId=f.streamId??null;if(!initialQualification)sequence=-1;stats.sessionChanges++;
        }
        if(f.sequence<=sequence){stats.droppedUpdates++;recorder.event('stale-telemetry',{sessionId:f.sessionId,sequence:f.sequence,lastAccepted:sequence});send({accepted:false,reason:'old-sequence'});return;}
        if(sequence>=0&&f.sequence>sequence+1)stats.droppedUpdates+=f.sequence-sequence-1;
        if(g){
          if(geometry.has(g.generation)&&JSON.stringify(geometry.get(g.generation))!==JSON.stringify(g))throw Error('Immutable geometry generation changed');
          geometryCacheBytes-=geometrySizes.get(g.generation)??0;geometry.set(g.generation,g);geometrySizes.set(g.generation,geometrySize);geometryCacheBytes+=geometrySize;
          while(geometry.size>16||geometryCacheBytes>SOUND_MAP_WIRE.serviceGeometryCacheBytes){const oldest=geometry.keys().next().value;geometry.delete(oldest);geometryCacheBytes-=geometrySizes.get(oldest);geometrySizes.delete(oldest);stats.geometryCacheEvictions++;}}
        if(frame?.sessionId===f.sessionId){
          if(JSON.stringify(frame.sources?.map(s=>[s.id,s.generation]))!==JSON.stringify(f.sources?.map(s=>[s.id,s.generation])))recorder.event('source-generation',{sources:f.sources?.map(s=>({id:s.id,generation:s.generation}))});
          if(frame.paths?.map(p=>p.id+':'+p.status).join('|')!==f.paths.map(p=>p.id+':'+p.status).join('|'))recorder.event('path-change',{sequence:f.sequence});
        }
        frame=f;sequence=f.sequence;receivedAt=now();stats.accepted++;
        recorder.frame(f,g??geometry.get(f.geometryGeneration),receivedAt);
        if(f.diagnostics?.audioDeadlineFailures||f.diagnostics?.missingHistorySinceLastSample||(f.performance?.workerTotalMs??0)>512/48)recorder.event('diagnostic',{performance:f.performance,diagnostics:f.diagnostics,audioFrame:f.audioFrame});
        send({accepted:true,geometryNeeded:typeof f.geometryGeneration==='string'&&!geometry.has(f.geometryGeneration)});
      }else if(route==='/api/producer/event'&&req.method==='POST'){recorder.event(value.type??'producer-event',value);send({accepted:true});}
      else if(route==='/api/record/start'&&req.method==='POST'){
        const recording=recorder.start(value);stopping=null;
        recorder.event('initial-settings',{settings:frame?.settings??null});if(frame)recorder.frame(frame,geometry.get(frame.geometryGeneration),receivedAt,true);
        send({recording});
      }else if(route==='/api/record/stop'&&req.method==='POST'){
        if(value.id&&value.id!==recorder.active?.manifest.id)throw Error('Recording changed; refresh status before stopping');
        if(recorder.active&&lastHost&&now()-lastHost.receivedAt<1500){stopping={id:recorder.active.manifest.id,at:now()};recorder.active.manifest.state='stopping';recorder.event('recording-stop-request');send({recording:recorder.status()});}
        else {if(recorder.active?.hostCaptureStarted&&!recorder.active.hostCaptureStopped)recorder.gap({reason:'host-disconnected-tail-unconfirmed'});send({recording:recorder.stop('user-stop')});}
      }else if(route==='/api/host/control'&&req.method==='POST'){
        lastHost={receivedAt:now(),info:value};send({recording:recorder.active&&!stopping?recorder.status():null});
      }else if(route==='/api/host/event'&&req.method==='POST'){
        recorder.event(value.type??'host-event',value);
        if(recorder.active&&value.recordingId===recorder.active.manifest.id){
          const a=recorder.active;if(value.type==='owned-capture-start'){a.hostStartDropped=value.metrics?.droppedFrames??0;a.hostCaptureStarted=true;a.hostCaptureStopped=false;}
          if(value.type==='host-capture-stop')a.hostCaptureStopped=true;
          if(value.type==='host-capture-stop'&&typeof value.terminalFailure==='string'&&value.terminalFailure.length){recorder.event('host-terminal-failure',{reason:value.terminalFailure.slice(0,256)});recorder.gap({reason:'host-terminal-failure',tailConfirmed:false,explanation:'Captured prefix is retained; failed host does not establish a complete listening session'});}
          if(['recording-flushed','host-capture-stop'].includes(value.type)&&value.metrics?.droppedFrames>(a.hostStartDropped??0))recorder.gap({reason:'host-reported-dropped-frames',frames:value.metrics.droppedFrames-(a.hostStartDropped??0)});
          if(value.queuedTailChunks>0||value.callbackInFlight)recorder.gap({reason:'unflushed-tail',chunks:value.queuedTailChunks,callbackInFlight:value.callbackInFlight});
          if(value.captureSuspensions>0)recorder.gap({reason:'capture-suspended',count:value.captureSuspensions,explanation:'Capture disabled during active recording after a service/control failure; missing interval is not repaired'});
        }
        if(value.type==='recording-flushed'&&stopping&&value.recordingId===stopping.id){recorder.stop('user-stop');stopping=null;}
        if(value.type==='host-capture-stop')lastHost=null;
        send({accepted:true});
      }else if(route==='/api/host/pcm'&&req.method==='POST'){
        const bytes=await body(req,LIMITS.pcmBytes+16384);if(bytes.length<4)throw Error('PCM envelope');const length=bytes.readUInt32LE(0);if(length>16384||length+4>bytes.length)throw Error('PCM metadata bound');
        const metadata=JSON.parse(bytes.subarray(4,length+4).toString('utf8')),pcm=bytes.subarray(length+4);
        const accepted=recorder.active?recorder.pcm(metadata,pcm):false;send({accepted});
      }else if(route==='/api/recordings'&&req.method==='GET')send({recordings:renderedReplay?[renderedReplay.manifest]:recorder.list()});
      else if(route==='/api/replay/open'&&req.method==='POST'){
        if(renderedReplay&&value.id!==renderedReplay.id)throw Error('Rendered replay identity differs');
        replay=renderedReplay??recorder.open(value.id);send({id:replay.id,durationMs:replay.durationMs,startTimeMs:0,events:replay.events,
          timeline:{basis:replay.manifest.timelineBasis??'original-engine-audioFrame',originFrame:replay.originFrame,sampleRate:48000},audio:{available:replay.manifest.audio.capturedFrames>0&&replay.audioPlayable,url:'/api/replay/audio',sampleRate:48000,channels:2,format:'wav-float32',gaps:replay.manifest.audio.gaps,startTimeMs:replay.audioStartTimeMs,clockUncertainty:replay.manifest.audio.clockUncertainty,kind:replay.manifest.audio.kind},manifest:replay.manifest});
      }else if(route==='/api/replay/frame'&&req.method==='GET'){
        if(!replay)throw Error('Open a recording first');const result=replayFrame(replay,Number(url.searchParams.get('timeMs')??0));
        if(result.geometry?.generation===url.searchParams.get('geometryGeneration'))result.geometry=null;send(result);
      }else if(route==='/api/replay/close'&&req.method==='POST'){replay=null;send({closed:true});}
      else if(route==='/api/replay/audio'&&req.method==='GET'){
        if(!replay||!replay.manifest.audio.capturedFrames)throw Error('No recorded owned PCM');
        if(!replay.audioPlayable){send({error:'Recording contains gaps or incomplete PCM/index evidence. No repaired WAV produced.',gaps:replay.manifest.audio.gaps},409);return;}
        if(replay.wav){res.setHeader('Content-Type','audio/wav');res.setHeader('Content-Length',replay.wav.length);res.end(replay.wav);return;}
        const bytes=fs.statSync(path.join(replay.dir,'owned-output.f32le')).size,header=Buffer.alloc(44);
        header.write('RIFF');header.writeUInt32LE(bytes+36,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(3,20);header.writeUInt16LE(2,22);header.writeUInt32LE(48000,24);header.writeUInt32LE(384000,28);header.writeUInt16LE(8,32);header.writeUInt16LE(32,34);header.write('data',36);header.writeUInt32LE(bytes,40);
        res.setHeader('Content-Type','audio/wav');res.setHeader('Content-Disposition','attachment; filename="owned-output.wav"');res.write(header);fs.createReadStream(path.join(replay.dir,'owned-output.f32le')).pipe(res);
      }else if(req.method==='GET'&&!route.startsWith('/api/')){
        if(route==='/wire-limits.mjs'){res.setHeader('Content-Type','text/javascript');fs.createReadStream(wireContract).pipe(res);return;}
        const relative=route==='/'?'index.html':decodeURIComponent(route.slice(1));
        if(relative.includes('..')||relative.includes('\\')||path.isAbsolute(relative))throw Error('Static path rejected');
        const file=path.join(ui,relative);if(!fs.existsSync(file)||!fs.statSync(file).isFile()){send({error:'Not found'},404);return;}
        res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)]??'application/octet-stream');fs.createReadStream(file).pipe(res);
      }else send({error:'Not found'},404);
    }catch(error){stats.invalidUpdates++;recorder?.event('diagnostic-failure',{route:String(req.url).slice(0,128),reason:error.message});send({error:error.message},400);}
  });
  server.requestTimeout=3000;server.headersTimeout=3000;server.maxConnections=16;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});boundPort=server.address().port;
  const descriptor={schemaVersion:1,url:'http://127.0.0.1:'+boundPort,token,ownerId};
  const descriptorFile=path.join(privateRoot,'service.json');if(fs.existsSync(descriptorFile)&&fs.lstatSync(descriptorFile).isSymbolicLink()){server.close();throw Error('Linked service descriptor rejected');}
  const temporary=path.join(privateRoot,'service-'+randomBytes(8).toString('hex')+'.tmp');fs.writeFileSync(temporary,JSON.stringify(descriptor),{flag:'wx'});fs.renameSync(temporary,descriptorFile);
  const tick=recorder?setInterval(()=>{recorder.tick();if(stopping&&now()-stopping.at>1500){recorder.event('audio-tail-unconfirmed',{reason:'host-flush-timeout'});recorder.stop('host-flush-timeout');stopping=null;}},100):null;tick?.unref();
  const sourcePoll=operator?setInterval(refreshSource,15000):null;sourcePoll?.unref();
  let closing=null;
  const close=()=>closing??=(async()=>{
    cacheWorld.clear('service-shutdown');clearInterval(tick);clearInterval(sourcePoll);recorder?.stop('service-shutdown');
    const [contextClosure]=await Promise.all([worldContext?.close(),new Promise(resolve=>server.close(resolve))]);
    const terminal={contextClosure:contextClosure??(atlas?{workerJoined:true,closedWorkers:0}:null),operatorMap:operator?.status()??null,worldAtlas:atlas?.status()??null,acceptedCameraSamples:passive.accepted,rendererFrames:stats.accepted};
    onClosed(terminal);
    return terminal;
  })();
  requestClose=close;
  return {server,descriptor,recorder,status,privateRoot,cacheWorld,close};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  let root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),port=17833,ownerId=null,installedContext=null,viewOnly=false,viewOnlyMap=false,passiveOnly=false,mapStopAt=null,mapProofReceipt=null,mapProofSHA256=null,atlasFile=null,atlasSHA256=null,sourceReceipt=null,operatorMap=false,scopeFile=null,scopeSHA=null,sourceMonitor=null;
  for(let i=2;i<process.argv.length;i++){
    const option=process.argv[i];
    if(option==='--view-only'){viewOnly=true;continue;}
    if(option==='--passive-only'){passiveOnly=true;continue;}
    if(option==='--view-only-map'){viewOnly=viewOnlyMap=true;continue;}
    if(option==='--operator-map'){operatorMap=true;continue;}
    const value=process.argv[++i];
    if(!value)throw Error('Missing SoundMap option value');
    if(option==='--root')root=path.resolve(value);
    else if(option==='--port')port=Number(value);
    else if(option==='--installed-context')installedContext=(await import('./installed-world-context01.mjs')).installedContextConfig01(value);
    else if(option==='--owner')ownerId=value;
    else if(option==='--map-stop-utc-ms')mapStopAt=Number(value);
    else if(option==='--map-proof-receipt')mapProofReceipt=value;
    else if(option==='--map-proof-sha256')mapProofSHA256=value;
    else if(option==='--world-atlas')atlasFile=value;
    else if(option==='--world-atlas-sha256')atlasSHA256=value;
    else if(option==='--map-source-scope')scopeFile=value;
    else if(option==='--map-source-sha256')scopeSHA=value;
    else throw Error('Unknown SoundMap option');
  }
  const mapBudget=mapStopAt-Date.now();
  if(viewOnlyMap){
    if(!mapProofReceipt||!mapProofSHA256||
     (operatorMap?mapStopAt!==null||!scopeFile||!scopeSHA||!atlasFile:scopeFile!==null||scopeSHA!==null||!Number.isSafeInteger(mapStopAt)||mapBudget<=0||mapBudget>25*60*1000))
     throw Error('Explicit view-only map policy and source receipt required');
    const {verifyMapProofReceipt01}=await import('./installed-world-context01.mjs');
    sourceReceipt=verifyMapProofReceipt01(mapProofReceipt,mapProofSHA256,installedContext,ownerId,mapStopAt);
    if(operatorMap)sourceMonitor=(await import('./verify-map-source01.mjs')).sourceMonitor01(scopeFile,scopeSHA,sourceReceipt);
  }else if(operatorMap||scopeFile!==null||scopeSHA!==null||mapStopAt!==null||mapProofReceipt!==null||mapProofSHA256!==null)throw Error('Map qualification arguments require camera-only mode');
  const cutoff=performance.now()+mapBudget;
  if(Boolean(atlasFile)!==Boolean(atlasSHA256))throw Error('Specify both the private atlas and its SHA-256');
  const service=await startSoundMap({root,port,ownerId,installedContext,viewOnly,viewOnlyMap,passiveOnly,worldAtlas:atlasFile?{file:atlasFile,sha256:atlasSHA256}:null,sourceReceipt,sourceMonitor,onClosed:terminal=>{
    if(viewOnlyMap){
      if(terminal.contextClosure?.workerJoined!==true)process.exitCode=1;
      console.log(JSON.stringify({kind:'soundmap-view-only-terminal',...terminal}));
    }
  }});console.log('SoundMap '+service.descriptor.url+' (private configuration: .local/soundmap/service.json)');
  const close=()=>service.close().then(({contextClosure})=>process.exit(contextClosure?.workerJoined===false?1:0));
  process.on('SIGINT',close);process.on('SIGTERM',close);
  if(viewOnlyMap&&!operatorMap){
    // Independent monotonic budget. An owned HTTP stop also closes this timer.
    const timer=setTimeout(close,Math.max(1,cutoff-performance.now()));timer.unref();
    service.server.once('close',()=>clearTimeout(timer));
  }
}
