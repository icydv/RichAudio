import path from 'node:path';
import {parseArgs} from 'node:util';
import {atomicWriteJson01} from '../src/acoustics/world/atomic-publication01.mjs';
import {runGameSetup} from '../src/acoustics/setup/game-setup.mjs';
import {plainPath,requireSetup} from '../src/acoustics/setup/setup-artifacts.mjs';

try {
  const names=['action','config','store','game-root','profile','policy','run-id','result-file'];
  const {values}=parseArgs({options:Object.fromEntries(names.map(name=>[name,{type:'string'}]))});
  requireSetup(values.store && values.action,'Specify --action and --store.');
  const output=values['result-file'] && path.resolve(values['result-file']);
  if(output) {
    requireSetup(path.dirname(output)===path.resolve(values.store) &&
      /^(?:menu-(?:result|cancel)-|result-)[a-z0-9-]{1,96}\.json$/i.test(path.basename(output)),
      'Use a separate result-<id>.json file in the setup store.');
  }
  const result=await runGameSetup({action:values.action,configFile:values.config,store:values.store,
    gameRoot:values['game-root'],profile:values.profile,policy:values.policy,runId:values['run-id']});
  const {receipt,...summary}=result;
  if(output) {
    plainPath(path.dirname(output));
    atomicWriteJson01(output,summary);
  } else process.stdout.write(JSON.stringify(summary)+'\n');
  if(['Failed','Corrupt','Unsupported'].includes(result.state))process.exitCode=1;
} catch(error) {console.error(error.message);process.exitCode=1;}
