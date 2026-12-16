import { ss0, ss1 } from "./seed-tables.ts";

function rotate16(value: number) {
  return (value << 16) | (value >>> 16);
}

function substitute(value: number) {
  return (
    ss0[value & 255] ^
    ss1[(value >>> 8) & 255] ^
    rotate16(ss0[(value >>> 16) & 255]) ^
    rotate16(ss1[value >>> 24])
  );
}

function roundKeys(key: Uint8Array) {
  const input = new DataView(key.buffer, key.byteOffset, key.byteLength);
  let a = input.getUint32(0);
  let b = input.getUint32(4);
  let c = input.getUint32(8);
  let d = input.getUint32(12);
  let constant = 0x9e3779b9;
  const keys = new Int32Array(32);
  for (let round = 0; round < 16; round++) {
    keys[round * 2] = substitute(a + c - constant);
    keys[round * 2 + 1] = substitute(b - d + constant);
    if (round % 2 === 0) {
      [a, b] = [(a >>> 8) | (b << 24), (b >>> 8) | (a << 24)];
    } else {
      [c, d] = [(c << 8) | (d >>> 24), (d << 8) | (c >>> 24)];
    }
    constant = (constant << 1) | (constant >>> 31);
  }
  return keys;
}

export function decryptSeedCbc(
  ciphertext: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
) {
  if (
    !ciphertext.length ||
    ciphertext.length % 16 ||
    key.length !== 16 ||
    iv.length !== 16
  )
    throw new Error("Invalid SEED input");
  const keys = roundKeys(key);
  const input = new DataView(
    ciphertext.buffer,
    ciphertext.byteOffset,
    ciphertext.byteLength,
  );
  const plain = new Uint8Array(ciphertext.length);
  const output = new DataView(plain.buffer);
  let previous = iv;
  for (let offset = 0; offset < ciphertext.length; offset += 16) {
    let left0 = input.getInt32(offset);
    let left1 = input.getInt32(offset + 4);
    let right0 = input.getInt32(offset + 8);
    let right1 = input.getInt32(offset + 12);
    for (let round = 15; round >= 0; round--) {
      let first = right0 ^ keys[round * 2];
      let second = substitute(first ^ right1 ^ keys[round * 2 + 1]);
      first = substitute(first + second);
      second = substitute(second + first);
      [left0, left1, right0, right1] = [
        right0,
        right1,
        left0 ^ (first + second),
        left1 ^ second,
      ];
    }
    output.setInt32(offset, right0);
    output.setInt32(offset + 4, right1);
    output.setInt32(offset + 8, left0);
    output.setInt32(offset + 12, left1);
    for (let index = 0; index < 16; index++)
      plain[offset + index] ^= previous[index];
    previous = ciphertext.subarray(offset, offset + 16);
  }
  const padding = plain.at(-1) ?? 0;
  if (
    padding < 1 ||
    padding > 16 ||
    !plain.subarray(-padding).every((byte) => byte === padding)
  )
    throw new Error("Invalid SEED padding");
  return plain.subarray(0, plain.length - padding);
}
