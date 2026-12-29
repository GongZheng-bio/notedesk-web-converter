import {nibFactors,flatMarker,isKnownStarNoteTapePattern} from './starnote-ink.js';
import {backplate,ruledPaper,sealCover} from './starnote-art.js';
import {vectorImage} from './starnote-svg.js';
import {unzip,jsonValue} from './archive.js';
import {Wire} from './wire.js';
import {freeNotesInkIndexPath,restoreFreeNotesStandardWidths,documentModel,sheet,stroke,hexColor,objectFailure} from './model.js';
import {drawFeatures} from './starnote-geometry.js';
import {PDFDocument,rgb} from './vendor/pdf-lib.mjs';
import {imageSize} from './image-size.js';
import {pageSize,readPdf} from './pdf.js';
import {identifyNoteArchive,starPages} from './note-kind.js';

const scale=72/254;
const decode=new TextDecoder();
const json=(row,k)=>JSON.parse(row.text(k)||'{}');
const alpha=color=>(color>>>24)/255;
const rows=bytes=>new Wire(bytes).all(1).map(b=>new Wire(b));

// Read known font spans without interpreting arbitrary HTML.
function readTextSpans(html,item,textScale) {
  const unsupported=()=>Error('StarNote 富文本样式无法可靠解析，请提供包含此页外观的配套 PDF');
  const wrapper=html.match(/^<version data-client="(?:iOS|HarmonyOS)" data-version="[23]"><\/version><div align="(left|center|right)">([\s\S]*)<\/div>$/);
  const android=html.match(/^<version data-client="android" data-version="2"><\/version>([\s\S]*)$/);
  if (!wrapper && !android) throw unsupported();
  const entities={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&nbsp;':' '};
  const unescape=value=>value.replace(/&(?:amp|lt|gt|quot|nbsp);/g,entity=>entities[entity]);
  const body=wrapper?.[2]??android[1];
  const spans=/(<b>)?<font(?: face="([^"]+)")?(?: data-size="([\d.e+-]+)px")? style="([^"]+)">((?:[^<]|<br\s*\/?>)*)<\/font>(<\/b>)?|([^<]+|<br\s*\/?>)/gy;
  const baseFace=item.fontKey?.split(/[/\\]/).pop().replace(/\.(ttf|otf|ttc)$/i,'');
  const runs=[];
  let offset=0, content='';
  while (spans.lastIndex<body.length) {
    const match=spans.exec(body);
    if (!match) throw unsupported();
    const [,boldTag,face,size,css,value,endBoldTag,plain]=match;
    if (Boolean(boldTag)!==Boolean(endBoldTag) || (!android && (boldTag || plain!==undefined))) throw unsupported();
    const style=css?.match(/^(?:font-size:([\d.e+-]+)px;)?(?:font-family:([^;]+);)?(?:color:#([\da-f]{8});)?(font-weight:bold;)?(font-style:italic;)?(?:text-decoration:(underline line-through|underline|line-through);)?(?:background-color:(#[\da-f]{6});)?$/i);
    if (css && (!style || size!==undefined && Number(size)!==Number(style[1]))) throw unsupported();
    const [,sizePx,familyValue,color,bold,italic,decorations,background]=style??[];
    const nativeFace=face && unescape(face);
    const family=familyValue && unescape(familyValue).trim().replace(/^(['"])(.*)\1$/,'$2');
    // iOS stores the PostScript name and localized family name for this face.
    const knownAlias=nativeFace==='ELEYANG-Spring-Regular' && family==='ELEYANG Spring朝时体';
    if (familyValue && (!/^[\p{L}\p{N} _.-]+$/u.test(family) ||
        nativeFace && nativeFace.toLowerCase()!==family.toLowerCase() && !knownAlias)) {
      throw Error('StarNote 富文本字体声明无法可靠匹配，请提供包含此页外观的配套 PDF');
    }
    const fontSize=sizePx===undefined ? item.fontSize : Number(sizePx)*textScale;
    if (!Number.isFinite(fontSize) || fontSize<=0) throw unsupported();
    const tint=color===undefined ? null : parseInt(color,16);
    const text=unescape((value??plain).replace(/<br\s*\/?>/g,'\n'));
    const end=offset+[...text].length;
    const decoration=decorations?.toLowerCase().split(' ')??[];
    const properties={fontKey:nativeFace??family??baseFace,fontSize,
      color:tint===null ? item.color : hexColor(tint&0xffffff),opacity:tint===null ? item.opacity : alpha(tint),
      bold:!!(boldTag || bold || android && item.bold),italic:!!(italic || android && item.italic),
      underline:decoration.includes('underline') || Boolean(android && item.underline),
      strikethrough:decoration.includes('line-through'),...(background ? {highlightColor:background.toLowerCase()} : {})};
    const differences=Object.fromEntries(Object.entries(properties).filter(([key,value])=>{
      const base=(key==='fontKey' ? baseFace : item[key])??false;
      return value!==undefined && (key==='fontSize' ? Math.abs(base-value)>1e-7 : base!==value);
    }));
    if (end>offset && Object.keys(differences).length) runs.push({start:offset,end,...differences});
    offset=end;
    content+=text;
  }
  // Native exports can narrow punctuation and escape spaces in the plain-text copy.
  // Compare those encodings while retaining the rich-text glyphs and span offsets.
  if (android && content===item.text+'\n') {
    content=content.slice(0,-1);
    offset--;
    if (runs.at(-1)?.end>offset) runs.at(-1).end=offset;
    if (runs.at(-1)?.start===offset) runs.pop();
  }
  const harmony=html.startsWith('<version data-client="HarmonyOS"');
  const narrowHarmony=value=>value.replace(/[．，：＝＋]/g,glyph=>String.fromCharCode(glyph.charCodeAt(0)-0xfee0));
  const normalizedContent=harmony ? narrowHarmony(content) : content.replace(/．/g,'.');
  const normalizedPlain=harmony ? narrowHarmony(item.text.replaceAll('&nbsp;',' ')) : item.text;
  if (content!==item.text && normalizedContent!==normalizedPlain) {
    throw Error('StarNote 富文本与纯文本内容不一致，请提供包含此页外观的配套 PDF');
  }
  if (content!==item.text) item.starFixedText=true;
  item.text=content;
  item.align=wrapper?.[1]??item.align;
  item.fontKey=baseFace;
  if (!runs.length) return;
  if (runs.every(run=>run.strikethrough===true) && runs[0].start===0 && runs.at(-1).end===offset &&
      runs.every((run,index)=>index===0 || runs[index-1].end===run.start)) {
    item.strikethrough=true;
    for (const run of runs) delete run.strikethrough;
  }
  const overrides=runs.filter(run=>Object.keys(run).length>2);
  if (overrides.length) item.runs=overrides;
}

// Version 1 point files end with a big-endian directory offset. Entries
// are UUID + offset + size. Only read ranges referenced by live records.
function pointIndex(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const end=bytes.length-4, start=view.getUint32(end);
  if (view.getUint32(0)!==1 || start<76 || start>end || (end-start)%44) throw Error('StarNote 点索引无效');
  const index=new Map();
  for (let i=start;i<end;i+=44) {
    const id=decode.decode(bytes.subarray(i,i+36));
    const pos=view.getUint32(i+36), size=view.getUint32(i+40);
    if (pos<76 || pos+size>start || size<4 || (size-4)%16 || size>1600004 || index.has(id)) throw Error('StarNote 笔迹范围无效');
    index.set(id,bytes.subarray(pos,pos+size));
  }
  return index;
}

async function pdfPaper(row,files,root,cache) {
  const prefix='document/'+root+'resource/content/';
  const path=row.text(10).replace(/^[/]/,'');
  const filename=path.startsWith(prefix) ? path.slice(prefix.length) : '';
  if (!filename || /[/\\]/.test(filename) || filename==='.' || filename==='..') throw Error('PDF 底图路径无效');
  const bytes=files.get(root+'resource/content/'+filename);
  if (!bytes) throw Error('PDF 底图资源缺失');
  if (!cache.has(filename)) cache.set(filename,{pdf:await readPdf(bytes),bytes});
  const {pdf,bytes:originalBytes}=cache.get(filename), {pageIndex:index}=json(row,11);
  if (!Number.isInteger(index) || index<0 || index>=pdf.getPageCount()) throw Error('PDF 底图页码无效');
  return {pdf,index,originalBytes,resource:filename};
}

async function paper(page,files,root,id,contentPath) {
  const directory=root+'template/json/';
  const fallback=directory+id+'.template_json';
  let key=fallback;
  if (contentPath) {
    // Accept the legacy exporter path without its leading slash as well.
    const path=contentPath.replace(/^\//,'');
    const prefix='document/'+directory;
    const name=path.startsWith(prefix) ? path.slice(prefix.length) : '';
    if (!/^[^/\\]+\.template_json$/.test(name)) throw Error('纸张模板路径无效');
    key=directory+name;
  }
  const template=files.get(key);
  if (!template) {
    if (contentPath) throw Error('纸张模板资源缺失');
    return;
  }
  const props=jsonValue(template).properties;
  const color=props.fillAttr?.color??-1, path=props.imageAttr?.relativePath;
  if (!path) {
    const templateName=props.resourceAttr?.resName;
    if (templateName && templateName!=='template_empty') throw Error('无法重建纸张模板 '+templateName);
    if (color===-1) return;
  }
  const pdf=await PDFDocument.create(), p=pdf.addPage(page.size);
  const [width,height]=page.size;
  if (color>>>24) p.drawRectangle({width,height,opacity:alpha(color),color:rgb(...[16,8,0].map(n=>((color>>>n)&255)/255))});
  const resource=files.get(root+path);
  if (resource && ((path.endsWith("/template_cornell_wide_spacing.svg") && ruledPaper(p,resource)) ||
      (path.endsWith("/cover_simple_seal.svg") && sealCover(p,resource)))) {
    page.paper={pdf,index:0};
    return;
  }
  if (resource && imageSize(resource)) {
    const bitmap=resource[0]===0x89 ? await pdf.embedPng(resource) : await pdf.embedJpg(resource);
    p.drawImage(bitmap,{width,height});
    page.paper={pdf,index:0};
    return;
  }
  const image=resource && await vectorImage(resource);
  if (image) p.drawImage(await pdf.embedPng(image),{width,height});
  else if (path) throw Error(resource ? '无法渲染纸张图案' : '纸张图案资源缺失');
  page.paper={pdf,index:0};
}

async function table(info,[x,y,u,v],emit,target) {
  const {rowCount:m,colCount:n,tableAttr:attr}=info;
  if (![m,n].every(k=>Number.isInteger(k)&&k>0&&k<=500) || !(x<u&&y<v)) throw Error('StarNote 表格大小无效');
  function boundaries(start,end,count,sizes) {
    const valid=Array.isArray(sizes) && sizes.length===count && sizes.every(v=>Number.isFinite(v)&&v>0);
    const total=valid?sizes.reduce((a,b)=>a+b,0):count;
    if(!Number.isFinite(total)) throw Error('StarNote 表格尺寸无效');
    let sum=0;
    return [start,...Array.from({length:count},(_,i)=>{
      sum+=valid?sizes[i]:1;
      return i===count-1?end:start+(end-start)*(sum/total);
    })];
  }
  const xs=boundaries(x,u,n,info.colWidths),ys=boundaries(y,v,m,info.rowHeights);
  const colors=new Map();
  async function fill(rect,color) {
    if(target.length>=100000 || colors.size>=4096 && !colors.has(color)) throw Error('StarNote 表格填充过多');
    if(!colors.has(color)) colors.set(color,await backplate(color));
    target.push({kind:'image',bytes:colors.get(color),rect:rect.map(q=>q*scale)});
  }
  if(attr.fillColorEnable && attr.fillColor>>>24) await fill([x,y,u,v],attr.fillColor);
  if(attr.rowTitleEnable) await fill([x,y,u,ys[1]],0xffd2d2d2);
  if(attr.colTitleEnable && (!attr.rowTitleEnable || m>1)) await fill([x,ys[attr.rowTitleEnable?1:0],xs[1],v],0xffd2d2d2);
  // Adjacent slots with the same owner have no internal border.
  const owner=new Uint32Array(m*n);
  for(const row of info.cells??[]) for(const cell of row??[]) {
    if(!cell) continue;
    const {startRow:r,startCol:c,rowSpan:h=1,colSpan:w=1}=cell;
    if(![r,c,h,w].every(Number.isInteger)||r<0||c<0||h<1||w<1||r+h>m||c+w>n) continue;
    const id=r*n+c+1;
    if(owner[id-1]) continue;
    for(let k=r;k<r+h;k++) owner.fill(id,k*n+c,k*n+c+w);
    if(cell.fillColorEnable && cell.fillColor>>>24) await fill([xs[c],ys[r],xs[c+w],ys[r+h]],cell.fillColor);
  }
  const style={color:attr.strokeColor,width:attr.strokeWidth};
  function grid(axis,cross,horizontal) {
    for(let i=0;i<axis.length;i++) {
      const point=j=>horizontal?[cross[j],axis[i]]:[axis[i],cross[j]];
      let start=0;
      for(let j=0;j<cross.length;j++) {
        const k=horizontal?i*n+j:j*n+i;
        if(j===cross.length-1 || (i>0 && i<axis.length-1 && owner[k] && owner[k]===owner[k-(horizontal?n:1)])) {
          if(j>start) emit([point(start),point(j)],style);
          start=j+1;
        }
      }
    }
  }
  grid(ys,xs,true);
  grid(xs,ys,false);
}

async function addObject(row,page,files,root,points,warnings) {
  const type=row.num(12), color=row.num(4,-16777216), box=json(row,7);
  const rect=[box.left,box.top,box.right,box.bottom];
  if (!rect.every(x=>Number.isFinite(x)&&Math.abs(x)<1e7)) throw Error('StarNote 坐标无效');
  const [a,b,c,d,e,f]=json(row,8).values??[1,0,0,0,1,0];
  const transform=([x,y])=>[a*x+b*y+c,d*x+e*y+f];
  const zoom=Math.sqrt(Math.abs(a*e-b*d));
  const excerptData=type===41 && json(row,24).repo?.KEY_EXCERPT_INFO;
  const info=excerptData && JSON.parse(excerptData);
  const target=page.annotations;
  function emit(line,style={},pressure) {
    const opts=pressure && !Array.isArray(pressure) ? pressure : {};
    const factors=Array.isArray(pressure)?pressure:null;
    if (!line.length || target.length>=100000) throw Error('StarNote 路径无效或过多');
    const width=(style.width??row.num(5,1))*scale*zoom;
    const ink=stroke(line.map(([x,y])=>[x*scale,y*scale]),line.map((_,i)=>width*(factors?.[i]??1)),
      hexColor(typeof style.color==='number'?style.color:color),alpha(typeof style.color==='number'?style.color:color));
    if(opts.closed) ink.closed=true;
    if(opts.line && opts.line!=='solid') ink.line=opts.line;
    target.push(ink);
  }
  if (type===40) {
    const start=target.length;
    const data=json(row,20);
    const collection=JSON.parse(data.featureCollection);
    const props=json(row,24).repo??{};
    drawFeatures(collection,transform,(line,style,options={})=>{
      if (Number.isInteger(options.fillColor)) {
        const border=typeof style.color==='number'?style.color:color;
        target.push({kind:'shape',points:line.map(([x,y])=>[x*scale,y*scale]),closed:true,
          width:style.width*scale*zoom,color:hexColor(border),opacity:style.width>0?alpha(border):0,
          fill:hexColor(options.fillColor),fillOpacity:alpha(options.fillColor)});
        return;
      }
      const highlighter=props.KEY_NEW_SUB_SHAPE_TYPE===15;
      const marker=highlighter && (props.KEY_ROUND_CORNER??style.roundCorner)===false &&
        flatMarker(line,style.width*zoom);
      emit(marker?.path??line,style,marker?.factors??options);
      if(highlighter && props.KEY_UNDER_CONTENT) target.at(-1).behindContent=true;
    });
    // Only mark an intact single feature. A dash or a projected edge must
    // not be mistaken for the entire figure by a native shape exporter.
    if(collection.features.length===1 && target.length===start+1 &&
        !collection.features[0].properties?.lineStyle?.dashLineIntervals?.length) {
      target[start].starGeometry=collection.universalShapeType;
      const feature=collection.features[0];
      const snappedMarker=collection.version===2 && collection.universalShapeType==='line' &&
          feature.geometry?.type==='LineString' && feature.geometry.coordinates?.length===2 &&
          props.KEY_NEW_SUB_SHAPE_TYPE===15 && props.KEY_SHAPE_VERSION===2;
      const roundedRectangle=collection.version===4 && collection.universalShapeType==='round_rectangle' &&
          feature.geometry?.type==='MultiPoint';
      const curve=collection.universalShapeType==='curve' &&
          (feature.properties?.subType || feature.geometry?.type)==='Curve' &&
          feature.geometry?.coordinates?.length===3 && target[start].points.length===65;
      const straightLine=collection.universalShapeType==='line' &&
          feature.geometry?.type==='LineString' && target[start].points.length===2;
      const oval=['oval','circle'].includes(collection.universalShapeType) && feature.geometry?.type==='MultiPoint' &&
          ['Oval','Circle'].includes(feature.properties?.subType) && target[start].points.length===73;
      if ((snappedMarker || roundedRectangle || curve || straightLine || oval) && !row.text(13) && !row.data(14).length &&
          ['audioMarkList','audioDataSetList','audioInfoList','textContent'].every(key=>!data[key]?.length)) {
        target[start].starNativeGeometry={color,diameter:row.num(5,1),
          fields:[7,8,9,11,17,20,24].flatMap(key=>row.data(key).length ? [[key,row.data(key)]] : [])};
      }
    }
    // The fill and sampled dashes belong to one native rounded rectangle.
    const feature=collection.features[0];
    if (collection.version===4 && collection.universalShapeType==='round_rectangle' &&
        collection.features.length===1 && feature.geometry?.type==='MultiPoint' &&
        feature.properties?.subType==='RoundRectangle' && feature.properties.lineStyle?.dashLineIntervals?.length &&
        target.length>start+1 && target[start].kind==='shape' && !row.text(13) && !row.data(14).length &&
        ['audioMarkList','audioDataSetList','audioInfoList','textContent'].every(key=>!data[key]?.length)) {
      const native={color,diameter:row.num(5,1),
        fields:[7,8,9,11,17,20,24].flatMap(key=>row.data(key).length ? [[key,row.data(key)]] : [])};
      const members=target.slice(start);
      for (const [index,item] of members.entries()) item.starGeometryPart={native,index,count:members.length};
    }
    warnings.add('部分几何图形按笔迹路径重建，曲线、箭头和虚线可能有差异');
  } else if ([2,5,15,39,46,47,49].includes(type)) {
    const pointBytes=points.get(row.text(16))?.get(row.text(1));
    if (!pointBytes || pointBytes.length<=4) throw Error('StarNote 缺少笔迹点');
    const view=new DataView(pointBytes.buffer,pointBytes.byteOffset,pointBytes.byteLength);
    const samples=[];
    for (let j=4;j<pointBytes.length;j+=16) {
      samples.push([view.getFloat32(j),view.getFloat32(j+4),view.getUint16(j+10)/32767]);
    }
    const line=samples.map(transform);
    // The native ballpoint sample ends with a pen-up value of 32 after an
    // otherwise full-pressure path. Preserve real tapered ends.
    const ballpointPenUp=type===2 && samples.length>2 && samples.at(-1)[2]===32/32767 &&
      samples.slice(0,-1).every(p=>p[2]===1);
    const pressure=samples.map(([,,value],index)=>Math.min(1,Math.max(.1,ballpointPenUp && index===samples.length-1 ? 1 : value)));
    const options=json(row,24).repo??{};
    if(type===39) {
      // Native StarNote writes an empty string for the default bias pattern.
      const storedPattern=options.KEY_TAPE_FILL_STYLE;
      const pattern=storedPattern==='' || storedPattern==null ? 'TAPE_FILL_STYLE_BIAS' : storedPattern;
      if (!isKnownStarNoteTapePattern(pattern)) throw Error('StarNote 胶带纹理无法识别，无法确认原始外观');
      const rectangle=options.KEY_NEW_SUB_SHAPE_TYPE===1;
      const path=rectangle ? [[rect[0],(rect[1]+rect[3])/2],[rect[2],(rect[1]+rect[3])/2]] : line;
      emit(path,rectangle && zoom>0 ? {width:(rect[3]-rect[1])/zoom} : {});
      const ink=target.at(-1);
      ink.tapePattern=pattern;
      if(rectangle) ink.tapeRect=rect.map(q=>q*scale);
      if ([1,7,36].includes(options.KEY_NEW_SUB_SHAPE_TYPE) && !row.text(13) &&
          line.every(point=>point.every(value=>Math.abs(value)<1e7))) {
        ink.starTape={pointBytes,box:row.data(7),matrix:row.data(8),brush:row.data(11),
          line:row.data(17),properties:row.data(24),diameter:row.num(5),color,secondaryColor:row.num(23,color)};
      }
    } else if(type===15 && options.KEY_ROUND_CORNER===false) {
      const marker=flatMarker(line,row.num(5,1)*zoom);
      emit(marker?.path??line,{},marker?.factors??pressure);
    } else emit(line,{},type===47?nibFactors(line,pressure):pressure);
    if(type===15) Object.assign(target.at(-1),{blend:true,highlighter:true});
    if(type===15 && options.KEY_UNDER_CONTENT) target.at(-1).behindContent=true;
    if(type===46) target.at(-1).brush='pencil';
    const nibMetadata=type===47 ? json(row,20) : null;
    if(type===47 && !row.text(13) && !row.data(14).length &&
        ['audioMarkList','audioDataSetList','audioInfoList','textContent'].every(key=>!nibMetadata?.[key]?.length)) {
      const ink=target.at(-1);
      ink.starBroadNib={pointBytes,diameter:row.num(5),color,
        secondaryColor:row.num(23,color),fields:[7,8,9,11,17,20,24].flatMap(key=>
          row.data(key).length ? [[key,row.data(key)]] : []),
        points:ink.points.map(point=>point.slice()),width:ink.width,widthFactors:ink.widthFactors.slice()};
    }
  } else if (info?.style===3 && info.type===1 && info.rectList?.length) {
    for(const {left:x,top:y,right:u,bottom:v} of info.rectList) {
      if(![x,y,u,v].every(q=>Number.isFinite(q)&&Math.abs(q)<1e7) || !(x<u && y<v)) throw Error('摘录范围无效');
      const style={color:info.color??color,width:1.2};
      for(const t of [y,v]) for(let i=x;i<u;i+=18) emit([[i,t],[Math.min(i+9,u),t]],style);
      for(const t of [x,u]) for(let i=y;i<v;i+=18) emit([[t,i],[t,Math.min(i+9,v)]],style);
      if(info.note) emit([[x-14,y-37],[x+14,y-37],[x+14,y-17],[x+3,y-17],[x,y-12],[x-3,y-17],[x-14,y-17],[x-14,y-37]],{...style,width:8});
    }
    warnings.add('摘录以范围线标注，未保留备注内容和跳转');
  } else if ([19,35,41,42].includes(type)) {
    const path=json(row,14).relativePath?.split('/').pop();
    let bytes=files.get(root+'resource/data/'+path);
    if (!bytes) throw Error('StarNote 图片缺失');
    const rasterizedSvg=/\.svg$/i.test(path);
    if (rasterizedSvg) bytes=await vectorImage(bytes);
    if (!bytes || !imageSize(bytes)) return '图片编码无法读取或当前环境不能渲染该图片';
    target.push({kind:'image',rect:rect.map(value=>value*scale),bytes,...(rasterizedSvg ? {rasterizedSvg} : {})});
    if (type===41 || type===42) warnings.add('摘录转为图片，未保留跳转');
  } else if (type===16 || type===45 || type===48 || type===33) {
    const style=json(row,9), tag=type===45;
    const link=type===33 ? json(row,10) : null;
    if (type===33 && (link?.key!=='NOTE' || typeof link.docBean?.title!=='string')) throw Error('无法识别笔记链接');
    const tagData=tag ? json(row,10) : null;
    let text=link ? link.docBean.title : tag ? tagData.tagList.map(t=>'# '+t.content).join(' ') : row.text(10).replace(/\n$/,'');
    const html=type===16 ? row.text(22) : '';
    const encodedSpaces=type===16 && !html && /&(?:nbsp|#160|#x0*a0);/i.test(text);
    if (encodedSpaces) text=text.replace(/&(?:nbsp|#160|#x0*a0);/gi,' ');
    if (!text) return '空文本框未保留';
    if (tag) {
      const [x,y,u,v]=rect;
      target.push({kind:'image',starTagPlate:true,rect:rect.map(q=>q*scale),bytes:await backplate(0xffffeb40,(u-x)/(v-y))});
      warnings.add('标签转为普通文字');
    }
    // Recognized characters store the visible ink color separately from the text default.
    const inkColor=type===48 && alpha(row.num(23)) ? row.num(23) : color;
    const face=type===48 && typeof style.fontFace==='string' ?
      style.fontFace.split(/[/\\]/).pop().replace(/\.(ttf|otf|ttc)$/i,'') : '';
    let fontSize=tag?30:style.textSize;
    // Text boxes are already in page coordinates, but the font is in local units.
    const scaled=type===16 && Number.isFinite(fontSize) && zoom>0 && Math.abs(zoom-1)>1e-5 &&
      Math.abs(rect[2]-rect[0]-style.textWidth*zoom)<1;
    if (scaled) fontSize*=zoom;
    if (type===48 || link) {
      const [x,y,u,v]=rect;
      if (!(x<u && y<v) || (fontSize!=null && (!Number.isFinite(fontSize) || fontSize<=0))) {
        throw Error('StarNote 识别文字或笔记链接的尺寸无效');
      }
      fontSize=Math.min(fontSize??Infinity,v-y,(u-x)/Array.from(text).length);
      if (link) warnings.add('笔记链接转为标题文字，未保留跳转');
    }
    const item={kind:'text',text,rect:rect.map(v=>v*scale),fontSize:fontSize*scale,
      fontKey:face || (tag || type===48 || link?'PingFangSC-Regular':style.fontFace),
      color:tag?'#bd9c28':hexColor(inkColor),opacity:tag?1:alpha(inkColor),
      bold:!!style.textBold,italic:!!style.textItalic,underline:!!style.textUnderline,align:tag?'center':'left',
      ...(scaled || encodedSpaces ? {starFixedText:true} : {}),
      ...(tag?{starTag:{data:tagData,style,matrix:[a,b,c,d,e,f],color}}:{})};
    if (html) readTextSpans(html,item,scale*(scaled?zoom:1));
    if (type===48 && !row.text(13) && !row.data(14).length && !row.data(20).length && !row.data(26).length) {
      item.starRecognition={color,inkColor:row.num(23),
        fields:[7,8,9,10,11,24].flatMap(key=>row.data(key).length ? [[key,row.data(key)]] : []),
        text:item.text,rect:item.rect.slice(),fontKey:item.fontKey,fontSize:item.fontSize,
        glyphColor:item.color,opacity:item.opacity,bold:item.bold,italic:item.italic,underline:item.underline};
    }
    target.push(item);
  } else if (type===298997141) {
    const grouped=json(row,24).repo?.KEY_SHAPE_GROUP_TYPE==='2';
    target.push({kind:'image',rect:rect.map(q=>q*scale),bytes:await backplate(grouped?0xffffffff:color)});
    warnings.add('便签底色转为独立图片，与文字分开编辑');
  } else if (type===406657105) {
    await table(JSON.parse(json(row,24).repo.KEY_TABLE_INFO),rect,emit,target);
    warnings.add('表格按行列尺寸重建，网格线可编辑，不保留单元格功能');
  } else return '未识别的 StarNote 对象类型';
}

export {identifyNoteArchive};

export async function importStarNote(outer,name,{collectObjectFailures=false,collectPaperFailures=false}={}) {
  let files=outer;
  if (outer.has('extraInfo')) {
    const entries=[...outer].filter(([p])=>/^[^/]+\.note$/i.test(p));
    if (jsonValue(outer.get('extraInfo')).version!==2 || entries.length!==1) throw Error('仅支持单本 StarNote v2 档案');
    files=await unzip(entries[0][1]);
  }
  const docs=[...files.keys()].filter(p=>p.endsWith('/note/pb/note_info'));
  if (docs.length!==1) throw Error('StarNote 文档索引无效');
  const root=docs[0].slice(0,-'note/pb/note_info'.length);
  const {ids,sizes,virtualPages}=starPages(files,root);
  const pdfs=new Map();
  const info=new Wire(files.get(docs[0])).sub(1);
  const pdfScene=json(info,7).activeScene===3;
  const pages=new Map(), warnings=new Set(), recordings=[], sourceObjects=[];
  for (const id of ids) {
    const size=sizes[id];
    const page=sheet([size.width*scale,size.height*scale]);
    try {
      const virtual=virtualPages.get(id), contentType=virtual?.text(9);
      if (virtual?.num(5)) throw Error('活动页面引用了已删除的页面版本');
      if (contentType==='import_pdf' || contentType==='pdf') page.paper=await pdfPaper(virtual,files,root,pdfs);
      else if (contentType && contentType!=='geo_layout') throw Error('无法解析页面内容类型 '+contentType);
      else if (!contentType && pdfScene) throw Error('缺少 PDF 页面引用');
      else await paper(page,files,root,id,virtual?.text(10));
    } catch (error) {
      const pageNumber=pages.size+1;
      if (!collectPaperFailures) throw objectFailure(pageNumber,'StarNote 纸张底图',error.message);
      sourceObjects.push({page:pageNumber,pageId:id,kind:'paper',status:'failed',reason:error.message});
    }
    pages.set(id,page);
  }
  const points=new Map();
  for (const [path,bytes] of files) {
    if (!path.startsWith(root+'point/')||!path.endsWith('#points')) continue;
    const [id,key]=path.split('/').pop().split('#');
    if (!pages.has(id)) continue;
    if (!points.has(id)) points.set(id,new Map());
    points.get(id).set(key,pointIndex(bytes));
  }
  const references=[], referenceTargets=new Map();
  let budget=256*1024**2;
  const order=new Map(ids.map((id,i)=>[id,i]));
  const objectArchives=[...files].filter(([path])=>path.startsWith(root+'shape/')&&path.endsWith('.zip')).sort(([a],[b])=>{const pa=a.split('/').pop().split('#'),pb=b.split('/').pop().split('#');return ((order.get(pa[0])??-1)-(order.get(pb[0])??-1))||((Number(pa[2])||0)-(Number(pb[2])||0))});
  for (const [path,bytes] of objectArchives) {
    if (!path.startsWith(root+'shape/')||!path.endsWith('.zip')) continue;
    const id=path.split('/').pop().split('#')[0], page=pages.get(id);
    if (virtualPages.get(id)?.num(5)===1) continue;
    const pageNumber=page ? order.get(id)+1 : null;
    for (const raw of (await unzip(bytes)).values()) {
      if ((budget-=raw.length)<0) throw Error('StarNote 对象数据过大');
      for (const row of rows(raw)) {
        if (row.num(15)) continue;

        const source={sourceId:row.text(1),sourceType:row.num(12),sourceGroup:row.text(13),page:pageNumber,pageId:id};
        const start=page?.annotations.length??0;
        let reason, status='parsed', kind='visual', reference;
        try {
          const resource=row.data(14).length ? json(row,14) : null;
          if (resource?.type===2) {
            kind='recording';
            const filename=typeof resource.relativePath==='string' ? resource.relativePath.split('/').pop() : '';
            const data=filename && files.get(root+'resource/data/'+filename);
            if (data?.length) {
              recordings.push({name:filename,bytes:data,title:resource.title,duration:resource.audioDuration/1000,
                recordedAt:row.num(2),sourceId:source.sourceId,page:pageNumber});
            } else {
              status='omitted';
              reason='StarNote 录音资源缺失或为空';
            }
          } else if (page && source.sourceType===2000) {
            const ref=json(row,26).shapeReferenceBean, {left,top,right,bottom}=json(row,7);
            if (typeof ref?.shapeId!=='string' || !ref.shapeId || typeof ref.pageId!=='string' || !ref.pageId ||
                ![left,top,right,bottom].every(n=>Number.isFinite(n) && Math.abs(n)<1e7) ||
                !(left<right && top<bottom)) throw Error('跨页引用无效');
            const rect=[left,top,right,bottom].map(n=>n*scale);
            if (rect[2]<=0 || rect[3]<=0 || rect[0]>=page.size[0] || rect[1]>=page.size[1]) {
              status='omitted';
              reason='已忽略完全位于页面外的跨页引用';
            } else {
              const item={kind:'image',rect};
              reference={item,ref,page};
              page.annotations.push(item);
            }
          } else if (page) {
            reason=await addObject(row,page,files,root,points.get(id)??new Map(),warnings);
            if (page.annotations.length===start) {
              status=source.sourceType===16 && reason==='空文本框未保留' ? 'omitted' : 'unrecognized';
              reason??='没有可保留的视觉内容';
            }
          } else {status='unrecognized'; reason='对象未关联到页面';}
        } catch (error) {
          if (!collectObjectFailures) {
            const failure=objectFailure(pageNumber,'StarNote 对象 '+source.sourceType,error.message);
            failure.objectIssue.sourceObjectId=source.sourceId;
            throw failure;
          }
          if (page) page.annotations.length=start;
          status='failed';
          reason=error.message;
        }
        if (reason) warnings.add(reason);
        const emitted=page?.annotations.slice(start)??[];
        for(const item of emitted) Object.assign(item,{sourceId:source.sourceId,sourceType:source.sourceType,sourceGroup:source.sourceGroup});
        const trace={...source,kind,status,reason,outputs:emitted.length,
          ...(emitted.some(item=>item.rasterizedSvg) ? {representation:'rasterized-svg'} : {})};
        sourceObjects.push(trace);
        if (reference) references.push({...reference,trace});
      }
    }
  }
  // Resolve forward references without moving their placeholders in the drawing order.
  const failedReferences=new Set();
  for (const {item,ref,page,trace} of references) {
    if (!referenceTargets.has(ref.pageId)) {
      const images=new Map();
      for (const image of pages.get(ref.pageId)?.annotations??[]) {
        if (image.kind==='image' && image.bytes && image.sourceType!==2000) {
          images.set(image.sourceId,images.has(image.sourceId)?null:image);
        }
      }
      referenceTargets.set(ref.pageId,images);
    }
    const image=referenceTargets.get(ref.pageId).get(ref.shapeId);
    if (image) {
      item.bytes=image.bytes;
      if (image.rasterizedSvg) trace.representation='rasterized-svg';
      continue;
    }
    const reason=image===null?'跨页引用对应多张图片':'跨页引用未找到对应图片';
    if (!collectObjectFailures) {
      const failure=objectFailure(trace.page,'StarNote 对象 '+trace.sourceType,reason);
      failure.objectIssue.sourceObjectId=trace.sourceId;
      throw failure;
    }
    Object.assign(trace,{status:'failed',reason,outputs:0});
    warnings.add(reason);
    failedReferences.add(item);
  }
  for(const page of pages.values()) {
    const backs=new Map(page.annotations.filter(a=>a.sourceGroup && a.sourceType===298997141).map(a=>[a.sourceGroup,a]));
    const moved=new Set();
    page.annotations=page.annotations.flatMap(item=>{
      if(moved.has(item) || failedReferences.has(item)) return [];
      const back=backs.get(item.sourceGroup);
      if(item===back) backs.delete(item.sourceGroup);
      if(item.sourceType!==16 || !back) return [item];
      backs.delete(item.sourceGroup);
      moved.add(back);
      return [back,item];
    });
  }
  const sheets=[...pages.values()];
  let originalPdf=null;
  if (pdfs.size===1) {
    const [{pdf,bytes}]=pdfs.values();
    // The original catalog can be reused only when all source pages appear
    // once, in their original order and without a resized note canvas.
    if (pdf.getPageCount()===sheets.length && sheets.every((page,index)=>
      page.paper?.pdf===pdf && page.paper.index===index &&
      pageSize(pdf.getPage(index)).every((size,axis)=>Math.abs(size-page.size[axis])<1e-7))) {
      originalPdf=bytes;
    }
  }
  const model=documentModel(name,sheets,originalPdf);
  model.sourceFormat='starnote';
  restoreFreeNotesStandardWidths(sheets,files.get(root+freeNotesInkIndexPath));
  model.sourceObjects=sourceObjects;
  model.recordings=recordings;
  const missing=sourceObjects.filter(o=>o.kind==='visual' && !o.outputs).length;
  if(missing) warnings.add(missing+' 个页面对象未导入');

  model.warnings=[...warnings];
  return model;
}
