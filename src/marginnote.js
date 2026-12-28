import {findBlanks,insertBlanks,mindPage} from './margin-layout.js';
import {documentModel, objectFailure, sheet, stroke} from './model.js';
import {keyedValues} from './objects.js';
import {Wire} from './wire.js';
import {liftPdfObjects} from './pdf-objects.js';
import {readPdf, pageSize} from './pdf.js';
import {marginPdfFingerprint,marginCardFingerprint} from './marginnote-export.js';
export {exportMarginNote} from './marginnote-export.js';

const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
// PencilKit wrd v1. Each point starts with two little-endian floats.
export function pencilPaths(bytes) {
  if (bytes[4]!==1 || bytes[5]!==0) throw Error('未知绘图版本');
  const drawing=new Wire(bytes.subarray(6));
  const inks=drawing.all(4).map(raw=>new Wire(raw).sub(1));
  let remaining=1000000;
  return drawing.all(5).map(raw=>{
    const s=new Wire(raw), path=s.sub(5), matrix=s.sub(7), ink=inks[s.num(4)];
    const n=path.num(3), data=view(path.data(7)), stride=data.byteLength/n;
    if(!Number.isInteger(n)||n<1||n>100000||(remaining-=n)<0||![12,14,16,18,20].includes(stride)||!ink) throw Error('未知笔画格式');
    const a=matrix.num(1,1), b=matrix.num(2), c=matrix.num(3), d=matrix.num(4,1);
    const width=view(path.data(6)).getFloat32(0,true)*Math.hypot(a,b);
    const points=Array.from({length:n},(_,i)=>{
      const x=data.getFloat32(i*stride,true), y=data.getFloat32(i*stride+4,true);
      return [a*x+c*y+matrix.num(5), b*x+d*y+matrix.num(6)];
    });
    const color='#'+[1,2,3].map(k=>Math.round(Math.max(0,Math.min(1,ink.num(k)))*255).toString(16).padStart(2,'0')).join('');
    return stroke(points,points.map(()=>width),color,Math.max(0,Math.min(1,ink.num(4,1))));
  });
}

// Preserve relative placement inside each drawing, including negative margins.
function drawingPage(paths) {
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(const line of paths) for(const [x,y] of line.points) {
    l=Math.min(l,x); t=Math.min(t,y); r=Math.max(r,x); b=Math.max(b,y);
  }
  const scale=Math.min(2,535/Math.max(1,r-l),780/Math.max(1,b-t));
  for(const line of paths) {
    line.points=line.points.map(([x,y])=>[30+(x-l)*scale,30+(y-t)*scale]);
    line.width*=scale;
  }
  return sheet([595,842],null,paths);
}

function bounds(lines) {
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const line of lines) for(const [x,y] of line.points) {
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
  }
  return {left,top,right,bottom};
}

// A picture excerpt references an archived PNG by its media key.
function excerptKey(raw) {
  try {
    const {root,value}=keyedValues(raw);
    const index=root['NS.keys'].findIndex(k=>value(k)==='paint');
    const key=value(root['NS.objects'][index]);
    if(typeof key==='string'&&key.length===32) return key;
  } catch {}
}

function picture(raw) {
  const {root}=keyedValues(raw),bytes=root?.['NS.data']??root;
  if(!(bytes instanceof Uint8Array)||bytes.length<33) throw Error();
  const png=view(bytes);
  if(png.getUint32(0)!==0x89504e47||png.getUint32(4)!==0x0d0a1a0a||png.getUint32(12)!==0x49484452) throw Error();
  const width=png.getUint32(16),height=png.getUint32(20);
  if(!width||!height||width*height>16000000) throw Error();
  const scale=Math.min(1,300/width,500/height);
  return {bytes,w:width*scale,h:height*scale};
}

