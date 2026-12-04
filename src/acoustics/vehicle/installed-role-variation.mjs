import {createHash} from 'node:crypto';

const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const slotIds=['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
const format=slot=>[slot.frames,slot.rate,slot.codec];
const stream=slot=>[slot.path,slot.sha256,slot.streamId,...format(slot)];

function validAudio(audio){
  return audio?.recipe==='granular'&&Array.isArray(audio.controls)&&audio.controls.length===1&&
    audio.controls[0]?.id==='installed-role-graph'&&digest(audio.controls[0].sha256)&&
    Array.isArray(audio.slots)&&audio.slots.length===6&&audio.slots.every((s,i)=>
      s?.id===slotIds[i]&&!s.unused&&digest(s.sha256)&&Number.isInteger(s.streamId)&&s.streamId>0&&
      Number.isInteger(s.rate)&&Number.isInteger(s.frames)&&s.codec===0);
}
function signature(audio){
  return sha(['player','granular',audio.controls.map(c=>[c.id,c.sha256]),
    audio.slots.map(s=>[s.id,s.sha256,s.streamId,s.rate,s.frames,s.codec])]);
}

// The receipt pins the stock reference and the independent reader's selected
// archive evidence. Runtime checks the supported change against the effective
// catalogue rather than granting custom eligibility for a generic REL diff.
export function verifyInstalledSlotSwap(row,selectedControls){
  const delta=row.installedGraphProof?.delta,stock=delta?.stockAudio,selected=row.audio;
  if(!selectedControls||row.role!=='player'||row.classification!=='custom'||delta?.kind!=='installed-slot-swap-v1'||
     !validAudio(stock)||!validAudio(selected)||stock.controls[0].path!==selected.controls[0].path||
     row.stockSignature!==signature(stock)||row.signature!==signature(selected)||row.stockSignature===row.signature||
     sha(selectedControls)!==selected.controls[0].sha256)return false;

  const [engine,exhaust]=stock.slots;
  if(engine.streamId===exhaust.streamId||engine.sha256!==exhaust.sha256||engine.path!==exhaust.path||
     JSON.stringify(format(engine))!==JSON.stringify(format(exhaust)))return false;
  const order=[1,0,2,3,4,5];
  if(!selected.slots.every((slot,i)=>JSON.stringify(stream(slot))===JSON.stringify(stream(stock.slots[order[i]]))))return false;

  const reference=structuredClone(selectedControls);
  const links=reference?.records?.[3]?.ChannelLinks;
  if(!Array.isArray(links)||links.length!==6||!links.every((link,index)=>link?.Index===index))return false;
  // Preserve channel-local controls and reconstruct the old references.
  const [a,b]=links;
  for(const field of ['FullRelStreamHash','MaskedAwcStreamId','Stream']){
    [a[field],b[field]]=[b[field],a[field]];
  }
  return sha(reference)===stock.controls[0].sha256;
}
