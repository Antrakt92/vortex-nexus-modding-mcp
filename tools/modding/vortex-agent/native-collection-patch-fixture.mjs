import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const MEMBER_NAME = 'Private Required Patch Member';
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';

// The fixture uses one equal-length diff span. The three BSDIFF40 blocks
// remain ordinary bzip2 streams, as consumed by the stock Vortex patch worker.
const createDiffs = String.raw`
import base64
import binascii
import bz2
import json
import struct
import sys

def build(row):
    source, expected = map(base64.b64decode, row)
    assert source and len(source) == len(expected) and source != expected
    control = bz2.compress(struct.pack("<QQQ", len(source), 0, 0))
    difference = bz2.compress(bytes((new - old) % 256 for old, new in zip(source, expected)))
    extra = bz2.compress(b"")
    header = b"BSDIFF40" + struct.pack("<QQQ", len(control), len(difference), len(expected))
    return {
        "patch": base64.b64encode(header + control + difference + extra).decode("ascii"),
        "crc32": f"{binascii.crc32(source):08X}"
    }

json.dump([build(row) for row in json.load(sys.stdin)], sys.stdout)
`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** Generate inert, fixture-owned payloads and diffs without writing to disk. */
export function makeOwnedBinaryPatchFixture() {
  const assets = ['alpha', 'beta'].map(name => {
    const relativePath = "archive/pc/mod/native_patch_" + name + ".archive";
    const header = "PRIVATE VORTEX PATCH FIXTURE " + name + "\n";
    const body = ("Inert bytes for the " + name + " fixture. Never load this as a real game asset.\n").repeat(64);
    return {relativePath,
      source: Buffer.from(header + 'revision=01\n' + body + '\nmark=01\n'),
      expected: Buffer.from(header + 'revision=02\n' + body + '\nmark=03\n')};
  });
  const compressed = JSON.parse(execFileSync(PYTHON, ['-I', '-S', '-B', '-c', createDiffs], {
    input: JSON.stringify(assets.map(({source, expected}) => [source, expected].map(data => data.toString('base64')))),
    encoding: 'utf8',
    maxBuffer: 64 * 1024,
    timeout: 10_000,
    windowsHide: true,
  }));
  const memberEntries = [], expectedEntries = [], patchEntries = [], patches = {}, files = [];
  for (const [index, {relativePath, source, expected}] of assets.entries()) {
    const patchPath = 'patches/' + MEMBER_NAME + '/' + relativePath + '.diff';
    const patch = Buffer.from(compressed[index].patch, 'base64');
    const sourceCrc32 = compressed[index].crc32;
    memberEntries.push([relativePath, source]);
    expectedEntries.push([relativePath, expected]);
    patchEntries.push([patchPath, patch]);
    patches[relativePath] = sourceCrc32;
    files.push({relativePath, patchPath, sourceCrc32, sourceSize: source.length, expectedSize: expected.length,
      sourceSha256: sha256(source), expectedSha256: sha256(expected), patchSha256: sha256(patch)});
  }
  return {memberName: MEMBER_NAME, memberEntries, expectedEntries, patchEntries, patches, files};
}

export function makeOwnedBinaryPatchCollection(zipFiles, {crcMismatch = false} = {}) {
  if (typeof crcMismatch !== 'boolean') throw TypeError('Fixture CRC mode must be boolean');
  const fixture = makeOwnedBinaryPatchFixture();
  const binaryPatchFiles = fixture.files.map((file, index) => {
    const expectPatched = !(crcMismatch && index === 1);
    const recipeCrc32 = expectPatched ? file.sourceCrc32
      : ((Number.parseInt(file.sourceCrc32, 16) ^ 1) >>> 0).toString(16).toUpperCase().padStart(8, '0');
    return {...file, expectPatched, recipeCrc32};
  });
  const memberArchiveName = 'native-required-patch.zip';
  const collectionName = 'Private Required Patch Wizard Fixture';
  const recipe = Buffer.from(JSON.stringify({
    info: {name: collectionName, description: 'Private offline patch test', author: 'Fixture'},
    mods: [{
      name: fixture.memberName, domainName: 'cyberpunk2077', version: '1.0.0', optional: false, phase: 0,
      source: {type: 'bundle', fileExpression: memberArchiveName, tag: 'private-required-vortex-byte-patch', updatePolicy: 'exact'},
      patches: Object.fromEntries(binaryPatchFiles.map(file => [file.relativePath, file.recipeCrc32])),
    }],
    modRules: [],
  }));
  const memberArchive = zipFiles(fixture.memberEntries);
  const collection = zipFiles([
    ['collection.json', recipe],
    ['bundled/' + memberArchiveName, memberArchive],
    ...fixture.patchEntries,
  ]);
  return {collection, collectionName, recipe, memberArchiveSha256: sha256(memberArchive), binaryPatchFiles, crcMismatch};
}
