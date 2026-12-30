import {writePdfInkWidths} from './pdf-ink-widths.js';
import {starGeometryAppearance} from './starnote-geometry.js';
import {concat,crc32,jsonBytes,zipCompact,zipStore} from './archive.js';
import {field,uuid} from './wire.js';
import {freeNotesInkIndexPath,hasFreeNotesStandardWidth,styledSpans,dashRuns,displayPaths,mayOverlap,objectFailure,paintBounds,recordInkChange,sampledEllipse,sheet} from './model.js';
import {hasCompletePictureData,imageSize,jpeg2000Size} from './image-size.js';
import {hasCharacterHighlight} from './text-render.js';
import {foldPdfAnnotationAppearances,isBlankPdfContent,matchesGoodNotesAppearanceSize,makePdf,pageSize,pdfLinkTargetPages,readPdf,readPdfDocumentAttachments,createCompanionPaperOrderCheck,sameNotebookPaper} from './pdf.js';

const units=254/72;
const json=(key,value)=>field(key,jsonBytes(value));
const message=(key,...fields)=>field(key,concat(fields));
const identifier=()=>uuid().toLowerCase();
const identity=[1,0,0,0,1,0,0,0,1];
const encoder=new TextEncoder();
// The desktop importer copies a PNG cover before registering the document.
// This placeholder adds no content to the actual pages.
const coverPng=Uint8Array.of(
  137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,
  8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,120,156,99,248,255,255,
  255,127,0,9,251,3,253,42,134,227,138,0,0,0,0,73,69,78,68,174,66,96,130,
);
const penTypes=new Map([['standard-ink',2],['fine-pen',2],['pencil',46]]);

const argb=(color,opacity)=>Math.round(255*opacity)*0x1000000+parseInt(color.slice(1),16);
const nativeArgb=color=>BigInt.asUintN(64,BigInt(color));
const solidLine={lineStyle:{type:0,phase:0,dashLineIntervals:[]},
  arrowStyle:{direction:0,arrowLenFactor:6,arrowHeight:8,halfBottomLine:5.5}};
