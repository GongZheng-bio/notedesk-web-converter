import {starPrimitive} from './starnote-geometry.js';
import {tapePaths} from './starnote-ink.js';
import {applyAppearance} from './appearance.js';
import {nativePaths} from './freenotes.js';
import {frame, readRtf, writeRtf} from './objects.js';
import {richTextLineBreaksChange} from './text-render.js';
import {concat as join, crc32, jsonBytes, zipCompact} from './archive.js';
import {readPdfInkWidths,writePdfInkWidths} from './pdf-ink-widths.js';
import {empty, field as f, floats, real, packet, records, uuid, Wire} from './wire.js';
import {freeNotesInkIndexPath,hasFreeNotesStandardWidth,restoreFreeNotesStandardWidths,objectFailure,displayPaths, documentModel, sheet, stroke, hexColor, partitionNative,paintBounds,paintBoundsIndex} from './model.js';
import {isPdf, makePdf, pageSize, readPdf} from './pdf.js';

const triples = 'vA(v)A(u)A(u)A(v)A(v)A(u)A(u)A(u)A(u)A(v)';
const enc = new TextEncoder(), dec = new TextDecoder();
const adjacent = (id, delta) => {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw Error('Goodnotes 页面 ID 无效');
  const hex = BigInt.asUintN(128, BigInt('0x'+id.replaceAll('-',''))+BigInt(delta)).toString(16).padStart(32,'0');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-').toUpperCase();
};
const little = (bytes, offset, width) => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return width === 2 ? v.getUint16(offset,true) : v.getUint32(offset,true);
};
const scalar = (value, width, float = false) => {
  const out = new Uint8Array(width), v = new DataView(out.buffer);
  if (float) v.setFloat32(0,value,true);
  else if (width === 2) v.setUint16(0,value,true);
  else v.setUint32(0,value,true);
  return out;
};
function decompress(data) {
  const invalid = () => Error('Goodnotes 笔迹压缩数据无效');
  let at=0, size=0;
  const blocks=[];
  while (at+4 <= data.length) {
    const tag=dec.decode(data.subarray(at,at+4));
    at+=4;
    if (tag==='bv4$' && at===data.length) break;
    if (!['bv41','bv4-'].includes(tag) || at+8>data.length) throw invalid();
    const length=little(data,at,4);
    at+=4;
    const packed=tag==='bv41' ? little(data,at,4) : length;
    if (tag==='bv41') at+=4;
    size+=length;
    if (!length || size>32*1024**2 || at+packed>data.length) throw invalid();
    blocks.push({tag,start:at,end:at+packed,limit:size});
    at+=packed;
  }
  if (dec.decode(data.subarray(at-4,at))!=='bv4$' || at!==data.length) throw invalid();
  const output = new Uint8Array(size);
  let pos=0;
  for (const {tag,start,end,limit} of blocks) {
    at=start;
    if (tag==='bv4-') { output.set(data.subarray(start,end),pos); pos=limit; continue; }
    const length = n => {
      if (n!==15) return n;
      let next;
      do { if (at>=end) throw invalid(); next=data[at++]; n+=next; } while (next===255);
      return n;
    };
    while (at<end) {
      const token=data[at++], literal=length(token>>4);
      if (at+literal>end || pos+literal>limit) throw invalid();
      output.set(data.subarray(at,at+literal),pos);
      pos+=literal; at+=literal;
      if (at===end) break;
      if (at+2>end) throw invalid();
      const distance=little(data,at,2); at+=2;
      const count=length(token&15)+4;
      if (!distance || distance>pos || pos+count>limit) throw invalid();
      for (let i=0;i<count;i++) {output[pos]=output[pos-distance]; pos++;}
    }
    if (pos!==limit) throw invalid();
  }
  if (!size) throw invalid();
  return output;
}

// Snapped outlines and their separate fill objects share the same geometry.
function geometryPoints(shape) {
  const key=[1,2,3,4].find(k=>shape.data(k).length);
  if (!key) return [];
  const g=shape.sub(key), xy=p=>[p.num(1),p.num(2)];
  if (key===1) return g.all(1).map(raw=>xy(new Wire(raw)));
  const [cx,cy]=xy(g.sub(1)), [w,h]=xy(g.sub(2));
  if (key===2) {
    const [ex,ey]=xy(g.sub(3));
    return Array.from({length:33},(_,i)=>{
      const t=i/32, u=1-t;
      return [cx*u*u+2*w*t*u+ex*t*t,cy*u*u+2*h*t*u+ey*t*t];
    });
  }
  const angle=g.num(3), c=Math.cos(angle), s=Math.sin(angle);
  const rotate=(x,y)=>[cx+x*c-y*s,cy+x*s+y*c];
  if (key===3) return [[-1,-1],[1,-1],[1,1],[-1,1],[-1,-1]].map(([x,y])=>rotate(x*w/2,y*h/2));
  return Array.from({length:65},(_,i)=>rotate(w*Math.cos(i*Math.PI/32),h*Math.sin(i*Math.PI/32)));
}

function decodeInk(object, origin) {
  const packed=object.data(2);
  const isTape=object.all(20).some(bytes=>new Wire(bytes).all(1).length>0);
  const data=decompress(packed);
  if (data.length<9 || dec.decode(data.subarray(0,4))!=='tpl\0' || little(data,4,4)!==data.length) {
    throw Error('Goodnotes 笔迹压缩数据无效');
  }
  const stop=data.indexOf(0,8);
  if (stop<0) throw Error('Goodnotes 笔迹缺少格式描述');
  const format=dec.decode(data.subarray(8,stop));
  let index=stop+3;
  const view=new DataView(data.buffer);
  const float=() => {const n=view.getFloat32(index,true); index+=4; return n;};
  const fixed=format.startsWith('vu'), width=fixed?float():null;
  const pencilSamples=fixed && format.includes('A(S(uuuuu))A(S(uuuuuuuuuuu))');
  const block = unit => {
    const count=view.getUint32(index,true); index+=4;
    const end=index+count*unit, start=index;
    if (end>data.length) throw Error('Goodnotes 笔迹坐标截断');
    index=end;
    return {at:start,end};
  };
  const point=(r,w) => {
    const size=w===null?12:8;
    if (r.at+size>r.end) throw Error('Goodnotes 笔迹坐标截断');
    const p=[view.getFloat32(r.at,true),view.getFloat32(r.at+4,true),w??view.getFloat32(r.at+8,true)];
    r.at+=size;
    return p;
  };
  const cmd=block(2), paths=[], pencilControls=[];
  let samples=[];
  function moveTo(p) {
    if (samples.length) paths.push(samples);
    samples=[p];
  }
  const curve=(mid,end) => {
    const a=samples.at(-1);
    if (!a) throw Error('Goodnotes 笔迹缺少起点');
    if (mid.some((v,i)=>Math.abs(v-(a[i]+end[i])/2)>0.0001)) {
      for (const t of [0.25,0.5,0.75]) samples.push(a.map((v,i)=>(1-t)**2*v+2*t*(1-t)*mid[i]+t*t*end[i]));
    }
    samples.push(end);
  };
  if (pencilSamples) {
    const starts = block(20), controls = block(44);
    const pencilPoint = at => {
      const pressure=view.getFloat32(at+16,true);
      if (!Number.isFinite(pressure) || pressure<0) throw Error('Goodnotes 铅笔压感无效');
      const point=[view.getFloat32(at,true),view.getFloat32(at+4,true),width*pressure];
      pencilControls.push(point);
      return point;
    };
    while (cmd.at < cmd.end) {
      const op = view.getUint16(cmd.at, true);
      cmd.at += 2;
      if (op === 0 && starts.at + 20 <= starts.end) {
        moveTo(pencilPoint(starts.at));
        starts.at += 20;
      } else if (op === 1 && controls.at + 44 <= controls.end) {
        const at = controls.at;
        curve(pencilPoint(at+4),pencilPoint(at+24));
        controls.at += 44;
      } else throw Error('Goodnotes 笔迹坐标截断');
    }
    if (starts.at !== starts.end || controls.at !== controls.end) throw Error('Goodnotes 笔迹坐标未完整读取');
  } else if (format.includes('S(uu)') && fixed) {
    const starts=block(8), controls=block(16);
    if (cmd.at===cmd.end) {
      while (starts.at<starts.end) samples.push(point(starts,width));
      while (controls.at<controls.end) curve(point(controls,width),point(controls,width));
    }
    while (cmd.at<cmd.end) {
      const op=view.getUint16(cmd.at,true); cmd.at+=2;
      if (op===0) moveTo(point(starts,width));
      else if (op===1) curve(point(controls,width),point(controls,width));
      else throw Error('Goodnotes 笔刷指令暂未支持');
    }
    if (starts.at!==starts.end || controls.at!==controls.end) throw Error('Goodnotes 笔迹坐标未完整读取');
  } else if (format===triples || format==='vu'+triples.slice(1)) {
    const starts=block(4), controls=block(4);
    if (cmd.at===cmd.end) for (const r of [starts,controls]) while (r.at<r.end) samples.push(point(r,null));
    while (cmd.at<cmd.end) {
      const op=view.getUint16(cmd.at,true); cmd.at+=2;
      const w=fixed&&op<2?width:null;
      if (op===0 || op===2) moveTo(point(starts,w));
      else if (op===1) curve(point(controls,w),point(controls,w));
      else if (op===3) {
        // The two diameters follow both coordinate pairs in a dashed curve.
        const a=point(controls,0), b=point(controls,0);
        [a[2],b[2]]=point(controls,0);
        curve(a,b);
      } else if (op===4) {
        moveTo(point(starts,null));
        starts.at+=4; // extra brush parameter
      } else if (op===5) {
        curve(point(controls,null),point(controls,null));
        controls.at+=12; // three brush parameters, not another sample
      } else throw Error('Goodnotes 笔刷指令暂未支持');
    }
    if (starts.at!==starts.end || controls.at!==controls.end) throw Error('Goodnotes 笔迹坐标未完整读取');
  } else throw Error('Goodnotes 笔刷类型暂未支持');
  if (!samples.length && width>0) {
    for (const [x,y] of geometryPoints(object.sub(9))) samples.push([x,y,width]);
  }
  if (!samples.length && isTape) throw Error('Goodnotes 胶带缺少可读路径');
  if (!samples.length && !object.data(9).length) return [];
  if (!samples.length) throw Error('此 Goodnotes 几何对象暂未支持');
  const rgba=object.sub(4), offset=object.sub(6);
  const color=[1,2,3].reduce((n,k)=>n*256+Math.round(Math.max(0,Math.min(1,rgba.num(k)))*255),0);
  const dx = offset.num(1) + origin[0], dy = offset.num(2) + origin[1];
  paths.push(samples);
  const geometry=object.sub(9);
  const straight=geometry.fields.has(1) || geometry.fields.has(3);

  return paths.map(path=>{
    // Some native pencil paths store zero at every sample and use the nominal width.
    const noPressure=pencilSamples && path.every(p=>p[2]===0);
    const diameters=path.map(p=>noPressure ? width : p[2]*(!fixed && [1,5].includes(object.num(3)) ? 2 : 1));
    const ink = stroke(path.map(([x,y])=>[x+dx,y+dy]),diameters,hexColor(color),Math.max(0,Math.min(1,rgba.num(4,1))),object.num(5) === 1);
    ink.goodnotesBrushCode=object.num(3);
    if (straight && paths.length===1 && fixed && !pencilSamples) {
      const vertices=geometryPoints(geometry);
      if(vertices.length>=2 && vertices.length<=100000) {
        ink.points=vertices.map(([x,y])=>[x+dx,y+dy]);
        ink.widthFactors=vertices.map(()=>1);
        ink.goodnotesStraight=true;
      }
    }
    if (ink.blend && ink.opacity < 0.99) ink.behindContent = true;
    if (isTape) {
      ink.brush='tape';
      const tapeKeys=[2,3,4,5,6,9,20];
      const validFields=tapeKeys.every(key=>(object.fields.get(key)??[]).every(value=>
        [3,5].includes(key) ? Number.isSafeInteger(value) && value>=0 : value instanceof Uint8Array));
      if (packed.length && validFields && paths.length===1 && origin.every(value=>value===0) && object.num(3)!==5) {
        ink.goodnotesTapeFields=tapeKeys.flatMap(key=>(object.fields.get(key)??[]).map(value=>f(key,value)));
      }
    }
    if (!isTape && object.num(3) === 5) {
      ink.brush = 'pencil';
      if (pencilSamples && paths.length===1 && !object.data(9).length) {
        ink.goodnotesPencil={packed,offset:[dx,dy],points:ink.points.map(point=>point.slice()),
          width:ink.width,widthFactors:ink.widthFactors.slice(),
          bounds:paintBounds({points:pencilControls.map(([x,y])=>[x+dx,y+dy]),width:4*Math.max(width,ink.width)})};
      }
    }
    // Preserve the source brush here. Each target maps it independently.
    if (!ink.brush && object.num(3) === 1 && ink.width < 2) ink.brush = 'fine-pen';
    return ink;
  });
}

