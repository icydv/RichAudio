// Browser-only presentation of copied solver evidence. No ray tracing, game calls or audio.
import {SOUND_MAP_WIRE,geometryWireBudget} from './wire-limits.mjs';
import {PASSIVE_LEASE_MS,freshNearbyVehicles,validNearbyVehicles} from './passive-vehicles.mjs';
export const MODEL_SPACE = 'research-rh-z-up-metres-v1';
export const LIMITS = Object.freeze({ surfaces:128, paths:256, sources:32, cachedGenerations:4,
  contextBytes:4*1024*1024, contextTiles:64, contextVertices:8192, contextFaces:8192, visibleContextTiles:8 });
export const isPoint = p => Array.isArray(p) && p.length===3 && p.every(n=>Number.isFinite(n)&&Math.abs(n)<=100000);
const finite = n => Number.isFinite(n);
const ident = n => typeof n==='string'&&n.length>0&&n.length<=160;
const fail = (ok,message) => { if(!ok)throw Error(message); };
const immutable = x => { if(x&&typeof x==='object'){Object.values(x).forEach(immutable);Object.freeze(x);}return x; };
export const DISPLAY_RATES=Object.freeze([15,20,30,60]);
export const TELEMETRY_POLL_FPS=20;
export const clampFps = n => Math.max(15,Math.min(60,Math.round(Number(n)||20)));

// Display scheduling is deliberately independent of the telemetry fetch loop.
// Drift correction skips missed display slots; it never bursts catch-up frames.
export class DisplayCadence {
  constructor(fps=20){this.setRate(fps);}
  setRate(fps){this.fps=clampFps(fps);this.periodMs=1000/this.fps;this.nextDue=null;}
  due(now){
    if(!Number.isFinite(now))return false;
    if(this.nextDue===null){this.nextDue=now+this.periodMs;return true;}
    if(now+.1<this.nextDue)return false;
    this.nextDue+=Math.max(1,Math.floor((now-this.nextDue)/this.periodMs)+1)*this.periodMs;return true;
  }
  reset(){this.nextDue=null;}
}
export class RateMeter {
  constructor(){this.times=[];}
  mark(now){if(!Number.isFinite(now))return;this.times.push(now);this.trim(now);while(this.times.length>256)this.times.shift();}
  trim(now){while(this.times.length&&this.times[0]<now-2000)this.times.shift();}
  rate(now){this.trim(now);if(this.times.length<2)return 0;const elapsed=now-this.times[0];return elapsed>0?(this.times.length-1)*1000/elapsed:0;}
  reset(){this.times=[];}
}

export function checkPassive(p){
  fail(p?.schemaVersion===1&&p.kind==='passive-listener'&&ident(p.sessionId)&&ident(p.streamId),'Unsupported passive listener identity');
  fail(Number.isSafeInteger(p.sequence)&&p.sequence>=0&&Number.isFinite(p.observedAtUnixMs),'Invalid passive observation clock');
  fail(p.coordinateSpace==='gta-native-unscaled'&&p.units==='native-unverified','Passive coordinates must remain unscaled native units');
  fail(p.listener&&typeof p.listener.valid==='boolean','Passive validity required');
  if(p.listener.valid)fail(isPoint(p.listener.position)&&isPoint(p.listener.forward)&&isPoint(p.listener.up),'Invalid passive listener pose');
  fail(p.listener.velocity==null||isPoint(p.listener.velocity),'Invalid passive velocity');
  fail(p.geometry==null&&p.paths==null&&p.sources==null,'Passive listener must not carry acoustic evidence');
  if(Object.hasOwn(p,'nearbyVehicles'))fail(validNearbyVehicles(p.nearbyVehicles),'Invalid nearby vehicle observations');
  return immutable(p);
}
export class PassiveState {
  constructor(){this.reset();}
  reset(){this.frame=null;this.receivedAt=null;this.dropped=0;}
  ingest(input,now,{wallNow=Date.now(),requestElapsedMs=0}={}){
    if(!input){this.reset();return false;}
    const p=checkPassive(input),changed=this.frame?.streamId!==p.streamId||this.frame?.sessionId!==p.sessionId;
    if(changed)this.reset();
    if(this.frame&&p.sequence<=this.frame.sequence)return false;
    if(this.frame)this.dropped+=Math.max(0,p.sequence-this.frame.sequence-1);
    const age=Math.max(Number.isFinite(p.ageMs)?Math.max(0,p.ageMs):0,Math.max(0,wallNow-p.observedAtUnixMs))+Math.max(0,requestElapsedMs);
    this.frame=p;this.receivedAt=now-age;return true;
  }
  health(now){
    if(!this.frame)return {state:'unavailable',message:'Waiting for passive camera tracking or an acoustic worker',expired:true,ageMs:null};
    const ageMs=Math.max(0,now-this.receivedAt);
    if(!this.frame.listener.valid)return {state:'invalid',message:'Passive camera unavailable · '+(this.frame.listener.reason||this.frame.reason||'invalid observation'),expired:true,ageMs};
    if(ageMs>PASSIVE_LEASE_MS)return {state:'stale',message:'Passive camera stale · acoustic processing inactive',expired:true,ageMs};
    return {state:'passive',message:'Passive camera tracking · acoustic processing inactive',expired:false,ageMs};
  }
}
export function presentation(acoustic,passive,now,connected=true){
  const h=acoustic.health(now,connected),f=acoustic.frame;
  const modelKey='model:'+acoustic.streamId+':'+acoustic.sessionId+':'+JSON.stringify(f?.calibration??null);
  if(acoustic.mode==='replay')return {kind:'replay',frame:f,geometry:acoustic.geometry,listener:f?.listener,health:h,coordinateKey:modelKey};
  if(f&&connected&&h.ageMs<=500&&f.listener?.valid)return {kind:'acoustic',frame:f,geometry:acoustic.geometry,listener:f.listener,health:h,coordinateKey:modelKey,
    ...(f.liveVehicleVoices===undefined?{}:{liveVehicleVoices:f.liveVehicleVoices})};
  if(passive.frame){
    const {listener,nearbyVehicles,streamId,sessionId}=passive.frame,health=passive.health(now);
    return {kind:'passive',frame:null,geometry:null,listener,health,coordinateKey:'native:'+streamId+':'+sessionId,
      ...(nearbyVehicles?{nearbyVehicles:freshNearbyVehicles(nearbyVehicles,health.ageMs,listener.valid)}:{})};
  }
  return {kind:f?'stale-acoustic':'waiting',frame:null,geometry:null,listener:f?.listener,health:h,coordinateKey:f?'model:'+acoustic.streamId:'none'};
}

