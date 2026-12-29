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

function archiveDictionary(root,value) {
  const keys=value(root?.['NS.keys']), entries=value(root?.['NS.objects']);
  if(!Array.isArray(keys)||!Array.isArray(entries)||keys.length!==entries.length) throw Error();
  return new Map(keys.map((key,index)=>[value(key),value(entries[index])]));
}

const mediaKey=value=>typeof value==='string'&&/^[0-9a-f]{32}$/i.test(value);

function mediaKeys(raw) {
  const keys=typeof raw==='string' ? raw.replace(/-$/,'').split('-') : [];
  if(!keys.length||keys.some(key=>!mediaKey(key))) throw Error('媒体索引无效');
  return keys;
}

function pictureReference(raw) {
  const {root,value}=keyedValues(raw);
  const fields=archiveDictionary(root,value), paint=fields.get('paint'), mask=fields.get('mask');
  if(!mediaKey(paint)||mask!=null&&!mediaKey(mask)) throw Error();
  const selections=value(fields.get('selLst')?.['NS.objects']);
  const selection=mask && selections?.length===1 ? archiveDictionary(value(selections[0]),value) : null;
  return {paint,mask,blankPage:selection?.get('pageNo'),rotation:selection?.get('rotation')};
}

function linkedExcerpts(raw,note) {
  const {root,value}=keyedValues(raw);
  const entries=value(root?.['NS.objects']);
  if(!Array.isArray(entries)||'NS.keys' in root) throw Error();
  if(!entries.length) return [];
  if(entries.length!==1) throw Error();
  const fields=archiveDictionary(value(entries[0]),value);
  const target=fields.get('noteid'), text=fields.get('q_htext');
  const picture=archiveDictionary(fields.get('q_hpic'),value),paint=picture.get('paint');
  if(fields.get('type')!=='LinkNote'||typeof target!=='string'||!target||typeof text!=='string'||text!==note||
     fields.get('textFirst')!==false||!mediaKey(paint)||picture.has('mask')||
     [...fields.keys()].some(key=>!['type','noteid','q_htext','q_hpic','q_hblank','textFirst'].includes(key))) throw Error();
  return [{target,paint}];
}

function selectionMedia(raw) {
  const keys=new Set();
  const textPages=new Set();
  const textRectangleCounts=new Map();
  const selections=[];
  if(!raw) return {keys,textPages,textRectangleCounts,selections};
  const {root,value}=keyedValues(raw);
  const entries=value(root?.['NS.objects']);
  if(!Array.isArray(entries)) throw Error();
  for(const entry of entries) {
    const fields=archiveDictionary(value(entry),value);
    if (!fields.has('coords_hash') && !fields.has('textSelLst')) {
      if (Number.isInteger(fields.get('blankPageNo')) && fields.get('blankPageNo')>0 &&
          fields.get('blankHeight')>0 && fields.get('blankHeight')<10000 &&
          [...fields.keys()].every(key=>['blankPageNo','blankHeight','blankOffset'].includes(key))) continue;
      throw Error();
    }
    const textSelection=[];
    if(fields.has('textSelLst')) {
      const list=value(fields.get('textSelLst')?.['NS.objects']);
      if(!Array.isArray(list) || !list.length) throw Error();
      for (const item of list) {
        const selection=archiveDictionary(value(item),value);
        const page=selection.get('pageNo');
        if (!Number.isInteger(page) || page<1) throw Error();
        textPages.add(page);
        const rect=selection.get('rect');
        const encodedRect=typeof rect==='string' ? rect : rect?.['NS.special']===3 ? value(rect['NS.rectval']) : null;
        textSelection.push(selection.size===2 && typeof encodedRect==='string' ? [page,encodedRect] : null);
        if (typeof encodedRect==='string') {
          const match=encodedRect.match(/^\s*\{\s*\{([^,{}]+),([^,{}]+)\}\s*,\s*\{([^,{}]+),([^,{}]+)\}\s*\}\s*$/);
          const values=match?.slice(1).map(value=>value.trim()?Number(value):NaN);
          if (values?.every(Number.isFinite) && values[2]>0 && values[3]>0) {
            textRectangleCounts.set(page,(textRectangleCounts.get(page)??0)+1);
          }
        }
      }
    }
    const key=fields.get('coords_hash');
    if(fields.has('coords_hash')) {
      if(!mediaKey(key)) throw Error();
      keys.add(key);
    }
    const maskEntries=fields.has('maskList') ? value(fields.get('maskList')?.['NS.objects']) : [];
    const masks=Array.isArray(maskEntries) ? maskEntries.map(value) : null;
    const knownFields=[...fields.keys()].every(field=>['coords_hash','textSelLst','clipDirty','highlight_text','maskList'].includes(field));
    selections.push(knownFields && masks?.every(mask=>typeof mask==='string') && textSelection.every(Boolean)
      ? [key??null,textSelection,masks] : null);
  }
  return {keys,textPages,textRectangleCounts,selections};
}

