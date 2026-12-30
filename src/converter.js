import {exportHiNote} from './hinote-export.js';
import {importHiNote} from './hinote.js';
import {liftPdfObjects} from './pdf-objects.js';
import {unzip, zipParts} from './archive.js';
import {foldPdfAnnotationAppearances, isBlankPdfContent, matchesGoodNotesAppearanceSize, makePdf, makePdfWithLinkReport, matchesPdfPaperGeometry, readPdf, pageSize, pdfPageRecord, createCompanionPaperOrderCheck, reusableOriginalPdf, sameBytes, sameNotebookPaper} from './pdf.js';
import {sheet, documentModel, objectFailure, mayOverlap, paintBounds, sampledEllipse, sampledQuadratic} from './model.js';
import {matchesPdfAttachment,readPdfDocumentAttachments} from './pdf.js';
import {pdfPageBookmarkEntries} from './pdf.js';
import {importFreeNotes, exportFreeNotes, matchesFreeFullPageText, restampMaskedInk} from './freenotes.js';

import {importGoodNotes, exportGoodNotes, goodNotesTextReflows} from './goodnotes.js';
import {importNotability, exportNotability, notabilityTextFallback, notabilityImageAtPageBoundary, isKnownNotabilityFont, sameNotabilityGroupMember, sameNotabilityGroup, notabilityStrokePrimitive, notabilityAppearanceIssue} from './notability.js';
import {importMarginNote, exportMarginNote} from './marginnote.js';
import {insertBlanks} from './margin-layout.js';
import {starGeometryAppearance} from './starnote-geometry.js';
import {importStarNote} from './starnote.js';
import {exportStarNote,starNoteTextAppearanceIssues} from './starnote-export.js';
import {importOneNote,importOneNotePackage} from './onenote.js';
import {analyzeOneNoteExport,exportOneNoteSectionCandidate} from './onenote-export.js';
export {exportOneNote,exportOneNoteInPlace,exportOneNotePackage,exportOneNotePackageInPlace,appendOneNoteText,appendOneNoteTexts,appendOneNoteStrokes,appendOneNoteModelObjects,analyzeOneNoteExport,inspectOneNotePageTrees,inspectOneNoteWritePlan,inspectOneNoteRevisionWritePlan,inspectOneNoteStorageLayout,inspectOneNoteTextEdit,reviseOneNoteText,verifyPreservedOneNote,verifyPreservedOneNotePackage} from './onenote-export.js';
import {identifyNoteArchive,shouldInspectNote} from './note-kind.js';
import {sourceKind, targets, supportsNoteAudio, supportsPdfObjectExtraction, directionStatus} from './formats.js';

const adapters = {hinote: [importHiNote,exportHiNote], freenotes: [importFreeNotes, exportFreeNotes, restampMaskedInk], goodnotes: [importGoodNotes, exportGoodNotes], note: [importNotability, exportNotability], marginpkg: [importMarginNote, exportMarginNote], starnote: [importStarNote, exportStarNote]};
export {formats, inputFormats, preferredTarget, sourceKind, targets, outputName, formatCapabilities, directionStatus, supportMatrix} from './formats.js';

async function readExportedModel(bytes,target,name,cardRecords,reuseErasure,reuseRecordingFiles) {
  if (target==='onenote') return importOneNote(bytes,name,{includeStoredPageSize:true});
  if (target==='pdf') {
    const pdf=await readPdf(bytes);
    return documentModel(name,pdf.getPages().map((page,index)=>sheet(pageSize(page),{pdf,index})));
  }
  const identifiedNote=target==='note'||target==='starnote' ? await identifyNoteArchive(bytes) : null;
  const archive=await unzip(bytes);
  if (target==='note') {
    if (identifiedNote!=='note') throw Error('导出文件重新识别为 '+(identifiedNote??'未知格式'));
    return importNotability(archive,name,{keepCurveControls:true});
  } else if (target==='starnote') {
    if (identifiedNote!=='starnote') throw Error('导出文件重新识别为 '+(identifiedNote??'未知格式'));
  }
  if (target==='starnote') return importStarNote(archive,name,{collectObjectFailures:true});
  return target==='marginpkg'
    ? adapters[target][0](archive,name,{linkedPdf:true,cardRecords})
    : adapters[target][0](archive,name,target==='freenotes' ? {reuseTapeStyle:true,reuseErasure,reuseRecordingFiles} : undefined);
}

function verifyPdfBackgroundMappings(model,restored,backgrounds,readbackMappings,target,objectEncoding,pdfResources) {
  const originalPdfVerifiedPages=[];
  const packagedPdfVerifiedPages=[];
  if (target==='onenote') return {originalPdfVerifiedPages,packagedPdfVerifiedPages};
  const objectIssues=[];
  const comparedResources=new Map();
  const expectedBackgroundPages=new Set();
  const mappedPages=new Set();
  if (target!=='pdf') for (const [index,sourcePage] of model.pageOrder.entries()) {
    if (model.pages[sourcePage-1]?.paper?.pdf) expectedBackgroundPages.add(index+1);
  }
  if (target!=='pdf') for (const trace of objectEncoding??[]) {
    if (isInPdfBackground(trace) || isPartlyInPdfBackground(trace)) expectedBackgroundPages.add(trace.page);
  }
  for (const {page,resource,resourcePage,method} of backgrounds ?? []) {
    const sourcePage=model.pageOrder[page-1];
    const source=model.pages[sourcePage-1]?.paper;
    const mapping=readbackMappings.get(page);
    const actual=restored.pages[page-1]?.paper;
    const plannedBytes=pdfResources?.get(resource);
    let reason;
    if (!Number.isInteger(page) || page<1 || page>model.pageOrder.length || mappedPages.has(page)) {
      reason='导出计划中的 PDF 底图页码无效或重复';
    } else if (!mapping || mapping.resource!==resource || mapping.resourcePage!==resourcePage) {
      reason='导出回读的 PDF 底图资源或页码与导出计划不一致';
    } else if (expectedBackgroundPages.has(page) &&
        (!resource || !Number.isInteger(resourcePage) || resourcePage<1)) {
      reason='PDF 底图缺少有效的导出资源或资源页码';
    } else if (method==='original-bytes') {
      if (!source?.originalBytes || !actual.originalBytes) reason='无法回读原始 PDF 底图字节';
      else if (source.index!==actual.index) reason='导出回读的原始 PDF 底图页码与源文件不一致';
      else {
        if (!comparedResources.has(source.originalBytes)) comparedResources.set(source.originalBytes,new Map());
        const matches=comparedResources.get(source.originalBytes);
        if (!matches.has(actual.originalBytes)) matches.set(actual.originalBytes,sameBytes(source.originalBytes,actual.originalBytes));
        if (!matches.get(actual.originalBytes)) reason='导出回读的 PDF 底图字节与源文件不一致';
      }
    }
    if (!reason && pdfResources && !plannedBytes?.length) {
      reason='导出计划缺少 PDF 底图打包前的资源字节';
    } else if (!reason && plannedBytes) {
      if (!comparedResources.has(plannedBytes)) comparedResources.set(plannedBytes,new Map());
      const matches=comparedResources.get(plannedBytes);
      const actualBytes=actual?.originalBytes;
      if (!matches.has(actualBytes)) matches.set(actualBytes,Boolean(actualBytes && sameBytes(plannedBytes,actualBytes)));
      if (!matches.get(actualBytes)) reason='导出回读的 PDF 底图内容与打包前生成的内容不一致';
      else packagedPdfVerifiedPages.push(page);
    }
    if (Number.isInteger(page)) mappedPages.add(page);
    if (reason) objectIssues.push({page:Number.isInteger(page)?page:null,sourcePage:sourcePage??null,type:'PDF 底图',reason});
    else if (method==='original-bytes') originalPdfVerifiedPages.push(page);
  }
  for (const page of expectedBackgroundPages) {
    if (!mappedPages.has(page)) objectIssues.push({page,sourcePage:model.pageOrder[page-1],type:'PDF 底图',
      reason:'导出计划缺少 PDF 底图的资源和页码映射'});
  }
  if (objectIssues.length) throw Object.assign(Error(objectIssues[0].reason),{objectIssues});
  return {originalPdfVerifiedPages,packagedPdfVerifiedPages};
}

const isInPdfBackground = ({method}) =>
  ['pdf-background','pdf-layer'].includes(method);
const isPartlyInPdfBackground = ({method}) => method==='pdf-background+native-card';

export function classifyWidthChangeOutput(widthChanges,objectEncoding) {
  const byModelObject=new Map(), byTargetObject=new Map();
  if (widthChanges.length) for (const trace of objectEncoding??[]) {
    const modelKey=trace.page+'/'+trace.modelObject;
    if (!byModelObject.has(modelKey)) byModelObject.set(modelKey,trace);
    for (const {targetObjectId} of trace.targetObjects) {
      if (!targetObjectId) continue;
      const targetKey=JSON.stringify([trace.page,targetObjectId]);
      if (!byTargetObject.has(targetKey)) byTargetObject.set(targetKey,trace);
    }
  }
  const outputForChange=change=>{
    const trace=change.targetObjectId ? byTargetObject.get(JSON.stringify([change.page,change.targetObjectId]))
      : byModelObject.get(change.page+'/'+change.object);
    if (!trace) return 'unclassified';
    const partlyInPdf=isPartlyInPdfBackground(trace);
    const inPdf=isInPdfBackground(trace);
    if (partlyInPdf) return 'partly-pdf-background';
    const hasNative=trace.targetObjects.length>0;
    return inPdf && hasNative ? 'partly-pdf-background' : inPdf ? 'pdf-background' : 'native';
  };
  const changes=widthChanges.map(change=>({...change,output:outputForChange(change)}));
  const count=output=>new Set(changes.filter(change=>change.output===output)
    .map(({page,object})=>page+'/'+object)).size;
  return {changes,counts:{nativeObjects:count('native'),pdfBackgroundObjects:count('pdf-background'),
    partlyPdfBackgroundObjects:count('partly-pdf-background'),unclassifiedObjects:count('unclassified')}};
}

function expectsPdfDrawing(item) {
  // Empty text boxes may still paint a background.
  if (item?.kind==='text') return Boolean(item.text || item.backgroundColor);
  if (item?.kind==='stroke' || item?.kind==='image') return item.opacity!==0;
  return true;
}

export function auditObjectTraceCoverage(model,objectEncoding) {
  const pageOrder=model.pageOrder??model.pages.map((_,index)=>index+1);
  const expected=new Map();
  for (const [index,sourcePage] of pageOrder.entries()) {
    for (const [object,item] of model.pages[sourcePage-1].annotations.entries()) {
      expected.set([index+1,sourcePage,object+1].join('/'),{page:index+1,sourcePage,modelObject:object+1,
        sourceObjectId:item.sourceId??null,kind:item.kind});
    }
  }
  if (!Array.isArray(objectEncoding)) {
    const missing=[...expected.values()];
    return {status:missing.length?'incomplete':'complete',expectedModelObjects:expected.size,
      tracedModelObjects:0,missing,duplicates:[],unexpected:[],invalid:[],identityMismatches:[]};
  }
  const counts=new Map(),unexpected=[],invalid=[],identityMismatches=[];
  for (const [index,trace] of objectEncoding.entries()) {
    const page=trace.page, sourcePage=trace.sourcePage??pageOrder[page-1];
    const modelObject=trace.modelObject??trace.object;
    if (!Number.isInteger(page) || page<1 || page>pageOrder.length ||
        !Number.isInteger(sourcePage) || !Number.isInteger(modelObject)) {
      invalid.push({trace:index+1,page:page??null,sourcePage:sourcePage??null,modelObject:modelObject??null,
        reason:'追踪缺少有效的输出页、源页或模型对象序号'});
      continue;
    }
    const key=[page,sourcePage,modelObject].join('/');
    if (!expected.has(key)) {
      unexpected.push({trace:index+1,page,sourcePage,modelObject,sourceObjectId:trace.sourceObjectId??null,
        reason:'追踪指向当前输出页中不存在的模型对象'});
      continue;
    }
    const expectedItem=expected.get(key);
    const actualSourceObjectId=trace.sourceObjectId??trace.sourceId??null;
    const actualKind=trace.modelKind??trace.kind??null;
    if ((expectedItem.sourceObjectId!==null && actualSourceObjectId!==expectedItem.sourceObjectId) ||
        actualKind!==expectedItem.kind) {
      identityMismatches.push({...expectedItem,trace:index+1,actualSourceObjectId,actualKind,
        reason:'追踪中的源对象 ID 或模型类型与对应页内对象不一致'});
    }
    counts.set(key,(counts.get(key)??0)+1);
  }
  const missing=[],duplicates=[];
  for (const [key,item] of expected) {
    const count=counts.get(key)??0;
    if (!count) missing.push(item);
    else if (count>1) duplicates.push({...item,traces:count});
  }
  const tracedModelObjects=[...counts.values()].filter(count=>count>0).length;
  return {status:missing.length||duplicates.length||unexpected.length||invalid.length||identityMismatches.length?'incomplete':'complete',
    expectedModelObjects:expected.size,tracedModelObjects,missing,duplicates,unexpected,invalid,identityMismatches};
}

const objectPropertyDefaults={rotation:0,opacity:1,align:'left',letterSpacing:0,bold:false,italic:false,underline:false,strikethrough:false};
const textStyleProperties=['fontKey','fontSize','color','opacity','bold','italic','underline','strikethrough','highlightColor'];

function sameObjectProperty(before,after) {
  if (Array.isArray(before) || Array.isArray(after)) return JSON.stringify(before)===JSON.stringify(after);
  return typeof before==='number' && typeof after==='number' ? Math.abs(before-after)<1e-5 : before===after;
}

function sameObjectRect(before,after) {
  return Array.isArray(before) && Array.isArray(after) && before.length===after.length &&
    before.every((value,index)=>sameObjectProperty(value,after[index]));
}

function effectiveTextStyles(item,length) {
  const intervals=[];
  let cursor=0;
  const add=(end,run)=>{
    if (end<=cursor) return;
    intervals.push({start:cursor,end,style:Object.fromEntries(textStyleProperties.map(key=>
      [key,run?.[key]!==undefined ? run[key] : item[key]??objectPropertyDefaults[key]??null]))});
    cursor=end;
  };
  for (const run of item.runs??[]) {
    if (!Number.isInteger(run.start) || !Number.isInteger(run.end) || run.end<=run.start) continue;
    if (run.start>=length) break;
    if (run.end<=cursor) continue;
    add(run.start);
    add(Math.min(run.end,length),run);
  }
  add(length);
  return intervals;
}

function compareEffectiveTextStyles(before,after) {
  const length=[...before.text].length;
  const source=effectiveTextStyles(before,length), target=effectiveTextStyles(after,length);
  const differences=[];
  let left=0,right=0;
  while(left<source.length && right<target.length) {
    const a=source[left], b=target[right];
    const start=Math.max(a.start,b.start), end=Math.min(a.end,b.end);
    const changes=textStyleProperties.filter(key=>!sameObjectProperty(a.style[key],b.style[key])).map(property=>
      ({property,before:a.style[property],after:b.style[property]}));
    if (changes.length) differences.push({start,end,changes});
    if (a.end===end) left++;
    if (b.end===end) right++;
  }
  return differences;
}

export function readbackDifferenceDetails(readback) {
  const details=[];
  if (readback.verifiedOriginalInkWidths) details.push('回读核对 '+readback.verifiedOriginalInkWidths+' 条笔迹的原始逐点线宽');
  const stroke=readback.strokeComparison;
  if (stroke?.attributeDifferences.length) {
    const plannedColors=stroke.attributeDifferences.filter(change=>change.property==='color' && change.planned===change.after).length;
    const remaining=stroke.attributeDifferences.length-plannedColors;
    if (plannedColors) details.push(plannedColors+' 条胶带拆分笔迹按计划使用花纹颜色，详见报告');
    if (remaining) details.push('回读发现 '+remaining+' 项笔迹属性差异，详见报告');
  }
  if (stroke?.pressureDifferences.length) details.push('回读发现 '+stroke.pressureDifferences.length+' 项逐点压感差异或无法一一比较的笔迹，详见报告');
  if (stroke?.encodedWidthDifferences?.length) details.push('回读发现 '+stroke.encodedWidthDifferences.length+' 条笔迹的实际线宽与导出计划不同，详见报告');
  const objectDifferences=readback.nativeObjectComparison?.attributeDifferences??[];
  if (objectDifferences.length) {
    const text=objectDifferences.filter(item=>item.kind==='text').length;
    const image=objectDifferences.filter(item=>item.kind==='image').length;
    details.push('回读发现 '+objectDifferences.length+' 项文本或图片属性差异（文本 '+text+'、图片 '+image+'），详见报告');
  }
  const padding=readback.nativeObjectComparison?.textContainerPadding??[];
  if (padding.length) details.push(padding.length+' 个 Notability 文本框按导出计划增加了容器内边距，实际换行尚未验证');
  const frames=readback.nativeObjectComparison?.plannedTextFrameChanges??[];
  if (frames.length) details.push(frames.length+' 个 FreeNotes 文本框的边界变化与导出计划一致，实际换行尚未验证');
  return details;
}

function isNativeTape(target,item) {
  if (item.kind!=='stroke') return false;
  if (target==='starnote') return item.sourceType===39 && Boolean(item.starTape);
  if (target==='note') return item.notabilityReviewTape===true;
  return ['goodnotes','freenotes'].includes(target) && item.brush==='tape';
}

function verifyCompanionPageAttachments(restored,expected) {
  const byDocument=new Map();
  const matchedByPage=new Map();
  return expected.map(({page,sourcePage,file,sourceSize})=>{
    const paper=restored.pages[page-1]?.paper;
    if (paper && !byDocument.has(paper.pdf)) {
      byDocument.set(paper.pdf,readPdfDocumentAttachments(paper.pdf,{pageAnnotations:true}));
    }
    const candidates=byDocument.get(paper?.pdf);
    if (!matchedByPage.has(page)) matchedByPage.set(page,new Set());
    const matched=matchedByPage.get(page);
    const targetSize=paper && pageSize(paper.pdf.getPage(paper.index));
    const rect=sourceSize && targetSize
      ? file.rect.map((value,index)=>value*targetSize[index%2]/sourceSize[index%2]) : file.rect;
    const match=candidates?.findIndex((candidate,index)=>!matched.has(index) &&
      matchesPdfAttachment(candidate,{...file,page:paper.index+1,rect}))??-1;
    if (match<0) {
      const displaced=candidates?.find((candidate,index)=>!matched.has(index) &&
        matchesPdfAttachment(candidate,{...file,page:paper.index+1,rect:undefined}));
      if (displaced) {
        const error=objectFailure(page,'配套 PDF 页面附件','回读附件位置与预期不一致 '+file.name);
        Object.assign(error.objectIssue,{expectedRect:rect,actualRect:displaced.rect});
        throw error;
      }
      throw objectFailure(page,'配套 PDF 页面附件','回读未在对应底图页找到附件 '+file.name);
    }
    matched.add(match);
    return {page,companionPage:sourcePage,name:file.name,size:file.bytes.length,
      companionRect:file.rect,outputPdfRect:candidates[match].rect,clientOpen:'not-tested'};
  });
}

function verifyBackgroundDocumentAttachments(restored,expected,type) {
  const candidatesByPdf=new Map();
  return expected.flatMap(({page,files})=>{
    const pdf=restored.pages[page-1]?.paper?.pdf;
    if (!candidatesByPdf.has(pdf)) candidatesByPdf.set(pdf,pdf ? readPdfDocumentAttachments(pdf) : []);
    const candidates=candidatesByPdf.get(pdf);
    return files.map(file=>{
      const index=candidates.findIndex(candidate=>matchesPdfAttachment(candidate,file));
      if (index<0) throw objectFailure(page,type,'回读未找到内容一致的附件 '+file.name);
      candidates.splice(index,1);
      return {page,name:file.name,mimeType:file.mimeType,size:file.bytes.length,clientOpen:'not-tested'};
    });
  });
}

