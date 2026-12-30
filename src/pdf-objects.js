import {PDFName, PDFRawStream} from './vendor/pdf-lib.mjs';
import {concat,crc32} from './archive.js';
import {mayOverlap,paintBounds,stroke} from './model.js';
import {imageSize} from './image-size.js';

const name=PDFName.of;
const get=(dict,key)=>dict?.lookup(name(key));
function check(ok) { if(!ok) throw Error('Unsupported PDF graphics'); }
function numbers(array) {
  check(array.size()<=8192);
  return array.asArray().map((_,i)=>array.lookup(i).asNumber());
}
function annotationPaths(d,box,rotation,geometryOnly=false) {
  const type=String(get(d,'Subtype'));
  check(['/Ink','/Line','/Square','/Circle','/PolyLine','/Polygon'].includes(type));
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
  function inkPaths() {
    const list=get(d,'InkList');
    check(list.size()>0&&list.size()<=1500);
    let total=0;
    return list.asArray().map((_,i)=>{
      const row=list.lookup(i);
      check((total+=row.size())<=200000);
      return path(row);
    });
  }
  if(geometryOnly) return type==='/Ink'?inkPaths():[];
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
  // A straight Ink annotation without an appearance uses a flat-ended line
  // in our PDF readback renderer. Preserve that convention through exports.
  if(type==='/Ink') return inkPaths().map(points=>({
    ...ink(points),...(points.length===2 ? {pdfButtStroke:true} : {}),
  }));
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

function pathKey(points) {
  const vertices=points.map(([x,y])=>[Math.round(x*1e5),Math.round(y*1e5)].join(','));
  const forward=vertices.join(' '),reverse=vertices.reverse().join(' ');
  return forward<reverse?forward:reverse;
}

function annotationBounds(dict,{width,height},rotation) {
  try {
    const values=numbers(get(dict,'Rect'));
    if (values.length!==4 || !values.every(Number.isFinite)) return null;
    const [x,y,u,v]=values;
    const display=([px,py])=>rotation===90 ? [py,px] : rotation===180 ? [width-px,py] :
      rotation===270 ? [height-py,width-px] : [px,height-py];
    return paintBounds({points:[display([x,y]),display([u,v])],width:0.25});
  } catch { return null; }
}

// Parse annotations separately. A failed content stream must never consume
// annotations or use byte offset zero as a placeholder for their paint commands.
function liftAnnotations(pdf,page,capacity,contentInk,coincident) {
  const list=page.node.Annots();
  if(!list?.size()) return {items:[],retainedBounds:[]};
  if(list.size()>5000) return null;
  const box=page.getMediaBox(),crop=page.getCropBox(),rotation=(page.getRotation().angle%360+360)%360;
  check([0,90,180,270].includes(rotation)&&!get(page.node,'UserUnit')&&!box.x&&!box.y&&!crop.x&&!crop.y&&crop.width===box.width&&crop.height===box.height);
  const planned=[];
  let budget=100000, geometryBudget=200000;
  let count=0;
  for(const ref of list.asArray()) {
    const dict=pdf.context.lookup(ref);
    const bounds=annotationBounds(dict,box,rotation);
    try {
      if(contentInk.size && String(get(dict,'Subtype'))==='/Ink') {
        const paths=annotationPaths(dict,box,rotation,true);
        geometryBudget-=paths.reduce((sum,path)=>sum+path.length,0);
        if(geometryBudget<0) return null;
        const matches=paths.map(pathKey).filter(key=>contentInk.has(key));
        if(matches.length) {
          for(const key of matches) coincident.add(key);
          planned.push({ref,bounds});
          continue;
        }
      }
      check(budget>0&&count<capacity);
      const paths=annotationPaths(dict,box,rotation);
      budget-=paths.reduce((sum,p)=>sum+p.points.length,0);
      check(budget>=0&&count+paths.length<=capacity);
      count+=paths.length;
      // A malformed Rect can understate the bounds of the reconstructed ink.
      // Include the extracted path extents, or keep unknown bounds conservative.
      const pathBounds=paths.map(paintBounds);
      const paint=bounds && pathBounds.every(Boolean) ? pathBounds.reduce((combined,current)=>
        combined.map((value,axis)=>axis<2?Math.min(value,current[axis]):Math.max(value,current[axis])),bounds) : null;
      planned.push({ref,bounds:paint,paths});
    } catch { planned.push({ref,bounds}); }
  }
  const retainedBounds=[];
  let hasOverlap=false, comparisons=100000;
  for (let i=planned.length-1;i>=0;i--) {
    const entry=planned[i];
    comparisons-=retainedBounds.length;
    if (comparisons<0) return null;
    const overlaps=entry.paths && retainedBounds.some(bounds=>mayOverlap(entry.bounds,bounds));
    if (!entry.paths || overlaps) {
      if (overlaps) hasOverlap=true;
      delete entry.paths;
      retainedBounds.push(entry.bounds);
    }
  }
  const items=planned.flatMap(entry=>entry.paths??[]);
  if(items.length) page.node.set(name('Annots'),pdf.context.obj(planned.filter(entry=>!entry.paths).map(entry=>entry.ref)));
  return {items,retainedBounds,hasOverlap};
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
export async function unpackPdfContent(stream,limit) {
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
  const rgb=await unpackPdfContent(obj,3*w*h);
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
export function* pdfContentTokens(s) {
  const token=/%[^\r\n]*|[\x00\t\n\f\r ]+|<<\s*(?:\/MCID\s+\d{1,10}|\/ActualText\s*(?:<[0-9a-fA-F\s]{0,8192}>|\((?:[^()\\]|\\[\s\S]){0,8192}\)))\s*>>|<([0-9a-fA-F\s]*)>|\((?:[^()\\]|\\[()\\])*\)|\[(?:<[0-9a-fA-F\s]{0,8192}>|\((?:[^()\\]|\\[\s\S]){0,8192}\)|[\s0-9.+-]){0,16384}\]|\/?[a-zA-Z0-9_.+*-]+/y;
  let pos=0,count=0;
  while(pos<s.length) {
    const match=token.exec(s);
    check(match && ++count<=1600000);
    const raw=match[0],start=pos;
    pos=token.lastIndex;
    if(raw.startsWith('%')||!raw.trim()||raw.startsWith('\0')) continue;
    let value=raw;
    if(raw.startsWith('<<')) value={markedProperties:/^<<\s*\/MCID\b/.test(raw) ? 'mcid' : 'actual-text'};
    else if(match[1]!==undefined) {
      const hex=match[1].replace(/\s/g,'');
      check(hex.length<=8192 && hex.length%2===0);
      value={text:hex.replace(/../g,x=>String.fromCharCode(parseInt(x,16)))};
    } else if(raw.startsWith('(')) value={text:raw.slice(1,-1).replace(/\\([()\\])/g,'$1')};
    else if(/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) value=Number(raw);
    yield {value,start,end:pos};
  }
}
const hex=values=>'#'+values.map(v=>Math.round(v*255).toString(16).padStart(2,'0')).join('');
// Identity-H uses two-byte character IDs. Only lift complete mappings with
// known advances, so undecodable runs keep their embedded PDF font.
// Read the PostScript name from the embedded sfnt name table. PDF BaseFont
// names may have subset prefixes, escaped spaces or lossy non-ASCII names.
function rangesRaw(cmap) { return [...cmap.matchAll(/<([\da-f]{4})>\s*<([\da-f]{4})>\s*<([\da-f]{4,})>/gi)].map(m=>[parseInt(m[1],16),parseInt(m[2],16),parseInt(m[3],16)]); }
function sfntPostScriptName(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  check(bytes.length>=12);
  const count=view.getUint16(4);check(count<=256 && 12+16*count<=bytes.length);
  for(let i=0;i<count;i++) {
    const at=12+16*i;
    if(new TextDecoder().decode(bytes.subarray(at,at+4))!=='name') continue;
    const offset=view.getUint32(at+8),length=view.getUint32(at+12);
    check(offset+length<=bytes.length && length>=6);
    const records=view.getUint16(offset+2),base=offset+view.getUint16(offset+4);
    check(6+records*12<=length);
    let candidate;
    for(let j=0;j<records;j++) {
      const pos=offset+6+12*j,platform=view.getUint16(pos),id=view.getUint16(pos+6);
      if(id!==6 || ![0,1,3].includes(platform)) continue;
      const size=view.getUint16(pos+8),start=base+view.getUint16(pos+10);
      check(start>=offset && start+size<=offset+length && size<=512);
      const name=new TextDecoder(platform===1?'latin1':'utf-16be').decode(bytes.subarray(start,start+size));
      if(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/.test(name)) {
        if(platform===3) return name;
        candidate=name;
      }
    }
    if(candidate) return candidate;
  }
}
async function pdfFontName(font,descendant) {
  const descriptor=get(descendant,'FontDescriptor');
  const stream=get(descriptor,'FontFile2');
  if(stream) {
    const embedded=await unpackPdfContent(stream,16*1024*1024);
    const actual=sfntPostScriptName(embedded);
    if(actual) return actual;
  }
  const raw=String(get(descriptor,'FontName')??get(descendant,'BaseFont')??get(font,'BaseFont')).replace(/^\//,'').replace(/#[0-9a-f]{2}/gi,x=>String.fromCharCode(parseInt(x.slice(1),16))).replace(/^[A-Z]{6}\+/, '');
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/.test(raw)?raw:undefined;
}
async function cidMetrics(font) {
  check(String(get(font,'Encoding'))==='/Identity-H');
  const cmap=new TextDecoder().decode(await unpackPdfContent(get(font,'ToUnicode'),2**20));
  const chars=new Map(), charFonts=new Map(), widths=new Map(), cidFonts=new Map();
  let budget=65536;
  for(const [,kind,body] of cmap.matchAll(/beginbf(char|range)([\s\S]*?)endbf\1/g)) {
    const pattern=kind==='char'?/<([\da-f]{4})>\s*<([\da-f]{4})>/gi:/<([\da-f]{4})>\s*<([\da-f]{4})>\s*<([\da-f]{4})>/gi;
    const fonts=kind==='range'?/<([\da-f]{4})>[\s\S]*?<([\da-f]{4})>[\s\S]*?<([0-9a-fA-F]{4,})>/g:null;
    if(kind==='char') for(const m of body.matchAll(/<([\da-f]{4})>\s*<([\da-f]{4})>/gi)) { const cp=parseInt(m[2],16); if(cp<0xd800||cp>0xdfff) charFonts.set(parseInt(m[1],16),String.fromCharCode(cp)); }
    check(!body.includes('['));
    for(const match of body.matchAll(pattern)) {
      const first=parseInt(match[1],16),last=kind==='char'?first:parseInt(match[2],16);
      let code=parseInt(match.at(-1),16);
      for(let id=first;id<=last;id++,code++) {
        check(--budget>=0);
        if(code>=32 && code<65534 && (code<0xd800||code>0xdfff)) chars.set(id,String.fromCharCode(code));
      }
    }
  }
  const descendant=get(font,'DescendantFonts').lookup(0), w=get(descendant,'W');
  budget=65536;
  for(let i=0;i<(w?.size()??0);) {
    let id=w.lookup(i++).asNumber();
    const entry=w.lookup(i++);
    if(entry.asArray) {
      for(const advance of numbers(entry)) { check(--budget>=0); widths.set(id++,advance); }
    } else {
      const last=entry.asNumber(),advance=w.lookup(i++).asNumber();
      for(;id<=last;id++) { check(--budget>=0); widths.set(id,advance); }
    }
  }
  const fontKey=await pdfFontName(font,descendant).catch(()=>undefined);
  for(const [start,end,base] of rangesRaw(cmap)) for(let cid=start;cid<=end;cid++) cidFonts.set(cid,String.fromCharCode(base+cid-start));
  const ranges=[...cmap.matchAll(/<([\da-f]{4})>\s*<([\da-f]{4})>\s*<([\da-f]{4,})>/gi)].map(m=>[parseInt(m[1],16),parseInt(m[2],16),parseInt(m[3],16)]);
  const fontFor=new Map();for(const [cid,text] of chars){const code=[...text].map(c=>c.codePointAt(0));if(code.length===1)fontFor.set(cid,fontKey);}
  return {chars,widths,charFonts,cidFonts,fontKey,fontFor,ranges,fallback:get(descendant,'DW')?.asNumber()??1000};
}

async function lift(pdf,page,cache,contentInk) {
  const box=page.getMediaBox(),crop=page.getCropBox();
  const rotation=(page.getRotation().angle%360+360)%360;
  check([0,90,180,270].includes(rotation) && !box.x && !box.y && !crop.x && !crop.y && crop.width===box.width && crop.height===box.height);
  check(!get(page.node,'Group') && !get(page.node,'UserUnit'));
  const contents=page.node.Contents(),parts=[];
  let limit=8*1024*1024;
  for(const ref of contents?.asArray?.()??[contents]) {
    const bytes=await unpackPdfContent(pdf.context.lookup(ref),limit);
    limit-=bytes.length+1;
    parts.push(bytes,Uint8Array.of(10));
  }
  const bytes=concat(parts),resources=page.node.Resources();
  const commands=new TextDecoder('latin1').decode(bytes);
  const annotationCount=page.node.Annots()?.size()??0;
  const scanInk=annotationCount>0&&annotationCount<=5000;
  const resource=(type,key)=>get(get(resources,type),key.slice(1));
  const stack=[],items=[],shows=[],fontOps=[];
  const defaultColorSpace=components=>resource('ColorSpace',components===3?'/DefaultRGB':'/DefaultGray');

  let g={sx:1,sy:1,b:0,c:0,x:0,y:0,alpha:1,fillAlpha:1,ink:'#000000',fill:'#000000',
    inkComponents:1,fillComponents:1,width:1,dashed:false,cap:0,join:0,Tc:0,Tw:0,Tz:100,Ts:0};
  let args=[],start,textStart=null,liftedShow=null,shown=false,tm,path=[],simple=true;
  let clipPending=false,rectangularPath=false,hasLocalClip=false,hasIccColor=false,hasNonNormalBlend=false;
  let markedDepth=0,hasMarkedContent=false;
  let hasPattern=false,formDraws=0;
  let hasDefaultColorSpace=Boolean(defaultColorSpace(1));
  if (hasDefaultColorSpace) g.ink=g.fill=null;
  let hasClipPaint=false,hasHairline=false;
  let pathBounds=null,currentPoint,subpathStart,hasFillOverlap=false,hasImageOverlap=false;
  const requiresStrokeSuffix=()=>hasLocalClip || hasIccColor || hasDefaultColorSpace || hasNonNormalBlend || hasMarkedContent || hasPattern || formDraws>0 || hasClipPaint;
  const selectDeviceColor=(channel,components)=>{
    const managed=Boolean(defaultColorSpace(components));
    if (managed && !requiresStrokeSuffix() && items.some(({item})=>!item.pdfRoundStroke)) items.length=0;
    hasDefaultColorSpace ||= managed;
    g[channel+'Components']=components;
    g[channel]=managed ? null : '#000000';
  };
  const point=(x,y)=>[g.x+x*g.sx+y*g.c,box.height-g.y-y*g.sy-x*g.b];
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
    if(markedDepth || g.nonNormalBlend || (requiresStrokeSuffix() && item.kind!=='stroke') || (cache.preservePdfText && item.kind==='text')) return;
    check(items.length<20000);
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
    const bounds=paintBounds(item);
    if(g.localClip) {
      const clip=g.clipBounds;
      if(!clip || !bounds || bounds[0]<=clip[0] || bounds[1]<=clip[1] || bounds[2]>=clip[2] || bounds[3]>=clip[3]) return;
    }
    items.push({item,from,to,bounds});
  };
  const retainCoveredStrokes=cover=>{
    // A stroke also stays in the PDF when moving it would place it above
    // another, later stroke that must remain below the covering object.
    const retainedBounds=[cover];
    let remainingChecks=100000;
    for (let i=items.length-1;i>=0;i--) {
      const {item,bounds}=items[i];
      remainingChecks-=retainedBounds.length;
      if (remainingChecks<0 || !item.pdfRoundStroke) {
        items.length=0;
        return;
      }
      if (retainedBounds.some(other=>mayOverlap(bounds,other))) {
        retainedBounds.push(bounds);
        items[i]=null;
      }
    }
    if (retainedBounds.length>1) {
      let next=0;
      for (const entry of items) if (entry) items[next++]=entry;
      items.length=next;
    }
  };
  const includePathPoint=coordinate=>{
    const [x,y]=display(coordinate);
    if(!pathBounds) pathBounds=[x,y,x,y];
    else {
      pathBounds[0]=Math.min(pathBounds[0],x);
      pathBounds[1]=Math.min(pathBounds[1],y);
      pathBounds[2]=Math.max(pathBounds[2],x);
      pathBounds[3]=Math.max(pathBounds[3],y);
    }
  };
  for(const {value:op,start:at,end} of pdfContentTokens(commands)) {
    if(typeof op!=='string'||op.startsWith('/')||op.startsWith('[')) {
      if(!args.length) start=at;
      check(args.length<6); args.push(op); continue;
    }
    const a=args;args=[];
    if(clipPending && !/^(?:n|[SsFfBb]|[fBb]\*)$/.test(op)) return null;
    const candidatesBefore=items.length;
    let disjointPaint=false;
    const nums=n=>check(a.length===n && a.every(x=>Number.isFinite(x)&&Math.abs(x)<1e7));
    const [x,y,z,t,u,v]=a;
    switch(op) {
      case 'BMC': case 'BDC':
        check(a.length===(op==='BDC'?2:1) && typeof x==='string' && x.startsWith('/') &&
          (op==='BMC' || (y?.markedProperties==='mcid' || (x==='/Span' && y?.markedProperties==='actual-text'))) && markedDepth<100);
        markedDepth++;
        hasMarkedContent=true;
        items.length=0;
        break;
      case 'EMC': nums(0);check(markedDepth);markedDepth--;break;
      case 'q': nums(0);check(stack.length<100);stack.push({...g});break;
      case 'Q': nums(0);check(stack.length);g=stack.pop();break;
      case 'cm':
        nums(6);check(!path.length);
        g={...g,x:g.x+g.sx*u+g.c*v,y:g.y+g.b*u+g.sy*v,
          sx:g.sx*x+g.c*y,b:g.b*x+g.sy*y,c:g.sx*z+g.c*t,sy:g.b*z+g.sy*t};
        break;
      case 'gs': {
        const state=resource('ExtGState',x);
        check(state && state.keys().every(k=>['/Type','/CA','/ca','/BM'].includes(String(k))));
        const blend=get(state,'BM');
        if(blend!==undefined) {
          check(blend instanceof PDFName);
          g.nonNormalBlend=!['/Normal','/Compatible'].includes(String(blend));
          if(g.nonNormalBlend) {
            if (!requiresStrokeSuffix()) {
              // Only bounded, round strokes are eligible across retained paint.
              if (items.some(({item})=>!item.pdfRoundStroke)) items.length=0;
            }
            hasNonNormalBlend=true;
          }
        }
        g.alpha=get(state,'CA')?.asNumber()??g.alpha;
        g.fillAlpha=get(state,'ca')?.asNumber()??g.fillAlpha;
        break;
      }
      case 'cs': case 'CS': {
        check(a.length===1 && typeof x==='string' && x.startsWith('/'));
        const channel=op==='cs'?'fill':'ink';
        const definition=resource('ColorSpace',x);
        const space=String(definition??x);
        if(space==='/Pattern') {
          hasPattern=true;
          items.length=0;
          g[channel+'Components']='pattern';
          g[channel]=null;
          break;
        }
        if(String(definition?.lookup?.(0))==='/ICCBased') {
          const profile=definition.lookup(1);
          const components=get(profile?.dict,'N')?.asNumber();
          check(profile instanceof PDFRawStream && [1,3,4].includes(components));
          // DeviceRGB alternates do not describe the ICC transform. Keep
          // profile-managed paints in the PDF with their original resources.
          // Enter conservative extraction mode once. Later color space selections
          // only change state. The ensuing paint determines overlap.
          if (!requiresStrokeSuffix()) items.length=0;
          hasIccColor=true;
          g[channel+'Components']=components;
          g[channel]=null;
          break;
        }
        const components=space==='/DeviceRGB'?3:space==='/DeviceGray'?1:0;
        if(!components) throw Object.assign(Error('Unsupported PDF color space'),{pdfOperator:op});
        selectDeviceColor(channel,components);
        break;
      }
      case 'ri':
        // Keep the intent operator in the PDF. Profile-managed paints stay
        // in that same stream, and device-color strokes use raw components.
        check(a.length===1 && ['/AbsoluteColorimetric','/RelativeColorimetric','/Saturation','/Perceptual'].includes(x));
        break;
      case 'sc': case 'SC': case 'scn': case 'SCN':
      case 'rg': case 'RG': case 'g': case 'G': {
        const channel=op===op.toLowerCase()?'fill':'ink';
        if(op.length===1 || op.toLowerCase()==='rg') {
          const components=op.length===1?1:3;
          selectDeviceColor(channel,components);
        }
        if(g[channel+'Components']==='pattern') {
          check(op.toLowerCase()==='scn' && a.length===1 && typeof x==='string' && x.startsWith('/'));
          const pattern=resource('Pattern',x);
          check(pattern instanceof PDFRawStream && get(pattern.dict,'PatternType')?.asNumber()===1 &&
            get(pattern.dict,'PaintType')?.asNumber()===1);
          break;
        }
        nums(g[channel+'Components']);check(a.every(n=>n>=0&&n<=1));
        if(g[channel]!==null) g[channel]=hex(a.length===1?[x,x,x]:a);
        break;
      }
      case 'w': nums(1);g.width=x;break;
      case 'd': {
        check(a.length===2 && typeof x==='string' && x.startsWith('[') && Number.isFinite(y));
        const pattern=x.slice(1,-1).trim();
        const lengths=pattern ? pattern.split(/\s+/).map(Number) : [];
        check(lengths.every(n=>Number.isFinite(n)&&n>=0) && (!lengths.length || lengths.some(n=>n>0)));
        g.dashed=lengths.length>0;
        break;
      }
      case 'J': case 'j':
        nums(1);check([0,1,2].includes(x));g[op==='J'?'cap':'join']=x;break;
      case 'M': nums(1);break;
      case 'm':
        nums(2);rectangularPath=false;if(path.length>1) simple=false;if(simple) path=[];
        currentPoint=subpathStart=point(x,y);path.push(currentPoint);includePathPoint(currentPoint);break;
      case 'l':
        nums(2);check(path.length);rectangularPath=false;
        currentPoint=point(x,y);path.push(currentPoint);includePathPoint(currentPoint);break;
      case 're':
        nums(4);
        rectangularPath=!path.length && !!z && !!t && !g.b && !g.c;
        if(path.length) simple=false;
        currentPoint=subpathStart=point(x,y);
        const corners=[currentPoint,point(x+z,y),point(x+z,y+t),point(x,y+t)];
        path.push(...corners,currentPoint);
        corners.forEach(includePathPoint);
        break;
      case 'c': case 'v': case 'y': {
        nums(op==='c'?6:4);check(path.length);
        rectangularPath=false;
        const p=currentPoint,last=op==='c'?point(u,v):point(z,t);
        const q=op==='v'?p:point(x,y),r=op==='y'?last:op==='v'?point(x,y):point(z,t);
        // The control hull bounds the painted curve even on compound paths.
        for(const coordinate of [q,r,last]) includePathPoint(coordinate);
        if(simple) flattenCurve(path,p,q,r,last);
        currentPoint=last;
        break;
      }
      case 'h': nums(0);check(path.length);currentPoint=subpathStart;path.push(currentPoint);break;
      case 'n': nums(0);path=[];pathBounds=null;simple=true;rectangularPath=false;clipPending=false;break;
      case 'W': case 'W*': {
        nums(0);check(path.length && !clipPending);
        const fullPage=rectangularPath && path.length===5 &&
          Math.min(path[0][0],path[2][0])<=0 && Math.max(path[0][0],path[2][0])>=box.width &&
          Math.min(path[0][1],path[2][1])<=0 && Math.max(path[0][1],path[2][1])>=box.height;
        if(!fullPage) {
          // Only a rectangular clip can prove that the entire painted stroke
          // is visible. Intersect nested clips and propagate unknown clips.
          let bounds=rectangularPath && path.length===5 ? pathBounds : null;
          if(bounds && g.localClip) {
            bounds=g.clipBounds && bounds.map((value,index)=>
              (index<2?Math.max:Math.min)(value,g.clipBounds[index]));
          }
          g.clipBounds=bounds;
          g.localClip=true;
          hasLocalClip=true;
          items.length=0;
        }
        clipPending=true;
        break;
      }
      case 'S': case 'B': case 'f': case 'F': case 'b': case 's': case 'f*': case 'B*': case 'b*': {
        nums(0);check(path.length);
        if(!clipPending && ['f','F','f*'].includes(op) && items.length) {
          const cover=pathBounds?.map((value,index)=>value+(index<2?-0.25:0.25));
          // Native objects are drawn above the PDF, so keep the earlier
          // sequence in place if moving it could expose covered paint.
          if(items.some(({bounds})=>mayOverlap(bounds,cover))) {
            hasFillOverlap=true;
            if (requiresStrokeSuffix()) retainCoveredStrokes(cover);
            else items.length=0;
          } else disjointPaint=true;
        }
        // The same path can paint and establish a clip. Removing its paint
        // operator would also change when the new clip takes effect.
        if(clipPending) {
          hasClipPaint=true;
          items.length=0;
        }
        const scale=Math.hypot(g.sx,g.b),width=g.width*scale;
        const uniform=Math.abs(scale-Math.hypot(g.c,g.sy))<scale*1e-4 && Math.abs(g.sx*g.c+g.b*g.sy)<scale*scale*1e-4;
        if(op==='s') path.push(path[0]);
        // A zero-width stroke paints a device-dependent hairline. There is no
        // fixed page-space bound for safely moving earlier ink above it.
        if (g.width===0 && !['f','F','f*'].includes(op)) {
          hasHairline=true;
          items.length=0;
        }
        // Preserve filled paths including compound glyphs and holes.
        if((op==='S'||op==='s')&&simple&&path.length>=2&&path.length<=4096&&path.every(inside)&&uniform&&g.alpha>0&&g.alpha<=1&&width>0&&width<=100) {
          if(scanInk) {
            check(contentInk.size<20000);
            contentInk.add(pathKey(path.map(display)));
          }
          // Native ink uses rounded ends and turns. Preserve incompatible
          // outlines in the PDF when lifting strokes from clipped pages.
          const rounded=g.cap===1 && (path.length===2 || g.join===1);
          const radius=width/2;
          const withinPage=()=>path.every(([x,y])=>x>=radius && x<=box.width-radius &&
            y>=radius && y<=box.height-radius);
          if(!clipPending && g.ink!==null && !g.dashed && (!requiresStrokeSuffix() || rounded && withinPage())) {
            const item=stroke(path,path.map(()=>width),g.ink,g.alpha);
            if (rounded) item.pdfRoundStroke=true;
            add(item,at,end);
          }
        }
        // A retained round stroke can affect only its control hull expanded
        // by the pen radius. Unknown caps, joins and clips use the fallback.
        if (!clipPending && items.length && items.length===candidatesBefore && simple &&
            (op==='S' || op==='s') && uniform && width>0 && g.cap===1 &&
            (path.length===2 || g.join===1) && pathBounds) {
          const margin=width/2+0.25;
          retainCoveredStrokes(pathBounds.map((value,i)=>value+(i<2?-margin:margin)));
          disjointPaint=true;
        }
        // An unlifted stroked path may cover earlier candidates even on a
        // page without special graphics state. Unknown bounds keep the order.
        if (!disjointPaint && items.length===candidatesBefore && !['f','F','f*'].includes(op)) items.length=0;
        path=[];pathBounds=null;simple=true;rectangularPath=false;clipPending=false;break;
      }
      case 'BT': nums(0);check(textStart===null);textStart=at;liftedShow=null;shown=false;tm=null;break;
      case 'Tf': check(a.length===2&&x.startsWith('/')&&y>0);g.font=resource('Font',x);g.fontOp={key:x,start,end};fontOps.push(g.fontOp);g.size=y;break;
      case 'TL': nums(1);break;
      case 'Tc': case 'Tw': case 'Tz': case 'Ts':
        nums(1);g[op]=x;break;
      case 'Tm': nums(6);tm=a;liftedShow=null;break;
      case 'T*': nums(0);tm=null;liftedShow=null;break;
      case 'TJ': case 'Tj': {
        shows.push({start,font:g.fontOp});
        // A retained show inherits the text advance from the preceding show.
        // Keep that preceding operator too if nothing reset the text matrix.
        if(liftedShow!==null) {
          while(items.at(-1)?.from===liftedShow) items.pop();
          liftedShow=null;
        }
        // The native text model cannot represent these PDF layout controls.
        // Leave both their operators and the affected text in the background.
        if(cache.preservePdfText || g.Tc!==0 || g.Tw!==0 || g.Tz!==100 || g.Ts!==0) break;
        if(g.font && String(get(g.font,'Encoding'))==='/Identity-H') {
          if(op==='TJ' && (typeof x!=='string'||!x.startsWith('['))) break;
          check(textStart!==null && a.length===1); if(shown && !tm) break;
          shown=true;
          if(op==='TJ' && (x.length>16384 || !/^\[(?:\s|<\s*(?:[\da-f]{4}\s*)*>)*\]$/i.test(x))) break;
          const raw=op==='TJ'?x.replace(/[\[\]<>\s]/g,''):Array.from(x.text,c=>c.charCodeAt(0).toString(16).padStart(2,'0')).join('');
          if(!tm || tm[0]!==1||tm[1]||tm[2]||Math.abs(tm[3])!==1||g.b||g.c||g.sx!==g.sy*tm[3]||g.fillAlpha!==1||!raw.length||raw.length%4||raw.length>8192) break;
          if(!cache.fonts.has(g.font)) cache.fonts.set(g.font,await cidMetrics(g.font).catch(()=>null));
          const metrics=cache.fonts.get(g.font);
          if(!metrics) break;
          const ids=raw.match(/.{4}/g).map(h=>parseInt(h,16));
          if(!ids.every(id=>metrics.chars.has(id))) break;
          const fontSize=g.size*g.sx,[left,baseline]=point(tm[4],tm[5]),top=baseline-.88*fontSize;
          // One text-show operator is removed as a unit. If any glyph or
          // run cannot be represented, leave the entire operator in the PDF.
          const firstItem=items.length;
          let complete=true,run=[],cursor=left;
          const flush=()=>{if(!run.length)return;const text=run.map(x=>x.text).join(''),right=cursor;
            if(!text.trim()) {run=[];return;}
            const before=items.length;
            if(right>run[0].x&&fontSize>=2&&fontSize<=200&&run[0].x>=0&&right<=box.width&&top>=box.width/100&&baseline+.3*fontSize<=box.height)
              add({kind:'text',text,fontSize,fontKey:run[0].font,pdfCid:true,pdfFontMatched:!!run[0].font,color:g.fill,opacity:1,rect:[run[0].x,top,right+.12*fontSize,top+1.25*fontSize]},start,end);
            if(items.length===before) complete=false;
            run=[];};
          for(const id of ids){const width=(metrics.widths.get(id)??metrics.fallback)*fontSize/1000,unicode=metrics.chars.get(id),font=metrics.fontFor?.get(id)??metrics.fontKey??'PingFangSC-Regular';
            if(!unicode||!Number.isFinite(width)||width<=0||width>fontSize*4){complete=false;break;}
            if(run.length&&font!==run[0].font)flush();if(!run.length)run.push({x:cursor,font,text:unicode});else run.push({font,text:unicode});cursor+=width;}
          if(complete) flush();
          if(!complete) items.length=firstItem;
          break;
        }
        if(op==='TJ' || shown) { shown=true;break; }
        check(textStart!==null && a.length===1 && typeof x.text==='string');
        shown=true;
        const family=String(get(g.font,'BaseFont')).slice(1);
        if(!g.b&&!g.c&&g.fillAlpha===1&&tm && tm.slice(0,4).join() === '1,0,0,1' && g.sx===g.sy && /^[ -~]{1,2048}$/.test(x.text) &&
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
        break;
      }
      case 'ET': nums(0);check(textStart!==null);textStart=null;break;
      case 'Do': {
        check(a.length===1&&x.startsWith('/'));
        const obj=resource('XObject',x);
        const subtype=String(get(obj?.dict,'Subtype'));
        if(subtype==='/Form') {
          // A form is clipped to its own BBox. Check it in page space before
          // moving any earlier paint above it, including transparency groups.
          formDraws++;
          const box=get(obj.dict,'BBox');
          const matrix=get(obj.dict,'Matrix');
          if (items.length && !get(obj.dict,'OC') && box?.size?.()===4 &&
              (!matrix || matrix.size?.()===6)) {
            const [left,bottom,right,top]=numbers(box);
            const [a,b,c,d,e,f]=matrix ? numbers(matrix) : [1,0,0,1,0,0];
            if (left<right && bottom<top) {
              const corners=[[left,bottom],[left,top],[right,bottom],[right,top]]
                .map(([x,y])=>display(point(a*x+c*y+e,b*x+d*y+f)));
              const bounds=paintBounds({points:corners,width:0.25});
              retainCoveredStrokes(bounds);
              disjointPaint=true;
            }
          }
          if (!disjointPaint) items.length=0;
          break;
        }
        if(!requiresStrokeSuffix()&&!g.b&&!g.c&&g.sx>0&&g.sy>0&&g.fillAlpha===1&&subtype==='/Image' && inside(point(0,1)) && g.x+g.sx<=box.width && g.y>=0) {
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
        if(subtype==='/Image' && items.length && items.length===candidatesBefore && !get(obj.dict,'OC')) {
          // A retained image can hide earlier paint even when it cannot be
          // decoded as a native image. Its transformed unit square bounds it.
          const points=[[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>display(point(x,y)));
          const bounds=paintBounds({points,width:0.25});
          if(items.some(item=>mayOverlap(item.bounds,bounds))) {
            hasImageOverlap=true;
            if (requiresStrokeSuffix()) retainCoveredStrokes(bounds);
            else items.length=0;
          } else disjointPaint=true;
        }
        break;
      }
      default:
        throw Object.assign(Error('Unsupported PDF graphics operator'),{pdfOperator:op});
    }
    if(op==='TJ' || op==='Tj') {
      if(items.at(-1)?.from===start) liftedShow=start;
      tm=null;
    }
    // Native ink sits above the PDF. On pages with clipping, ICC or blending, lift only a suffix
    // of strokes unless later retained paint is proven disjoint.
    if(requiresStrokeSuffix() && !disjointPaint && items.length===candidatesBefore &&
        /^(?:[SsFfBb]|[fBb]\*|T[Jj]|Do)$/.test(op)) items.length=0;
  }
  check(!stack.length && !args.length && !markedDepth && textStart===null);
  // A local clip can change what would be visible after moving content above the paper.
  return clipPending ? null : {items,bytes,resources,shows,fontOps,annotationCount,
    strokeSuffixOnly:requiresStrokeSuffix(),hasIccColor,hasNonNormalBlend,hasMarkedContent,hasPattern,hasFillOverlap,hasImageOverlap,formDraws,hasDefaultColorSpace,hasHairline};
}

function applyContentLift(pdf,page,cache,plan,coincident,retainedBounds) {
  if(!plan || (plan.strokeSuffixOnly && coincident.size)) return [];
  const {bytes,resources,shows,fontOps,annotationCount,items:planned}=plan;
  let comparisons=100000;
  const items=[];
  const covers=[...retainedBounds];
  for (let i=planned.length-1;i>=0;i--) {
    const entry=planned[i];
    comparisons-=covers.length;
    if (comparisons<0) return [];
    if ((entry.item.kind==='stroke' && coincident.size && coincident.has(pathKey(entry.item.points))) ||
        covers.some(bounds=>mayOverlap(entry.bounds,bounds))) {
      covers.push(entry.bounds);
    } else items.push(entry);
  }
  items.reverse();
  if (items.length<planned.length && retainedBounds.length) plan.hasAnnotationOverlap=true;
  if(!items.length) return [];
  // Replace stroke paint with end-path, leaving the rest of the graphics state intact.
  for(const {from,to,item} of items) {
    bytes.fill(32,from,to);
    if(item.kind==='stroke') bytes[from]=110;
  }
  // Localize inherited resources before pruning unused font subsets.
  if(cache.trimFonts && !annotationCount && !get(resources,'XObject')?.keys().length && !get(resources,'Pattern')?.keys().length) {
    const lifted=new Set(items.filter(e=>e.item.kind==='text').map(e=>e.from));
    const used=new Set(shows.filter(e=>!lifted.has(e.start)).map(e=>e.font?.key));
    const local=resources.clone(), fonts=get(resources,'Font')?.clone();
    if(fonts && !used.has(undefined)) {
      for(const op of fontOps) if(!used.has(op.key)) bytes.fill(32,op.start,op.end);
      for(const key of fonts.keys()) if(!used.has(String(key))) fonts.delete(key);
      local.set(name('Font'),fonts);
      page.node.set(name('Resources'),local);
    }
  }
  page.node.set(name('Contents'),pdf.context.register(pdf.context.flateStream(bytes)));
  return items.map(x=>x.item);
}

export async function liftPdfObjects(model,pdf,{preservePdfText=false,trimFonts=false}={}) {
  const cache={trimFonts,preservePdfText,remaining:64*1024*1024,images:new WeakMap(),fonts:new Map()};
  let unchanged=0;
  model.warnings=[];
  model.pdfInkFallbacks=[];
  model.pdfContentFallbacks=[];
  for(const [i,page] of model.pages.entries()) {
    const pdfPage=pdf.getPage(i), contentInk=new Set(), coincident=new Set();
    const plan=await lift(pdf,pdfPage,cache,contentInk).catch(error=>{
      const operator=error?.pdfOperator;
      model.pdfContentFallbacks.push({page:i+1,reason:operator ? 'unsupported-operator' : 'unsupported-content',
        ...(/^[A-Za-z][A-Za-z*]{0,15}$/.test(operator??'') ? {operator} : {})});
      return null;
    });
    if(plan?.hasHairline) model.pdfContentFallbacks.push({page:i+1,reason:'device-hairline-preserved-in-background'});
    if(plan?.hasDefaultColorSpace) model.pdfContentFallbacks.push({page:i+1,reason:'default-color-space-preserved-in-background'});
    if(plan?.hasIccColor) model.pdfContentFallbacks.push({page:i+1,reason:'icc-color-preserved-in-background'});
    if(plan?.hasMarkedContent) model.pdfContentFallbacks.push({page:i+1,reason:'marked-content-preserved-in-background'});
    if(plan?.formDraws) model.pdfContentFallbacks.push({page:i+1,reason:'form-content-preserved-in-background',formDraws:plan.formDraws});
    if(plan?.hasPattern) model.pdfContentFallbacks.push({page:i+1,reason:'pattern-preserved-in-background'});
    if(plan?.hasFillOverlap) model.pdfContentFallbacks.push({page:i+1,reason:'ink-under-fill-preserved-in-background'});
    if(plan?.hasImageOverlap) model.pdfContentFallbacks.push({page:i+1,reason:'objects-under-image-preserved-in-background'});
    if(plan?.hasNonNormalBlend) model.pdfContentFallbacks.push({page:i+1,reason:'blend-mode-preserved-in-background'});
    let annotations=null;
    try {
      annotations=liftAnnotations(pdf,pdfPage,20000-(plan?.items.length??0),contentInk,coincident);
    } catch { /* Leave an unreadable annotation array intact. */ }
    page.annotations=annotations?[...applyContentLift(pdf,pdfPage,cache,plan,coincident,annotations.retainedBounds),...annotations.items]:[];
    if (plan?.hasAnnotationOverlap || annotations?.hasOverlap) model.pdfContentFallbacks.push({page:i+1,reason:'objects-under-annotation-preserved-in-background'});
    if(!annotations) coincident.clear();
    if(coincident.size) model.pdfInkFallbacks.push({page:i+1,type:'Ink',paths:coincident.size,
      reason:'笔迹同时存在于 PDF 页面和墨迹批注，均保留在底图'});
    if(!page.annotations.length) unchanged++;
  }
  if(unchanged<model.pages.length) {
    model.extractedPdf=true;
    model.originalPdf=null;
    model.warnings.push('已提取部分 PDF 对象，其他内容保留在底图。字体、位置和遮挡顺序可能变化');
  }
  if(unchanged) model.warnings.push(unchanged+' 页未提取对象，保留原页');
}
