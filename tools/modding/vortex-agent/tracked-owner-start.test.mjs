import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isTrackedOwnerLaunchable,isTrackedOwnerCandidate,isTrackedOwnerRuntime,observeTrackedStartupHost,parseTrackedStartupCensus,readTrackedStartupProcesses,readTrackedStockListener,
  trackedOwnerHostEnv,validateTrackedOwnerClose } from './tracked-owner-start.mjs';

const hash=value=>value.repeat(64);
const now=Date.parse('2026-12-08T14:00:20.000Z');
const priorMainGeneration='134410234567890123';

test('ordinary restore does not inherit alternate renderer or Electron test overrides',()=>{
  const inherited={APPDATA:'ordinary',Path:'normal',eLeCtRoN_UserData:'fixture',vortex_e2e:'1',
    NEXUS_VORTEX_TRACKED_OWNER_PLAN:'stale',NEXUS_VORTEX_TRACKED_OWNER_PLAN_SHA256:hash('c'),Nexus_Workspace:'other'};
  const ordinary=trackedOwnerHostEnv(inherited,'runtime');
  assert.deepEqual(ordinary,{APPDATA:'ordinary',Path:'normal',NEXUS_WORKSPACE:'runtime',VORTEX_ENABLE_LOGGING:'1'});
  const candidate=trackedOwnerHostEnv(inherited,'runtime',{launchFile:'reviewed',launchSHA256:hash('b')});
  assert.deepEqual(candidate,{...ordinary,NEXUS_VORTEX_TRACKED_OWNER_PLAN:'reviewed',
    NEXUS_VORTEX_TRACKED_OWNER_PLAN_SHA256:hash('b')});
  const updated=trackedOwnerHostEnv({...inherited,NEXUS_VORTEX_TRACKED_PATCHED_OWNER_PLAN:'stale'},'runtime',
    {launchFile:'verified',launchSHA256:hash('e'),update:true});
  assert.deepEqual(updated,{...ordinary,NEXUS_VORTEX_TRACKED_UPDATE_PLAN:'verified',
    NEXUS_VORTEX_TRACKED_UPDATE_PLAN_SHA256:hash('e')});
  assert.throws(()=>trackedOwnerHostEnv(inherited,'runtime',{update:true,patched:true}),/START_CONFLICT/);
  const patched=trackedOwnerHostEnv(inherited,'runtime',{launchFile:'reviewed-patched',launchSHA256:hash('a'),patched:true});
  assert.deepEqual(patched,{...ordinary,NEXUS_VORTEX_TRACKED_PATCHED_OWNER_PLAN:'reviewed-patched',
    NEXUS_VORTEX_TRACKED_PATCHED_OWNER_PLAN_SHA256:hash('a')});
});

function witnessedClose(role) {
  const expected={role,sessionId:'1'.repeat(32),launchSHA256:hash('2'),
    priorExeSHA256:hash('8'),priorAppAsarSHA256:hash('9'),runtimeWorkspace:'D:/Example',ledger:'F:/Local/ledger'};
  const binding={schema:'tracked-owner-close-binding/1',role,
    sessionId:expected.sessionId,launchSHA256:expected.launchSHA256,
    closeIntentSHA256:hash('3'),closeDispatchSHA256:hash('4'),closeResultSHA256:hash('5')};
  const common={
    beforeNativeSHA256:hash('a'),retainedBundleSHA256:hash('b'),
    rootReviewSHA256:hash('c'),hostSHA256:hash('d'),mode:'reviewed-native-normal-close',
    priorMainPid:4321,priorMainCreationTime:priorMainGeneration,
  };
  if(role==='candidate-to-stock'){
    Object.assign(expected,{priorMainPid:common.priorMainPid,priorMainGeneration,startSHA256:hash('6')});
    Object.assign(binding,{startSHA256:hash('6'),windowSHA256:hash('7'),lockSHA256:hash('a'),dialogLockSHA256:hash('b')});
  }
  const intent={schema:'vortex-private-driver-restart-close-intent/1',...common,atUTC:'2026-12-08T14:00:00.123Z',
    logOffset:42,logPrefixTailSHA256:hash('A'),windows:[42,43],queueReaderSHA256:hash('e'),
    hostExeSHA256:expected.priorExeSHA256,hostAsarSHA256:expected.priorAppAsarSHA256};
  const dispatch={posted:2,atUTC:'2026-12-08T14:00:01.1234567Z',forceUsed:false};
  const result={schema:'vortex-private-driver-restart-close-result/1',...common,
    observedAtUTC:'2026-12-08T14:00:05.123Z',allVortexProcessesExited:true,forceUsed:false};
  const review={schema:'vortex-private-driver-restart-close-review/1',nativeCloseApproved:true,
    restartOnly:true,exclusiveWindowConfirmed:true,updaterUpgradeAuthorized:false,runtimeWorkspace:expected.runtimeWorkspace,
    trackedOwnerSessionId:expected.sessionId,trackedOwnerLaunchSHA256:expected.launchSHA256,
    trackedOwnerRole:role,trackedOwnerLedger:expected.ledger,
    beforeNativeSHA256:intent.beforeNativeSHA256,retainedBundleSHA256:intent.retainedBundleSHA256,
    hostSHA256:intent.hostSHA256,queueReaderSHA256:intent.queueReaderSHA256,
    close:{mode:common.mode,priorMainPid:common.priorMainPid,priorMainCreationTime:common.priorMainCreationTime},
    issuedAtUTC:'2026-12-08T13:59:49.1933253Z',expiresAtUTC:'2026-12-08T14:10:00.000Z'};
  return {binding,intent,dispatch,result,review,expected,now};
}

