import {PDFName, PDFRawStream} from './vendor/pdf-lib.mjs';
import {concat,crc32} from './archive.js';
import {stroke} from './model.js';
import {imageSize} from './image-size.js';

const name=PDFName.of;
const get=(dict,key)=>dict?.lookup(name(key));
function check(ok) { if(!ok) throw Error('Unsupported PDF graphics'); }
function numbers(array) {
  check(array.size()<=8192);
  return array.asArray().map((_,i)=>array.lookup(i).asNumber());
}
function annotationPaths(d,box,rotation) {
  const type=String(get(d,'Subtype'));
  check(['/Ink','/Line','/Square','/Circle','/PolyLine','/Polygon'].includes(type));
  // Preserve custom appearances, comments, hidden marks and decorated borders.
  check(!['AP','OC','LE','IC','BE','RD','Popup','Contents','IRT','A','AA','Cap','LL','Measure'].some(k=>get(d,k)));
  check(!((get(d,'F')?.asNumber()??0)&~4));
  const bs=get(d,'BS'),border=get(d,'Border');
  check(!get(bs,'D') && (!get(bs,'S') || String(get(bs,'S'))==='/S'));
  const legacy=border?numbers(border):[0,0,1];
  check(legacy.length===3 && !legacy[0] && !legacy[1]);
  const width=get(bs,'W')?.asNumber()??legacy[2], opacity=get(d,'CA')?.asNumber()??1;
  check(width>0 && width<=100 && opacity>0 && opacity<=1);
  const c=get(d,'C')?numbers(get(d,'C')):[0];
  check([1,3].includes(c.length)&&c.every(n=>n>=0&&n<=1));
  const color=hex(c.length===1?[c[0],c[0],c[0]]:c);
  const {width:w,height:h}=box;
  function point(x,y) {
    check(x>=0&&x<=w&&y>=0&&y<=h);
    if(rotation===90) return [y,x];
    if(rotation===180) return [w-x,y];
    if(rotation===270) return [h-y,w-x];
    return [x,h-y];
  }
  function path(row) {
    const n=numbers(row);
    check(n.length>=4 && n.length%2===0);
    return Array.from({length:n.length/2},(_,i)=>point(n[2*i],n[2*i+1]));
  }
  if(type==='/Ink') {
    const list=get(d,'InkList');
    check(list.size()>0&&list.size()<=1500);
    let total=0;
    return list.asArray().map((_,i)=>{
      const row=list.lookup(i);
      check((total+=row.size())<=200000);
      return path(row);
    }).map(ink);
  }
  function ink(points) { return stroke(points,points.map(()=>width),color,opacity); }
  if(type==='/Line') {
    const points=path(get(d,'L'));
    check(points.length===2);
    return [ink(points)];
  }
  if(type==='/PolyLine'||type==='/Polygon') {
    const points=path(get(d,'Vertices'));
    if(type==='/Polygon') points.push(points[0]);
    return [ink(points)];
  }
  const rect=numbers(get(d,'Rect'));
  // PDF Rect describes the outer edges. Native strokes straddle the path.
  const [l,b,r,t]=rect.map((v,i)=>v+(i<2?width:-width)/2);
  check(rect.length===4&&r>l&&t>b);
  const points=type==='/Square'?[point(l,b),point(r,b),point(r,t),point(l,t)]:
    Array.from({length:96},(_,i)=>{
      const a=i*Math.PI/48;
      return point((l+r+(r-l)*Math.cos(a))/2,(b+t+(t-b)*Math.sin(a))/2);
    });
  return [ink([...points,points[0]])];
}

// Parse annotations separately. A failed content stream must never consume
// annotations or use byte offset zero as a placeholder for their paint commands.
function liftAnnotations(pdf,page,capacity) {
  const list=page.node.Annots();
  if(!list?.size()||list.size()>5000) return [];
  const box=page.getMediaBox(),crop=page.getCropBox(),rotation=(page.getRotation().angle%360+360)%360;
  check([0,90,180,270].includes(rotation)&&!get(page.node,'UserUnit')&&!box.x&&!box.y&&!crop.x&&!crop.y&&crop.width===box.width&&crop.height===box.height);
  const items=[],remaining=[];
  let budget=100000;
  for(const ref of list.asArray()) {
    try {
      check(budget>0&&items.length<capacity);
      const paths=annotationPaths(pdf.context.lookup(ref),box,rotation);
      budget-=paths.reduce((sum,p)=>sum+p.points.length,0);
      check(budget>=0&&items.length+paths.length<=capacity);
      items.push(...paths);
    } catch { remaining.push(ref); }
  }
  if(items.length) page.node.set(name('Annots'),pdf.context.obj(remaining));
  return items;
}

