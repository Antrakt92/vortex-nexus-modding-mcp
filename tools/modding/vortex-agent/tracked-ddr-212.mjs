import path from 'node:path';

// A separate renderer is reviewed only for this exact archive and output.
export function isPatchedDDR212(plan) {
  const row=plan?.rows?.[0],s=row?.selection,spec=row?.collectionInstallSpec;
  const dll='red4ext/plugins/DDR/DrawDistanceReImagined.dll';
  const script='red4ext/plugins/DDR/scripts/DrawDistanceReImagined.reds';
  const member=(name,sha,md5)=>row.files.some(f=>f?.path===name && f.sha256===sha)
    && spec.fileList.some(f=>f?.path===name && f.md5===md5);
  return plan?.schema==='tracked-owner-patched-launch/1' && plan.appVersion==='2.12.0'
    && plan.gameId==='cyberpunk2077' && Array.isArray(plan.rows) && plan.rows.length===1
    && typeof plan.patchedPayloadFile==='string' && path.isAbsolute(plan.patchedPayloadFile)
    && path.basename(plan.patchedPayloadFile)==='PATCHED-PAYLOAD.json'
    && typeof plan.patchedPayloadSHA256==='string' && /^[a-f0-9]{64}$/.test(plan.patchedPayloadSHA256)
    && row?.format==='zip' && s?.nexusModId===27210 && s.nexusFileId===191569
    && s.version==='1.0.2' && s.size===184392 && s.md5==='8c98f3cced7b8537246408a45f35c5cc'
    && row.archiveSHA256==='522e3460e43cf1be3dfd9abbddadc29abaa3f5f89ab34790198b8dcaf058f410'
    && Array.isArray(row.files) && row.files.length===2
    && Array.isArray(spec?.fileList) && spec.fileList.length===2
    && spec.patches?.[script]==='9C175463' && Object.keys(spec.patches).length===1
    && member(dll,'ee24b09af862eacf3d2d901789066f33719ce3755c9e726238f39d1c44300ea7','8c3e10f47f1b4c2e6dfd52b4b0659099')
    && member(script,'8e06670b1b232369d072f8fff2861b7a4ef20c2657a07771bf6b5352c1a04b1f','f06f94b0603beac5da3f1eee993a2a13');
}
