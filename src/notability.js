import {readPdfInkWidths,writePdfInkWidths} from './pdf-ink-widths.js';
import {readEmbeddedFiles,writeEmbeddedFiles} from './embedded-files.js';
import {starPrimitive} from './starnote-geometry.js';
import {imageSize} from './image-size.js';
import {frame, keyedValues} from './objects.js';
import {concat, crc32, zipCompact} from './archive.js';
import {PlistObjectTable, readPlist, writePlist, PlistReal, UID} from './plist.js';
import {objectFailure,recordInkChange,displayPaths,documentModel,sheet,stroke,hexColor,starUnderlayMarker,paintBounds,paintBoundsIndex,mayOverlap} from './model.js';
import {readNotabilitySession} from './note-kind.js';
import {makePdfWithLinkReport, readPdf, pageSize, originalPdfForPages, sameBytes} from './pdf.js';
import {uuid, empty} from './wire.js';
import {tapePaths,reviewTape} from './starnote-ink.js';
import {StandardFontEmbedder,StandardFonts} from './vendor/pdf-lib.mjs';

const xmlEscape = value => String(value).replace(/[&<>"']/g, character => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;'
}[character]));

function base64(bytes) {
  let text = '';
  for (let i=0; i<bytes.length; i+=0x8000) text += String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(text);
}

async function recordingLibrary(recordings) {
  const rows = [];
  for (const [index, recording] of recordings.entries()) {
    const digest = await crypto.subtle.digest('SHA-512', recording.bytes);
    const {filepath, title, recordedAt, duration} = recording;
    const date = new Date(recordedAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const row = [
      '\t\t<key>'+String(index+1)+'</key>', '\t\t<dict>',
      '\t\t\t<key>assethash</key>', '\t\t\t<data>'+base64(new Uint8Array(digest))+'</data>',
      '\t\t\t<key>createddate</key>', '\t\t\t<date>'+date+'</date>',
      '\t\t\t<key>duration</key>', '\t\t\t<real>'+duration+'</real>',
      '\t\t\t<key>filepath</key>', '\t\t\t<string>'+xmlEscape(filepath)+'</string>',
      '\t\t\t<key>filesize</key>', '\t\t\t<integer>'+recording.bytes.length+'</integer>',
      '\t\t\t<key>filetype</key>', '\t\t\t<string>'+filepath.split('.').pop().toLowerCase()+'</string>',
      '\t\t\t<key>identifier</key>', '\t\t\t<integer>'+String(index+1)+'</integer>',
      '\t\t\t<key>name</key>', '\t\t\t<string>'+xmlEscape(title)+'</string>',
      '\t\t\t<key>userFacingName</key>', '\t\t\t<string></string>', '\t\t</dict>',
    ];
    rows.push(row.join('\n'));
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>application version</key>\n\t<string>7284</string>\n\t<key>library-format-version</key>\n\t<string>1.0</string>\n\t<key>recordings</key>\n\t<dict>\n'+rows.join('\n')+'\n\t</dict>\n</dict>\n</plist>\n';
}

function readShapePath(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const magic = view.getUint32(0, true), count = view.getUint32(4, true);
  if (![0, 0x48e5b325].includes(magic) || count < 2 || count > 20000 || bytes[8] !== 0 || count + 8 > bytes.length) return null;
  const commands = [];
  let offset = 8 + count;
  for (const code of bytes.subarray(8, offset)) {
    const arity = [1, 1, 2, 3, 0][code];
    if (arity === undefined || offset + arity * 16 > bytes.length) return null;
    const points = [];
    for (let n = 0; n < arity; n++) {
      const point = [view.getFloat64(offset, true), view.getFloat64(offset + 8, true)];
      if (!point.every(value => Math.abs(value) < 1e7)) return null;
      points.push(point);
      offset += 16;
    }
    commands.push({code: 'MLQCZ'[code], points});
  }
  return offset === bytes.length ? commands : null;
}

const uuidBytes=()=>Uint8Array.from(uuid().replaceAll('-','').match(/../g),part=>parseInt(part,16));
const markerIndexPath='notedesk/freenotes-marker-curves.v1.json';

function readMarkerIndex(bytes) {
  if (!bytes?.length || bytes.length>5_000_000) return new Set();
  try {
    const ids=JSON.parse(new TextDecoder().decode(bytes));
    if (Array.isArray(ids)) return new Set(ids.filter(id=>typeof id==='string' &&
      /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(id)));
  } catch { /* Optional metadata can be absent or damaged. */ }
  return new Set();
}

function archiveId(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length!==16 || !bytes.some(Boolean)) return {};
  const hex=Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
  const id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  return {sourceId:id,targetObjectId:id};
}

function shapeAppearance(item) {
  return JSON.stringify([item.kind,item.points,item.path,item.shapeType,item.closed,item.color,item.opacity,item.fill,
    item.fillOpacity,item.width,item.line,item.centerPath,item.penWidth,item.reviewPattern,
    item.rotation,item.blend,item.shadow,item.widthFactors]);
}

function notabilityGroupAppearance(item) {
  return JSON.stringify([shapeAppearance(item),item.notabilityCurveStyle,item.brush,item.highlighter,
    item.tapePattern,item.dashPattern,item.dashPhase,item.parallelSpacing,item.behindContent]);
}

// Native group children often have no UUID. Their position inside the combined
// drawing order identifies them without modifying the archived child objects.
const groupMemberId=(index,member)=>'ink-group/'+index+'/'+member;
function encodeGroup(native,index,top) {
  const record=readPlist(native.bytes,{preserveReals:true});
  const dy=top-native.top;
  if (dy!==0) {
    const group=record.inkGroup;
    const transform=(group.transform??[1,0,0,1,0,0]).slice();
    const y=transform[5] instanceof PlistReal ? transform[5].value : transform[5];
    transform[5]=new PlistReal(y+dy);
    record.inkGroup={...group,transform};
  }
  return writePlist({...record,index});
}

export function sameNotabilityGroup(before,after) {
  return before.scale===after.scale && before.width===after.width &&
    sameBytes(encodeGroup(before,after.index,after.top),encodeGroup(after,after.index,after.top));
}

export function sameNotabilityGroupMember(before,after) {
  if (notabilityGroupAppearance(before)===notabilityGroupAppearance(after)) return true;
  // Translating the group in document coordinates introduces double-precision
  // rounding when subtracting the new page origin. All paint attributes stay exact.
  const snap=(left,right)=>{
    if (!Array.isArray(left) || !Array.isArray(right) || left.length!==right.length) return right;
    return right.map((point,i)=>Array.isArray(point)?snap(left[i],point):
      typeof point==='number' && Math.abs(point-left[i])<1e-8 ? left[i] : point);
  };
  const path=(left,right)=>left?.length===right?.length ? right?.map((segment,i)=>({...segment,
    points:snap(left[i]?.points,segment.points)})) : right;
  return notabilityGroupAppearance(before)===notabilityGroupAppearance({...after,
    points:snap(before.points,after.points),path:path(before.path,after.path),
    centerPath:path(before.centerPath,after.centerPath)});
}

function relocateShape(original, top, scale) {
  const {record}=original;
  const factor=original.scale/scale;
  const dy=top-original.top*factor;
  if (Math.abs(factor-1)<1e-12 && Math.abs(dy)<1e-7) return record;
  // Only relocate geometry whose document-coordinate fields are understood.
  const pointKeys=['startPt','endPt','controlPoint1','controlPoint2'];
  const pathKeys=['strokePath','outlinePath'];
  const knownKeys=new Set([...pointKeys,...pathKeys,'points','rotatedRect','extremePoints',
    'rect','isClosed','options','appearance','uuid']);
  if (Object.keys(record).some(key=>!knownKeys.has(key)) || (record.options??0)!==0) return null;
  const moved={...record};
  const coordinate=n=>(n instanceof PlistReal?n.value:n)*factor;
  const pair=([x,y])=>[new PlistReal(coordinate(x)),new PlistReal(coordinate(y)+dy)];
  const isPair=value=>Array.isArray(value) && value.length===2 &&
    value.every(n=>Number.isFinite(n instanceof PlistReal?n.value:n));
  const isPoints=value=>Array.isArray(value) && value.every(isPair);
  for (const key of pointKeys) {
    if (!(key in record)) continue;
    if (!isPair(record[key])) return null;
    moved[key]=pair(record[key]);
  }
  if ('points' in record) {
    if (!isPoints(record.points)) return null;
    moved.points=record.points.map(pair);
  }
  for (const [key,field] of [['rotatedRect','corners'],['extremePoints','points']]) {
    if (!(key in record)) continue;
    const value=record[key];
    if (!value || Object.keys(value).length!==1 || !isPoints(value[field])) return null;
    moved[key]={[field]:value[field].map(pair)};
  }
  for (const key of pathKeys) {
    if (!(key in record)) continue;
    const commands=readShapePath(record[key]);
    if (!commands) return null;
    const bytes=record[key].slice();
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    for (let y=16+commands.length;y<bytes.length;y+=16) {
      view.setFloat64(y,view.getFloat64(y,true)*factor+dy,true);
      view.setFloat64(y-8,view.getFloat64(y-8,true)*factor,true);
    }
    if (!readShapePath(bytes)) return null;
    moved[key]=bytes;
  }
  moved.rect=[pair(record.rect[0]),record.rect[1].map(n=>new PlistReal(coordinate(n)))];
  const appearance={...record.appearance};
  if (appearance.strokeWidth!==undefined) appearance.strokeWidth=new PlistReal(coordinate(appearance.strokeWidth));
  moved.appearance=appearance;
  return moved;
}

function appendCurve(samples,diameters,a,b,c,d,leftWidth,rightWidth,depth=0) {
  const third=(start,end)=>(2*start+end)/3;
  const deviation=Math.max(Math.hypot(b[0]-third(a[0],d[0]),b[1]-third(a[1],d[1])),
    Math.hypot(c[0]-third(d[0],a[0]),c[1]-third(d[1],a[1])));
  // Straight segments already have an endpoint and a pressure sample at each end.
  if (deviation<=.04 || depth===8) {
    if (samples.length>=100000) throw Error('Notability 曲线采样点过多');
    samples.push(d);
    diameters.push(rightWidth);
    return;
  }
  const mid=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];
  const ab=mid(a,b),bc=mid(b,c),cd=mid(c,d),left=mid(ab,bc),right=mid(bc,cd),center=mid(left,right);
  const diameter=(leftWidth+rightWidth)/2;
  appendCurve(samples,diameters,a,ab,left,center,leftWidth,diameter,depth+1);
  appendCurve(samples,diameters,center,right,cd,d,diameter,rightWidth,depth+1);
}

