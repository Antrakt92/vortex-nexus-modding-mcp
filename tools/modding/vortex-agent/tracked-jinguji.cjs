'use strict';
// A single immutable original. Never take decoder names, payload paths or
// expected member digests from the caller or the remote response.
const filename = 'Jinguji Personal Shopping Service - Full Version-8318-2-11-1773521603.rar';
const sha256 = '41b0992ee6934c044ad66738121b864992a031dd75fe4f5077be4ce24125c135';
const md5 = '0dac2568f4fa3f3456f6b96bd0520332';
const members = Object.freeze([
  Object.freeze({path:'archive/pc/mod/JingujiOnline.archive',bytes:20480,
    sha256:'cc3bb7c0c3869d0f3735feb1a15ae1e07b32ffa6d97582a3ee5bd77306f4d567'}),
  Object.freeze({path:'r6/scripts/JingujiOnline-atelier-store.reds',bytes:10490,
    sha256:'c6b74b824ff973172252f5b8ed68977c0f77e9ae2bd8f80d4432868520ee7565'}),
]);
function matches(args) {
  return args?.gameId==='cyberpunk2077' && args.nexusModId===8318 && args.nexusFileId===139622
    && args.size===17102 && args.sha256===sha256;
}
module.exports=Object.freeze({filename,md5,members,matches});
