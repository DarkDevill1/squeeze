import {
  VERSION,
  formatBytes,
  parseSize,
  fitDimensions,
  chooseQuality,
  makeZip,
  uniqueName,
  extensionFor
} from './engine.js';

const $ = (id) => document.getElementById(id);
const state = { items: [], nextId: 1, running: false };

$('version').textContent = 'v' + VERSION;
$('footer-version').textContent = 'v' + VERSION;

function setStatus(message) {
  const status = $('status');
  status.textContent = message;
  status.hidden = !message;
}

/* ------------------------------------------------------------------ input */

async function addFiles(files) {
  const list = Array.from(files).filter((file) => /^image\//.test(file.type));
  if (!list.length) {
    setStatus('Those are not images.');
    return;
  }
  for (const file of list) {
    try {
      const bitmap = await createImageBitmap(file);
      state.items.push({
        id: state.nextId++,
        name: file.name,
        source: file,
        bitmap,
        width: bitmap.width,
        height: bitmap.height,
        bytes: file.size,
        type: file.type,
        out: null
      });
    } catch (error) {
      setStatus('Could not read ' + file.name + ': ' + error.message);
    }
  }
  $('drop').hidden = true;
  $('results').hidden = false;
  await squeezeAll();
}

async function addUrl(url, name) {
  const response = await fetch(url, { cache: 'no-store' });
  const blob = await response.blob();
  const file = new File([blob], name, { type: blob.type || 'image/jpeg' });
  await addFiles([file]);
}

/** A big picture made in the page, for the sample batch. */
async function makeSynthetic(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#2b3a67');
  gradient.addColorStop(0.5, '#c96f4a');
  gradient.addColorStop(1, '#f0d9a8');
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  // Grain, so the encoder has real detail to throw away.
  const image = context.getImageData(0, 0, width, height);
  for (let i = 0; i < image.data.length; i += 4) {
    const noise = (Math.random() - 0.5) * 60;
    image.data[i] = Math.max(0, Math.min(255, image.data[i] + noise));
    image.data[i + 1] = Math.max(0, Math.min(255, image.data[i + 1] + noise));
    image.data[i + 2] = Math.max(0, Math.min(255, image.data[i + 2] + noise));
  }
  context.putImageData(image, 0, 0);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  return new File([blob], 'generated-' + width + 'x' + height + '.jpg', { type: 'image/jpeg' });
}

/* ------------------------------------------------------------------ work */

function settings() {
  return {
    target: parseSize($('target').value),
    maxWidth: Number($('max-width').value) || 0,
    maxHeight: Number($('max-height').value) || 0,
    mime: $('format').value,
    floor: Math.max(0.1, Math.min(0.9, (Number($('floor').value) || 40) / 100))
  };
}

function drawTo(bitmap, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  if (settings().mime === 'image/jpeg') {
    // JPEG has no transparency, so a transparent PNG would come out black.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

function encodeCanvas(canvas, mime, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mime, quality);
  });
}

async function squeezeOne(item, options) {
  const size = fitDimensions(item.width, item.height, options.maxWidth, options.maxHeight);
  const canvas = drawTo(item.bitmap, size.width, size.height);
  const mime = options.mime;

  // PNG has no quality dial: the only lever is the size of the picture.
  if (mime === 'image/png') {
    const blob = await encodeCanvas(canvas, mime);
    return {
      blob,
      bytes: blob ? blob.size : 0,
      width: size.width,
      height: size.height,
      quality: null,
      met: !options.target || (blob && blob.size <= options.target),
      attempts: 1,
      mime
    };
  }

  let fallback = false;
  const encode = async (quality) => {
    const blob = await encodeCanvas(canvas, mime, quality);
    if (!blob) {
      // A browser that cannot write this type returns null; fall back to JPEG.
      fallback = true;
      const jpeg = await encodeCanvas(canvas, 'image/jpeg', quality);
      return { size: jpeg ? jpeg.size : 0, blob: jpeg, mime: 'image/jpeg' };
    }
    return { size: blob.size, blob, mime };
  };

  const result = await chooseQuality(encode, options.target, { floor: options.floor });
  return {
    blob: result.blob,
    bytes: result.size,
    width: size.width,
    height: size.height,
    quality: result.quality,
    met: result.met,
    attempts: result.attempts,
    mime: fallback ? 'image/jpeg' : mime,
    scaled: size.scaled
  };
}

async function squeezeAll() {
  if (state.running) return;
  state.running = true;
  const options = settings();
  const started = performance.now();
  $('run').textContent = 'Squeezing...';
  for (const item of state.items) {
    item.out = await squeezeOne(item, options);
    render();
  }
  state.running = false;
  $('run').textContent = 'Squeeze again';
  render();
  $('note').textContent = 'Took ' + Math.round(performance.now() - started) + ' ms for ' + state.items.length + ' image' + (state.items.length === 1 ? '' : 's');
}

/* ---------------------------------------------------------------- render */

