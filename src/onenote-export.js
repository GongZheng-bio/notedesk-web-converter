// Native OneNote output boundary.

import {unzip,zipStore} from './archive.js';
import {readStore,buildOneNoteRevisionVisibilityCandidate} from './onenote-store.js';
import {importOneNote,importOneNotePackage,pictureKind} from './onenote.js';
import {writeOneNoteSectionCandidate} from './onenote-section.js';
import {isPdf,makePdf,readPdf} from './pdf.js';
import {hasCompletePictureData,imageSize} from './image-size.js';
import {objectFailure} from './model.js';

// Model coordinates follow the rotated MediaBox. Renderers receive the
// visible CropBox and place its pixels back into that same coordinate space.
function paperViewport(page,[width,height]) {
  const media=page.getMediaBox(),crop=page.getCropBox();
  const l=Math.max(media.x,crop.x)-media.x,b=Math.max(media.y,crop.y)-media.y;
  const r=Math.min(media.x+media.width,crop.x+crop.width)-media.x;
  const t=Math.min(media.y+media.height,crop.y+crop.height)-media.y;
  if(!(r>l && t>b))throw Error('PDF 底纸裁切框没有可见区域');
  const {width:w,height:h}=media;
  const rotation=(page.getRotation().angle%360+360)%360;
  const rect={0:[l,h-t,r,h-b],90:[b,l,t,r],180:[w-r,b,w-l,t],270:[h-t,w-r,h-b,w-l]}[rotation];
  const rotated=rotation%180!==0;
  return rect.map((v,i)=>v*(i%2 ? height/(rotated?w:h) : width/(rotated?h:w)));
}

async function renderPicturePng(bytes,{width,height,rotation,opacity,size}) {
  if(typeof OffscreenCanvas==='undefined'||typeof createImageBitmap!=='function')
    throw Error('当前环境无法渲染旋转或半透明图片');
  const scale=Math.min(2,4096/Math.max(...size));
  const canvas=new OffscreenCanvas(Math.ceil(size[0]*scale),Math.ceil(size[1]*scale));
  const ctx=canvas.getContext('2d');
  const bitmap=await createImageBitmap(new Blob([bytes]));
  try {
    ctx.scale(canvas.width/size[0],canvas.height/size[1]);
    ctx.translate(size[0]/2,size[1]/2);
    ctx.rotate(rotation*Math.PI/180);
    ctx.globalAlpha=opacity;
    ctx.drawImage(bitmap,-width/2,-height/2,width,height);
    return new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
  } finally { bitmap.close(); }
}

// Render paper through an injected local renderer. Only the background is
// passed to it. The section writer receives the original foreground model.
export async function exportOneNoteSectionCandidate(model,{renderPaper,paper,renderPicture=renderPicturePng,...options}={}) {
  const order=model.pageOrder??model.pages.map((_,i)=>i+1);
  const backgrounds=paper?.slice()??model.pages.map(()=>null);
  if(backgrounds.length!==model.pages.length)throw Error('OneNote needs one paper entry per page');
  for(const physical of new Set(order)){
    const source=model.pages[physical-1];
    if(!source || !source.paper || backgrounds[physical-1])continue;
    const page=order.indexOf(physical)+1;
    try {
      if(typeof renderPaper!=='function')throw Error('缺少本地 PDF 底纸渲染器');
      if(source.edits?.length)throw Error('请先解析页面编辑');
      const clean={...source,annotations:[],backgroundImages:[],links:[],linkSource:undefined};
      const pdf=await makePdf({pages:[clean],pageOrder:[1]});
      const [prepared]=(await readPdf(pdf)).getPages();
      const rect=paperViewport(prepared,source.size);
      const size=[rect[2]-rect[0],rect[3]-rect[1]];
      const image=await renderPaper(pdf,{size,rect:[...rect],sourcePage:physical});
      const kind=image instanceof Uint8Array && pictureKind(image);
      const dimensions=['png','jpg'].includes(kind) && imageSize(image);
      if(!dimensions || !hasCompletePictureData(image,kind))throw Error('渲染器未返回有效的 PNG 或 JPEG');
      // Allow rounding at either dimension, but do not stretch an image of
      // the entire media box into an inset CropBox (or vice versa).
      const [w,h]=dimensions;
      if(Math.abs(w*size[1]-h*size[0])>size[0]+size[1])throw Error('PDF 底纸图像比例与可见裁切区域不一致');
      backgrounds[physical-1]={bytes:image,rect};
    }catch(cause){
      const error=objectFailure(page,'OneNote PDF 底纸',cause.message);
      error.objectIssue.sourcePage=physical;
      throw error;
    }
  }
  const pages=[...model.pages], pictureEncoding=new Map();
  for(const physical of new Set(order)) {
    const source=pages[physical-1];
    if(!source)continue;
    const records=[];
    async function prepare(item,index,background) {
      const rotation=(item.rotation??0)%360,opacity=item.opacity??1;
      if(item.kind!=='image')return item;
      const pdfPicture=item.bytes instanceof Uint8Array && isPdf(item.bytes);
      if(!pdfPicture && rotation===0 && opacity===1)return item;
      try {
        const [x,y,r,b]=item.rect,width=r-x,height=b-y;
        if(![x,y,r,b,width,height,rotation,opacity].every(Number.isFinite)||width<=0||height<=0||opacity<0||opacity>1)
          throw Error('图片尺寸、旋转或透明度无效');
        const angle=rotation*Math.PI/180,c=Math.abs(Math.cos(angle)),d=Math.abs(Math.sin(angle));
        const w=width*c+height*d,h=width*d+height*c;
        let original=item.bytes;
        if(pdfPicture){
          if(typeof renderPaper!=='function')throw Error('缺少本地 PDF 图片渲染器');
          if((await readPdf(original)).getPageCount()!==1)throw Error('PDF 图片必须只有一页');
          original=await renderPaper(original,{size:[width,height],sourcePage:physical,object:index+1});
          const kind=pictureKind(original);
          if(!['png','jpg'].includes(kind)||!imageSize(original)||!hasCompletePictureData(original,kind))
            throw Error('PDF 图片渲染结果无效');
        }
        const transform=rotation!==0||opacity!==1;
        const bytes=transform ? await renderPicture(original,{width,height,rotation,opacity,size:[w,h]}) : original;
        const dimensions=bytes instanceof Uint8Array && pictureKind(bytes)==='png' && imageSize(bytes);
        if(transform && (!dimensions || !hasCompletePictureData(bytes,'png') || Math.abs(dimensions[0]*h-dimensions[1]*w)>w+h))
          throw Error('图片渲染结果无效或比例不符');
        const cx=x+width/2,cy=y+height/2;
        records.push({object:index+1,sourceObjectId:item.sourceId,background,
          method:pdfPicture?'rasterized-pdf-image':'transformed-png',rotationBaked:rotation!==0,opacityBaked:opacity!==1,appVerification:'not-tested'});
        return {...item,bytes,rect:[cx-w/2,cy-h/2,cx+w/2,cy+h/2],rotation:0,opacity:1};
      }catch(cause){
        const error=objectFailure(order.indexOf(physical)+1,'OneNote 图片',cause.message);
        Object.assign(error.objectIssue,{sourcePage:physical,object:index+1,sourceObjectId:item.sourceId});
        throw error;
      }
    }
    const annotations=[],backgroundImages=[];
    for(const [i,item] of (source.annotations??[]).entries())annotations.push(await prepare(item,i,false));
    for(const [i,item] of (source.backgroundImages??[]).entries())backgroundImages.push(await prepare(item,i,true));
    if(records.length){pages[physical-1]={...source,annotations,backgroundImages};pictureEncoding.set(physical,records);}
  }
  const result=writeOneNoteSectionCandidate({...model,pages},{...options,paper:backgrounds});
  if(pictureEncoding.size)result.report.pictureEncoding=order.flatMap((sourcePage,i)=>
    (pictureEncoding.get(sourcePage)??[]).map(record=>({page:i+1,sourcePage,...record})));
  return result;
}

