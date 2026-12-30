import {nativePaths} from './freenotes.js';
// Experimental hinote_1.0.5 writer. Use one PDF for backgrounds, then
// native page elements and finally a PENCILENGINE layer in drawing order.
import {crc32,jsonBytes,zipCompact} from './archive.js';
import {writePdfInkWidths} from './pdf-ink-widths.js';
import {makePdfWithLinkReport} from './pdf.js';
import {styledSpans,displayPaths,mayOverlap,paintBounds} from './model.js';
import {imageSize} from './image-size.js';
import {hiNotePenWidths} from './hinote.js';
import {hasCharacterHighlight} from './text-render.js';

const id=()=>crypto.randomUUID().replaceAll('-','');
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
const gzip=async obj=>new Uint8Array(await new Response(new Blob([jsonBytes(obj)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

const penNames={1:'pressure-pen',2:'ballpoint',3:'fine-pen',5:'marker',11:'pencil'};
function penCode(ink,sourceFormat) {
  if (sourceFormat==='starnote' && (ink.behindContent || ink.sourceType===15)) return 5;
  const variable=ink.widthFactors?.some(value=>value!==1);
  const original=ink.hinotePenCode;
  if (sourceFormat==='hinote' && original!==4 && hiNotePenWidths.has(original) &&
      (!variable || original===1 || original===3)) return original;
  if (ink.brush==='fine-pen') return 3;
  if (ink.brush==='pencil' && !variable) return 11;
  if (variable) return 1;
  return ink.opacity<.99 ? 5 : 2;
}

const hasTextAlignment=item=>item.kind==='text' && item.align && item.align!=='left';
const hasExplicitFont=item=>item.kind==='text' && (item.fontKey || item.runs?.some(run=>run.fontKey));
function canWriteText(item,rich=false) {
  // A StarNote recognition box bounds the painted glyph, not a Huawei text frame.
  if ((item.sourceType===48 || item.starFixedText) && typeof OffscreenCanvas!=='undefined') return false;
  return item.kind==='text' && item.text && item.fontSize>0 && !item.backgroundColor && !hasCharacterHighlight(item) &&
    (rich || (!item.runs?.length && !item.bold && !item.italic && !item.underline &&
    !item.strikethrough)) && !hasTextAlignment(item) && (item.opacity??1)===1;
}

// Some Huawei renderers stamp the individual samples. Keep adjacent stamps
// overlapping within each freehand stroke, including at pressure transitions.
function sampleHandwriting(ink, originalWidths, budget) {
  const {points,width,widthFactors}=ink;
  const steps=new Uint32Array(points.length);
  let count=points.length;
  for (let i=1;i<points.length;i++) {
    const [x,y]=points[i-1], [u,v]=points[i];
    const diameter=width*Math.min(widthFactors?.[i-1]??1,widthFactors?.[i]??1);
    const n=Math.max(1,Math.ceil(Math.hypot(u-x,v-y)/Math.max(.05,.65*diameter)));
    count+=n-1;
    if (count>100000 || count-points.length>budget.extra) return {ink,originalWidths};
    steps[i]=n;
  }
  if (count===points.length) return {ink,originalWidths};
  budget.extra-=count-points.length;
  const dense=[points[0]], factors=[widthFactors?.[0]??1];
  const denseOriginalWidths=originalWidths && [originalWidths[0]];
  for (let i=1;i<points.length;i++) {
    const [x,y]=points[i-1], [u,v]=points[i];
    const a=widthFactors?.[i-1]??1, b=widthFactors?.[i]??1;
    for (let j=1;j<steps[i];j++) {
      const t=j/steps[i];
      dense.push([x+(u-x)*t,y+(v-y)*t]);
      factors.push(a+(b-a)*t);
      if (denseOriginalWidths) {
        const from=originalWidths[i-1], to=originalWidths[i];
        denseOriginalWidths.push(from+(to-from)*t);
      }
    }
    dense.push(points[i]);
    factors.push(b);
    if (denseOriginalWidths) denseOriginalWidths.push(originalWidths[i]);
  }
  return {ink:{...ink,points:dense,widthFactors:factors},originalWidths:denseOriginalWidths};
}

function pencil(paths,width,now,pdfInkWidths) {
  const scale=1000/width;
  const length=paths.reduce((n,{ink})=>n+184+36*ink.points.length,176);
  if(length>256*1024**2) throw Error('华为笔迹文件过大');
  const bytes=new Uint8Array(length), d=new DataView(bytes.buffer);
  const u=(i,n)=>d.setUint32(i,n), f=(i,n)=>d.setFloat32(i,n);
  const uid=i=>bytes.set(id().match(/../g).map(x=>parseInt(x,16)),i);
  bytes.set(new TextEncoder().encode('PENCILENGINE'));
  u(12,76);u(16,65537);u(24,1);
  u(76,48);u(80,2);u(84,65536);u(88,length-124);uid(92);
  u(108,12);u(112,paths.length);u(116,length-164);u(120,1);u(128,1000);u(132,1000);
  let p=136;
  for(const {ink,targetObjectId,pen,originalWidths} of paths) {
    const start=p;
    const n=ink.points.length, size=n*36;
    const widthFactor=hiNotePenWidths.get(pen);
    const encodedWidth=Math.fround(ink.width*scale/widthFactor);
    u(p,48);u(p+8,65538);u(p+12,136+size);
    bytes.set(targetObjectId.match(/../g).map(x=>parseInt(x,16)),p+16);
    u(p+32,68);u(p+36,48);u(p+40,116);u(p+44,size+20);
    d.setBigUint64(p+48,BigInt(now));f(p+60,n-1);u(p+64,pen===5?0x01010000:0x01000000);u(p+68,0xffffffff);
    d.setBigUint64(p+72,BigInt(now));d.setBigUint64(p+80,BigInt(now+8*(n-1)));
    u(p+116,pen);
    for(let j=0;j<3;j++) f(p+132-4*j,parseInt(ink.color.slice(1+j*2,3+j*2),16)/255);
    f(p+136,ink.opacity??1);f(p+140,1);f(p+144,encodedWidth);
    u(p+168,n);u(p+172,36);
    p+=184;
    for(let j=0;j<n;j++,p+=36) {
      f(p,ink.points[j][0]*scale);f(p+4,ink.points[j][1]*scale);u(p+8,8*j);
      f(p+12,ink.widthFactors?.[j]??1);f(p+20,.8);
      u(p+28,j===0?4:j===n-1?5:6);
      f(p+32,j); // Native v65538 uses a float sample index ending at the header's n-1.
    }
    if (originalWidths) pdfInkWidths.add(targetObjectId,{record:crc32(bytes.subarray(start,p)),
      scale:width/1000,widths:originalWidths});
  }
  u(p,40);u(p+4,3);u(p+8,65536);uid(p+16);
  return bytes;
}

function layerBounds(item, paths=displayPaths(item)) {
  if (item.shadow) return [null];
  return paths.map(path=>{
    const widthFactor=path.widthFactors?.reduce((max,value)=>Math.max(max,value),1) ?? 1;
    return paintBounds(widthFactor===1 ? path : {...path,width:path.width*widthFactor});
  });
}

// A background cannot cover an editable stroke. Flatten only the objects
// needed to preserve stacking when a page interleaves pictures and ink.
function layers(page,editable,star=false,preserveFontAppearance=false) {
  // A native Huawei pen always paints over page elements. Separate the underlay
  // before overlap checks so it never forces ordinary handwriting into the PDF.
  const under=page.annotations.filter(a=>a.kind==='stroke' && a.behindContent);
  if (under.length) {
    const rest=layers({...page,annotations:page.annotations.filter(a=>a.kind!=='stroke' || !a.behindContent)},
      editable,star,preserveFontAppearance);
    const native=[], flat=[];
    // Native markers paint above both the PDF and page elements. Retain
    // their original position below overlapping objects in those layers.
    const above=editable && star ? rest.background.annotations.concat(rest.elements).flatMap(item=>layerBounds(item)) : [];
    let comparisons=0;
    for (const source of under.slice().reverse()) {
      const bounds=layerBounds(source);
      if (editable && star && source.line==='solid' && !source.airbrush && !source.blend &&
          !source.parallelSpacing && source.displayWidth===undefined && !source.sourceHighlighter &&
          source.opacity>0 && source.opacity<1 && !bounds.some(bound=>above.some(box=>++comparisons>100000 || mayOverlap(bound,box)))) {
        native.push({ink:source,source});
      } else {
        flat.push(source);
        above.push(...bounds);
      }
    }
    rest.paths=native.reverse().concat(rest.paths);
    rest.strokeCount+=native.length;
    rest.background.annotations=flat.reverse().concat(rest.background.annotations);
    return rest;
  }
  const annotations=[],elements=[],paths=[],orderFallback=new Set();
  const plan=[];
  for(const e of page.annotations) {
    let pieces;
    if (e.kind==='stroke' && e.opacity!==0 && !e.airbrush &&
        (!e.blend || (editable && e.highlighter)) && (editable || e.line==='solid')) {
      pieces=editable ? nativePaths(e)?.flatMap(displayPaths) : displayPaths(e);
    }
    const nativeInk=pieces?.length && pieces.every(p=>p.points.length && p.points.length<=100000);
    const nativeElement=(e.kind==='image' && e.bytes && imageSize(e.bytes) && (e.opacity??1)===1) ||
       (!(preserveFontAppearance && hasExplicitFont(e)) && canWriteText(e,editable && !!e.richText) && (editable || !e.rotation));
    plan.push({item:e,pieces,layer:nativeInk?2:nativeElement?1:0});
  }
  // Moving an earlier object to the PDF can affect objects below it too.
  const later=[[],[]];
  let comparisons=0, flattenedForOrder=0;
  for (let i=plan.length-1;i>=0;i--) {
    const entry=plan[i], {item,layer}=entry;
    const bounds=layerBounds(item,entry.pieces);
    if (layer && later.slice(0,layer).some(group=>bounds.some(bound=>group.some(box=>
      ++comparisons>100000 || mayOverlap(bound,box))))) {
      entry.layer=0;
      orderFallback.add(item);
      flattenedForOrder++;
    }
    if (entry.layer<2) {
      for (const bound of entry.layer===0 && layer!==0 ? layerBounds(item) : bounds) later[entry.layer].push(bound);
    }
  }
  let strokeCount=0;
  for (const {item,layer,pieces} of plan) {
    if (layer===0) annotations.push(item);
    else if (layer===1) elements.push(item);
    else {
      for (const ink of pieces) paths.push({ink,source:item});
      strokeCount++;
    }
  }
  return {background:{...page,annotations},elements,paths,strokeCount,flattenedForOrder,orderFallback};
}

export async function exportHiNote(model,{thumbnails,editableHiNote=model.sourceFormat==='onenote'}={}) {
  const preserveFontAppearance=model.sourceFormat==='marginpkg' && !editableHiNote;
  const pages=model.pageOrder.map(n=>layers(model.pages[n-1],editableHiNote,model.sourceFormat==='starnote',preserveFontAppearance));
  const backgrounds=model.pages.slice();
  for (const [index,sourcePage] of model.pageOrder.entries()) backgrounds[sourcePage-1]=pages[index].background;
  // The PDF renderer checks order and geometry after native objects are separated.
  const {bytes:pdf,omittedLinks,omittedPageLinks,omittedLinkDetails,omittedPdfOutlines,warnings}=await makePdfWithLinkReport(
    {...model,pages:backgrounds},model.pageOrder,{preserveOutlines:true});
  const now=Date.now(), notesId=id(), files=[], customMdContents=[];
  const pdfInkWidths=writePdfInkWidths((path,bytes)=>files.push([path,bytes]));
  const base={createTime:now,modifiedTime:now,cloudSyncState:1,isDelete:0,playbackProgress:0};
  async function asset(list,folder,name,bytes) {
    const digest=await hash(bytes);
    list.push({name,hash:digest});
    files.push(['files/'+name,bytes]);
    customMdContents.push({fileMdStr:digest,fileNameMdStr:await hash(new TextEncoder().encode(name))});
    return '/data/data/com.huawei.hinote/files/'+folder+'/'+name;
  }
  const fileList=[];
  const pdfName=id()+'_pdf.pdf';
  const attachment={...base,attachType:3,id:id(),notesId,data1:'{"synDataTpye":"memonote"}',
    filePath:await asset(fileList,'importfiles',pdfName,pdf)};
  const common={background:'base1',pageColor:-1,pageOrientation:0,cloudSyncState:1,createTime:now,modifiedTime:now};
  const ratio=([w,h])=>w/h;
  const customNoteContent={...common,id:notesId,noteTitle:model.name,extendFields:'hinote_1.0.5',noteType:100,
    pageRatio:ratio(pages[0].background.size),attachment:[attachment],outLineAttachment:[],recordItemEntities:[],
    deleteTag:0,deleteTime:0,hasCover:0,isFavorite:0,isTop:0,noteIcon:'explore_3',data1:'{"originDeviceType":"tablet","isContentCover":"0"}'};
  files.push([notesId+'.jhinote',await gzip({customNoteContent,fileList})]);
  let nativeText=0,nativeImages=0,nativeStrokes=0,fontSubstitutions=0;
  const objectEncoding=[], brushChanges=[];
  const pathPlans=new Map();
  const originalPoints=pages.reduce((n,page)=>page.paths.reduce((sum,p)=>sum+p.ink.points.length,n),0);
  const budget={extra:Math.max(0,4000000-originalPoints)};
  for(const [i,{background,paths,elements,strokeCount,orderFallback}] of pages.entries()) {
    const sourcePage=model.pageOrder[i];
    const traces=new Map();
    for (const [index,item] of model.pages[sourcePage-1].annotations.entries()) {
      const trace={page:i+1,sourcePage,modelObject:index+1,sourceObjectId:item.sourceId,
        modelKind:item.kind,method:'pdf-background',targetObjects:[],appVerification:'not-tested'};
      if (item.kind==='stroke' && item.behindContent) trace.reason='底层荧光笔绘入底图，避免遮住正文';
      else if (item.kind==='image' && (item.opacity??1)!==1) trace.reason='华为笔记原生图片元素无法保留透明度，已合入 PDF 底图';
      else if (hasCharacterHighlight(item)) trace.reason='华为笔记原生文本无法保留字符高亮，已合入 PDF 底图';
      else if (preserveFontAppearance && hasExplicitFont(item)) trace.reason='华为笔记原生文本无法保留源字体，已将文字外观绘入 PDF 底图';
      else if (item.starFixedText && !canWriteText(item)) trace.reason='按原文字框绘入底图，避免换行溢出';
      else if (item.sourceType===48 && item.kind==='text' && !canWriteText(item)) trace.reason='识别单字按原位置绘入底图，避免文字框裁切';
      else if (item.airbrush) trace.reason='PDF 底图保留喷枪渐变';
      else if (item.blend) trace.reason='PDF 底图保留笔迹混合模式';
      else if (orderFallback?.has(item)) trace.reason='保留遮挡顺序';
      else if (hasTextAlignment(item)) trace.reason='华为原生文本未支持源对齐方式，使用 PDF 底图';
      objectEncoding.push(trace);
      traces.set(item,trace);
    }
    const register=(item,kind,targetObjectId)=>{
      const trace=traces.get(item);
      trace.method='native-layer';
      const target={page:i+1,kind,targetObjectId};
      trace.targetObjects.push(target);
      return target;
    };
    const notePageId=id(), [w,h]=background.size, list=[];
    const page={...common,notesId,id:notePageId,pageNumber:i+1,lastPageTag:Number(i===pages.length-1),
      pageRatio:w/h,pageType:1,bkgAttachmentId:attachment.id,bkgAttachmentIndex:i,
      pageBookMarks:[],attachment:[],pageElement:[]};
    if(paths.length) {
      const records=paths.map(({ink,source})=>{
        const targetObjectId=id();
        const pen=penCode(ink,model.sourceFormat), brush=penNames[pen]??('hinote-pen-'+pen);
        Object.assign(register(source,'stroke',targetObjectId),{brush,penCode:pen});
        if (source.behindContent && pen===5) {
          traces.get(source).reason='以原生荧光笔先于普通笔迹写入，可能覆盖文字和图片';
          if (ink.widthFactors?.some(f=>f!==1)) traces.get(source).approximate=true;
        }
        const sourcePen=model.sourceFormat==='hinote'?source.hinotePenCode:undefined;
        const sourceBrush=source.brush??(sourcePen===undefined?undefined:penNames[sourcePen]??('hinote-pen-'+sourcePen));
        if (sourceBrush && (sourcePen===undefined?sourceBrush!==brush:sourcePen!==pen)) {
          brushChanges.push({page:i+1,object:traces.get(source).modelObject,sourceObjectId:source.sourceId,
            targetObjectId,from:sourceBrush,to:brush,penCode:pen});
        }
        const sourceWidths=source.originalPdfInkWidths;
        const keepWidths=source.kind==='stroke' && source.line==='solid' && ink.points===source.points &&
          sourceWidths?.length===ink.points.length;
        let originalWidths=keepWidths ? sourceWidths : undefined;
        if (model.sourceFormat==='starnote' && [2,5,15,46,47,49].includes(source.sourceType) && source.line==='solid') {
          ({ink,originalWidths}=sampleHandwriting(ink,originalWidths,budget));
        }
        if (ink.points.length!==source.points.length) {
          const samples=new Float64Array(ink.points.length*3);
          const dynamic=pen===1 || pen===3;
          for (const [index,[x,y]] of ink.points.entries()) {
            samples.set([x,y,ink.width*(dynamic ? Math.max(0,Math.min(1,ink.widthFactors?.[index]??1)) : 1)],index*3);
          }
          pathPlans.set(targetObjectId,{samples});
        }
        return {ink,targetObjectId,pen,originalWidths};
      });
      page.attachment.push({...base,id:id(),notesId,notePageId,attachType:0,data1:'{"synDataTpye":"memopage"}',
        filePath:await asset(list,'hwFile',notePageId+'_'+now+'.bin',pencil(records,w,now,pdfInkWidths))});
      nativeStrokes+=strokeCount;
    }
    for(const e of elements) {
      const [x,y,r,b]=e.rect, text=e.kind==='text';
      const pad=text ? Math.min(.03*w,(r-x)/2,(b-y)/2) : 0;
      const obj={...base,id:crypto.randomUUID(),notePageId,elementType:text?0:1,scale:1,
        positionX:(x-pad)/w,positionY:(y-pad)/h,positionZ:page.pageElement.length,
        width:(r-x+2*pad)/w,height:(b-y+2*pad)/h,angle:(e.rotation??0)*Math.PI/180,
        data1:JSON.stringify({sourceDpi:text?'400':'0',type:'0',stretchSplits:'null',
          notedeskTextPadding:text?pad/w:undefined})};
      if(text) {
        obj.contentText=e.text;
        const spans=[];
        for(const [text,style] of styledSpans(e)) {
          let value=text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br/>');
          const color=/^#[a-f0-9]{6}$/i.test(style.color)?style.color.slice(1):'000000';
          for(const [key,tag] of Object.entries({bold:'b',italic:'i',underline:'u',strikethrough:'s'})) {
            if(style[key]) value='<'+tag+'>'+value+'</'+tag+'>';
          }
          spans.push('<hw_font size="'+style.fontSize/(.0255*w)+'"><font color="#ff'+color+'">'+value+'</font></hw_font>');
        }
        obj.html='<note><element type="TEXT">'+spans.join('')+'</element></note>';
        nativeText++;
      } else {
        obj.filePath=await asset(list,'image',id()+(e.bytes[0]===137?'.png':'.jpg'),e.bytes);
        nativeImages++;
      }
      page.pageElement.push(obj);
      register(e,e.kind,obj.id);
      if (text) {
        const trace=traces.get(e);
        trace.approximate=true;
        trace.reason='使用华为笔记默认字体和文本框排版';
        if (e.fontKey) {
          trace.fontSubstitution={from:e.fontKey,to:'target-default'};
          fontSubstitutions++;
        }
      }
    }
    if(thumbnails?.[i]) page.thumbnail=await asset(list,'thumbnail',notePageId+'_'+now+'.jpg',thumbnails[i]);
    files.push(['pages/'+notePageId+'.jhinote',await gzip({customNotePageContent:page,fileList:list})]);
  }
  files.push(['custom_md.jhinote',await gzip({customMdContents})]);
  pdfInkWidths.flush();
  const editableMarkers=pages.reduce((n,p)=>n+p.paths.filter(a=>a.source.behindContent).length,0);
  const underCount=pages.reduce((n,p)=>n+p.background.annotations.filter(a=>a.kind==='stroke' && a.behindContent).length,0);
  const fixedCount=pages.reduce((n,p)=>n+p.background.annotations.filter(a=>a.starFixedText).length,0);
  const glyphCount=pages.reduce((n,p)=>n+p.background.annotations.filter(a=>a.kind==='text' && a.sourceType===48).length,0);
  const airbrushCount=pages.reduce((count,page)=>count+page.background.annotations.filter(item=>item.airbrush).length,0);
  const orderCount=pages.reduce((count,page)=>count+(page.flattenedForOrder??0),0);
  const method=pdf===model.originalPdf ? 'original-bytes' : 'rebuilt';
  const pdfBackgrounds=pages.map(({background},index)=>({
    page:index+1,resource:'files/'+pdfName,resourcePage:index+1,method,
    flattenedObjects:background.annotations.length,
  }));
  return {pdfInkWidthPlans:pdfInkWidths.widthPlans,
    bytes:await zipCompact(files),pdfBackgrounds,pdfResources:new Map([['files/'+pdfName,pdf]]),pdfBackgroundPages:pdfBackgrounds.length,nativeText,nativeImages,nativeStrokes,objectEncoding,brushChanges,pathPlans,omittedLinks,omittedPageLinks,omittedLinkDetails,omittedPdfOutlines,
    fontSubstitutions,approximateObjects:objectEncoding.filter(t=>t.approximate).length,flattenedObjects:pages.reduce((n,p)=>n+p.background.annotations.length,0),
    warnings:[...warnings,...(editableHiNote?['手写位于文字与图片上方，虚线拆分为短笔画']:[]),
      ...(editableMarkers?[editableMarkers+' 条底层荧光笔以华为原生笔画写入，宽度可能变化，可能覆盖文字和图片']:[]),
      ...(underCount?[underCount+' 条底层荧光笔已绘入底图，不能单独擦除']:[]),
      ...(fixedCount?[fixedCount+' 个特殊文字框已绘入底图，不能单独编辑']:[]),
      ...(glyphCount?[glyphCount+' 个手写识别文字已绘入底图，不能单独编辑']:[]),
      ...(airbrushCount?[airbrushCount+' 条喷枪笔迹以 PDF 底图保留渐变外观']:[]),
      ...(orderCount?[orderCount+' 个可写入原生层的对象合入 PDF 底图以保留遮挡顺序']:[]),
      ...(!thumbnails?['未生成华为页面缩略图']:[]),'实验格式，尚未在华为设备验证。特殊笔刷、文字与层次可能变化，请保留原件']};
}