export function vehicleEvidence(view){
  if(view.kind==='passive'&&!view.health.expired&&view.nearbyVehicles)
    return {label:'Vehicle tracking',detail:view.nearbyVehicles.length+' tracked · no renderer paths'};
  if(view.kind==='acoustic'&&view.liveVehicleVoices){
    const voices=view.liveVehicleVoices,applied=voices.filter(voice=>voice.appliedRoles.length>0).length;
    return {label:'Applied renderer paths',
      detail:`${applied} ${applied===1?'vehicle':'vehicles'} with paths · ${voices.length-applied} assigned without paths`};
  }
  return null;
}

export function checkGeometry(g) {
  fail(g?.schemaVersion===1&&typeof g.generation==='string'&&g.generation.length<=512&&ident(g.sessionId),'Unsupported geometry identity');
  fail(g.streamId===undefined||ident(g.streamId),'Unsupported geometry stream identity');
  fail(g.coordinateSpace===MODEL_SPACE,'Unrecognised engine coordinate space');
  const budget=geometryWireBudget(g);fail(Array.isArray(g.surfaces)&&g.surfaces.length<=budget.surfaces,'Surface budget exceeded');
  fail(new TextEncoder().encode(JSON.stringify(g)).byteLength<=budget.bytes,'Geometry byte budget exceeded');
  for(const s of g.surfaces){
    fail(ident(s.id)&&Array.isArray(s.vertices)&&s.vertices.length>=3&&s.vertices.length<=16&&s.vertices.every(isPoint),'Invalid finite surface footprint');
    fail(s.openings===undefined||(Array.isArray(s.openings)&&s.openings.length<=8&&s.openings.every(o=>Array.isArray(o.vertices)&&o.vertices.length===4&&o.vertices.every(isPoint))),'Invalid surface opening');
  }
  return immutable(g);
}
export function validLiveVehicleVoices(voices,sources) {
  if(!Array.isArray(voices)||voices.length>5||!Array.isArray(sources)||sources.length>LIMITS.sources)return false;
  const sourceGenerationStride=2**32;
  const fields=['vehicle','model','context','observedGeneration','renderGeneration','operatingPoint','voice','engine','exhaust','appliedRoles'];
  const usedVehicles=new Set(),usedSlots=new Set();
  for(const v of voices){
    if(!v||Object.keys(v).length!==fields.length||!fields.every(field=>Object.hasOwn(v,field)))return false;
    const slot=typeof v.engine==='string'&&/^stock:slot([0-4]):engine$/.exec(v.engine)?.[1];
    if(!slot||v.exhaust!==`stock:slot${slot}:exhaust`||usedSlots.has(slot)||
      typeof v.vehicle!=='string'||!/^[\w:-]{1,64}$/.test(v.vehicle)||usedVehicles.has(v.vehicle)||
      !Number.isInteger(v.model)||v.model<0||v.model>0xffffffff||!['player','npc'].includes(v.context)||
      !Number.isSafeInteger(v.observedGeneration)||v.observedGeneration<1||
      !Number.isInteger(v.renderGeneration)||v.renderGeneration<1||v.renderGeneration>0xffffffff||
      !Number.isFinite(v.operatingPoint)||v.operatingPoint<0||v.operatingPoint>1||
      typeof v.voice!=='string'||!/^[\w .-]{1,64}$/.test(v.voice)||
      !Array.isArray(v.appliedRoles)||v.appliedRoles.length>2||!v.appliedRoles.every(role=>role==='engine'||role==='exhaust')||
      new Set(v.appliedRoles).size!==v.appliedRoles.length)return false;
    for(const role of v.appliedRoles){
      const matches=sources.filter(source=>source?.id===v[role]);
      const source=matches[0];
      if(matches.length!==1||source.valid!==true||!Number.isSafeInteger(source.generation)||source.generation<=0||
        source.generation%sourceGenerationStride!==v.renderGeneration)return false;
    }
    usedSlots.add(slot);usedVehicles.add(v.vehicle);
  }
  return true;
}
export function checkFrame(f) {
  fail(f?.schemaVersion===1&&ident(f.sessionId)&&Number.isSafeInteger(f.sequence)&&f.sequence>=0,'Unsupported frame identity');
  fail(f.streamId===undefined||ident(f.streamId),'Unsupported frame stream identity');
  fail(Array.isArray(f.paths)&&f.paths.length<=LIMITS.paths&&Array.isArray(f.sources)&&f.sources.length<=LIMITS.sources,'Visual frame budget exceeded');
  fail(!f.listener?.valid||isPoint(f.listener.position),'Invalid listener pose');
  for(const s of f.sources)fail(!s.position||isPoint(s.position),'Invalid source pose');
  if(f.liveVehicleVoices!==undefined)fail(validLiveVehicleVoices(f.liveVehicleVoices,f.sources),'Invalid live vehicle voices');
  if(f.renderedVoices!==undefined){
    const name=value=>typeof value==='string'&&/^[\w:.-]{1,96}$/.test(value);
    fail(Array.isArray(f.renderedVoices)&&f.renderedVoices.length<=5&&f.renderedVoices.every(v=>
      v&&name(v.vehicle)&&name(v.engine)&&name(v.exhaust)&&typeof v.voice==='string'&&/^[\w .-]{1,64}$/.test(v.voice)&&
      ['player','npc'].includes(v.context)&&Number.isInteger(v.model)&&v.model>=0&&v.model<=0xffffffff&&
      Number.isSafeInteger(v.observedGeneration)&&v.observedGeneration>=0&&
      Number.isFinite(v.operatingPoint)&&v.operatingPoint>=0&&v.operatingPoint<=1),'Invalid rendered vehicle attribution');
  }
  for(const p of f.paths){
    fail(['selected','rejected','unknown','pruned'].includes(p.status),'Unknown solver path state');
    // The solver accepts explicit sequences of up to ten surfaces.
    fail(p.vertices==null||(Array.isArray(p.vertices)&&p.vertices.length>=2&&p.vertices.length<=12&&p.vertices.every(isPoint)),'Invalid solver path vertices');
    fail(p.points==null||(Array.isArray(p.points)&&p.points.length<=10&&p.points.every(isPoint)),'Invalid solver contact points');
  }
  return immutable(f);
}

