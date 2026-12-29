import {cabinetSections} from './onenote-cab.js';
import {readStore} from './onenote-store.js';
import {unzip} from './archive.js';
import {documentModel, sheet, stroke, hexColor, styledSpans} from './model.js';
import {imageSize} from './image-size.js';

const PAGE=0x6000b, OUTLINE=0x6000c, OUTLINE_ELEMENT=0x6000d, TEXT=0x6000e, PICTURE=0x60011,
  INK=0x60014, PATH=0x20047, INK_DATA=0x2003b, TABLE=0x60022, TABLE_CELL=0x60024,
  TITLE=0x6002c, ATTACHMENT=0x60035;
const pageContainers=new Set([PAGE,OUTLINE,OUTLINE_ELEMENT,TABLE_CELL,TITLE]);
const CHILD=7200, TEXT_BYTES=7202, CONTENT=7199, INK_PATH=13323,
  INK_CHILD=13333, INK_STROKES=13334, TEXT_STYLE=13356;
const OFFSET_X=7188, OFFSET_Y=7189, SCALE_X=7238, SCALE_Y=7239,
  WIDTH=13325, HEIGHT=13324, COLOR=13327, RASTER_OPERATION=13331, TRANSPARENCY=13332;

const float32 = n => { const b=new ArrayBuffer(4),v=new DataView(b); v.setUint32(0,n>>>0,true); return v.getFloat32(0,true); };
const floats = bytes => { const out=[]; for(let i=0;i+4<=bytes.length;i+=4) out.push(new DataView(bytes.buffer,bytes.byteOffset+i,4).getFloat32(0,true)); return out; };
const utf16 = bytes => new TextDecoder('utf-16le').decode(bytes).replace(/\u0000/g,'');
const utf16Value = value => value instanceof Uint8Array ? utf16(value) : '';
const finiteFloat = n => { if (n===undefined || n===null) return null; const value=float32(n); return Number.isFinite(value)?value:null; };

function colorRef(value) {
  if(value===undefined) return '#000000';
  const n=value>>>0, rgb=((n&0xff)<<16)|(n&0xff00)|((n>>>16)&0xff);
  return '#'+(rgb>>>0).toString(16).padStart(6,'0');
}

// MS-ONE NoteTagStates references shared definitions. Completion applies to
// checkbox icons only. Other icons can have the completed bit set as well.
const tagIcons=new Map([[13,'★'],[14,'⚑'],[15,'?'],[16,'→'],[17,'!'],[84,'▲']]);
function textTags(states,all) {
  return (states??[]).map(state=>{
    const sourceId=state[13448]?.[0],def=all.get(sourceId)?.props()??{};
    const flags=def[13415]??15,shape=flags&8?def[13412]:0,status=state[13424]??0;
    const label=utf16Value(def[13416]);
    const checkbox=shape>=1 && shape<=12;
    const symbol=checkbox?(status&1?'☑':'☐'):tagIcons.get(shape)??(shape && label?'['+label+']':'');
    const validColor=value=>value!=null && value>>>24===0;
    return {sourceId,label,shape,status,symbol,...(checkbox?{completed:!!(status&1)}:{}),
      ...(flags&4 && validColor(def[13413])?{highlightColor:colorRef(def[13413])}:{}),
      ...(flags&2 && validColor(def[13414])?{color:colorRef(def[13414])}:{})};
  });
}

