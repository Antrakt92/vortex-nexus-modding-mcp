import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// The released renderer uses the original single-document reader. The
// offline comparison client has a separate budget for joined snapshots.
export function rendererStrictJSON(source) {
  const hash=text=>createHash('sha256').update(text).digest('hex');
  const patch=readFileSync(new URL('./native-patches/vortex-2.12.0/legacy-strict-json.patch',import.meta.url),'utf8');
  assert.equal(hash(source),'50d9873721d1790e6872b6bf5b0e69f4a741c3b02337773fa0c83c9c0fe12157');
  assert.equal(hash(patch),'80441e9ac247bbdf5e7187239cacaeabf77119efce16dedca9e5cbd58a2b53ee');
  const original=applyExact(source,patch,'src/renderer/src/strict-json.cjs');
  assert.equal(hash(original),'da505c1dab4681950fba5f0fa0324ac33ee92b79c90656a7ee872686de655922');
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