async function appendNotes(db,pages,warnings,documents,cardRecords) {
  const query=sql=>db.exec(sql)[0]?.values??[];
  const books=new Map(), flattenedCards=new Map(), nativeTextCards=new Map();
  const bookColumns=new Set(query('PRAGMA table_info(ZBOOKCONFIG)').map(row=>row[1]));
  const optionsColumn=bookColumns.has('ZOPTIONS')?'ZOPTIONS':'NULL';
  const missing=[];
  for(const [short,long,title,options] of query(`SELECT ZMD5,ZMD5LONG,ZTITLE,${optionsColumn} FROM ZBOOKCONFIG`)) {
    let config;
    try { config=JSON.parse(options); } catch {}
    const matches=documents.filter(d=>d.name===title);
    if(!matches.length) matches.push(...documents.filter(d=>d.name===title?.replace(/ \d+$/,'')));
    if(matches.length===1) {
      const [doc]=matches, marker=config?.noteDeskFlattenedCards;
      const native=config?.noteDeskNativeTextCards;
      const nativeMarker=native?.version===2 && native.pdf===short && native.cards && native.pdf===marginPdfFingerprint(doc.bytes) ? native.cards : null;
      const cards=marker?.version===1 && marker.pdf===short && marker.cards &&
        marker.pdf===marginPdfFingerprint(doc.bytes) ? marker.cards : null;
      for(const key of [short,long]) if(key) {
        books.set(key,doc);
        if(cards) flattenedCards.set(key,cards);
        if(nativeMarker) nativeTextCards.set(key,nativeMarker);
      }
    }
    if(matches.length!==1 && title) {
      const maxPageNo=config?.maxPageNo;
      if(Number.isInteger(maxPageNo) && maxPageNo>0) {
        const reason=matches.length?'存在多个同名 PDF，无法确定源文档':'备份中缺少对应的 PDF 文档';
        missing.push({page:null,type:'MarginNote PDF 底图',document:title,reason});
      }
    }
  }
  if(missing.length) {
    const first=missing[0];
    const error=objectFailure(first.page,first.type,first.document+' · '+first.reason);
    error.objectIssues=missing;
    throw error;
  }
  const blanks=findBlanks(query,books),groups=new Map(),nodes=new Map(),seen=new Map();
  const columns=new Set(query('PRAGMA table_info(ZBOOKNOTE)').map(row=>row[1]));
  const extra=['ZMINDPOS','ZHIGHLIGHT_PIC','ZENDPOS','ZMEDIA_LIST','ZHIGHLIGHTS','ZNOTES'].map(k=>columns.has(k)?k:'NULL').join(',');
  const relatedCards=new Set();
  if(flattenedCards.size || nativeTextCards.size) {
    for (const [parent,links] of query('SELECT ZGROUPNOTEID,ZMINDLINKS FROM ZBOOKNOTE')) {
      if(parent) relatedCards.add(parent);
      for(const link of links?.split('|')??[]) if(link) relatedCards.add(link);
    }
    if(query('PRAGMA table_info(ZTOPIC)').some(row=>row[1]==='ZMINDLINKS') &&
        query('SELECT 1 FROM ZTOPIC WHERE length(ZMINDLINKS)>0 LIMIT 1').length) { flattenedCards.clear(); nativeTextCards.clear(); }
  }
  let skippedCards=0;
  const pictures=new Map(),standalone=Symbol();
  const sourcePage=(book,no)=>books.get(book)?.pages[no-1] ? books.get(book).start+no : (no || null);
  function collect(node,key) {
    if(!key) return;
    if(!pictures.has(key)) pictures.set(key,new Set());
    pictures.get(key).add(node);
  }
  for(const [type,topic,id,book,no,end,title,quote,note,links,parent,pos,mindPos,pic,endPos,media,highlights,notes] of query('SELECT ZTYPE,ZTOPICID,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,ZNOTETITLE,ZHIGHLIGHT_TEXT,ZNOTES_TEXT,ZMINDLINKS,ZGROUPNOTEID,ZSTARTPOS,'+extra+' FROM ZBOOKNOTE WHERE ZTYPE IN (7,256) ORDER BY ZTYPE DESC,CASE WHEN length(ZGROUPNOTEID)>0 THEN 1 ELSE 0 END,Z_PK')) {
    const document=books.get(book);
    if (cardRecords && type===256 && id && document?.pages[no-1]) {
      cardRecords.set(id,cardRecords.has(id) ? null : {page:document.start+no,endPage:document.start+end,text:note,start:pos,end:endPos});
    }
    const nativeStyle=nativeTextCards.get(book)?.[id];
    if(type===256 && nativeStyle && !quote && !links && !parent && !pic && !media && !highlights && !notes && !relatedCards.has(id)) {
      const page=books.get(book)?.pages[no-1];
      const start=pos?.split(',').map(Number), finish=endPos?.split(',').map(Number);
      if(page && start?.length===2 && finish?.length===2 && start.every(Number.isFinite) && finish.every(Number.isFinite) && typeof note==='string' && note.length) {
        page.annotations.push({kind:'text',text:note,rect:[start[0],start[1],finish[0],finish[1]],fontKey:nativeStyle.fontKey||'PingFangSC-Regular',fontSize:nativeStyle.fontSize||12,color:nativeStyle.color||'#000000',opacity:nativeStyle.opacity??1});
        continue;
      }
    }
    const card=flattenedCards.get(book)?.[id];
    if(type===256 && typeof card==='string' && !quote && !links && !parent && !pic && !media && !highlights && !notes &&
        !relatedCards.has(id) && card===marginCardFingerprint([topic,no,end,title,note,pos,endPos,mindPos])) {
      skippedCards++;
      continue;
    }
    const parts=[...new Set([title,quote,note].map(s=>s?.trim()).filter(Boolean))];
    const paint=pic&&excerptKey(pic);
    if(pic&&!paint) throw objectFailure(sourcePage(book,no),'MarginNote 图片摘录','无法读取图片索引');
    if(!parts.length&&!links&&!paint) continue;
    const key=JSON.stringify([book,no,parts,parts.length?null:paint]);
    const owner=parent&&nodes.get(parent);
    if(owner&&parts.every(s=>owner.body.includes(s))) {
      collect(owner,paint);seen.set(key,owner);continue;
    }
    if(type===7&&seen.has(key)) {collect(seen.get(key),paint);continue;}
    const doc=books.get(book);
    const ref=doc?.pages[no-1]?'文档 '+doc.number+' · 第 '+no+(end>no?'–'+end:'')+' 页 · 合订第 '+(doc.start+no)+' 页':no?'原文第 '+no+' 页':'独立节点';
    const node={id,mindPos,pageNumber:sourcePage(book,no),pictures:[],source:doc?.pages[no-1],sourceY:Number(pos?.split(',')[1]),title:parts.shift(),body:parts.join('\n'),ref,links:links?.split('|').filter(Boolean)??[],drawings:[]};
    collect(node,paint);
    seen.set(key,node);
    nodes.set(id,node);
    const group=type===7&&!links&&!node.title&&paint?standalone:topic;
    if(!groups.has(group)) groups.set(group,[]);
    groups.get(group).push(node);
  }
  let extracted=0;
  if(pictures.size) {
    const lookup=db.prepare('SELECT ZDATA FROM ZMEDIA WHERE ZMD5=? LIMIT 1');
    try {
      for(const [key,owners] of pictures) {
        try {
          const image=picture(lookup.getAsObject([key]).ZDATA);
          for(const node of owners) {node.pictures.push(image);extracted++;}
        } catch {throw objectFailure([...owners][0]?.pageNumber??null,'MarginNote 图片摘录','缺少可读取的图片资源');}
      }
    } finally {lookup.free();}
  }
  if(extracted) warnings.push(extracted+' 张图片摘录已恢复');
  let placed=0,attached=0;
  const pending=new Map(),fallback=[];
  for(const [type,book,no,parent,raw] of query('SELECT n.ZTYPE,n.ZBOOKMD5,n.ZSTARTPAGE,n.ZGROUPNOTEID,(SELECT ZDATA FROM ZMEDIA WHERE ZMD5=substr(n.ZMEDIA_LIST,1,32) LIMIT 1) FROM ZBOOKNOTE n WHERE ZTYPE IN (3,4) AND length(ZMEDIA_LIST)>0')) {
    let lines;
    try {
      const root=keyedValues(raw).root,data=root?.['NS.data']??root;
      if(!(data instanceof Uint8Array)||data[0]!==119||data[1]!==114||data[2]!==100||data[3]!==240) throw Error();
      lines=pencilPaths(data);
    } catch {throw objectFailure(sourcePage(book,no),'MarginNote 绘图','无法读取绘图或其附件');}
    if(!lines.length) continue;
    const {left,top,right,bottom}=bounds(lines);
    const blank=blanks.get(book+'/'+no);
    if(type===3&&blank&&bottom<=0&&left>=0) {
      const page=blank.page;
      if(!pending.has(page)) pending.set(page,new Map());
      const gaps=pending.get(page);
      if(!gaps.has(no)) gaps.set(no,{...blank,scale:1,lines:[]});
      const gap=gaps.get(no);
      gap.scale=Math.min(gap.scale,(page.size[0]-5)/right,blank.height/-top);
      gap.lines.push(...lines);
    } else if(type===4&&nodes.has(parent)) {
      const scale=Math.min(1,300/Math.max(1,right-left),500/Math.max(1,bottom-top));
      nodes.get(parent).drawings.push({lines,left,top,scale,h:(bottom-top)*scale});attached++;
    } else fallback.push(lines);
  }
  for(const [page,map] of pending) {
    const gaps=[...map.values()];
    if(await insertBlanks(page,gaps)) placed+=gaps.length;
    else fallback.push(...gaps.map(g=>g.lines));
  }
  if(placed) warnings.push(placed+' 段手写回填原文留白，超宽内容等比缩小');
  if(attached) warnings.push(attached+' 组手写随脑图节点排版');
  for(const [topic,members] of groups) {
    const gallery=topic===standalone;
    const group=gallery?members.filter(n=>n.pictures.length||n.drawings.length)
      .sort((a,b)=>pages.indexOf(a.source)-pages.indexOf(b.source)||b.sourceY-a.sourceY):members;
    if(!group.length) continue;
    const map=await mindPage(group,{gallery});
    for(const n of group) if(n.source) {
      const p=n.source;
      const y=Number.isFinite(n.sourceY)?p.originalHeight-n.sourceY:30;
      const anchor=y+(p.marginNoteGaps??[]).reduce((offset,gap)=>offset+(gap.at<=y?gap.height:0),0);
      const tags=p.links??=[];
      let top=Math.min(p.size[1]-22,Math.max(4,anchor));
      while(tags.some(t=>Math.abs(t.rect[1]-top)<20)) top+=20;
      if(top>p.size[1]-20) top=4;
      const rect=[8,top,68,top+18];
      p.annotations.push({kind:'text',text:'M'+(pages.length+1)+'·'+n.number,rect,fontKey:'Helvetica',fontSize:10,color:'#146482',opacity:1});
      tags.push({rect,target:pages.length,area:n.card});
      (map.links??=[]).push({rect:n.card,target:pages.indexOf(p),area:[0,Math.max(0,top-80),p.size[0],Math.min(p.size[1],top+240)]});
    }
    pages.push(map);
    if(gallery) warnings.push(group.length+' 张独立图片摘录按来源页排序');
    else warnings.push(group.length+' 张卡片、'+map.mindLinks.length+' 条连线按层级重排，页码对应原文，PDF 跳转取决于阅读器，连线不会随节点移动');
  }
  for(const lines of fallback) pages.push(drawingPage(lines));
  if(fallback.length) warnings.push(fallback.length+' 组手写无法定位，保留为附页');
  return skippedCards;
}