export class VisualState {
  constructor(){this.reset();this.dropped=0;this.rejected=0;}
  reset(){this.frame=null;this.geometry=null;this.geometries=new Map();this.geometrySizes=new Map();this.geometryCacheBytes=0;this.sessionId=null;this.streamId=null;this.receivedAt=null;this.replaySampleAgeMs=0;this.mode='live';}
  ingest(envelope,now,{wallNow=Date.now(),requestElapsedMs=0}={}){
    const mode=envelope?.mode==='replay'?'replay':'live';
    if(!envelope?.frame){this.reset();this.mode=mode;return false;}
    let frame,geometry;
    try{frame=checkFrame(envelope.frame);if(envelope.geometry)geometry=checkGeometry(envelope.geometry);}
    catch(error){this.rejected++;throw error;}
    // Older schema-1 recordings lacked streamId. They retain session-scoped
    // compatibility, while new worker identities must never borrow that cache.
    const streamId=frame.streamId??frame.sessionId;
    if(this.sessionId!==frame.sessionId||this.streamId!==streamId||this.mode!==mode)this.reset();
    this.mode=mode;this.sessionId=frame.sessionId;this.streamId=streamId;
    if(geometry){
      fail(geometry.sessionId===frame.sessionId&&geometry.generation===frame.geometryGeneration,'Geometry belongs to a different frame/session');
      fail((geometry.streamId??geometry.sessionId)===streamId,'Geometry belongs to a different worker stream');
      const old=this.geometries.get(geometry.generation);
      fail(!old||JSON.stringify(old)===JSON.stringify(geometry),'Immutable geometry generation was modified');
      this.geometryCacheBytes-=this.geometrySizes.get(geometry.generation)??0;const geometryBytes=new TextEncoder().encode(JSON.stringify(geometry)).byteLength;
      this.geometries.set(geometry.generation,geometry);this.geometrySizes.set(geometry.generation,geometryBytes);this.geometryCacheBytes+=geometryBytes;
      while(this.geometries.size>LIMITS.cachedGenerations||this.geometryCacheBytes>SOUND_MAP_WIRE.viewerGeometryCacheBytes){const oldest=this.geometries.keys().next().value;this.geometries.delete(oldest);this.geometryCacheBytes-=this.geometrySizes.get(oldest);this.geometrySizes.delete(oldest);}
    }
    if(mode==='live'&&this.frame&&frame.sequence<=this.frame.sequence)return false;
    if(mode==='live'&&this.frame)this.dropped+=Math.max(0,frame.sequence-this.frame.sequence-1);
    const serverAge=Number.isFinite(envelope.status?.ageMs)?Math.max(0,envelope.status.ageMs):0;
    const producerAge=Number.isFinite(frame.producedAtUnixMs)?Math.max(0,wallNow-frame.producedAtUnixMs):0;
    // A cached frame does not become fresh when a browser attaches/reconnects.
    // Same-host UTC production age plus server age and full request elapsed time
    // conservatively bound transport delay; original geometry timestamps stay intact.
    const age=mode==='replay'?0:Math.max(serverAge,producerAge)+Math.max(0,requestElapsedMs);
    // Replay age is cursor distance from the retained original sample, not time
    // since the browser received it. Keep its pose/paths unchanged but expose the
    // held interval and expire its original geometry lease at the cursor.
    this.replaySampleAgeMs=mode==='replay'?serverAge:0;
    this.frame=frame;this.geometry=this.geometries.get(frame.geometryGeneration)||null;this.receivedAt=now-age;return true;
  }
  geometryRequestKey(){return this.geometry?.generation||'';}
  health(now,connected=true){
    if(!this.frame)return {state:'unavailable',message:'Waiting for acoustic solver evidence',expired:true};
    const age=Math.max(0,now-this.receivedAt),historical=this.mode==='replay';
    const clock=this.frame.geometryTimeMs+(historical?this.replaySampleAgeMs:age);
    const expired=!this.geometry||!finite(clock)||!finite(this.geometry.validUntil)||clock>=this.geometry.validUntil||clock<this.geometry.createdAt;
    if(historical)return {state:'historical',message:'Historical recording · original observation timestamps'+(this.replaySampleAgeMs>0?` · held sample ${Math.round(this.replaySampleAgeMs)} ms before cursor`:''),expired,ageMs:this.replaySampleAgeMs,replaySampleAgeMs:this.replaySampleAgeMs};
    if(!connected)return {state:'disconnected',message:'Disconnected · last received evidence',expired:true,ageMs:age};
    if(age>500)return {state:'stale',message:'Stale telemetry · last received evidence',expired:true,ageMs:age};
    const conditional=this.frame.readiness?.rendererReadyForOwnedEmission===true&&this.frame.readiness?.mode==='listener-only-conditional-direct';
    return {state:conditional?'conditional':expired?'expired':'live',message:conditional?'Live conditional direct path · unobserved space assumed clear':expired?'Geometry unavailable or expired · coverage unknown':this.geometry.coverage==='complete-synthetic'?'Live solver evidence · original synthetic scene':'Live solver evidence · partial world coverage',expired,ageMs:age};
  }
}

