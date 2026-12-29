import * as S from './onenote-store.js';
import {crc32} from './archive.js';
import {encodeInkValues,pictureKind} from './onenote.js';
import {filledShapeInk,sampleShapeContours} from './shape-ink.js';
import {imageSize} from './image-size.js';
import {dashRuns, displayPaths, styledSpans} from './model.js';

const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const alloc=(length,value=0)=>new Uint8Array(length).fill(value);
const bytes=hex=>Uint8Array.from(hex.match(/../g),part=>parseInt(part,16));
function utf16(text) {
 const b=new Uint8Array(text.length*2), dv=view(b);
 for(let i=0;i<text.length;i++)dv.setUint16(i*2,text.charCodeAt(i),true);
 return b;
}
function cat(...parts) {
 const out=new Uint8Array(parts.reduce((size,b)=>size+b.length,0));
 let at=0;
 for(const b of parts){out.set(b,at);at+=b.length;}
 return out;
}
const n32=n=>{const b=new Uint8Array(4);view(b).setUint32(0,n,true);return b;};
const n64=n=>{const b=new Uint8Array(8);view(b).setBigUint64(0,BigInt(n),true);return b;};
const fp=n=>{const b=view(new Uint8Array(4));b.setFloat32(0,n,true);return b.getUint32(0,true);};
const guidBytes=uuid=>bytes(uuid.split('-').map((x,i)=>i<3?x.match(/../g).reverse().join(''):x).join(''));
const inkCoordinate=value=>Math.round(value*2540/72);