// OneNote indexes UTF-16 units, the shared model indexes Unicode characters.
export function oneNoteText(raw,p,all,prefix='') {
  const tags=textTags(p[13449],all);
  const icons=tags.map(tag=>tag.symbol).filter(Boolean).join(' ');
  if(icons) prefix=icons+' '+prefix;
  const tagHighlight=tags.find(tag=>tag.highlightColor)?.highlightColor;
  const tagColor=tags.find(tag=>tag.color)?.color;
  const paragraph=all.get(p[TEXT_STYLE]?.[0])?.props()??{};
  const ids=p[7699]??[], indices=p[7698]??new Uint8Array();
  if(indices.length!==Math.max(0,ids.length-1)*4) throw Error('OneNote 文字样式索引长度无效');
  const view=new DataView(indices.buffer,indices.byteOffset,indices.byteLength);
  const runs=[];
  let text=prefix,start=[...prefix].length,at=0,href,internalHref;
  for(let i=0;i<Math.max(1,ids.length);i++) {
    const end=i+1<ids.length?view.getUint32(i*4,true):raw.length;
    if(end<at || end>raw.length || (raw.charCodeAt(end)&0xfc00)===0xdc00) throw Error('OneNote 文字样式范围无效');
    const style={...paragraph,...all.get(ids[i])?.props()};
    if(!style[7700] && i>0 && all.get(ids[i-1])?.props()[7700]) href=internalHref=undefined;
    const part=raw.slice(at,end).replace(/﷟HYPERLINK "([^"]*)"/g,(_,url)=>{
      href=internalHref=undefined;
      if(/^https?:\/\//i.test(url)) href=url;
      else internalHref=url;
      return '';
    });
    at=end;
    if(!part) continue;
    const size=style[7179]/2, fontKey=utf16Value(style[7178]).trim();
    const highlight=tagHighlight??(style[7181]!=null && style[7181]>>>24===0?colorRef(style[7181]):undefined);
    const next=start+[...part].length;
    runs.push({start,end:next,fontSize:size>0?size:11,
      ...(size>0 && (style[7176]||style[7177]) ? {script:style[7176]?'super':'sub',originalFontSize:size,fontSize:size*.62}:{}),
      ...(highlight?{highlightColor:highlight}:{}),...(fontKey?{fontKey}:{}),color:tagColor??colorRef(style[7180]),
      bold:!!style[7172],italic:!!style[7173],underline:!!style[7174],strikethrough:!!style[7175],
      ...(style[13313]?{math:true}:{}),...(href?{href}:{}),...(internalHref?{internalHref}:{})});
    if(!style[7700]) href=internalHref=undefined;
    text+=part;
    start=next;
  }
  const {start:first,end:last,href:link,internalHref:internal,math,highlightColor,...base}=runs[0]??{fontSize:11};
  const align=['left','center','right'][p[0x3477]];
  // ParagraphLineSpacingExact is a minimum in half-inch units (MS-ONE).
  const spacing=finiteFloat(p[0x3430]??paragraph[0x3430]);
  const oneNoteMinimumLineHeight=spacing>0&&spacing<=27777.777 ? spacing*36 : undefined;
  return {kind:'text',richText:true,text,...(align?{align}:{}),...(oneNoteMinimumLineHeight?{oneNoteMinimumLineHeight,lineHeight:Math.max(oneNoteMinimumLineHeight,16,...runs.map(r=>(r.originalFontSize??r.fontSize)*1.35))}:{}),...(tags.length?{tags}:{}),...base,...(highlightColor && !prefix && runs.length===1?{highlightColor}:{}),...(internal?{internalHref:internal}:{}),...(runs.length>1||link||internal||math||(prefix && highlightColor)?{runs}:{})};
}

// Reserve space for soft wraps without inserting hard breaks in editable text.
export function textHeight(item,width) {
  let used=0,rows=1,pitch=16;
  for(const [text,style] of styledSpans(item)) {
    pitch=Math.max(pitch,(style.originalFontSize??style.fontSize)*1.35);
    for(const c of text) {
      if(c==='\n') { rows++; used=0; continue; }
      const advance=style.fontSize*(c===' '? .3 : c.codePointAt(0)<128 || c==='•' ? .55 : 1);
      if(used && used+advance>width) { rows++; used=0; }
      used+=advance;
    }
  }
  return Math.max(pitch,item.oneNoteMinimumLineHeight??0)*rows;
}

function decodeSigned(bytes, signMagnitude = false) {
  const values=[]; let value=0, shift=0;
  for(const byte of bytes) {
    value|=(byte&0x7f)<<shift;
    if(!(byte&0x80)) { const signed=signMagnitude ? (value>>>1)*(value&1 ? -1 : 1) : (value>>>1)^-(value&1); values.push(signed); value=0; shift=0; }
    else { shift+=7; if(shift>28) return []; }
  }
  return shift ? [] : values;
}

// MS-ONE encodes each ink dimension as signed, delta-compressed integers.
// Keep this primitive public so native object-group writers can round-trip
// coordinates independently from the shared-model and revision layers.
export function encodeInkValues(channels) {
  if (!Array.isArray(channels) || channels.length<2 || channels.length>32 ||
      !channels.every(values=>Array.isArray(values) && values.length===channels[0].length &&
        values.every(value=>Number.isInteger(value)&&value>=-0x80000000&&value<=0x7fffffff)))
    throw Error('OneNote 笔迹通道无效');
  const count=channels[0].length;
  if (!Number.isInteger(count) || count<1 || count>100000) throw Error('OneNote 笔迹采样数无效');
  const out=[];
  // Preserve the existing XY encoding. Native pressure samples use sign and magnitude.
  const multiChannel=channels.length>2;
  const pushSigned=value=>{
    let encoded=value<0?(-value*2+(multiChannel?1:-1)):value*2;
    if (!Number.isSafeInteger(encoded) || encoded>0xffffffff) throw Error('OneNote 笔迹坐标超出编码范围');
    while(encoded>=0x80) { out.push((encoded%128)|0x80); encoded=Math.floor(encoded/128); }
    out.push(encoded);
  };
  // The header counts values across all channels, including pressure.
  pushSigned(count*channels.length);
  for (const values of channels) {
    let previous=0;
    for (const value of values) {
      const delta=value-previous;
      if (!Number.isSafeInteger(delta)) throw Error('OneNote 笔迹坐标差值无效');
      pushSigned(delta); previous=value;
    }
  }
  return Uint8Array.from(out);
}