// Orthographic 3D camera; Z is up in the existing acoustic model, not screen Y.
export function project(point,{target=[0,0,0],yaw=-.7,pitch=.7,scale=20,width=800,height=600,topDown=false,northUpAtlas=false}={}){
  const [x,y,z]=point.map((n,i)=>n-target[i]),s=Math.sin(yaw),c=Math.cos(yaw);
  const right=c*x+s*y,front=-s*x+c*y,p=topDown?Math.PI/2:pitch;
  return {x:width/2+right*scale,y:height/2+(topDown&&northUpAtlas?-1:1)*(front*Math.sin(p)-z*Math.cos(p))*scale,
    depth:front*Math.cos(p)+z*Math.sin(p)};
}
export function pathStyle(path){
  if(path.status==='rejected')return {color:'#ef8d93',dash:[3,6],label:'Rejected / obstructed candidate'};
  if(path.status==='pruned')return {color:'#92a0b5',dash:[2,6],label:'Valid candidate, not selected'};
  if(path.status==='unknown')return {color:'#e4cc80',dash:[8,6],label:'Unknown / unavailable propagation'};
  if(path.propagation==='diffracted')return {color:'#c7b6f4',dash:[7,4],label:'Selected finite-edge diffraction field'};
  if(path.propagation==='geometric-field')return {color:'#9ce6c7',dash:[],label:'Selected geometric control field'};
  if(path.propagation==='obstructed')return {color:'#ffabb0',dash:[12,4],label:'Selected obstructed / transmission'};
  if(path.scatter===true)return {color:'#9bafff',dash:[5,4],label:'Selected scattered return'};
  return path.order===0?{color:'#63e8d3',dash:[],label:'Selected direct'}:
    path.order===1?{color:'#ffbc80',dash:[],label:'Selected first reflection'}:
    path.order===2?{color:'#c6adff',dash:[],label:'Selected second reflection'}:
    {color:'#ff9ac8',dash:[],label:'Selected order '+path.order+' reflection'};
}
export function alignsWithWorldAtlas01(frame,identity){
  if(!identity?.catalogSHA256||frame?.worldContext01?.catalogue!==identity.catalogSHA256)return false;
  if(frame.coordinateSpace==='gta-native-unscaled')return true;
  const c=frame.calibration;
  return frame.coordinateSpace===MODEL_SPACE&&c?.metresPerNativeUnit===1&&
    JSON.stringify(c.originNative)==='[0,0,0]'&&JSON.stringify(c.axes)==='[[1,0,0],[0,1,0],[0,0,1]]';
}

