'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {parseStrictJSON} = require('./strict-json.cjs');
const {LIMITS,relativePayloadPath} = require('./own-zip.cjs');

const manifestLimit = 16 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const node = s => `${s.dev}:${s.ino}`;
const stamp = s => [node(s),s.size,s.nlink,s.mtimeNs,s.ctimeNs].join(':');
const need = (condition, code) => {if (!condition) throw Error('REVIEWED_AFTER_FILES_' + code);};
function bounded(fn) {
  try {return fn();}
  catch (error) {
    if (/^REVIEWED_AFTER_FILES_[A-Z_]+$/.test(error.message)) throw error;
    throw Error('REVIEWED_AFTER_FILES_UNVERIFIED');
  }
}

function parts(value) {
  need(typeof value === 'string' && value.length > 0 && value.length <= 4096,'PATH');
  const list = value.split(/[\\/]/);
  need(list.length <= 32 && list.every(p => p && p.length <= 255 && !/[. ]$/.test(p)
    && !/[\x00-\x1f\x7f<>:"|?*]/.test(p)
    && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(p)), 'PATH');
  return list;
}
function root(value) {
  need(typeof value === 'string' && path.isAbsolute(value), 'ROOT');
  const prefix = path.parse(value).root;
  need(process.platform !== 'win32' || /^[a-z]:[\\/]$/i.test(prefix),'ROOT');
  return path.join(prefix,...parts(value.slice(prefix.length).replace(/[\\/]$/, '')));
}

function snapshot(paths) {
  const parents = new Map();
  const files = paths.map(file => {
    const prefix = path.parse(file).root;
    let dir = prefix;
    for (const component of ['', ...file.slice(prefix.length).split(path.sep).slice(0,-1)]) {
      dir = path.join(dir,component);
      if (parents.has(dir)) continue;
      const s = fs.lstatSync(dir,{bigint:true});
      need(s.isDirectory() && !s.isSymbolicLink() && s.ino > 0n, 'PARENT');
      parents.set(dir,node(s));
    }
    const s = fs.lstatSync(file,{bigint:true});
    need(s.isFile() && !s.isSymbolicLink() && s.ino > 0n && path.relative(file,fs.realpathSync.native(file)) === '', 'REGULAR');
    return s;
  });
  return {files,parents, generationSHA256:hash(JSON.stringify([[...parents],paths,files.map(stamp)]))};
}

// Hash through a pinned descriptor. Never size a read from a new path lookup.
function read(file, sample, limit, retain = false) {
  need(sample.size > 0n && sample.size <= BigInt(limit), 'SIZE');
  const fd = fs.openSync(file,'r');
  try {
    const check = () => need(stamp(fs.fstatSync(fd,{bigint:true})) === stamp(sample),'CHANGED');
    check();
    const length = Number(sample.size), data = Buffer.allocUnsafe(retain ? length : Math.min(length,256*1024));
    const digest = createHash('sha256');
    for (let offset = 0; offset < length;) {
      const start = retain ? offset : 0;
      const n = fs.readSync(fd,data,start,Math.min(length-offset,data.length),offset);
      need(n > 0,'CHANGED');
      digest.update(data.subarray(start,start+n));
      offset += n;
    }
    check();
    return {sha256:digest.digest('hex'),data:retain ? data : undefined};
  } finally {fs.closeSync(fd);}
}

async function prepareAfterFiles(args, prior, owner, target) {
  return bounded(() => {
    const game = root(args.gamePath), stage = root(args.stagingPath);
    const disjoint = rel => path.isAbsolute(rel) || rel.startsWith('..' + path.sep);
    need(args.gameId === 'cyberpunk2077' && disjoint(path.relative(game,stage))
      && disjoint(path.relative(stage,game)), 'ROOT');
    const relative = relativePayloadPath(args.conflictPath);
    const rel = parts(relative);
    const folders = [prior,owner,target].map(mod=>{
      need(mod.state === 'installed' && parts(mod.installationPath).length === 1,'OWNER');
      // A stage-relative match only proves a common deployment path for
      // default game-root mods without per-file exclusion overrides.
      need((mod.type===undefined || mod.type==='') && (mod.fileOverrides===undefined
        || (Array.isArray(mod.fileOverrides) && mod.fileOverrides.length===0)),'DEPLOYMENT_SCOPE');
      return mod.installationPath;
    });
    const paths = [path.join(game,'vortex.deployment.json'),path.join(game,...rel),
      ...folders.map(folder => path.join(stage,folder,...rel))];
    const {files,parents,generationSHA256} = snapshot(paths);
    need(parents.get(game) === args.filesystemIds.gamePath && parents.get(stage) === args.filesystemIds.stagingPath,'ROOT');
    const [manifest,deployed,winner,candidate,provider] = files;
    need(stamp(deployed) === stamp(winner) && deployed.nlink === 2n
      && [manifest,candidate,provider].every(s => s.nlink === 1n)
      && new Set(files.map(node)).size === 4,'LINKS');
    const {data,sha256:manifestSHA256} = read(paths[0],manifest,manifestLimit,true);
    const m = parseStrictJSON(data,{maxBytes:manifestLimit,maxTokens:2000000});
    need(m.gameId === args.gameId && m.deploymentMethod === 'hardlink_activator'
      && !path.relative(root(m.targetPath),game) && !path.relative(root(m.stagingPath),stage)
      && Array.isArray(m.files) && m.files.length <= 50000, 'MANIFEST');
    let matches = 0;
    for (const row of m.files) {
      need(row && (row.target === undefined || row.target === ''),'MANIFEST');
      if (parts(row.relPath).join('/').toUpperCase() !== relative.toUpperCase()) continue;
      need(row.source === folders[0], 'WINNER');
      matches++;
    }
    need(matches === 1,'WINNER');
    const [priorSHA256,ownerSHA256,targetSHA256] = folders.map((_,i) =>
      read(paths[i+2],files[i+2],LIMITS.entryBytes).sha256);
    const verify = () => bounded(() => need(snapshot(paths).generationSHA256 === generationSHA256,'CHANGED'));
    verify();
    return {proof:{manifestSHA256,priorSHA256,ownerSHA256,targetSHA256,generationSHA256},verify};
  });
}
// Also support a newly managed game without a deployment yet.
function readDeploymentFile(args) {
  const name=path.join(root(args.gamePath),'vortex.deployment.json');
  if (!fs.lstatSync(name,{throwIfNoEntry:false})) return null;
  try {
    const sample=snapshot([name]);
    need(sample.files[0].nlink===1n,'MANIFEST');
    const {sha256,data}=read(name,sample.files[0],manifestLimit,true);
    const m=parseStrictJSON(data,{maxBytes:manifestLimit,maxTokens:2000000});
    need(m.gameId===args.gameId && m.deploymentMethod==='hardlink_activator'
      && !path.relative(root(m.targetPath),root(args.gamePath))
      && !path.relative(root(m.stagingPath),root(args.stagingPath))
      && Array.isArray(m.files) && m.files.length<=50000
      && snapshot([name]).generationSHA256===sample.generationSHA256,'MANIFEST');
    return {pin:hash(sha256+sample.generationSHA256),sha256,files:m.files};
  } catch {throw Error('TRACKED_ZIP_MANIFEST_UNVERIFIED');}
}
module.exports = {prepareAfterFiles,readDeploymentFile};