const INK_X_DIMENSION='8f6a8a59c052a04b93afaf357411a561';
const INK_Y_DIMENSION='759f3fb5e0049844a7eec30dbb5a9011';
function inkDimensionIndexes(bytes) {
  // Older sections can omit InkDimensions and use the documented X,Y default.
  // Once the property is present, reject malformed or unknown layouts instead
  // of silently swapping an additional dimension into the visible coordinates.
  if (bytes===undefined) return {count:2,x:0,y:1};
  if (!(bytes instanceof Uint8Array) || bytes.length<64 || bytes.length>1024 || bytes.length%32) return null;
  const ids=[];
  for(let at=0;at<bytes.length;at+=32) ids.push(Array.from(bytes.subarray(at,at+16),n=>n.toString(16).padStart(2,'0')).join(''));
  const x=ids.indexOf(INK_X_DIMENSION),y=ids.indexOf(INK_Y_DIMENSION);
  if(x<0 || y<0 || new Set(ids).size!==ids.length) return null;
  // GUID_PACKETPROPERTY_GUID_NORMAL_PRESSURE, little-endian GUID fields.
  const pressure=ids.indexOf('2d500773f4f9184eb3f22ce1b1a3610c');
  if(pressure<0) return {count:ids.length,x,y};
  const v=new DataView(bytes.buffer,bytes.byteOffset+32*pressure,32);
  return {count:ids.length,x,y,pressure,minimum:v.getInt32(16,true),maximum:v.getInt32(20,true)};
}

export function decodeInkValues(bytes,dimensions={count:2,x:0,y:1}) {
  const {count:channels,x,y,pressure}=dimensions;
  const indexes=pressure===undefined?[x,y]:[x,y,pressure];
  if(!Number.isInteger(channels) || channels<2 || channels>32 || new Set(indexes).size!==indexes.length ||
     indexes.some(index=>!Number.isInteger(index) || index<0 || index>=channels)) return null;
  const encoded=decodeSigned(bytes,channels>2),length=encoded[0],count=length/channels;
  if(!Number.isInteger(count) || count<1 || count>100000 || encoded.length<1+length) return null;
  function axis(index) {
    const start=1+index*count,values=[];
    let value=0;
    for(let i=0;i<count;i++) values.push(value+=encoded[start+i]);
    return values;
  }
  return {count,x:axis(x),y:axis(y),...(pressure===undefined?{}:{pressure:axis(pressure)})};
}

export function decodeInk(p,path,all,[left,top]) {
  const raw=path?.props()[INK_PATH];
  if(!(raw instanceof Uint8Array) || raw.length<2) return null;
  const strokeProps=path?.props()[13321]?.[0] && all.get(path.props()[13321][0]);
  const sp=strokeProps?.props()??{};
  const dimensions=inkDimensionIndexes(sp[13322]);
  const decoded=dimensions && decodeInkValues(raw,dimensions), points=[];
  if(!decoded) return null;
  const count=decoded.count;
  const x=decoded.x, y=decoded.y;
  const scaleX=finiteFloat(p[SCALE_X])??1, scaleY=finiteFloat(p[SCALE_Y])??1;
  const toPt=value=>value*scaleX*72/2540;
  for(let i=0;i<count;i++) points.push([left+toPt(x[i]),top+y[i]*scaleY*72/2540]);
  const widthPt=Math.max(.2,Math.max(finiteFloat(sp[WIDTH])??0,finiteFloat(sp[HEIGHT])??0)*72/2540);
  const opacity=1-Math.min(255,Math.max(0,sp[TRANSPARENCY]??0))/255;
  const color=colorRef(sp[COLOR]);
  if(points.length===1) points.push([...points[0]]);
  const diameters=points.map(()=>widthPt);
  let pressure;
  if(decoded.pressure) {
    const {minimum,maximum}=dimensions,samples=decoded.pressure;
    const mapped=opacity===1 && maximum>minimum && samples.every(n=>n>=minimum && n<=maximum);
    // Approximate pen response around nominal midpoint. Keep markers uniform.
    if(mapped) for(let i=0;i<points.length;i++) {
      const normalized=(samples[Math.min(i,count-1)]-minimum)/(maximum-minimum);
      diameters[i]=widthPt*(.25+1.5*normalized);
    }
    pressure={minimum,maximum,samples,mapped};
  }
  // The raster operation controls compositing independently of ink alpha.
  // Native OneNote marker samples use operation 9 (MaskPen).
  const ink=stroke(points,diameters,color,opacity,sp[RASTER_OPERATION]===9);
  if(pressure) ink.pressureData=pressure;
  if(ink.blend) {
    ink.highlighter=true;
    const width=finiteFloat(sp[WIDTH]), height=finiteFloat(sp[HEIGHT]);
    const tip=sp[13330]??0;
    if(width>0 && height>0 && (tip===0 || tip===1)) {
      const major=Math.max(width,height);
      ink.oneNoteMarkerTip={widthRatio:width/major,heightRatio:height/major,tip,ignorePressure:sp[13329]===true};
    }
  }
  return ink;
}

