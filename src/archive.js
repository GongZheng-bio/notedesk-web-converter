const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', {fatal:true});
const limit = 256 * 1024 ** 2;
const table = Uint32Array.from({length:256}, (_, n) => {
  for (let i=0; i<8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
// Slicing-by-eight for large ZIP members. The byte loop also handles
// incremental checksums and the final unaligned tail.
const slices=[table];
for(let i=1;i<8;i++) slices.push(slices[i-1].map(v=>(v>>>8)^table[v&255]));
export const crc32 = (data, previous = 0) => {
  let n = previous ^ 0xffffffff;
  let i=0;
  if(data.length>=1024 && data instanceof Uint8Array) {
    const d=view(data), [t0,t1,t2,t3,t4,t5,t6,t7]=slices;
    for(;i<=data.length-8;i+=8) {
      const a=n^d.getUint32(i,true),b=d.getUint32(i+4,true);
      n=t7[a&255]^t6[(a>>>8)&255]^t5[(a>>>16)&255]^t4[a>>>24]^
        t3[b&255]^t2[(b>>>8)&255]^t1[(b>>>16)&255]^t0[b>>>24];
    }
  }
  for (;i<data.length;i++) n = (n >>> 8) ^ table[(n ^ data[i]) & 255];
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
// Reuse immutable result Blobs in the download. Only the current CRC chunk
// needs a temporary byte buffer, even when exporting a large batch.
export async function zipBlobs(results) {
  if (results.reduce((sum, row) => sum + row.blob.size, 0) >= limit) throw Error('ZIP 超过 256 MB，请分批下载');
  const entries = [];
  for (const {name, blob} of results) {
    let crc = 0;
    for (let start=0; start<blob.size; start+=1048576) {
      const chunk = await blob.slice(start,start+1048576).arrayBuffer();
      crc = crc32(new Uint8Array(chunk),crc);
    }
    entries.push([name,blob,crc]);
  }
  return new Blob(zipParts(entries),{type:'application/zip'});
}
const byteLength = data => data instanceof Blob ? data.size : data.length;
export function zipParts(entries, {unix=false}={}, compressed=new Map()) {
  const body = [], index = [], names = new Set();
  let offset = 0, length = 0;
  if (entries.length > 16000) throw Error('ZIP 文件项过多');
  for (const [name, bytes, checksum] of entries) {
    const key = enc.encode(name);
    if (!valid(name) || names.has(name) || key.length > 65535) throw Error('ZIP 文件名无效或重复');
    names.add(name);
    const header = new Uint8Array(30 + key.length), central = new Uint8Array(46 + key.length);
    const h = view(header), c = view(central);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 2048, true);
    h.setUint16(12, 33, true);
    h.setUint32(14, checksum ?? crc32(bytes), true);
    const payload=compressed.get(name)??bytes;
    if(payload!==bytes) h.setUint16(8,8,true);
    h.setUint32(18, byteLength(payload), true);
    h.setUint32(22, byteLength(bytes), true);
    h.setUint16(26, key.length, true);
    header.set(key, 30);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, unix ? 0x0315 : 20, true);
    if (unix) c.setUint32(38, (name.endsWith('/') ? 0o40755 : 0o100644) * 65536, true);
    central.set(header.subarray(4, 30), 6);
    c.setUint32(42, offset, true);
    central.set(key, 46);
    body.push(header, payload);
    index.push(central);
    offset += header.length + byteLength(payload);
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

// Limit temporary memory to one active entry. Older WebKit can still store ZIPs.
export async function zipCompact(entries, options) {
  const total=entries.reduce((sum,[,bytes])=>sum+bytes.length,0);
  if(total>limit) throw Error('ZIP 超过 256 MB，请分批处理');
  if(typeof CompressionStream==='undefined') return zipStore(entries,options);
  const compressed=new Map();
  for(const [name,bytes] of entries) {
    if(bytes.length<256) continue;
    // Deflating large JPEG attachments saves little and copies the photo twice.
    if(bytes.length>=4*1024*1024 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) continue;
    let codec;
    try { codec=new CompressionStream('deflate-raw'); } catch { return zipStore(entries,options); }
    const stream=new Blob([bytes]).stream().pipeThrough(codec);
    const packed=new Uint8Array(await new Response(stream).arrayBuffer());
    if(packed.length<bytes.length) compressed.set(name,packed);
  }
  return concat(zipParts(entries,options,compressed));
}

async function inflate(data, size) {
  let start=0;
  const source=data instanceof Blob ? data.stream() : new ReadableStream({pull(controller){
    if(start>=data.length) return controller.close();
    controller.enqueue(data.subarray(start,start+65536));
    start+=65536;
  }});
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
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

export async function unzip(bytes, {directoryOnly=false,namesOnly=false,select}={}) {
  // Keep large Files on disk. Small archives benefit from a single read.
  const sliced = bytes instanceof Blob && typeof bytes.stream === 'function' && bytes.size >= 4 * 1024 ** 2;
  if (!sliced && !(bytes instanceof Uint8Array)) bytes = new Uint8Array(await bytes.arrayBuffer());
  const lengthOfFile = sliced ? bytes.size : bytes.length;
  const range = async (from,to) => new Uint8Array(await bytes.slice(from,to).arrayBuffer());
  const invalid = () => Error('ZIP 损坏或使用不支持的结构');
  const minimum = Math.max(0, lengthOfFile - 65557);
  let base = sliced ? minimum : 0;
  let section = sliced ? await range(base,lengthOfFile) : bytes;
  let d = view(section);
  const u16 = at => d.getUint16(at-base, true), u32 = at => d.getUint32(at-base, true);
  let end = lengthOfFile - 22;
  while (end >= minimum && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== lengthOfFile)) end--;
  if (end < minimum || u32(end + 4) || u16(end + 8) !== u16(end + 10)) throw invalid();
  const count = u16(end + 10), start = u32(end + 16);
  if (count > 16000 || start + u32(end + 12) !== end) throw invalid();
  if (directoryOnly && end-start > 16*1024**2) throw invalid();
  if (start < base) {
    section = await range(start,end);
    base = start;
    d = view(section);
  }
  const entries = [], names = new Set();
  let at = start, total = 0;
  for (let i=0; i<count; i++) {
    if (at + 46 > end || u32(at) !== 0x02014b50 || u16(at + 34)) throw invalid();
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16);
    let packed = u32(at + 20), size = u32(at + 24);
    const length = u16(at + 28), local = u32(at + 42);
    const next = at + 46 + length + u16(at + 30) + u16(at + 32);
    if (next > end || local + 30 > start) throw invalid();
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
    if (!directoryOnly) {
      if (flags & 0x2041) throw Error('当前版本仅支持无密码 ZIP');
      if (![0, 8].includes(method) || (method === 0 && size !== packed)) throw invalid();
    }
    if (local + 30 + length + packed > start) throw invalid();
    const name = dec.decode(section.subarray(at + 46 - base, at + 46 + length - base));
    if (!valid(name) || names.has(name)) throw invalid();
    names.add(name);
    total += size;
    if (!directoryOnly && total > limit) throw Error('ZIP 解压后超过 256 MB');
    entries.push({name, method, crc, size, local, length, flags, packed});
    at = next;
  }
  if (at !== end) throw invalid();
  if (directoryOnly) return entries.map(({name,flags,method})=>({name,encrypted:!!(flags & 0x2041) || method===99}));
  if (namesOnly) {
    if (entries.some(({flags,method})=>(flags & 0x2041)||method===99)) throw Error('当前版本仅支持无密码 ZIP');
    return entries.map(({name})=>name);
  }
  const files = new Map();
  // Read adjacent small local headers and payloads together, even for thousands of entries.
  let chunk = sliced ? new Uint8Array() : bytes, origin = 0;
  for (const {name, method, crc, size, local, length, flags, packed} of entries) {
    if (select && !select(name, size)) continue;
    if (local < origin || local + 30 + length > origin + chunk.length) {
      origin = local;
      chunk = await range(local,Math.min(start,local + 262144));
    }
    const offset = local - origin, header = view(chunk.subarray(offset));
    if (header.getUint32(0,true) !== 0x04034b50 || header.getUint16(8,true) !== method ||
        header.getUint16(6,true) !== flags || header.getUint16(26,true) !== length ||
        dec.decode(chunk.subarray(offset+30,offset+30+length)) !== name) throw invalid();
    const content = local + 30 + length + header.getUint16(28,true);
    if (content + packed > start) throw invalid();
    const payload = content + packed <= origin + chunk.length
      ? chunk.subarray(content-origin,content-origin+packed) : bytes.slice(content,content+packed);
    const output = method === 8 ? await inflate(payload, size)
      : payload instanceof Blob ? new Uint8Array(await payload.arrayBuffer()) : payload;
    if (crc32(output) !== crc) throw Error('ZIP 文件校验失败');
    files.set(name, output);
  }
  return files;
}
