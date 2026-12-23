#!/usr/bin/env node
// Generates the Crypt extension icons as dependency-free PNG files.
// Usage: node scripts/generate-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'icons');
const SIZES = [16, 32, 48, 128];
const SUPERSAMPLE = 4;

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function insideRoundedRect(x, y, x0, y0, w, h, r) {
  if (x < x0 || x > x0 + w || y < y0 || y > y0 + h) return false;
  const cx = Math.max(x0 + r, Math.min(x, x0 + w - r));
  const cy = Math.max(y0 + r, Math.min(y, y0 + h - r));
  return Math.hypot(x - cx, y - cy) <= r;
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const TOP = [20, 184, 166];
const BOTTOM = [13, 116, 144];
const WHITE = [248, 250, 252];
const INK = [13, 116, 144];

/** Returns premultiplied RGBA (0..255 floats) for a sample point in [0,1]. */
function shade(x, y) {
  if (!insideRoundedRect(x, y, 0.025, 0.025, 0.95, 0.95, 0.225)) return null;
  const background = mix(TOP, BOTTOM, Math.min(1, Math.max(0, (y - 0.025) / 0.95)));
  let color = background;

  // Padlock shackle: arc + two legs behind the body.
  const d = Math.hypot(x - 0.5, y - 0.405);
  const arc = y <= 0.405 && d >= 0.082 && d <= 0.142;
  const leftLeg = x >= 0.358 && x <= 0.418 && y >= 0.385 && y <= 0.53;
  const rightLeg = x >= 0.582 && x <= 0.642 && y >= 0.385 && y <= 0.53;
  if (arc || leftLeg || rightLeg) color = WHITE;

  // Padlock body.
  if (insideRoundedRect(x, y, 0.255, 0.475, 0.49, 0.355, 0.075)) color = WHITE;

  // Keyhole.
  const keyholeCircle = Math.hypot(x - 0.5, y - 0.605) <= 0.058;
  let keyholeSlot = false;
  if (y >= 0.605 && y <= 0.725) {
    const t = (y - 0.605) / 0.12;
    const halfWidth = 0.03 + t * 0.018;
    keyholeSlot = Math.abs(x - 0.5) <= halfWidth;
  }
  if (keyholeCircle || keyholeSlot) color = INK;
  return color;
}

function render(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const sampleCount = SUPERSAMPLE * SUPERSAMPLE;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLE) / size;
          const y = (py + (sy + 0.5) / SUPERSAMPLE) / size;
          const color = shade(x, y);
          if (!color) continue;
          sumR += color[0];
          sumG += color[1];
          sumB += color[2];
          sumA += 255;
        }
      }
      const offset = (py * size + px) * 4;
      if (sumA > 0) {
        const covered = sumA / (255 * sampleCount);
        rgba[offset] = Math.round(sumR / (sampleCount * covered));
        rgba[offset + 1] = Math.round(sumG / (sampleCount * covered));
        rgba[offset + 2] = Math.round(sumB / (sampleCount * covered));
        rgba[offset + 3] = Math.round(covered * 255);
      }
    }
  }
  return rgba;
}

await mkdir(outDir, { recursive: true });
for (const size of SIZES) {
  const file = path.join(outDir, 'icon-' + size + '.png');
  await writeFile(file, encodePng(size, render(size)));
  console.log('wrote', path.relative(root, file));
}
