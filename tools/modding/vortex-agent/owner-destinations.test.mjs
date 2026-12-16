import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import fixtures from './test-fixture-directory.cjs';
import {probeDestinations,reviewDestinations,unlistedDestinations} from './owner-destinations.mjs';

const fixture=names=>({health:{gamePath:'F:\\Game',filesystemIds:{gamePath:'1:2'}},
  manifestSHA256:'a'.repeat(64),atUTC:'2026-01-01T00:00:00Z',
  owners:[{files:names.map(relativePath=>({relativePath,links:1}))}]});
const pin='b'.repeat(64);

test('unlisted destinations retain exact case and Unicode and collapse only identical paths',()=>{
  const owners=fixture(['a','A','a','é','e\u0301','new','new']).owners;
  owners.push({files:[{relativePath:'A',links:2}]});
  assert.deepEqual(unlistedDestinations(owners),['a','e\u0301','new','é']);
  assert.deepEqual(reviewDestinations({owners}),{count:4,observed:false,occupied:[]});
});

test('each exact prefix has one outcome even when child rows are individually valid',
  {skip:process.platform!=='win32'},()=>{
    const trees=fixture(['a/x','a/y']);
    trees.destinationProbe=probeDestinations(trees,()=>JSON.stringify([3,[[1,'missing'],[1,'missing']]]),pin);
    assert.equal(reviewDestinations(trees).components,3);
    for(const [components,rows] of [[4,[[1,'missing'],[2,'missing']]],
      [3,[[1,'file'],[1,'missing']]],[1,[[1,'missing'],[1,'missing']]]]) {
      assert.throws(()=>reviewDestinations({...trees,destinationProbe:{...trees.destinationProbe,components,rows}}),
        /DESTINATION_PROOF/);
    }
    for(const bad of ['../child','CON/entry','folder/child:stream','FILE~1/new']) {
      let calls=0;
      assert.throws(()=>probeDestinations(fixture([bad]),()=>{calls++;},pin),/DESTINATION_PROOF/);
      assert.equal(calls,0);
    }
  });

test('a missing parent cannot explain paths independently witnessed on disk',
  {skip:process.platform!=='win32'},()=>{
    const disk={records:[{game:'F:\\Game\\Scripts\\file'}],settings:[{path:'F:\\Game\\private\\prefs.ini'}],
      preferenceDiscovery:{roots:['F:\\Game\\bin\\plugins'],excludedLogLinks:[{path:'F:\\Game\\log\\link'}]}};
    for(const dir of ['scripts','private','bin','log']) {
      const trees=fixture([dir+'/child']);
      trees.destinationProbe=probeDestinations(trees,()=>JSON.stringify([3,[[1,'missing']]]),pin);
      assert.throws(()=>reviewDestinations(trees,disk),/DESTINATION_PROOF/);
      trees.destinationProbe=probeDestinations(trees,()=>JSON.stringify([4,[[2,'missing']]]),pin);
      assert.equal(reviewDestinations(trees,disk).occupied.length,0);
    }
  });

test('batch metadata walk stops at a missing parent, file or junction and refuses a late change',
  {skip:process.platform!=='win32'},t=>{
    const scratch=fileURLToPath(new URL('../../../local-state/',import.meta.url));
    const root=fixtures.fixtureDirectory(t,scratch,'dest-test-');
    const game=path.join(root,'game'), outside=path.join(root,'outside');
    fs.mkdirSync(game);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(game,'parent'),'blocked');
    fs.symlinkSync(outside,path.join(game,'junction'),'junction');
    const stat=fs.statSync(game,{bigint:true});
    const names=Array.from({length:1000},(_,i)=>'absent/child'+i+'.bin');
    const trees=fixture([...names,'junction/child','parent/child']);
    trees.health={gamePath:game,filesystemIds:{gamePath:stat.dev+':'+stat.ino}};
    const run=(program,input)=>execFileSync('python',['-I','-S','-B','-c',program],{
      input,encoding:'utf8',timeout:15000,windowsHide:true,stdio:'pipe',
    });
    const probe=probeDestinations(trees,run,pin);
    const result=reviewDestinations({...trees,destinationProbe:probe});
    assert.equal(result.count,1002);
    assert.equal(result.components,game.split(path.sep).length+3);
    assert.deepEqual(result.occupied,[{index:1000,depth:1,kind:'reparse'},{index:1001,depth:1,kind:'file'}]);
    assert.deepEqual(fs.readdirSync(outside),[]);
    assert.throws(()=>probeDestinations(trees,(program,input)=>{
      const changed=program.replace('for name,previous in cache.items():',
        "os.mkdir(root/'absent')\nfor name,previous in cache.items():");
      return run(changed,input);
    },pin),/DESTINATION_READ/);
    assert.ok(fs.statSync(path.join(game,'absent')).isDirectory());
  });