// Subdivide until the control points are within 0.25 pt of the linear cubic.
function flattenCurve(path,a,b,c,d,depth=0) {
  check(path.length<4096 && depth<=12);
  if(a.every((v,i)=>Math.abs(3*b[i]-2*v-d[i])<=.75 && Math.abs(3*c[i]-v-2*d[i])<=.75)) {
    path.push(d);
    return;
  }
  const mid=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];
  const ab=mid(a,b),bc=mid(b,c),cd=mid(c,d),left=mid(ab,bc),right=mid(bc,cd),center=mid(left,right);
  flattenCurve(path,a,ab,left,center,depth+1);
  flattenCurve(path,center,right,cd,d,depth+1);
}
async function unpack(stream,limit) {
  check(stream instanceof PDFRawStream && !get(stream.dict,'DecodeParms'));
  const filter=get(stream.dict,'Filter')?.toString();
  if(!filter) { check(stream.contents.length<=limit); return stream.contents; }
  check(filter==='/FlateDecode');
  const chunks=[];
  const reader=new Blob([stream.contents]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) return concat(chunks);
      limit-=value.length;
      check(limit>=0);
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
}

function uint(n) { return Uint8Array.of(n>>>24,n>>>16,n>>>8,n); }
function chunk(tag,data) {
  const body=concat([new TextEncoder().encode(tag),data]);
  return concat([uint(data.length),body,uint(crc32(body))]);
}
async function picture(obj) {
  const d=obj.dict;
  check(String(get(d,'Subtype'))==='/Image' && String(get(d,'ColorSpace'))==='/DeviceRGB');
  check(!['Mask','SMask','Decode','DecodeParms','ImageMask','OC'].some(k=>get(d,k)));
  const w=get(d,'Width').asNumber(),h=get(d,'Height').asNumber();
  check([w,h].every(n=>Number.isSafeInteger(n)&&n>0) && w*h<=8000000 && get(d,'BitsPerComponent').asNumber()===8);
  if(String(get(d,'Filter'))==='/DCTDecode') {
    const size=imageSize(obj.contents);
    check(size?.[0]===w && size[1]===h);
    return obj.contents;
  }
  const rgb=await unpack(obj,3*w*h);
  check(rgb.length===3*w*h);
  const rows=new Uint8Array((3*w+1)*h);
  for(let y=0;y<h;y++) rows.set(rgb.subarray(y*w*3,(y+1)*w*3),y*(3*w+1)+1);
  const compressed=new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'));
  return concat([Uint8Array.of(137,80,78,71,13,10,26,10),
    chunk('IHDR',concat([uint(w),uint(h),Uint8Array.of(8,2,0,0,0)])),
    chunk('IDAT',new Uint8Array(await new Response(compressed).arrayBuffer())),chunk('IEND',new Uint8Array())]);
}