const textEntities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'};
const escapeText=value=>value.replace(/[&<>"]/g,ch=>textEntities[ch]);

function nativeTag(item,plate) {
  const tags=item.starTag?.data?.tagList;
  return item.sourceType===45 && item.sourceId && plate?.starTagPlate && plate.sourceId===item.sourceId &&
    item.rect?.every((value,axis)=>value===plate.rect?.[axis]) && tags?.length>0 &&
    tags.every(entry=>entry.modeType===1 && entry.type===2 && entry.status===0 &&
      !entry.parentId && !entry.documentId && !entry.pageUniqueId && typeof entry.content==='string') &&
    tags.map(entry=>'# '+entry.content).join(' ')===item.text;
}

function tagRecord(item,id,page,key,time) {
  const [left,top,right,bottom]=item.rect.map(value=>value*units);
  const {data,style,matrix,color}=item.starTag;
  return message(1,field(1,id),field(2,time),field(3,time),field(4,nativeArgb(color)),field(5,1,5),
    json(7,{left,top,right,bottom}),json(8,{values:[...matrix,0,0,1]}),json(9,style),
    json(10,data),field(12,45),field(16,key),json(17,solidLine),field(18,page),
    json(19,[]),json(21,[]),field(23,nativeArgb(color)),json(24,{repo:{}}),field(27,0xffffffffffffffffn));
}

function canEncodeText(item) {
  const {text,rect,fontKey,fontSize}=item;
  if (item.highlightColor!=null && !/^#[0-9a-f]{6}$/i.test(item.highlightColor)) return false;
  const opacity=item.opacity??1, inkColor=item.color??'#000000';
  return Boolean(text && rect?.length===4 && rect.every(v=>Number.isFinite(v) && Math.abs(v*units)<1e7) &&
    rect[0]<rect[2] && rect[1]<rect[3] && Number.isFinite(fontSize) && fontSize>0 &&
    (fontKey==='' && item.sourceType===16 || fontKey && /^[\p{L}\p{N} _.-]+$/u.test(fontKey)) &&
    /^#[0-9a-f]{6}$/i.test(inkColor) && opacity>0 && opacity<=1 &&
    (!item.align || item.align==='left' || item.align==='center') && !item.rotation && (!item.runs?.length || item.runs.every(run=>
      canEncodeText({...item,...run,runs:null}))) &&
    !item.backgroundColor && !item.glyphBounds && !item.lineHeight && !item.letterSpacing);
}

function recognitionRecord(item,id,page,key,time) {
  const native=item.starRecognition;
  if (!native || item.rotation || item.backgroundColor || item.runs?.length || item.align!=='left' ||
      item.color!==native.glyphColor || !item.rect?.every((value,index)=>value===native.rect[index]) ||
      ['text','fontKey','fontSize','opacity','bold','italic','underline'].some(property=>item[property]!==native[property])) return;
  return message(1,field(1,id),field(2,time),field(3,time),field(4,nativeArgb(native.color)),
    ...native.fields.map(([number,bytes])=>field(number,bytes)),field(12,48),field(16,key),
    field(18,page),json(19,[]),json(21,[]),field(23,nativeArgb(native.inkColor)),field(27,0xffffffffffffffffn));
}

function textRecord(item,id,page,key,time) {
  if (!canEncodeText(item)) return;
  const {text,rect,fontKey,fontSize}=item;
  const opacity=item.opacity??1, inkColor=item.color??'#000000';
  const [left,top,right,bottom]=rect.map(v=>v*units);
  const color=argb(inkColor,opacity), textSize=fontSize*units;
  const style={pointScale:1,textSpacing:1,textHeight:bottom-top,textWidth:right-left,
    alignType:0,paddingEnd:0,paddingStart:0,fontFace:fontKey,orientation:0,vertical:false,
    textLayoutMode:'UNDEFINED',textConvertType:'NONE',textSize,
    textBold:!!item.bold,textItalic:!!item.italic,textUnderline:!!item.underline};
  const spans=[];
  for(const [value,part] of styledSpans(item)) {
    const size=part.fontSize*units, face=part.fontKey;
    const tint=argb(part.color??inkColor,part.opacity??opacity);
    const css=['font-size:'+size+'px',...(face?['font-family:'+face]:[]),'color:#'+tint.toString(16).padStart(8,'0').toUpperCase()];
    if(part.bold) css.push('font-weight:bold');
    if(part.italic) css.push('font-style:italic');
    const decoration=[part.underline&&'underline',part.strikethrough&&'line-through'].filter(Boolean);
    if(decoration.length) css.push('text-decoration:'+decoration.join(' '));
    if(part.highlightColor) css.push('background-color:'+part.highlightColor);
    const faceAttribute=face ? ' face="'+escapeText(face)+'"' : '';
    spans.push('<font'+faceAttribute+' data-size="'+size+'px" style="'+escapeText(css.join(';'))+';">'+
      escapeText(value).replaceAll('\n','<br>')+'</font>');
  }
  // Native centered text records carry paragraph alignment in the rich-text wrapper.
  const align=item.align==='center' ? 'center' : 'left';
  const html='<version data-client="iOS" data-version="3"></version><div align="'+align+'">'+spans.join('')+'</div>';
  return message(1,field(1,id),field(2,time),field(3,time),field(4,color),json(7,{left,top,right,bottom}),
    json(8,{values:identity}),json(9,style),field(10,text+'\n'),field(12,16),field(16,key),json(17,solidLine),
    field(18,page),json(19,[]),json(20,{audioMarkList:[],textSize:0,audioDataSetList:[],textContent:'',audioInfoList:[]}),
    json(21,[]),field(22,html),field(23,color),json(24,{repo:{KEY_SHAPE_VERSION:3}}),field(27,0xffffffffffffffffn));
}

function polygonRecord(item,id,page,time) {
  if (!(item.kind==='shape' || (item.kind==='stroke' && item.starGeometry)) ||
      !item.closed || item.path || item.blend || item.behindContent || item.texture || item.tapePattern || item.shadow || item.airbrush ||
      (item.brush && item.brush!=='standard-ink') ||
      (item.line && item.line!=='solid') || item.widthFactors?.some(f=>f!==1)) return;
  const vertices=[...(item.points??[])];
  if (!vertices.every(p=>p.length===2 && p.every(n=>Number.isFinite(n) && Math.abs(n*units)<1e7))) return;
  const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  if (vertices.length>1 && distance(vertices[0],vertices.at(-1))<1e-7) vertices.pop();
  const n=vertices.length;
  if (n<3 || n>6 || new Set(vertices.map(p=>p.join(','))).size!==n) return;
  const edges=vertices.map(([x,y],i)=>{
    const [u,v]=vertices[(i+1)%n];
    return [u-x,v-y];
  });
  // Native regular-polygon controls are appropriate for convex figures only.
  const turns=edges.map(([x,y],i)=>{
    const [u,v]=edges[(i+1)%n];
    return (x*v-y*u)/(Math.hypot(x,y)*Math.hypot(u,v));
  });
  if (!(turns.every(t=>t>1e-7) || turns.every(t=>t< -1e-7))) return;
  const orientation=Math.sign(turns[0]);
  if (!edges.every(([dx,dy],i)=>vertices.every(([x,y],j)=>
    j===i || j===(i+1)%n || orientation*(dx*(y-vertices[i][1])-dy*(x-vertices[i][0]))>0))) return;
  let type={3:'triangle',5:'pentagon',6:'hexagon'}[n];
  if (n===4) {
    const equalSides=Math.abs(distance(vertices[0],vertices[1])-distance(vertices[1],vertices[2]))<
      (item.oneNoteNativePolygon?1e-4:1e-7);
    if (turns.every(t=>Math.abs(t)>1-1e-12)) type=equalSides?'square':'rectangle';
    else if (item.oneNoteNativePolygon && Math.hypot(edges[0][0]+edges[2][0],edges[0][1]+edges[2][1])<1e-4 &&
        Math.hypot(edges[1][0]+edges[3][0],edges[1][1]+edges[3][1])<1e-4) {
      type=equalSides?'rhombus':'parallelogram';
    } else return;
  }
  if (item.starGeometry && item.starGeometry!==type &&
      !(['rectangle','square'].includes(type) && ['rectangle','square'].includes(item.starGeometry))) return;

  const opacity=item.opacity??1, fillOpacity=item.fillOpacity??1;
  const validColor=value=>/^#[0-9a-f]{6}$/i.test(value);
  if (!Number.isFinite(item.width) || item.width<0 || !validColor(item.color) ||
      (item.fill && !validColor(item.fill)) ||
      ![opacity,fillOpacity].every(a=>Number.isFinite(a) && a>=0 && a<=1)) return;
  const hasStroke=item.width>0 && opacity>0;
  const hasFill=!!item.fill && fillOpacity>0;
  if (!hasStroke && !hasFill) return;
  const color=argb(item.color,opacity);
  const xs=vertices.map(p=>p[0]*units), ys=vertices.map(p=>p[1]*units);
  const left=Math.min(...xs),top=Math.min(...ys),right=Math.max(...xs),bottom=Math.max(...ys);
  const local=xs.map((x,i)=>[x-left,ys[i]-top]);
  const coords=local.map((p,i)=>[p,local[(i+1)%n]]);
  const props={drawOrigin:'LEFT_TOP',subType:'',underContent:false,ignoreFirstColumn:false,
    ignoreFirstRow:false,radius:0,forceFullFit:false};
  const rectangle=n===4;
  const collection={type:'FeatureCollection',version:2,fromShapeType:-1,universalShapeType:type,
    properties:{...props,selectionPointType:rectangle?'SCALE':'DRAG',
      useFixedRatio:['square','pentagon','hexagon'].includes(type),
      ...(!rectangle && {createAttr:{selectionPointIndex:1,selectionPointType:'SCALE'}})},
    features:[{type:'Feature',geometry:{type:'Polygon',fromShapeType:-1,coordinates:coords},
      properties:{...props,selectionPointType:'SCALE',useFixedRatio:false,
        strokeAttr:{enableColor:hasStroke,color:color|0,roundCorner:true,
          width:item.width*units,colorTransformMode:0},
        fillAttr:{enableColor:hasFill,color:hasFill?argb(item.fill,fillOpacity)|0:0}}}]};
  return geometryRecord(collection,item.width,color,{left,top,right,bottom},id,page,time);
}

function geometryRecord(collection,width,color,box,id,page,time,repo={}) {
  const {left,top}=box;
  return message(1,field(1,id),field(2,time),field(3,time),field(4,color),field(5,width*units,5),
    json(7,box),json(8,{values:[1,0,left,0,1,top,0,0,1]}),field(12,40),
    json(17,solidLine),field(18,page),json(19,[]),json(20,{featureCollection:JSON.stringify(collection),
      audioMarkList:[],audioDataSetList:[],audioInfoList:[],textSize:0,textContent:''}),
    json(21,[]),json(24,{repo}),field(27,0xffffffffffffffffn));
}

function ellipseRecord(item,id,page,time) {
  if (!item.closed || item.path || item.blend || item.behindContent || item.texture || item.tapePattern ||
      item.shadow || item.airbrush || item.brush || item.widthFactors || (item.line && item.line!=='solid')) return;
  const points=item.points??[];
  const last=points.at(-1);
  const open=last && Math.hypot(last[0]-points[0][0],last[1]-points[0][1])<1e-7 ? points.slice(0,-1) : points;
  const ellipse=sampledEllipse(open);
  if (!ellipse || Math.abs(ellipse.axes[1])>1e-8*Math.sqrt(ellipse.axes[0]*ellipse.axes[2])) return;
  const [x,y]=ellipse.center.map(value=>value*units);
  const rx=Math.sqrt(ellipse.axes[0])*units, ry=Math.sqrt(ellipse.axes[2])*units;
  const box={left:x-rx,top:y-ry,right:x+rx,bottom:y+ry};
  if (!Object.values(box).every(value=>Number.isFinite(value) && Math.abs(value)<1e7)) return;
  const {width,color,opacity=1,fill,fillOpacity=fill?1:0}=item;
  if (!Number.isFinite(width) || width<0 || !/^#[0-9a-f]{6}$/i.test(color) ||
      (fill && !/^#[0-9a-f]{6}$/i.test(fill)) || ![opacity,fillOpacity].every(a=>a>=0 && a<=1)) return;
  const hasStroke=width>0 && opacity>0, hasFill=!!fill && fillOpacity>0;
  if (!hasStroke && !hasFill) return;
  // Keep faint paint in PDF if StarNote's byte alpha would erase it.
  if ((hasStroke && Math.round(opacity*255)===0) || (hasFill && Math.round(fillOpacity*255)===0)) return;
  const circle=Math.abs(rx-ry)<1e-7;
  if (item.shapeType==='circle' && !circle) return;
  const rgba=argb(color,opacity);
  const attributes={drawOrigin:'LEFT_TOP',underContent:false,ignoreFirstColumn:false,ignoreFirstRow:false,forceFullFit:false};
  const geometry={type:'MultiPoint',fromShapeType:circle?-1:5,coordinates:[[0,0],[2*rx,2*ry]]};
  const collection={type:'FeatureCollection',version:2,fromShapeType:-1,universalShapeType:circle?'circle':'oval',
    properties:{...attributes,subType:'',radius:0,selectionPointType:'DRAG',useFixedRatio:circle,
      createAttr:{selectionPointIndex:1,selectionPointType:'SCALE'}},
    features:[{type:'Feature',geometry,multiPoint:geometry,properties:{...attributes,subType:circle?'Circle':'Oval',
      radius:circle?1:0,selectionPointType:'SCALE',useFixedRatio:false,
      strokeAttr:{enableColor:hasStroke,color:rgba|0,roundCorner:true,width:width*units,colorTransformMode:0},
      fillAttr:{enableColor:hasFill,color:hasFill?argb(fill,fillOpacity)|0:0}}}]};
  return geometryRecord(collection,width,rgba,box,id,page,time,circle?{}:{KEY_NEW_SUB_SHAPE_TYPE:5,KEY_SHAPE_VERSION:2});
}

function nativeGeometryRecord({color,diameter,fields},id,page,time,key) {
  return message(1,field(1,id),field(2,time),field(3,time),field(4,color>>>0),field(5,diameter,5),
    field(12,40),field(16,key),field(18,page),json(19,[]),json(21,[]),
    ...fields.map(([number,bytes])=>field(number,bytes)),field(27,0xffffffffffffffffn));
}

function shapeRecord(item,id,page,time) {
  if (item.kind==='shape' && ['ellipse','circle'].includes(item.shapeType)) return ellipseRecord(item,id,page,time);
  if (item.kind!=='shape' || item.shapeType!=='line') return polygonRecord(item,id,page,time);
  const {points,width,color,opacity=1}=item;
  if (points?.length!==2 || !points.every(point=>point.length===2 && point.every(n=>Number.isFinite(n) && Math.abs(n*units)<1e7)) ||
      points[0].every((n,i)=>n===points[1][i]) || !Number.isFinite(width) || !(width>0) ||
      !/^#[0-9a-f]{6}$/i.test(color) || !(opacity>0 && opacity<=1) ||
      item.closed || item.path || item.fillOpacity || item.blend || item.behindContent || item.texture || item.shadow ||
      item.brush || item.widthFactors || item.parallelSpacing || (item.line && item.line!=='solid')) return;
  const [[x,y],[u,v]]=points.map(point=>point.map(n=>n*units));
  const left=Math.min(x,u),top=Math.min(y,v),right=Math.max(x,u),bottom=Math.max(y,v);
  const rgba=argb(color,opacity);
  const attributes={drawOrigin:'LEFT_TOP',subType:'',underContent:false,ignoreFirstColumn:false,
    ignoreFirstRow:false,radius:0,forceFullFit:false,useFixedRatio:false};
  const collection={type:'FeatureCollection',version:2,fromShapeType:-1,universalShapeType:'line',
    properties:{...attributes,selectionPointType:'DRAG'},
    features:[{type:'Feature',geometry:{type:'LineString',fromShapeType:5,coordinates:[[x-left,y-top],[u-left,v-top]]},
      properties:{...attributes,selectionPointType:'SCALE',strokeAttr:{enableColor:true,color:rgba|0,
        roundCorner:true,width:width*units,colorTransformMode:0}}}]};
  return geometryRecord(collection,width,rgba,{left,top,right,bottom},id,page,time,
    {KEY_NEW_SUB_SHAPE_TYPE:5,KEY_SHAPE_VERSION:2});
}

function pictureExtension(item) {
  const {rect,bytes}=item;
  if (!rect || rect.length!==4 || !rect.every(Number.isFinite) || rect[0]>=rect[2] || rect[1]>=rect[3] ||
      (item.crop && Object.keys(item.crop).length) || item.glyphBounds || item.blend || !bytes || !imageSize(bytes)) return;
  return bytes[0]===255?'jpg':bytes[0]===137?'png':undefined;
}

function canEncodePicture(item) {
  return !(item.rotation??0) && (item.opacity??1)===1;
}

function imageRecord(item,id,page,doc,revision,time,files,resources) {
  const extension=pictureExtension(item);
  if (!extension || !canEncodePicture(item)) return;
  if (!hasCompletePictureData(item.bytes,extension)) throw Error('图片数据截断或校验失败');
  const resource=identifier().replaceAll('-','');
  const filename=identifier().replaceAll('-','')+'.'+extension;
  const relativePath='/'+filename;
  files.push([doc+'/resource/data/'+filename,item.bytes]);
  resources.push(message(1,field(1,resource),field(2,doc),field(3,time),field(4,time),field(8,relativePath),field(11,revision)));
  const [left,top,right,bottom]=item.rect.map(value=>value*units);
  return message(1,field(1,id),field(2,time),field(3,time),field(4,0xff000000),field(5,1,5),
    json(7,{left,top,right,bottom}),json(8,{values:identity}),field(12,19),
    json(14,{uniqueId:resource,documentId:doc,type:0,status:0,relativePath}),field(18,page),
    json(19,[]),json(21,[]),json(24,{repo:{KEY_BOTTOM:false}}),field(27,0xffffffffffffffffn));
}

function recordingRecord({recording,trace},page,key,doc,revision,time,files,resources,targetPage) {
  const id=identifier();
  const resource=identifier();
  const filename=identifier().replaceAll('-','')+'.mp3';
  const relativePath='/'+filename;
  const audioDuration=Math.round(recording.duration*1000);
  const metadata={uniqueId:resource,documentId:doc,revisionId:revision,type:2,fromType:0,
    status:0,audioDuration,title:recording.title??'',relativePath,localPath:'',ossUrl:'',fileExtension:''};
  files.push([doc+'/resource/data/'+filename,recording.bytes]);
  resources.push(message(1,field(1,resource),field(2,doc),field(3,time),field(4,time),
    field(5,7),field(6,audioDuration),field(7,2),field(8,relativePath),field(11,revision)));
  Object.assign(trace,{status:'exported',targetFile:filename,targetObjectId:id,targetPage,
    durationSeconds:audioDuration/1000,timingPreserved:false,pageAssociationPreserved:targetPage==null?null:true});
  return message(1,field(1,id),field(2,recording.recordedAt),field(3,time),
    field(4,nativeArgb(-16777216)),field(5,1,5),json(7,{left:0,top:0,right:0,bottom:0}),
    json(8,{values:identity}),field(12,23),json(14,metadata),field(16,key),json(17,solidLine),
    field(18,page),json(19,[]),json(20,{audioMarkList:[],textSize:0,audioDataSetList:[],textContent:'',audioInfoList:[]}),
    json(21,[]),field(23,nativeArgb(-16777216)),json(24,{repo:{}}),field(27,0xffffffffffffffffn));
}

function pointFile(page,key,strokes,pdfInkWidths) {
  const pointSize=({ink,pointBytes})=>pointBytes?.length??4+16*ink.points.length;
  const directory=76+strokes.reduce((n,record)=>n+pointSize(record),0);
  const bytes=new Uint8Array(directory+44*strokes.length+4);
  const view=new DataView(bytes.buffer);
  view.setUint32(0,1);
  bytes.set(encoder.encode(page.replaceAll('-','').padEnd(36)),4);
  bytes.set(encoder.encode(key),40);
  let offset=76;
  for (const [i,record] of strokes.entries()) {
    const {ink,id,pointBytes}=record;
    const size=pointSize(record);
    const entry=directory+i*44;
    bytes.set(encoder.encode(id),entry);
    view.setUint32(entry+36,offset);
    view.setUint32(entry+40,size);
    if (pointBytes) bytes.set(pointBytes,offset);
    else {
      for (const [j,[x,y]] of ink.points.entries()) {
        const pos=offset+4+j*16;
        view.setFloat32(pos,x*units);
        view.setFloat32(pos+4,y*units);
        view.setUint16(pos+10,Math.round(32767*(ink.widthFactors?.[j]??1)));
      }
    }
    if (record.originalWidths) {
      const checksum=crc32(bytes.subarray(offset,offset+size),crc32(record.row));
      pdfInkWidths.add(id,{record:checksum,widths:record.originalWidths});
    }
    offset+=size;
  }
  view.setUint32(bytes.length-4,directory);
  return bytes;
}

function tapeRecord(tape,id,page,key,time) {
  return message(1,field(1,id),field(2,time),field(3,time),field(4,nativeArgb(tape.color)),
    field(5,tape.diameter,5),field(7,tape.box),field(8,tape.matrix),field(11,tape.brush),
    field(12,39),field(16,key),field(17,tape.line),field(18,page),json(19,[]),json(21,[]),
    field(23,nativeArgb(tape.secondaryColor)),field(24,tape.properties),field(27,0xffffffffffffffffn));
}

function inkRow({ink,id,penType},page,key,time) {
  const color=(Math.round(255*ink.opacity)*0x1000000+parseInt(ink.color.slice(1),16))>>>0;
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  for (const [x,y] of ink.points) {
    left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
  }
  const radius=ink.width/2;
  const rect={left:(left-radius)*units,top:(top-radius)*units,right:(right+radius)*units,bottom:(bottom+radius)*units};
  return concat([field(1,id),field(2,time),field(3,time),field(4,color),field(5,ink.width*units,5),
    json(7,rect),json(8,{values:identity}),json(11,{brushShape:1,maxPressure:32767,dpi:254,displayScale:1,
      directionEnabled:true,pressureSensitivity:.25,velocitySensitivity:0,alphaFactor:1,smoothLevel:.2}),
    field(12,penType),field(16,key),
    json(17,solidLine),
    field(18,page),json(19,[]),json(21,[]),field(23,color),json(24,{repo:{KEY_SHAPE_VERSION:2,
      ...(penType===15 && ink.behindContent ? {KEY_UNDER_CONTENT:true} : {})}}),field(27,0xffffffffffffffffn)]);
}

// A retained PDF contains every source page. Only reuse its bytes when
// each of those pages is included in the export, including after reordering.
function reusablePdfResources(pages) {
  const selectedPages=new Map();
  const eligiblePages=new Map();
  for (const [index,page] of pages.entries()) {
    const paper=page.paper;
    const bytes=paper?.originalBytes;
    if (!paper || !bytes || page.paperTemplate || page.paperBackgroundColor) continue;
    let size;
    try { size=pageSize(paper.pdf.getPage(paper.index)); }
    catch (error) { throw objectFailure(index+1,'PDF 底图',error.message); }
    if (size.some((value,axis)=>Math.abs(value-page.size[axis])>=1e-7)) continue;
    if (!selectedPages.has(paper.pdf)) selectedPages.set(paper.pdf,new Set());
    selectedPages.get(paper.pdf).add(paper.index);
    eligiblePages.set(page,bytes);
  }
  for (const page of eligiblePages.keys()) {
    const {pdf}=page.paper;
    if (selectedPages.get(pdf).size!==pdf.getPageCount()) eligiblePages.delete(page);
  }
  return eligiblePages;
}

// Only flatten objects for which the PDF renderer can preserve the model's
// appearance. A PDF layer must sit under every remaining native object.
function canDrawOnPdf(item) {
  if (item.texture || item.tapePattern || item.shadow ||
      item.brush==='pencil') return false;
  if (item.kind==='image') return (!!pictureExtension(item) ||
    (!item.crop && !item.glyphBounds && !item.blend && item.bytes && jpeg2000Size(item.bytes))) && Number.isFinite(item.rotation??0) &&
    Number.isFinite(item.opacity??1) && (item.opacity??1)>=0 && (item.opacity??1)<=1;
  if (item.kind==='shape') return !item.blend && !item.widthFactors &&
    (!item.line || ['solid','dashed','dotted'].includes(item.line));
  if (item.kind==='text') {
    // The canvas renderer handles fixed line height, but does not draw text
    // with explicit letter spacing or fit it to measured glyph bounds.
    if (item.letterSpacing || item.glyphBounds) return false;
    if (hasCharacterHighlight(item) || item.lineHeight>0) return typeof OffscreenCanvas!=='undefined' && item.fontSize>0;
    return /^[ -~]+$/.test(item.text) && !item.fontKey && !item.runs?.length &&
      !item.rotation && !item.bold && !item.italic && !item.underline && !item.strikethrough &&
      !item.backgroundColor && !item.lineHeight && (!item.align || item.align==='left') && item.fontSize>0;
  }
  return item.kind==='stroke' && (!item.brush || ['standard-ink','fine-pen'].includes(item.brush)) &&
    (!item.line || ['solid','dashed','dotted'].includes(item.line));
}

function reusableBroadNib(item,sourceFormat) {
  const native=item.starBroadNib;
  return sourceFormat==='starnote' && item.sourceType===47 && native && item.kind==='stroke' &&
    item.line==='solid' && !item.brush && !item.highlighter && !item.blend && !item.closed && !item.shadow && !item.texture &&
    !item.behindContent && !item.airbrush && !item.tapePattern && !item.parallelSpacing &&
    item.displayWidth===undefined && item.width===native.width &&
    parseInt(item.color.slice(1),16)===(native.color & 0xffffff) && item.opacity===(native.color>>>24)/255 &&
    item.points.length===native.points.length && item.points.every(([x,y],index)=>
      x===native.points[index][0] && y===native.points[index][1] && item.widthFactors?.[index]===native.widthFactors[index]);
}

function belowPressureRange(item) {
  // Allow rounding at the 10% endpoint when diameters were normalized.
  return item.widthFactors?.some(factor=>factor>=0 && factor<.1-Number.EPSILON);
}

function canEncodeInk(item, sourceFormat) {
  if (reusableBroadNib(item,sourceFormat)) return true;
  const nativeUnderlay=sourceFormat==='starnote' && item.sourceType===15 && item.highlighter===true && item.blend===true;
  return item.kind==='stroke' && (!item.blend || item.highlighter===true) && !item.tapePattern && (!item.behindContent || nativeUnderlay) &&
    !item.texture && !item.closed && !item.shadow && !item.airbrush &&
    (!item.line || ['solid','dashed','dotted'].includes(item.line)) &&
    penTypes.has(item.brush??'standard-ink') && !belowPressureRange(item) &&
    !item.widthFactors?.some(f=>!Number.isFinite(f) || f<0 || f>1);
}

function starPaintBounds(item) {
  if (item.texture || item.tapePattern || item.shadow) return [null];
  if (item.kind==='text') {
    const boxes=[item.rect,item.glyphBounds].filter(Boolean);
    if (!boxes.length || !Number.isFinite(item.fontSize) || item.fontSize<=0) return [null];
    if (item.rect && Number.isFinite(item.wrappingWidth) && item.wrappingWidth>item.rect[2]-item.rect[0]) {
      const [left,top,right,bottom]=item.rect;
      const extra=item.wrappingWidth-(right-left);
      const leftExtra=item.align==='right' ? extra : item.align==='center' ? extra/2 : 0;
      boxes.push([left-leftExtra,top,right+extra-leftExtra,bottom]);
    }
    const fontSize=(item.runs??[]).reduce((max,run)=>Math.max(max,run.fontSize??0),item.fontSize);
    // Include both the text box and the measured glyph bounds. Allow space
    // around the box for glyph overhang and differences in client metrics.
    if (!item.text?.includes('\n') && canEncodeText(item)) {
      return boxes.map(([left,top,right,bottom])=>[
        left-fontSize,top-fontSize/2,right+fontSize,bottom+fontSize/2,
      ]);
    }
    return boxes.map(rect=>paintBounds({...item,rect,glyphBounds:undefined,width:fontSize}));
  }
  return displayPaths(item).map(path=>{
    // Include the full stroke width and extra clearance for joins and caps.
    const factor=path.widthFactors?.reduce((peak,width)=>Math.max(peak,width),1)??1;
    const nativeWidth=(path.width??0)*factor;
    const width=path.originalPdfInkWidths?.reduce((peak,diameter)=>Math.max(peak,diameter),nativeWidth)??nativeWidth;
    // PDF airbrush rings extend by at most half the largest diameter.
    if (path.airbrush) return paintBounds({...path,width:width/2+1});
    return paintBounds({...path,width:Math.max(width,item.width??0)*2+1});
  });
}

function starPdfPaintBounds(item) {
  // The PDF outline renderer joins samples with quads and round disks. Both
  // stay within the union of the endpoint disks' axis-aligned bounds.
  if (item.kind!=='stroke' || item.line!=='solid' || item.airbrush || item.shadow || item.highlighter ||
      item.texture || item.tapePattern || item.parallelSpacing || item.pdfButtStroke || item.pdfRoundStroke) {
    return starPaintBounds(item);
  }
  const [path]=displayPaths(item);
  const nativeWidth=path.width*(path.widthFactors?.reduce((peak,factor)=>Math.max(peak,factor),1)??1);
  const width=path.originalPdfInkWidths?.reduce((peak,diameter)=>Math.max(peak,diameter),nativeWidth)??nativeWidth;
  return [paintBounds({...path,width:width/2+1})];
}

function exportObjectFailure(page, item, index, reason, type=item.kind) {
  const error=objectFailure(page,type,reason);
  error.objectIssue.object=index+1;
  error.objectIssue.sourceObjectId=item.sourceId??item.id??null;
  return error;
}

function textAppearanceReason(item) {
  if (item.lineHeight>0) return 'StarNote 暂无法可靠保留此文本的固定行高';
  if (item.letterSpacing) return 'StarNote 暂无法可靠保留此文本的字距';
  if (item.glyphBounds) return 'StarNote 暂无法可靠保留此文本的字形边界';
  if (item.backgroundColor) return 'StarNote 暂无法可靠保留此文本框的背景色';
  if (item.align==='right') return 'StarNote 暂无法可靠保留此文本的右对齐';
  if (item.rotation) return 'StarNote 暂无法可靠保留此文本框的旋转';
  return 'StarNote 实验导出暂无法保留此文本的字体、样式或布局';
}

export function starNoteTextAppearanceIssues(model, {preferSourceLineHeight=false}={}) {
  return model.pageOrder.flatMap((physical,index)=>model.pages[physical-1].annotations.flatMap((item,object)=>
    item.kind==='text' && !canEncodeText(item) &&
      (!canDrawOnPdf(item) || (preferSourceLineHeight && item.lineHeight>0))
      ? [exportObjectFailure(index+1,item,object,textAppearanceReason(item)).objectIssue]
      : []));
}

function planPdfObjects(page,pageNumber,sourceFormat) {
  // Under-content ink sits above the source paper and below the other note objects.
  const underlay=[], foreground=[];
  for (const [i,item] of page.annotations.entries()) {
    (item.behindContent ? underlay : foreground).push(i);
  }
  const paintingOrder=[...underlay,...foreground];
  const geometryGroups=new Map();
  if (sourceFormat==='starnote') for (const [i,item] of page.annotations.entries()) {
    const part=item.starGeometryPart;
    if (part?.index!==0 || part.native.appearances.length!==part.count) continue;
    const members=page.annotations.slice(i,i+part.count);
    if (members.length===part.count && members.every((member,index)=>
      member.starGeometryPart?.native===part.native && member.starGeometryPart.index===index &&
      member.sourceId===item.sourceId && member.sourceType===40 && !member.sourceGroup &&
      !!member.behindContent===!!item.behindContent &&
      starGeometryAppearance(member)===part.native.appearances[index])) {
      for (const [index] of members.entries()) geometryGroups.set(i+index,i);
    }
  }
  const requiresPdf=new Set();
  for (const [i,item] of page.annotations.entries()) {
    if (geometryGroups.has(i) || !canDrawOnPdf(item) || canEncodeInk(item,sourceFormat) || (item.kind==='text' && canEncodeText(item)) ||
        (item.kind==='image' && pictureExtension(item) && canEncodePicture(item))) continue;
    if (!shapeRecord(item,'','',0)) {
      requiresPdf.add(i);
    }
  }
  // Walk from front to back so an object moved into the PDF also keeps
  // any earlier objects it overlaps below it.
  const pdfIndices=new Set(), pdfBounds=[], layerFallbacks=new Map();
  let comparisons=0;
  for (let position=paintingOrder.length-1;position>=0;position--) {
    const last=paintingOrder[position];
    const first=geometryGroups.get(last)??last;
    // Members are contiguous in painting order. If one edge must stay below
    // later PDF content, flatten the whole feature without duplicating it.
    position-=last-first;
    if (!requiresPdf.has(last) && !pdfBounds.length) continue;
    const members=[];
    let later;
    for (let i=last;i>=first;i--) {
      const bounds=starPaintBounds(page.annotations[i]);
      members.push({index:i});
      if (!requiresPdf.has(last) && !later) {
        later=pdfBounds.find(entry=>
          ++comparisons>100000 || bounds.some(box=>entry.bounds.some(other=>mayOverlap(box,other))));
      }
    }
    if (!requiresPdf.has(last) && !later) continue;
    for (const member of members) {
      const i=member.index, item=page.annotations[i];
      if (later) layerFallbacks.set(i,comparisons>100000 ? {comparisonLimitReached:true} : {overlappingModelObject:later.index+1});
      if (!canDrawOnPdf(item)) {
        const failure=exportObjectFailure(pageNumber,item,i,'无法在合入 PDF 底图时保留此对象的外观或层级');
        Object.assign(failure.objectIssue,layerFallbacks.get(i));
        throw failure;
      }
      pdfIndices.add(i);
      pdfBounds.push({...member,bounds:starPdfPaintBounds(item)});
    }
  }
  return {order:[...pdfIndices].reverse(), indices:pdfIndices, required:requiresPdf,layerFallbacks,geometryGroups};
}

async function goodNotesAppearance(model, appearancePdf) {
  const textIssues=new Map();
  for (const issue of starNoteTextAppearanceIssues(model,{preferSourceLineHeight:!!appearancePdf})) {
    if (!textIssues.has(issue.page)) textIssues.set(issue.page,[]);
    textIssues.get(issue.page).push(issue);
  }
  const rows=model.pageOrder.flatMap((physical,index)=>{
    const page=model.pages[physical-1];
    const objects=page.annotations.flatMap((item,i)=>item.brush==='tape'
      ? [exportObjectFailure(index+1,item,i,'原档未提供可用于转换的胶带外观，无法确认图案及遮盖状态','Goodnotes 胶带').objectIssue]
      : []);
    objects.push(...(textIssues.get(index+1)??[]));
    return objects.length ? [{page,index,objects}] : [];
  });
  if (!rows.length) return model;
  const issues=rows.flatMap(row=>row.objects);
  if (!appearancePdf) {
    const {page,type,reason}=issues[0];
    throw Object.assign(objectFailure(page,type,reason+'。请添加从 Goodnotes 导出的配套 PDF'),{objectIssue:{...issues[0],reason:reason+'。请添加从 Goodnotes 导出的配套 PDF'},objectIssues:issues});
  }
  let currentPage=null;
  try {
    const referenceBytes=new Uint8Array(await appearancePdf.arrayBuffer());
    const pdf=await readPdf(referenceBytes);
    if (pdf.getPageCount()!==model.pageOrder.length) throw Error('PDF 页数与原笔记不一致');
    for (const [index,physical] of model.pageOrder.entries()) {
      currentPage=index+1;
      const size=pageSize(pdf.getPage(index));
      if (!matchesGoodNotesAppearanceSize(model.pages[physical-1].size,size)) {
        throw Error('页面尺寸或方向与原笔记不一致');
      }
    }
    const outputPages=model.pageOrder.map(physical=>model.pages[physical-1]);
    const appearancePages=[];
    const checkPaperOrder=createCompanionPaperOrderCheck(pdf,outputPages.length,index=>model.pages[model.pageOrder[index]-1]);
    let orderChecks=[];
    for (const index of outputPages.keys()) {
      currentPage=index+1;
      orderChecks.push(await checkPaperOrder(index));
    }
    if (orderChecks.some(check=>check!=='unique-background-match')) {
      const {checkNotebookCompanionOrder}=await import('./margin-paper-match.js');
      orderChecks=await checkNotebookCompanionOrder(outputPages,referenceBytes,orderChecks,pdf.getPages().map(pageSize),'Goodnotes 配套 PDF');
    }
    const renderChecks=[];
    for (const {page,index,objects} of rows) {
      currentPage=index+1;
      if (await sameNotebookPaper(page,pdf,index,{ignoreLinkAnnotations:true,ignoreFileAttachments:true})) throw Error('提供的 PDF 对应页与原底图相同');
      const backgroundOrderCheck=orderChecks[index];
      const reference=pdf.getPage(index);
      // The supplied PDF was loaded for this conversion. Keep its page references
      // intact so the background writer can resolve destinations across pages.
      const foldedAnnotationCount=reference.node.Annots()?.size()
        ? foldPdfAnnotationAppearances(reference,undefined,{preserveInteractiveAnnotations:true}) : 0;
      if (isBlankPdfContent(reference)) throw Error('提供的 PDF 对应页没有绘制内容');
      if (!foldedAnnotationCount && page.paper?.originalBytes) {
        renderChecks.push({number:currentPage,paper:page.paper});
      }
      outputPages[index]={...sheet(page.size,{pdf,index}),links:page.links,
        pdfBackgroundDocumentAttachments:page.pdfBackgroundDocumentAttachments,
        ...(page.paper ? {linkSource:page.paper} : {})};
      appearancePages.push({page:currentPage,objects,backgroundOrderCheck,foldedAnnotationCount,flattenedObjects:page.annotations.length});
    }
    const documentFiles=readPdfDocumentAttachments(pdf);
    if (documentFiles.length) {
      const first=outputPages[rows[0].index];
      first.pdfBackgroundDocumentAttachments=[...(first.pdfBackgroundDocumentAttachments??[]),...documentFiles];
    }
    let unchanged;
    if (renderChecks.length && typeof OffscreenCanvas!=='undefined') {
      try {
        const {unchangedCompanionPages}=await import('./margin-paper-match.js');
        unchanged=await unchangedCompanionPages(referenceBytes,renderChecks,{allowGoodNotesScale:true});
      } catch {
        // Structural checks still apply when rendering is unavailable.
      }
    }
    if (unchanged?.size) {
      const failures=[...unchanged].map(page=>objectFailure(page,'Goodnotes 配套 PDF',
        '提供的 PDF 对应页渲染后与原底图相同，未发现可见标记'));
      throw Object.assign(failures[0],{objectIssues:failures.map(error=>error.objectIssue)});
    }
    const changed=new Set(rows.map(row=>row.index));
    const pdfLinkTargetPagesAdded=[];
    for (const index of pdfLinkTargetPages(pdf,changed)) {
      if (changed.has(index)) continue;
      const page=outputPages[index];
      if (page.paperTemplate || page.paperBackgroundColor || page.edits.length) continue;
      const target=pdf.getPage(index), media=target.getMediaBox(), crop=target.getCropBox();
      if (target.getRotation().angle!==0 || media.x!==0 || media.y!==0 ||
          Object.keys(media).some(key=>media[key]!==crop[key])) continue;
      if (page.paper) {
        const original=page.paper.pdf.getPage(page.paper.index), box=original.getMediaBox();
        if (original.getRotation().angle!==0 || box.x!==0 || box.y!==0) continue;
      }
      // Use the companion page only as the link coordinate space. The export
      // still draws the notebook's own paper and editable ink on this page.
      outputPages[index]={...page,linkSource:{pdf,index}};
      pdfLinkTargetPagesAdded.push(index+1);
    }
    return {...model,outputPages,appearancePages,pdfLinkTargetPagesAdded};
  } catch (error) {
    const failure=error.objectIssue ? error : objectFailure(currentPage,'Goodnotes 配套 PDF',error.message);
    failure.objectIssues=[...issues,...(failure.objectIssues??[failure.objectIssue])];
    throw failure;
  }
}

export async function exportStarNote(model, {appearancePdf}={}) {
  const suppliedAppearance=model.sourceFormat==='goodnotes'
    ? await goodNotesAppearance(model,appearancePdf) : model;
  const suppliedAppearancePages=suppliedAppearance===model ? undefined : suppliedAppearance.appearancePages;
  model=suppliedAppearance;
  const outputPages=model.outputPages??model.pageOrder.map(physical=>model.pages[physical-1]);
  const doc=identifier(), revision=identifier(), time=Date.now(), pageInfoMap={}, pageNameList=[], files=[];
  files.push([doc+'/'+doc+'.png',coverPng]);
  const pdfInkWidths=writePdfInkWidths((path,bytes)=>files.push([doc+'/'+path,bytes]));
  const objectEncoding=[], widthQuantization=[], widthChanges=[], brushChanges=[], resources=[], omittedPageLinks=[], omittedLinkDetails=[];
  let approximateObjects=0, fontSubstitutions=0;
  const freeNotesInkIds=[];
  const virtualPages=[], pdfResources=new Map(), reusablePdfs=reusablePdfResources(outputPages);
  let nativeStrokes=0, nativeImages=0, nativeShapes=0, nativeText=0, nativeTags=0, nativeTapes=0;
  let pdfBackgroundPages=0, flattenedObjects=0;
  const pdfBackgrounds=[], packagedPdfs=new Map();
  const recordingEncoding=[], recordingsByPage=new Map();
  const targetPages=new Map(model.pageOrder.map((page,index)=>[page,index+1]));
  for (const [index,recording] of (model.recordings??[]).entries()) {
    const targetPage=targetPages.get(recording.page);
    const trace={object:index+1,page:recording.page??null,sourceObjectId:recording.sourceId??null,
      status:'omitted',targetFile:null,timingPreserved:null,pageAssociationPreserved:null};
    recordingEncoding.push(trace);
    if (!recording.bytes?.length) trace.reason='录音资源缺失或为空';
    else if (model.sourceFormat!=='starnote' || !/\.mp3$/i.test(recording.name)) trace.reason='StarNote 暂仅保留原生 MP3 录音';
    else if (recording.page!=null && !targetPage) trace.reason='录音关联页不在导出范围内';
    else if (!Number.isSafeInteger(Math.round(recording.duration*1000)) || recording.duration<.001 ||
        !Number.isSafeInteger(recording.recordedAt) || recording.recordedAt<1) trace.reason='录音时长或创建时间缺失或无效';
    else {
      const scope=targetPage??null;
      if (!recordingsByPage.has(scope)) recordingsByPage.set(scope,[]);
      recordingsByPage.get(scope).push({recording,trace});
    }
  }
  const pdfPlans=outputPages.map((page,index)=>planPdfObjects(page,index+1,model.sourceFormat));
  // A link in reused bytes must not land on a stale copy of a rebuilt page.
  const rebuiltPdfs=new Set();
  for (const [index,page] of outputPages.entries()) {
    if (page.paper && (!reusablePdfs.has(page) || pdfPlans[index].order.length)) rebuiltPdfs.add(page.paper.pdf);
  }
  for (const page of reusablePdfs.keys()) {
    if (rebuiltPdfs.has(page.paper.pdf)) reusablePdfs.delete(page);
  }
  const linkedPdfs=new Map(outputPages.flatMap(({paper})=>paper?.linkSource ? [[paper.pdf,paper.linkSource.pdf]] : []));
  for (const {page} of model.appearancePages??[]) {
    const replacement=outputPages[page-1];
    if (replacement?.linkSource && replacement.paper) {
      linkedPdfs.set(replacement.linkSource.pdf,replacement.paper.pdf);
    }
  }
  for (const page of reusablePdfs.keys()) {
    if (linkedPdfs.has(page.paper.pdf)) reusablePdfs.delete(page);
  }
  // Companion pages can link to a page whose editable contents still come
  // from the notebook. Group that page's own paper (or a blank page) with
  // the companion PDF so makePdf can remap the destination.
  const companionTargets=new Map();
  for (const {page} of model.appearancePages??[]) {
    const paper=outputPages[page-1]?.paper;
    if (!paper) continue;
    let targets=companionTargets.get(paper.pdf);
    if (!targets) companionTargets.set(paper.pdf,targets=new Set());
    for (const index of pdfLinkTargetPages(paper.pdf,[paper.index])) targets.add(index);
  }
  const linkedCompanion=page=>companionTargets.get(page.linkSource?.pdf)?.has(page.linkSource.index)
    ? page.linkSource.pdf : undefined;
  const groupPdf=page=>linkedCompanion(page)??linkedPdfs.get(page.paper?.pdf)??page.paper?.pdf;
  const outputIndexBySource=new Map();
  for (const [index,physical] of model.pageOrder.entries()) {
    if (!outputIndexBySource.has(physical-1)) outputIndexBySource.set(physical-1,index);
  }
  const linkPages=new Set(), linkPdfs=new Set();
  const linkReports=outputPages.map(()=>({omitted:0,details:[]}));
  const validBox=box=>Array.isArray(box) && box.length===4 && box.every(Number.isFinite);
  const notebookLinks=outputPages.map((page,index)=>(page.links??[]).flatMap((link,annotation)=>{
    const uri=typeof link.url==='string' && /^https?:[/][/]/i.test(link.url);
    const target=link.target===model.pageOrder[index]-1 ? index : outputIndexBySource.get(link.target);
    const validGeometry=validBox(link.rect) && (uri || target===undefined || validBox(link.area));
    if (validGeometry && (uri || target!==undefined)) {
      linkPages.add(index);
      if (!uri) linkPages.add(target);
      return [{...link,target:uri?undefined:target}];
    }
    const report=linkReports[index];
    report.omitted++;
    report.details.push({annotation:annotation+1,rect:link.rect,
      notebookTargetPage:Number.isInteger(link.target)?link.target+1:null,
      reason:validGeometry?'no-exportable-destination':'invalid-notebook-link-geometry'});
    return [];
  }));
  // Keep the endpoints and their original PDF siblings in one resource so
  // both notebook links and existing PDF destinations can be remapped.
  for (const index of linkPages) {
    const pdf=groupPdf(outputPages[index]);
    if (pdf) linkPdfs.add(pdf);
  }
  const notebookLinkGroup=Symbol('notebook links');
  const groupKey=(page,index)=>linkPages.has(index) || linkPdfs.has(groupPdf(page))
    ? notebookLinkGroup : groupPdf(page);
  const groups=new Map(), groupSlots=new Map();
  for (const [index,page] of outputPages.entries()) {
    const key=groupKey(page,index);
    if (key!==notebookLinkGroup && !rebuiltPdfs.has(key)) continue;
    if (!groups.has(key)) groups.set(key,[]);
    const group=groups.get(key);
    groupSlots.set(index,group.length);
    group.push({page,index});
  }
  const groupedLinkStats=new Map();
  let omittedPdfOutlines=0;
  for (const [index,page] of outputPages.entries()) {
    const pageNumber=index+1;
    if (page.edits?.length) throw objectFailure(pageNumber,'PDF 底图','StarNote 尚无法保留此页面对底图的编辑');
    const background=page.paperBackgroundColor??'#ffffff';
    const backgroundOpacity=page.paperBackgroundOpacity??1;
    if (!/^#[0-9a-f]{6}$/i.test(background) || !Number.isFinite(backgroundOpacity) || backgroundOpacity<0 || backgroundOpacity>1) {
      throw objectFailure(pageNumber,'纸张底色','StarNote 实验导出尚无法保留此纸张底色');
    }
    const paperColor=(0xff000000+parseInt(background.slice(1),16))|0;
    const id=identifier().replaceAll('-',''), key=identifier();
    const {order:pdfOrder,indices:pdfIndices,required:requiredPdf}=pdfPlans[index];
    const pdfObjects=pdfOrder.map(i=>page.annotations[i]);
    const linkStats=linkReports[index];
    pageNameList.push(id);
    pageInfoMap[id]={width:page.size[0]*units,height:page.size[1]*units,lastModifyTime:0,title:'',colorTheme:0,
      currentLayerId:0,layerList:[{opacity:1,updatedAt:time,show:true,removed:false,lock:false,status:0,id:0}]};
    const rect={left:0,top:0,right:page.size[0]*units,bottom:page.size[1]*units};
    const templatePath='template/json/'+id+'.template_json';
    let contentType='geo_layout', contentPath='/document/'+doc+'/'+templatePath, contentPageId=id;
    // Preserve the original alpha in PDF when the native template would use an opaque fill.
    const group=groups.get(groupKey(page,index));
    if (page.paperTemplate || page.paper || pdfObjects.length || group || linkedCompanion(page) ||
        (page.paperBackgroundColor && backgroundOpacity!==1)) {
      try {
        const original=group || pdfObjects.length || linkedCompanion(page) ? null : reusablePdfs.get(page);
        const resourceKey=original ?? group ?? page;
        let filename=pdfResources.get(resourceKey);
        if (!filename) {
          filename='background-'+(pdfResources.size+1)+'.pdf';
          let bytes=original;
          if (group) {
            const stats={omitted:0,byPage:group.map(()=>0),details:[]};
            const pages=group.map(({page,index})=>({...page,links:notebookLinks[index].map(link=>({
              ...link,target:groupSlots.get(link.target),
            })),
              annotations:pdfPlans[index].order.map(i=>page.annotations[i])}));
            bytes=await makePdf({...model,originalPdf:null,pages},pages.map((_,i)=>i+1),1,stats,
              undefined,{preserveOutlines:true});
            const details=group.map(()=>[]);
            for (const link of stats.details) details[link.page-1].push(link);
            groupedLinkStats.set(group,{counts:stats.byPage,details});
            omittedPdfOutlines+=stats.omittedOutlines??0;
          } else if (!bytes) {
            bytes=await makePdf({...model,originalPdf:null,
              pages:[{...page,annotations:pdfObjects,links:[]}],pageOrder:[1]},[1],1,linkStats,
              undefined,{preserveOutlines:true});
            omittedPdfOutlines+=linkStats.omittedOutlines??0;
          }
          files.push([doc+'/resource/content/'+filename,bytes]);
          pdfResources.set(resourceKey,filename);
          packagedPdfs.set(filename,bytes);
        }
        const pageIndex=original ? page.paper.index : groupSlots.get(index)??0;
        if (group) {
          const {counts,details}=groupedLinkStats.get(group);
          linkStats.omitted+=counts[pageIndex];
          for (const link of details[pageIndex]) linkStats.details.push(link);
        }
        contentType='import_pdf';
        contentPath='/document/'+doc+'/resource/content/'+filename;
        contentPageId=JSON.stringify({pageReferenceId:'pdf-'+doc+'-'+filename+'-'+pageIndex,pageIndex,pageUUID:''});
        pdfBackgrounds.push({page:pageNumber,resource:filename,resourcePage:pageIndex+1,
          method:original?'original-bytes':'rebuilt',flattenedObjects:pdfObjects.length});
        pdfBackgroundPages++;
      } catch (error) {
        if (error.objectIssue?.object>0) {
          const failed=group?.[error.objectIssue.page-1]??{page,index};
          const object=pdfPlans[failed.index].order[error.objectIssue.object-1];
          throw exportObjectFailure(failed.index+1,failed.page.annotations[object],object,error.objectIssue.reason);
        }
        if (error.objectIssue) {
          const failed=group?.[error.objectIssue.page-1]??{index};
          throw objectFailure(failed.index+1,error.objectIssue.type,error.objectIssue.reason);
        }
        if (pdfObjects.length) throw objectFailure(pageNumber,'PDF 底图','无法合入页面对象：'+error.message);
        throw objectFailure(pageNumber,'PDF 底图',error.message);
      }
    } else {
      files.push([doc+'/'+templatePath,jsonBytes({properties:{layoutType:'LayoutResVector',
        drawOrigin:'LEFT_TOP',resourceAttr:{resName:'template_empty'},fillAttr:{enableColor:true,color:paperColor}}})]);
    }
    if (linkStats.omitted) omittedPageLinks.push({page:pageNumber,count:linkStats.omitted});
    for (const link of linkStats.details) omittedLinkDetails.push({...link,page:pageNumber});
    virtualPages.push(message(1,field(1,id),field(2,time),field(3,time),field(4,pageNumber,5),
      json(6,rect),json(7,rect),json(8,rect),field(9,contentType),field(10,contentPath),field(11,contentPageId),
      ...(contentType==='geo_layout' ? [field(12,id)] : []),field(15,0xffffffffffffffffn)));
    const strokes=[], rows=[], geometryIds=new Map();
    const tagIds=new Map();
    for (const [i,item] of page.annotations.entries()) {
      if (model.sourceFormat==='starnote' && item.kind==='text' &&
          !pdfIndices.has(i) && !pdfIndices.has(i-1) && nativeTag(item,page.annotations[i-1])) {
        tagIds.set(i-1,identifier());
      }
    }
    for (const [i,ink] of page.annotations.entries()) {
      const stamp=time+rows.length;
      const trace={page:pageNumber,object:i+1,sourceObjectId:ink.sourceId??ink.id??null,modelKind:ink.kind,
        method:'native-layer',targetObjects:[]};
      if (pdfIndices.has(i)) {
        trace.method='pdf-layer';
        trace.reason=requiredPdf.has(i)?'目标缺少能保留此对象外观的原生编码':'随其他 PDF 对象保留原有叠放顺序';
        if (requiredPdf.has(i) && ink.kind==='stroke' && belowPressureRange(ink)) {
          trace.reason='逐点宽度低于 StarNote 当前可回读的压感范围，随 PDF 保留原始外观';
        }
        Object.assign(trace,pdfPlans[index].layerFallbacks.get(i));
        if (ink.kind==='text') {
          trace.reason+=ink.lineHeight>0 ? '，使用固定行高参数重新绘制，字体和排版待实测' :
            hasCharacterHighlight(ink) ? '，字符高亮绘入 PDF，排版待实测' : '，使用默认字体绘制，排版待实测';
          approximateObjects++;
          if (!hasCharacterHighlight(ink) && !(ink.lineHeight>0)) fontSubstitutions++;
        }
        objectEncoding.push(trace);
        flattenedObjects++;
        continue;
      }
      const geometryStart=pdfPlans[index].geometryGroups.get(i);
      if (geometryStart!==undefined) {
        if (geometryStart===i) {
          const targetObjectId=identifier();
          geometryIds.set(i,targetObjectId);
          rows.push(nativeGeometryRecord(ink.starGeometryPart.native,targetObjectId,id,stamp,key));
          trace.targetObjects.push({page:pageNumber,targetObjectId,kind:'shape',starGeometryParts:ink.starGeometryPart.count,
            nativeGeometryType:ink.starGeometryPart.native.shapeType});
          nativeShapes++;
        } else {
          trace.method='native-shape-component';
          trace.partOfTargetObjectId=geometryIds.get(geometryStart);
        }
        objectEncoding.push(trace);
        continue;
      }
      if (ink.kind==='image') {
        if (tagIds.has(i)) {
          trace.method='native-tag-component';
          trace.partOfTargetObjectId=tagIds.get(i);
          objectEncoding.push(trace);
          continue;
        }
        const targetObjectId=identifier();
        let row;
        try {
          row=imageRecord(ink,targetObjectId,id,doc,revision,stamp,files,resources);
        } catch (error) {
          throw exportObjectFailure(pageNumber,ink,i,error.message);
        }
        if (!row) throw exportObjectFailure(pageNumber,ink,i,'StarNote 实验导出暂无法保留此图片的编码、方向或裁切');
        rows.push(row);
        trace.targetObjects.push({page:pageNumber,targetObjectId,kind:'image'});
        objectEncoding.push(trace);
        nativeImages++;
        continue;
      }
      if (ink.kind==='text') {
        const tagId=tagIds.get(i-1);
        const targetObjectId=tagId??identifier();
        const recognition=model.sourceFormat==='starnote' && recognitionRecord(ink,targetObjectId,id,key,stamp);
        const row=tagId ? tagRecord(ink,targetObjectId,id,key,stamp) : recognition || textRecord(ink,targetObjectId,id,key,stamp);
        if (!row) throw exportObjectFailure(pageNumber,ink,i,textAppearanceReason(ink));
        rows.push(row);
        trace.targetObjects.push({page:pageNumber,targetObjectId,kind:tagId?'tag':'text',
          ...(recognition ? {nativeRecognitionReused:true} : {})});
        objectEncoding.push(trace);
        if (tagId) nativeTags++;
        else nativeText++;
        continue;
      }
      if (model.sourceFormat==='starnote' && ink.starTape) {
        const targetObjectId=identifier();
        strokes.push({ink,id:targetObjectId,pointBytes:ink.starTape.pointBytes});
        rows.push(tapeRecord(ink.starTape,targetObjectId,id,key,stamp));
        trace.targetObjects.push({page:pageNumber,targetObjectId,kind:'tape'});
        objectEncoding.push(trace);
        nativeTapes++;
        continue;
      }
      if (ink.kind==='shape' || ink.starGeometry) {
        const targetObjectId=identifier();
        const row=shapeRecord(ink,targetObjectId,id,stamp);
        if (row) {
          rows.push(row);
          trace.targetObjects.push({page:pageNumber,targetObjectId,kind:'shape'});
          objectEncoding.push(trace);
          nativeShapes++;
          continue;
        }
      }
      if (reusableBroadNib(ink,model.sourceFormat)) {
        const native=ink.starBroadNib, targetObjectId=identifier();
        rows.push(message(1,field(1,targetObjectId),field(2,stamp),field(3,stamp),field(4,nativeArgb(native.color)),
          field(5,native.diameter,5),...native.fields.map(([key,bytes])=>field(key,bytes)),
          field(12,47),field(16,key),field(18,id),json(19,[]),json(21,[]),
          field(23,nativeArgb(native.secondaryColor)),field(27,0xffffffffffffffffn)));
        strokes.push({id:targetObjectId,pointBytes:native.pointBytes});
        trace.targetObjects.push({page:pageNumber,targetObjectId,kind:'stroke',brushCode:47,nativeBrushReused:true});
        objectEncoding.push(trace);
        continue;
      }
      const sourceBrush=ink.brush??'standard-ink';
      const penType=ink.highlighter ? 15 : penTypes.get(sourceBrush);
      const segmented=ink.line==='dashed' || ink.line==='dotted';
      if (!canEncodeInk(ink,model.sourceFormat)) {
        throw exportObjectFailure(pageNumber,ink,i,'StarNote 实验导出暂无法保留此对象的外观');
      }
      const remappedStarBrush=model.sourceFormat==='starnote' && [5,47,49].includes(ink.sourceType);
      const remappedGoodNotesBrush=model.sourceFormat==='goodnotes' && ink.goodnotesBrushCode>0;
      const mappedBrush=remappedStarBrush || remappedGoodNotesBrush || sourceBrush==='fine-pen';
      const visiblePaths=displayPaths(ink);
      let paths=visiblePaths;
      if (segmented) {
        try {
          paths=visiblePaths.flatMap(path=>dashRuns(path).map(run=>({
            ...path,
            line:'solid',
            points:run.map(([x,y])=>[x,y]),
            widthFactors:run.map(([, , factor])=>factor),
          })));
          if (!paths.length) throw Error('虚线没有可写入的可见线段');
        } catch (error) {
          throw exportObjectFailure(pageNumber,ink,i,error.message,ink.line);
        }
        trace.reason='虚线或点线以独立笔迹保留，不能整体调整间距';
      } else if (paths.length>1) {
        trace.reason='双线分为两条可独立编辑的原生笔迹';
      }
      if (segmented || paths.length>1 || mappedBrush) approximateObjects++;
      for (const path of paths) {
        const targetObjectId=identifier();
        trace.targetObjects.push({page:pageNumber,targetObjectId,kind:'stroke',brushCode:penType});
        if (penType===2 && hasFreeNotesStandardWidth(path)) freeNotesInkIds.push(targetObjectId);
        const width=Math.fround(path.width*units)/units;
        const widthFactors=path.widthFactors?.map(factor=>Math.max(.1,Math.round(factor*32767)/32767));
        recordInkChange(widthQuantization,pageNumber,i+1,path,{...path,width,widthFactors});
        const encoded={ink:path,id:targetObjectId,penType};
        const row=inkRow(encoded,id,key,time+rows.length);
        const originalWidths=ink.originalPdfInkWidths;
        if (penType===2 && path===ink && !segmented && originalWidths?.length===path.points.length) {
          Object.assign(encoded,{row,originalWidths});
        }
        strokes.push(encoded);
        rows.push(field(1,row));
      }
      if (mappedBrush) {
        const to=penType===15 ? 'highlighter' : penType===46 ? 'pencil' : 'ballpoint';
        const from=remappedStarBrush ? ink.sourceType===47 ? 'broad-nib' : 'starnote-brush-'+ink.sourceType :
          remappedGoodNotesBrush && !ink.brush ? 'goodnotes-brush-'+ink.goodnotesBrushCode : sourceBrush;
        brushChanges.push({page:pageNumber,object:i+1,sourceObjectId:ink.sourceId,from,to,targetBrushCode:penType,
          ...(remappedGoodNotesBrush ? {sourceBrushCode:ink.goodnotesBrushCode} : {}),
          targetObjectIds:trace.targetObjects.map(target=>target.targetObjectId),
          reason:'按目标笔刷保留中心线和采样宽度，笔尖与纹理效果待实测'});
      }
      // Capture stored-to-visible width differences once per source stroke.
      recordInkChange(widthChanges,pageNumber,i+1,ink,visiblePaths[0]);
      objectEncoding.push(trace);
    }
    for (const entry of recordingsByPage.get(pageNumber)??[]) {
      rows.push(recordingRecord(entry,id,key,doc,revision,time,files,resources,pageNumber));
    }
    if (!rows.length) continue;
    const entry=id+'#'+key+'#'+time;
    files.push([doc+'/shape/'+entry+'.zip',zipStore([[entry,concat(rows)]])]);
    if (strokes.length) files.push([doc+'/point/'+id+'/'+id+'#'+key+'#points',pointFile(id,key,strokes,pdfInkWidths)]);
    nativeStrokes+=strokes.length;
  }
  const documentRecordings=recordingsByPage.get(null)??[];
  if (documentRecordings.length) {
    const key=identifier();
    const rows=documentRecordings.map(entry=>recordingRecord(entry,doc,key,doc,revision,time,files,resources,null));
    const entry=doc+'#'+key+'#'+time;
    files.push([doc+'/shape/'+entry+'.zip',zipStore([[entry,concat(rows)]])]);
  }
  if (resources.length) files.push([doc+'/resource/pb/'+revision+'#'+time,concat(resources)]);
  files.push([doc+'/note/pb/note_info',message(1,field(1,doc),field(2,time),field(3,time),field(6,model.name||'StarNote'),
    json(7,{activeScene:pdfBackgroundPages?3:0}),field(8,1),json(12,{pageInfoMap}),json(14,{size:{height:0,width:0},deviceName:''}),
    json(20,{pageNameList}),json(21,{pageNameList:[]}),field(29,pageNameList[0]),field(31,1),field(37,1),
    json(44,{pageNameList:[]}),json(45,[]))]);
  const first=pageInfoMap[pageNameList[0]];
  files.push([doc+'/virtual/page/pb/'+revision,concat(virtualPages)]);
  files.push([doc+'/virtual/doc/pb/'+doc,concat([field(1,doc),field(2,time),field(3,time),field(4,pageNameList[0]),
    field(5,1,5),json(9,{sizeFormat:'CUSTOM',contentType:'geo_layout',
      contentPageSize:{left:0,top:0,right:first.width,bottom:first.height}})])]);
  files.push([doc+'/extra/pb/extra',concat([field(1,1),field(4,doc)])]);
  if (freeNotesInkIds.length) files.push([doc+'/'+freeNotesInkIndexPath,jsonBytes(freeNotesInkIds)]);
  pdfInkWidths.flush();
  const bytes=await zipCompact(files);
  const omittedLinks=omittedPageLinks.reduce((sum,{count})=>sum+count,0);
  const warnings=['请在支持本地笔记导入的 StarNote 客户端中导入此文件。macOS StarNote 1.0.0 未提供本地导入入口'];
  if (omittedLinks) warnings.push(omittedLinks+' 条页面跳转链接未随笔记导出');
  if (omittedPdfOutlines) warnings.push(omittedPdfOutlines+' 项 PDF 目录无法保留原跳转');
  const nativeRecordings=recordingEncoding.filter(trace=>trace.status==='exported').length;
  if (nativeRecordings) warnings.push('录音保留原音频和文档或页面关联，笔迹同步和转写未迁移');
  for (const trace of recordingEncoding.filter(item=>item.status==='omitted')) {
    warnings.push('第 '+trace.object+' 段录音未导出：'+trace.reason);
  }
  return {pdfInkWidthPlans:pdfInkWidths.widthPlans,
    bytes,appearancePages:suppliedAppearancePages,
    pdfLinkTargetPagesAdded:model.pdfLinkTargetPagesAdded,nativeStrokes:nativeStrokes-nativeTapes,nativeImages,nativeShapes,nativeText,nativeTags,nativeTapes,objectEncoding,widthQuantization,
    widthChanges,brushChanges,approximateObjects,fontSubstitutions,flattenedObjects,pdfBackgroundPages,pdfBackgrounds,pdfResources:packagedPdfs,omittedLinks,omittedPageLinks,omittedLinkDetails,
    nativeRecordings,recordingEncoding,omittedPdfOutlines,warnings};
}
