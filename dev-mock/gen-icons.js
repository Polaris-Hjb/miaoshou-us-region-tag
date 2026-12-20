/**
 * 生成扩展图标 icons/icon16.png、icon48.png、icon128.png（纯 Node，无第三方依赖）
 * 用法：node dev-mock/gen-icons.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'icons');
const BG = [15, 138, 123]; // 青绿色底（与妙手 ERP 顶栏色系接近）
const FG = [255, 255, 255]; // 白色标签图形

// 点是否在圆角矩形内（坐标归一化到 0..1）
function inRoundedRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

// 点是否在多边形内（射线法）
function inPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// 白色吊牌形状（右指向五边形 + 左侧圆孔）
const TAG_POLY = [
  [0.20, 0.25],
  [0.53, 0.25],
  [0.80, 0.50],
  [0.53, 0.75],
  [0.20, 0.75],
];
const HOLE = { x: 0.34, y: 0.50, r: 0.065 };

function sample(x, y) {
  if (!inRoundedRect(x, y, 0.2)) return null; // 透明底
  const inTag = inPolygon(x, y, TAG_POLY);
  const inHole = (x - HOLE.x) ** 2 + (y - HOLE.y) ** 2 <= HOLE.r ** 2;
  if (inTag && !inHole) return FG;
  return BG;
}

function render(size) {
  const SS = 4; // 4x 超采样抗锯齿
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          const c = sample(x, y);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 255; }
        }
      }
      const n = SS * SS;
      const o = (py * size + px) * 4;
      if (a === 0) {
        rgba[o] = rgba[o + 1] = rgba[o + 2] = rgba[o + 3] = 0;
      } else {
        const cnt = a / 255;
        rgba[o] = Math.round(r / cnt);
        rgba[o + 1] = Math.round(g / cnt);
        rgba[o + 2] = Math.round(b / cnt);
        rgba[o + 3] = Math.round(a / n);
      }
    }
  }
  return rgba;
}

// ===== 最小 PNG 编码器 =====
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: None
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
[16, 48, 128].forEach((size) => {
  const png = encodePng(size, size, render(size));
  const out = path.join(OUT_DIR, `icon${size}.png`);
  fs.writeFileSync(out, png);
  console.log('生成', out, png.length, 'bytes');
});
