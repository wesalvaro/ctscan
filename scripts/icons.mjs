import { zlibSync } from 'fflate';

// Precompute CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function encodePng(width, height, rgba) {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Scanlines prefixed with filter type 0 (None)
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  const compressed = zlibSync(raw, { level: 9 });
  const chunks = [
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ];

  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function blendOver(dst, r, g, b, a) {
  const oa = a + dst[3] * (1 - a);
  if (oa <= 1e-6) return;
  dst[0] = (r * a + dst[0] * dst[3] * (1 - a)) / oa;
  dst[1] = (g * a + dst[1] * dst[3] * (1 - a)) / oa;
  dst[2] = (b * a + dst[2] * dst[3] * (1 - a)) / oa;
  dst[3] = oa;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Renders a crisp 3x-supersampled obsidian & surgical-amber isometric volume cube
 * icon with an illuminated cross-section slice plane, suitable for macOS Dock,
 * iOS Home Screen, and PWA maskable icons.
 */
export function renderAppIconPng(size) {
  const rgba = new Uint8Array(size * size * 4);
  const aa = 1.6 / size;

  // Isometric cube vertices in normalized [0..1] space (safe inside maskable 80% zone)
  const cx = 0.5;
  const cy = 0.5;
  const r = 0.295;
  const dx = r * Math.cos(Math.PI / 6);
  const dy = r * 0.5;

  const top = [cx, cy - r];
  const topR = [cx + dx, cy - dy];
  const botR = [cx + dx, cy + dy];
  const bot = [cx, cy + r];
  const botL = [cx - dx, cy + dy];
  const topL = [cx - dx, cy - dy];
  const mid = [cx, cy];

  // Mid-height horizontal CT slice plane cutting cleanly across the cube
  const slL = [cx - dx * 0.88, cy + dy * 0.06];
  const slF = [cx, cy + r * 0.56];
  const slR = [cx + dx * 0.88, cy + dy * 0.06];
  const slB = [cx, cy - r * 0.44];

  const topFace = [top, topR, mid, topL];
  const leftFace = [topL, mid, bot, botL];
  const rightFace = [mid, topR, botR, bot];
  const slicePoly = [slL, slB, slR, slF];

  const cubeEdges = [
    [top, topR],
    [topR, botR],
    [botR, bot],
    [bot, botL],
    [botL, topL],
    [topL, top],
    [topL, mid],
    [topR, mid],
    [mid, bot],
  ];

  const sliceEdges = [
    [slL, slF],
    [slF, slR],
  ];

  const strokeW = 0.024;
  const samples = 3;
  const invS2 = 1 / (samples * samples);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (px + (sx + 0.5) / samples) / size;
          const v = (py + (sy + 0.5) / samples) / size;

          // Deep obsidian studio vertical gradient + subtle center radial glow
          const rad = Math.hypot(u - 0.5, v - 0.42);
          const glow = Math.max(0, 1 - rad * 1.45);
          const col = [
            12 + (1 - v) * 14 + glow * 10,
            15 + (1 - v) * 16 + glow * 10,
            20 + (1 - v) * 20 + glow * 12,
            1.0,
          ];

          // Subtle inner bezel highlight
          const edgeDist = Math.min(u, 1 - u, v, 1 - v);
          if (edgeDist > 0.035 && edgeDist < 0.055) {
            const rim = 1 - Math.abs(edgeDist - 0.045) / 0.01;
            blendOver(col, 255, 255, 255, rim * 0.055);
          }

          // Subtle faceted cube interior shading
          if (pointInPoly(u, v, topFace)) {
            blendOver(col, 217, 155, 67, 0.14);
          } else if (pointInPoly(u, v, leftFace)) {
            blendOver(col, 217, 155, 67, 0.07);
          } else if (pointInPoly(u, v, rightFace)) {
            blendOver(col, 91, 155, 213, 0.08);
          }

          // Glowing axial CT cross-section slice plane inside cube
          if (pointInPoly(u, v, slicePoly)) {
            const sliceRad = Math.hypot((u - cx) * 1.15, (v - (cy + 0.04)) * 1.9);
            const boneRing = smoothstep(0.16, 0.125, sliceRad) * smoothstep(0.085, 0.115, sliceRad);
            blendOver(col, 91, 155, 213, 0.26);
            if (boneRing > 0) {
              blendOver(col, 237, 239, 242, boneRing * 0.55);
            }
          }

          // Crisp isometric wireframe edges in surgical amber
          let minEdge = 1e9;
          for (const [a, b] of cubeEdges) {
            const d = distToSegment(u, v, a[0], a[1], b[0], b[1]);
            if (d < minEdge) minEdge = d;
          }
          const edgeAlpha = smoothstep(strokeW + aa, strokeW - aa, minEdge);
          if (edgeAlpha > 0) {
            blendOver(col, 224, 164, 76, edgeAlpha);
          }

          // Accent highlight along front cut-plane lip in axial slate blue
          let minSlice = 1e9;
          for (const [a, b] of sliceEdges) {
            const d = distToSegment(u, v, a[0], a[1], b[0], b[1]);
            if (d < minSlice) minSlice = d;
          }
          const sliceAlpha = smoothstep(strokeW * 0.78 + aa, strokeW * 0.78 - aa, minSlice);
          if (sliceAlpha > 0) {
            blendOver(col, 110, 174, 232, sliceAlpha * 0.95);
          }

          accR += col[0];
          accG += col[1];
          accB += col[2];
          accA += col[3];
        }
      }

      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(accR * invS2);
      rgba[idx + 1] = Math.round(accG * invS2);
      rgba[idx + 2] = Math.round(accB * invS2);
      rgba[idx + 3] = Math.round(accA * invS2 * 255);
    }
  }

  return encodePng(size, size, rgba);
}

export const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1b2029"/>
      <stop offset="100%" stop-color="#0b0d10"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#bg)"/>
  <polygon points="32,12 49,22 32,32 15,22" fill="#d99b43" fill-opacity="0.16"/>
  <polygon points="15,22 32,32 32,52 15,42" fill="#d99b43" fill-opacity="0.07"/>
  <polygon points="32,32 49,22 49,42 32,52" fill="#5b9bd5" fill-opacity="0.09"/>
  <polygon points="17,33 32,24 47,33 32,42" fill="#5b9bd5" fill-opacity="0.28"/>
  <ellipse cx="32" cy="33" rx="7.5" ry="4.4" fill="none" stroke="#edeff2" stroke-opacity="0.6" stroke-width="1.6"/>
  <path d="M32 12L49 22V42L32 52L15 42V22Z M15 22L32 32L49 22 M32 32V52" fill="none" stroke="#e0a44c" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M17 33L32 42L47 33" fill="none" stroke="#6eaee8" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
