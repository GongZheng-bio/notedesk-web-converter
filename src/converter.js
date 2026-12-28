import {exportHiNote} from './hinote-export.js';
import {importHiNote} from './hinote.js';
import {liftPdfObjects} from './pdf-objects.js';
import {unzip, zipParts} from './archive.js';
import {foldPdfAnnotationAppearances, isBlankPdfContent, makePdfWithLinkReport, readPdf, pageSize, sameBytes, samePdfPage} from './pdf.js';
import {sheet, documentModel, objectFailure} from './model.js';
import {importFreeNotes, exportFreeNotes} from './freenotes.js';

import {importGoodNotes, exportGoodNotes} from './goodnotes.js';
import {importNotability, exportNotability} from './notability.js';
import {importMarginNote, exportMarginNote} from './marginnote.js';
import {importStarNote} from './starnote.js';
import {exportStarNote} from './starnote-export.js';
import {identifyNoteArchive,shouldInspectNote} from './note-kind.js';
import {sourceKind, targets, supportsNoteAudio} from './formats.js';

const adapters = {hinote: [importHiNote,exportHiNote], freenotes: [importFreeNotes, exportFreeNotes], goodnotes: [importGoodNotes, exportGoodNotes], note: [importNotability, exportNotability], marginpkg: [importMarginNote, exportMarginNote], starnote: [importStarNote, exportStarNote]};
export {formats, inputFormats, preferredTarget, sourceKind, targets, outputName} from './formats.js';

async function readExportedModel(bytes,target,name) {
  if (target==='pdf') {
    const pdf=await readPdf(bytes);
    return documentModel(name,pdf.getPages().map((page,index)=>sheet(pageSize(page),{pdf,index})));
  }
  const identifiedNote=target==='note'||target==='starnote' ? await identifyNoteArchive(bytes) : null;
  const archive=await unzip(bytes);
  if (target==='note') {
    if (identifiedNote!=='note') throw Error('导出文件重新识别为 '+(identifiedNote??'未知格式'));
  } else if (target==='starnote') {
    if (identifiedNote!=='starnote') throw Error('导出文件重新识别为 '+(identifiedNote??'未知格式'));
  }
  if (target==='starnote') return importStarNote(archive,name,{collectObjectFailures:true});
  return target==='marginpkg'
    ? adapters[target][0](archive,name,{linkedPdf:true})
    : adapters[target][0](archive,name);
}

