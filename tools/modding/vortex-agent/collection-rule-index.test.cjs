'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {performance}=require('node:perf_hooks');
const {rulesAfterStart}=require('./collection-wizard-controller.cjs');

// The previous first-match projection is the baseline for both parity and timing.
function sequential(rules,revision){
 return rules.map(rule=>{
  const repo=rule.reference?.repo;
  const match=repo&&revision.modFiles.find(row=>row.file&&String(row.file.modId)===String(repo.modId)
   &&String(row.file.fileId)===String(repo.fileId));
  return match?{...rule,extra:{...rule.extra,fileName:match.file.uri}}:rule;
 });
}
const rule=(modId,fileId)=>({reference:{repo:{modId,fileId}},extra:{retained:true}});
const row=(modId,fileId,uri)=>({file:{modId,fileId,uri}});

test('first match survives duplicate pairs, interleaved projects and out-of-order lookups',()=>{
 const rules=[rule('2',11),rule(1,'8'),rule(1,7),rule(1,7),rule(2,10),
  rule('1:2',3),rule(1,'2:3'),rule(9,9),{reference:{}}];
 const revision={modFiles:[{},row(1,7,'first'),row(1,'7','duplicate'),row(2,10,'ten'),
  row('1',8,'eight'),row(2,'11','last'),row(1,'2:3','left'),row('1:2',3,'right')]};
 const projected=rulesAfterStart(rules,revision);
 assert.deepEqual(projected,sequential(rules,revision));
 assert.equal(projected[2].extra.fileName,'first');
 assert.equal(projected.at(-1),rules.at(-1));
 assert.equal(projected.at(-2),rules.at(-2));
 revision.modFiles[1].file.uri='changed';
 assert.equal(rulesAfterStart(rules,revision)[2].extra.fileName,'changed');
});

test('unused malformed rows do not prevent earlier matches and reached errors still surface',()=>{
 const invalid={toString:null};
 const revision={modFiles:[row(4,invalid,'unused'),row(1,1,'used'),row(1,invalid,'tail'),row(2,2,'other'),null]};
 const rules=[rule(2,2),rule(1,1),rule(1,1)];
 assert.deepEqual(rulesAfterStart(rules,revision),sequential(rules,revision));
 for(const project of [1,4,9]){
  assert.throws(()=>rulesAfterStart([rule(project,3)],revision),TypeError);
  assert.throws(()=>sequential([rule(project,3)],revision),TypeError);
 }
 assert.deepEqual(rulesAfterStart([rule(invalid,1)],{modFiles:[{}]}),[rule(invalid,1)]);
});

test('collection projection indexes each reached key once',()=>{
 let projects=0,files=0;
 const modFiles=Array.from({length:244},(_,i)=>({file:{
  get modId(){projects++;return i%4;},
  get fileId(){files++;return i;},
  uri:String(i),
 }}));
 const rules=modFiles.map((_,i)=>rule(i%4,i)).reverse();
 const result=rulesAfterStart(rules,{modFiles});
 assert.equal(projects,244);
 assert.equal(files,244);
 assert.deepEqual(result,sequential(rules,{modFiles}));
});

for(const size of [244,461])test('alternating projection microbenchmark with 244 rules and '+size+' revision rows',t=>{
 const rules=Array.from({length:244},(_,i)=>rule(i,String(1000+i)));
 const revision={modFiles:Array.from({length:size},(_,i)=>row(String(i),1000+i,'file-'+i))};
 if(size>244)revision.modFiles.reverse();
 const expected=sequential(rules,revision);
 const samples=[[],[]],methods=[sequential,rulesAfterStart];
 for(let round=-6;round<20;round++){
  for(const method of round%2?[1,0]:[0,1]){
   const start=performance.now();
   const result=methods[method](rules,revision);
   const elapsed=performance.now()-start;
   assert.deepEqual(result,expected);
   if(round>=0)samples[method].push(elapsed);
  }
 }
 const median=s=>{s.sort((a,b)=>a-b);return (s[9]+s[10])/2;};
 t.diagnostic(JSON.stringify({size,sequentialMedianMs:median(samples[0]),indexedMedianMs:median(samples[1])}));
});
