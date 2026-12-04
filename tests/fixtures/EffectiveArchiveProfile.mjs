import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';

export function writePlainRpf(entries) {
  const records=Buffer.alloc(16*(1+entries.length)), names=[Buffer.from([0])], payload=[];
  const namesBytes=1+entries.reduce((sum,[name])=>sum+Buffer.byteLength(name)+1,0);
  const firstBlock=Math.ceil((16+records.length+namesBytes)/512);
  let block=firstBlock;
  records.writeUInt32LE(0x7fffff00,4);
  records.writeUInt32LE(1,8);
  records.writeUInt32LE(entries.length,12);
  for (const [i,[name,bytes,compressed]] of entries.entries()) {
    const record=records.subarray((1+i)*16);
    record.writeUInt16LE(Buffer.concat(names).length,0);
    names.push(Buffer.from(name+'\0'));
    const stored=compressed?deflateRawSync(bytes):bytes;
    record.writeUIntLE(compressed?stored.length:0,2,3);
    record.writeUIntLE(block,5,3);
    record.writeUInt32LE(bytes.length,8);
    payload.push([block*512,stored]);
    block+=Math.max(1,Math.ceil(stored.length/512));
  }
  const result=Buffer.alloc(block*512), strings=Buffer.concat(names);
  assert.ok(16+records.length+strings.length<=firstBlock*512);
  result.writeUInt32LE(0x52504637);result.writeUInt32LE(entries.length+1,4);
  result.writeUInt32LE(strings.length,8);result.writeUInt32LE(0x4e45504f,12);
  records.copy(result,16);strings.copy(result,16+records.length);
  for (const [offset,data] of payload)data.copy(result,offset);
  return result;
}
