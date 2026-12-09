import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const require = (condition, code) => { if (!condition) throw Error(code); };
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const operation = value => typeof value === 'string' && /^op_[a-f0-9]{32}$/.test(value);

function disk(file, directory = false) {
  const stat = fs.lstatSync(file, {bigint:true});
  require((directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n)
    && !stat.isSymbolicLink() && path.relative(file, fs.realpathSync.native(file)) === '',
  'TRACKED_MAILBOX_UNSAFE_PATH');
  return stat;
}

function read(file, maxBytes) {
  const stat = disk(file);
  require(stat.size <= BigInt(maxBytes), 'TRACKED_MAILBOX_FILE_LIMIT');
  const fd = fs.openSync(file, 'r');
  try {
    const current = fs.fstatSync(fd,{bigint:true});
    require(stat.dev === current.dev && stat.ino === current.ino && current.size === stat.size,
      'TRACKED_MAILBOX_FILE_CHANGED');
    const bytes=fs.readFileSync(fd);
    const finished=fs.fstatSync(fd,{bigint:true});
    const sameGeneration=other=>other.dev===stat.dev && other.ino===stat.ino
      && other.size===stat.size && other.nlink===stat.nlink && other.mtimeNs===stat.mtimeNs && other.ctimeNs===stat.ctimeNs;
    require(BigInt(bytes.length) === current.size && sameGeneration(finished) && sameGeneration(disk(file)),
      'TRACKED_MAILBOX_FILE_CHANGED');
    return bytes;
  } finally { fs.closeSync(fd); }
}

