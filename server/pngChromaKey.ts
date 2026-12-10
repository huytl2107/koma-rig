import zlib from 'node:zlib';

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  colorType: number;
  hasNativeAlpha: boolean;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precomputed IEEE 802.3 CRC32 table for PNG chunk writing
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function isPngBuffer(buf: Buffer): boolean {
  return buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG);
}

/**
 * Decode standard non-interlaced 8-bit PNG (Gray, RGB, Palette, Gray+Alpha, RGBA) into RGBA pixels.
 * Returns null if the PNG uses unsupported bit-depth (!=8) or Adam7 interlacing.
 */
export function decodePng(buf: Buffer): DecodedPng | null {
  if (!isPngBuffer(buf)) return null;

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;
    const data = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR' && length >= 13) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0 || idatChunks.length === 0) {
    return null;
  }

  let bpp: number;
  switch (colorType) {
    case 0: // Grayscale
      bpp = 1;
      break;
    case 2: // RGB
      bpp = 3;
      break;
    case 3: // Indexed palette
      bpp = 1;
      if (!palette) return null;
      break;
    case 4: // Grayscale + Alpha
      bpp = 2;
      break;
    case 6: // RGBA
      bpp = 4;
      break;
    default:
      return null;
  }

  let inflated: Buffer;
  try {
    inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }

  const stride = width * bpp;
  if (inflated.length < height * (stride + 1)) {
    return null;
  }

  const raw = new Uint8Array(height * stride);
  let srcOff = 0;

  for (let y = 0; y < height; y++) {
    const filter = inflated[srcOff++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const val = inflated[srcOff++];
      const a = x >= bpp ? raw[rowStart + x - bpp] : 0;
      const b = y > 0 ? raw[prevRowStart + x] : 0;
      const c = x >= bpp && y > 0 ? raw[prevRowStart + x - bpp] : 0;

      let recon: number;
      if (filter === 0) recon = val;
      else if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else return null;

      raw[rowStart + x] = recon;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (colorType === 6) {
    rgba.set(raw);
  } else if (colorType === 2) {
    let si = 0;
    let di = 0;
    for (let i = 0; i < width * height; i++) {
      rgba[di++] = raw[si++];
      rgba[di++] = raw[si++];
      rgba[di++] = raw[si++];
      rgba[di++] = 255;
    }
  } else if (colorType === 0) {
    let di = 0;
    for (let i = 0; i < width * height; i++) {
      const g = raw[i];
      rgba[di++] = g;
      rgba[di++] = g;
      rgba[di++] = g;
      rgba[di++] = 255;
    }
  } else if (colorType === 4) {
    let si = 0;
    let di = 0;
    for (let i = 0; i < width * height; i++) {
      const g = raw[si++];
      const a = raw[si++];
      rgba[di++] = g;
      rgba[di++] = g;
      rgba[di++] = g;
      rgba[di++] = a;
    }
  } else if (colorType === 3 && palette) {
    let di = 0;
    for (let i = 0; i < width * height; i++) {
      const idx = raw[i];
      rgba[di++] = palette[idx * 3] ?? 0;
      rgba[di++] = palette[idx * 3 + 1] ?? 0;
      rgba[di++] = palette[idx * 3 + 2] ?? 0;
      rgba[di++] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }

  const hasNativeAlpha = colorType === 4 || colorType === 6 || Boolean(trns);
  return { width, height, rgba, colorType, hasNativeAlpha };
}

/**
 * Encode RGBA pixels into an 8-bit RGBA PNG (color type 6) using Sub filtering.
 */
export function encodeRgbaPng(width: number, height: number, rgba: Uint8ClampedArray): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  let dst = 0;
  for (let y = 0; y < height; y++) {
    raw[dst++] = 1; // Sub filter for compact compression
    const rowOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const cur = rgba[rowOff + x];
      const left = x >= 4 ? rgba[rowOff + x - 4] : 0;
      raw[dst++] = (cur - left) & 0xff;
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface ChromaKeyResult {
  buffer: Buffer;
  applied: boolean;
  alreadyTransparent: boolean;
  detectedBg?: 'green' | 'magenta' | 'uniform';
  width?: number;
  height?: number;
}

/**
 * Extract alpha channel from an opaque PNG with a solid chroma-key (green/magenta) or uniform
 * background via border flood-fill, soft edge feathering, and spill suppression.
 * Mirrors and enhances KomaRig's `localDecomposer.ts` flood-fill chroma-key logic on the Node server.
 */
export function extractAlphaFromSolidBgPng(pngBuffer: Buffer): ChromaKeyResult {
  const decoded = decodePng(pngBuffer);
  if (!decoded) {
    return { buffer: pngBuffer, applied: false, alreadyTransparent: false };
  }

  const { width: W, height: H, rgba: d } = decoded;
  const total = W * H;

  // 1) Check if borders are already transparent (native alpha)
  let transparentBorder = 0;
  const borderSamples = 40;
  for (let i = 0; i < borderSamples; i++) {
    const x = Math.floor((i / borderSamples) * (W - 1));
    if (d[x * 4 + 3] < 30) transparentBorder++;
    if (d[((H - 1) * W + x) * 4 + 3] < 30) transparentBorder++;
  }
  if (transparentBorder > borderSamples * 0.65) {
    return { buffer: pngBuffer, applied: false, alreadyTransparent: true, width: W, height: H };
  }

  // 2) Sample corners + mid-edges to estimate background color robustly
  const sampleCoords = [
    [2, 2],
    [W - 3, 2],
    [2, H - 3],
    [W - 3, H - 3],
    [Math.floor(W / 2), 2],
    [2, Math.floor(H / 2)],
    [W - 3, Math.floor(H / 2)],
  ].filter(([x, y]) => x >= 0 && x < W && y >= 0 && y < H);

  // Use the 4 corners first (like localDecomposer)
  const corners = sampleCoords.slice(0, 4);
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  for (const [cx, cy] of corners) {
    const idx = (cy * W + cx) * 4;
    bgR += d[idx];
    bgG += d[idx + 1];
    bgB += d[idx + 2];
  }
  bgR /= corners.length;
  bgG /= corners.length;
  bgB /= corners.length;

  let uniformCount = 0;
  for (const [cx, cy] of corners) {
    const idx = (cy * W + cx) * 4;
    const dist = Math.hypot(d[idx] - bgR, d[idx + 1] - bgG, d[idx + 2] - bgB);
    if (dist <= 65) uniformCount++;
  }
  // If corners aren't all uniform (e.g. outfit touches bottom corners), check top corners
  if (uniformCount < 3) {
    const topL = (2 * W + 2) * 4;
    const topR = (2 * W + (W - 3)) * 4;
    const topDist = Math.hypot(d[topL] - d[topR], d[topL + 1] - d[topR + 1], d[topL + 2] - d[topR + 2]);
    if (topDist > 55) {
      return { buffer: pngBuffer, applied: false, alreadyTransparent: false, width: W, height: H };
    }
    bgR = (d[topL] + d[topR]) * 0.5;
    bgG = (d[topL + 1] + d[topR + 1]) * 0.5;
    bgB = (d[topL + 2] + d[topR + 2]) * 0.5;
  }

  const isGreenBg = bgG > bgR + 40 && bgG > bgB + 40;
  const isMagentaBg = bgR > bgG + 40 && bgB > bgG + 40;
  const detectedBg: 'green' | 'magenta' | 'uniform' = isGreenBg
    ? 'green'
    : isMagentaBg
    ? 'magenta'
    : 'uniform';

  // Chroma backgrounds tolerate wider distance for JPEG/compression noise & anti-aliased fringe
  const seedThresh = isGreenBg || isMagentaBg ? 88 : 62;
  const growThresh = isGreenBg || isMagentaBg ? 80 : 56;

  const isChromaPixel = (r: number, g: number, b: number, thresh: number): boolean => {
    const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
    if (dist < thresh) return true;
    if (isGreenBg && g > 140 && g - Math.max(r, b) > 55) return true;
    if (isMagentaBg && r > 140 && b > 140 && Math.min(r, b) - g > 55) return true;
    return false;
  };

  // 3) Border BFS flood-fill
  const visited = new Uint8Array(total);
  const isBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (x: number, y: number) => {
    const p = y * W + x;
    if (visited[p]) return;
    const idx = p * 4;
    if (isChromaPixel(d[idx], d[idx + 1], d[idx + 2], seedThresh)) {
      visited[p] = 1;
      isBg[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < W; x++) {
    trySeed(x, 0);
    trySeed(x, H - 1);
  }
  for (let y = 0; y < H; y++) {
    trySeed(0, y);
    trySeed(W - 1, y);
  }

  const dirs = [-1, 1, -W, W];
  while (head < tail) {
    const p = queue[head++];
    const px = p % W;
    for (const off of dirs) {
      const np = p + off;
      if (np < 0 || np >= total || visited[np]) continue;
      if (off === -1 && px === 0) continue;
      if (off === 1 && px === W - 1) continue;
      const idx = np * 4;
      if (isChromaPixel(d[idx], d[idx + 1], d[idx + 2], growThresh)) {
        visited[np] = 1;
        isBg[np] = 1;
        queue[tail++] = np;
      }
    }
  }

  // 4) For explicit neon chroma green (#00FF00) or neon magenta (#FF00FF), also remove enclosed
  //    interior chroma pockets (e.g., gaps between hair strands, arms and torso, collar cutouts)
  const isStrictNeonGreen = isGreenBg && bgG > 190 && bgR < 90 && bgB < 90;
  const isStrictNeonMagenta = isMagentaBg && bgR > 190 && bgB > 190 && bgG < 90;
  if (isStrictNeonGreen || isStrictNeonMagenta) {
    for (let p = 0; p < total; p++) {
      if (isBg[p]) continue;
      const idx = p * 4;
      const r = d[idx];
      const g = d[idx + 1];
      const b = d[idx + 2];
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      if (
        (isStrictNeonGreen && dist < 52 && g > 185 && g - Math.max(r, b) > 75) ||
        (isStrictNeonMagenta && dist < 52 && r > 185 && b > 185 && Math.min(r, b) - g > 75)
      ) {
        isBg[p] = 1;
      }
    }
  }

  // 5) Apply alpha = 0 to background, plus soft anti-aliased edge feathering & despill on boundary pixels
  for (let p = 0; p < total; p++) {
    const idx = p * 4;
    if (isBg[p]) {
      d[idx + 3] = 0;
      continue;
    }

    const r = d[idx];
    const g = d[idx + 1];
    const b = d[idx + 2];

    // Check if adjacent to background (1px silhouette edge)
    const px = p % W;
    const py = (p - px) / W;
    let touchesBg = false;
    if (px > 0 && isBg[p - 1]) touchesBg = true;
    else if (px < W - 1 && isBg[p + 1]) touchesBg = true;
    else if (py > 0 && isBg[p - W]) touchesBg = true;
    else if (py < H - 1 && isBg[p + W]) touchesBg = true;

    if (isGreenBg) {
      const maxRB = Math.max(r, b);
      const spill = g - maxRB;
      if (touchesBg && spill > 22) {
        // Soft alpha ramp for anti-aliased green fringe
        const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
        if (dist < 135) {
          const factor = Math.max(0, Math.min(1, (dist - 65) / 70));
          d[idx + 3] = Math.round(d[idx + 3] * factor);
        }
        d[idx + 1] = Math.round(maxRB);
      } else if (spill > 18 && g > 110) {
        // Mild despill on near-edge pixels (matches localDecomposer)
        d[idx + 1] = Math.round(maxRB * 1.02);
      }
    } else if (isMagentaBg) {
      const spill = Math.min(r, b) - g;
      if (touchesBg && spill > 22) {
        const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
        if (dist < 135) {
          const factor = Math.max(0, Math.min(1, (dist - 65) / 70));
          d[idx + 3] = Math.round(d[idx + 3] * factor);
        }
        const avg = Math.round((r + b) * 0.5);
        d[idx] = Math.min(r, Math.round(g + (r - g) * 0.35));
        d[idx + 2] = Math.min(b, Math.round(g + (b - g) * 0.35));
        if (avg > g + 35) {
          d[idx + 1] = Math.min(255, Math.round((g + avg) * 0.5));
        }
      }
    }
  }

  const outBuf = encodeRgbaPng(W, H, d);
  return {
    buffer: outBuf,
    applied: true,
    alreadyTransparent: false,
    detectedBg,
    width: W,
    height: H,
  };
}
