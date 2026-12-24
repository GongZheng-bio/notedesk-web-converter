const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', {fatal:true});
const limit = 256 * 1024 ** 2;
const table = Uint32Array.from({length:256}, (_, n) => {
  for (let i=0; i<8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
const crc32 = data => {
  let n = 0xffffffff;
  for (const b of data) n = (n >>> 8) ^ table[(n ^ b) & 255];
  return (n ^ 0xffffffff) >>> 0;
};
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const valid = name => !/[\\:\x00-\x1f]/.test(name) && name.replace(/\/$/, '').split('/').every(s => s && s !== '.' && s !== '..');
export const jsonBytes = value => enc.encode(JSON.stringify(value));
export const jsonValue = value => JSON.parse(dec.decode(value));
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
export function zipParts(entries, {unix=false}={}) {
  const body = [], index = [], names = new Set();
  let offset = 0, length = 0;
  if (entries.length > 16000) throw Error('ZIP 文件项过多');
  for (const [name, bytes] of entries) {
    const key = enc.encode(name);
    if (!valid(name) || names.has(name) || key.length > 65535) throw Error('ZIP 文件名无效或重复');
    names.add(name);
    const header = new Uint8Array(30 + key.length), central = new Uint8Array(46 + key.length);
    const h = view(header), c = view(central);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 2048, true);
    h.setUint16(12, 33, true);
    h.setUint32(14, crc32(bytes), true);
    h.setUint32(18, bytes.length, true);
    h.setUint32(22, bytes.length, true);
    h.setUint16(26, key.length, true);
    header.set(key, 30);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, unix ? 0x0315 : 20, true);
    if (unix) c.setUint32(38, (name.endsWith('/') ? 0o40755 : 0o100644) * 65536, true);
    central.set(header.subarray(4, 30), 6);
    c.setUint32(42, offset, true);
    central.set(key, 46);
    body.push(header, bytes);
    index.push(central);
    offset += header.length + bytes.length;
    length += central.length;
    if (offset + length + 22 > limit) throw Error('ZIP 超过 256 MB，请分批处理');
  }
  const end = new Uint8Array(22), e = view(end);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, length, true);
  e.setUint32(16, offset, true);
  return [...body, ...index, end];
}
export const zipStore = (entries,options) => concat(zipParts(entries,options));

async function inflate(data, size) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const output = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw Error('ZIP 解压大小不符');
      output.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (offset !== size) throw Error('ZIP 解压大小不符');
  return output;
}

export async function unzip(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(await bytes.arrayBuffer());
  const d = view(bytes), invalid = () => Error('ZIP 损坏或使用不支持的结构');
  const u16 = at => d.getUint16(at, true), u32 = at => d.getUint32(at, true);
  const minimum = Math.max(0, bytes.length - 65557);
  let end = bytes.length - 22;
  while (end >= minimum && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < minimum || u32(end + 4) || u16(end + 8) !== u16(end + 10)) throw invalid();
  const count = u16(end + 10), start = u32(end + 16);
  if (count > 16000 || start + u32(end + 12) !== end) throw invalid();
  const entries = [], names = new Set();
  let at = start, total = 0;
  for (let i=0; i<count; i++) {
    if (at + 46 > end || u32(at) !== 0x02014b50 || u16(at + 34)) throw invalid();
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16);
    let packed = u32(at + 20), size = u32(at + 24);
    const length = u16(at + 28), local = u32(at + 42);
    const next = at + 46 + length + u16(at + 30) + u16(at + 32);
    if (next > end || local + 30 > start || u32(local) !== 0x04034b50) throw invalid();
    if (size === 0xffffffff || packed === 0xffffffff) {
      const extraEnd = at + 46 + length + u16(at + 30);
      let cursor = at + 46 + length;
      while (cursor + 4 <= extraEnd) {
        const tag = u16(cursor), extraSize = u16(cursor+2);
        cursor += 4;
        if (cursor + extraSize > extraEnd) throw invalid();
        if (tag === 1) {
          const finish = cursor + extraSize;
          const value = () => {
            if (cursor+8 > finish || u32(cursor+4)) throw invalid();
            const result = u32(cursor); cursor += 8; return result;
          };
          if (size === 0xffffffff) size = value();
          if (packed === 0xffffffff) packed = value();
          break;
        }
        cursor += extraSize;
      }
    }
    if (flags & 0x2041) throw Error('当前版本仅支持无密码 ZIP');
    if (![0, 8].includes(method) || u16(local + 8) !== method || u16(local + 6) !== flags) throw invalid();
    const content = local + 30 + length + u16(local + 28);
    if (content + packed > start || (method === 0 && size !== packed) || u16(local + 26) !== length) throw invalid();
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + length));
    if (!valid(name) || names.has(name) || dec.decode(bytes.subarray(local + 30, local + 30 + length)) !== name) throw invalid();
    names.add(name);
    total += size;
    if (total > limit) throw Error('ZIP 解压后超过 256 MB');
    entries.push({name, method, crc, size, content, packed});
    at = next;
  }
  if (at !== end) throw invalid();
  const files = new Map();
  for (const {name, method, crc, size, content, packed} of entries) {
    const payload = bytes.subarray(content, content + packed);
    const output = method === 8 ? await inflate(payload, size) : payload;
    if (crc32(output) !== crc) throw Error('ZIP 文件校验失败');
    files.set(name, output);
  }
  return files;
}