function coordinateSelectionCounts(db,keys,start,end) {
  const pages=new Map();
  try {
    for (const key of keys) {
      const rows=db.exec('SELECT DISTINCT ZDATA FROM ZMEDIA WHERE ZMD5=? LIMIT 2',[key])[0]?.values;
      if (rows?.length!==1) return null;
      const {root,value}=keyedValues(rows[0][0]);
      const bytes=value(root?.['NS.data']??root);
      if (!(bytes instanceof Uint8Array) || bytes.length>1024*1024) return null;
      const entries=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      if (!Array.isArray(entries) || !entries.length) return null;
      let hasRectangle=false;
      for (const entry of entries) {
        // Native coordinate arrays use empty objects as line separators.
        if (entry && Object.getPrototypeOf(entry)===Object.prototype && !Object.keys(entry).length) continue;
        const {page,rect}=entry??{};
        if (!Number.isInteger(page) || page<start || page>end || Object.keys(entry).some(key=>key!=='page' && key!=='rect') || !rect ||
            rect._jsonvalueType!=='CGRect' || ![rect.x,rect.y,rect.w,rect.h].every(Number.isFinite) ||
            rect.w<=0 || rect.h<=0) return null;
        pages.set(page,(pages.get(page)??0)+1);
        hasRectangle=true;
      }
      if (!hasRectangle) return null;
    }
  } catch { return null; }
  return pages.size ? pages : null;
}

function picture(raw) {
  const {root,value}=keyedValues(raw),bytes=value(root?.['NS.data']??root);
  if(!(bytes instanceof Uint8Array)||bytes.length<33) throw Error();
  const png=view(bytes);
  if(png.getUint32(0)!==0x89504e47||png.getUint32(4)!==0x0d0a1a0a||png.getUint32(12)!==0x49484452) throw Error();
  const width=png.getUint32(16),height=png.getUint32(20);
  if(!width||!height||width*height>16000000) throw Error();
  const scale=Math.min(1,300/width,500/height);
  return {bytes,width,height,w:width*scale,h:height*scale};
}