// Only accept a small graphics language. Any unknown command aborts the page
// before replacing Contents. Each token's byte offset maps to the original stream.
function* tokens(s) {
  const token=/%[^\r\n]*|[\x00\t\n\f\r ]+|<([0-9a-fA-F\s]*)>|\((?:[^()\\]|\\[()\\])*\)|\[\s*\]|\/?[a-zA-Z0-9_.+*-]+/y;
  let pos=0,count=0;
  while(pos<s.length) {
    const match=token.exec(s);
    check(match && ++count<=120000);
    const raw=match[0],start=pos;
    pos=token.lastIndex;
    if(raw.startsWith('%')||!raw.trim()||raw.startsWith('\0')) continue;
    let value=raw;
    if(match[1]!==undefined) {
      const hex=match[1].replace(/\s/g,'');
      check(hex.length<=8192 && hex.length%2===0);
      value={text:hex.replace(/../g,x=>String.fromCharCode(parseInt(x,16)))};
    } else if(raw.startsWith('(')) value={text:raw.slice(1,-1).replace(/\\([()\\])/g,'$1')};
    else if(/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) value=Number(raw);
    yield {value,start,end:pos};
  }
}
const hex=values=>'#'+values.map(v=>Math.round(v*255).toString(16).padStart(2,'0')).join('');
async function lift(pdf,page,cache) {
  const box=page.getMediaBox(),crop=page.getCropBox();
  const rotation=(page.getRotation().angle%360+360)%360;
  check([0,90,180,270].includes(rotation) && !box.x && !box.y && !crop.x && !crop.y && crop.width===box.width && crop.height===box.height);
  check(!get(page.node,'Group') && !get(page.node,'UserUnit'));
  const contents=page.node.Contents(),parts=[];
  let limit=1024*1024;
  for(const ref of contents?.asArray?.()??[contents]) {
    const bytes=await unpack(pdf.context.lookup(ref),limit);
    limit-=bytes.length+1;
    parts.push(bytes,Uint8Array.of(10));
  }
  const bytes=concat(parts),resources=page.node.Resources();
  // A clipping path changes visibility and object bounds. Keep such pages as
  // a faithful background until clipping-aware reconstruction is available.
  if(/(?:^|\s)W(?:\s|$)/.test(new TextDecoder('latin1').decode(bytes))) return [];
  const resource=(type,key)=>get(get(resources,type),key.slice(1));
  const stack=[],items=[];

  let g={sx:1,sy:1,x:0,y:0,ink:'#000000',fill:'#000000',width:1};
  let args=[],start,textStart=null,shown=false,tm,path=[],simple=true,blocked=false;
  const point=(x,y)=>[g.x+x*g.sx,box.height-g.y-y*g.sy];
  const inside=([x,y])=>x>=0 && y>=0 && x<=box.width && y<box.height;
  // PDF /Rotate turns the entire sheet clockwise. Native frames rotate about
  // their own center, so transform that center but retain the local dimensions.
  const display=([x,y])=>{
    if(rotation===90) return [box.height-y,x];
    if(rotation===180) return [box.width-x,box.height-y];
    if(rotation===270) return [y,box.width-x];
    return [x,y];
  };
  const add=(item,from,to)=>{
    if(blocked) return;
    check(items.length<1500);
    if(rotation && item.rect) {
      const [l,t,r,b]=item.rect, w=(r-l)/2,h=(b-t)/2;
      const [cx,cy]=display([l+w,t+h]);
      const [width,height]=rotation%180?[box.height,box.width]:[box.width,box.height];
      // Avoid native readers assigning a frame to an adjacent page.
      if(cy-h<width/100 || cy-h>=height-width/100) return;
      item.rect=[cx-w,cy-h,cx+w,cy+h];
      item.rotation=rotation===270?-90:rotation;
    } else if(rotation) {
      item.points=item.points.map(display);
      if(item.points.some(([,y])=>y>=(rotation%180?box.width:box.height))) return;
    }
    items.push({item,from,to});
  };
  for(const {value:op,start:at,end} of tokens(new TextDecoder('latin1').decode(bytes))) {
    if(typeof op!=='string'||op.startsWith('/')||op.startsWith('[')) {
      if(!args.length) start=at;
      check(args.length<6); args.push(op); continue;
    }
    const a=args;args=[];
    const nums=n=>check(a.length===n && a.every(x=>Number.isFinite(x)&&Math.abs(x)<1e7));
    const [x,y,z,t,u,v]=a;
    switch(op) {
      case 'q': nums(0);check(stack.length<100);stack.push({...g});break;
      case 'Q': nums(0);check(stack.length);g=stack.pop();break;
      case 'cm':
        nums(6);check(!y&&!z&&x>0&&t>0&&!path.length);
        g.x+=g.sx*u;g.y+=g.sy*v;g.sx*=x;g.sy*=t;break;
      case 'rg': case 'RG': case 'g': case 'G':
        nums(op.length===1?1:3);check(a.every(n=>n>=0&&n<=1));
        g[op===op.toLowerCase()?'fill':'ink']=hex(a.length===1?[x,x,x]:a);break;
      case 'w': nums(1);g.width=x;break;
      case 'd': check(a.length===2 && typeof x==='string' && x.startsWith('[') && y===0);break;
      case 'J': case 'j': case 'M': nums(1);break;
      case 'm': nums(2);if(path.length>1) simple=false;if(simple) path=[];path.push(point(x,y));break;
      case 'l': nums(2);check(path.length);path.push(point(x,y));break;
      case 're':
        nums(4);
        if(path.length) simple=false;
        path.push(point(x,y),point(x+z,y),point(x+z,y+t),point(x,y+t),point(x,y));
        break;
      case 'c': case 'v': case 'y': {
        nums(op==='c'?6:4);check(path.length);
        const p=path.at(-1),q=op==='v'?p:point(x,y),r=op==='v'?point(x,y):point(z,t),last=op==='c'?point(u,v):point(z,t);
        if(simple) flattenCurve(path,p,q,r,last);
        break;
      }
      case 'h': nums(0);check(path.length);path.push(path[0]);break;
      case 'n': nums(0);path=[];simple=true;break;
      case 'W': case 'W*': nums(0);path=[];simple=true;blocked=true;break;
      case 'S': case 'B': case 'f': case 'F': case 'b': case 's': case 'f*': case 'B*': case 'b*': {
        nums(0);check(path.length);
        const width=g.width*g.sx;
        if(op==='s') path.push(path[0]);
        // Preserve filled paths including compound glyphs and holes.
        if((op==='S'||op==='s')&&simple&&path.length>=2&&path.length<=4096&&path.every(inside)&&g.sx===g.sy&&width>0&&width<=100) {
          add(stroke(path,path.map(()=>width),g.ink,1),at,end);
        }
        path=[];simple=true;break;
      }
      case 'BT': nums(0);check(textStart===null);textStart=at;shown=false;tm=null;break;
      case 'Tf': check(a.length===2&&x.startsWith('/')&&y>0);g.font=resource('Font',x);g.size=y;break;
      case 'TL': nums(1);break;
      case 'Tm': nums(6);tm=a;break;
      case 'T*': nums(0);tm=null;break;
      case 'Tj': {
        check(!shown && textStart!==null && a.length===1 && typeof x.text==='string');
        shown=true;
        const family=String(get(g.font,'BaseFont')).slice(1);
        if(tm && tm.slice(0,4).join() === '1,0,0,1' && g.sx===g.sy && /^[ -~]{1,2048}$/.test(x.text) &&
          String(get(g.font,'Subtype'))==='/Type1' && String(get(g.font,'Encoding'))==='/WinAnsiEncoding' &&
          /^(Helvetica|Courier)(-Bold|-Oblique|-BoldOblique)?$/.test(family) && !get(g.font,'FontDescriptor')) {
          const fontSize=g.size*g.sx,[left,baseline]=point(tm[4],tm[5]);
          const top=baseline-.92*fontSize;
          const font=cache.fonts.get(family)??pdf.embedStandardFont(family);
          cache.fonts.set(family,font);
          const right=left+font.widthOfTextAtSize(x.text,fontSize)+fontSize*.3;
          if(fontSize>=2 && fontSize<=200 && top>=box.width/100 && left>=0 && right<=box.width && baseline+.3*fontSize<=box.height)
            add({kind:'text',text:x.text,fontSize,fontKey:family,color:g.fill,opacity:1,bold:family.includes('Bold'),italic:family.includes('Oblique'),rect:[left,top,right,top+1.25*fontSize]},start,end);
        }
        tm=null;break;
      }
      case 'ET': nums(0);check(textStart!==null);textStart=null;break;
      case 'Do': {
        check(a.length===1&&x.startsWith('/'));
        const obj=resource('XObject',x);
        if(String(get(obj.dict,'Subtype'))==='/Image' && inside(point(0,1)) && g.x+g.sx<=box.width && g.y>=0) {
          check(cache.remaining>0);
          if(!cache.images.has(obj)) {
            const data=await picture(obj).catch(()=>null);
            cache.images.set(obj,data);
          }
          const data=cache.images.get(obj);
          if(data) {
            check((cache.remaining-=data.length)>=0);
            add({kind:'image',rect:[...point(0,1),...point(1,0)],bytes:data},start,end);
          }
        }
        break;
      }
      default:
        // Keep unsupported operators in the PDF background and reset only
        // the transient path state. This allows local stroke extraction from
        // real exports that contain optional graphics commands.
        path=[];
        simple=true;
        break;
    }
  }
  // Unbalanced optional graphics state is left in the preserved background.
  if(!items.length) return [];
  // Replace stroke paint with end-path, leaving the rest of the graphics state intact.
  for(const {from,to,item} of items) {
    bytes.fill(32,from,to);
    if(item.kind==='stroke') bytes[from]=110;
  }
  page.node.set(name('Contents'),pdf.context.register(pdf.context.flateStream(bytes)));
  return items.map(x=>x.item);
}