//
// A browser-side OneStore writer is not implemented yet. This adapter only
// preserves a source section byte-for-byte, which is useful for callers that
// need a verified native backup or a future incremental writer input. It
// intentionally rejects models whose pages may have been changed.

function bytesEqual(left,right) {
  return left instanceof Uint8Array && right instanceof Uint8Array &&
    left.length===right.length && left.every((value,index)=>value===right[index]);
}

function modelValue(value) {
  if (value instanceof Uint8Array) return {bytes:Array.from(value)};
  if (Array.isArray(value)) return value.map(modelValue);
  if (value && typeof value==='object')
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,modelValue(value[key])]));
  return value;
}

function sameExceptText(left,right) {
  const a={...left},b={...right};
  delete a.text;
  delete a.id;
  delete b.id;
  delete b.text;
  return JSON.stringify(modelValue(a))===JSON.stringify(modelValue(b));
}

function pageSignature(page) {
  return JSON.stringify(modelValue({size:page?.size,paper:page?.paper,backgroundImages:page?.backgroundImages,
    paperTemplate:page?.paperTemplate,paperSpacing:page?.paperSpacing,paperFirstLine:page?.paperFirstLine,
    paperLineColor:page?.paperLineColor,paperMargin:page?.paperMargin,paperMarginColor:page?.paperMarginColor,
    paperBackgroundColor:page?.paperBackgroundColor,paperBackgroundOpacity:page?.paperBackgroundOpacity}));
}

function sameExceptIdentity(left,right) {
  const a={...left},b={...right};
  delete a.id;
  delete b.id;
  return JSON.stringify(modelValue(a))===JSON.stringify(modelValue(b));
}

function countKinds(pages) {
  const counts={text:0,stroke:0,image:0,shape:0,other:0,total:0};
  for (const page of pages??[]) for (const item of page.annotations??[]) {
    counts[Object.hasOwn(counts,item.kind)?item.kind:'other']++;
    counts.total++;
  }
  return counts;
}

// Explain exactly which part of a shared model can be written to an existing
// native section. This is deliberately a report only. It never mutates bytes.
export function analyzeOneNoteExport(model) {
  const source=model?.nativeSource;
  const result={format:'onenote',canCreateNative:false,canEditExistingText:false,
    reason:'OneStore 新对象写入器尚未实现',sourceKind:source?.kind??null,
    pages:{model:model?.pages?.length??0,source:0},objects:{model:countKinds(model?.pages),source:countKinds([])},
    edits:[],unsupported:[],blockingUnsupported:[],unsupportedByKind:{},coverage:{sourceObjects:0,writableExistingText:0,
      changedText:0,unchangedText:0,unsupportedObjects:0,writableRatio:0}};
  const addUnsupported=(kind,message,{blocking=true,count=1}={})=>{
    result.unsupported.push(message);
    if (blocking) result.blockingUnsupported.push(message);
    result.unsupportedByKind[kind]=(result.unsupportedByKind[kind]??0)+count;
  };
  if (!source || source.format!=='onenote') {
    addUnsupported('document','模型没有原生 OneNote 来源分区');
    return result;
  }
  const sections=source.kind==='package'?source.sections:[{bytes:source.bytes,firstPage:1,pages:model?.pages?.length??0}];
  if (!Array.isArray(sections) || !sections.length) {
    addUnsupported('document','原生 OneNote 分区缺失');
    return result;
  }
  for (const section of sections) {
    if (!(section.bytes instanceof Uint8Array)) { addUnsupported('section','分区字节无效'); continue; }
    const original=importOneNote(section.bytes,'OneNote 能力分析');
    result.pages.source += original.pages.length;
    const start=(section.firstPage??1)-1;
    const pages=model.pages?.slice(start,start+original.pages.length)??[];
    if (pages.length!==original.pages.length) addUnsupported('page','新增或删除页面');
    else {
      for (let index=0;index<pages.length;index++) {
        if (pageSignature(pages[index])!==pageSignature(original.pages[index])) {
          addUnsupported('page','修改页面属性或页面顺序（第 '+(start+index+1)+' 页）');
        }
      }
    }
    result.objects.source.text += countKinds(original.pages).text;
    result.objects.source.stroke += countKinds(original.pages).stroke;
    result.objects.source.image += countKinds(original.pages).image;
    result.objects.source.shape += countKinds(original.pages).shape;
    result.objects.source.other += countKinds(original.pages).other;
    result.objects.source.total += countKinds(original.pages).total;
    result.coverage.sourceObjects += countKinds(original.pages).total;
    const before=new Map(original.pages.flatMap(page=>page.annotations??[])
      .filter(item=>item.kind==='text'&&item.sourceId).map(item=>[item.sourceId,item.text]));
    const after=new Map(pages.flatMap(page=>page.annotations??[])
      .filter(item=>item.kind==='text'&&item.sourceId).map(item=>[item.sourceId,item.text]));
    for (const [sourceId,text] of before) {
      if (!after.has(sourceId)) {
        addUnsupported('text','删除文本对象 '+sourceId);
      } else if (after.get(sourceId)!==text) {
        result.edits.push({sourceId,from:text,to:after.get(sourceId)});
        result.coverage.changedText++;
      } else result.coverage.unchangedText++;
      result.coverage.writableExistingText++;
    }
    for (const sourceId of after.keys()) if (!before.has(sourceId)) addUnsupported('text','新增文本对象 '+sourceId);
    for (const item of pages.flatMap(page=>page.annotations??[]))
      if (item.kind==='text' && !item.sourceId) addUnsupported('text','新增文本对象（缺少 sourceId）');
    if (countKinds(pages).stroke!==countKinds(original.pages).stroke) addUnsupported('stroke','新增或删除笔迹');
    if (countKinds(pages).image!==countKinds(original.pages).image) addUnsupported('image','新增或删除图片');
    for (const kind of ['stroke','image','shape','other']) {
      const before=new Map(original.pages.flatMap(page=>page.annotations??[])
        .filter(item=>item.kind===kind&&item.sourceId).map(item=>[item.sourceId,item]));
      const after=new Map(pages.flatMap(page=>page.annotations??[])
        .filter(item=>item.kind===kind&&item.sourceId).map(item=>[item.sourceId,item]));
      for (const [sourceId,item] of before) {
        if (!after.has(sourceId)) addUnsupported(kind,'删除'+kind+'对象 '+sourceId);
        else if (!sameExceptIdentity(item,after.get(sourceId)))
          addUnsupported(kind,'修改'+kind+'对象属性 '+sourceId);
      }
      for (const sourceId of after.keys()) if (!before.has(sourceId)) addUnsupported(kind,'新增'+kind+'对象 '+sourceId);
    }
    for (const kind of ['stroke','image','shape','other']) {
      const amount=countKinds(original.pages)[kind];
      if (amount) {
        result.coverage.unsupportedObjects+=amount;
        const labels={stroke:'笔迹',image:'图片',shape:'图形',other:'其他对象'};
        addUnsupported(kind,'原生 OneNote '+labels[kind]+'对象无法新建写回（'+amount+' 个）',{blocking:false,count:amount});
      }
    }
    for (const item of pages.flatMap(page=>page.annotations??[])) {
      if (item.kind!=='text'||!item.sourceId) continue;
      const originalItem=original.pages.flatMap(page=>page.annotations??[]).find(candidate=>candidate.sourceId===item.sourceId);
      if (originalItem && !sameExceptText(originalItem,item)) addUnsupported('text','修改文本对象属性 '+item.sourceId);
    }
  }
  result.canEditExistingText=result.blockingUnsupported.length===0 && result.edits.length>0;
  result.unsupported=[...new Set(result.unsupported)];
  result.blockingUnsupported=[...new Set(result.blockingUnsupported)];
  result.coverage.writableRatio=result.coverage.sourceObjects
    ? Number((result.coverage.writableExistingText/result.coverage.sourceObjects).toFixed(4)) : 0;
  return result;
}