// Keep a native closed polygon only when its saved outline agrees with its handles.
function closedNativePolygon(p, path, ink, x, y) {
  const geometry=p[7594];
  if(p[7503]!==12 || path.props()[13840]!==3 || !(geometry instanceof Uint8Array) ||
      geometry.length<48 || geometry.length>152 || geometry.length%8 ||
      ink.blend || ink.pressureData || ink.points.length<4 || ink.points.length>9) return null;
  const [a,b,c,d,tx,ty,...handles]=floats(geometry);
  if(![a,b,c,d,tx,ty,...handles].every(Number.isFinite) || Math.abs(a*d-b*c)<1e-10 ||
      handles.some(n=>n<0 || n>1)) return null;
  const left=(finiteFloat(p[OFFSET_X])??0)*36,top=(finiteFloat(p[OFFSET_Y])??0)*36;
  const controls=[];
  for(let i=0;i<handles.length;i+=2){
    const u=handles[i],v=handles[i+1];
    controls.push([x-left+36*(a*u+c*v+tx),y-top+36*(b*u+d*v+ty)]);
  }
  const distance=([u,v],[r,s])=>Math.hypot(u-r,v-s);
  const outline=ink.points;
  if(distance(outline[0],outline.at(-1))>.15) return null;
  const points=outline.slice(0,-1);
  if(new Set(points.map(q=>q.join(','))).size!==points.length) return null;
  // Controls include edge midpoints. Use the closest unambiguous control
  // instead of the first in range, especially for thin outlines.
  const nearest=(q,controls)=>{
    let best,minimum=Infinity,tie=false;
    for(const control of controls){
      const delta=distance(q,control);
      if(delta<minimum-1e-9){best=control;minimum=delta;tie=false;}
      else if(Math.abs(delta-minimum)<=1e-9)tie=true;
    }
    return !tie&&minimum<=.15 ? best : undefined;
  };
  const matched=[controls,controls.map(([u,v])=>[u+left,v+top])].map(control=>
    points.map(q=>nearest(q,control))).find(vertices=>
    vertices.every(Boolean) && new Set(vertices.map(v=>v.join(','))).size===points.length);
  if(!matched) return null;
  return {kind:'shape',shapeType:points.length===3?'triangle':'polygon',points:matched,closed:true,
    width:ink.width,color:ink.color,opacity:ink.opacity,fillOpacity:0,line:'solid',oneNoteNativePolygon:true};
}

function mediaInfo(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32=at=>at+4<=bytes.length?view.getUint32(at,false):null;
  const u64=at=>at+8<=bytes.length?Number(view.getBigUint64(at,false)):null;
  let audioTracks=0, videoTracks=0, durationSeconds=null, recordedAt=null;
  function scan(start,end,depth=0) {
    if(depth>8) return null;
    for(let at=start;at+8<=end;) {
      let size=u32(at),type=String.fromCharCode(bytes[at+4],bytes[at+5],bytes[at+6],bytes[at+7]),header=8;
      if(size===1){size=u64(at+8);header=16;}
      if(size===0) size=end-at;
      if(!size || size<header || at+size>end) return null;
      if(type==='hdlr' && at+header+12<=end) {
        const handler=String.fromCharCode(bytes[at+header+8],bytes[at+header+9],bytes[at+header+10],bytes[at+header+11]);
        if(handler==='soun') audioTracks++;
        if(handler==='vide') videoTracks++;
      }
      if(type==='mvhd') {
        const version=bytes[at+header],base=at+header+4;
        const timescale=version===1?u32(base+16):u32(base+8);
        const duration=version===1?u64(base+20):u32(base+12);
        if(timescale>0&&duration>=0) durationSeconds=duration/timescale;
        const creation=version===1?u64(base):u32(base);
        if(creation>0) recordedAt=(creation-2082844800)*1000;
      }
      if(['moov','trak','mdia'].includes(type)) { const found=scan(at+header,at+size,depth+1); if(found!==null)return found; }
      at+=size;
    }
    return null;
  }
  scan(0,bytes.length);
  return audioTracks===1 && videoTracks===0 && durationSeconds>0 && Number.isFinite(recordedAt)
    ? {durationSeconds,recordedAt} : null;
}