function verifyPdfBackgroundMappings(model,restored,backgrounds,readbackMappings) {
  const originalPdfVerifiedPages=[];
  const objectIssues=[];
  const comparedResources=new Map();
  for (const {page,resource,resourcePage,method} of backgrounds ?? []) {
    const sourcePage=model.pageOrder[page-1];
    const source=model.pages[sourcePage-1]?.paper;
    const mapping=readbackMappings.get(page);
    const actual=restored.pages[page-1]?.paper;
    let reason;
    if (!mapping || mapping.resource!==resource || mapping.resourcePage!==resourcePage) {
      reason='导出回读的 PDF 底图资源或页码与导出计划不一致';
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
    if (reason) objectIssues.push({page,sourcePage,type:'PDF 底图',reason});
    else if (method==='original-bytes') originalPdfVerifiedPages.push(page);
  }
  if (objectIssues.length) throw Object.assign(Error(objectIssues[0].reason),{objectIssues});
  return originalPdfVerifiedPages;
}

async function verifyExportReadback(bytes,target,name,model,objectEncoding,pdfBackgrounds) {
  const restored=await readExportedModel(bytes,target,name);
  const pages=restored.pages.map(page=>page.size);
  const expected=(model.pageOrder??model.pages.map((_,index)=>index+1)).map(page=>model.pages[page-1].size);
  if (pages.length!==expected.length) throw Error('导出回读页数不一致，预期 '+expected.length+' 页，实际 '+pages.length+' 页');
  const mismatches=[];
  for (let index=0;index<expected.length;index++) {
    if (expected[index].some((value,axis)=>Math.abs(value-pages[index][axis])>0.02)) {
      mismatches.push({page:index+1,expected:expected[index],actual:pages[index]});
    }
  }
  if (mismatches.length) throw Object.assign(Error('导出回读页面尺寸不一致'),{pageMismatches:mismatches});
  const backgroundPages=[];
  const missingBackgrounds=[];
  const generatedBackgroundPages=new Set(pdfBackgrounds?.map(entry=>entry.page));
  for (const trace of objectEncoding??[]) {
    if (trace.method==='pdf-background' || trace.method==='pdf-layer') generatedBackgroundPages.add(trace.page);
  }
  const verifiedPdfBackgroundPages=new Map();
  // A standalone PDF has no separate background reference to verify.
  for (const [index,page] of (target==='pdf'?[]:restored.pages).entries()) {
    const sourcePage=model.pageOrder?.[index]??index+1;
    const expectedBackground=Boolean(model.pages[sourcePage-1].paper?.pdf || generatedBackgroundPages.has(index+1));
    const paper=page.paper;
    if (paper?.pdf && Number.isInteger(paper.index) && paper.index>=0 && paper.index<paper.pdf.getPageCount()) {
      if (expectedBackground) {
        backgroundPages.push(index+1);
        verifiedPdfBackgroundPages.set(index+1,{page:index+1,sourcePage,resource:paper.resource??null,resourcePage:paper.index+1});
      }
    } else if (expectedBackground) {
      missingBackgrounds.push({page:index+1,sourcePage,type:'PDF 底图',reason:'导出回读缺少有效的 PDF 底图页引用'});
    }
  }
  if (missingBackgrounds.length) throw Object.assign(Error('导出回读缺少 PDF 底图'),{objectIssues:missingBackgrounds});
  const originalPdfVerifiedPages=verifyPdfBackgroundMappings(model,restored,pdfBackgrounds,verifiedPdfBackgroundPages);
  const trackedStrokes=objectEncoding?.flatMap(trace=>trace.targetObjects
    .filter(item=>item.kind==='stroke' && item.targetObjectId)
    .map(item=>({page:item.page,type:'笔迹',sourceObjectId:trace.sourceObjectId,
      targetObjectId:item.targetObjectId,modelObject:trace.modelObject??trace.object,direct:trace.targetObjects.length===1})))??[];
  const strokesByPage=trackedStrokes.length ? restored.pages.map(page=>new Map(page.annotations
    .filter(item=>item.points?.length)
    .map(item=>[item.targetObjectId??item.sourceId,item]))) : [];
  const objectIssues=[];
  const strokeComparison={comparedRecords:0,comparedPoints:0,uncomparedRecords:0,
    maxPositionDeltaPt:null,maxWidthDeltaPt:null,maxPositionSample:null,maxWidthSample:null,
    attributeDifferences:[]};
  for (const {direct, ...record} of trackedStrokes) {
    const actual=strokesByPage[record.page-1]?.get(record.targetObjectId);
    if (!actual) {
      objectIssues.push({...record,reason:'未在导出笔记的对应页回读到此笔迹'});
      continue;
    }
    const sourcePage=model.pageOrder?.[record.page-1]??record.page;
    const original=model.pages[sourcePage-1]?.annotations[record.modelObject-1];
    if (!direct || actual.kind!=='stroke' || original?.kind!=='stroke' || original.line!=='solid' ||
        original.points?.length!==actual.points.length) {
      strokeComparison.uncomparedRecords++;
      continue;
    }
    strokeComparison.comparedRecords++;
    strokeComparison.comparedPoints+=actual.points.length;
    const sourceAttributes={color:original.color??'#000000',opacity:original.opacity??1,blend:!!original.blend,
      brush:original.brush??'standard-ink',line:original.line??'solid'};
    const targetAttributes={color:actual.color??'#000000',opacity:actual.opacity??1,blend:!!actual.blend,
      brush:actual.brush??'standard-ink',line:actual.line??'solid'};
    for (const key of Object.keys(sourceAttributes)) {
      if (sourceAttributes[key]!==targetAttributes[key]) strokeComparison.attributeDifferences.push({
        page:record.page,sourcePage,sourceObjectId:record.sourceObjectId,targetObjectId:record.targetObjectId,
        property:key,before:sourceAttributes[key],after:targetAttributes[key],
      });
    }
    for (const [i,[x,y]] of actual.points.entries()) {
      const [sourceX,sourceY]=original.points[i];
      const width=actual.width*(actual.widthFactors?.[i]??1);
      const sourceWidth=original.width*(original.widthFactors?.[i]??1);
      const positionDelta=Math.hypot(x-sourceX,y-sourceY);
      const widthDelta=Math.abs(width-sourceWidth);
      if (strokeComparison.maxPositionDeltaPt===null || positionDelta>strokeComparison.maxPositionDeltaPt) {
        strokeComparison.maxPositionDeltaPt=positionDelta;
        strokeComparison.maxPositionSample={...record,sourcePage,sample:i+1,before:[sourceX,sourceY],after:[x,y]};
      }
      if (strokeComparison.maxWidthDeltaPt===null || widthDelta>strokeComparison.maxWidthDeltaPt) {
        strokeComparison.maxWidthDeltaPt=widthDelta;
        strokeComparison.maxWidthSample={...record,sourcePage,sample:i+1,before:sourceWidth,after:width};
      }
    }
  }
  if (objectIssues.length) throw Object.assign(Error('导出回读缺少 '+objectIssues.length+' 条笔迹记录'),{objectIssues});
  const readbackObjectKinds={stroke:0,text:0,image:0,shape:0};
  for (const page of restored.pages) for (const item of page.annotations) {
    if (Object.hasOwn(readbackObjectKinds,item.kind)) readbackObjectKinds[item.kind]++;
  }
  return {status:'passed',format:target,pages:pages.length,pageSizes:pages,matchedStrokeRecords:trackedStrokes.length,
    ...(backgroundPages.length ? {pdfBackgroundReferencePages:backgroundPages} : {}),
    ...(verifiedPdfBackgroundPages.size ? {pdfBackgroundMappings:[...verifiedPdfBackgroundPages.values()]} : {}),
    ...(originalPdfVerifiedPages.length ? {originalPdfVerifiedPages} : {}),
    ...(trackedStrokes.length ? {strokeComparison} : {}),
    modelObjects:restored.pages.reduce((count,page)=>count+page.annotations.length,0),
    readbackObjectKinds,
    readbackRecordings:restored.recordings?.length??0};
}

export async function convert(file, target, options) {
  const state={source:sourceKind(file.name),target};
  try { return await runConversion(file,target,options,state); }
  catch (error) {
    const {appearancePages,...failureState}=state;
    const exportIssues=error.objectIssues??(error.objectIssue?[error.objectIssue]:[]);
    error.report={version:1,status:'failed',...failureState,pages:state.pages??error.pageCount??null,visualPreservation:'failed',
      editing:{select:'not-tested',erase:'not-tested',move:'not-tested',continueEditing:'not-tested',reopenAfterEdit:'not-tested'},
      failureObjects:[...(appearancePages??[]).flatMap(page=>page.objects),...exportIssues],pageMismatches:error.pageMismatches??[],error:error.message,
      readbackVerification:state.readbackVerification==='failed'
        ? {status:'failed',pageMismatches:error.pageMismatches??[],objectIssues:exportIssues}
        : 'not-run',
      appVerification:'not-tested'};
    throw error;
  }
}

async function preserveStarNotePages(model, file, issues) {
  const pdf=await readPdf(new Uint8Array(await file.arrayBuffer()));
  const type='StarNote 外观 PDF';
  if (pdf.getPageCount()!==model.pages.length) throw objectFailure(null,type,'PDF 页数与原笔记不一致');
  const byPage=new Map();
  for (const issue of issues) {
    if (!byPage.has(issue.page)) byPage.set(issue.page,[]);
    byPage.get(issue.page).push(issue);
  }
  const replacements=[];
  for (const [index,page] of model.pages.entries()) {
    const reference=pdf.getPage(index), number=index+1;
    if (pageSize(reference).some((size,axis)=>Math.abs(size-page.size[axis])>0.5)) {
      throw objectFailure(number,type,'页面尺寸或方向与原笔记不一致');
    }
    const objects=byPage.get(number);
    if (!objects) continue;
    try {
      if (page.paper && await samePdfPage(page.paper,pdf,index)) throw Error('提供的 PDF 对应页与原底图相同');
      const blank=isBlankPdfContent(reference);
      const foldedAnnotationCount=foldPdfAnnotationAppearances(reference,undefined,{preserveLinks:true});
      if (blank && !foldedAnnotationCount) throw Error('提供的 PDF 对应页没有绘制内容');
      replacements.push({page:number,objects,foldedAnnotations:foldedAnnotationCount>0,
        foldedAnnotationCount,flattenedObjects:page.annotations.length+objects.length});
    } catch (error) { throw objectFailure(number,type,error.message); }
  }
  for (const [index,page] of model.pages.entries()) {
    if (byPage.has(index+1)) {
      model.pages[index]={...sheet(page.size,{pdf,index}),...(page.paper ? {linkSource:page.paper} : {})};
    } else {
      page.linkSource={pdf,index};
    }
  }
  model.originalPdf=null;
  model.appearancePages=replacements;
}

async function runConversion(file,target,options,state) {
  let source=state.source;
  if (!file.size) throw Error('文件为空，请选择有内容的文件');
  if (await shouldInspectNote(file, source)) source=await identifyNoteArchive(file);
  state.source=source;
  if (!source || !targets(source).includes(target)) throw Error('暂不支持此转换方向');
  const dot = file.name.lastIndexOf('.');
  const name = dot > 0 ? file.name.slice(0,dot) : file.name;
  let model;
  if (source === 'pdf') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdf = await readPdf(bytes);
    model = documentModel(name, pdf.getPages().map((page, index) => sheet(pageSize(page), {pdf,index,originalBytes:bytes})), bytes);
    if (target==='starnote') {
      model.warnings=[options?.editablePdf ? 'StarNote 暂不提取 PDF 对象，已保留完整 PDF 底图' : '已保留完整 PDF 底图'];
    } else if (options?.editablePdf) {
      await liftPdfObjects(model,pdf,options);
    }
  } else {
    const archive=await unzip(file);
    if (source==='freenotes' && options?.appearancePdf) {
      const appearanceBytes=new Uint8Array(await options.appearancePdf.arrayBuffer());
      const appearancePdf=await readPdf(appearanceBytes);
      model=await importFreeNotes(archive,name,{appearancePdf,appearanceBytes});
    } else {
      model = source==='starnote' ? await importStarNote(archive,name,{collectObjectFailures:true}) : source==='marginpkg' ? await importMarginNote(archive, name, {linkedPdf:true,editable:['freenotes','note','goodnotes'].includes(target)}) : await adapters[source][0](archive, name);
    }
  }
  model.sourceFormat ??= source;
  state.pages=model.pages.length;
  if (model.appearancePages?.length) state.appearancePages=model.appearancePages;
  if (model.sourceObjects) {
    state.sourceObjects=model.sourceObjects;
    const unresolved=model.sourceObjects.filter(item=>item.status==='unrecognized' || item.status==='failed');
    state.unidentifiedObjects=unresolved.filter(item=>item.status==='unrecognized').length;
    if (unresolved.length) {
      const issues=unresolved.map(item=>({page:item.page,type:'StarNote 对象 '+item.sourceType,
        sourceObjectId:item.sourceId,reason:item.reason}));
      if (source==='starnote' && options?.appearancePdf && issues.every(issue=>model.pages[issue.page-1])) {
        try { await preserveStarNotePages(model,options.appearancePdf,issues); }
        catch (error) {
          error.objectIssues=[...issues,...(error.objectIssue ? [error.objectIssue] : [])];
          throw error;
        }
        state.appearancePages=model.appearancePages;
        for (const item of unresolved) item.representation='companion-pdf-page';
        const pages=model.appearancePages.map(page=>page.page).join('、');
        model.warnings.push('第 '+pages+' 页改用提供的 StarNote 整页 PDF，页内对象不可单独编辑，尚未逐对象核对外观');
      } else {
        const first=issues[0];
        const error=objectFailure(first.page,first.type,first.reason);
        error.objectIssues=issues;
        throw error;
      }
    }
  }
  let exportOptions;
  if(target==='note') {
    const editablePdf=source==='pdf' && !!options?.editablePdf;
    exportOptions={editablePdf,
      editableText:source==='pdf' ? editablePdf : source==='marginpkg' ||
        (source==='starnote' ? options?.editableText!==false : options?.editableText===true),
      nativeTape:source==='starnote' && options?.nativeTape===true,
      includeRecordings:supportsNoteAudio(source) && options?.includeRecordings===true};
  } else if(target==='freenotes' && supportsNoteAudio(source,target)) {
    exportOptions={...(source==='starnote' ? options : {}),includeRecordings:options?.includeRecordings===true};
  } else if(target==='marginpkg') exportOptions={title:name};
  else if(['hinote','starnote','goodnotes'].includes(target) ||
    (target==='freenotes' && ['goodnotes','starnote'].includes(source))) exportOptions=options;
  const output=target==='pdf' ? await makePdfWithLinkReport(model) : await adapters[target][1](model,exportOptions);
  const modelObjects={stroke:0,text:0,image:0,shape:0};
  let total=0;
  for (const page of model.pages) for (const item of page.annotations) {
    if (Object.hasOwn(modelObjects,item.kind)) modelObjects[item.kind]++;
    total++;
  }
  const native={stroke:output.nativeStrokes??0,text:output.nativeText??0,
    image:output.nativeImages??0,shape:output.nativeShapes??0,
    ...(output.nativeTags ? {tag:output.nativeTags} : {}),
    ...(target==='starnote' && output.nativeTapes ? {tape:output.nativeTapes} : {})};
  const nativeTotal=Object.values(native).reduce((sum,n)=>sum+n,0);
  const appearancePages=output.appearancePages??model.appearancePages;
  const appearanceObjects=appearancePages?.reduce((n,page)=>n+page.flattenedObjects,0)??0;
  const appearanceCounts=new Map(appearancePages?.map(({page,flattenedObjects})=>[page,flattenedObjects]));
  const pdfBackgrounds=output.pdfBackgrounds?.map(entry=>({...entry,
    flattenedObjects:entry.flattenedObjects+(appearanceCounts.get(entry.page)??0)}));
  const parsedRecordings=model.recordings?.length??0;
  const rasterizedSvgObjects=model.sourceObjects?.filter(item=>item.representation==='rasterized-svg').length??0;
  const exportedRecordings=output.nativeRecordings??0;
  const omittedSourceRecordings=model.omittedRecordings ??
    (model.sourceObjects??[]).filter(item=>item.kind==='recording' && item.status==='omitted');
  const omittedRecordings=parsedRecordings-exportedRecordings+omittedSourceRecordings.length;
  const warnings=[...(model.warnings??[]),...(output.warnings??[])];
  if (output.appearancePages?.length) warnings.push('第 '+output.appearancePages.map(item=>item.page).join('、')+' 页因胶带外观改用提供的整页 PDF，页内对象不可单独编辑，未验证 PDF 中的胶带遮盖状态');
  for (const entry of model.pdfInkFallbacks??[]) warnings.push('第 '+entry.page+' 页 · '+entry.paths+' 条：'+entry.reason);
  if (omittedRecordings) warnings.push(omittedRecordings+' 段录音未随笔记导出');
  if (model.omittedAttachments?.length) warnings.push(model.omittedAttachments.length+' 项附件未随笔记导出');
  const widthChanges=output.widthChanges??[];
  const countWidthObjects=changes=>new Set(changes.map(({page,object})=>page+'/'+object)).size;
  const widthQuantization=output.widthQuantization??[];
  const brushChanges=output.brushChanges??[];
  const backgroundTrace=(page,sourcePage)=>model.pages[sourcePage-1].annotations.map((item,object)=>({
    page,sourcePage,modelObject:object+1,sourceObjectId:item.sourceId,
    modelKind:item.kind,targetObjects:[],method:'pdf-background',appVerification:'not-tested',
  }));
  let objectEncoding=target==='pdf' ? model.pageOrder.flatMap((sourcePage,index)=>backgroundTrace(index+1,sourcePage))
    : output.objectEncoding??null;
  if (output.appearancePages?.length && objectEncoding) {
    const replacedPages=new Set(output.appearancePages.map(({page})=>page));
    objectEncoding=objectEncoding.filter(item=>!replacedPages.has(item.page));
    const replaced=output.appearancePages.flatMap(({page})=>backgroundTrace(page,model.pageOrder[page-1]));
    objectEncoding=[...objectEncoding,...replaced].sort((a,b)=>a.page-b.page || a.modelObject-b.modelObject);
  }
  state.readbackVerification='failed';
  const readback=await verifyExportReadback(output.bytes??output,target,name,model,objectEncoding,pdfBackgrounds);
  delete state.readbackVerification;
  const encodedObjects=objectEncoding?.reduce((n,item)=>n+item.targetObjects.length,0)??null;
  const tracedPdfObjects=objectEncoding?.filter(item=>item.method==='pdf-background'||item.method==='pdf-layer').length;
  const flattened=tracedPdfObjects===undefined
    ? (target==='pdf'?total+appearanceObjects:output.flattenedObjects==null?null:output.flattenedObjects+appearanceObjects)
    : tracedPdfObjects+(output.appearancePages?.length?0:appearanceObjects);
  const report={version:1,status:'exported',...state,
    modelObjects:{...modelObjects,total},nativeObjects:{...native,total:nativeTotal},
    ...(output.nativeCards===undefined?{}:{nativeCards:output.nativeCards}),
    objectEncoding,encodedObjects,pdfBackgroundObjects:flattened,
    ...(appearancePages ? {appearancePages} : {}),
    ...(output.pdfLinkTargetPagesAdded?.length ? {pdfLinkTargetPagesAdded:output.pdfLinkTargetPagesAdded} : {}),
    ...(model.pdfInkFallbacks?.length ? {pdfInkFallbacks:model.pdfInkFallbacks} : {}),
    pdfLayerObjects:flattened,
    approximateObjects:output.approximateObjects??null,
    unidentifiedObjects:state.unidentifiedObjects??null,failureObjects:[],widthUnit:'page-pt',widthChanges,widthQuantization,
    adjustedStrokeObjects:countWidthObjects(widthChanges),
    ...(target==='freenotes'?{
      minimumWidthStrokeObjects:countWidthObjects(widthChanges.filter(change=>change.minimumAppliedPoints>0)),
      rendererCompensatedStrokeObjects:countWidthObjects(widthChanges.filter(change=>change.rendererCompensation)),
    }:{}),
    quantizedStrokeObjects:new Set(widthQuantization.map(({page,object})=>page+'/'+object)).size,
    brushChanges,brushMappingObjects:output.brushChanges?new Set(brushChanges.map(({page,object})=>page+'/'+object)).size:null,
    fontSubstitutions:output.fontSubstitutions??null,omittedRecordings,
    ...(rasterizedSvgObjects ? {rasterizedSvgObjects} : {}),
    recordingCounts:{parsed:parsedRecordings,exported:exportedRecordings,omittedAtImport:omittedSourceRecordings.length},
    ...(output.recordingEncoding?{recordingEncoding:output.recordingEncoding}:{}),
    omittedSourceRecordings:omittedSourceRecordings.map(({page,sourceId,reason})=>({page,sourceObjectId:sourceId,reason})),
    ...(model.omittedAttachments ? {omittedAttachments:model.omittedAttachments} : {}),
    ...(output.omittedLinks===undefined?{}:{omittedLinks:output.omittedLinks,omittedPageLinks:output.omittedPageLinks}),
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
  const details=[
    '转换模型对象 '+total+' 个（笔迹 '+modelObjects.stroke+'、文本 '+modelObjects.text+'、图片 '+modelObjects.image+'、图形 '+modelObjects.shape+'）',
    (encodedObjects===null?'原生对象 '+nativeTotal+' 个':'原生对象写入 '+encodedObjects+' 条记录（含拆分）')+(flattened>0?'，合入 PDF 底图 '+flattened+' 个':''),
    (state.unidentifiedObjects===undefined?'未识别对象未全面统计':'未识别对象 '+state.unidentifiedObjects+' 个')+'。视觉效果及选择、擦除和编辑能力未完成实际软件验证',
    '输出已重新解析并核对 '+readback.pages+' 页的页面尺寸，回读模型对象 '+readback.modelObjects+' 个',
  ];
  if (readback.readbackObjectKinds) details.push('回读对象分类：笔迹 '+readback.readbackObjectKinds.stroke+'、文本 '+readback.readbackObjectKinds.text+'、图片 '+readback.readbackObjectKinds.image+'、图形 '+readback.readbackObjectKinds.shape);
  if (readback.readbackRecordings) details.push('回读录音 '+readback.readbackRecordings+' 段');
  if (rasterizedSvgObjects) details.push(rasterizedSvgObjects+' 个 StarNote SVG 对象已按位图保留，路径无法单独编辑，详见报告');
  if (readback.matchedStrokeRecords) details.push('按页核对 '+readback.matchedStrokeRecords+' 条笔迹记录');
  if (readback.pdfBackgroundReferencePages) details.push('回读确认 '+readback.pdfBackgroundReferencePages.length+' 页有有效的 PDF 底图引用');
  const comparison=readback.strokeComparison;
  if (comparison?.comparedPoints) {
    const formatDelta=value=>value>0 && value<0.000001?'<0.000001':String(Number(value.toFixed(6)));
    details.push('与源笔迹逐点对照 '+comparison.comparedRecords+' 条、'+comparison.comparedPoints+' 个采样点，最大坐标偏差 '+
      formatDelta(comparison.maxPositionDeltaPt)+' pt，最大线宽差 '+formatDelta(comparison.maxWidthDeltaPt)+' pt（含线宽补偿）');
  }
  if (comparison?.uncomparedRecords) details.push(comparison.uncomparedRecords+' 条已回读的笔迹未逐点对照');
  if (output.nativeCards) details.push(output.nativeCards+' 个文本对象另写入 MarginNote 卡片，页面文字保留在 PDF 底图中');
  if (output.pdfBackgroundPages>0) details.push(output.pdfBackgroundPages+' 页带有导出的 PDF 底图');
  if (output.pdfBackgrounds?.length) {
    const original=output.pdfBackgrounds.filter(page=>page.method==='original-bytes').length;
    const rebuilt=output.pdfBackgrounds.length-original;
    if (original) details.push(original+' 页复用原始 PDF 字节');
    if (rebuilt) details.push(rebuilt+' 页使用重建的 PDF 底图');
  }
  if (output.flattenedShapes) details.push(output.flattenedShapes+' 个图形合入页面');
  if (report.approximateObjects) details.push(report.approximateObjects+' 个对象采用近似转换');
  if (report.brushMappingObjects) details.push(report.brushMappingObjects+' 个对象的笔刷发生映射，详见报告');
  if (report.fontSubstitutions) details.push(report.fontSubstitutions+' 个对象的字体发生替换，详见报告');
  if (report.adjustedStrokeObjects) details.push(report.adjustedStrokeObjects+' 个笔迹对象的线宽被调整，调整前后宽度见报告');
  if (report.minimumWidthStrokeObjects) {
    const samples=widthChanges.filter(change=>change.minimumAppliedPoints>0)
      .flatMap(change=>change.before.flatMap((before,index)=>before<change.minimum-1e-8 &&
        Math.abs(change.after[index]-change.minimum)<1e-8 ? [{before,after:change.after[index]}] : []));
    if(samples.length) {
      const before=Math.min(...samples.map(sample=>sample.before));
      const after=Math.min(...samples.map(sample=>sample.after));
      details.push(report.minimumWidthStrokeObjects+' 个笔迹对象的 '+samples.length+
        ' 个极细采样点由 '+before.toFixed(3)+' pt 调至 '+after.toFixed(3)+' pt，详见报告');
    }
  }
  if (report.rendererCompensatedStrokeObjects) details.push(report.rendererCompensatedStrokeObjects+' 个笔迹对象使用渲染补偿线宽，详见报告');
  if (report.quantizedStrokeObjects) details.push(report.quantizedStrokeObjects+' 个笔迹对象有编码精度差异，详见报告');
  return {bytes:output.bytes??output,pages:state.pages,note:[...details,...warnings].join(' · '),report};
}

export function zipDownloads(results) {
  const parts = zipParts(results.map(({name, bytes}) => [name,bytes]));
  return new Blob(parts,{type:'application/zip'});
}
