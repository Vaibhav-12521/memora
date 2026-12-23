/**
 * Perceptual hash ("pHash"), the same recipe as Python's imagehash.phash, which
 * claude-photo-sorter uses: 32×32 greyscale → 2-D DCT → top-left 8×8 → each bit is
 * "above the median". Similar-looking pictures (burst shots, resized or re-saved copies)
 * get hashes a few bits apart; different pictures are ~32 bits apart.
 *
 * Pure: runs in the browser (on the preview) and in tests.
 */

export const PHASH_SIZE = 32;

/** DCT-II along one axis (unnormalised; scaling doesn't change a median comparison). */
function dct1d(input: Float64Array, out: Float64Array) {
  const n = input.length;
  for (let k = 0; k < n; k++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += input[i] * Math.cos((Math.PI * k * (2 * i + 1)) / (2 * n));
    out[k] = sum;
  }
}

/** `grey` is PHASH_SIZE×PHASH_SIZE luminance values (row-major), any scale. Returns 16 hex chars. */
export function phashFromGrey(grey: ArrayLike<number>): string {
  const N = PHASH_SIZE;
  if (grey.length !== N * N) throw new Error(`expected ${N * N} values`);
  // columns first (axis 0), then rows (axis 1), like scipy's dct(dct(x, axis=0), axis=1)
  const tmp = new Float64Array(N * N);
  const col = new Float64Array(N);
  const colOut = new Float64Array(N);
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) col[y] = grey[y * N + x];
    dct1d(col, colOut);
    for (let y = 0; y < N; y++) tmp[y * N + x] = colOut[y];
  }
  const row = new Float64Array(N);
  const rowOut = new Float64Array(N);
  const low: number[] = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < N; x++) row[x] = tmp[y * N + x];
    dct1d(row, rowOut);
    for (let x = 0; x < 8; x++) low.push(rowOut[x]);
  }
  const sorted = [...low].sort((a, b) => a - b);
  const median = (sorted[31] + sorted[32]) / 2;
  let hex = "";
  for (let i = 0; i < 64; i += 4) {
    let nibble = 0;
    for (let b = 0; b < 4; b++) nibble = (nibble << 1) | (low[i + b] > median ? 1 : 0);
    hex += nibble.toString(16);
  }
  return hex;
}

const POPCOUNT = Array.from({ length: 16 }, (_, n) => (n & 1) + ((n >> 1) & 1) + ((n >> 2) & 1) + ((n >> 3) & 1));

/** Number of differing bits between two 16-hex-char hashes. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) throw new Error("hash lengths differ");
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POPCOUNT[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

/** Rec. 601 luma of RGBA pixels → greyscale array (what PIL's convert("L") uses). */
export function rgbaToGrey(rgba: ArrayLike<number>): Float64Array {
  const out = new Float64Array(rgba.length / 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
    out[j] = (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
  }
  return out;
}