function calibrationKey(c){
  if(!c||!isPoint(c.originNative)||!Array.isArray(c.axes)||c.axes.length!==3||!c.axes.every(isPoint)||!finite(c.metresPerNativeUnit)||c.metresPerNativeUnit<=0)return null;
  return JSON.stringify([c.originNative,c.axes,c.metresPerNativeUnit,c.basis,c.reference,c.physicalCalibration]);
}
export function parseVisualContext(text){
  fail(typeof text==='string'&&new TextEncoder().encode(text).length<=LIMITS.contextBytes,'Private context file exceeds 4 MiB');
  const c=JSON.parse(text);
  fail(c?.schemaVersion===1&&c.kind==='richaudio-visual-context'&&c.coordinateSpace===MODEL_SPACE,'Unsupported visual context schema');
  fail(c.acousticUse===false&&c.knowledge==='historical'&&(calibrationKey(c.calibration)||c.inspection05?.mode==='admitted-xml05'&&c.calibration===null),'Context must declare historical visual-only use and its exact calibration');
  if(c.inspection05!==undefined){const p=c.inspection05;fail(p&&Object.keys(p).sort().join(',')==='anchor,geometryGeneration,mode,modelSessionId,modelStreamId'&&['unqualified-xml05','admitted-xml05'].includes(p.mode)&&isPoint(p.anchor),'Bounded XML inspection context');
    fail(p.mode==='unqualified-xml05'?[p.modelSessionId,p.modelStreamId,p.geometryGeneration].every(x=>x===null):[p.modelSessionId,p.modelStreamId,p.geometryGeneration].every(ident),'Inspection cannot invent model alignment');}
  fail(ident(c.provenance?.reference)&&['private-simplified-collision','original-synthetic'].includes(c.provenance.kind),'Context provenance required');
  fail(Array.isArray(c.tiles)&&c.tiles.length<=LIMITS.contextTiles,'Context tile budget exceeded');
  let vertices=0,faces=0;
  const ids=new Set();
  for(const t of c.tiles){
    fail(ident(t.id)&&!ids.has(t.id),'Invalid or duplicate context tile identity');ids.add(t.id);
    fail(isPoint(t.bounds?.min)&&isPoint(t.bounds?.max)&&t.bounds.min.every((x,i)=>t.bounds.max[i]>x&&t.bounds.max[i]-x<=256),'Invalid bounded context tile');
    fail(Array.isArray(t.vertices)&&t.vertices.length<=512&&t.vertices.every(v=>isPoint(v)&&v.every((n,i)=>n>=t.bounds.min[i]&&n<=t.bounds.max[i])),'Invalid context vertices');
    fail(Array.isArray(t.faces)&&t.faces.length<=512&&t.faces.every(f=>Array.isArray(f)&&f.length>=3&&f.length<=8&&new Set(f).size===f.length&&f.every(i=>Number.isSafeInteger(i)&&i>=0&&i<t.vertices.length)),'Invalid context faces');
    vertices+=t.vertices.length;faces+=t.faces.length;
  }
  fail(vertices<=LIMITS.contextVertices&&faces<=LIMITS.contextFaces,'Aggregate context geometry budget exceeded');
  return immutable(c);
}
export function visibleContext(c,geometry,listener,radius=80){
  if(c?.inspection05){const p=c.inspection05;if(p.mode==='unqualified-xml05'){if(geometry)return {tiles:[],reason:'Unqualified inspection is hidden beside acoustic evidence'};listener=p.anchor;}
    else if(!geometry||!isPoint(listener)||geometry.sessionId!==p.modelSessionId||geometry.streamId!==p.modelStreamId||geometry.generation!==p.geometryGeneration)return {tiles:[],reason:'No exact admitted XML model alignment'};
    if(p.mode==='admitted-xml05'){const calibration=geometry.calibration??geometry.observationModel?.calibration??null;if(calibrationKey(c.calibration)!==calibrationKey(calibration)||(c.calibration===null)!==(calibration===null))return {tiles:[],reason:'XML inspection calibration mismatch'};}
    const distance=t=>Math.hypot(...listener.map((x,i)=>Math.max(t.bounds.min[i]-x,0,x-t.bounds.max[i])));return {tiles:c.tiles.filter(t=>distance(t)<=radius).slice(0,LIMITS.visibleContextTiles),reason:p.mode==='unqualified-xml05'?'Unqualified XML inspection only; no acoustic authority':'Exact XML tile boundary inspection; no acoustic authority'};}
  if(!c||!geometry||!isPoint(listener))return {tiles:[],reason:'No compatible acoustic coordinate evidence'};
  const calibration=geometry.calibration||geometry.observationModel?.calibration;
  if(calibrationKey(c.calibration)!==calibrationKey(calibration))return {tiles:[],reason:'Coordinate calibration mismatch; context hidden'};
  const distance=t=>Math.hypot(...listener.map((x,i)=>Math.max(t.bounds.min[i]-x,0,x-t.bounds.max[i])));
  const nearby=c.tiles.map(t=>({t,d:distance(t)})).filter(x=>x.d<=radius).sort((a,b)=>a.d-b.d);
  return {tiles:nearby.slice(0,LIMITS.visibleContextTiles).map(x=>x.t),reason:'Historical visual-only context · never acoustic surfaces',culled:Math.max(0,nearby.length-LIMITS.visibleContextTiles)};
}