test('binds original normal-close receipt trio to a specific approved candidate launch',()=>{
  const scoped=witnessedClose('stock-to-candidate');
  assert.equal(validateTrackedOwnerClose(scoped),scoped.result);
  for(const change of [
    args=>{args.binding.launchSHA256=hash('f');},
    args=>{args.binding.sessionId='2'.repeat(32);},
    args=>{args.binding.role='candidate-to-stock';},
    args=>{args.binding.closeDispatchSHA256='unknown';},
    args=>{args.binding.priorMainPid=4321;},
  ]){
    const args=witnessedClose('stock-to-candidate');
    change(args);
    assert.throws(()=>validateTrackedOwnerClose(args),/TRACKED_START_CLOSE_BINDING/);
  }
});

test('a newly wrapped old close cannot cross the before-effect review binding',()=>{
  for(const change of [
    args=>{delete args.review.trackedOwnerLaunchSHA256;},
    args=>{args.review.trackedOwnerSessionId='2'.repeat(32);},
    args=>{args.review.trackedOwnerLedger='F:/Local/copied-ledger';},
    args=>{args.review.trackedOwnerRole='candidate-to-stock';},
    args=>{args.review.updaterUpgradeAuthorized=true;},
    args=>{args.review.runtimeWorkspace='D:/Unrelated';},
    args=>{args.review.expiresAtUTC=args.result.observedAtUTC;},
    args=>{args.review.issuedAtUTC=args.dispatch.atUTC;},
    args=>{args.review.close.priorMainCreationTime='134410234567890124';},
  ]){
    const args=witnessedClose('stock-to-candidate');
    change(args);
    assert.throws(()=>validateTrackedOwnerClose(args),/TRACKED_START_CLOSE_REVIEW/);
  }
});

test('refuses forged or uncorrelated close evidence including arbitrary close booleans and impossible chronology',()=>{
  for(const change of [
    args=>{args.result={observedAtUTC:args.result.observedAtUTC,mode:args.result.mode,allVortexProcessesExited:true,forceUsed:false,priorMainPid:4321};},
    args=>{args.intent.priorMainCreationTime='134410234567890124';},
    args=>{args.intent.priorMainPid=args.result.priorMainPid=0;},
    args=>{args.intent.priorMainCreationTime=args.result.priorMainCreationTime='9999999999999999999';},
    args=>{args.intent.hostAsarSHA256=hash('f');},
    args=>{args.intent.hostExeSHA256=hash('f');},
    args=>{args.result.beforeNativeSHA256=hash('f');},
    args=>{args.result.retainedBundleSHA256=hash('f');},
    args=>{args.result.hostSHA256=hash('f');},
    args=>{args.result.forceUsed=true;},
    args=>{args.result.allVortexProcessesExited=false;},
    args=>{args.dispatch.posted=0;},
    args=>{args.dispatch.posted=3;},
    args=>{args.dispatch.atUTC='2026-12-08T13:59:59.000Z';},
    args=>{args.result.observedAtUTC='2026-12-08T14:00:21.000Z';},
    args=>{args.intent.atUTC='2026-12-08T13:50:20.000Z';},
    args=>{args.intent.atUTC='2026-11-31T14:00:00.000Z';},
    args=>{args.intent.windows=[42,42];},
    args=>{args.intent.logOffset=0;},
  ]){
    const args=witnessedClose('stock-to-candidate');
    change(args);
    assert.throws(()=>validateTrackedOwnerClose(args),/TRACKED_START_CLOSE_UNVERIFIED/);
  }
});

test('candidate-to-stock proof requires both occupied lock pins and actual candidate main generation',()=>{
  const scoped=witnessedClose('candidate-to-stock');
  assert.equal(validateTrackedOwnerClose(scoped),scoped.result);
  for(const change of [
    args=>{args.binding.startSHA256=hash('f');},
    args=>{delete args.binding.dialogLockSHA256;},
    args=>{delete args.binding.lockSHA256;},
  ]){
    const args=witnessedClose('candidate-to-stock');
    change(args);
    assert.throws(()=>validateTrackedOwnerClose(args),/TRACKED_START_CLOSE_BINDING/);
  }
  scoped.intent.priorMainCreationTime=scoped.result.priorMainCreationTime='134410234567890124';
  assert.throws(()=>validateTrackedOwnerClose(scoped),/TRACKED_START_CLOSE_UNVERIFIED/);
});

test('stock listener accepts just one positive native process ID and propagates probe failures',()=>{
  assert.equal(readTrackedStockListener(()=>'4928'),4928);
  for(const output of ['','0','-1','1.0','4294967296','123\n123','127.0.0.1:3701','001','1e3',null,[],[1],123]){
    assert.throws(()=>readTrackedStockListener(()=>output),/TRACKED_START_LISTENER/);
  }
  assert.throws(()=>readTrackedStockListener(()=>{throw Error('multiple bindings');}),/multiple bindings/);
});

