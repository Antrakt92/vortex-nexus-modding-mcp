import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import {verifyReadOnlyBinding, verifyCaptureSourceScope} from './tracked-capture-host.mjs';

const now = Date.parse('2026-12-04T10:00:00Z');
function fixture() {
  const admissionSHA256 = 'a'.repeat(64);
  const prepared = {captureExpiresAtUTC:'2026-12-04T10:05:00Z', purpose:'tracked-nexus-read-capture/1', noEffects:true,
    activationApproved:false, allActivationHold:true, freshRootDiskBaselineFinalized:true,
    expectedHostVersion:'2.11.0', nativeTempPath:os.tmpdir(),nativeTempNodeId:'1:2', health:{gameId:'cyberpunk2077',profileId:'profile-one'}, admissionSHA256,
    packages:[{key:'34650-187534',requiredDownloadId:'tracked-archive'}]};
  const effective = {...structuredClone(prepared), activationApproved:true, allActivationHold:false};
  const observed = Object.fromEntries(['readySHA256','preparedSHA256','effectiveSHA256','hostManifestSHA256']
    .map(key => [key, 'b'.repeat(64)]));
  observed.admissionSHA256 = admissionSHA256;
  const review = {...observed, schema:'tracked-capture-host-review/1', readCaptureOnly:true, installApproved:false,
    updaterUpgradeAuthorized:false, nativeMetadataLookupApproved:true, expectedHostVersion:'2.11.0',
    expectedProfileId:'profile-one', issuedAtUTC:'2026-12-04T09:59:00Z', expiresAtUTC:'2026-12-04T10:05:00Z',
    close:{mode:'verified-manual-normal-close',priorMainPid:42,priorMainCreationTime:'134410176000000000'}};
  return {prepared,effective,review,observed};
}
const check = f => verifyReadOnlyBinding(f.prepared, f.effective, f.review, f.observed, now);

test('the effective plugin config can only arm the exact read capture', () => {
  assert.doesNotThrow(() => check(fixture()));
  for (const change of [f => {f.effective.noEffects=false;}, f => {f.effective.install=true;},
    f => {f.effective.packages[0].requiredDownloadId='other';}, f => {f.effective.health.profileId='other';},
    f => {f.effective.modulePins={arbitrary:'entry'};}]) {
    const f = fixture();
    change(f);
    assert.throws(() => check(f), /CAPTURE_HOST_EFFECTIVE_CONFIG_DIFFERS/);
  }
});
test('fresh root review must approve the native metadata read and keep install and update held', () => {
  for (const change of [{installApproved:true},{updaterUpgradeAuthorized:true},
    {nativeMetadataLookupApproved:false},{expectedHostVersion:'2.9.1'},{expectedProfileId:'other'}]) {
    const f = fixture();
    Object.assign(f.review, change);
    assert.throws(() => check(f), /CAPTURE_HOST_ROOT_REVIEW_REQUIRED/);
  }
  for (const value of ['2026-12-04T09:59:59Z','2026-12-04T10:01:00+01:00','invalid']) {
    const f = fixture();
    f.review.expiresAtUTC=value;
    assert.throws(() => check(f), /CAPTURE_HOST_ROOT_REVIEW_EXPIRED/);
  }
});
test('changed copy map, final control, metadata or source admission fail closed', () => {
  for (const key of Object.keys(fixture().observed)) {
    const f = fixture();
    f.observed[key]='c'.repeat(64);
    assert.throws(() => check(f), /CAPTURE_HOST_ROOT_PINS_CHANGED/);
  }
  const f = fixture();
  f.prepared.admissionSHA256=f.effective.admissionSHA256='c'.repeat(64);
  assert.throws(() => check(f), /CAPTURE_HOST_WRONG_SOURCE_ADMISSION/);
});

test('current stock capture requires both an observed absolute native temp and node identity', () => {
  for (const change of [{nativeTempPath:'not-observed'}, {nativeTempNodeId:null}]) {
    const f = fixture();
    Object.assign(f.prepared,change);
    Object.assign(f.effective,change);
    assert.throws(() => check(f), /CAPTURE_HOST_NATIVE_TEMP_BINDING_REQUIRED/);
  }
});

test('root expiration is bound to the renderer config', () => {
  const f = fixture();
  f.prepared.captureExpiresAtUTC = f.effective.captureExpiresAtUTC = '2026-12-04T11:00:00Z';
  assert.throws(() => check(f), /CAPTURE_HOST_RUNTIME_DEADLINE_UNBOUND/);
});

test('the review fixes the authorized close window, mode and previous process generation', () => {
  for (const change of [f => {delete f.review.close;}, f => {f.review.close.mode='force';},
    f => {f.review.close.priorMainPid=0;}, f => {f.review.close.priorMainCreationTime='42.1';},
    f => {f.review.close.priorMainCreationTime='9223372036854775808';},
    f => {f.review.issuedAtUTC='0000-12-04T10:00:00Z';},
    f => {f.review.issuedAtUTC='2026-11-31T10:00:00Z';},
    f => {f.review.issuedAtUTC='2026-12-04T10:00:01Z';}]) {
    const f = fixture();
    change(f);
    assert.throws(() => check(f), /CAPTURE_HOST_CLOSE_BINDING_REQUIRED/);
  }
});

test('read-capture admission must bind both reviewed runtime code identities', () => {
  const prepared = {helperSHA256:'a'.repeat(64), modulePins:{'capture.cjs':'b'.repeat(64)}};
  const source = {newChangedSourceReviewComplete:true, reviewedScope:'read-only-tracked-capture-on-official-2.11.0',
    installApproved:false, activationGranted:false, allDiskExtensions:[{folder:'fixture'}],
    captureEntrypointSHA256:'a'.repeat(64), captureBodySHA256:'b'.repeat(64)};
  assert.doesNotThrow(() => verifyCaptureSourceScope(source, prepared));
  assert.throws(() => verifyCaptureSourceScope({...source, captureBodySHA256:'c'.repeat(64)}, prepared),
    /CAPTURE_HOST_REVIEWED_SOURCE_DIFFERS/);
  assert.throws(() => verifyCaptureSourceScope({...source, reviewedScope:'only metadata'}, prepared),
    /CAPTURE_HOST_EXTENSION_SOURCE_REVIEW_REQUIRED/);
});