function goodColor(rgba) {
  const rgb = [1,2,3].reduce((value,key)=>value*256+Math.round(Math.max(0,Math.min(1,rgba.num(key)))*255),0);
  return hexColor(rgb);
}

function roundedPolygon(vertices, radii) {
  const along = (a,b,t) => a.map((x,i)=>x+(b[i]-x)*t);
  return vertices.flatMap((point,i)=>{
    const radius = radii[i];
    if (!radius) return [point];
    const tangent = neighbor => {
      const distance = Math.hypot(point[0]-neighbor[0],point[1]-neighbor[1]);
      return along(point,neighbor,distance ? Math.min(0.5,radius/distance) : 0);
    };
    const start = tangent(vertices[(i+vertices.length-1)%vertices.length]);
    const end = tangent(vertices[(i+1)%vertices.length]);
    return Array.from({length:9},(_,j)=>{
      const t = j/8;
      return along(along(start,point,t),along(point,end,t),t);
    });
  });
}

function decodeTextShape(object, [x,y]) {
  const size = object.sub(21).sub(2), geometry = object.sub(22);
  const width = size.num(1), height = size.num(2);
  if (!(width>0 && height>0) || !geometry.fields.size) return null;
  const rect = frame(x,y,width,height);
  let points, shapeType;
  if (geometry.fields.has(2)) {
    shapeType = 'ellipse';
    points = Array.from({length:48},(_,i)=>{
      const angle = i*Math.PI/24;
      return [x+width*(1+Math.cos(angle))/2,y+height*(1+Math.sin(angle))/2];
    });
  } else if (geometry.fields.has(3)) {
    shapeType = 'polygon';
    const corners = geometry.sub(3).sub(1).all(1).map(raw=>new Wire(raw));
    if (corners.length<3 || corners.length>64) return null;
    points = roundedPolygon(corners.map(corner=>{
      const p = corner.sub(1);
      return [x+width*p.num(1),y+height*p.num(2)];
    }),corners.map(corner=>Math.max(0,corner.num(3))));
  } else if (geometry.fields.has(1)) {
    shapeType = 'polygon';
    const radius = Math.min(width/2,height/2,Math.max(0,geometry.sub(1).num(1)));
    const corners = [[x+width-radius,y+radius],[x+width-radius,y+height-radius],[x+radius,y+height-radius],[x+radius,y+radius]];
    points = corners.flatMap(([cx,cy],i)=>Array.from({length:10},(_,j)=>{
      const angle = (i-1+j/9)*Math.PI/2;
      return [cx+radius*Math.cos(angle),cy+radius*Math.sin(angle)];
    }));
  } else return null;
  const border = object.sub(31), borderColor = border.sub(3).sub(1), fill = object.sub(30).sub(1).sub(1);
  return {kind:'shape',shapeType,rect,points,closed:true,width:border.num(1),
    color:goodColor(borderColor),opacity:borderColor.num(4),fill:goodColor(fill),fillOpacity:fill.num(4)};
}

function outlineSignature(item) {
  return JSON.stringify([item.rect,item.points,item.shapeType,item.closed,item.width,item.color,item.opacity,
    item.fill,item.fillOpacity,item.rotation,item.line,item.blend]);
}

function captionSignature(item) {
  return JSON.stringify(item, (key,value)=>['sourceId','targetObjectId','goodnotesCaption'].includes(key)?undefined:value);
}

function decodeModernText(kind, object, [left,top], shape) {
  const textObject = object.sub(kind === 20 ? 31 : 32);
  const paragraphs = new Wire(decompress(textObject.sub(1).data(2))).all(1);
  const defaultStyle = textObject.sub(5).sub(1);
  const defaultSize = defaultStyle.num(40, 24);
  const measurement = textObject.sub(2);
  const layout = object.sub(21).sub(kind === 20 ? 2 : 3);
  let text = '', offset = 0, base, align;
  const runs = [];
  for (const paragraph of paragraphs) {
    const value = new Wire(paragraph);
    const content = dec.decode(value.data(1));
    if (!content.length) continue;
    const attributes = value.sub(2), rgba = attributes.sub(3).fields.size ? attributes.sub(3) : defaultStyle.sub(3);
    const fontSize = attributes.num(40, defaultSize);
    const weight = attributes.num(60,-404);
    const style = {
      bold:(weight === -404 ? defaultStyle.num(60) : weight) === -30,
      fontSize:fontSize > 0 ? fontSize : Math.max(1, defaultSize),
      fontKey:attributes.text(30) || defaultStyle.text(30) || 'Helvetica',
      color:goodColor(rgba),
      opacity:Math.max(0, Math.min(1, rgba.num(4, 1))),
      italic:attributes.num(50,defaultStyle.num(50)) === 1,
      underline:attributes.num(2,defaultStyle.num(2)) === 1,
      strikethrough:attributes.num(1,defaultStyle.num(1)) === 1,
    };
    const end = offset + Array.from(content).length;
    base ??= style;
    align ??= ({1:'left',2:'center',3:'right',4:'justify'})[value.sub(3).num(4)];
    if (Object.keys(style).some(key => style[key] !== base[key])) runs.push({start:offset, end, ...style});
    text += content;
    offset = end;
  }
  if (!paragraphs.length) throw Error('Goodnotes 文字记录无效');
  if (!base) return null;
  if (kind === 20) {
    const bg = object.sub(30);
    const w = layout.num(1), h = layout.num(2);
    if (w > 0 && h > 0 && bg.fields.size) {
      return {kind:'text',text,rect:frame(left,top,w,h),...base,align:align??'left',
        backgroundColor:goodColor(bg),backgroundOpacity:bg.num(4,1),...(runs.length ? {runs} : {})};
    }
  }
  const [x,y,right,bottom] = shape?.rect ?? [];
  const padding = 8;
  const wrappingWidth = shape ? right-x-2*padding : kind === 21 ? layout.num(2) : layout.num(1);
  const width = shape && wrappingWidth>0 ? wrappingWidth : measurement.num(1) || wrappingWidth || base.fontSize;
  const lineCount = text.split('\n').length;
  const height = measurement.num(2) || lineCount*base.fontSize*1.25;
  const minFreeNotesHeight = lineCount > 1 ? Math.max(height,lineCount*base.fontSize*1.5+4) : height;
  const rect = shape ? frame(x+padding,y+Math.max(0,(bottom-y-height)/2),width,height)
    : frame(left,top,width,height);
  return {kind:'text', text, rect, ...base, minFreeNotesHeight, ...(align ? {align} : {}),
    ...(!shape && wrappingWidth>width ? {goodnotesFloatingText:true} : {}),
    ...(wrappingWidth > 0 ? {wrappingWidth} : {}), ...(runs.length ? {runs} : {})};
}

function connectorAnchor(item, angle) {
  const [x,y,right,bottom] = item.rect;
  const rx = (right-x)/2, ry = (bottom-y)/2;
  const dx = Math.cos(angle), dy = -Math.sin(angle);
  const distance = item.shapeType === 'ellipse'
    ? 1/Math.hypot(dx/rx,dy/ry)
    : Math.min(rx/Math.abs(dx),ry/Math.abs(dy));
  const nx = Math.abs(dx/rx) > Math.abs(dy/ry) ? Math.sign(dx) : 0;
  const ny = nx ? 0 : Math.sign(dy);
  return {point:[x+rx+dx*distance,y+ry+dy*distance],normal:[nx,ny]};
}

function decodeConnector(connector, objects) {
  const elbow = connector.data(21).length>0;
  const link = connector.sub(elbow ? 21 : 20);
  const anchors = [1,3].map(key=>{
    const endpoint = link.sub(key);
    if (endpoint.data(1).length) {
      const p=endpoint.sub(1);
      return {point:[p.num(1),p.num(2)]};
    }
    const end = endpoint.sub(2);
    const object = objects.get(end.sub(1).text(1));
    if (!object) throw Error('Goodnotes 连接对象缺少可定位的端点');
    return connectorAnchor(object,end.num(2));
  });
  const [start,end] = anchors.map(anchor=>anchor.point);
  for (const [i,anchor] of anchors.entries()) if (!anchor.normal) {
    const other=anchors[1-i].point;
    const dx=other[0]-anchor.point[0], dy=other[1]-anchor.point[1];
    const length=Math.hypot(dx,dy)||1;
    anchor.normal=elbow ? (Math.abs(dx)>Math.abs(dy) ? [Math.sign(dx),0] : [0,Math.sign(dy)]) : [dx/length,dy/length];
  }
  let points;
  if (elbow) {
    const middle = link.sub(2);
    if (anchors.every(anchor=>anchor.normal[1])) {
      const y = middle.num(2,(start[1]+end[1])/2);
      points = roundedPolygon([start,[start[0],y],[end[0],y],end],[0,16,16,0]);
    } else {
      const x = middle.num(1,(start[0]+end[0])/2);
      points = roundedPolygon([start,[x,start[1]],[x,end[1]],end],[0,16,16,0]);
    }
  } else {
    const reach = Math.hypot(end[0]-start[0],end[1]-start[1])*0.55;
    const a = start.map((v,i)=>v+anchors[0].normal[i]*reach);
    const b = end.map((v,i)=>v+anchors[1].normal[i]*reach);
    points = Array.from({length:33},(_,i)=>{
      const t = i/32, s = 1-t;
      return start.map((v,k)=>s**3*v+3*s*s*t*a[k]+3*s*t*t*b[k]+t**3*end[k]);
    });
  }
  const style = connector.sub(32), color = style.sub(3).sub(1), width = style.num(1,1);
  if (connector.num(31) === 1) {
    const [nx,ny] = anchors[1].normal;
    for (const sign of [-1,1]) {
      if (sign === 1) points.push(end);
      points.push([end[0]+width*(4*nx+3*ny*sign),end[1]+width*(4*ny-3*nx*sign)]);
    }
  }
  return {kind:'shape',points,width,color:goodColor(color),opacity:color.num(4,1),fillOpacity:0};
}