// Return the native object tree that makes each OneNote page visible. This is
// the structural input for a future page writer. It deliberately reports the
// tree without mutating the section or claiming that a new page can be saved.
export function inspectOneNotePageTrees(source) {
  const bytes=source?.nativeSource?.bytes??source?.bytes??source;
  if (!(bytes instanceof Uint8Array)) throw Error('缺少可分析的原生 OneNote 分区');
  const store=readStore(bytes);
  const pageType=0x6000b, childrenKey=7200, contentKey=7199, titleKey=7519;
  const trees=[];
  const walk=(space, id, path, seen)=>{
    if (seen.has(id)) throw Error('OneNote 页面对象树存在循环：'+id);
    const object=space.objects.get(id);
    if (!object) throw Error('OneNote 页面对象树缺少对象：'+id);
    const props=object.props();
    const children=props[contentKey]??props[childrenKey]??[];
    const node={id,type:object.type,depth:path.length,groupOffset:object.node.fragmentOffset,
      propertyBytes:object.payload.length,children:[]};
    const next=new Set(seen); next.add(id);
    for (const child of Array.isArray(children)?children:[]) node.children.push(walk(space,child,[...path,child],next));
    return node;
  };
  for (const [spaceId,space] of store.spaces) {
    for (const object of space.objects.values()) {
      if (object.type!==pageType) continue;
      const props=object.props();
      const title=props[titleKey]?.[0]??null;
      const roots=[...(props[titleKey]??[]),...(props[childrenKey]??[])].filter((id,index,list)=>list.indexOf(id)===index);
      trees.push({spaceId,pageId:object.id,titleId:title,roots:roots.map(id=>walk(space,id,[id],new Set([object.id])))});
    }
  }
  return trees;
}

// Describe every native index that must participate in a new revision. This
// is a planning boundary for the future writer. It does not allocate IDs or
// change bytes.
export function inspectOneNoteRevisionWritePlan(source) {
  const bytes=source?.nativeSource?.bytes??source?.bytes??source;
  if (!(bytes instanceof Uint8Array)) throw Error('缺少可分析的原生 OneNote 分区');
  const store=readStore(bytes);
  const listSummary=store.fileNodeLists.map(list=>({
    listId:list.listId,rootOffset:list.rootOffset,rootSize:list.rootSize,depth:list.depth,
    parentListOffset:list.parentListOffset,parentNodeOffset:list.parentNodeOffset,
    parentNodeFragmentOffset:list.parentNodeFragmentOffset,
    fragments:list.fragments.map(fragment=>({offset:fragment.offset,size:fragment.size,nodeBytes:fragment.nodeBytes,
      next:fragment.next})),nodeCount:list.nodes.length,committedNodeCount:list.committedNodeCount,
    transactionCountMatches:list.transactionCountMatches,
  }));
  const objectAllocationAudit=store.objectAllocationAudit;
  const spaces=[...store.spaces.values()].map(space=>{
    const manifest=store.objectSpaceManifests.find(item=>item.children.some(child=>
      child.tag===0x0c && child.data?.size && child.data.offset===space.objects.values().next().value?.node?.fragmentOffset));
    const lists=store.revisionLists.filter(list=>list.reference.offset &&
      list.revisions.some(revision=>revision.roots?.some(root=>space.roots.has(root.role))));
    const active=lists.flatMap(list=>list.revisions).find(revision=>
      revision.roots?.some(root=>space.roots.has(root.role)) && revision.role===1)??null;
    const objectGroupReferences=active?.objectGroupReferences??[];
    const roots=[...space.roots].map(([role,id])=>({role,id}));
    return {
      spaceId:space.id,
      objectCount:space.objects.size,
      rootCount:roots.length,
      roots,
      revisionListCount:lists.length,
      activeRevision:active?{tag:active.tag,id:active.id,parent:active.parent,role:active.role}:null,
      objectGroupReferenceCount:objectGroupReferences.length,
      requiredUpdates:[
        {node:'ObjectGroupList',action:'create-or-extend',required:true},
        {node:'RevisionManifest',action:'create',required:true},
        {node:'RevisionManifestList',action:'append-reference',required:true},
        {node:'ObjectSpaceManifestList',action:'point-to-new-revision',required:true},
        {node:'page-root',action:'update-or-create',required:true},
        {node:'file-node-fragment-chain',action:'extend-and-link',required:true},
        {node:'file-size-and-chunk-references',action:'update',required:true},
        {node:'transaction-log',action:'append-node-counts-and-sentinel',required:true},
      ],
      storageLists:listSummary.filter(list=>list.depth<=3),
      objectAllocationAudit,
      canWrite:false,
    };
  });
  return {format:'onenote',canWrite:false,reason:'完整 RevisionManifest 写入器尚未实现',spaces,storageLists:listSummary,objectAllocationAudit,
    requiredNodeTypes:['ObjectGroupList','RevisionManifest','RevisionManifestList','ObjectSpaceManifestList','page-root','file-node-fragment-chain']};
}

// Report physical gaps between parsed OneStore chunks. These gaps are useful
// for allocation planning, but are deliberately not treated as an official
// FreeChunkList until that list is decoded and updated by the writer.
export function inspectOneNoteStorageLayout(source) {
  const bytes=source?.nativeSource?.bytes??source?.bytes??source;
  if (!(bytes instanceof Uint8Array)) throw Error('缺少可分析的原生 OneNote 分区');
  const store=readStore(bytes);
  const end=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getBigUint64(196,true);
  if (end>BigInt(bytes.length) || end<1024n) throw Error('OneNote 文件长度字段无效');
  const occupied=[{start:0,end:1024,label:'header'}];
  for (const fragment of store.fileNodeFragments)
    occupied.push({start:fragment.offset,end:fragment.offset+fragment.size,label:'file-node-fragment'});
  for (const node of store.fileNodes) if (node.data?.size)
    occupied.push({start:node.data.offset,end:node.data.offset+node.data.size,label:'node-data'});
  occupied.sort((a,b)=>a.start-b.start||a.end-b.end);
  const merged=[];
  for (const range of occupied) {
    const last=merged.at(-1);
    if (last && range.start<=last.end) last.end=Math.max(last.end,range.end);
    else merged.push({...range});
  }
  const gaps=[]; let cursor=0;
  for (const range of merged) {
    if (range.start>cursor) gaps.push({start:cursor,end:range.start,size:range.start-cursor,aligned8:cursor%8===0&&range.start%8===0});
    cursor=Math.max(cursor,range.end);
  }
  if (cursor<Number(end)) gaps.push({start:cursor,end:Number(end),size:Number(end)-cursor,aligned8:cursor%8===0&&Number(end)%8===0});
  return {format:'onenote',fileBytes:bytes.length,logicalEnd:Number(end),occupied:merged,gaps,
    largestGap:gaps.reduce((best,g)=>!best||g.size>best.size?g:best,null),
    officialFreeChunkListDecoded:true,
    officialFreeChunkList:store.header.freeChunkList,
    officialFreeChunkListPresent:!store.header.freeChunkList.isNil&&!store.header.freeChunkList.isZero,
    officialFreeChunkFragments:store.freeChunkFragments,
    officialFreeChunks:store.freeChunks,
    transactionLogFragments:store.transactionLogFragments,
    transactionNodeCountEntries:[...store.transactionNodeCounts].map(([srcId,count])=>({srcId,count})),
    canAllocateNativeFragment:false,
    reason:store.header.freeChunkList.isNil||store.header.freeChunkList.isZero
      ? '文件头没有可复用的 OneStore FreeChunkList，物理空洞不能直接分配'
      : 'FreeChunkList 已定位，但分片分配和清单更新尚未实现'};
}