function publish(file, record) {
  const fd=fs.openSync(file,'wx');
  try { fs.writeFileSync(fd,JSON.stringify(record)+'\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

function seal(file) {
  const fd=fs.openSync(file+'.ready','wx');
  try { fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

function fileDigest(file, size) {
  require(Number.isSafeInteger(size) && size >= 0 && size <= 256 * 1024 ** 2, 'TRACKED_MAILBOX_FILE_LIMIT');
  const stat=disk(file);
  require(stat.size === BigInt(size), 'TRACKED_MAILBOX_SIZE_CHANGED');
  return digest(read(file,size));
}

// Windows Node reports the 32-bit volume serial; FILE_ID_INFO keeps its full
// 64-bit value in the worker's durable proof. The file index must match exactly.
const matchesIdentity=(stat,pin)=>pin?.schema==='win-file-id128/1'
  && typeof pin.volumeSerialNumber==='string' && /^[1-9]\d{0,19}$/.test(pin.volumeSerialNumber)
  && BigInt(pin.volumeSerialNumber)<=0xffffffffffffffffn
  && stat.dev===(BigInt(pin.volumeSerialNumber)&0xffffffffn) && String(stat.ino)===pin.fileId;

function verifyPayload(stage, selection, files, held) {
  const root=path.join(stage,selection.ownerId);
  require(path.dirname(root) === stage, 'TRACKED_MAILBOX_DESTINATION');
  const rootIdentity = disk(root,true);
  require(matchesIdentity(disk(stage,true),held.destination.parentIdentity)
    && matchesIdentity(rootIdentity,held.destination.directoryIdentity),'TRACKED_MAILBOX_CUSTODY_GENERATION');
  const expected = new Map(files.map(row=>[row.path,row]));
  const identities=new Map();
  const receiptsByPath=new Map(held.files.map(receipt=>[receipt.path,receipt]));
  require(expected.size === files.length, 'TRACKED_MAILBOX_PAYLOAD');
  require(receiptsByPath.size===expected.size,'TRACKED_MAILBOX_HELD_SCOPE');
  const directories=new Set();
  for (const row of files) {
    const parts=row.path.split('/');
    require(sha256(row.sha256) && parts.every(part=>part && part!=='.' && part!=='..' && !/[\\:]/.test(part)),
      'TRACKED_MAILBOX_PAYLOAD');
    const receipt=receiptsByPath.get(row.path);
    require(receipt?.bytes===row.bytes && receipt.sha256===row.sha256,'TRACKED_MAILBOX_HELD_SCOPE');
    identities.set(row.path,receipt.destinationIdentity);
    for (let count=1;count<parts.length;count++) directories.add(parts.slice(0,count).join('/'));
  }
  const first = files[0];
  require(first, 'TRACKED_MAILBOX_PAYLOAD');
  let observed = 0;
  function visit(dir, relative) {
    for (const name of fs.readdirSync(dir)) {
      const location=path.join(dir,name);
      const rel=relative ? relative+'/'+name : name;
      const stat=fs.lstatSync(location,{bigint:true});
      if (stat.isDirectory()) {
        require(directories.has(rel), 'TRACKED_MAILBOX_UNEXPECTED_DIRECTORY');
        disk(location,true);
        visit(location,rel);
      } else {
        const row=expected.get(rel);
        require(row && matchesIdentity(stat,identities.get(rel)),'TRACKED_MAILBOX_CUSTODY_GENERATION');
        require(fileDigest(location,row.bytes) === row.sha256
          && matchesIdentity(disk(location),identities.get(rel)),'TRACKED_MAILBOX_BYTES_CHANGED');
        observed++;
      }
    }
  }
  visit(root,'');
  const current=disk(root,true);
  require(observed === files.length && current.dev === rootIdentity.dev && current.ino === rootIdentity.ino,
    'TRACKED_MAILBOX_PAYLOAD_CHANGED');
  // This is a supplemental denial check. The admitted worker receipt also pins
  // the exact generations of the parent, destination and every file.
  try {
    const fd=fs.openSync(path.join(root,first.path),'r+');
    fs.closeSync(fd);
  } catch (error) {
    if (error.code === 'EBUSY' || error.code === 'EACCES' || error.code === 'EPERM') return;
    throw error;
  }
  throw Error('TRACKED_MAILBOX_CUSTODY_LOST');
}

async function commandAt(file, deadline) {
  for (;;) {
    require(Date.now() < deadline,'TRACKED_MAILBOX_TIMEOUT');
    try {
      require(disk(file+'.ready').size === 0n,'TRACKED_MAILBOX_COMMAND_NOT_SEALED');
      return JSON.parse(read(file,8192));
    }
    catch(error) { if (error.code !== 'ENOENT') throw error; }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
}

/** Internal renderer route. Its trusted host supplies the exact already-admitted plan. */
export async function runTrackedOwnerMailbox({root,stage,downloads,rows,deadline,sessionId,verifyHost,verifyArchive,register,readback}) {
  require(process.platform === 'win32' && typeof sessionId === 'string' && /^[a-f0-9]{32}$/.test(sessionId)
    && Number.isSafeInteger(deadline) && deadline > Date.now() && deadline - Date.now() <= 120000
    && rows.length > 0 && rows.length <= 8 && new Set(rows.map(row=>row.selection.ownerId)).size === rows.length,
  'TRACKED_MAILBOX_SCOPE');
  for(const name of [root,stage,downloads]){
    require(path.isAbsolute(name) && path.resolve(name) === name, 'TRACKED_MAILBOX_SCOPE');
    disk(name,true);
  }
  verifyHost();
  const ready=path.join(root,'renderer-ready.json');
  publish(ready,{sessionId,pid:process.pid,count:rows.length});
  seal(ready);
  const results=[];
  for(const [index,row] of rows.entries()){
    const command=await commandAt(path.join(root,'command-'+index+'.json'),deadline);
    const {operationId,requestSHA256,heldReceiptSHA256}=command;
    require(Object.keys(command).sort().join(',') === 'heldReceiptSHA256,index,operationId,requestSHA256,sessionId'
      && command.index === index && command.sessionId === sessionId && operation(operationId)
      && requestSHA256 === row.requestSHA256 && sha256(heldReceiptSHA256),'TRACKED_MAILBOX_COMMAND');
    const heldBytes=read(path.join(root,operationId+'.held.json'),2*1024*1024);
    require(digest(heldBytes) === heldReceiptSHA256,'TRACKED_MAILBOX_HELD_CHANGED');
    const held=JSON.parse(heldBytes);
    require(held.phase === 'held' && held.operationId === operationId && held.requestSHA256 === requestSHA256
      && held.destination?.leaf === row.selection.ownerId && path.relative(held.destination.parent,stage) === ''
      && held.files.length === row.files.length,'TRACKED_MAILBOX_HELD_SCOPE');
    const archive=path.join(downloads,row.selection.fileName);
    verifyArchive(archive,row);
    require(path.dirname(archive) === downloads && fileDigest(archive,row.selection.size) === row.archiveSHA256,
      'TRACKED_MAILBOX_ARCHIVE_CHANGED');
    verifyHost();
    verifyPayload(stage,row.selection,row.files,held);
    verifyArchive(archive,row);
    require(Date.now() < deadline && readback(row.selection).status === 'absent','TRACKED_MAILBOX_NOT_FRESH');
    publish(path.join(root,operationId+'.dispatch-intent.json'),command);
    const receipt=register(row.selection,{operationId,requestSHA256,heldReceiptSHA256});
    require(readback(row.selection).status === 'registered-disabled' && receipt.disabled === true
      && receipt.archiveMarkerMatched === true && receipt.protectedStateUnchanged === true,
    'TRACKED_MAILBOX_REGISTRATION_UNCERTAIN');
    const result=path.join(root,operationId+'.renderer.json');
    publish(result,receipt);
    seal(result);
    results.push(receipt);
  }
  return results;
}
