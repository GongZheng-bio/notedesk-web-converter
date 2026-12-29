import {crc32} from './archive.js';
import md5 from './vendor/md5.js';
// MS-ONESTORE. All references are relative to the start of the section,
// including when the caller supplied a slice of a larger buffer.
const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const writeCompactSigned=value=>{
  let encoded=value<0?-value*2-1:value*2; const out=[];
  if(!Number.isSafeInteger(encoded)||encoded>0xffffffff) throw Error('OneNote 笔迹坐标超出编码范围');
  while(encoded>=128){out.push(encoded%128|128);encoded=Math.floor(encoded/128);} out.push(encoded);
  return out;
};
function encodeInkDimensions(channels){
  if(!Array.isArray(channels)||channels.length<2||channels.length>32||!channels.every(values=>
    Array.isArray(values)&&values.length===channels[0].length&&values.every(value=>Number.isInteger(value)&&value>=-0x80000000&&value<=0x7fffffff)))
    throw Error('OneNote 笔迹通道无效');
  const count=channels[0].length;if(!Number.isInteger(count)||count<1||count>100000)throw Error('OneNote 笔迹采样数无效');
  const out=[...writeCompactSigned(count*2)];
  for(const values of channels){let previous=0;for(const value of values){out.push(...writeCompactSigned(value-previous));previous=value;}}
  return Uint8Array.from(out);
}
function requireValid(ok, detail) {
  if (!ok) throw Error('OneNote '+detail);
}
class Cursor {
  constructor(bytes) {
    this.bytes=bytes;
    this.view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    this.pos=0;
  }
  take(length) {
    const at=this.pos;
    requireValid(length>=0 && at+length<=this.bytes.length,'数据被截断');
    this.pos+=length;
    return this.bytes.subarray(at,this.pos);
  }
  number(length=4) {
    const at=this.pos;
    this.take(length);
    return length===8 ? Number(this.view.getBigUint64(at,true)) : this.view['getUint'+length*8](at,true);
  }
  bigNumber() {
    const at=this.pos;
    this.take(8);
    return this.view.getBigUint64(at,true);
  }
  id() { return hex(this.take(16))+'/'+this.number(); }
  ref(offsetType=0,sizeType=0) {
    const offsetWidth=[8,4,2,4][offsetType],sizeWidth=[4,8,1,2][sizeType];
    const offsetRaw=offsetWidth===8?this.bigNumber():BigInt(this.number(offsetWidth));
    const sizeRaw=sizeWidth===8?this.bigNumber():BigInt(this.number(sizeWidth));
    const offset=offsetRaw*BigInt(offsetType>=2?8:1),size=sizeRaw*BigInt(sizeType>=2?8:1);
    if (size===0n) return {offset:0,size:0};
    requireValid(offset<=BigInt(Number.MAX_SAFE_INTEGER) && size<=BigInt(Number.MAX_SAFE_INTEGER),'引用超出安全整数范围');
    return {offset:Number(offset),size:Number(size)};
  }
}

// Property sets share three independent streams of compact identifiers.
const nestedEntries=Symbol("OneStore nested property entries");
function properties(bytes,resolve,collect) {
  const c=new Cursor(bytes),streams=[];
  function stream() {
    const header=c.number();
    streams.push(new Cursor(c.take((header&0xffffff)*4)));
    return header;
  }
  const flags=stream();
  if (!(flags&0x80000000)) {
    const spaceFlags=stream();
    if (spaceFlags&0x40000000) stream();
  }
  function set(depth) {
    requireValid(depth<32,'属性嵌套过深');
    const nested=depth&&collect?[]:null,result=new Map(),keys=new Cursor(c.take(c.number(2)*4));
    while (keys.pos<keys.bytes.length) {
      const word=keys.number(),key=word&0x3ffffff,type=word>>>26&31;
      let value;
      if (type===1) value=null;
      else if (type===2) value=!!(word>>>31);
      else if (type>=3 && type<=6) value=c.number(1<<(type-3));
      else if (type===7) value=c.take(c.number());
      else if (type>=8 && type<=13) {
        const src=streams[(type-8)>>1],count=type%2?c.number():1;
        requireValid(!count || (src && count*4<=src.bytes.length-src.pos),'属性引用越界');
        value=Array.from({length:count},()=>resolve(src.number()));
      } else if (type===16 || type===17) {
        const count=type===16?c.number():1;
        if (type===16 && count) requireValid((c.number()>>>26&31)===17,'属性数组类型无效');
        requireValid(count*2<=bytes.length-c.pos,'属性数组过长');
        value=Array.from({length:count},()=>set(depth+1));
      } else throw Error('OneNote 未知属性类型 '+type);
      result.set(key,value);
      if(collect) {
        const entry={id:key,type,value,rawType:type};
        if(nested) nested.push(entry);
        collect(entry,depth);
      }
    }
    const decoded=Object.fromEntries(result);
    if(nested) Object.defineProperty(decoded,nestedEntries,{value:nested});
    return decoded;
  }
  return set(0);
}

function writeU16(value) { const out=new Uint8Array(2); new DataView(out.buffer).setUint16(0,value,true); return out; }
function writeU32(value) { const out=new Uint8Array(4); new DataView(out.buffer).setUint32(0,value>>>0,true); return out; }
function writeU64(value) { const out=new Uint8Array(8); new DataView(out.buffer).setBigUint64(0,BigInt(value),true); return out; }
function float32Bits(value) { const out=new ArrayBuffer(4); const view=new DataView(out); view.setFloat32(0,value,true); return view.getUint32(0,true); }
function float32(value) { const out=new ArrayBuffer(4); const view=new DataView(out); view.setUint32(0,value>>>0,true); return view.getFloat32(0,true); }
function concatBytes(parts) {
  const size=parts.reduce((sum,part)=>sum+part.length,0),out=new Uint8Array(size); let at=0;
  for (const part of parts) { out.set(part,at); at+=part.length; }
  return out;
}
function align4(bytes) { return bytes.length%4 ? concatBytes([bytes,new Uint8Array(4-bytes.length%4)]) : bytes; }
function propertySetBody(bytes) { return bytes.subarray(12); }

const fileNodeOffsetWidths=[8,4,2,4];
const fileNodeSizeWidths=[4,8,1,2];
export function oneNoteReferenceFormat(offset,size) {
  const stpFormat=offset<=0xffffffff?1:offset%8===0&&offset/8<=0xffffffff?3:0;
  const cbFormat=size<=2040?2:size<=Number.MAX_SAFE_INTEGER?1:0;
  if(stpFormat===0||cbFormat===0)throw Error('OneNote FileNode 引用超出可编码范围');
  return {stpFormat,cbFormat};
}

function guidBytes(value) {
  if (typeof value==='string' && /^[0-9a-f]{32}$/i.test(value))
    return Uint8Array.from(value.match(/../g).map(part=>parseInt(part,16)));
  if (value instanceof Uint8Array && value.length===16) return value;
  throw Error('OneNote GUID 无效');
}

export function encodeFileNodeReference(offset,size,stpFormat=2,cbFormat=2) {
  const offsetWidth=fileNodeOffsetWidths[stpFormat], sizeWidth=fileNodeSizeWidths[cbFormat];
  if (!offsetWidth || !sizeWidth || !Number.isInteger(offset) || !Number.isInteger(size) || offset<0 || size<0)
    throw Error('OneNote FileNode 引用无效');
  const offsetScale=stpFormat>=2?8:1, sizeScale=cbFormat>=2?8:1;
  if (offset%offsetScale || size%sizeScale) throw Error('OneNote FileNode 引用未对齐：offset='+offset+' size='+size+' stpFormat='+stpFormat+' cbFormat='+cbFormat);
  const offsetValue=offset/offsetScale, sizeValue=size/sizeScale;
  const max=(width)=>width===8?Number.MAX_SAFE_INTEGER:2**(width*8)-1;
  if (offsetValue>max(offsetWidth) || sizeValue>max(sizeWidth)) throw Error('OneNote FileNode 引用越界');
  const out=new Uint8Array(offsetWidth+sizeWidth),view=new DataView(out.buffer);
  if (offsetWidth===8) view.setBigUint64(0,BigInt(offsetValue),true);
  else if (offsetWidth===4) view.setUint32(0,offsetValue,true);
  else if (offsetWidth===2) view.setUint16(0,offsetValue,true);
  else view.setUint8(0,offsetValue);
  const at=offsetWidth;
  if (sizeWidth===8) view.setBigUint64(at,BigInt(sizeValue),true);
  else if (sizeWidth===4) view.setUint32(at,sizeValue,true);
  else if (sizeWidth===2) view.setUint16(at,sizeValue,true);
  else view.setUint8(at,sizeValue);
  return out;
}

// Encode one FileNode header and body. For kind 0, body is inline. For kinds
// 1 and 2, body must begin with the encoded FileNode reference.
export function encodeFileNode(tag,body,{kind=0,stpFormat=0,cbFormat=0}={}) {
  if (!Number.isInteger(tag) || tag<0 || tag>0x3ff || !(body instanceof Uint8Array))
    throw Error('OneNote FileNode 参数无效');
  if (!Number.isInteger(kind) || kind<0 || kind>2 || !Number.isInteger(stpFormat) || stpFormat<0 || stpFormat>3 ||
      !Number.isInteger(cbFormat) || cbFormat<0 || cbFormat>3) throw Error('OneNote FileNode 格式无效');
  const length=body.length+4;
  if (length>0x1fff) throw Error('OneNote FileNode 过长');
  const word=0x80000000|(kind<<27)|(cbFormat<<25)|(stpFormat<<23)|(length<<10)|tag;
  return concatBytes([writeU32(word),body]);
}

export function encodeObjectDeclaration2({compactId,jcid,metadata=0,refCount=1,propertyOffset,propertySize,propertyBytes,tag=0xa4,stpFormat=2,cbFormat=2}={}) {
  if (!Number.isInteger(compactId) || compactId<0 || compactId>0xffffffff ||
      !Number.isInteger(jcid) || jcid<0 || jcid>0xffffffff || !Number.isInteger(metadata) || metadata<0 || metadata>255 ||
      !Number.isInteger(refCount) || refCount<0 || refCount>0xffffffff) throw Error('OneNote ObjectDeclaration 参数无效');
  const ref=encodeFileNodeReference(propertyOffset,propertySize,stpFormat,cbFormat);
  const readOnly=tag===0xc4||tag===0xc5;
  if(readOnly&&(!(propertyBytes instanceof Uint8Array)||propertyBytes.length!==propertySize))
    throw Error('OneNote 只读对象声明缺少完整属性块');
  const largeCount=refCount>255||tag===0xa5||tag===0xc5;
  const body=concatBytes([ref,writeU32(compactId),writeU32(jcid),new Uint8Array([metadata]),
    largeCount?writeU32(refCount):new Uint8Array([refCount]),
    ...(readOnly?[Uint8Array.from(md5(propertyBytes))]:[])]);
  const actualTag=largeCount&&(tag===0xa4||tag===0xc4)?tag+1:tag;
  return encodeFileNode(actualTag,body,{kind:1,stpFormat,cbFormat});
}