// Build a source-to-native write plan without changing any bytes. The plan is
// intentionally explicit about unsupported objects so callers can choose a
// complete conversion policy instead of silently flattening content.
export function inspectOneNoteWritePlan(model) {
  const source=model?.nativeSource;
  if (!source || source.format!=='onenote' || source.kind!=='section' ||
      !(source.bytes instanceof Uint8Array)) throw Error('缺少可规划的原生 OneNote 分区');
  const store=readStore(source.bytes);
  const nativeObjects=new Map();
  for (const space of store.spaces.values()) for (const object of space.objects.values()) nativeObjects.set(object.id,object);
  const trees=inspectOneNotePageTrees(model);
  const original=importOneNote(source.bytes,'OneNote 写回计划');
  const pages=[];
  const pageCount=Math.max(model.pages?.length??0,original.pages.length);
  for (let index=0;index<pageCount;index++) {
    const before=original.pages[index], after=model.pages?.[index];
    const pagePlan={page:index+1,pageId:trees[index]?.pageId??null,
      status:!before?'new-page':!after?'deleted-page':'existing-page',objects:[],unsupported:[]};
    const beforeById=new Map((before?.annotations??[]).filter(item=>item.sourceId).map(item=>[item.sourceId,item]));
    const afterItems=after?.annotations??[];
    for (const [objectIndex,item] of afterItems.entries()) {
      const native=nativeObjects.get(item.sourceId);
      const record={modelObject:objectIndex+1,kind:item.kind,sourceId:item.sourceId??null,
        nativeType:native?.type??null,action:null};
      if (!item.sourceId || !native) {
        record.action='create';
        record.reason='对象没有对应的原生 OneNote sourceId';
        pagePlan.unsupported.push(record);
      } else if (item.kind==='text' && native.type===0x6000e) {
        record.action=beforeById.get(item.sourceId)?.text===item.text?'keep':'update-text';
      } else {
        const beforeItem=beforeById.get(item.sourceId);
        record.action=beforeItem && sameExceptIdentity(beforeItem,item) ? 'keep' : 'unsupported-update';
        if (record.action==='unsupported-update') {
          record.reason='当前写入器只支持已有文本对象内容修改';
          pagePlan.unsupported.push(record);
        }
      }
      if (item.sourceId && !beforeById.has(item.sourceId) && native) {
        record.action='create';
        record.reason='模型引用了原生对象之外的新对象 ID';
        pagePlan.unsupported.push(record);
      }
      pagePlan.objects.push(record);
    }
    if (before && after && pageSignature(before)!==pageSignature(after)) {
      pagePlan.status='changed-page';
      pagePlan.unsupported.push({action:'update-page',reason:'页面尺寸或纸张属性已改变'});
    }
    if (before) for (const item of before.annotations??[]) {
      if (item.sourceId && !afterItems.some(candidate=>candidate.sourceId===item.sourceId)) {
        const record={modelObject:null,kind:item.kind,sourceId:item.sourceId,nativeType:nativeObjects.get(item.sourceId)?.type??null,
          action:'delete',reason:'模型中删除了原生对象'};
        pagePlan.objects.push(record); pagePlan.unsupported.push(record);
      }
    }
    pages.push(pagePlan);
  }
  const counts=pages.flatMap(page=>page.objects).reduce((out,item)=>{
    out[item.action]=(out[item.action]??0)+1; return out;
  },{});
  return {format:'onenote',pages,counts,canWriteExistingText:pages.every(page=>
    !page.unsupported.some(item=>item.action==='unsupported-update'||item.action==='update-page')),
    canCreatePage:false,canCreateObjects:false};
}

export function exportOneNote(model,{preserveSource=false}={}) {
  if (!preserveSource) throw Error('OneNote 原生写回尚未实现，只能显式保留原始分区');
  const source=model?.nativeSource;
  if (!source || source.format!=='onenote' || source.kind!=='section' ||
      !(source.bytes instanceof Uint8Array)) {
    throw Error('缺少可逐字节保留的原始 OneNote 分区');
  }
  return {bytes:new Uint8Array(source.bytes),format:'one',native:true,changed:false};
}

// Apply a deliberately narrow model edit. The original model is reparsed from
// the retained section so that only text objects with the same sourceId are
// compared. This keeps the generic model as the source of truth while refusing
// layouts, object creation and text-length changes that this in-place writer
// cannot represent safely.
export function exportOneNoteInPlace(model,{allowSingleTextEdit=false,allowMultipleTextEdits=false,allowShorterText=false}={}) {
  if (!allowSingleTextEdit) throw Error('OneNote 原地写回必须显式启用 allowSingleTextEdit');
  const originalBytes=model?.nativeSource?.bytes;
  if (model?.nativeSource?.format!=='onenote' || model.nativeSource.kind!=='section' ||
      !(originalBytes instanceof Uint8Array)) throw Error('缺少可修订的原始 OneNote 分区');
  const original=importOneNote(originalBytes,'原始 OneNote');
  if (!Array.isArray(model.pages) || model.pages.length!==original.pages.length)
    throw Error('OneNote 原地写回不允许新增或删除页面');
  if (model.pages.some((page,index)=>pageSignature(page)!==pageSignature(original.pages[index])))
    throw Error('OneNote 原地写回只允许修改已有文本内容，页面属性或页面顺序已改变');
  const before=new Map(original.pages.flatMap(page=>page.annotations??[])
    .filter(item=>item.kind==='text'&&item.sourceId).map(item=>[item.sourceId,item.text]));
  const afterItems=model.pages.flatMap(page=>page.annotations??[])
    .filter(item=>item.kind==='text'&&item.sourceId);
  if (new Set(afterItems.map(item=>item.sourceId)).size!==afterItems.length)
    throw Error('OneNote 原地写回发现重复的文本 sourceId');
  const originalItems=original.pages.flatMap(page=>page.annotations??[]);
  const originalTextCount=originalItems.filter(item=>item.kind==='text'&&item.sourceId).length;
  if (afterItems.length<originalTextCount)
    throw Error('OneNote 原地写回不允许删除文本对象');
  if (afterItems.length>originalTextCount)
    throw Error('OneNote 原地写回不允许新增文本对象');
  for (const item of afterItems) {
    const beforeItem=originalItems.find(candidate=>candidate.sourceId===item.sourceId);
    if (!beforeItem || beforeItem.kind!==item.kind || !sameExceptText(beforeItem,item))
      throw Error('OneNote 原地写回只允许修改文本内容，对象属性已改变');
  }
  if (model.pages.flatMap(page=>page.annotations??[]).filter(item=>item.kind!=='text').length !==
      originalItems.filter(item=>item.kind!=='text').length)
    throw Error('OneNote 原地写回不允许新增或删除非文本对象');
  const originalOrder=originalItems.filter(item=>item.kind==='text'&&item.sourceId).map(item=>item.sourceId);
  const afterOrder=afterItems.map(item=>item.sourceId);
  if (JSON.stringify(afterOrder)!==JSON.stringify(originalOrder))
    throw Error('OneNote 原地写回不允许改变文本对象顺序');
  const after=new Map(afterItems.map(item=>[item.sourceId,item.text]));
  for (const sourceId of before.keys()) if (!after.has(sourceId))
    throw Error('OneNote 原地写回不允许删除文本对象：'+sourceId);
  for (const sourceId of after.keys()) if (!before.has(sourceId))
    throw Error('OneNote 原地写回不允许新增文本对象：'+sourceId);
  const edits=[];
  for (const [sourceId,text] of after) {
    if (!before.has(sourceId) || before.get(sourceId)===text) continue;
    edits.push({sourceId,from:before.get(sourceId),to:text});
  }
  if (!edits.length) throw Error('OneNote 模型没有可写回的文本修改');
  if (edits.length>1 && !allowMultipleTextEdits)
    throw Error('OneNote 原地写回多个文本对象必须显式启用 allowMultipleTextEdits');
  let bytes=new Uint8Array(originalBytes),last;
  for (const edit of edits) {
    const current={...model,nativeSource:{...model.nativeSource,bytes}};
    last=reviseOneNoteText(current,edit.from,edit.to,{sourceId:edit.sourceId,allowShorterText,allowGrowth:true});
    bytes=last.bytes;
  }
  const reopened=importOneNote(bytes,'OneNote 写回校验');
  for (const edit of edits) {
    const found=reopened.pages.flatMap(page=>page.annotations??[])
      .find(item=>item.sourceId===edit.sourceId);
    if (!found || found.text!==edit.to)
      throw Error('OneNote 写回校验失败：文本没有按 sourceId 重新读取');
  }
  return {...last,bytes,method:edits.length===1?'model-in-place-utf16':'model-in-place-utf16-multiple',edits,verified:true};
}

