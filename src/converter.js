import {exportHiNote} from './hinote-export.js';
import {importHiNote} from './hinote.js';
import {liftPdfObjects} from './pdf-objects.js';
import {unzip, zipParts} from './archive.js';
import {makePdf, readPdf, pageSize} from './pdf.js';
import {sheet, documentModel} from './model.js';
import {importFreeNotes, exportFreeNotes} from './freenotes.js';

import {importGoodNotes, exportGoodNotes} from './goodnotes.js';
import {importNotability, exportNotability} from './notability.js';

const adapters = {hinote: [importHiNote,exportHiNote], freenotes: [importFreeNotes, exportFreeNotes], goodnotes: [importGoodNotes, exportGoodNotes], note: [importNotability, exportNotability]};
export const formats = {pdf: 'PDF', goodnotes: 'Goodnotes', note: 'Notability', freenotes: '自由笔记'};
export const inputFormats = {...formats, hinote:'华为笔记'};
export const preferredTarget = {hinote:'goodnotes', pdf: 'goodnotes', goodnotes: 'note', note: 'goodnotes', freenotes: 'goodnotes'};
export function sourceKind(name) {
  const extension = name.split('.').pop().toLowerCase();
  return name.includes('.') && Object.hasOwn(inputFormats, extension) ? extension : null;
}
export function targets(kind) { return Object.keys(inputFormats).filter(target => target !== kind); }

export async function convert(file, target, options) {
  const source = sourceKind(file.name);
  if (!source || !targets(source).includes(target)) throw Error('暂不支持此转换方向');
  if (!file.size) throw Error('文件为空，请选择有内容的文件');
  const name = file.name.slice(0, -(source.length + 1));
  let model;
  if (source === 'pdf') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdf = await readPdf(bytes);
    model = documentModel(name, pdf.getPages().map((page, index) => sheet(pageSize(page), {pdf,index})), bytes);
    if(options?.editablePdf) await liftPdfObjects(model,pdf);
  } else {
    model = await adapters[source][0](await unzip(file), name);
  }
  const output = target === 'pdf' ? await makePdf(model) : await adapters[target][1](model, target === 'hinote' ? options : target === 'goodnotes' || (target === 'freenotes' && source === 'goodnotes') ? options : target==='note' ? {editableText:source==='pdf'?!!options?.editablePdf:options?.editableText===true,includeRecordings:['freenotes','hinote'].includes(source) && options?.includeRecordings===true} : undefined);
  const ink = model.pages.reduce((sum, page) => sum + page.annotations.filter(item=>item.kind==='stroke').length, 0);
  const editableInk = ink - (output.imageTapes ?? 0);
  const native = output.nativeStrokes ?? ink;
  const summary = target === 'pdf'
    ? (ink ? '笔迹已绘制到 PDF 页面' : '已生成 PDF 页面')
    : (source==='pdf' && (output.nativeText||output.nativeImages) && !ink ? 'PDF 分层导入' : ink ? native + ' 条写入原生笔迹层' + (editableInk > native ? '，' + (editableInk - native) + ' 条合入 PDF 底图' : '')
      : output.customGrid ? '页面使用独立方格纸模板' : '页面以 PDF 底图导入');
  const textCount = model.pages.reduce((sum, page) => sum + page.annotations.filter(item => item.kind === 'text').length, 0);
  const editableText = textCount - (output.imageGlyphs ?? 0);
  const nativeText = output.nativeText ?? 0;
  const counts = {image:0, shape:0};
  for (const page of model.pages) {
    for (const item of page.annotations) {
      if (Object.hasOwn(counts, item.kind)) counts[item.kind]++;
    }
  }
  const details = [summary];
  if (nativeText) details.push(nativeText + ' 个文本框写入原生文字层');
  if (editableText > nativeText) details.push((editableText - nativeText) + ' 个文本框已绘制到页面，字体与排版可能有差异');
  const nativeImages = output.nativeImages ?? 0;
  if (nativeImages) details.push(nativeImages + ' 张图片写入原生对象层');
  if (counts.image > nativeImages) details.push((counts.image - nativeImages) + ' 张图片合入页面');
  const flattenedShapes = output.flattenedShapes ?? counts.shape;
  if (flattenedShapes) details.push(flattenedShapes + ' 个图形合入页面');
  const omittedRecordings = (model.recordings?.length ?? 0) - (output.nativeRecordings ?? 0);
  if (omittedRecordings > 0) details.push(omittedRecordings + ' 段录音未随笔记导出');
  return {bytes:output.bytes ?? output, pages:model.pages.length, note:[...details, ...(model.warnings ?? []), ...(output.warnings ?? [])].join(' · ')};
}

export function outputName(name, target, used) {
  const base = (name.slice(0,name.lastIndexOf('.')).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'') || '笔记');
  let output = base + '.' + target;
  for (let n=2; used.has(output.toLowerCase()); n++) output = base + ' (' + n + ').' + target;
  used.add(output.toLowerCase());
  return output;
}
export function zipDownloads(results) {
  const parts = zipParts(results.map(({name, bytes}) => [name,bytes]));
  return new Blob(parts,{type:'application/zip'});
}