export function encodeGlobalIdTableEntry(index,guid) {
  if (!Number.isInteger(index) || index<0 || index>0xffffffff) throw Error('OneNote Global ID 索引无效');
  return encodeFileNode(0x24,concatBytes([writeU32(index),guidBytes(guid)]));
}

export function encodeGlobalIdTableStart() {
  return encodeFileNode(0x22,new Uint8Array());
}

export function encodeGlobalIdTableEnd() {
  return encodeFileNode(0x28,new Uint8Array());
}

export function encodeObjectGroupEnd() {
  return encodeFileNode(0xb8,new Uint8Array());
}

export function encodeObjectGroupStart(guid,extra=0) {
  return encodeFileNode(0xb4,concatBytes([guidBytes(guid),writeU32(extra)]));
}

export function encodeRootObjectReference(guid,rootRole,extra=0,tag=0x5a) {
  if (!Number.isInteger(rootRole) || rootRole<0 || rootRole>0xffffffff ||
      !Number.isInteger(extra) || extra<0 || extra>0xffffffff) throw Error('OneNote Root Reference 参数无效');
  return encodeFileNode(tag,concatBytes([guidBytes(guid),writeU32(extra),writeU32(rootRole)]));
}

// RevisionManifest nodes. ExGuid is encoded as a 16-byte GUID followed by a
// 32-bit value. These encoders only create the inline manifest nodes. The
// surrounding manifest list and active ObjectSpace reference still need to be
// updated together by a complete writer.
export function encodeRevisionManifestListStart(guid,value=1) {
  if (!Number.isInteger(value)||value<0||value>0xffffffff) throw Error('OneNote RevisionManifestListStart 参数无效');
  return encodeFileNode(0x14,concatBytes([guidBytes(guid),writeU32(value),writeU32(0)]));
}

export function encodeRevisionManifestStart6({revisionGuid,revisionValue=1,parentGuid,parentValue=0,revisionRole=1,odcsDefault=0}={}) {
  if (!Number.isInteger(revisionRole)||revisionRole<0||revisionRole>0xffffffff||
      !Number.isInteger(revisionValue)||revisionValue<0||revisionValue>0xffffffff||
      !Number.isInteger(parentValue)||parentValue<0||parentValue>0xffffffff||
      !Number.isInteger(odcsDefault)||odcsDefault<0||odcsDefault>0xffff)
    throw Error('OneNote RevisionManifestStart6 参数无效');
  return encodeFileNode(0x1e,concatBytes([guidBytes(revisionGuid),writeU32(revisionValue),
    guidBytes(parentGuid),writeU32(parentValue),writeU32(revisionRole),writeU16(odcsDefault)]));
}

export function encodeRevisionManifestEnd() {
  return encodeFileNode(0x1c,new Uint8Array());
}

export function encodeObjectGroupListReference({listOffset,listSize,guid,value=0,stpFormat=2,cbFormat=2}={}) {
  if (!Number.isInteger(value)||value<0||value>0xffffffff) throw Error('OneNote ObjectGroupListReference 参数无效');
  return encodeFileNode(0xb0,concatBytes([encodeFileNodeReference(listOffset,listSize,stpFormat,cbFormat),guidBytes(guid),writeU32(value)]),{kind:2,stpFormat,cbFormat});
}

// MS-ONESTORE 2.5.20 and 2.6.10. A group reference is followed by
// an inline override record, even when there are no overridden counts.
function encodeObjectGroupDependencyOverrides(fragment) {
  const view=new DataView(fragment.buffer,fragment.byteOffset,fragment.byteLength);
  let checksum=0;
  for(let at=16;at+4<=fragment.length-20;) {
    const word=view.getUint32(at,true);
    const tag=word&1023,length=word>>>10&8191;
    if(!word||tag===0xff) break;
    requireValid(length>=4 && at+length<=fragment.length-20,'对象组声明节点长度无效');
    if(tag===0xa4||tag===0xa5||tag===0xc4||tag===0xc5) {
      const refLength=fileNodeOffsetWidths[word>>>23&3]+fileNodeSizeWidths[word>>>25&3];
      const countOffset=at+4+refLength+9;
      const count=tag===0xa4||tag===0xc4?view.getUint8(countOffset):view.getUint32(countOffset,true);
      checksum=crc32(writeU32(count),checksum);
    }
    at+=length;
  }
  return encodeFileNode(0x84,concatBytes([nextFragmentRef(0,0),writeU32(0),writeU32(0),writeU32(checksum)]),{kind:1});
}

export function encodeRevisionManifestListReference({listOffset,listSize,stpFormat=2,cbFormat=2}={}) {
  return encodeFileNode(0x10,encodeFileNodeReference(listOffset,listSize,stpFormat,cbFormat),
    {kind:2,stpFormat,cbFormat});
}

export function encodeObjectSpaceManifestListReference({listOffset,listSize,spaceGuid,value=1,stpFormat=2,cbFormat=2}={}) {
  if (!Number.isInteger(value)||value<0||value>0xffffffff) throw Error('OneNote ObjectSpaceManifestListReference 参数无效');
  return encodeFileNode(0x08,concatBytes([encodeFileNodeReference(listOffset,listSize,stpFormat,cbFormat),guidBytes(spaceGuid),writeU32(value)]),
    {kind:2,stpFormat,cbFormat});
}

export function encodeRevisionManifest({revisionGuid,revisionValue=1,parentGuid,parentValue=0,revisionRole=1,odcsDefault=0,objectGroupReferences=[],roots=[]}={}) {
  if (!Array.isArray(objectGroupReferences)||!Array.isArray(roots)) throw Error('OneNote RevisionManifest 列表无效');
  return concatBytes([
    encodeRevisionManifestStart6({revisionGuid,revisionValue,parentGuid,parentValue,revisionRole,odcsDefault}),
    ...objectGroupReferences.map(reference=>encodeObjectGroupListReference(reference)),
    ...roots.map(root=>encodeRootObjectReference(root.guid,root.role,root.value??root.extra??0,root.tag??0x5a)),
    encodeRevisionManifestEnd(),
  ]);
}

export function encodeRevisionManifestList({listGuid,listValue=1,revisions=[]}={}) {
  if (!Array.isArray(revisions)) throw Error('OneNote RevisionManifestList 修订列表无效');
  return concatBytes([
    encodeRevisionManifestListStart(listGuid,listValue),
    ...revisions.map(revision=>encodeRevisionManifest(revision)),
  ]);
}

export function encodeObjectSpaceManifestList({spaceGuid,revisionListOffset,revisionListSize,revisionListReferences=[],stpFormat=2,cbFormat=2}={}) {
  if (!Array.isArray(revisionListReferences)) throw Error('OneNote ObjectSpaceManifestList 修订引用无效');
  const first=encodeFileNode(0x0c,concatBytes([guidBytes(spaceGuid),writeU32(1)]));
  const references=[encodeRevisionManifestListReference({listOffset:revisionListOffset,listSize:revisionListSize,stpFormat,cbFormat}),
    ...revisionListReferences.map(reference=>encodeRevisionManifestListReference({...reference,stpFormat,cbFormat}))];
  return concatBytes([first,...references]);
}

export function encodeTransactionLogFragment(entries=[],{nextOffset=0,nextSize=0}={}) {
  if (!Array.isArray(entries) || !entries.every(entry=>Number.isInteger(entry?.srcId)&&entry.srcId>=0&&entry.srcId<=0xffffffff&&
    Number.isInteger(entry?.switch)&&entry.switch>=0&&entry.switch<=0xffffffff))
    throw Error('OneNote TransactionLog 条目无效');
  if (!Number.isInteger(nextOffset)||nextOffset<0||!Number.isInteger(nextSize)||nextSize<0)
    throw Error('OneNote TransactionLog 后继引用无效');
  const records=concatBytes(entries.map(entry=>concatBytes([writeU32(entry.srcId),writeU32(entry.switch)])));
  return concatBytes([records,writeU32(1),writeU32(crc32(records)),nextFragmentRef(nextOffset,nextSize)]);
}

function nextFragmentRef(offset,size) {
  return !offset&&!size ? concatBytes([writeU64(0xffffffffffffffffn),writeU32(0)]) : encodeFileNodeReference(offset,size,0,0);
}

const fileNodeHeader=Uint8Array.from([0xc4,0xf4,0xf7,0xf5,0xb1,0x7a,0x56,0xa4]);
const fileNodeTail=Uint8Array.from([0x4b,0xba,0x33,0x82,0xc3,0x15,0xc2,0x8b]);

// Encode the linked fragment wrapper used by the FileNode list. The output is
// self-contained and can be chained by supplying the next fragment address.
export function encodeFileNodeFragment(nodes,{listId=0,sequence=0,nextOffset=0,nextSize=0,padTo=0}={}) {
  if (!Array.isArray(nodes) || !nodes.every(node=>node instanceof Uint8Array) ||
      !Number.isInteger(listId) || listId<0 || !Number.isInteger(sequence) || sequence<0 ||
      !Number.isInteger(nextOffset) || nextOffset<0 || !Number.isInteger(nextSize) || nextSize<0)
    throw Error('OneNote FileNode 分片参数无效');
  let body=concatBytes([writeU32(listId),writeU32(sequence),...nodes]);
  const minimum=body.length+8+12+8;
  const total=padTo ? Math.ceil(Math.max(minimum,padTo)/4)*4 : Math.ceil(minimum/4)*4;
  if (total<minimum || total%4) throw Error('OneNote FileNode 分片尺寸无效');
  const nodeArea=total-8-12-8;
  body=concatBytes([body,new Uint8Array(nodeArea-body.length)]);
  return concatBytes([fileNodeHeader,body,nextFragmentRef(nextOffset,nextSize),fileNodeTail]);
}

function align8Number(value) { return Math.ceil(value/8)*8; }
function align8Bytes(bytes) { return bytes.length%8 ? concatBytes([bytes,new Uint8Array(8-bytes.length%8)]) : bytes; }