function newOneNoteGuid() {
  return crypto.randomUUID().replaceAll('-','').toLowerCase();
}

function nextOneNoteCompactIndex(store,space) {
  const used=[...space.objects.values()].map(object=>object.declaration?.compactId).filter(Number.isInteger);
  const next=Math.max(-1,...used.map(value=>value>>>8))+1;
  if (next>0xffffff) throw Error('OneNote 新对象 compact ID 已耗尽');
  return next;
}

function oneNotePageIndex(store,pageId) {
  const section=store.root.objects.get(store.root.roots.get(1));
  const ordered=(section?.props()[7200]??[]).flatMap(id=>store.root.objects.get(id)?.props()[7523]??[]);
  const spaces=ordered.length?ordered:[...store.spaces.keys()];
  let index=0;
  for(const id of spaces) {
    const space=store.spaces.get(id);
    if(!space) continue;
    for(const object of space.objects.values()) if(object.type===0x6000b) {
      if(object.id===pageId) return index;
      index++;
    }
  }
  throw Error('OneNote 找不到追加文字对应的模型页面');
}

function nextOneNoteTextPosition(page) {
  let bottom=36;
  for(const item of [...(page?.annotations??[]),...(page?.embeddedFiles??[])]) {
    if(Array.isArray(item.rect)) bottom=Math.max(bottom,item.rect[3]);
    for(const point of item.points??[]) if(Number.isFinite(point[1]))
      bottom=Math.max(bottom,point[1]+(item.width??0)/2);
  }
  return {x:36,y:Math.ceil((bottom+24)*4)/4};
}

function appendOneNoteTextBatch(model,{parentSourceId,templateSourceId,texts,positions,widths,experimentalCandidate=false}={}) {
  if(experimentalCandidate!==true) throw new Error('OneNote 原生新增文本仍被 OneNote 客户端拒绝，已暂停写回交付');
  const source=model?.nativeSource;
  if (!source || source.format!=='onenote' || source.kind!=='section' || !(source.bytes instanceof Uint8Array))
    throw Error('OneNote 新增对象写回需要原生分区来源');
  if (typeof parentSourceId!=='string' || typeof templateSourceId!=='string')
    throw Error('OneNote 新增对象写回需要页面 sourceId 和文本模板 sourceId');
  if (!Array.isArray(texts) || !texts.length || !texts.every(text=>typeof text==='string'&&text.length))
    throw Error('OneNote 新增对象写回文本列表无效');
  let bytes=new Uint8Array(source.bytes), edits=[], currentModel=model;
  for (const [index,text] of texts.entries()) {
    const store=readStore(bytes);
    let space,page,template;
    for (const candidate of store.spaces.values()) {
      const foundPage=candidate.objects.get(parentSourceId);
      const foundTemplate=candidate.objects.get(templateSourceId);
      if (foundPage?.type===0x6000b && foundTemplate?.type===0x6000e) {
        space=candidate; page=foundPage; template=foundTemplate; break;
      }
    }
    if (!space) throw Error('OneNote 找不到指定页面或文本模板，必须创建新的 RevisionManifest 后才能写回');
    const pageIndex=oneNotePageIndex(store,page.id);
    const position=positions?.[index]??nextOneNoteTextPosition(currentModel.pages[pageIndex]);
    const compactIndex=nextOneNoteCompactIndex(store,space);
    const objectGuid=newOneNoteGuid(), revisionGuid=newOneNoteGuid();
    const candidate=buildOneNoteRevisionVisibilityCandidate({source:bytes,spaceId:space.id,pageId:page.id,
      templateSourceId:template.id,text,objectGuid,revisionGuid,position,textWidth:widths?.[index]??null,compactIndex});
    const reopened=importOneNote(candidate.bytes,'OneNote 新增对象校验');
    const found=reopened.pages.flatMap(item=>item.annotations??[])
      .find(item=>item.kind==='text'&&item.text===text&&item.sourceId===objectGuid+'/1');
    if (!found) throw Error('OneNote 新增文本写回校验失败：对象未在页面树中出现');
    bytes=candidate.bytes;
    currentModel=reopened;
    edits.push({text,sourceId:found.sourceId,pageSourceId:parentSourceId});
  }
  return {bytes,format:'one',native:true,changed:true,verified:false,modelReadbackVerified:true,
    independentReaderVerified:false,clientVerified:false,experimental:true,
    method:'experimental-page-text-revision',canWrite:false,edits};
}

