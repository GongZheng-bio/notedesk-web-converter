import {tapePaths} from './starnote-ink.js';
import {crc32} from './archive.js';
import {jpeg2000Size} from './image-size.js';
import {dashRuns,dashStyle,displayPaths,objectFailure} from './model.js';
import {canvasTextFont,drawRichText} from './text-render.js';
import {drawEllipsePath,moveTo,lineTo,stroke as strokePath,setLineCap,setLineJoin,LineJoinStyle,clip,endPath,rectangle,closePath,fillAndStroke,setFillingColor,setStrokingColor,setLineWidth,setGraphicsState,PDFContentStream} from './vendor/pdf-lib.mjs';
import {PDFDocument, PDFPage, PDFObjectCopier, PDFName, PDFDict, PDFArray, PDFString, PDFHexString, PDFNumber, PDFNull, PDFOperator, PDFRawStream, PDFRef, rgb, LineCapStyle, degrees, StandardFonts, decodePDFRawStream, BlendMode, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject} from './vendor/pdf-lib.mjs';

// The page's resources and the catalog must reference the same layer objects.
// Use a fresh copier for each page so repeated pages still have independent
// annotations, scaling and resources.
export async function copyPdfPageWithLayers(pdf, source, index, layersBySource = new Map()) {
  const key=PDFName.of('OCProperties');
  const properties=source.catalog.lookupMaybe(key,PDFDict);
  if (!properties) return (await pdf.copyPages(source,[index]))[0];
  if (!layersBySource.has(source)) {
    const copier=PDFObjectCopier.for(source.context,pdf.context);
    const copied=copier.copy(properties);
    const defaults=PDFName.of('D'), groups=PDFName.of('OCGs');
    const existing=pdf.catalog.lookupMaybe(key,PDFDict);
    if (!existing) pdf.catalog.set(key,copied);
    else {
      // A combined document has a single default configuration. Merge simple
      // configurations and reject settings that need document-specific context.
      const on=PDFName.of('ON'), off=PDFName.of('OFF'), base=PDFName.of('BaseState');
      const order=PDFName.of('Order'), locked=PDFName.of('Locked'), radios=PDFName.of('RBGroups');
      const values=(dict,name)=>dict.lookupMaybe(name,PDFArray)?.asArray()??[];
      const allowed=new Set([on,off,base,order,locked,radios,PDFName.of('Name'),PDFName.of('Creator')]);
      const configs=[existing,copied].map(props=>{
        const config=props.lookupMaybe(defaults,PDFDict);
        const baseState=config?.lookupMaybe(base,PDFName);
        if (!config || config.keys().some(name=>!allowed.has(name)) ||
            values(props,PDFName.of('Configs')).length ||
            (baseState && baseState!==on && baseState!==off)) {
          throw Error('合并多份 PDF 时无法可靠保留各自的图层配置');
        }
        const all=values(props,groups);
        const hidden=baseState===off ? all.filter(ref=>!values(config,on).includes(ref)) : values(config,off);
        return {config,all,hidden};
      });
      existing.set(groups,pdf.context.obj(configs.flatMap(item=>item.all)));
      const config=pdf.context.obj({BaseState:'ON',OFF:configs.flatMap(item=>item.hidden)});
      for (const field of [order,locked,radios]) {
        const entries=configs.flatMap(item=>values(item.config,field));
        if (entries.length) config.set(field,pdf.context.obj(entries));
      }
      existing.set(defaults,config);
    }
    const layerRefs=properties.lookupMaybe(groups,PDFArray)?.asArray()??[];
    layersBySource.set(source,new Map(layerRefs.map(ref=>[ref,copier.copy(ref)])));
  }
  await source.flush();
  const copier=PDFObjectCopier.for(source.context,pdf.context);
  for (const [ref,copy] of layersBySource.get(source)) copier.traversedObjects.set(ref,copy);
  const node=copier.copy(source.getPage(index).node);
  return PDFPage.of(node,pdf.context.register(node),pdf);
}

export function sameBytes(a,b) {
  return a.length===b.length && a.every((byte,i)=>byte===b[i]);
}

// Catch metadata-only re-saves that keep the same indirect objects and stream data.
// Ignore the trailer's Info dictionary and serialization details such as xref tables.
export function samePdfApartFromInfo(a,b) {
  const left=a.context, right=b.context;
  if (String(left.trailerInfo.Root)!==String(right.trailerInfo.Root)) return false;
  const objects=context=>context.enumerateIndirectObjects().filter(([ref])=>ref!==context.trailerInfo.Info);
  const leftObjects=objects(left), rightObjects=objects(right);
  if (leftObjects.length!==rightObjects.length) return false;
  return leftObjects.every(([ref,value],i)=>{
    const [otherRef,other]=rightObjects[i];
    if (String(ref)!==String(otherRef)) return false;
    if (value instanceof PDFRawStream || other instanceof PDFRawStream) {
      return value instanceof PDFRawStream && other instanceof PDFRawStream &&
        String(value.dict)===String(other.dict) && sameBytes(value.getContents(),other.getContents());
    }
    return String(value)===String(other);
  });
}

// Goodnotes notebook coordinates are 11/6 of the native PDF paper size.
export function matchesGoodNotesAppearanceSize(notebookSize, pdfSize) {
  return [1,11/6].some(scale=>pdfSize.every((value,axis)=>
    Math.abs(value*scale-notebookSize[axis])<=0.5));
}

// Some notebook formats store paper in their own coordinate units. Compare
// the paper at the reference size as well as in its original PDF units.
const samePageSize=(a,b)=>a.every((value,axis)=>Math.abs(value-b[axis])<1e-7);

async function normalizeNotebookPaper(page,referenceSize) {
  const paper=page.paper;
  const paperSize=pageSize(paper.pdf.getPage(paper.index));
  const scale=6/11;
  const scaledNotebook=samePageSize(page.size.map(value=>value*scale),referenceSize);
  if (!scaledNotebook && samePageSize(paperSize,referenceSize)) return null;
  const normalized=await readPdf(await makePdf({pages:[{
    size:scaledNotebook ? page.size : referenceSize,paper,annotations:[],edits:[],
  }]},[1],scaledNotebook ? scale : 1));
  return {pdf:normalized,index:0};
}

export async function sameNotebookPaper(page,right,rightIndex,options) {
  if (!page.paper) return false;
  if (await samePdfPage(page.paper,right,rightIndex,options)) return true;
  const normalized=await normalizeNotebookPaper(page,pageSize(right.getPage(rightIndex)));
  return normalized ? samePdfPage(normalized,right,rightIndex,options) : false;
}

export function createCompanionPaperOrderCheck(pdf,pageCount,paperAt) {
  const bySize=new Map();
  const geometry=new Map();
  // Compare the paper independently of annotations added by the notebook.
  const options={ignoreAnnotations:true};
  const encoder=new TextEncoder();
  // Use a compact lookup key, then confirm candidates with the full comparison.
  // Hash collisions only cause extra comparisons and cannot reject a page.
  const key=isolated=>{
    let checksum=0;
    for (const [ref,value] of isolated.context.enumerateIndirectObjects()) {
      if (ref===isolated.context.trailerInfo.Info) continue;
      const stream=value instanceof PDFRawStream;
      checksum=crc32(encoder.encode(String(ref)+' '+String(stream ? value.dict : value)),checksum);
      if (stream) checksum=crc32(value.getContents(),checksum);
    }
    return checksum;
  };
  return async index=>{
    const size=pageSize(pdf.getPage(index)), sizeKey=size.join(',');
    if (!bySize.has(sizeKey)) {
      const papers=new Map();
      const contentCounts=new Set();
      const register=(isolated,page,index,normalized)=>{
        const signature=key(isolated);
        if (!papers.has(signature)) papers.set(signature,[]);
        papers.get(signature).push({page,index,normalized});
        const contents=isolated.getPage(0).node.Contents();
        contentCounts.add(contents instanceof PDFArray ? contents.size() : contents ? 1 : 0);
      };
      for (let i=0;i<pageCount;i++) {
        const page=paperAt(i), paper=page?.paper;
        if (!paper?.pdf) continue;
        try {
          if (!geometry.has(i)) {
            const source=paper.pdf.getPage(paper.index);
            geometry.set(i,isBlankPdfContent(source) ? null : pageSize(source));
          }
          const originalSize=geometry.get(i);
          if (!originalSize) continue;
          if (samePageSize(originalSize,size)) {
            register(await isolatePdfPage(paper.pdf,paper.index,options),page,i,false);
          }
          if (samePageSize(page.size,size) || samePageSize(page.size.map(value=>value*(6/11)),size)) {
            const normalized=await normalizeNotebookPaper(page,size);
            if (!normalized) continue;
            register(await isolatePdfPage(normalized.pdf,normalized.index,options),page,i,true);
          }
        } catch {
          // Uncomparable source paper is not evidence of a swap.
        }
      }
      bySize.set(sizeKey,{papers,contentCounts});
    }
    const {papers,contentCounts}=bySize.get(sizeKey);
    if (!papers.size) return 'no-comparable-background';
    const companion=await isolatePdfPage(pdf,index,options);
    const node=companion.getPage(0).node;
    const contents=node.Contents();
    const references=contents instanceof PDFArray ? contents.asArray() : [];
    const findPages=async variant=>{
      const matched=new Set();
      for (const candidate of papers.get(key(variant))??[]) {
        const paper=candidate.normalized ? await normalizeNotebookPaper(candidate.page,size) : candidate.page.paper;
        if (samePdfApartFromInfo(await isolatePdfPage(paper.pdf,paper.index,options),variant)) matched.add(candidate.index);
      }
      return matched;
    };
    const matched=await findPages(companion);
    // Some exports append flattened ink in new content streams. Only use a
    // prefix if the full page did not already match an original background.
    if (!matched.size) {
      for (const count of new Set([references.length-1,...contentCounts])) {
        if (count<=0 || count>=references.length) continue;
        node.set(PDFName.of('Contents'),companion.context.obj(references.slice(0,count)));
        try {
          for (const match of await findPages(await isolatePdfPage(companion,0,options))) matched.add(match);
        } finally { node.set(PDFName.of('Contents'),contents); }
      }
    }
    // A shared background cannot establish that the page was swapped.
    if (matched.size && !matched.has(index)) {
      const otherPage=matched.values().next().value+1;
      throw Error('提供的 PDF 对应页与原笔记第 '+otherPage+' 页的底图相同，请核对页序');
    }
    if (!matched.size) return 'background-unmatched';
    return matched.size===1 ? 'unique-background-match' : 'shared-background-match';
  };
}