// Build one self-contained ObjectGroupList fragment and its property data.
// The result is an allocation candidate only. It does not update any native
// index or claim that the surrounding .one file is writable.
export function buildOneNoteObjectGroupCandidate({source,templateSourceId,text,guid,compactIndex,localId=1,groupListId=0x1000,propertyOffset=null,fragmentOffset=null}={}) {
  if (!(source instanceof Uint8Array) || !Number.isInteger(compactIndex) || compactIndex<0 || compactIndex>0xffffff ||
      !Number.isInteger(localId) || localId<0 || localId>255 || !Number.isInteger(groupListId) || groupListId<0 ||
      typeof text!=='string' || typeof guid!=='string') throw Error('OneNote 对象组候选参数无效');
  const store=readStore(source);
  const template=[...store.spaces.values()].flatMap(space=>[...space.objects.values()])
    .find(object=>object.id===templateSourceId);
  if (!template || !template.declaration) throw Error('OneNote 对象组候选缺少文本模板对象');
  if (template.type!==0x6000e) throw Error('OneNote 对象组候选模板必须是文本对象');
  const utf16=new Uint8Array((text.length+1)*2);
  for (let index=0;index<text.length;index++) { const code=text.charCodeAt(index); utf16[index*2]=code&255; utf16[index*2+1]=code>>>8; }
  const entries=template.rawPropertyEntries().map(entry=>entry.id===7202?{...entry,value:utf16}:entry);
  const payload=align8Bytes(encodeRawOneNoteProperties(entries));
  const dataOffset=propertyOffset===null?align8Number(source.length):propertyOffset;
  if (dataOffset<source.length || dataOffset%8) throw Error('OneNote 对象组候选属性偏移无效');
  const fragmentAt=fragmentOffset===null?align8Number(dataOffset+payload.length):fragmentOffset;
  if (fragmentAt<dataOffset+payload.length || fragmentAt%8) throw Error('OneNote 对象组候选分片偏移无效');
  const compactId=compactIndex*256+localId;
  const declaration=encodeObjectDeclaration2({compactId,jcid:template.declaration.jcid,metadata:template.declaration.metadata,
    refCount:1,propertyOffset:dataOffset,propertySize:payload.length,tag:0xa4,stpFormat:1,cbFormat:2});
  const groupGuid=guid.toLowerCase();
  const nodes=[encodeObjectGroupStart(groupGuid),encodeGlobalIdTableStart(),encodeGlobalIdTableEntry(compactIndex,groupGuid),
    encodeGlobalIdTableEnd(),declaration,encodeObjectGroupEnd()];
  const fragment=encodeFileNodeFragment(nodes,{listId:groupListId,sequence:0,padTo:align8Number(44+nodes.reduce((sum,node)=>sum+node.length,0))});
  const fileEnd=fragmentAt+fragment.length;
  return {format:'onenote-object-group-candidate',canWrite:false,reason:'候选对象组尚未接入 RevisionManifest',
    templateSourceId,text,guid:groupGuid,compactId,compactIndex,localId,groupListId,propertyOffset:dataOffset,propertySize:payload.length,
    fragmentOffset:fragmentAt,fragmentSize:fragment.length,fileEnd,propertyBytes:payload,fragmentBytes:fragment,
    nodes:nodes.map((node,index)=>({index,size:node.length,tag:new DataView(node.buffer,node.byteOffset,4).getUint32(0,true)&1023})),
    checks:{propertyAligned:dataOffset%8===0&&payload.length%8===0,fragmentAligned:fragmentAt%8===0,
      declarationPointsToProperty:true,globalIdMatchesCompactId:true,groupTerminated:true}};
}

// Build an ink container with fresh paths and styles in its own object group.
export function buildOneNoteInkObjectGroupCandidate({source,spaceId,templateContainerId,pageId=null,strokes,guid,compactIndex,groupListId=0x1000,propertyOffset=null,fragmentOffset=null}={}){
  if(!(source instanceof Uint8Array)||!Array.isArray(strokes)||!strokes.length||typeof guid!=='string'||
    !Number.isInteger(compactIndex)||compactIndex<0||compactIndex>0xfffff)throw Error('OneNote 笔迹候选参数无效');
  const store=readStore(source),space=store.spaces.get(spaceId);
  if(!space)throw Error('OneNote 笔迹候选对象空间不存在');
  const template=space.objects.get(templateContainerId);
  if(!template||template.type!==0x60014||!template.declaration)throw Error('OneNote 笔迹容器模板无效');
  const sourcePaths=[];
  for(const item of strokes){
    if(!Array.isArray(item.points)||item.points.length<1||item.points.length>100000||
      !item.points.every(point=>Array.isArray(point)&&point.length===2&&point.every(Number.isFinite)))
      throw Error('OneNote 笔迹坐标无效');
    const sourceId=item.sourcePathId??item.sourceId;
    const path=sourceId?space.objects.get(sourceId):null;
    if(sourceId&&(!path||path.type!==0x20047))throw Error('OneNote 笔迹 Path 模板无效');
    const styleId=path?.props()[13321]?.[0]??item.strokePropertiesId??[...space.objects.values()].find(object=>object.type===0x120048)?.id;
    const style=styleId&&space.objects.get(styleId);
    if(!style||style.type!==0x120048||!style.declaration)throw Error('OneNote 笔迹 StrokeProperties 模板无效');
    sourcePaths.push({item,path,style});
  }
  const base=propertyOffset===null?align8Number(source.length):propertyOffset;
  if(base<source.length||base%8)throw Error('OneNote 笔迹属性偏移无效');
  const groupGuid=guid.toLowerCase(),globalGuids=new Map([[compactIndex,groupGuid]]),globalIndices=new Map([[groupGuid,compactIndex]]);
  let nextGlobal=compactIndex+1;
  const compactFor=id=>{
    const slash=id.lastIndexOf('/'),objectGuid=id.slice(0,slash),local=Number(id.slice(slash+1));
    if(!globalIndices.has(objectGuid)){if(nextGlobal>0xffffff)throw Error('OneNote 笔迹对象标识符表已耗尽');globalIndices.set(objectGuid,nextGlobal);globalGuids.set(nextGlobal++,objectGuid);}
    return globalIndices.get(objectGuid)*256+local;
  };
  const cloneEntries=object=>object.rawPropertyEntries().map(entry=>{
    const type=entry.rawType??entry.type;return type>=8&&type<=13?{...entry,value:entry.value.map(value=>compactFor(object.resolveCompactId(value)))}:entry;
  });
  const page=pageId?space.objects.get(pageId):null;
  if(pageId&&(!page||page.type!==0x6000b||!page.declaration))throw Error('OneNote 笔迹目标页面无效');
  const containerProps=template.props();
  const parentX=(float32(containerProps[7188])||0)*36,parentY=(float32(containerProps[7189])||0)*36;
  const scaleX=float32(containerProps[7238])||1,scaleY=float32(containerProps[7239])||1;
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,penRadius=0;
  for(const {item} of sourcePaths) {
    penRadius=Math.max(penRadius,(item.width??1)/72);
    for(const [x,y] of item.points) {
      left=Math.min(left,(x-parentX)/36); top=Math.min(top,(y-parentY)/36);
      right=Math.max(right,(x-parentX)/36); bottom=Math.max(bottom,(y-parentY)/36);
    }
  }
  const width=right-left,height=bottom-top;
  const bounds=[
    left,top,width,height,
    left-penRadius,top-penRadius,width+2*penRadius,height+2*penRadius,
  ];
  const dataTemplate=[...space.objects.values()].find(object=>object.type===0x2003b&&object.declaration);
  const pathTemplate=sourcePaths.find(entry=>entry.path)?.path??[...space.objects.values()].find(object=>object.type===0x20047&&object.declaration);
  if(!dataTemplate||!pathTemplate)throw Error('OneNote 笔迹候选缺少 InkData 或 Path 模板');
  const nextCompact=(local)=>compactIndex*256+local;
  const styleCompacts=new Map();
  const pathRecords=sourcePaths.map(({item,path,style},index)=>{
    const styleId=style.id;
    const styleKey=[styleId,item.color??'#000000',item.width??1,item.opacity??1,JSON.stringify(item.pressureData??null)].join('|');
    if(!styleCompacts.has(styleKey))styleCompacts.set(styleKey,{compactId:nextCompact(3+sourcePaths.length+styleCompacts.size),style,item});
    const styleCompact=styleCompacts.get(styleKey).compactId,pathId=nextCompact(index+3);
    const raw=path?.rawPropertyEntries()??pathTemplate.rawPropertyEntries();
    const entries=raw.map(entry=>{
      if(entry.id===13321)return {...entry,value:[styleCompact]};
      // OneNote uses a distinct stroke UUID even when paths have identical geometry.
      if(entry.id===13338)return {...entry,value:guidBytes(crypto.randomUUID().replaceAll('-',''))};
      if(entry.id===13323){
        const dimensions=style.props()[13322];
        if(!(dimensions instanceof Uint8Array)||dimensions.length%32||dimensions.length<64)throw Error('OneNote 笔迹样式缺少有效 InkDimensions');
        const ids=[];for(let at=0;at<dimensions.length;at+=32)ids.push(hex(dimensions.subarray(at,at+16)));
        const xIndex=ids.indexOf('8f6a8a59c052a04b93afaf357411a561'),yIndex=ids.indexOf('759f3fb5e0049844a7eec30dbb5a9011');
        if(xIndex<0||yIndex<0)throw Error('OneNote 笔迹样式缺少 X/Y InkDimensions');
        const channels=Array.from({length:ids.length},()=>Array(item.points.length).fill(0));
        channels[xIndex]=item.points.map(([x])=>Math.round((x-parentX)*2540/72/scaleX));
        channels[yIndex]=item.points.map(([,y])=>Math.round((y-parentY)*2540/72/scaleY));
        const pressureIndex=ids.indexOf('2d500773f4f9184eb3f22ce1b1a3610c');
        if(pressureIndex>=0){
          const view=new DataView(dimensions.buffer,dimensions.byteOffset+pressureIndex*32,32);
          const minimum=view.getInt32(16,true),maximum=view.getInt32(20,true);
          channels[pressureIndex]=Array.from({length:item.points.length},(_,pointIndex)=>{
            const value=item.pressureData?.samples?.[Math.min(pointIndex,item.pressureData.samples.length-1)];
            return Number.isFinite(value)?Math.max(minimum,Math.min(maximum,Math.round(value))):Math.round((minimum+maximum)/2);
          });
        }
        return {...entry,value:encodeInkDimensions(channels)};
      }
      return entry;
    });
    return {item,path,style,pathId,styleCompact,payload:align8Bytes(encodeRawOneNoteProperties(entries))};
  });
  const dataId=nextCompact(2),containerId=nextCompact(1);
  const dataEntries=cloneEntries(dataTemplate).map(entry=>entry.id===13334?{...entry,value:pathRecords.map(record=>record.pathId)}:entry);
  if(!dataEntries.some(entry=>entry.id===13334))dataEntries.push({id:13334,rawType:9,value:pathRecords.map(record=>record.pathId)});
  const containerEntriesFinal=cloneEntries(template).map(entry=>{
    if(entry.id===13333)return {...entry,value:[dataId]};
    if(entry.id>=13470&&entry.id<=13477)return {...entry,value:float32Bits(bounds[entry.id-13470])};
    return entry;
  });
  if(!containerEntriesFinal.some(entry=>entry.id===13333))containerEntriesFinal.push({id:13333,rawType:8,value:[dataId]});
  const styleRecords=[...styleCompacts.values()].map(({style,compactId,item})=>{
    const color=/^#[0-9a-f]{6}$/i.test(item.color??'')?parseInt(item.color.slice(1),16):0;
    const storedColor=((color&0xff)<<16)|(color&0xff00)|((color>>>16)&0xff);
    const widthBits=float32Bits(Math.max(.2,(item.width??1)*2540/72));
    const transparency=Math.round((1-Math.max(0,Math.min(1,item.opacity??1)))*255);
    const entries=cloneEntries(style).map(entry=>entry.id===13327?{...entry,value:storedColor}
      :entry.id===13324||entry.id===13325?{...entry,value:widthBits}
        :entry.id===13332?{...entry,value:transparency}:entry);
    if(!entries.some(entry=>entry.id===13327))entries.push({id:13327,rawType:5,value:storedColor});
    if(!entries.some(entry=>entry.id===13324))entries.push({id:13324,rawType:5,value:widthBits});
    if(!entries.some(entry=>entry.id===13325))entries.push({id:13325,rawType:5,value:widthBits});
    if(!entries.some(entry=>entry.id===13332))entries.push({id:13332,rawType:3,value:transparency});
    return {style,compactId,refCount:pathRecords.filter(record=>record.styleCompact===compactId).length,payload:align8Bytes(encodeRawOneNoteProperties(entries))};
  });
  const pagePayload=page?align8Bytes(encodeRawOneNoteProperties(cloneEntries(page).map(entry=>entry.id===7200?{...entry,value:[...entry.value,nextCompact(1)]}:entry))):null;
  const payloads=[...(page?[pagePayload]:[]),align8Bytes(encodeRawOneNoteProperties(containerEntriesFinal)),
    align8Bytes(encodeRawOneNoteProperties(dataEntries)),...pathRecords.map(record=>record.payload),...styleRecords.map(record=>record.payload)];
  let offset=base;const offsets=payloads.map(payload=>{const at=offset;offset=align8Number(offset+payload.length);return at;});
  const declarations=[...(page?[encodeObjectDeclaration2({compactId:compactFor(page.id),jcid:page.declaration.jcid,metadata:page.declaration.metadata,refCount:page.declaration.refCount,propertyOffset:offsets[0],propertySize:pagePayload.length,tag:0xa4,...oneNoteReferenceFormat(offsets[0],pagePayload.length)})]:[]),
    encodeObjectDeclaration2({compactId:containerId,jcid:template.declaration.jcid,metadata:template.declaration.metadata,refCount:1,propertyOffset:offsets[page?1:0],propertySize:payloads[page?1:0].length,tag:0xa4,...oneNoteReferenceFormat(offsets[page?1:0],payloads[page?1:0].length)}),
    encodeObjectDeclaration2({compactId:dataId,jcid:dataTemplate.declaration.jcid,metadata:dataTemplate.declaration.metadata,refCount:1,propertyOffset:offsets[page?2:1],propertySize:payloads[page?2:1].length,tag:0xa4,...oneNoteReferenceFormat(offsets[page?2:1],payloads[page?2:1].length)}),
    ...pathRecords.map((record,index)=>{const offset=offsets[index+(page?3:2)];return encodeObjectDeclaration2({compactId:record.pathId,jcid:(record.path??pathTemplate).declaration.jcid,metadata:(record.path??pathTemplate).declaration.metadata,refCount:1,propertyOffset:offset,propertySize:record.payload.length,tag:0xa4,...oneNoteReferenceFormat(offset,record.payload.length)});}),
    ...styleRecords.map((record,index)=>{
      const offset=offsets[index+(page?3:2)+pathRecords.length];
      return encodeObjectDeclaration2({compactId:record.compactId,jcid:record.style.declaration.jcid,
        metadata:record.style.declaration.metadata,refCount:record.refCount,propertyOffset:offset,
        propertySize:record.payload.length,propertyBytes:record.payload,tag:0xc4,
        ...oneNoteReferenceFormat(offset,record.payload.length)});
    })
  ];
  const nodes=[encodeObjectGroupStart(groupGuid),encodeGlobalIdTableStart(),...([...globalGuids].sort((a,b)=>a[0]-b[0]).map(([index,id])=>encodeGlobalIdTableEntry(index,id))),encodeGlobalIdTableEnd(),encodeFileNode(0x8c,concatBytes([guidBytes(groupGuid),writeU32(1)])),...declarations,encodeObjectGroupEnd()];
  const fragmentAt=fragmentOffset===null?align8Number(offset):fragmentOffset;if(fragmentAt<offset||fragmentAt%8)throw Error('OneNote 笔迹分片偏移无效');
  const fragment=encodeFileNodeFragment(nodes,{listId:groupListId,sequence:0,padTo:align8Number(44+nodes.reduce((sum,node)=>sum+node.length,0))});
  return {format:'onenote-ink-object-group-candidate',canWrite:false,reason:page?'笔迹对象组已连接页面树，仍需客户端验证':'笔迹对象组尚未接入活动修订或页面对象树',spaceId,templateContainerId,pageId,guid:groupGuid,compactIndex,compactId:containerId,groupListId,propertyOffset:base,fragmentOffset:fragmentAt,propertySize:offset-base,fragmentSize:fragment.length,fileEnd:fragmentAt+fragment.length,propertyBytes:concatBytes(payloads),fragmentBytes:fragment,propertyOffsets:{page:page?offsets[0]:null,container:offsets[page?1:0],inkData:offsets[page?2:1],paths:pathRecords.map((record,index)=>offsets[index+(page?3:2)]),strokeProperties:styleRecords.map((record,index)=>offsets[index+(page?3:2)+pathRecords.length])},sourcePathIds:sourcePaths.map(({path})=>path?.id??null),pathIds:pathRecords.map(record=>record.pathId),strokePropertiesIds:sourcePaths.map(({style})=>style.id),nodes:nodes.map(node=>({size:node.length,tag:new DataView(node.buffer,node.byteOffset,4).getUint32(0,true)&1023})),checks:{pointCountsMatch:true,stylesResolved:pathRecords.every(record=>globalGuids.has(record.styleCompact>>>8)),pageReferenceUpdated:!!page}};
}

