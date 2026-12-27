import {hiText} from './hinote-text.js';
// Format reference: https://github.com/sduoafvuosbfsdad/Huawei-Notes-Exporter
// Huawei stores gzip JSON inside the ZIP, with big-endian PENCILENGINE attachments.
import {concat, jsonValue} from './archive.js';
import {objectFailure,documentModel, sheet, stroke, hexColor} from './model.js';
import {pageSize, readPdf} from './pdf.js';

async function metadata(bytes, budget) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      budget.metadata -= value.length;
      if (budget.metadata < 0) throw Error('华为笔记元数据过大');
      chunks.push(value);
    }
    return jsonValue(concat(chunks));
  } finally { await reader.cancel().catch(()=>{}); }
}

const widths = new Map([[1,.8],[2,.8],[3,.5],[4,1],[5,.95],[11,1.3],[12,2.7],[13,1.3]]);
const clamp = n => Math.max(0,Math.min(1,n));
function addInk(bytes, page, ratio, warnings, budget) {
  const data = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const uint = i => data.getUint32(i);
  const real = i => {
    const n = data.getFloat32(i);
    if (!Number.isFinite(n)) throw Error('华为笔迹数值无效');
    return n;
  };
  if (bytes.length < 136 || new TextDecoder().decode(bytes.subarray(0,12)) !== 'PENCILENGINE' ||
      ![65536,65537].includes(uint(16))) throw Error('不支持的华为笔迹文件');
  const canvas = uint(128), count = uint(112);
  if (!canvas || canvas > 100000) throw Error('华为画布宽度无效');
  const sx = page.size[0]/canvas, sy = page.size[1]*ratio/canvas;
  let pos = 136;
  for (let i=0; i<count; i++) {
    if (pos+180 > bytes.length || uint(pos)!==48 || uint(pos+4)!==0 ||
        ![65536,65537,65538].includes(uint(pos+8))) throw Error('华为笔迹记录无效');
    const legacy = uint(pos+8)===65536;
    const n = uint(pos+168), start = pos+(legacy?180:184);
    const end = legacy ? pos+48+uint(pos+12) : start+36*n;
    budget.points -= n;
    if (uint(pos+172)!==36 || n>100000 || budget.points<0 || start+36*n>end || end>bytes.length)
      throw Error('华为笔迹采样点过多或数据不完整');
    const pen = uint(pos+116), width = real(pos+144);
    if (width<=0) throw Error('华为笔迹宽度无效');
    const rgb = [132,128,124].map(offset=>Math.round(clamp(real(pos+offset))*255));
    const color = hexColor(rgb[0]*65536+rgb[1]*256+rgb[2]);
    const alpha = clamp(real(pos+136)) || 1;
    const points = [], diameters = [];
    let darkness = 0;
    for (let j=0; j<n; j++) {
      const at = start+36*j+(legacy?4:0);
      const pressure = clamp(real(at+12)), floor = clamp(real(at+24));
      const dynamic = pen===1 || pen===3 || !widths.has(pen);
      const weight = dynamic ? floor+(1-floor)*pressure : 1;
      points.push([real(at)*sx,real(at+4)*sy]);
      diameters.push(Math.max(.35,width*(widths.get(pen)??1)*weight)*(sx+sy)/2);
      darkness += Math.max(.15,clamp(pressure*2.4));
    }
    pos=end;
    if (!n) continue;
    const opacity = pen===4 ? 1-(1-alpha)**8 : pen===11 ? alpha*darkness/n : alpha;
    const ink = stroke(points,diameters,color,opacity);
    if (pen===4) ink.airbrush=true;
    if (pen===11) ink.brush='pencil';
    if (pen===3) ink.brush='fine-pen';
    if ([4,11].includes(pen) || !widths.has(pen)) warnings.add('喷枪、铅笔或特殊笔刷以近似笔迹呈现');
    page.annotations.push(ink);
  }
  const remaining = bytes.length-pos;
  if (remaining<40 || !((uint(pos)===40 && uint(pos+4)===3 && uint(pos+12)===remaining-40) ||
      remaining===40 || remaining===72)) throw Error('华为笔迹尾部不完整');
}

function asset(files, path) {
  const bytes = files.get('files/'+path?.split('/').pop());
  if (!bytes) throw Error('华为笔记缺少引用的附件');
  return bytes;
}

function addElement(item,page,files,warnings) {
  const [w,h]=page.size, scale=item.scale??1;
  const x=(item.positionX+item.width/2)*w, y=(item.positionY+item.height/2)*h;
  const dx=item.width*w*scale/2, dy=item.height*h*scale/2;
  const rotation=(item.angle??0)*180/Math.PI;
  if (![x,y,dx,dy,rotation].every(v=>Math.abs(v)<1e7) || dx<=0 || dy<=0)
    throw Error('华为笔记对象位置或大小无效');
  if (item.elementType===1) {
    page.annotations.push({kind:'image',bytes:asset(files,item.filePath),rect:[x-dx,y-dy,x+dx,y+dy],rotation});
  } else if (item.elementType===0) {
    const content=hiText(item,.0255*w*scale);
    if (!content.text) return;
    const pad=Math.min(.03*w*scale,dx/2,dy/2);
    const fontSize=Math.min(content.fontSize,dy*2-pad);
    // Keep the origin but allow for wider destination fonts and text insets.
    const extra=!rotation && !content.text.includes('\n') ? Math.min(fontSize*.42,Math.max(0,w-x-dx)) : 0;
    page.annotations.push({...content,kind:'text',rotation,fontSize,
      rect:[x-dx+pad,y-dy+pad,x+dx+extra,y+dy+Math.min(pad,Math.max(0,h-y-dy))]});
    warnings.add('华为文字的字体和换行可能变化');
  } else throw Error('未识别的华为页面对象');
}

