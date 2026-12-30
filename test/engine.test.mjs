import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  VERSION,
  formatBytes,
  parseSize,
  fitDimensions,
  chooseQuality,
  crc32,
  makeZip,
  uniqueName,
  extensionFor
} from '../assets/engine.js';

test('formatBytes reads like a file size', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(999), '999 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(204800), '200 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
});

test('parseSize reads the sizes people type', () => {
  assert.equal(parseSize('200kb'), 204800);
  assert.equal(parseSize('200 KB'), 204800);
  assert.equal(parseSize('1.5mb'), 1572864);
  assert.equal(parseSize('900000'), 900000);
  assert.equal(parseSize('0'), null);
  assert.equal(parseSize('big'), null);
  assert.equal(parseSize(''), null);
});

test('fitDimensions keeps the aspect ratio and never enlarges', () => {
  assert.deepEqual(fitDimensions(4000, 3000, 1920, 1920), { width: 1920, height: 1440, scaled: true, factor: 0.48 });
  assert.deepEqual(fitDimensions(3000, 4000, 1920, 1920), { width: 1440, height: 1920, scaled: true, factor: 0.48 });
  assert.deepEqual(fitDimensions(800, 600, 1920, 1920), { width: 800, height: 600, scaled: false, factor: 1 });
  assert.equal(fitDimensions(4000, 3000, 0, 0).scaled, false);
  assert.deepEqual(fitDimensions(4001, 1, 2000, 2000), { width: 2000, height: 1, scaled: true, factor: 2000 / 4001 });
});

test('chooseQuality stops at the top when the picture already fits', async () => {
  let calls = 0;
  const encode = async (quality) => { calls += 1; return { size: 100 * quality, quality }; };
  const result = await chooseQuality(encode, 5000);
  assert.equal(result.quality, 0.95);
  assert.equal(result.met, true);
  assert.equal(calls, 1);
});

test('chooseQuality finds the highest quality under the budget', async () => {
  // A made up encoder whose size grows faster than quality, like a real one.
  const encode = async (quality) => ({ size: Math.round(1000 * quality * quality * 10), quality });
  const result = await chooseQuality(encode, 5000, { steps: 12 });
  assert.equal(result.met, true);
  assert.ok(result.size <= 5000, 'size ' + result.size);
  assert.ok(result.quality > 0.6, 'quality ' + result.quality);
  const next = await encode(Math.min(0.95, result.quality + 0.03));
  assert.ok(next.size > 5000, 'one step better should not have fitted: ' + next.size);
});

test('chooseQuality says so when even the floor does not fit', async () => {
  const encode = async (quality) => ({ size: 9000 + Math.round(quality * 1000), quality });
  const result = await chooseQuality(encode, 5000, { floor: 0.4 });
  assert.equal(result.met, false);
  assert.equal(result.quality, 0.4);
});

test('chooseQuality without a target keeps the top quality', async () => {
  const result = await chooseQuality(async (quality) => ({ size: 1234, quality }), 0);
  assert.equal(result.quality, 0.95);
  assert.equal(result.size, 1234);
});

test('crc32 matches the known value for the check string', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('makeZip writes an archive another tool can open', () => {
  const entries = [
    { name: 'hello.txt', data: new TextEncoder().encode('hello world\n') },
    { name: 'nested/photo name.jpg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3]) }
  ];
  const zip = makeZip(entries, { date: new Date(2026, 11, 30, 4, 5, 6) });
  assert.equal(new DataView(zip.buffer).getUint32(0, true), 0x04034b50);

  const file = path.join(os.tmpdir(), 'squeeze-test.zip');
  fs.writeFileSync(file, zip);
  const listing = execFileSync('python3', ['-c', [
    'import json, zipfile, sys',
    'z = zipfile.ZipFile(sys.argv[1])',
    'bad = z.testzip()',
    'names = z.namelist()',
    'data = [z.read(n).decode("latin-1") for n in names]',
    'print(json.dumps({"bad": bad, "names": names, "first": data[0], "second": list(z.getinfo(names[1]).file_size for _ in [0])[0]}))'
  ].join('\n'), file], { encoding: 'utf8' });
  const result = JSON.parse(listing);
  assert.equal(result.bad, null, 'the archive failed its own check');
  assert.deepEqual(result.names, ['hello.txt', 'nested/photo name.jpg']);
  assert.equal(result.first, 'hello world\n');
  assert.equal(result.second, 8);
  fs.unlinkSync(file);
});

test('uniqueName keeps every entry distinct', () => {
  const taken = new Set();
  assert.equal(uniqueName('photo.jpg', taken), 'photo.jpg');
  assert.equal(uniqueName('photo.jpg', taken), 'photo-2.jpg');
  assert.equal(uniqueName('photo.jpg', taken), 'photo-3.jpg');
  assert.equal(uniqueName('no-extension', taken), 'no-extension');
  assert.equal(uniqueName('no-extension', taken), 'no-extension-2');
});

test('extensionFor maps the output type to a file name ending', () => {
  assert.equal(extensionFor('image/jpeg'), 'jpg');
  assert.equal(extensionFor('image/webp'), 'webp');
  assert.equal(extensionFor('image/png'), 'png');
});

test('the version in the code is the version in package.json', async () => {
  const { readFile } = await import('node:fs/promises');
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
});