test('stock host brackets the process census in one read and retains the first listener on churn',async()=>{
  const {readTrackedStockHost}=await import('./tracked-owner-start.mjs');
  const frame=(a,b)=>a+'\r\n'+census([])+'\r\n'+b;
  let runs=0;
  const observed=readTrackedStockHost({run:()=>{runs++;return frame('111','111');}});
  assert.equal(runs,1);
  assert.deepEqual(observed,{listenerPid:111,processes:[]});
  for(const payload of [frame('111','112'),frame('1e3','1e3'),frame('0','0'),frame('123','123')+'\n123',
    census([]),'111\n'+census([]),'123\nbad\n123',null]){
    assert.throws(()=>readTrackedStockHost({run:()=>payload}));
  }
  for(const initial of ['112\r\n','','111\n111\n',undefined]){
    let count=0;
    assert.throws(()=>readTrackedStockHost({run:()=>{
      if(++count===1)throw Object.assign(Error('churn'),{status:75,signal:null,stdout:initial});
      return frame('111','111');
    }}),/TRACKED_START_LISTENER/);
    assert.equal(count,initial==='112\r\n'?2:1);
  }
  let elapsed=0;
  assert.throws(()=>readTrackedStockHost({timeoutMs:800,clock:()=>elapsed,run:(_,timeout)=>{
    assert.equal(timeout,800);elapsed=800;return frame('111','111');
  }}),/CENSUS_TIMEOUT/);
});

test('Windows stock host reads both listener edges and retries only a transient process change',
  {skip:process.platform!=='win32'},async()=>{
    const {readTrackedStockHost}=await import('./tracked-owner-start.mjs');
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    for(const outcome of ['stable','churn','different','shared','wildcard']){
      let runs=0;
      const inspect=()=>readTrackedStockHost({run:(script,timeout)=>{
        ++runs;
        const fixture=`
          $script:steps=''
          function Get-NetTCPConnection {
            param($State,$LocalPort,$ErrorAction)
            if($State -cne 'Listen' -or $LocalPort -ne 3701 -or $ErrorAction -cne 'Stop'){throw 'Bad listener query'}
            if($script:steps -notin '','LCC'){throw 'Unexpected listener read'}
            $script:steps+='L'
            $last=($script:steps -eq 'LCCL')
            $address=if($last -and '${outcome}' -eq 'wildcard'){'0.0.0.0'}else{'127.0.0.1'}
            $owner=if($last -and '${outcome}' -eq 'different'){112}else{111}
            if($last -and '${outcome}' -eq 'shared'){[pscustomobject]@{LocalAddress=$address;OwningProcess=99}}
            [pscustomobject]@{LocalAddress=$address;OwningProcess=$owner}
          }
          function Get-CimInstance {
            if($script:steps -notin 'L','LC'){throw 'Unexpected process read'}
            $script:steps+='C'
            if($script:steps -eq 'LCC' -and '${outcome}' -eq 'churn' -and ${runs} -eq 1){
              [pscustomobject]@{Name='7z.exe';ProcessId=123;CreationDate=[datetime]::UtcNow}
            }
          }
        `;
        return execFileSync(shell,['-NoProfile','-NonInteractive','-Command',fixture+'\n'+script],
          {encoding:'utf8',timeout,windowsHide:true,stdio:'pipe'}).trim();
      }});
      if(['stable','churn'].includes(outcome))assert.deepEqual(inspect(),{listenerPid:111,processes:[]});
      else assert.throws(inspect,/Unexpected listener|TRACKED_START_LISTENER/);
      assert.equal(runs,outcome==='churn'?2:1);
    }
  });

function census(rows) {
  return JSON.stringify({schema:'tracked-owner-process-census/1',rows});
}

test('an empty process census needs complete explicit JSON, never a count, failed command or absent row shape',()=>{
  assert.deepEqual(parseTrackedStartupCensus(census([])),[]);
  for(const payload of ['0','', '{}', '{"schema":"tracked-owner-process-census/1","rows":null}',
    'Access denied\n'+census([]),census([{name:'Vortex.exe',pid:3921}]),
    census([{name:'VortexUpdater.exe',pid:13}]),census([{name:'Cyberpunk2077.exe',pid:0}]),
    census([{name:'7z.exe',pid:13},{name:'Cyberpunk2077.exe',pid:13}])]){
    assert.throws(()=>parseTrackedStartupCensus(payload));
  }
  assert.deepEqual(parseTrackedStartupCensus(census([{name:'7z.exe',pid:13}])),[{name:'7z.exe',pid:13}]);
});

test('census preserves main, renderer and other helper role and both timestamp domains',()=>{
  const main={name:'Vortex.exe',pid:16,parent:2,exe:'C:\\Program Files\\Vortex\\Vortex.exe',
    generation:priorMainGeneration,creationCim:'2026-12-08T14:00:00.1234567Z',role:'main'};
  const renderer={...main,pid:17,parent:16,generation:'134410234567811123',role:'renderer'};
  const helper={...renderer,pid:18,role:'helper'};
  assert.deepEqual(parseTrackedStartupCensus(census([main,renderer,helper])),[main,renderer,helper]);
  assert.throws(()=>parseTrackedStartupCensus(census([{...main,creationCim:priorMainGeneration}])),/TRACKED_START_CENSUS/);
  assert.throws(()=>parseTrackedStartupCensus(census([{...main,generation:main.creationCim}])),/TRACKED_START_CENSUS/);
});

