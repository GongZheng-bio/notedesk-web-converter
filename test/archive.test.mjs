import test from'node:test';import assert from'node:assert/strict';import{zipStore,unzip,jsonBytes,jsonValue}from'../src/archive.js';test('writes and reads a standard stored ZIP',async()=>{const b=zipStore([['manifest.json',jsonBytes({version:3})],['hello.txt',new TextEncoder().encode('hello')]]),f=await unzip(b);assert.equal(jsonValue(f.get('manifest.json')).version,3);assert.equal(new TextDecoder().decode(f.get('hello.txt')),'hello')});

test('large mixed ZIP preserves attachment bytes and detects CRC errors', async()=>{
  const {zipCompact}=await import('../src/archive.js');
  const input=new Uint8Array(4900000).fill(27);
  const zip=await zipCompact([['notes/1',input],['schema.pb',Uint8Array.of(1,2)]]);
  assert.ok(zip.length<100000);
  const files=await unzip(zip);
  assert.deepEqual(files.get('notes/1'),input);
  assert.deepEqual(files.get('schema.pb'),Uint8Array.of(1,2));
  const view=new DataView(zip.buffer);
  const central=view.getUint32(zip.length-6,true);
  zip[central+16]^=1;
  await assert.rejects(unzip(zip),/校验/);
});

test('large Blob ZIP reads ranges, validates headers, names and checksums', async()=>{
  const {zipCompact}=await import('../src/archive.js');
  const data=new Uint8Array(4500000);
  for(let i=0;i<data.length;i+=65536) crypto.getRandomValues(data.subarray(i,i+65536));
  const text=new Uint8Array(1200000).fill(8);
  const entries=[['stored',data],['deflated',text]];
  for(let i=0;i<1300;i++) entries.push(['long-directory/'+i,Uint8Array.of(i)]);
  const bytes=await zipCompact(entries);
  class RangesOnly extends Blob { arrayBuffer(){throw Error('whole archive read');} }
  const read=()=>unzip(new RangesOnly([bytes]));
  const files=await read();
  assert.equal(files.size,entries.length);
  assert.deepEqual(files.get('stored'),data);
  assert.deepEqual(files.get('deflated'),text);
  bytes[30]^=1;
  await assert.rejects(read(),/ZIP 损坏/);
  bytes[30]^=1;
  bytes[50]^=1;
  await assert.rejects(read(),/校验/);
});

test('batch ZIP reuses result blobs and matches stored ZIP across CRC chunk boundaries',async()=>{
  const {zipBlobs}=await import('../src/archive.js');
  class RangesOnly extends Blob { arrayBuffer(){throw Error('whole result read');} }
  const entries=[['笔记.note',new Uint8Array(2300000).fill(101)],['empty',new Uint8Array()]];
  const zip=await zipBlobs(entries.map(([name,bytes])=>({name,blob:new RangesOnly([bytes])})));
  assert.deepEqual(new Uint8Array(await zip.arrayBuffer()),zipStore(entries));
});

test('Goodnotes backup yields individual notebooks and ignores unrelated members', async()=>{
  const {unpackGoodNotesBackup}=await import('../src/goodnotes-backup.js');
  const {zipCompact}=await import('../src/archive.js');
  const notebook=new Uint8Array(1200).fill(12);
  const zip=new File([await zipCompact([
    ['folder/笔记.GOODNOTES',notebook],
    ['folder/._笔记.GOODNOTES',Uint8Array.of(0)],
    ['__MACOSX/metadata.goodnotes',Uint8Array.of(0)],
    ['folder/archive.goodnotes/',new Uint8Array()],
    ['notes.txt',Uint8Array.of(0)],
    ['other/笔记.GOODNOTES',Uint8Array.of(1)],
  ])],'backup.zip');
  const {files,truncated}=await unpackGoodNotesBackup(zip,2);
  assert.equal(truncated,false);
  assert.deepEqual(files.map(file=>file.name),['笔记.GOODNOTES','笔记.GOODNOTES']);
  assert.deepEqual(new Uint8Array(await files[0].arrayBuffer()),notebook);
  assert.deepEqual(new Uint8Array(await files[1].arrayBuffer()),Uint8Array.of(1));
  const limited=await unpackGoodNotesBackup(zip,1);
  assert.equal(limited.truncated,true);
  assert.equal(limited.files.length,1);
  await assert.rejects(unpackGoodNotesBackup(new Blob([zipStore([['notes.txt',notebook]])]),2),/没有找到/);
  await assert.rejects(unpackGoodNotesBackup(new Blob(['bad ZIP']),2),/ZIP 损坏/);
});

test('deferred keyed objects preserve shared references and reject invalid indices',async()=>{
  const {writePlist,readPlist,UID}=await import('../src/plist.js');
  const bytes=writePlist({$objects:['$null',{name:'文本',next:new UID(2)},[1,2,3]]});
  const table=readPlist(bytes,{lazyObjects:true}).$objects;
  assert.deepEqual(table.get(1),readPlist(bytes).$objects[1]);
  assert.equal(table.get(1),table.get(1));
  assert.deepEqual(table.get(2),[1,2,3]);
  assert.throws(()=>table.get(3),/无效/);
});

test("small ZIP attachments are compressed and round-trip unchanged",async()=>{const {zipCompact}=await import("../src/archive.js");const input=new Uint8Array(100000).fill(42);const zip=await zipCompact([["small.pb",input]]);assert.ok(zip.length<2000);assert.deepEqual((await unzip(zip)).get("small.pb"),input);});

test('ZIP CRC agrees across incremental chunks, unaligned views and every tail length',async()=>{
  const {crc32}=await import('../src/archive.js');
  const data=Uint8Array.from({length:4107},(_,i)=>i*53+(i>>>8));
  assert.equal(crc32(new TextEncoder().encode('123456789')),0xcbf43926);
  for(let n=0;n<8;n++){
    const bytes=data.subarray(3,4099+n);
    let expected=0;
    for(let i=0;i<bytes.length;i+=255) expected=crc32(bytes.subarray(i,i+255),expected);
    assert.equal(crc32(bytes),expected);
    assert.equal(crc32(bytes.subarray(1501),crc32(bytes.subarray(0,1501))),expected);
  }
});

test('legacy attachment filenames match the platform digest across padding boundaries',async()=>{
  const {createHash}=await import('node:crypto');
  const {default:digest}=await import('../src/vendor/md5.js');
  for(const length of [0,1,3,4,55,56,57,63,64,65,119,120,127,128,129,65537]){
    const bytes=Uint8Array.from({length:length+3},(_,i)=>i*33).subarray(3);
    const original=bytes.slice();
    assert.equal(Buffer.from(digest(bytes)).toString('hex'),createHash('md5').update(original).digest('hex'));
    assert.deepEqual(bytes,original);
  }
});
