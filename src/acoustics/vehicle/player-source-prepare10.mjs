import {isMainThread,parentPort,workerData} from 'node:worker_threads';
import {buildPlayerSourcePreparationTransfer10} from './stock-source.mjs';
import {SourcePreparationBudgetError10} from './source-preparation-budget10.mjs';

export {startPlayerSourcePreparation10} from './stock-source.mjs';

if(!isMainThread&&workerData?.kind==='RichAudioSharedPlayerPreparation10'){
 const {kind,nonce}=workerData;
 try{
  const result=buildPlayerSourcePreparationTransfer10(workerData);
  parentPort.postMessage({kind,nonce,...result,workerPid:process.pid,timeOrigin:performance.timeOrigin,publishedAt:performance.now()},
   [result.metadata,...result.timelines,...(result.raw??[]).map(row=>row.samples.buffer)]);
 }catch(error){
  parentPort.postMessage({kind,nonce,error:{text:error.message,
   ...(error instanceof SourcePreparationBudgetError10?{kind:error.kind,maximum:error.maximum}:{})}});
 }finally{parentPort.close();}
}