// Fallback for exported handwriting pages. These pages often contain a large
// mixture of optional PDF operators, but their visible ink still ends in a
// simple path followed by S/s. Recover the confirmed geometry and leave the
// original page underneath for every detail PDF did not preserve.
async function looseStrokes(pdf,page,limit=20000) {
  const box=page.getMediaBox(), rotation=(page.getRotation().angle%360+360)%360;
  const contents=page.node.Contents(), out=[];
  for(const ref of contents?.asArray?.()??[contents]) {
    let bytes; try { bytes=await unpack(pdf.context.lookup(ref),8*1024*1024); } catch { continue; }
    let g={sx:1,sy:1,x:0,y:0,ink:'#000000',width:1},args=[],path=[];
    const point=(x,y)=>{let p=[g.x+x*g.sx,box.height-g.y-y*g.sy];if(rotation===90)p=[box.height-p[1],p[0]];else if(rotation===180)p=[box.width-p[0],box.height-p[1]];else if(rotation===270)p=[p[1],box.width-p[0]];return p};
    try { for(const {value:op} of tokens(new TextDecoder('latin1').decode(bytes))) {
      if(typeof op!=='string'||op.startsWith('/')||op.startsWith('[')){args.push(op);continue}
      const a=args;args=[];const n=v=>a.length===v&&a.every(x=>typeof x==='number'&&Number.isFinite(x));const [x,y,z,t,u,v]=a;
      try {
        if(op==='q'||op==='Q'||op==='BT'||op==='ET'||op==='n'){if(op==='n')path=[];continue}
        if(op==='cm'&&n(6)&&!y&&!z&&x>0&&t>0){g.x+=g.sx*u;g.y+=g.sy*v;g.sx*=x;g.sy*=t;continue}
        if((op==='RG'||op==='rg')&&(n(3)||n(1))&&a.every(k=>k>=0&&k<=1)){const q=a.length===1?[x,x,x]:a;g.ink=hex(q);continue}
        if(op==='w'&&n(1)){g.width=Math.max(.1,Math.min(100,x));continue}
        if(op==='m'&&n(2)){path=[point(x,y)];continue}
        if(op==='l'&&n(2)&&path.length){path.push(point(x,y));continue}
        if(op==='c'&&n(6)&&path.length){flattenCurve(path,path.at(-1),point(x,y),point(z,t),point(u,v));continue}
        if(op==='v'&&n(4)&&path.length){flattenCurve(path,path.at(-1),path.at(-1),point(x,y),point(z,t));continue}
        if(op==='y'&&n(4)&&path.length){flattenCurve(path,path.at(-1),point(x,y),point(z,t),point(z,t));continue}
        if((op==='S'||op==='s')&&path.length>1&&path.length<4096){if(op==='s')path.push(path[0]);out.push(stroke(path,path.map(()=>g.width),g.ink,1));if(out.length>=limit)return out}
      } catch { path=[]; }
    }} catch { /* Continue with strokes recovered before an unsupported token. */ }
  }
  return out;
}

export async function liftPdfObjects(model,pdf) {
  const cache={remaining:64*1024*1024,images:new WeakMap(),fonts:new Map()};
  let unchanged=0;
  for(const [i,page] of model.pages.entries()) {
    page.annotations=await lift(pdf,pdf.getPage(i),cache).catch(()=>[]);
    if(!page.annotations.length) {
      const recovered=await looseStrokes(pdf,pdf.getPage(i));
      if(recovered.length) page.annotations=recovered;
    }
    try {
      page.annotations.push(...liftAnnotations(pdf,pdf.getPage(i),1500-page.annotations.length));
    } catch { /* Leave an unreadable annotation array intact. */ }
    if(!page.annotations.length) unchanged++;
  }
  model.warnings=[];
  if(unchanged<model.pages.length) {
    model.originalPdf=null;
    model.warnings.push('已提取部分 PDF 对象，其他内容保留在底图。字体、位置和遮挡顺序可能变化');
  }
  if(unchanged) model.warnings.push(unchanged+' 页未提取对象，保留原页');
}
