import {componentSourceId, createAuthoredComponentCapability, requireComponent} from './contracts.mjs';
import {ComponentSourceSet} from './lifecycle.mjs';
import {authoredWheelContact} from './wheel-contact.mjs';

const block = 512;
const neutral = {position:[0,0,0],velocity:[0,0,0],forward:[0,1,0],up:[0,0,1]};
const radiation = Object.freeze({directivity:.22,nearFieldRadius:0,basis:'authored-assumption'});

// Each patch receives a dedicated exterior channel for the bounded wheel route.
// This rig is admitted only for explicitly authored, device-free routes with airflow off.
export class AuthoredWheelRoute {
  constructor(session, spec) {
    const {model,vehicleId,vehicleGeneration,context,wheels,phases,maximumFrame} = structuredClone(spec);
    requireComponent(context==='player' && Array.isArray(wheels) && wheels.length===4 &&
      new Set(wheels.map(w=>w.assembly)).size===4 && wheels.every(w=>/^(front|rear)-(left|right)$/.test(w.assembly)), 'Four identified authored player wheel mounts required');
    this.scope={model,vehicleId,vehicleGeneration,context};
    this.capability=createAuthoredComponentCapability({session,maximumFrame});
    this.wheels=wheels.map(mount=>{
      const identities=['tyre-rolling','tyre-slip'].map(component=>({
        session,vehicleId,vehicleGeneration,model,component,assembly:mount.assembly,componentGeneration:1
      }));
      return {mount,identities,channel:'stock:wheel-'+mount.assembly+':aero',sourceIds:identities.map(componentSourceId)};
    });
    this.ids=new Set(this.wheels.map(w=>w.channel));
    this.identities=this.wheels.flatMap(w=>w.identities);
    this.sources=new ComponentSourceSet({capability:this.capability,identities:this.identities});
    this.buffers=Object.fromEntries(this.wheels.flatMap(w=>w.sourceIds.map(id=>[id,new Float32Array(block)])));
    requireComponent(Array.isArray(phases) && phases.length>0 && phases.length<=32,'Bounded authored contact phases required');
    let start=0;
    for(const p of phases) {
      requireComponent(Number.isSafeInteger(p.untilFrame) && p.untilFrame>start && p.untilFrame<=maximumFrame &&
        typeof p.name==='string' && p.name.length<=40 && p.contacts?.length===4,'Ordered finite contact phases required');
      for(const [i,w] of this.wheels.entries()) authoredWheelContact(neutral,w.mount,p.contacts[i]);
      start=p.untilFrame;
    }
    this.phases=phases;
    this.firstFrame=null;
    this.retired=false;
    this.last={phase:'waiting',positions:[],sourceCount:0};
  }

  retire(frame) {
    if(this.retired)return;
    for(const i of this.identities) this.sources.retire(i,'source-scope-lost',frame);
    this.retired=true;
  }

  prepare(engine,listener,emitters,motionTime) {
    const frame=engine.pipeline.renderer.frame;
    for(const id of this.ids)engine.inputs[id].fill(0);
    if(frame+block-1>this.capability.maximumFrame){
      this.retire(frame);this.blockOwner=null;
      this.last={phase:'retired',positions:[],sourceCount:0};
      return;
    }
    const slot=engine.slots.find(s=>s.source && !s.preparedHeld10 && s.vehicle.id===this.scope.vehicleId &&
      s.vehicle.generation===this.scope.vehicleGeneration && s.vehicle.model===this.scope.model &&
      s.vehicle.context===this.scope.context && emitters.some(e=>e.id==='stock:slot'+s.index+':engine'));
    const occupied=engine.settings.airflowEnabled || emitters.some(e=>this.ids.has(e.id));
    const usable=slot && !occupied && listener.valid!==false && Number.isFinite(slot.vehicle.mixExpiresAt) &&
      engine.now()<slot.vehicle.mixExpiresAt;
    if(usable && this.firstFrame===null)this.firstFrame=frame;
    const phase=this.firstFrame===null?null:this.phases.find(p=>frame-this.firstFrame<p.untilFrame);
    if(this.firstFrame!==null && (!phase || !usable))this.retire(frame);
    this.blockOwner=null;
    const positions=[];
    if(usable && !this.retired) {
      this.blockOwner={slot,voice:slot.source,expiry:slot.vehicle.mixExpiresAt};
      for(const [i,wheel] of this.wheels.entries()) {
        const contact=phase.contacts[i];
        const {pose,state}=authoredWheelContact(slot.vehicle,wheel.mount,contact);
        const observation={authority:this.capability.authority,sequence:frame/block,observedFrame:frame,
          receivedFrame:frame,validThroughFrame:frame+block-1,eligible:true,pose,state,radiation};
        for(const identity of wheel.identities)
          requireComponent(this.sources.accept({...observation,identity}),'Wheel observation rejected');
        positions.push({wheel:wheel.mount.assembly,position:pose.position,forward:pose.forward,steerRadians:contact.steerRadians,state});
      }
    }
    const sources=this.sources.prepare(frame,block);
    this.sources.renderInto(this.buffers,block);
    if(this.blockOwner)for(const wheel of this.wheels) {
      const dry=engine.inputs[wheel.channel], [roll,slip]=wheel.sourceIds.map(id=>this.buffers[id]);
      requireComponent(dry && dry.every(x=>x===0),'Exterior channel already contains PCM');
      for(let j=0;j<block;j++)dry[j]=.5*(roll[j]+slip[j]);
      const pose=sources.find(s=>s.id===wheel.sourceIds[0]);
      emitters.push({...pose,id:wheel.channel,observationTicks:slot.vehicle.observationTicks,
        motionIdentity:slot.vehicle.id+'-'+wheel.mount.assembly,motionTime});
    }
    this.last={phase:this.retired?'retired':phase?.name??'waiting',chassis:slot?.vehicle.position,positions,sourceCount:sources.length};
  }

  // The NPC join can yield after source observations have been prepared. Remove
  // all four wheel inputs if this exact player loses its grant during that wait.
  fence(engine,expiredIds) {
    const owner=this.blockOwner;
    if(!owner || owner.slot.source===owner.voice && engine.now()<owner.expiry)return expiredIds;
    this.retire(this.sources.lastFrame);
    this.blockOwner=null;
    expiredIds??=new Set();
    for(const id of this.ids){engine.inputs[id].fill(0);expiredIds.add(id);}
    this.last={phase:'retired',positions:[],sourceCount:0};
    return expiredIds;
  }
}
