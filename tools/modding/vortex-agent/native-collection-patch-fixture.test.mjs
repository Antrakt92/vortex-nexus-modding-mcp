import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {makeOwnedBinaryPatchCollection, makeOwnedBinaryPatchFixture} from './native-collection-patch-fixture.mjs';
import probe from './native-collection-patch-probe.cjs';

const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
// Decode both fixtures as an ordinary BSDIFF40 reader would. Generation is
// independent of the reader's parsing, signed offset handling and cursors.
const applyDiffs = String.raw`
import base64
import bz2
import json
import sys
import zlib

def offset(word):
    assert len(word) == 8
    value = int.from_bytes(word, "little")
    magnitude = value & ((1 << 63) - 1)
    return -magnitude if value >> 63 else magnitude

def apply(row):
    original, patch = map(base64.b64decode, row)
    assert patch[:8] == b"BSDIFF40"
    control_size, diff_size, output_size = (offset(patch[i:i+8]) for i in (8, 16, 24))
    diff_start = 32 + control_size
    extra_start = diff_start + diff_size
    assert 32 < diff_start < extra_start < len(patch)
    control = bz2.decompress(patch[32:diff_start])
    difference = bz2.decompress(patch[diff_start:extra_start])
    extra = bz2.decompress(patch[extra_start:])
    assert len(control) % 24 == 0
    old_position = diff_position = extra_position = 0
    output = bytearray()
    for span in range(0, len(control), 24):
        added, copied, seek = (offset(control[i:i+8]) for i in range(span, span + 24, 8))
        assert 0 <= added <= len(difference) - diff_position
        assert 0 <= copied <= len(extra) - extra_position
        assert 0 <= old_position <= len(original) - added
        output.extend((difference[diff_position + i] + original[old_position + i]) & 255 for i in range(added))
        output.extend(extra[extra_position:extra_position + copied])
        old_position += added + seek
        diff_position += added
        extra_position += copied
    assert len(output) == output_size
    assert diff_position == len(difference) and extra_position == len(extra)
    return [base64.b64encode(output).decode("ascii"), f"{zlib.crc32(original):08X}"]

json.dump([apply(row) for row in json.load(sys.stdin)], sys.stdout)
`;
const hash = data => createHash('sha256').update(data).digest('hex');

test('owned collection patch diffs independently reconstruct both exact outputs', () => {
  const fixture = makeOwnedBinaryPatchFixture();
  const names = ['alpha', 'beta'].map(name => 'archive/pc/mod/native_patch_' + name + '.archive');
  assert.deepEqual(fixture.memberEntries.map(([name]) => name), names);
  assert.deepEqual(fixture.expectedEntries.map(([name]) => name), names);
  assert.deepEqual(fixture.patchEntries.map(([name]) => name),
    names.map(name => 'patches/' + fixture.memberName + '/' + name + '.diff'));
  assert.deepEqual(Object.keys(fixture.patches), names);
  const pairs = fixture.memberEntries.map(([,source], index) =>
    [source, fixture.patchEntries[index][1]].map(data => data.toString('base64')));
  const outputs = JSON.parse(execFileSync(PYTHON, ['-I', '-S', '-B', '-c', applyDiffs], {
    input: JSON.stringify(pairs),
    encoding: 'utf8',
    maxBuffer: 64 * 1024,
    timeout: 10_000,
    windowsHide: true,
  }));
  assert.equal(outputs.length, 2);
  for (const [index, file] of fixture.files.entries()) {
    const [, source] = fixture.memberEntries[index], [, expected] = fixture.expectedEntries[index];
    const [patchPath, patch] = fixture.patchEntries[index], [decoded, crc32] = outputs[index];
    assert.deepEqual(Buffer.from(decoded, 'base64'), expected);
    assert.notDeepEqual(source, expected);
    assert.equal(file.relativePath, names[index]);
    assert.equal(file.patchPath, patchPath);
    assert.equal(file.sourceCrc32, crc32);
    assert.equal(fixture.patches[file.relativePath], crc32);
    assert.match(crc32, /^[A-F0-9]{8}$/);
    assert.equal(file.sourceSha256, hash(source));
    assert.equal(file.expectedSha256, hash(expected));
    assert.equal(file.patchSha256, hash(patch));
    assert.equal(file.sourceSize, source.length);
    assert.equal(file.expectedSize, expected.length);
    // These assets stay within the stock authoring limit for binary patches.
    assert.ok(patch.length - 130 <= source.length * 0.2);
  }
});

