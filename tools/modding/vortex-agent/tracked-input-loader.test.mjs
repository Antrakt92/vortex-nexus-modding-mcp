import assert from 'node:assert/strict';
import test from 'node:test';
import {inputLoaderProjection,withTrackedOwnerArchive} from './tracked-native-payload.mjs';

const selection={nexusModId:4575,nexusFileId:191443,version:'0.2.7',size:500167,
  md5:'17f5eb5451d944a10bda2e587ad61767'};
const files=[
  {
    "path": "red4ext/plugins/input_loader/inputUserMappings.xml",
    "bytes": 400,
    "sha256": "68c8d86ce1f48c06e48da44d53b4fad8b7552dcb275ea640380303b76b037e87"
  },
  {
    "path": "red4ext/plugins/input_loader/input_loader.dll",
    "bytes": 1660416,
    "sha256": "a638cca299360ecf297a364b5261baf6d1ce2ac2964630c10214ea4c2b0b56e9"
  },
  {
    "path": "red4ext/plugins/input_loader/license.md",
    "bytes": 1072,
    "sha256": "9284f10a3ebe703a61c9c8ab0c1c889fddf8276405d2ac33c7377537d1cde448"
  },
  {
    "path": "red4ext/plugins/input_loader/readme.md",
    "bytes": 3171,
    "sha256": "d00a7467800cf8e4755940b005533ba6fa1071485c76f457a4ed86ec46438a24"
  },
  {
    "path": "engine/config/platform/pc/input_loader.ini",
    "bytes": 110,
    "sha256": "5da4c3350381e5cc07b74ee3eafad7e705b64c11efd1df0769d95f6a7d442acd"
  }
];
const row={selection,format:'zip',files,
  archiveSHA256:'7a0b1a6288c19ccd01d6bf7cb5c3928964f70e9bc4eae5b978c70011f549ff63'};

test('only the exact five managed Input Loader paths qualify, independent of order',()=>{
  assert.equal(inputLoaderProjection('2.12.0',{...row,files:[...files].reverse()}),true);
  assert.equal(inputLoaderProjection('2.12.0',{...row,archiveSHA256:'a'.repeat(64),
    selection:{nexusModId:32312,nexusFileId:191473}}),false);
  assert.throws(()=>inputLoaderProjection('2.11.0',row),/INPUT_LOADER_SCOPE/);
});

test('rejects retargeting or changing the stage projection before decoding',()=>{
  for(const delta of [
    {archiveSHA256:'0'.repeat(64)},{format:'rar5'},
    ...[{nexusModId:1},{nexusFileId:2},{version:'0.2.8'},{md5:'0'.repeat(32)},{size:1}]
      .map(change=>({selection:{...selection,...change}})),
    {files:files.slice(1)},{files:[...files,files[0]]},
    ...[{path:'r6/cache/inputUserMappings.xml'},{path:'r6/cache/inputContexts.xml'},
      {sha256:'0'.repeat(64)},{bytes:1}].map(change=>({files:[{...files[0],...change},...files.slice(1)]})),
  ])assert.throws(()=>withTrackedOwnerArchive('unused','2.12.0',{...row,...delta},()=>assert.fail()),
    /INPUT_LOADER_SCOPE/);
});