export class ReplayClock {
  constructor(){this.durationMs=0;this.timeMs=0;this.playing=false;this.lastNow=null;}
  open(durationMs){this.durationMs=Math.max(0,Number(durationMs)||0);this.seek(0);this.playing=false;this.lastNow=null;}
  seek(ms){this.timeMs=Math.max(0,Math.min(this.durationMs,Number(ms)||0));this.lastNow=null;return this.timeMs;}
  tick(now){if(this.playing&&this.lastNow!==null)this.timeMs=Math.min(this.durationMs,this.timeMs+Math.max(0,now-this.lastNow));this.lastNow=now;if(this.timeMs>=this.durationMs)this.playing=false;return this.timeMs;}
}

// Cached geometry is a separate inspection layer. It cannot supply a listener,
// a source, a reflection path or authority to the acoustic renderer.
export function checkCachedAcousticWorld041(p){
  fail(p?.schemaVersion===1&&p.kind==='richaudio-cached-acoustic-world041'&&p.purpose==='read-only-cache-inspection'&&['original-authored-fixture-only','reviewed-static-native08'].includes(p.authority)&&p.coordinateSpace===MODEL_SPACE,'Unsupported cached acoustic world');
  const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),box=b=>isPoint(b?.min)&&isPoint(b?.max)&&b.min.every((v,i)=>b.max[i]>v&&b.max[i]-v<=128);
  fail(hex(p.generation)&&hex(p.worldDigest)&&typeof p.session==='string'&&/^[a-f0-9]{32}$/.test(p.session)&&finite(p.geometryTimeMs)&&p.geometryTimeMs>=0,'Cached world identity/clock');
  fail(p.installedWorldVerified===false&&p.runtimeActivationVerified===false&&p.viewerCanPublishAcoustics===false&&p.solverPathEvidence===false&&p.outsideCoverage==='unknown'&&Array.isArray(p.paths)&&p.paths.length===0,'Cached world cannot fabricate compatibility or solver paths');
  fail(Array.isArray(p.tiles)&&p.tiles.length<=64&&Array.isArray(p.interiors)&&p.interiors.length<=8,'Cached world display budget');
  const ids=new Set();let surfaces=0,rooms=0,portals=0;
  for(const t of p.tiles){
    fail(ident(t.tileId)&&!ids.has(t.tileId)&&box(t.bounds)&&hex(t.planDigest)&&['prepared-fixture','partial-fixture','future-fixture','expired-fixture','partial-static-native','future-static-native','expired-static-native','unprepared','unsupported-or-unknown'].includes(t.state),'Cached tile identity/state');ids.add(t.tileId);
    if(p.authority==='reviewed-static-native08'&&t.tileDigest!==null)fail(t.coverage==='partial'&&t.surfaces.every(s=>s.provenance?.kind==='derived'),'Native cache remains derived and partial');
    fail(Array.isArray(t.surfaces)&&Array.isArray(t.unknown)&&t.unknown.length<=256&&Array.isArray(t.missingRegions)&&t.missingRegions.length<=32&&Array.isArray(t.resourceBindings)&&t.resourceBindings.length<=32&&Array.isArray(t.buildingBindings)&&t.buildingBindings.length<=128,'Cached tile evidence budgets');
    fail(t.tileDigest===null?t.surfaces.length===0:hex(t.tileDigest)&&finite(t.createdAt)&&finite(t.validUntil)&&t.validUntil>t.createdAt,'Cached tile lease');
    for(const s of t.surfaces){fail(ident(s.id)&&Array.isArray(s.vertices)&&s.vertices.length>=3&&s.vertices.length<=16&&s.vertices.every(v=>isPoint(v)&&v.every((n,i)=>n>=t.bounds.min[i]-1e-8&&n<=t.bounds.max[i]+1e-8))&&isPoint(s.normal)&&finite(s.validUntil),'Cached finite collision footprint');fail(Array.isArray(s.openings)&&s.openings.length<=8&&s.openings.every(o=>Array.isArray(o.vertices)&&o.vertices.length===4&&o.vertices.every(isPoint)),'Cached finite openings');}
    for(const r of t.missingRegions)fail(ident(r.id)&&box(r.bounds)&&ident(r.reason),'Cached unknown region');
    surfaces+=t.surfaces.length;fail(surfaces<=1024,'Cached surface aggregate budget');
  }
  for(const interior of p.interiors){
    fail(ident(interior.id)&&ids.has(interior.tileId)&&hex(interior.topologyDigest)&&['base','dlc','custom'].includes(interior.mapKind)&&interior.runtimeState==='not-supplied'&&interior.connectivity==='static-declared-fixture-only','Cached interior identity/authority');
    fail(Array.isArray(interior.rooms)&&Array.isArray(interior.portals)&&Array.isArray(interior.unknown)&&interior.unknown.length<=32,'Cached room/portal lists');
    const roomIds=new Set();for(const room of interior.rooms){fail(ident(room.id)&&!roomIds.has(room.id)&&box(room.bounds)&&['known','unknown'].includes(room.completeness),'Cached room bounds');roomIds.add(room.id);}
    for(const portal of interior.portals)fail(ident(portal.id)&&['known','unknown'].includes(portal.topology)&&[portal.a,portal.b].every(id=>id===null||id==='outside'||roomIds.has(id))&&Array.isArray(portal.vertices)&&portal.vertices.length>=3&&portal.vertices.length<=4&&portal.vertices.every(isPoint),'Cached portal endpoints/aperture');
    rooms+=interior.rooms.length;portals+=interior.portals.length;fail(rooms<=128&&portals<=256,'Cached topology aggregate budget');
  }
  if(p.alignment!==null)fail(p.alignment&&Object.keys(p.alignment).sort().join(',')==='acousticSession,basis,coordinateKey,session'&&p.alignment.basis===(p.authority==='reviewed-static-native08'?'reviewed-static-native-model-alignment08':'original-authored-exact-model-alignment')&&p.alignment.session===p.session&&typeof p.alignment.acousticSession==='string'&&/^[A-Za-z0-9_.:-]{1,256}$/.test(p.alignment.acousticSession)&&typeof p.alignment.coordinateKey==='string'&&p.alignment.coordinateKey.startsWith('model:')&&p.alignment.coordinateKey.length<=1024,'Cached model alignment');
  return immutable(p);
}
export class CachedWorldState041{
  constructor(){this.packet=null;this.clockAt=0;this.receivedAt=0;this.reason='not-supplied';}
  ingest(envelope,now,{requestElapsedMs=0}={}){
    if(!envelope?.status?.available){this.packet=null;this.reason=envelope?.status?.reason??'not-supplied';return false;}
    fail(finite(now)&&finite(envelope.status.geometryTimeMs)&&envelope.status.geometryTimeMs>=0&&finite(requestElapsedMs)&&requestElapsedMs>=0,'Cached display elapsed clock');
    if(envelope.packet){const packet=checkCachedAcousticWorld041(envelope.packet);fail(packet.generation===envelope.status.generation,'Cached display generation mismatch');fail(this.packet?.generation!==packet.generation||JSON.stringify(this.packet)===JSON.stringify(packet),'Immutable cached generation changed');this.packet=packet;}
    fail(this.packet&&this.packet.generation===envelope.status.generation,'Cached display requires matching original packet');this.clockAt=envelope.status.geometryTimeMs+requestElapsedMs;this.receivedAt=now;this.reason=null;return true;
  }
  requestKey(){return this.packet?.generation??'';}
}
export function cachedWorldPresentation041(cache,base,now,{enabled=false}={}){
  if(!enabled||!cache.packet)return {visible:false,reason:cache.packet?'Cached acoustic geometry available · enable inspection':cache.reason??'not-supplied',packet:null};
  const packet=cache.packet,clock=cache.clockAt+Math.max(0,now-cache.receivedAt),aligned=!!packet.alignment&&base.kind==='acoustic'&&packet.alignment.coordinateKey===base.coordinateKey&&packet.alignment.acousticSession===(base.frame?.listenerSessionId??base.frame?.sessionId);
  const suffix=packet.authority==='reviewed-static-native08'?'static-native':'fixture',tiles=packet.tiles.map(t=>({...t,state:t.tileDigest!==null&&clock<t.createdAt?'future-'+suffix:t.tileDigest!==null&&clock>=t.validUntil?'expired-'+suffix:t.state==='future-'+suffix?'partial-'+suffix:t.state}));
  return {visible:true,packet,tiles,interiors:packet.interiors,overlay:aligned,cacheOnly:!aligned,coordinateKey:aligned?base.coordinateKey:'cached-world:'+packet.session+':'+packet.worldDigest,
    target:tiles[0]?.bounds.min.map((v,i)=>(v+tiles[0].bounds.max[i])/2)??[0,0,0],geometryTimeMs:clock,
    reason:aligned?'Cached acoustic geometry · exact declared model alignment':'Cached acoustic inspection · live poses and paths hidden without exact model alignment',
    badges:[packet.authority==='reviewed-static-native08'?'Reviewed native static geometry · derived coverage':'Original authored fixtures','Installed world unqualified','Runtime activation unknown','Unprepared/outside coverage unknown']};
}