export async function verifyExportReadback(bytes,target,name,model,objectEncoding,pdfBackgrounds,attachments=[],recordingEncoding=[],widthChanges=[],pdfResources,pdfExportModel=model,pdfPageRecords,pathPlans,companionAttachments=[],pdfBackgroundAttachments=[],companionDocumentAttachments,backgroundDocumentAttachments=[],companionRender,pdfInkWidthPlans) {
  const cardRecords=target==='marginpkg' ? new Map() : undefined;
  const reuseErasure=target==='freenotes' && objectEncoding?.some(trace=>trace.targetObjects.some(item=>item.nativeErasureReused));
  const reuseRecordingFiles=target==='freenotes' && Boolean(model.freeNotesRecordingFiles?.size);
  const restored=await readExportedModel(bytes,target,name,cardRecords,reuseErasure,reuseRecordingFiles);
  let verifiedNativeRecordingFiles=0;
  if (reuseRecordingFiles) {
    const before=model.freeNotesRecordingFiles, after=restored.freeNotesRecordingFiles;
    if (!before || before.size!==after?.size || [...before].some(([path,data])=>
      !after.has(path) || !sameBytes(data,after.get(path)))) {
      throw objectFailure(null,'FreeNotes 录音','回读录音索引、音频文件或扩展记录与源文件不一致');
    }
    verifiedNativeRecordingFiles=before.size;
  }
  const byPath=new Map(restored.embeddedFiles?.map(file=>[file.archivePath,file]));
  let verifiedAttachments=0;
  for(const trace of attachments) {
    if(trace.status!=='exported') continue;
    const source=model.pages[trace.sourcePage-1].embeddedFiles[trace.object-1];
    const file=byPath.get(trace.targetFile);
    if(!file || file.page!==trace.page || file.sourceId!==(source.sourceId??null) ||
       file.name!==(source.name||'附件') || file.mimeType!==(source.mimeType||'application/octet-stream') ||
       !file.rect.every((n,i)=>n===(source.rect??[0,0,36,36])[i]) || !sameBytes(file.bytes,source.bytes))
      throw objectFailure(trace.page,'附件','回读内容或页面信息不一致');
    verifiedAttachments++;
  }
  let verifiedRecordings=0;
  for (const trace of recordingEncoding.filter(item=>item.status==='exported')) {
    const source=model.recordings?.[trace.object-1];
    const page=trace.page??source?.page??null;
    const targetName=trace.targetFile?.split('/').at(-1);
    const matches=(restored.recordings??[]).filter(recording=>recording.name?.split('/').at(-1)===targetName);
    const [recording]=matches;
    if (matches.length!==1 || !sameBytes(recording?.bytes,source?.bytes)) {
      throw objectFailure(page,'录音','回读未找到唯一且字节一致的录音文件 '+(targetName??''));
    }
    if (Number.isFinite(trace.durationSeconds) &&
        (!Number.isFinite(recording.duration) || Math.abs(recording.duration-trace.durationSeconds)>1e-6)) {
      throw objectFailure(page,'录音','回读录音时长与导出记录不一致 '+targetName);
    }
    if (Number.isFinite(trace.recordedAt) && recording.recordedAt!==trace.recordedAt) {
      throw objectFailure(page,'录音','回读录音创建时间与导出记录不一致 '+targetName);
    }
    if (target==='starnote' && trace.targetPage!==undefined && (recording.page??null)!==trace.targetPage) {
      throw objectFailure(page,'录音','回读录音关联页与导出计划不一致 '+targetName);
    }
    verifiedRecordings++;
  }
  const pages=restored.pages.map(page=>target==='onenote'?page.storedPageSize:page.size);
  const pdfScale=target==='pdf' ? pdfExportModel.pdfOutputScale??1 : 1;
  const expected=(model.pageOrder??model.pages.map((_,index)=>index+1)).map(page=>
    model.pages[page-1].size.map(value=>value*pdfScale));
  if (pages.length!==expected.length) throw Error('导出回读页数不一致，预期 '+expected.length+' 页，实际 '+pages.length+' 页');
  const mismatches=[];
  for (let index=0;index<expected.length;index++) {
    if (expected[index].some((value,axis)=>!Number.isFinite(pages[index][axis]) || Math.abs(value-pages[index][axis])>0.02)) {
      mismatches.push({page:index+1,expected:expected[index],actual:pages[index]});
    }
  }
  if (mismatches.length) throw Object.assign(Error('导出回读页面尺寸不一致'),{pageMismatches:mismatches});
  const verifiedBookmarkPages=[];
  if (target==='note') for (const [index,sourcePage] of model.pageOrder.entries()) {
    const expected=Boolean(model.pages[sourcePage-1].bookmarked);
    if (Boolean(restored.pages[index].bookmarked)!==expected) {
      throw objectFailure(index+1,'页面书签','Notability 回读书签状态与源页面不一致');
    }
    if (expected) verifiedBookmarkPages.push(index+1);
  }
  const verifiedCompanionPageAttachments=verifyCompanionPageAttachments(restored,companionAttachments);
  const verifiedCompanionDocumentAttachments=verifyBackgroundDocumentAttachments(restored,
    companionDocumentAttachments ? [companionDocumentAttachments] : [],'配套 PDF 文档附件');
  const verifiedBackgroundDocumentAttachments=verifyBackgroundDocumentAttachments(restored,
    backgroundDocumentAttachments,'PDF 底图文档附件');
  const verifiedPdfBackgroundAttachments=[];
  const matchedBackgroundFiles=new Map();
  for (const {page,sourcePage,object} of pdfBackgroundAttachments) {
    const source=model.pages[sourcePage-1];
    const file=source.embeddedFiles[object-1];
    const paper=restored.pages[page-1]?.paper;
    if (!paper) throw objectFailure(page,'PDF 底图附件','回读缺少附件所在的底图 '+file.name);
    const pageAnnotations=!file.documentAttachment;
    if (!matchedBackgroundFiles.has(paper.pdf)) matchedBackgroundFiles.set(paper.pdf,new Map());
    const byKind=matchedBackgroundFiles.get(paper.pdf);
    if (!byKind.has(pageAnnotations)) byKind.set(pageAnnotations,readPdfDocumentAttachments(paper.pdf,{pageAnnotations}));
    const candidates=byKind.get(pageAnnotations);
    const size=pageSize(paper.pdf.getPage(paper.index));
    const rect=file.rect?.map((coordinate,axis)=>coordinate*size[axis%2]/source.size[axis%2]);
    const match=candidates.findIndex(item=>matchesPdfAttachment(item,{...file,page:pageAnnotations ? paper.index+1 : undefined,rect}));
    if (match<0) throw objectFailure(page,'PDF 底图附件','回读附件内容、页码或位置不一致 '+file.name);
    const [retained]=candidates.splice(match,1);
    verifiedPdfBackgroundAttachments.push({page,object,name:file.name,scope:pageAnnotations ? 'page' : 'document',
      size:file.bytes.length,rect:retained.rect,clientOpen:'not-tested'});
  }
  const oneNoteCanvasExpansion=target==='onenote' ? restored.pages.flatMap(({size,storedPageSize},index)=>
    size.some((value,axis)=>value-storedPageSize[axis]>0.02)
      ? [{page:index+1,storedSize:storedPageSize,importCanvasSize:size}] : []) : [];
  const originalStandalonePdf=target==='pdf' && reusableOriginalPdf(pdfExportModel,pdfExportModel.pageOrder,{writePageBookmarks:true});
  if (target==='pdf' && !originalStandalonePdf) {
    const expected=pdfExportModel.pageOrder.flatMap((sourcePage,index)=>
      pdfExportModel.pages[sourcePage-1].bookmarked ? [index+1] : []);
    if (expected.length) {
      const actual=pdfPageBookmarkEntries(restored.pages[0].paper.pdf);
      const mismatch=expected.find((page,index)=>actual[index]?.page!==page || actual[index]?.title!=='Page '+page);
      if (mismatch!==undefined) {
        throw objectFailure(mismatch??null,'页面书签','PDF 回读书签标题或目标页与导出计划不一致');
      }
      verifiedBookmarkPages.push(...expected);
    }
  }
  if (originalStandalonePdf && !sameBytes(bytes,originalStandalonePdf)) {
    throw Error('导出回读与原始 PDF 字节不一致');
  }
  const pdfPageGeometryVerifiedPages=[];
  const pdfPageRecordVerifiedPages=[];
  if ((target==='pdf' && !originalStandalonePdf) || (target==='marginpkg' && pdfPageRecords?.length)) {
    for (const [index,{paper}] of restored.pages.entries()) {
      const sourcePage=pdfExportModel.pageOrder?.[index]??index+1;
      const actual=paper.pdf.getPage(paper.index);
      if (pdfPageRecords) {
        const expected=pdfPageRecords[index], record=pdfPageRecord(actual);
        if (!expected || expected.pageRef!==record.pageRef || expected.contents.length!==record.contents.length ||
            expected.contents.some((ref,i)=>ref!==record.contents[i])) {
          const error=objectFailure(index+1,'PDF 页面','回读页序或内容流引用不一致');
          error.objectIssue.sourcePage=sourcePage;
          throw error;
        }
        if (expected.contentChecksums && expected.contentChecksums.some((checksum,i)=>
          !checksum || !record.contentChecksums[i] || checksum.some((value,j)=>value!==record.contentChecksums[i][j]))) {
          const error=objectFailure(index+1,'PDF 页面','回读内容流与导出前的内容不一致');
          error.objectIssue.sourcePage=sourcePage;
          throw error;
        }
        if (expected.resourceChecksum!==undefined && expected.resourceChecksum!==record.resourceChecksum) {
          const error=objectFailure(index+1,'PDF 页面','回读页面的绘制资源与导出前的内容不一致');
          error.objectIssue.sourcePage=sourcePage;
          throw error;
        }
        if (expected.presentationChecksum!==undefined && expected.presentationChecksum!==record.presentationChecksum) {
          const error=objectFailure(index+1,'PDF 页面','回读页面的裁切、旋转、单位或透明度组与导出前不一致');
          error.objectIssue.sourcePage=sourcePage;
          throw error;
        }
        if (expected.annotationChecksums && (expected.annotationChecksums.length!==record.annotationChecksums.length ||
            expected.annotationChecksums.some((checksum,i)=>checksum!==record.annotationChecksums[i]))) {
          const error=objectFailure(index+1,'PDF 批注','回读批注数量、位置或外观与导出前不一致');
          error.objectIssue.sourcePage=sourcePage;
          throw error;
        }
        if (expected.linkDestinations && JSON.stringify(expected.linkDestinations)!==JSON.stringify(record.linkDestinations)) {
          const error=objectFailure(index+1,'PDF 链接','回读链接目标与导出前不一致');
          error.objectIssue.sourcePage=sourcePage;
          throw error;
        }
        pdfPageRecordVerifiedPages.push(index+1);
      }
      const source=pdfExportModel.pages[sourcePage-1];
      if (!source.paper) continue;
      const matches=matchesPdfPaperGeometry({...source,size:source.size.map(value=>value*pdfScale)},actual);
      if (matches===false) {
        const error=objectFailure(index+1,'PDF 底图','回读页面的裁切框或旋转不一致，或页面单位发生变化');
        error.objectIssue.sourcePage=sourcePage;
        throw error;
      }
      if (matches) pdfPageGeometryVerifiedPages.push(index+1);
    }
  }
  const backgroundPages=[];
  const missingBackgrounds=[];
  const generatedBackgroundPages=new Set(pdfBackgrounds?.map(entry=>entry.page));
  const backgroundObjectPages=new Set();
  const backgroundDrawingPages=new Set();
  for (const trace of objectEncoding??[]) {
    if (!isInPdfBackground(trace) && !isPartlyInPdfBackground(trace)) continue;
    backgroundObjectPages.add(trace.page);
    const sourcePage=model.pageOrder?.[trace.page-1]??trace.page;
    const item=model.pages[sourcePage-1]?.annotations[(trace.modelObject??trace.object)-1];
    if (expectsPdfDrawing(item)) backgroundDrawingPages.add(trace.page);
  }
  const verifiedPdfBackgroundPages=new Map();
  const oneNoteBackgroundImagePages=[];
  // A standalone PDF has no separate background reference to verify.
  for (const [index,page] of (target==='pdf'?[]:restored.pages).entries()) {
    const sourcePage=model.pageOrder?.[index]??index+1;
    const expectedBackground=Boolean(model.pages[sourcePage-1].paper?.pdf || generatedBackgroundPages.has(index+1) ||
      backgroundObjectPages.has(index+1));
    if (target==='onenote') {
      const expectedImages=(model.pages[sourcePage-1].backgroundImages?.length??0)+Number(expectedBackground);
      if ((page.backgroundImages?.length??0)<expectedImages) {
        missingBackgrounds.push({page:index+1,sourcePage,type:'OneNote 底图',reason:'导出回读缺少背景图片'});
      } else if (expectedImages) oneNoteBackgroundImagePages.push(index+1);
      continue;
    }
    const paper=page.paper;
    if (paper?.pdf && Number.isInteger(paper.index) && paper.index>=0 && paper.index<paper.pdf.getPageCount()) {
      if (expectedBackground) {
        backgroundPages.push(index+1);
        verifiedPdfBackgroundPages.set(index+1,{page:index+1,sourcePage,resource:paper.resource??null,resourcePage:paper.index+1});
      } else if (pdfResources && (target==='starnote' || !isBlankPdfContent(paper.pdf.getPage(paper.index)))) {
        missingBackgrounds.push({page:index+1,sourcePage,type:'PDF 底图',reason:'导出回读发现未计划的 PDF 底图页引用'});
      }
    } else if (expectedBackground) {
      missingBackgrounds.push({page:index+1,sourcePage,type:'PDF 底图',reason:'导出回读缺少有效的 PDF 底图页引用'});
    }
  }
  if (missingBackgrounds.length) throw Object.assign(Error(missingBackgrounds[0].reason),
    {objectIssues:missingBackgrounds});
  const {originalPdfVerifiedPages,packagedPdfVerifiedPages}=verifyPdfBackgroundMappings(
    model,restored,pdfBackgrounds,verifiedPdfBackgroundPages,target,objectEncoding,pdfResources);
  if (['goodnotes','freenotes','note'].includes(target) && ['pdf','starnote'].includes(model.sourceFormat)) {
    const scale=target==='goodnotes' ? 6/11 : 1;
    for (const [page,{sourcePage}] of verifiedPdfBackgroundPages) {
      // A companion PDF can replace the original paper intentionally. Check
      // the geometry of the paper supplied to the exporter in that case.
      const source=pdfExportModel.pages[sourcePage-1];
      const actual=restored.pages[page-1].paper;
      if (!source.paper || source.edits?.length) continue;
      const scaled={...source,size:source.size.map(value=>value*scale)};
      if (!matchesPdfPaperGeometry(scaled,actual.pdf.getPage(actual.index))) {
        const error=objectFailure(page,'PDF 底图','回读底图的裁切框或旋转与源 PDF 不一致，或页面单位发生变化');
        error.objectIssue.sourcePage=sourcePage;
        throw error;
      }
      pdfPageGeometryVerifiedPages.push(page);
    }
  }
  const blankBackgrounds=restored.pages.flatMap((page,index)=>{
    const sourcePage=model.pageOrder?.[index]??index+1;
    const source=model.pages[sourcePage-1];
    const original=source.paper, actual=page.paper;
    const hasSourceDrawing=original?.pdf && !source.edits?.length &&
      !isBlankPdfContent(original.pdf.getPage(original.index));
    const hasBackgroundObjects=backgroundDrawingPages.has(index+1);
    if ((!hasSourceDrawing && !hasBackgroundObjects) || !actual?.pdf ||
        !isBlankPdfContent(actual.pdf.getPage(actual.index))) return [];
    const reason=hasSourceDrawing ? '源 PDF 底图含有绘制内容，但导出回读的对应页为空' :
      '导出计划要求将对象写入 PDF 底图，但导出回读的对应页为空';
    return [{page:index+1,sourcePage,type:'PDF 底图',reason}];
  });
  if (blankBackgrounds.length) throw Object.assign(Error(blankBackgrounds[0].reason),{objectIssues:blankBackgrounds});
  const brushCodeField={freenotes:'freeNotesToolCode',note:'notabilityCurveStyle',goodnotes:'goodnotesBrushCode',starnote:'sourceType',hinote:'hinotePenCode'}[target];
  const checkBrushCode=(record,actual)=>{
    if (!brushCodeField || record.expectedBrushCode===undefined || record.expectedBrushCode===actual[brushCodeField]) return;
    objectIssues.push({...record,actualBrushCode:actual[brushCodeField]??null,
      reason:'回读笔刷编码与导出记录不一致'});
  };
  const trackedObjects=objectEncoding?.flatMap(trace=>trace.targetObjects
    .map(item=>{
      const expectedBrushCode=target==='note'?item.curveStyle:target==='hinote'?item.penCode:item.brushCode;
      return {page:item.page??trace.page,kind:item.kind,type:item.kind==='stroke'?'笔迹':item.kind==='shape'?'图形':
      item.kind==='text'?'文本':item.kind==='image'?'图片':item.kind==='card'?'MarginNote 卡片':item.kind,
      sourceObjectId:trace.sourceObjectId,targetObjectId:item.targetObjectId,
      ...(expectedBrushCode===undefined ? {} : {expectedBrushCode}),
      ...(item.nativeBrushReused ? {nativeBrushReused:true} : {}),
      ...(item.nativeCurveReused ? {nativeCurveReused:true} : {}),
      ...(item.nativeGroupIndex!==undefined ? {nativeGroupIndex:item.nativeGroupIndex,nativeGroupMember:item.nativeGroupMember} : {}),
      ...(item.starGeometryParts ? {starGeometryParts:item.starGeometryParts} : {}),
      ...(item.nativeRecognitionReused ? {nativeRecognitionReused:true} : {}),
      ...(item.nativeFillReused ? {nativeFillReused:true} : {}),
      ...(item.rectangularTapeShape ? {rectangularTapeShape:true} : {}),
      ...(item.nativeErasureReused ? {nativeErasureReused:true} : {}),
      ...(item.nativeTapeStyleReused ? {nativeTapeStyleReused:true} : {}),
      ...(item.textContainerPadding ? {textContainerPadding:item.textContainerPadding} : {}),
      ...(item.textFrame ? {textFrame:item.textFrame} : {}),
      ...(item.fullPageText ? {fullPageText:true} : {}),
      modelObject:trace.modelObject??trace.object,direct:trace.targetObjects.length===1};
    }))??[];
  const invalidRecords=trackedObjects.filter(record=>!record.targetObjectId).map(record=>({
    ...record,targetObjectId:null,reason:'导出记录缺少目标对象 ID，无法核对是否保留',
  }));
  if (invalidRecords.length) throw Object.assign(Error('导出记录缺少目标对象 ID'),{objectIssues:invalidRecords});
  const trackedStrokes=trackedObjects.filter(item=>['stroke','shape'].includes(item.kind));
  const tagComponents=objectEncoding?.filter(trace=>trace.method==='native-tag-component')??[];
  const shapeComponents=new Map();
  for (const trace of objectEncoding??[]) {
    if (trace.method!=='native-shape-component') continue;
    const key=JSON.stringify([trace.page,trace.partOfTargetObjectId]);
    if (!shapeComponents.has(key)) shapeComponents.set(key,[]);
    shapeComponents.get(key).push(trace);
  }
  const objectsByPage=trackedObjects.length ? restored.pages.map(page=>{
    const byId=new Map();
    for (const item of page.annotations) {
      const id=item.targetObjectId??item.sourceId;
      if (!id) continue;
      if (!byId.has(id)) byId.set(id,[]);
      byId.get(id).push(item);
    }
    return byId;
  }) : [];
  const objectIssues=[];
  const verifiedGoodnotesLayerPages=[];
  if (target==='goodnotes') {
    const layers=new Map();
    for (const trace of objectEncoding??[]) for (const object of trace.targetObjects) {
      if (!Number.isInteger(object.paintOrder)) continue;
      const page=object.page??trace.page;
      if (!layers.has(page)) layers.set(page,[]);
      layers.get(page).push(object);
    }
    for (const [page,objects] of layers) {
      if (objects.length<2 || !objects.some(object=>object.kind==='image')) continue;
      const actual=[...objectsByPage[page-1]?.keys()??[]];
      const plannedIds=new Set(objects.map(object=>object.targetObjectId));
      // The per-object checks report missing, extra and duplicate IDs.
      if (plannedIds.size!==objects.length || actual.length!==objects.length || actual.some(id=>!plannedIds.has(id))) continue;
      const planned=objects.sort((a,b)=>a.paintOrder-b.paintOrder);
      const index=planned.findIndex((object,index)=>object.targetObjectId!==actual[index]);
      if (index===-1) verifiedGoodnotesLayerPages.push(page);
      else objectIssues.push({page,type:'Goodnotes 图片层级',targetObjectId:planned[index]?.targetObjectId,
        reason:'Goodnotes 回读的原生对象层级与导出顺序不一致'});
    }
  }
  let verifiedNativeErasureRecords=0;
  const checkErasure=(record,original,actual)=>{
    if (!record.nativeErasureReused) return;
    const before=original?.freeNotesMaskedInk, after=actual.freeNotesMaskedInk;
    const stamp=Uint8Array.of(8,1);
    if (!before || !after || original.freeNotesInkScale!==actual.freeNotesInkScale ||
        !sameBytes(restampMaskedInk(before,"ink",stamp),restampMaskedInk(after,"ink",stamp))) {
      objectIssues.push({...record,reason:"FreeNotes 原生擦除笔迹与源记录不一致"});
    } else verifiedNativeErasureRecords++;
  };
  const matchedObjects=new Set();
  const matchedTargetObjects={};
  const matchedTags=new Map();
  const nativeObjectComparison={compared:0,attributeDifferences:[],textStyleEncodingDifferences:[],textContainerPadding:[],textFramePrecision:[],plannedTextFrameChanges:[]};
  let verifiedNativeTapePaths=0;
  let verifiedNativeRecognitionRecords=0;
  let verifiedFreeNotesFullPageTexts=0;
  for (const record of trackedObjects) {
    if (['stroke','shape','card'].includes(record.kind)) continue;
    const candidates=objectsByPage[record.page-1]?.get(record.targetObjectId)??[];
    const matches=candidates.filter(item=>{
      if (record.kind==='tape') return isNativeTape(target,item);
      if (record.kind==='tag') return target==='starnote' && item.kind==='text' && item.sourceType===45 && item.starTag;
      return item.kind===record.kind && !item.starTag && !item.starTagPlate;
    });
    if (matches.length!==1) {
      objectIssues.push({...record,reason:!candidates.length?'未在导出笔记的对应页回读到此对象':
        matches.length?'回读发现多个同类型的同 ID 对象':'回读对象类型与导出记录不一致'});
      continue;
    }
    const [actual]=matches;
    if (matchedObjects.has(actual)) {
      objectIssues.push({...record,reason:'多个导出记录指向同一个回读对象'});
      continue;
    }
    matchedObjects.add(actual);
    checkBrushCode(record,actual);
    if (record.kind==='tag') {
      const plates=candidates.filter(item=>item.kind==='image' && item.sourceType===45 && item.starTagPlate===true);
      if (plates.length!==1) {
        objectIssues.push({...record,reason:'回读未找到唯一且与标签同 ID 的原生标签底板'});
        continue;
      }
      matchedTags.set(JSON.stringify([record.page,record.targetObjectId]),record.sourceObjectId);
      matchedObjects.add(plates[0]);
    }
    matchedTargetObjects[record.kind]=(matchedTargetObjects[record.kind]??0)+1;
    const sourcePage=model.pageOrder?.[record.page-1]??record.page;
    const original=model.pages[sourcePage-1]?.annotations[record.modelObject-1];
    if (record.nativeRecognitionReused) {
      const before=original?.starRecognition, after=actual.starRecognition;
      if (!before || !after || (before.color>>>0)!==(after.color>>>0) || (before.inkColor>>>0)!==(after.inkColor>>>0) ||
          before.fields.length!==after.fields.length || before.fields.some(([key,bytes],index)=>
            key!==after.fields[index][0] || !sameBytes(bytes,after.fields[index][1]))) {
        objectIssues.push({...record,sourcePage,reason:'StarNote 手写识别文字的原生字形字段与源记录不一致'});
        continue;
      }
      verifiedNativeRecognitionRecords++;
    }
    if (record.fullPageText) {
      if (!matchesFreeFullPageText(original?.freeNotesFullPageText,actual.freeNotesFullPageText,record.targetObjectId) ||
          !sameObjectRect(original.rect,actual.rect)) {
        objectIssues.push({...record,sourcePage,reason:'FreeNotes 回读的原生全文文本层或位置与源对象不一致'});
        continue;
      }
      verifiedFreeNotesFullPageTexts++;
    }
    checkErasure(record,original,actual);
    if (target==='starnote' && record.kind==='tape' && model.sourceFormat==='starnote') {
      const before=original?.starTape, after=actual.starTape;
      const changed=before ? [
        ...['pointBytes','box','matrix','brush','line','properties'].filter(key=>!sameBytes(before[key],after[key])),
        ...['diameter','color','secondaryColor'].filter(key=>before[key]!==after[key]),
      ] : ['sourceTape'];
      if (changed.length) {
        objectIssues.push({...record,sourcePage,changedFields:changed,reason:'StarNote 胶带的原生位置、路径或外观字段与源记录不一致'});
        continue;
      }
      verifiedNativeTapePaths++;
    }
    if (record.nativeTapeStyleReused && (!original?.freeNotesTapeStyle || !actual.freeNotesTapeStyle ||
        !sameBytes(original.freeNotesTapeStyle,actual.freeNotesTapeStyle))) {
      objectIssues.push({...record,reason:'FreeNotes 胶带样式与源记录不一致'});
      continue;
    }
    if (record.nativeTapeStyleReused) {
      if (original.points.length!==actual.points.length) {
        objectIssues.push({...record,reason:'FreeNotes 胶带采样点数量与源记录不一致'});
        continue;
      }
      const mismatch=original.points.findIndex(([x,y],index)=>{
        const [actualX,actualY]=actual.points[index];
        const before=original.width*(original.widthFactors?.[index]??1);
        const after=actual.width*(actual.widthFactors?.[index]??1);
        return Math.hypot(x-actualX,y-actualY)>0.001 || Math.abs(before-after)>0.001;
      });
      if (mismatch!==-1) {
        objectIssues.push({...record,sample:mismatch+1,reason:'FreeNotes 胶带采样点位置或线宽与源记录不一致'});
        continue;
      }
      verifiedNativeTapePaths++;
    }
    if (target==='goodnotes' && record.kind==='tape' && record.nativeBrushReused) {
      const before=original?.goodnotesTapeFields, after=actual.goodnotesTapeFields;
      if (!before || !after || before.length!==after.length || !before.every((bytes,index)=>sameBytes(bytes,after[index]))) {
        objectIssues.push({...record,reason:'Goodnotes 胶带的原生字段与源记录不一致'});
        continue;
      }
    }
    nativeObjectComparison.compared++;
    const properties=['text','tag'].includes(record.kind)
      ? ['text','rect','rotation','opacity','color','fontKey','fontSize','align','lineHeight','letterSpacing',
        'wrappingWidth','glyphBounds','backgroundColor','backgroundOpacity','bold','italic','underline',
        'strikethrough','highlightColor','runs']
      : record.kind==='image' ? ['rect','rotation','opacity'] : [];
    const reference={page:record.page,sourcePage,kind:record.kind,sourceObjectId:record.sourceObjectId,
      targetObjectId:record.targetObjectId,modelObject:record.modelObject};
    const verifyTextContent=(target==='note' && record.kind==='text') ||
      (target==='starnote' && ['text','tag'].includes(record.kind));
    if (verifyTextContent && original?.text!==actual.text) {
      const app=target==='note' ? 'Notability' : 'StarNote';
      objectIssues.push({...reference,type:'文本',reason:app+' 回读的原生文字内容与源对象不一致',
        expectedCharacters:[...(original?.text??'')].length,actualCharacters:[...actual.text].length});
    }
    const effectiveStyles=(target==='note' || target==='goodnotes') && record.kind==='text' &&
      typeof original?.text==='string' && original.text===actual.text && original.text.length>0
      ? compareEffectiveTextStyles(original,actual) : null;
    for (const property of properties) {
      const before=original?.[property]??objectPropertyDefaults[property]??null;
      const after=actual[property]??objectPropertyDefaults[property]??null;
      const equal=property==='rect' ? sameObjectRect(before,after) || before===after : sameObjectProperty(before,after);
      const difference={...reference,property,before,after};
      if (target==='freenotes' && property==='rect' && record.textFrame) {
        const planned=record.textFrame;
        if (!sameObjectRect(planned,after)) {
          nativeObjectComparison.attributeDifferences.push({...difference,planned,reason:'FreeNotes 回读文本框与导出计划不一致'});
        } else if (!equal) {
          nativeObjectComparison.plannedTextFrameChanges.push({...difference,planned,clientWrapping:'not-tested'});
        }
        continue;
      }
      if (equal) continue;
      const padding=record.textContainerPadding;
      if (target==='goodnotes' && record.kind==='text' && property==='rect' && Array.isArray(before) && before.length===4) {
        const [left,top,right,bottom]=before;
        const x=Math.fround(left), y=Math.fround(top);
        const encoded=[x,y,x+Math.fround(right-left),y+Math.fround(bottom-top)];
        if (sameObjectRect(encoded,after)) {
          nativeObjectComparison.textFramePrecision.push({...difference,encoding:'float32-origin-and-size',
            maxEdgeDeltaPt:Math.max(...before.map((value,index)=>Math.abs(value-after[index])))});
          continue;
        }
      }
      if (target==='note' && record.kind==='text' && property==='rect' && padding && Array.isArray(before) &&
          sameObjectRect([before[0],before[1],before[2]+padding,before[3]+padding],after)) {
        nativeObjectComparison.textContainerPadding.push({...difference,paddingPt:padding,clientWrapping:'not-tested'});
      } else if (effectiveStyles && (property==='runs'||textStyleProperties.includes(property))) {
        nativeObjectComparison.textStyleEncodingDifferences.push(difference);
      } else nativeObjectComparison.attributeDifferences.push(difference);
    }
    for (const range of effectiveStyles??[]) {
      if (target==='note') {
        nativeObjectComparison.attributeDifferences.push({...reference,property:'effectiveTextStyle',...range});
        continue;
      }
      const size=range.changes.find(change=>change.property==='fontSize');
      const otherStyles=range.changes.filter(change=>change.property!=='fontSize');
      if (otherStyles.length) nativeObjectComparison.attributeDifferences.push({
        ...reference,property:'effectiveTextStyle',...range,changes:otherStyles,
      });
      if (!size) continue;
      const {before,after}=size;
      const reason=Number.isFinite(before) && before>=1 && before<=10000 && after===Math.round(before*2)/2
        ? 'Goodnotes RTF 字号按 0.5 pt 精度取整' : 'Goodnotes 回读字号与预期不一致';
      nativeObjectComparison.attributeDifferences.push({...reference,...size,start:range.start,end:range.end,reason});
    }
    if (record.kind==='image' && original?.bytes instanceof Uint8Array && actual.bytes instanceof Uint8Array &&
        !sameBytes(original.bytes,actual.bytes)) nativeObjectComparison.attributeDifferences.push({page:record.page,
      sourcePage,kind:'image',sourceObjectId:record.sourceObjectId,targetObjectId:record.targetObjectId,
      modelObject:record.modelObject,property:'bytes',beforeBytes:original.bytes.length,afterBytes:actual.bytes.length,
      reason:'图片内容字节不同'});
  }
  for (const trace of tagComponents) {
    const key=JSON.stringify([trace.page,trace.partOfTargetObjectId]);
    if (target!=='starnote' || !matchedTags.has(key) || matchedTags.get(key)!==trace.sourceObjectId) {
      objectIssues.push({page:trace.page,kind:'tag-component',sourceObjectId:trace.sourceObjectId,
        targetObjectId:trace.partOfTargetObjectId,reason:'标签底板未关联到对应页的已回读原生标签'});
    }
  }
  const compareEncodedWidths=target==='note'||target==='freenotes';
  const strokeComparison={comparedRecords:0,comparedPoints:0,uncomparedRecords:0,
    maxPositionDeltaPt:null,maxWidthDeltaPt:null,maxPositionSample:null,maxWidthSample:null,
    ...(compareEncodedWidths ? {comparedEncodedWidthPoints:0,maxEncodedWidthDeltaPt:null,maxEncodedWidthSample:null,encodedWidthDifferences:[]} : {}),
    attributeDifferences:[],pressureDifferences:[],uncomparedPointRecords:[]};
  const plannedWidths=new Map(widthChanges.filter(change=>change.targetObjectId)
    .map(change=>[JSON.stringify([change.page,change.targetObjectId]),change]));
  const convertedPathComparison={matchedRecords:0,comparedPoints:0,comparedColorRecords:0,maxPositionDeltaPt:0,maxWidthDeltaPt:0};
  const reportedSplitObjects=new Set(), verifiedNotabilityGroups=new Map();
  let verifiedNativeCurves=0;
  const checkedOriginalWidths=new Set();
  let notabilityDocumentHeight=0;
  const notabilityControlTolerance=target==='note' ? restored.pages.map(page=>{
    notabilityDocumentHeight+=page.size[1]/page.size[0];
    return Math.max(.001,notabilityDocumentHeight*page.size[0]*2**-22);
  }) : [];
  let verifiedNativeBrushRecords=0;
  const shapeComparison={matchedRecords:0,comparedRecords:0,uncomparedRecords:0,geometryMismatches:0,
    attributeMismatches:0,uncomparedAttributeMismatches:0,attributeDifferences:[],uncomparedRecordsDetails:[]};
  for (const {direct, ...record} of trackedStrokes) {
    const candidates=objectsByPage[record.page-1]?.get(record.targetObjectId)??[];
    if (target==='starnote' && record.starGeometryParts) {
      const sourcePage=model.pageOrder?.[record.page-1]??record.page;
      const originalParts=model.pages[sourcePage-1]?.annotations.slice(record.modelObject-1,record.modelObject-1+record.starGeometryParts);
      const before=originalParts?.[0]?.starGeometryPart?.native;
      const after=candidates[0]?.starGeometryPart?.native;
      const key=JSON.stringify([record.page,record.targetObjectId]);
      const components=shapeComponents.get(key)??[];
      shapeComponents.delete(key);
      const componentIndices=new Set(components.map(trace=>trace.modelObject??trace.object));
      if (components.length!==record.starGeometryParts-1 || componentIndices.size!==components.length ||
          components.some(trace=>{
            const index=(trace.modelObject??trace.object)-record.modelObject;
            const item=model.pages[sourcePage-1]?.annotations[record.modelObject+index-1];
            return index<1 || index>=record.starGeometryParts || trace.sourceObjectId!==record.sourceObjectId ||
              item?.starGeometryPart?.native!==before || item?.starGeometryPart?.index!==index;
          })) {
        objectIssues.push({...record,sourcePage,reason:'StarNote 图形部件未完整关联到同一页的原生图形'});
        continue;
      }
      if (!before || !after || candidates.length!==record.starGeometryParts ||
          candidates.some((item,index)=>item.starGeometryPart?.native!==after || item.starGeometryPart.index!==index ||
            matchedObjects.has(item) || !originalParts[index] ||
            starGeometryAppearance(item)!==starGeometryAppearance(originalParts[index])) ||
          (before.color>>>0)!==(after.color>>>0) || before.diameter!==after.diameter || before.fields.length!==after.fields.length ||
          before.fields.some(([key,bytes],index)=>key!==after.fields[index][0] || !sameBytes(bytes,after.fields[index][1]))) {
        objectIssues.push({...record,sourcePage,reason:'StarNote 回读的原生几何定义、路径或绘制属性与源图形不一致'});
        continue;
      }
      for (const item of candidates) matchedObjects.add(item);
      shapeComparison.matchedRecords++;
      shapeComparison.comparedRecords++;
      continue;
    }
    const paired=target==='goodnotes' && record.kind==='shape' && candidates.length===2 &&
      candidates.some(item=>item.kind==='text' && item.goodnotesCaption);
    const actual=candidates.length===1 ? candidates[0] : paired ? candidates.find(item=>item.kind==='shape') : undefined;
    const snappedShape=target==='freenotes' && record.kind==='shape' &&
      actual?.kind==='stroke' && actual.freeNotesSnappedGeometry===true;
    const starShapePath=target==='starnote' && record.kind==='shape' && actual?.kind==='stroke' &&
      actual.sourceType===40 && Boolean(actual.starGeometry);
    if (!actual || (actual.kind!==record.kind && !snappedShape && !starShapePath) || isNativeTape(target,actual) ||
        (record.kind==='stroke' && actual.freeNotesSnappedGeometry===true)) {
      objectIssues.push({...record,reason:candidates.length>1?'回读发现多个同 ID 的笔迹或图形对象':actual?'回读对象类型与导出记录不一致':'未在导出笔记的对应页回读到此对象'});
      continue;
    }
    const sourcePage=model.pageOrder?.[record.page-1]??record.page;
    const original=model.pages[sourcePage-1]?.annotations[record.modelObject-1];
    if (record.nativeGroupIndex!==undefined) {
      const before=original?.notabilityGroupPart, after=actual.notabilityGroupPart;
      const checked=verifiedNotabilityGroups.get(record.nativeGroupIndex);
      if (!before || !after || after.native.index!==record.nativeGroupIndex ||
          before.member!==record.nativeGroupMember || after.member!==before.member ||
          !sameNotabilityGroupMember(original,actual) ||
          (checked ? checked.before!==before.native || checked.after!==after.native :
            !sameNotabilityGroup(before.native,after.native))) {
        objectIssues.push({...record,sourcePage,reason:'Notability 回读笔迹组的成员、顺序或原生定义不一致'});
        continue;
      }
      if (!checked) verifiedNotabilityGroups.set(record.nativeGroupIndex,{before:before.native,after:after.native});
    }
    checkErasure(record,original,actual);
    checkBrushCode(record,actual);
    if (matchedObjects.has(actual)) {
      objectIssues.push({...record,reason:'多个导出记录指向同一个回读对象'});
      continue;
    }
    matchedObjects.add(actual);
    const expectedOriginalWidths=pdfInkWidthPlans?.get(record.targetObjectId);
    if (expectedOriginalWidths) {
      checkedOriginalWidths.add(record.targetObjectId);
      const widths=actual.originalPdfInkWidths;
      if (!widths || widths.length!==expectedOriginalWidths.length ||
          expectedOriginalWidths.some((width,index)=>width!==widths[index])) {
        objectIssues.push({...record,sourcePage,reason:'回读的原始逐点线宽记录缺失或与导出计划不一致'});
      }
    }
    if (target==='starnote' && record.nativeBrushReused) {
      const before=original?.starBroadNib, after=actual.starBroadNib;
      if (!before || !after || !sameBytes(before.pointBytes,after.pointBytes) ||
          before.diameter!==after.diameter || before.color!==after.color || before.secondaryColor!==after.secondaryColor ||
          before.fields.length!==after.fields.length || !before.fields.every(([key,bytes],index)=>
            key===after.fields[index][0] && sameBytes(bytes,after.fields[index][1]))) {
        objectIssues.push({...record,sourcePage,reason:'StarNote 宽笔尖的原生点数据或笔刷参数与源笔迹不一致'});
        continue;
      }
      verifiedNativeBrushRecords++;
    }
    if (record.kind==='shape') {
      if (target==='goodnotes' && record.rectangularTapeShape) {
        shapeComparison.matchedRecords++;
        shapeComparison.comparedRecords++;
        const [left,top,right,bottom]=original?.tapeRect??[];
        const vertices=[[left,top],[right,top],[right,bottom],[left,bottom]];
        const tolerance=Math.max(1,...vertices.flat().map(Math.abs))*2**-22;
        const geometryMatched=actual.closed && actual.points?.length===4 &&
          actual.points.every((point,index)=>point.every((value,axis)=>Math.abs(value-vertices[index][axis])<=tolerance));
        const attributesMatched=actual.fill===original?.color && Math.abs(actual.fillOpacity-original?.opacity)<1e-6 &&
          (actual.width===0 || actual.opacity===0);
        if (!geometryMatched || !attributesMatched) {
          if (!geometryMatched) shapeComparison.geometryMismatches++;
          if (!attributesMatched) shapeComparison.attributeMismatches++;
          objectIssues.push({...record,sourcePage,geometryMatched,attributesMatched,
            reason:'Goodnotes 回读的胶带填色图形与源矩形边界或填色不一致'});
        }
        continue;
      }
      if (target==='goodnotes' && record.nativeFillReused) {
        const before=original?.goodnotesFill?.fields, after=actual.goodnotesFill?.fields;
        if (!before || !after || before.length!==after.length || !before.every((bytes,index)=>sameBytes(bytes,after[index]))) {
          objectIssues.push({...record,sourcePage,reason:'Goodnotes 填色图形的原生字段与源记录不一致'});
          continue;
        }
      }
      shapeComparison.matchedRecords++;
      const numericClose=(left,right)=>typeof left==='number' && typeof right==='number' && Math.abs(left-right)<1e-5;
      const samePoints=(left,right)=>left && right && left.length===right.length && left.every((point,index)=>
        point.length===right[index].length && point.every((value,axis)=>numericClose(value,right[index][axis])));
      const normalizedPoints=points=>{
        if (!Array.isArray(points)) return null;
        const normalized=points.map(point=>point.map(Number));
        if (normalized.length>1 && normalized[0].length===normalized.at(-1).length &&
            normalized[0].every((value,axis)=>numericClose(value,normalized.at(-1)[axis]))) normalized.pop();
        return normalized;
      };
      const sourcePoints=normalizedPoints(original?.points);
      const targetPoints=normalizedPoints(actual.points);
      const sameVertices=samePoints(sourcePoints,targetPoints);
      const nativeStrokeShape=target==='note' ? notabilityStrokePrimitive(original,model.sourceFormat,p=>p) : undefined;
      const quadratic=nativeStrokeShape?.geometry.controlPoint1;
      const sameCurve=quadratic && Array.isArray(actual.points) && samePoints([
        nativeStrokeShape.geometry.startPt,quadratic,nativeStrokeShape.geometry.endPt,
      ],sampledQuadratic(actual.points));
      const starEllipse=target==='starnote' && actual.sourceType===40 && ['circle','oval'].includes(actual.starGeometry);
      const ellipseType=snappedShape ? {2002:'ellipse',2003:'circle'}[actual.freeNotesCurveType] :
        starEllipse ? (actual.starGeometry==='oval'?'ellipse':'circle') :
          ['circle','ellipse'].includes(nativeStrokeShape?.kind) ? nativeStrokeShape.kind : undefined;
      const sourceEllipse=ellipseType && sourcePoints ? sampledEllipse(sourcePoints) : null;
      const targetEllipse=ellipseType && targetPoints ? sampledEllipse(targetPoints) : null;
      const sameEllipse=sourceEllipse && targetEllipse &&
        sourceEllipse.center.every((value,i)=>numericClose(value,targetEllipse.center[i])) &&
        sourceEllipse.axes.every((value,i)=>Math.abs(value-targetEllipse.axes[i])<1e-8*Math.max(1,Math.abs(value)));
      const unpaintedFill=(starShapePath || snappedShape || nativeStrokeShape) &&
        (original?.fillOpacity??(original?.fill?1:0))===0 && (actual.fillOpacity??(actual.fill?1:0))===0;
      const expectedClosed=nativeStrokeShape ? nativeStrokeShape.kind!=='line' :
        original?.closed??Boolean(original?.starGeometry && original.starGeometry!=='line');
      const shapeProperties=[['closed',expectedClosed,actual.closed??false],
        ['color',original?.color??'#000000',actual.color??'#000000'],['opacity',original?.opacity??1,actual.opacity??1],
        ...(!unpaintedFill ? [['fill',original?.fill,actual.fill],['fillOpacity',original?.fillOpacity,actual.fillOpacity]] : []),
        ['line',original?.line??'solid',actual.line??'solid'],['blend',!!original?.blend,!!actual.blend],
        ['shadow',original?.shadow,actual.shadow],['behindContent',!!original?.behindContent,!!actual.behindContent],
        ['width',original?.width,actual.width]];
      const mappedShapeType=nativeStrokeShape?.kind??original?.shapeType??original?.starGeometry;
      if (mappedShapeType!==undefined && !original?.oneNoteNativePolygon)
        shapeProperties.push(['shapeType',mappedShapeType,starEllipse && sameEllipse && mappedShapeType==='ellipse' ? 'ellipse' :
          actual.shapeType??ellipseType??actual.starGeometry??actual.freeNotesPolygon??(actual.freeNotesStraightGeometry ? 'line' : undefined)]);
      const differences=shapeProperties.flatMap(([property,before,after])=>{
        const equal=typeof before==='number' && typeof after==='number'?numericClose(before,after):before===after;
        return equal?[]:[{property,before,after}];
      });
      const geometryCompared=(original?.kind==='shape' || (starShapePath && original?.starGeometry) || nativeStrokeShape) &&
        (actual.kind==='shape' || starShapePath || snappedShape && Boolean(actual.freeNotesPolygon || actual.freeNotesStraightGeometry || sourceEllipse && targetEllipse)) &&
        Array.isArray(original.points) && Array.isArray(actual.points);
      if (geometryCompared) {
        shapeComparison.comparedRecords++;
        const sameGeometry=Boolean(quadratic ? sameCurve : ellipseType ? sameEllipse || sameVertices : sameVertices);
        if (!sameGeometry) shapeComparison.geometryMismatches++;
        if (differences.length) {
          shapeComparison.attributeMismatches+=differences.length;
          shapeComparison.attributeDifferences.push({page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,
            targetObjectId:record.targetObjectId,modelObject:record.modelObject,differences});
        }
        if (nativeStrokeShape && (!sameGeometry || differences.length)) {
          objectIssues.push({...record,sourcePage,geometryMatched:sameGeometry,attributeDifferences:differences,
            reason:'Notability 回读的原生图形路径或绘制属性与源图形不一致'});
        }
      } else {
        shapeComparison.uncomparedRecords++;
        shapeComparison.uncomparedAttributeMismatches+=differences.length;
        shapeComparison.uncomparedRecordsDetails.push({page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,
          targetObjectId:record.targetObjectId,modelObject:record.modelObject,attributeDifferences:differences,
          reason:'源或目标记录缺少可比较的图形顶点，属性仅列出差异，未计入已比较属性差异'});
      }
      continue;
    }
    const pathPlan=pathPlans?.get(record.targetObjectId);
    if (actual.kind==='stroke' && original?.kind==='stroke') {
      const sourceAttributes={color:original.color??'#000000',opacity:original.opacity??1,blend:!!original.blend,
        brush:original.brush??'standard-ink',line:original.line??'solid',highlighter:!!original.highlighter};
      const targetAttributes={color:actual.color??'#000000',opacity:actual.opacity??1,blend:!!actual.blend,
        brush:actual.brush??'standard-ink',line:actual.line??'solid',highlighter:!!actual.highlighter};
      for (const key of Object.keys(sourceAttributes)) {
        if (sourceAttributes[key]!==targetAttributes[key]) strokeComparison.attributeDifferences.push({
          page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,targetObjectId:record.targetObjectId,
          modelObject:record.modelObject,property:key,before:sourceAttributes[key],after:targetAttributes[key],
          ...(pathPlan?.[key]!==undefined ? {planned:pathPlan[key]} : {}),
        });
      }
      const sourceFactors=original.widthFactors??[];
      const targetFactors=actual.widthFactors??[];
      if (!direct) {
        const key=JSON.stringify([record.page,record.modelObject,record.kind]);
        if (!reportedSplitObjects.has(key)) {
          reportedSplitObjects.add(key);
          strokeComparison.pressureDifferences.push({page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,
            modelObject:record.modelObject,reason:'一个源笔迹被拆成多个目标对象，无法逐点一一比较宽度因子',
            targetObjectIds:objectEncoding.find(trace=>trace.page===record.page &&
              trace.modelObject===record.modelObject)?.targetObjects.map(item=>item.targetObjectId)??[]});
        }
      } else if (sourceFactors.length!==targetFactors.length) {
        strokeComparison.pressureDifferences.push({page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,
          targetObjectId:record.targetObjectId,modelObject:record.modelObject,reason:'逐点宽度样本数量不同',
          before:sourceFactors.length,after:targetFactors.length});
      } else for (let index=0;index<sourceFactors.length;index++) {
        if (Math.abs(sourceFactors[index]-targetFactors[index])>1e-5) strokeComparison.pressureDifferences.push({
          page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,targetObjectId:record.targetObjectId,
          modelObject:record.modelObject,sample:index+1,before:sourceFactors[index],after:targetFactors[index]});
      }
    }
    if (pathPlan) {
      const {samples:plannedPath,color,opacity,tape=color!==undefined}=pathPlan;
      const points=actual.points??[];
      let maxPosition=0,maxWidth=0;
      for (const [index,[x,y]] of points.entries()) {
        const at=index*3;
        maxPosition=Math.max(maxPosition,Math.hypot(x-plannedPath[at],y-plannedPath[at+1]));
        const width=actual.width*(actual.widthFactors?.[index]??1);
        maxWidth=Math.max(maxWidth,Math.abs(width-plannedPath[at+2]));
      }
      if (points.length*3!==plannedPath.length || !(maxPosition<=0.001 && maxWidth<=0.001)) {
        objectIssues.push({...record,sourcePage,reason:tape
          ? '回读的胶带拆分笔迹采样数、位置或线宽与导出计划不一致'
          : '回读的转换笔迹采样数、位置或线宽与导出计划不一致',
          expectedPoints:plannedPath.length/3,actualPoints:points.length,maxPositionDeltaPt:maxPosition,maxWidthDeltaPt:maxWidth});
      } else if (color!==undefined && (color.toLowerCase()!==actual.color?.toLowerCase() ||
          !(Math.abs(opacity-actual.opacity)<=0.000001))) {
        objectIssues.push({...record,sourcePage,reason:tape ? '回读的胶带拆分笔迹颜色或透明度与导出计划不一致'
          : '回读的转换笔迹颜色或透明度与导出计划不一致',
          expectedColor:color,actualColor:actual.color,expectedOpacity:opacity,actualOpacity:actual.opacity});
      } else {
        convertedPathComparison.matchedRecords++;
        convertedPathComparison.comparedPoints+=points.length;
        if (color!==undefined) convertedPathComparison.comparedColorRecords++;
        convertedPathComparison.maxPositionDeltaPt=Math.max(convertedPathComparison.maxPositionDeltaPt,maxPosition);
        convertedPathComparison.maxWidthDeltaPt=Math.max(convertedPathComparison.maxWidthDeltaPt,maxWidth);
      }
      continue;
    }
    if (target==='note' && record.nativeCurveReused) {
      const before=original?.notabilityCurve, after=actual.notabilityCurve;
      // Float32 rounding can change adaptive subdivision without changing the
      // stored curve. Compare control points and pressure at their own indices.
      const tolerance=notabilityControlTolerance[record.page-1];
      if (before && after && before.controls.length===after.controls.length &&
          before.controls.every(([x,y],i)=>Math.hypot(x-after.controls[i][0],y-after.controls[i][1])<=tolerance) &&
          Math.abs(before.width-after.width)<=.001 && before.fractions.length===after.fractions.length &&
          before.fractions.every((width,i)=>width===after.fractions[i])) {
        verifiedNativeCurves++;
        continue;
      }
      objectIssues.push({...record,sourcePage,reason:'Notability 回读曲线控制点、线宽或压感与原生记录不一致'});
      continue;
    }
    const sourcePoints=original?.points?.length??null;
    const targetPoints=actual.points?.length??0;
    const nativeDashRoundTrip=target==='note' && model.sourceFormat==='note' &&
      [1,2].includes(original?.notabilityDashPattern) &&
      actual.notabilityDashPattern===original.notabilityDashPattern && actual.line===original.line;
    const comparableLine=original?.line==='solid' || nativeDashRoundTrip;
    if (!direct || actual.kind!=='stroke' || original?.kind!=='stroke' || !comparableLine ||
        sourcePoints!==targetPoints) {
      strokeComparison.uncomparedRecords++;
      strokeComparison.uncomparedPointRecords.push({page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,
        targetObjectId:record.targetObjectId,modelObject:record.modelObject,sourcePoints,targetPoints,
        reasons:[...(!direct?['multiple-target-records']:[]),...(!comparableLine?['patterned-source-stroke']:[]),
          ...(actual.kind!=='stroke'||original?.kind!=='stroke'?['different-object-type']:[]),
          ...(sourcePoints!==targetPoints?['different-point-count']:[])]});
      continue;
    }
    strokeComparison.comparedRecords++;
    strokeComparison.comparedPoints+=targetPoints;
    const widthChange=plannedWidths.get(JSON.stringify([record.page,record.targetObjectId]));
    const planned=widthChange?.after;
    const comparableEncodedWidths=compareEncodedWidths && (!planned || planned.length===targetPoints);
    if (comparableEncodedWidths) strokeComparison.comparedEncodedWidthPoints+=targetPoints;
    let largestEncodingDifference;
    for (const [i,[x,y]] of actual.points.entries()) {
      const [sourceX,sourceY]=original.points[i];
      const width=actual.width*(actual.widthFactors?.[i]??1);
      const sourceWidth=original.width*(original.widthFactors?.[i]??1);
      const positionDelta=Math.hypot(x-sourceX,y-sourceY);
      const widthDelta=Math.abs(width-sourceWidth);
      const expected=planned?.length===targetPoints ? planned[i] : sourceWidth;
      const encodingDelta=Math.abs(width-expected);
      if (comparableEncodedWidths &&
          (strokeComparison.maxEncodedWidthDeltaPt===null || encodingDelta>strokeComparison.maxEncodedWidthDeltaPt)) {
        strokeComparison.maxEncodedWidthDeltaPt=encodingDelta;
        strokeComparison.maxEncodedWidthSample={...record,sourcePage,sample:i+1,expected,actual:width};
      }
      // Ignore sub-millipoint serialization noise in the per-record warning.
      if (comparableEncodedWidths && encodingDelta>0.001 &&
          (!largestEncodingDifference || encodingDelta>largestEncodingDifference.deltaPt)) {
        largestEncodingDifference={...record,sourcePage,sample:i+1,expected,actual:width,deltaPt:encodingDelta};
      }
      if (strokeComparison.maxPositionDeltaPt===null || positionDelta>strokeComparison.maxPositionDeltaPt) {
        strokeComparison.maxPositionDeltaPt=positionDelta;
        strokeComparison.maxPositionSample={...record,sourcePage,sample:i+1,before:[sourceX,sourceY],after:[x,y]};
      }
      if (strokeComparison.maxWidthDeltaPt===null || widthDelta>strokeComparison.maxWidthDeltaPt) {
        strokeComparison.maxWidthDeltaPt=widthDelta;
        strokeComparison.maxWidthSample={...record,sourcePage,sample:i+1,before:sourceWidth,after:width};
      }
    }
    if (largestEncodingDifference) {
      strokeComparison.encodedWidthDifferences.push(largestEncodingDifference);
      if (widthChange?.minimumAppliedPoints>0) {
        objectIssues.push({...largestEncodingDifference,reason:'回读笔迹线宽与最小线宽调整计划不一致'});
      } else if (widthChange?.visibilityAdjustedSamples?.length) {
        objectIssues.push({...largestEncodingDifference,reason:'回读笔迹线宽与渐进细线补偿计划不一致'});
      }
    }
  }
  for (const targetObjectId of pdfInkWidthPlans?.keys()??[]) {
    if (!checkedOriginalWidths.has(targetObjectId)) {
      objectIssues.push({targetObjectId,type:'笔迹',reason:'原始逐点线宽记录未关联到回读对象'});
    }
  }
  for (const components of shapeComponents.values()) for (const trace of components) {
    objectIssues.push({page:trace.page,kind:'shape-component',sourceObjectId:trace.sourceObjectId,
      targetObjectId:trace.partOfTargetObjectId,reason:'StarNote 图形部件关联的原生图形未通过回读'});
  }
  if (Array.isArray(objectEncoding) && target!=='pdf' && target!=='marginpkg') {
    for (const [index,page] of restored.pages.entries()) for (const item of page.annotations) {
      if (matchedObjects.has(item)) continue;
      objectIssues.push({page:index+1,kind:item.kind,targetObjectId:item.targetObjectId??item.sourceId??null,
        reason:'导出回读发现转换计划中没有的对象'});
    }
  }
  if (objectIssues.length) throw Object.assign(Error('导出回读发现 '+objectIssues.length+' 个原生对象缺失或与导出记录不符'),{objectIssues});
  let matchedCardRecords=0;
  if (cardRecords) {
    for (const trace of objectEncoding??[]) for (const record of trace.targetObjects) {
      if (record.kind!=='card') continue;
      const actual=cardRecords.get(record.targetObjectId);
      const original=model.pages[trace.sourcePage-1]?.annotations[trace.modelObject-1];
      const emitted=pdfExportModel.pages[trace.sourcePage-1]?.annotations.find(item=>
        pdfExportModel.appearanceRetainedSources?.get(item)===original)??original;
      const [x,y,right,bottom]=emitted?.rect??[0,0,0,0];
      if (actual?.page===record.page && actual.endPage===record.page && actual.text===original?.text &&
          actual.start===x+','+y && actual.end===right+','+bottom) {
        matchedCardRecords++;
      } else {
        objectIssues.push({page:record.page,type:'MarginNote 卡片',sourceObjectId:trace.sourceObjectId,
          targetObjectId:record.targetObjectId,reason:'回读卡片的 ID、页码、文本或位置与导出记录不一致'});
      }
    }
    for (const card of pdfExportModel.marginRetainedCards??[]) {
      const actual=cardRecords.get(card.id);
      const page=pdfExportModel.pageOrder.indexOf(card.page)+1;
      const endPage=pdfExportModel.pageOrder.indexOf(card.endPage)+1;
      if (!page || !endPage) continue;
      if (actual?.page===page && actual.endPage===endPage && actual.text===card.text &&
          actual.start===card.start && actual.end===card.end) matchedCardRecords++;
      else objectIssues.push({page,type:'MarginNote 卡片',sourceObjectId:card.id,reason:'已合入底图的卡片在回读中缺失或内容不一致'});
    }
    if (objectIssues.length) throw Object.assign(Error('导出回读有 '+objectIssues.length+' 张 MarginNote 卡片不一致'),{objectIssues});
  }
  const readbackObjectKinds={stroke:0,text:0,image:0,shape:0};
  for (const page of restored.pages) for (const item of page.annotations) {
    if (Object.hasOwn(readbackObjectKinds,item.kind)) readbackObjectKinds[item.kind]++;
  }
  let companionPageRendering;
  if (companionRender) {
    const pixelDifferences=new Map();
    let identical=new Set();
    if (typeof OffscreenCanvas!=='undefined') {
      try {
        const {unchangedCompanionPages}=await import('./margin-paper-match.js');
        const rendered=target==='pdf' ? bytes : await makePdf(restored);
        identical=await unchangedCompanionPages(rendered,companionRender,{pixelDifferences,allowGoodNotesScale:target==='goodnotes'});
      } catch {
        // Rendering is supplementary to archive verification.
        pixelDifferences.clear();
      }
    }
    companionPageRendering=companionRender.map(({number,outputPage})=>({sourcePage:number,page:outputPage,
      result:!pixelDifferences.has(number) ? 'not-compared' : identical.has(number) ? 'pixel-match' : 'pixel-difference',
      ...pixelDifferences.get(number)}));
  }
  return {status:'passed',format:target,pages:pages.length,pageSizes:pages,matchedStrokeRecords:trackedStrokes.length,
    ...(companionPageRendering ? {companionPageRendering} : {}),
    ...(verifiedBookmarkPages.length ? {verifiedBookmarkPages} : {}),
    ...(verifiedGoodnotesLayerPages.length ? {verifiedGoodnotesLayerPages} : {}),
    ...(verifiedNativeCurves ? {verifiedNativeCurves} : {}),
    ...(checkedOriginalWidths.size ? {verifiedOriginalInkWidths:checkedOriginalWidths.size} : {}),
    ...(verifiedNotabilityGroups.size ? {verifiedNotabilityGroups:verifiedNotabilityGroups.size} : {}),
    ...(verifiedNativeBrushRecords ? {verifiedNativeBrushRecords} : {}),
    ...(backgroundPages.length ? {pdfBackgroundReferencePages:backgroundPages} : {}),
    ...(oneNoteBackgroundImagePages.length ? {oneNoteBackgroundImagePages} : {}),
    ...(oneNoteCanvasExpansion.length ? {oneNoteCanvasExpansion} : {}),
    ...(verifiedPdfBackgroundPages.size ? {pdfBackgroundMappings:[...verifiedPdfBackgroundPages.values()]} : {}),
    ...(originalPdfVerifiedPages.length ? {originalPdfVerifiedPages} : {}),
    ...(originalStandalonePdf ? {originalPdfBytesVerified:true} : {}),
    ...(pdfPageGeometryVerifiedPages.length ? {pdfPageGeometryVerifiedPages} : {}),
    ...(pdfPageRecordVerifiedPages.length ? {pdfPageRecordVerifiedPages} : {}),
    ...(packagedPdfVerifiedPages.length ? {packagedPdfVerifiedPages} : {}),
    ...(convertedPathComparison.matchedRecords ? {convertedPathComparison} : {}),
    ...(trackedStrokes.some(item=>item.kind==='stroke') ? {strokeComparison} : {}),
    ...(trackedStrokes.some(item=>item.kind==='shape') ? {shapeComparison} : {}),
    ...(trackedObjects.some(item=>['text','image'].includes(item.kind)) ? {nativeObjectComparison} : {}),
    ...(trackedObjects.length ? {matchedNativeObjectKinds:{...matchedTargetObjects,stroke:trackedStrokes.filter(item=>item.kind==='stroke').length,shape:trackedStrokes.filter(item=>item.kind==='shape').length,total:trackedObjects.length}} : {}),
    modelObjects:restored.pages.reduce((count,page)=>count+page.annotations.length,0),
    readbackObjectKinds,
    ...(cardRecords ? {matchedCardRecords} : {}),
    ...(verifiedAttachments?{verifiedAttachments}:{}),
    ...(verifiedPdfBackgroundAttachments.length?{verifiedPdfBackgroundAttachments}:{}),
    ...(verifiedCompanionPageAttachments.length?{verifiedCompanionPageAttachments}:{}),
    ...(verifiedCompanionDocumentAttachments.length?{verifiedCompanionDocumentAttachments}:{}),
    ...(verifiedBackgroundDocumentAttachments.length?{verifiedBackgroundDocumentAttachments}:{}),
    ...(verifiedNativeErasureRecords?{verifiedNativeErasureRecords}:{}),
    ...(verifiedNativeTapePaths?{verifiedNativeTapePaths}:{}),
    ...(verifiedNativeRecognitionRecords?{verifiedNativeRecognitionRecords}:{}),
    ...(verifiedFreeNotesFullPageTexts?{verifiedFreeNotesFullPageTexts}:{}),
    ...(verifiedRecordings?{verifiedRecordings}:{}),
    ...(verifiedNativeRecordingFiles?{verifiedNativeRecordingFiles}:{}),
    readbackRecordings:restored.recordings?.length??0};
}