function writeHeaderReference(bytes,offset,reference) {
  const view=new DataView(bytes.buffer,bytes.byteOffset+offset,12);
  view.setBigUint64(0,BigInt(reference.offset),true);
  view.setUint32(8,reference.size,true);
}

// Lay out a candidate at the end of a real section and update only the
// physical file-length and transaction-log header fields. The candidate is
// intentionally still unreachable from the root FileNodeList.
export function buildOneNoteAppendedObjectGroupCandidate({source,candidate}={}) {
  if (!(source instanceof Uint8Array) || !candidate || !(candidate.propertyBytes instanceof Uint8Array) ||
      !(candidate.fragmentBytes instanceof Uint8Array)) throw Error('OneNote 追加候选参数无效');
  const store=readStore(source);
  const propertyOffset=align8Number(source.length);
  const fragmentOffset=align8Number(propertyOffset+candidate.propertyBytes.length);
  const transactionOffset=align8Number(fragmentOffset+candidate.fragmentBytes.length);
  const transactionEntries=[{srcId:candidate.groupListId,switch:candidate.nodes.length}];
  const transactionBytes=encodeTransactionLogFragment(transactionEntries);
  const fileLength=transactionOffset+transactionBytes.length;
  const bytes=new Uint8Array(fileLength);
  bytes.set(source,0);
  bytes.set(candidate.propertyBytes,propertyOffset);
  bytes.set(candidate.fragmentBytes,fragmentOffset);
  bytes.set(transactionBytes,transactionOffset);
  writeHeaderReference(bytes,160,{offset:transactionOffset,size:transactionBytes.length});
  new DataView(bytes.buffer).setBigUint64(196,BigInt(fileLength),true);
  const parsed=readStore(bytes);
  const appendedList=parsed.fileNodeLists.find(list=>list.rootOffset===fragmentOffset);
  return {...candidate,format:'onenote-appended-object-group-candidate',canWrite:false,
    reason:'追加候选仍未接入根索引或活动 RevisionManifest',propertyOffset,fragmentOffset,transactionOffset,
    transactionSize:transactionBytes.length,fileLength,bytes,
    appendedList:appendedList?{listId:appendedList.listId,nodeCount:appendedList.nodes.length,
      committedNodeCount:appendedList.committedNodeCount,transactionCountMatches:appendedList.transactionCountMatches}:null,
    checks:{headerLengthMatches:parsed.header.expectedFileLength===fileLength,
      transactionLogReparsed:parsed.transactionLogFragments.some(item=>item.offset===transactionOffset),
      candidateRemainsUnreachable:!parsed.fileNodeLists.some(list=>list.rootOffset===fragmentOffset)}};
}

function rawFileNode(node) { return concatBytes([writeU32(node.word),node.bodyBytes]); }