export function appendOneNoteModelObjects(sourceModel,targetModel,{parentSourceId,templateSourceId,inkTemplateSourceId,
  sourcePage=1,targetPage=1,includeKinds=['text','stroke'],experimentalCandidate=false}={}) {
  if(experimentalCandidate!==true) throw new Error('OneNote 原生对象写回未通过 OneNote 客户端验证，已暂停写回交付');
  if(!Array.isArray(sourceModel?.pages)||!Array.isArray(targetModel?.pages))
    throw Error('OneNote 通用对象写入需要源模型和 OneNote 目标模型');
  if(sourceModel.pages.length<sourcePage||targetModel.pages.length<targetPage)
    throw Error('OneNote 通用对象写入页码超出模型范围');
  const page=sourceModel.pages[sourcePage-1];
  const targetPageModel=targetModel.pages[targetPage-1];
  const scale=Math.min(targetPageModel.size[0]/page.size[0],targetPageModel.size[1]/page.size[1]);
  const offsetX=(targetPageModel.size[0]-page.size[0]*scale)/2;
  const offsetY=(targetPageModel.size[1]-page.size[1]*scale)/2;
  const selected=(page.annotations??[]).filter(item=>includeKinds.includes(item.kind));
  let bytes=targetModel.nativeSource?.bytes, current=targetModel;
  if(!(bytes instanceof Uint8Array))throw Error('OneNote 通用对象写入需要原始目标分区');
  const store=readStore(bytes),pageIndex=oneNotePageIndex(store,parentSourceId);
  if(pageIndex!==targetPage-1)throw Error('OneNote 目标 sourceId 与 targetPage 不一致');
  const targetSpace=[...store.spaces.values()].find(space=>space.objects.has(parentSourceId));
  const safeTextTemplate=targetSpace&&[...targetSpace.objects.values()]
    .filter(object=>object.type===0x6000e&&object.declaration)
    .map(object=>({object,entries:object.rawPropertyEntries()}))
    .filter(({entries})=>entries.some(entry=>entry.id===7202)&&entries.some(entry=>entry.id===13356)&&
      entries.some(entry=>entry.id===7699)&&!entries.some(entry=>entry.id===7698||entry.id===13400))
    .sort((a,b)=>a.entries.length-b.entries.length)[0]?.object;
  const resolvedTemplateSourceId=safeTextTemplate?.id??templateSourceId;
  const written=[],unsupported=[];
  for(const item of selected) {
    if(item.kind==='text') {
      if(typeof item.text!=='string'||!item.text.length) {unsupported.push({kind:item.kind,sourceId:item.sourceId??null,reason:'空文本不写入'});continue;}
      const output=appendOneNoteText(current,{experimentalCandidate:true,parentSourceId,templateSourceId:resolvedTemplateSourceId,text:item.text,position:
        Array.isArray(item.rect)?{x:offsetX+item.rect[0]*scale,y:offsetY+item.rect[1]*scale}:undefined,
        textWidth:Array.isArray(item.rect)?(item.rect[2]-item.rect[0])*scale:undefined});
      bytes=output.bytes; current=importOneNote(bytes,'OneNote 通用对象写入回读');
      written.push({kind:'text',sourceId:item.sourceId??null,targetSourceId:output.edits[0].sourceId});
    } else if(item.kind==='stroke') {
      if(!inkTemplateSourceId) {unsupported.push({kind:item.kind,sourceId:item.sourceId??null,reason:'缺少原生笔迹模板'});continue;}
      const {sourceId,...portableStroke}=item;
      portableStroke.points=item.points.map(([x,y])=>[offsetX+x*scale,offsetY+y*scale]);
      portableStroke.width=item.width*scale;
      try {
        const output=appendOneNoteStrokes(current,{experimentalCandidate:true,parentSourceId,templateSourceId:inkTemplateSourceId,strokes:[portableStroke]});
        bytes=output.bytes; current=importOneNote(bytes,'OneNote 通用对象写入回读');
        written.push({kind:'stroke',sourceId:item.sourceId??null,targetSourceId:output.sourceIds[0]});
      } catch(error) {unsupported.push({kind:item.kind,sourceId:item.sourceId??null,reason:error.message});}
    } else unsupported.push({kind:item.kind,sourceId:item.sourceId??null,reason:'当前 OneNote 原生写入器不支持此对象类型'});
  }
  return {bytes,format:'one',native:true,changed:written.length>0,canWrite:false,verified:false,modelReadbackVerified:written.length>0,
    independentReaderVerified:false,clientVerified:false,experimental:true,method:'experimental-shared-model-objects',
    written,unsupported,coverage:{sourceObjects:selected.length,writtenObjects:written.length,unsupportedObjects:unsupported.length,
      ratio:selected.length?Number((written.length/selected.length).toFixed(4)):1}};
}

export function appendOneNoteText(model,options={}) {
  const output=appendOneNoteTextBatch(model,{...options,texts:[options.text],positions:[options.position],widths:[options.textWidth]});
  return output;
}

export function appendOneNoteTexts(model,{parentSourceId,templateSourceId,texts,experimentalCandidate=false}={}) {
  return appendOneNoteTextBatch(model,{parentSourceId,templateSourceId,texts,experimentalCandidate});
}

// Add generic-model strokes as a single native OneNote ink container. The
// object group and active revision are rebuilt together, then the source object
// graph is reparsed before the candidate is returned to the caller.
export function appendOneNoteStrokes(model,{parentSourceId,templateSourceId,strokes,experimentalCandidate=false}={}){
  if(experimentalCandidate!==true) throw new Error('OneNote 原生新增笔迹仍被 OneNote 客户端拒绝，已暂停写回交付');
  const source=model?.nativeSource;
  if(!source||source.format!=='onenote'||source.kind!=='section'||!(source.bytes instanceof Uint8Array))
    throw Error('OneNote 新增笔迹写回需要原生分区来源');
  if(typeof parentSourceId!=='string'||typeof templateSourceId!=='string'||!Array.isArray(strokes)||
    !strokes.length||!strokes.every(item=>item?.kind==='stroke'))throw Error('OneNote 新增笔迹参数无效');
  if(strokes.some(item=>!Array.isArray(item.points)||item.points.length<1||item.points.length>100000||
    !item.points.every(point=>Array.isArray(point)&&point.length===2&&point.every(Number.isFinite))||
    !Number.isFinite(item.width)||item.width<=0||!/^#[0-9a-f]{6}$/i.test(item.color??'')||
    !Number.isFinite(item.opacity??1)||(item.opacity??1)<0||(item.opacity??1)>1))
    throw Error('OneNote 新增笔迹数据超出支持范围');
  const store=readStore(source.bytes);let space,page,template,sourcePathId;
  for(const candidate of store.spaces.values()){
    const foundPage=candidate.objects.get(parentSourceId),foundTemplate=candidate.objects.get(templateSourceId);
    if(foundPage?.type===0x6000b&&foundTemplate?.type===0x60014){space=candidate;page=foundPage;template=foundTemplate;break;}
  }
  if(!space)throw Error('OneNote 找不到目标页面或 Ink Container 模板');
  if(model.nativeSource.kind!=='section')throw Error('OneNote 笔迹追加暂不支持 onepkg 多分区写回');
  const pageIndex=oneNotePageIndex(store,page.id);
  const pageModel=model.pages?.[pageIndex];
  if(!pageModel)throw Error('OneNote 新增笔迹目标页不在共享模型中');
  const nativeStrokes=strokes.map(item=>{
    const bounds=item.points.reduce((result,[x,y])=>({left:Math.min(result.left,x),top:Math.min(result.top,y),
      right:Math.max(result.right,x),bottom:Math.max(result.bottom,y)}),{left:Infinity,top:Infinity,right:-Infinity,bottom:-Infinity});
    if(bounds.left<0||bounds.top<0||bounds.right>pageModel.size[0]||bounds.bottom>pageModel.size[1])
      throw Error('OneNote 新增笔迹超出目标页面边界');
    if(typeof item.sourceId!=='string'||!item.sourceId.includes('/'))return item;
    const parts=item.sourceId.split('/');
    if(parts.length!==4||parts.slice(0,2).join('/')!==template.id)throw Error('OneNote 笔迹模板与 sourceId 不匹配');
    sourcePathId=parts.slice(2).join('/');
    return {...item,sourcePathId};
  });
  const compactIndex=nextOneNoteCompactIndex(store,space),objectGuid=newOneNoteGuid(),revisionGuid=newOneNoteGuid();
  const candidate=buildOneNoteRevisionVisibilityCandidate({source:source.bytes,spaceId:space.id,pageId:page.id,
    inkTemplateContainerId:template.id,inkStrokes:nativeStrokes,objectGuid,revisionGuid,compactIndex});
  const reopened=importOneNote(candidate.bytes,'OneNote 笔迹写回校验');
  const expected=(model.pages[pageIndex].annotations??[]).filter(item=>item.kind==='stroke').length+strokes.length;
  const actual=(reopened.pages[pageIndex].annotations??[]).filter(item=>item.kind==='stroke').length;
  if(actual!==expected)throw Error('OneNote 新增笔迹写回校验失败：目标页笔迹数未增加');
  const additions=reopened.pages[pageIndex].annotations.filter(item=>item.kind==='stroke').slice(-strokes.length);
  if(additions.length!==strokes.length||!additions.every(item=>item.sourceId?.startsWith(objectGuid+'/')))
    throw Error('OneNote 新增笔迹写回校验失败：对象引用数量不符');
  for(let index=0;index<strokes.length;index++){
    const expectedStroke=strokes[index],actualStroke=additions[index];
    if(expectedStroke.points.length!==actualStroke.points.length||
      expectedStroke.points.some((point,pointIndex)=>point.some((value,axis)=>Math.abs(value-actualStroke.points[pointIndex][axis])>.02)))
      throw Error('OneNote 新增笔迹写回校验失败：坐标超出精度容差');
    if(actualStroke.color!==expectedStroke.color||Math.abs(actualStroke.width-expectedStroke.width)>.02||
      Math.abs(actualStroke.opacity-(expectedStroke.opacity??1))>1/255+.001)
      throw Error('OneNote 新增笔迹写回校验失败：颜色、线宽或透明度不匹配');
  }
  return {bytes:candidate.bytes,format:'one',native:true,changed:true,verified:false,modelReadbackVerified:true,
    independentReaderVerified:false,clientVerified:false,experimental:true,method:'experimental-page-ink-revision',
    canWrite:false,pageSourceId:parentSourceId,strokeCount:additions.length,sourceIds:additions.map(item=>item.sourceId)};
}

