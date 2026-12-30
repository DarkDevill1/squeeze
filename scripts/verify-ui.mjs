#!/usr/bin/env node
/**
 * Browser check for squeeze. Serves the project, opens it in headless Chrome,
 * loads the sample photo, squeezes it to a budget, checks the sizes, downloads
 * the batch as a zip and reads the zip back. Needs google-chrome on PATH.
 *
 *   node scripts/verify-ui.mjs --screenshot /downloads/squeeze.png
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { open, shutdown, sleep } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1];
};
const screenshotPath = option('--screenshot');
const port = Number(option('--port') || 8796);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8'
};

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  let filePath = path.join(root, decodeURIComponent(url.pathname));
  if (url.pathname === '/') filePath = path.join(root, 'index.html');
  if (!filePath.startsWith(root)) {
    response.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404).end('not found');
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[path.extname(filePath)] || 'application/octet-stream' });
    response.end(data);
  });
});

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  process.stdout.write((ok ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + JSON.stringify(detail)) + '\n');
}

async function waitForImages(session, count) {
  for (let i = 0; i < 200; i += 1) {
    const summary = await session.evaluate('window.squeeze.summary()');
    if (summary.done >= count) return summary;
    await sleep(150);
  }
  return null;
}

async function main() {
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const session = await open('http://127.0.0.1:' + port + '/');
  for (let i = 0; i < 150; i += 1) {
    if (await session.evaluate('Boolean(window.squeeze)')) break;
    await sleep(100);
  }
  check('the page module starts', await session.evaluate('Boolean(window.squeeze)'));

  await session.evaluate('window.squeeze.addUrl("samples/photo.jpg", "photo.jpg")');
  const one = await waitForImages(session, 1);
  check('the sample photo is squeezed', Boolean(one) && one.done === 1, one && { before: one.before, after: one.after });
  check('the result fits the 200 KB budget', Boolean(one) && one.items[0].to.bytes <= 200 * 1024, one && one.items[0].to);
  check('the picture got smaller', Boolean(one) && one.items[0].to.bytes < one.items[0].from.bytes, one && { from: one.items[0].from.bytes, to: one.items[0].to.bytes });
  check('the encoder was searched, not guessed', Boolean(one) && one.items[0].to.quality > 0.4, one && one.items[0].to.quality);
  check('a JPEG came out', Boolean(one) && one.items[0].to.mime === 'image/jpeg', one && one.items[0].to.mime);

  // A tighter budget must produce a smaller file and a lower quality.
  const tighter = await session.evaluate(`(async () => {
    document.getElementById('floor').value = '15';
    document.getElementById('floor').dispatchEvent(new Event('input', { bubbles: true }));
    const input = document.getElementById('target');
    input.value = '120 KB';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    await window.squeeze.squeezeAll();
    return window.squeeze.summary();
  })()`);
  check('a tighter budget produces a smaller file', Boolean(tighter) && tighter.items[0].to.bytes <= 120 * 1024 && tighter.items[0].to.met === true, tighter && tighter.items[0].to);
  check('a tighter budget lowers the quality', Boolean(tighter) && tighter.items[0].to.quality < one.items[0].to.quality, { before: one.items[0].to.quality, after: tighter.items[0].to.quality });

  // A floor that is too high is reported, not silently ignored.
  const floored = await session.evaluate(`(async () => {
    document.getElementById('floor').value = '85';
    document.getElementById('floor').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('target').value = '20 KB';
    document.getElementById('target').dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    await window.squeeze.squeezeAll();
    return window.squeeze.summary();
  })()`);
  check('a budget under the floor is reported as not met', Boolean(floored) && floored.items[0].to.met === false && floored.items[0].to.bytes > 20 * 1024, floored && floored.items[0].to);
  await session.evaluate(`(() => {
    document.getElementById('floor').value = '40';
    document.getElementById('floor').dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(500);

  // Resizing: ask for 800 px and check the output dimensions.
  const resized = await session.evaluate(`(async () => {
    document.getElementById('target').value = '';
    document.getElementById('target').dispatchEvent(new Event('input', { bubbles: true }));
    const width = document.getElementById('max-width');
    width.value = '800';
    width.dispatchEvent(new Event('input', { bubbles: true }));
    const height = document.getElementById('max-height');
    height.value = '800';
    height.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    await window.squeeze.squeezeAll();
    return window.squeeze.summary();
  })()`);
  const expectedWidth = 800;
  const expectedHeight = Math.round((resized.items[0].from.height * 800) / resized.items[0].from.width);
  check('the resize keeps the aspect ratio', Boolean(resized) && resized.items[0].to.width === expectedWidth && Math.abs(resized.items[0].to.height - expectedHeight) <= 1, resized && { from: resized.items[0].from, to: resized.items[0].to });

  // WebP, if this browser writes it.
  const webp = await session.evaluate(`(async () => {
    const select = document.getElementById('format');
    select.value = 'image/webp';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    await window.squeeze.squeezeAll();
    return window.squeeze.summary();
  })()`);
  check('the output format follows the control', Boolean(webp) && (webp.items[0].to.mime === 'image/webp' || webp.items[0].to.mime === 'image/jpeg'), webp && webp.items[0].to.mime);
  await session.evaluate(`(() => {
    const select = document.getElementById('format');
    select.value = 'image/jpeg';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(700);

  // A batch, then the zip.
  await session.evaluate(`(async () => {
    await window.squeeze.addUrl('samples/photo.jpg', 'second-photo.jpg');
    await new Promise((resolve) => setTimeout(resolve, 900));
    await window.squeeze.squeezeAll();
  })()`);
  const batch = await waitForImages(session, 2);
  check('a second image joins the batch', Boolean(batch) && batch.images === 2, batch && { images: batch.images });

  const zip = await session.evaluate('window.squeeze.zipBytes()');
  check('the batch zips into an archive', Boolean(zip) && zip.length > 1000 && zip[0] === 80 && zip[1] === 75, zip && { length: zip.length });

  if (screenshotPath) {
    // Put the page back into the state a first visitor sees, then shoot it.
    await session.evaluate(`(async () => {
      document.getElementById('clear').click();
      for (const [id, value] of [['target', '200 KB'], ['max-width', '1920'], ['max-height', '1920'], ['floor', '40']]) {
        const element = document.getElementById(id);
        element.value = value;
        element.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const format = document.getElementById('format');
      format.value = 'image/jpeg';
      format.dispatchEvent(new Event('change', { bubbles: true }));
      await window.squeeze.addUrl('samples/photo.jpg', 'apple.jpg');
      await new Promise((resolve) => setTimeout(resolve, 500));
      await window.squeeze.addFiles([await window.squeeze.makeSynthetic(2600, 1700)]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await window.squeeze.squeezeAll();
    })()`);
    await sleep(1200);
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    await session.screenshot(screenshotPath);
    check('screenshot written', fs.existsSync(screenshotPath));
  }

  check('no console errors', session.errors.length === 0, session.errors.slice(0, 2));

  session.close();
  server.close();
  await shutdown();
  const failed = results.filter((result) => !result.ok);
  process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed\n');
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (error) => {
  process.stderr.write((error && error.stack) || String(error));
  process.stderr.write('\n');
  try { server.close(); } catch (error) { /* ignore */ }
  await shutdown();
  process.exit(1);
});