// Experimental revision writer. With pageId, also update the page's child
// references. Client compatibility still requires independent validation.
export function buildOneNoteRevisionVisibilityCandidate({source,templateSourceId,spaceId,text,objectGuid,revisionGuid,
  pageId=null,position=null,textWidth=null,compactIndex,inkStrokes=null,inkTemplateContainerId=null,groupListId=null,revisionListId=null,spaceListId=null}={}) {
  if (!(source instanceof Uint8Array) || typeof spaceId!=='string' || typeof objectGuid!=='string' ||
      typeof revisionGuid!=='string' || !Number.isInteger(compactIndex)) throw Error('OneNote 修订候选参数无效');
  const store=readStore(source);
  const usedListIds=new Set([...store.transactionNodeCounts.keys(),...store.fileNodeLists.map(list=>list.listId)]);
  let nextListId=Math.max(0x0fff,...usedListIds)+1;
  const allocateListId=()=>{
    while(usedListIds.has(nextListId)) nextListId++;
    if (nextListId>0xffffffff) throw Error('OneNote 新列表编号已耗尽');
    const id=nextListId++;
    usedListIds.add(id);
    return id;
  };
  // Every FileNodeList fragment needs a unique ID, including each new group.
  groupListId=allocateListId();
  revisionListId=allocateListId();
  spaceListId=allocateListId();
  const space=store.spaces.get(spaceId);
  if (!space) throw Error('OneNote 修订候选对象空间不存在');
  const rootList=store.fileNodeLists.find(list=>list.rootOffset===store.header.fileNodeListRoot.offset);
  if (!rootList) throw Error('OneNote 修订候选根列表不存在');
  const rootSpaceNode=rootList.nodes.find(node=>node.tag===0x08 &&
    hex(node.bodyBytes.subarray(node.bodyBytes.length-20,node.bodyBytes.length-4))===spaceId.split('/')[0]);
  if (!rootSpaceNode) throw Error('OneNote 修订候选找不到对象空间根引用');
  const spaceRef={reference:rootSpaceNode.data};
  const oldSpaceList=store.fileNodeLists.find(list=>list.rootOffset===spaceRef.reference.offset);
  if (!oldSpaceList) throw Error('OneNote 修订候选对象空间清单不存在');
  const revisionReference=oldSpaceList.nodes.findLast(node=>node.tag===0x10)?.data;
  const revisionList=revisionReference && store.revisionLists.find(list=>
    list.reference.offset===revisionReference.offset && list.reference.size===revisionReference.size);
  if (!revisionList) throw Error('OneNote 修订候选活动修订清单不存在');
  const active=revisionList.revisions.findLast(revision=>revision.role===1 && !revision.context);
  if (!active) throw Error('OneNote 修订候选活动修订不存在');
  const oldRevisionList=store.fileNodeLists.find(list=>list.rootOffset===revisionList.reference.offset);
  if (!oldRevisionList) throw Error('OneNote 修订候选修订清单不存在');
  const base=align8Number(source.length);
  const template=templateSourceId?[...space.objects.values()].find(object=>object.id===templateSourceId):null;
  if (!inkStrokes && (!template || !template.declaration)) throw Error('OneNote 修订候选缺少文本模板对象');
  if (inkStrokes && (!inkTemplateContainerId || !Array.isArray(inkStrokes) || !inkStrokes.length))
    throw Error('OneNote 修订候选缺少笔迹容器或笔迹对象');
  const newTextId=objectGuid.toLowerCase()+'/'+(compactIndex*256+1&255);
  let objectCandidate;
  if (!pageId) {
    if (inkStrokes) throw Error('OneNote 笔迹写回必须指定目标页面');
    objectCandidate=buildOneNoteObjectGroupCandidate({source,templateSourceId,text,guid:objectGuid,compactIndex,
      groupListId,propertyOffset:base});
  } else {
    const page=space.objects.get(pageId);
    if (!page || page.type!==0x6000b || !page.declaration) throw Error('OneNote 修订候选页面对象不存在');
    // Compact indices are local to each object's Global ID Table. Rebase
    // references by resolved GUID before combining templates in a new group.
    const globalGuids=new Map([[compactIndex,objectGuid]]);
    const indices=new Map([[objectGuid,compactIndex]]);
    let nextGlobal=compactIndex+1;
    const encodeId=id=>{
      const slash=id.lastIndexOf('/'),guid=id.slice(0,slash),local=Number(id.slice(slash+1));
      if (!indices.has(guid)) {
        if (nextGlobal>0xffffff) throw Error('OneNote 新对象标识符表已耗尽');
        indices.set(guid,nextGlobal);
        globalGuids.set(nextGlobal++,guid);
      }
      return indices.get(guid)*256+local;
    };
    const rebase=object=>object.rawPropertyEntries().map(entry=>{
      const type=entry.rawType??entry.type;
      if (type<8||type>13) return entry;
      return {...entry,value:entry.value.map(value=>encodeId(object.resolveCompactId(value)))};
    });
    const pageCompactId=encodeId(page.id);
    const pageEntries=rebase(page);
    const children=pageEntries.find(entry=>entry.id===7200);
    if (!children || !Array.isArray(children.value)) throw Error('OneNote 修订候选页面没有可更新的子对象列表');
    const pageChildId=compactIndex*256+(inkStrokes?1:2);
    const pagePayload=align8Bytes(encodeRawOneNoteProperties(pageEntries.map(entry=>
      entry.id===7200?{...entry,value:[...entry.value,pageChildId]}:entry)));
    if (inkStrokes) {
      objectCandidate=buildOneNoteInkObjectGroupCandidate({source,spaceId,templateContainerId:inkTemplateContainerId,pageId,
        strokes:inkStrokes,guid:objectGuid,compactIndex,groupListId,propertyOffset:base});
    }
    if (!inkStrokes) {
    const textUtf16=new Uint8Array((text.length+1)*2);
    for (let index=0;index<text.length;index++) { const code=text.charCodeAt(index); textUtf16[index*2]=code&255; textUtf16[index*2+1]=code>>>8; }
    // A plain text insertion has no inherited run boundaries or title flags.
    // Preserve the paragraph-level font/style reference, but drop run-level
    // boundaries and embedded-object references from the donor text. A single
    // default run needs no stale UTF-16 boundary from the template.
    const sourceCharacterStyleId=template.props()[7699]?.[0];
    const sourceParagraphStyleId=template.props()[13356]?.[0];
    const sourceCharacterStyle=typeof sourceCharacterStyleId==='string' ? space.objects.get(sourceCharacterStyleId) : null;
    const sourceParagraphStyle=typeof sourceParagraphStyleId==='string' ? space.objects.get(sourceParagraphStyleId) : null;
    if (!sourceCharacterStyle?.declaration || !sourceParagraphStyle?.declaration)
      throw Error('OneNote 新增文本缺少可复制的字符样式或段落样式');
    // Inherit the immutable styles through the parent revision.
    const textEntries=rebase(template).filter(entry=>![13400,7698].includes(entry.id))
      .map(entry=>entry.id===7202?{...entry,value:textUtf16}
        :entry.id===7699?{...entry,value:entry.value.slice(0,1)}:entry);
    const textPayload=align8Bytes(encodeRawOneNoteProperties(textEntries));
    const outline=[...space.objects.values()].find(object=>object.type===0x6000c&&object.declaration);
    const paragraph=[...space.objects.values()].find(object=>object.type===0x6000d&&object.declaration);
    if (!outline||!paragraph) throw Error('OneNote 新增文本缺少原生大纲和段落模板');
    const outlineEntries=rebase(outline).filter(entry=>![7316,7348,7391].includes(entry.id))
      .map(entry=>entry.id===7200?{...entry,value:[compactIndex*256+3]}
        :position && entry.id===7188?{...entry,value:float32Bits(position.x/36)}
          :position && entry.id===7189?{...entry,value:float32Bits(position.y/36)}
            :textWidth && entry.id===7195?{...entry,value:float32Bits(textWidth/36)}:entry);
    if (position && !outlineEntries.some(entry=>entry.id===7188))
      outlineEntries.push({id:7188,rawType:5,value:float32Bits(position.x/36)});
    if (position && !outlineEntries.some(entry=>entry.id===7189))
      outlineEntries.push({id:7189,rawType:5,value:float32Bits(position.y/36)});
    if (textWidth && !outlineEntries.some(entry=>entry.id===7195))
      outlineEntries.push({id:7195,rawType:5,value:float32Bits(textWidth/36)});
    const paragraphEntries=rebase(paragraph).filter(entry=>![7200,7316,7348,7391].includes(entry.id))
      .map(entry=>entry.id===7199?{...entry,value:[compactIndex*256+1]}:entry);
    const outlinePayload=align8Bytes(encodeRawOneNoteProperties(outlineEntries));
    const paragraphPayload=align8Bytes(encodeRawOneNoteProperties(paragraphEntries));
    const pageOffset=base, textOffset=align8Number(pageOffset+pagePayload.length);
    const outlineOffset=align8Number(textOffset+textPayload.length);
    const paragraphOffset=align8Number(outlineOffset+outlinePayload.length);
    const nodes=[encodeObjectGroupStart(objectGuid),encodeGlobalIdTableStart(),
      ...[...globalGuids].sort((a,b)=>a[0]-b[0]).map(([index,guid])=>encodeGlobalIdTableEntry(index,guid)),
      encodeGlobalIdTableEnd(),encodeFileNode(0x8c,concatBytes([guidBytes(objectGuid),writeU32(1)])),
      encodeObjectDeclaration2({compactId:pageCompactId,jcid:page.declaration.jcid,metadata:page.declaration.metadata,
        refCount:page.declaration.refCount,propertyOffset:pageOffset,propertySize:pagePayload.length,tag:0xa4,...oneNoteReferenceFormat(pageOffset,pagePayload.length)}),
      encodeObjectDeclaration2({compactId:compactIndex*256+1,jcid:template.declaration.jcid,metadata:template.declaration.metadata,
        refCount:1,propertyOffset:textOffset,propertySize:textPayload.length,tag:0xa4,...oneNoteReferenceFormat(textOffset,textPayload.length)}),
      ...[[outline,2,outlineOffset,outlinePayload],[paragraph,3,paragraphOffset,paragraphPayload]].map(([object,localId,offset,payload])=>
        encodeObjectDeclaration2({compactId:compactIndex*256+localId,jcid:object.declaration.jcid,metadata:object.declaration.metadata,
          refCount:1,propertyOffset:offset,propertySize:payload.length,tag:0xa4,...oneNoteReferenceFormat(offset,payload.length)})),
      encodeObjectGroupEnd()];
    const fragment=encodeFileNodeFragment(nodes,{listId:groupListId,sequence:0,
      padTo:align8Number(44+nodes.reduce((sum,node)=>sum+node.length,0))});
    objectCandidate={format:'onenote-page-object-group-candidate',canWrite:false,
      propertyBytes:concatBytes([pagePayload,textPayload,outlinePayload,paragraphPayload]),
      fragmentBytes:fragment,fragmentOffset:align8Number(paragraphOffset+paragraphPayload.length),fragmentSize:fragment.length,
      fileEnd:align8Number(paragraphOffset+paragraphPayload.length)+fragment.length,groupListId,compactId:compactIndex*256+1,
      pageId,updatedPageId:page.id,newTextId,propertySize:pagePayload.length+textPayload.length+
        outlinePayload.length+paragraphPayload.length,
      nodes:nodes.map(node=>({size:node.length,tag:new DataView(node.buffer,node.byteOffset,4).getUint32(0,true)&1023}))};
    objectCandidate.propertyOffsets={page:pageOffset,text:textOffset,outline:outlineOffset,paragraph:paragraphOffset};
    } else {
      const pageOffset=base;
      if(objectCandidate.pageId!==pageId)throw Error('OneNote 笔迹页面对象没有写入候选组');
      if(objectCandidate.propertyOffsets.page!==pageOffset)throw Error('OneNote 笔迹页面属性与候选组位置无效');
    }
  }
  const groupOffset=objectCandidate.fragmentOffset;
  const groupFragment=objectCandidate.fragmentBytes;
  const revisionOffset=align8Number(groupOffset+groupFragment.length);
  // Publish a delta in the default context, preserving other contexts and the parent roots.
  const revisionNodes=oldRevisionList.nodes.map(rawFileNode);
  revisionNodes.push(encodeRevisionManifestStart6({revisionGuid,parentGuid:active.id.guid,parentValue:active.id.value}),
    encodeObjectGroupListReference({listOffset:groupOffset,listSize:groupFragment.length,guid:objectGuid,
      ...oneNoteReferenceFormat(groupOffset,groupFragment.length)}),
    encodeObjectGroupDependencyOverrides(groupFragment),
    ...(active.roots??[]).map(root=>encodeRootObjectReference(root.guid,root.role,root.value)),
    encodeRevisionManifestEnd());
  const revisionFragment=encodeFileNodeFragment(revisionNodes,{listId:revisionListId,sequence:0,
    padTo:align8Number(44+revisionNodes.reduce((sum,node)=>sum+node.length,0))});
  const spaceOffset=align8Number(revisionOffset+revisionFragment.length);
  const newRevisionReference=encodeRevisionManifestListReference({listOffset:revisionOffset,
    listSize:revisionFragment.length,...oneNoteReferenceFormat(revisionOffset,revisionFragment.length)});
  let replacedRevisionReference=false;
  const spaceNodes=oldSpaceList.nodes.map(node=>{
    if (node.tag===0x10 && node.data===revisionReference) {
      replacedRevisionReference=true;
      return newRevisionReference;
    }
    return rawFileNode(node);
  });
  if (!replacedRevisionReference) spaceNodes.push(newRevisionReference);
  const spaceFragment=encodeFileNodeFragment(spaceNodes,{listId:spaceListId,sequence:0,
    padTo:align8Number(44+spaceNodes.reduce((sum,node)=>sum+node.length,0))});
  const rootOffset=align8Number(spaceOffset+spaceFragment.length);
  const rootNodes=rootList.nodes.map(node=>{
    if (node===rootSpaceNode) {
      // stpFormat 2 stores the offset in a 16-bit scaled field. Appended
      // fragments can exceed that range, so widen this reference while
      // preserving the existing size encoding.
      const stpFormat=spaceOffset/8<=0xffff?rootSpaceNode.stpFormat:3;
      return encodeObjectSpaceManifestListReference({listOffset:spaceOffset,
        listSize:spaceFragment.length,spaceGuid:spaceId.split('/')[0],value:Number(spaceId.split('/')[1]??1),
        stpFormat,cbFormat:rootSpaceNode.cbFormat});
    }
    return rawFileNode(node);
  });
  const rootFragment=encodeFileNodeFragment(rootNodes,{listId:rootList.listId,sequence:0,
    padTo:Math.max(rootList.fragments[0].size,44+rootNodes.reduce((sum,node)=>sum+node.length,0))});
  const transactionOffset=align8Number(rootOffset+rootFragment.length);
  // Compact the committed list lengths into one transaction, including the hash list.
  const counts=new Map(store.transactionNodeCounts);
  counts.delete(0);
  counts.delete(oldRevisionList.listId);
  counts.delete(oldSpaceList.listId);
  counts.set(groupListId,objectCandidate.nodes.length);
  counts.set(revisionListId,revisionNodes.length);
  counts.set(spaceListId,spaceNodes.length);
  counts.set(rootList.listId,rootNodes.length);
  const transactionBytes=encodeTransactionLogFragment(Array.from(counts,([srcId,count])=>({srcId,switch:count})));
  const fileLength=transactionOffset+transactionBytes.length;
  const bytes=new Uint8Array(fileLength); bytes.set(source);
  bytes.set(objectCandidate.propertyBytes,base); bytes.set(groupFragment,groupOffset);
  bytes.set(revisionFragment,revisionOffset); bytes.set(spaceFragment,spaceOffset); bytes.set(rootFragment,rootOffset);
  bytes.set(transactionBytes,transactionOffset);
  const headerView=new DataView(bytes.buffer);
  headerView.setUint32(96,1,true);
  // Distinguish this snapshot from the previous version in the client cache.
  bytes.set(guidBytes(revisionGuid),212);
  headerView.setBigUint64(228,headerView.getBigUint64(228,true)+1n,true);
  writeHeaderReference(bytes,172,{offset:rootOffset,size:rootFragment.length});
  writeHeaderReference(bytes,160,{offset:transactionOffset,size:transactionBytes.length});
  new DataView(bytes.buffer).setBigUint64(196,BigInt(fileLength),true);
  return {format:'onenote-revision-visibility-candidate',canWrite:false,
    reason:pageId?'实验性页面文本写入尚需客户端验证':'候选修订已连接但页面对象树尚未更新',spaceId,templateSourceId,text,objectGuid,revisionGuid,
    offsets:{property:base,group:groupOffset,revision:revisionOffset,space:spaceOffset,root:rootOffset,transaction:transactionOffset},
    sizes:{property:objectCandidate.propertySize,group:groupFragment.length,revision:revisionFragment.length,
      space:spaceFragment.length,root:rootFragment.length,transaction:transactionBytes.length,file:fileLength},bytes,
    checks:{rootRepointed:true,appendedRevisionList:true,objectGroupIncluded:true}};
}

