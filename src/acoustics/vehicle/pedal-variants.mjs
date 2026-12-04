const hexHash=/^0x[\da-f]{8}$/i;

// The event supplies the child selected for this pedal stroke. The caller
// authenticates the receipt that relates a bicycle's Pedal root to its leaves.
export function bicyclePedalEvent(spec, loadRows) {
  if(spec.role!=='pedal'||!Number.isInteger(spec.model)||spec.model<=0||
    spec.model>0xffffffff||!hexHash.test(spec.state))
    throw Error('An exact bicycle model and pedal child are required');
  const modelHash=spec.model.toString(16).padStart(8,'0');
  const matches=loadRows().filter(row=>row.modelHash.toLowerCase()===modelHash&&
    row.field==='Pedal'&&row.rel===spec.state);
  if(matches.length!==1)throw Error('No unique pedal child on the selected bicycle');
  const [row]=matches;
  if(!hexHash.test(row.selector)||!Number.isInteger(row.variant)||row.variant<0||
    !hexHash.test(row.fullFilename)||!hexHash.test(row.stream)||
    (Number(row.fullFilename)&0x1fffffff)!==Number(row.stream))
    throw Error('Pedal variant has no matching stream binding');
  return {model:row.model,row};
}

