import {crc32} from 'node:zlib';

export function vint(value) {
  const output = [];
  do {
    const next = value % 128;
    value = Math.floor(value / 128);
    output.push(next + (value > 0 ? 128 : 0));
  } while (value > 0);
  return Buffer.from(output);
}

export function rar5Header(...fields) {
  const body = Buffer.concat(fields.map(field => typeof field === 'number' ? vint(field) : field));
  const checked = Buffer.concat([vint(body.length),body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32LE(crc32(checked));
  return Buffer.concat([crc,checked]);
}

export function storedRar5(entries) {
  return Buffer.concat([
    Buffer.from('526172211a070100','hex'),rar5Header(1,0,0),
    ...entries.flatMap(({path,data})=>{
      const name=Buffer.from(path);
      const crc=Buffer.alloc(4);
      crc.writeUInt32LE(crc32(data));
      return [rar5Header(2,2,data.length,4,data.length,32,crc,0,0,name.length,name),data];
    }),
    rar5Header(5,0,0),
  ]);
}