export function inspectOneNoteObjectGroupCandidate(candidate) {
  if (!candidate || !(candidate.fragmentBytes instanceof Uint8Array) || !(candidate.propertyBytes instanceof Uint8Array))
    throw Error('OneNote 对象组候选字节无效');
  const bytes=candidate.fragmentBytes, view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  requireValid(bytes.length>=36,'对象组候选分片过短');
  requireValid(hex(bytes.subarray(0,8))==='c4f4f7f5b17a56a4','对象组候选分片头无效');
  const listId=view.getUint32(8,true),sequence=view.getUint32(12,true);
  const tags=[],nodes=[]; let at=16,tail=bytes.length-20;
  while(at+4<=tail) {
    const word=view.getUint32(at,true),tag=word&1023,length=word>>>10&8191;
    if (!word||tag===255) break;
    requireValid(length>=4&&at+length<=tail,'对象组候选节点长度无效');
    tags.push(tag); nodes.push({tag,offset:at,length}); at+=length;
  }
  requireValid(tags[0]===0xb4&&tags.at(-1)===0xb8,'对象组候选边界节点无效');
  requireValid(tags.includes(0x22)&&tags.includes(0x24)&&tags.includes(0xa4),'对象组候选缺少对象声明');
  const propertyEntries=[]; properties(candidate.propertyBytes,value=>value,entry=>propertyEntries.push(entry));
  return {listId,sequence,tags,nodes,propertySize:candidate.propertyBytes.length,propertyEntries,
    hasTextProperty:propertyEntries.some(entry=>entry.id===7202&&entry.rawType===7),
    compactId:candidate.compactId,propertyOffset:candidate.propertyOffset,
    declarationMatchesCandidate:tags.includes(0xa4)&&candidate.compactId>=0};
}

// Encode the compact property-set format used by ObjectDeclaration nodes.
// Entries use {id,type,value}. Supported types are empty, bool, u8, u16, u32,
// u64, bytes, object, objects, space, spaces, context and contexts. Reference
// values are compact u32 IDs. The function is intentionally independent from
// FileNode writing so its output can be validated before it is used there.
export function encodeOneNoteProperties(entries, options={}) {
  if (!Array.isArray(entries) || entries.length>0xffff) throw Error('OneNote 属性条目数量无效');
  const streams=[[],[],[]];
  const streamIndex=type=>type==='object'||type==='objects'?0:type==='space'||type==='spaces'?1:2;
  const typeCode={empty:1,bool:2,u8:3,u16:4,u32:5,u64:6,bytes:7,object:8,objects:9,space:10,spaces:11,context:12,contexts:13,set:17,sets:16};
  const descriptors=entries.map(entry=>{
    if (!entry || !Number.isInteger(entry.id) || entry.id<0 || entry.id>0x3ffffff) throw Error('OneNote 属性 ID 无效');
    const type=entry.type, code=typeCode[type];
    if (!code) throw Error('OneNote 不支持的属性类型 '+type);
    if (type==='bool') {
      if (typeof entry.value!=='boolean') throw Error('OneNote 布尔属性值无效');
      return {word:(code<<26)|entry.id|(entry.value?0x80000000:0),value:new Uint8Array()};
    }
    if (type==='empty') return {word:(code<<26)|entry.id,value:new Uint8Array()};
    if (type==='bytes') {
      if (!(entry.value instanceof Uint8Array)) throw Error('OneNote 字节属性值无效');
      return {word:(code<<26)|entry.id,value:concatBytes([writeU32(entry.value.length),entry.value])};
    }
    if (type==='u8'||type==='u16'||type==='u32'||type==='u64') {
      if (typeof entry.value!=='number' && typeof entry.value!=='bigint') throw Error('OneNote 标量属性值无效');
      const max=type==='u8'?0xff:type==='u16'?0xffff:type==='u32'?0xffffffff:null;
      if (max!==null && (!Number.isInteger(entry.value)||entry.value<0||entry.value>max)) throw Error('OneNote 标量属性越界');
      return {word:(code<<26)|entry.id,value:type==='u8'?new Uint8Array([entry.value]):type==='u16'?writeU16(entry.value):type==='u32'?writeU32(entry.value):writeU64(entry.value)};
    }
    if (type==='set'||type==='sets') {
      const values=type==='set'?[entry.value]:entry.value;
      if (!Array.isArray(values) || (type==='set'&&values.length!==1)) throw Error('OneNote 嵌套属性值无效');
      const nested=values.map(value=>propertySetBody(encodeOneNoteProperties(normalizeNestedPropertyEntries(value),{...options,compact:false})));
      if (type==='set') return {word:(code<<26)|entry.id,value:nested[0]};
      const nestedCode=(17<<26)|0;
      return {word:(code<<26)|entry.id,value:concatBytes([writeU32(nested.length),writeU32(nestedCode),...nested])};
    }
    const values=type.endsWith('s')?entry.value:[entry.value];
    if (!Array.isArray(values) || !values.every(value=>Number.isInteger(value)&&value>=0&&value<=0xffffffff)) throw Error('OneNote 引用属性值无效');
    const stream=streams[streamIndex(type)];
    const start=stream.length/4;
    for (const value of values) stream.push(...writeU32(value));
    return {word:(code<<26)|entry.id,value:type.endsWith('s')?writeU32(values.length):new Uint8Array(),streamStart:start};
  });
  const streamBytes=streams.map(stream=>new Uint8Array(stream));
  const headers=[streamBytes[0].length/4,0x40000000|streamBytes[1].length/4,streamBytes[2].length/4];
  const keys=concatBytes([writeU16(entries.length),...descriptors.map(item=>writeU32(item.word))]);
  const values=[];
  for (const item of descriptors) {
    const type=item.word>>>26&31;
    if (type>=8&&type<=13) {
      if (type%2===0) continue;
      values.push(item.value);
    } else values.push(item.value);
  }
  if(options.compact && !streamBytes[1].length && !streamBytes[2].length) return concatBytes([writeU32(headers[0]|0x80000000),streamBytes[0],keys,...values]);
  return concatBytes([writeU32(headers[0]),streamBytes[0],writeU32(headers[1]),streamBytes[1],writeU32(headers[2]),streamBytes[2],keys,...values]);
}