export async function importMarginNote(files,name,{editable=false,linkedPdf=false,cardRecords}={}) {
  const pdfs=[...files].filter(([path])=>path.toLowerCase().endsWith('.pdf')).sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}));
  const type='MarginNote PDF 底图';
  if(!pdfs.length) throw objectFailure(null,type,'备份中缺少 PDF 文档');
  const pages=[], warnings=[], documents=[], pdfInkFallbacks=[];
  for(const [path,bytes] of pdfs) {
    const filename=path.split('/').pop();
    let pdf;
    try {
      if (!bytes?.length) throw Error('PDF 文件为空');
      pdf=await readPdf(bytes);
    } catch (error) {
      throw objectFailure(pages.length+1,type,filename+' · '+error.message);
    }
    const local=pdf.getPages().map((p,index)=>{
      try { return sheet(pageSize(p),{pdf,index,...(!editable && {originalBytes:bytes})}); }
      catch (error) { throw objectFailure(pages.length+index+1,type,filename+' · '+error.message); }
    });
    if(editable) {
      const extracted={pages:local};
      await liftPdfObjects(extracted,pdf,{trimFonts:true});
      pdfInkFallbacks.push(...extracted.pdfInkFallbacks.map(entry=>({...entry,page:entry.page+pages.length})));
    }
    for(const p of local) p.originalHeight=p.size[1];
    documents.push({name:path.split('/').pop().slice(0,-4),bytes,pages:local,start:pages.length,number:documents.length+1});
    pages.push(...local);
  }
  const sourcePages=pages.length;
  let cardsAlreadyInPdf=0;
  if(editable||linkedPdf) {
    if(editable) warnings.push('未能提取的正文保留在底图，字体和排版可能变化');
    const SQL=globalThis.process?.versions?.node
      ? await (await import('./vendor/sql-wasm-node.js')).default()
      : await (await import('./vendor/sql-wasm-inline.js')).default();
    for(const [path,bytes] of files) if(path.toLowerCase().endsWith('.marginnotes')) {
      const db=new SQL.Database(bytes);
      try {db.run('PRAGMA query_only=ON');cardsAlreadyInPdf+=await appendNotes(db,pages,warnings,documents,cardRecords);} finally {db.close();}
    }
  } else warnings.push('仅导入源 PDF，未提取数据库批注');
  if(cardsAlreadyInPdf) warnings.push(cardsAlreadyInPdf+' 张未修改的卡片已保留在原 PDF 页，未重复生成附页');
  const originalPdf=!editable && documents.length===1 &&
    pages.every(page=>page.paper?.originalBytes===documents[0].bytes) ? documents[0].bytes : null;
  return {...documentModel(name,pages,originalPdf),sourceFormat:'marginpkg',sourcePages,cardsAlreadyInPdf,warnings,pdfInkFallbacks};
}
