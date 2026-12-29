// Single-volume Microsoft Cabinet (MS-CAB). Folder offsets refer to the
// concatenated uncompressed blocks, even if a file crosses a block boundary.
function check(ok) {
  if (!ok) throw Error('OneNote CAB 笔记本包结构或数据长度无效');
}

function checksum(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  let sum=0,tail=0,i=0;
  for(;i+4<=bytes.length;i+=4) sum^=view.getUint32(i,true);
  for(;i<bytes.length;i++) tail=(tail<<8)|bytes[i];
  return (sum^tail)>>>0;
}

async function inflateBlock(bytes,folder,at,size) {
  check(bytes[0]===67 && bytes[1]===75);
  // MSZIP resets the deflate stream but keeps its 32 KiB history. Supply
  // that history as a non-final stored block for the browser's raw decoder.
  const n=Math.min(at,32768);
  const prefix=Uint8Array.of(0,n,n>>>8,~n,(~n)>>>8);
  const stream=new Blob([prefix,folder.subarray(at-n,at),bytes.subarray(2)]).stream();
  const reader=stream.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let pos=-n;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      check(pos+value.length<=size);
      if(pos+value.length>0) folder.set(value.subarray(Math.max(0,-pos)),at+Math.max(0,pos));
      pos+=value.length;
    }
    check(pos===size);
  } finally { await reader.cancel().catch(()=>{}); }
}

export async function cabinetSections(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
  check(bytes.length>=36 && u32(0)===0x4643534d && u32(8)===bytes.length);
  const flags=u16(30),folders=[],names=new Set(),files=new Map();
  if(flags&3) throw Error('OneNote 暂不支持跨卷 CAB 笔记本包');
  check(flags===0 || (flags===4 && bytes.length>=40));
  const folderExtra=flags?bytes[38]:0,blockExtra=flags?bytes[39]:0;
  let pos=flags?40+u16(36):36;
  check(pos+u16(26)*(8+folderExtra)<=u32(16) && u32(16)<=bytes.length);
  for(let i=0;i<u16(26);i++,pos+=8+folderExtra) {
    const method=u16(pos+6);
    if(method>1) throw Error('OneNote CAB 暂仅支持无压缩和 MSZIP，请解包后选择 .one 分区');
    folders.push({start:u32(pos),count:u16(pos+4),method,entries:[],blocks:[],size:0});
  }
  pos=u32(16);
  for(let i=0;i<u16(28);i++) {
    check(pos+16<=bytes.length);
    const folder=folders[u16(pos+8)],end=bytes.indexOf(0,pos+16);
    check(folder && end>pos+16 && end-pos<=65551);
    const raw=bytes.subarray(pos+16,end);
    const path=new TextDecoder(u16(pos+14)&128?'utf-8':'windows-1252',{fatal:true}).decode(raw).replaceAll('\\','/');
    check(!names.has(path) && !/[:\x00-\x1f]/.test(path) && path.split('/').every(s=>s && s!=='.' && s!=='..'));
    names.add(path);
    folder.entries.push({path,start:u32(pos+4),size:u32(pos)});
    pos=end+1;
  }
  let total=0;
  for(const folder of folders) {
    check(folder.start>=pos);
    pos=folder.start;
    for(let i=0;i<folder.count;i++) {
      check(pos+8<=bytes.length);
      const packed=u16(pos+4),size=u16(pos+6),start=pos+8+blockExtra,end=start+packed;
      check(size>0 && size<=32768 && packed<=32768+12 && end<=bytes.length);
      if(u32(pos) && u32(pos)!==checksum(bytes.subarray(pos+4,end))) throw Error('OneNote CAB 数据块校验失败');
      check(folder.method || packed===size);
      folder.blocks.push({data:bytes.subarray(start,end),size});
      folder.size+=size;
      total+=size;
      if(total>256*1024**2) throw Error('OneNote CAB 解压后超过 256 MB');
      pos=end;
    }
    let previous=0;
    for(const entry of folder.entries.sort((a,b)=>a.start-b.start)) {
      check(entry.start>=previous && entry.start+entry.size<=folder.size);
      previous=entry.start+entry.size;
    }
  }
  for(const folder of folders) {
    const sections=folder.entries.filter(e=>/[.]one$/i.test(e.path));
    if(!sections.length) continue;
    const out=new Uint8Array(folder.size);
    let at=0;
    for(const {data,size} of folder.blocks) {
      if(folder.method) await inflateBlock(data,out,at,size);
      else out.set(data,at);
      at+=size;
    }
    for(const {path,start,size} of sections) files.set(path,out.subarray(start,start+size));
  }
  return files;
}