function normalizeNestedPropertyEntries(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value!=='object' || value instanceof Uint8Array)
    throw Error('OneNote 嵌套属性映射无效');
  return Object.entries(value).map(([id,item])=>({id:Number(id),type:inferNestedPropertyType(item),value:item}));
}

function inferNestedPropertyType(value) {
  if (typeof value==='boolean') return 'bool';
  if (value instanceof Uint8Array) return 'bytes';
  if (typeof value==='number' || typeof value==='bigint') return 'u32';
  if (Array.isArray(value)) {
    if (value.every(item=>Number.isInteger(item)&&item>=0&&item<=0xffffffff)) return 'objects';
    return 'sets';
  }
  if (value && typeof value==='object') return 'set';
  throw Error('OneNote 嵌套属性类型无法推断');
}

// Re-encode entries returned by inspectOneNoteProperties without collapsing
// their native scalar and reference types. Reference entries must provide
// compact numeric IDs in value. This is used when cloning an existing
// OneStore object as a template for a new native object.
function normalizeRawProperties(entries) {
  if (!Array.isArray(entries)) throw Error('OneNote 原始属性条目无效');
  const typeName={1:'empty',2:'bool',3:'u8',4:'u16',5:'u32',6:'u64',7:'bytes',8:'object',9:'objects',10:'space',11:'spaces',12:'context',13:'contexts',16:'sets',17:'set'};
  const normalized=entries.map(entry=>{
    const type=typeName[entry?.rawType??entry?.type];
    if (!type) throw Error('OneNote 原始属性类型无效');
    const value=type.endsWith('s') || type==='objects' || type==='spaces' || type==='contexts'
      ? entry.value
      : (type==='object' || type==='space' || type==='context') && Array.isArray(entry.value)
        ? entry.value[0] : entry.value;
    if(type==='set'||type==='sets') {
      const sets=value.map(item=>item[nestedEntries]?normalizeRawProperties(item[nestedEntries]):item);
      return {id:entry.id,type,value:type==='set'?sets[0]:sets};
    }
    return {id:entry.id,type,value};
  });
  // OneStore property sets may contain repeated property IDs. The parser
  // preserves these entries because some native structures use repeated
  // page-layout records. Encoding the number of entries as a count is valid
  // even when IDs repeat, so only enforce the format's actual count limit.
  return normalized;
}

export function encodeRawOneNoteProperties(entries, options={}) {
  return encodeOneNoteProperties(normalizeRawProperties(entries),{compact:true,...options});
}

export function cloneOneNoteProperties(entries,replacements={}) {
  if (!Array.isArray(entries) || !replacements || typeof replacements!=='object')
    throw Error('OneNote 属性克隆参数无效');
  return encodeRawOneNoteProperties(entries.map(entry=>
    Object.hasOwn(replacements,String(entry.id)) ? {...entry,value:replacements[String(entry.id)]} : entry));
}

export function decodeOneNoteProperties(bytes, resolve=value=>value) {
  if (!(bytes instanceof Uint8Array)) throw Error('OneNote 属性字节无效');
  return properties(bytes,resolve);
}

export function inspectOneNoteProperties(bytes) {
  const entries=[];
  properties(bytes,value=>value,entry=>entries.push(entry));
  return entries;
}

