const { inflateSync } = require("node:zlib");

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const validSize = (width, height) => width > 0 && height > 0 && width <= 2048 && height <= 2048;

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

function pngCrc(data, from, to) {
  let crc = 0xffffffff;
  for (let index = from; index < to; index++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[index]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function validPngPixels(data, compressed) {
  const [depth, color, compression, filter, interlace] = data.subarray(24, 29);
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!depths[color]?.includes(depth) || compression || filter || interlace > 1) return false;
  const bits = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })[color] * depth;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const passes = interlace ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
  const rows = passes.filter(([x, y]) => x < width && y < height).map(([x, y, dx, dy]) => ({
    size: 1 + Math.ceil(Math.ceil((width - x) / dx) * bits / 8),
    count: Math.ceil((height - y) / dy),
  }));
  const expected = rows.reduce((total, row) => total + row.size * row.count, 0);
  const pixels = inflateSync(Buffer.concat(compressed), { maxOutputLength: expected });
  if (pixels.length !== expected) return false;
  let offset = 0;
  for (const row of rows) {
    for (let index = 0; index < row.count; index++, offset += row.size) {
      if (pixels[offset] > 4) return false;
    }
  }
  return true;
}

function isPng(data) {
  if (data.length < 57 || !data.subarray(0, 8).equals(pngSignature) ||
      data.toString("ascii", 12, 16) !== "IHDR" || data.readUInt32BE(8) !== 13 ||
      !validSize(data.readUInt32BE(16), data.readUInt32BE(20))) return false;

  const compressed = [];
  let offset = 8;
  while (offset + 12 <= data.length) {
    const size = data.readUInt32BE(offset);
    const end = offset + size + 12;
    if (end > data.length || pngCrc(data, offset + 4, end - 4) !== data.readUInt32BE(end - 4)) return false;
    const type = data.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") compressed.push(data.subarray(offset + 8, end - 4));
    if (type === "IEND") {
      return size === 0 && end === data.length && compressed.length > 0 &&
        validPngPixels(data, compressed);
    }
    offset = end;
  }
  return false;
}

function isJpeg(data) {
  if (data.length < 20 || data.readUInt16BE(0) !== 0xffd8 ||
      data.readUInt16BE(data.length - 2) !== 0xffd9) return false;
  let position = 2;
  let hasFrame = false;
  let hasScan = false;
  while (position + 1 < data.length && data[position] === 0xff) {
    while (data[position] === 0xff) position++;
    const marker = data[position++];
    if (marker === 0xd9) return hasFrame && hasScan && position === data.length;
    if (position + 2 > data.length) return false;
    const length = data.readUInt16BE(position);
    if (length < 2 || position + length >= data.length - 2) return false;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 11 || !validSize(data.readUInt16BE(position + 5), data.readUInt16BE(position + 3))) return false;
      hasFrame = true;
    }
    position += length;
    if (marker === 0xda) {
      if (!hasFrame || length < 8) return false;
      const start = position;
      while (position + 1 < data.length) {
        if (data[position] !== 0xff) { position++; continue; }
        const next = data[position + 1];
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) { position += 2; continue; }
        if (next === 0xff) { position++; continue; }
        break;
      }
      if (position === start) return false;
      hasScan = true;
    }
  }
  return false;
}

function isWebp(data) {
  if (data.length < 26 || data.toString("ascii", 0, 4) !== "RIFF" ||
      data.toString("ascii", 8, 12) !== "WEBP" || data.readUInt32LE(4) + 8 !== data.length) return false;
  let hasImage = false;
  let offset = 12;
  while (offset + 8 <= data.length) {
    const kind = data.toString("ascii", offset, offset + 4);
    const length = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    const next = start + length + (length % 2);
    if (next > data.length || kind === "ANIM" || kind === "ANMF") return false;
    if (kind === "VP8 ") {
      if (hasImage || length < 11 || (data[start] & 1) !== 0 ||
          !data.subarray(start + 3, start + 6).equals(Buffer.from([0x9d, 0x01, 0x2a])) ||
          !validSize(data.readUInt16LE(start + 6) & 0x3fff, data.readUInt16LE(start + 8) & 0x3fff)) return false;
      hasImage = true;
    }
    if (kind === "VP8L") {
      if (hasImage || length < 6 || data[start] !== 0x2f) return false;
      const bits = data.readUInt32LE(start + 1);
      if ((bits >>> 29) !== 0 || !validSize((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)) return false;
      hasImage = true;
    }
    offset = next;
  }
  return hasImage && offset === data.length;
}

const imageFormats = {
  "image/png": { extension: /\.png$/i, validate: isPng },
  "image/jpeg": { extension: /\.jpe?g$/i, validate: isJpeg },
  "image/webp": { extension: /\.webp$/i, validate: isWebp },
};

function validThemeImage(data, type, fileName) {
  const format = Object.hasOwn(imageFormats, type) && imageFormats[type];
  if (!format || !Buffer.isBuffer(data) || data.length > 2 * 1024 * 1024 ||
      typeof fileName !== "string" || fileName.length > 160 || !format.extension.test(fileName)) return false;
  try {
    return format.validate(data);
  } catch {
    return false;
  }
}

module.exports = { imageFormats, validThemeImage };
