const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const B64_DECODE = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

/**
 * Worklet-safe base64 encoder. react-native-worklets-core cannot pass an `ArrayBuffer` through
 * `useRunOnJS` ("Array buffers are not supported as shared values"), so the frame processor
 * encodes the luma plane to a string and the JS side decodes it before `lumaPlaneToRgb`. Chunked
 * joins keep the worklet heap small on low-end devices.
 */
export function encodeBase64(bytes: Uint8Array): string {
  'worklet';
  const len = bytes.length;
  const chunks: string[] = [];
  const CHUNK = 3 * 2048;
  let i = 0;
  while (i < len) {
    const end = Math.min(i + CHUNK, len);
    let out = '';
    let j = i;
    for (; j + 2 < end; j += 3) {
      const n = (bytes[j]! << 16) | (bytes[j + 1]! << 8) | bytes[j + 2]!;
      out +=
        B64_ALPHABET[(n >> 18) & 63]! +
        B64_ALPHABET[(n >> 12) & 63]! +
        B64_ALPHABET[(n >> 6) & 63]! +
        B64_ALPHABET[n & 63]!;
    }
    if (j < end) {
      const rem = end - j;
      const n = (bytes[j]! << 16) | (rem === 2 ? bytes[j + 1]! << 8 : 0);
      out +=
        B64_ALPHABET[(n >> 18) & 63]! +
        B64_ALPHABET[(n >> 12) & 63]! +
        (rem === 2 ? B64_ALPHABET[(n >> 6) & 63]! : '=') +
        '=';
    }
    chunks.push(out);
    i = end;
  }
  return chunks.join('');
}

/** JS-side base64 decoder returning a fresh ArrayBuffer. */
export function decodeBase64(input: string): ArrayBuffer {
  let padding = 0;
  if (input.endsWith('==')) padding = 2;
  else if (input.endsWith('=')) padding = 1;
  const outLen = (input.length / 4) * 3 - padding;
  if (outLen <= 0) return new ArrayBuffer(0);
  const out = new Uint8Array(outLen);
  let p = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code === 61) break; // '='
    const v = code < 128 ? B64_DECODE[code]! : -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (p < outLen) out[p++] = (acc >> bits) & 0xff;
    }
  }
  return p === outLen ? out.buffer : out.slice(0, p).buffer;
}
