import {finiteRigidEdgeImpulse01} from './finite-edge01.mjs';
import {pose,validated} from './contracts.mjs';
import {tileValidUntil} from './paths.mjs';
import {cross,dot,inBox,length,onPatch,scale,sub,unit} from '../research/local-geometry.mjs';

const sampleRate=48000, e=1e-6;
const validPoint=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
const pointOnEdge=(p,t,z)=>p.map((x,i)=>x+t[i]*z);
const sameMaterial=m=>m?.reflection.every(x=>x===1)&&m.transmission.every(x=>x===0);

export class AuthoredFiniteEdge01 {
  #scenes=new WeakMap();

  constructor({mode,start,end,faceDirection,sourceIds}) {
    if(!['edge','geometric'].includes(mode)||![start,end,faceDirection].every(validPoint)||
       !Array.isArray(sourceIds)||!sourceIds.length||sourceIds.length>2||
       new Set(sourceIds).size!==sourceIds.length||!sourceIds.every(id=>typeof id==='string'&&id.length>0))
      throw Error('Explicit bounded authored edge fixture required');
    const axis=sub(end,start), extent=length(axis), x=unit(faceDirection), z=unit(axis);
    if(extent<1||extent>12||Math.abs(dot(x,z))>e)throw Error('Orthogonal finite edge basis required');
    this.mode=mode;
    this.start=Object.freeze([...start]);
    this.end=Object.freeze([...end]);
    this.x=x;this.y=unit(cross(z,x));this.z=z;
    this.extent=extent;
    this.sourceIds=Object.freeze([...sourceIds]);
  }

  local(world) {
    const p=sub(world,this.start);
    return [dot(this.x,p),dot(this.y,p),dot(this.z,p)];
  }

