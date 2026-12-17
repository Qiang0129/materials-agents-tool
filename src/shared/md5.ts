/**
 * Pure TypeScript RFC 1321 MD5 implementation (UTF-8 encoded input).
 * Produces lowercase 32-char hex identical to CryptoJS.MD5(str).toString()
 * used by the target platform's AsyncUploadManager identifier calculation.
 */

const SHIFT_AMOUNTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];

const K_TABLE = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  K_TABLE[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

function rotl(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

export function md5Bytes(input: Uint8Array): string {
  const originalLen = input.length;
  const bitLen = BigInt(originalLen) * 8n;
  const paddedLen = (((originalLen + 8) >>> 6) + 1) << 6;
  const buffer = new Uint8Array(paddedLen);
  buffer.set(input);
  buffer[originalLen] = 0x80;

  const view = new DataView(buffer.buffer);
  view.setUint32(paddedLen - 8, Number(bitLen & 0xffffffffn), true);
  view.setUint32(paddedLen - 4, Number((bitLen >> 32n) & 0xffffffffn), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(offset + j * 4, true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = ((B & C) | (~B & D)) >>> 0;
        g = i;
      } else if (i < 32) {
        F = ((D & B) | (~D & C)) >>> 0;
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        F = (B ^ C ^ D) >>> 0;
        g = (3 * i + 5) & 15;
      } else {
        F = (C ^ (B | ~D)) >>> 0;
        g = (7 * i) & 15;
      }
      const sum = (F + A + K_TABLE[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotl(sum, SHIFT_AMOUNTS[i])) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);

  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += out[i].toString(16).padStart(2, "0");
  }
  return hex;
}

const utf8Encoder = new TextEncoder();

export function md5Hex(text: string): string {
  return md5Bytes(utf8Encoder.encode(text));
}

/**
 * Matches platform AsyncUploadManager:
 * CryptoJS.MD5(`${fileName}_${fileSize}_${fingerprintTimestamp}`).toString()
 */
export function computeUploadIdentifier(
  fileName: string,
  fileSize: number,
  fingerprintTimestamp: number
): string {
  return md5Hex(`${fileName}_${fileSize}_${fingerprintTimestamp}`);
}