function render() {
  const list = $('files');
  list.innerHTML = '';
  for (const item of state.items) {
    const row = document.createElement('div');
    row.className = 'file';

    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    if (item.out && item.out.blob) {
      if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
      item.thumbUrl = URL.createObjectURL(item.out.blob);
      thumb.style.backgroundImage = 'url(' + item.thumbUrl + ')';
    }

    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = item.name;
    const sizes = document.createElement('div');
    sizes.className = 'sizes';
    const out = item.out;
    if (out) {
      const saved = item.bytes ? Math.round((1 - out.bytes / item.bytes) * 100) : 0;
      sizes.innerHTML = formatBytes(item.bytes) + ' to <b>' + formatBytes(out.bytes) + '</b> · ' +
        item.width + 'x' + item.height + ' to ' + out.width + 'x' + out.height +
        (out.quality === null ? '' : ' · quality ' + Math.round(out.quality * 100) + '%') +
        ' · ' + (saved >= 0 ? saved + '% smaller' : Math.abs(saved) + '% bigger');
    } else {
      sizes.textContent = formatBytes(item.bytes) + ' · ' + item.width + 'x' + item.height;
    }
    meta.append(name, sizes);

    const side = document.createElement('div');
    if (out) {
      const badge = document.createElement('span');
      const saved = item.bytes ? 1 - out.bytes / item.bytes : 0;
      badge.className = 'save' + (!out.met ? ' fail' : saved < 0.1 ? ' warn' : '');
      badge.textContent = !out.met ? 'could not reach the budget'
        : saved < 0.1 ? 'already small' : Math.round(saved * 100) + '% smaller';
      side.append(badge);
      const link = document.createElement('button');
      link.className = 'secondary small';
      link.textContent = 'Download';
      link.addEventListener('click', () => downloadItem(item));
      side.append(link);
    }
    row.append(thumb, meta, side);
    list.append(row);
  }
  renderTotals();
}

function renderTotals() {
  const totals = $('totals');
  totals.innerHTML = '';
  const done = state.items.filter((item) => item.out);
  if (!done.length) return;
  const before = done.reduce((sum, item) => sum + item.bytes, 0);
  const after = done.reduce((sum, item) => sum + item.out.bytes, 0);
  const missed = done.filter((item) => !item.out.met).length;
  const chips = [
    ['Images', done.length],
    ['Before', formatBytes(before)],
    ['After', formatBytes(after)],
    ['Saved', before ? Math.round((1 - after / before) * 100) + '%' : '0%'],
    ['Over the budget', missed]
  ];
  for (const [label, value] of chips) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = label + ' <b></b>';
    chip.querySelector('b').textContent = String(value);
    totals.append(chip);
  }
}

/* --------------------------------------------------------------- download */

function outputName(item) {
  const dot = item.name.lastIndexOf('.');
  const stem = dot > 0 ? item.name.slice(0, dot) : item.name;
  return stem + '.' + extensionFor(item.out.mime);
}

function downloadItem(item) {
  const url = URL.createObjectURL(item.out.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = outputName(item);
  link.click();
  URL.revokeObjectURL(url);
}

async function downloadAll() {
  const done = state.items.filter((item) => item.out && item.out.blob);
  if (!done.length) return;
  const taken = new Set();
  const entries = [];
  for (const item of done) {
    entries.push({
      name: uniqueName(outputName(item), taken),
      data: new Uint8Array(await item.out.blob.arrayBuffer())
    });
  }
  const zip = makeZip(entries);
  const blob = new Blob([zip], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'squeezed-' + done.length + '-images.zip';
  link.click();
  URL.revokeObjectURL(url);
  $('note').textContent = 'Zip written: ' + entries.length + ' files, ' + formatBytes(zip.length);
}

/* -------------------------------------------------------------- handlers */

$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', (event) => {
  addFiles(event.target.files);
  event.target.value = '';
});

$('sample').addEventListener('click', async () => {
  await addUrl('samples/photo.jpg', 'photo.jpg');
  const synthetic = await makeSynthetic(2600, 1700);
  await addFiles([synthetic]);
});

const drop = $('drop');
for (const type of ['dragenter', 'dragover']) {
  drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.classList.add('over');
  });
}
for (const type of ['dragleave', 'drop']) {
  drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.classList.remove('over');
  });
}
drop.addEventListener('drop', (event) => {
  const files = event.dataTransfer && event.dataTransfer.files;
  if (files && files.length) addFiles(files);
});

let pending = null;
for (const id of ['target', 'max-width', 'max-height', 'format', 'floor']) {
  const element = $(id);
  const handler = () => {
    if (!state.items.length) return;
    clearTimeout(pending);
    pending = setTimeout(squeezeAll, 250);
  };
  element.addEventListener('input', handler);
  element.addEventListener('change', handler);
}

$('run').addEventListener('click', () => squeezeAll());
$('download-all').addEventListener('click', downloadAll);
$('clear').addEventListener('click', () => {
  for (const item of state.items) {
    if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
  }
  state.items = [];
  $('files').innerHTML = '';
  $('totals').innerHTML = '';
  $('note').textContent = '';
  $('results').hidden = true;
  $('drop').hidden = false;
  setStatus('');
});

/* ------------------------------------------------------------ automation */

window.squeeze = {
  version: VERSION,
  state,
  makeSynthetic,
  addUrl,
  addFiles,
  squeezeAll,
  settings,
  async zipBytes() {
    const taken = new Set();
    const entries = [];
    for (const item of state.items.filter((entry) => entry.out && entry.out.blob)) {
      entries.push({ name: uniqueName(outputName(item), taken), data: new Uint8Array(await item.out.blob.arrayBuffer()) });
    }
    return Array.from(makeZip(entries));
  },
  summary() {
    return {
      images: state.items.length,
      done: state.items.filter((item) => item.out).length,
      before: state.items.reduce((sum, item) => sum + item.bytes, 0),
      after: state.items.reduce((sum, item) => sum + (item.out ? item.out.bytes : 0), 0),
      items: state.items.map((item) => ({
        name: item.name,
        from: { bytes: item.bytes, width: item.width, height: item.height },
        to: item.out ? { bytes: item.out.bytes, width: item.out.width, height: item.out.height, quality: item.out.quality, met: item.out.met, mime: item.out.mime } : null
      }))
    };
  }
};

if (new URLSearchParams(location.search).get('sample')) $('sample').click();