// Object IDs are local to a OneNote page. Only count a matching native recording.
export function describeEmbeddedFiles(model,recordingEncoding=[],embeddedFileEncoding=[]) {
  const key=(page,id)=>JSON.stringify([page,id]);
  const traces=new Map(recordingEncoding.filter(t=>t.sourceObjectId!=null)
    .map(t=>[key(t.page,t.sourceObjectId),t]));
  const slots=new Map(embeddedFileEncoding.map(t=>[key(t.sourcePage??t.page,t.object),t]));
  const recordings=new Set((model.recordings??[]).map(r=>key(r.page,r.sourceId)));
  return model.pages.flatMap((page,index)=>(page.embeddedFiles??[]).map((file,slot)=>{
    const {sourceId,name,mimeType,bytes,rect}=file;
    const id=key(index+1,sourceId);
    const media=!!mimeType?.startsWith('audio/') || mimeType==='video/mp4';
    const trace=slots.get(key(index+1,slot+1)) ?? (sourceId!=null ? traces.get(id) : undefined);
    const entry={page:index+1,sourceObjectId:sourceId,name,mimeType,media,size:bytes?.length??0,rect,
      ...(file.documentAttachment ? {sourceScope:'document'} : {})};
    if(trace?.status==='exported') return {...entry,status:'exported',targetFile:trace.targetFile,
      ...(trace.storage ? {storage:trace.storage,clientVisible:trace.clientVisible} :
        trace.archivePath ? {clientVisible:trace.clientVisible,storage:'archive'} : {storage:'recording'}),
      pageAssociationPreserved:trace.pageAssociationPreserved};
    const reason=trace?.reason ?? (!bytes?.length ? '附件资源缺失或为空' :
      !media ? '暂不支持写入普通附件' : !recordings.has(id) ? '无法识别为可迁移的录音' : '目标导出器暂不支持此录音');
    return {...entry,status:'omitted',targetFile:null,reason};
  }));
}