async function isolatePdfPage(source,index,{ignoreLinkAnnotations=false,ignoreFileAttachments=false,ignoreAnnotations=false}={}) {
  let pdf = await PDFDocument.create();
  let page = await copyPdfPageWithLayers(pdf,source,index,new Map());
  const name=PDFName.of;
  const annotations=page.node.Annots()?.asArray()??[];
  const visible=annotations.filter(ref=>{
    if (ignoreAnnotations) return false;
    const annotation=pdf.context.lookupMaybe(ref,PDFDict);
    if (!annotation) return true;
    const flags=annotation.lookupMaybe(name('F'),PDFNumber)?.asNumber()??0;
    if (flags & (2|32)) return false;
    const subtype=annotation.lookupMaybe(name('Subtype'),PDFName);
    if (ignoreFileAttachments && subtype===name('FileAttachment')) return false;
    if (subtype!==name('Link')) return true;
    if (ignoreLinkAnnotations) return false;
    if (annotation.has(name('AP'))) return true;
    const style=annotation.lookupMaybe(name('BS'),PDFDict);
    const border=annotation.lookupMaybe(name('Border'),PDFArray);
    const width=style ? style.lookupMaybe(name('W'),PDFNumber) : border?.lookupMaybe(2,PDFNumber);
    return width?.asNumber()!==0;
  });
  if (visible.length) page.node.set(name('Annots'),pdf.context.obj(visible));
  else page.node.delete(name('Annots'));
  // A save can wrap the entire page in standalone q/Q streams. Strip
  // those wrappers and trailing empty streams, leaving interior streams intact.
  const contents=page.node.Contents();
  if (contents instanceof PDFArray) {
    const entries=contents.asArray();
    const instruction=ref=>{
      const stream=pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream || stream instanceof PDFContentStream) || stream.getContentsSize()>4096) return null;
      try {
        const bytes=stream instanceof PDFContentStream ? stream.getUnencodedContents() : decodePDFRawStream(stream).getBytes(4097);
        if (bytes.length>4096) return null;
        return new TextDecoder('latin1',{ignoreBOM:true}).decode(bytes)
          .replace(/%[^\r\n]*(?=[\r\n])/g,'').trim();
      } catch { return null; }
    };
    let start=0,end=entries.length;
    while (end>start && instruction(entries[end-1])==='') end--;
    while (end-start>=2 && instruction(entries[start])==='q' && instruction(entries[end-1])==='Q') {
      start++;
      end--;
      while (end>start && instruction(entries[end-1])==='') end--;
    }
    if (start || end!==entries.length) {
      if (end>start) page.node.set(name('Contents'),pdf.context.obj(entries.slice(start,end)));
      else page.node.delete(name('Contents'));
    }
  }
  pdf.addPage(page);
  // Recopy both pages to normalize reference order and exclude objects
  // reachable only through annotations removed from the comparison.
  const clean=await PDFDocument.create();
  page=await copyPdfPageWithLayers(clean,pdf,0,new Map());
  pdf=clean;
  pdf.addPage(page);
  // Compare page commands independently of how a PDF editor compressed them.
  // Form XObjects can hold the page's drawing commands too. Keep their
  // dictionaries, including appearance and resource metadata, in the comparison.
  const content = page.node.Contents();
  const streams = new Set(content instanceof PDFArray ? content.asArray() : content ? [page.node.get(PDFName.of('Contents'))] : []);
  for (const [ref, stream] of pdf.context.enumerateIndirectObjects()) {
    if (!(stream instanceof PDFRawStream)) continue;
    if (!streams.has(ref) && stream.dict.get(PDFName.of('Subtype')) !== PDFName.of('Form')) continue;
    try {
      const bytes = decodePDFRawStream(stream).decode();
      const dict = stream.dict.clone();
      for (const key of ['Filter','DecodeParms','Length']) dict.delete(PDFName.of(key));
      pdf.context.assign(ref,PDFRawStream.of(dict,bytes));
    } catch {
      // Unsupported encodings can still be compared as exact stored bytes.
    }
  }
  return pdf;
}

export async function samePdfPage(left,right,rightIndex,options) {
  const pages=await Promise.all([isolatePdfPage(left.pdf,left.index,options),isolatePdfPage(right,rightIndex,options)]);
  return samePdfApartFromInfo(...pages);
}

const nonPaintingOperators = new Set(['q','Q','cm','w','J','j','M','m','l','c','v','y','h','re','W','W*','n','g','G','rg','RG','k','K']);
const fillOperators = new Set(['f','F','f*','B','B*','b','b*']);
const strokeOperators = new Set(['S','s','B','B*','b','b*']);

