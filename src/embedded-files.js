import {uuid} from './wire.js';

// NoteDesk's archive extension. Page entries are authoritative for re-export.
const manifest='Attachments/manifest.json';
export function readEmbeddedFiles(model,files,root,label) {
  model.embeddedFiles=[];
  const data=files.get(root+manifest);
  if(!data) return;
  let rows;
  try { rows=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data)); }
  catch { throw Error(label+'附件清单无效'); }
  if(!Array.isArray(rows) || rows.length>10000) throw Error(label+'附件数量无效');
  const paths=new Set();
  for(const row of rows) {
    const rect=row?.rect??[0,0,36,36];
    if(!Number.isInteger(row?.page) || row.page<1 || row.page>model.pages.length ||
       typeof row.path!=='string' || !/^Attachments\/[^/\\]+$/.test(row.path) || row.path===manifest ||
       paths.has(row.path) || !Array.isArray(rect) || rect.length!==4 || !rect.every(Number.isFinite) ||
       [row.name,row.mimeType,row.sourceId].some(s=>s!=null && typeof s!=='string')) throw Error(label+'附件清单记录无效');
    paths.add(row.path);
    const bytes=files.get(root+row.path);
    if(!bytes?.length) throw Error(label+'附件资源缺失 '+row.path);
    const item={page:row.page,sourceId:row.sourceId??null,name:row.name||'附件',
      mimeType:row.mimeType||'application/octet-stream',bytes,rect,archivePath:row.path,
      ...(row.documentAttachment===true ? {documentAttachment:true} : {}),
      ...(Array.isArray(row.originalPdfRect) && row.originalPdfRect.length===4 && row.originalPdfRect.every(Number.isFinite)
        ? {originalPdfRect:row.originalPdfRect} : {})};
    model.embeddedFiles.push(item);
    (model.pages[row.page-1].embeddedFiles??=[]).push(item);
  }
}

export function writeEmbeddedFiles(model,include) {
  const encoding=[],rows=[];
  const recordings=new Set((model.recordings??[]).filter(r=>r.sourceId!=null).map(r=>JSON.stringify([r.page,r.sourceId])));
  for(const [index,physical] of model.pageOrder.entries()) {
    for(const [slot,item] of (model.pages[physical-1].embeddedFiles??[]).entries()) {
      if(recordings.has(JSON.stringify([physical,item.sourceId]))) continue;
      const trace={object:slot+1,page:index+1,sourcePage:physical,sourceObjectId:item.sourceId??null,
        status:'omitted',targetFile:null,pageAssociationPreserved:null};
      encoding.push(trace);
      if(!item.bytes?.length) { trace.reason='附件资源缺失或为空'; continue; }
      const name=item.name||'附件',path='Attachments/'+uuid()+'_'+name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
      include(path,item.bytes);
      rows.push({page:index+1,sourceId:item.sourceId??null,name,mimeType:item.mimeType||'application/octet-stream',
        rect:item.rect??[0,0,36,36],path,
        ...(item.documentAttachment ? {documentAttachment:true} : {}),
        ...(item.originalPdfRect ? {originalPdfRect:item.originalPdfRect} : {})});
      Object.assign(trace,{status:'exported',targetFile:path,archivePath:path,clientVisible:'unverified',pageAssociationPreserved:true});
    }
  }
  if(rows.length) include(manifest,new TextEncoder().encode(JSON.stringify(rows)));
  return encoding;
}