// A single feature collection may produce many model paths. Report their
// target grouping independently from the archive's individual record counts.
function starGeometryReport(model,traces) {
  const groups=new Map();
  for (const trace of traces??[]) {
    const page=trace.page, sourcePage=trace.sourcePage??model.pageOrder[page-1];
    const object=trace.modelObject??trace.object;
    const part=model.pages[sourcePage-1]?.annotations[object-1]?.starGeometryPart;
    if (!part) continue;
    const first=object-part.index, key=page+'/'+first;
    if (!groups.has(key)) groups.set(key,{page,sourcePage,firstModelObject:first,
      sourceObjectId:trace.sourceObjectId,shapeType:part.native.shapeType,modelParts:part.count,
      nativeRecords:0,pdfParts:0,originalGeometryReused:false,clientEditing:'not-tested'});
    const entry=groups.get(key);
    if (isInPdfBackground(trace)) entry.pdfParts++;
    entry.nativeRecords+=trace.targetObjects.length;
    if (trace.targetObjects.some(record=>record.starGeometryParts===part.count)) entry.originalGeometryReused=true;
  }
  if (!groups.size) return;
  const items=[...groups.values()];
  return {sourceShapes:items.length,reusedShapes:items.filter(row=>row.originalGeometryReused).length,
    splitShapes:items.filter(row=>row.nativeRecords>1).length,
    shapesWithPdfParts:items.filter(row=>row.pdfParts>0).length,items};
}

export async function convert(file, target, options) {
  const state={source:sourceKind(file.name),target};
  try {
    if(target==='onenote' && options?.experimentalOneNote!==true) throw Error('请显式启用 OneNote 实验性分区导出');
    return await runConversion(file,target,options,state);
  }
  catch (error) {
    error.report=failedConversionReport(state,error);
    throw error;
  }
}

export function failedConversionReport(state,error) {
  const {appearancePages,...failureState}=state;
  const exportIssues=error.objectIssues??(error.objectIssue?[error.objectIssue]:[]);
  const diagnosticKeys=['appearancePages','sourceAppearanceIssues','objectTraceCoverage','objectEncoding','widthQuantization','widthChangeOutput',
    'pressureVariationFlattenedStrokeObjects','visibilityAdjustedStrokeObjects','rendererCompensatedStrokeObjects',
    'quantizedStrokeObjects','recordingCounts','attachmentCounts','recordingEncoding','omittedSourceRecordings',
    'omittedAttachments','fontVerification','warnings'];
  const diagnostics=Object.fromEntries(diagnosticKeys.filter(key=>Object.hasOwn(state,key)).map(key=>[key,state[key]]));
  return {version:1,status:'failed',...failureState,...diagnostics,directionStatus:state.directionStatus??null,pages:state.pages??error.pageCount??null,visualPreservation:'failed',
    editing:{select:'not-tested',erase:'not-tested',move:'not-tested',continueEditing:'not-tested',reopenAfterEdit:'not-tested'},
    modelObjects:state.modelObjects??null,nativeObjects:state.nativeObjects??null,
    objectTraceCoverage:state.objectTraceCoverage??null,
    encodedObjects:state.encodedObjects??null,pdfBackgroundObjects:state.pdfBackgroundObjects??null,
    partlyFlattenedObjects:state.partlyFlattenedObjects??null,approximateObjects:state.approximateObjects??null,
    unidentifiedObjects:state.unidentifiedObjects??null,widthChanges:state.widthChanges??null,
    adjustedStrokeObjects:state.adjustedStrokeObjects??null,brushChanges:state.brushChanges??null,
    brushMappingObjects:state.brushMappingObjects??null,brushMismatchObjects:state.brushMismatchObjects??null,fontSubstitutions:state.fontSubstitutions??null,
    omittedLinks:state.omittedLinks??null,
    failureObjects:[...(appearancePages??[]).flatMap(page=>page.objects),...exportIssues],
    pageMismatches:error.pageMismatches??[],error:error.message,
    readbackVerification:state.readbackVerification==='failed'
      ? {status:'failed',pageMismatches:error.pageMismatches??[],objectIssues:exportIssues}
      : 'not-run',
    appVerification:'not-tested'};
}