export function readStore(bytes) {
  requireValid(bytes instanceof Uint8Array && bytes.length>=1024 && hex(bytes.subarray(0,16))==='e4525c7b8cd8a74daeb15378d02996d3','需要原生 .one 分区');
  const header=new Cursor(bytes);
  header.pos=48;
  requireValid(hex(header.take(16))==='3fdd9a101b91f549a5d01791edc8aed8','不支持此分区版本');
  const headerReference=offset=>{
    const view=new DataView(bytes.buffer,bytes.byteOffset+offset,12);
    const stpRaw=view.getBigUint64(0,true),cb=view.getUint32(8,true);
    return {offset:stpRaw<=BigInt(Number.MAX_SAFE_INTEGER)?Number(stpRaw):null,size:cb,
      isNil:stpRaw===0xffffffffffffffffn&&cb===0,isZero:stpRaw===0n&&cb===0};
  };
  const headerInfo={
    hashedChunkList:headerReference(148),
    transactionLog:headerReference(160),
    fileNodeListRoot:headerReference(172),
    freeChunkList:headerReference(184),
    expectedFileLength:Number(new DataView(bytes.buffer,bytes.byteOffset+196,8).getBigUint64(0,true)),
    freeSpaceInFreeChunkList:Number(new DataView(bytes.buffer,bytes.byteOffset+204,8).getBigUint64(0,true)),
  };
  const transactionLogFragments=[];
  const transactionEntries=[];
  if (!headerInfo.transactionLog.isNil && !headerInfo.transactionLog.isZero) {
    let reference=headerInfo.transactionLog;
    const seenTransactions=new Set();
    while (reference && reference.size) {
      requireValid(reference.offset!==null && reference.offset>=1024 && reference.offset+reference.size<=bytes.length,
        'TransactionLog 引用越界');
      requireValid(!seenTransactions.has(reference.offset),'TransactionLog 存在循环');
      seenTransactions.add(reference.offset);
      // The transaction log may contain trailing alignment bytes before its
      // final 12-byte fragment reference. The reference parser consumes only
      // complete 8-byte entries, matching MS-ONESTORE readers.
      requireValid(reference.size>=12,'TransactionLog 分片尺寸无效');
      const view=new DataView(bytes.buffer,bytes.byteOffset+reference.offset,reference.size);
      const entries=[];
      for(let at=0;at<reference.size-12;at+=8) {
        const entry={srcId:view.getUint32(at,true),switch:view.getUint32(at+4,true)};
        if (entry.srcId!==1) { entries.push(entry); transactionEntries.push(entry); }
      }
      const nextRaw=view.getBigUint64(reference.size-12,true),nextSize=view.getUint32(reference.size-4,true);
      const next={offset:nextRaw<=BigInt(Number.MAX_SAFE_INTEGER)?Number(nextRaw):null,size:nextSize,
        isNil:nextRaw===0xffffffffffffffffn&&nextSize===0,isZero:nextRaw===0n&&nextSize===0};
      transactionLogFragments.push({offset:reference.offset,size:reference.size,entries,next});
      if (next.isNil||next.isZero||next.size===0) break;
      reference={offset:next.offset,size:next.size};
    }
  }
  const transactionNodeCounts=new Map();
  for (const entry of transactionEntries) {
    const current=transactionNodeCounts.get(entry.srcId)??0;
    transactionNodeCounts.set(entry.srcId,Math.max(current,entry.switch));
  }
  const freeChunkFragments=[];
  const freeChunks=[];
  if (!headerInfo.freeChunkList.isNil && !headerInfo.freeChunkList.isZero) {
    let reference=headerInfo.freeChunkList;
    const seenFree=new Set();
    while (reference && reference.size) {
      requireValid(reference.offset!==null && reference.offset>=1024 && reference.offset+reference.size<=bytes.length,
        'FreeChunkList 引用越界');
      requireValid(!seenFree.has(reference.offset),'FreeChunkList 存在循环');
      seenFree.add(reference.offset);
      const view=new DataView(bytes.buffer,bytes.byteOffset+reference.offset,reference.size);
      requireValid(reference.size>=16,'FreeChunkList 分片过短');
      const nextRaw=view.getBigUint64(4,true),nextSize=view.getUint32(12,true);
      const count=Math.floor((reference.size-16)/16);
      const chunks=[];
      for(let index=0;index<count;index++) {
        const at=16+index*16,stp=view.getBigUint64(at,true),size=view.getBigUint64(at+8,true);
        const chunk={offset:stp<=BigInt(Number.MAX_SAFE_INTEGER)?Number(stp):null,size:size<=BigInt(Number.MAX_SAFE_INTEGER)?Number(size):null};
        requireValid(chunk.offset!==null&&chunk.size!==null&&chunk.offset+chunk.size<=bytes.length,
          'FreeChunkList 空闲块引用越界');
        chunks.push(chunk); freeChunks.push(chunk);
      }
      freeChunkFragments.push({offset:reference.offset,size:reference.size,crc:view.getUint32(0,true),chunks,
        next:{offset:nextRaw<=BigInt(Number.MAX_SAFE_INTEGER)?Number(nextRaw):null,size:nextSize,
          isNil:nextRaw===0xffffffffffffffffn&&nextSize===0,isZero:nextRaw===0n&&nextSize===0}});
      if (nextRaw===0xffffffffffffffffn || nextRaw===0n || nextSize===0) break;
      reference={offset:nextRaw<=BigInt(Number.MAX_SAFE_INTEGER)?Number(nextRaw):null,size:nextSize};
    }
  }
  header.pos=172;
  const root=header.ref(); header.pos=196; const end=header.number(8),visited=new Set(),spaces=new Map(),files=new Map();
  requireValid(end>=1024 && end<=bytes.length,'文件长度无效');
  let rootId,remaining=1000000;
  const fileNodeFragments=[],fileNodes=[],fileNodeLists=[];
  function chunk({offset,size}) {
    requireValid(offset>=1024 && size>0 && offset+size<=end,'数据块越界');
    return bytes.subarray(offset,offset+size);
  }
  function* nodes(ref,depth=0,parent=null) {
    requireValid(depth<=5,'索引嵌套过深');
    const list={rootOffset:ref.offset,rootSize:ref.size,depth,
      parentNodeOffset:parent?parent.fragmentOffset+parent.nodeOffset:null,
      parentNodeFragmentOffset:parent?.fragmentOffset??null,parentListOffset:parent?.listOffset??null,
      listId:null,fragments:[],nodes:[]};
    fileNodeLists.push(list);
    let listId,seq=0;
    do {
      requireValid(ref.size>=36 && !visited.has(ref.offset),
        '索引循环或片段过短：offset='+ref.offset+' size='+ref.size+' depth='+depth);
      visited.add(ref.offset);
      const c=new Cursor(chunk(ref)),limit=ref.size-20;
      const fragmentInfo={offset:ref.offset,size:ref.size,nodeBytes:0,next:null};
      fileNodeFragments.push(fragmentInfo);
      list.fragments.push(fragmentInfo);
      requireValid(hex(c.take(8))==='c4f4f7f5b17a56a4','索引头无效');
      const id=c.number();
      listId??=id;
      list.listId=listId;
      requireValid(id===listId && c.number()===seq++,'索引序号无效');
      while(c.pos+4<=limit) {
        const nodeOffset=c.pos,word=c.number(),tag=word&1023,length=word>>>10&8191,kind=word>>>27&15;
        if (!word || tag===255) break;
        requireValid(--remaining>=0 && length>=4 && c.pos+length-4<=limit && kind<=2,'节点长度或数量无效');
        const body=new Cursor(c.take(length-4));
        const stpFormat=word>>>23&3,cbFormat=word>>>25&3;
        const refOffset=kind?body.pos:null;
        const data=kind?body.ref(stpFormat,cbFormat):null;
        const bodyBytes=new Uint8Array(chunk(ref).subarray(nodeOffset+4,nodeOffset+length));
        const nodeRecord={tag,body,bodyBytes,data,nodeOffset,word,fragmentOffset:ref.offset,
          refOffset:refOffset==null?null:ref.offset+nodeOffset+4+refOffset,
          stpFormat,cbFormat,fragmentSize:ref.size,listOffset:list.rootOffset,
          listId:list.listId,childListOffset:kind===2?data.offset:null};
        list.nodes.push(nodeRecord);
        fileNodes.push(nodeRecord);
        yield nodeRecord;
        if (kind===2) yield* nodes(data,depth+1,nodeRecord);
      }
      fragmentInfo.nodeBytes=c.pos-16;
      c.pos=limit;
      ref=c.ref();
      fragmentInfo.next={offset:ref.offset,size:ref.size};
      requireValid(hex(c.take(8))==='4bba3382c315c28b','索引尾无效');
    } while(ref.size);
  }
  let space,table;
  for (const {tag,body,bodyBytes,data,nodeOffset,word,fragmentOffset,refOffset,stpFormat,cbFormat,fragmentSize} of nodes(root)) {
    if (tag===4) rootId=body.id();
    if (tag===12) {
      const id=body.id();
      space={id,roots:new Map(),objects:new Map(),resources:new Map()};
      spaces.set(id,space);
    }
    if (tag===0x7c) throw Error('OneNote 暂不支持加密分区');
    if (tag===0x22 || tag===0x21) table=new Map();
    if (tag===0x24) table.set(body.number(),hex(body.take(16)));
    if (tag===0x5a) {
      const id=body.id();
      space.roots.set(body.number(),id);
    }
    if (tag===0x94) files.set(hex(body.take(16)),chunk(data));
    if ([0x72,0x73,0xa4,0xa5,0xc4,0xc5].includes(tag)) {
      const mapping=table;
      const resolve=compact=>{
        const guid=mapping?.get(compact>>>8);
        requireValid(guid,'标识符表缺失');
        return guid+'/'+(compact&255);
      };
      const id=resolve(body.number()),type=body.number();
      if (tag===0x72 || tag===0x73) {
        body.number(tag===0x72?1:4);
        const ref=new TextDecoder('utf-16le').decode(body.take(body.number()*2));
        const match=/^<ifndf>[{]([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})[}]$/i.exec(ref);
        if (match) {
          const parts=match[1].toLowerCase().split('-');
          // GUID text uses big endian for its first three fields.
          const key=parts.map((field,i)=>i<3?field.match(/../g).reverse().join(''):field).join('');
          space.resources.set(id,key);
        } else space.resources.delete(id);
        continue;
      }
      const payload=chunk(data);
      let declaration=null;
      if ([0xa4,0xa5,0xc4,0xc5].includes(tag)) {
        const declarationBody=new Cursor(bodyBytes);
        declarationBody.ref(stpFormat,cbFormat);
        const compactId=declarationBody.number(),jcid=declarationBody.number(),metadata=declarationBody.number(1);
        const refCount=declarationBody.number(tag===0xa4||tag===0xc4?1:4);
        declaration={compactId,jcid,metadata,refCount,tag,propertyReference:{...data}};
      }
      let cache,rawCache,rawEntries;
      space.objects.set(id,{id,type,payload:new Uint8Array(payload),data,
        declaration,resolveCompactId:resolve,node:{offset:fragmentOffset+nodeOffset,word,bodyOffset:fragmentOffset+nodeOffset+4,
          fragmentOffset,fragmentSize,
          refOffset,stpFormat,cbFormat},
        props:()=>cache??=properties(payload,resolve),
        rawProps:()=>rawCache??=properties(payload,value=>value),
        rawPropertyEntries:()=>rawEntries??=(()=>{const entries=[];properties(payload,value=>value,(entry,depth)=>{if(!depth) entries.push(entry)});return entries;})()});
    }
  }
  requireValid(spaces.has(rootId),'分区根节点缺失');
  for (const list of fileNodeLists) {
    list.committedNodeCount=transactionNodeCounts.get(list.listId)??null;
    list.transactionCountMatches=list.committedNodeCount===null?null:list.committedNodeCount===list.nodes.length;
  }
  const objectGroups=[];
  const revisionRoots=[];
  let activeObjectGroup=null;
  for (const node of fileNodes) {
    if (node.tag===0xb4) {
      activeObjectGroup={start:node,objects:[],globalIds:[],roots:[]};
      objectGroups.push(activeObjectGroup);
    }
    else if (node.tag===0x24 && activeObjectGroup) {
      const group=activeObjectGroup, body=new Cursor(node.bodyBytes);
      group.globalIds.push({index:body.number(),guid:hex(body.take(16))});
    } else if ([0xa4,0xa5,0xc4,0xc5,0x2d,0x2e].includes(node.tag) && activeObjectGroup) {
      activeObjectGroup.objects.push(node);
    } else if ([0x59,0x5a].includes(node.tag) && activeObjectGroup) {
      const group=activeObjectGroup,body=new Cursor(node.bodyBytes);
      group.roots.push({tag:node.tag,id:hex(body.take(16)),role:body.number()});
    } else if (node.tag===0xb8 && activeObjectGroup) {
      activeObjectGroup.end=node;
      activeObjectGroup=null;
    } else if ([0x59,0x5a].includes(node.tag)) {
      const body=new Cursor(node.bodyBytes);
      revisionRoots.push({tag:node.tag,id:hex(body.take(16)),role:body.number(),
        fragmentOffset:node.fragmentOffset,nodeOffset:node.nodeOffset});
    }
  }
  const objectAllocationAudit=objectGroups.map((group,index)=>{
    const globalIndexSet=new Set(group.globalIds.map(item=>item.index));
    const declarations=group.objects.filter(node=>[0xa4,0xa5,0xc4,0xc5].includes(node.tag)).map(node=>{
      const body=new Cursor(node.bodyBytes);
      body.ref(node.stpFormat,node.cbFormat);
      const compactId=body.number(),jcid=body.number(),metadata=body.number(1);
      const refCount=body.number(node.tag===0xa4||node.tag===0xc4?1:4);
      return {compactId,jcid,metadata,refCount,tag:node.tag,globalIndex:compactId>>>8,localId:compactId&255};
    });
    const compactIds=new Set(declarations.map(item=>item.compactId));
    return {group:index,startOffset:group.start?.fragmentOffset??null,globalIdCount:group.globalIds.length,
      declarationCount:declarations.length,maxCompactId:declarations.reduce((max,item)=>Math.max(max,item.compactId),0),
      compactIdsUnique:compactIds.size===declarations.length,
      globalIndicesCoverDeclarations:declarations.every(item=>globalIndexSet.has(item.globalIndex)),
      globalIndices:[...globalIndexSet].sort((a,b)=>a-b),declarations};
  });
  // Keep the index relationships that make a OneStore object visible.  A
  // writer needs these references together.  Looking only at ObjectGroup
  // nodes is insufficient because the active revision is selected through
  // the ObjectSpaceManifest and RevisionManifest lists first.
  const fragmentForOffset=new Map(fileNodeFragments.map(fragment=>[fragment.offset,fragment]));
  const indexReferences=fileNodes.filter(node=>[0x08,0x10,0xb0].includes(node.tag) && node.data?.size)
    .map(node=>{
      const fragment=fragmentForOffset.get(node.data.offset);
      const children=fileNodes.filter(child=>child.fragmentOffset===node.data.offset)
        .map(child=>({tag:child.tag,nodeOffset:child.nodeOffset,word:child.word,kind:child.word>>>27&15,
          data:child.data??null}));
      return {tag:node.tag,fragmentOffset:node.fragmentOffset,nodeOffset:node.nodeOffset,
        reference:{offset:node.data.offset,size:node.data.size},
        fragment:fragment?{offset:fragment.offset,size:fragment.size,next:fragment.next}:null,
        children};
    });
  const revisionManifests=indexReferences.filter(item=>item.tag===0x10);
  const objectGroupReferences=indexReferences.filter(item=>item.tag===0xb0);
  const objectSpaceManifests=indexReferences.filter(item=>item.tag===0x08);
  const readExGuid=(bytes,offset=0)=>({guid:hex(bytes.subarray(offset,offset+16)),value:new DataView(bytes.buffer,bytes.byteOffset+offset+16,4).getUint32(0,true)});
  const revisionLists=revisionManifests.map(reference=>{
    const listNodes=fileNodeLists.find(list=>list.rootOffset===reference.reference.offset).nodes;
    const revisions=[]; let current=null;
    for (const node of listNodes) {
      if (node.tag===0x1e || node.tag===0x1f || node.tag===0x1b) {
        const body=node.bodyBytes;
        const id=readExGuid(body,0),parent=readExGuid(body,20);
        const role=new DataView(body.buffer,body.byteOffset+(node.tag===0x1b?48:40),4).getUint32(0,true);
        current={tag:node.tag,id,parent,role,context:node.tag===0x1f?readExGuid(body,46):undefined,
          fragmentOffset:node.fragmentOffset,nodeOffset:node.nodeOffset,objectGroupReferences:[]};
        revisions.push(current);
      } else if (node.tag===0xb0 && current) {
        current.objectGroupReferences.push({fragmentOffset:node.fragmentOffset,nodeOffset:node.nodeOffset,
          reference:{offset:node.data.offset,size:node.data.size}});
      } else if (node.tag===0x5a && current) {
        const body=node.bodyBytes;
        current.roots??=[];
        current.roots.push({guid:hex(body.subarray(0,16)),
          value:new DataView(body.buffer,body.byteOffset+16,4).getUint32(0,true),
          role:new DataView(body.buffer,body.byteOffset+20,4).getUint32(0,true)});
      }
    }
    return {...reference,revisions};
  });
  return {root:spaces.get(rootId),spaces,files,fileNodeFragments,fileNodeLists,fileNodes,objectGroups,objectAllocationAudit,revisionRoots,header:headerInfo,
    freeChunkFragments,freeChunks,transactionLogFragments,transactionEntries,transactionNodeCounts,
    indexReferences,objectSpaceManifests,revisionManifests,objectGroupReferences,revisionLists};
}