export async function importNotability(files, name, {collectGroupFailures=false,collectCurveFailures=false,collectAppearanceFailures=false,keepCurveControls=false}={}) {
  const keys = [...files.keys()].filter(path => !path.startsWith('__MACOSX/') && /(^|\/)session\.plist$/i.test(path));
  if(keys.length!==1) throw Error('Notability 会话文件缺失或重复');
  const key=keys[0], root=key.slice(0,-'session.plist'.length);
  const pdfInkWidths=readPdfInkWidths(files,root);
  const markerIds=readMarkerIndex(files.get(root+markerIndexPath));
  const archive=readNotabilitySession(files.get(key)), objects=archive.$objects;
  const objectAt=objects instanceof PlistObjectTable ? objects.get : i=>objects[i];
  const value=v=>{
    if(!(v instanceof UID)) return v;
    if(v.index>=objects.length) throw Error('Notability 会话引用无效');
    return v.index ? objectAt(v.index) : null;
  };
  const dict=v=>value(v)??{};
  const array=v=>{const raw=value(v); return (Array.isArray(raw)?raw:value(raw?.['NS.objects'])??[]).map(value);};
  const archiveKeys=v=>{
    const raw=dict(v);
    if(Array.isArray(raw['NS.keys'])) return array(raw['NS.keys']).filter(key=>typeof key==='string');
    return Object.keys(raw).filter(key=>key!=='$class'&&!key.startsWith('NS.'));
  };
  const get=(v,k)=>{
    const raw=dict(v);
    if(Object.hasOwn(raw,k)) return value(raw[k]);
    const keys=array(raw['NS.keys']), index=keys.indexOf(k);
    if(index>=0) return array(raw)[index];
    for(const key of Object.keys(raw)) if(key.startsWith('NS.key.')&&value(raw[key])===k) return value(raw['NS.object.'+key.slice(7)]??raw['NS.value.'+key.slice(7)]);
  };
  const session=dict(archive.$top?.$0??archive.$top?.root), rich=dict(session.richText);
  if(!session.richText) throw Error('Notability 会话缺少笔记内容');
  function attributed(store, {visibleOnly=false}={}) {
    const backing=dict(store.NBAttributedBackingString);
    for(const item of [backing.NBAttributedBackingStringCodingKey,store.attributedString,backing.NBAttributedLayoutStringCodingKey]) {
      const text=get(item,'stringKey');
      const bytes=value(text?.['NS.bytes']);
      const content=typeof text==='string'?text:value(text?.['NS.string'])??(bytes instanceof Uint8Array?new TextDecoder().decode(bytes):'');
      if(content && (!visibleOnly || content.trim())) return {text:content, runs:array(get(item,'subRangesKey'))};
    }
    return {text:'', runs:[]};
  }
  function textPaint(raw, crossPlatform) {
    const color = dict(raw);
    const encoded=value(crossPlatform), bytes=value(color.NSRGB);
    const components=typeof encoded==='string' ? encoded.split(/[:,]/).map(Number) :
      bytes instanceof Uint8Array ? new TextDecoder().decode(bytes).trim().split(/\s+/).map(Number) : [];
    let rgb = ['UIRed','UIGreen','UIBlue'].map(key => value(color[key]));
    if (!rgb.every(Number.isFinite)) {
      const gray = value(color.UIWhite);
      if (Number.isFinite(gray)) rgb = [gray,gray,gray];
      else rgb=components.slice(0,3);
    }
    const alpha=value(color.UIAlpha)??components[3];
    if (rgb.length === 3 && rgb.every(Number.isFinite)) {
      return {color:hexColor(rgb.reduce((sum,n) => sum*256+Math.round(Math.min(1,Math.max(0,n))*255),0)),
        ...(Number.isFinite(alpha) ? {opacity:Math.min(1,Math.max(0,alpha))} : {})};
    }
  }
  function captionStyles(item, runs, text, scale, pageNumber) {
    const style = {fontSize:16*scale,color:'#000000',...textPaint(item.captionFontColor,item.captionFontColorCrossPlatform)};
    const size = value(item.captionFontSize), name = value(item.captionFontName);
    if (Number.isFinite(size) && size > 0) style.fontSize = size*scale;
    if (typeof name === 'string' && name) style.fontKey = name;
    if (value(item.captionIsUnderlined)) style.underline = true;
    const offsets = new Map([[0,0]]);
    let units = 0, count = 0;
    for (const character of text) offsets.set(units+=character.length,++count);
    const spans = [];
    let unknownStyleRange;
    const markUnknown=reason=>unknownStyleRange??={page:pageNumber,type:'Notability 富文本样式',reason};
    const runKeys=new Set(['subRangeRangeKey','subRangeFontKey','subRangeColorKey',
      'subRangeColorCrossPlatformKey','subRangeOtherAttributesKey']);
    const fontKeys=new Set(['NSFontNameAttribute','NSFontSizeAttribute']);
    const attributeKeys=new Set(['NSStrokeWidth','NSObliqueness','NSUnderline','NSStrikethrough']);
    for (const run of runs) {
      if(archiveKeys(run).some(key=>!runKeys.has(key))) {
        markUnknown('文字样式区间包含尚未识别的字段，无法可靠保留富文本');
      }
      const range = get(run,'subRangeRangeKey');
      let offset,length;
      if (typeof range === 'string') {
        const match=/^\{\s*(\d+)\s*,\s*(\d+)\s*\}$/.exec(range);
        if (match) [,offset,length]=match.map(Number);
      } else {
        offset=get(range,'location')??get(range,'offset');
        length=get(range,'length');
      }
      const start = offsets.get(offset), end = offsets.get(offset+length);
      if (!Number.isInteger(offset) || !Number.isInteger(length) || start === undefined || end === undefined || end <= start) {
        markUnknown('文字样式范围格式无效或未对齐 UTF-16 字符边界，无法可靠保留富文本');
        continue;
      }
      const span = {start,end};
      const font = get(run,'subRangeFontKey'), other = get(run,'subRangeOtherAttributesKey');
      if(archiveKeys(font).some(key=>!fontKeys.has(key)) || archiveKeys(other).some(key=>!attributeKeys.has(key))) {
        markUnknown('文字样式区间包含尚未识别的字体或装饰属性，无法可靠保留富文本');
      }
      const fontSize = get(font,'NSFontSizeAttribute'), face = get(font,'NSFontNameAttribute');
      if (Number.isFinite(fontSize) && fontSize > 0) span.fontSize = fontSize*scale;
      if (typeof face === 'string' && face) span.fontKey = face;
      const paint=textPaint(get(run,'subRangeColorKey'),get(run,'subRangeColorCrossPlatformKey'));
      if (paint) {
        span.color=paint.color;
        if (paint.opacity!==undefined && paint.opacity!==(style.opacity??1)) span.opacity=paint.opacity;
      }
      for (const [property,key] of [['bold','NSStrokeWidth'],['italic','NSObliqueness'],['underline','NSUnderline'],['strikethrough','NSStrikethrough']]) {
        const setting = get(other,key);
        if (Number.isFinite(setting)) span[property] = property === 'bold' ? setting < 0 : Boolean(setting);
      }
      if (Object.keys(span).length > 2) spans.push(span);
    }
    spans.sort((a,b) => a.start-b.start);
    if (spans.length === 1 && spans[0].start === 0 && spans[0].end === count) {
      const {start,end,...fullStyle} = spans[0];
      Object.assign(style,fullStyle);
    } else if (spans.length) {
      let cursor = 0;
      style.runs = spans.flatMap(span => {
        const start = Math.max(cursor,span.start);
        if (span.end <= start) return [];
        cursor = span.end;
        return [{...span,start}];
      });
    }
    return {...style,...(unknownStyleRange?{notabilityUnknownTextStyle:unknownStyleRange}:{})};
  }
  const paperModel = dict(session.NBNoteTakingSessionDocumentPaperLayoutModelKey);
  const attributes = dict(paperModel.documentPaperAttributes);
  const landscape = value(attributes.paperOrientation) === 'landscape';
  // Blank pages have no PDF MediaBox. Read their orientation from the paper
  // model before assigning objects to pages in document coordinates.
  const paperSizes = {letter:[612,792],a4:[595.28,841.89],legal:[612,1008],a3:[841.89,1190.55]};
  const paperSize = String(value(attributes.paperSize)??'').toLowerCase();
  const physical = paperSizes[paperSize] ?? [612,803.25];
  const blankSize = landscape ? [physical[1],physical[0]] : [612,803.25];
  const width=value(dict(rich.reflowState).pageWidthInDocumentCoordsKey)??768, height=width*blankSize[1]/blankSize[0];
  if(!(width>=100&&width<=10000)) throw Error('Notability 页面尺寸无效');
  const richLayout=array(rich.pageLayoutArray);
  const paperLayout=array(paperModel.pageLayoutArray);
  const directPdfName=entry=>get(entry,'kPageLayoutPDFFileNameKey');
  const referencedPdfName=entry=>get(get(entry,'kPageLayoutPDFFileKey'),'pdfFileName');
  const pdfName=entry=>directPdfName(entry) || referencedPdfName(entry);
  for (const layout of [richLayout,paperLayout]) {
    for (const [index,entry] of layout.entries()) {
      const direct=directPdfName(entry), embedded=referencedPdfName(entry);
      if (direct && embedded && direct!==embedded) {
        throw objectFailure(index+1,'Notability PDF 底图','同一页的两条 PDF 底图引用存在文件名冲突');
      }
    }
  }
  const pdfPage=entry=>get(entry,'kPageLayoutPDFPageNumberKey');
  const pageNumber=entry=>get(entry,'kPageLayoutDocumentPageNumberKey');
  // Native blank pages use NSNotFound (Int64.max) as their PDF page number.
  const refersToPdf=entry=>pdfName(entry) || get(entry,'kPageLayoutPDFFileKey') ||
    (pdfPage(entry)>0 && pdfPage(entry)!==Number(9223372036854775807n));
  let layout=richLayout.length ? richLayout : paperLayout;
  let canUsePaperNames=false;
  if (richLayout.length && paperLayout.length &&
      (richLayout.some(refersToPdf) || paperLayout.some(refersToPdf))) {
    const mismatch=richLayout.findIndex((entry,index)=>{
      const other=paperLayout[index];
      if (!other) return false;
      const name=pdfName(entry), otherName=pdfName(other);
      return pageNumber(entry)!==index+1 || pageNumber(other)!==index+1 ||
        Boolean(refersToPdf(entry))!==Boolean(refersToPdf(other)) ||
        (refersToPdf(entry) && pdfPage(entry)!==pdfPage(other)) ||
        (name && otherName && name!==otherName);
    });
    if (mismatch!==-1 || !paperLayout.every((entry,index)=>pageNumber(entry)===index+1)) {
      throw objectFailure(mismatch===-1 ? null : mismatch+1,'Notability 页面布局',
        '笔记的两套 PDF 页面布局不一致，无法确定底图页序');
    }
    canUsePaperNames=true;
    // The longer layout extends the shared ordered prefix. Keep the richer rows there.
    if (paperLayout.length>richLayout.length) layout=[...richLayout,...paperLayout.slice(richLayout.length)];
  }
  const pages=[], offsets=[0], papers=new Map();
  if (!layout.length && (array(rich.pdfFiles).length || [...files.keys()].some(path=>
    path.startsWith(root+'PDFs/') && /[.]pdf$/i.test(path)))) {
    throw objectFailure(null,'Notability 页面布局','笔记含有 PDF 底图，但缺少页面布局，无法确定底图页序');
  }
  if(layout.length>3000) throw Error('Notability 页数超过限制');
  if (layout.some(refersToPdf)) {
    const mismatch=layout.findIndex((entry,index)=>{
      const number=pageNumber(entry);
      return number!=null && number!==index+1;
    });
    if (mismatch!==-1) {
      throw objectFailure(mismatch+1,'Notability 页面布局',
        '文档页码 '+pageNumber(layout[mismatch])+' 与页面记录顺序不一致，无法确定 PDF 底图页序');
    }
  }
  const resolvedPdfName=(entry,index)=>pdfName(entry) || (canUsePaperNames && pdfName(paperLayout[index]));
  const pdfLayout=layout.some(resolvedPdfName);
  const makeBlank=()=>sheet(pages.at(-1)?.size??blankSize);
  for(const [index,entry] of layout.entries()) {
    const file=resolvedPdfName(entry,index);
    const pdfPageNumber=pdfPage(entry);
    if (!file && refersToPdf(entry)) {
      throw objectFailure(pages.length+1,'Notability PDF 底图','页面引用了 PDF，但缺少可读取的底图文件名');
    }
    if(file) {
      try {
        if (!papers.has(file)) {
          const expected=root+'PDFs/'+file;
          const candidates=files.has(expected) ? [expected] : [...files.keys()].filter(key=>key.endsWith('/PDFs/'+file));
          if (candidates.length>1) throw Error('Notability 存在多个同名 PDF 底图，无法确定页面来源');
          const [resource]=candidates;
          if (!resource) throw Error('Notability 缺少 PDF 底图');
          const originalBytes=files.get(resource);
          papers.set(file,{pdf:await readPdf(originalBytes),originalBytes,resource});
        }
      } catch (error) {
        throw objectFailure(pages.length+1,'Notability PDF 底图',error.message);
      }
      const background=papers.get(file), index=pdfPageNumber-1;
      if(!Number.isInteger(index)||index<0||index>=background.pdf.getPageCount())
        throw objectFailure(pages.length+1,'Notability PDF 底图','Notability 底图页码无效');
      pages.push(sheet(pageSize(background.pdf.getPage(index)),{...background,index}));
    } else pages.push(makeBlank());
    const {size}=pages.at(-1);
    offsets.push(offsets.at(-1)+size[1]*width/size[0]);
  }
  if(!pages.length) pages.push(makeBlank());
  const metrics = y => {
    let page=pdfLayout?0:Math.max(0,Math.floor(y/height));
    if(pdfLayout) while(page+1<pages.length&&offsets[page+1]<=y) page++;
    if(!(page<3000)) throw Error('Notability 对象页码无效');
    while(pages.length<=page) pages.push(makeBlank());
    return {page,scale:pages[page].size[0]/width,top:pdfLayout?offsets[page]:page*height};
  };
  const xy=raw=>String(value(raw)??'').match(/[-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?/gi)?.map(Number)??[];
  const textLayout={kind:'text',color:'#000000'};
  for(const item of array(rich.mediaObjects).sort((a,b)=>(value(a.zIndex)??0)-(value(b.zIndex)??0))) {
    const ids=archiveId(value(dict(item.UUID)['NS.uuidbytes']));
    const [u,v]=xy(item.documentContentOrigin??item.documentOrigin), [w,h]=xy(item.unscaledContentSize);
    const {page,scale,top}=metrics(v);
    const angle = value(item.rotationDegrees);
    const radians = Number.isFinite(angle) ? angle % (2*Math.PI) : 0;
    const rotation=radians*180/Math.PI;
    const x=(u+width/38.4)*scale, y=(v-top)*scale;
    if(item.textStore) {
      const store=dict(item.textStore);
      const {text,runs}=attributed(store);
      const align=['left','center','right','justify'][value(store.formattedStringTextAlignmentKey)];
      const dx = Math.cos(radians), dy = Math.sin(radians);
      if(text) pages[page].annotations.push({...textLayout,...ids,text,...(align?{align}:{}),notabilityCaption:true,...captionStyles(item,runs,text,scale,page+1),
        rect:frame(x+5*(dx-dy)*scale,y+5*(dy+dx)*scale,w*scale,h*scale),rotation});
    } else {
      const figure=dict(item.figure), image=dict(figure.FigureBackgroundObjectKey), snapshot=dict(image.kImageObjectSnapshotKey);
      const path=value(snapshot.relativePath), raw=files.get(root+path);
      const media={kind:'image',...ids,rect:frame(x,y,w*scale,h*scale),rotation};
      if (!raw?.length) {
        const reason='缺少可读取的快照，需要配套 PDF 保留原始外观';
        const error=objectFailure(page+1,'Notability 图片或媒体',reason);
        if (ids.sourceId) error.objectIssue.sourceObjectId=ids.sourceId;
        if (!collectAppearanceFailures) {
          error.pageCount=pages.length;
          throw error;
        }
        media.notabilityMissingSnapshot=error.objectIssue;
      } else {
        media.bytes=raw;
      }
      pages[page].annotations.push(media);
    }
  }
  const bodyText=attributed(rich,{visibleOnly:true}).text;
  const inkGroups=[], activeGroups=[], groupFailures=[], curveFailures=[];
  const curveAnchors=[];
  let inkCount=0;
  function appendInk(page,item) {
    pages[page].annotations.push(item);
    inkCount++;
    for (const group of activeGroups) group.members.push({page:page+1,modelObject:pages[page].annotations.length,kind:item.kind});
  }
  let tapeCount = 0;
  const ink=dict(dict(rich['Handwriting Overlay']).SpatialHash);
  const decodeMeta = raw => raw instanceof Uint8Array ? (raw.length ? readPlist(raw) : {}) : raw ?? {};
  function readInk(ink, resolve, transform = [1,0,0,1,0,0], depth = 0) {
    if (depth>=12) throw Error('笔迹组层级过深');
    const rawShapes=resolve(ink.shapes);
    const shapeTable=decodeMeta(rawShapes);
    const originalShapes=depth===0 && rawShapes instanceof Uint8Array && rawShapes.length
      ? readPlist(rawShapes,{preserveReals:true}).shapes : undefined;
    const review = decodeMeta(resolve(ink.reviewPattern)).reviewPattern ?? {};
    let dashTable={};
    let unreadableDashTable=false;
    try {
      const metadata=decodeMeta(resolve(ink.dashStyles));
      const patterns=metadata?.objectPatterns;
      unreadableDashTable=!metadata || typeof metadata!=='object' || Array.isArray(metadata) ||
        (patterns!==undefined && (!patterns || typeof patterns!=='object' || Array.isArray(patterns) || patterns instanceof Uint8Array));
      if (!unreadableDashTable) dashTable=patterns??{};
    } catch {
      unreadableDashTable=true;
    }
    const slots=new Map();
    for(const [i,shape] of (shapeTable.shapes??[]).entries()) {
      const index=shapeTable.indices?.[i]??i;
      if(!slots.has(index)) slots.set(index,[]);
      slots.get(index).push([shapeTable.kinds?.[i],shape,originalShapes?.[i]]);
    }
    const [a,b,c,d,tx,ty]=transform;
    const mapped=([x,y])=>[a*x+c*y+tx,b*x+d*y+ty];
    const thickness=Math.sqrt(Math.abs(a*d-b*c));
    const groups=new Map();
    try {
      const container=resolve(ink.groupsArrays);
      const entries=Array.isArray(container)?container:resolve(container?.['NS.objects']);
      if (container && !Array.isArray(entries)) throw Error('无法解析笔迹组列表');
      for (const raw of entries??[]) {
        const bytes=resolve(raw), group=decodeMeta(bytes);
        if (!Number.isInteger(group.index)||group.index<0||!group.inkGroup) throw Error('笔迹组索引无效');
        if (!groups.has(group.index)) groups.set(group.index,[]);
        groups.get(group.index).push({group:group.inkGroup,index:group.index,bytes});
      }
    } catch (error) {
      const failure=objectFailure(pdfLayout && pages.length===1 ? 1 : null,'Notability 笔迹组',error.message);
      if (!collectGroupFailures || !pdfLayout || depth>0) throw failure;
      groupFailures.push(failure.objectIssue);
    }
    function addGroup({group,index,bytes}) {
      const children=group.inkGroupObjects;
      const trace={group:inkGroups.length+1,depth:depth+1,childCount:children?.length,members:[],
        groupingPreserved:false,clientEditing:'not-tested'};
      inkGroups.push(trace);
      activeGroups.push(trace);
      try {
        if (!Array.isArray(children) || !children.length) throw Error('缺少笔迹组成员');
        readMembers(group);
        const first=trace.members[0];
        if (depth===0 && groups.get(index)?.length===1 && bytes instanceof Uint8Array && !group.isCustomSticker &&
            (group.eventID==null || group.eventID===4294967295) && trace.members.length===children.length &&
            trace.members.every((m,i)=>m.page===first.page && m.modelObject===first.modelObject+i)) {
          const page=pages[first.page-1];
          const items=page.annotations.slice(first.modelObject-1,first.modelObject-1+children.length);
          const native={bytes,index,width,scale:page.size[0]/width,
            top:pdfLayout?offsets[first.page-1]:(first.page-1)*height,signatures:items.map(notabilityGroupAppearance)};
          for (const [i,item] of items.entries()) {
            item.notabilityGroupPart={native,member:i};
            item.targetObjectId=groupMemberId(index,i);
          }
        }
      } catch (error) {
        const failure=error.objectIssue ? error : objectFailure(pdfLayout && pages.length===1 ? 1 : null,
          'Notability 笔迹组','第 '+trace.group+' 组：'+error.message);
        // Blank notebooks can grow beyond their layout. Only a fixed PDF layout
        // provides a complete set of pages when a child has no coordinates.
        if (!collectGroupFailures || !pdfLayout || depth>0) throw failure;
        trace.incomplete=true;
        groupFailures.push({...failure.objectIssue,group:trace.group});
      } finally {
        activeGroups.pop();
      }
    }
    function readMembers(group) {
      const [e,f,g,h,u,v]=group.transform??[1,0,0,1,0,0];
      const combined=[a*e+c*f,b*e+d*f,a*g+c*h,b*g+d*h,a*u+c*v+tx,b*u+d*v+ty];
      if(!combined.every(n=>Math.abs(n)<1e12)) throw Error('笔迹组坐标无效');
      for(const [index,child] of group.inkGroupObjects.entries()) {
        const before=inkCount;
        if(child.type===1) {
          const nested=keyedValues(child.object instanceof Uint8Array?child.object:Uint8Array.from(child.object));
          readInk(nested.value(nested.root.SpatialHash)??nested.root,nested.value,combined,depth+1);
        } else if(child.type===2) {
          readInk({shapes:child.object},v=>v,combined,depth+1);
        } else throw Error('不支持的笔迹组对象 '+child.type);
        if (inkCount===before) throw Error('第 '+(index+1)+' 个成员未解析出任何笔迹或图形');
      }
    }
    const paint = (raw,fallback) => {
      const rgba=raw?.rgba;
      if (!Array.isArray(rgba) || rgba.length!==4) return fallback;
      return [hexColor(rgba.slice(0,3).reduce((v,c)=>256*v+Math.round(Math.max(0,Math.min(1,c))*255),0)),Math.max(0,Math.min(1,rgba[3]))];
    };
    function addShape(kind,shape,original) {
      const appearance=shape.appearance??{};
      let points=shape.startPt&&shape.endPt?[shape.startPt,shape.endPt]:shape.points;
      // Notability also stores quadratic and cubic Béziers as line objects.
      if (kind === 'line' && shape.startPt && shape.endPt && shape.controlPoint1) {
        const controls = [shape.startPt, shape.controlPoint1, shape.controlPoint2, shape.endPt].filter(Boolean);
        const length = controls.slice(1).reduce((sum,[x,y],i) =>
          sum + Math.hypot(x-controls[i][0],y-controls[i][1]),0);
        const steps = Math.min(2048,Math.max(24,Math.ceil(length/2)));
        points = Array.from({length:steps+1},(_,i) => {
          const t = i/steps;
          let row = controls;
          while (row.length > 1) {
            row = row.slice(1).map(([x,y],j) => [row[j][0]*(1-t)+x*t,row[j][1]*(1-t)+y*t]);
          }
          return row[0];
        });
      }
      let closed=Boolean(shape.isClosed), commands = null, silhouette = false, centerPath = null;
      if (kind === 'partialshape') {
        commands = readShapePath(shape.strokePath);
        silhouette = Boolean(commands);
        centerPath = readShapePath(shape.outlinePath);
        commands ??= centerPath;
        if (commands) points = commands.flatMap(command => command.points);
      }
      if (['circle','ellipse'].includes(kind) && shape.rotatedRect?.corners?.length===4) {
        const [a,b,,d]=shape.rotatedRect.corners;
        points=Array.from({length:48},(_,i)=>a.map((v,k)=>v+(b[k]-v)*(1+Math.cos(i*Math.PI/24))/2+(d[k]-v)*(1+Math.sin(i*Math.PI/24))/2));
        closed=true;
      }
      if(!points?.length) throw Error('此 Notability 笔记含有暂未支持的形状 '+kind);
      points=points.map(mapped);
      const ys=points.map(p=>p[1]);
      const {page,scale,top}=metrics((Math.min(...ys)+Math.max(...ys))/2);
      const [sourceColor,sourceOpacity]=paint(appearance.strokeColor,['#000000',1]);
      const [fill,fillOpacity]=paint(kind === 'line' ? null : appearance.fillColor,['#000000',0]);
      const color = appearance.strokeColor ? sourceColor : fillOpacity ? fill : sourceColor;
      const opacity = appearance.strokeColor ? sourceOpacity : fillOpacity || sourceOpacity;
      const place = ([x,y]) => [(x+width/38.4)*scale,(y-top)*scale];
      const mapPath = segments => segments?.map(command => ({
        code:command.code, points:command.points.map(p => place(mapped(p)))
      }));
      const path = mapPath(commands);
      const penWidth = (appearance.strokeWidth ?? 1) * scale * thickness;
      const dashStyle=appearance.dashStyle;
      const dash=dashStyle?.pattern;
      const unknownDashStyle=dashStyle!=null &&
        (Object.keys(dashStyle).length!==1 || ![0,1,2].includes(dash));
      const line = dash === 1 ? 'dashed' : dash === 2 ? 'dotted' : 'solid';
      const partial = kind === 'partialshape' ? {centerPath:mapPath(centerPath), penWidth} : {};
      // Notability can save a straight review tape in the shape table.
      const reviewPattern = appearance.reviewPattern ?? (appearance.style === 6 ? 1 : undefined);
      if (reviewPattern !== undefined) tapeCount++;
      const item={kind:'shape',...archiveId(shape.uuid),shapeType:kind,points:points.map(place),path,closed,color,opacity,
        fill:silhouette?color:fill,fillOpacity:silhouette?opacity:fillOpacity,
        ...partial, ...(unknownDashStyle ? {notabilityUnknownDashStyle:true} : {}), ...(reviewPattern === undefined ? {} : {reviewPattern}), line, width:silhouette?0:penWidth};
      if(kind === 'partialshape' && !path) {
        throw objectFailure(page+1,'Notability 复杂图形',
          '描边路径与中心路径均缺失或无法解析，不能确认图形视觉效果');
      }
      if (original && typeof kind==='string' && shape.rect?.length===2 &&
          shape.rect.every(pair=>Array.isArray(pair) && pair.length===2 && pair.every(Number.isFinite))) {
        const [[x,y],[w,h]]=shape.rect;
        item.notabilityShape={kind,record:original,top,scale,width,signature:shapeAppearance(item),
          bounds:[...place([x,y]),...place([x+w,y+h])]};
      }
      appendInk(page,item);
    }
    const flushShapes = order => {
      for (const item of slots.get(order)??[]) addShape(...item);
      for (const group of groups.get(order)??[]) addGroup(group);
      slots.delete(order); groups.delete(order);
    };
    const bytes=k=>resolve(ink[k])??empty;
    const data=k=>{const raw=bytes(k);return new DataView(raw.buffer,raw.byteOffset,raw.byteLength);};
    const lengths=data('curvesnumpoints'), points=data('curvespoints'), widths=data('curveswidth'), weights=data('curvesfractionalwidths');
    const hasPressureSamples=weights.byteLength>0 || resolve(ink.numfractionalwidths)>0;
    const colors=bytes('curvescolors'), styles=bytes('curvesstyles');
    const ids=bytes('curveUUIDs');
    let at=0, pressure=0, order=0;
    for(let i=0;i<lengths.byteLength/4;i++) {
      while(slots.has(order)||groups.has(order)) flushShapes(order++);
      order++;
      const count=lengths.getUint32(i*4,true), step=(count-1)%3===0?3:1;
      if(!count||count>300000||(at+count)*8>points.byteLength||i*4+4>colors.length) throw Error('Notability 笔迹数据不完整');
      const samples=[], diameters=[];
      let low=Infinity, high=-Infinity;
      const base=widths.getFloat32(i*4,true);
      const firstPoint=at, firstPressure=pressure;
      const point=n=>{
        const p=mapped([points.getFloat32((firstPoint+n)*8,true),points.getFloat32((firstPoint+n)*8+4,true)]);
        if (!p.every(v=>Number.isFinite(v)&&Math.abs(v)<1e9)) throw Error('Notability 笔迹坐标无效');
        return p;
      };
      for(let n=0;n<count;n+=step) {
        const endpoint=point(n), y=endpoint[1];
        low=Math.min(low,y);high=Math.max(high,y);
        const diameter=base*(pressure*4<weights.byteLength?weights.getFloat32(pressure*4,true):1);
        pressure++;
        if (step===3 && n>0) appendCurve(samples,diameters,samples.at(-1),point(n-2),point(n-1),endpoint,diameters.at(-1),diameter);
        else {
          samples.push(endpoint);
          diameters.push(diameter);
        }
      }
      at+=count;
      const y=(low+high)/2;
      const {page,scale,top}=metrics(y);
      if (hasPressureSamples && pressure*4>weights.byteLength) {
        const failure=objectFailure(page+1,'Notability 笔迹宽度','第 '+(i+1)+' 条曲线缺少逐点宽度采样，无法恢复原始线宽');
        if (!collectCurveFailures || depth>0) throw failure;
        const idsMatch=ids instanceof Uint8Array && ids.length===lengths.byteLength*4;
        const sourceObjectId=idsMatch ? archiveId(ids.subarray(i*16,i*16+16)).sourceId : undefined;
        const issue={...failure.objectIssue,curve:i+1,...(sourceObjectId ? {sourceObjectId} : {})};
        const padding=Math.max(2,base*scale*thickness);
        if (Number.isFinite(padding) && colors[i*4+3]>0) {
          const bounds=[Infinity,Infinity,-Infinity,-Infinity];
          for (let n=0;n<count;n++) {
            const [x,y]=mapped([points.getFloat32((firstPoint+n)*8,true),points.getFloat32((firstPoint+n)*8+4,true)]);
            const pageX=(x+width/38.4)*scale, pageY=(y-top)*scale;
            bounds[0]=Math.min(bounds[0],pageX-padding);
            bounds[1]=Math.min(bounds[1],pageY-padding);
            bounds[2]=Math.max(bounds[2],pageX+padding);
            bounds[3]=Math.max(bounds[3],pageY+padding);
          }
          if (bounds.every(Number.isFinite) && bounds[0]>=0 && bounds[1]>=0 &&
              bounds[2]<=pages[page].size[0] && bounds[3]<=pages[page].size[1]) issue.curveBoundsPt=bounds;
        }
        // Only use known visible samples on solid opaque ink as a local check.
        if (issue.curveBoundsPt && styles[i]===3 && colors[i*4+3]===255 &&
            !unreadableDashTable && !Object.hasOwn(dashTable,i)) {
          let anchor, anchorWidth=0.75;
          const available=Math.min(pressure,Math.floor(weights.byteLength/4))-firstPressure;
          for (let sample=0;sample<available;sample++) {
            const sampleWidth=base*scale*thickness*weights.getFloat32((firstPressure+sample)*4,true);
            if (Number.isFinite(sampleWidth) && sampleWidth>=anchorWidth) {
              anchor=point(sample*step);
              anchorWidth=sampleWidth;
            }
          }
          if (anchor) {
            const x=(anchor[0]+width/38.4)*scale, y=(anchor[1]-top)*scale;
            const radius=Math.max(2,anchorWidth/2+1);
            curveAnchors.push({issue,bounds:[x-radius,y-radius,x+radius,y+radius],afterIndex:pages[page].annotations.length});
          }
        }
        curveFailures.push(issue);
        continue;
      }
      if(i>=styles.length) throw objectFailure(page+1,'Notability 笔迹样式','曲线样式记录缺失，无法判断原笔刷外观');
      const color=(colors[i*4]<<16)|(colors[i*4+1]<<8)|colors[i*4+2];
      const item=stroke(samples.map(([x,y])=>[(x+width/38.4)*scale,(y-top)*scale]),diameters.map(d=>d*scale*thickness),hexColor(color),colors[i*4+3]/255,styles[i]===4);
      item.notabilityCurveStyle=styles[i];
      // Native exports use style 4 for blended curves. Keep its provenance
      // distinct from an arbitrary blend flag on a cross-format stroke.
      if (styles[i] === 4) item.notabilityBlendedCurve = true;
      else if (styles[i] !== 3 && styles[i] !== 6) item.notabilityUnknownStyle = styles[i];
      const nativeReviewTape = styles[i] === 6 && review[i] === 1;
      if (nativeReviewTape) item.notabilityReviewTape = true;
      if (step===3 && (keepCurveControls || nativeReviewTape || samples.length>pressure-firstPressure) && pressure*4<=weights.byteLength) {
        item.notabilityCurve={
          controls:Array.from({length:count},(_,n)=>{
            const offset=(firstPoint+n)*8;
            const [x,y]=mapped([points.getFloat32(offset,true),points.getFloat32(offset+4,true)]);
            return [(x+width/38.4)*scale,(y-top)*scale];
          }),
          width:base*scale*thickness,
          fractions:Array.from({length:pressure-firstPressure},(_,n)=>weights.getFloat32((firstPressure+n)*4,true)),
          points:item.points.map(point=>point.slice()),
          widthFactors:item.widthFactors.slice(), peak:item.width,
        };
      }
      if (ids instanceof Uint8Array && ids.length===lengths.byteLength*4) {
        Object.assign(item,archiveId(ids.subarray(i*16,i*16+16)));
      }
      if (styles[i] === 6 || Object.hasOwn(review,i)) {
        item.reviewPattern = review[i] ?? 1;
        tapeCount++;
      }
      const dash=dashTable[i];
      item.line=dash?.pattern===1?'dashed':dash?.pattern===2?'dotted':'solid';
      if (unreadableDashTable) item.notabilityUnknownDashStyle=true;
      else if (Object.hasOwn(dashTable,i)) {
        const known=!!dash && Object.keys(dash).length===1 && [0,1,2].includes(dash.pattern);
        if (!known) item.notabilityUnknownDashStyle=true;
        else if (dash.pattern!==0) item.notabilityDashPattern=dash.pattern;
      }
      const saved=pdfInkWidths.get(item.sourceId);
      if (saved && depth===0 && a===1 && b===0 && c===0 && d===1 && tx===0 && ty===0 &&
          styles[i]===3 && item.line==='solid' && !item.notabilityUnknownDashStyle && item.reviewPattern===undefined &&
          // PDF page dimensions can round by one unit in the last place.
          Number.isFinite(saved.scale) && Math.abs(saved.scale-scale)<=2*Number.EPSILON*scale &&
          pressure*4<=weights.byteLength &&
          samples.length===pressure-firstPressure) {
        const record=crc32(bytes('curvespoints').subarray(firstPoint*8,at*8));
        const widthRecord=crc32(bytes('curveswidth').subarray(i*4,i*4+4),record);
        if (crc32(bytes('curvesfractionalwidths').subarray(firstPressure*4,pressure*4),widthRecord)===saved.record) {
          if (Array.isArray(saved.widths) && saved.widths.length===samples.length &&
              saved.widths.every(value=>Number.isFinite(value) && value>=0 && value<100000) && saved.widths.some(value=>value>0)) {
            item.originalPdfInkWidths=saved.widths;
          }
          if (saved.roundStroke===true) item.pdfRoundStroke=true;
          if (saved.buttStroke===true) item.pdfButtStroke=true;
          if (Number.isFinite(saved.freeNotesSourceWidth) && saved.freeNotesSourceWidth>0 && saved.freeNotesSourceWidth<100000) {
            item.freeNotesCompanionSourceWidth=saved.freeNotesSourceWidth;
          }
        }
      }
      // Width is already in target units. Only restore PDF compositing provenance.
      if (item.notabilityBlendedCurve && item.reviewPattern===undefined &&
          !item.notabilityUnknownDashStyle && markerIds.has(item.targetObjectId)) {
        item.freeNotesMarkerCompositing=true;
      }
      appendInk(page,item);
    }
    for (const index of [...new Set([...slots.keys(),...groups.keys()])].sort((a,b)=>a-b)) flushShapes(index);
    if(at*8!==points.byteLength) throw Error('Notability 笔迹数据不完整');
  }
  readInk(ink,value);
  for (const {issue,bounds,afterIndex} of curveAnchors) {
    // A later object can legitimately hide this sample in the companion PDF.
    const foreground=pages[issue.page-1].annotations.slice(afterIndex);
    if (!foreground.some(item=>mayOverlap(bounds,paintBounds(item)))) issue.curveAnchorBoundsPt=bounds;
  }
  const model=documentModel(name,pages,originalPdfForPages(pages));
  model.sourceFormat='note';
  if (bodyText) {
    const page=layout.length===1 && pages.length===1 ? 1 : null;
    const reason=page===null
      ? '无法可靠确定正文的分页和原始排版'
      : '无法可靠确定正文的原始排版';
    const failure=objectFailure(page,'Notability 正文',reason);
    if (!collectAppearanceFailures) {
      failure.message+='。请添加同一本 Notability 笔记导出的配套 PDF';
      failure.pageCount=pages.length;
      throw failure;
    }
    model.notabilityBodyText={text:bodyText,issue:failure.objectIssue};
  }
  if (curveFailures.length) model.notabilityCurveFailures=curveFailures;
  model.notabilityPageWidth=width;
  model.warnings=[];
  if (inkGroups.length || groupFailures.length) {
    model.notabilityInkGroups=inkGroups;
    if (groupFailures.length) model.notabilityGroupFailures=groupFailures;

  }
  const grid = value(attributes.lineStyle2) === 'Grid:true:false:0.5';
  const oldGrid = value(session.paperIndex) === 12 && value(session.paperLineStyle) === 5;
  for (const [index,page] of pages.entries()) {
    const entry = layout[index];
    if (entry && get(entry,'kPageLayoutPageIsBookmarkedKey')) page.bookmarked = true;
    if (!page.paper && (grid || oldGrid)) page.paperTemplate = 'notability-legacy-grid';
  }
  if (!pdfLayout && !grid && !oldGrid && (value(session.paperLineStyle) || paperModel.documentPaperAttributes)) {
    model.warnings.push('尚未识别此纸张样式，线格可能缺失');
  }
  const audioFiles=new Map([...files].filter(([path])=>path.startsWith(root+'Recordings/') &&
    /[.](m4a|wav|caf|mp3|aac)$/i.test(path)));
  const recordings=new Map();
  const library=files.get(root+'Recordings/library.plist');
  if(library) {
    const xml=new TextDecoder().decode(library);
    const entity=value=>value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi,(match,key)=>{
      if(key[0]!=='#') return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"})[key.toLowerCase()];
      const code=Number(key.slice(1).replace(/^x/i,'0x'));
      return code<=0x10ffff?String.fromCodePoint(code):'�';
    });
    const marker=xml.match(/<key>recordings<\/key>\s*<dict>/i);
    let block='';
    if(marker) {
      const start=marker.index+marker[0].length;
      let depth=1,end=-1;
      for(const tag of xml.slice(start).matchAll(/<\/?dict\b[^>]*>/gi)) {
        depth+=tag[0].startsWith('</')?-1:1;
        if(depth===0) {end=start+tag.index;break;}
      }
      if(end>=start) block=xml.slice(start,end);
    }
    for(const entry of block.split(/<key>\d+<\/key>\s*<dict>/i).slice(1)) {
      const fields=new Map();
      const tags=[...entry.matchAll(/<key>([^<]+)<\/key>\s*<(string|real|integer|date|data|true|false|dict|array)>/gi)];
      for(const field of tags) {
        const type=field[2].toLowerCase();
        if(!['string','real','integer','date'].includes(type)) continue;
        const start=field.index+field[0].length;
        const end=entry.indexOf('</'+type+'>',start);
        if(end>=0) fields.set(entity(field[1]),{type,value:entity(entry.slice(start,end).trim())});
      }
      const path=fields.get('filepath')?.value;
      const bytes=audioFiles.get(root+'Recordings/'+path);
      if(!bytes) continue;
      const date=Date.parse(fields.get('createddate')?.value??'');
      const duration=Number(fields.get('duration')?.value);
      recordings.set(path,{name:path,title:fields.get('name')?.value,bytes,
        ...(Number.isFinite(date)?{recordedAt:date}:{}),...(Number.isFinite(duration)?{duration}:{})});
      audioFiles.delete(root+'Recordings/'+path);
    }
  }
  model.recordings=[...recordings.values(),...[...audioFiles].map(([path,bytes])=>({name:path.split('/').at(-1),bytes}))];
  readEmbeddedFiles(model,files,root,'Notability');
  if (tapeCount) model.warnings.push(tapeCount+' 条遮字胶带按笔迹或形状读取，跨格式转换后可能无法点击揭开');
  return model;
}

