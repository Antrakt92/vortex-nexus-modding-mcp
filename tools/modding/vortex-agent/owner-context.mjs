import {win32} from 'node:path';
import {ROOTS,validateContext} from './plan-contract.mjs';

export const ownerKey=value=>value.normalize('NFC').toUpperCase();

export function safeComponent(part) {
  return typeof part==='string' && part.length>0 && part.length<=255
    && !/[. ]$|[<>:"/\\|?*\x00-\x1f\x7f]|~\d+(?:\.|$)/.test(part)
    && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part);
}

export function reviewContext(context,code) {
  const validated=validateContext(context);
  const folders=ROOTS.map(k=>{
    const raw=context[k];
    const parts=raw.slice(3).replace(/[\\/]$/, '').split(/[\\/]/);
    if(parts.some(part=>!safeComponent(part))) throw Error(code);
    return ownerKey(win32.resolve(raw));
  });
  const ids=ROOTS.map(k=>context.filesystemIds[k]);
  if (new Set(folders).size!==3 || new Set(ids).size!==3
    || ids.some(id=>!/^(?:0|[1-9]\d*):[1-9]\d*$/.test(id))
    || folders.some((dir,i)=>folders.some((other,j)=>i!==j && other.startsWith(dir+'\\')))) throw Error(code);
  return validated;
}
