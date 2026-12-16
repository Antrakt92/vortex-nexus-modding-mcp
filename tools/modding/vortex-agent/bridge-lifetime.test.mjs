import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('a running client can inspect and join downloads after its release tree retires', () => {
  // Deny further filesystem module resolution once the bridge is loaded.
  const source = `
    import {registerHooks} from 'node:module';
    import assert from 'node:assert/strict';
    import {clientRemote} from './bridge.mjs';
    registerHooks({resolve(name,context,next) {
      if (name.startsWith('.')) throw Error('retired module '+name);
      return next(name,context);
    }});
    const health = {protocol:'vortex-agent/1', gameId:'cyberpunk2077', profileId:'p',
      gamePath:'F:/Game', stagingPath:'F:/Mods', downloadPath:'F:/Downloads',
      filesystemIds:{gamePath:'1:2', stagingPath:'1:3', downloadPath:'1:4'}};
    const transport = async (_, {name}) => ({content:[{type:'text',text:JSON.stringify(name==='health'?health:[])}]});
    for (const [name,args] of [['inspect_session',{}], ['find_collection_downloads',
        {gameId:health.gameId, files:[{nexusModId:1,nexusFileId:2}]}]]) {
      const r=await clientRemote('tools/call',{name,arguments:args},transport);
      assert.equal(r.structuredContent.status,'ok');
    }
  `;
  const run=spawnSync(process.execPath,['--input-type=module','-e',source],
    {cwd:fileURLToPath(new URL('.',import.meta.url)),encoding:'utf8',timeout:15000});
  assert.equal(run.status,0,run.stderr);
});
