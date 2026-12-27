import {exportHiNote} from './hinote-export.js';
import {importHiNote} from './hinote.js';
import {liftPdfObjects} from './pdf-objects.js';
import {unzip, zipParts} from './archive.js';
import {makePdf, readPdf, pageSize} from './pdf.js';
import {sheet, documentModel, objectFailure} from './model.js';
import {importFreeNotes, exportFreeNotes} from './freenotes.js';

import {importGoodNotes, exportGoodNotes} from './goodnotes.js';
import {importNotability, exportNotability} from './notability.js';
import {importMarginNote, exportMarginNote} from './marginnote.js';
import {importStarNote} from './starnote.js';
import {exportStarNote} from './starnote-export.js';
import {identifyNoteArchive,shouldInspectNote} from './note-kind.js';
import {sourceKind, targets} from './formats.js';

const adapters = {hinote: [importHiNote,exportHiNote], freenotes: [importFreeNotes, exportFreeNotes], goodnotes: [importGoodNotes, exportGoodNotes], note: [importNotability, exportNotability], marginpkg: [importMarginNote, exportMarginNote], starnote: [importStarNote, exportStarNote]};
export {formats, inputFormats, preferredTarget, sourceKind, targets, outputName} from './formats.js';

export async function convert(file, target, options) {
  const state={source:sourceKind(file.name),target};
  try { return await runConversion(file,target,options,state); }
  catch (error) {
    error.report={version:1,status:'failed',...state,visualPreservation:'failed',
      failureObjects:error.objectIssues??(error.objectIssue?[error.objectIssue]:[]),error:error.message, appVerification:'not-tested'};
    throw error;
  }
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
    model = documentModel(name, pdf.getPages().map((page, index) => sheet(pageSize(page), {pdf,index})), bytes);
    if(options?.editablePdf) await liftPdfObjects(model,pdf,options);
  } else {
    const archive=await unzip(file);
    model = source==='starnote' ? await importStarNote(archive,name) : source==='marginpkg' ? await importMarginNote(archive, name, {linkedPdf:true,editable:['freenotes','note','goodnotes'].includes(target)}) : await adapters[source][0](archive, name);
  }
  state.pages=model.pages.length;
  if (model.sourceObjects) {
    state.sourceObjects=model.sourceObjects;
    const unresolved=model.sourceObjects.filter(item=>item.kind==='visual' && item.status==='unrecognized');
    state.unidentifiedObjects=unresolved.length;
    if (unresolved.length) {
      const issues=unresolved.map(item=>({page:item.page,type:'StarNote 对象 '+item.sourceType,
        sourceObjectId:item.sourceId,reason:item.reason}));
      const first=issues[0];
      const error=objectFailure(first.page,first.type,first.reason);
      error.objectIssues=issues;
      throw error;
    }
  }
  const output = target === 'pdf' ? await makePdf(model) : await adapters[target][1](model, target === 'marginpkg' ? {title:name} : target === 'hinote' ? options : target === 'goodnotes' || (target === 'freenotes' && ['goodnotes','starnote'].includes(source)) ? options : target==='note' ? {editablePdf:source==='pdf'&&!!options?.editablePdf,editableText:source==='pdf'?!!options?.editablePdf:(source==='marginpkg'||(source==='starnote'?options?.editableText!==false:options?.editableText===true)),nativeTape:source==='starnote' && options?.nativeTape===true,includeRecordings:['freenotes','hinote','starnote'].includes(source) && options?.includeRecordings===true} : undefined);
  const modelObjects={stroke:0,text:0,image:0,shape:0};
  let total=0;
  for (const page of model.pages) for (const item of page.annotations) {
    if (Object.hasOwn(modelObjects,item.kind)) modelObjects[item.kind]++;
    total++;
  }
  const native={stroke:output.nativeStrokes??0,text:output.nativeText??0,
    image:output.nativeImages??0,shape:output.nativeShapes??0};
  const nativeTotal=Object.values(native).reduce((sum,n)=>sum+n,0);
  const flattened=target==='pdf'?total:output.flattenedObjects??null;
  const omittedRecordings=(model.recordings?.length??0)-(output.nativeRecordings??0);
  const warnings=[...(model.warnings??[]),...(output.warnings??[])];
  if (omittedRecordings) warnings.push(omittedRecordings+' 段录音未随笔记导出');
  const widthChanges=output.widthChanges??[];
  const brushChanges=output.brushChanges??[];
  const objectEncoding=output.objectEncoding??null;
  const encodedObjects=objectEncoding?.reduce((n,item)=>n+item.targetObjects.length,0)??null;
  const report={version:1,status:'exported',...state,
    modelObjects:{...modelObjects,total},nativeObjects:{...native,total:nativeTotal},
    objectEncoding,encodedObjects,
    pdfLayerObjects:flattened,approximateObjects:output.approximateObjects??null,
    unidentifiedObjects:state.unidentifiedObjects??null,failureObjects:[],widthUnit:'page-pt',widthChanges,
    adjustedStrokeObjects:new Set(widthChanges.map(({page,object})=>page+'/'+object)).size,
    brushChanges,brushMappingObjects:output.brushChanges?new Set(brushChanges.map(({page,object})=>page+'/'+object)).size:null,
    fontSubstitutions:output.fontSubstitutions??null,omittedRecordings,
    pagesWithPdfBackground:model.pages.filter(page=>page.paper).length,
    visualPreservation:'not-compared',appVerification:'not-tested',
    editing:{select:'not-tested',erase:'not-tested',move:'not-tested',continueEditing:'not-tested'}, warnings};
  const details=[
    '转换模型对象 '+total+' 个（笔迹 '+modelObjects.stroke+'、文本 '+modelObjects.text+'、图片 '+modelObjects.image+'、图形 '+modelObjects.shape+'）',
    (encodedObjects===null?'原生对象 '+nativeTotal+' 个':'原生对象写入 '+encodedObjects+' 条记录（含拆分）')+(flattened===null?'':'，合入 PDF 底图 '+flattened+' 个'),
    (state.unidentifiedObjects===undefined?'未识别对象未全面统计':'未识别对象 '+state.unidentifiedObjects+' 个')+'。视觉效果及选择、擦除和编辑能力未完成实际软件验证',
  ];
  if (output.flattenedShapes) details.push(output.flattenedShapes+' 个图形合入页面');
  if (report.adjustedStrokeObjects) details.push(report.adjustedStrokeObjects+' 个笔迹对象的编码线宽有变化，详见报告');
  return {bytes:output.bytes??output,pages:state.pages,note:[...details,...warnings].join(' · '),report};
}

export function zipDownloads(results) {
  const parts = zipParts(results.map(({name, bytes}) => [name,bytes]));
  return new Blob(parts,{type:'application/zip'});
}
