import {concat} from './archive.js';
export class UID { constructor(index) { this.index=index; } }
export class PlistReal {
  constructor(value) { this.value = value; }
}
const text=new TextEncoder(), ascii=new TextDecoder(), unicode=new TextDecoder('utf-16be');
const width=n=>n<=255?1:n<=65535?2:4;
function integer(n,size) {
  const bytes=new Uint8Array(size);
  let v=BigInt(n);
  for(let i=size-1;i>=0;i--){bytes[i]=Number(v&255n);v>>=8n;}
  return bytes;
}
const tag=n=>Uint8Array.of(n);
const int=n=>concat([tag(16+Math.log2(width(n))),integer(n,width(n))]);
const header=(type,n)=>n<15?tag(type+n):concat([tag(type+15),int(n)]);
export function writePlist(root) {
  const objects=[];
  // Reuse immutable scalars across thousands of attributed text boxes.
  const scalars=new Map(),uids=new Map();
  function add(value) {
    const pool=value instanceof UID?uids:typeof value==='object'?null:scalars;
    const key=value instanceof UID?value.index:value;
    if(pool?.has(key)) return pool.get(key);
    pool?.set(key,objects.length);
    const index = objects.length;
    objects.push(null);
    if (Array.isArray(value)) objects[index] = {kind:'array',refs:value.map(add)};
    else if (value && typeof value==='object' && !(value instanceof Uint8Array) && !(value instanceof UID) && !(value instanceof PlistReal)) {
      const entries=Object.entries(value);
      objects[index] = {kind:'dict',refs:[...entries.map(([key])=>add(key)),...entries.map(([,v])=>add(v))]};
    } else objects[index] = {value};
    return index;
  }
  const top=add(root), refWidth=width(objects.length-1);
  const blocks=objects.map(({kind,refs,value})=>{
    if(kind) return concat([header(kind==='dict'?208:160,kind==='dict'?refs.length/2:refs.length),...refs.map(n=>integer(n,refWidth))]);
    if(value instanceof UID) return concat([tag(128+width(value.index)-1),integer(value.index,width(value.index))]);
    if(value instanceof Uint8Array) return concat([header(64,value.length),value]);
    if(typeof value==='string') {
      if(/^[\x00-\x7f]*$/.test(value)) return concat([header(80,value.length),text.encode(value)]);
      const chars=new Uint8Array(value.length*2), v=new DataView(chars.buffer);
      for(let i=0;i<value.length;i++)v.setUint16(i*2,value.charCodeAt(i));
      return concat([header(96,value.length),chars]);
    }
    if(typeof value==='boolean')return tag(value?9:8);
    if(Number.isInteger(value)&&value>=0&&value<=0xffffffff)return int(value);
    if(typeof value==='number' || value instanceof PlistReal){const out=new Uint8Array(9);out[0]=35;new DataView(out.buffer).setFloat64(1,value instanceof PlistReal ? value.value : value);return out;}
    throw Error('不支持的会话值');
  });
  let end=8;
  const offsets=blocks.map(block=>{const offset=end;end+=block.length;return offset;});
  const offsetWidth=width(end);
  return concat([text.encode('bplist00'),...blocks,...offsets.map(n=>integer(n,offsetWidth)),new Uint8Array(6),tag(offsetWidth),tag(refWidth),integer(objects.length,8),integer(top,8),integer(end,8)]);
}
// Keyed archives refer to the root object table by UID. Keep only the offset
// of each reference until a consumer actually needs that object.
export class PlistObjectTable {
  constructor(length, get) { this.length = length; this.get = get; }
}
export function readPlist(bytes, {preserveReals = false, lazyObjects = false} = {}) {
  const invalid=()=>Error('Notability 二进制会话格式无效');
  const trailer=bytes.length-32;
  if(trailer<8||ascii.decode(bytes.subarray(0,8))!=='bplist00')throw invalid();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const read=(at,n)=>{
    if(!n||n>8||at<0||at+n>bytes.length)throw invalid();
    if(n===1) return bytes[at];
    if(n===2) return view.getUint16(at);
    if(n===4) return view.getUint32(at);
    let out=0n;
    for(let i=0;i<n;i++)out=out*256n+BigInt(bytes[at+i]);
    return out;
  };
  const number=(at,n)=>{const value=Number(read(at,n));if(!Number.isSafeInteger(value))throw invalid();return value;};
  const ow=bytes[trailer+6],rw=bytes[trailer+7];
  const count=number(trailer+8,8),root=number(trailer+16,8),table=number(trailer+24,8);
  if(!ow||ow>8||!rw||rw>8||root>=count||count>1200000||table<8||table+count*ow>trailer)throw invalid();
  const cache=new Array(count),visiting=new Uint8Array(count);
  let links=0;
  function parse(index,depth=0,defer=false) {
    if(index>=count||depth>100||visiting[index])throw invalid();
    if(cache[index]!==undefined)return cache[index];
    let at=number(table+index*ow,ow);
    if(at<8||at>=table)throw invalid();
    const marker=bytes[at++],type=marker>>4;let size=marker&15;
    const bound=n=>{if(at+n>table)throw invalid();};
    if([4,5,6,7,10,11,12,13].includes(type)&&size===15){
      bound(1);const code=bytes[at++];if(code>>4!==1)throw invalid();
      const n=2**(code&15);bound(n);size=number(at,n);at+=n;
    }
    visiting[index]=1;
    let result;
    if(type===0&&[0,8,9].includes(size))result=size===0?null:size===9;
    else if(type===1){const n=2**size;bound(n);if(n>16)throw invalid();result=n<=8?Number(read(at,n)):Number(read(at+8,8));}
    else if(type===2||type===3){const n=2**size;bound(n);if(n!==4&&n!==8)throw invalid();result=n===4?view.getFloat32(at):view.getFloat64(at);if(type===2&&preserveReals)result=new PlistReal(result);}
    else if(type===4){bound(size);result=bytes.subarray(at,at+size);}
    else if([5,6,7].includes(type)){const n=size*(type===6?2:1);bound(n);result=(type===6?unicode:ascii).decode(bytes.subarray(at,at+n));}
    else if(type===8){bound(size+1);result=new UID(number(at,size+1));}
    else if([10,11,12,13].includes(type)){
      const total=size*(type===13?2:1);bound(total*rw);links+=total;if(links>4e6)throw invalid();
      const ref=(i,lazy=false)=>parse(number(at+i*rw,rw),depth+1,lazy);
      if(type===13){result=Object.create(null);for(let i=0;i<size;i++){const k=ref(i);if(typeof k!=='string')throw invalid();result[k]=ref(i+size,lazyObjects && depth===0 && k==="$objects");}}
      else if(defer) {
        for(let i=0;i<size;i++) {
          const child=number(at+i*rw,rw);
          if(child>=count || visiting[child]) throw invalid();
        }
        result=new PlistObjectTable(size,i=>{
          if(!Number.isInteger(i)||i<0||i>=size) throw invalid();
          // Preserve ancestor cycle checks when resolving a deferred reference.
          visiting[root]=visiting[index]=1;
          try { return ref(i); }
          finally { visiting[root]=visiting[index]=0; }
        });
      } else {
        result=new Array(size);
        for(let i=0;i<size;i++) result[i]=ref(i);
      }
    } else throw invalid();
    visiting[index]=0;cache[index]=result;return result;
  }
  return parse(root);
}

