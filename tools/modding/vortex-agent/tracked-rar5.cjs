'use strict';
const {createHash}=require('node:crypto');
const {crc32}=require('node:zlib');
const {LIMITS,relativePayloadPath,trackedLayout}=require('./own-zip.cjs');

const need=(ok,code)=>{if(!ok)throw Error('TRACKED_RAR5_'+code);};
const hash=(data,algo='sha256')=>createHash(algo).update(data).digest('hex');
const magic=Buffer.from('526172211a070100','hex');

// The ordinary headers are authoritative. Never trust a listing alone to
// identify a filename, a regular file, a stream boundary or the end of data.
class Cursor {
  constructor(bytes){this.bytes=bytes;this.offset=0;}
  get remaining(){return this.bytes.length-this.offset;}
  take(size){
    need(size>=0 && size<=this.remaining,'TRUNCATED');
    this.offset+=size;
    return this.bytes.subarray(this.offset-size,this.offset);
  }
  u32(){return this.take(4).readUInt32LE();}
  vint(width=5){
    let value=0;
    for(let i=0;i<width;i++){
      const b=this.take(1)[0];
      value+=(b&127)*128**i;
      if(b<128)return value;
    }
    throw Error('TRACKED_RAR5_INTEGER_LIMIT');
  }
  checked(){
    const expected=this.u32(),start=this.offset;
    const body=this.take(this.vint(3));
    need(crc32(this.bytes.subarray(start,this.offset))===expected,'HEADER_CRC');
    return new Cursor(body);
  }
  end(){need(this.remaining===0,'UNSUPPORTED_FIELDS');}
}

function locator(extra){
  if(!extra.remaining)return undefined;
  const entry=new Cursor(extra.take(extra.vint()));
  need(entry.vint()===1 && entry.vint()===1,'UNSUPPORTED_LOCATOR');
  const offset=entry.vint();
  entry.end();
  extra.end();
  return offset;
}

function checkExtra(extra){
  if(!extra.remaining)return;
  // Only the ordinary timestamp record. Reject redirections (including
  // copies), encrypted entries, alternate names, versions and owner fields.
  const entry=new Cursor(extra.take(extra.vint()));
  need(entry.vint()===3,'UNSUPPORTED_EXTRA');
  const flags=entry.vint();
  need(flags<=15 && (flags&14)!==0,'UNSUPPORTED_TIME');
  for(const time of [2,4,8]) if(flags&time)entry.take(flags&1?4:8);
  entry.end();
  extra.end();
}

function checkQuickOpen(start,data,headers){
  const copy=new Cursor(data);
  const seen=new Set();
  while(copy.remaining){
    const row=copy.checked();
    need(row.vint()===0,'QUICK_OPEN');
    const key=start-row.vint(), original=headers.get(key);
    need(original && !seen.has(key) && original.equals(row.take(row.vint())),'QUICK_OPEN');
    row.end();
    seen.add(key);
  }
  need(seen.size>0,'QUICK_OPEN');
}

function member(fields,packed){
  const flags=fields.vint(),size=fields.vint(),attr=fields.vint();
  need(flags<=7 && size<=LIMITS.entryBytes,'FILE_FLAGS_OR_SIZE');
  const dir=!!(flags&1);
  if(flags&2)fields.take(4);
  const crc=flags&4?fields.u32():undefined;
  const compression=fields.vint(),host=fields.vint();
  const method=(compression>>7)&7;
  need(compression<10*1024 && !(compression&127) && method<=5,'UNSUPPORTED_COMPRESSION');
  need((host===0 && (dir?[16,48]:[0,32]).includes(attr))
    || (host===1 && attr<=0xffff && (attr&0xfe00)===(dir?0x4000:0x8000)),'UNSUPPORTED_ATTRIBUTES');
  const name=fields.take(fields.vint()).toString('latin1');
  fields.end();
  need(name.length<=512 && !name.endsWith('/') && name.split('/').length<=32
    && !name.split('/').some(part=>/^ |^__folder_managed_by_vortex$/i.test(part)),'UNSAFE_NAME');
  relativePayloadPath(name);
  if(dir)need(!size && !packed.length && !method && !crc,'DIRECTORY_DATA');
  else {
    need(crc!==undefined && (method?packed.length>0:packed.length===size),'MEMBER_BOUNDS');
    if(!method)need(crc32(packed)===crc,'MEMBER_CRC');
  }
  return {path:name,dir,bytes:size,method,crc32:crc?.toString(16).padStart(8,'0')};
}