const words=(values, floating)=>{
  const out=new Uint8Array(values.length*4), view=new DataView(out.buffer);
  values.forEach((n,i)=>floating?view.setFloat32(i*4,n,true):view.setUint32(i*4,n,true));
  return out;
};
function keyedArchive(build,key) {
  const objects=['$null',{}];
  const add=value=>{objects.push(value);return new UID(objects.length-1);};
  const type=(name,...parents)=>add({$classname:name,$classes:[name,...parents,'NSObject']});
  objects[1]=build(add,type);
  return writePlist({$archiver:key==='$0'?'GLKeyedArchiver':'NSKeyedArchiver',$version:100000,$top:{[key]:new UID(1)},$objects:objects});
}
export function notabilityStrokePrimitive(ink,sourceFormat,transform) {
  if (ink?.kind!=='stroke') return;
  if (sourceFormat==='starnote') return starPrimitive(ink,transform);
  if (sourceFormat!=='freenotes' || !ink.freeNotesSnappedGeometry || ink.freeNotesToolCode!==1 ||
      ink.freeNotesMaskedInk || ink.erasedFromSourceObjectId || ink.displayWidth!==undefined ||
      ink.highlighter || ink.brush || ink.dashPattern || ink.dashPhase ||
      !(ink.width>0) || !Number.isFinite(ink.width) || !ink.points.every(p=>p.length===2 && p.every(Number.isFinite))) return;
  const geometry=ink.freeNotesPolygon ?? {1002:'curve',2002:'oval',2003:'circle'}[ink.freeNotesCurveType] ??
    (ink.freeNotesStraightGeometry && !ink.closed ? 'line' : undefined);
  if (geometry) return starPrimitive({...ink,starGeometry:geometry},transform);
}