test('startup census retries renderer churn and returns only a complete observation',()=>{
  const main={name:'Vortex.exe',pid:16,parent:2,exe:'C:\\Program Files\\Vortex\\Vortex.exe',
    generation:priorMainGeneration,creationCim:'2026-12-08T14:00:00.1234567Z',role:'main'};
  const renderer={...main,pid:17,parent:16,generation:'134410234567811123',role:'renderer'};
  let count=0;
  const result=readTrackedStartupProcesses({run:(_script,timeout)=>{
    assert.ok(timeout>0 && timeout<=8000);
    if(++count===1) throw Object.assign(Error('test census churn'),{status:75,signal:null});
    return census([main,renderer]);
  }});
  assert.deepEqual(result,[main,renderer]);
  assert.equal(count,2);
});

test('startup census bounds churn and does not retry unknown failures or malformed output',()=>{
  let count=0;
  assert.throws(()=>readTrackedStartupProcesses({run:()=>{
    count++;
    throw Object.assign(Error('test census churn'),{status:75,signal:null});
  }}),/TRACKED_START_CENSUS_UNSTABLE/);
  assert.equal(count,3);
  for(const payload of [new Error('Access denied'),census([{name:'Vortex.exe',pid:16}])]){
    count=0;
    assert.throws(()=>readTrackedStartupProcesses({run:()=>{
      count++;
      if(payload instanceof Error) throw payload;
      return payload;
    }}),/Access denied|TRACKED_START_CENSUS/);
    assert.equal(count,1);
  }
});

test('startup census keeps a smaller caller time budget',()=>{
  assert.deepEqual(readTrackedStartupProcesses({timeoutMs:500,run:(_script,timeout)=>{
    assert.ok(timeout>0 && timeout<=500);
    return census([]);
  }}),[]);
});

test('startup census rejects a result that finishes parsing at the deadline',()=>{
  let time=0;
  assert.throws(()=>readTrackedStartupProcesses({timeoutMs:500,clock:()=>time,run:()=>({
    toString(){time=500;return census([]);}
  })}),/TRACKED_START_CENSUS_TIMEOUT/);
});

test('startup observes the same child after census churn or no complete main',async()=>{
  const child={pid:16,exitCode:null,signalCode:null};
  const exe=path.resolve('Vortex.exe');
  const main={exe,pid:child.pid,role:'main',generation:priorMainGeneration,creationCim:'2026-12-08T14:00:00.1234567Z'};
  const timeouts=[];
  let time=0;
  const result=await observeTrackedStartupHost(child,exe,120,{
    now:()=>time,wait:ms=>{time+=ms;},
    readCensus:({timeoutMs})=>{
      timeouts.push(timeoutMs);
      if(timeouts.length===1) throw Error('TRACKED_START_CENSUS_UNSTABLE');
      return timeouts.length===2?[]:[main];
    },
  });
  assert.deepEqual(timeouts,[120,70,20]);
  assert.deepEqual(result,{mainPid:child.pid,mainGeneration:main.generation,mainCreationCim:main.creationCim});
});

test('startup does not retry failed permissions, malformed census or a competing host',async()=>{
  const child={pid:16,exitCode:null,signalCode:null};
  const exe=path.resolve('Vortex.exe');
  for(const failure of ['Access denied','TRACKED_START_CENSUS','TRACKED_START_COMPETING_PROCESS']){
    let runs=0;
    await assert.rejects(observeTrackedStartupHost(child,exe,60000,{
      now:()=>0,wait:()=>assert.fail('Unexpected retry'),
      readCensus:({timeoutMs})=>{
        assert.equal(timeoutMs,8000);
        runs++;
        if(failure==='TRACKED_START_COMPETING_PROCESS') return [{exe,pid:17,role:'main'}];
        throw Error(failure);
      },
    }),new RegExp(failure));
    assert.equal(runs,1);
  }
});

test('startup refuses the expected child when observation reaches the approved deadline',async()=>{
  const child={pid:16,exitCode:null,signalCode:null};
  const exe=path.resolve('Vortex.exe');
  let time=0;
  await assert.rejects(observeTrackedStartupHost(child,exe,500,{
    now:()=>time,wait:()=>assert.fail('Unexpected retry'),
    readCensus:()=>{
      time=500;
      return [{exe,pid:child.pid,role:'main'}];
    },
  }),/TRACKED_START_IDENTITY_UNPROVEN/);
});