function inspectRar5Index(bytes,{includeRecordOrder=false}={}){
  need(Buffer.isBuffer(bytes) && bytes.length<=LIMITS.archiveBytes && bytes.subarray(0,8).equals(magic),'SIGNATURE_OR_SIZE');
  const input=new Cursor(bytes),headers=new Map(),names=new Map(),seen=new Set(),dirs=new Set(),entries=[];
  // Keep the resident index and its receipt shape unchanged. The update
  // handoff also checks where directory records occur between files.
  const explicitDirs=[],recordOrder=includeRecordOrder===true?[]:undefined;
  let total=0,quick,ended=false;
  input.take(magic.length);
  while(input.remaining){
    const start=input.offset,head=input.checked(),header=bytes.subarray(start,input.offset);
    const type=head.vint(),flags=head.vint();
    need(flags<=7 && (start===8?type===1:type!==1),'HEADER_FLAGS');
    const extraLength=flags&1?head.vint():0;
    const packed=input.take(flags&2?head.vint():0);
    const fields=new Cursor(head.take(head.remaining-extraLength)),extra=new Cursor(head.take(extraLength));
    if(type===1){
      need(!(flags&2) && fields.vint()===0,'MULTIPART_OR_SOLID');
      quick=locator(extra);
    }else if(type===2){
      need((flags&2) && headers.size<2048 && (quick===undefined || start<quick+8),'ENTRY_LIMIT_OR_ORDER');
      const entry=member(fields,packed);
      checkExtra(extra);
      headers.set(start,header);
      const key=entry.path.toLowerCase(),parts=entry.path.split('/');
      need(!seen.has(key),'PATH_COLLISION');
      seen.add(key);
      recordOrder?.push(entry.path);
      for(let i=1;i<=parts.length;i++){
        const prefix=parts.slice(0,i).join('/'),fold=prefix.toLowerCase();
        need(!names.has(fold) || names.get(fold)===prefix,'PATH_COLLISION');
        names.set(fold,prefix);
        if(i<parts.length || entry.dir)dirs.add(prefix);
      }
      if(entry.dir)explicitDirs.push(entry.path);
      else{
        total+=entry.bytes;
        need(total<=LIMITS.totalBytes,'SIZE_LIMIT');
        if(!entry.method){
          entry.sha256=hash(packed);
          entry.md5=hash(packed,'md5');
        }
        entries.push(entry);
      }
    }else if(type===3){
      need(start===8+quick && flags===6 && fields.vint()===0 && fields.vint()===packed.length
        && fields.vint()===0 && fields.vint()===0 && fields.vint()===0
        && fields.take(fields.vint()).equals(Buffer.from('QO')),'UNSUPPORTED_SERVICE');
      checkQuickOpen(start,packed,headers);
      quick=null;
    }else{
      need(type===5 && !(flags&3) && fields.vint()===0 && !input.remaining && !Number.isInteger(quick),'END_REQUIRED');
      ended=true;
    }
    fields.end();
    extra.end();
  }
  need(ended && entries.length,'END_OR_MEMBERS_MISSING');
  need(!entries.some(entry=>dirs.has(entry.path)),'PATH_COLLISION');
  return {bytes:bytes.length,sha256:hash(bytes),md5:hash(bytes,'md5'),expectedUncompressedBytes:total,
    payloadFiles:entries.length,payloadDirectories:[...dirs],entries,explicitDirs,...(recordOrder?{recordOrder}:{})};
}

async function rar5Layout(source,index,signal){
  // Require the same Windows decoder and independent listing even for
  // stored members. This also covers mixed stored/compressed archives.
  const {entries,explicitDirs,...proof}=index;
  const files=await require('./tracked-native-payload.mjs').proveIndexedRar5(source,index,signal);
  const payload=Object.create(null),payloadSizes=Object.create(null);
  for(const file of files){
    payload[file.path]=file.sha256;
    payloadSizes[file.path]=file.bytes;
  }
  return trackedLayout({...proof,payload,payloadSizes,crcVerified:true},files);
}

module.exports={inspectRar5Index,rar5Layout};
