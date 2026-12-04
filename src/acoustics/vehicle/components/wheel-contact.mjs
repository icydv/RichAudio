import {componentPose, requireComponent} from './contracts.mjs';
import {validateOriginalComponentState} from './source.mjs';

const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const bounded = (v,limit) => Number.isFinite(v) && Math.abs(v)<=limit;

// Authored contact-patch centre relative to the vehicle origin, in metres.
// Positive steering rotates the wheel toward chassis right. Spin is signed:
// a wheel rolling forward without slip has radius * spin = forward speed.
// The fixture assumes a stationary surface. No game getters supply these inputs.
export function authoredWheelContact(chassis, mount, contact) {
  const body=componentPose(chassis);
  requireComponent(mount && ['right','forward','up'].every(k=>bounded(mount[k],10)) &&
    Number.isFinite(mount.radius) && mount.radius>=.1 && mount.radius<=2, 'Bounded authored wheel attachment required');
  requireComponent(contact && bounded(contact.steerRadians,Math.PI/2) && bounded(contact.spinRadiansPerSecond,150/mount.radius) &&
    Array.isArray(contact.angularVelocity) && contact.angularVelocity.length===3 && contact.angularVelocity.every(n=>bounded(n,15)),
    'Authored steering, spin and chassis angular velocity required');

  const right=cross(body.forward,body.up);
  const offset=body.forward.map((f,i)=>mount.forward*f+mount.right*right[i]+mount.up*body.up[i]);
  const angularMotion=cross(contact.angularVelocity,offset);
  const velocity=body.velocity.map((v,i)=>v+angularMotion[i]);
  const cos=Math.cos(contact.steerRadians), sin=Math.sin(contact.steerRadians);
  const forward=body.forward.map((f,i)=>cos*f+sin*right[i]);
  const tangentRight=cross(forward,body.up);
  const pose=componentPose({position:body.position.map((x,i)=>x+offset[i]),velocity,forward,up:body.up});
  const state=validateOriginalComponentState('tyre-slip',{
    longitudinalSpeedMps:dot(velocity,forward),
    wheelSurfaceSpeedMps:mount.radius*contact.spinRadiansPerSecond,
    lateralSpeedMps:dot(velocity,tangentRight),
    normalForceN:contact.normalForceN,
    frictionCoefficient:contact.frictionCoefficient,
    wheelRadiusM:mount.radius,
    surface:contact.surface
  });
  return {pose,state};
}