test('only post-spawn startup retries missing CIM metadata for the exact child or direct helper',
  {skip: process.platform!=='win32'},async()=>{
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child={pid:16,exitCode:null,signalCode:null};
    const exe='C:\\Fixture\\Vortex.exe';
    const run=(script,timeout,fill='')=>{
      const fixture=String.raw`
        $script:creation=[datetime]::UtcNow
        $script:reads=0
        function Get-CimInstance {
          $exe=$null
          $helper=$null
          $command='Vortex.exe'
          $parent=2
          if((++$script:reads) -eq 2){${fill}}
          [pscustomobject]@{Name='Vortex.exe';ProcessId=16;ParentProcessId=$parent;CreationDate=$script:creation;
            ExecutablePath=$exe;CommandLine=$command}
          [pscustomobject]@{Name='Vortex.exe';ProcessId=17;ParentProcessId=16;CreationDate=$script:creation;
            ExecutablePath='C:\Fixture\Vortex.exe';CommandLine=$helper}
        }
        function Get-Process {
          $item=[pscustomobject]@{Path='C:\Fixture\Vortex.exe';StartTime=$script:creation;Handle=1;HasExited=$false}
          $item | Add-Member ScriptMethod Dispose {}
          $item
        }
      `;
      const result=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',fixture+'\n'+script],
        {encoding:'utf8',timeout,windowsHide:true});
      if(result.status!==0) throw Object.assign(Error(result.stderr),{status:result.status,signal:result.signal});
      return result.stdout.trim();
    };
    assert.throws(()=>readTrackedStartupProcesses({run}),/Incomplete Vortex census/);
    const main={name:'Vortex.exe',pid:16,parent:2,exe,generation:priorMainGeneration,
      creationCim:'2026-12-08T14:00:00.1234567Z',role:'main'};
    const filled=String.raw`$exe='C:\Fixture\Vortex.exe';$helper='Vortex.exe --type=renderer'`;
    for(const fill of ['',filled]){
      let runs=0;
      const observed=await observeTrackedStartupHost(child,exe,Date.now()+8000,{
        readCensus:options=>readTrackedStartupProcesses({...options,
          run:(script,budget)=>++runs===1?run(script,budget,fill):census([main])}),
      });
      assert.equal(runs,2);
      assert.equal(observed.mainPid,16);
    }
    for(const drift of [String.raw`$exe='C:\Other\Vortex.exe'`,"$command='changed'",'$parent=3']){
      assert.throws(()=>readTrackedStartupProcesses({postSpawn:{pid:child.pid,exe},
        run:(script,budget)=>run(script,budget,filled+';'+drift)}),/Process census metadata changed/);
    }
    assert.throws(()=>readTrackedStartupProcesses({postSpawn:{pid:child.pid,exe},
      run:(script,budget)=>run(script,budget,"$helper='Vortex.exe'")}),/TRACKED_START_COMPETING_PROCESS/);
  });

test('partial startup observations cannot hide a competing process, a hard failure or an expired budget',async()=>{
  const child={pid:16,exitCode:null,signalCode:null};
  const exe='C:\\Fixture\\Vortex.exe';
  const partial={name:'Vortex.exe',pid:16,parent:2,exe,generation:priorMainGeneration,
    creationCim:'2026-12-08T14:00:00.1234567Z',role:'incomplete'};
  assert.throws(()=>parseTrackedStartupCensus(census([partial])),/TRACKED_START_CENSUS/);
  const observe=run=>observeTrackedStartupHost(child,exe,8000,{
    now:()=>0,wait:()=>assert.fail('unexpected wait'),
    readCensus:options=>readTrackedStartupProcesses({...options,run}),
  });
  for(const other of [{name:'Cyberpunk2077.exe',pid:17},{...partial,pid:17},
    {...partial,pid:17,parent:16,exe:'C:\\Other\\Vortex.exe'},
    {...partial,pid:17,parent:16,role:'main'},{...partial,pid:17,parent:16,role:'incomplete-main'}]){
    let runs=0;
    await assert.rejects(observe(()=>{runs++;return census([partial,other]);}),/TRACKED_START_COMPETING_PROCESS/);
    assert.equal(runs,1);
  }
  let calls=0;
  await assert.rejects(observe(()=>{
    if(++calls===1)return census([partial]);
    throw Error('Access denied');
  }),/Access denied/);
  assert.equal(calls,2);
  const budgets=[];
  let time=0;
  await assert.rejects(observeTrackedStartupHost(child,exe,120,{
    now:()=>time,wait:ms=>{time+=ms;},
    readCensus:options=>readTrackedStartupProcesses({...options,clock:()=>time,run:(_,timeout)=>{
      budgets.push(timeout);time+=10;return census([partial]);
    }}),
  }),/TRACKED_START_IDENTITY_UNPROVEN/);
  assert.deepEqual(budgets,[120,110,100,40,30,20]);
  assert.equal(time,120);
});

test('Windows census script distinguishes a changing cohort from a complete empty cohort',
  {skip: process.platform!=='win32'},()=>{
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    let runs=0;
    const observed=readTrackedStartupProcesses({run:(script,timeout)=>{
      const fixture=++runs===1?`
        $script:censusReads=0
        function Get-CimInstance {
          if((++$script:censusReads) -eq 2){
            [pscustomobject]@{Name='7z.exe';ProcessId=123;CreationDate=[datetime]::UtcNow}
          }
        }
      `:'function Get-CimInstance {}';
      return execFileSync(shell,['-NoProfile','-NonInteractive','-Command',fixture+'\n'+script],
        {encoding:'utf8',timeout,windowsHide:true}).trim();
    }});
    assert.deepEqual(observed,[]);
    assert.equal(runs,2);
  });

