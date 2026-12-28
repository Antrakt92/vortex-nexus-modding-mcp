import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Rebuild the reviewed renderer inputs without newer client-only helpers.
// Check both endpoints and the exact transformation before any version-specific patch.
const rendererInputs=new Map([
  ['src/renderer/src/strict-json.cjs', {
    patch:'legacy-strict-json.patch',
    input:'50d9873721d1790e6872b6bf5b0e69f4a741c3b02337773fa0c83c9c0fe12157',
    patchSHA256:'80441e9ac247bbdf5e7187239cacaeabf77119efce16dedca9e5cbd58a2b53ee',
    output:'da505c1dab4681950fba5f0fa0324ac33ee92b79c90656a7ee872686de655922',
  }],
  ['src/renderer/src/immutable-records.mjs', {
    patch:'legacy-immutable-records.patch',
    input:'74a3d983e539843898d131ab9b852487a78f5fa70c31ae6e148154dc510707d6',
    patchSHA256:'b31418d193079f3a24f17bcdd05da9104471f6242829585b5c0791ece2207501',
    output:'2ded0c033a09469a0eaf3a589e6f0b6c73899a9f3ffce3e030d61004eee15cbc',
  }],
  ['src/renderer/src/collection-release-state.cjs', {
    patch:'legacy-before-cleanup.patch',
    input:'02e468c17a2728d50659dca895e07128dc43ceca89f0b0fc3cec87ee581f08dd',
    patchSHA256:'7878b68612c557e9bb8c18ee107f5c0d3055acdf9038f8b19fd2a4be95a5a27c',
    output:'8e13d9068c096f6c10c8c9ee81775712dce266aefca53e8017f729f4a4a71cc0',
  }],
]);
export function rendererSource(file,source) {
  const pins=rendererInputs.get(file);
  if (!pins) return source;
  const hash=text=>createHash('sha256').update(text).digest('hex');
  assert.equal(hash(source),pins.input,file);
  const patch=readFileSync(new URL('./native-patches/vortex-2.12.0/'+pins.patch,import.meta.url),'utf8');
  assert.equal(hash(patch),pins.patchSHA256,pins.patch);
  const original=applyExact(source,patch,file);
  assert.equal(hash(original),pins.output,file);
  return original;
}

// Deliberately strict, single-file unified diff reader. No subprocess, fuzz,
// filesystem output or relaxed input fingerprint is involved in applying it.
export function hunks(diff, file) {
  const lines = diff.split('\n');
  assert.equal(lines.pop(), '', 'patch must end with LF');
  assert.equal(lines.shift(), `--- a/${file}`);
  assert.equal(lines.shift(), `+++ b/${file}`);
  const result = [];
  while (lines.length) {
    const match = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines.shift());
    assert.ok(match, 'exact unified hunk header required');
    const [oldStart, oldCount, newStart, newCount] = match.slice(1).map(Number);
    const body = [];
    while (lines.length && !lines[0].startsWith('@@ ')) {
      const line = lines.shift();
      assert.ok(/^[ +\-]/.test(line), 'invalid hunk line');
      body.push(line);
    }
    assert.equal(body.filter(line => line[0] !== '+').length, oldCount);
    assert.equal(body.filter(line => line[0] !== '-').length, newCount);
    result.push({ oldStart, oldCount, newStart, newCount, body });
  }
  assert.ok(result.length);
  return result;
}

export function applyExact(source, diff, file) {
  const input = source.split('\n');
  assert.equal(input.pop(), '', 'input must end with LF');
  const output = [];
  let cursor = 0;
  for (const hunk of hunks(diff, file)) {
    const start = hunk.oldStart - 1;
    assert.ok(start >= cursor && start <= input.length, 'overlap or range');
    output.push(...input.slice(cursor, start));
    cursor = start;
    assert.equal(output.length, hunk.newStart - 1, 'new offset');
    for (const line of hunk.body) {
      if (line[0] !== '+') assert.equal(input[cursor++], line.slice(1), 'exact hunk context');
      if (line[0] !== '-') output.push(line.slice(1));
    }
  }
  output.push(...input.slice(cursor));
  return output.join('\n') + '\n';
}

export function extractClassDeclaration(source) {
  const stripped = stripTypeScriptTypes(source, { mode: 'transform' });
  const start = stripped.indexOf('class InstallManager {');
  const end = stripped.lastIndexOf('export default InstallManager;');
  assert.ok(start >= 0 && end > start);
  return stripped.slice(start, end);
}
