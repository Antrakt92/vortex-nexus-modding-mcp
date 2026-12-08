import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';

const decoderDirectory = process.env.VORTEX_TRACKED_RAR_DECODER_DIRECTORY;
const stockDecoder = {
  '7z.exe': '417b71232deb91a595f38e7044a366286440e6dac588828bc4d0286882ac5096',
  '7z.dll': 'bbd705e3b58ca7677c1e9e67473f166a6712da034dcb567d571fbb67507a443f',
};
const member = 'r6/scripts/tracked_rar_fixture.reds';
const contents = Buffer.from('// Synthetic archive fixture for Vortex MCP tests.\n');

function rarHeader(type, flags, body = Buffer.alloc(0)) {
  const header = Buffer.alloc(7 + body.length);
  header[2] = type;
  header.writeUInt16LE(flags, 3);
  header.writeUInt16LE(header.length, 5);
  body.copy(header, 7);
  header.writeUInt16LE(crc32(header.subarray(2)) & 0xffff, 0);
  return header;
}

function storedRarFixture() {
  const marker = Buffer.from('526172211a0700', 'hex');
  const archiveHeader = rarHeader(0x73, 0, Buffer.alloc(6));
  const name = Buffer.from(member, 'ascii');
  const file = Buffer.alloc(25 + name.length);
  file.writeUInt32LE(contents.length, 0); // Packed size (also LONG_BLOCK add size).
  file.writeUInt32LE(contents.length, 4);
  file[8] = 2; // Windows host OS.
  file.writeUInt32LE(crc32(contents), 9);
  file.writeUInt32LE(0x00210000, 13); // DOS date 1980-01-01.
  file[17] = 20;
  file[18] = 0x30; // Stored, without encryption or compression.
  file.writeUInt16LE(name.length, 19);
  file.writeUInt32LE(0x20, 21); // Ordinary file with the Windows archive attribute.
  name.copy(file, 25);
  const fileHeader = rarHeader(0x74, 0x8000, file);
  const contentOffset = marker.length + archiveHeader.length + fileHeader.length;
  return {
    bytes: Buffer.concat([marker, archiveHeader, fileHeader, contents, rarHeader(0x7b, 0)]),
    contentOffset,
  };
}

test('pinned Vortex 2.11 Windows decoder lists, tests and extracts a stored RAR fixture', {
  skip: process.platform !== 'win32' || !decoderDirectory
    ? 'requires VORTEX_TRACKED_RAR_DECODER_DIRECTORY pointing to the pinned Windows decoder'
    : false,
}, async t => {
  assert.ok(path.isAbsolute(decoderDirectory));
  for (const [name, expected] of Object.entries(stockDecoder)) {
    const file = path.join(decoderDirectory, name);
    assert.ok((await fs.lstat(file)).isFile());
    assert.equal(createHash('sha256').update(await fs.readFile(file)).digest('hex'), expected, name);
  }
  const exe = path.join(decoderDirectory, '7z.exe');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vortex-tracked-rar-'));
  const archive = path.join(directory, 'owned-fixture.rar');
  const corrupt = path.join(directory, 'corrupt-fixture.rar');
  const truncated = path.join(directory, 'truncated-fixture.rar');
  t.after(async () => {
    for (const file of [archive, corrupt, truncated]) {
      await fs.unlink(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await fs.rmdir(directory);
  });
  const { bytes, contentOffset } = storedRarFixture();
  await fs.writeFile(archive, bytes, { flag: 'wx' });
  const options = { timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024, cwd: directory };
  const run = (command, switches, file, entry = []) =>
    execFileSync(exe, [command, '-bd', ...switches, '--', file, ...entry], options);
  const listing = run('l', ['-slt'], archive).toString('utf8').replaceAll('\r\n', '\n');
  assert.match(listing, /^Type = Rar$/m);
  assert.ok(listing.replaceAll('\\', '/').includes('Path = ' + member + '\n'));
  assert.match(listing, /^Encrypted = -$/m);
  run('t', [], archive);
  assert.deepEqual(run('x', ['-so'], archive, [member]), contents);

  const badCrc = Buffer.from(bytes);
  badCrc[contentOffset] ^= 0x01;
  await fs.writeFile(corrupt, badCrc, { flag: 'wx' });
  await fs.writeFile(truncated, bytes.subarray(0, contentOffset + 1), { flag: 'wx' });
  for (const bad of [corrupt, truncated]) {
    const result = spawnSync(exe, ['t', '-bd', '--', bad], { ...options, stdio: 'ignore' });
    assert.ifError(result.error);
    assert.notEqual(result.status, null);
    assert.notEqual(result.status, 0);
  }
});
