import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';

const exec = promisify(execFile);
const stock = 'C:/Program Files/Vortex/resources/app.asar.unpacked/node_modules/7z-bin/win32';
const binaryPins = Object.freeze({
  '7z.exe': '417b71232deb91a595f38e7044a366286440e6dac588828bc4d0286882ac5096',
  '7z.dll': 'bbd705e3b58ca7677c1e9e67473f166a6712da034dcb567d571fbb67507a443f',
});
const formats = new Map([
  ['zip', {type: 'zip', extension: '.zip', magic: '504b0304'}],
  ['7z', {type: '7z', extension: '.7z', magic: '377abcaf271c'}],
  ['rar4', {type: 'Rar', extension: '.rar', magic: '526172211a0700'}],
  ['rar5', {type: 'Rar5', extension: '.rar', magic: '526172211a070100'}],
]);
const limits = Object.freeze({archive: 4 * 1024 ** 3, unpacked: 8 * 1024 ** 3, entries: 2048,
  listing: 4 * 1024 ** 2, milliseconds: 120000});
const hash = data => createHash('sha256').update(data).digest('hex');
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const require = (condition, code) => { if (!condition) throw Error(code); };
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9Â¹Â²Â³]|lpt[1-9Â¹Â²Â³]) *(?:\.|$)/i;
const stamp = stat => [stat.dev,stat.ino,stat.nlink,stat.size,stat.birthtimeNs,stat.mtimeNs,stat.ctimeNs].join(':');
const bytes = (value, limit) => {
  require(typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)
    && Number.isSafeInteger(Number(value)) && Number(value) <= limit, 'TRACKED_PAYLOAD_SIZE_REFUSED');
  return Number(value);
};
function relative(name) {
  require(typeof name === 'string' && name.length <= 512 && !/[:*?"<>|~\x00-\x1f\x7f-\uffff]/.test(name),
    'TRACKED_PAYLOAD_PATH_REFUSED');
  const clean = name.replaceAll('\\', '/');
  const parts = clean.split('/');
  require(parts.length <= 32 && parts.every(part =>
    part.length > 0 && part.length <= 255 && !/^[ ]|[. ]$/.test(part) && !reserved.test(part)),
  'TRACKED_PAYLOAD_PATH_REFUSED');
  require(!parts.some(part => ['fomod','__folder_managed_by_vortex'].includes(part.toLowerCase()))
    && !/(?:^|\/)vortex_override_instructions\.json$/i.test(clean), 'TRACKED_PAYLOAD_INSTALLER_REFUSED');
  return clean;
}
function properties(block) {
  const values = new Map();
  for (const line of block.split('\n')) {
    if (!line) continue;
    const match = /^([A-Za-z][A-Za-z0-9 ]*) = (.*)$/.exec(line);
    require(match && !values.has(match[1]), 'TRACKED_PAYLOAD_LISTING_INVALID');
    values.set(match[1], match[2]);
  }
  return values;
}
const fileFields = new Set(['Path','Folder','Size','Packed Size','Modified','Created','Accessed',
  'Attributes','Encrypted','Comment','CRC','Method','Characteristics','Host OS','Version',
  'Volume Index','Offset','Block','Solid','Commented','Split Before','Split After',
  'Alternate Stream','Symbolic Link','Hard Link','Copy Link','Checksum','NT Security']);

export function parseTrackedPayloadListing(text, format, size, reviewed) {
  return inspectListing(text,format,size,reviewed,false);
}

// 7z can report empty attributes for an unknown host. Only interpret them
// on the reviewed hosts. Unix links and special mode bits are not files
// in this route, even when the entry has a matching payload digest.
function reviewedEntry212(row,format,fatZipEntry) {
  const host=row.get('Host OS'),attrs=row.get('Attributes'),folder=row.get('Folder');
  if(!['+','-'].includes(folder) || attrs===undefined)return false;
  if(host==='Unix')return folder==='+' ? /^D d[rwx-]{9}$/.test(attrs) : /^ -[rwx-]{9}$/.test(attrs);
  if(format==='rar5'?host!=='Windows':!['FAT','NTFS'].includes(host))return false;
  if(fatZipEntry)return true;
  if(folder==='+')return attrs==='D' || attrs==='DA';
  return attrs==='' || attrs==='A' || (host==='FAT' && [' 81A40000','A 81A40000'].includes(attrs));
}

function inspectListing(text, format, size, reviewed, indexedRar, {review212=false,recordOrder}={}) {
  const contract = formats.get(format);
  require(contract && typeof text === 'string' && Buffer.byteLength(text) <= limits.listing,
    'TRACKED_PAYLOAD_LISTING_INVALID');
  const listing = text.replaceAll('\r\n', '\n');
  const sections = listing.split('\n----------\n');
  const headers = sections[0].split('\n--\n');
  require(sections.length === 2 && headers.length === 2, 'TRACKED_PAYLOAD_LISTING_INVALID');
  const archive = properties(headers[1]);
  require(archive.get('Type') === contract.type && bytes(archive.get('Physical Size'),limits.archive) === size
    && (archive.get('Offset') ?? '0') === '0' && (archive.get('Tail Size') ?? '0') === '0'
    && (archive.get('Volumes') ?? '1') === '1' && (archive.get('Multivolume') ?? '-') === '-'
    && (archive.get('Encrypted') ?? '-') === '-', 'TRACKED_PAYLOAD_CONTAINER_REFUSED');
  const records = sections[1].replace(/\n+$/,'').split('\n\n');
  require(records.length > 0 && records.length <= limits.entries, 'TRACKED_PAYLOAD_ENTRY_LIMIT');
  if(review212 && indexedRar)require(Array.isArray(recordOrder) && recordOrder.length===records.length,
    'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
  const seen = new Map(), parents = new Map(), requiredDirectories = new Set(), files = [], directories = [];
  let total = 0;
  for (const block of records) {
    const row = properties(block);
    require([...row.keys()].every(key => fileFields.has(key))
      && (row.get('Split Before') ?? '-') === '-' && (row.get('Split After') ?? '-') === '-'
      && ['', '0'].includes(row.get('Volume Index') ?? '') && row.get('Encrypted') === '-'
      && (row.get('Alternate Stream') ?? '-') === '-'
      && ['Symbolic Link','Hard Link','Copy Link','NT Security'].every(key => (row.get(key) ?? '') === ''),
    'TRACKED_PAYLOAD_ENTRY_REFUSED');
    const name = relative(row.get('Path'));
    if(recordOrder)require(recordOrder[seen.size]===name,'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
    const folder = row.get('Folder');
    const attributes = row.get('Attributes') ?? '';
    const attr = /^([ADHRS_]*)?(?: ([d-][rwxstST-]{9}))?$/.exec(attributes);
    // The pinned ZIP decoder reports these exact labels for ordinary FAT records
    // with permission bits or archive + not-content-indexed (0x2020, AI).
    const fatZipFile = folder === '-' && (attributes === 'AI' || attributes === 'XU 81A40000'
      || attributes === ' 01800000' || attributes === ' 01A40000');
    const fatZipDirectory = folder === '+' && attributes === 'DvXPUM 41A40000';
    const fatZipEntry = format === 'zip' && row.get('Host OS') === 'FAT' && (fatZipFile || fatZipDirectory);
    require(review212 ? reviewedEntry212(row,format,fatZipEntry)
      : (attr || fatZipEntry) && [undefined, '+', '-'].includes(folder), 'TRACKED_PAYLOAD_ENTRY_REFUSED');
    const directory = attr?.[1]?.includes('D') === true || attr?.[2]?.startsWith('d') === true || folder === '+';
    require(folder !== '-' || !directory, 'TRACKED_PAYLOAD_ENTRY_REFUSED');
    const key = name.toLowerCase();
    require(!seen.has(key), 'TRACKED_PAYLOAD_PATH_COLLISION');
    seen.set(key, directory);
    const parts = name.split('/');
    for (let count = 1; count <= parts.length; count++) {
      const prefix = parts.slice(0,count).join('/'), normalized = prefix.toLowerCase();
      require(!parents.has(normalized) || parents.get(normalized) === prefix, 'TRACKED_PAYLOAD_PATH_COLLISION');
      parents.set(normalized,prefix);
      if (count < parts.length) requiredDirectories.add(normalized);
    }
    const size = bytes(row.get('Size'),limits.unpacked);
    if (directory) {
      require(size === 0, 'TRACKED_PAYLOAD_ENTRY_REFUSED');
      directories.push(name);
      continue;
    }
    total += size;
    const listedCrc = row.get('CRC') || (size === 0 ? '00000000' : '');
    const hasNativeChecksum = format === 'rar5' && /^[a-f0-9]{64}$/i.test(row.get('Checksum') ?? '');
    const crc = /^[a-f0-9]{8}$/i.test(listedCrc) ? listedCrc.toLowerCase() : null;
    const expected = reviewed.get(name);
    require(total <= limits.unpacked && (crc !== null || listedCrc === '' && hasNativeChecksum)
      && expected?.bytes === size && (indexedRar ? crc!==null && crc===expected.crc32 : isHash(expected.sha256)),
      'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
    files.push({path:name,bytes:size,sha256:expected.sha256,crc32:crc});
  }
  for (const [key,isDirectory] of seen) {
    if (!isDirectory) require(!requiredDirectories.has(key), 'TRACKED_PAYLOAD_PATH_COLLISION');
    else if (review212) require(requiredDirectories.has(key), 'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
  }
  require(files.length > 0 && files.length === reviewed.size, 'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
  return indexedRar ? {files,total,directories} : {files,total};
}

async function ordinary(file) {
  const actual = await fs.realpath(file);
  const info = await fs.lstat(file,{bigint:true});
  require(path.relative(file,actual) === '' && info.isFile() && info.nlink === 1n && info.ino > 0n,
    'TRACKED_PAYLOAD_FILE_UNVERIFIED');
  return info;
}

// 2.12 re-signed the same 26.00 image. RAR5 is restricted to the reviewed original.
const decoder212 = '9a664d93966c888be7d4a3d585e9d71aee98afa70796188a6f4ee2d4457693a9';
const jingujiSHA='41b0992ee6934c044ad66738121b864992a031dd75fe4f5077be4ce24125c135';

export function admittedTrackedDecoder(format, exeSHA256, dllSHA256, archiveSHA256) {
  return dllSHA256 === binaryPins['7z.dll'] && formats.has(format)
    && (exeSHA256 === binaryPins['7z.exe'] || (exeSHA256 === decoder212
      && (format === 'zip' || (format === 'rar5' && archiveSHA256 === jingujiSHA))));
}

// Windows can briefly retain the decoder and payload after the child exits.
// Remember only files we created, check identity again before a bounded retry,
// and never let cleanup mask the original validation or custody failure.
const identity=stat=>[stat.dev,stat.ino,stat.birthtimeNs].join(':');
async function decoderWorkspace() {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'vortex-tracked-payload-'));
  const directory=await fs.lstat(cwd,{bigint:true});
  const owned=new Map();
  async function checkDirectory(){
    const now=await fs.lstat(cwd,{bigint:true});
    require(now.isDirectory() && now.ino>0n && identity(now)===identity(directory)
      && path.relative(cwd,await fs.realpath(cwd))==='','TRACKED_PAYLOAD_WORKSPACE_CHANGED');
  }
  async function create(file){
    require(path.dirname(file)===cwd,'TRACKED_PAYLOAD_WORKSPACE_CHANGED');
    await checkDirectory();
    const handle=await fs.open(file,'wx');
    try {
      const info=await handle.stat({bigint:true});
      require(info.isFile() && info.ino>0n && info.nlink===1n,'TRACKED_PAYLOAD_WORKSPACE_CHANGED');
      owned.set(file,identity(info));
      return handle;
    } catch (error) {await handle.close();throw error;}
  }
  async function remove(file){
    for(const wait of [0,30,100,250]){
      if(wait)await delay(wait);
      try {
        await checkDirectory();
        if(file===cwd)await fs.rmdir(cwd);
        else {
          require(identity(await ordinary(file))===owned.get(file),'TRACKED_PAYLOAD_WORKSPACE_CHANGED');
          await fs.unlink(file);
        }
        return true;
      } catch(error) {
        if(error.code==='ENOENT'){
          // A custody consumer may have moved a member. Loss of the whole
          // workspace is never evidence that our private copy was removed.
          if(file===cwd || !path.basename(file).startsWith('member-'))return false;
          try {await checkDirectory();return true;} catch {return false;}
        }
        if(!['EBUSY','EPERM'].includes(error.code))return false;
      }
    }
    return false;
  }
  async function dispose(handle){
    let clean=true;
    try{await handle?.close();}catch{clean=false;}
    for(const file of owned.keys())if(!await remove(file))clean=false;
    return await remove(cwd) && clean;
  }
  return {cwd,create,dispose};
}

async function prepareDecoder(workspace, format, archiveSHA256, indexedRar) {
  const {cwd}=workspace;
  require(process.platform === 'win32' && process.arch === 'x64', 'TRACKED_PAYLOAD_DECODER_UNAVAILABLE');
  const files = [];
  for (const name of Object.keys(binaryPins)) {
    const source = path.resolve(stock,name), target = path.join(cwd,name);
    const before = await ordinary(source);
    require(before.size <= 16n * 1024n ** 2n, 'TRACKED_PAYLOAD_DECODER_CHANGED');
    const data = await fs.readFile(source);
    const digest = hash(data);
    const exe=name==='7z.exe'?digest:files[0].digest;
    const dll=name==='7z.exe'?binaryPins['7z.dll']:digest;
    const admitted=indexedRar ? format==='rar5' && exe===decoder212 && dll===binaryPins['7z.dll']
      : admittedTrackedDecoder(format,exe,dll,archiveSHA256);
    require(admitted && stamp(await ordinary(source)) === stamp(before),
      'TRACKED_PAYLOAD_DECODER_CHANGED');
    const handle=await workspace.create(target);
    try {await handle.writeFile(data);} finally {await handle.close();}
    files.push({target,digest,stamp:stamp(await ordinary(target))});
  }
  const verify = async () => {
    for (const file of files) {
      require(stamp(await ordinary(file.target)) === file.stamp
        && hash(await fs.readFile(file.target)) === file.digest
        && stamp(await ordinary(file.target)) === file.stamp, 'TRACKED_PAYLOAD_DECODER_CHANGED');
    }
  };
  return {exe:files[0].target,decoderSHA256:files[0].digest,verify};
}

async function copyOriginal(source, target, expected, format, signal, workspace, capture) {
  signal?.throwIfAborted();
  const info = await ordinary(source);
  require(info.size === BigInt(expected.bytes), 'TRACKED_PAYLOAD_ORIGINAL_CHANGED');
  const input = await fs.open(source,'r');
  try {
    require(stamp(await input.stat({bigint:true})) === stamp(info), 'TRACKED_PAYLOAD_ORIGINAL_CHANGED');
    const magic = Buffer.from(format.magic,'hex'), header = Buffer.alloc(magic.length);
    const {bytesRead} = await input.read(header,0,header.length,0);
    require(bytesRead === header.length && header.equals(magic), 'TRACKED_PAYLOAD_CONTAINER_REFUSED');
    signal?.throwIfAborted();
    const output = await workspace.create(target);
    const digest = createHash('sha256');
    let copied = 0;
    try {
      for await (const chunk of input.createReadStream({start:0,end:expected.bytes-1,autoClose:false})) {
        signal?.throwIfAborted();
        digest.update(chunk);
        if(capture)chunk.copy(capture,copied);
        const result = await output.write(chunk);
        signal?.throwIfAborted();
        require(result.bytesWritten === chunk.length, 'TRACKED_PAYLOAD_PRIVATE_COPY_FAILED');
        copied += result.bytesWritten;
      }
    } finally { await output.close(); }
    require(copied === expected.bytes && digest.digest('hex') === expected.sha256
      && stamp(await input.stat({bigint:true})) === stamp(info)
      && stamp(await ordinary(source)) === stamp(info), 'TRACKED_PAYLOAD_ORIGINAL_CHANGED');
    return stamp(info);
  } finally { await input.close(); }
}

// Stop just this private child. Keep awaiting its normal close before
// removing the copied executable and archive on Windows.
function watchCancellation(child,signal) {
  if (!signal) return;
  const stop=()=>child.kill();
  if (signal.aborted) stop();
  else {
    signal.addEventListener('abort',stop,{once:true});
    child.once('close',()=>signal.removeEventListener('abort',stop));
  }
}

async function verifyStream(exe, archive, cwd, files, sink, signal, indexedRar) {
  const proc = spawn(exe,['x','-so','-bd','-bb0','-sccUTF-8','-pNexusTrackedPayloadNoPassword','--',archive],
    {cwd,windowsHide:true,stdio:['ignore','pipe','ignore']});
  const exit = new Promise(resolve => {
    let failed=false;
    proc.on('error', () => { failed=true; });
    proc.once('close', (code,signal) => resolve(!failed && code === 0 && signal === null));
  });
  watchCancellation(proc,signal);
  const timer = setTimeout(() => proc.kill(),limits.milliseconds);
  let index = 0, current, remaining = 0, checksum = 0, digest, md5;
  function advance() {
    current = files[index++];
    if (current) {
      remaining = current.bytes;
      checksum = 0;
      digest = createHash('sha256');
      if(indexedRar)md5=createHash('md5');
    }
  }
  async function finish() {
    const sha256=digest.digest('hex');
    if(indexedRar){
      require(current.crc32!==null && (current.sha256===undefined || current.sha256===sha256),
        'TRACKED_PAYLOAD_MEMBER_BYTES_MISMATCH');
      current.sha256=sha256;
      current.md5=md5.digest('hex');
    }
    require(sha256 === current.sha256
      && (current.crc32 === null || checksum.toString(16).padStart(8,'0') === current.crc32),
      'TRACKED_PAYLOAD_MEMBER_BYTES_MISMATCH');
    await sink?.finish(current);
    advance();
  }
  advance();
  try {
    for await (const stdout of proc.stdout) {
      for (let offset=0;offset<stdout.length;) {
        require(current,'TRACKED_PAYLOAD_STREAM_LENGTH_MISMATCH');
        const count=Math.min(remaining,stdout.length-offset), chunk=stdout.subarray(offset,offset+count);
        digest.update(chunk);
        md5?.update(chunk);
        checksum=crc32(chunk,checksum);
        await sink?.write(current,chunk);
        remaining-=count;
        offset+=count;
        if (remaining === 0) await finish();
      }
    }
    while (current && remaining === 0) {
      await sink?.write(current,Buffer.alloc(0));
      await finish();
    }
    require(await exit && current === undefined,'TRACKED_PAYLOAD_NATIVE_DECODER_FAILED');
  } finally {
    clearTimeout(timer);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await exit;
  }
}

async function inspectPayload(source, expected, reviewedEntries, options={}) {
  const {consume,inputLoader=false,requiredDecoder,signal,review212=false}=options;
  let {indexDirs}=options,recordOrder;
  if(indexDirs!==undefined)require(!consume && !inputLoader && expected.format==='rar5' && requiredDecoder===decoder212,
    'TRACKED_PAYLOAD_INVALID_INPUT');
  signal?.throwIfAborted();
  const format=formats.get(expected?.format);
  require(format && typeof source === 'string' && path.isAbsolute(source)
    && path.extname(source).toLowerCase() === format.extension && Number.isSafeInteger(expected.bytes)
    && expected.bytes > 0 && expected.bytes <= limits.archive && isHash(expected.sha256),
  'TRACKED_PAYLOAD_INVALID_INPUT');
  require(Array.isArray(reviewedEntries) && reviewedEntries.length > 0 && reviewedEntries.length <= limits.entries,
    'TRACKED_PAYLOAD_INVALID_INPUT');
  const reviewed=new Map();
  for (const entry of reviewedEntries) {
    const name=relative(entry?.path);
    require(name === entry.path && !reviewed.has(name) && Number.isSafeInteger(entry.bytes)
      && entry.bytes >= 0 && entry.bytes <= limits.unpacked
      && (indexDirs!==undefined ? /^[a-f0-9]{8}$/.test(entry.crc32) : isHash(entry.sha256)),'TRACKED_PAYLOAD_INVALID_INPUT');
    reviewed.set(name,{bytes:entry.bytes,sha256:entry.sha256,crc32:entry.crc32});
  }
  require(process.platform === 'win32' && process.arch === 'x64', 'TRACKED_PAYLOAD_DECODER_UNAVAILABLE');
  const workspace=await decoderWorkspace(),{cwd}=workspace;
  const archive=path.join(cwd,'original'+format.extension);
  const memberFiles=[];
  let output,failed=false;
  try {
    // Index the same bounded stream that was hashed and copied to the private
    // decoder. A caller-supplied index is only valid on the read-only path.
    const raw=review212 && expected.format==='rar5' ? Buffer.allocUnsafe(expected.bytes) : undefined;
    const originalStamp=await copyOriginal(source,archive,expected,format,signal,workspace,raw);
    signal?.throwIfAborted();
    const copyStamp=stamp(await ordinary(archive));
    if(raw){
      const {inspectRar5Index}=await import('./tracked-rar5.cjs');
      signal?.throwIfAborted();
      const index=inspectRar5Index(raw,{includeRecordOrder:true});
      require(index.sha256===expected.sha256 && index.entries.length===reviewed.size,
        'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
      for(const entry of index.entries){
        const pin=reviewed.get(entry.path);
        require(pin && pin.bytes===entry.bytes && (entry.sha256===undefined || pin.sha256===entry.sha256),
          'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
        pin.crc32=entry.crc32;
      }
      reviewedEntries=index.entries;
      indexDirs=index.explicitDirs;
      recordOrder=index.recordOrder;
    }
    const indexedRar=indexDirs!==undefined;
    const {exe,verify,decoderSHA256}=await prepareDecoder(workspace,expected.format,expected.sha256,indexedRar);
    require(requiredDecoder===undefined || decoderSHA256===requiredDecoder,'TRACKED_PAYLOAD_DECODER_CHANGED');
    await verify();
    signal?.throwIfAborted();
    const listing=exec(exe,['l','-slt','-sccUTF-8','-bd','-pNexusTrackedPayloadNoPassword','--',archive],
      {cwd,windowsHide:true,maxBuffer:limits.listing,timeout:limits.milliseconds,encoding:'buffer'});
    const closed=new Promise(resolve=>listing.child.once('close',resolve));
    watchCancellation(listing.child,signal);
    const {stdout,stderr}=await listing.finally(()=>closed).catch(()=>{
      signal?.throwIfAborted();
      throw Error('TRACKED_PAYLOAD_NATIVE_LIST_FAILED');
    });
    signal?.throwIfAborted();
    require(stderr.length === 0,'TRACKED_PAYLOAD_NATIVE_DECODER_FAILED');
    const manifest=inspectListing(new TextDecoder('utf-8',{fatal:true}).decode(stdout),
      expected.format,expected.bytes,reviewed,indexedRar,{review212,recordOrder});
    if(indexedRar)require(manifest.files.every((row,i)=>row.path===reviewedEntries[i].path)
      && manifest.directories.length===indexDirs.length && manifest.directories.every((name,i)=>name===indexDirs[i]),
      'TRACKED_PAYLOAD_MANIFEST_MISMATCH');
    if (consume) require(manifest.total <= 256 * 1024 ** 2, 'TRACKED_PAYLOAD_TRANSFER_LIMIT');
    const sink=consume && {
      async write(member,chunk) {
        if(inputLoader && cacheMembers.some(f=>f.path===member.path))return;
        if (!output) {
          const sourceRelative='member-'+String(memberFiles.length).padStart(4,'0');
          output=await workspace.create(path.join(cwd,sourceRelative));
          memberFiles.push({...member,sourceRelative});
        }
        if (chunk.length > 0) {
          const result=await output.write(chunk);
          require(result.bytesWritten === chunk.length,'TRACKED_PAYLOAD_PRIVATE_COPY_FAILED');
        }
      },
      async finish(member) {
        if(inputLoader && cacheMembers.some(f=>f.path===member.path))return;
        await output.sync();
        await output.close();
        output=undefined;
      },
    };
    await verify();
    signal?.throwIfAborted();
    try { await verifyStream(exe,archive,cwd,manifest.files,sink,signal,indexedRar); }
    catch (error) { signal?.throwIfAborted(); throw error; }
    signal?.throwIfAborted();
    await verify();
    require(stamp(await ordinary(source)) === originalStamp && stamp(await ordinary(archive)) === copyStamp,
      'TRACKED_PAYLOAD_ORIGINAL_CHANGED');
    const proof={archiveSHA256:expected.sha256,format:expected.format,archivePayloadVerified:true,
      decoderSHA256,total:manifest.total,
      files:manifest.files.sort((left,right)=>left.path < right.path ? -1 : Number(left.path > right.path)),
      memberNamesSource:'stock-decoder-projection',nativeInstallVerified:false};
    if (consume) return await consume({proof,sourceRoot:cwd,files:memberFiles});
    return proof;
  } catch(error) {
    failed=true;
    throw error;
  } finally {
    const clean=await workspace.dispose(output);
    if(!failed && !clean)throw Error('TRACKED_PAYLOAD_CLEANUP_UNVERIFIED');
  }
}

// The resident install route has its own complete raw-header index and checks
// every CRC against both that index and the stock decoder. No member custody
// or renderer registration is authorized by this read. Legacy approvals below
// continue to require their independent per-file SHA-256 pins.
export async function proveIndexedRar5(source,index,signal) {
  require(index?.bytes<=64*1024**2 && Array.isArray(index.entries) && Array.isArray(index.explicitDirs)
    && index.entries.every(row=>row.bytes<=64*1024**2)
    && index.entries.reduce((n,row)=>n+row.bytes,0)<=256*1024**2,'TRACKED_PAYLOAD_INVALID_INPUT');
  const expected={format:'rar5',bytes:index.bytes,sha256:index.sha256};
  const proof=await inspectPayload(source,expected,index.entries,{
    requiredDecoder:decoder212,signal,indexDirs:index.explicitDirs,
  });
  return proof.files;
}

/** Prove reviewed archive members through the pinned decoder. */
export function proveTrackedNativePayload(source, expected, reviewedEntries) {
  return inspectPayload(source,expected,reviewedEntries);
}

// Route reviews target only 2.12 and must reject the legacy binary before execution.
export function proveTrackedPayload212(source,expected,files,signal) {
  expected={format:expected?.format,bytes:expected?.bytes,sha256:expected?.sha256};
  require(expected?.format==='zip' || (expected?.format==='rar5' && expected.sha256===jingujiSHA),
    'TRACKED_PAYLOAD_INVALID_INPUT');
  return inspectPayload(source,expected,files,{requiredDecoder:decoder212,signal}).then(proof=>{
    signal?.throwIfAborted();
    return proof;
  });
}

/** Internal custody handoff. The consumer must independently acquire and verify the source files. */
export function withTrackedNativePayload(source, expected, reviewedEntries, consume) {
  require(typeof consume === 'function','TRACKED_PAYLOAD_INVALID_INPUT');
  return inspectPayload(source,expected,reviewedEntries,{consume});
}

// A reviewed update hands off the complete original, including documentation.
// The consumer still has to claim the numbered files and verify their identity.
export async function withReviewedArchive212(source,expected,files,consume,signal) {
  signal?.throwIfAborted();
  require(expected && typeof expected==='object' && !Array.isArray(expected)
    && Object.keys(expected).length===3 && ['format','sha256','bytes'].every(k=>Object.hasOwn(expected,k))
    && typeof consume==='function'
    && Array.isArray(files) && files.length>0 && files.length<=limits.entries,'TRACKED_PAYLOAD_INVALID_INPUT');
  expected={format:expected.format,bytes:expected.bytes,sha256:expected.sha256};
  files=structuredClone(files);
  const limit=64*1024**2;
  require(['zip','rar5'].includes(expected.format) && Number.isSafeInteger(expected.bytes)
    && expected.bytes>0 && expected.bytes<=limit && isHash(expected.sha256),'TRACKED_PAYLOAD_INVALID_INPUT');
  validateReviewedFiles(files);
  require(files.every(file=>file.bytes<=limit),'TRACKED_PAYLOAD_INVALID_INPUT');
  return inspectPayload(source,expected,files,{
    requiredDecoder:decoder212,review212:true,signal,
    consume(payload){
      signal?.throwIfAborted();
      return consume(payload);
    },
  });
}

// Only this reviewed original separates archive verification from custody.
// The two cache files are still decoded, hashed and CRC checked.
const inputLoaderArchive='7a0b1a6288c19ccd01d6bf7cb5c3928964f70e9bc4eae5b978c70011f549ff63';
const cacheMembers=[
  {path:'r6/cache/inputContexts.xml',bytes:122983,sha256:'f2da0221150f3aeba55b29d9d097613f05dbf3f8c92461f83c0fdf98ecb0a085'},
  {path:'r6/cache/inputUserMappings.xml',bytes:102828,sha256:'e5fdf9f77b7b33e4a0bd16fc610467e1d4e9c46d6ef48c107566b6be6a11cc47'},
];
const stageDigest=files=>createHash('sha256')
  .update(JSON.stringify(files.map(f=>[f.path,f.bytes,f.sha256]).sort())).digest('hex');

export function inputLoaderProjection(appVersion,row) {
  const s=row.selection;
  if(row.archiveSHA256!==inputLoaderArchive && String(s.nexusFileId)!=='191443')return false;
  require(appVersion==='2.12.0' && row.format==='zip' && row.archiveSHA256===inputLoaderArchive
    && s.nexusModId===4575 && s.nexusFileId===191443 && s.version==='0.2.7'
    && s.size===500167 && s.md5==='17f5eb5451d944a10bda2e587ad61767'
    && Array.isArray(row.files) && row.files.length===5
    && stageDigest(row.files)==='363103b6351265c45b263e2ce416d265abd1ef0274eb1656c11c4d0b6dfed3f1',
  'TRACKED_INPUT_LOADER_SCOPE');
  return true;
}

function validateReviewedFiles(files){
  require(Array.isArray(files) && files.length>0 && files.length<=limits.entries,'TRACKED_PAYLOAD_INVALID_INPUT');
  const seen=new Map();
  let total=0;
  for(const entry of files){
    const name=relative(entry?.path);
    require(name===entry.path && Object.keys(entry).sort().join(',')==='bytes,path,sha256'
      && Object.keys(entry).length===3 && Number.isSafeInteger(entry.bytes) && entry.bytes>=0
      && isHash(entry.sha256) && name.split('/').every(part=>!/^(?:com|lpt)0 *(?:\.|$)/i.test(part)),
      'TRACKED_PAYLOAD_INVALID_INPUT');
    const parts=name.split('/');
    for(let i=1;i<=parts.length;i++){
      const part=parts.slice(0,i).join('/'),key=part.toLowerCase(),directory=i<parts.length;
      const previous=seen.get(key);
      require(!previous || directory && previous.directory && part===previous.part,'TRACKED_PAYLOAD_PATH_COLLISION');
      seen.set(key,{directory,part});
    }
    total+=entry.bytes;
    require(total<=256*1024**2,'TRACKED_PAYLOAD_TRANSFER_LIMIT');
  }
}

// PAYLOAD includes both game-generated caches. LAUNCH only contains the
// five managed files. Never omit any member from the decoder's input.
export function reviewedOwnerFiles(row,files){
  validateReviewedFiles(files);
  if(row.archiveSHA256!==inputLoaderArchive && String(row.selection.nexusFileId)!=='191443')return files;
  const staged=files.filter(f=>!cacheMembers.some(cache=>cache.path===f.path));
  require(inputLoaderProjection('2.12.0',{...row,files:staged}) && files.length===7
    && cacheMembers.every(c=>files.some(f=>f.path===c.path && f.bytes===c.bytes && f.sha256===c.sha256)),
    'TRACKED_INPUT_LOADER_CACHE');
  return staged;
}

export async function proveTrackedOwnerZip(source,row,signal){
  const {selection,archiveSHA256,format,files}=structuredClone(row);
  require(format==='zip','TRACKED_PAYLOAD_INVALID_INPUT');
  const projected=inputLoaderProjection('2.12.0',{selection,archiveSHA256,format,files});
  const all=projected?[...files,...cacheMembers]:files;
  reviewedOwnerFiles({selection,archiveSHA256,format},all);
  const proof=await proveTrackedPayload212(source,{format,sha256:archiveSHA256,bytes:selection.size},all,signal);
  const record={proof,stagedPaths:files.map(f=>f.path),verifiedOnly:projected?cacheMembers.map(f=>f.path):[]};
  if(projected)verifyInputLoaderReceipt({selection,archiveSHA256,format,files},record);
  return record;
}

export function verifyInputLoaderReceipt(row,{proof,verifiedOnly,stagedPaths}) {
  const members=[...row.files,...cacheMembers];
  require(inputLoaderProjection('2.12.0',row) && proof.archiveSHA256===row.archiveSHA256
    && proof.format==='zip' && proof.archivePayloadVerified===true && proof.nativeInstallVerified===false
    && proof.memberNamesSource==='stock-decoder-projection' && proof.decoderSHA256===decoder212
    && proof.total===members.reduce((total,x)=>total+x.bytes,0)
    && Array.isArray(proof.files) && stageDigest(proof.files)===stageDigest(members)
    && Array.isArray(stagedPaths) && JSON.stringify([...stagedPaths].sort())===JSON.stringify(row.files.map(x=>x.path).sort())
    && JSON.stringify(verifiedOnly)===JSON.stringify(cacheMembers.map(x=>x.path)),'TRACKED_INPUT_LOADER_RECEIPT');
}

export function withTrackedOwnerArchive(source,appVersion,row,consume) {
  const projected=inputLoaderProjection(appVersion,row);
  const expected={bytes:row.selection.size,sha256:row.archiveSHA256,format:row.format};
  if(!projected)return withTrackedNativePayload(source,expected,row.files,consume);
  require(typeof consume==='function','TRACKED_PAYLOAD_INVALID_INPUT');
  const stageSHA256=stageDigest(row.files);
  return inspectPayload(source,expected,[...row.files,...cacheMembers],{
    inputLoader:true,
    consume:async payload=>{
      require(payload.proof.files.length===7 && payload.files.length===5
        && stageDigest(payload.files)===stageSHA256,'TRACKED_INPUT_LOADER_STAGE');
      return consume({...payload,verifiedOnly:cacheMembers.map(f=>f.path)});
    },
  });
}