function resource(space,files,id) {
  const block=files.get(space.resources.get(id));
  if(!block || block.length<52) return null;
  const size=Number(new DataView(block.buffer,block.byteOffset).getBigUint64(16,true));
  if(size>block.length-52) throw Error('OneNote 文件资源长度无效');
  return block.subarray(36,36+size);
}

export function pictureKind(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  if (bytes.length>=8 && [137,80,78,71,13,10,26,10].every((value,index)=>bytes[index]===value)) return 'png';
  if (bytes.length>=3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'jpg';
  if (bytes.length>=6 && (new TextDecoder('ascii').decode(bytes.subarray(0,6))==='GIF87a' || new TextDecoder('ascii').decode(bytes.subarray(0,6))==='GIF89a')) return 'gif';
  if (bytes.length>=2 && bytes[0]===66 && bytes[1]===77) return 'bmp';
  if (bytes.length>=12 && new TextDecoder('ascii').decode(bytes.subarray(0,4))==='RIFF' && new TextDecoder('ascii').decode(bytes.subarray(8,12))==='WEBP') return 'webp';
  return null;
}

function pictureBytes(bytes) {
  const kind=pictureKind(bytes);
  return kind && ['png','jpg'].includes(kind) && imageSize(bytes) ? bytes : null;
}

function oneNoteObjectFailure(type,id,pageNumber,reason='无法识别页面对象') {
  return Object.assign(
    new Error('第 '+pageNumber+' 页 · OneNote 对象类型 '+type+' · '+reason+'（对象 '+id+'）'),
    {objectIssue:{page:pageNumber,type:'OneNote 对象类型 '+type,sourceObjectId:id,reason}},
  );
}

export function readOneNotePage(space,root,files,model,pageNumber) {
  const all=space.objects, annotations=[], backgroundImages=[], tables=[], embeddedFiles=[], seen=new Set();
  const audit=[];
  const auditObject=(sourceId,type,status,representation,extra={})=>audit.push({
    page:pageNumber,sourceId,type,status,representation,...extra,
  });
  const warn=message=>model.warnings.push('第 '+pageNumber+' 页 OneNote '+message);
  const props=root.props();
  function drawTable(p,x,y,id,depth) {
    const rows=(p[CHILD]??[]).map(key=>all.get(key)?.props()[CHILD]??[]);
    const cols=rows.reduce((n,row)=>Math.max(n,row.length),0);
    if(!cols || cols>1024 || rows.length>10000) throw Error('OneNote 表格尺寸无效');
    const widths=p[7526]?floats(p[7526].subarray(1)):[];
    const xs=[x],ys=[y],cells=[],borderIds=[];
    for(let i=0;i<cols;i++) xs.push(xs.at(-1)+(widths[i]>0?widths[i]*36:72));
    for(const row of rows) {
      let height=22;
      row.forEach((cell,i)=>{
        const first=annotations.length;
        height=Math.max(height,visit(cell,xs[i]+3,ys.at(-1)+3,Math.max(1,xs[i+1]-xs[i]-6),depth+1)+6);
        cells.push({row:ys.length-1,column:i,sourceId:cell,objectIds:annotations.slice(first).map(item=>item.sourceId)});
      });
      ys.push(ys.at(-1)+height);
    }
    if(p[7518]!==false) {
      function line(a,b,key) {
        borderIds.push(id+'/'+key);
        annotations.push({...stroke([a,b],[.6,.6],'#808080',1),sourceId:id+'/'+key});
      }
      xs.forEach((v,i)=>line([v,y],[v,ys.at(-1)],'v'+i));
      ys.forEach((v,i)=>line([x,v],[xs.at(-1),v],'h'+i));
    }
    tables.push({sourceId:id,columnEdges:xs,rowEdges:ys,cells,borderIds});
    warn('表格已拆为独立文本和边框，无法联动调整行列');
    return ys.at(-1)-y;
  }
  // Follow only containment edges. Style references and older, detached objects
  // must never contribute content to the visible page.
  function visit(id,x,y,width,depth=0,prefix='') {
    try {
      return visitObject(id,x,y,width,depth,prefix);
    } catch(error) {
      if(error.objectIssue) throw error;
      throw oneNoteObjectFailure(all.get(id)?.type??'unknown',id,pageNumber,error.message);
    }
  }
  function visitObject(id,x,y,width,depth=0,prefix='') {
    if(depth>64 || seen.has(id)) throw Error('OneNote 页面层级无效');
    seen.add(id);
    const object=all.get(id);
    if(!object) throw Error('OneNote 页面对象缺失');
    const {type}=object,p=object.props();
    x+=(finiteFloat(p[OFFSET_X])??0)*36;
    y+=(finiteFloat(p[OFFSET_Y])??0)*36;
    if(type===INK) {
      const decoded=[];
      for(const child of p[INK_CHILD]??[]) {
        const data=all.get(child);
        for(const key of data?.type===INK_DATA?data.props()[INK_STROKES]??[]:[child]) {
          const path=all.get(key),item=path?.type===PATH && decodeInk(p,path,all,[x,y]);
          if(!item) throw Error('OneNote 笔迹路径无效');
          decoded.push({path,item,key});
        }
      }
      if(!decoded.length) throw Error('OneNote 笔迹缺失');
      const shape=decoded.length===1 && closedNativePolygon(p,decoded[0].path,decoded[0].item,x,y);
      if(shape){
        annotations.push({...shape,sourceId:id+'/'+decoded[0].key});
        auditObject(id,'shape','mapped','editable-shape');
      }else{
        for(const {item,key} of decoded) annotations.push({...item,sourceId:id+'/'+key});
        auditObject(id,p[7503]===12?'shape':'ink',p[7503]===12?'decomposed':'mapped','editable-ink',{count:decoded.length});
      }
      return 0;
    }
    if(type===PICTURE) {
      const bytes=resource(space,files,p[7231]?.[0]);
      const w=(finiteFloat(p[7195])??2)*36,h=(finiteFloat(p[7196])??2)*36;
      const kind=pictureKind(bytes);
      if(!bytes || !kind) throw Error('OneNote 图片资源缺失或格式不支持');
      if(['png','jpg'].includes(kind) && !imageSize(bytes)) throw Error('OneNote 图片尺寸无效');
      if(!['png','jpg'].includes(kind)) {
        throw oneNoteObjectFailure(type,id,pageNumber,'图片格式 '+kind.toUpperCase()+' 无法作为可见页面对象保留');
      }
      const background=p[7443]===true;
      (background?backgroundImages:annotations).push({kind:'image',bytes,rect:[x,y,x+w,y+h],sourceId:id});
      auditObject(id,'picture','mapped',background?'background-image':'editable-image',{imageType:kind,size:bytes.length});
      return background?0:h;
    }
    if(type===ATTACHMENT) {
      const bytes=resource(space,files,p[7579]?.[0]);
      const name=utf16Value(p[7580]) || 'OneNote 附件';
      const lower=name.toLowerCase();
      const mimeType=lower.endsWith('.mp4')?'video/mp4':lower.endsWith('.m4a')?'audio/mp4':lower.endsWith('.mp3')?'audio/mpeg':'application/octet-stream';
      const mediaBytes=bytes ? new Uint8Array(bytes) : null;
      const info=(mimeType.startsWith('audio/')||mimeType==='video/mp4') ? mediaInfo(mediaBytes) : null;
      const attachment={page:pageNumber,sourceId:id,name,mimeType,bytes:mediaBytes,...(info??{})};
      (model.attachments??=[]).push(attachment);
      const iconBytes=pictureBytes(resource(space,files,p[7231]?.[0]));
      embeddedFiles.push({page:pageNumber,sourceId:id,name,mimeType,bytes:mediaBytes,iconBytes,rect:[x,y,x+36,y+36],...(info??{})});
      if(info && mediaBytes) (model.recordings??=[]).push({page:pageNumber,sourceId:id,name:name.replace(/\.mp4$/i,'.m4a'),title:name,bytes:mediaBytes,duration:info.durationSeconds,...info});
      auditObject(id,'attachment',info && mediaBytes?'mapped':'parsed',info && mediaBytes?'recording-or-attachment':'attachment',{name,mimeType,size:mediaBytes?.length??0});
      return 36;
    }
    if(type===TABLE) {
      const height=drawTable(p,x,y,id,depth);
      auditObject(id,'table','decomposed','text-and-lines',{rows:tables.at(-1).rowEdges.length-1,columns:tables.at(-1).columnEdges.length-1});
      return height;
    }
    if(type===TEXT) {
      const raw=utf16Value(p[TEXT_BYTES]) || (p[13464]?new TextDecoder('windows-1252').decode(p[13464]):'');
      const item=oneNoteText(raw,p,all,prefix);
      const height=textHeight(item,width);
      const hasMath=item.runs?.some(run=>run.math)??false;
      if(item.text) annotations.push({...item,rect:[x,y,x+width,y+height],sourceId:id});
      auditObject(id,hasMath?'formula':'text',item.text?'mapped':'empty',hasMath?'editable-text':'editable-text',{math:hasMath});
      if(hasMath) warn('公式保留为分段文字，目标中无法使用公式编辑器');
      return height;
    }
    if(!pageContainers.has(type)) {
      throw oneNoteObjectFailure(type,id,pageNumber);
    }
    if(type===OUTLINE) width=(finiteFloat(p[7195])||10)*36;
    if(type===TITLE) { x+=36; y+=18; }
    const marker=all.get(p[7206]?.[0])?.props()[7194];
    if(marker?.length>=4) prefix=marker[2]===253?(prefix||'1. '):utf16(marker.subarray(2))+' ';
    const children=p[CONTENT]??p[CHILD]??[];
    const first=annotations.length;
    let height=0;
    for(const [i,child] of children.entries()) {
      if(type===OUTLINE) {
        const list=all.get(all.get(child)?.props()[7206]?.[0])?.props()[7194];
        prefix=list?.[2]===253?(i+1)+'. ':'';
      }
      height+=visit(child,x,y+height,width,depth+1,prefix);
    }
    if(type===TITLE && annotations.length===first+3) {
      const [date,time]=annotations.slice(first+1);
      if(date.kind==='text' && time.kind==='text' && /\d[:：]\d/.test(time.text)) {
        const [a,b,c]=date.rect;
        const split=a+date.fontSize*([...date.text].length+1);
        if(split<c-time.fontSize*time.text.length) {
          date.rect[2]=split;
          time.rect=[split,b,c,b+time.rect[3]-time.rect[1]];
        }
      }
    }
    return height;
  }
  for(const id of [...props[7519]??[],...props[CHILD]??[]]) visit(id,0,0,300);
  let right=(finiteFloat(props[7169])||20.944)*36,bottom=(finiteFloat(props[7170])||21.75)*36;
  // Translate every layer together when a canvas extends left or above zero.
  let left=0,top=0;
  const includeBounds=(item,padding)=>{
    const radius=(item.width??0)/2;
    for(const [x,y] of item.points??[item.rect.slice(0,2),item.rect.slice(2)]) {
      left=Math.min(left,x-radius); top=Math.min(top,y-radius);
      right=Math.max(right,x+radius+padding); bottom=Math.max(bottom,y+radius+padding);
    }
  };
  for(const item of annotations) includeBounds(item,40);
  for(const item of embeddedFiles) includeBounds(item,40);
  for(const item of backgroundImages) includeBounds(item,0);
  if(left || top) for(const item of [...annotations,...backgroundImages]) {
    if(item.rect) item.rect=item.rect.map((v,i)=>v-(i%2?top:left));
    else for(const point of item.points) { point[0]-=left; point[1]-=top; }
  }
  const pressureStrokes=annotations.filter(item=>item.pressureData);
  const mapped=pressureStrokes.filter(item=>item.pressureData.mapped).length;
  if(mapped) warn(mapped+' 条笔迹根据压感范围近似换算逐点笔宽');
  if(mapped<pressureStrokes.length) warn((pressureStrokes.length-mapped)+' 条透明笔迹或压感范围异常的笔迹保留固定笔宽');
  const page=sheet([right-left,bottom-top],null,annotations);
  if(backgroundImages.length) page.backgroundImages=backgroundImages;
  if(embeddedFiles.length) page.embeddedFiles=embeddedFiles.map(file=>({...file,rect:file.rect.map((value,index)=>value-(index%2?top:left))}));
  if(props[7466]!=null && props[7466]>>>24===0) {
    page.paperBackgroundColor=colorRef(props[7466]);
    page.paperBackgroundOpacity=1;
  }
  const spacing=finiteFloat(props[7380])*36;
  if(props[7379]===2 && spacing>0) {
    page.paperTemplate='onenote-ruled';
    page.paperSpacing=spacing;
    page.paperLineColor=hexColor(props[7381]??0xcaebfd);
    page.paperFirstLine=6*spacing-top;
    if(props[7382]===3) {
      page.paperMargin=36-left;
      page.paperMarginColor=hexColor(props[7384]??0xff5050);
    }
  }
  if(tables.length) page.tables=tables.map(table=>({...table,
    columnEdges:table.columnEdges.map(x=>x-left),rowEdges:table.rowEdges.map(y=>y-top)}));
  if(annotations.some(item=>item.tags?.length)) warn('文字标记以可编辑符号或高亮保留，待办框无法点击勾选');
  for(const item of annotations.filter(item=>item.kind==='text' && item.tags?.length)) {
    const entry=audit.find(record=>record.sourceId===item.sourceId);
    if(entry) entry.tags='symbol-or-text';
  }
  page.internalLinks=[];
  for(const item of annotations) for(const run of item.runs??[]) {
    if(run.internalHref) page.internalLinks.push({sourceId:item.sourceId,href:run.internalHref,start:run.start,end:run.end});
    if(!run.href) continue;
    const chars=[...item.text];
    const [x,y,right,bottom]=item.rect;
    const pos=index=>Math.min(right,x+chars.slice(0,index).reduce((w,c)=>w+(c.codePointAt(0)<128 ? .55 : 1)*run.fontSize,0));
    if(item.text.includes(String.fromCharCode(10)) || pos(run.end)<=pos(run.start)) {
      warn('超链接无法定位，导出时仅保留显示文字');
      continue;
    }
    let url;
    try { url=new URL(run.href).href; } catch { warn('网址无效，仅保留显示文字'); continue; }
    (page.links??=[]).push({url,rect:[pos(run.start),y,pos(run.end),bottom]});
  }
  model.sourceObjectAudit.push(...audit);
  return page;
}

export function importOneNote(bytes,name='OneNote',{includeStoredPageSize=false}={}) {
  const {root,spaces,files}=readStore(bytes),pages=[],model={warnings:[],sourceObjectAudit:[]};
  const section=root.objects.get(root.roots.get(1));
  const order=(section?.props()[CHILD]??[]).flatMap(key=>root.objects.get(key)?.props()[7523]??[]);
  for(const key of order.length?order:spaces.keys()) {
    const space=spaces.get(key);
    if(!space) throw Error('OneNote 分区缺少页面');
    for(const object of space.objects.values()) if(object.type===PAGE) {
      const page=readOneNotePage(space,object,files,model,pages.length+1);
      if(includeStoredPageSize) {
        const properties=object.props();
        page.storedPageSize=[7169,7170].map(key=>finiteFloat(properties[key])*36);
      }
      const meta=space.objects.get(space.roots.get(2));
      const title=utf16Value(meta?.props()[7411]).trim() || utf16Value(object.props()[7484]).trim();
      if(title) page.title=title;
      pages.push(page);
    }
  }
  if(!pages.length) throw Error('OneNote 中没有可读取的页面');
  return {...documentModel(name,pages),sourceFormat:'onenote',...model,
    nativeSource:{format:'onenote',kind:'section',bytes:new Uint8Array(bytes)}};
}

function packageOrder(left,right) {
  const tokenize=value=>value.split(/(\d+)/).map(part=>/^\d+$/.test(part)?Number(part):part.toLowerCase());
  const a=tokenize(left),b=tokenize(right);
  for(let i=0;i<Math.max(a.length,b.length);i++) {
    if(a[i]===undefined) return -1;
    if(b[i]===undefined) return 1;
    if(a[i]===b[i]) continue;
    if(typeof a[i]===typeof b[i]) return a[i]<b[i]?-1:1;
    return typeof a[i]==='number'?-1:1;
  }
  return 0;
}

export async function importOneNotePackage(bytes,name='OneNote') {
  const files=bytes[0]===77 && bytes[1]===83 && bytes[2]===67 && bytes[3]===70
    ? await cabinetSections(bytes) : await unzip(bytes,{select:path=>/[.]one$/i.test(path)});
  const sections=[...files].sort(([a],[b])=>packageOrder(a,b));
  if(!sections.length) throw Error('OneNote 笔记本包中没有 .one 分区');
  const pages=[],metadata={sourceFormat:'onenote',sections:[],warnings:[],sourceObjectAudit:[],
    nativeSource:{format:'onenote',kind:'package',sections:[]}};
  if(sections.length>1) metadata.warnings.push('OneNote 笔记本包的分区顺序按包内路径自然排序，未读取 OneNote 目录页的自定义顺序');
  for(const [path,section] of sections) {
    const offset=pages.length;
    let model;
    try { model=importOneNote(section,name); }
    catch(error) {
      const failure=Error('OneNote 分区 '+path+' 无法读取：'+error.message,{cause:error});
      if(error.objectIssue) failure.objectIssue={...error.objectIssue,page:offset+error.objectIssue.page,
        section:path,sectionPage:error.objectIssue.page};
      throw failure;
    }
    if(offset+model.pages.length>3000) throw Error('OneNote 笔记本包超过 3000 页');
    metadata.sections.push({path,firstPage:offset+1,pages:model.pages.length});
    metadata.nativeSource.sections.push({path,bytes:new Uint8Array(section),firstPage:offset+1,pages:model.pages.length});
    for(const page of model.pages) {
      pages.push(page);
      for(const file of page.embeddedFiles??[]) file.page=pages.length;
    }
    for(const warning of model.warnings) metadata.warnings.push(warning.replace(/^第 (\d+) 页/,(_,n)=>'第 '+(+n+offset)+' 页'));
    for(const key of ['recordings','attachments','omittedAttachments']) {
      for(const item of model[key]??[]) (metadata[key]??=[]).push({...item,page:item.page==null?item.page:item.page+offset});
    }
    for(const item of model.sourceObjectAudit??[]) metadata.sourceObjectAudit.push({...item,page:item.page+offset});
  }
  return {...documentModel(name,pages),...metadata};
}