test('Windows census script refuses changed metadata under the same process generation',
  {skip: process.platform!=='win32'},()=>{
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    let runs=0;
    assert.throws(()=>readTrackedStartupProcesses({run:(script,timeout)=>{
      runs++;
      const fixture=`
        $script:censusReads=0
        $script:creation=[datetime]::UtcNow
        function Get-CimInstance {
          $command=if((++$script:censusReads) -eq 1){'original'}else{$null}
          [pscustomobject]@{Name='7z.exe';ProcessId=123;CreationDate=$script:creation;CommandLine=$command}
        }
      `;
      const result=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',fixture+'\n'+script],
        {encoding:'utf8',timeout,windowsHide:true});
      assert.equal(result.status,1);
      assert.match(result.stderr,/Process census metadata changed without a generation change/);
      throw Object.assign(Error('Incomplete native metadata'),{status:result.status,signal:result.signal});
    }}),/Incomplete native metadata/);
    assert.equal(runs,1);
  });

test('2.11 binds both reviewed renderers to their own schema and exact stock pair',()=>{
  const stock={stockExeSHA256:'de0d6e37fed4ddf81f6e09090cc3e5cd30eb662a454e8a11cca9d85f7a567efb',
    stockAppAsarSHA256:'5b9e9d725775e1c7f507680fc89840cbad7e8a4c83e410b7be22ef66009c7e4d'};
  const plain='3feccd1c0d9dc91e18e28ab5b9cb39abc0425a2430b3b7e7c678ff6df88d838f';
  const patched='641ce0c0836246cf57f934dda0c4ab916addaa7b3139915deca66c4820dd829b';
  for(const [schema,appAsarSHA256,other] of [
    ['tracked-owner-launch/1',plain,patched],['tracked-owner-patched-launch/1',patched,plain],
  ]) {
    const plan={schema,appVersion:'2.11.0',rows:[{format:'zip'}],exeSHA256:stock.stockExeSHA256,appAsarSHA256};
    assert.equal(isTrackedOwnerLaunchable(plan),true);
    assert.equal(isTrackedOwnerRuntime(plan,stock),true);
    for(const delta of [{appAsarSHA256:other},{appAsarSHA256:stock.stockAppAsarSHA256},
      {appAsarSHA256:hash('a')},{exeSHA256:hash('e')},{appVersion:'2.12.0'},{schema:'other'}]){
      assert.equal(isTrackedOwnerLaunchable({...plan,...delta}),false);
      assert.equal(isTrackedOwnerRuntime({...plan,...delta},stock),false);
    }
    for(const key of Object.keys(stock))
      assert.equal(isTrackedOwnerRuntime(plan,{...stock,[key]:hash('f')}),false);
  }
});

test('tracked runtime binds the launch type and stock generation independently of the approved plan',()=>{
  const stock={stockExeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
    stockAppAsarSHA256:'3d28030c189c8b2d25c51bd7878dd18dceb21bd2aff124a0e3053771d160f15a'};
  const plan={appVersion:'2.12.0',schema:'tracked-owner-launch/1',exeSHA256:stock.stockExeSHA256,
    appAsarSHA256:'c3aa3e5a144d2dc61162ac435ab12131b732b0673f56f23cd4350a96d2f3c3e9',rows:[{format:'zip'},{format:'zip'}]};
  assert.equal(isTrackedOwnerLaunchable(plan),true);
  const old={...plan,appAsarSHA256:'56fa7d364b6f2811fde5809a792ab943af682c487659304335a3f1d80bb00e9a'};
  assert.equal(isTrackedOwnerRuntime(old,stock),true);
  assert.equal(isTrackedOwnerLaunchable(old),false);
  assert.equal(isTrackedOwnerRuntime(plan,stock),true);
  assert.equal(isTrackedOwnerRuntime(plan),false);
  for(const delta of [
    {appVersion:'2.11.0'}, {appVersion:'2.12.1'}, {schema:'tracked-owner-patched-launch/1'},
    {exeSHA256:hash('e')}, {appAsarSHA256:stock.stockAppAsarSHA256}, {appAsarSHA256:hash('c')},
    {patchedPayloadFile:'PATCHED-PAYLOAD.json'}, {patchedPayloadSHA256:hash('e')},
    {rows:[]}, {rows:[{format:'zip'},{format:'rar'}]}, {rows:[{format:'zip',collectionInstallSpec:{}}]},
  ]) assert.equal(isTrackedOwnerCandidate({...plan,...delta}),false);
  for(const key of Object.keys(stock))
    assert.equal(isTrackedOwnerRuntime(plan,{...stock,[key]:hash('a')}),false);
});