// Preserve every native section of an imported .onepkg, including its package
// path and section bytes. This is a byte-exact package rebuild at the section
// level. It deliberately rejects models without the complete package source.
export function exportOneNotePackage(model,{preserveSource=false}={}) {
  if (!preserveSource) throw Error('OneNote 原生笔记本包写回尚未实现，只能显式保留原始分区');
  const source=model?.nativeSource;
  if (!source || source.format!=='onenote' || source.kind!=='package' ||
      !Array.isArray(source.sections) || !source.sections.length ||
      source.sections.some(section => typeof section?.path!=='string' ||
        !(section.bytes instanceof Uint8Array))) {
    throw Error('缺少可逐分区保留的原生 OneNote 笔记本包');
  }
  const entries=source.sections.map(section=>[section.path,new Uint8Array(section.bytes)]);
  return {bytes:zipStore(entries),format:'onepkg',native:true,changed:false,
    sections:source.sections.map(({path,bytes})=>({path,size:bytes.length}))};
}

// Apply the same constrained text edit to each native section of an imported
// package, then rebuild the package with the edited sections in their original
// paths. Pages are sliced using the import manifest's firstPage/pages fields.
export async function exportOneNotePackageInPlace(model,{allowMultipleTextEdits=false,allowShorterText=false}={}) {
  const source=model?.nativeSource;
  if (!source || source.format!=='onenote' || source.kind!=='package' ||
      !Array.isArray(source.sections) || !source.sections.length)
    throw Error('缺少可修订的原生 OneNote 笔记本包');
  const changedSections=[];
  const entries=[];
  for (const section of source.sections) {
    if (!Number.isInteger(section.firstPage) || !Number.isInteger(section.pages) ||
        !(section.bytes instanceof Uint8Array)) throw Error('OneNote 笔记本包分区页码或字节无效');
    const start=section.firstPage-1, end=start+section.pages;
    const originalBytes=new Uint8Array(section.bytes);
    const original=importOneNote(originalBytes,'原始 OneNote 分区');
    const pages=model.pages?.slice(start,end);
    if (!Array.isArray(pages) || pages.length!==original.pages.length)
      throw Error('OneNote 笔记本包页面范围与模型不一致');
    // Package import metadata is normalized at notebook scope. Keep the
    // native section's page fields and substitute only annotation arrays so
    // section-local validation compares like with like.
    const sectionPages=original.pages.map((page,index)=>({...page,annotations:pages[index].annotations}));
    const sectionModel={...model,pages:sectionPages,nativeSource:{format:'onenote',kind:'section',bytes:originalBytes}};
    const textMap=items=>new Map(items.flatMap(page=>page.annotations??[])
      .filter(item=>item.kind==='text'&&item.sourceId).map(item=>[item.sourceId,item.text]));
    const before=textMap(original.pages), after=textMap(pages);
    const changed=before.size!==after.size || [...before].some(([id,text])=>after.get(id)!==text);
    if (!changed) {
      entries.push([section.path,originalBytes]);
      continue;
    }
    const output=exportOneNoteInPlace(sectionModel,{allowSingleTextEdit:true,allowMultipleTextEdits,allowShorterText});
    entries.push([section.path,output.bytes]);
    changedSections.push({path:section.path,edits:output.edits});
  }
  if (!changedSections.length) throw Error('OneNote 笔记本包没有可写回的修改');
  const bytes=zipStore(entries);
  const reopened=await importOneNotePackage(bytes,'OneNote 笔记本包写回校验');
  for (const section of changedSections) for (const edit of section.edits) {
    const found=reopened.pages.flatMap(page=>page.annotations??[])
      .find(item=>item.sourceId===edit.sourceId);
    if (!found || found.text!==edit.to)
      throw Error('OneNote 笔记本包写回校验失败：文本没有按 sourceId 重新读取');
  }
  return {bytes,format:'onepkg',native:true,changed:true,verified:true,changedSections};
}

export async function verifyPreservedOneNotePackage(source,output) {
  const sections=source?.nativeSource?.sections;
  if (!Array.isArray(sections) || !sections.length) throw Error('原生 OneNote 笔记本包来源不完整');
  const files=await unzip(output?.bytes);
  if (files.size!==sections.length) throw Error('原生 OneNote 笔记本包分区数量不一致');
  for (const section of sections) {
    const bytes=files.get(section.path);
    if (!bytes || !bytesEqual(bytes,section.bytes)) {
      throw Error('原生 OneNote 笔记本包分区字节未完整保留：'+section.path);
    }
  }
  return {format:'onenote',package:true,sectionCount:sections.length,
    sectionBytes:sections.reduce((sum,section)=>sum+section.bytes.length,0),
    archiveBytes:output?.bytes instanceof Uint8Array ? output.bytes.length : 0,
    byteExact:true,changed:false};
}

export function verifyPreservedOneNote(source,output) {
  const original=source?.nativeSource?.bytes;
  const bytes=output?.bytes??output;
  if (!bytesEqual(original,bytes)) throw Error('原始 OneNote 分区字节未完整保留');
  return {format:'onenote',byteExact:true,changed:false};
}

function utf16Bytes(value) {
  if (typeof value!=='string' || !value.length) throw Error('OneNote 原地修订文本不能为空');
  const encoded=new Uint8Array(value.length*2);
  for (let i=0;i<value.length;i++) {
    const code=value.charCodeAt(i);
    encoded[i*2]=code&255;
    encoded[i*2+1]=code>>>8;
  }
  return encoded;
}

function findUnique(bytes,needle) {
  const offsets=[];
  outer: for (let at=0;at<=bytes.length-needle.length;at++) {
    for (let i=0;i<needle.length;i++) if (bytes[at+i]!==needle[i]) continue outer;
    offsets.push(at);
    if (offsets.length>1) break;
  }
  if (!offsets.length) throw Error('OneNote 原始分区中找不到待替换文本');
  if (offsets.length>1) throw Error('OneNote 待替换文本在原始分区中出现多次，拒绝不确定修订');
  return offsets[0];
}