export async function importHiNote(files,name) {
  const budget={metadata:64*1024**2,points:4000000};
  const warnings=new Set(), records=[], pdfs=new Map();
  let note;
  for (const [path,bytes] of files) {
    if (/^pages\/[^/]+\.jhinote$/i.test(path)) {
      const page=(await metadata(bytes,budget)).customNotePageContent;
      if (!page) throw Error('华为笔记页面元数据缺失');
      if (!page.isDelete) records.push(page);
    } else if (/^[^/]+\.jhinote$/i.test(path) && path!=='custom_md.jhinote') {
      const root=(await metadata(bytes,budget)).customNoteContent;
      if (root && note) throw Error('每次仅支持一本华为笔记');
      if (root) note=root;
    }
  }
  if (!note || !records.length || records.length>3000) throw Error('华为笔记缺少有效文档或页数超限');
  const recordings=audioTracks(files,note,records,warnings);
  const attachments=(note.attachment??[]).filter(a=>!a.isDelete && /\.pdf$/i.test(a.filePath));
  const implicit=attachments.length===1 && !records.some(p=>p.bkgAttachmentId);
  const pages=[];
  records.sort((a,b)=>a.pageNumber-b.pageNumber);
  for (const record of records) {
    const number=record.pageNumber;
    if (!Number.isInteger(number) || number<1 || number===records[pages.length-1]?.pageNumber)
      throw Error('华为笔记页码无效或重复');
    const ratio=record.pageRatio??note.pageRatio??.706;
    let paper=null, size=[595.32,595.32/ratio];
    if (!(ratio>0 && ratio<1000)) throw Error('华为笔记页面比例无效');
    if (record.bkgAttachmentId || implicit) {
      const attachment=implicit ? attachments[0] : attachments.find(a=>a.id===record.bkgAttachmentId);
      if (!attachment) throw Error('华为笔记找不到对应的 PDF 背景');
      if (!pdfs.has(attachment)) pdfs.set(attachment,await readPdf(asset(files,attachment.filePath)));
      const pdf=pdfs.get(attachment), index=implicit ? number-1 : record.bkgAttachmentIndex??0;
      if (!Number.isInteger(index) || index<0 || index>=pdf.getPageCount()) throw Error('华为笔记 PDF 背景页码无效');
      size=pageSize(pdf.getPage(index));
      paper={pdf,index};
    }
    const page=sheet(size,paper);
    if (!paper) {
      const template=record.background??note.background;
      page.paperBackgroundColor=hexColor(record.pageColor??note.pageColor??-1);
      if (template==='base3') Object.assign(page,{paperTemplate:'hinote-grid',
        paperSpacing:size[0]*.05845,paperLineWidth:size[0]*.0013,paperLineColor:'#dddddd'});
      else if (template && template!=='base1') warnings.add('未识别的华为纸张模板仅保留底色');
    }
    const elements=(record.pageElement??[]).filter(e=>!e.isDelete);
    for (const item of elements.sort((a,b)=>a.positionZ-b.positionZ)) {
      try { addElement(item,page,files,warnings); }
      catch (error) { throw objectFailure(pages.length+1,'华为对象 '+String(item.elementType),error.message); }
    }
    for (const a of record.attachment??[]) {
      if (!a.isDelete && /\.bin$/i.test(a.filePath)) addInk(asset(files,a.filePath),page,ratio,warnings,budget);
    }
    pages.push(page);
  }
  return {...documentModel(name,pages),sourceFormat:'hinote',recordings,warnings:[...warnings]};
}

// Only use referenced M4A attachments. Read the movie time scale rather
// than guessing the units of Huawei's recording duration fields.
function movieDuration(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  function scan(start,end,inside) {
    for(let p=start;p+8<=end;) {
      const size=view.getUint32(p), type=view.getUint32(p+4);
      if(size<8 || p+size>end) break;
      if(!inside && type===0x6d6f6f76) return scan(p+8,p+size,true);
      if(inside && type===0x6d766864 && size>=28) {
        const version=bytes[p+8];
        if(version>1 || (version && size<40)) break;
        const at=p+(version?28:20);
        const scale=view.getUint32(at);
        const ticks=version?Number(view.getBigUint64(at+4)):view.getUint32(at+4);
        if(scale && ticks>0 && ticks/scale<86400*30) return ticks/scale;
      }
      p+=size;
    }
  }
  return scan(0,bytes.length,false);
}

function audioTracks(files,note,records,warnings) {
  const tracks=new Map();
  for(const owner of [note,...records]) {
    for(const entry of [...(owner.recordItemEntities??[]),...(owner.attachment??[])]) {
      if(entry.isDelete || !/\.m4a$/i.test(entry.filePath)) continue;
      const name=entry.filePath.split('/').pop(), bytes=files.get('files/'+name);
      const duration=bytes && movieDuration(bytes);
      const recordedAt=Number(entry.createTime);
      if(duration && recordedAt>0 && recordedAt<=8.64e15)
        tracks.set(name,{name,title:entry.title||name.slice(0,-4),bytes,duration,recordedAt});
      else if(!tracks.has(name)) warnings.add('部分华为录音缺少有效附件、时长或日期');
    }
  }
  if((note.recordItemEntities?.length??0)>tracks.size) warnings.add('部分华为录音未识别');
  return [...tracks.values()];
}
