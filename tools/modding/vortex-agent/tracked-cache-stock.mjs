// Trusted controller only. Re-open physical inputs and the stock host for each archive step.
import {isDeepStrictEqual as same} from 'node:util';
import {bindRecoveryBaseline} from './tracked-recovery-capture.mjs';
import {stockSession} from './tracked-stock-session.mjs';
import {captureInitialCacheRegistration} from './tracked-initial-cache-capture.mjs';
import {readTrackedOwnerMarkers} from './tracked-owner-markers.mjs';
import {verifyTrackedOwnerPersistedStaging} from './tracked-owner-persisted-readback.mjs';
import {deploymentProof} from './tracked-archive-observation.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_ARCHIVE_'+code);};

// No write capability. The archive controller owns its memo and always uses the
// default services. The same deployment generation must survive every step.
export async function verifyStock(evidence,pair,physical,memo={},services={}){
  const {plan,post,baseline,heldReceipts,requestIds,baselineBytes,signal}=evidence;
  const {stock}=pair;
  const before=bindRecoveryBaseline(plan,baselineBytes,requestIds);
  check(same(before,stock.before),'BASELINE');
  const session=stockSession({signal,transport:services.transport,observeHost:services.observeHost});
  const updateLocalDownloadIds=before.state.localDownloadFingerprints?.rows.map(r=>r.downloadId);
  const scope={...plan,updateLocalDownloadIds};
  const first=await session.checkSession(scope,post.snapshot);
  check(same(first.host.main,stock.host.main) && same(first.host.renderer,stock.host.renderer),'HOST');
  memo.disk??=await (services.proveDisk??deploymentProof)({context:post.snapshot.context,baseline},physical);
  const {disk}=memo;
  await disk.recheck();
  const staging=await (services.proveStage??verifyTrackedOwnerPersistedStaging)({plan,heldReceipts});
  check(same(staging,post.staging),'STAGING');
  const downloadMarkers=await readTrackedOwnerMarkers(session.read,plan,before,requestIds);
  check(same(downloadMarkers,stock.downloadMarkers),'MARKERS');
  const {comparison,input}=await captureInitialCacheRegistration(session.read,{
    plan,before,after:stock.after,downloadMarkers,rendererLog:stock.rendererLog,
    requestIds:stock.localInstalls.map(row=>row.attempt.requestId),
  },{run:services.run});
  check(same(input.host,stock.host) && same(comparison,post.comparison),'FRESH_CACHE');
  await session.checkSession(scope,post.snapshot,first);
  await disk.recheck();
  return {generation:first.host.generation,physicalSHA256:disk.physicalSHA256,manifestPin:disk.manifestPin};
}