test('2.12 dispatch rejects a mixed host or patched launch before package custody',
  {skip:process.platform!=='win32'},async t=>{
    const {stageTrackedOwnerWindow}=await import('./tracked-owner-window.mjs');
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-window-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const file=path.join(root,'launch.json');
    const plan={
      appVersion:'2.12.0',schema:'tracked-owner-launch/1',approved:true,exclusiveWindow:true,
      gameId:'cyberpunk2077',profileId:'fixture',deploymentPending:false,deadline:Date.now()+60000,
      exe:path.join(root,'Vortex.exe'),python:path.join(root,'python.exe'),
      exeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
      appAsarSHA256:'c3aa3e5a144d2dc61162ac435ab12131b732b0673f56f23cd4350a96d2f3c3e9',rows:[{format:'zip',selection:{profileId:'fixture',nexusFileId:73}}],
    };
    const valid=createHash('sha256').update(JSON.stringify(plan.rows[0])).digest('hex');
    plan.rows[0].requestSHA256=valid;
    async function check(delta,patched=false){
      const bytes=JSON.stringify({...plan,...delta});
      await fs.writeFile(file,bytes);
      await stageTrackedOwnerWindow(file,createHash('sha256').update(bytes).digest('hex'),hash('a'),{patched});
    }
    await assert.rejects(check({appAsarSHA256:'56fa7d364b6f2811fde5809a792ab943af682c487659304335a3f1d80bb00e9a'}),/TRACKED_WINDOW_NOT_APPROVED/);
    await assert.rejects(check({appAsarSHA256:hash('e')}),/TRACKED_WINDOW_NOT_APPROVED/);
    await assert.rejects(check({schema:'tracked-owner-patched-launch/1'},true),/TRACKED_WINDOW_NOT_APPROVED/);
    await assert.rejects(check({rows:[{...plan.rows[0],requestSHA256:hash('e')}]}),/TRACKED_WINDOW_NOT_APPROVED/);
    // A valid candidate reaches the separate path guard. No real paths or launch capability are supplied.
    await assert.rejects(check({}),/TRACKED_WINDOW_PATHS/);
    assert.deepEqual(await fs.readdir(root),['launch.json']);
  });