// Floating objects share the first component of the native placement stamp.
const floatingOrderField={1:5,7:7,8:5,20:7,21:7};

function restoreFloatingOrder(annotations,live) {
  const order=new Map(), used=new Set();
  for (const {targetObjectId:id} of annotations) {
    if (order.has(id)) continue;
    const record=live.get(id);
    const field=floatingOrderField[record?.key];
    if (!field || record.header.text(20)) return false;
    let stamp;
    try { stamp=record.value.sub(field).sub(1); }
    catch { return false; }
    // A first position of zero may be omitted. The second component still
    // distinguishes a real placement stamp from a missing field.
    const position=stamp.num(1,stamp.fields.has(1)?NaN:0);
    if (!Number.isSafeInteger(stamp.num(2,NaN)) || !Number.isSafeInteger(position) || position<0 || used.has(position)) return false;
    used.add(position);
    order.set(id,position);
  }
  annotations.sort((a,b)=>order.get(a.targetObjectId)-order.get(b.targetObjectId));
  return true;
}

export async function importGoodNotes(files, name, {collectObjectFailures=false}={}) {
  // schema.pb is optional. Resolve all components relative to the same notebook.
  const roots = new Set();
  for (const path of files.keys()) {
    if (path.startsWith('__MACOSX/')) continue;
    const match = /^(.*\/)?index\.(?:notes|events)\.pb$/.exec(path);
    if (match) roots.add(match[1] ?? '');
  }
  if (roots.size > 1) throw Error('检测到多个 Goodnotes 笔记目录，请分别导出每本笔记后再转换。');
  const [root = ''] = roots;
  if (!files.has(root+'index.notes.pb') || !files.has(root+'index.events.pb')) {
    throw Error('未找到完整的 Goodnotes 页面索引，请从 Goodnotes 重新导出单本 .goodnotes 文件。');
  }
  const pdfInkWidths=readPdfInkWidths(files,root);
  function read(path) {
    const data=files.get(root+path);
    if (!data) throw Error('Goodnotes 缺少组件 '+path);
    return data;
  }
  const positions=new Map(), templates=new Map(), links=new Map(), paths=new Map(), pdfs=new Map();
  if (files.has(root+'index.attachments.pb')) for (const bytes of records(read('index.attachments.pb'))) {
    const row=new Wire(bytes);
    if (row.text(2).startsWith('attachments/')) paths.set(row.text(1),row.text(2));
  }
  for (const bytes of records(read('index.events.pb'))) {
    const event=new Wire(bytes);
    for (const key of [2,3,54]) for (const raw of event.all(key)) {
      const entry=new Wire(raw), id=entry.text(2).toUpperCase();
      if (key===2) templates.set(id,entry);
      else {
        links.set(id,entry.sub(3).text(1).toUpperCase());
        // Template-only updates omit the position from earlier page events.
        const position=entry.sub(4).text(1);
        if (position) positions.set(id,position);
      }
    }
  }
  const objectIssues=[];
  const pages=[], entries=records(read('index.notes.pb'));
  let flowCount = 0, modernTextCount = 0, approximatedConnectors = 0, separatedShapes = 0;
  const ambiguousImageOrder=[];
  if (!entries.length || entries.length>3000) throw Error('Goodnotes 页数无效');
  const ordered=entries.map(entry=>{
    const row=new Wire(entry), note=row.text(1).toUpperCase();
    let id=adjacent(note,-1);
    if(!links.has(id) && note.endsWith('00')) id=note.slice(0,-2)+'FF';
    return {row,id,position:positions.get(id)};
  });
  // Fractional order keys use byte ordering, including punctuation before digits.
  if(ordered.every(e=>e.position)) ordered.sort((a,b)=>a.position<b.position?-1:a.position>b.position?1:0);
  for (const {row,id} of ordered) {
    const template=templates.get(links.get(id));
    if (!template) throw Error('Goodnotes 缺少页面模板');
    const size=template.sub(8), asset=template.text(4);
    let paper=null;
    if (asset) {
      const resource=paths.get(asset)??'attachments/'+asset;
      try {
        const originalBytes=read(resource);
        if (!pdfs.has(asset)) pdfs.set(asset,await readPdf(originalBytes));
        const pdf=pdfs.get(asset);
        if (pdf.getPageCount()!==1) throw Error('多页 PDF 附件缺少已验证的页面映射');
        paper={pdf,index:0,resource,originalBytes};
      } catch (error) {
        const failure=objectFailure(pages.length+1,'Goodnotes PDF 底图',error.message);
        if (!collectObjectFailures) throw failure;
        objectIssues.push({...failure.objectIssue,alreadyCounted:true});
      }
    }
    const path=row.text(2);
    if (!path.startsWith('notes/')) throw Error('Goodnotes 页面路径无效');
    const objects=records(read(path)), paragraphs=[], annotations=[], textById=new Map(), connectors=[];
    if (objects.length%2) throw Error('Goodnotes 页面对象不完整');
    const live = new Map();
    for (let i=1;i<objects.length;i+=2) {
      const header = new Wire(objects[i-1]);
      if (header.num(3) === 1) continue;
      const object=new Wire(objects[i]), key=[...object.fields.keys()][0];
      const value=object.sub(key);
      const objectId = header.text(1) || value.text(1) || i;
      live.set(objectId, {key,value,header,index:i});
    }
    const visiting = new Set(), origins = new Map();
    function add(id) {
      if (origins.has(id)) return;
      if (visiting.has(id) || visiting.size > 100) throw Error('Goodnotes 对象分组无效');
      visiting.add(id);
      const {key,value,header,index} = live.get(id);
      // Children of a shape are recorded in its local coordinate system.
      const parent = header.text(20);
      if (live.has(parent)) add(parent);
      const [dx,dy] = origins.get(parent) ?? [0,0];
      const modern = key === 20 || key === 21;
      const anchor = modern ? value.sub(20).sub(1) : new Wire();
      const position = [anchor.num(1)+dx,anchor.num(2)+dy];
      origins.set(id,position);
      visiting.delete(id);
      const objectIds = typeof id === 'string' ? {sourceId:id,targetObjectId:id} : {};
      const append = item => annotations.push({...item,...objectIds});
      if ([7,10].includes(key)) {
        const paths=decodeInk(value,position);
        const saved=pdfInkWidths.get(id);
        if (saved && paths.length===1 && !parent && paths[0].kind==='stroke' &&
            crc32(objects[index],crc32(objects[index-1]))===saved.record) {
          const [ink]=paths;
          if (Array.isArray(saved.widths) && saved.widths.length===ink.points.length &&
              saved.widths.every(width=>Number.isFinite(width) && width>=0 && width<100000) &&
              saved.widths.some(width=>width>0)) ink.originalPdfInkWidths=saved.widths;
          if (saved.roundStroke===true) ink.pdfRoundStroke=true;
          if (saved.buttStroke===true) ink.pdfButtStroke=true;
        }
        for (const ink of paths) append(ink);
        return;
      }
      if (modern) {
        const shape = key === 21 ? decodeTextShape(value,position) : null;
        const item = decodeModernText(key, value,position,shape);
        if (shape) {
          if (!parent && value.num(2)===35 && !value.fields.has(4) && !value.fields.has(6)) {
            shape.goodnotesOutline={signature:outlineSignature(shape),fields:[20,21,22,30,31,32].map(key=>value.data(key)),
              ...(item ? {caption:captionSignature(item)} : {})};
            if(item) item.goodnotesCaption=true;
          }
          append(shape);
          textById.set(value.text(1),shape);
          separatedShapes++;
        }
        if (!item) return;
        append(item);
        if (!shape) textById.set(value.text(1),item);
        modernTextCount++;
        return;
      }
      if (key === 22) { connectors.push({value,objectIds}); return; }
      const box=value.sub(2), pos=box.sub(1), dims=box.sub(2);
      const w=dims.num(1), h=dims.num(2);
      const rect=w>0&&h>0 ? frame(pos.num(1)+dx,pos.num(2)+dy,w,h) : frame(50,60+annotations.length*32,Math.max(10,size.num(1)-100),32);
      if (key===9) {
        const points=geometryPoints(value.sub(4)).map(([x,y])=>[x+dx,y+dy]);
        if (points.length<3) throw Error('Goodnotes 填色形状无法解析');
        const fill=value.sub(7);
        const shape={kind:'shape',shapeType:'polygon',points,rect,closed:true,width:0,
          color:goodColor(fill),opacity:0,fill:goodColor(fill),fillOpacity:fill.num(4,1)};
        if (!parent && value.num(18)===24 && [2,3,4,5,6,7].every(key=>
          (value.fields.get(key)??[]).every(field=>field instanceof Uint8Array))) {
          shape.goodnotesFill={signature:outlineSignature(shape),fields:[2,3,4,5,6,7].flatMap(key=>
            value.all(key).map(bytes=>f(key,bytes)))};
        }
        append(shape);
      } else if (key===1) {
        const attachment = [value.text(1000), value.text(4), header.text(4), header.text(7)]
          .filter(Boolean).map(id => paths.get(id) ?? 'attachments/' + id)
          .find(path => files.has(path));
        if (!attachment) throw Error('Goodnotes 图片缺少附件');
        const nativeFrame = value.sub(3), center = nativeFrame.sub(1), dimensions = nativeFrame.sub(2);
        const angle = nativeFrame.num(3);
        const width = dimensions.num(1), height = dimensions.num(2);
        const imageRect = angle && width > 0 && height > 0
          ? frame(center.num(1)+dx-width/2,center.num(2)+dy-height/2,width,height) : rect;
        append({kind:'image',rect:imageRect,bytes:read(attachment),...(angle ? {rotation:angle*180/Math.PI} : {})});
      } else if ([8,11,12].includes(key)) {
        const style=key===11 ? {kind:'text',text:value.text(9),fontSize:Math.min(20,Math.max(1,h/1.25))} : readRtf(value.data(key===8?6:3));
        if (key===12 && !(w>0 && h>0)) {
          // Full-page paragraphs have a sequence position, not a floating box.
          const order=value.sub(13).all(1).flatMap(raw=>{
            const part=new Wire(raw);
            return [part.num(1),part.num(2),part.num(3)];
          });
          const spacing=Number(/\\sl-(\d+)/.exec(value.text(3))?.[1])/20;
          const height=Math.max(style.fontSize*1.2,spacing||32)*style.text.split('\n').length;
          paragraphs.push({style,order,height,objectIds});
          return;
        }
        // Legacy boxes store stroke colour in 7, stroke width in 8 and fill in 9.
        // Older NoteDesk archives used 7 alone for the fill.
        const bordered=key===8 && (value.fields.has(8)||value.fields.has(9));
        const background = key === 8 ? value.sub(bordered?9:7) : new Wire();
        const opacity = background.num(4);
        const matrix = key === 8 ? value.sub(4) : new Wire();
        const rotation = Math.atan2(matrix.num(2),matrix.num(1,1))*180/Math.PI;
        // Field 3 contains RTF for type 12. Only rotated type 8 needs a source box.
        const sourceBox = rotation ? value.sub(3) : new Wire();
        const origin = sourceBox.sub(1), dimensions = sourceBox.sub(2);
        const textRect = rotation && dimensions.num(1)>0 && dimensions.num(2)>0
          ? frame(origin.num(1)+dx,origin.num(2)+dy,dimensions.num(1),dimensions.num(2)) : rect;
        if (bordered) {
          const lineHeight=value.sub(21).num(2);
          if(lineHeight>0 && lineHeight<10000) style.lineHeight=lineHeight;
          const border=value.sub(7), width=value.num(8);
          if(width>0 && border.num(4)>0) {
            const [l,t,r,b]=textRect, cx=(l+r)/2, cy=(t+b)/2, angle=rotation*Math.PI/180;
            const c=Math.cos(angle), sn=Math.sin(angle);
            const points=[[l,t],[r,t],[r,b],[l,b],[l,t]].map(([u,v])=>[cx+c*(u-cx)-sn*(v-cy),cy+sn*(u-cx)+c*(v-cy)]);
            append({kind:'shape',shapeType:'polygon',points,closed:true,width,color:goodColor(border),opacity:border.num(4),fillOpacity:0,goodnotesStraight:true});
          }
        }
        append({...style,rect:textRect,...(rotation ? {rotation} : {}),...(opacity > 0 ? {backgroundColor:goodColor(background),backgroundOpacity:opacity} : {})});
      } else throw Error('此 Goodnotes 笔记含有未知的对象类型 '+key);
    }
    for (const [id,{key}] of live) {
      try { add(id); }
      catch (error) {
        const failure=error.objectIssue ? error : objectFailure(pages.length+1,'Goodnotes 对象 '+key,error.message);
        if (typeof id === 'string') failure.objectIssue.sourceObjectId ??= id;
        if (!collectObjectFailures) throw failure;
        objectIssues.push(failure.objectIssue);
      }
    }
    if (paragraphs.length) {
      paragraphs.sort((a,b)=>{
        for(let i=0;i<Math.min(a.order.length,b.order.length);i++) {
          if(a.order[i]!==b.order[i]) return a.order[i]-b.order[i];
        }
        return a.order.length-b.order.length;
      });
      const width=size.num(1), height=size.num(2);
      const left=Math.min(50,width*0.05);
      // Align the first text baseline with the bottom of its ruled line.
      const top=Math.min(60,height*0.04)+Math.min(height*0.025,Math.max(0,paragraphs[0].height-paragraphs[0].style.fontSize));
      const fit=Math.min(1,(height-2*top)/paragraphs.reduce((sum,p)=>sum+p.height,0));
      let y=top;
      for(const p of paragraphs) {
        const h=p.height*fit;
        if(p.style.text) annotations.push({...p.style,...p.objectIds,positionedLine:!p.style.text.includes('\n'),rect:frame(left,y,width-2*left,h)});
        y+=h;
      }
      flowCount+=paragraphs.length;
    }
    if (annotations.length>1 && annotations.some(a=>a.kind==='image') && !restoreFloatingOrder(annotations,live)) {
      // Legacy layouts can interleave worksheet images with later answers.
      annotations.sort((a,b)=>Number(b.kind==='image')-Number(a.kind==='image'));
      ambiguousImageOrder.push(pages.length+1);
    }
    const decodedConnectors=[];
    for (const {value,objectIds} of connectors) {
      try { decodedConnectors.push({...decodeConnector(value,textById),...objectIds}); }
      catch (error) {
        if (!collectObjectFailures) throw error;
        objectIssues.push({...objectFailure(pages.length+1,'Goodnotes 对象连线',error.message).objectIssue,
          sourceObjectId:objectIds.sourceId});
      }
    }
    annotations.unshift(...decodedConnectors);
    approximatedConnectors += decodedConnectors.length;
    let dimensions=[size.num(1),size.num(2)];
    if (paper) {
      // Only use the PDF's higher precision when it agrees with both float32 template dimensions.
      const precise=pageSize(paper.pdf.getPage(0)).map(value=>value*11/6);
      if (precise.every((value,axis)=>Math.fround(value)===dimensions[axis])) {
        dimensions=precise.map((value,axis)=>Math.abs(value-dimensions[axis])<1e-9 ? dimensions[axis] : value);
      }
    }
    pages.push(sheet(dimensions,paper,annotations));
  }
  const model=documentModel(name,pages);
  model.sourceFormat='goodnotes';
  restoreFreeNotesStandardWidths(pages,files.get(root+freeNotesInkIndexPath));
  if (objectIssues.length) model.objectIssues=objectIssues;
  model.warnings = [];
  if (ambiguousImageOrder.length) model.warnings.push('Goodnotes 第 '+ambiguousImageOrder.join('、')+
    ' 页的对象层级索引不完整或有重复，图片按底层处理，重叠内容可能存在层级差异');
  if (flowCount) model.warnings.push('Goodnotes 全页文字按段落顺序和行距近似排版，换行和位置可能有差异');
  if (modernTextCount) model.warnings.push('Goodnotes 新式文字对象的边距和底色可能有差异');
  if (separatedShapes) model.warnings.push(separatedShapes+' 个 Goodnotes 带文字的形状已拆成形状和文本框');
  if (approximatedConnectors) model.warnings.push(approximatedConnectors + ' 条对象连线已近似绘制');
  return model;
}

