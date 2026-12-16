import {crc32} from 'node:zlib';

export function storedZip(entries) {
  const localRecords = [], centralRecords = [];
  let length = 0;
  for (const [file,content] of entries) {
    const name = Buffer.from(file), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20,4);
    local.writeUInt32LE(crc32(content),14);
    local.writeUInt32LE(content.length,18);
    local.writeUInt32LE(content.length,22);
    local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20,4);
    central.writeUInt16LE(20,6);
    central.writeUInt32LE(crc32(content),16);
    central.writeUInt32LE(content.length,20);
    central.writeUInt32LE(content.length,24);
    central.writeUInt16LE(name.length,28);
    central.writeUInt32LE(length,42);
    localRecords.push(local,name,content);
    centralRecords.push(central,name);
    length += local.length + name.length + content.length;
  }
  const table = Buffer.concat(centralRecords), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length,8);
  end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(table.length,12);
  end.writeUInt32LE(length,16);
  return Buffer.concat([...localRecords,table,end]);
}