function findUtf16Property(bytes,needle) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), number=(cursor,size)=>{
    if(cursor.pos+size>bytes.length) throw Error('OneNote 属性集被截断');
    const value=size===1?view.getUint8(cursor.pos):size===2?view.getUint16(cursor.pos,true):view.getUint32(cursor.pos,true);
    cursor.pos+=size;
    return value;
  };
  const cursor={pos:0},streams=[];
  const stream=()=>{const header=number(cursor,4); const size=(header&0xffffff)*4;
    if(cursor.pos+size>bytes.length) throw Error('OneNote 属性流被截断');
    const result={bytes,view,start:cursor.pos,pos:0,size}; cursor.pos+=size; streams.push(result); return header;};
  const readStream=(s,size)=>{if(s.pos+size>s.size) throw Error('OneNote 属性引用越界');const out=s.pos;s.pos+=size;return out;};
  const skipSet=depth=>{
    if(depth>31) throw Error('OneNote 属性嵌套过深');
    const count=number(cursor,2), keyEnd=cursor.pos+count*4;
    if(keyEnd>bytes.length) throw Error('OneNote 属性键表被截断');
    const keys=[]; while(cursor.pos<keyEnd){const word=number(cursor,4);keys.push([word&0x3ffffff,word>>>26&31,word>>>31]);}
    for(const [key,type] of keys){
      if(key===7202 && type===7){
        const lengthOffset=cursor.pos, length=number(cursor,4);
        if(cursor.pos+length>bytes.length) throw Error('OneNote 文本属性被截断');
        const offset=cursor.pos, value=bytes.subarray(offset,offset+length); cursor.pos+=length;
        if(length===needle.length+2 && value[length-2]===0 && value[length-1]===0 &&
           needle.every((v,i)=>value[i]===v)) return {lengthOffset,offset,length};
        continue;
      }
      if(type===1||type===2) continue;
      if(type>=3&&type<=6){number(cursor,1<<(type-3));continue;}
      if(type===7){const length=number(cursor,4);cursor.pos+=length;continue;}
      if(type>=8&&type<=13){const source=streams[(type-8)>>1];const count=type%2?number(cursor,4):1;readStream(source,count*4);continue;}
      if(type===16||type===17){const count=type===16?number(cursor,4):1;if(type===16&&count) number(cursor,4);for(let i=0;i<count;i++) skipSet(depth+1);continue;}
      throw Error('OneNote 未知属性类型 '+type);
    }
    return null;
  };
  const flags=stream();
  if(!(flags&0x80000000)) stream();
  if(flags&0x40000000) stream();
  return skipSet(0);
}

function expandedTextPayload(payload,property,replacement) {
  const delta=replacement.length-property.length;
  if(delta<=0) throw Error('OneNote 文本载荷没有增长需求');
  const out=new Uint8Array(payload.length+delta);
  out.set(payload.subarray(0,property.offset),0);
  out.set(replacement,property.offset);
  out.set(payload.subarray(property.offset+property.length),property.offset+replacement.length);
  new DataView(out.buffer).setUint32(property.lengthOffset,replacement.length,true);
  return out;
}

export function inspectOneNoteTextEdit(source,from,to,{sourceId}={}) {
  const original=source?.nativeSource?.bytes;
  if (source?.nativeSource?.format!=='onenote' || source.nativeSource.kind!=='section' ||
      !(original instanceof Uint8Array)) throw Error('缺少可分析的原始 OneNote 分区');
  const needle=utf16Bytes(from),replacement=utf16Bytes(to);
  const parsed=readStore(original);
  const object=sourceId && [...parsed.spaces.values()].flatMap(space=>[...space.objects.values()])
    .find(item=>item.id===sourceId);
  if (!object) throw Error('OneNote 找不到指定 sourceId 对象：'+sourceId);
  const property=findUtf16Property(object.payload,needle);
  if (!property) throw Error('OneNote 中找不到指定对象的 7202 文本属性');
  const slack=object.data.size-(property.offset+property.length);
  const fragment=parsed.fileNodeFragments.find(item=>
    object.node.fragmentOffset>=item.offset && object.node.fragmentOffset<item.offset+item.size);
  const fragmentFreeBytes=fragment ? Math.max(0,fragment.size-36-fragment.nodeBytes) : 0;
  return {sourceId,from,to,originalCodeUnits:needle.length/2,targetCodeUnits:replacement.length/2,
    payloadOffset:property.offset,payloadLength:object.payload.length,
    dataOffset:object.data.offset,dataSize:object.data.size,
    availableTailBytes:Math.max(0,slack),
    fileNodeFragmentOffset:fragment?.offset,
    fileNodeFragmentSize:fragment?.size,
    fileNodeFragmentFreeBytes:fragmentFreeBytes,
    requiresNewFileNodeFragment:replacement.length>needle.length+Math.max(0,slack) && fragmentFreeBytes<40,
    canRewriteInPlace:replacement.length<=needle.length+Math.max(0,slack),
    requiresFileChunkRelocation:replacement.length>needle.length+Math.max(0,slack)};
}

// Experimental, layout-preserving revision. It changes only an existing,
// unique UTF-16 value. A longer value is accepted only when the existing
// object payload has enough trailing capacity. No new OneStore object or
// property-set index is created, so callers must still reparse the result.
export function reviseOneNoteText(source,from,to,{sourceId,allowShorterText=false,allowGrowth=false}={}) {
  const original=source?.nativeSource?.bytes;
  if (source?.nativeSource?.format!=='onenote' || source.nativeSource.kind!=='section' ||
      !(original instanceof Uint8Array)) throw Error('缺少可修订的原始 OneNote 分区');
  const needle=utf16Bytes(from),replacement=utf16Bytes(to);
  if (needle.length!==replacement.length && !(allowShorterText && replacement.length<needle.length) &&
      !(allowGrowth && replacement.length>needle.length))
    throw Error('OneNote 原地修订必须保持 UTF-16 长度不变，或显式允许缩短文本');
  let targetBytes=original,targetBase=0;
  if (!sourceId) {
    const matches=(source.pages??[]).flatMap(page=>page.annotations??[])
      .filter(item=>item.kind==='text' && item.text===from && item.sourceId)
      .map(item=>item.sourceId);
    if (matches.length===1) sourceId=matches[0];
    else if (matches.length>1) throw Error('OneNote 待替换文本对应多个编辑对象，请提供 sourceId');
  }
  if (sourceId) {
    const parsed=readStore(original);
    const object=[...parsed.spaces.values()].flatMap(space=>[...space.objects.values()])
      .find(item=>item.id===sourceId);
    if (!object) throw Error('OneNote 找不到指定 sourceId 对象：'+sourceId);
    targetBytes=object.payload;
    targetBase=object.data.offset;
  }
  const property=(allowShorterText || replacement.length>needle.length)
    ? findUtf16Property(targetBytes,needle) : null;
  if ((allowShorterText || replacement.length>needle.length) && !property)
    throw Error('OneNote 中找不到可安全修改的文本属性');
  if (property && replacement.length>needle.length) {
    const slack=targetBytes.length-(property.offset+property.length);
    if (replacement.length-needle.length>slack) {
      if (!allowGrowth) throw Error('OneNote 原地对象容量不足，文本增长需要迁移文件块');
      throw Error('OneNote 变长文本需要重建文件节点和扩展引用格式，当前分区不能安全追加');
    }
  }
  const offset=property?.offset??findUnique(targetBytes,needle),bytes=new Uint8Array(original);
  const absolute=targetBase+offset;
  bytes.set(replacement,absolute);
  if(property) {
    bytes.fill(0,absolute+replacement.length,absolute+property.length);
    new DataView(bytes.buffer).setUint32(targetBase+property.lengthOffset,replacement.length+2,true);
  }
  return {bytes,format:'one',native:true,changed:true,
    method:property?'in-place-utf16-shorter':'in-place-utf16',
    offset:absolute,sourceId,sourceText:from,targetText:to};
}