function goodNotesStrokePaths(ink,nativeTape) {
  if(nativeTape && ink.tapePattern) {
    // One stroke per reveal target, including the folded rectangular fill.
    const body=ink.tapeRect ? tapePaths({...ink,tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'})[0] : ink;
    return [{...body,goodNotesTape:true}];
  }
  return displayPaths(ink).flatMap(nativePaths).flatMap(tapePaths);
}

// Goodnotes paints variable-width ink from cached outlines, one per
// quadratic segment. Retain the editable centreline in the first three arrays.
function inkOutlines(points) {
  const count=points.length-1;
  const sizes=new Uint16Array(count).fill(5), ops=new Uint16Array(count*5);
  const starts=new Float32Array(count*2), curves=new Float32Array(count*12);
  const caps=new Float32Array(count*10), flags=new Uint16Array(count*2).fill(1);
  for(let i=0;i<count;i++) {
    const [x,y,d]=points[i], [u,v,e]=points[i+1];
    const angle=Math.atan2(v-y,u-x), nx=-Math.sin(angle), ny=Math.cos(angle);
    const r=d, s=e;
    const left=angle+Math.PI/2, right=angle-Math.PI/2;
    ops.set([0,2,3,2,3],5*i);
    starts.set([x+r*nx,y+r*ny],2*i);
    // Each side is a straight cubic, followed by a semicircle at the tip.
    for(let k=1;k<=3;k++) {
      const t=k/3, a=r+(s-r)*t, b=s+(r-s)*t;
      curves.set([x+(u-x)*t+nx*a,y+(v-y)*t+ny*a],12*i+2*(k-1));
      curves.set([u+(x-u)*t-nx*b,v+(y-v)*t-ny*b],12*i+6+2*(k-1));
    }
    caps.set([u,v,s,left,right,x,y,r,right,left],10*i);
  }
  return join([sizes,ops,starts,new Float32Array(0),curves,caps,flags].flatMap(array=>
    [scalar(array.length,4),new Uint8Array(array.buffer)]));
}

function encodeInkPath(ink,pencil,fixed,p) {
  // Fixed ink stores a diameter. Fine-pen centreline triples store radii.
  const samples = pencil ? p.map(([x,y,d])=>[x,y,Math.PI/6,Math.PI/3,d/ink.width]) : fixed ? p.map(([x,y])=>[x,y]) : p.map(([x,y,d])=>[x,y,d/2]);
  if (samples.length===1) {
    const [x,y,...diameter] = samples[0];
    samples.push([x+0.001,y,...diameter]);
  }
  // Write the command stream and quadratic controls in one buffer. A long
  // stroke otherwise allocates several small typed arrays per coordinate.
  const count=samples.length-1, stride=samples[0].length;
  const stream=new Uint8Array(12+2*samples.length+4*(stride*(1+2*count)+(pencil?count:0)));
  const view=new DataView(stream.buffer);
  let at=0;
  function uint(n){view.setUint32(at,n,true);at+=4;}
  function float(n){view.setFloat32(at,n,true);at+=4;}
  uint(samples.length);
  for(let j=0;j<samples.length;j++,at+=2) view.setUint16(at,j?1:0,true);
  // Fixed paths count points and segments, variable paths count scalars.
  uint(fixed?1:3);
  for(const v of samples[0]) float(v);
  uint(fixed?count:6*count);
  for(let j=1;j<samples.length;j++){
    const end=samples[j], start=samples[j-1];
    if(pencil) uint(0);
    for(let k=0;k<stride;k++) float((end[k]+start[k])/2);
    for(let k=0;k<stride;k++) float(end[k]);
  }
  const body = pencil ? join([
    enc.encode('vuA(v)A(S(uuuuu))A(S(uuuuuuuuuuu))A(S(uu))A(v)A(S(uu))A(S(uuuu))A(u)\0'),
    scalar(1,2),scalar(ink.width,4,true),stream,new Uint8Array(20)
  ]) : fixed ? join([
    enc.encode('vuA(v)A(S(uu))A(S(uuuu))vA(f)\0'),scalar(2,2),scalar(p[0][2],4,true),
    stream,scalar(1,2),scalar(0,4)
  ]) : join([enc.encode(triples+'\0'),scalar(2,2),stream,inkOutlines(samples)]);
  const full=join([enc.encode('tpl\0'),scalar(body.length+8,4),body]);
  const fragments=[];
  for (let n=0;n<full.length;n+=32768) {
    const part=full.subarray(n,n+32768);
    fragments.push(enc.encode('bv4-'),scalar(part.length,4),part);
  }
  fragments.push(enc.encode('bv4$'));
  return join(fragments);
}

function encodeInk(ink, author, i, id, sourceFormat, pathPlans, sourceInk) {
  const version=join([f(1,2),f(2,i+1)]);
  if (ink.goodNotesTapeReuse) {
    const head=join([f(1,id),f(2,version),f(8,author),f(9,i+10),f(16,24)]);
    const obj=join([f(1,id),...ink.goodnotesTapeFields,f(7,f(1,join([f(1,i+9),f(2,i+1)]))),f(15,version),f(21,24)]);
    return {record:join([packet(head),packet(f(7,obj))]),kind:'tape',brushCode:ink.goodnotesBrushCode,
      blendEncoded:!!ink.blend,nativeBrushReused:true};
  }
  // Goodnotes pencil paths can retain their native angles and quadratic controls.
  const pencil=ink.brush==='pencil' && !ink.goodNotesTape;
  const original=ink.goodnotesPencil;
  const reuse=pencil && original && original.width===ink.width && original.points.length===ink.points.length &&
    ink.points.every(([x,y],n)=>x===original.points[n][0] && y===original.points[n][1] &&
      (ink.widthFactors?.[n]??1)===original.widthFactors[n]);
  const p=reuse ? null : ink.points.map(([x,y],n)=>[x,y,ink.width*(ink.widthFactors?.[n]??1)]);
  const fixed=pencil || !ink.goodNotesTape && p.every(point=>point[2]===p[0][2]);
  const packed=reuse ? original.packed : encodeInkPath(ink,pencil,fixed,p);
  const tape=Boolean(ink.tapePattern);
  const convertedPath=sourceInk.kind==='shape' || sourceInk.points!==ink.points ||
    ['dashed','dotted'].includes(sourceInk.line);
  if (!ink.goodNotesTape && p && (tape || convertedPath || p.length===1)) {
    const samples=new Float64Array(Math.max(2,p.length)*3);
    p.forEach((point,index)=>samples.set(point,index*3));
    if (p.length===1) samples.set([p[0][0]+0.001,p[0][1],p[0][2]],3);
    pathPlans.set(id,{samples,color:ink.color,opacity:ink.opacity,tape});
  }
  const offset=reuse ? floats(...original.offset) : empty;
  const nativePen=sourceFormat==='goodnotes' && ink.goodnotesBrushCode===1 && !ink.goodNotesTape && fixed && !ink.brush;
  const tool=pencil ? 5 : nativePen || ink.brush==='fine-pen' || !fixed ? 1 : 0;
  const preserveBlend=sourceFormat==='hinote' || sourceFormat==='starnote';
  const blend=!!ink.blend||!preserveBlend&&ink.opacity<0.99;
  const rgb=ink.color.slice(1).match(/../g).map(hex=>parseInt(hex,16)/255);
  const head=join([f(1,id),f(2,version),f(8,author),f(9,i+10),f(16,24)]);
  const obj=join([f(1,id),f(2,packed),tool?f(3,tool):empty,f(4,floats(...rgb,ink.opacity)),blend?f(5,1):empty,f(6,offset),f(7,f(1,join([f(1,i+9),f(2,i+1)]))),f(9,empty),f(15,version),ink.goodNotesTape?f(20,f(1,empty)):empty,f(21,24)]);
  return {record:join([packet(head),packet(f(7,obj))]),kind:ink.goodNotesTape?'tape':'stroke',
    brushCode:tool,blendEncoded:blend,pencilPathReused:!!reuse};
}

const starBrushNames = new Map([[2,'ballpoint'],[5,'starnote-brush-5'],[15,'highlighter'],
  [47,'broad-nib'],[49,'starnote-brush-49']]);

function goodNotesBrushChange(source, trace, format) {
  const targets=trace.targetObjects.filter(target=>target.brushCode!==undefined);
  if (source.kind!=='stroke' || !targets.length) return null;
  const from=source.tapePattern ? 'tape' : source.airbrush ? 'airbrush' : source.brush ??
    (format==='starnote' ? starBrushNames.get(source.sourceType) : undefined) ??
    (source.goodnotesBrushCode ? 'brush-'+source.goodnotesBrushCode : undefined) ??
    (source.blend ? 'highlighter' : 'standard-ink');
  const names=new Set(), reasons=new Set();
  for (const target of targets) {
    const to=target.kind==='tape' ? 'tape' : target.brushCode===5 ? 'pencil' :
      target.blendEncoded ? 'blended-ink' : target.brushCode===1 ? 'brush-1' : 'standard-ink';
    names.add(to);
    if (from==='pencil' && to==='pencil') {
      if (!target.pencilPathReused) reasons.add('Goodnotes 铅笔使用默认笔尖角度');
    } else if (from==='tape' && to==='tape') {
      if (!target.nativeBrushReused) reasons.add('使用 Goodnotes 原生胶布纹理');
    } else if (from==='highlighter' && target.blendEncoded && format!=='goodnotes') {
      reasons.add('使用 Goodnotes 混合笔迹，笔尖和叠色待对照');
    } else if (!(from===to || from==='ballpoint' && to==='standard-ink' ||
        from==='fine-pen' && to==='brush-1' || from==='highlighter' && to==='blended-ink' ||
        source.goodnotesBrushCode===target.brushCode && !!source.blend===target.blendEncoded)) {
      reasons.add('使用 Goodnotes 近似笔刷');
    }
    if (target.blendEncoded!==!!source.blend && from!=='highlighter' && from!=='tape') {
      reasons.add('混合标记与源模型不同');
    }
    if (source.goodnotesBrushCode!==undefined && target.brushCode!==source.goodnotesBrushCode) {
      reasons.add('Goodnotes 笔刷编码与源档案不同');
    }
  }
  if (!reasons.size) return null;
  return {page:trace.page,sourcePage:trace.sourcePage,object:trace.modelObject,
    sourceObjectId:source.sourceId,from,to:[...names].join(', '),
    ...(source.goodnotesBrushCode===undefined ? {} : {sourceBrushCode:source.goodnotesBrushCode}),
    reason:[...reasons].join('，')};
}

// Schema 35 drawing objects have a normalized outline and an editable
// empty caption.
function encodeNativeOutline(ink,author,index,id,primitive=ink.oneNoteNativePolygon && ink.kind==='shape'
    ? {kind:'polygon',geometry:{points:ink.points},bounds:ink.points}
    : starPrimitive(ink,p=>p)) {
  if(!primitive || primitive.kind==='line') return;
  const {kind,geometry,bounds}=primitive;
  const [x,y]=[0,1].map(i=>Math.min(...bounds.map(p=>p[i])));
  const w=Math.max(...bounds.map(p=>p[0]))-x,h=Math.max(...bounds.map(p=>p[1]))-y;
  if(!(w>0 && h>0)) return;
  let outline;
  if(kind==='circle'||kind==='ellipse'){
    const [a,b]=geometry.rotatedRect.corners;
    if(kind!=='circle' && Math.min(Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1]))>1e-5) return;
    outline=f(2,empty);
  } else {
    const vertices=geometry.points.map(([u,v])=>f(1,join([f(1,floats((u-x)/w,(v-y)/h)),f(2,1)])));
    outline=f(3,f(1,join([...vertices,f(2,1)])));
  }
  const version=join([f(1,2),f(2,index+1)]);
  const header=join([f(1,id),f(2,version),f(8,author),f(9,index+10),f(14,5381),f(16,35)]);
  const anchor=join([f(1,floats(x,y)),f(3,1,5)]);
  const rgba=(color,opacity)=>floats(...color.slice(1).match(/../g).map(hex=>parseInt(hex,16)/255),opacity);
  const border=join([f(1,ink.width,5),f(2,f(1,empty)),f(3,f(1,rgba(ink.color,ink.opacity)))]);
  // Goodnotes grows small outlines to fit even an empty text caption.
  const captionSize=Math.min(16,Math.max(1,(h-16)/1.25));
  const font=join([f(3,floats(0,0,0,1)),f(30,'Helvetica Neue'),f(40,captionSize,5)]);
  const align=join([f(1,f(1,empty)),f(2,empty),f(4,2)]);
  const paragraph=f(1,join([f(2,font),f(3,align)]));
  const raw=join([enc.encode('bv4-'),scalar(paragraph.length,4),paragraph,enc.encode('bv4$')]);
  const caption=join([f(1,join([f(2,raw),f(3,crypto.getRandomValues(new Uint8Array(8))),f(4,1)])),
    f(2,floats(Math.max(1,w-16),Math.ceil(captionSize*1.1875))),f(5,join([f(1,font),f(2,align)]))]);
  const shape=join([f(1,id),f(2,35),f(3,version),f(7,f(1,join([f(1,index+9),f(2,index+1)]))),
    f(20,anchor),f(21,f(2,floats(w,h,Infinity))),f(22,outline),
    f(30,f(1,f(1,rgba(ink.fill??'#ffffff',ink.fillOpacity??0)))),f(31,border),f(32,caption)]);
  return join([packet(header),packet(f(21,shape))]);
}

