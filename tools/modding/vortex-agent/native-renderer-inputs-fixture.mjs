// Load the reviewed Redux and Vortex sources once per consumer. Each test still
// constructs a new middleware, Redux store, timers and acknowledgement handlers.
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFileSync, readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire, stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {applyExact} from './native-patch-test-fixture.mjs';

const base = new URL('./native-patches/vortex-persistence-2.9.1/', import.meta.url);
const sha = value => createHash('sha256').update(value).digest('hex');
const read = file => readFileSync(new URL(file,base),'utf8');
const manifest = name => JSON.parse(read(name+'.json'));
const req = createRequire(import.meta.url);

function loadLibrary(deps, relative, digest, entry='index.js') {
  const folder = path.join(deps,'.pnpm',relative,'lib'), rows = [];
  function walk(dir) {
    for (const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)) {
      const file = path.join(dir,e.name);
      if (e.isDirectory()) walk(file);
      else {
        assert.ok(e.isFile());
        if (e.name.endsWith('.js')) rows.push({file:path.relative(folder,file).split(path.sep).join('/'),sha256:sha(readFileSync(file))});
      }
    }
  }
  walk(folder);
  assert.equal(sha(JSON.stringify(rows)),digest);
  return req(path.join(folder,entry));
}

function evaluateHelper(text,context) {
  const body = text.replace(/\n([A-Za-z]+);\s*$/, '\nreturn $1;');
  return new Function(...Object.keys(context),body)(...Object.values(context));
}

export function createRendererInputs(repo,deps,evaluate=evaluateHelper) {
  const m=manifest('renderer-target-fence'), bm=manifest('renderer-store-binding');
  const patch=read('renderer-target-fence.patch'), bp=read('renderer-store-binding.patch');
  const commit=m.upstreamCommit;
  let cached;

  function source(file,pin) {
    const text=execFileSync('git',['-C',repo,'show',commit+':src/renderer/src/'+file],{maxBuffer:2e6}).toString('utf8');
    assert.equal(sha(text),pin,file);
    return text;
  }
  function apply(text,diff,step,file) {
    assert.equal(step.upstreamCommit,commit);
    assert.equal(step.upstreamPath,file);
    assert.equal(sha(text),step.inputSHA256,file+' input');
    assert.equal(sha(diff),step.patchSHA256,file+' patch');
    const output=applyExact(text,diff,file);
    assert.equal(sha(output),step.outputSHA256,file+' output');
    return output;
  }

  function inputs() {
    if (cached) return cached;
    const redux=loadLibrary(deps,'redux@4.2.1/node_modules/redux','6bdb7c6337de0a11e1291b3ac3cf34c63468cd845dd98cccd320b44238969b6e','redux.js');
    const act=loadLibrary(deps,'redux-act@1.8.0/node_modules/redux-act','39ac092d7638d1ea5a7d3d8f3ad52d1aa96b7e2e042fb7431e919cd8bcd82b6d');
    const batching=loadLibrary(deps,'redux-batched-actions@0.5.0_redux@4.2.1/node_modules/redux-batched-actions','e12ecbaa555ba0f4cc8590f9adadf5b26858aa8b02b739fcd896c91f83af8fc8');
    const tsFile=path.join(deps,'.pnpm/typescript@6.0.3/node_modules/typescript/lib/typescript.js');
    assert.equal(sha(readFileSync(tsFile)),'569177652966bd528c319171c7dd22860dbf72bde116cbc4f644f1d02bb12e39');
    const ts=req(tsFile);
    const raw=source('reducers/index.ts',m.inputSHA256);
    const helper=source('util/storeHelper.ts','f54ab78f17df20db0e53f071fc727364d5a66c3380af271933d7203be3d31a28');
    const deep=source('util/deepMerge.ts','bb84a5c120c392a9fbd082ac318f59e6a031a88f3351d4eaa0390413ce517cf2');
    function named(text,name) {
      const sf=ts.createSourceFile('input.ts',text,ts.ScriptTarget.Latest,true), found=[];
      function walk(n) {
        if(ts.isFunctionDeclaration(n) && n.name?.text===name) found.push(n.getText(sf));
        ts.forEachChild(n,walk);
      }
      walk(sf);
      assert.equal(found.length,1);
      return found[0];
    }
    const run=(text,context={})=>evaluate(stripTypeScriptTypes(text.replace(/^export /gm,''),{mode:'transform'}),context);
    const setSafe=run(named(helper,'setSafe')+'\nsetSafe;');
    const deleteOrNop=run(named(helper,'clone')+'\n'+named(helper,'deleteOrNop')+'\ndeleteOrNop;');
    const getSafe=run(named(helper,'getSafe')+'\ngetSafe;');
    const rehydrate=run(named(helper,'merge')+'\n'+named(helper,'rehydrate')+'\nrehydrate;',{getSafe,setSafe});
    const deepMerge=run(named(deep,'pick')+'\n'+named(deep,'deepMerge')+'\ndeepMerge;');
    const file='src/renderer/src/reducers/index.ts';
    const out=apply(apply(raw,patch,m,file),bp,bm,file);
    cached={raw,out,redux,act,batching,ts,setSafe,deleteOrNop,deepMerge,getSafe,rehydrate};
    return cached;
  }

  function prepareRenderer(next) {
    const i=inputs(), {ts}=i;
    function executable(text) {
      const sf=ts.createSourceFile('source.ts',text,ts.ScriptTarget.Latest,true);
      for(const n of sf.statements.filter(n=>ts.isImportDeclaration(n)||ts.isExportDeclaration(n)).reverse())
        text=text.slice(0,n.pos)+text.slice(n.end);
      return stripTypeScriptTypes(text.replace(/^export default reducers;/m,'').replace(/^export /gm,''),{mode:'transform'});
    }
    const rawDiff=source('store/stateDiff.ts','3f7a243baa908f0fc1143d50df4ba1352dde33d445f19c24675bbdf4df6dd7e9');
    const computeStateDiff=new Function(executable(rawDiff)+'\nreturn computeStateDiff;')();
    const file='src/renderer/src/store/persistDiffMiddleware.ts';
    const flush=manifest('renderer-acknowledged-flush'), hold=manifest('renderer-acknowledged-hold');
    const raw=source('store/persistDiffMiddleware.ts',flush.inputSHA256);
    const ack=apply(raw,read('renderer-acknowledged-flush.patch'),flush,file);
    const held=apply(ack,read('renderer-acknowledged-hold.patch'),hold,file);
    assert.equal(next.upstreamCommit,commit);
    assert.equal(next.upstreamPath,file);
    assert.equal(hold.outputSHA256,next.inputSHA256);
    return {i,executable,computeStateDiff,held};
  }
  return {inputs,prepareRenderer,m,bm,bp,patch};
}
