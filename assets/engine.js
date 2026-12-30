/**
 * Shrinking an image to a size budget, as plain functions.
 *
 * Browsers can encode an image, but they cannot tell you what quality fits in
 * 200 KB: quality and byte size do not follow a formula, because it depends on
 * how much detail the picture has. So the only honest way is to encode, look at
 * the size, and try again, which is what chooseQuality does.
 *
 * The ZIP writer is here too, so a batch downloads as one file without a
 * dependency. Entries are stored, not deflated: JPEG and WebP are already
 * compressed, so deflating them again would cost time and save nothing.
 */

export const VERSION = '1.0.0';

/* ------------------------------------------------------------------ sizes */

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10240 ? 1 : 0) + ' KB';
  return (value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
}

/** "200 KB", "1.5mb", "900000" to bytes. Returns null when it is not a size. */
export function parseSize(text) {
  const match = String(text).trim().match(/^([\d.]+)\s*(b|kb|k|mb|m)?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (match[2] || 'b').toLowerCase();
  if (unit === 'kb' || unit === 'k') return Math.round(value * 1024);
  if (unit === 'mb' || unit === 'm') return Math.round(value * 1024 * 1024);
  return Math.round(value);
}

/* -------------------------------------------------------------- dimensions */

/** Shrink to fit a box, keeping the aspect ratio. Never enlarges. */
export function fitDimensions(width, height, maxWidth, maxHeight) {
  if (!width || !height) return { width: 0, height: 0, scaled: false, factor: 1 };
  const limitWidth = maxWidth && maxWidth > 0 ? maxWidth : Infinity;
  const limitHeight = maxHeight && maxHeight > 0 ? maxHeight : Infinity;
  const factor = Math.min(1, limitWidth / width, limitHeight / height);
  if (factor >= 1) return { width, height, scaled: false, factor: 1 };
  return {
    width: Math.max(1, Math.round(width * factor)),
    height: Math.max(1, Math.round(height * factor)),
    scaled: true,
    factor
  };
}

/* ---------------------------------------------------------------- quality */

/**
 * Find the highest quality whose encoded size fits the budget.
 *
 * encode(quality) must return a promise of { size, ... } - the app passes a
 * function that draws the picture and reads the blob's size. The search starts
 * at the top quality, because a picture that already fits needs no search at
 * all, and never goes below the floor: a picture that cannot fit even at the
 * floor is returned as it is, marked as not met, so the caller can say so
 * instead of pretending.
 */
export async function chooseQuality(encode, target, options = {}) {
  const floor = options.floor === undefined ? 0.4 : options.floor;
  const ceiling = options.ceiling === undefined ? 0.95 : options.ceiling;
  const steps = options.steps === undefined ? 7 : options.steps;
  const precision = options.precision === undefined ? 0.02 : options.precision;

  if (!target || target <= 0) {
    const only = await encode(ceiling);
    return { ...only, quality: ceiling, met: true, attempts: 1 };
  }

  const top = await encode(ceiling);
  if (top.size <= target) return { ...top, quality: ceiling, met: true, attempts: 1 };

  let attempts = 1;
  const bottom = await encode(floor);
  attempts += 1;
  if (bottom.size > target) {
    return { ...bottom, quality: floor, met: false, attempts };
  }

  let best = { ...bottom, quality: floor };
  let low = floor;
  let high = ceiling;
  for (let i = 0; i < steps && high - low > precision; i += 1) {
    const quality = (low + high) / 2;
    const result = await encode(quality);
    attempts += 1;
    if (result.size <= target) {
      best = { ...result, quality };
      low = quality;
    } else {
      high = quality;
    }
  }
  return { ...best, met: true, attempts };
}

/* -------------------------------------------------------------------- zip */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** DOS date and time, which is what a ZIP stores. */
export function dosDateTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, date: day };
}

/**
 * A ZIP archive with stored entries. One entry is { name, data }, where data is
 * a Uint8Array. The names are written as UTF-8 and flagged as such.
 */
export function makeZip(entries, options = {}) {
  const when = options.date || new Date();
  const { time, date } = dosDateTime(when);
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const crc = crc32(data);

    const local = new Uint8Array(30 + name.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, time, true);
    localView.setUint16(12, date, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, name.length, true);
    localView.setUint16(28, 0, true);
    local.set(name, 30);

    parts.push(local, data);

    const record = new Uint8Array(46 + name.length);
    const recordView = new DataView(record.buffer);
    recordView.setUint32(0, 0x02014b50, true);
    recordView.setUint16(4, 20, true);
    recordView.setUint16(6, 20, true);
    recordView.setUint16(8, 0x0800, true);
    recordView.setUint16(10, 0, true);
    recordView.setUint16(12, time, true);
    recordView.setUint16(14, date, true);
    recordView.setUint32(16, crc, true);
    recordView.setUint32(20, data.length, true);
    recordView.setUint32(24, data.length, true);
    recordView.setUint16(28, name.length, true);
    recordView.setUint16(30, 0, true);
    recordView.setUint16(32, 0, true);
    recordView.setUint16(34, 0, true);
    recordView.setUint16(36, 0, true);
    recordView.setUint32(38, 0, true);
    recordView.setUint32(42, offset, true);
    record.set(name, 46);
    central.push(record);

    offset += local.length + data.length;
  }

  const centralSize = central.reduce((sum, record) => sum + record.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const record of central) {
    out.set(record, cursor);
    cursor += record.length;
  }
  out.set(end, cursor);
  return out;
}

/** A name that will not collide with another entry in the same archive. */
export function uniqueName(name, taken) {
  if (!taken.has(name)) {
    taken.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let index = 2;
  while (taken.has(stem + '-' + index + extension)) index += 1;
  const candidate = stem + '-' + index + extension;
  taken.add(candidate);
  return candidate;
}

/** The extension a chosen output type should have. */
export function extensionFor(mime) {
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/png') return 'png';
  return 'jpg';
}
