// Vortex 2.12 checkModsVersion.updateModAttributes. No attribute values are
// returned by this reader. The tagged fingerprint and release digest use
// different serializers. Require both observations to remain stable separately.
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import {readModRecordFingerprints} from './mod-record-fingerprints.cjs';
import {releaseRulesSHA256} from './collection-release-state.cjs';
import {companionRenderer212,metadataRenderer212} from './tracked-update-renderers.mjs';

const added=['allowRating','author','category','description','endorsed','pictureUrl','shortDescription'];
// The same tagged encoding applies to field names, strings and booleans.
// Only these two value domains are finite. The other five fields stay
// opaque after restart and must match exactly across the two observations.
const tagged=value=>createHash('sha256').update(JSON.stringify([typeof value,value])).digest('hex');
const closedDomains=new Map([
  ['allowRating',[true,false]],
  ['endorsed',['Endorsed','Undecided','Abstained','Disabled']],
].map(([name,values])=>[tagged(name),new Set(values.map(tagged))]));
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const check=(ok,code)=>{if(!ok)throw Error('TRACKED_ENRICHMENT_'+code);};

function exactFields(fields,base,names,extra){
  const required=new Map(base.map(row=>[row.keyDigest,row.valueDigest]));
  const keys=names.sort().map(tagged);
  check(Array.isArray(fields) && fields.length===keys.length
    && Array.from(fields).every((field,i)=>sha(field?.valueDigest)
      && same(field,{keyDigest:keys[i],valueDigest:field.valueDigest})
      && (extra.has(keys[i]) ? field.valueDigest!==required.get(keys[i])
        : field.valueDigest===required.get(keys[i]))),'FIELD');
}

export function verifyNexusMetadata(plan,model,recordSHA256,fingerprints){
  check([companionRenderer212,metadataRenderer212].includes(plan.appAsarSHA256) && plan.appVersion==='2.12.0'
    && sha(recordSHA256) && recordSHA256!==releaseRulesSHA256(model),'RECORD');
  return verifyRecord(plan,model,recordSHA256,fingerprints);
}

// Require the complete ordered response even for owners that were not
// enriched. A record matching only one of the two digest domains is held.
export function verifyRegistrationFingerprints(plan,models,recordHashes,fingerprints){
  const rows=fingerprints?.records;
  check(plan.appAsarSHA256===metadataRenderer212 && plan.appVersion==='2.12.0'
    && Array.isArray(rows) && rows.length===plan.rows.length && rows.length>0 && rows.length<=8
    && same(rows,Array.from(rows)) && models.length===rows.length && recordHashes.length===rows.length,'BATCH');
  return Array.from(rows,(record,i)=>{
    check(models[i]?.id===plan.rows[i].selection.ownerId && sha(recordHashes[i]),'RECORD');
    return verifyRecord(plan,models[i],recordHashes[i],{...fingerprints,records:[record]});
  });
}

function verifyRecord(plan,model,recordSHA256,fingerprints){
  const {gameId,profileId}=plan,modId=model.id;
  const expectedRecordSHA256=releaseRulesSHA256(model);
  const persistent={mods:{[gameId]:{[modId]:model}},profiles:{[profileId]:{gameId}}};
  const source=readModRecordFingerprints({getState:()=>({persistent,settings:{profiles:{nextProfileId:profileId}}})},
    {activeGameId:()=>gameId,activeProfileId:()=>profileId},{gameId,profileId,modIds:[modId]});
  if(recordSHA256===expectedRecordSHA256){
    check(same(fingerprints,source),'ORIGINAL');
    return;
  }
  const expected=source.records[0];
  const {recordDigest,topLevelFields,attributeFields}=fingerprints?.records?.[0]??{};
  check(sha(recordDigest) && recordDigest!==expected.recordDigest
    && same(fingerprints,{...source,records:[{...expected,recordDigest,topLevelFields,attributeFields}]}),'SCOPE');
  exactFields(topLevelFields,expected.topLevelFields,Object.keys(model),new Set([tagged('attributes')]));
  exactFields(attributeFields,expected.attributeFields,[...Object.keys(model.attributes),...added],new Set(added.map(tagged)));
  for(const {keyDigest,valueDigest} of attributeFields){
    const domain=closedDomains.get(keyDigest);
    if(domain)check(domain.has(valueDigest),'VALUE');
  }
  return {expectedRecordSHA256,recordSHA256,recordDigest,requiredAttributes:expected.attributeFields.length,
    addedKeys:added.slice(),fingerprintsSHA256:releaseRulesSHA256(fingerprints)};
}
