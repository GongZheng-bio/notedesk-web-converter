import {concat} from './archive.js';
const encoder = new TextEncoder(), decoder = new TextDecoder();
export const empty = new Uint8Array();
export const uuid = () => crypto.randomUUID().toUpperCase();
export function vint(value) {
  let n = BigInt(value);
  const out = [];
  while (n >= 128n) { out.push(Number(n & 127n) | 128); n >>= 7n; }
  return Uint8Array.of(...out, Number(n));
}
export function field(key, value, type) {
  if (typeof value === 'string') value = encoder.encode(value);
  if (value instanceof Uint8Array) return concat([vint(key*8+2), vint(value.length), value]);
  if (type === 1 || type === 5) {
    const bytes = new Uint8Array(type === 1 ? 8 : 4), data = new DataView(bytes.buffer);
    if (type === 1) data.setFloat64(0, value, true);
    else data.setFloat32(0, value, true);
    return concat([vint(key*8+type), bytes]);
  }
  return concat([vint(key*8), vint(value)]);
}
export const packet = data => concat([vint(data.length), data]);
export const real = (key, value) => field(key, value, 1);
export const floats = (...nums) => concat(nums.map((n, i) => field(i+1, n, 5)));
export function pairs(...nums) { return concat(nums.map((n, i) => real(i+1,n))); }

class Cursor {
  constructor(bytes) { this.bytes = bytes; this.at = 0; this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  take(n) {
    if (n > this.bytes.length - this.at) throw Error('笔记索引已截断');
    const bytes = this.bytes.subarray(this.at, this.at+n);
    this.at += n;
    return bytes;
  }
  integer() {
    let value = 0n;
    for (let i=0n; i<64n; i+=7n) {
      const byte = this.take(1)[0];
      if (i === 63n && byte > 1) throw Error('笔记索引整数溢出');
      value |= BigInt(byte & 127) << i;
      if (!(byte & 128)) return value;
    }
    throw Error('笔记索引整数溢出');
  }
}
export function records(bytes) {
  const cursor = new Cursor(bytes), out = [];
  while (cursor.at < bytes.length) {
    const chunk = cursor.take(Number(cursor.integer()));
    if (!chunk.length || out.length >= 1_000_000) throw Error('笔记记录无效');
    out.push(chunk);
  }
  return out;
}
export class Wire {
  constructor(bytes = empty) {
    const cursor = new Cursor(bytes);
    this.fields = new Map();
    let count = 0;
    while (cursor.at < bytes.length) {
      const tag = Number(cursor.integer()), key = Math.floor(tag/8), type = tag % 8;
      if (!key || ++count > 2_000_000) throw Error('笔记索引字段无效');
      let value;
      if (type === 0) value = Number(BigInt.asIntN(64,cursor.integer())); // Preserve signed style sentinels.
      else if (type === 2) value = cursor.take(Number(cursor.integer()));
      else if (type === 1 || type === 5) {
        const offset = cursor.at;
        cursor.take(type === 1 ? 8 : 4);
        value = type === 1 ? cursor.view.getFloat64(offset, true) : cursor.view.getFloat32(offset, true);
      } else throw Error('笔记索引字段类型不支持');
      if (!this.fields.has(key)) this.fields.set(key, []);
      this.fields.get(key).push(value);
    }
  }
  all(key) { return (this.fields.get(key) ?? []).filter(value => value instanceof Uint8Array); }
  data(key) { return this.all(key)[0] ?? empty; }
  text(key) { return decoder.decode(this.data(key)); }
  sub(key) { return new Wire(this.data(key)); }
  num(key, fallback = 0) { const value = this.fields.get(key)?.[0]; return Number.isFinite(value) ? value : fallback; }
}