test('fixture data is stable between runs and independent of caller edits', () => {
  const fixture = makeOwnedBinaryPatchFixture();
  assert.deepEqual(makeOwnedBinaryPatchFixture(), fixture);
  fixture.memberEntries[0][1].fill(0);
  fixture.patchEntries[0][1].fill(0);
  const fresh = makeOwnedBinaryPatchFixture();
  assert.equal(hash(fresh.memberEntries[0][1]), fresh.files[0].sourceSha256);
  assert.equal(hash(fresh.patchEntries[0][1]), fresh.files[0].patchSha256);
});

test('native recipe carries only the original inputs in the required bundle and diffs separately', () => {
  const encode = entries => Buffer.from(JSON.stringify(entries.map(([name, bytes]) => [name, bytes.toString('base64')])));
  const read = bytes => Object.fromEntries(JSON.parse(bytes.toString()).map(([name, data]) => [name, Buffer.from(data, 'base64')]));
  const fixture = makeOwnedBinaryPatchCollection(encode);
  const outer = read(fixture.collection);
  const config = JSON.parse(outer['collection.json']);
  assert.equal(config.info.name, fixture.collectionName);
  assert.equal(config.mods.length, 1);
  const [member] = config.mods;
  assert.equal(member.optional, false);
  assert.equal(member.phase, 0);
  assert.equal(member.source.type, 'bundle');
  const bundled = outer['bundled/' + member.source.fileExpression];
  assert.equal(hash(bundled), fixture.memberArchiveSha256);
  const inner = read(bundled);
  assert.equal(Object.keys(inner).length, 2);
  assert.equal(Object.keys(outer).length, 4);
  for (const row of fixture.binaryPatchFiles) {
    assert.equal(hash(inner[row.relativePath]), row.sourceSha256);
    assert.equal(member.patches[row.relativePath], row.sourceCrc32);
    assert.equal(row.recipeCrc32, row.sourceCrc32);
    assert.equal(row.expectPatched, true);
    assert.equal(hash(outer[row.patchPath]), row.patchSha256);
  }
});

test('paired CRC fixture changes only beta recipe CRC and leaves both original archives and diffs intact', () => {
  const recorded = [];
  const encode = entries => {
    recorded.push(entries);
    return Buffer.from(JSON.stringify(entries.map(([name, bytes]) => [name, bytes.toString('base64')])));
  };
  const control = makeOwnedBinaryPatchCollection(encode);
  const mismatch = makeOwnedBinaryPatchCollection(encode, {crcMismatch: true});
  assert.equal(control.crcMismatch, false);
  assert.equal(mismatch.crcMismatch, true);
  assert.equal(control.memberArchiveSha256, mismatch.memberArchiveSha256);
  assert.deepEqual(recorded[0], recorded[2]);
  assert.deepEqual(recorded[1].slice(1), recorded[3].slice(1));
  assert.deepEqual(control.binaryPatchFiles[0], mismatch.binaryPatchFiles[0]);
  const expected = structuredClone(control.binaryPatchFiles[1]);
  expected.expectPatched = false;
  expected.recipeCrc32 = mismatch.binaryPatchFiles[1].recipeCrc32;
  assert.match(expected.recipeCrc32, /^[0-9A-F]{8}$/);
  assert.equal(Number.parseInt(expected.recipeCrc32, 16) ^ Number.parseInt(expected.sourceCrc32, 16), 1);
  assert.deepEqual(mismatch.binaryPatchFiles[1], expected);
  const config = JSON.parse(control.recipe);
  config.mods[0].patches[expected.relativePath] = expected.recipeCrc32;
  assert.deepEqual(config, JSON.parse(mismatch.recipe));
  assert.throws(() => makeOwnedBinaryPatchCollection(encode, {crcMismatch: 'false'}), /must be boolean/);
});

test('patch result differentiates correct bytes, a stale original deployment, and different physical files', async () => {
  const {files} = makeOwnedBinaryPatchFixture();
  const staged = files.map((file, index) => ({size: file.expectedSize, sha256: file.expectedSha256, id: '1:' + index, links: 2}));
  const deployed = [{...staged[0], sha256: files[0].sourceSha256, id: '0:0'}, {...staged[1], id: '0:1'}];
  assert.deepEqual(probe.classify(files, staged.map((file, index) => ({staged: file, deployed: deployed[index]})))
    .map(({relativePath, ...result}) => result), [
    {staged: 'expected', deployed: 'original', hardlinked: false},
    {staged: 'expected', deployed: 'expected', hardlinked: false},
  ]);
  assert.ok(probe.classify(files, staged.map(file => ({staged: file, deployed: file}))).every(result => result.hardlinked));
  await assert.rejects(probe.runOwnedPatchProbe({input: {}, probe: {}}), /FIXTURE_BOUNDARY/);
});