test('stock journal inspection blocks replay even with empty or orphaned evidence',async t=>{
  const {inspectStockJournal,assertFreshStockStart}=await import('./tracked-owner-start.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'stock-journal-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await assertFreshStockStart(root);
  for(const name of ['stock-start-intent.json','stock-start.log','stock-start-spawned.json',
    'stock-start-observed.json','stock-start-late.json','stock-recovery-review.json','stock-recovery-intent.json',
    'stock-recovery.log','stock-recovery-observed.json','PERSISTED-READBACK.json','PROTECTED-DEPLOYMENT-READBACK.json']){
    const dir=path.join(root,name+'-case');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir,name),'');
    const report=await inspectStockJournal(dir);
    assert.deepEqual(report.artifacts,[name]);
    assert.equal(report.launchAuthorized,false);
    await assert.rejects(assertFreshStockStart(dir),/TRACKED_STOCK_RECONCILE/);
  }
  await fs.writeFile(path.join(root,'stock-start-intent.json'),'partial');
  await fs.writeFile(path.join(root,'stock-start.log'),'');
  assert.equal((await inspectStockJournal(root)).phase,'intent_without_observation');
  await fs.writeFile(path.join(root,'stock-recovery-observed.json'),'');
  const report=await inspectStockJournal(root);
  assert.equal(report.phase,'recovery_evidence');
  assert.equal(report.originalIntentWithoutObservation,true);
  await assert.rejects(assertFreshStockStart(root),/TRACKED_STOCK_RECONCILE/);
  await assert.rejects(assertFreshStockStart(path.join(root,'missing')));
});
test('pending restore binds the empty log handle, intent and absence of late receipts',async t=>{
  const {checkPendingStockStart}=await import('./tracked-owner-start.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'pending-journal-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const logPath=path.join(root,'stock-start.log');
  const bytes='{"fixture":true}\n';
  const intent=path.join(root,'stock-start-intent.json');
  const pin=createHash('sha256').update(bytes).digest('hex');
  await fs.writeFile(intent,bytes);
  const log=await fs.open(logPath,'wx');
  const check=()=>checkPendingStockStart(root,pin,log);
  try {
    await check();
    await log.writeFile('unexpected');
    await assert.rejects(check(),/STOCK_LOG_CHANGED/);
    await log.truncate(0);
    await fs.writeFile(intent,'{}');
    await assert.rejects(check(),/PROOF_CHANGED/);
    await fs.writeFile(intent,bytes);
    await fs.rename(logPath,path.join(root,'moved.log'));
    await fs.writeFile(logPath,'');
    await assert.rejects(check(),/STOCK_LOG_CHANGED/);
    await fs.writeFile(path.join(root,'stock-start-observed.json'),'');
    await assert.rejects(check(),/STOCK_RECONCILE/);
  } finally {await log.close();}
});

test('all reviewed install timestamps must predate or match the approval for entry',()=>{
  const scoped=witnessedClose('stock-to-candidate');
  scoped.expected.updateInstallTimes=['2026-12-08T13:59:49.192Z','2026-12-08T13:59:49.193Z'];
  assert.equal(validateTrackedOwnerClose(scoped),scoped.result);
  for(const bad of ['2026-12-08T13:59:49.194Z','invalid']){
    scoped.expected.updateInstallTimes[1]=bad;
    assert.throws(()=>validateTrackedOwnerClose(scoped),/TRACKED_START_CLOSE_REVIEW/);
  }
});

test('2.12 --apply reaches the materials check through the /3 CLI import cycle',
  {skip:process.platform!=='win32'},async t=>{
    const {fixtureDirectory}=await import('./test-fixture-directory.cjs');
    const {unchangedTreeSHA256,updateSchema,updateRequestSHA256}=await import('./tracked-update-212.mjs');
    const {companionRenderer212}=await import('./tracked-update-renderers.mjs');
    const root=fixtureDirectory(t,os.tmpdir(),'tracked-start-cli-');
    const write=async(name,value)=>{
      const file=path.join(root,name),bytes=JSON.stringify(value);
      await fs.mkdir(path.dirname(file),{recursive:true});
      await fs.writeFile(file,bytes,{flag:'wx'});
      return createHash('sha256').update(bytes).digest('hex');
    };
    const {binding,intent,dispatch,result,review}=witnessedClose('stock-to-candidate');
    const profileId='fixture',pin=hash('a');
    const row={selection:{profileId,downloadId:'fixture-download',ownerId:'Demo',fileName:'Demo.zip',nexusModId:7003,
      nexusFileId:8003,size:1024,md5:'b'.repeat(32),version:'1.0',installTime:'2026-12-08T13:59:49.000Z'},
      archiveSHA256:pin,archiveGenerationSHA256:pin,format:'zip',files:[
        {path:'r6/scripts/Demo/Main.reds',bytes:100,sha256:pin},
        {path:'red4ext/plugins/AudioXL/sounds/Demo/sample.mp3',bytes:20,sha256:hash('c')},
      ]};
    row.unchangedSHA256=unchangedTreeSHA256(row,row.files);
    row.requestSHA256=updateRequestSHA256(row,pin,pin,pin);
    // Only inert JSON placeholders, no candidate executable or adapter.
    const exe=await write('stock/Vortex/Vortex.exe',{fixture:'exe'});
    const asar=await write('stock/Vortex/resources/app.asar',{fixture:'asar'});
    const userData=path.join(root,'data','Vortex');
    await fs.mkdir(userData,{recursive:true});
    await fs.mkdir(path.join(root,'local-state','vortex-agent-build','receipts'),{recursive:true});
    const plan={schema:updateSchema,gameId:'cyberpunk2077',appVersion:'2.12.0',profileId,rows:[row],
      sessionId:binding.sessionId,approved:true,exclusiveWindow:true,deadline:now+60000,deploymentPending:false,
      updateReviewSHA256:pin,updateBaselineSHA256:pin,deploymentManifestSHA256:pin,appAsarSHA256:companionRenderer212,
      exeSHA256:exe,exe:path.join(root,'candidate','absent.exe'),resources:path.join(root,'candidate','resources'),
      userData,runtimeWorkspace:root,game:path.join(root,'absent-game')};
    review.runtimeWorkspace=review.trackedOwnerLedger=root;
    binding.launchSHA256=review.trackedOwnerLaunchSHA256=await write('launch.json',plan);
    result.rootReviewSHA256=intent.rootReviewSHA256=await write('ROOT-RESTART-REVIEW.json',review);
    intent.hostExeSHA256=exe;
    intent.hostAsarSHA256=asar;
    binding.closeIntentSHA256=await write('RESTART-CLOSE-INTENT.json',intent);
    binding.closeDispatchSHA256=await write('RESTART-CLOSE-DISPATCH.json',dispatch);
    binding.closeResultSHA256=await write('RESTART-CLOSE-RESULT.json',result);
    const close=await write('close-binding.json',binding);
    await write('baseline.json',{});
    await write('UPDATE-REVIEW.json',{schema:'tracked-single-window/2',profileId});
    // Change only the isolated child's in-memory stock pins and clock.
    // Node denies process creation and writes even if the CLI guards regress.
    const preload=[
      "import {createRequire} from 'node:module';",
      "if(process.permission.has('child') || process.permission.has('fs.write'))throw Error('unsafe fixture');",
      "const stock=createRequire(process.argv[1])('./official-vortex-hosts.cjs').officialLocalInstallHost('2.12.0');",
      "stock.provenance.vortexExeSha256='"+exe+"';stock.appAsarSha256='"+asar+"';Date.now=()=>"+now+";",
    ].join('\n');
    const cli=path.join(import.meta.dirname,'tracked-owner-start.mjs');
    const run=sha=>spawnSync(process.execPath,['--permission','--allow-fs-read='+import.meta.dirname,
      '--allow-fs-read='+root,'--import=data:text/javascript;base64,'+Buffer.from(preload).toString('base64'),
      cli,'--apply',path.join(root,'launch.json'),sha,close],{cwd:root,encoding:'utf8',timeout:15000,windowsHide:true,
      env:{APPDATA:path.join(root,'data'),ProgramFiles:path.join(root,'stock')}});
    const before=await fs.readdir(root);
    for(const [sha,reason] of [[hash('e'),'TRACKED_START_PROOF_CHANGED'],[binding.launchSHA256,'TRACKED_UPDATE_REVIEW']]){
      const check=run(sha);
      assert.equal(check.status,1,check.stderr);
      assert.equal(check.stdout,'');
      assert.equal(check.stderr.trim(),reason);
    }
    assert.deepEqual(await fs.readdir(root),before);
  });
