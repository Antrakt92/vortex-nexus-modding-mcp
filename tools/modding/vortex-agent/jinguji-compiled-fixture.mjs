// Test-only adapter for the exact Jinguji webpack factories. No Electron
// bootstrap, renderer entry, extension lifecycle or generic module loader.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import {compileFunction} from 'node:vm';

const digest=data=>crypto.createHash('sha256').update(data).digest('hex');
export function compiledJinguji(bytes,persist) {
  assert.equal(digest(bytes),'d8b66bd2721b08c99602ce47afa1e088a61a593f22362e9992a857110121efa9');
  const header=JSON.parse(bytes.subarray(16,16+bytes.readUInt32LE(12)));
  const entry=header.files['renderer.js'];
  const begin=8+bytes.readUInt32LE(4)+Number(entry.offset);
  const raw=bytes.subarray(begin,begin+entry.size);
  const rendererSHA256=digest(raw);
  assert.equal(rendererSHA256,'a79ad03cc6eacd56c3acd2c6345e7f0fb07be89c8976f219ef18296f4567327b');
  // Extract only the factory table literal. Expose one private reducer
  // wrapper at the end of its module, without rewriting its body.
  const text=raw.toString('utf8');
  const prefix='var __webpack_modules__=',suffix=';const __webpack_module_cache__={}';
  const start=text.indexOf(prefix)+prefix.length,end=text.indexOf(suffix);
  assert.ok(start>prefix.length && end>start);
  const table=text.slice(start,end);
  const tail='deriveReducer("",tree,()=>Decision.SANITIZE,onError)))}}';
  assert.equal(table.split(tail).length,2);
  const source=table.replace(tail,tail.slice(0,-1)+';exports.wrap=withTrackedNexusOwnerRegistration}');
  const factories=compileFunction('return '+source,['require','window'])(
    name=>assert.fail('Unexpected external module: '+name),{api:{persist}});
  const cache=new Map([[73024,fs],[76760,path],[77598,crypto],[57975,util],[16928,path]]);
  const allowed=new Set([51376,52382,53967,41852,51887,61763,26993,96854,33299,23188,52033]);
  // Unused UI, logger and optional matching dependencies are deliberately
  // unavailable. Do not silently provide alternative matcher semantics.
  const unused=new Set([63128,27825,58646,43715,98220,73372,82280,63730,20940,7159,74769,
    63304,38618,55259,99023,66717,59967,97098,61862,55655,86204,78999,45183,58756,38064,64528,24059,91526]);
  const loaded=[];
  function load(id){
    if(cache.has(id))return cache.get(id);
    if(unused.has(id))return new Proxy(Object.freeze({}),{
      get(_target,key){
        if(key==='__esModule')return false;
        assert.fail('Unexpected dependency access '+id+' '+String(key));
      },
    });
    assert.ok(allowed.has(id),'Unexpected renderer factory '+id);
    const module={exports:{}};
    cache.set(id,module.exports);
    loaded.push(id);
    factories[id].call(module.exports,module,module.exports,load);
    return module.exports;
  }
  load.d=(target,fields)=>{
    if(Array.isArray(fields)){
      assert.deepEqual(fields.slice(0,2),['trackedStartup',0]);
      assert.equal(fields.length,3);
      target.trackedStartup=fields[2];
    }else{
      assert.deepEqual(Object.keys(fields),['runTrackedOwnerHost']);
      Object.defineProperty(target,'runTrackedOwnerHost',{get:fields.runTrackedOwnerHost});
    }
  };
  const host=load(51376),startup=load(52382),registration=load(53967),middleware=load(23188);
  assert.deepEqual(new Set(loaded),allowed);
  return {host,middleware,startup:startup.trackedStartup,registration,loaded,rendererSHA256};
}
