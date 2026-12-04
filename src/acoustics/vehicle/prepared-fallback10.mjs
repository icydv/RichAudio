// Offline prepared-route decision. The caller supplies a conservative
// presentation bound in the same QPC domain as the original path taps.
export function preparedFallbackRisk10({upperQpc,frequency,paths}){
 if(!Number.isSafeInteger(upperQpc)||!Number.isSafeInteger(frequency)||frequency<=0||
    !Array.isArray(paths)||!paths.length)return 'presentation-unproven';
 const directAge=Math.floor(frequency/5);
 for(const path of paths){
  if(!Number.isSafeInteger(path.observedQpc)||!Number.isSafeInteger(path.deadlineQpc)||
     path.deadlineQpc<=path.observedQpc||path.observedQpc>upperQpc||
     !['direct','reflected','release'].includes(path.kind))return 'presentation-unproven';
  if(upperQpc>=path.deadlineQpc)return 'original-lease-at-risk';
  if(path.kind==='direct'&&upperQpc-path.observedQpc>directAge)return 'direct-response-at-risk';
 }
 return null;
}