async function appendNotes(db,pages,warnings,documents,cardRecords,appearanceIssues,retainedCards) {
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
  const extra=['ZMINDPOS','ZHIGHLIGHT_PIC','ZENDPOS','ZMEDIA_LIST','ZHIGHLIGHTS','ZNOTES','ZHIGHLIGHT_STYLE'].map(k=>columns.has(k)?k:'NULL').join(',');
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
  const unresolvedCards=[];
  const reportedSelections=new Map();
  const pictures=new Map(),standalone=Symbol();
  const blankPictures=new Map();
  const cardPositions=new Map(), linkedCards=[];
  const sourcePage=(book,no)=>books.get(book)?.pages[no-1] ? books.get(book).start+no : (no || null);
  function collect(node,key) {
    if(!key) return;
    if(!pictures.has(key)) pictures.set(key,new Set());
    pictures.get(key).add(node);
  }
  const rows=query('SELECT ZTYPE,ZTOPICID,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,ZNOTETITLE,ZHIGHLIGHT_TEXT,ZNOTES_TEXT,ZMINDLINKS,ZGROUPNOTEID,ZSTARTPOS,'+extra+' FROM ZBOOKNOTE WHERE ZTYPE IN (7,256) ORDER BY ZTYPE DESC,CASE WHEN length(ZGROUPNOTEID)>0 THEN 1 ELSE 0 END,Z_PK');
  const linkedTargets=new Set();
  const excerptsByRow=new Map();
  for(const row of rows) {
    const notes=row[17];
    if(!notes) continue;
    try {
      const excerpts=linkedExcerpts(notes,row[8]);
      excerptsByRow.set(row,excerpts);
      for(const excerpt of excerpts) linkedTargets.add(excerpt.target);
    } catch { /* The card loop reports unsupported note archives with their source page. */ }
  }
  for(const row of rows) {
    const [type,topic,id,book,no,end,title,quote,note,links,parent,pos,mindPos,pic,endPos,media,highlights,notes,highlightStyle]=row;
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
      if (retainedCards) retainedCards.push({id,page:document.start+no,endPage:document.start+end,title,text:note,start:pos,end:endPos,mindPos});
      skippedCards++;
      continue;
    }
    const parts=[...new Set([title,quote,note].map(s=>s?.trim()).filter(Boolean))];
    const problems=[];
    let selectionKeys=new Set(), textPages=new Set(), textRectangleCounts=new Map(), selections=[];
    let unreadableSelection=false;
    try {({keys:selectionKeys,textPages,textRectangleCounts,selections}=selectionMedia(highlights));}
    catch {unreadableSelection=true;}
    let paint,mask,blankPage,rotation;
    const excerpts=excerptsByRow.get(row)??[];
    if(pic) {
      try {({paint,mask,blankPage,rotation}=pictureReference(pic));}
      catch {problems.push('无法读取图片索引');}
    }
    if(mask && (rotation!==0 || blanks.get(book+'/'+blankPage)?.page!==document?.pages[no-1] || !document?.pages[no-1])) {
      problems.push('无法将图片蒙版关联到原文留白');
    }
    if(notes&&!excerptsByRow.has(row)) problems.push('包含暂未解析的附加笔记结构');
    if(media) {
      try {
        for(const key of mediaKeys(media)) {
          if(key===paint||key===mask||excerpts.some(excerpt=>excerpt.paint===key)) continue;
          if(!selectionKeys.has(key)) problems.push('包含暂未解析的媒体附件');
        }
      } catch {problems.push('无法读取媒体附件索引');}
    }
    if(selectionKeys.size || textPages.size || unreadableSelection) {
      const reason=unreadableSelection ? '无法读取原文标记索引' : '原文标记的外观尚未恢复';
      const last=end||no;
      const textOnly=textPages.size>0 && !selectionKeys.size;
      if(!problems.length && (quote?.trim() || excerpts.length || textOnly) &&
          Number.isInteger(no) && Number.isInteger(last) && no>=1 && last>=no && last<=document?.pages.length) {
        if ([...textPages].some(page=>page<no || page>last)) {
          unresolvedCards.push({page:sourcePage(book,no),type:'MarginNote 原文标记',sourceObjectId:id??null,
            reason:'文字选区页码超出卡片记录的原文页范围，无法确认对应的 PDF 页'});
          continue;
        }
        const issues=appearanceIssues??unresolvedCards;
        const coordinatePages=!unreadableSelection && selectionKeys.size
          ? coordinateSelectionCounts(db,selectionKeys,no,last) : null;
        for(let local=no;local<=last;local++) {
          if (textOnly && !textPages.has(local)) continue;
          if (coordinatePages && !coordinatePages.has(local) && !textPages.has(local)) continue;
          const page=document.start+local;
          // Source markings and their cards can reference the same selection.
          // A different style or page range may represent a distinct marking.
          const selection=selections.length && selections.every(Boolean) && highlightStyle &&
            JSON.stringify([page,no,last,highlightStyle,selections]);
          const candidates=selection ? reportedSelections.get(selection) : undefined;
          const shared=type===7 && candidates?.at(-1);
          if(shared) {
            candidates.pop();
            if(id && id!==shared.sourceObjectId) shared.relatedSourceObjectIds=[id];
            continue;
          }
          const issue={page,type:'MarginNote 原文标记',sourceObjectId:id??null,
            sourceDocument:document.name,sourceDocumentPage:local,
            ...(coordinatePages?.has(local) ? {sourceCoordinateRectangles:coordinatePages.get(local)} : {}),
            ...(textRectangleCounts.has(local) ? {sourceTextSelectionRectangles:textRectangleCounts.get(local)} : {}),
            ...(highlightStyle ? {sourceStyle:highlightStyle} : {}),
            reason:appearanceIssues ? reason : reason+'，请添加同一学习集按原文档顺序导出的完整批注 PDF'};
          issues.push(issue);
          if(selection && type===256) {
            if(!candidates) reportedSelections.set(selection,[issue]);
            else candidates.push(issue);
          }
        }
        if(!appearanceIssues) continue;
      } else problems.push(reason);
    }
    if(problems.length) {
      const reason=[...new Set(problems)].join('；')+'，无法安全转换';
      unresolvedCards.push({page:sourcePage(book,no),type:'MarginNote 卡片',sourceObjectId:id??null,reason});
      continue;
    }
    if(!parts.length&&!links&&!paint) {
      continue;
    }
    if(mask) {
      if(!blankPictures.has(paint)) blankPictures.set(paint,[]);
      blankPictures.get(paint).push({mask,blankKey:book+'/'+blankPage,page:sourcePage(book,no),id});
    }
    const key=JSON.stringify([book,no,parts,parts.length?null:paint,...excerpts.map(excerpt=>excerpt.paint)]);
    function register(node) {
      if(id) nodes.set(id,node);
      collect(node,paint);
      for(const excerpt of excerpts) {
        collect(node,excerpt.paint);
        linkedCards.push({node,id,...excerpt});
      }
    }
    const owner=parent&&nodes.get(parent);
    if(owner&&!excerpts.length&&!linkedTargets.has(id)&&parts.every(s=>owner.body.includes(s))) {
      register(owner);seen.set(key,owner);continue;
    }
    if(type===7&&seen.has(key)) {register(seen.get(key));continue;}
    const doc=books.get(book);
    const ref=doc?.pages[no-1]?'文档 '+doc.number+' · 第 '+no+(end>no?'–'+end:'')+' 页 · 合订第 '+(doc.start+no)+' 页':no?'原文第 '+no+' 页':'独立节点';
    const node={id,mindPos,pageNumber:sourcePage(book,no),pictures:[],source:doc?.pages[no-1],sourceY:Number(pos?.split(',')[1]),title:parts.shift(),body:parts.join('\n'),ref,links:links?.split('|').filter(Boolean)??[],drawings:[]};
    register(node);
    seen.set(key,node);
    const group=type===7&&!links&&!node.title&&paint?standalone:topic;
    if(!groups.has(group)) groups.set(group,[]);
    groups.get(group).push(node);
  }
  if (unresolvedCards.length) {
    const {page,type,reason}=unresolvedCards[0];
    throw Object.assign(objectFailure(page,type,reason),{objectIssues:unresolvedCards,pageCount:pages.length});
  }
  let extracted=0;
  if(pictures.size) {
    const lookup=db.prepare('SELECT ZDATA FROM ZMEDIA WHERE ZMD5=? LIMIT 1');
    try {
      for(const [key,owners] of pictures) {
        let image;
        try {
          image=picture(lookup.getAsObject([key]).ZDATA);
        } catch {throw objectFailure([...owners][0]?.pageNumber??null,'MarginNote 图片摘录','缺少可读取的图片资源');}
        for(const entry of blankPictures.get(key)??[]) {
          try {
            const mask=picture(lookup.getAsObject([entry.mask]).ZDATA);
            if(mask.width!==image.width||mask.height!==image.height) throw Error();
          } catch {
            const error=objectFailure(entry.page,'MarginNote 图片摘录','蒙版缺失、无法读取或尺寸与摘录不一致');
            error.objectIssue.sourceObjectId=entry.id??null;
            throw error;
          }
        }
        // Paint is the saved preview. The associated blank drawing carries the editable ink.
        for(const node of owners) {node.pictures.push({...image,key});extracted++;}
      }
    } finally {lookup.free();}
  }
  if(extracted) warnings.push(extracted+' 张图片摘录已恢复');
  let placed=0,attached=0;
  const pending=new Map(),fallback=[];
  const recoveredBlanks=new Set();
  const drawingRows=columns.has('ZMEDIA_LIST') ? query('SELECT ZTYPE,ZBOOKMD5,ZSTARTPAGE,ZGROUPNOTEID,ZNOTEID,ZMEDIA_LIST FROM ZBOOKNOTE WHERE ZTYPE IN (3,4) AND length(ZMEDIA_LIST)>0 ORDER BY Z_PK') : [];
  for(const [type,book,no,parent,id,media] of drawingRows) {
    let lines;
    try {
      const lookup=db.prepare('SELECT ZDATA FROM ZMEDIA WHERE ZMD5=? LIMIT 1');
      try {
        lines=mediaKeys(media).flatMap((key,resourceIndex)=>{
          const raw=lookup.getAsObject([key]).ZDATA;
          try {
            const {root,value}=keyedValues(raw),data=value(root?.['NS.data']??root);
            if(!(data instanceof Uint8Array)||data.length<6||view(data).getUint32(0)!==0x777264f0) throw Error();
            return pencilPaths(data);
          } catch {throw Error('无法读取第 '+(resourceIndex+1)+' 个绘图资源');}
        });
      } finally {lookup.free();}
    } catch (cause) {
      const error=objectFailure(sourcePage(book,no),'MarginNote 绘图',cause.message);
      error.objectIssue.sourceObjectId=id??null;
      throw error;
    }
    if(!lines.length) continue;
    const {left,top,right,bottom}=bounds(lines);
    const blank=blanks.get(book+'/'+no);
    if(type===3&&blank&&bottom<=0&&left>=0) {
      recoveredBlanks.add(book+'/'+no);
      const page=blank.page;
      if(!pending.has(page)) pending.set(page,new Map());
      const gaps=pending.get(page);
      if(!gaps.has(no)) gaps.set(no,{...blank,blankPageNo:no,scale:1,lines:[]});
      const gap=gaps.get(no);
      gap.scale=Math.min(gap.scale,(page.size[0]-5)/right,blank.height/-top);
      gap.lines.push(...lines);
    } else if(type===4&&nodes.has(parent)) {
      const scale=Math.min(1,300/Math.max(1,right-left),500/Math.max(1,bottom-top));
      nodes.get(parent).drawings.push({lines,left,top,scale,h:(bottom-top)*scale});attached++;
    } else fallback.push(lines);
  }
  for(const entries of blankPictures.values()) for(const {blankKey,page,id} of entries) {
    if(recoveredBlanks.has(blankKey)) continue;
    const error=objectFailure(page,'MarginNote 图片摘录','缺少与蒙版对应的原始留白笔迹');
    error.objectIssue.sourceObjectId=id??null;
    throw error;
  }
  if(blankPictures.size) warnings.push(blankPictures.size+' 张留白摘录保留备份内的合成图片，原笔迹单独恢复，尚未与 MarginNote 客户端逐项比对');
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
    for(const node of group) cardPositions.set(node,{page:map,index:pages.length});
    for(const n of group) if(n.source) {
      const p=n.source;
      const y=Number.isFinite(n.sourceY)?p.originalHeight-n.sourceY:30;
      const anchor=y+(p.marginNoteGaps??[]).reduce((offset,gap)=>offset+(gap.at<=y?gap.height:0),0);
      const tags=p.links??=[];
      let top=Math.min(p.size[1]-22,Math.max(4,anchor));
      while(tags.some(t=>Math.abs(t.rect[1]-top)<20)) top+=20;
      if(top>p.size[1]-20) top=4;
      const rect=[8,top,68,top+18];
      p.annotations.push({kind:'text',text:'M'+(pages.length+1)+'·'+n.number,rect,fontKey:'Helvetica',fontSize:10,color:'#146482',opacity:1,marginNoteCardLabel:true});
      tags.push({rect,target:pages.length,area:n.card});
      (map.links??=[]).push({rect:n.card,target:pages.indexOf(p),area:[0,Math.max(0,top-80),p.size[0],Math.min(p.size[1],top+240)]});
    }
    pages.push(map);
    if(gallery) warnings.push(group.length+' 张独立图片摘录按来源页排序');
    else warnings.push(group.length+' 张卡片、'+map.mindLinks.length+' 条连线按层级重排，页码对应原文，PDF 跳转取决于阅读器，连线不会随节点移动');
  }
  const seenLinks=new Map();
  for(const {node,id,target,paint} of linkedCards) {
    const destination=nodes.get(target), from=cardPositions.get(node), to=cardPositions.get(destination);
    if(!from||!to||node===destination||!pictures.get(paint)?.has(destination)) {
      const reason='无法定位链接摘录的目标卡片或确认其图片';
      const error=objectFailure(node.pageNumber,'MarginNote 链接摘录',reason);
      error.objectIssue.sourceObjectId=id??null;
      throw error;
    }
    const destinations=seenLinks.get(node)??new Set();
    if(destinations.has(destination)) continue;
    destinations.add(destination);
    seenLinks.set(node,destinations);
    const rect=node.pictureRects?.get(paint)??node.card;
    (from.page.links??=[]).push({rect,target:to.index,area:destination.card});
  }
  if(seenLinks.size) warnings.push('链接摘录保留为图片及 PDF 卡片跳转，跳转取决于目标阅读器');
  for(const lines of fallback) pages.push(drawingPage(lines));
  if(fallback.length) warnings.push(fallback.length+' 组手写无法定位，保留为附页');
  return skippedCards;
}