function encodeText(item, author, index, id) {
  const version=join([f(1,2),f(2,index+1)]);
  const head=join([f(1,id),f(2,version),f(8,author),f(9,index+10),f(16,24)]);
  const [x,y,right,bottom]=item.rect;
  const box=join([f(1,floats(x,y)),f(2,floats(right-x,bottom-y))]);
  const angle=(item.rotation??0)*Math.PI/180, cos=Math.cos(angle), sin=Math.sin(angle);
  const cx=(x+right)/2, cy=(y+bottom)/2;
  const w=Math.abs(cos)*(right-x)+Math.abs(sin)*(bottom-y);
  const h=Math.abs(sin)*(right-x)+Math.abs(cos)*(bottom-y);
  const bounds=angle ? join([f(1,floats(cx-w/2,cy-h/2)),f(2,floats(w,h))]) : box;
  const matrix=floats(cos,sin,-sin,cos,cx-cos*cx+sin*cy,cy-sin*cx-cos*cy);
  const rtf = writeRtf(item);
  const stamp=f(1,join([f(1,index+9),f(2,index+1)]));
  const background = item.backgroundColor
    ? [...item.backgroundColor.slice(1).match(/../g).map(value=>parseInt(value,16)/255),item.backgroundOpacity??1]
    : [1,1,1,0];
  const text=join([f(1,id),f(2,bounds),f(3,box),f(4,matrix),f(5,stamp),f(6,rtf),f(7,floats(...background)),f(15,version),f(21,empty),f(27,24)]);
  return join([packet(head),packet(f(8,text))]);
}

function encodeImage(item, attachment, author, index, id) {
  const version = join([f(1,2),f(2,index+1)]);
  const [x,y,right,bottom] = item.rect;
  const w = right-x, h = bottom-y;
  const size = f(2,floats(w,h));
  const cx = x+w/2, cy = y+h/2;
  const angle = (item.rotation ?? 0)*Math.PI/180;
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  const boundsWidth = cos*w+sin*h, boundsHeight = sin*w+cos*h;
  const frame = join([f(1,floats(cx-boundsWidth/2,cy-boundsHeight/2)),f(2,floats(boundsWidth,boundsHeight))]);
  const centered = join([f(1,floats(cx,cy)),size,...(angle ? [f(3,angle,5)] : [])]);
  const stamp = f(1,join([f(1,index+9),f(2,index+1)]));
  const head = join([f(1,id),f(2,version),f(4,attachment),f(8,author),f(9,index+10),f(16,24)]);
  const image = join([f(1,id),f(2,frame),f(3,centered),f(4,attachment),f(5,stamp),f(15,version),f(18,24)]);
  return join([packet(head),packet(f(1,image))]);
}

