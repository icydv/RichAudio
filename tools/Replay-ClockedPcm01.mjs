// Private detached verification of a captured discard-producer PCM prefix.
import fs from 'node:fs';
import path from 'node:path';
import {maximumReplayBytes,replayClockedPcm01} from '../src/acoustics/vehicle/clocked-pcm-diagnostic01.mjs';

const [input,...flags]=process.argv.slice(2);
if(!input||flags.some(flag=>!['--measure','--warm'].includes(flag))||new Set(flags).size!==flags.length)
 throw Error('Usage: node tools/Replay-ClockedPcm01.mjs <private session directory> [--measure] [--warm]');
const directory=path.resolve(input),session=path.basename(directory);
if(!directory.split(path.sep).includes('.local')||!/^[a-f0-9]{32}$/.test(session))
 throw Error('Private owned clocked session directory required');
const receipt=JSON.parse(fs.readFileSync(path.join(directory,'pcm-replay01.json'),'utf8'));
const replayFile=path.join(directory,'pcm-replay01.bin');
if(receipt.session!==session||fs.statSync(replayFile).size>maximumReplayBytes)
 throw Error('Captured session or PCM replay size mismatch');
const raw=fs.readFileSync(replayFile);
if(flags.includes('--warm'))replayClockedPcm01(raw,receipt);
const replay=replayClockedPcm01(raw,receipt,{measure:flags.includes('--measure')});
console.log(JSON.stringify({session,warmed:flags.includes('--warm'),completeTargetWindow:receipt.completeTargetWindow,...replay},null,2));