// Generate only paper pixels. The indexed PNG requires no DOM or codec.
function ruledPaperImage(source){
 const [w,h]=source.size, step=source.paperSpacing, first=source.paperFirstLine??6*step;
 if(!(step>0)||!Number.isFinite(step)||!Number.isFinite(first)||h/step>10000)return;
 const scale=Math.min(2,4096/Math.max(w,h));
 const width=Math.max(1,Math.ceil(w*scale)),height=Math.max(1,Math.ceil(h*scale));
 const opacity=source.paperBackgroundOpacity??1;
 const palette=[source.paperBackgroundColor??'#ffffff',source.paperLineColor??'#caebfd',source.paperMarginColor??'#ff5050'];
 if(!palette.every(c=>/^#[0-9a-f]{6}$/i.test(c))||!Number.isFinite(opacity)||opacity<0||opacity>1)return;
 const pitch=1+Math.ceil(width/4),pixels=alloc(height*pitch);
 const start=first<0?((first%step)+step)%step:first;
 for(let y=start;y<h;y+=step){
  const row=Math.floor(y*height/h);
  pixels.fill(0x55,row*pitch+1,(row+1)*pitch);
 }
 if(source.paperMargin>0&&source.paperMargin<w){
  const column=Math.floor(source.paperMargin*width/w),shift=6-2*(column%4);
  for(let y=0;y<height;y++){
   const index=y*pitch+1+(column>>2);
   pixels[index]=(pixels[index]&~(3<<shift))|(2<<shift);
  }
 }
 const be=n=>{const b=alloc(4);view(b).setUint32(0,n,false);return b;};
 const chunk=(kind,data)=>{
  const body=cat(Uint8Array.from(kind,c=>c.charCodeAt(0)),data);
  return cat(be(data.length),body,be(crc32(body)));
 };
 // zlib stream of bounded uncompressed DEFLATE blocks with Adler-32.
 const blocks=[Uint8Array.of(0x78,0x01)];
 let a=1,b=0;
 for(let at=0;at<pixels.length;){
  const data=pixels.subarray(at,at+65535),n=data.length;
  at+=n;
  blocks.push(Uint8Array.of(Number(at===pixels.length),n&255,n>>>8,(~n)&255,((~n)>>>8)&255),data);
  for(const v of data){a=(a+v)%65521;b=(b+a)%65521;}
 }
 blocks.push(be((b<<16)|a));
 return cat(Uint8Array.of(137,80,78,71,13,10,26,10),
  chunk('IHDR',cat(be(width),be(height),Uint8Array.of(2,3,0,0,0))),
  chunk('PLTE',cat(...palette.map(c=>bytes(c.slice(1))))),
  ...(opacity===1?[]:[chunk('tRNS',Uint8Array.of(Math.round(opacity*255)))]),
  chunk('IDAT',cat(...blocks)),chunk('IEND',alloc(0)));
}

// Remove only samples that subdivide a straight edge. Keep cusps and curves.
function polygonCorners(points){
 const distinct=points.filter(([x,y],i)=>!i||x!==points[i-1][0]||y!==points[i-1][1]);
 if(distinct.length>1 && distinct[0].every((v,i)=>v===distinct.at(-1)[i]))distinct.pop();
 if(distinct.length<3)return points;
 const corners=distinct.flatMap(([x,y],i)=>{
  const [a,b]=distinct[(i+distinct.length-1)%distinct.length], [c,d]=distinct[(i+1)%distinct.length];
  const dx=c-a,dy=d-b,length=Math.hypot(dx,dy);
  if(!length)return [i];
  const projection=((x-a)*dx+(y-b)*dy)/length;
  return projection<=0||projection>=length||Math.abs((x-a)*dy-(y-b)*dx)/length>1e-6?[i]:[];
 });
 if(corners.length<3||corners.length>8)return points;
 // Verify each full span. Small deviations at individual samples can
 // accumulate into an arc that is far from the proposed straight edge.
 for(const [i,from] of corners.entries()){
  const to=corners[(i+1)%corners.length];
  const [x,y]=distinct[from],[a,b]=distinct[to];
  const dx=a-x,dy=b-y,length=Math.hypot(dx,dy);
  if(!length)return points;
  let previous=0;
  for(let j=(from+1)%distinct.length;j!==to;j=(j+1)%distinct.length){
   const [u,v]=distinct[j], projection=((u-x)*dx+(v-y)*dy)/length;
   if(projection<previous||projection>length||Math.abs((u-x)*dy-(v-y)*dx)/length>1e-6)return points;
   previous=projection;
  }
 }
 return corners.map(i=>distinct[i]);
}

// Experimental writer for the common model. Supply a blank native page schema
// and prepared paper images. This module has no file or DOM access.
export function writeOneNoteSectionCandidate(model,{blank,paper,pagePrefix='Page',hideCanvasTitle=true,experimentalPressure=false,experimentalShapes=false,experimentalFillInk=false,experimentalFillMarkerTint=false,experimentalAttachments=false,uuid=()=>globalThis.crypto.randomUUID()}={}) {
 if(!(blank instanceof Uint8Array)||!model?.pages?.length||paper?.length!==model.pages.length||
    !paper.every(b=>b===null||b instanceof Uint8Array||
      (b?.bytes instanceof Uint8Array && Array.isArray(b.rect) && b.rect.length===4 &&
       b.rect.every(Number.isFinite) && b.rect[2]>b.rect[0] && b.rect[3]>b.rect[1])))throw Error('OneNote needs a blank schema and one paper entry per page');
 const order=model.pageOrder??model.pages.map((_,i)=>i+1);
 if(!Array.isArray(order)||!order.length||order.length>3000||
    !order.every(n=>Number.isInteger(n)&&n>=1&&n<=model.pages.length))throw Error('Invalid OneNote page order');
 const schema=S.readStore(blank);
 const pageShell=[...schema.spaces.values()].find(space=>[...space.objects.values()].some(o=>o.type===0x6000b));
 if(!pageShell||![1,2].every(role=>pageShell.roots.has(role)))throw Error('OneNote page schema is incomplete');
 const shellPage=[...pageShell.objects.values()].find(o=>o.type===0x6000b);
 if(shellPage.props()[7200]?.length||pageShell.resources.size)
  throw Error('OneNote page schema must have no body or embedded resources');
 for(const physical of new Set(order)) {
  const page=model.pages[physical-1];
  if(!Array.isArray(page.size)||page.size.length!==2||!page.size.every(n=>Number.isFinite(n)&&n>0))throw Error('Invalid OneNote page size');
  if(page.edits?.length)throw Error('OneNote section writer requires resolved page edits');
  for(const item of page.annotations??[])if(item.kind==='shape'&&item.fillOpacity>0&&!experimentalFillInk)
   throw Error('Filled shapes require explicit conversion before OneNote export');
 }
 const hex=()=>uuid().replaceAll('-','');
 const report={filledShapesAsInk:0,fillInkStrokes:0,fillConversions:[],invisibleInkObjectsOmitted:0,nativeRectangles:0,nativePolygons:0,outlinedShapes:0,variableWidthStrokes:0,clippedWidthStrokes:0,fixedWidthFallbacks:0,patternedInkObjects:0,patternedInkSegments:0};
 const linkEncoding=[];
 const recoveredInk=[];
 const attachmentEncoding=[];
 const unplacedRecordings=(model.recordings??[]).filter(r=>r.page==null);
 const props=(entries)=>entries.map(([id,rawType,value])=>({id,rawType,value}));
 const color=(text)=>{const x=Number.parseInt((text??'#000000').slice(1),16);return ((x&255)<<16)|(x&65280)|(x>>>16);};
 const pack=(text)=>cat(n32(text.length),utf16(text));
 const idParts=id=>{const [key,index]=id.split('/');return [key,Number(index)];};

 const chunks=[Uint8Array.from(blank.subarray(0,1024))];
 const lists=[]; const rootListId=16;
 let pos=1024,nextList=17;
 function stash(data){
  const offset=pos;const padded=alloc(Math.ceil(data.length/8)*8);
  padded.set(data);chunks.push(padded);pos+=padded.length;return {offset,size:data.length};
 }
 function list(nodes,id=nextList++){
  const fragment=S.encodeFileNodeFragment(nodes,{listId:id,padTo:Math.ceil((44+nodes.reduce((n,b)=>n+b.length,0))/8)*8});
  lists.push({srcId:id,switch:nodes.length});
  return {...stash(fragment),fragment};
 }
 const files=[];
 function fileResource(objects,create,data,jcid,ext){
  const res=create(),file=uuid();
  const raw=cat(bytes('e716e3bd65261145a4c48d4d0b7a9eac8'),n64(data.length),alloc(12),data,
    alloc((8-((36+data.length)%8))%8),bytes('22a7fb71790f0b4abb13899256426b24'));
  const block=stash(raw);
  files.push(S.encodeFileNode(0x94,cat(S.encodeFileNodeReference(block.offset,block.size,block.offset<524288?2:3,0),guidBytes(file)),{kind:1,stpFormat:block.offset<524288?2:3}));
  objects.set(res,{jcid,file,ext,refCount:1});
  return res;
 }
 function picture(objects,create,item,background=false){
  if((item.rotation??0)%360!==0||(item.opacity??1)!==1)
   throw Error('OneNote image transform requires rendering');
  const kind=pictureKind(item.bytes);
  if(!['png','jpg'].includes(kind))throw Error('Unsupported native image '+kind);
  const id=create(),res=fileResource(objects,create,item.bytes,0x80039,'.'+kind);
  const [x,y,r,b]=item.rect, [iw,ih]=imageSize(item.bytes)??[];
  if(!iw||!ih)throw Error('Image dimensions');
  objects.set(id,{jcid:0x60011,entries:props([
   [7546,5,1482914290],[7188,5,fp(x/36)],[7189,5,fp(y/36)],[7195,5,fp((r-x)/36)],[7196,5,fp((b-y)/36)],
   [7231,8,[res]],[7357,2,true],[13517,5,fp(iw/96*2)],[13518,5,fp(ih/96*2)],
   ...(background?[[7443,2,true]]:[]), // IsBackground (0x1D13)
  ])});
  return id;
 }
 function attachment(objects,create,item,x,y){
  const name=item.name;
  if(typeof name!=='string'||!name.length||name.length>255||name==='.'||name==='..'||/[\/\x00-\x1f]/.test(name))
   throw Error('Invalid OneNote attachment filename');
  if(!(item.bytes instanceof Uint8Array)||!item.bytes.length)throw Error('Missing OneNote attachment data');
  const id=create(), ext=name.match(/[.][a-z0-9]{1,16}$/i)?.[0]??'';
  const data=fileResource(objects,create,item.bytes,0x80036,ext);
  const iconKind=pictureKind(item.iconBytes);
  const icon=['png','jpg'].includes(iconKind)&&imageSize(item.iconBytes) ?
   fileResource(objects,create,item.iconBytes,0x80039,'.'+iconKind):null;
  const label=utf16(name+'\x00');
  objects.set(id,{jcid:0x60035,entries:props([[7546,5,1482914270],[7188,5,fp(x/36)],[7189,5,fp(y/36)],
   [7580,7,label],[7202,7,label],[7581,7,label],[7230,5,1],[7300,5,1],[7579,8,[data]],
   ...(icon?[[7231,8,[icon]],[13517,5,fp(2/3)],[13518,5,fp(2/3)]]:[])])});
  return id;
 }
 function allocator(guid){let n=0,block=guid;return ()=>{if(n===255){block=hex();n=0;}return block+'/'+(++n);};}
 function clone(o,translate=x=>x){
  return {jcid:o.type,metadata:o.declaration.metadata,refCount:o.declaration.refCount,entries:o.rawPropertyEntries().map(e=>e.rawType>=8&&e.rawType<=13?
    {...e,value:e.value.map(c=>translate(o.resolveCompactId(c)))}:e)};
 }
 function set(o,id,rawType,value){o.entries=o.entries.filter(e=>e.id!==id);o.entries.push({id,rawType,value});}
 function spaceShell(base,spaceGuid,objectGuid,contextGuid){
  const objects=new Map(),context=new Map(),map=new Map();
  const srcContext=base.roots.get(1).split('/')[0];
  const metadataGuid=hex();
  const translate=id=>{
    if(!map.has(id)){const [key,n]=idParts(id);map.set(id,(key===srcContext?contextGuid:objectGuid)+'/'+n);}
    return map.get(id);
  };
  for(const o of base.objects.values()){
    const id=translate(o.id),record=clone(o,translate);
    if(o.id.startsWith(srcContext+'/'))context.set(id,record);
    else objects.set(id,record);
    if(o.type===0x20030){set(record,7216,7,bytes(metadataGuid));}
  }
  return {objects,context,translate,meta:metadataGuid,spaceGuid,objectGuid,
    roots:[...[...base.objects.values()].filter(x=>x.type===0x60037||x.type===0x20030||x.id===base.roots.get(4)).map(o=>[o.type===0x60037?1:o.type===0x20030?2:4,translate(o.id)])],
    contextGuid,contextRoots:[[1,translate(base.roots.get(1))],[2,translate(base.roots.get(2))]]};
 }
 function group(objects,groupGuid=hex()){
  const indices=new Map(),idNum=id=>{
    const [key,n]=idParts(id);
    if(!indices.has(key))indices.set(key,indices.size+1);
    return indices.get(key)*256+n;
  };
  const declarations=[];
  let checksum=0;
  const counts=new Map();
  for(const object of objects.values()){
    for(const e of object.entries??[])if(e.rawType===8||e.rawType===9)for(const id of new Set(e.value))counts.set(id,(counts.get(id)??0)+1);
  }
  for(const [id,o] of objects){
    const compactId=idNum(id),refCount=o.refCount??counts.get(id)??1;
    if(o.file) declarations.push(S.encodeFileNode(0x72,cat(n32(compactId),n32(o.jcid),Uint8Array.of(refCount),pack('<ifndf>{'+o.file.toUpperCase()+'}'),pack(o.ext)),{stpFormat:1}));
    else {
     const payload=S.encodeRawOneNoteProperties(o.entries.map(e=>e.rawType>=8&&e.rawType<=13?{...e,value:e.value.map(idNum)}:e));
     const block=stash(cat(payload,alloc((8-payload.length%8)%8)));
     declarations.push(S.encodeObjectDeclaration2({compactId,jcid:o.jcid,metadata:o.metadata,refCount,propertyOffset:block.offset,
       propertySize:block.size,propertyBytes:chunks.at(-1),tag:o.jcid&0x100000?0xc4:0xa4,...S.oneNoteReferenceFormat(block.offset,block.size)}));
    }
    checksum=crc32(n32(refCount),checksum);
  }
  const nodes=[S.encodeObjectGroupStart(groupGuid),S.encodeGlobalIdTableStart(),...[...indices].map(([k,i])=>S.encodeGlobalIdTableEntry(i,k)),S.encodeGlobalIdTableEnd(),
    S.encodeFileNode(0x8c,cat(bytes(hex()),n32(1))),...declarations,S.encodeObjectGroupEnd()];
  const block=list(nodes);
  return [S.encodeObjectGroupListReference({listOffset:block.offset,listSize:block.size,guid:groupGuid,...S.oneNoteReferenceFormat(block.offset,block.size)}),
   S.encodeFileNode(0x84,cat(alloc(8,255),alloc(9),n32(checksum)),{kind:1,cbFormat:2})];
 }
 function publishSpace({objects,context,contextGuid,contextRoots,roots,spaceGuid}){
  const nodes=[S.encodeRevisionManifestListStart(spaceGuid),
    S.encodeRevisionManifestStart6({revisionGuid:hex(),parentGuid:'0'.repeat(32)}),
    ...group(objects),...roots.map(([role,id])=>{const [guid,n]=idParts(id);return S.encodeRootObjectReference(guid,role,n);}),
    S.encodeRevisionManifestEnd()];
  if(context){
    const base=S.encodeRevisionManifestStart6({revisionGuid:hex(),parentGuid:'0'.repeat(32)});
    nodes.push(S.encodeFileNode(0x1f,cat(base.subarray(4),bytes(contextGuid),n32(1))),...group(context),
      ...contextRoots.map(([role,id])=>{const [guid,n]=idParts(id);return S.encodeRootObjectReference(guid,role,n);}),
      S.encodeRevisionManifestEnd());
  }
  const rev=list(nodes);
  const space=list([S.encodeFileNode(0x0c,cat(bytes(spaceGuid),n32(1))),
    S.encodeRevisionManifestListReference({listOffset:rev.offset,listSize:rev.size,...S.oneNoteReferenceFormat(rev.offset,rev.size)})]);
  return S.encodeObjectSpaceManifestListReference({listOffset:space.offset,listSize:space.size,spaceGuid,...S.oneNoteReferenceFormat(space.offset,space.size)});
 }
 const xy=bytes('8f6a8a59c052a04b93afaf357411a56100000080ffffff7f0200000000007a44759f3fb5e0049844a7eec30dbb5a901100000080ffffff7f0200000000007a44');
 const pressureDimension=cat(bytes('2d500773f4f9184eb3f22ce1b1a3610c'),n32(0),n32(32767),alloc(8));
 const xyp=cat(xy,pressureDimension);
 function addInk(objects,create,items,handles){
  const container=create(),data=create(),ids=[],styles=new Map();
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,margin=0;
  for(const [i,item] of items.entries()){
    const factors=item.widthFactors;
    const variable=factors?.some(factor=>Math.abs(factor-1)>1e-6);
    // Keep the pressure packet layout opt-in until the desktop client accepts it.
    const pressure=experimentalPressure && variable && !item.blend && (item.opacity??1)===1;
    const width=Math.max(.2,item.width??1);
    const nominal=pressure?Math.max(.2,width/1.75):width;
    if(pressure){
     report.variableWidthStrokes++;
     if(factors.some(factor=>width*factor<nominal*.25))report.clippedWidthStrokes++;
    }else if(variable)report.fixedWidthFallbacks++;
    const savedTip=item.blend && item.oneNoteMarkerTip;
    const tip=savedTip && [savedTip.widthRatio,savedTip.heightRatio].every(n=>Number.isFinite(n)&&n>0&&n<=1) &&
      Math.max(savedTip.widthRatio,savedTip.heightRatio)===1 && [0,1].includes(savedTip.tip) ? savedTip : null;
    const widthRatio=tip?.widthRatio??1,heightRatio=tip?.heightRatio??1;
    const penTip=tip?.tip??1,ignorePressure=tip?.ignorePressure??true;
    const styleId=[nominal,item.color,item.opacity,!!item.blend,!!pressure,widthRatio,heightRatio,penTip,ignorePressure].join('|');
    if(!styles.has(styleId)){
     const style=create(),d=nominal*2540/72;
     styles.set(styleId,style);
     objects.set(style,{jcid:0x120048,entries:props([[13322,7,pressure?xyp:xy],[13324,5,fp(d*heightRatio)],[13325,5,fp(d*widthRatio)],[13327,5,color(item.color)],
       [13332,3,Math.round(255*(1-(item.opacity??1)))],...(item.blend?[
         ...(ignorePressure?[[13329,2,true]]:[]),...(penTip?[[13330,3,penTip]]:[]),[13331,3,9]]:[])])});
    }
    const points=item.points;
    const channels=[0,1].map(axis=>points.map(point=>inkCoordinate(point[axis])));
    if(pressure)channels.push(points.map((_,p)=>{
     const ratio=((factors[p]??1)*width/nominal-.25)/1.5;
     return Math.round(Math.max(0,Math.min(1,ratio))*32767);
    }));
    const path=encodeInkValues(channels);
    for(const [x,y] of points){minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}
    margin=Math.max(margin,(item.width??1)/2);
    const id=create();ids.push(id);
    objects.set(id,{jcid:0x20047,entries:props([[13323,7,path],...(handles?[]:[[13337,5,i+1],[13339,4,2052]]),[13340,3,pressure?0:2],
      [13840,3,handles?3:0],[13338,7,bytes(hex())],[13321,8,[styles.get(styleId)]]])});
  }
  objects.set(data,{jcid:0x2003b,entries:props([[13334,9,ids]])});
  const w=maxX-minX,h=maxY-minY;
  const bounds=[minX,minY,w,h,minX-margin,minY-margin,w+2*margin,h+2*margin];
  // OneNote stores the shape's transform and normalized control points
  // alongside the outline ink. The control points enable shape handles.
  const shape=handles?[[7503,3,12],[7594,7,cat(...[
   w/36,0,0,h/36,minX/36,minY/36,
   ...handles,
  ].map(n=>n32(fp(n))))]]:[];
  objects.set(container,{jcid:0x60014,entries:props([[7546,5,1482914031],[7188,5,0],[7189,5,0],[13333,8,[data]],[7502,5,1],[13732,5,1],
    ...shape,...bounds.map((value,i)=>[13470+i,5,fp(value/36)])])});
  return container;
 }
 const textShell=[...pageShell.objects.values()].find(x=>x.type===0x6000e);
 const outlineShell=[...pageShell.objects.values()].find(x=>x.type===0x6000c);
 const paragraphShell=pageShell.objects.get(outlineShell.props()[7200][0]);
 function addText(p,create,item,location){
  const unsupported=[];
  if((item.rotation??0)%360!==0)unsupported.push('rotation');
  if((item.opacity??1)!==1 || item.runs?.some(run=>(run.opacity??1)!==1))unsupported.push('opacity');
  if(item.backgroundColor && (item.backgroundOpacity??1)>0)unsupported.push('box-background');
  const alignment=['left','center','right'].indexOf(item.align);
  if(item.align && alignment<0)unsupported.push('alignment');
  const minimum=item.oneNoteMinimumLineHeight;
  const minimumUnits=Math.fround(minimum/36);
  const nativeMinimum=Number.isFinite(minimumUnits)&&minimumUnits>0&&minimumUnits<=27777.777;
  // A fixed pitch imported from other formats is not a minimum.
  if(!nativeMinimum && item.lineHeight>0)unsupported.push('line-height');
  if(item.letterSpacing)unsupported.push('letter-spacing');
  if(unsupported.length)(report.textEncoding??=[]).push({...location,method:'editable-text',
   unsupported,appVerification:'not-tested'});
  const txt=create(),outline=create(),para=create();
  const base=p.objects.get(p.translate(textShell.props()[13356][0]));
  const styles=[], offsets=[];
  let end=0, characterOffset=0, previousHref;
  const raw=[];
  // Link targets belong to runs when the importer supplied explicit ranges.
  const spans=[...styledSpans(item.runs?.length ? {...item,href:undefined,internalHref:undefined} : item)];
  if(!spans.length)spans.push(['',item]);
  function beginRun(text,record){
   if(styles.length)offsets.push(n32(end));
   end+=text.length;
   raw.push(text);
   const style=create();styles.push(style);p.objects.set(style,record);
  }
  for(const [text,span] of spans){
   const record={...base,refCount:null,entries:base.entries.filter(e=>![7176,7177,7181,7700,7702,7705,13313].includes(e.id))};
   const target=span.href??span.internalHref;
   let href;
   if(text && typeof span.href==='string' && /^https?:\/\//i.test(span.href) && !/[\u0000-\u0020"\u007f\\﷟]/u.test(span.href)) {
    try { new URL(span.href); href=span.href; } catch { /* Preserve the label for malformed links. */ }
   }
   const characters=[...text].length;
   if(text && target)linkEncoding.push({...location,start:characterOffset,end:characterOffset+characters,
    status:href?'encoded':'omitted',...(href?{appVerification:'not-tested'}:{reason:span.href?'unsupported-web-address':'internal-target-unmapped'})});
   characterOffset+=characters;
   // The native field run contains only the instruction. The following
   // runs carry the display text and retain their individual styles.
   if(href && href!==previousHref){
    const field={...record,entries:[...record.entries]};
    for(const id of [7700,7702,7705])set(field,id,2,true);
    beginRun('﷟HYPERLINK "'+href+'"',field);
   }
   if(href)for(const id of [7700,7702,7705])set(record,id,2,id!==7702);
   previousHref=href;
   for(const [id,t,v] of [[7178,7,utf16((span.fontKey??'Calibri')+'\0')],
    [7179,4,Math.max(1,Math.min(65535,Math.round(2*(span.originalFontSize??span.fontSize??12))))],
    [7172,2,!!span.bold],[7173,2,!!span.italic],[7174,2,!!span.underline],[7175,2,!!span.strikethrough],
    [7176,2,span.script==='super'],[7177,2,span.script==='sub'],[7180,5,color(span.color)]])set(record,id,t,v);
   set(record,7181,5,span.highlightColor?color(span.highlightColor):0xff000000);
   beginRun(text,record);
  }
  p.objects.set(txt,{jcid:0x6000e,entries:props([[13356,8,[p.translate(textShell.props()[13356][0])]],[7699,9,styles],
   ...(alignment>=0?[[0x3477,3,alignment]]:[]),
   ...(nativeMinimum?[[0x3430,5,fp(minimumUnits)]]:[]),
   ...(offsets.length?[[7698,7,cat(...offsets)]]:[]),[7202,7,utf16(raw.join('')+'\0')]])});
  const paraRecord=clone(paragraphShell,p.translate);
  set(paraRecord,7199,9,[txt]);p.objects.set(para,paraRecord);
  const outlineRecord=clone(outlineShell,p.translate),[x,y,r,b]=item.rect;
  for(const [id,t,v] of [[7200,9,[para]],[7188,5,fp(x/36)],[7189,5,fp(y/36)],[7195,5,fp((r-x)/36)],[7196,5,fp((b-y)/36)]])set(outlineRecord,id,t,v);
  p.objects.set(outline,outlineRecord);
  return outline;
 }
 const automaticPaper=new Map();
 const pageRows=order.map((physical,i)=>{
  const source=model.pages[physical-1];
  const p=spaceShell(pageShell,hex(),hex(),hex());
  const create=allocator(hex());
  const pageId=[...p.objects].find(([,o])=>o.jcid===0x6000b)[0], page=p.objects.get(pageId);
  const name=source.title?.trim() || pagePrefix+' '+(i+1);
  const meta=[...p.objects.values()].find(o=>o.jcid===0x20030);
  set(meta,7411,7,utf16(name+'\0'));
  // The page-list label and the on-canvas title are stored independently.
  if(hideCanvasTitle){
   page.entries=page.entries.filter(e=>e.id!==7519);
   set(page,7484,7,utf16(name+'\0')); // CachedTitleStringFromPage
  }else{
   const titleId=page.entries.find(e=>e.id===7519).value[0];
   const title=p.objects.get(titleId),titleOutline=p.objects.get(title.entries.find(e=>e.id===7200).value[0]);
   const titlePara=p.objects.get(titleOutline.entries.find(e=>e.id===7200).value[0]),titleText=p.objects.get(titlePara.entries.find(e=>e.id===7199).value[0]);
   titleText.entries=titleText.entries.filter(e=>![13464,7698,7368].includes(e.id));
   set(titleText,7202,7,utf16(name+'\0'));
  }
  set(page,7310,2,true);
  set(page,7169,5,fp(source.size[0]/36));set(page,7170,5,fp(source.size[1]/36));
  const ruled=source.paperTemplate==='onenote-ruled';
  const nativeRule=ruled && Number.isFinite(source.paperSpacing) && source.paperSpacing>0 &&
    (source.paperFirstLine===undefined || Math.abs(source.paperFirstLine-6*source.paperSpacing)<1e-5) &&
    (source.paperMargin===undefined || source.paperMargin===36);
  const suppliedPaper=paper[physical-1];
  const cachedPaper=automaticPaper.get(physical);
  const automatic=!suppliedPaper && !source.paper && ruled &&
    (!nativeRule || (source.paperBackgroundOpacity??1)!==1);
  const generatedPaper=suppliedPaper??(automatic?(cachedPaper??ruledPaperImage(source)):null);
  if(automatic && generatedPaper && !cachedPaper)automaticPaper.set(physical,generatedPaper);
  if(!generatedPaper && /^#[0-9a-f]{6}$/i.test(source.paperBackgroundColor??'') &&
     (source.paperBackgroundOpacity??1)===1) set(page,7466,5,color(source.paperBackgroundColor));
  if(source.paper || source.paperTemplate || source.paperBackgroundColor){
   const omitted=[];
   if(!generatedPaper){
    if(source.paper)omitted.push('source-pdf');
    if(source.paperTemplate && !nativeRule)omitted.push('paper-template');
    if(source.paperBackgroundColor && (source.paperBackgroundOpacity??1)!==1)omitted.push('background-opacity');
   }
   (report.paperEncoding??=[]).push({page:i+1,sourcePage:physical,
    method:generatedPaper?'background-image':omitted.length?'partial':'native-page-properties',omitted});
  }
  if(!generatedPaper && nativeRule){
   set(page,7379,5,2);
   set(page,7380,5,fp(source.paperSpacing/36));
   if(/^#[0-9a-f]{6}$/i.test(source.paperLineColor??'')) set(page,7381,5,0xff000000+Number.parseInt(source.paperLineColor.slice(1),16));
   if(source.paperMargin===36) {
    set(page,7382,5,3);
    if(/^#[0-9a-f]{6}$/i.test(source.paperMarginColor??'')) set(page,7384,5,0xff000000+Number.parseInt(source.paperMarginColor.slice(1),16));
   }
  }
  const children=generatedPaper?[picture(p.objects,create,generatedPaper instanceof Uint8Array ? {bytes:generatedPaper,rect:[0,0,...source.size]} : generatedPaper,true)]:[];
  for(const item of source.backgroundImages??[])children.push(picture(p.objects,create,item,true));
  let strokes=[];
  const flush=()=>{if(strokes.length){children.push(addInk(p.objects,create,strokes));strokes=[];}};
  function appendInk(item){
   const before=strokes.length;
   const patterned=item.line==='dashed'||item.line==='dotted';
   let count=0;
   for(const visible of displayPaths({...item,kind:'stroke'})){
    if(!patterned){strokes.push(visible);continue;}
    for(const run of dashRuns(visible)){
     if(!run.some(p=>p[2]>0))continue;
     const points=run.map(([x,y])=>[x,y]),widthFactors=run.map(p=>p[2]);
     if(points.length===1){points.push([...points[0]]);widthFactors.push(widthFactors[0]);}
     strokes.push({...visible,points,widthFactors,line:'solid',closed:false});
     count++;
    }
   }
   if(patterned){report.patternedInkObjects++;report.patternedInkSegments+=count;}
   return strokes.length-before;
  }

  const annotations=(source.annotations??[]).map((original,index)=>({original,modelObject:index+1}));
  // Keep the model's under-content marks above paper and below foreground.
  // Preserve relative order within both layers.
  for(const {original,modelObject} of [...annotations.filter(({original})=>original.behindContent),
      ...annotations.filter(({original})=>!original.behindContent)]){
   // StarNote exposes closed geometric outlines as a stroke with shape metadata.
   const o=experimentalShapes && original.kind==='stroke' && original.closed &&
    ['triangle','rectangle','square','parallelogram','rhombus','pentagon','hexagon','octagon'].includes(original.starGeometry??original.freeNotesPolygon) &&
    !original.widthFactors?.some(n=>n!==1) ? {...original,kind:'shape'} : original;
   // Fully invisible outlines and strokes do not paint in the source.
   // Avoid materializing them as visible ink on clients that ignore alpha.
   if((o.kind==='stroke'||o.kind==='shape') && !(o.kind==='shape'&&o.fillOpacity>0) &&
       (o.opacity===0||o.width===0)){
    report.invisibleInkObjectsOmitted++;
    continue;
   }
   if(o.kind==='stroke'){
    const curve=[1002,2002,2003].includes(o.freeNotesCurveType);
    const nativeMarker=curve && o.sourceHighlighter==='freenotes' && o.freeNotesToolCode===2;
    // Preserve each sampled outline independently until the target's curve handles are mapped.
    if(curve)flush();
    const strokeCount=appendInk(nativeMarker ? {...o,blend:true,
      oneNoteMarkerTip:{widthRatio:1,heightRatio:1,tip:0,ignorePressure:true}} : o);
    if(curve){
     flush();
     (report.curveEncoding??=[]).push({page:i+1,sourcePage:physical,modelObject,sourceObjectId:o.sourceId,
      sourceGeometry:({1002:'quadratic',2002:'ellipse',2003:'circle'})[o.freeNotesCurveType],
      method:'editable-ink',shapeHandlesPreserved:false,strokeCount,appVerification:'not-tested'});
    }
    if(o.erasureFragment!==undefined)recoveredInk.push({page:i+1,sourcePage:physical,modelObject,
      sourceObjectId:o.erasedFromSourceObjectId??null,fragment:o.erasureFragment,strokeCount,appVerification:'not-tested'});
    continue;
   }
   if(o.kind==='shape'&&o.fillOpacity>0){
    flush();
    const markerOpacity=128/255;
    const tint=experimentalFillMarkerTint && o.fillOpacity<markerOpacity;
    const fills=filledShapeInk(o).map(ink=>{
     if(!tint)return {...ink,blend:ink.opacity<1};
     // Match the loss of light under a multiply blend using the opacity the
     // Mac client writes for native markers. Client rendering still needs QA.
     const strength=ink.opacity/markerOpacity;
     const tinted=ink.color.slice(1).match(/../g).map(channel=>
      Math.round(255+(parseInt(channel,16)-255)*strength).toString(16).padStart(2,'0')).join('');
     return {...ink,color:'#'+tinted,opacity:markerOpacity,blend:true,
      oneNoteMarkerTip:{widthRatio:1,heightRatio:1,tip:0,ignorePressure:true}};
    });
    children.push(addInk(p.objects,create,fills));
    report.filledShapesAsInk++;
    report.fillInkStrokes+=fills.length;
    report.fillConversions.push({page:i+1,sourcePage:physical,modelObject,sourceObjectId:o.sourceId,
      method:'ink-approximation',strokeCount:fills.length,opacity:o.fillOpacity,
      ...(tint?{markerTint:{color:fills[0].color,opacity:markerOpacity,blend:'multiply'}}:{}),appVerification:'not-tested'});
    // Keep an eligible outline as a native shape independently of the
    // fill approximation. Fill-only shapes must not gain a border.
    if(!(o.width>0&&(o.opacity??1)>0))continue;
   }
   if(o.kind==='shape'&&o.path){
    const contours=sampleShapeContours(o.path).filter(points=>points.length>=2);
    if(!contours.length)throw Error('OneNote outline path has no visible segments');
    for(const points of contours)appendInk({...o,points,closed:false});
    report.outlinedShapes++;
    continue;
   }
   if(o.kind==='shape'&&o.points?.length){
    const uniform=!o.widthFactors?.some(n=>n!==1);
    const pts=experimentalShapes&&o.closed&&!o.oneNoteNativePolygon&&o.points.length>4&&uniform
     ? polygonCorners(o.points) : o.points.slice();
    if(pts.length>1&&pts[0][0]===pts.at(-1)[0]&&pts[0][1]===pts.at(-1)[1])pts.pop();
    const nativeOutline=experimentalShapes&&o.closed&&(o.opacity??1)===1&&!o.blend&&o.width>0&&uniform&&
     (!o.line||o.line==='solid')&&pts.length>=3&&pts.length<=8&&
     pts.every(p=>p.length===2&&p.every(Number.isFinite))&&
     new Set(pts.map(p=>p.map(inkCoordinate).join(','))).size===pts.length;
    if(nativeOutline&&pts.length===4){
     const [left,right]=[Math.min(...pts.map(p=>p[0])),Math.max(...pts.map(p=>p[0]))];
     const [top,bottom]=[Math.min(...pts.map(p=>p[1])),Math.max(...pts.map(p=>p[1]))];
     if(left<right&&top<bottom&&
        pts.every(([x,y],j)=>(x===left||x===right)&&(y===top||y===bottom)&&
         ((x===pts[(j+1)%4][0])!==(y===pts[(j+1)%4][1])))){
      flush();
      const points=[[left,top],[right,top],[right,bottom],[left,bottom],[left,top]];
      children.push(addInk(p.objects,create,[{...o,points}],[0,0,.5,0,1,0,1,.5,1,1,.5,1,0,1,0,.5]));
      report.nativeRectangles++;
      continue;
     }
    }
    if(nativeOutline&&(o.oneNoteNativePolygon||pts.every((a,j)=>{
        const b=pts[(j+1)%pts.length];
        const sides=pts.filter((_,k)=>k!==j&&k!==(j+1)%pts.length).map(([x,y])=>
         Math.sign((b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0])));
        return sides[0]!==0&&sides.every(side=>side===sides[0]);
       }))){
     const x=Math.min(...pts.map(p=>p[0])),y=Math.min(...pts.map(p=>p[1]));
     const w=Math.max(...pts.map(p=>p[0]))-x,h=Math.max(...pts.map(p=>p[1]))-y;
     if(w>0&&h>0){
      const vertices=pts.map(([u,v])=>[(u-x)/w,(v-y)/h]);
      const handles=vertices.flatMap(([u,v],j)=>{
       const [a,b]=vertices[(j+1)%vertices.length];
       return [u,v,(u+a)/2,(v+b)/2];
      });
      flush();
      children.push(addInk(p.objects,create,[{...o,points:[...pts,pts[0]]}],handles));
      report.nativePolygons++;
      continue;
     }
    }
    const points=o.closed?[...o.points,o.points[0]]:o.points;
    appendInk({...o,points});report.outlinedShapes++;continue;
   }
   flush();
   if(o.kind==='text')children.push(addText(p,create,o,{page:i+1,sourcePage:physical,modelObject,sourceObjectId:o.sourceId}));
   else if(o.kind==='image')children.push(picture(p.objects,create,o));
   else throw Error('Unsupported object '+o.kind);
  }
  flush();
  const embedded=source.embeddedFiles??[];
  const linkedRecordings=(model.recordings??[]).filter(r=>r.page===physical &&
   !embedded.some(f=>r.sourceId!=null&&r.sourceId===f.sourceId));
  const media=[...embedded.map(item=>({item,placement:'source-page'})),
   ...linkedRecordings.map(item=>({item,placement:'source-page'})),
   ...(i===0?unplacedRecordings.map(item=>({item,placement:'first-page'})):[])];
  let attachmentX=20;
  for(const {item,placement} of media){
   const row={page:i+1,sourcePage:placement==='first-page'?null:physical,sourceObjectId:item.sourceId??null,
    placement,method:experimentalAttachments?'native-file-attachment':'omitted',appVerification:'not-tested'};
   if(experimentalAttachments){
    const [x,y]=item.rect?.slice(0,2)??[attachmentX,source.size[1]+24];
    if(!Number.isFinite(x)||!Number.isFinite(y))throw Error('Invalid OneNote attachment position');
    children.push(attachment(p.objects,create,item,x,y));
    if(!item.rect)attachmentX+=150;
   }
   attachmentEncoding.push(row);
  }
  if(children.length)set(page,7200,9,children);
  return {...p,name};
 });

 const rootGuid=hex(),rootObjects=hex(),createRoot=allocator(rootObjects);
 const root=new Map();
 const section=schema.root.objects.get(schema.root.roots.get(1)),sectionProps=schema.root.objects.get(schema.root.roots.get(2));
 const sectionId=createRoot(),sectionPropsId=createRoot();
 const entryTemplate=[...schema.root.objects.values()].find(o=>o.type===0x60008);
 const pageList=pageRows.map(p=>{
  const id=createRoot(),cache=createRoot(),entry=clone(entryTemplate);
  set(entry,7523,11,[p.spaceGuid+'/1']);set(entry,7216,7,bytes(hex()));
  set(entry,13378,9,[cache]);root.set(id,entry);
  root.set(cache,{...[...p.objects.values()].find(o=>o.jcid===0x20030)});
  return id;
 });
 const sectionRecord=clone(section);set(sectionRecord,7216,7,bytes(hex()));set(sectionRecord,7200,9,pageList);
 root.set(sectionId,sectionRecord);root.set(sectionPropsId,clone(sectionProps));

 const refRoot=publishSpace({spaceGuid:rootGuid,objects:root,roots:[[1,sectionId],[2,sectionPropsId]]});
 const pageRefs=pageRows.map(p=>publishSpace(p));
 const refs=[refRoot,S.encodeFileNode(4,cat(bytes(rootGuid),n32(1))),pageRefs[0]];
 if(files.length){const f=list(files);refs.push(S.encodeFileNode(0x90,S.encodeFileNodeReference(f.offset,f.size,1,2),{kind:2,stpFormat:1,cbFormat:2}));}
 refs.push(...pageRefs.slice(1));
 const rootList=list(refs,rootListId);
 const tx=stash(S.encodeTransactionLogFragment(lists));
 const header=chunks[0];
 const dv=view(header);
 header.set(guidBytes(uuid()),16);header.set(guidBytes(uuid()),212);header.set(guidBytes(uuid()),236);
 dv.setUint32(96,1,true);dv.setBigUint64(228,1n,true);
 for(const [k,v] of [[148,null],[160,tx],[172,rootList],[184,null]]){
  dv.setBigUint64(k,v?BigInt(v.offset):0xffffffffffffffffn,true);dv.setUint32(k+8,v?.size??0,true);
 }
 dv.setBigUint64(196,BigInt(pos),true);dv.setBigUint64(204,0n,true);
 const output=new Uint8Array(pos);
 let offset=0;
 for(const chunk of chunks){output.set(chunk,offset);offset+=chunk.length;}
 if(linkEncoding.length)report.linkEncoding=linkEncoding;
 if(recoveredInk.length)report.recoveredInk=recoveredInk;
 if(attachmentEncoding.length)report.attachmentEncoding=attachmentEncoding;
 return {bytes:output,report};
}