export async function importMarginNote(files,name,{editable=false,preservePdfText=false,linkedPdf=false,cardRecords,retainFlattenedCards=false,collectAppearanceIssues=false}={}) {
  const pdfs=[...files].filter(([path])=>path.toLowerCase().endsWith('.pdf')).sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}));
  const type='MarginNote PDF 底图';
  if(!pdfs.length) throw objectFailure(null,type,'备份中缺少 PDF 文档');
  const pages=[], warnings=[], documents=[], pdfInkFallbacks=[], pdfContentFallbacks=[];
  const appearanceIssues=collectAppearanceIssues ? [] : undefined;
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
      try { return sheet(pageSize(p),{pdf,index,resource:path,...(!editable && {originalBytes:bytes})}); }
      catch (error) { throw objectFailure(pages.length+index+1,type,filename+' · '+error.message); }
    });
    if(editable) {
      const extracted={pages:local};
      await liftPdfObjects(extracted,pdf,{trimFonts:true,preservePdfText});
      pdfInkFallbacks.push(...extracted.pdfInkFallbacks.map(entry=>({...entry,page:entry.page+pages.length})));
      pdfContentFallbacks.push(...extracted.pdfContentFallbacks.map(entry=>({...entry,page:entry.page+pages.length})));
    }
    for(const p of local) p.originalHeight=p.size[1];
    documents.push({name:path.split('/').pop().slice(0,-4),bytes,pages:local,start:pages.length,number:documents.length+1});
    pages.push(...local);
  }
  const sourcePages=pages.length;
  let cardsAlreadyInPdf=0;
  const retainedCards=retainFlattenedCards ? [] : undefined;
  if(editable||linkedPdf) {
    if(editable && !preservePdfText) warnings.push('未能提取的正文保留在底图，提取的文字可能改变字体和排版');
    const SQL=globalThis.process?.versions?.node
      ? await (await import('./vendor/sql-wasm-node.js')).default()
      : await (await import('./vendor/sql-wasm-inline.js')).default();
    for(const [path,bytes] of files) if(path.toLowerCase().endsWith('.marginnotes')) {
      const db=new SQL.Database(bytes);
      try {db.run('PRAGMA query_only=ON');cardsAlreadyInPdf+=await appendNotes(db,pages,warnings,documents,cardRecords,appearanceIssues,retainedCards);} finally {db.close();}
    }
  } else warnings.push('仅导入源 PDF，未提取数据库批注');
  if(cardsAlreadyInPdf) warnings.push(cardsAlreadyInPdf+' 张未修改的卡片已保留在原 PDF 页，未重复生成附页');
  const originalPdf=!editable && documents.length===1 &&
    pages.every(page=>page.paper?.originalBytes===documents[0].bytes) ? documents[0].bytes : null;
  const result={...documentModel(name,pages,originalPdf),sourceFormat:'marginpkg',sourcePages,cardsAlreadyInPdf,warnings,pdfInkFallbacks};
  if (retainedCards?.length) result.marginRetainedCards=retainedCards;
  if(pdfContentFallbacks.length) result.pdfContentFallbacks=pdfContentFallbacks;
  if(appearanceIssues?.length) {
    result.marginAppearanceIssues=appearanceIssues;
    result.marginAppearancePapers=new Map();
    for(const doc of documents) {
      const pdf=await readPdf(doc.bytes);
      for(const [index] of doc.pages.entries()) {
        result.marginAppearancePapers.set(doc.start+index+1,{pdf,index,originalBytes:doc.bytes});
      }
    }
  }
  return result;
}