const freeNotesFontAliases = new Map([
  ['墨韵书法体','slideyouran-Regular'],
  ['素写手书体','pingfangshangshangqian'],
  ['YRDZST-Regular','YRDZST-Regular'],
]);

function fitGlyph(item, context, fontKey) {
  const [left,top,right,bottom] = item.glyphBounds;
  const width = right-left, height = bottom-top;
  if (context) context.font = '100px '+JSON.stringify(fontKey)+', sans-serif';
  const metrics = context?.measureText(item.text);
  const punctuation = /^\p{P}+$/u.test(item.text);
  const glyphWidth = (metrics?.actualBoundingBoxLeft??0)+(metrics?.actualBoundingBoxRight??(punctuation?77:92));
  const glyphAscent = metrics?.actualBoundingBoxAscent??(punctuation?6:82);
  const glyphHeight = glyphAscent+(metrics?.actualBoundingBoxDescent??(punctuation?7:10));
  if (!(glyphWidth>0 && glyphHeight>0)) return {...item,fontKey};
  const size = Math.max(1,Math.floor(2*Math.min(item.fontSize,100*width/glyphWidth,100*height/glyphHeight))/2);
  const ratio = size/100;
  const ascent = metrics?.fontBoundingBoxAscent??106;
  const descent = metrics?.fontBoundingBoxDescent??34;
  const x = left+(metrics?.actualBoundingBoxLeft??-4)*ratio+(width-glyphWidth*ratio)/2;
  const y = top-(ascent-glyphAscent)*ratio+(height-glyphHeight*ratio)/2;
  return {...item,fontKey,fontSize:size,rect:frame(x,y,Math.max(width,(metrics?.width??100)*ratio)+4,(ascent+descent)*ratio+4)};
}

function largeOpaquePng(bytes) {
  if (bytes.length < 2 * 1024 ** 2) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return false;
  if (![0, 2].includes(bytes[25])) return false;
  const width = view.getUint32(16), height = view.getUint32(20);
  if (!width || !height || width > 8192 || height > 8192 || width * height > 24_000_000) return false;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const type = view.getUint32(offset + 4);
    if (type === 0x74524e53 || type === 0x6163544c) return false; // tRNS, acTL
    offset += 12 + view.getUint32(offset);
    if (offset > bytes.length) return false;
    if (type === 0x49454e44) return offset === bytes.length;
  }
  return false;
}

async function photoAsJpeg(bytes) {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return bytes;
  let photo;
  try {
    photo = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
    const canvas = new OffscreenCanvas(photo.width, photo.height);
    const context = canvas.getContext('2d', {alpha:false});
    if (!context) return bytes;
    context.drawImage(photo, 0, 0);
    const jpeg = await canvas.convertToBlob({type:'image/jpeg', quality:0.94});
    if (jpeg.type === 'image/jpeg' && jpeg.size > 0 && jpeg.size < bytes.length) {
      return new Uint8Array(await jpeg.arrayBuffer());
    }
  } catch {
    // Keep the original attachment when this browser cannot re-encode it.
  } finally {
    photo?.close();
  }
  return bytes;
}

export function goodNotesTextReflows(item,context) {
  if (item.sourceType!==16 || !item.text || item.starFixedText || !context) return false;
  const [left,top,right,bottom]=item.rect;
  const width=right-left, height=bottom-top;
  const encoded=readRtf(enc.encode(writeRtf(item)));
  return richTextLineBreaksChange(context,item,encoded,width,height,Math.fround(width),Math.fround(height));
}