async function preserveAppearancePages(model, file, issues, type, {parsedObjects=false,pageCount=model.pages.length,originalPapers,useNativePdfSize=false}={}) {
  const existing=model.appearancePages??[];
  let pdf=model.pages[existing[0]?.page-1]?.paper?.pdf;
  let referenceBytes;
  try {
    if (!pdf) {
      referenceBytes=new Uint8Array(await file.arrayBuffer());
      pdf=await readPdf(referenceBytes);
    }
  }
  catch (error) { throw objectFailure(null,type,'无法读取提供的 PDF：'+error.message); }
  const actualPages=pdf.getPageCount();
  if (actualPages!==pageCount) {
    const reason=originalPapers
      ? 'PDF 页数与原笔记不一致（需要全部 '+pageCount+' 页，实际 '+actualPages+' 页）。请按原文档顺序合并同一学习集导出的批注 PDF'
      : 'PDF 页数与原笔记不一致';
    const error=objectFailure(null,type,reason);
    Object.assign(error.objectIssue,{expectedPages:pageCount,actualPages});
    throw error;
  }
  const byPage=new Map();
  for (const issue of issues) {
    if (!byPage.has(issue.page)) byPage.set(issue.page,[]);
    byPage.get(issue.page).push(issue);
  }
  const replacements=[], expandedPapers=new Map();
  const checkPaperOrder=createCompanionPaperOrderCheck(pdf,pageCount,index=>{
    const page=model.pages[index];
    return {...page,paper:originalPapers?.get(index+1)??page.paper};
  });
  // Native MarginNote exports may re-encode every PDF stream. A unique text
  // match can establish page order independently of the page-size check.
  let textMatches, checkMarginBlankInk;
  if (originalPapers && referenceBytes) {
    try {
      const paperMatch=await import('./margin-paper-match.js');
      checkMarginBlankInk=paperMatch.checkMarginBlankInk;
      textMatches=await paperMatch.matchMarginPaperText(originalPapers,referenceBytes,model.pages);
    } catch {
      // Without readable text, keep the existing paper and geometry checks.
    }
    const misplaced=textMatches?.findIndex((match,index)=>match && match.page!==index+1)??-1;
    if (misplaced>=0) {
      const sourcePage=textMatches[misplaced].page;
      const error=objectFailure(misplaced+1,type,'提供的 PDF 对应页正文与原笔记第 '+sourcePage+' 页相同，请核对页序');
      Object.assign(error.objectIssue,{matchedSourcePage:sourcePage,pageIdentityMethod:'unique-normalized-pdf-text'});
      throw error;
    }
  }
  const orderChecks=[], marginPageErrors=[], inkChecks=[];
  for (const [index,page] of model.pages.slice(0,pageCount).entries()) {
    const reference=pdf.getPage(index), number=index+1;
    const size=pageSize(reference);
    const expand=originalPapers && page.marginNoteGaps?.length && Math.abs(size[0]-page.size[0])<=0.5 &&
      Math.abs(size[1]-page.originalHeight)<=0.5;
    const sizeMatches=model.sourceFormat==='goodnotes' ? matchesGoodNotesAppearanceSize(page.size,size) :
      size.every((value,axis)=>Math.abs(value-page.size[axis])<=0.5);
    const textMatch=textMatches?.[index];
    const gaps=page.marginNoteGaps??[];
    const original=originalPapers?.get(number);
    const normalizeRotation=angle=>((angle%360)+360)%360;
    const originalRotation=original && normalizeRotation(original.pdf.getPage(original.index).getRotation().angle);
    const referenceRotation=normalizeRotation(reference.getRotation().angle);
    const rotationMatches=!original || originalRotation===referenceRotation;
    const widthScale=size[0]/page.size[0];
    const insertedSpaceHeight=gaps.reduce((total,gap)=>total+gap.height,0);
    const scaledHeight=(page.originalHeight??page.size[1])*widthScale+insertedSpaceHeight;
    const matchedMarginGeometry=original && textMatch?.page===number && textMatch.confirmedRows>=3 &&
      textMatch.confirmedBands===gaps.length+1 &&
      rotationMatches &&
      (Math.abs(size[1]-scaledHeight)<=0.5*widthScale ||
        (gaps.length && textMatch.extraHeight>0 && textMatch.misalignedRows===0));
    const scaledMarginPaper=matchedMarginGeometry && !gaps.length;
    const nativeGaps=matchedMarginGeometry && gaps.length>0;
    if (!rotationMatches || (!expand && !sizeMatches && !scaledMarginPaper && !nativeGaps)) {
      const reason=matchedMarginGeometry && gaps.length
        ? '留白位置与页高已核对，仍需确认批注 PDF 中的留白笔迹'
        : '页面尺寸或方向与原笔记不一致';
      const error=objectFailure(number,type,reason);
      Object.assign(error.objectIssue,{expectedSize:page.size,actualSize:size,
        ...(!rotationMatches ? {expectedRotation:originalRotation,actualRotation:referenceRotation} : {}),
        ...(textMatches?.[index]?.page===number ? {matchedSourcePage:number,pageIdentityMethod:'unique-normalized-pdf-text',
          confirmedTextRows:textMatch.confirmedRows,confirmedTextBands:textMatch.confirmedBands,
          ...(textMatch.extraHeight!==undefined ? {rowsShiftedByExtraHeight:textMatch.rowsShiftedByExtraHeight,
            extraReferenceHeight:textMatch.extraHeight} : {})} : {}),
        ...(originalPapers && page.marginNoteGaps?.length ? {expectedSizeWithoutInsertedSpace:[page.size[0],page.originalHeight],
          insertedSpaceHeight,blankInkObjects:page.annotations.filter(item=>item.marginNoteBlankInk).length,
          referenceHeightAboveScaledOriginal:size[1]-page.originalHeight*widthScale,
          ...(matchedMarginGeometry ? {marginGapGeometry:{widthScale,expectedReferenceHeight:scaledHeight,
            referenceHeight:size[1],confirmedTextBands:textMatch.confirmedBands}} : {})} : {})});
      if (!originalPapers) throw error;
      marginPageErrors.push(error);
      continue;
    }
    try {
      // Check all original pages before folding annotations or expanding paper.
      const paperOrder=await checkPaperOrder(index);
      if (nativeGaps && byPage.has(number)) {
        const ink=page.annotations.filter(item=>item.marginNoteBlankInk);
        if (ink.length) inkChecks.push({number,widthScale,ink});
      }
      orderChecks.push({index,size,expand,nativeGaps,backgroundOrderCheck:scaledMarginPaper || nativeGaps ? 'unique-text-and-baseline-match' : paperOrder});
    } catch (cause) {
      const error=objectFailure(number,type,cause.message);
      if (!originalPapers) throw error;
      marginPageErrors.push(error);
    }
  }
  if (['goodnotes','starnote','note'].includes(model.sourceFormat) && referenceBytes &&
      orderChecks.some(entry=>entry.backgroundOrderCheck!=='unique-background-match')) {
    const {checkNotebookCompanionOrder}=await import('./margin-paper-match.js');
    // Page order must be established by the original paper or readable objects.
    const identityPages=model.sourceFormat==='note' ? model.pages.map((page,index)=>({...page,
      annotations:page.annotations.filter(item=>!notabilityAppearanceIssue(item,index+1)),
    })) : model.pages;
    const checks=await checkNotebookCompanionOrder(identityPages,referenceBytes,
      orderChecks.map(entry=>entry.backgroundOrderCheck),orderChecks.map(entry=>entry.size),type);
    orderChecks.forEach((entry,index)=>{entry.backgroundOrderCheck=checks[index];});
  }
  if (marginPageErrors.length) {
    const [first]=marginPageErrors;
    if (marginPageErrors.length>1) first.message+='（另有 '+(marginPageErrors.length-1)+' 页待核对，详见转换报告）';
    throw Object.assign(first,{objectIssues:marginPageErrors.map(error=>error.objectIssue)});
  }
  const renderChecks=[];
  let inkEvidence=new Map();
  if (inkChecks.length) {
    try { inkEvidence=await checkMarginBlankInk(referenceBytes,inkChecks); }
    catch (cause) { throw objectFailure(inkChecks[0].number,type,'无法核对留白笔迹：'+cause.message); }
    const unverified=inkChecks.flatMap(({number,ink})=>{
      const hits=inkEvidence.get(number);
      return ink.flatMap((item,index)=>hits?.[index] ? [] : [{page:number,type:'MarginNote 留白笔迹',
        objectIndex:index+1,reason:'批注 PDF 中未确认此留白笔迹的路径和颜色',
        blankPageNo:item.marginNoteBlankSource?.blankPageNo}]);
    });
    if (unverified.length) {
      const first=unverified[0];
      throw Object.assign(objectFailure(first.page,first.type,first.reason),{objectIssues:unverified});
    }
  }
  for (const {index,size,expand,nativeGaps,backgroundOrderCheck} of orderChecks) {
    const page=model.pages[index], number=index+1;
    const objects=byPage.get(number);
    if (!objects) continue;
    try {
      const reference=pdf.getPage(index);
      const original=originalPapers?.get(number);
      const originalPage=original ? {size:pageSize(original.pdf.getPage(original.index)),paper:original} : page;
      // Links and attachments do not recover missing notebook marks.
      const compareOptions={ignoreLinkAnnotations:true,ignoreFileAttachments:true};
      // Reload reconstructed pages so their generated content streams can be compared.
      const comparisonPage=original && page.marginNoteGaps?.length && !expand
        ? {...page,paper:{...page.paper,pdf:await readPdf(await page.paper.pdf.save())}} : originalPage;
      if (await sameNotebookPaper(comparisonPage,pdf,index,compareOptions) ||
          (comparisonPage!==originalPage && await sameNotebookPaper(originalPage,pdf,index,compareOptions))) {
        throw Error('提供的 PDF 对应页与原底图相同');
      }
      const blankInk=originalPapers ? page.annotations.filter(item=>item.marginNoteBlankInk) : [];
      if (!expand && blankInk.length && !inkEvidence.has(number)) {
        const error=objectFailure(number,type,'无法确认已扩展页面的批注 PDF 是否包含留白笔迹。请提供原文档尺寸的批注 PDF，以便重新插入留白并保留笔迹');
        error.objectIssue.blankInkObjects=blankInk.length;
        throw error;
      }
      const foldedAnnotationCount=foldPdfAnnotationAppearances(reference,undefined,{preserveInteractiveAnnotations:true});
      if (original &&
          (await sameNotebookPaper(comparisonPage,pdf,index,{ignoreAnnotations:true}) ||
           (comparisonPage!==originalPage && await sameNotebookPaper(originalPage,pdf,index,{ignoreAnnotations:true})))) {
        throw Error('提供的 PDF 对应页与原底图相同');
      }
      if (isBlankPdfContent(reference)) throw Error('提供的 PDF 对应页没有绘制内容');
      const isNotability=model.sourceFormat==='note';
      let renderPaper=original??(['goodnotes','note','starnote'].includes(model.sourceFormat) ? page.paper : null);
      if (isNotability && !page.paper && typeof OffscreenCanvas!=='undefined' &&
          !page.paperTemplate && !page.paperBackgroundColor && !page.backgroundImages?.length) {
        const blankPaper=await makePdf(documentModel('',[sheet(size)]));
        renderPaper={originalBytes:blankPaper,index:0};
      }
      if (renderPaper?.originalBytes && (original || isNotability || !foldedAnnotationCount) && (expand || !page.marginNoteGaps?.length)) {
        renderChecks.push({number,paper:renderPaper,foldedAnnotationCount});
      }
      let retained=0;
      const labels=originalPapers ? page.annotations.filter(item=>item.marginNoteCardLabel) : [];
      if (expand) {
        const expanded=sheet([page.size[0],page.originalHeight],{pdf,index});
        if (!await insertBlanks(expanded,page.marginNoteGaps.map(gap=>({...gap,lines:[]})))) {
          throw Error('无法在批注 PDF 中恢复留白并保留原笔迹');
        }
        retained=blankInk.length;
        expandedPapers.set(number,{...expanded,annotations:[...blankInk,...labels],originalHeight:page.originalHeight});
      } else if (nativeGaps) {
        // The native export scales the original paper but inserts gaps in its own units.
        // Keep its page dimensions so neither the handwriting nor extra content is stretched.
        const scale=size[0]/page.size[0];
        const nativeLabels=labels.map(label=>{
          const gaps=page.marginNoteGaps;
          const toNativeY=y=>{
            let inserted=0;
            for (const gap of gaps) {
              inserted+=Math.min(gap.height,Math.max(0,y-gap.at-inserted));
            }
            return (y-inserted)*scale+inserted;
          };
          const [x1,y1,x2,y2]=label.rect;
          const nativeLabel={...label,rect:[x1*scale,toNativeY(y1),x2*scale,toNativeY(y2)],fontSize:label.fontSize*scale};
          (model.appearanceRetainedSources??=new WeakMap()).set(nativeLabel,label);
          return nativeLabel;
        });
        expandedPapers.set(number,sheet(size,{pdf,index},nativeLabels));
      } else if (labels.length) {
        expandedPapers.set(number,sheet(page.size,{pdf,index},labels));
      }
      replacements.push({page:number,objects,backgroundOrderCheck,foldedAnnotations:foldedAnnotationCount>0,
        foldedAnnotationCount,
        ...(original ? {marginPageGeometry:{
          unit:'pt',originalPaperSize:pageSize(original.pdf.getPage(original.index)),
          reconstructedSize:page.size,companionSize:size,
          plannedSize:expandedPapers.get(number)?.size??page.size,
          sizing:expand ? 'reconstructed-inserted-space' : nativeGaps ? 'companion-page' : 'source-layout',
        }} : {}),...(inkEvidence.has(number) ? {verifiedBlankInk:blankInk.length,
          blankInkVerification:'rendered-path-and-color'} : {}),...(expand ? {retainedBlankInk:retained} : {}),flattenedObjects:page.annotations.length-retained-labels.length+(parsedObjects ? 0 :
          objects.filter(issue=>!issue.alreadyCounted && issue.type!=='Goodnotes 胶带').length)});
    } catch (error) {
      const failure=error.objectIssue ? error : objectFailure(number,type,error.message);
      if (!originalPapers) throw failure;
      marginPageErrors.push(failure);
    }
  }
  if (referenceBytes && renderChecks.length && typeof OffscreenCanvas!=='undefined') {
    let unchanged;
    const regionDifferences=new Map();
    for (const check of renderChecks) {
      check.objectRegions=(byPage.get(check.number)??[]).flatMap(issue=>{
        const bounds=issue.curveBoundsPt??issue.appearanceBoundsPt;
        if (!bounds) return [];
        const regions=[{issue,bounds,location:'所在区域'}];
        if (issue.curveAnchorBoundsPt) regions.push({issue,bounds:issue.curveAnchorBoundsPt,location:'已知宽度的采样点附近'});
        return regions;
      });
      check.regions=check.objectRegions.map(region=>region.bounds);
      check.imageRegions=new Set(check.objectRegions.filter(region=>region.issue.requiresRegionCheck)
        .map(region=>region.bounds));
    }
    try {
      const {unchangedCompanionPages}=await import('./margin-paper-match.js');
      // PDF.js ignores annotation objects in this comparison. Render the
      // folded pages from the same PDF that the exporter will actually use.
      const renderedBytes=renderChecks.some(entry=>entry.foldedAnnotationCount)
        ? await pdf.save() : referenceBytes;
      unchanged=await unchangedCompanionPages(renderedBytes,renderChecks,{allowGoodNotesScale:model.sourceFormat==='goodnotes',regionDifferences});
    } catch {
      // Structural checks still apply when a PDF cannot be rendered for comparison.
    }
    for (const page of unchanged??[]) {
      marginPageErrors.push(objectFailure(page,type,'提供的 PDF 对应页渲染后与原底图相同，未发现可见标记'));
    }
    if (unchanged) for (const {number,objectRegions} of renderChecks) {
      if (unchanged.has(number)) continue;
      const differences=regionDifferences.get(number);
      const reported=new Set();
      const verifiedRegions=[];
      for (const [index,{issue,location}] of objectRegions.entries()) {
        if (issue.appearanceBoundsPt && differences?.[index]===true) {
          verifiedRegions.push({object:issue.object,type:issue.type,sourceObjectId:issue.sourceObjectId??null,
            ...(issue.requiresRegionCheck ? {imagePlacement:'new-image-at-source-bounds'} : {}),
            result:'visible-change-from-base-paper'});
        }
        if (differences?.[index]===false && !reported.has(issue)) {
          reported.add(issue);
          const label=issue.curve ? '第 '+issue.curve+' 条笔迹' : '第 '+issue.object+' 个对象';
          const failure=objectFailure(number,type,label+location+'渲染后与原底图相同，未发现可见标记');
          Object.assign(failure.objectIssue,{
            ...(issue.object ? {object:issue.object} : {}),
            ...(issue.curve ? {curve:issue.curve} : {}),
            ...(issue.sourceObjectId ? {sourceObjectId:issue.sourceObjectId} : {}),
          });
          marginPageErrors.push(failure);
        }
      }
      if (verifiedRegions.length) {
        const replacement=replacements.find(entry=>entry.page===number);
        replacement.objectRegionChecks=verifiedRegions;
      }
    }
  }
  if (marginPageErrors.length) {
    const [first]=marginPageErrors;
    if (marginPageErrors.length>1) first.message+='（另有 '+(marginPageErrors.length-1)+' 页待核对，详见转换报告）';
    throw Object.assign(first,{objectIssues:marginPageErrors.map(error=>error.objectIssue)});
  }
  for (const replacement of replacements) {
    for (const issue of replacement.objects) {
      if (!issue.requiresRegionCheck) continue;
      const visible=replacement.objectRegionChecks?.some(check=>check.object===issue.object && check.type===issue.type);
      if (!visible) {
        const error=objectFailure(issue.page,issue.type,'无法独立核对缺失快照所在区域的可见变化，请从原软件重新导出完整笔记');
        Object.assign(error.objectIssue,{object:issue.object,sourceObjectId:issue.sourceObjectId});
        throw error;
      }
    }
  }
  for (const [index,page] of model.pages.slice(0,pageCount).entries()) {
    if (byPage.has(index+1)) {
      (model.appearanceSourceAnnotations??=new Map()).set(index+1,page.annotations);
      model.pages[index]={...(expandedPapers.get(index+1)??sheet(page.size,{pdf,index})),...(page.paper ? {linkSource:page.paper} : {}),
        ...(page.bookmarked ? {bookmarked:true} : {}),
        ...(page.links ? {links:page.links} : {}),...(page.embeddedFiles ? {embeddedFiles:page.embeddedFiles} : {})};
    } else if (page.paper?.pdf!==pdf) {
      page.linkSource={pdf,index};
    }
  }
  if (useNativePdfSize && orderChecks.length===pageCount && orderChecks.every(({index,size})=>
    size.every((value,axis)=>Math.abs(value-model.pages[index].size[axis]*6/11)<=0.25))) {
    model.pdfOutputScale=6/11;
  }
  model.originalPdf=null;
  model.appearancePages=[...existing,...replacements].sort((a,b)=>a.page-b.page);
}

