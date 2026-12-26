/**
 * 生成插件图标（纯 Node，无第三方依赖）。
 * 用法：node tools/make-icons.js
 * 产物：icons/icon16.png、icon48.png、icon128.png
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BG = [64, 158, 255]; // 与面板主色一致
const FG = [255, 255, 255];

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/** 点到线段的距离 */
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function draw(size) {
  const buf = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;
  const stroke = Math.max(1.2, size * 0.11);

  // 对勾的两个线段（按 0-1 归一化坐标）
  const segs = [
    [0.26, 0.53, 0.43, 0.70],
    [0.43, 0.70, 0.76, 0.33]
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;

      // 圆角矩形背景，边缘做一点抗锯齿
      const cx = Math.min(Math.max(x + 0.5, radius), size - radius);
      const cy = Math.min(Math.max(y + 0.5, radius), size - radius);
      const dBg = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const bgAlpha = Math.max(0, Math.min(1, radius - dBg + 0.5));
      if (bgAlpha <= 0) continue;

      // 对勾
      let minD = Infinity;
      for (const s of segs) {
        const d = distToSegment(
          x + 0.5,
          y + 0.5,
          s[0] * size,
          s[1] * size,
          s[2] * size,
          s[3] * size
        );
        if (d < minD) minD = d;
      }
      const fgAlpha = Math.max(0, Math.min(1, stroke / 2 - minD + 0.5));

      const r = BG[0] + (FG[0] - BG[0]) * fgAlpha;
      const g = BG[1] + (FG[1] - BG[1]) * fgAlpha;
      const b = BG[2] + (FG[2] - BG[2]) * fgAlpha;

      buf[i] = Math.round(r);
      buf[i + 1] = Math.round(g);
      buf[i + 2] = Math.round(b);
      buf[i + 3] = Math.round(255 * bgAlpha);
    }
  }
  return encodePng(size, size, buf);
}

const outDir = path.join(__dirname, '..', 'icons');
fs.mkdirSync(outDir, { recursive: true });
[16, 48, 128].forEach((size) => {
  const file = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(file, draw(size));
  console.log('已生成', path.relative(process.cwd(), file));
});