export async function exportGoodNotes(model, {nativeGeometry=model.sourceFormat==='starnote',nativeTape=false, reuseSourceTape=false, compressPhotos = false, appearanceFiles = []} = {}) {
  const starNoteSource=model.sourceFormat==='starnote';
  const filledStarPolygons=new WeakMap();
  const starTapeShapes=new WeakMap();
  const doc=uuid(), author=Date.now(), now=Date.now(), files=[], notes=[], assets=[], events=[];
  const pathPlans=new Map();
  const freeNotesInkIds=[];
  const pdfInkWidths=writePdfInkWidths((path,bytes)=>files.push([path,bytes]));
  const stamp=()=>join([real(10,now),f(11,uuid())]);
  const version=f(2,join([f(1,1),f(2,1)]));
  const ver=value=>join([f(1,value),version]);
  const owner=join([f(13,author),f(14,now),f(15,24)]);
  const event=(id,key,obj)=>events.push(packet(join([f(1,id),f(key,obj)])));
  const index=(id,path)=>packet(join([f(1,id),f(2,path)]));
  let nativeShapes=0;
  let nativeImages = 0, compressedPhotos = 0, retainedPhotos = 0;
  // Share a random document-local prefix so repeated IDs compress well.
  const objectPrefix=uuid().slice(0,-8);
  let sequence=0;
  const nextId=()=>objectPrefix+(++sequence).toString(16).toUpperCase().padStart(8,'0');
  const pairedCaptions=new WeakMap(), pairedOutlines=new WeakSet();
  const reusableOutline=item=>model.sourceFormat==='goodnotes' && item.kind==='shape' &&
    item.goodnotesOutline?.signature===outlineSignature(item) &&
    (!item.goodnotesOutline.caption || pairedCaptions.has(item));
  const reusableFill=item=>model.sourceFormat==='goodnotes' && item.kind==='shape' &&
    item.goodnotesFill?.signature===outlineSignature(item);
  const oneNoteOutline=item=>model.sourceFormat==='onenote' && item.oneNoteNativePolygon && item.kind==='shape' &&
    item.closed && item.opacity===1 && item.width>0 && !item.fillOpacity;
  function encodeObject(item, indexOnPage, bytes, targetObjectId, sourceItem) {
    const tapeShape=starTapeShapes.get(item);
    if (tapeShape) {
      const {points}=tapeShape;
      const record=encodeNativeOutline(tapeShape,author,indexOnPage,targetObjectId,
        {kind:'rectangle',geometry:{points},bounds:points});
      nativeShapes++;
      return {record,kind:'shape',rectangularTapeShape:true};
    }
    if (filledStarPolygons.has(item)) {
      const record=encodeNativeOutline(item,author,indexOnPage,targetObjectId,filledStarPolygons.get(item));
      nativeShapes++;
      return {record,kind:'shape'};
    }
    if (reusableFill(item)) {
      const version=join([f(1,2),f(2,indexOnPage+1)]);
      const header=join([f(1,targetObjectId),f(2,version),f(8,author),f(9,indexOnPage+10),f(16,24)]);
      const shape=join([f(1,targetObjectId),...item.goodnotesFill.fields,f(15,version),f(18,24)]);
      nativeShapes++;
      return {record:join([packet(header),packet(f(9,shape))]),kind:'shape',nativeFillReused:true};
    }
    if (oneNoteOutline(item)) {
      const record=encodeNativeOutline(item,author,indexOnPage,targetObjectId);
      if (!record) throw Error('OneNote 图形尺寸无法写入 Goodnotes');
      nativeShapes++;
      return {record,kind:'shape'};
    }
    if (reusableOutline(item)) {
      const version=join([f(1,2),f(2,indexOnPage+1)]);
      const header=join([f(1,targetObjectId),f(2,version),f(8,author),f(9,indexOnPage+10),f(14,5381),f(16,35)]);
      const shape=join([f(1,targetObjectId),f(2,35),f(3,version),
        f(7,f(1,join([f(1,indexOnPage+9),f(2,indexOnPage+1)]))),
        ...[20,21,22,30,31,32].flatMap((key,i)=>item.goodnotesOutline.fields[i].length ? [f(key,item.goodnotesOutline.fields[i])] : [])]);
      nativeShapes++;
      return {record:join([packet(header),packet(f(21,shape))]),kind:'shape',nativeShapeReused:true};
    }
    if (item.kind === 'text') return {record:encodeText(item,author,indexOnPage,targetObjectId),kind:'text'};
    if (item.kind === 'stroke') {
      if(nativeGeometry && model.sourceFormat==='starnote' && item.starGeometry) {
        const shape=encodeNativeOutline(item,author,indexOnPage,targetObjectId);
        if(shape) { nativeShapes++; return {record:shape,kind:'shape'}; }
      }
      return encodeInk(item,author,indexOnPage,targetObjectId,model.sourceFormat,pathPlans,sourceItem);
    }
    const id = uuid();
    files.push(['attachments/'+id,bytes]);
    assets.push(index(id,'attachments/'+id));
    event(id,6,join([f(1,id),f(2,id),f(5,bytes.length),f(6,doc),stamp(),
      f(12,join([f(1,1),f(2,1)])),f(14,author),f(15,now),f(16,24)]));
    nativeImages++;
    return {record:encodeImage(item,id,author,indexOnPage,targetObjectId),kind:'image'};
  }
  const warnings = [];
  const appearance = await applyAppearance(model.pages,appearanceFiles,warnings);
  const hasGlyphs = appearance.pages.some(page=>page.annotations.some(item=>item.glyphBounds));
  const context = (hasGlyphs || starNoteSource) && typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(1,1).getContext('2d') : null;
  let convertedShapes = 0, substitutedGlyphs = 0;
  const starRecognitionGlyph=item=>starNoteSource && typeof OffscreenCanvas!=='undefined' &&
    item.kind==='text' && item.sourceType===48 && Array.from(item.text).length===1 && item.text.trim();
  const starForegroundBlend=item=>starNoteSource && item.kind==='stroke' && item.blend && !item.behindContent && item.opacity<.99;
  const rectangularStarTape=item=>starNoteSource && !nativeTape && item.kind==='stroke' && item.tapePattern && item.tapeRect;
  const peakStrokeWidth=path=>{
    // Bound both editable ink and PDF rendering, which can use different diameters.
    const nativeWidth=path.widthFactors?.reduce((peak,factor)=>Math.max(peak,path.width*factor),path.width) ?? path.width;
    return path.originalPdfInkWidths?.reduce((peak,width)=>Math.max(peak,width),nativeWidth) ?? nativeWidth;
  };
  const origins = new WeakMap();
  const starPdfUnderlays=new WeakSet();
  const reflowingText=new WeakSet();
  const prepared = appearance.pages.map(page => {
    const tracked = page.annotations.map((item, index) => {
      const preparedItem={...item};
      origins.set(preparedItem,index);
      if (starNoteSource && item.kind==='text' && goodNotesTextReflows(item,context)) reflowingText.add(preparedItem);
      if (nativeGeometry && rectangularStarTape(item) && item.tapePattern==='TAPE_FILL_STYLE_PURE_COLOR' &&
          !item.blend && !item.behindContent) {
        const [left,top,right,bottom]=item.tapeRect;
        // Drawing objects reserve space for an empty caption. Keep smaller
        // tapes as PDF rectangles so their bounds cannot grow in the client.
        if (right-left>=17 && bottom-top>=18) {
          const points=[[left,top],[right,top],[right,bottom],[left,bottom]];
          starTapeShapes.set(preparedItem,{points,width:0,color:item.color,opacity:0,fill:item.color,fillOpacity:item.opacity});
        }
      }
      if (starNoteSource && nativeGeometry && item.kind==='shape' && item.closed && item.fillOpacity>0 &&
          !item.path && !item.blend && !item.behindContent && (!item.line || item.line==='solid')) {
        const primitive=starPrimitive({...item,opacity:1},p=>p);
        const bounds=primitive?.geometry.points && paintBounds({points:primitive.bounds});
        // The native drawing object reserves a 16 pt inset for its caption.
        if (bounds && bounds[2]-bounds[0]>=17 && bounds[3]-bounds[1]>=18) filledStarPolygons.set(preparedItem,primitive);
      }
      return preparedItem;
    });
    if (starNoteSource && tracked.some(item=>item.behindContent)) {
      // StarNote paints these markers before the foreground, regardless of record order.
      tracked.sort((a,b)=>Number(!!b.behindContent)-Number(!!a.behindContent));
      const foregroundImages=paintBoundsIndex(page.size);
      for (const item of tracked) {
        if (item.kind==='image' && !item.behindContent) foregroundImages.add([paintBounds(item)]);
      }
      for (const item of tracked) {
        if (item.kind!=='stroke' || !item.behindContent) continue;
        // Keep multiply and the source paint order where native encoding cannot establish both.
        if (!item.blend || item.opacity>=.99 || foregroundImages.overlaps(displayPaths(item).map(path=>
          paintBounds({...path,width:peakStrokeWidth(path)})))) {
          starPdfUnderlays.add(item);
        }
      }
    }
    page={...page,annotations:tracked};
    if (page.annotations.some(item=>item.glyphBounds)) {
      const annotations = page.annotations.map(item => {
        if (!item.glyphBounds) return item;
        const alias = freeNotesFontAliases.get(item.fontKey);
        const fontKey = alias ? 'PingFangSC-Regular' : item.fontKey;
        if (alias) substitutedGlyphs++;
        const fitted=fitGlyph(item,context,fontKey);
        origins.set(fitted,origins.get(item));
        if (reflowingText.has(item)) reflowingText.add(fitted);
        return fitted;
      });
      return {...page,annotations};
    }
    if (page.paperTemplate !== 'notability-legacy-grid') return page;
    const annotations = page.annotations.flatMap(item => {
      const paths = nativePaths(item);
      if (!paths?.length) return [item];
      if (item.kind === 'shape') convertedShapes++;
      return paths.map(path => {
        const preparedPath={...path,blend:false};
        origins.set(preparedPath,origins.get(item));
        return preparedPath;
      });
    });
    annotations.sort((a,b) => Number(b.opacity < .99) - Number(a.opacity < .99));
    return {...page,annotations};
  });
  const boundedStroke=item=>item.kind==='stroke' && item.line==='solid' &&
    !item.parallelSpacing && !item.tapePattern && !item.airbrush;
  const notabilitySource=model.sourceFormat==='note';
  const boundsCache=new WeakMap();
  const strokeBounds=item=>{
    const [path]=displayPaths(item);
    const width=peakStrokeWidth(path);
    const box=paintBounds(width===path.width ? path : {...path,width});
    if (!notabilitySource || !box) return box;
    // Include rounding to Goodnotes' float coordinates and dot extension.
    const margin=Math.max(...box.map(Math.abs))*2**-23+.001;
    return box.map((edge,index)=>edge+(index<2 ? -margin : margin));
  };
  const starTapeBounds=item=>{
    // Include generated pattern marks, not just the tape centerline.
    const paths=tapePaths(item);
    if (item.tapeRect) paths[0]=item;
    const boxes=paths.map(strokeBounds);
    if (boxes.some(box=>!box)) return null;
    return boxes.reduce((a,b)=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),
      Math.max(a[2],b[2]),Math.max(a[3],b[3])]);
  };
  const pathBounds=(item,box)=>{
    if (!box || !starNoteSource || !boundedStroke(item) || item.points.length<3 ||
        item.brush==='pencil' || item.starGeometry || item.path) return [box];
    const [path]=displayPaths(item);
    const width=peakStrokeWidth(path);
    const margin=Math.max(...box.map(Math.abs))*2**-23+.001;
    const boxes=[];
    // Bound runs of adjacent segments to leave empty corners of long paths available.
    const stride=Math.max(4,Math.ceil((path.points.length-1)/64));
    for(let start=0;start<path.points.length-1;start+=stride) {
      boxes.push(paintBounds({points:path.points.slice(start,start+stride+1),width:width+margin}));
    }
    return boxes;
  };
  const bounds=item=>{
    if (!boundsCache.has(item)) {
      if (rectangularStarTape(item)) {
        // The PDF paints a filled rectangle. The width of its centreline
        // does not add a margin outside the rectangle.
        const marks=tapePaths(item).slice(1);
        const rounding=starTapeShapes.has(item) ? Math.max(...item.tapeRect.map(Math.abs))*2**-23+.001 : 0;
        const rect=item.tapeRect.map((edge,index)=>edge+(index<2?-rounding:rounding));
        boundsCache.set(item,[rect,...marks.map(mark=>paintBounds({...mark,tapeRect:undefined}))]);
        return boundsCache.get(item);
      }
      const box=item.goodnotesPencil?.bounds ?? (item.kind==='shape'
        ? paintBounds({...item,width:5*(item.width??0)})
        : boundedStroke(item) || item.airbrush && item.kind==='stroke' && !item.parallelSpacing
          ? strokeBounds(item)
          : starNoteSource && item.kind==='stroke' && item.tapePattern
            ? starTapeBounds(item)
          : starNoteSource && (item.kind==='image' || item.kind==='text' && typeof OffscreenCanvas!=='undefined')
            ? paintBounds(item) : null);
      // Native ellipses may extend slightly beyond the sampled source path.
      const outline=box && starNoteSource && nativeGeometry && item.starGeometry && starPrimitive(item,p=>p);
      const shapeBox=outline && paintBounds({points:outline.bounds,width:item.width});
      const union=shapeBox ? [Math.min(box[0],shapeBox[0]),Math.min(box[1],shapeBox[1]),
        Math.max(box[2],shapeBox[2]),Math.max(box[3],shapeBox[3])] : box;
      // Allow for single-point extension and rounding in native coordinates.
      const margin=union && starNoteSource ? Math.max(...union.map(Math.abs))*2**-23+.001 : 0;
      const expanded=margin ? union.map((edge,i)=>edge+(i<2?-margin:margin)) : union;
      boundsCache.set(item,pathBounds(item,expanded));
    }
    return boundsCache.get(item);
  };
  const canWriteNative=item=>{
    if (starTapeShapes.has(item)) return true;
    if (item.kind==='shape') return filledStarPolygons.has(item)||reusableOutline(item)||reusableFill(item)||oneNoteOutline(item);
    if (pairedOutlines.has(item)) return true;
    if (item.kind==='image') return item.bytes?.length>0 && (item.opacity??1)===1 && !isPdf(item.bytes);
    if (item.kind==='text') return !(starNoteSource && item.starFixedText) && !starRecognitionGlyph(item) && !reflowingText.has(item) &&
      item.text.length>0 && Number.isFinite(item.fontSize) && (item.opacity??1)===1 &&
      !item.runs?.some(run => run.opacity !== undefined && run.opacity !== 1);
    // Goodnotes treats translucent blended ink as an underlay on readback.
    // A StarNote marker drawn over the foreground cannot use that encoding.
    return item.kind==='stroke'&&!item.airbrush&&!rectangularStarTape(item)&&!starPdfUnderlays.has(item)&&
      !starForegroundBlend(item)&&['solid','dashed','dotted'].includes(item.line);
  };
  if(model.sourceFormat==='goodnotes') for(const {annotations} of prepared) {
    for(let index=1;index<annotations.length;index++) {
      const caption=annotations[index],shape=annotations[index-1];
      if(!caption.goodnotesCaption || !shape.sourceId || shape.sourceId!==caption.sourceId ||
          !shape.goodnotesOutline?.caption || shape.goodnotesOutline.signature!==outlineSignature(shape) ||
          shape.goodnotesOutline.caption!==captionSignature(caption)) continue;
      pairedCaptions.set(shape,caption);
      pairedOutlines.add(caption);
    }
  }
  const canCrossPdf=item=>{
    if (pairedCaptions.has(item)||pairedOutlines.has(item)) return false;
    const nativePencil=model.sourceFormat==='goodnotes' && !!item.goodnotesPencil?.bounds;
    const airbrushPage=model.sourceFormat==='hinote' && boundedStroke(item);
    const nativeTape=reuseSourceTape && model.sourceFormat==='goodnotes' && item.brush==='tape' && item.goodnotesTapeFields;
    const independentStarInk=starNoteSource && boundedStroke(item) &&
      (item.sourceType!==40 || item.starGeometry || item.starGeometryPart) &&
      !item.behindContent && !item.blend;
    const independentStarTape=starNoteSource && !nativeTape && item.kind==='stroke' && item.line==='solid' &&
      item.tapePattern && !item.tapeRect && !item.behindContent && !item.blend;
    const independentStarImage=starNoteSource && item.kind==='image' && !item.behindContent;
    const independentNotabilityInk=notabilitySource && item.notabilityCurveStyle===3 && boundedStroke(item) &&
      item.reviewPattern===undefined && !item.notabilityUnknownDashStyle && !item.highlighter &&
      !item.behindContent && !item.blend && item.opacity===1;
    return independentStarInk || independentStarTape || independentStarImage || independentNotabilityInk || nativePencil || airbrushPage || nativeTape ||
      filledStarPolygons.has(item) || starTapeShapes.has(item) || reusableOutline(item) || reusableFill(item);
  };
  const {native,background}=partitionNative(prepared,canWriteNative,{canCrossPdf,bounds});
  const flattenedShapes = background.reduce((n,p)=>n+p.annotations.filter(a=>a.kind==='shape').length,0);
  for (const [index,sourcePage] of model.pageOrder.entries()) {
    const tape=background[sourcePage-1].annotations.find(item=>item.brush==='tape');
    if (model.sourceFormat==='goodnotes' && reuseSourceTape && tape) {
      const error=objectFailure(index+1,'Goodnotes 胶带','无法在保留胶带层级的同时写入原生记录，请添加配套 PDF');
      error.objectIssue.sourceObjectId=tape.sourceId??null;
      throw error;
    }
  }
  const flattenedObjects = background.reduce((n,p)=>n+p.annotations.length,0);
  let nativeStrokes=0, nativeTapes=0, nativeTapeShapes=0;
  const doubleLines=native.flat().filter(item=>item.parallelSpacing).length;
  const nativeText=native.flat().filter(item=>item.kind==='text').length;
  const base={...model,pages:background};
  const omittedPageLinks=[], omittedLinkDetails=[], objectEncoding=[], brushChanges=[], pdfBackgrounds=[], pdfResources=new Map();
  let omittedPdfOutlines=0;
  for (const [i,n] of model.pageOrder.entries()) {
    const pid=uuid(), nid=adjacent(pid,1), template=uuid(), asset=uuid();
    const page=model.pages[n-1];
    if (!i) event(doc,30,join([f(1,doc),f(2,ver(model.name)),f(3,ver(nid)),f(6,ver('P')),f(7,ver(nid)),f(9,'auto'),stamp(),f(13,author),f(14,now),f(17,empty),f(18,empty),f(19,version),f(20,24)]));
    // Goodnotes displays a single-page template at 11/6 of its PDF size.
    const backgroundPage=background[n-1];
    const sourcePaper=backgroundPage.paper;
    const originalPaper=sourcePaper?.originalBytes && sourcePaper.index===0 &&
      sourcePaper.pdf.getPageCount()===1 && !backgroundPage.annotations.length &&
      !backgroundPage.backgroundImages?.length &&
      !backgroundPage.edits.length && !backgroundPage.links?.length &&
      !backgroundPage.linkSource && !sourcePaper.linkSource &&
      !backgroundPage.paperTemplate && !backgroundPage.paperBackgroundColor &&
      pageSize(sourcePaper.pdf.getPage(0)).every((value,axis)=>Math.abs(value*11/6-page.size[axis])<1e-7)
      ? sourcePaper.originalBytes : null;
    const linkStats={omitted:0,details:[]};
    const paper=originalPaper ?? await makePdf(base,[n],6/11,linkStats,undefined,{preserveOutlines:true});
    omittedPdfOutlines+=linkStats.omittedOutlines??0;
    const resource='attachments/'+asset;
    const backgroundObjects=background[n-1].annotations.length;
    if (page.paper || backgroundObjects || page.paperTemplate || page.paperBackgroundColor || page.backgroundImages?.length) {
      pdfResources.set(resource,paper);
      pdfBackgrounds.push({page:i+1,resource,resourcePage:1,method:originalPaper?'original-bytes':'rebuilt',flattenedObjects:backgroundObjects});
    }
    if(linkStats.omitted) omittedPageLinks.push({page:i+1,count:linkStats.omitted});
    for (const link of linkStats.details) omittedLinkDetails.push({...link,page:i+1,sourcePage:n});
    const traces=page.annotations.map((item,index)=>({
      page:i+1,sourcePage:n,modelObject:index+1,sourceObjectId:item.sourceId,
      ...(item.goodnotesBrushCode===undefined ? {} : {sourceBrushCode:item.goodnotesBrushCode}),
      modelKind:item.kind,targetObjects:[],method:'pdf-background',appVerification:'not-tested',
    }));
    for (const item of background[n-1].annotations) {
      const trace=traces[origins.get(item)];
      if (item.kind==='image' && (item.opacity??1)!==1) trace.reason='Goodnotes 图片原生记录无法保留透明度，已合入 PDF 底图';
      else if (item.kind==='image' && item.bytes?.length && isPdf(item.bytes))
        trace.reason='PDF 矢量图片的外观保留在底图中，无法作为单独图片编辑';
      else if (item.airbrush) trace.reason='Goodnotes 原生笔迹编码无法保留喷枪的渐变边缘，已渲染至 PDF 底图';
      else if (rectangularStarTape(item)) trace.reason='StarNote 矩形胶带按原边界和图案绘入 PDF 底图，无法单独揭开或擦除';
      else if (starPdfUnderlays.has(item)) trace.reason='底层荧光笔合入 PDF 底图，以保留原始混合模式和遮挡顺序';
      else if (starForegroundBlend(item))
        trace.reason='前景混合笔迹合入 PDF 底图，避免原生编码将其移到底层';
      else if (starRecognitionGlyph(item)) trace.reason='StarNote 手写识别单字按原字形边界绘入 PDF 底图，无法单独编辑';
      else if (starNoteSource && item.kind==='text' && item.starFixedText) trace.reason='StarNote 固定布局文字按原文本框绘入 PDF 底图，无法单独编辑';
      else if (reflowingText.has(item)) trace.reason='Goodnotes 原生字号或文本框精度改变换行，已按源文本框绘入 PDF 底图，无法单独编辑';
      else if (canWriteNative(item)) trace.reason='保留与后续 PDF 对象的遮挡顺序';
    }
    for (const trace of traces) objectEncoding.push(trace);
    const objects = native[n-1].flatMap(item=>{
      if (pairedOutlines.has(item)) return [];
      const trace=traces[origins.get(item)];
      const paths=reuseSourceTape && model.sourceFormat==='goodnotes' && item.brush==='tape' && item.goodnotesTapeFields
        ? [{...item,goodNotesTapeReuse:true}] : item.kind==='stroke' && !starTapeShapes.has(item) ? goodNotesStrokePaths(item,nativeTape) : [item];
      if (!paths.length) throw objectFailure(i+1,item.kind,'Goodnotes 无法生成原生路径');
      return paths.map(path=>({item:path,trace}));
    });
    const encoded = [];
    for (const [j, {item,trace}] of objects.entries()) {
      let bytes = item.bytes;
      if (compressPhotos && item.kind === 'image' && largeOpaquePng(bytes)) {
        bytes = await photoAsJpeg(bytes);
        if (bytes === item.bytes) retainedPhotos++;
        else compressedPhotos++;
      }
      const targetObjectId=nextId();
      const {record,...encoding}=encodeObject(item,j,bytes,targetObjectId,page.annotations[trace.modelObject-1]);
      encoded.push(record);
      if (encoding.kind==='stroke') {
        nativeStrokes++;
        if (hasFreeNotesStandardWidth(item)) freeNotesInkIds.push(targetObjectId);
        const source=page.annotations[trace.modelObject-1];
        const widths=source.originalPdfInkWidths;
        if (item.points===source.points && item.points.length>=2 && item.line==='solid' &&
            (widths?.length===item.points.length || source.pdfRoundStroke || source.pdfButtStroke)) {
          const [header,body]=records(record);
          pdfInkWidths.add(targetObjectId,{record:crc32(body,crc32(header)),widths,
            roundStroke:source.pdfRoundStroke,buttStroke:source.pdfButtStroke});
        }
      }
      if (encoding.kind==='tape') nativeTapes++;
      if (encoding.rectangularTapeShape) {
        nativeTapeShapes++;
        trace.reason='纯色矩形胶带写入原生填色图形，无法揭开';
      }
      trace.method='native-layer';
      trace.targetObjects.push({page:i+1,targetObjectId,paintOrder:j,...encoding});
      const caption=pairedCaptions.get(item);
      if(caption) {
        const captionTrace=traces[origins.get(caption)];
        captionTrace.method='native-layer';
        captionTrace.targetObjects.push({page:i+1,targetObjectId,kind:'text',nativeShapeCaption:true});
      }
    }
    for (const trace of traces) {
      const change=goodNotesBrushChange(page.annotations[trace.modelObject-1],trace,model.sourceFormat);
      if (change) brushChanges.push(change);
    }
    files.push([resource,paper],['notes/'+nid,join(encoded)]);
    notes.push(index(nid,'notes/'+nid));
    assets.push(index(asset,resource));
    event(asset,6,join([f(1,asset),f(2,asset),f(5,paper.length),f(6,doc),stamp(),f(12,join([f(1,1),f(2,1)])),f(14,author),f(15,now),f(16,24)]));
    event(template,2,join([f(1,doc),f(2,template),f(4,asset),f(5,1),f(6,1),f(8,floats(...page.size)),f(9,uuid()+'_standard_1_White'),stamp(),f(12,version),f(13,ver(1)),f(15,author),f(16,now),f(17,ver(1)),f(19,version),f(21,24)]));
    event(pid,54,join([f(1,doc),f(2,pid),f(3,ver(template)),f(4,ver('4'+String(i).padStart(5,'0')+'2')),stamp(),owner]));
    event(nid,105,join([f(1,1),f(2,doc),f(4,nid),f(6,'auto'),stamp(),owner]));
  }
  if (nativeTapes && !reuseSourceTape) warnings.push('Goodnotes 原生胶布使用目标应用的纹理');
  if (doubleLines) warnings.push(doubleLines+' 条双线各写入两条可编辑笔迹');
  if (compressedPhotos) warnings.push(compressedPhotos+' 张大图保留像素尺寸并重新编码为高质量 JPEG');
  if (retainedPhotos) warnings.push(retainedPhotos+' 张符合压缩条件的大图仍保留原始附件');
  if (convertedShapes) warnings.push(convertedShapes+' 个图形已转换为笔迹路径');
  if (nativeText) warnings.push('原字体需在目标设备可用，否则 Goodnotes 可能替换字体');
  if (substitutedGlyphs) warnings.push(substitutedGlyphs+' 个自由笔记专用字形使用苹方并按原字形范围调整，文字仍可编辑');
  if (brushChanges.length) warnings.push(brushChanges.length+' 个笔迹对象存在笔刷映射差异，详见报告');
  const omittedLinks=omittedPageLinks.reduce((sum,page)=>sum+page.count,0);
  if (omittedPdfOutlines) warnings.push('Goodnotes 独立 PDF 底图中有 '+omittedPdfOutlines+' 次目录跳转无法保留在同一底图内');
  if (omittedLinks) warnings.push('Goodnotes 第 '+omittedPageLinks.map(({page})=>page).join('、')+
    ' 页有 '+omittedLinks+' 条页面跳转链接无法保留。每页使用独立的 PDF 底图，详细位置见转换报告');
  if (freeNotesInkIds.length) files.push([freeNotesInkIndexPath,jsonBytes(freeNotesInkIds)]);
  pdfInkWidths.flush();
  return {pdfInkWidthPlans:pdfInkWidths.widthPlans,
    bytes:await zipCompact([...files,['index.events.pb',join(events)],['index.notes.pb',join(notes)],['index.attachments.pb',join(assets)],['schema.pb',f(1,nativeShapes?35:25)],['document.info.pb',empty],['index.search.pb',empty]]),nativeShapes,nativeStrokes,nativeText,nativeImages,nativeTapes,flattenedShapes,flattenedObjects,pdfBackgrounds,pdfResources,pdfBackgroundPages:pdfBackgrounds.length,omittedLinks,omittedPageLinks,omittedLinkDetails,omittedPdfOutlines,warnings,imageGlyphs:appearance.glyphs,imageTapes:appearance.tapes,convertedShapes,fontSubstitutions:substitutedGlyphs,objectEncoding,brushChanges,pathPlans,approximateObjects:convertedShapes+nativeTapeShapes+appearance.glyphs+appearance.tapes};
}