  // A bounded convex coverage cell and exactly the two rigid supporting planes
  // certify the same line of sight for the whole vertical integration interval.
  // This authored facility cannot discover edges in streamed geometry.
  prepareScene(scene) {
    if(!scene?.tile||!validated.scene(scene))return null;
    if(this.#scenes.has(scene))return this.#scenes.get(scene);
    const setup=this.#checkScene(scene);
    this.#scenes.set(scene,setup);
    return setup;
  }

  #checkScene(scene) {
    const tile=scene.tile;
    if(tile.missingRegions.length||tile.surfaces.length<2||tile.surfaces.length>64||
      scene.observationModel?.installedWorldVerified===true||scene.observationModel?.runtimeActivationVerified===true)
      return null;
    const cells=scene.observationModel?.workset?.regions01 ??
      (tile.coverage==='complete-synthetic'?[{id:'authored-complete-tile',bounds:tile.bounds}]:[]);
    const cellsOverEdge=cells.filter(cell=>inBox(this.start,cell.bounds)&&inBox(this.end,cell.bounds));
    if(!cellsOverEdge.length)return null;
    const planeA=[],planeB=[];
    for(const surface of tile.surfaces){
      const vertices=(surface.footprint?.map(([u,v])=>surface.center.map((c,i)=>c+u*surface.u[i]+v*surface.v[i]))??surface.corners)
        .map(p=>this.local(p));
      if(!sameMaterial(scene.materials[surface.id])||!vertices.every(p=>p[2]>=-e&&p[2]<=this.extent+e))return null;
      if(Math.abs(dot(surface.normal,this.y))>1-e&&vertices.every(p=>Math.abs(p[1])<=e&&p[0]>=-e))
        planeA.push(surface);
      else if(Math.abs(dot(surface.normal,this.x))>1-e&&vertices.every(p=>Math.abs(p[0])<=e&&p[1]<=e))
        planeB.push(surface);
      else return null;
    }
    const hasEdge=plane=>plane.some(surface=>onPatch(surface,this.start)&&onPatch(surface,this.end));
    if(!hasEdge(planeA)||!hasEdge(planeB))return null;
    const ids=[...planeA,...planeB].map(p=>p.id).sort();
    if(scene.config.referenceDistance!==1)return null;
    // A stable physical identity through equivalent authored scene renewals.
    // Withdrawal is unconditional whenever the admitted scene no longer qualifies.
    return {cells:cellsOverEdge,ids,key:JSON.stringify([tile.id,tile.session,tile.build,this.start,this.end,
      [...planeA,...planeB].map(s=>[s.id,s.center,s.normal,s.u,s.footprint??s.half]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))])};
  }

  path(scene,{sourceId,track,listenerTrack,time,geometryTimeMs,generation,geometrical,inFlight=null,receiverEpoch=0}) {
    if(!this.sourceIds.includes(sourceId))return null;
    const setup=this.prepareScene(scene);
    if(!setup)return null;
    const at=geometryTimeMs??scene.tile.createdAt+time*1000;
    if(!Number.isFinite(at)||at<scene.tile.createdAt||at>=tileValidUntil(scene.tile))return null;
    const listener=pose(listenerTrack,time);
    if(!listener.valid)return null;
    const r=this.local(listener.position),rr=Math.hypot(r[0],r[1]);
    const speed=scene.config.soundSpeed;
    const velocityLimit=20;
    let emission=time,s,source,previousDelay=Infinity;
    // Motion approximation: freeze the finite kernel at the retarded first
    // edge arrival per block. Each geometrical ray retains its own solver delay.
    for(let i=0;i<10;i++){
      source=pose(track,emission);
      s=this.local(source.position);
      const rs=Math.hypot(s[0],s[1]),closest=Math.max(0,Math.min(this.extent,(rr*s[2]+rs*r[2])/(rs+rr)));
      const delay=(Math.hypot(rs,s[2]-closest)+Math.hypot(rr,r[2]-closest))/speed;
      emission=time-delay;
      if(Math.abs(delay-previousDelay)<1e-9)break;
      previousDelay=delay;
    }
    source=pose(track,emission);s=this.local(source.position);
    const cell=setup.cells.find(cell=>inBox(source.position,cell.bounds)&&inBox(listener.position,cell.bounds));
    // Null propagates no conjectural edge, and no edge from future or reused PCM.
    if(!cell||!source.valid||source.generation!==generation||
       length(source.velocity)>velocityLimit||length(listener.velocity)>velocityLimit)return null;
    const spatialRight=[dot(listener.right,this.x),dot(listener.right,this.y),dot(listener.right,this.z)];
    const wave=finiteRigidEdgeImpulse01({source:s,receiver:r,length:this.extent,soundSpeed:speed,right:spatialRight},
      {withEdge:this.mode==='edge'});
    if(!wave||wave.lastDelay>scene.config.maxDelay||wave.apex<=e||wave.apex>=this.extent-e)return null;
    const firstEmission=time-wave.firstDelay;
    if(firstEmission<0||firstEmission<track.keys[0].time||Math.abs(firstEmission-emission)>1e-7)return null;
    const apex=pointOnEdge(this.start,this.z,wave.closest),direction=unit(sub(apex,listener.position));
    const arrivalPan=dot(listener.right,direction);
    const direct=geometrical.find(p=>p.order===0&&!p.coverageFallback);
    const specular=geometrical.find(p=>p.order===1&&!p.scatter);
    // With two perpendicular exterior faces there is at most one specular ray
    // in this fixture. Higher orders and diffuse returns are outside this model.
    if(geometrical.filter(p=>p.order===1&&!p.scatter).length>1)return null;
    const reflectionBoundary=Math.min(Math.abs(wave.sourceAngle+wave.receiverAngle-Math.PI),
      Math.abs(wave.sourceAngle+wave.receiverAngle-2*Math.PI))<=1e-12;
    const ray=(p,boundary)=>{
      if(!p&&!boundary)return [];
      const d=boundary?wave.firstDelay:p.delay,pan=boundary?arrivalPan:p.pan;
      // The scoped point-source transport is lossless and monopolar in both
      // arms. The ordinary image/visibility/retarded solver supplies each ray.
      const pressure=(boundary?.5:1)/(d*speed);
      return [{delay:d,left:pressure*Math.sqrt(Math.max(0,(1-pan)/2)),
        right:pressure*Math.sqrt(Math.max(0,(1+pan)/2)),pressure}];
    };
    const directTaps=ray(direct,wave.directBoundary),reflectedTaps=ray(specular,reflectionBoundary);
    const components=[directTaps,reflectedTaps,wave.taps];
    const bound=components.reduce((sum,part)=>sum+part.reduce((a,t)=>a+Math.abs(t.pressure),0),0);
    if(!Number.isFinite(bound)||bound>1)return null;
    const bandFrequencies=[125,250,500,1000];
    const edgeEvidence={
      scope:'authored-finite-rigid-edge',mode:this.mode,geometryKey:scene.geometryKey,faces:setup.ids,
      edge:[this.start,this.end],apex,source:source.position,receiver:listener.position,cell:cell.id,
      direction,firstDelay:wave.firstDelay,lastDelay:wave.lastDelay,thetaSource:wave.sourceAngle,thetaReceiver:wave.receiverAngle,
      directVisible:directTaps.length>0,specularVisible:reflectedTaps.length>0,bandFrequencies,
    };
    return {
      id:sourceId+':receiver'+receiverEpoch+':finite-edge-field:g'+generation,sourceId,generation,
      order:0,propagation:'finite-edge-field',emissionFrame:firstEmission*sampleRate,rate:1,
      bands:[bound,bound,bound],pan:arrivalPan,delay:wave.firstDelay,distance:wave.firstDelay*speed,
      arrivalOrigin:apex,arrivalDirection:direction,
      ...(inFlight?{inFlight}:{}),
      finiteEdge01:{key:setup.key,components,evidence:edgeEvidence},
    };
  }
}

export function finiteEdgeBandResponse01(path) {
  const {components,evidence}=path.finiteEdge01;
  return evidence.bandFrequencies.map(frequency=>{
    let real=0,imaginary=0;
    for(const t of components[2]){
      const phase=2*Math.PI*frequency*t.delay;
      real+=t.pressure*Math.cos(phase);imaginary-=t.pressure*Math.sin(phase);
    }
    return {frequency,real,imaginary,pressure:Math.hypot(real,imaginary)};
  });
}
