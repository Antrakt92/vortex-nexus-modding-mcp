// Point observations for the pre-switch review only. No configuration,
// user-supplied script or filesystem read from the offline CLI.
import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {ownerKey,safeComponent} from './owner-context.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const need=ok=>{if(!ok) throw Error('OWNER_SWITCH_DESTINATION_PROOF');};
const kinds=new Set(['missing','file','directory','blocked','reparse']);

// The deployment join separately requires each two-link entry to correspond
// exactly to a current manifest winner. Never fold case or Unicode here.
export function unlistedDestinations(owners,dormant=[]) {
  const managed=new Set(), candidates=new Set();
  for(const owner of owners) if(!dormant.includes(owner.directory)) for(const row of owner.files) {
    (row.links===2?managed:candidates).add(row.relativePath);
  }
  for(const name of managed) candidates.delete(name);
  return [...candidates].sort();
}

const program=String.raw`
import ctypes as C
import ctypes.wintypes as W
import json, os, stat, sys
from pathlib import Path
if sys.platform != 'win32' or sys.version_info < (3,12):
    raise ValueError('unsupported file identity')
data=json.load(sys.stdin.buffer)
root=Path(data['root'])
attrs=C.WinDLL('kernel32', use_last_error=True).GetFileAttributesW
attrs.argtypes=[W.LPCWSTR]
attrs.restype=W.DWORD

def inspect(name):
    flags=attrs(name)
    if flags==0xffffffff:
        # Only a missing final component under a witnessed directory.
        if C.get_last_error()==2:
            return ('missing',)
        raise ValueError('attribute lookup failed')
    if flags & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return ('reparse',)
    s=os.lstat(name)
    if s.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT or not s.st_ino:
        raise ValueError('changed entry')
    kind='directory' if stat.S_ISDIR(s.st_mode) else 'file' if stat.S_ISREG(s.st_mode) else 'blocked'
    return (kind,s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns,s.st_nlink,flags)

cache={}
def sample(name):
    if name not in cache:
        if len(cache)>=50100:
            raise ValueError('component budget')
        cache[name]=inspect(name)
    return cache[name]

for parent in [*reversed(root.parents),root]:
    row=sample(str(parent))
    if row[0]!='directory':
        raise ValueError('root ancestry')
if str(row[1]&0xffffffff)+':'+str(row[2])!=data['node']:
    raise ValueError('game root changed')
results=[]
for rel in data['paths']:
    current=str(root)
    parts=rel.split('/')
    for depth,part in enumerate(parts,1):
        current=os.path.join(current,part)
        value=sample(current)
        if value[0]!='directory' or depth==len(parts):
            results.append([depth,value[0]])
            break
# Parents were inserted before descendants. Stop on any drift rather than
# traversing through a known-changed directory.
for name,previous in cache.items():
    if inspect(name)!=previous:
        raise ValueError('destination changed')
print(json.dumps([len(cache),results],separators=(',',':')))
`;

function scope({health,manifestSHA256,owners,atUTC},paths) {
  return hash([health,manifestSHA256,atUTC,owners,paths]);
}

function validatePaths(health,paths) {
  need(paths.length<=50000 && paths.every(p=>
    p.isWellFormed() && p.length+health.gamePath.length+1<=4096 &&
    p.split('/').length<=32 && p.split('/').every(part=>safeComponent(part) && !part.includes('~'))));
}

export function probeDestinations(trees,run,pythonSHA256,dormant) {
  const {health,owners}=trees;
  const paths=unlistedDestinations(owners,dormant);
  if(!paths.length) return undefined;
  need(process.platform==='win32');
  validatePaths(health,paths);
  const input=JSON.stringify({root:health.gamePath,node:health.filesystemIds.gamePath,paths});
  need(Buffer.byteLength(input)<=32*1024*1024);
  let result;
  try {
    result=JSON.parse(run(program,input));
  } catch {throw Error('OWNER_SWITCH_DESTINATION_READ');}
  const [components,rows]=result;
  const probe={schema:'owner-destinations/1',scopeSHA256:scope(trees,paths),pythonSHA256,components,rows};
  checkRows(health,paths,probe);
  return probe;
}

export function reviewDestinations(trees,disk,dormant) {
  const paths=unlistedDestinations(trees.owners,dormant), probe=trees.destinationProbe;
  if(probe===undefined) return {count:paths.length,observed:false,occupied:[]};
  validatePaths(trees.health,paths);
  need(probe?.schema==='owner-destinations/1' && paths.length>0 && probe.scopeSHA256===scope(trees,paths));
  const result=checkRows(trees.health,paths,probe);
  // A missing component cannot also be required by another disk witness.
  // Never treat a disappeared deployed directory as a safely vacant target.
  if(disk) {
    const missing=new Set();
    for(const [index,[depth,kind]] of probe.rows.entries()) {
      if(kind==='missing') missing.add(ownerKey(paths[index].split('/').slice(0,depth).join('/')));
    }
    const check=absolute=>{
      const rel=win32.relative(trees.health.gamePath,absolute);
      if(!rel || win32.isAbsolute(rel) || rel==='..' || rel.startsWith('..\\')) return;
      const key=ownerKey(rel.replaceAll('\\','/'));
      for(let i=key.indexOf('/');i>=0;i=key.indexOf('/',i+1)) need(!missing.has(key.slice(0,i)));
      need(!missing.has(key));
    };
    for(const row of disk.records) check(row.game);
    for(const row of disk.settings) check(row.path);
    for(const row of disk.preferenceDiscovery.excludedLogLinks) check(row.path);
    for(const root of disk.preferenceDiscovery.roots) check(root);
    check(win32.join(trees.health.gamePath,'vortex.deployment.json'));
  }
  return result;
}

function checkRows(health,paths,probe) {
  need(typeof probe.pythonSHA256==='string' && /^[a-f0-9]{64}$/.test(probe.pythonSHA256) &&
    Number.isSafeInteger(probe.components) && probe.components>0 && probe.components<=50100 &&
    Array.isArray(probe.rows) && probe.rows.length===paths.length);
  const occupied=[], prefixKinds=new Map();
  const root=win32.resolve(health.gamePath);
  const ancestors=root.slice(win32.parse(root).root.length).split('\\').filter(Boolean).length+1;
  for(const [index,row] of probe.rows.entries()) {
    need(Array.isArray(row) && row.length===2);
    const [depth,kind]=row, parts=paths[index].split('/');
    need(Number.isInteger(depth) && depth>0 && depth<=parts.length && kinds.has(kind)
      && (kind!=='directory' || depth===parts.length));
    let prefix='';
    for(let i=0;i<depth;i++) {
      prefix+=parts[i]+'/';
      const expected=i===depth-1?kind:'directory';
      need(!prefixKinds.has(prefix) || prefixKinds.get(prefix)===expected);
      prefixKinds.set(prefix,expected);
      need(prefixKinds.size+ancestors<=probe.components);
    }
    if(kind!=='missing') occupied.push({index,depth,kind});
  }
  need(prefixKinds.size+ancestors===probe.components);
  return {count:paths.length,observed:true,occupied,components:probe.components};
}