// Only report blank when every decoded operation is known to paint nothing.
export function isBlankPdfContent(page) {
  const {context}=page.doc;
  const name=PDFName.of;
  const decoder=new TextDecoder('latin1',{ignoreBOM:true});
  const active=new Set();
  let remainingBytes=1024*1024;
  let remainingStreams=512;
  const initialGraphics=()=>({fill:1,stroke:1,stack:[]});
  function isBlankStream(stream,resources,graphics) {
    if (!(stream instanceof PDFRawStream || stream instanceof PDFContentStream)) return false;
    if (active.has(stream) || active.size>=32 || --remainingStreams<0) return false;
    if (stream.getContentsSize()>remainingBytes) return false;
    active.add(stream);
    try {
      const bytes=stream instanceof PDFContentStream ? stream.getUnencodedContents() :
        decodePDFRawStream(stream).getBytes(remainingBytes+1);
      remainingBytes-=bytes.length;
      if (remainingBytes<0) return false;
      // PDF names and comments may abut operators without whitespace. Stop
      // on any unrecognized syntax, including strings and inline images.
      const tokens=/[\x00\t\n\f\r ]+|%[^\r\n]*|\[[\d.\s+-]*\]\s*[-+]?(?:\d+\.?\d*|\.\d+)\s+d(?=[\s%/]|$)|\/?[^\x00\t\n\f\r ()<>\[\]{}\/%]+|./gs;
      const data=decoder.decode(bytes);
      let objectName;
      for (const [token] of data.matchAll(tokens)) {
        if (/^[\x00\t\n\f\r %]/.test(token)) continue;
        if (objectName) {
          if (token==='gs') {
            const ext=resources?.lookupMaybe(name('ExtGState'),PDFDict);
            const state=ext?.lookupMaybe(name(objectName),PDFDict);
            if (!state) return false;
            graphics.fill=state.lookupMaybe(name('ca'),PDFNumber)?.asNumber()??graphics.fill;
            graphics.stroke=state.lookupMaybe(name('CA'),PDFNumber)?.asNumber()??graphics.stroke;
          } else if (token==='Do') {
            const xObjects=resources?.lookupMaybe(name('XObject'),PDFDict);
            const form=xObjects?.lookupMaybe(name(objectName),PDFRawStream);
            // Analyze the form independently. Transparency groups can reset alpha.
            if (!form || form.dict.lookupMaybe(name('Subtype'),PDFName)!==name('Form') ||
                !isBlankStream(form,form.dict.lookupMaybe(name('Resources'),PDFDict)??resources,initialGraphics())) return false;
          } else return false;
          objectName=undefined;
        } else if (token==='q') {
          graphics.stack.push([graphics.fill,graphics.stroke]);
        } else if (token==='Q') {
          const saved=graphics.stack.pop();
          if (!saved) return false;
          [graphics.fill,graphics.stroke]=saved;
        } else if (fillOperators.has(token) || strokeOperators.has(token)) {
          if ((fillOperators.has(token) && graphics.fill!==0) ||
              (strokeOperators.has(token) && graphics.stroke!==0)) return false;
        } else if (token.startsWith('[') && token.length>1) {
          continue; // A line dash pattern modifies graphics state without painting.
        } else if (/^\/(?:#[\da-fA-F]{2}|[^#\s()<>\[\]{}\/%])+$/u.test(token)) {
          objectName=token.slice(1);
        } else if (!nonPaintingOperators.has(token) && !/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
          return false;
        }
      }
      return !objectName;
    } finally {
      active.delete(stream);
    }
  }
  try {
    const content=page.node.Contents();
    const streams=content instanceof PDFArray ? content.asArray() : content ? [content] : [];
    const resources=page.node.Resources();
    const graphics=initialGraphics();
    return streams.every(ref=>isBlankStream(context.lookup(ref),resources,graphics)) && !graphics.stack.length;
  } catch { return false; }
}

export function foldPdfAnnotationAppearances(page, message='PDF 包含无法合入页面的独立批注外观', {preserveInteractiveAnnotations=false}={}) {
  const {context}=page.doc;
  const name=PDFName.of;
  const unsupported=()=>Error(message);
  let folded=0;
  const retained=[];
  function numbers(array,count) {
    if (array?.size()!==count) throw unsupported();
    const values=array.asArray().map(value=>context.lookupMaybe(value,PDFNumber)?.asNumber());
    if (!values.every(Number.isFinite)) throw unsupported();
    return values;
  }
  for (const ref of page.node.Annots()?.asArray()??[]) {
    const annotation=context.lookupMaybe(ref,PDFDict);
    if (!annotation) throw unsupported();
    const subtype=annotation.lookupMaybe(name('Subtype'),PDFName);
    if (preserveInteractiveAnnotations && (subtype===name('Link') || subtype===name('FileAttachment'))) {
      retained.push(ref);
      continue;
    }
    const flags=annotation.lookupMaybe(name('F'),PDFNumber)?.asNumber()??0;
    if (flags & (2|32)) continue; // Hidden or NoView in the source viewer.
    if ((flags & (8|16|256)) || annotation.has(name('OC'))) throw unsupported();
    const appearances=annotation.lookupMaybe(name('AP'),PDFDict);
    let normal=appearances?.get(name('N'));
    const states=context.lookup(normal);
    if (states instanceof PDFDict) {
      const state=annotation.lookupMaybe(name('AS'),PDFName);
      normal=state && states.get(state);
    }
    const form=context.lookupMaybe(normal,PDFRawStream);
    if (!(normal instanceof PDFRef) || !form || String(form.dict.get(name('Subtype')))!=='/Form') throw unsupported();
    const [x0,y0,x1,y1]=numbers(annotation.lookupMaybe(name('Rect'),PDFArray),4);
    const [l,b,r,t]=numbers(form.dict.lookupMaybe(name('BBox'),PDFArray),4);
    const transform=form.dict.lookupMaybe(name('Matrix'),PDFArray);
    const [a,bm,c,d,e,f]=transform ? numbers(transform,6) : [1,0,0,1,0,0];
    const corners=[[l,b],[r,b],[l,t],[r,t]].map(([x,y])=>[a*x+c*y+e,bm*x+d*y+f]);
    const xs=corners.map(([x])=>x), ys=corners.map(([,y])=>y);
    const left=Math.min(...xs), bottom=Math.min(...ys);
    const sx=Math.abs(x1-x0)/(Math.max(...xs)-left), sy=Math.abs(y1-y0)/(Math.max(...ys)-bottom);
    if (!(sx>0 && sy>0 && Number.isFinite(sx) && Number.isFinite(sy))) throw unsupported();
    const formName=page.node.newXObject('Annotation',normal);
    page.pushOperators(pushGraphicsState(),concatTransformationMatrix(sx,0,0,sy,
      Math.min(x0,x1)-left*sx,Math.min(y0,y1)-bottom*sy),drawObject(formName),popGraphicsState());
    folded++;
  }
  if (preserveInteractiveAnnotations) {
    if (retained.length) page.node.set(name('Annots'),context.obj(retained));
    else page.node.delete(name('Annots'));
  }
  return folded;
}

// Keep dense vector geometry in a single payload instead of allocating PDF
// objects for the coordinates and operators of every circle and segment.
const coordinate = value => String(Math.round(value * 1000) / 1000);
function inkPath(points, transform, radiusAt, color) {
  const commands = ['q', [color.red, color.green, color.blue].join(' ') + ' rg'];
  const xy = (x, y) => coordinate(x) + ' ' + coordinate(y);
  let previous;
  let previousRadius;
  for (const [index, point] of points.entries()) {
    const {x, y} = transform(point);
    const radius = radiusAt(index);
    if (previous) {
      const dx = x - previous.x, dy = y - previous.y;
      const length = Math.hypot(dx, dy);
      if (length > 0 && radius + previousRadius > 0) {
        const nx = -dy / length, ny = dx / length;
        commands.push(xy(previous.x + nx * previousRadius, previous.y + ny * previousRadius) + ' m',
          xy(previous.x - nx * previousRadius, previous.y - ny * previousRadius) + ' l',
          xy(x - nx * radius, y - ny * radius) + ' l', xy(x + nx * radius, y + ny * radius) + ' l', 'h');
      }
    }
    if (radius > 0) {
      const r = radius, c = r * 0.5522847498;
      commands.push(xy(x+r,y) + ' m',
        xy(x+r,y+c) + ' ' + xy(x+c,y+r) + ' ' + xy(x,y+r) + ' c',
        xy(x-c,y+r) + ' ' + xy(x-r,y+c) + ' ' + xy(x-r,y) + ' c',
        xy(x-r,y-c) + ' ' + xy(x-c,y-r) + ' ' + xy(x,y-r) + ' c',
        xy(x+c,y-r) + ' ' + xy(x+r,y-c) + ' ' + xy(x+r,y) + ' c', 'h');
    }
    previous = {x, y};
    previousRadius = radius;
  }
  commands.push('f', 'Q');
  return PDFOperator.of(commands.join('\n'));
}

export function isPdf(bytes) {
  return new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-';
}

// PDF document attachments are stored in a name tree, outside the page tree.
export function readPdfDocumentAttachments(pdf,{pageAnnotations=false,includeAnnotation=false}={}) {
  const name=PDFName.of;
  const lookup=(dict,key)=>dict instanceof PDFDict ? pdf.context.lookup(dict.get(name(key))) : undefined;
  const tree=lookup(lookup(pdf.catalog,'Names'),'EmbeddedFiles');
  const files=[], seen=new Set(), pending=tree && !pageAnnotations ? [tree] : [];
  let remaining=64*1024*1024;
  function readFile(spec,key,page,rect,annotation) {
    const embedded=lookup(spec,'EF');
    const stream=lookup(embedded,'UF')??lookup(embedded,'F');
    const filename=lookup(spec,'UF')??lookup(spec,'F')??key;
    const label=filename instanceof PDFString || filename instanceof PDFHexString ? filename.decodeText() : '附件';
    try {
      if (!(stream instanceof PDFRawStream)) throw Error('缺少嵌入数据');
      const bytes=decodePDFRawStream(stream).getBytes(remaining+1);
      if (bytes.length>remaining || files.length>=10000) throw Error('附件超过大小或数量限制');
      remaining-=bytes.length;
      const subtype=stream.dict.lookupMaybe(name('Subtype'),PDFName);
      files.push({name:label,mimeType:subtype?.decodeText()||'application/octet-stream',bytes,
        sourceId:(page==null?'pdf-file-':'pdf-page-file-')+(files.length+1),
        ...(page==null ? {documentAttachment:true} : {page,rect}),
        ...(includeAnnotation && annotation ? {annotation} : {})});
    } catch (error) {
      throw objectFailure(page,'PDF 附件',label+' · '+error.message);
    }
  }
  if (pageAnnotations) for (const [index,page] of pdf.getPages().entries()) {
    const {x,y,width,height}=page.getMediaBox();
    const rotation=(page.getRotation().angle%360+360)%360;
    const toModel=(a,b)=>{
      const u=a-x,v=b-y;
      if (rotation===90) return [v,u];
      if (rotation===180) return [width-u,v];
      if (rotation===270) return [height-v,width-u];
      return [u,height-v];
    };
    for (const ref of page.node.Annots()?.asArray()??[]) {
      const annot=pdf.context.lookup(ref);
      if (!(annot instanceof PDFDict) || lookup(annot,'Subtype')!==name('FileAttachment')) continue;
      const box=lookup(annot,'Rect');
      const coords=box instanceof PDFArray ? box.asArray().map(value=>pdf.context.lookup(value)) : [];
      if (coords.length!==4 || coords.some(value=>!(value instanceof PDFNumber) || !Number.isFinite(value.asNumber()))) {
        throw objectFailure(index+1,'PDF 附件','附件批注位置无效');
      }
      const [a,b,c,d]=coords.map(value=>value.asNumber());
      const [u,v]=toModel(a,b), [w,z]=toModel(c,d);
      readFile(lookup(annot,'FS'),null,index+1,[Math.min(u,w),Math.min(v,z),Math.max(u,w),Math.max(v,z)],annot);
    }
  }
  while (pending.length) {
    const node=pending.pop();
    if (!(node instanceof PDFDict) || seen.has(node) || seen.size>=10000) {
      throw objectFailure(null,'PDF 附件','附件名称树无效或过大');
    }
    seen.add(node);
    const kids=lookup(node,'Kids'), entries=lookup(node,'Names');
    if (kids instanceof PDFArray) {
      if (pending.length+kids.size()>10000) throw objectFailure(null,'PDF 附件','附件名称树过大');
      for (const child of kids.asArray().reverse()) pending.push(pdf.context.lookup(child));
    }
    if (!entries) continue;
    if (!(entries instanceof PDFArray) || entries.size()%2 || files.length+entries.size()/2>10000) {
      throw objectFailure(null,'PDF 附件','附件名称表无效或过大');
    }
    for (let index=0;index<entries.size();index+=2) {
      const key=entries.lookup(index);
      const spec=entries.lookup(index+1);
      readFile(spec,key,null);
    }
  }
  return files;
}

export async function readPdf(bytes) {
  if (!isPdf(bytes)) throw Error('文件缺少 PDF 文件头');
  let pdf;
  try { pdf = await PDFDocument.load(bytes, {updateMetadata: false}); }
  catch (error) {
    if (error.constructor.name === 'EncryptedPDFError' || /encrypted/i.test(error.message)) throw Error('当前版本仅支持无密码 PDF');
    throw Error('PDF 损坏或无法读取');
  }
  if (pdf.getPageCount() < 1 || pdf.getPageCount() > 3000) throw Error('PDF 页数须在 1 到 3000 之间');
  return pdf;
}

export function pageSize(page) {
  const {width, height} = page.getMediaBox();
  const angle = (page.getRotation().angle % 360 + 360) % 360;
  if (![0, 90, 180, 270].includes(angle) || ![width, height].every(n => n > 0 && n <= 100000)) throw Error('PDF 页面尺寸或旋转无效');
  return angle % 180 === 0 ? [width, height] : [height, width];
}

function pagePoint(page, [u,v]) {
  const {x,y,width,height} = page.getMediaBox();
  const angle = (page.getRotation().angle % 360 + 360) % 360;
  if (angle === 90) return {x:x+v,y:y+u};
  if (angle === 180) return {x:x+width-u,y:y+v};
  if (angle === 270) return {x:x+width-v,y:y+height-u};
  return {x:x+u,y:y+height-v};
}

async function validatePngImageData(compressed, width, height) {
  const stride=1+width*6;
  const expected=stride*height;
  let offset=0;
  const reader=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      if (offset+value.length>expected) throw Error('解压长度超过图片尺寸');
      for (let index=(stride-offset%stride)%stride;index<value.length;index+=stride) {
        if (value[index]>4) throw Error('PNG 行过滤类型无效');
      }
      offset+=value.length;
    }
    if (offset!==expected) throw Error('解压长度与图片尺寸不符');
  } catch (error) {
    throw Error('16 位 PNG 像素数据无法读取：'+error.message,{cause:error});
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

async function validatePngColorProfile(compressed) {
  const header=new Uint8Array(128);
  const reader=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let length=0;
  let expected;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      if (length<header.length) {
        header.set(value.subarray(0,header.length-length),length);
        if (length+value.length>=header.length) {
          const view=new DataView(header.buffer);
          expected=view.getUint32(0);
          if (expected<132 || expected>16*1024*1024 ||
              view.getUint32(16)!==0x52474220 || view.getUint32(36)!==0x61637370) {
            throw Error('ICC 头无效或不是 RGB 色彩配置');
          }
        }
      }
      length+=value.length;
      if (length>expected) throw Error('解压长度超过 ICC 声明大小');
    }
    if (length!==expected) throw Error('解压长度与 ICC 声明大小不符');
  } catch (error) {
    throw Error('16 位 PNG 色彩配置无法读取：'+error.message,{cause:error});
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

async function embedHighDepthRgbPng(pdf, bytes) {
  // PNG and PDF predictor 15 use the same per-row filter bytes.
  if (bytes.length<33 || bytes[24]!==16 || bytes[25]!==2 || bytes[26] || bytes[27] || bytes[28]) return null;
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (data.getUint32(0)!==0x89504e47 || data.getUint32(4)!==0x0d0a1a0a ||
      data.getUint32(8)!==13 || data.getUint32(12)!==0x49484452) return null;
  const width=data.getUint32(16),height=data.getUint32(20);
  if (!width || !height || width*height>64000000) return null;
  const chunks=[];
  let profile, ended=false, length=0;
  for (let at=33;at+12<=bytes.length;) {
    const size=data.getUint32(at),type=data.getUint32(at+4),end=at+8+size;
    if (end+4>bytes.length || type===0x74524e53) return null; // tRNS
    const chunk=bytes.subarray(at+8,end);
    if (type===0x49444154) { chunks.push(chunk); length+=size; } // IDAT
    if (type===0x69434350) { // iCCP
      const nameEnd=chunk.indexOf(0);
      if (profile || nameEnd<1 || nameEnd>79 || chunk[nameEnd+1]!==0 || nameEnd+2>=size) {
        throw Error('16 位 PNG 色彩配置无法读取：iCCP 结构无效');
      }
      profile=chunk.subarray(nameEnd+2);
    }
    if (type===0x49454e44) { ended=size===0; break; } // IEND
    at=end+4;
  }
  if (!ended || !length || !profile) return null;
  const compressed=new Uint8Array(length);
  let offset=0;
  for (const chunk of chunks) { compressed.set(chunk,offset); offset+=chunk.length; }
  await validatePngImageData(compressed,width,height);
  await validatePngColorProfile(profile);
  const context=pdf.context;
  const icc=context.register(context.stream(profile,{N:3,Alternate:'DeviceRGB',Filter:'FlateDecode'}));
  return context.register(context.stream(compressed,{Type:'XObject',Subtype:'Image',Width:width,Height:height,
    BitsPerComponent:16,ColorSpace:['ICCBased',icc],Filter:'FlateDecode',Interpolate:true,
    Intent:'Perceptual',DecodeParms:{Predictor:15,Colors:3,BitsPerComponent:16,Columns:width}}));
}

async function embedPicture(pdf, bytes) {
  if (bytes[0] === 137) {
    const imageRef=await embedHighDepthRgbPng(pdf,bytes);
    return imageRef ? {imageRef} : pdf.embedPng(bytes);
  }
  if (bytes[0] === 255 && bytes[1] === 216) return pdf.embedJpg(Uint8Array.from(bytes));
  const size=jpeg2000Size(bytes);
  if (size) {
    const [width,height]=size;
    const stream=pdf.context.stream(bytes,{Type:'XObject',Subtype:'Image',Filter:'JPXDecode',Width:width,Height:height});
    return {imageRef:pdf.context.register(stream)};
  }
  throw Error('此笔记包含暂未支持的图片编码');
}

function scalePage(page, sx, sy) {
  for (const name of ['MediaBox','CropBox','BleedBox','TrimBox','ArtBox']) {
    if (name !== 'MediaBox' && !page.node.has(PDFName.of(name))) continue;
    const box = page['get'+name]();
    page['set'+name](box.x*sx,box.y*sy,box.width*sx,box.height*sy);
  }
  page.scaleContent(sx,sy);
  const context=page.doc.context;
  const widthScale=Math.min(sx,sy);
  const scaleNumber=(value,scale)=>{
    const number=context.lookup(value);
    return number instanceof PDFNumber ? PDFNumber.of(number.asNumber()*scale) : value;
  };
  const scaledAnnotations=new Set();
  for (const ref of page.node.Annots()?.asArray()??[]) {
    const annotation=context.lookup(ref);
    if (!(annotation instanceof PDFDict) || scaledAnnotations.has(annotation)) continue;
    scaledAnnotations.add(annotation);
    // Replace coordinate arrays because multiple annotations can reference
    // the same array. Scaling it in place shifts subsequent annotations twice.
    const scaleCoordinates=array=>context.obj(array.asArray().map((value,index)=>
      scaleNumber(value,index%2===0?sx:sy)));
    for (const field of ['RD','CL','Vertices','QuadPoints','L','Rect']) {
      const key=PDFName.of(field), array=annotation.lookup(key);
      if (array instanceof PDFArray) annotation.set(key,scaleCoordinates(array));
    }
    if (annotation.get(PDFName.of('Subtype'))===PDFName.of('Line')) {
      for (const field of ['LL','LLE','LLO']) {
        const key=PDFName.of(field);
        if (annotation.has(key)) annotation.set(key,scaleNumber(annotation.get(key),widthScale));
      }
      const captionOffset=PDFName.of('CO');
      const offset=annotation.lookup(captionOffset);
      if (offset instanceof PDFArray) annotation.set(captionOffset,scaleCoordinates(offset));
    }
    const inkListKey=PDFName.of('InkList');
    const inkList=annotation.lookup(inkListKey);
    if (inkList instanceof PDFArray) annotation.set(inkListKey,context.obj(inkList.asArray().map(value=>{
      const array=context.lookup(value);
      return array instanceof PDFArray ? scaleCoordinates(array) : value;
    })));
    const scaleDash=value=>{
      const array=context.lookup(value);
      return array instanceof PDFArray ? context.obj(array.asArray().map(n=>scaleNumber(n,widthScale))) : value;
    };
    const border=annotation.lookupMaybe(PDFName.of('Border'),PDFArray);
    if (border?.size()>=3) {
      const values=border.asArray();
      const scales=[sx,sy,widthScale];
      annotation.set(PDFName.of('Border'),context.obj(values.map((value,index)=>
        index<3 ? scaleNumber(value,scales[index]) : index===3 ? scaleDash(value) : value)));
    }
    const style=annotation.lookupMaybe(PDFName.of('BS'),PDFDict);
    if (style) {
      const copy=style.clone();
      const width=PDFName.of('W'), dash=PDFName.of('D');
      copy.set(width,scaleNumber(style.get(width)??PDFNumber.of(1),widthScale));
      if (style.has(dash)) copy.set(dash,scaleDash(style.get(dash)));
      annotation.set(PDFName.of('BS'),copy);
    } else if (!border && annotation.get(PDFName.of('Subtype'))===PDFName.of('Link')) {
      annotation.set(PDFName.of('Border'),context.obj([0,0,widthScale]));
    }
  }
  page.resetPosition();
}

function dashOptions(item) {
  if (item.line !== 'dashed' && item.line !== 'dotted') return {};
  const {pattern,phase}=dashStyle(item);
  return {borderDashArray:pattern,borderDashPhase:phase,borderLineCap:LineCapStyle.Round};
}

function internalLinkDestinationSlot(context, annotation) {
  if (!(annotation instanceof PDFDict) || annotation.get(PDFName.of('Subtype')) !== PDFName.of('Link')) return;
  const action = context.lookup(annotation.get(PDFName.of('A')));
  if (action instanceof PDFDict && action.get(PDFName.of('S')) === PDFName.of('GoTo')) {
    return [action,PDFName.of('D')];
  }
  if (annotation.has(PDFName.of('Dest'))) return [annotation,PDFName.of('Dest')];
}

function namedDestinations(pdf) {
  const lookup = (dict,key) => dict instanceof PDFDict ? pdf.context.lookup(dict.get(PDFName.of(key))) : undefined;
  const destinations = new Map();
  const legacy = lookup(pdf.catalog,'Dests');
  if (legacy instanceof PDFDict) {
    for (const [key,value] of legacy.entries()) destinations.set(key.decodeText(),pdf.context.lookup(value));
  }
  const root = lookup(lookup(pdf.catalog,'Names'),'Dests');
  const pending = [root], visited = new Set();
  while (pending.length) {
    const node = pdf.context.lookup(pending.pop());
    if (!(node instanceof PDFDict) || visited.has(node)) continue;
    visited.add(node);
    const names = lookup(node,'Names');
    if (names instanceof PDFArray) {
      for (let i=0; i+1<names.size(); i+=2) {
        const key = pdf.context.lookup(names.get(i));
        if (key instanceof PDFString || key instanceof PDFHexString) {
          destinations.set(key.decodeText(),pdf.context.lookup(names.get(i+1)));
        }
      }
    }
    const kids = lookup(node,'Kids');
    if (kids instanceof PDFArray) for (const kid of kids.asArray()) pending.push(kid);
  }
  return destinations;
}

const destinationAxes = new Map([
  ['XYZ',[0,1,null]], ['Fit',[]], ['FitH',[1]], ['FitV',[0]],
  ['FitR',[0,1,0,1]], ['FitB',[]], ['FitBH',[1]], ['FitBV',[0]],
]);

function readLinkDestination(pdf, slot, resolveName) {
  let destination=pdf.context.lookup(slot[0].get(slot[1]));
  if (destination instanceof PDFName || destination instanceof PDFString || destination instanceof PDFHexString) {
    destination=resolveName(destination.decodeText());
    if (destination instanceof PDFDict) destination=pdf.context.lookup(destination.get(PDFName.of('D')));
  }
  if (!(destination instanceof PDFArray)) return;
  const [ref,...values]=destination.asArray();
  const [mode,...parameters]=values.map(value=>pdf.context.lookup(value));
  const modeName=mode instanceof PDFName ? mode.decodeText() : undefined;
  const axes=destinationAxes.get(modeName);
  if (!(ref instanceof PDFRef) || !axes || parameters.length!==axes.length || parameters.some(value=>
    !(value instanceof PDFNumber && Number.isFinite(value.asNumber())) && (value!==PDFNull || modeName==='FitR')
  )) return;
  return {ref,mode,parameters,axes};
}

export function pdfLinkTargetPages(pdf, pageIndices) {
  const pages=pdf.getPages(), byRef=new Map(pages.map((page,index)=>[page.ref,index]));
  const targets=new Set();
  let names;
  for (const index of pageIndices) {
    for (const ref of pages[index].node.Annots()?.asArray()??[]) {
      const slot=internalLinkDestinationSlot(pdf.context,pdf.context.lookup(ref));
      if (!slot) continue;
      const destination=readLinkDestination(pdf,slot,key=>(names??=namedDestinations(pdf)).get(key));
      const target=byRef.get(destination?.ref);
      if (target!==undefined) targets.add(target);
    }
  }
  return targets;
}

// Convert between displayed page coordinates when companion PDFs encode
// orientation differently. Use the visible box for these alternate layouts.
function rotatedDestination(source, output, {mode,parameters}) {
  const kind=mode.decodeText();
  if (kind==='Fit' || kind==='FitB') return {mode,parameters};
  const original=source.getCropBox(), replacement=output.getCropBox();
  const angle=page=>(page.getRotation().angle%360+360)%360;
  const sourceAngle=angle(source), outputAngle=angle(output);
  if (sourceAngle%90 || outputAngle%90 ||
      ![original.width,original.height,replacement.width,replacement.height].every(value=>Number.isFinite(value)&&value>0)) return null;
  const swapsAxes=(sourceAngle-outputAngle)%180!==0;
  const map=(x,y)=>{
    const u=(x-original.x)/original.width, v=(y-original.y)/original.height;
    const [a,b]=([[u,v],[v,1-u],[1-u,1-v],[1-v,u]])[sourceAngle/90];
    const [c,d]=([[a,b],[1-b,a],[1-a,1-b],[b,1-a]])[outputAngle/90];
    return [replacement.x+c*replacement.width,replacement.y+d*replacement.height];
  };
  if (kind==='FitR') {
    const [x,y]=map(parameters[0].asNumber(),parameters[1].asNumber());
    const [right,top]=map(parameters[2].asNumber(),parameters[3].asNumber());
    return {mode,parameters:[Math.min(x,right),Math.min(y,top),Math.max(x,right),Math.max(y,top)].map(PDFNumber.of)};
  }
  const mapAxis=(value,axis)=>{
    if (value===PDFNull) return value;
    const point=axis===0 ? map(value.asNumber(),original.y) : map(original.x,value.asNumber());
    return PDFNumber.of(point[swapsAxes ? 1-axis : axis]);
  };
  if (kind==='XYZ') {
    const coordinates=parameters.slice(0,2).map(mapAxis);
    if (swapsAxes) coordinates.reverse();
    return {mode,parameters:[...coordinates,parameters[2]]};
  }
  const axis=kind.endsWith('H') ? 1 : 0;
  const direction=axis===Number(swapsAxes) ? 'V' : 'H';
  return {mode:PDFName.of(kind.slice(0,-1)+direction),parameters:[mapAxis(parameters[0],axis)]};
}

function remapPdfDestination(outputContext,target,sourceDest) {
  const rotationChanged=(target.original.getRotation().angle-target.output.getRotation().angle)%360!==0;
  const rotated=rotationChanged ? rotatedDestination(target.original,target.output,sourceDest) : undefined;
  if (rotated===null) return null;
  const {mode,parameters,axes}=sourceDest;
  const originalBox = target.original.getMediaBox(), outputBox = target.output.getMediaBox();
  const scaleByAxis=[outputBox.width/originalBox.width,outputBox.height/originalBox.height];
  const originByAxis=[originalBox.x,originalBox.y];
  const outputOriginByAxis=[outputBox.x,outputBox.y];
  const destination = PDFArray.withContext(outputContext);
  destination.push(target.output.ref);
  destination.push(rotated?.mode??mode);
  if (rotated) {
    for (const value of rotated.parameters) destination.push(value);
    return destination;
  }
  for (const [index,value] of parameters.entries()) {
    const axis=axes[index];
    destination.push(axis!==null && value instanceof PDFNumber
      ? PDFNumber.of(outputOriginByAxis[axis]+(value.asNumber()-originByAxis[axis])*scaleByAxis[axis])
      : value);
  }
  return destination;
}

function relinkCopiedPages(copiesByDocument, linkTargetsByDocument, outputContext, linkStats) {
  for (const [source, copies] of copiesByDocument) {
    let names;
    const sourcePageNumbers=linkStats?.details && new Map(source.getPages().map((page,index)=>[page.ref,index+1]));
    const destinations = new Map();
    for (const copy of copies) {
      if (!destinations.has(copy.original.ref)) destinations.set(copy.original.ref,copy);
    }
    for (const copy of linkTargetsByDocument.get(source)??[]) {
      if (!destinations.has(copy.original.ref)) destinations.set(copy.original.ref,copy);
    }
    for (const {original, output, pageNumber} of copies) {
      const from = original.node.Annots(), to = output.node.Annots();
      for (let i = 0; from && to && i < from.size(); i++) {
        const sourceSlot = internalLinkDestinationSlot(source.context,source.context.lookup(from.get(i)));
        if (!sourceSlot) continue;
        const sourceDest=readLinkDestination(source,sourceSlot,key=>(names??=namedDestinations(source)).get(key));
        // A same-page destination belongs to this copy when the page is repeated.
        const target=sourceDest?.ref===original.ref ? {original,output} : destinations.get(sourceDest?.ref);
        const annotation = outputContext.lookup(to.get(i));
        const outputSlot = internalLinkDestinationSlot(outputContext,annotation);
        if (!outputSlot) continue;
        const [dict,key] = outputSlot;
        const destination=target && remapPdfDestination(outputContext,target,sourceDest);
        if (!destination) {
          if (linkStats) {
            linkStats.omitted++;
            if (linkStats.byPage) linkStats.byPage[pageNumber-1]++;
            linkStats.details?.push({annotation:i+1,pdfTargetPage:sourcePageNumbers.get(sourceDest?.ref)??null,
              reason:!sourceDest ? 'unresolved-destination' : !target ? 'destination-outside-exported-pdf' : 'unsupported-destination-transform'});
          }
          // Keep any visible border or appearance stream on the PDF background.
          annotation.delete(dict===annotation ? key : PDFName.of('A'));
          continue;
        }
        dict.set(key,destination);
      }
    }
  }
}

// Keep the full PDF only when the note references its entire page sequence.
export function originalPdfForPages(pages) {
  const first=pages[0]?.paper;
  if (!first?.originalBytes || first.pdf.getPageCount()!==pages.length) return null;
  return pages.every(({paper},index)=>paper?.pdf===first.pdf && paper.index===index)
    ? first.originalBytes : null;
}

function pdfObjectChecksum(context, ...roots) {
  const pending=roots, seen=new Set(), encoder=new TextEncoder();
  let checksum=0;
  const add=value=>{ checksum=crc32(encoder.encode(value),checksum); };
  while (pending.length) {
    const object=pending.pop();
    if (object instanceof PDFRef) {
      add('ref:'+object+';');
      if (!seen.has(object)) {
        seen.add(object);
        pending.push(context.lookup(object));
      }
    } else if (object instanceof PDFRawStream || object instanceof PDFContentStream) {
      const bytes=object.getContents();
      add('stream:'+bytes.length+';');
      checksum=crc32(bytes,checksum);
      pending.push(object.dict);
    } else if (object instanceof PDFDict) {
      const entries=object.entries().filter(([key])=>key!==PDFName.of('Length'))
        .sort(([left],[right])=>left.toString()<right.toString() ? -1 : 1);
      add('dict:'+entries.length+';'+entries.map(([key])=>key).join(' ')+';');
      for (let index=entries.length-1;index>=0;index--) pending.push(entries[index][1]);
    } else if (object instanceof PDFArray) {
      add('array:'+object.size()+';');
      for (let index=object.size()-1;index>=0;index--) pending.push(object.get(index));
    } else {
      const value=String(object);
      add('value:'+value.length+':'+value);
    }
  }
  return checksum;
}

// Object references are stable across pdf-lib's save and load.
export function pdfPageRecord(page) {
  const context=page.doc.context;
  const contents=page.node.Contents();
  const streams=contents instanceof PDFArray ? contents.asArray() :
    contents ? [page.node.get(PDFName.of('Contents'))] : [];
  const contentChecksums=streams.map(ref=>{
    const stream=context.lookup(ref);
    const bytes=stream?.getContents?.();
    return bytes ? [bytes.length,crc32(bytes)] : null;
  });
  const appearanceKeys=['Subtype','Rect','AP','AS','F','C','IC','CA','ca','Border','BS','BE',
    'InkList','QuadPoints','Vertices','L','LE','LL','LLE','LLO','Cap','CP','CO',
    'Contents','DA','Q','RD','Rotate'].map(PDFName.of);
  const annotations=page.node.Annots()?.asArray()??[];
  const annotationChecksums=annotations.map(ref=>{
    const annotation=context.lookup(ref);
    // Restrict traversal to appearance fields. /P, /Parent and /Dest can
    // point back into the page tree or into another page.
    return annotation instanceof PDFDict
      ? pdfObjectChecksum(context,...appearanceKeys.map(key=>annotation.get(key))) : null;
  });
  let names;
  const linkDestinations=annotations.flatMap((ref,index)=>{
    const annotation=context.lookup(ref);
    if (!(annotation instanceof PDFDict) || annotation.get(PDFName.of('Subtype'))!==PDFName.of('Link')) return [];
    const slot=internalLinkDestinationSlot(context,annotation);
    if (slot) {
      const target=readLinkDestination(page.doc,slot,key=>(names??=namedDestinations(page.doc)).get(key));
      return [[index+1,'internal',target ? [String(target.ref),String(target.mode),...target.parameters.map(String)] : null]];
    }
    const action=annotation.lookup(PDFName.of('A'));
    if (action instanceof PDFDict && action.get(PDFName.of('S'))===PDFName.of('URI')) {
      const uri=action.lookup(PDFName.of('URI'));
      return [[index+1,'uri',uri instanceof PDFString || uri instanceof PDFHexString ? uri.decodeText() : null]];
    }
    return [];
  });
  const presentationKeys=['MediaBox','CropBox','BleedBox','TrimBox','ArtBox','Rotate','UserUnit','Group'].map(PDFName.of);
  return {pageRef:String(page.ref),contents:streams.map(String),contentChecksums,annotationChecksums,
    presentationChecksum:pdfObjectChecksum(context,...presentationKeys.map(key=>page.node.get(key))),
    linkDestinations,resourceChecksum:pdfObjectChecksum(context,page.node.Resources())};
}

function copyPdfOutlineEntries(pdf, copiesByDocument, linkTargetsByDocument, stats) {
  const entries=[];
  const name=PDFName.of;
  for (const source of new Set([...copiesByDocument.keys(),...linkTargetsByDocument.keys()])) {
    const root=source.catalog.lookup(name('Outlines'));
    if (!(root instanceof PDFDict)) continue;
    const targets=new Map();
    for (const copy of [...(copiesByDocument.get(source)??[]),...(linkTargetsByDocument.get(source)??[])]) {
      if (!targets.has(copy.original.ref)) targets.set(copy.original.ref,copy);
    }
    const visited=new Set();
    const omit=()=>{ if (stats) stats.omittedOutlines=(stats.omittedOutlines??0)+1; };
    let names;
    function readLevel(first,depth) {
      const level=[];
      for (let ref=first;ref;) {
        const item=source.context.lookup(ref);
        if (!(item instanceof PDFDict) || visited.has(item) || depth>64 || visited.size>=10000) {
          omit();
          break;
        }
        visited.add(item);
        ref=item.get(name('Next'));
        const children=readLevel(item.get(name('First')),depth+1);
        const title=item.lookup(name('Title')), action=item.lookup(name('A'));
        const slot=action instanceof PDFDict && action.get(name('S'))===name('GoTo')
          ? [action,name('D')] : [item,name('Dest')];
        const destination=readLinkDestination(source,slot,key=>(names??=namedDestinations(source)).get(key));
        const target=targets.get(destination?.ref);
        const dest=target && remapPdfDestination(pdf.context,target,destination);
        const hasDestination=item.has(name('Dest')) || Boolean(action);
        if (!(title instanceof PDFString || title instanceof PDFHexString)) {
          omit();
          level.push(...children);
          continue;
        }
        if (hasDestination && !dest) omit();
        if (dest || children.length || !hasDestination) {
          const count=item.lookup(name('Count'));
          level.push({title,dest,children,closed:count instanceof PDFNumber && count.asNumber()<0});
        }
      }
      return level;
    }
    entries.push(...readLevel(root.get(name('First')),0));
  }
  return entries;
}

function writePdfOutlines(pdf,entries) {
  if (!entries.length) return;
  const context=pdf.context, name=PDFName.of;
  const root=context.obj({Type:'Outlines'}), rootRef=context.register(root);
  function writeLevel(level,parent,parentRef) {
    const items=level.map(({title,dest})=>context.obj({Parent:parentRef,Title:title,...(dest ? {Dest:dest} : {})}));
    const refs=items.map(item=>context.register(item));
    let visible=items.length;
    for (const [index,item] of items.entries()) {
      if (index>0) item.set(name('Prev'),refs[index-1]);
      if (index+1<refs.length) item.set(name('Next'),refs[index+1]);
      const {children,closed}=level[index];
      if (!children.length) continue;
      const descendants=writeLevel(children,item,refs[index]);
      item.set(name('Count'),PDFNumber.of(closed ? -descendants : descendants));
      if (!closed) visible+=descendants;
    }
    parent.set(name('First'),refs[0]);
    parent.set(name('Last'),refs.at(-1));
    return visible;
  }
  root.set(name('Count'),PDFNumber.of(writeLevel(entries,root,rootRef)));
  pdf.catalog.set(name('Outlines'),rootRef);
}

export function pdfPageBookmarkEntries(pdf) {
  const root=pdf.catalog.lookup(PDFName.of('Outlines'));
  const pages=new Map(pdf.getPages().map((page,index)=>[page.ref,index+1]));
  const entries=[], visited=new Set();
  let ref=root instanceof PDFDict ? root.get(PDFName.of('First')) : undefined;
  while (ref && !visited.has(ref)) {
    visited.add(ref);
    const item=pdf.context.lookup(ref);
    if (!(item instanceof PDFDict)) break;
    const title=item.lookup(PDFName.of('Title'));
    const destination=readLinkDestination(pdf,[item,PDFName.of('Dest')],()=>undefined);
    entries.push({title:title instanceof PDFHexString || title instanceof PDFString ? title.decodeText() : null,
      page:pages.get(destination?.ref)??null});
    ref=item.get(PDFName.of('Next'));
  }
  return entries;
}

export async function makePdfWithLinkReport(model, pages = model.pageOrder, {verifyPages=false,writePageBookmarks=false,preserveOutlines=writePageBookmarks,outputScale=1} = {}) {
  const stats={omitted:0,byPage:pages.map(()=>0)};
  const pdfPageRecords=verifyPages ? [] : undefined;
  const bytes=await makePdf(model,pages,outputScale,stats,pdfPageRecords,{writePageBookmarks,preserveOutlines});
  const omittedPageLinks=stats.byPage.flatMap((count,index)=>count ? [{page:index+1,count}] : []);
  const warnings=stats.omitted ? [stats.omitted+' 条页面跳转链接未随笔记导出'] : [];
  if (stats.omittedOutlines) warnings.push(stats.omittedOutlines+' 项 PDF 目录无法保留原跳转');
  return {bytes,omittedLinks:stats.omitted,omittedPageLinks,warnings,pdfPageRecords,omittedPdfOutlines:stats.omittedOutlines};
}

export function reusableOriginalPdf(model, pages = model.pageOrder, {writePageBookmarks=false} = {}) {
  if (model.pdfNotebookAttachments?.length) return null;
  const original = model.pages[0]?.paper?.pdf;
  if (model.originalPdf && original &&
      model.pages[0].paper.originalBytes === model.originalPdf && pages.length === original.getPageCount() &&
      pages.every((number,index)=>{
        const page = model.pages[number-1];
        return page?.paper?.pdf === original && page.paper.index === index &&
          !page.annotations.length && !page.edits.length && !page.links?.length &&
          !(writePageBookmarks && page.bookmarked) &&
          !page.paperTemplate && !page.paperBackgroundColor && !page.backgroundImages?.length &&
          pageSize(original.getPage(index)).every((size,axis)=>Math.abs(size-page.size[axis])<1e-7);
      })) return model.originalPdf;
  return null;
}

function paperScale(page, source) {
  const [width,height]=pageSize(source);
  const swapped=Math.abs(source.getRotation().angle%180)===90;
  const sx=page.size[swapped?1:0]/(swapped?height:width);
  const sy=page.size[swapped?0:1]/(swapped?width:height);
  return Math.abs(sx-1)>1e-7 || Math.abs(sy-1)>1e-7 ? [sx,sy] : null;
}

export function matchesPdfPaperGeometry(page, actual) {
  const source=page.paper.pdf.getPage(page.paper.index);
  if ((source.getRotation().angle-actual.getRotation().angle)%360!==0) return false;
  const userUnit=pdfPage=>pdfPage.node.lookupMaybe(PDFName.of('UserUnit'),PDFNumber)?.asNumber()??1;
  if (userUnit(source)!==userUnit(actual)) return false;
  // Template resizing extends the page boxes without stretching the artwork.
  const resize=page.paper.preserveTemplateScale;
  const [sx,sy]=resize ? [1,1] : paperScale(page,source)??[1,1];
  return ['MediaBox','CropBox','BleedBox','TrimBox','ArtBox'].every(name=>{
    const before=source['get'+name](), after=actual['get'+name]();
    if (resize) {
      const media=source.getMediaBox();
      if (['x','y','width','height'].every(key=>before[key]===media[key])) {
        before.width=page.size[0];
        before.height=page.size[1];
      }
    }
    return ['x','y','width','height'].every(key=>
      Math.abs(before[key]*(['x','width'].includes(key)?sx:sy)-after[key])<=0.02);
  });
}

function isolateFreeNotesTemplate(page) {
  const name=PDFName.of;
  const resources=page.node.Resources();
  const colors=resources?.lookupMaybe(name('ColorSpace'),PDFDict);
  const contents=page.node.Contents();
  if (!(contents instanceof PDFRawStream) || page.node.has(name('Group')) ||
      !colors?.entries().some(([,value])=>{
        const space=page.doc.context.lookup(value);
        return space instanceof PDFArray && space.get(0)===name('ICCBased');
      })) return;
  // FreeNotes composites these color-managed templates as an isolated form.
  // Keep the source commands and resources below the editable ink.
  const context=page.doc.context;
  const {width,height}=page.getMediaBox();
  const form=contents.dict.clone();
  for (const [key,value] of context.obj({Type:'XObject',Subtype:'Form',
    BBox:[0,0,width,height],Group:{S:'Transparency',CS:'DeviceRGB',I:true}}).entries()) {
    form.set(key,value);
  }
  form.set(name('Resources'),resources);
  const paper=context.register(PDFRawStream.of(form,contents.getContents()));
  page.node.set(name('Resources'),context.obj({XObject:{Paper:paper}}));
  page.node.set(name('Contents'),context.register(context.flateStream('q /Paper Do Q')));
}

export async function makePdf(model, pages = model.pageOrder, outputScale = 1, linkStats, pdfPageRecords, {writePageBookmarks=false,preserveOutlines=writePageBookmarks} = {}) {
  const originalBytes=outputScale===1 ? reusableOriginalPdf(model,pages,{writePageBookmarks}) : null;
  if (originalBytes) return originalBytes;
  const pdf = await PDFDocument.create();
  const copiesByDocument = new Map();
  const linkTargetsByDocument = new Map();
  const layersBySource = new Map();
  for (const [index,sourcePage] of pages.entries()) {
    const pageNumber = index + 1;
    const page = model.pages[sourcePage - 1];
    let output;
    try {
      output = page.paper ? await copyPdfPageWithLayers(pdf,page.paper.pdf,page.paper.index,layersBySource) : pdf.addPage(page.size);
    } catch (cause) {
      const error=objectFailure(pageNumber,'PDF 底图',cause.message);
      if (sourcePage!==pageNumber) error.objectIssue.sourcePage=sourcePage;
      throw error;
    }
    if (page.paper) {
      pdf.addPage(output);
      const source = page.paper.pdf;
      const original = source.getPage(page.paper.index);
      if (!copiesByDocument.has(source)) copiesByDocument.set(source,[]);
      copiesByDocument.get(source).push({original,output,pageNumber});
      // Some native paper assets use a different unit size from their page.
      // Bring the artwork and page boxes into the same space as the objects.
      if (page.paper.preserveTemplateScale) {
        isolateFreeNotesTemplate(output);
        output.setSize(...page.size);
      } else {
        const scale=paperScale(page,output);
        if (scale) scalePage(output,...scale);
      }
    }
    const linkSource=page.linkSource ?? page.paper?.linkSource;
    if (linkSource) {
      const {pdf:source,index}=linkSource;
      if (!linkTargetsByDocument.has(source)) linkTargetsByDocument.set(source,[]);
      linkTargetsByDocument.get(source).push({original:source.getPage(index),output});
    }
    if (!output.node.has(PDFName.of('Contents'))) {
      output.node.addContentStream(pdf.context.register(pdf.context.stream(new Uint8Array())));
    }
    const {x, y, width, height} = output.getMediaBox();
    const angle = (output.getRotation().angle % 360 + 360) % 360;
    const display = pageSize(output);
    const point = ([a,b]) => pagePoint(output,[a*display[0]/page.size[0],b*display[1]/page.size[1]]);
    const rgbHex = hex => rgb(...hex.slice(1).match(/../g).map(n => parseInt(n,16)/255));
    if (page.paperBackgroundColor) {
      output.drawRectangle({x,y,width,height,color:rgbHex(page.paperBackgroundColor),opacity:page.paperBackgroundOpacity});
    }
    if (page.paperTemplate==='onenote-ruled') {
      const [w,h]=page.size,step=page.paperSpacing;
      const first=page.paperFirstLine??6*step;
      if(!Number.isFinite(step) || !(step>0) || h/step>10000 || !Number.isFinite(first))
        throw objectFailure(pageNumber,'纸张模板','横线间距或起始位置无效');
      const color=rgbHex(page.paperLineColor??'#caebfd');
      // Skip off-page lines without spending time traversing an invisible range.
      const start=first<0 ? ((first%step)+step)%step : first;
      for(let row=start;row<h;row+=step)
        output.drawLine({start:point([0,row]),end:point([w,row]),thickness:.5,color});
      const margin=page.paperMargin;
      if(margin>0 && margin<w) output.drawLine({start:point([margin,0]),end:point([margin,h]),thickness:.5,color:rgbHex(page.paperMarginColor??'#ff5050')});
    }
    if (page.paperTemplate === 'notability-legacy-grid') {
      const [pageWidth, pageHeight] = page.size;
      const step = pageHeight / 50;
      const margin = pageWidth * (15.9375 / 612);
      const paint = (start, end) => output.drawLine({
        start: point(start), end: point(end), thickness: 0.5, color: rgbHex('#a3b7d3'),
      });
      for (let row = 1; row < 50; row++) paint([margin, row * step], [pageWidth - margin, row * step]);
      const columns = Math.min(599, Math.floor((pageWidth - margin) / step));
      for (let column = 0; column <= columns; column++) {
        const x = margin + column * step;
        paint([x, 0], [x, pageHeight]);
      }
    }
    if (page.paperTemplate==='hinote-grid' || page.paperTemplate?.startsWith('freenotes-')) {
      const [pageWidth,pageHeight] = page.size;
      const step = page.paperSpacing;
      if (!Number.isFinite(step) || step<=0)
        throw objectFailure(pageNumber,'纸张模板','线格间距无效，无法保留纸张外观');
      const color = rgbHex(page.paperLineColor ?? '#bcbcbc');
      const line = (start,end) => output.drawLine({
        start:point(start),end:point(end),thickness:page.paperLineWidth ?? 0.5,
        color,opacity:page.paperLineOpacity ?? 1,
      });
      const columns = Math.floor(pageWidth / step);
      const rows = Math.floor(pageHeight / step);
      if (page.paperTemplate === 'freenotes-dotted') {
        const dotColumns = Math.round(pageWidth / step);
        if (dotColumns * rows > 100000)
          throw objectFailure(pageNumber,'纸张模板','点阵过密，无法完整保留所有纸张点位');
        const borderWidth = page.paperLineWidth ?? 1;
        const radius = borderWidth/3;
        const left = (pageWidth - (dotColumns-1)*step)/2;
        const opacity = page.paperLineOpacity ?? 1;
        output.pushOperators(pushGraphicsState(),setFillingColor(color),setStrokingColor(color),setLineWidth(borderWidth));
        if (opacity!==1) {
          const state=output.node.newExtGState('PaperDots',pdf.context.obj({Type:'ExtGState',ca:opacity,CA:opacity}));
          output.pushOperators(setGraphicsState(state));
        }
        for (let row=0; row<rows; row++) {
          for (let column=0; column<dotColumns; column++) {
            const center = point([left+column*step,(row+1)*step]);
            const path=drawEllipsePath({...center,xScale:radius,yScale:radius});
            output.pushOperators(...path.slice(1,-1),closePath(),fillAndStroke());
          }
        }
        output.pushOperators(popGraphicsState());
      } else {
        if (rows>10000 || (page.paperTemplate!=='freenotes-ruled' && columns>10000))
          throw objectFailure(pageNumber,'纸张模板','线格过密，无法完整保留所有纸张线条');
        const margin = page.paperTemplate === 'freenotes-ruled' ? Math.min(15.5,pageWidth/4) : 0;
        for (let row=1; row<=rows; row++) {
          line([margin,row*step],[pageWidth-margin,row*step]);
        }
        if (page.paperTemplate==='hinote-grid') {
          const edge=page.paperLineWidth/2;
          line([edge,0],[edge,pageHeight]);
          line([0,edge],[pageWidth,edge]);
          for(let x=pageWidth*.998;x>edge;x-=step) line([x,0],[x,pageHeight]);
        }
        if (page.paperTemplate === 'freenotes-grid') {
          const left = (pageWidth - (columns-1)*step)/2;
          for (let column=0; column<columns; column++) {
            const x = left+column*step;
            line([x,0],[x,pageHeight]);
          }
        }
      }
    }
    const entries=page.annotations.entries();
    const foreground=(model.sourceFormat==='starnote' || model.sourceFormat==='goodnotes') && page.annotations.some(a=>a.behindContent)
      ? Array.from(entries).sort(([,a],[,b])=>Number(!!b.behindContent)-Number(!!a.behindContent)) : entries;
    const ordered=[...(page.backgroundImages??[]).map((item,index)=>[index,item]),...foreground];
    const isFreeNotesMarker=item=>item?.kind==='stroke' &&
      (item.sourceHighlighter==='freenotes' || item.freeNotesMarkerCompositing===true);
    const embedTransparencyGroup=async (layer,isolated=false)=>{
      const embedded=await pdf.embedPage(layer);
      await embedded.embed();
      pdf.context.lookup(embedded.ref).dict.set(PDFName.of('Group'),pdf.context.obj({
        S:'Transparency',CS:'DeviceRGB',...(isolated ? {I:true} : {}),
      }));
      return embedded;
    };
    let markerGroup;
    for (const [paintIndex,[index,item]] of ordered.entries()) {
      try {
        // displayPaths can clear the marker provenance when it adjusts width.
        const multiplyFreeNotesMarker=isFreeNotesMarker(item);
        const nextMarker=isFreeNotesMarker(ordered[paintIndex+1]?.[1]);
        if(multiplyFreeNotesMarker && nextMarker && !markerGroup) {
          markerGroup=(await PDFDocument.create()).addPage([width,height]);
        }
        const paths=displayPaths(item).flatMap(ink=>{
          if (ink.kind!=='stroke' || !ink.tapePattern || ink.tapePattern==='TAPE_FILL_STYLE_PURE_COLOR') return [ink];
          const [body,...marks]=tapePaths(ink);
          return [ink.tapeRect ? ink : body,...marks.map(mark=>({...mark,tapeRect:undefined}))];
        });
        for (const ink of paths) {
          if (ink.kind==='stroke' && ink.tapeRect && ink.tapePattern) {
            const [left,top,right,bottom]=ink.tapeRect;
            const corners=[[left,top],[right,top],[right,bottom],[left,bottom]].map(point);
            const path=corners.map((p,i)=>(i?'L ':'M ')+p.x+' '+(-p.y)).join(' ')+' Z';
            output.drawSvgPath(path,{x:0,y:0,color:rgbHex(ink.color),opacity:ink.opacity});
            continue;
          }
          if (ink.kind==='shape') {
            // Use the same outline as freehand ink for an unfilled native rectangle.
            // PDF viewers can snap thin stroked rectangles to the pixel grid.
            if (ink.notabilityShape && ['rectangle','square'].includes(ink.shapeType) &&
                ink.closed && !ink.path && ink.line==='solid' && ink.width>0 &&
                ink.opacity===1 && !ink.fillOpacity && ink.reviewPattern===undefined) {
              const scale=Math.min(display[0]/page.size[0],display[1]/page.size[1]);
              output.pushOperators(inkPath([...ink.points,ink.points[0]],point,()=>ink.width*scale/2,rgbHex(ink.color)));
              continue;
            }
            const points=ink.points.map(point);
            const path=ink.path ? ink.path.map(command => command.code + ' ' + command.points.map(pos=>{const p=point(pos);return p.x+' '+(-p.y);}).join(' ')).join(' ')
              : points.map((p,i)=>(i?'L ':'M ')+p.x+' '+(-p.y)).join(' ')+(ink.closed?' Z':'');
            output.drawSvgPath(path,{x:0,y:0,color:ink.fillOpacity>0?rgbHex(ink.fill):undefined,opacity:ink.fillOpacity,borderColor:ink.width>0?rgbHex(ink.color):undefined,borderOpacity:ink.opacity,borderWidth:ink.width,...(ink.width>0?dashOptions(ink):{})});
            continue;
          }
          const dashed=ink.kind==='stroke' && ink.points.length>1 && ['dashed','dotted'].includes(ink.line);
          const outlinedDash=dashed && (ink.blend || multiplyFreeNotesMarker || ink.airbrush || ink.widthFactors?.some(factor=>factor!==1));
          if (dashed && !outlinedDash) {
            const path=ink.points.map((pos,i)=>{const p=point(pos);return (i?'L ':'M ')+p.x+' '+(-p.y);}).join(' ');
            output.drawSvgPath(path,{x:0,y:0,borderColor:rgbHex(ink.color),borderWidth:ink.width,borderOpacity:ink.opacity,...dashOptions(ink)});
            continue;
          }
          if (ink.kind === 'image' || ink.kind === 'text') {
            const [left, top, right, bottom] = ink.glyphBounds ?? ink.rect;
            const dx = display[0]/page.size[0], dy = display[1]/page.size[1];
            const rotation = (ink.rotation ?? 0)*Math.PI/180;
            const position = ([u,v]) => {
              const a = u-(right+left)/2, b = v-(bottom+top)/2;
              return point([(left+right)/2+a*Math.cos(rotation)-b*Math.sin(rotation),(top+bottom)/2+a*Math.sin(rotation)+b*Math.cos(rotation)]);
            };
            const rotate=degrees(angle-(ink.rotation??0));
            if (ink.kind === 'image') {
              if (isPdf(ink.bytes)) {
                const source=await readPdf(ink.bytes);
                if (source.getPageCount()!==1) throw Error('矢量图片包含多页 PDF，无法确认应显示的页面');
                const imported=await copyPdfPageWithLayers(pdf,source,0,layersBySource);
                foldPdfAnnotationAppearances(imported,'矢量图片的 PDF 包含独立批注，嵌入时无法保留批注外观');
                const media=imported.getMediaBox(), crop=imported.getCropBox();
                const cropLeft=Math.max(media.x,crop.x), cropBottom=Math.max(media.y,crop.y);
                const cropRight=Math.min(media.x+media.width,crop.x+crop.width);
                const cropTop=Math.min(media.y+media.height,crop.y+crop.height);
                if (!(cropRight>cropLeft && cropTop>cropBottom)) throw Error('矢量图片的 PDF 裁切范围无效');
                const rotation=(imported.getRotation().angle%360+360)%360;
                const matrix={
                  0:[1,0,0,1,-cropLeft,-cropBottom],
                  90:[0,-1,1,0,-cropBottom,cropRight],
                  180:[-1,0,0,-1,cropRight,cropTop],
                  270:[0,1,-1,0,cropTop,-cropLeft],
                }[rotation];
                if (!matrix) throw Error('矢量图片的 PDF 旋转角度无效');
                const image=await pdf.embedPage(imported,{left:cropLeft,bottom:cropBottom,right:cropRight,top:cropTop},matrix);
                const swapsAxes=rotation===90||rotation===270;
                const opacity=ink.opacity??1;
                const sourceGroup=imported.node.lookupMaybe(PDFName.of('Group'),PDFDict);
                if (sourceGroup || opacity<1) {
                  await image.embed();
                  const group=sourceGroup?.clone(pdf.context) ?? pdf.context.obj({
                    S:'Transparency',CS:'DeviceRGB',I:true,
                  });
                  // Apply image opacity to the composite, independent of the notebook paper.
                  if (opacity<1) group.set(PDFName.of('I'),pdf.context.obj(true));
                  pdf.context.lookup(image.ref).dict.set(PDFName.of('Group'),group);
                }
                output.drawPage(image,{...position([left,bottom]),
                  xScale:(right-left)*dx/(swapsAxes?image.height:image.width),
                  yScale:(bottom-top)*dy/(swapsAxes?image.width:image.height),
                  rotate,opacity});
              } else {
                const image=await embedPicture(pdf,ink.bytes);
                const placement={...position([left,bottom]),
                  width:(right-left)*dx,height:(bottom-top)*dy,rotate,opacity:ink.opacity??1};
                if (image.imageRef) {
                  const {x,y,width,height,opacity}=placement;
                  const theta=rotate.angle*Math.PI/180;
                  const cos=Math.cos(theta), sin=Math.sin(theta);
                  const name=output.node.newXObject('Image',image.imageRef);
                  output.pushOperators(pushGraphicsState(),
                    concatTransformationMatrix(width*cos,width*sin,-height*sin,height*cos,x,y),
                    rectangle(0,0,1,1),clip(),endPath());
                  if (opacity!==1) {
                    const state=output.node.newExtGState('ImageOpacity',pdf.context.obj({Type:'ExtGState',ca:opacity}));
                    output.pushOperators(setGraphicsState(state));
                  }
                  output.pushOperators(drawObject(name),popGraphicsState());
                }
                else {
                  await image.embed();
                  output.drawImage(image,placement);
                }
              }
            } else if (ink.text || ink.backgroundColor) {
              const size=Math.min(10000,Math.max(1,ink.fontSize || 16));
              const color=ink.color ?? '#000000';
              if (ink.backgroundColor) {
                output.drawRectangle({...position([left,bottom]),width:(right-left)*dx,height:(bottom-top)*dy,
                  rotate,color:rgbHex(ink.backgroundColor),opacity:ink.backgroundOpacity??1});
              }
              if (!ink.text) continue;
              const highlighted=Boolean(ink.highlightColor || ink.runs?.some(run=>run.highlightColor));
              const richText=highlighted || ink.runs?.length || ink.lineHeight>0;
              if (typeof OffscreenCanvas !== 'undefined') {
                const canvas=new OffscreenCanvas(1,1), ctx=canvas.getContext('2d');
                const textWidth=right-left, textHeight=bottom-top;
                const glyph=ink.sourceType===48 && Array.from(ink.text).length===1 && ink.text.trim() && !highlighted && !ink.runs?.length;
                const scale=Math.min(glyph?6:2,4096/Math.max(textWidth,textHeight),Math.sqrt(750000/(textWidth*textHeight)));
                // Unit conversions can put an integral pixel extent just above
                // its boundary. Avoid adding a blank column or row that would
                // rescale the entire text image when placed back in the PDF.
                const canvasExtent=length=>Math.max(glyph?4:1,Math.ceil(length*scale-1e-9));
                canvas.width=canvasExtent(textWidth); canvas.height=canvasExtent(textHeight);
                if (!ctx) throw Error('浏览器无法绘制文字');
                ctx.scale(scale,scale);
                ctx.textBaseline='alphabetic';
                ctx.fillStyle=color;
                const paragraphs=ink.text.replaceAll('\r','').split('\n');
                if (glyph) {
                  // The source rectangle measures the glyph itself, including very flat marks like 一.
                  const face=String(ink.fontKey??'').replace(/[^\p{L}\p{N} _-]/gu,'');
                  const fallback=/楷|板书/.test(face)?'"Kaiti SC", KaiTi, STKaiti, serif':/宋/.test(face)?'"Songti SC", SimSun, serif':'"PingFang SC", sans-serif';
                  ctx.font=(ink.italic?'italic ':'')+(ink.bold?'bold ':'')+'128px '+(face?'"'+face+'", ':'')+fallback;
                  const metrics=ctx.measureText(ink.text);
                  const gw=metrics.actualBoundingBoxLeft+metrics.actualBoundingBoxRight;
                  const gh=metrics.actualBoundingBoxAscent+metrics.actualBoundingBoxDescent;
                  if (!(gw>0 && gh>0)) throw Error('无法测量手写识别文字');
                  ctx.setTransform((canvas.width-1)/gw,0,0,(canvas.height-1)/gh,.5,.5);
                  ctx.fillText(ink.text,metrics.actualBoundingBoxLeft,metrics.actualBoundingBoxAscent);
                } else if(richText) {
                  drawRichText(ctx,ink,textWidth,textHeight);
                } else {
                  function wrap(fontSize) {
                    ctx.font=canvasTextFont(ink,fontSize);
                    const lines=[];
                    for (const paragraph of paragraphs) {
                      let line='';
                      for (const ch of paragraph) {
                        if (line && ctx.measureText(line+ch).width>textWidth) {
                          lines.push(line.trimEnd());
                          line='';
                        }
                        line+=ch;
                      }
                      lines.push(line.trimEnd());
                    }
                    return lines;
                  }
                  let fontSize=Math.min(size,textHeight), lines=wrap(fontSize);
                  for (let attempt=0; attempt<20 && lines.length*fontSize*1.18>textHeight; attempt++) {
                    fontSize*=0.88;
                    lines=wrap(fontSize);
                  }
                  const stride=Math.min(fontSize*1.18,textHeight/lines.length);
                  ctx.textAlign=['center','right'].includes(ink.align)?ink.align:'left';
                  const anchor=ctx.textAlign==='center'?textWidth/2:ctx.textAlign==='right'?textWidth:0;
                  lines.forEach((line,i)=>{
                    const baseline=stride*i+Math.min(fontSize,stride)*0.82;
                    ctx.fillText(line,anchor,baseline,textWidth);
                    const length=Math.min(textWidth,ctx.measureText(line).width);
                    const start=anchor*(1-length/textWidth);
                    if(ink.underline) ctx.fillRect(start,baseline+fontSize*0.07,length,fontSize*0.055);
                    if(ink.strikethrough) ctx.fillRect(start,baseline-fontSize*0.3,length,fontSize*0.055);
                  });
                }
                const image=await pdf.embedPng(await (await canvas.convertToBlob()).arrayBuffer());
                await image.embed();
                output.drawImage(image,{...position([left,bottom]),width:textWidth*dx,height:textHeight*dy,rotate,
                  opacity:!glyph && richText ? 1 : ink.opacity??1});
              } else {
                if (highlighted) throw Error('此环境无法绘制文字高亮，需要支持 OffscreenCanvas 的浏览器');
                const font=await pdf.embedFont(StandardFonts.Helvetica);
                try { font.encodeText(ink.text.replace(/[\n\r]/g,'')); }
                catch { throw Error('此环境无法绘制该文字，需要支持 OffscreenCanvas 的浏览器'); }
                for (const [i,line] of ink.text.split('\n').entries()) {
                  output.drawText(line,{...position([left,top+size*(1+i*1.2)]),font,size:size*dy,rotate,color:rgbHex(color),opacity:ink.opacity??1});
                }
              }
            }
            continue;
          }
          if (ink.kind !== 'stroke') throw Error('此页面含有尚未支持的覆盖对象');
          const color = rgbHex(ink.color);
          const scale = Math.min(display[0] / page.size[0], display[1] / page.size[1]);
          const diameter = i => (ink.originalPdfInkWidths?.[i] ?? ink.width * (ink.widthFactors?.[i] ?? 1)) * scale;
          const multiply=ink.blend || multiplyFreeNotesMarker || (model.sourceFormat==='starnote' && ink.behindContent);
          const translucent = ink.opacity !== 1 || multiply;
          const overlay = translucent ? await PDFDocument.create() : null;
          const layer = overlay ? overlay.addPage([width,height]) : output;
          const local = position => {
            const p = point(position);
            return overlay ? {x:p.x-x,y:p.y-y} : p;
          };
          const runs=outlinedDash ? dashRuns(ink) : null;
          const paintInk=(page,factor)=>{
            if (runs) {
              for(const run of runs) page.pushOperators(inkPath(run,local,i=>ink.width*run[i][2]*scale*factor/2,color));
            } else if ((ink.pdfRoundStroke || ink.pdfButtStroke) && ink.line==='solid' && ink.points.length>1 && ink.points.length<=4096 &&
                ink.points.some(([x,y])=>x!==ink.points[0][0] || y!==ink.points[0][1]) &&
                ink.points.every((_,i)=>Math.abs(diameter(i)-diameter(0))<1e-9) && diameter(0)>0) {
              const [first,...rest]=ink.points.map(local);
              page.pushOperators(pushGraphicsState(),setStrokingColor(color),setLineWidth(diameter(0)*factor),
                setLineCap(ink.pdfButtStroke ? LineCapStyle.Butt : LineCapStyle.Round),
                setLineJoin(LineJoinStyle.Round),moveTo(first.x,first.y),
                ...rest.map(({x,y})=>lineTo(x,y)),strokePath(),popGraphicsState());
            } else page.pushOperators(inkPath(ink.points,local,i=>diameter(i)*factor/2,color));
          };
          if (ink.airbrush) {
            // Nested transparency groups soften the outer edge without seams
            // at overlapping segments of the same stroke.
            for (const [radius,opacity] of [[1,.16],[.88,.32],[.76,.58],[.64,1]]) {
              const ring=await PDFDocument.create(), mask=ring.addPage([width,height]);
              paintInk(mask,radius);
              const embeddedMask=await layer.doc.embedPage(mask);
              await embeddedMask.embed();
              layer.drawPage(embeddedMask,{opacity});
            }
          } else paintInk(layer,1);
          // A transparency group keeps joins of the same stroke from darkening.
          if (overlay) {
            if(markerGroup) {
              const embedded=await markerGroup.doc.embedPage(layer);
              await embedded.embed();
              markerGroup.drawPage(embedded,{opacity:ink.opacity});
            } else {
              const embedded=await embedTransparencyGroup(layer);
              output.drawPage(embedded,{x,y,opacity:ink.opacity,blendMode:multiply?BlendMode.Multiply:undefined});
            }
          }
        }
        if(markerGroup && !nextMarker) {
          // FreeNotes applies Multiply after compositing the translucent markers.
          output.drawPage(await embedTransparencyGroup(markerGroup,true),{x,y,blendMode:BlendMode.Multiply});
          markerGroup=undefined;
        }
      } catch (cause) {
        const reason = cause?.message ?? String(cause);
        const error = objectFailure(pageNumber,item.kind,item.kind==='image'?'无法保留图片：'+reason:reason);
        if (sourcePage !== pageNumber) error.objectIssue.sourcePage = sourcePage;
        error.objectIssue.object = index+1;
        error.objectIssue.sourceObjectId = item.sourceId ?? item.id ?? null;
        throw error;
      }
    }
    if (page.edits.length) {
      const error = objectFailure(pageNumber,'text','此页面含有尚未支持的文字对象');
      if (sourcePage !== pageNumber) error.objectIssue.sourcePage = sourcePage;
      throw error;
    }
    if (outputScale !== 1) scalePage(output,outputScale,outputScale);
  }
  relinkCopiedPages(copiesByDocument,linkTargetsByDocument,pdf.context,linkStats);
  const outputs=pdf.getPages();
  if (writePageBookmarks || preserveOutlines) {
    const bookmarked=outputs.flatMap((page,index)=>writePageBookmarks && model.pages[pages[index]-1].bookmarked
      ? [{page,number:index+1}] : []);
    const entries=bookmarked.map(({page,number})=>({title:PDFHexString.fromText('Page '+number),
      dest:pdf.context.obj([page.ref,'Fit']),children:[]}));
    if (preserveOutlines) entries.push(...copyPdfOutlineEntries(pdf,copiesByDocument,linkTargetsByDocument,linkStats));
    writePdfOutlines(pdf,entries);
  }
  const indices=new Map();
  for (const [i,no] of pages.entries()) if (!indices.has(no-1)) indices.set(no-1,i);
  for(const [i,no] of pages.entries()) for(const link of model.pages[no-1].links??[]) {
    const dest=outputs[link.target===no-1 ? i : indices.get(link.target)];
    const uri=typeof link.url==='string' && /^https?:[/][/]/i.test(link.url) ? link.url : null;
    if(!dest && !uri) {
      if (linkStats) {
        linkStats.omitted++;
        if (linkStats.byPage) linkStats.byPage[i]++;
        linkStats.details?.push({rect:link.rect,notebookTargetPage:Number.isInteger(link.target)?link.target+1:null,
          reason:'no-exportable-destination'});
      }
      continue;
    }
    const box=(page,[l,t,r,b])=>{
      const a=pagePoint(page,[l*outputScale,t*outputScale]);
      const z=pagePoint(page,[r*outputScale,b*outputScale]);
      return [Math.min(a.x,z.x),Math.min(a.y,z.y),Math.max(a.x,z.x),Math.max(a.y,z.y)];
    };
    const annot=pdf.context.obj({Type:'Annot',Subtype:'Link',Border:[0,0,0],
      Rect:box(outputs[i],link.rect),...(uri ? {A:{S:'URI',URI:PDFHexString.of([...new TextEncoder().encode(uri)].map(n=>n.toString(16).padStart(2,'0')).join(''))}} :
        {Dest:[dest.ref,'FitR',...box(dest,link.area)]})});
    outputs[i].node.addAnnot(pdf.context.register(annot));
  }
  const documentAttachments=[...(model.pdfDocumentAttachments??[]),
    ...pages.flatMap(number=>model.pages[number-1].pdfBackgroundDocumentAttachments??[])];
  for (const file of documentAttachments) {
    await pdf.attach(file.bytes,file.name,{mimeType:file.mimeType});
  }
  if (model.pdfNotebookAttachments?.length) {
    const existing=readPdfDocumentAttachments(pdf,{pageAnnotations:true,includeAnnotation:true});
    for (const file of model.pdfNotebookAttachments) {
      if (file.documentAttachment) {
        await pdf.attach(file.bytes,file.name,{mimeType:file.mimeType});
        continue;
      }
      const page=outputs[file.page-1];
      const [left,top,right,bottom]=file.rect.map(value=>value*outputScale);
      const a=pagePoint(page,[left,top]), b=pagePoint(page,[right,bottom]);
      const rect=[Math.min(a.x,b.x),Math.min(a.y,b.y),Math.max(a.x,b.x),Math.max(a.y,b.y)];
      const scaledFile={...file,rect:[left,top,right,bottom]};
      const original=file.originalPdfRect && {...file,rect:file.originalPdfRect.map(value=>value*outputScale)};
      const candidates=original ? existing.filter(item=>matchesPdfAttachment(item,original)) : [];
      const match=candidates.length===1 ? existing.indexOf(candidates[0]) :
        existing.findIndex(item=>matchesPdfAttachment(item,scaledFile));
      if (match>=0) {
        const [retained]=existing.splice(match,1);
        if (!matchesPdfAttachment(retained,scaledFile)) retained.annotation.set(PDFName.of('Rect'),pdf.context.obj(rect));
        continue;
      }
      const stream=pdf.context.register(pdf.context.flateStream(file.bytes,{Type:'EmbeddedFile',Subtype:PDFName.of(file.mimeType)}));
      const filename=PDFHexString.fromText(file.name);
      const spec=pdf.context.register(pdf.context.obj({Type:'Filespec',F:filename,UF:filename,EF:{F:stream,UF:stream}}));
      const annotation=pdf.context.obj({Type:'Annot',Subtype:'FileAttachment',Name:'PushPin',FS:spec,
        Rect:rect});
      page.node.addAnnot(pdf.context.register(annotation));
    }
  }
  if (documentAttachments.length || model.pdfNotebookAttachments?.some(file=>file.documentAttachment)) {
    await pdf.flush();
    normalizeEmbeddedFileNames(pdf);
  }
  if (pdfPageRecords) {
    await pdf.flush();
    pdfPageRecords.push(...outputs.map(pdfPageRecord));
  }
  return pdf.save();
}

function normalizeEmbeddedFileNames(pdf) {
  // The writer creates a flat name tree. Readers look up files by its unique,
  // byte-sorted keys. Keep the original filename in each file specification.
  const names=pdf.catalog.lookup(PDFName.of('Names'),PDFDict);
  const tree=names.lookup(PDFName.of('EmbeddedFiles'),PDFDict);
  const entries=tree.lookup(PDFName.of('Names'),PDFArray);
  const reserved=new Set(), used=new Set(), nextSuffix=new Map(), pairs=[];
  for (let i=0;i<entries.size();i+=2) reserved.add(entries.lookup(i).decodeText());
  for (let i=0;i<entries.size();i+=2) {
    const original=entries.lookup(i).decodeText();
    let key=original;
    if (used.has(key)) {
      let suffix=nextSuffix.get(original)??2;
      do {
        key=original+' ('+suffix+')';
        suffix++;
      }
      while (reserved.has(key) || used.has(key));
      nextSuffix.set(original,suffix);
    }
    used.add(key);
    const encoded=PDFHexString.fromText(key);
    pairs.push({encoded,ref:entries.get(i+1),hex:encoded.asString()});
  }
  pairs.sort((a,b)=>a.hex<b.hex ? -1 : a.hex>b.hex ? 1 : 0);
  tree.set(PDFName.of('Names'),pdf.context.obj(pairs.flatMap(({encoded,ref})=>[encoded,ref])));
}

export function matchesPdfAttachment(actual,expected) {
  return actual.page===expected.page && actual.name===expected.name && actual.mimeType===expected.mimeType &&
    sameBytes(actual.bytes,expected.bytes) && (!expected.rect ||
      expected.rect.every((value,axis)=>Math.abs(value-actual.rect?.[axis])<=0.02));
}
