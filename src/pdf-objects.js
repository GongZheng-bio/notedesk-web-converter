import {PDFName, PDFRawStream} from './vendor/pdf-lib.mjs';
import {concat,crc32} from './archive.js';
import {stroke} from './model.js';
import {imageSize} from './image-size.js';

const name=PDFName.of;
const get=(dict,key)=>dict?.lookup(name(key));
function check(ok) { if(!ok) throw Error('Unsupported PDF graphics'); }
function numbers(array) { return array?.asArray?.().map(v=>v.asNumber()) ?? []; }
function annotationColor(dict) { const c=numbers(get(dict,'C')); return c.length===3 ? hex(c) : '#000000'; }
function annotationOpacity(dict) { const n=get(dict,'CA'); return n ? Math.max(0,Math.min(1,n.asNumber())) : 1; }
function annotationObjects(pdf,page,box,rotation,add) {
  const annots=page.node.lookup(name('Annots')); if(!annots?.asArray) return; const remaining=[];
  // Annotation coordinates use the unrotated PDF page space. Convert to the
  // same top-left origin used by content-stream objects, then let add() apply
  // the page rotation exactly once.
  const toPoint=(x,y)=>[x,box.height-y];
  for(const ref of annots.asArray()) {
    const d=pdf.context.lookup(ref), subtype=String(get(d,'Subtype')); let item=null;
    const width=get(d,'BS')?.lookup(name('W'))?.asNumber()??1;
    if(subtype==='/Ink') { const paths=(get(d,'InkList')?.asArray?.()??[]).map(row=>{const n=numbers(row);check(n.length>=4&&n.length%2===0);return n.reduce((a,v,i)=>{if(i%2===0)a.push(toPoint(v,n[i+1]));return a},[])}); const points=paths.flat(); if(points.length>1)item=stroke(points,points.map(()=>width),annotationColor(d),annotationOpacity(d)); }
    else if(subtype==='/Line') { const n=numbers(get(d,'L')); if(n.length===4){const points=[toPoint(n[0],n[1]),toPoint(n[2],n[3])];item=stroke(points,points.map(()=>width),annotationColor(d),annotationOpacity(d));} }
    else if(subtype==='/Square'||subtype==='/Circle') { const r=numbers(get(d,'Rect')); if(r.length===4){const a=toPoint(r[0],r[3]),b=toPoint(r[2],r[1]),l=Math.min(a[0],b[0]),t=Math.min(a[1],b[1]),rr=Math.max(a[0],b[0]),bb=Math.max(a[1],b[1]),points=[]; if(subtype==='/Circle')for(let i=0;i<48;i++){const z=i*Math.PI/24;points.push([(l+rr)/2+(rr-l)/2*Math.cos(z),(t+bb)/2+(bb-t)/2*Math.sin(z)])}else points.push([l,t],[rr,t],[rr,bb],[l,bb]);item={kind:'shape',shapeType:subtype==='/Circle'?'ellipse':'rectangle',rect:[l,t,rr,bb],points,closed:true,width,color:annotationColor(d),opacity:annotationOpacity(d),fill:annotationColor(d),fillOpacity:get(d,'IC')?annotationOpacity(d):0};}}
    if(item){add(item,0,0);continue} remaining.push(ref);
  }
  if(remaining.length)page.node.set(name('Annots'),pdf.context.obj(remaining));else page.node.delete(name('Annots'));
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
  const resource=(type,key)=>get(get(resources,type),key.slice(1));
  const stack=[],items=[];
  annotationObjects(pdf,page,box,rotation,(item,from,to)=>items.push({item,from,to}));
  let g={sx:1,sy:1,x:0,y:0,ink:'#000000',fill:'#000000',width:1};
  let args=[],start,textStart=null,shown=false,tm,path=[],simple=true;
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
        nums(4); check(x>=0&&y>=0&&z>0&&t>0&&z<1e6&&t<1e6);
        path=[point(x,y),point(x+z,y),point(x+z,y+t),point(x,y+t)]; simple=false; break;
      case 'c':
        nums(6); simple=false; path.push(point(x,y),point(z,t),point(u,v)); break;
      case 'h': nums(0);simple=false;break;
      case 'S': case 'B': case 'f': case 'F': case 'b': case 's': case 'f*': case 'B*': {
        nums(0);check(path.length);
        const width=g.width*g.sx;
        if(['B','b','f','F'].includes(op)&&path.length>=9&&path.length<=16&&path.every(inside)&&g.sx===g.sy) {
          const vertices=path.filter((_,i)=>i%3===2);
          if(vertices.length>=3) {
            const xs=vertices.map(p=>p[0]), ys=vertices.map(p=>p[1]);
            add({kind:'shape',shapeType:'ellipse',rect:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)],points:vertices,closed:true,width,color:g.ink,opacity:1,fill:g.fill,fillOpacity:1},at,end);
          }
        } else if(['B','b'].includes(op)&&path.length===4&&path.every(inside)&&g.sx===g.sy) {
          const xs=path.map(p=>p[0]), ys=path.map(p=>p[1]);
          add({kind:'shape',shapeType:'rectangle',rect:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)],points:path,closed:true,width, color:g.ink,opacity:1,fill:g.fill,fillOpacity:1},at,end);
        } else if(op==='S'&&simple&&path.length>=2&&path.length<=4096&&path.every(inside)&&g.sx===g.sy&&width>0&&width<=100) {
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
      default: check(false);
    }
  }
  check(!args.length&&!stack.length&&!path.length&&textStart===null);
  if(!items.length) return [];
  // Replace stroke paint with end-path, leaving the rest of the graphics state intact.
  for(const {from,to,item} of items) {
    bytes.fill(32,from,to);
    if(item.kind==='stroke') bytes[from]=110;
  }
  page.node.set(name('Contents'),pdf.context.register(pdf.context.flateStream(bytes)));
  return items.map(x=>x.item);
}

export async function liftPdfObjects(model,pdf) {
  const cache={remaining:64*1024*1024,images:new WeakMap(),fonts:new Map()};
  let unchanged=0;
  for(const [i,page] of model.pages.entries()) {
    page.annotations=await lift(pdf,pdf.getPage(i),cache).catch(()=>[]);
    if(!page.annotations.length) unchanged++;
  }
  model.warnings=[];
  if(unchanged<model.pages.length) {
    model.originalPdf=null;
    model.warnings.push('已提取部分 PDF 对象，其他内容保留在底图。字体、位置和遮挡顺序可能变化');
  }
  if(unchanged) model.warnings.push(unchanged+' 页未提取对象，保留原页');
}