async function runConversion(file,target,options,state) {
  let source=state.source;
  if (!file.size) throw Error('文件为空，请选择有内容的文件');
  if (await shouldInspectNote(file, source)) source=await identifyNoteArchive(file);
  state.source=source;
  const sameFormat=options?.roundTrip===true && source===target && (source==='pdf' || Object.hasOwn(adapters,source));
  if (!source || (!sameFormat && !targets(source,options).includes(target))) throw Error('暂不支持此转换方向');
  state.directionStatus=directionStatus(source,target,options);
  if (target==='onenote' && !options.oneNoteTemplate?.size) throw Error('请添加空白 OneNote .one 分区模板');
  const dot = file.name.lastIndexOf('.');
  const name = dot > 0 ? file.name.slice(0,dot) : file.name;
  let model;
  if (source === 'pdf') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdf = await readPdf(bytes);
    model = documentModel(name, pdf.getPages().map((page, index) => sheet(pageSize(page), {pdf,index,originalBytes:bytes})), bytes);
    const documents=readPdfDocumentAttachments(pdf);
    const attachments=readPdfDocumentAttachments(pdf,{pageAnnotations:true});
    if (target==='pdf') {
      if (documents.length) model.pdfDocumentAttachments=documents;
      if (attachments.length) model.pdfPageAttachments=attachments;
    } else {
      if (documents.length) {
        if (!model.pages.length) throw objectFailure(null,'PDF 附件','文件没有可关联的页面');
        model.pages[0].embeddedFiles=documents;
        if (['goodnotes','starnote','hinote','marginpkg'].includes(target)) {
          model.pages[0].pdfBackgroundDocumentAttachments=documents;
        }
        if (['note','freenotes'].includes(target)) model.warnings=['PDF 文档级附件关联到输出第 1 页，目标软件中的可见性尚未验证'];
      }
      for (const item of attachments) {
        (model.pages[item.page-1].embeddedFiles??=[]).push({...item,originalPdfRect:item.rect.slice()});
      }
    }
    if (target==='starnote') {
      model.warnings=[options?.editablePdf ? 'StarNote 暂不提取 PDF 对象，已保留完整 PDF 底图' : '已保留完整 PDF 底图'];
    } else if (options?.editablePdf) {
      await liftPdfObjects(model,pdf,options);
    }
  } else if (source === 'onenote') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    model = file.name.toLowerCase().endsWith('.onepkg')
      ? await importOneNotePackage(bytes, name)
      : importOneNote(bytes, name);
  } else {
    const archive=await unzip(file);
    if (source==='freenotes') {
      const appearanceBytes=options?.appearancePdf
        ? new Uint8Array(await options.appearancePdf.arrayBuffer()) : undefined;
      const appearancePdf=appearanceBytes ? await readPdf(appearanceBytes) : undefined;
      const preserveAllPdfPages=options?.preserveAllPdfPages===true;
      if (preserveAllPdfPages && !appearancePdf) {
        throw objectFailure(null,'FreeNotes 手写 PDF','保留整本 PDF 外观需要添加同一本笔记导出的手写 PDF');
      }
      model=await importFreeNotes(archive,name,{appearancePdf,appearanceBytes,preserveAllPdfPages,
        reuseTapeStyle:sameFormat,reuseErasure:sameFormat && !appearancePdf,
        reuseRecordingFiles:sameFormat && options?.includeRecordings!==false,
        recoverErasedInk:options?.recoverErasedInk===true,preserveLegacyGlyphAppearance:target==='note',
        preserveTextAppearance:target==='pdf' || (target==='note' && options?.editableText!==true),
        requireTapeTextureAppearance:!sameFormat,
        preserveHighlighterAppearance:target==='pdf' || target==='note',
        textFallback:target==='note'
          ? (item,size)=>notabilityTextFallback(item,size,{sourceFormat:source,editableText:options?.editableText===true}) : undefined,
        imageNeedsSourceAppearance:target==='note' ? notabilityImageAtPageBoundary : undefined,
        preserveHighDepthImageAppearance:target==='pdf',
        preserveHighlightedTextAppearance:['note','starnote','hinote','pdf'].includes(target)});
    } else if (source==='goodnotes') {
      model=await importGoodNotes(archive,name,{collectObjectFailures:true});
    } else if (source==='starnote') {
      model=await importStarNote(archive,name,{collectObjectFailures:true,collectPaperFailures:!!options?.appearancePdf});
    } else if (source==='note') {
      try {
        model=await importNotability(archive,name,{collectGroupFailures:!!options?.appearancePdf,
          collectCurveFailures:!!options?.appearancePdf,collectAppearanceFailures:!!options?.appearancePdf,keepCurveControls:sameFormat});
      } catch (error) {
        const issue=error.objectIssue;
        if (options?.appearancePdf || issue?.type!=='Notability 笔迹宽度') throw error;
        const recovery='请在该文件下添加同一本 Notability 笔记导出的配套 PDF，包含全部页面和批注，再重试';
        throw Object.assign(objectFailure(issue.page,issue.type,issue.reason+'。'+recovery),{objectIssues:[issue]});
      }
    } else if (source==='marginpkg') {
      model=await importMarginNote(archive,name,{linkedPdf:true,retainFlattenedCards:sameFormat,
        editable:options?.editablePdf===true && supportsPdfObjectExtraction(source,target),
        preservePdfText:options?.preservePdfText,collectAppearanceIssues:!!options?.appearancePdf});
    } else {
      model = await adapters[source][0](archive, name);
    }
  }
  if(source==='onenote' && model.sections) state.sections=model.sections;
  model.sourceFormat ??= source;
  if (source==='freenotes' && target==='note' && model.appearancePages?.length) {
    const {restoreFreeNotesCompanionInk}=await import('./freenotes-companion-ink.js');
    await restoreFreeNotesCompanionInk(model);
  }
  if (source==='onenote') {
    state.oneNoteExportAnalysis=analyzeOneNoteExport(model);
    // Notebook exporters already preserve PDF paper separately from editable objects.
    for (const [index,page] of model.pages.entries()) {
      if (!page.backgroundImages?.length) continue;
      const originalBytes=await makePdf({...model,pages:[{...page,annotations:[],
        edits:[],links:[],linkSource:undefined}],pageOrder:[1]});
      const pdf=await readPdf(originalBytes);
      model.pages[index]={...page,paper:{pdf,index:0,originalBytes},backgroundImages:undefined,
        paperTemplate:undefined,paperBackgroundColor:undefined,paperBackgroundOpacity:undefined};
    }
  }
  state.pages=model.pages.length;
  if (model.marginAppearanceIssues?.length) {
    const issues=model.marginAppearanceIssues;
    try {
      await preserveAppearancePages(model,options.appearancePdf,issues,'MarginNote 批注 PDF',{
        pageCount:model.sourcePages,originalPapers:model.marginAppearancePapers,
      });
    } catch (error) {
      error.objectIssues=[...issues,...(error.objectIssues??(error.objectIssue ? [error.objectIssue] : []))];
      throw error;
    }
    model.warnings.push('第 '+model.appearancePages.map(page=>page.page).join('、')+' 页使用提供的 MarginNote 批注 PDF。PDF 内的内容无法单独编辑，卡片保留在附页，批注外观尚未逐项核对');
    const verified=model.appearancePages.reduce((count,page)=>count+(page.verifiedBlankInk??0),0);
    if(verified) model.warnings.push(verified+' 条留白笔迹已核对路径和颜色，保留在 PDF 底图中，无法单独编辑');
    const retained=model.appearancePages.reduce((count,page)=>count+(page.retainedBlankInk??0),0);
    if(retained) model.warnings.push(retained+' 条留白笔迹保留为独立笔迹，目标格式的编辑能力以实际软件为准');
  }
  if (model.erasureRecovery) state.erasureRecovery=model.erasureRecovery;
  if (source==='goodnotes') {
    const issues=[...(model.objectIssues??[])];
    if (issues.length) state.unidentifiedObjects=issues.length;
    // StarNote already handles tape and text when it owns the entire fallback.
    if (target!=='starnote' || (issues.length && options?.appearancePdf)) {
      for (const [index,page] of model.pages.entries()) {
        for (const [object,tape] of page.annotations.entries()) {
          if (tape.brush!=='tape' || (sameFormat && !options?.appearancePdf && tape.goodnotesTapeFields)) continue;
          issues.push({page:index+1,object:object+1,type:'Goodnotes 胶带',sourceObjectId:tape.sourceId,alreadyCounted:true,
            reason:'无法从原档确认胶带图案及遮盖状态'});
        }
      }
    }
    if (target==='starnote' && issues.length && options?.appearancePdf) {
      // Resolve all replacements together so links share one PDF reference.
      issues.push(...starNoteTextAppearanceIssues(model,{preferSourceLineHeight:true}).map(issue=>({...issue,alreadyCounted:true})));
    }
    if (issues.length && !options?.appearancePdf) {
      const {page,type,reason}=issues[0];
      throw Object.assign(objectFailure(page,type,reason+'。请添加同一本 Goodnotes 笔记导出的配套 PDF'),{objectIssues:issues});
    }
    if (issues.length) {
      try { await preserveAppearancePages(model,options.appearancePdf,issues,'Goodnotes 配套 PDF',{useNativePdfSize:target==='pdf'}); }
      catch (error) {
        error.objectIssues=[...issues,...(error.objectIssues??(error.objectIssue ? [error.objectIssue] : []))];
        throw error;
      }
      model.warnings.push('第 '+model.appearancePages.map(page=>page.page).join('、')+' 页改用提供的 Goodnotes 整页 PDF，页内对象不可单独编辑，尚未逐对象核对外观');
    }
  }
  if (model.appearancePages?.length) state.appearancePages=model.appearancePages;
  if (source==='freenotes' && target==='starnote') {
    const issues=starNoteTextAppearanceIssues(model).map(issue=>({...issue,status:'appearance-unsupported'}));
    if (issues.length) {
      if (!options?.appearancePdf) {
        const {page,type,reason}=issues[0];
        throw Object.assign(objectFailure(page,type,reason+'。请添加同一本自由笔记导出的手写 PDF'),{objectIssues:issues});
      }
      try { await preserveAppearancePages(model,options.appearancePdf,issues,'FreeNotes 手写 PDF',{parsedObjects:true}); }
      catch (error) {
        error.objectIssues=[...issues,...(error.objectIssue ? [error.objectIssue] : [])];
        throw error;
      }
      const pages=[...new Set(issues.map(issue=>issue.page))].join('、');
      model.warnings.push('第 '+pages+' 页的文字布局无法原生转换，已保留手写 PDF 整页外观，页内对象不可单独编辑');
    }
  }
  if (model.appearancePages?.length) state.appearancePages=model.appearancePages;
  state.modelObjects=model.pages.reduce((counts,page)=>{
    for (const item of page.annotations) {
      if (Object.hasOwn(counts,item.kind)) counts[item.kind]++;
      counts.total++;
    }
    return counts;
  },{stroke:0,text:0,image:0,shape:0,total:0});
  if (model.sourceObjects) {
    state.sourceObjects=model.sourceObjects;
    const unresolved=model.sourceObjects.filter(item=>item.status==='unrecognized' || item.status==='failed');
    state.unidentifiedObjects=unresolved.filter(item=>item.status==='unrecognized').length;
    const issues=unresolved.map(item=>item.kind==='paper'
        ? {page:item.page,type:'StarNote 纸张底图',reason:item.reason,alreadyCounted:true}
        : {page:item.page,type:'StarNote 对象 '+item.sourceType,sourceObjectId:item.sourceId,reason:item.reason});
    if (source==='starnote' && ['freenotes','note','goodnotes'].includes(target) && options?.appearancePdf) {
      const context=target==='goodnotes' && typeof OffscreenCanvas!=='undefined'
        ? new OffscreenCanvas(1,1).getContext('2d') : null;
      for (const [index,page] of model.pages.entries()) {
        for (const item of page.annotations) {
          if (item.kind!=='text') continue;
          const issue={page:index+1,type:'StarNote 文本框',sourceObjectId:item.sourceId,alreadyCounted:true};
          if (item.sourceType===48 && item.text?.trim()) {
            issues.push({...issue,type:'StarNote 手写识别文字',detail:'recognition-glyph',reason:'使用配套 PDF 保留 StarNote 手写识别字形和所在页的排版'});
          } else if (target!=='goodnotes' && options.editableText===false) {
            issues.push({...issue,reason:'按设置使用配套 PDF 保留文字所在页的排版'});
          } else if (item.starFixedText) {
            issues.push({...issue,detail:'text-fixed-layout',reason:'使用配套 PDF 保留 StarNote 固定文本框的原页排版'});
          } else if (target==='goodnotes' && goodNotesTextReflows(item,context)) {
            issues.push({...issue,detail:'text-reflow',reason:'Goodnotes 原生字号或文本框精度改变换行，使用配套 PDF 保留原页排版'});
          } else if (target==='note' &&
              notabilityTextFallback(item,page.size,{sourceFormat:'starnote'})==='font-unverified') {
            issues.push({...issue,detail:'font-unverified',reason:'Notability 字体未验证，使用配套 PDF 保留原页排版'});
          }
        }
      }
    }
    if (issues.length) {
      if (source==='starnote' && options?.appearancePdf && issues.every(issue=>model.pages[issue.page-1])) {
        try { await preserveAppearancePages(model,options.appearancePdf,issues,'StarNote 外观 PDF'); }
        catch (error) {
          error.objectIssues=[...issues,...(error.objectIssue ? [error.objectIssue] : [])];
          throw error;
        }
        state.appearancePages=model.appearancePages;
        for (const item of unresolved) item.representation='companion-pdf-page';
        const pages=model.appearancePages.map(page=>page.page).join('、');
        if (target==='note') {
          const {restoreStarNoteCompanionInk}=await import('./freenotes-companion-ink.js');
          await restoreStarNoteCompanionInk(model);
        }
        if (model.appearancePages.some(page=>page.restoredInk?.length)) {
          model.warnings.push('第 '+pages+' 页使用配套 PDF 底图，留在底图中的对象无法单独编辑');
        } else {
          model.warnings.push('第 '+pages+' 页改用提供的 StarNote 整页 PDF，页内对象不可单独编辑，尚未逐对象核对外观');
        }
      } else {
        const first=issues[0];
        const reason=first.reason+'。请添加同一本 StarNote 笔记导出的完整页面 PDF，以保留该对象所在页的视觉结果；笔记内部纸张资源不能证明包含此对象外观';
        const error=objectFailure(first.page,first.type,reason);
        error.objectIssue={...error.objectIssue,...first,reason};
        error.objectIssues=issues;
        throw error;
      }
    }
  }
  const notabilityCurveFailures=model.notabilityCurveFailures??[];
  const bodyText=model.notabilityBodyText;
  const bodyIssues=[];
  if (bodyText) {
    const {page,type}=bodyText.issue;
    state.unconvertibleObjects=1;
    const {matchNotabilityBodyPages}=await import('./margin-paper-match.js');
    let matchedPages;
    try {
      const bytes=new Uint8Array(await options.appearancePdf.arrayBuffer());
      matchedPages=await matchNotabilityBodyPages(model.pages,bytes,bodyText.text);
    } catch {
      throw objectFailure(page,type,'无法读取配套 PDF 中的正文，请检查 PDF 文件');
    }
    if (!matchedPages.length) {
      throw objectFailure(page,type,'无法在配套 PDF 中核对正文。请从同一本笔记导出包含可提取正文的 PDF');
    }
    for (const number of matchedPages) {
      bodyIssues.push({page:number,type,reason:'正文排版由配套 PDF 保留',sourceObjectId:'notability-body',
        detail:'text-layout',textMatch:'ordered-body-text'});
    }
  }
  const unresolvedStyles=source!=='note' ? [] : model.pages.flatMap((page,index)=>page.annotations.flatMap((item,objectIndex)=>{
    const issue=notabilityAppearanceIssue(item,index+1);
    if (!issue) return [];
    const missingSnapshot=Boolean(item.notabilityMissingSnapshot);
    const bounds=missingSnapshot || (item.kind==='stroke' && item.opacity>0) ? paintBounds(item) : null;
    const insidePage=bounds && bounds[0]>=0 && bounds[1]>=0 && bounds[2]<=page.size[0] && bounds[3]<=page.size[1];
    // A foreground object may make the region indistinguishable from the original paper.
    const overlap=insidePage && page.annotations.some((other,index)=>
      (missingSnapshot ? index!==objectIndex : index>objectIndex) && mayOverlap(bounds,paintBounds(other)));
    return [{...issue,object:objectIndex+1,alreadyCounted:true,
      ...(missingSnapshot ? {requiresRegionCheck:true} : {}),
      ...(insidePage && !overlap ? {appearanceBoundsPt:bounds} : {})}];
  }));
  if (model.notabilityGroupFailures?.length) {
    // The unreadable child may be on a different page from the rest of its
    // group. Never infer its location from the first successfully read child.
    const failures=[...model.notabilityGroupFailures,...notabilityCurveFailures,...unresolvedStyles,...bodyIssues];
    const issues=model.pages.map((_,index)=>({page:index+1,type:'Notability 笔迹组',
      reason:'笔迹组未能完整解析，使用整本配套 PDF 保留外观',objectCountKnown:false}));
    issues.push(...unresolvedStyles,...bodyIssues);
    try {
      await preserveAppearancePages(model,options.appearancePdf,issues,'Notability 配套 PDF',{parsedObjects:true});
    } catch (error) {
      error.objectIssues=[...failures,...(error.objectIssue ? [error.objectIssue] : [])];
      throw error;
    }
    for (const page of model.appearancePages) page.objectCountKnown=false;
    state.appearancePages=model.appearancePages;
    state.unconvertibleObjects=failures.length;
    model.warnings.push('Notability 笔迹组不完整，已使用整本配套 PDF，页内对象不可单独编辑');
  } else if(source==='note') {
    const issues=[...notabilityCurveFailures,...unresolvedStyles,...bodyIssues];
    if (issues.length) {
      state.unconvertibleObjects=issues.length;
      const {page,type,reason}=issues[0];
      if (!options?.appearancePdf) {
        throw Object.assign(objectFailure(page,type,reason+'。请添加同一本 Notability 笔记导出的配套 PDF'),
          {objectIssues:issues});
      }
      try {
        await preserveAppearancePages(model,options.appearancePdf,issues,'Notability 配套 PDF');
      } catch (error) {
        error.objectIssues=[...issues,...(error.objectIssue ? [error.objectIssue] : [])];
        throw error;
      }
      state.appearancePages=model.appearancePages;
      const pages=model.appearancePages.map(entry=>entry.page).join('、');
      model.warnings.push('第 '+pages+' 页使用提供的 Notability 整页 PDF，页内对象不可单独编辑，尚未逐对象核对外观');
    }
  }
  if (bodyText) delete model.notabilityBodyText;
  let exportOptions;
  if(target==='note') {
    const editablePdf=source==='pdf' && !!options?.editablePdf;
    exportOptions={editablePdf,
      editableText:source==='pdf' ? editablePdf : (sameFormat && options?.editableText!==false) || ['onenote','marginpkg'].includes(source) ||
        (source==='starnote' ? options?.editableText!==false : options?.editableText===true),
      nativeTape:source==='starnote' && options?.nativeTape===true,
      includeRecordings:sameFormat ? options?.includeRecordings!==false : supportsNoteAudio(source) && options?.includeRecordings===true};
  } else if(target==='freenotes' && (sameFormat || supportsNoteAudio(source,target))) {
    exportOptions={...(source==='starnote' ? options : {}),
      includeRecordings:sameFormat ? options?.includeRecordings!==false : options?.includeRecordings===true};
  } else if(target==='marginpkg') exportOptions={title:name,nativeText:source==='onenote'};
  else if(target==='goodnotes' && sameFormat) exportOptions={...options,reuseSourceTape:true};
  else if(['hinote','starnote','goodnotes'].includes(target) ||
    (target==='freenotes' && ['goodnotes','starnote'].includes(source))) exportOptions=options;
  let output;
  const backgroundDocumentAttachments=[];
  if (source!=='pdf' && target!=='pdf' && target!=='onenote') {
    const seen=new Set();
    const replacements=new Set(model.appearancePages?.map(({page})=>page));
    for (const [index,number] of model.pageOrder.entries()) {
      const page=model.pages[number-1], pdf=page.paper?.pdf;
      if (!pdf || seen.has(pdf)) continue;
      seen.add(pdf);
      const files=readPdfDocumentAttachments(pdf);
      if (!files.length) continue;
      page.pdfBackgroundDocumentAttachments=files;
      if (!replacements.has(number)) backgroundDocumentAttachments.push({page:index+1,files});
    }
  }
  const pdfAttachmentEncoding=[];
  if (target==='pdf' && source!=='pdf') {
    const files=model.pageOrder.flatMap((sourcePage,index)=>(model.pages[sourcePage-1].embeddedFiles??[])
      .flatMap((file,slot)=>{
        if (!file.bytes?.length) return [];
        const page=file.documentAttachment ? undefined : index+1;
        const name=file.name||'附件';
        pdfAttachmentEncoding.push({sourcePage,object:slot+1,status:'exported',targetFile:name,
          storage:'pdf-attachment',clientVisible:'unverified',pageAssociationPreserved:page==null ? null : true});
        return [{...file,page,name,mimeType:file.mimeType||'application/octet-stream',
          rect:page==null ? undefined : file.rect??[0,0,36,36]}];
      }));
    if (files.length) model.pdfNotebookAttachments=files;
    const papers=new Map();
    const representedDocuments=files.filter(file=>file.documentAttachment);
    const representedPages=new Map();
    for (const file of files) {
      if (file.page==null) continue;
      if (!representedPages.has(file.page)) representedPages.set(file.page,[]);
      representedPages.get(file.page).push(file);
    }
    for (const [index,sourcePage] of model.pageOrder.entries()) {
      const sourceSheet=model.pages[sourcePage-1];
      const paper=sourceSheet.paper;
      if (!paper) continue;
      const page=index+1;
      // Report attachments found through the linked PDF alongside archive attachments.
      function trackBackgroundFile(file, pageAssociationPreserved) {
        const embedded=sourceSheet.embeddedFiles??=[];
        embedded.push(file);
        pdfAttachmentEncoding.push({sourcePage,object:embedded.length,status:'exported',targetFile:file.name,
          storage:'pdf-attachment',clientVisible:'unverified',pageAssociationPreserved});
      }
      if (!papers.has(paper.pdf)) {
        const byPage=new Map();
        for (const file of readPdfDocumentAttachments(paper.pdf,{pageAnnotations:true})) {
          if (!byPage.has(file.page)) byPage.set(file.page,[]);
          byPage.get(file.page).push(file);
        }
        papers.set(paper.pdf,byPage);
        for (const file of readPdfDocumentAttachments(paper.pdf)) {
          const match=representedDocuments.findIndex(item=>matchesPdfAttachment(item,file));
          if (match>=0) representedDocuments.splice(match,1);
          else {
            (model.pdfDocumentAttachments??=[]).push(file);
            trackBackgroundFile(file,null);
          }
        }
      }
      const pageFiles=papers.get(paper.pdf).get(paper.index+1);
      if (!pageFiles) continue;
      const paperSize=pageSize(paper.pdf.getPage(paper.index));
      const representedPageFiles=representedPages.get(page)??[];
      for (const file of pageFiles) {
        const rect=paper.preserveTemplateScale ? file.rect : file.rect.map((value,axis)=>
          value*sourceSheet.size[axis%2]/paperSize[axis%2]);
        const expected={...file,page,rect};
        const match=representedPageFiles.findIndex(item=>matchesPdfAttachment(expected,{...item,rect:item.originalPdfRect??item.rect}));
        if (match>=0) representedPageFiles.splice(match,1);
        else {
          (model.pdfPageAttachments??=[]).push(expected);
          trackBackgroundFile(expected,true);
        }
      }
    }
  }
  if (target==='onenote') {
    const blank=new Uint8Array(await options.oneNoteTemplate.arrayBuffer());
    const {bytes,report}=await exportOneNoteSectionCandidate(model,{
      blank,renderPaper:options.renderOneNotePaper,experimentalShapes:true,experimentalFillInk:true,
    });
    output={bytes,oneNoteEncoding:report,flattenedObjects:0};
  } else {
    output=target==='pdf' ? await makePdfWithLinkReport(model,model.pageOrder,{verifyPages:true,writePageBookmarks:true,outputScale:model.pdfOutputScale}) : await adapters[target][1](model,exportOptions);
  }
  const appearancePages=output.appearancePages??model.appearancePages;
  const replacedPages=new Set(appearancePages?.map(({page})=>page));
  const sourceAnnotations=new Map(model.appearanceSourceAnnotations);
  // Trace each preserved fragment only after page replacement. It has no
  // trustworthy rectangle and must never be passed to a text renderer.
  for (const issue of bodyIssues) {
    const original=sourceAnnotations.get(issue.page);
    sourceAnnotations.set(issue.page,[...original,{kind:'text',sourceId:issue.sourceObjectId}]);
  }
  const traceModel=sourceAnnotations.size ? {...model,pages:model.pages.map((page,index)=>
    sourceAnnotations.has(index+1) ? {...page,annotations:sourceAnnotations.get(index+1)} : page)} : model;
  const modelObjects={stroke:0,text:0,image:0,shape:0};
  let total=0;
  for (const page of traceModel.pages) for (const item of page.annotations) {
    if (Object.hasOwn(modelObjects,item.kind)) modelObjects[item.kind]++;
    total++;
  }
  const native={stroke:output.nativeStrokes??0,text:output.nativeText??0,
    image:output.nativeImages??0,shape:output.nativeShapes??0,
    ...(output.nativeCards===undefined ? {} : {card:output.nativeCards}),
    ...(output.nativeTags ? {tag:output.nativeTags} : {}),
    ...(['starnote','goodnotes','freenotes'].includes(target) && output.nativeTapes ? {tape:output.nativeTapes} : {})};
  let nativeTotal=Object.values(native).reduce((sum,n)=>sum+n,0);
  state.nativeObjects={...native,total:nativeTotal};
  const appearanceObjectCountKnown=appearancePages?.every(page=>page.objectCountKnown!==false &&
    Number.isFinite(page.flattenedObjects))??true;
  if (source==='freenotes') {
    const issues=(appearancePages??[]).flatMap(page=>page.objects);
    const unrecognized=issues.filter(issue=>issue.status==='unrecognized').length;
    state.unidentifiedObjects=appearanceObjectCountKnown ? unrecognized : null;
    state.sourceAppearanceIssues={
      unrecognizedRecords:unrecognized,
      unsupportedAppearances:issues.filter(issue=>issue.status==='appearance-unsupported').length,
      unreadableRecords:issues.filter(issue=>!issue.status && issue.objectCountKnown!==false).length,
      unknownCountPages:(appearancePages??[]).filter(page=>page.objectCountKnown===false).map(page=>page.page),
    };
  }
  const appearanceObjects=appearanceObjectCountKnown
    ? appearancePages?.reduce((n,page)=>n+page.flattenedObjects,0)??0 : null;
  const appearanceCounts=new Map(appearancePages?.map(({page,flattenedObjects})=>[page,flattenedObjects]));
  const pdfBackgrounds=output.pdfBackgrounds?.map(entry=>{
    // Exporters report output positions. Replacements in the model use source pages.
    const appearancePage=output.appearancePages ? entry.page : model.pageOrder[entry.page-1];
    const appearanceCount=appearanceCounts.get(appearancePage);
    return {...entry,flattenedObjects:appearanceCount===null ? null :
      entry.flattenedObjects+(appearanceCount??0)};
  });
  const parsedRecordings=model.recordings?.length??0;
  const rasterizedSvgObjects=model.sourceObjects?.filter(item=>item.representation==='rasterized-svg').length??0;
  const exportedRecordings=output.nativeRecordings??0;
  const omittedSourceRecordings=model.omittedRecordings ??
    (model.sourceObjects??[]).filter(item=>item.kind==='recording' && item.status==='omitted');
  const omittedRecordings=parsedRecordings-exportedRecordings+omittedSourceRecordings.length;
  const pdfBackgroundAttachments=source==='pdf' && ['goodnotes','starnote','hinote','marginpkg'].includes(target)
    ? model.pageOrder.flatMap((sourcePage,index)=>(model.pages[sourcePage-1].embeddedFiles??[]).map((file,slot)=>({
      page:index+1,sourcePage,object:slot+1,status:'exported',targetFile:file.name,
      storage:'pdf-background-attachment',clientVisible:'unverified',
      pageAssociationPreserved:file.documentAttachment ? null : true,
    }))) : [];
  const embeddedFiles=describeEmbeddedFiles(model,output.recordingEncoding,
    output.embeddedFileEncoding??[...pdfAttachmentEncoding,...pdfBackgroundAttachments]);
  const parsedAttachments=model.attachments?.length??embeddedFiles.length;
  const exportedFiles=embeddedFiles.filter(file=>file.status==='exported').length;
  const pendingAttachments=[...(model.omittedAttachments??[]),...embeddedFiles
    .filter(file=>!file.media && file.status==='omitted')
    .map(({page,sourceObjectId,name,size,reason})=>({page,sourceId:sourceObjectId,name,size,reason}))];
  const mediaFiles=embeddedFiles.filter(file=>file.media);
  const parsedMediaAttachments=mediaFiles.length;
  const exportedMediaAttachments=mediaFiles.filter(file=>file.status==='exported').length;
  const omittedMediaAttachments=parsedMediaAttachments-exportedMediaAttachments;
  const warnings=[...(model.warnings??[]),...(output.warnings??[])];
  const omittedBookmarkPages=['note','pdf'].includes(target) ? [] : model.pageOrder.flatMap((sourcePage,index)=>
    model.pages[sourcePage-1].bookmarked ? [{page:index+1,sourcePage}] : []);
  if (omittedBookmarkPages.length) warnings.push('页面书签未随笔记导出');
  if (output.appearancePages?.length) warnings.push('第 '+output.appearancePages.map(item=>item.page).join('、')+' 页改用提供的 Goodnotes 整页 PDF，页内对象不可单独编辑，尚未逐对象核对外观');
  for (const entry of model.pdfInkFallbacks??[]) warnings.push('第 '+entry.page+' 页 · '+entry.paths+' 条：'+entry.reason);
  if (omittedRecordings) warnings.push(omittedRecordings+' 段录音未随笔记导出');
  if (pendingAttachments.length) warnings.push(pendingAttachments.length+' 项附件未随笔记导出');
  const sourceObjectFor=(page,object)=>{
    const sourcePage=model.pageOrder[page-1];
    const item=model.pages[sourcePage-1]?.annotations[object-1];
    const sourceItems=sourceAnnotations.get(sourcePage);
    const original=model.appearanceRetainedSources?.get(item)??item;
    const index=sourceItems?.indexOf(original)??-1;
    return index<0 ? object : index+1;
  };
  const remapChange=change=>({...change,object:sourceObjectFor(change.page,change.object)});
  const widthChanges=(output.widthChanges??[]).map(remapChange);
  const restoredPdfInkWidths=target==='pdf' ?
    model.pageOrder.flatMap((sourcePage,index)=>model.pages[sourcePage-1].annotations.flatMap((ink,object)=>
      ink.originalPdfInkWidths ? [{page:index+1,sourcePage,object:object+1,sourceObjectId:ink.sourceId,
        before:ink.points.map((_,sample)=>ink.width*(ink.widthFactors?.[sample]??1)),
        after:ink.originalPdfInkWidths}] : [])) : [];
  const countChangedObjects=changes=>new Set(changes.map(({page,object})=>page+'/'+object)).size;
  state.widthChanges=widthChanges;
  state.adjustedStrokeObjects=countChangedObjects(widthChanges);
  state.brushChanges=(output.brushChanges??[]).map(remapChange);
  state.brushMappingObjects=output.brushChanges
    ? countChangedObjects(state.brushChanges) : null;
  state.brushMismatchObjects=output.brushChanges
    ? countChangedObjects(state.brushChanges.filter(change=>change.knownMismatch!==false)) : null;
  state.fontSubstitutions=output.fontSubstitutions??null;
  const visibilityChanges=widthChanges.filter(change=>change.visibilityAdjustedSamples?.length);
  state.visibilityAdjustedStrokeObjects=countChangedObjects(visibilityChanges);
  const widthQuantization=(output.widthQuantization??[]).map(remapChange);
  const brushChanges=state.brushChanges;
  const backgroundTrace=(page,sourcePage)=>traceModel.pages[sourcePage-1].annotations.map((item,object)=>({
    page,sourcePage,modelObject:object+1,sourceObjectId:item.sourceId,
    modelKind:item.kind,targetObjects:[],method:'pdf-background',appVerification:'not-tested',
    ...(item.tapePattern ? {reason:'PDF 以静态图案重绘胶带，无法揭开或单独编辑'} : {}),
  }));
  let objectEncoding=target==='pdf' ? model.pageOrder.flatMap((sourcePage,index)=>backgroundTrace(index+1,sourcePage))
    : output.objectEncoding??null;
  let replacedModelObjects=0;
  if (appearancePages?.length && objectEncoding) {
    const retained=new Map();
    const replaced=model.pageOrder.flatMap((sourcePage,index)=>{
      const page=index+1;
      if (!replacedPages.has(output.appearancePages?.length ? page : sourcePage)) return [];
      const original=traceModel.pages[sourcePage-1].annotations;
      const current=output.appearancePages?.length ? [] : model.pages[sourcePage-1].annotations;
      // A retained label may have moved into the companion page coordinate space.
      const indices=new Map(original.map((item,i)=>[item,i+1]));
      const retainedIndices=current.map(item=>indices.get(model.appearanceRetainedSources?.get(item)??item));
      retained.set(page,retainedIndices);
      const retainedSet=new Set(retainedIndices);
      const traces=backgroundTrace(page,sourcePage).filter(trace=>!retainedSet.has(trace.modelObject));
      replacedModelObjects+=traces.length;
      return traces;
    });
    objectEncoding=objectEncoding.flatMap(item=>{
      const indices=retained.get(item.page);
      if (!indices) return [item];
      if (target==='pdf') return indices.includes(item.modelObject) ? [item] : [];
      const modelObject=indices[(item.modelObject??item.object)-1];
      return modelObject===undefined ? [] : [{...item,modelObject}];
    });
    objectEncoding=[...objectEncoding,...replaced].sort((a,b)=>a.page-b.page || a.modelObject-b.modelObject);
  }
  if (model.notabilityInkGroups?.length) {
    const members=new Map();
    for (const group of model.notabilityInkGroups) for (const member of group.members) {
      const key=member.page+'/'+member.modelObject;
      if (!members.has(key)) members.set(key,[]);
      member.outputs=[];
      members.get(key).push(member);
    }
    for (const trace of objectEncoding??[]) {
      const key=(trace.sourcePage??model.pageOrder[trace.page-1])+'/'+(trace.modelObject??trace.object);
      for (const member of members.get(key)??[]) member.outputs.push({page:trace.page,
        method:trace.method,nativeRecords:trace.targetObjects.length,pdfBackground:isInPdfBackground(trace),
        ...(trace.targetObjects.some(record=>record.nativeGroupIndex!==undefined) ? {nativeGroup:true} : {})});
    }
  }
  const objectTraceCoverage=auditObjectTraceCoverage(traceModel,objectEncoding);
  state.objectTraceCoverage=objectTraceCoverage;
  if (objectTraceCoverage.status==='incomplete') warnings.push('对象追踪覆盖未完整：预期 '+objectTraceCoverage.expectedModelObjects+
    ' 个页内模型对象，追踪 '+objectTraceCoverage.tracedModelObjects+' 个，缺失 '+objectTraceCoverage.missing.length+
    '，重复 '+objectTraceCoverage.duplicates.length+'，越界 '+objectTraceCoverage.unexpected.length+
    '，无效 '+objectTraceCoverage.invalid.length+'，身份不匹配 '+objectTraceCoverage.identityMismatches.length+'，详见报告');
  const encodedObjects=objectEncoding?.reduce((count,item)=>count+item.targetObjects.length,0)??null;
  const partlyFlattenedObjects=objectEncoding?.filter(isPartlyInPdfBackground).length??0;
  const tracedPdfObjects=objectEncoding?.filter(isInPdfBackground).length;
  const {changes:widthChangesWithOutput,counts:widthChangeOutput}=classifyWidthChangeOutput(widthChanges,objectEncoding);
  const minimumWidthGroups=new Map();
  for (const change of widthChangesWithOutput) {
    if (change.output!=='native' || change.sourceKind!=='stroke' || !change.minimumAppliedPoints || !change.targetObjectId) continue;
    const sourcePeak=change.before.reduce((peak,width)=>Math.max(peak,width),0);
    if (!(sourcePeak>0 && sourcePeak<(change.minimumInputWidth??change.minimum)-1e-8) ||
        change.after.some(width=>width>0 && Math.abs(width-change.minimum)>1e-8)) continue;
    const key=JSON.stringify([change.page,change.minimum]);
    if (!minimumWidthGroups.has(key)) minimumWidthGroups.set(key,{
      page:change.page,outputWidth:change.minimum,strokes:[],
    });
    minimumWidthGroups.get(key).strokes.push({object:change.object,sourceObjectId:change.sourceObjectId??null,
      targetObjectId:change.targetObjectId,sourcePeak});
  }
  const equalizedMinimumWidths=[...minimumWidthGroups.values()].filter(({strokes})=>{
    const first=strokes[0].sourcePeak;
    return strokes.some(({sourcePeak})=>Math.abs(sourcePeak-first)>0.001);
  });
  const flattened=tracedPdfObjects===undefined
    ? (output.flattenedObjects==null || appearanceObjects===null ? null : output.flattenedObjects+appearanceObjects)
    : appearanceObjects===null ? null :
      tracedPdfObjects+(output.appearancePages?.length ? 0 : appearanceObjects-replacedModelObjects);
  state.encodedObjects=encodedObjects;
  state.partlyFlattenedObjects=partlyFlattenedObjects;
  state.pdfBackgroundObjects=flattened;
  const restoredCompanionInk=new Map((appearancePages??[]).flatMap(({page,restoredInk})=>
    (restoredInk??[]).map(item=>[page+'/'+item.modelObject,item])));
  state.approximateObjects=restoredCompanionInk.size
    ? (output.approximateObjects??0)+restoredCompanionInk.size : output.approximateObjects??null;
  state.modelObjects={...modelObjects,total};
  state.objectEncoding=objectEncoding;
  state.widthQuantization=widthQuantization;
  state.omittedRecordings=omittedRecordings;
  state.omittedAttachments=pendingAttachments;
  state.omittedLinks=output.omittedLinks??null;
  if (output.omittedLinkDetails?.length) state.omittedLinkDetails=output.omittedLinkDetails;
  state.readbackVerification='failed';
  const companionAttachments=[];
  let companionDocumentAttachments;
  let companionRender;
  if (appearancePages?.length && options?.appearancePdf) {
    const originalBytes=new Uint8Array(await options.appearancePdf.arrayBuffer());
    const reference=await readPdf(originalBytes);
    const compareCompanionOutput=(source==='freenotes' && ['goodnotes','note','pdf'].includes(target)) ||
      (source==='starnote' && ['goodnotes','note','freenotes'].includes(target));
    if (compareCompanionOutput && !output.appearancePages) {
      companionRender=model.pageOrder.flatMap((number,index)=>replacedPages.has(number)
        ? [{number,outputPage:index+1,paper:{originalBytes,index:number-1}}] : []);
    }
    const files=readPdfDocumentAttachments(reference,{pageAnnotations:true});
    const documentFiles=readPdfDocumentAttachments(reference);
    for (const [index,sourcePage] of model.pageOrder.entries()) {
      const companionPage=output.appearancePages?.length ? index+1 : sourcePage;
      if (!replacedPages.has(companionPage)) continue;
      if (documentFiles.length && !companionDocumentAttachments) {
        companionDocumentAttachments={page:index+1,files:documentFiles};
      }
      for (const file of files.filter(item=>item.page===companionPage)) {
        companionAttachments.push({page:index+1,sourcePage:companionPage,file,
          sourceSize:pageSize(reference.getPage(companionPage-1))});
      }
    }
  }
  const readback=await verifyExportReadback(output.bytes??output,target,name,traceModel,objectEncoding,pdfBackgrounds,
    output.embeddedFileEncoding,output.recordingEncoding,widthChanges,output.pdfResources??new Map(),model,output.pdfPageRecords,output.pathPlans,companionAttachments,pdfBackgroundAttachments,companionDocumentAttachments,backgroundDocumentAttachments,companionRender,output.pdfInkWidthPlans);
  if (target==='pdf') {
    const expected=[...(model.pdfDocumentAttachments??[]),...(model.pdfPageAttachments??[]),...(model.pdfNotebookAttachments??[])];
    if (expected.length) {
      const restored=await readPdf(output.bytes);
      const actual=[...readPdfDocumentAttachments(restored),...readPdfDocumentAttachments(restored,{pageAnnotations:true})];
      for (const file of actual) {
        const index=expected.findIndex(item=>matchesPdfAttachment(file,{...item,
          rect:item.rect?.map(value=>value*(model.pdfOutputScale??1))}));
        if (index>=0) expected.splice(index,1);
        else if (source==='pdf') throw objectFailure(file.page??null,'PDF 附件','回读附件内容、位置或文件名不一致');
      }
      if (expected.length) throw objectFailure(expected[0].page??null,'PDF 附件','回读缺少附件 '+expected[0].name);
      if (model.pdfDocumentAttachments?.length) readback.verifiedPdfDocumentAttachments=model.pdfDocumentAttachments.length;
      if (model.pdfPageAttachments?.length) readback.verifiedPdfPageAttachments=model.pdfPageAttachments.length;
      if (model.pdfNotebookAttachments?.length) readback.verifiedAttachments=model.pdfNotebookAttachments.length;
    }
  }
  delete state.readbackVerification;
  if (model.notabilityInkGroups?.length) {
    for (const group of model.notabilityInkGroups) {
      group.groupingPreserved=group.members.every(member=>member.outputs.length && member.outputs.every(out=>out.nativeGroup));
    }
    const preserved=model.notabilityInkGroups.filter(group=>group.groupingPreserved).length;
    const split=model.notabilityInkGroups.filter(group=>!group.groupingPreserved && !group.incomplete &&
      group.members.some(member=>member.outputs.some(out=>out.nativeRecords))).length;
    if (preserved) warnings.push(preserved+' 个 Notability 笔迹组已通过原生分组回读，整体编辑待实测');
    if (split) warnings.push(split+' 个 Notability 笔迹组已拆开，无法按原组整体编辑');
    const flattened=model.notabilityInkGroups.filter(group=>group.members.length && !group.incomplete &&
      group.members.every(member=>member.outputs.length && member.outputs.every(out=>out.pdfBackground))).length;
    if (flattened) warnings.push(flattened+' 个 Notability 笔迹组已合入 PDF 底图，无法单独编辑');
  }
  const starGeometry=source==='starnote' ? starGeometryReport(traceModel,objectEncoding) : undefined;
  if (starGeometry?.items.some(item=>!item.originalGeometryReused && !replacedPages.has(item.sourcePage))) {
    const notice='部分几何图形按笔迹路径重建，曲线、箭头和虚线可能有差异';
    if (!warnings.includes(notice)) warnings.push(notice);
  }
  let recognitionText;
  if (source==='starnote') {
    const items=(objectEncoding??[]).flatMap(trace=>{
      const sourcePage=trace.sourcePage??model.pageOrder[trace.page-1];
      const modelObject=trace.modelObject??trace.object;
      const sourceItem=traceModel.pages[sourcePage-1]?.annotations[modelObject-1];
      if (sourceItem?.sourceType!==48) return [];
      const method=trace.targetObjects.some(item=>item.nativeRecognitionReused) ? 'native-recognition' :
        isInPdfBackground(trace) ? 'pdf-appearance' :
          trace.targetObjects.some(item=>item.kind==='text') ? 'ordinary-text' : 'other';
      const companionPage=output.appearancePages?.length ? trace.page : sourcePage;
      return [{page:trace.page,sourcePage,modelObject,sourceObjectId:trace.sourceObjectId,method,
        sourceFont:sourceItem.fontKey??null,
        ...(method==='pdf-appearance' ? {pdfAppearance:replacedPages.has(companionPage)
          ? 'companion-pdf' : 'converter-rendered'} : {})}];
    });
    if (items.length) {
      const count=method=>items.filter(item=>item.method===method).length;
      recognitionText={native:readback.verifiedNativeRecognitionRecords??0,ordinaryText:count('ordinary-text'),
        pdfAppearance:count('pdf-appearance'),other:count('other'),
        companionPdfObjects:items.filter(item=>item.pdfAppearance==='companion-pdf').length,
        renderedPdfObjects:items.filter(item=>item.pdfAppearance==='converter-rendered').length,items};
      if (recognitionText.ordinaryText) warnings.push(recognitionText.ordinaryText+' 个手写识别文字对象转为普通文本，字体和间距可能有差异');
      if (recognitionText.companionPdfObjects) warnings.push(recognitionText.companionPdfObjects+' 个手写识别文字对象随配套 PDF 页面保留，无法单独编辑');
      if (recognitionText.renderedPdfObjects) warnings.push(recognitionText.renderedPdfObjects+' 个手写识别文字对象已重绘到 PDF 底图，字形可能有差异。可添加源笔记导出的配套 PDF');
    }
  }
  if (output.oneNoteEncoding) {
    Object.assign(native,readback.readbackObjectKinds);
    nativeTotal=Object.values(native).reduce((sum,n)=>sum+n,0);
  }
  const objectEncodingSummary=objectEncoding?.reduce((counts,{modelKind,targetObjects})=>{
    if (targetObjects.length) counts.sourceObjectsWithNativeRecords++;
    if (targetObjects.length>1) counts.sourceObjectsSplitIntoNativeRecords++;
    if (modelKind && targetObjects.some(item=>item.kind!==modelKind)) counts.sourceObjectsWithChangedRecordType++;
    return counts;
  },{sourceObjectsWithNativeRecords:0,sourceObjectsSplitIntoNativeRecords:0,sourceObjectsWithChangedRecordType:0});
  const retainedCompanionInk=new Map((appearancePages??[]).flatMap(({page,retainedInk})=>
    (retainedInk??[]).map(item=>[page+'/'+item.modelObject,item.reason])));
  const documentedObjectEncoding=objectEncoding?.map(trace=>{
    const fidelityGrade='U';
    const sourcePage=trace.sourcePage??model.pageOrder[trace.page-1];
    const visualEvidence=restoredCompanionInk.get(sourcePage+'/'+trace.modelObject);
    const retentionReason=retainedCompanionInk.get(sourcePage+'/'+trace.modelObject);
    const conversionMethod=isInPdfBackground(trace) ? 'pdf-visual-background' :
      isPartlyInPdfBackground(trace) ? 'native-card-with-pdf-background' : 'native-archive-object';
    const archiveReadback=trace.targetObjects?.length ? 'native-records-matched' :
      trace.method==='native-shape-component' ? 'native-parent-record-matched' :
      isInPdfBackground(trace) && target!=='pdf' ? 'pdf-background-reference-matched' :
        target==='pdf' && isInPdfBackground(trace) ? 'pdf-page-structure-only' : 'not-individually-checked';
    const annotation=traceModel.pages[sourcePage-1]?.annotations[(trace.modelObject??trace.object)-1];
    const erasureFragment=annotation?.erasureFragment && {
      sourceObjectId:annotation.erasedFromSourceObjectId??null,
      index:annotation.erasureFragment,count:annotation.erasureFragmentCount,
    };
    return {...trace,...(erasureFragment ? {erasureFragment} : {}),
      ...(retentionReason ? {pdfRetentionReason:retentionReason} : {}),
      fidelityGrade,conversionMethod,archiveReadback,
      visualComparison:visualEvidence ? 'companion-pdf-render-compared' : 'not-compared',
      targetAppVerification:'not-tested',editing:{select:'not-tested',move:'not-tested',erase:'not-tested',continueEditing:'not-tested'}};
  })??null;
  if (state.erasureRecovery && documentedObjectEncoding) {
    const outputForFragment=trace=>{
      const inPdf=isInPdfBackground(trace) || isPartlyInPdfBackground(trace);
      const hasNative=trace.targetObjects.length>0 || isPartlyInPdfBackground(trace);
      return inPdf && hasNative ? 'partly-pdf-background' : inPdf ? 'pdf-background' :
        hasNative ? 'native' : 'unclassified';
    };
    const fragments=documentedObjectEncoding.filter(trace=>trace.erasureFragment).map(trace=>({
      page:trace.page,...trace.erasureFragment,output:outputForFragment(trace),
      targetObjectIds:trace.targetObjects.map(target=>target.targetObjectId),
    }));
    state.erasureRecovery={...state.erasureRecovery,outputFragments:fragments,outputCounts:{
      native:fragments.filter(item=>item.output==='native').length,
      pdfBackground:fragments.filter(item=>item.output==='pdf-background').length,
      partlyPdfBackground:fragments.filter(item=>item.output==='partly-pdf-background').length,
      unclassified:fragments.filter(item=>item.output==='unclassified').length,
    }};
  }
  const appearanceByPage=new Map((appearancePages??[]).map(page=>[page.page,page]));
  const textFontRecords=(target==='note' ? documentedObjectEncoding??[] : []).flatMap(trace=>{
    if(trace.modelKind!=='text') return [];
    const sourcePage=trace.sourcePage??model.pageOrder[trace.page-1];
    const modelObject=trace.modelObject??trace.object;
    const item=traceModel.pages[sourcePage-1]?.annotations[modelObject-1];
    const fonts=[...new Set([item?.fontKey,...(item?.runs??[]).map(run=>run.fontKey)]
      .filter(font=>typeof font==='string' && font))].sort();
    const legacyGlyph=Boolean(item?.glyphBounds);
    const usedDefaultFont=trace.textFonts?.usedDefault===true;
    const appearancePage=appearanceByPage.get(output.appearancePages ? trace.page : sourcePage);
    const outputKind=trace.method==='pdf-background'?'pdf-background':trace.targetObjects.length?'native':'unresolved';
    const objectIssues=(appearancePage?.objects??[]).filter(issue=>
      issue.sourceObjectId!=null && issue.sourceObjectId===trace.sourceObjectId);
    const pdfAppearance=outputKind==='pdf-background'
      ? appearancePage ? 'companion-pdf' : 'converter-rendered' : null;
    const wholePageFallback=pdfAppearance==='companion-pdf' && !objectIssues.length && !legacyGlyph;
    const details=[...new Set(objectIssues.map(issue=>issue.detail).filter(Boolean))];
    if (wholePageFallback) details.push('companion-page');
    const reason=outputKind==='pdf-background' && legacyGlyph ? 'FreeNotes legacy glyph appearance uses companion PDF' :
      outputKind==='pdf-background' && objectIssues.length ? [...new Set(objectIssues.map(issue=>issue.reason))].join('；') :
        wholePageFallback ? '整页使用配套 PDF，文字随页面保留' :
          outputKind==='pdf-background' ? trace.reason??'文字由转换器重新绘制并合入 PDF 底图，原字体与排版未验证' :
            outputKind==='native' ? null : trace.reason??'text object has no verified output record';
    const encodedFonts=trace.textFonts?.encoded??[];
    const unverifiedEncodedFonts=target==='note' ? encodedFonts.filter(font=>!isKnownNotabilityFont(font)) : [];
    return [{page:trace.page,sourcePage,modelObject,sourceObjectId:trace.sourceObjectId??null,
      representation:legacyGlyph?'legacy-glyph':'text',fonts,output:outputKind,reason,pdfAppearance,
      ...(unverifiedEncodedFonts.length ? {unverifiedEncodedFonts} : {}),
      ...(details.length ? {detail:details.join('、')} : {}),
      encodedFonts,...(usedDefaultFont ? {usedDefaultFont} : {})}];
  });
  const fontVerification=target==='note' && textFontRecords.length ? {
    status:'client-not-tested',
    sourceTextObjects:textFontRecords.length,
    nativeTextObjects:textFontRecords.filter(item=>item.output==='native').length,
    pdfBackgroundTextObjects:textFontRecords.filter(item=>item.output==='pdf-background').length,
    companionPdfTextObjects:textFontRecords.filter(item=>item.pdfAppearance==='companion-pdf').length,
    renderedPdfTextObjects:textFontRecords.filter(item=>item.pdfAppearance==='converter-rendered').length,
    encodedFontNames:[...new Set(textFontRecords.flatMap(item=>item.encodedFonts))].sort(),
    sourceFontNames:[...new Set(textFontRecords.flatMap(item=>item.fonts))].sort(),
    fallbackReasons:Object.entries(textFontRecords.reduce((counts,item)=>{
      if(item.output!=='pdf-background') return counts;
      const reason=item.representation==='legacy-glyph' ? 'legacy-glyph' :
        /页面边界|page-origin/.test(item.reason??'') || /page-origin/.test(item.detail??'') ? 'page-origin' :
        /字符高亮|character-highlight/.test(item.reason??'') || /character-highlight/.test(item.detail??'') ? 'character-highlight' :
        /字体未验证|font-unverified/.test(item.reason??'') || /font-unverified/.test(item.detail??'') ? 'font-unverified' :
        item.detail==='companion-page' ? 'companion-page' :
        ['text-layout','text-line-height'].includes(item.detail) ? item.detail : 'other-pdf-fallback';
      const entry=counts[reason]??={objects:0,fonts:new Set()};
      entry.objects++;
      for (const font of item.fonts) entry.fonts.add(font);
      return counts;
    },{})).map(([reason,{objects,fonts}])=>({reason,objects,fonts:[...fonts].sort()})),
    objects:textFontRecords,
    defaultFontObjects:textFontRecords.filter(item=>item.usedDefaultFont).length,
    nativeTextWithUnverifiedFonts:textFontRecords.filter(item=>item.output==='native' && item.unverifiedEncodedFonts?.length).length,
    clientSubstitutedObjects:null,
    reason:'字体替换数量未知，Notability 客户端显示和编辑尚未实际验证',
  } : null;
  const minimumWidthChanges=widthChanges.filter(change=>change.minimumAppliedPoints>0);
  const minimumWidthStrokeChanges=minimumWidthChanges.filter(change=>change.sourceKind==='stroke');
  const minimumWidthShapeChanges=minimumWidthChanges.filter(change=>change.sourceKind==='shape');
  const hasPageOrderEvidence=page=>['unique-background-match','unique-text-and-baseline-match','unique-note-text-objects','unique-full-page-text-and-baseline','unique-rendered-ink-paths','unique-rendered-image'].includes(page.backgroundOrderCheck);
  const pageOrderEvidence=(appearancePages??[]).filter(hasPageOrderEvidence)
    .map(({page,backgroundOrderCheck})=>({page,method:backgroundOrderCheck}));
  const uncheckedPageOrder=(appearancePages??[]).filter(page=>!hasPageOrderEvidence(page)).map(({page})=>page);
  const verifiedMarginInkPages=(appearancePages??[]).filter(page=>page.verifiedBlankInk>0);
  const allPagesFromCompanion=appearancePages?.length===state.pages;
  const backgroundOnlyPdf=(source==='pdf' || allPagesFromCompanion) && target!=='pdf' && nativeTotal===0 &&
    readback.pdfBackgroundReferencePages?.length===state.pages;
  const report={version:1,status:'exported',...state,
    ...(restoredPdfInkWidths.length ? {restoredPdfInkWidths} : {}),
    ...(backgroundOnlyPdf ? {pdfPageContentMode:'background-only'} : {}),
    ...(recognitionText ? {recognitionText} : {}),
    ...(starGeometry ? {starGeometry} : {}),
    ...(model.notabilityInkGroups ? {notabilityInkGroups:model.notabilityInkGroups} : {}),
    modelObjects:{...modelObjects,total},nativeObjects:{...native,total:nativeTotal},
    ...(output.nativeCards===undefined?{}:{nativeCards:output.nativeCards}),
    ...(output.oneNoteEncoding?{oneNoteEncoding:output.oneNoteEncoding}:{}),
    objectEncoding:documentedObjectEncoding,encodedObjects,pdfBackgroundObjects:flattened,partlyFlattenedObjects,
    ...(objectEncodingSummary ? {objectEncodingSummary} : {}),
    ...(appearancePages ? {appearancePages,companionPdfVerification:{
      sourcePageOrder:pageOrderEvidence.length
        ? (uncheckedPageOrder.length ? 'partially-matched' : 'all-replacement-pages-matched') : 'not-confirmed',
      sourceObjectAppearance:restoredCompanionInk.size ? 'partial-render-comparison' : 'not-compared',
      ...(restoredCompanionInk.size ? {comparedObjects:restoredCompanionInk.size} : {}),
      replacementPages:appearancePages.map(({page})=>page),
      ...(['marginpkg','freenotes','goodnotes','note'].includes(source) ? {
        pageOrderEvidence,uncheckedPageOrder,
      } : {}),
      ...(source==='marginpkg' ? {verifiedBlankInkPages:verifiedMarginInkPages.map(
        ({page,verifiedBlankInk})=>({page,objects:verifiedBlankInk}))} : {}),
    }} : {}),
    ...(output.pdfLinkTargetPagesAdded?.length ? {pdfLinkTargetPagesAdded:output.pdfLinkTargetPagesAdded} : {}),
    ...(model.pdfInkFallbacks?.length ? {pdfInkFallbacks:model.pdfInkFallbacks} : {}),
    ...(model.pdfContentFallbacks?.length ? {pdfContentFallbacks:model.pdfContentFallbacks} : {}),
    pdfLayerObjects:flattened,
    unidentifiedObjects:state.unidentifiedObjects??null,failureObjects:[...(model.notabilityGroupFailures??[]),...notabilityCurveFailures,...unresolvedStyles,...bodyIssues],widthUnit:'page-pt',widthChanges:widthChangesWithOutput,widthQuantization,
    adjustedStrokeObjects:countChangedObjects(widthChanges),
    widthChangeOutput,
    ...(equalizedMinimumWidths.length ? {equalizedMinimumWidths} : {}),
    pressureVariationFlattenedStrokeObjects:countChangedObjects(widthChanges.filter(change=>change.pressureVariationFlattenedByMinimum)),
    visibilityAdjustedStrokeObjects:state.visibilityAdjustedStrokeObjects,
    ...(target==='freenotes'?{
      minimumWidthStrokeObjects:countChangedObjects(minimumWidthStrokeChanges),
      minimumWidthShapeObjects:countChangedObjects(minimumWidthShapeChanges),
    }:{}),
    ...(target==='freenotes' || target==='note'?{
      rendererCompensatedStrokeObjects:countChangedObjects(widthChanges.filter(change=>change.rendererCompensation)),
    }:{}),
    quantizedStrokeObjects:new Set(widthQuantization.map(({page,object})=>page+'/'+object)).size,
    brushChanges,
    fontSubstitutions:output.fontSubstitutions??null,omittedRecordings,
    ...(fontVerification?{fontVerification}:{}),
    ...(rasterizedSvgObjects ? {rasterizedSvgObjects} : {}),
    recordingCounts:{parsed:parsedRecordings,exported:exportedRecordings,omittedAtImport:omittedSourceRecordings.length},
    attachmentCounts:{parsed:parsedAttachments,media:parsedMediaAttachments,exportedMedia:exportedMediaAttachments,
      omitted:pendingAttachments.length,omittedMedia:omittedMediaAttachments},
    ...(embeddedFiles.length ? {embeddedFiles,embeddedFileCounts:{parsed:embeddedFiles.length,
      exported:exportedFiles,omitted:embeddedFiles.length-exportedFiles}} : {}),
    ...(parsedRecordings || output.recordingEncoding ? {
      recordingEncoding:output.recordingEncoding ?? model.recordings.map((recording,index)=>({
        object:index+1,page:recording.page??null,sourceObjectId:recording.sourceId??null,
        status:'omitted',targetFile:null,timingPreserved:null,pageAssociationPreserved:null,
        reason:'目标格式的导出器暂不支持录音迁移',
      })),
    } : {}),
    omittedSourceRecordings:omittedSourceRecordings.map(({page,sourceId,reason})=>({page,sourceObjectId:sourceId,reason})),
    ...(pendingAttachments.length ? {omittedAttachments:pendingAttachments} : {}),
    ...(model.sourceObjectAudit?.length ? {sourceObjectAudit:model.sourceObjectAudit} : {}),
    ...(output.omittedLinks===undefined?{}:{omittedLinks:output.omittedLinks,omittedPageLinks:output.omittedPageLinks}),
    ...(omittedBookmarkPages.length ? {omittedBookmarkPages} : {}),
    ...(output.omittedPdfOutlines ? {omittedPdfOutlines:output.omittedPdfOutlines} : {}),
    ...(output.omittedLinkDetails?.length ? {omittedLinkDetails:output.omittedLinkDetails} : {}),
    pagesWithPdfBackground:model.pages.filter(page=>page.paper).length,
    ...(source==='marginpkg'?{marginNoteLayout:{sourcePdfPages:model.sourcePages,heightUnit:'page-pt',
      appendedPages:model.pages.length-model.sourcePages,
      cardsAlreadyInPdf:model.cardsAlreadyInPdf,
      expandedPages:model.pages.flatMap((page,index)=>page.originalHeight<page.size[1]
        ? [{page:index+1,originalHeight:page.originalHeight,modelHeight:page.size[1],
          insertedSpace:page.marginNoteGaps}] : [])}}:{}),
    ...(output.pdfBackgroundPages===undefined?{}:{exportedPdfBackgroundPages:output.pdfBackgroundPages}),
    ...(pdfBackgrounds ? {pdfBackgrounds} : {}),
    visualPreservation:'not-compared',readbackVerification:readback,appVerification:'not-tested',
    editing:{select:'not-tested',erase:'not-tested',move:'not-tested',continueEditing:'not-tested',reopenAfterEdit:'not-tested'}, warnings};
  if (readback.originalPdfBytesVerified) {
    report.pdfByteVerification={reference:source==='pdf'?'source-pdf':'companion-pdf',status:'identical'};
  }
  const details=[
    '转换模型对象 '+total+' 个（笔迹 '+modelObjects.stroke+'、文本 '+modelObjects.text+'、图片 '+modelObjects.image+'、图形 '+modelObjects.shape+'）',
    (encodedObjects===null?'原生对象 '+nativeTotal+' 个':'原生对象写入 '+encodedObjects+' 条记录（含拆分）')+(flattened>0?'，完整合入 PDF 底图 '+flattened+' 个':'')+(partlyFlattenedObjects?'，另有 '+partlyFlattenedObjects+' 个对象部分保留在 PDF 底图':''),
    (state.unidentifiedObjects==null?'未识别对象未全面统计':'未识别对象 '+state.unidentifiedObjects+' 个')+'。视觉效果及选择、擦除和编辑能力未完成实际软件验证',
    '输出已重新解析并核对 '+readback.pages+' 页的页面尺寸，回读模型对象 '+readback.modelObjects+' 个',
  ];
  if (report.pdfByteVerification) details.push(source==='pdf'
    ? '导出 PDF 与输入 PDF 字节一致' : '导出 PDF 与配套 PDF 字节一致');
  if (report.companionPdfVerification) {
    const matched=pageOrderEvidence.length;
    if (matched) details.unshift('配套 PDF 的 '+matched+' / '+appearancePages.length+' 个替换页已匹配源页。请对照原笔记核实批注外观'+
      (uncheckedPageOrder.length ? '。待核对页序：第 '+uncheckedPageOrder.join('、')+' 页' : ''));
    else details.unshift('请对照原笔记核实配套 PDF 的页序及批注。输出回读无法确认两者一致'+
      (uncheckedPageOrder.length ? '。第 '+uncheckedPageOrder.join('、')+' 页无法通过底图区分或确认页序' : ''));
  }
  const differentCompanionPages=readback.companionPageRendering?.filter(row=>row.result==='pixel-difference');
  if (differentCompanionPages?.length) details.push('导出回读的 PDF 预览与配套 PDF 存在像素差异，输出页码 '+
    differentCompanionPages.map(row=>row.page).join('、'));
  if (readback.pdfPageRecordVerifiedPages) details.push('回读核对 '+readback.pdfPageRecordVerifiedPages.length+' 页的输出 PDF 页序与内容流引用');
  if (readback.pdfPageGeometryVerifiedPages) details.push('回读核对 '+readback.pdfPageGeometryVerifiedPages.length+' 页的 PDF 底图裁切框、旋转和页面单位');
  if (readback.readbackObjectKinds) details.push('回读对象分类：笔迹 '+readback.readbackObjectKinds.stroke+'、文本 '+readback.readbackObjectKinds.text+'、图片 '+readback.readbackObjectKinds.image+'、图形 '+readback.readbackObjectKinds.shape);
  if (restoredPdfInkWidths.length) details.push('PDF 已按原始逐点线宽重建 '+restoredPdfInkWidths.length+' 条笔迹，详见报告');
  if (readback.readbackRecordings) details.push('回读录音 '+readback.readbackRecordings+' 段');
  if (rasterizedSvgObjects) details.push(rasterizedSvgObjects+' 个 StarNote SVG 对象已按位图保留，路径无法单独编辑，详见报告');
  if (readback.matchedStrokeRecords) details.push('按页核对 '+readback.matchedStrokeRecords+' 条笔迹记录');
  if (parsedAttachments) details.push('解析到 '+parsedAttachments+' 项原始附件，其中媒体附件 '+parsedMediaAttachments+' 项，已迁移媒体 '+exportedMediaAttachments+' 项，未迁移媒体 '+omittedMediaAttachments+' 项，未迁移普通附件 '+pendingAttachments.length+' 项');
  if (readback.verifiedPdfBackgroundAttachments) warnings.push(readback.verifiedPdfBackgroundAttachments.length+
    ' 项附件已在导出笔记的 PDF 底图中回读核对，尚未在目标客户端验证打开');
  const unverifiedClientFiles=embeddedFiles.filter(file=>file.status==='exported' && file.clientVisible==='unverified' &&
    file.storage!=='pdf-background-attachment');
  if (unverifiedClientFiles.length) warnings.push(unverifiedClientFiles.length+(target==='pdf'
    ? ' 项附件已嵌入 PDF 并通过回读，尚未在 PDF 阅读器中验证打开'
    : ' 项附件已写入目标归档并可由 NoteDesk 回读，目标客户端页面内的原生附件显示尚未验证'));
  if (readback.pdfBackgroundReferencePages) details.push('回读确认 '+readback.pdfBackgroundReferencePages.length+' 页有有效的 PDF 底图引用');
  if (backgroundOnlyPdf) details.push('页面内容随 PDF 底图保留，原有文字、图片和笔迹无法在目标笔记中单独编辑');
  if (readback.verifiedCompanionPageAttachments) details.push('回读确认 '+readback.verifiedCompanionPageAttachments.length+
    ' 项配套 PDF 页面附件，客户端打开尚未验证');
  if (readback.verifiedCompanionDocumentAttachments) details.push('回读确认 '+readback.verifiedCompanionDocumentAttachments.length+
    ' 项配套 PDF 文档级附件，客户端打开尚未验证');
  if (readback.verifiedBackgroundDocumentAttachments) details.push('回读确认 '+readback.verifiedBackgroundDocumentAttachments.length+
    ' 项原笔记 PDF 底图的文档级附件，客户端打开尚未验证');
  const paths=readback.convertedPathComparison;
  if (paths) details.push('按导出计划核对 '+paths.matchedRecords+' 条转换笔迹的 '+paths.comparedPoints+
    ' 个采样点，其中 '+paths.comparedColorRecords+' 条核对了颜色和透明度');
  const comparison=readback.strokeComparison;
  if (comparison?.comparedPoints) {
    const formatDelta=value=>value>0 && value<0.000001?'<0.000001':String(Number(value.toFixed(6)));
    details.push('与源笔迹逐点对照 '+comparison.comparedRecords+' 条、'+comparison.comparedPoints+' 个采样点，最大坐标偏差 '+
      formatDelta(comparison.maxPositionDeltaPt)+' pt，最大编码线宽差 '+formatDelta(comparison.maxWidthDeltaPt)+' pt（含线宽补偿）');
    if (comparison.comparedEncodedWidthPoints) details.push('按导出计划核对 '+comparison.comparedEncodedWidthPoints+
      ' 个采样点的编码线宽，最大偏差 '+formatDelta(comparison.maxEncodedWidthDeltaPt)+' pt');
  }
  if (comparison?.uncomparedRecords) details.push(comparison.uncomparedRecords+' 条已回读的笔迹未逐点对照，原因见报告');
  details.push(...readbackDifferenceDetails(readback));
  if (starGeometry?.reusedShapes) details.push(starGeometry.reusedShapes+' 个 StarNote 图形已保留原生定义并通过回读，整体编辑待实测');
  if (starGeometry?.splitShapes) details.push(starGeometry.splitShapes+' 个 StarNote 图形拆为多条记录，可能无法整体编辑');
  if (recognitionText?.native) details.push(recognitionText.native+' 个原生手写识别文字对象通过字段回读');
  if (readback.shapeComparison) {
    details.push('图形回读：找到 '+readback.shapeComparison.matchedRecords+' 个，比较 '+readback.shapeComparison.comparedRecords+
      ' 个，几何差异 '+readback.shapeComparison.geometryMismatches+' 项，属性差异 '+
      readback.shapeComparison.attributeMismatches+' 项，无法比较 '+readback.shapeComparison.uncomparedRecords+' 个');
  }
  if (output.nativeCards) details.push(output.nativeCards+(exportOptions?.nativeText
    ? ' 个文本对象写入 MarginNote 可编辑卡片，已从 PDF 底图中排除'
    : ' 个文本对象另写入 MarginNote 卡片，页面文字保留在 PDF 底图中'));
  if (output.pdfBackgroundPages>0) details.push(output.pdfBackgroundPages+' 页带有导出的 PDF 底图');
  if (output.pdfBackgrounds?.length) {
    const original=output.pdfBackgrounds.filter(page=>page.method==='original-bytes').length;
    const rebuilt=output.pdfBackgrounds.length-original;
    if (original) details.push(original+' 页复用原始 PDF 字节');
    if (rebuilt) details.push(rebuilt+' 页使用重建的 PDF 底图');
  }
  if (output.flattenedShapes) details.push(output.flattenedShapes+' 个图形合入页面');
  const obscuredCompanionInk=[...retainedCompanionInk.values()].filter(reason=>reason==='foreground-overlap').length;
  if (obscuredCompanionInk) details.push(obscuredCompanionInk+
    ' 个笔迹对象因前景遮挡保留在 PDF 底图，无法单独编辑');
  if (report.approximateObjects) details.push(report.approximateObjects+' 个对象采用近似转换');
  if (report.brushMismatchObjects) details.push(report.brushMismatchObjects+' 个对象存在已知笔刷映射差异，详见报告');
  if (report.fontSubstitutions) details.push(report.fontSubstitutions+' 个对象的字体发生替换，详见报告');
  if (report.fontVerification) details.push('Notability 文本字体审计：源字体 '+report.fontVerification.sourceFontNames.join('、')+
    '；原生文本 '+report.fontVerification.nativeTextObjects+' 个，PDF 底图保留 '+
    report.fontVerification.pdfBackgroundTextObjects+' 个；底图原因 '+(report.fontVerification.fallbackReasons.length
      ? report.fontVerification.fallbackReasons.map(item=>item.reason+' '+item.objects+' 个').join('、') : '无')+
    '。客户端字体替换数量未知，尚未实际验证');
  if (report.fontVerification?.companionPdfTextObjects) details.push(report.fontVerification.companionPdfTextObjects+
    ' 个文本对象随配套 PDF 保留，转换器未重新绘制文字，页内文字无法单独编辑');
  if (report.fontVerification?.renderedPdfTextObjects) details.push(report.fontVerification.renderedPdfTextObjects+
    ' 个文本对象由转换器重新绘制到 PDF 底图，字体和排版可能与源文件不同');
  if (report.fontVerification?.nativeTextWithUnverifiedFonts) details.push(report.fontVerification.nativeTextWithUnverifiedFonts+
    ' 个 Notability 文本框使用未验证字体，添加配套 PDF 可保留这些页的排版');
  if (report.fontVerification?.defaultFontObjects) details.push(report.fontVerification.defaultFontObjects+
    ' 个 Notability 文本框至少有一个文字区间使用默认字体，源文件未指定该字体');
  if (report.adjustedStrokeObjects) details.push(report.adjustedStrokeObjects+' 个笔迹对象的线宽被调整，调整前后宽度见报告');
  if (report.widthChangeOutput) details.push('线宽调整对象去向：原生 '+report.widthChangeOutput.nativeObjects+' 个，PDF 底图 '+
    report.widthChangeOutput.pdfBackgroundObjects+' 个，原生与底图混合 '+report.widthChangeOutput.partlyPdfBackgroundObjects+
    ' 个，无法分类 '+report.widthChangeOutput.unclassifiedObjects+' 个');
  if (report.minimumWidthStrokeObjects) {
    let count=0, before=Infinity, beforeMax=-Infinity, after=Infinity, afterMax=-Infinity;
    for (const change of minimumWidthStrokeChanges) {
      for (const [index,width] of change.before.entries()) {
        const encoded=change.after[index];
        if (!(width>0 && width<(change.minimumInputWidth??change.minimum)-1e-8) ||
            !(Math.abs(encoded-change.minimum)<1e-8)) continue;
        count++;
        before=Math.min(before,width);
        beforeMax=Math.max(beforeMax,width);
        after=Math.min(after,encoded);
        afterMax=Math.max(afterMax,encoded);
      }
    }
    const range=(min,max)=>{
      const lower=min.toFixed(3), upper=max.toFixed(3);
      return lower===upper ? lower : lower+'–'+upper;
    };
    if (count) details.push(report.minimumWidthStrokeObjects+' 个笔迹对象的 '+count+
      ' 个极细采样点由 '+range(before,beforeMax)+' pt 调至 '+range(after,afterMax)+' pt，详见报告');
  }
  if (report.minimumWidthShapeObjects) details.push(report.minimumWidthShapeObjects+' 个图形的轮廓应用了最小线宽，详见报告');
  if (report.pressureVariationFlattenedStrokeObjects) details.push(report.pressureVariationFlattenedStrokeObjects+
    ' 个笔迹对象因最小线宽限制丢失了粗细变化');
  if (equalizedMinimumWidths.length) details.push(equalizedMinimumWidths.length+
    ' 组笔迹原本的最大线宽不同，调整后最大线宽相同，详见报告');
  if (report.visibilityAdjustedStrokeObjects) details.push(report.visibilityAdjustedStrokeObjects+
    ' 个笔迹对象使用渐进细线补偿，采样点及调整前后线宽见报告');
  if (report.rendererCompensatedStrokeObjects) details.push(report.rendererCompensatedStrokeObjects+
    ' 个笔迹对象的写入线宽包含笔刷渲染补偿，实际显示线宽需在目标软件中测量');
  if (report.quantizedStrokeObjects) details.push(report.quantizedStrokeObjects+' 个笔迹对象有编码精度差异，详见报告');
  return {bytes:output.bytes??output,...(output.companionPdf ? {companionPdf:output.companionPdf} : {}),pages:state.pages,note:[...details,...warnings].join(' · '),report};
}

export function zipDownloads(results) {
  const parts = zipParts(results.map(({name, bytes}) => [name,bytes]));
  return new Blob(parts,{type:'application/zip'});
}