export class InstalledContextState01 {
  constructor(){this.clear();}
  clear(){this.key=null;this.generation='';this.tiles=[];this.validUntil=-Infinity;this.status='awaiting-current-camera-and-proof';}
  static key(frame){
    const c=frame?.worldContext01;
    if(!c||!frame.listener?.valid||!isPoint(c.position))return null;
    const scope=[c.generation,...c.position.map(v=>Math.floor(v/16)),...(c.interiorKey?[c.interiorKey]:[]),
      ...(c.contextRevision===undefined?[]:[c.contextRevision])].join(':');
    return [frame.sessionId,frame.streamId,c.catalogue,c.epoch,scope].join(':');
  }
  ingest(value,frame,now,roundTripMs){
    const key=InstalledContextState01.key(frame);
    if(!key||!value||[value.sessionId,value.streamId,value.catalogue,value.epoch,value.scope].join(':')!==key||
       !finite(value.remainingMs)||value.remainingMs<=0||value.remainingMs>1000){
      this.clear();this.status=value?.state??this.status;return;
    }
    if(value.tiles!==null){
      fail(Array.isArray(value.tiles)&&value.tiles.length<=5,'Bounded surrounding context');
      for(const tile of value.tiles){
        fail(ident(tile.id)&&isPoint(tile.bounds?.min)&&isPoint(tile.bounds?.max)&&Array.isArray(tile.surfaces)&&tile.surfaces.length<=512&&Array.isArray(tile.missingRegions)&&tile.missingRegions.length<=256,'Bounded installed context tile');
        for(const s of tile.surfaces)fail(ident(s.id)&&Array.isArray(s.vertices)&&s.vertices.length>=3&&s.vertices.length<=16&&s.vertices.every(isPoint),'Bounded installed context surface');
      }
      this.tiles=value.tiles;
    }else if(this.key!==key||this.generation!==value.generation){this.clear();return;}
    this.key=key;this.generation=value.generation;this.status=value.state;
    this.validUntil=now+Math.max(0,value.remainingMs-roundTripMs);
  }
  visible(frame,now){return this.key===InstalledContextState01.key(frame)&&now<this.validUntil?this.tiles:[];}
  explanation(frame,geometry,now){
    const current=this.key===InstalledContextState01.key(frame),tiles=this.visible(frame,now);
    const admitted=new Set((geometry?.surfaces??[]).map(s=>s.id)),contextOnly=new Set(),unknownReasons=new Set();
    for(const tile of tiles){
      for(const surface of tile.surfaces)if(!admitted.has(surface.id))contextOnly.add(surface.id);
      for(const region of tile.missingRegions)if(typeof region.reason==='string')unknownReasons.add(region.reason);
    }
    const state=this.tiles.length?(current?(now>=this.validUntil?'expired-context':this.status):'changing-camera-context'):this.status;
    return {worksets:tiles.length,admitted:admitted.size,contextOnly:contextOnly.size,state,
      unknownReasons:[...unknownReasons].sort()};
  }
}