// Notability stores shape positions in the combined drawing order, but
// tape indices and sensor arrays count only the remaining freehand curves.
function nativeDrawingShape(ink,scale,top,pageWidth,sourceFormat) {
  const filled=ink.kind==='shape';
  const polygon=filled && (ink.oneNoteNativePolygon===true || ink.fillOpacity>0);
  if(filled && (!ink.closed || !polygon || ink.path || ink.blend || ink.shadow || ink.behindContent ||
      (ink.line && ink.line!=='solid'))) return;
  if(filled && (!Number.isFinite(ink.width) || ink.width<0 || !/^#[0-9a-f]{6}$/i.test(ink.color) ||
      !Number.isFinite(ink.opacity) || ink.opacity<0 || ink.opacity>1 ||
      (ink.fillOpacity>0 && (ink.fillOpacity>1 || !/^#[0-9a-f]{6}$/i.test(ink.fill))))) return;
  const transform=([x,y])=>[x/scale-pageWidth/38.4,y/scale+top];
  let primitive=filled ? starPrimitive({...ink,opacity:1},transform) : notabilityStrokePrimitive(ink,sourceFormat,transform);
  if(!primitive && polygon && ink.points.length<=256 && !ink.widthFactors?.some(n=>n!==1) &&
      !ink.tapePattern && ink.points.every(p=>p.length===2 && p.every(Number.isFinite))) {
    const points=ink.points.map(transform).filter(([x,y],i,all)=>!i || Math.hypot(x-all[i-1][0],y-all[i-1][1])>1e-8);
    if(points.length>2 && Math.hypot(points[0][0]-points.at(-1)[0],points[0][1]-points.at(-1)[1])<=1e-8) points.pop();
    // Convex boundaries avoid fill-rule differences for crossing or compound paths.
    const ccw=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    const convex=points.length>=3 && [1,-1].some(sign=>points.every((a,i)=>{
      const b=points[(i+1)%points.length];
      return points.some(c=>sign*ccw(a,b,c)>1e-8) && points.every(c=>sign*ccw(a,b,c)>=-1e-8);
    }));
    if(convex && new Set(points.map(p=>p.join(','))).size===points.length) {
      primitive={kind:points.length===3?'triangle':'polygon',geometry:{points,isClosed:true},bounds:points};
    }
  }
  if(!primitive) return;
  const {kind,geometry,bounds}=primitive;
  if(filled && kind==='line') return;
  const real=n=>new PlistReal(n), pair=v=>v.map(real);
  if(geometry.rotatedRect) geometry.rotatedRect.corners=geometry.rotatedRect.corners.map(pair);
  else if(geometry.points) geometry.points=geometry.points.map(pair);
  else {
    geometry.startPt=pair(geometry.startPt);
    geometry.endPt=pair(geometry.endPt);
    if(geometry.controlPoint1) geometry.controlPoint1=pair(geometry.controlPoint1);
  }
  const pen=ink.width/scale;
  const low=[0,1].map(i=>Math.min(...bounds.map(q=>q[i]))-pen/2);
  const size=low.map((v,i)=>Math.max(...bounds.map(q=>q[i]))+pen/2-v);
  const paint=(color,opacity)=>({rgba:[...color.slice(1).match(/../g).map(s=>parseInt(s,16)/255),opacity].map(real)});
  const appearance={style:3,strokeWidth:real(pen),strokeColor:paint(ink.color,ink.opacity)};
  if(filled && ink.fillOpacity>0) appearance.fillColor=paint(ink.fill,ink.fillOpacity);
  const id=uuidBytes();
  return {kind,shape:{...geometry,rect:[pair(low),pair(size)],appearance,options:0,uuid:id}};
}

function notabilityDiameter(diameter, lift) {
  return lift && diameter>0 && diameter<0.8 ? 0.4+diameter/2 : diameter;
}

const starOrdinaryBrushes = new Map([[2,'ballpoint'],[5,'starnote-brush-5'],
  [47,'broad-nib'],[49,'starnote-brush-49']]);

function notabilityBrushChange(ink, trace, format) {
  const from=ink.tapePattern || ink.notabilityReviewTape ? 'tape' : ink.highlighter ? 'highlighter' : ink.brush ??
    (format==='starnote' ? starOrdinaryBrushes.get(ink.sourceType) : undefined) ??
    (ink.goodnotesBrushCode ? 'brush-'+ink.goodnotesBrushCode : undefined);
  if (!from) return null;
  const targets=new Set(trace.targetObjects.map(({curveStyle})=>
    curveStyle===6 ? 'tape' : curveStyle===4 ? 'blended-ink' : 'standard-ink'));
  if (targets.size===1 && (targets.has(from) || from==='ballpoint' && targets.has('standard-ink'))) return null;
  return {page:trace.page,sourcePage:trace.sourcePage,object:trace.modelObject,
    sourceObjectId:ink.sourceId,from,to:[...targets].join(', '),
    reason:'使用最接近的已知 Notability 曲线样式，笔尖或纹理未按源笔刷编码'};
}

let fallbackHelvetica;
function pdfTextBounds(ink) {
  const frame=paintBounds(ink);
  if (!frame || !ink.text || typeof OffscreenCanvas!=='undefined') return frame;
  // The PDF fallback draws unclipped Helvetica at each baseline. Its advance
  // ignores kerning, and the final glyph can extend beyond the frame.
  const [left,top,frameRight,frameBottom]=ink.glyphBounds??ink.rect;
  const size=Math.min(10000,Math.max(1,ink.fontSize || 16));
  fallbackHelvetica??=StandardFontEmbedder.for(StandardFonts.Helvetica);
  const [xmin,ymin,xmax,ymax]=fallbackHelvetica.font.FontBBox;
  const lines=ink.text.split(/\n/);
  let right=left;
  try {
    for (const line of lines) {
      let x=left;
      for (const character of line.replaceAll('\r','')) {
        right=Math.max(right,x+xmax*size/1000);
        x+=fallbackHelvetica.widthOfTextAtSize(character,size);
      }
    }
  } catch {
    // Let the PDF renderer report unsupported text with the page and object.
    return null;
  }
  const bounds=[left+xmin*size/1000,top+size*(1-ymax/1000),right,
    top+size*(1+1.2*(lines.length-1)-ymin/1000)];
  const angle=(ink.rotation??0)*Math.PI/180;
  const dx=(bounds[0]+bounds[2]-left-frameRight)/2;
  const dy=(bounds[1]+bounds[3]-top-frameBottom)/2;
  const shiftX=(Math.cos(angle)-1)*dx-Math.sin(angle)*dy;
  const shiftY=Math.sin(angle)*dx+(Math.cos(angle)-1)*dy;
  const rotated=paintBounds({...ink,glyphBounds:bounds.map((value,index)=>value+(index%2?shiftY:shiftX))});
  return rotated && rotated.map((value,index)=>index<2 ? Math.min(frame[index],value) : Math.max(frame[index],value));
}

function notabilityPaintBounds(ink,scale,lift,nativeText=false) {
  if(ink.shadow) return [null];
  if(ink.notabilityShape) return [paintBounds(ink),ink.notabilityShape.bounds];
  if(ink.kind==='text') {
    if(!ink.rect) return [null];
    // Canvas PDF text is clipped to its raster rectangle. Native media and
    // the direct PDF text fallback can paint beyond that rectangle.
    if (!nativeText) return [pdfTextBounds(ink)];
    // Cover both the original layout box and Notability's padded container.
    // Reflow on save can also grow the box by a line.
    const [x,y,right,bottom]=ink.rect;
    const pad=12*scale;
    const font=(ink.runs??[]).reduce((size,run)=>Math.max(size,run.fontSize??0),ink.fontSize??16);
    const container=paintBounds({...ink,glyphBounds:undefined,rect:[x,y,right,bottom+font],width:pad});
    if(!container) return [null];
    const angle=(ink.rotation??0)*Math.PI/180;
    const dx=(right-x)/2, dy=(bottom+font-y)/2;
    // The PDF renderer rotates about the box center. Native media uses its origin.
    const shiftX=(Math.cos(angle)-1)*dx-Math.sin(angle)*dy;
    const shiftY=Math.sin(angle)*dx+(Math.cos(angle)-1)*dy;
    return [paintBounds(ink),[
      container[0]+Math.min(0,shiftX),container[1]+Math.min(0,shiftY),
      container[2]+Math.max(0,shiftX),container[3]+Math.max(0,shiftY),
    ]];
  }
  return displayPaths(ink).map(path=>{
    const factor=path.widthFactors?.reduce((max,value)=>Math.max(max,value),1)??1;
    const width=(path.width??0)*factor;
    const nativeWidth=notabilityDiameter(width/scale,lift)*scale;
    // A stroke moved to the PDF can paint at its original widths instead of
    // the widths stored in the editable curve. Cover both representations.
    const pdfWidth=path.originalPdfInkWidths?.reduce((max,value)=>Math.max(max,value),width)??width;
    return paintBounds({...path,width:Math.max(nativeWidth,pdfWidth)});
  });
}

// Index bounds in a fixed grid so a dense page cannot exhaust a shared
// comparison budget and force unrelated objects into the background.
const defaultPageWidth=610;

// Notability stores a font name without embedding the font. Unknown FreeNotes
// fonts can therefore be silently substituted by the client.
function normalizeNotabilityFont(font) {
  return font.replace(/[\s_-]+/g,'').toLowerCase()
    .replace(/mt$/,'')
    .replace(/(?:bolditalic|boldoblique|mediumitalic|italic|oblique|semibold|medium|regular|light|bold)$/,'');
}

const notabilitySafeFont = /^(?:helvetica(?:neue)?|arial|georgia|times(?:newroman(?:ps)?)?|courier(?:new)?|menlo|monaco|avenir(?:next)?|futura|pingfang(?:sc|tc|hk)?|songti(?:sc|tc)?|stheiti|hiragino(?:sansgb|minchopron)|applecoloremoji|sf(?:pro(?:display|text)?|mono|compact|arabic|camera|ui)|noteworthy)$/;
const appleChinesePostScriptFont = /^(?:STSongti-SC-(?:Black|Bold|Light|Regular)|STSongti-TC-(?:Bold|Light|Regular)|STKaiti(?:SC|TC)-(?:Black|Bold|Regular)|STHeiti(?:SC|TC)-(?:Light|Medium)|HiraginoSansGB-W[36]|PingFang(?:SC|TC|HK)-(?:Ultralight|Thin))$/i;

export function isKnownNotabilityFont(font) {
  return typeof font==='string' && (appleChinesePostScriptFont.test(font) ||
    notabilitySafeFont.test(normalizeNotabilityFont(font)));
}

function hasNotabilitySafeFont(item) {
  const fonts=[item.fontKey,...(item.runs??[]).map(run=>run.fontKey)].filter(Boolean);
  return fonts.length>0 && fonts.every(isKnownNotabilityFont);
}

export function notabilityTextFallback(item,size,{pageWidth=defaultPageWidth,allowHighlight=false,sourceFormat,editableText=true}={}) {
  if (sourceFormat==='freenotes' && !hasNotabilitySafeFont(item)) return 'font-unverified';
  if (sourceFormat==='starnote' && item.starFixedText) return 'text-fixed-layout';
  if (!editableText) return;
  if (sourceFormat==='starnote' && !hasNotabilitySafeFont(item)) return 'font-unverified';
  if (item.backgroundColor) return 'text-background';
  // Fixed leading can affect the first baseline and both hard and soft wraps.
  if (sourceFormat==='freenotes' && (item.lineHeight>0 || item.runs?.some(run=>run.lineHeight>0))) {
    return 'text-line-height';
  }
  if (!allowHighlight && (item.highlightColor || item.runs?.some(run=>run.highlightColor))) return 'character-highlight';
  // The native box origin is offset by a rotated five-unit inset.
  const angle=(item.rotation??0)*Math.PI/180;
  const originY=item.rect[1]-5*(size[0]/pageWidth)*(Math.sin(angle)+Math.cos(angle));
  if (!(originY>=0 && originY<size[1])) return 'text-page-origin';
}

export function notabilityImageAtPageBoundary(item,size,pageIndex,pageWidth=defaultPageWidth) {
  return pageIndex>0 && item.rect[1]>=0 && item.rect[1]<4*size[0]/pageWidth;
}

// These records can be read partially, but rebuilding them would lose appearance.
export function notabilityAppearanceIssue(item,page) {
  if (item.notabilityMissingSnapshot) return {...item.notabilityMissingSnapshot,page};
  const identity=item.sourceId ? {sourceObjectId:item.sourceId} : {};
  if (item.kind==='stroke' && item.notabilityUnknownStyle!==undefined) return {
    page,type:'Notability 笔迹样式 '+item.notabilityUnknownStyle,
    reason:'此样式尚无可靠语义映射，无法原生转换',...identity,
  };
  if (item.notabilityUnknownDashStyle) return {
    page,type:item.kind==='shape' ? 'Notability 图形虚线样式' : 'Notability 笔迹虚线样式',
    reason:'无法可靠读取虚线图案或间距',...identity,
  };
  if (item.kind==='text' && item.notabilityUnknownTextStyle) return {
    ...item.notabilityUnknownTextStyle,page,...identity,
  };
}

export async function exportNotability(model, {editableText = false, includeRecordings = false, nativeTape = false} = {}) {
  const bodyIssue=model.notabilityBodyText?.issue;
  if (bodyIssue) throw objectFailure(bodyIssue.page,bodyIssue.type,bodyIssue.reason);
  for (const pageNumber of model.pageOrder) {
    for (const item of model.pages[pageNumber-1].annotations) {
      const issue=notabilityAppearanceIssue(item,pageNumber);
      if (!issue) continue;
      const error=objectFailure(issue.page,issue.type,issue.reason+'。请使用同一本笔记导出的配套 PDF 保留外观');
      Object.assign(error.objectIssue,issue);
      throw error;
    }
  }
  const recordings=[], recordingEncoding=[];
  for (const [index,recording] of (model.recordings??[]).entries()) {
    const trace={object:index+1,page:recording.page??null,sourceObjectId:recording.sourceId??null,
      status:'omitted',targetFile:null,timingPreserved:null,pageAssociationPreserved:null};
    recordingEncoding.push(trace);
    if (!includeRecordings) trace.reason='未启用录音迁移';
    else if (!recording.bytes?.length) trace.reason='录音资源缺失或为空';
    else if (!(/[.]m4a$/i.test(recording.name) ||
      (model.sourceFormat==='starnote' && /[.]mp3$/i.test(recording.name)))) trace.reason='目标录音编码未支持';
    else if (!Number.isFinite(recording.duration) || recording.duration<=0) trace.reason='录音时长缺失或无效';
    else if (!(recording.recordedAt>0 && recording.recordedAt<=8.64e15)) trace.reason='录音创建时间缺失或无效';
    else {
      const label='录音 '+(recordings.length+1);
      const filepath=label+recording.name.slice(-4).toLowerCase();
      const title=(recording.title || label).replace(/[\x00-\x1f\ufffe\uffff]/g, '') || label;
      recordings.push({...recording,filepath,title});
      Object.assign(trace,{status:'exported',targetFile:filepath,durationSeconds:recording.duration,
        recordedAt:Math.floor(recording.recordedAt/1000)*1000,
        timingPreserved:false,pageAssociationPreserved:recording.page==null?null:false});
    }
  }
  const width=model.sourceFormat==='note' && model.notabilityPageWidth>=100 &&
    model.notabilityPageWidth<=10000 ? model.notabilityPageWidth : defaultPageWidth;
  const points=[], lengths=[], colors=[], widths=[], styles=[], pressures=[];
  const reviewPattern={};
  const objectPatterns={};
  const shapeTable={indices:[],kinds:[],shapes:[]};
  const groupRecords=[];
  let groupedShapes=0, groupedCurves=0;
  const pictures=[], objects=[], widthChanges=[], brushChanges=[], objectEncoding=[], curveIds=[];
  const pathPlans=new Map();
  const markerIds=[];
  const pdfInkWidthEntries=[];
  const pdfInkWidths=writePdfInkWidths((path,bytes)=>pdfInkWidthEntries.push([path,bytes]));
  let nativeText=0;
  let nativeStrokes=0;
  let flattenedForOrder=0;
  let liftedStarMarkers=0;
  let top=0;
  const base={...model,pages:model.pages.map(page=>({...page,annotations:[]}))};
  const preparedBackgrounds=new Set();
  for(const [pageIndex,n] of model.pageOrder.entries()) {
    const page=model.pages[n-1], scale=page.size[0]/width;
    const pageEnd=top+page.size[1]*width/page.size[0];
    // The client may reset native images placed at later PDF page boundaries.
    // StarNote's under-content flag also applies to snapped markers (type 40).
    // Keep their multiply appearance, but never lift one above foreground ink.
    const starUnderlay=ink=>model.sourceFormat==='starnote' && starUnderlayMarker(ink);
    const foreground=page.annotations.some(starUnderlay) ? paintBoundsIndex(page.size) : null;
    const planned=page.annotations.map((ink,objectIndex)=>{
      const recognitionGlyph=model.sourceFormat==='starnote' && ink.kind==='text' && ink.sourceType===48 &&
        Array.from(ink.text??'').length===1;
      const textFallback=ink.kind==='text' && ink.text && notabilityTextFallback(ink,page.size,{pageWidth:width,
        allowHighlight:model.sourceFormat==='onenote',sourceFormat:model.sourceFormat,editableText});
      const text=Boolean(editableText && !recognitionGlyph && ink.kind==='text' && ink.text && !textFallback);
      const pixels=ink.kind==='image' && (ink.opacity??1)===1 &&
        ink.rect[1]>=0 && ink.rect[1]<page.size[1] &&
        !notabilityImageAtPageBoundary(ink,page.size,pageIndex,width) && imageSize(ink.bytes);
      const outsidePage=([x,y])=>x<0 || x>page.size[0] || y<0 || y>=page.size[1];
      const nativeDash=model.sourceFormat==='note' && !ink.dashPattern && !ink.dashPhase && !ink.parallelSpacing && !ink.tapePattern &&
        ((ink.line==='dashed' && ink.notabilityDashPattern===1) || (ink.line==='dotted' && ink.notabilityDashPattern===2));
      const patternedTapePdf=!nativeTape && model.sourceFormat==='starnote' && ink.kind==='stroke' &&
        ink.tapePattern && ink.tapePattern!=='TAPE_FILL_STYLE_PURE_COLOR';
      const nativeInk=ink.kind==='stroke' && (ink.line==='solid' || nativeDash) && !ink.airbrush &&
        (!ink.behindContent || starUnderlay(ink)) &&
        (!ink.blend || ink.notabilityBlendedCurve===true || ink.highlighter===true) &&
        !patternedTapePdf &&
        (nativeTape || !ink.tapeRect || ink.tapePattern!=='TAPE_FILL_STYLE_PURE_COLOR') &&
        !ink.points.some(outsidePage) &&
        (!ink.parallelSpacing || !displayPaths(ink).some(path=>path.points.some(outsidePage)));
      const original=ink.notabilityShape;
      const shapeRecord=model.sourceFormat==='note' && original?.scale>0 &&
        original.signature===shapeAppearance(ink) ? relocateShape(original,top,scale) : null;
      const nativeShape=shapeRecord ? {kind:original.kind,record:shapeRecord} : null;
      const lift=nativeInk && model.sourceFormat==='goodnotes' && !ink.tapePattern && ink.opacity===1;
      const mappedShape=(ink.kind==='shape' && !ink.points.some(outsidePage) || nativeInk) &&
        nativeDrawingShape(ink,scale,top,width,model.sourceFormat);
      return {ink,objectIndex,text,textFallback,pixels,nativeInk,nativeDash,nativeShape,mappedShape,lift,recognitionGlyph,patternedTapePdf,
        canLift:text||pixels||nativeInk||!!nativeShape||!!mappedShape};
    });
    if (model.sourceFormat==='note') for (const [i,entry] of planned.entries()) {
      const part=entry.ink.notabilityGroupPart;
      if (part?.member!==0) continue;
      const native=part.native, count=native.signatures.length;
      if (native.width!==width || native.scale!==scale || i+count>planned.length) continue;
      const entries=planned.slice(i,i+count);
      if (!entries.every(({ink},member)=>ink.notabilityGroupPart?.native===native &&
          ink.notabilityGroupPart.member===member && notabilityGroupAppearance(ink)===native.signatures[member] &&
          ink.reviewPattern===undefined && ink.notabilityUnknownStyle===undefined && !ink.notabilityUnknownDashStyle)) continue;
      const group={native,entries};
      for (const member of entries) {
        member.group=group;
        member.canLift=true;
      }
    }
    // Source archive order can put under-content ink after the foreground.
    if (model.sourceFormat==='starnote' || model.sourceFormat==='goodnotes') planned.sort((a,b)=>
      Number(b.ink.behindContent===true)-Number(a.ink.behindContent===true));
    // The PDF sits below all native objects. Keep earlier overlapping objects
    // with later PDF objects, including overlaps through intermediate objects.
    const pdfBounds=paintBoundsIndex(page.size);
    const mediaBounds=paintBoundsIndex(page.size);
    for(let i=planned.length-1;i>=0;i--) {
      const entry=planned[i], {ink}=entry;
      if (entry.group) {
        const members=entry.group.entries;
        const boxes=members.map(m=>notabilityPaintBounds(m.ink,scale,false));
        const flatten=boxes.some(bounds=>pdfBounds.overlaps(bounds) || mediaBounds.overlaps(bounds));
        for (const [j,m] of members.entries()) {
          m.pdf=flatten;
          if (flatten) {
            pdfBounds.add(boxes[j]);
            if (m.ink.kind==='shape' && m.ink.width>0) pdfBounds.add([paintBounds({...m.ink,width:5*m.ink.width})]);
            flattenedForOrder++;
          }
        }
        i-=members.length-1;
        continue;
      }
      const bounds=entry.patternedTapePdf
        ? [paintBounds(ink), ...tapePaths(ink).slice(1).map(mark=>paintBounds({...mark,tapeRect:undefined}))]
        : notabilityPaintBounds(ink,scale,entry.lift,entry.text);
      // Notability displays native ink above canvas media.
      if (foreground && !ink.behindContent) foreground.add(bounds);
      entry.pdf=!entry.canLift || pdfBounds.overlaps(bounds) || (starUnderlay(ink) && foreground.overlaps(bounds)) ||
        ((entry.nativeInk||entry.nativeShape||entry.mappedShape) && mediaBounds.overlaps(bounds));
      if(entry.pdf) {
        pdfBounds.add(entry.lift || entry.text ? notabilityPaintBounds(ink,scale,false) : bounds);
        // PDF's default miter limit allows sharp joins to extend up to five
        // stroke widths past the path. Native shape bounds alone miss them.
        if(ink.kind==='shape' && ink.width>0 && (ink.path || ink.points.length>2)) {
          pdfBounds.add([paintBounds({...ink,width:5*ink.width})]);
        }
        if(entry.canLift) flattenedForOrder++;
      } else if(entry.text || entry.pixels) mediaBounds.add(bounds);
    }
    if (!preparedBackgrounds.has(n)) {
      // The PDF renderer copies the source page for every occurrence in pageOrder.
      base.pages[n-1].annotations=planned.filter(entry=>entry.pdf).map(entry=>entry.ink);
      preparedBackgrounds.add(n);
    }
    for(const {ink,objectIndex,text,textFallback,pixels,pdf,canLift,lift,nativeDash,mappedShape,recognitionGlyph,patternedTapePdf,
      nativeShape:originalShape,group} of planned) {
      const trace={page:pageIndex+1,sourcePage:n,modelObject:objectIndex+1,sourceObjectId:ink.sourceId,
        modelKind:ink.kind,method:pdf?'pdf-background':'native-layer',targetObjects:[],appVerification:'not-tested'};
      objectEncoding.push(trace);
      const track=(kind,id)=>trace.targetObjects.push({page:trace.page,kind,targetObjectId:archiveId(id).targetObjectId});
      if(pdf) {
        if(canLift) trace.reason='保留与后续对象的遮挡顺序';
        else if(ink.airbrush) trace.reason='喷枪渐变边缘保留在 PDF 底图中';
        else if(ink.behindContent) trace.reason='底层笔迹保留在 PDF 底图中，避免覆盖正文';
        else if(patternedTapePdf) trace.reason='图案胶带按原页面位置绘入 PDF 底图，避免拆成轮廓和多条装饰笔迹，无法单独揭开或擦除';
        else if(ink.blend && !ink.notabilityBlendedCurve) trace.reason='源笔迹的混合方式未有对应的原生编码，外观保留在 PDF 底图中';
        else if(!nativeTape && ink.tapeRect && ink.tapePattern==='TAPE_FILL_STYLE_PURE_COLOR') trace.reason='以 PDF 保留纯色胶带的矩形边界，无法单独揭开或擦除';
        else if(model.sourceFormat==='note' && ink.notabilityShape) trace.reason='图形数据或页面坐标已变化，原生记录无法安全复用';
        else if(ink.kind==='shape') trace.reason='目标 Notability 原生图形记录尚无可靠映射，已保留形状外观在 PDF 底图中';
        else if(ink.kind==='image') {
          if ((ink.opacity??1)!==1) trace.reason='原生图片无法保留透明度，已合入 PDF 底图';
          else if (ink.rect[1]<0 || ink.rect[1]>=page.size[1]) trace.reason='图片起点超出本页，已合入 PDF 底图以保留裁切位置';
          else if (notabilityImageAtPageBoundary(ink,page.size,pageIndex,width)) trace.reason='图片靠近后续页的页首，已按原位置合入 PDF 底图，避免原生图片移位';
          else trace.reason='图片格式无法写入原生图片记录，已合入 PDF 底图';
        }
        else if(ink.kind==='text') {
          if (recognitionGlyph) trace.reason='StarNote 手写识别单字的字形边界无法由普通文本框保留，已按原位置绘入 PDF 底图';
          else if (!editableText) trace.reason='未启用可编辑文字，文字保留在 PDF 底图中';
          else if (model.sourceFormat==='starnote' && ink.starFixedText) trace.reason='StarNote 固定布局文字按原文本框绘入 PDF 底图，无法单独编辑';
          else if (textFallback==='font-unverified') trace.reason='Notability 字体未验证，已按源文本框绘入 PDF 底图';
          else if (textFallback==='text-line-height') trace.reason='Notability 原生文本框无法保留固定行高，已绘入 PDF 底图';
          else if (ink.backgroundColor) trace.reason='原生文本框无法保留源文字底色，已合入 PDF 底图';
          else if (ink.highlightColor || ink.runs?.some(run=>run.highlightColor))
            trace.reason='原生文本框无法保留源字符高亮，已合入 PDF 底图';
          else if (ink.text) trace.reason='文字框原生起点超出本页，已合入 PDF 底图以保留位置';
          else trace.reason='文本框没有可写入的文字，已保留在 PDF 底图中';
        }
        else if(ink.kind==='stroke') {
          if (ink.line!=='solid') trace.reason='源线型无法直接写入原生笔迹，已合入 PDF 底图';
          else trace.reason='笔迹采样点超出本页，已合入 PDF 底图以保留裁切位置';
        }
        continue;
      }
      if (group) {
        const {member}=ink.notabilityGroupPart;
        if (member===0) {
          group.index=lengths.length+shapeTable.shapes.length+groupRecords.length;
          groupRecords.push(encodeGroup(group.native,group.index,top));
        }
        trace.targetObjects.push({page:trace.page,kind:ink.kind,targetObjectId:groupMemberId(group.index,member),
          nativeGroupIndex:group.index,nativeGroupMember:member});
        if (ink.kind==='shape') groupedShapes++;
        else { nativeStrokes++; groupedCurves++; }
        continue;
      }
      if(text || pixels) {
        const id=uuidBytes();
        track(ink.kind,id);
        objects.push({ink,pixels,scale,top,id,trace});
        if(text) nativeText++;
        continue;
      }
      const nativeShape=originalShape ? {kind:originalShape.kind,shape:{...originalShape.record,uuid:uuidBytes()}} :
        mappedShape;
      if(nativeShape) {
        shapeTable.indices.push(lengths.length+shapeTable.shapes.length+groupRecords.length);
        shapeTable.kinds.push(nativeShape.kind);
        shapeTable.shapes.push(nativeShape.shape);
        track('shape',nativeShape.shape.uuid);
        if (originalShape) trace.targetObjects.at(-1).nativeShapeReused=true;
        continue;
      }
      nativeStrokes++;
      if (starUnderlay(ink)) {
        liftedStarMarkers++;
        trace.reason='与前景对象分离，按原顺序写入混合笔迹层，未保留置于内容下方的设置';
      }
      // The option controls synthesis from foreign tape. Existing Notability
      // review tape already has the native path and does not need reshaping.
      const reuseReview=ink.notabilityReviewTape===true && ink.reviewPattern===1;
      const review=reuseReview || nativeTape && !!ink.tapePattern;
      const paths=reuseReview ? [ink] : review ? [reviewTape(ink)] : ink.tapePattern
        ? tapePaths(ink).map(path=>({...path,tapePattern:undefined}))
        : displayPaths(ink);
      for(const path of paths) {
        const id=uuidBytes();
        curveIds.push(id);
        const nativeCurve=path.notabilityCurve;
        const reuseCurve=nativeCurve && (reuseReview || !review && model.sourceFormat==='note') &&
          nativeCurve.peak===path.width && nativeCurve.points.length===path.points.length &&
          path.points.every(([x,y],i)=>x===nativeCurve.points[i][0] && y===nativeCurve.points[i][1] &&
            (path.widthFactors?.[i]??1)===nativeCurve.widthFactors[i]);
        track(review?'tape':'stroke',id);
        // FreeNotes composites its marker group with Multiply over the paper.
        // The source marker flag survives here even when displayPaths adjusts its width.
        const multiplyMarker=ink.sourceHighlighter==='freenotes';
        const curveStyle=review ? 6 : multiplyMarker || starUnderlay(ink) ||
          ((path.notabilityBlendedCurve || path.highlighter || ink.highlighter) && path.blend) ? 4 : 3;
        trace.targetObjects.at(-1).curveStyle=curveStyle;
        if(curveStyle===4 && (multiplyMarker || ink.freeNotesMarkerCompositing)) {
          markerIds.push(trace.targetObjects.at(-1).targetObjectId);
        }
        if (reuseCurve) trace.targetObjects.at(-1).nativeCurveReused=true;
        const locate=([x,y])=>{
          const documentY=y/scale+top;
          const rounded=Math.fround(documentY);
          // Curve coordinates are stored as float32 in continuous document space.
          // Keep rounded page-edge samples on their original page.
          const unit=Math.max(Number.MIN_VALUE,Math.abs(documentY))*2**-23;
          const safeY=y>=0 && y<page.size[1]
            ? (pageIndex>0 && rounded<top ? rounded+unit : rounded>=pageEnd ? rounded-unit : documentY)
            : documentY;
          return [x/scale-width/38.4,safeY];
        };
        const pointStart=points.length, pressureStart=pressures.length;
        if (reuseCurve) {
          for (const control of nativeCurve.controls) points.push(...locate(control));
          lengths.push(nativeCurve.controls.length);
        } else {
          const xy=path.points.map(locate);
          points.push(...xy[0]);
          for(let i=1;i<xy.length;i++) {
            const a=xy[i-1], b=xy[i];
            points.push(...a.map((v,k)=>(v*2+b[k])/3),...a.map((v,k)=>(v+b[k]*2)/3),...b);
          }
          lengths.push(1+3*(xy.length-1));
        }
        // Preserve narrow pressure tips on paths whose bodies already clear the floor.
        const diameter=path.width/scale;
        const liftPath=lift && diameter<0.8;
        const adjust=d=>notabilityDiameter(d,liftPath);
        const peak=adjust(diameter);
        const parallel=!!ink.parallelSpacing && paths.length===2;
        const rendererCompensation=!ink.tapePattern && !review && (paths.length===1 || parallel) && path.width!==ink.width;
        let originalWidths=ink.originalPdfInkWidths;
        if (liftPath || rendererCompensation) {
          const before=widthChanges.length;
          recordInkChange(widthChanges,pageIndex+1,objectIndex+1,rendererCompensation ? ink : path,{
            ...path,width:peak*scale,widthFactors:path.widthFactors?.map(factor=>adjust(diameter*factor)/peak),
          });
          if (widthChanges.length>before) {
            const change=widthChanges.at(-1);
            if (liftPath) originalWidths ??= change.before;
            change.sourcePage=n;
            if (liftPath) {
              change.visibilityAdjustedSamples=path.points.flatMap((_,index)=>{
                const width=diameter*(path.widthFactors?.[index]??1);
                return adjust(width)>width ? [index+1] : [];
              });
            }
            if (rendererCompensation) change.rendererCompensation=true;
            if (ink.sourceId) change.sourceObjectId=ink.sourceId;
            change.targetObjectId=trace.targetObjects.at(-1).targetObjectId;
          }
        }
        widths.push(reuseCurve ? nativeCurve.width/scale : peak);
        const color=path.color??ink.color, alpha=Math.round((path.opacity??ink.opacity)*255);
        colors.push(...color.slice(1).match(/../g).map(hex=>parseInt(hex,16)),alpha);
        if(review) reviewPattern[styles.length]=1;
        if(nativeDash && !review) {
          objectPatterns[styles.length]={pattern:path.notabilityDashPattern};
        }
        styles.push(curveStyle);
        const samples=(ink.tapePattern || parallel) && !review && !reuseCurve ? new Float64Array(path.points.length*3) : null;
        if (reuseCurve) {
          for (const fraction of nativeCurve.fractions) pressures.push(fraction);
        } else path.points.forEach(([x,y],i)=>{
          const factor=path.widthFactors?.[i]??1;
          const fraction=liftPath && peak>0 ? adjust(diameter*factor)/peak : factor;
          pressures.push(fraction);
          if (samples) samples.set([x,y,peak*fraction*scale],i*3);
        });
        const widthsDiffer=originalWidths?.length===path.points.length && originalWidths.some((value,i)=>{
          const encoded=widths.at(-1)*pressures[pressureStart+i]*scale;
          return Math.abs(value-encoded)>1e-8*Math.max(1,value,encoded);
        });
        const sourceWidth=ink.freeNotesCompanionSourceWidth;
        const pdfPaintMetadata=widthsDiffer || ink.pdfRoundStroke || ink.pdfButtStroke;
        if ((pdfPaintMetadata || sourceWidth) && (path.points===ink.points || parallel && sourceWidth) &&
            curveStyle===3 && path.line==='solid' && !nativeDash && !ink.tapePattern) {
          const record=crc32(words(points.slice(pointStart),true));
          const widthRecord=crc32(words([widths.at(-1)],true),record);
          const checksum=crc32(words(pressures.slice(pressureStart),true),widthRecord);
          pdfInkWidths.add(trace.targetObjects.at(-1).targetObjectId,{scale,record:checksum,
            ...(sourceWidth ? {freeNotesSourceWidth:sourceWidth} : {}),
            ...(widthsDiffer ? {widths:originalWidths} : {}),
            ...(ink.pdfRoundStroke ? {roundStroke:true} : {}),
            ...(ink.pdfButtStroke ? {buttStroke:true} : {})});
        }
        if (samples) pathPlans.set(trace.targetObjects.at(-1).targetObjectId,{samples,color,opacity:alpha/255,tape:!!ink.tapePattern});
      }
      const change=notabilityBrushChange(ink,trace,model.sourceFormat);
      if (change) brushChanges.push(change);
    }
    top=pageEnd;
  }
  const folder=(model.name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'') || 'Notebook');
  const root=folder+'/';
  const pdfName=uuid()+'.pdf';
  const session=keyedArchive((add,type)=>{
    const mainText={};
    const rich=add(mainText);
    const hashClass=add({$classname:'InkedSpatialHash'});
    const list=items=>add({$class:type('NSArray'),'NS.objects':items});
    const array=type('NSMutableArray','NSArray'), dictionary=type('NSMutableDictionary','NSDictionary');
    const group=items=>add({$class:array,'NS.objects':items});
    const dict=fields=>add({$class:dictionary,'NS.keys':Object.keys(fields).map(add),'NS.objects':Object.values(fields)});
    const encode=text=>new TextEncoder().encode(text);
    const mutable=text=>add({$class:type('NSMutableString','NSString'),'NS.bytes':encode(text)});
    const layoutState=()=>add({$class:type('NBReflowStateLocked','NBReflowState'),pageWidthInDocumentCoordsKey:new PlistReal(width),nativeLayoutDeviceStringKey:add('信纸')});
    const real=n=>new PlistReal(n);
    const colorClass=add({$classname:'UIColor',$classes:['UIColor','NSColor','NSObject'],$classhints:['NSColor']});
    function nativeColor(rgb,alpha) {
      const [UIRed,UIGreen,UIBlue]=rgb.map(real);
      return add({$class:colorClass,UIColorComponentCount:4,UIRed,UIGreen,UIBlue,UIAlpha:real(alpha),
        NSColorSpace:2,NSRGB:encode((alpha===1?rgb:[...rgb,alpha]).join(' '))});
    }
    function textBlock(item,scale,trace) {
      const {text}=item;
      const offsets=[0];
      for(const ch of text) offsets.push(offsets.at(-1)+ch.length);
      const ranges=[];
      const fontNames=new Set();
      let usedDefault=false;
      let cursor=0;
      function span(end,style) {
        if(end<=cursor) return;
        const rgb=(style.color??'#000000').slice(1).match(/../g).map(n=>parseInt(n,16)/255);
        const UIAlpha=style.opacity??1;
        const color=nativeColor(rgb,UIAlpha);
        const fontName=style.fontKey||'HelveticaNeue';
        fontNames.add(fontName);
        usedDefault ||= !style.fontKey;
        const font=dict({NSFontNameAttribute:add(fontName),NSFontSizeAttribute:add((style.fontSize??16)/scale)});
        const attributes=dict({NSUnderline:add(+!!style.underline),NSStrikethrough:add(+!!style.strikethrough),
          NSStrokeWidth:add(style.bold?-3:0),NSObliqueness:add(style.italic?0.2:0)});
        ranges.push({subRangeRangeKey:add('{'+offsets[cursor]+', '+(offsets[end]-offsets[cursor])+'}'),
          subRangeFontKey:font,subRangeColorKey:color,subRangeColorCrossPlatformKey:add([...rgb,UIAlpha].join(',')),subRangeOtherAttributesKey:attributes});
        cursor=end;
      }
      for(const run of item.runs??[]) {
        if(!Number.isInteger(run.start)||!Number.isInteger(run.end)||run.start<cursor||run.end>=offsets.length||run.end<=run.start) continue;
        span(run.start,item);
        span(run.end,{...item,...run});
      }
      span(offsets.length-1,item);
      trace.textFonts={encoded:[...fontNames],usedDefault,clientRendering:'not-tested'};
      const attributed=stringKey=>dict({stringKey,subRangesKey:group(ranges.map(dict))});
      const {subRangeRangeKey,...last}=ranges.at(-1);
      const backing=add({$class:type('NBAttributedString'),NBAttributedBackingStringCodingKey:attributed(mutable(text)),
        NBAttributedLayoutStringCodingKey:attributed(mutable(text)),NBAttributedStringAttributesBeyondCodingKey:dict(last)});
      const zero=add(0);
      const hash=add({$class:hashClass,numpoints:zero,numcurves:zero,numfractionalwidths:zero,
        groupsArrays:group([]),curvespoints:empty,curvesnumpoints:empty,curvescolors:empty,curveswidth:empty,
        curvesforces:empty,curvesaltitudeangles:empty,curvesazimuthunitvector:empty,curvesstyles:empty,curvesfractionalwidths:empty,options:empty,curveUUIDs:empty,bezierPathsDataDictionary:dict({})});
      const textStore=add({$class:type('FormattedString'),formatVersion:5,attributedString:attributed(add(text)),NBAttributedBackingString:backing,
        'Handwriting Overlay':add({$class:type('HandwritingObject'),SpatialHash:hash}),reflowState:layoutState(),didBecomeReflowable:false,
        formattedStringTextAlignmentKey:({center:1,right:2,justify:3})[item.align]??0,mediaObjects:group([]),pdfFiles:group([]),pageLayoutArray:group([]),
        recordingTimestampString:dict({stringKey:mutable(text),subRangesKey:group([dict({subRangeRangeKey:add('{0, '+text.length+'}'),subRangeOtherAttributesKey:dict({})})])})});
      const paper=add({$class:type('GLModel.PaperAttributes'),paperIdentifier:add('Legacy:0'),lineStyle2:add('No Lines'),
        paperOrientation:add('portrait'),paperSize:add('letter'),paperSizingBehavior:add('deviceBasedWidth'),alignsTextToLines:false,drawRotatedForOrientation:true});
      const rgb=(item.color??'#000000').slice(1).match(/../g).map(n=>parseInt(n,16)/255);
      const alpha=item.opacity??1;
      return {$class:type('TextBlockMediaObject','CanvasMediaObject','GenericMediaObject'),textStore,captionFontName:add(item.fontKey||'HelveticaNeue'),
        captionFontSize:(item.fontSize??16)/scale,captionFontColor:nativeColor(rgb,alpha),captionFontColorCrossPlatform:add([...rgb,alpha].join(',')),
        captionIsUnderlined:!!item.underline,kCanvasMediaObjectPaperAttributes:paper,paperIndex:-1,lineStyle:0,textWrapMode:1,cornerMode:0};
    }
    const media=list(objects.map(({ink,pixels,scale,top,id,trace},index)=>{
      const [x,y,right,bottom]=ink.rect;
      const angle=(ink.rotation??0)*Math.PI/180;
      const pad=ink.kind==='text'?5:0;
      // StarNote measures glyphs without the text container's two insets.
      const extra=ink.kind==='text' && ink.sourceType===16 ? 2*pad+1 : 0;
      if (extra) trace.targetObjects[0].textContainerPadding=extra*scale;
      const u=x/scale-width/38.4-pad*(Math.cos(angle)-Math.sin(angle));
      const v=top+y/scale-pad*(Math.cos(angle)+Math.sin(angle));
      const origin=add('{'+u+', '+v+'}');
      const common={documentOrigin:origin,documentContentOrigin:origin,
        unscaledContentSize:add('{'+((right-x)/scale+extra)+', '+((bottom-y)/scale+extra)+'}'),rotationDegrees:real(angle),
        zIndex:index,UUID:add({$class:type('NSUUID'),'NS.uuidbytes':id}),
        assetsIdKey:mutable(uuid()),handwritingZIndecesKey:group([]),minDimension:real(8),maxDimension:real(1024),locked:false,indexable:false,textWrapMode:0};
      if(ink.kind==='text') return add({...common,...textBlock(ink,scale,trace)});
      const jpg=ink.bytes[0]===255;
      const path='Images/Image '+(index+1)+(jpg?'.jpg':'.png');
      pictures.push({ink,path});
      const snapshot=add({$class:type('GLSnapshot'),relativePath:add(path),saveAsJPEG:jpg,imageIsMissing:false});
      const black=nativeColor([0,0,0],1), blackString=add('0,0,0,1');
      const image=add({strokeColor:black,strokeColorCrossPlatform:blackString,
        fillColor:nativeColor([0,0,0],0),fillColorCrossPlatform:add('0,0,0,0'),$class:type('ImageObject','DrawObject'),kImageObjectSnapshotKey:snapshot,rect:add('{{0, 0}, {0, 0}}'),strokeWidth:real(1),strokeAlpha:real(1),fillAlpha:real(1)});
      const figure=add({$class:type('Figure'),$0:new UID(0),FigureObjectTypeKey:1,FigureCanvasSizeKey:add('{0, 0}'),
        FigureCropRectKey:add('{{0, 0}, {'+pixels.join(', ')+'}}'),FigureBackgroundObjectKey:image,kFigurePrimitiveObjectsArrayKey:group([])});
      return add({...common,$class:type('ImageMediaObject','GenericMediaObject'),figure,cornerMode:1,
        captionFontName:add('HelveticaNeue'),captionFontSize:real(18),isCaptionEnabled:false,
        captionFontColor:black,captionFontColorCrossPlatform:blackString,captionIsUnderlined:false,
        captionFieldText:new UID(0),isFlippedHorizontal:false,isFlippedVertical:false});
    }));
    const file=add(pdfName), original=add(true);
    const pdfFile=add({$class:type('PDFFile'),pdfFileName:file,contentBoxVersion:add(1),version:add(2),highlights:list([]),type:add(0)});
    const pages=model.pageOrder.map((n,i)=>{
      const number=add(i+1);
      return {kPageLayoutDocumentPageNumberKey:number,kPageLayoutPDFPageNumberKey:number,
        kPageLayoutPageIsBookmarkedKey:add(!!model.pages[n-1].bookmarked),kPageLayoutPDFIsOriginalPageKey:original,kPageLayoutPDFFileNameKey:file};
    });
    const layout=group(pages.map(page=>dict({...page,kPageLayoutPDFFileKey:pdfFile})));
    // The sensor arrays are indexed by fractional width sample, not by curve point.
    const ids=new Uint8Array(lengths.length*16);
    curveIds.forEach((id,i)=>ids.set(id,i*16));
    const azimuth=new Float32Array(pressures.length*2);
    for(let i=0;i<azimuth.length;i+=2) azimuth[i]=1;
    const ink=add({$class:hashClass,
      ...(shapeTable.shapes.length ? {shapes:add(writePlist(shapeTable))} : {}),
      ...(Object.keys(objectPatterns).length ? {dashStyles:add(writePlist({objectPatterns}))} : {}),
      ...(Object.keys(reviewPattern).length ? {reviewPattern:add(writePlist({reviewPattern}))} : {}),groupsArrays:group(groupRecords.map(add)),bezierPathsDataDictionary:dict({}),
      curvespoints:words(points,true),curvesnumpoints:words(lengths),curvescolors:Uint8Array.from(colors),
      curveswidth:words(widths,true),curvesstyles:Uint8Array.from(styles),curveUUIDs:ids,
      curvesforces:words(new Float32Array(pressures.length).fill(1),true),
      curvesaltitudeangles:words(new Float32Array(pressures.length).fill(Math.PI/2),true),
      curvesazimuthunitvector:words(azimuth,true),
      curvesfractionalwidths:words(pressures,true),numcurves:add(lengths.length),numpoints:add(points.length/2),
      numfractionalwidths:add(pressures.length),options:new Uint8Array(lengths.length*8)});
    const blank=()=>dict({stringKey:mutable(''),subRangesKey:group([])});
    const backing=add({$class:type('NBAttributedString'),NBAttributedBackingStringCodingKey:blank(),
      NBAttributedLayoutStringCodingKey:blank()});
    Object.assign(mainText,{$class:type('FormattedString'),formatVersion:5,pageLayoutArray:layout,
      'Handwriting Overlay':add({$class:type('HandwritingObject'),SpatialHash:ink}),mediaObjects:media,pdfFiles:list([pdfFile]),
      reflowState:layoutState(),didBecomeReflowable:true,formattedStringTextAlignmentKey:0,
      attributedString:dict({stringKey:add(''),subRangesKey:group([])}),NBAttributedBackingString:backing,recordingTimestampString:blank()});
    const playback=add({$class:type('NBCPEventManager'),
      NBCPTimeManagerSOAEventUUIDsKey:empty,NBCPTimeManagerSOATimestampsKey:empty,NBCPTimeManagerSOANumEventsKey:0,
      NBCPTimeManagerSOARecordingIDsKey:empty,NBCPTimeManagerSOADurationsKey:empty});
    const paper=add({$class:type('GLModel.PaperAttributes'),paperIdentifier:add('Legacy:13'),lineStyle2:add('No Lines'),
      paperOrientation:add('portrait'),paperSize:add('letter'),paperSizingBehavior:add('staticWidth'),alignsTextToLines:false,drawRotatedForOrientation:true});
    const paperModel=add({$class:add({$classname:'Notability.NoteDocumentPaperLayoutModel',$classes:['NoteDocumentPaperLayoutModel','NSObject']}),
      documentPaperAttributes:paper,pageLayoutArray:group(pages.map(dict))});
    return {$class:type('NoteTakingSession'),sessionFormatVersion:9,NBNoteTakingSessionBundleVersionNumberKey:add('16.16.1'),NBNoteTakingSessionHandwritingLanguageKey:add('zh_CN'),NBNoteTakingSessionLastUsedFontKey:new UID(0),subject:add('unsortedNotesKey'),packagePath:add(folder),name:add(model.name),
      richText:rich,contentPlaybackEventManager:playback,creationDate:add({$class:type('NSDate'),'NS.time':Date.now()/1000-978307200}),
      tags:add(''),isReadOnly:false,NBPaperMajorVersionNumber:3,NBPaperMinorVersionNumber:0,NBNoteTakingSessionMinorVersionNumberKey:0,
      NBNoteTakingSessionDocumentPaperLayoutModelKey:paperModel,NBNoteTakingSessionIsHighlighterBehindTextKey:true,
      NBNoteTakingSessionAllowHighlighterConversionKey:false};
  },'$0');
  const metadata=keyedArchive((add,type)=>{
    const title=add(model.name), date=add({$class:type('NSDate'),'NS.time':Date.now()/1000-978307200});
    const list=add({$class:type('NSArray'),'NS.objects':[]});
    const dates=add({$class:type('NSMutableDictionary','NSDictionary'),'NS.keys':[1,2,16,8,4].map(add),'NS.objects':Array(5).fill(date)});
    return {$class:type('SessionInfo'),noteTags:add(''),associatedProductsKey:list,galleryPublishHistoryKey:list,noteLastChangeDatePerTypeKey:dates,noteName:title,noteSubject:add('unsortedNotesKey'),notePackagePath:add(folder),uuidKey:add(uuid()),noteHasRecordingKey:recordings.length>0,noteCreationDateKey:date,noteModifiedDateKey:date};
  },'root');
  let background;
  try {
    background=await makePdfWithLinkReport(base,base.pageOrder,{preserveOutlines:true});
  } catch (error) {
    const issue=error.objectIssue;
    if (issue?.object != null) {
      const pdfObjects=objectEncoding.filter(entry=>entry.page===issue.page && entry.method==='pdf-background');
      const trace=pdfObjects[issue.object-1];
      if (trace) {
        issue.object=trace.modelObject;
        issue.sourceObjectId=trace.sourceObjectId ?? issue.sourceObjectId;
      }
    }
    throw error;
  }
  const {bytes:backgroundPdf,omittedLinks,omittedPageLinks,omittedLinkDetails,omittedPdfOutlines,warnings:linkWarnings}=background;
  const resource=root+'PDFs/'+pdfName;
  const files=[[root+'PDFs/',empty],[root+'Images/',empty],[root+'metadata.plist',metadata],[root+'Session.plist',session],[resource,backgroundPdf]];
  if(markerIds.length && markerIds.length<=125_000) {
    files.push([root+markerIndexPath,new TextEncoder().encode(JSON.stringify(markerIds))]);
  }
  pdfInkWidths.flush();
  for (const [path,bytes] of pdfInkWidthEntries) files.push([root+path,bytes]);
  for(const {ink,path} of pictures) files.push([root+path,ink.bytes]);
  files.push([root+'Recordings/',empty]);
  files.push([root+'Recordings/library.plist',new TextEncoder().encode(await recordingLibrary(recordings))]);
  for (const recording of recordings) files.push([root+'Recordings/'+recording.filepath,recording.bytes]);
  const embeddedFileEncoding=writeEmbeddedFiles(model,(path,data)=>files.push([root+path,data]));
  files.push([root+'Assets/',empty],[root,empty]);
  const warnings = recordings.length ? [recordings.length+' 段原始录音写入归档，未迁移页面关联、笔迹同步和转写'] : [];
  warnings.push(...linkWarnings);
  if(liftedStarMarkers) warnings.push(liftedStarMarkers+' 条底层高亮已转为 Notability 混合笔迹，移动到其他对象上时遮挡顺序可能变化');
  if(flattenedForOrder) warnings.push(flattenedForOrder+' 个对象为保留遮挡顺序写入 PDF，无法单独编辑');
  if(Object.keys(reviewPattern).length) warnings.push('原生胶带使用 Notability 的纹理和端点');
  if(nativeText) warnings.push('原生文本框可能出现白底或文字截断，优先还原版面时请关闭原生文本框');
  warnings.push('在 Notability 中长按“新建”可批量导入。若在 Mac 上打开单个 .note 后没有出现新笔记，请新建空白笔记，点页内“导入”并选取下载的 .note 文件。请核对页数和对象遮挡顺序');
  const flattenedObjects=objectEncoding.filter(entry=>entry.method==='pdf-background').length;
  const method=base.originalPdf && sameBytes(backgroundPdf,base.originalPdf) ? 'original-bytes' : 'rebuilt';
  const pdfBackgrounds=base.pageOrder.map((sourcePage,index)=>({
    page:index+1,resource,resourcePage:index+1,method,
    flattenedObjects:base.pages[sourcePage-1].annotations.length,
  }));
  return {pdfInkWidthPlans:pdfInkWidths.widthPlans,
    bytes:await zipCompact(files,{unix:true}), pdfBackgrounds, pdfResources:new Map([[resource,backgroundPdf]]), pdfBackgroundPages:pdfBackgrounds.length, nativeImages:pictures.length, nativeText, nativeStrokes, approximateObjects:liftedStarMarkers || undefined, nativeShapes:shapeTable.shapes.length+groupedShapes, nativeCurves:lengths.length+groupedCurves, nativeTapes:Object.keys(reviewPattern).length, nativeRecordings:recordings.length, recordingEncoding,embeddedFileEncoding, objectEncoding, pathPlans, flattenedObjects, widthChanges,brushChanges,omittedLinks,omittedPageLinks,omittedLinkDetails,omittedPdfOutlines,warnings};
}
