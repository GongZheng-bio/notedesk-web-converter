import {wellnoteStatus} from './wellnote.js';
import {unpackGoodNotesBackup} from './goodnotes-backup.js';
import {identifyNoteArchive,shouldInspectNote} from './note-kind.js';
import {english} from './language.js';
import {inputFormats as formats, inputExtensions, supportsNoteAudio, supportsPdfObjectExtraction, defaultTarget, sourceKind, targets, outputName, supportMatrix, roundTripMatrix, directionReadbackEvidence} from './formats.js';

const $ = id => document.getElementById(id);
const input = $('file-input'), drop = $('dropzone'), items = $('items');
const oneNoteTemplate = $('onenote-template');
const targetOptions = {experimentalOneNote:true};
const appearanceFiles = $('appearance-files');
const nativeTape = $('native-tape');
const noteAudio = $('note-audio');
const preservePdfText=$('preserve-pdf-text');
const editableHiNote=$('editable-hinote');
const editablePdf=$('editable-pdf');
const noteText = $('note-text');
const supportsNativeTextOption = row => row.target==='note' && !['pdf','onenote'].includes(row.kind) ||
  row.target==='freenotes' && row.kind==='starnote';
const vectorShapes = $('vector-shapes');
const compressPhotos = $('compress-photos');
const targetButtons = [...$('targets').querySelectorAll('[data-format]')];
const queue = [];
const errors = [];
let active = null;
let batchBusy = false;
let pendingImports = 0;
let importQueue = Promise.resolve();
let generation = 0;
let selectedTarget = null;

const element = (tag, text, className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
};
const completed = () => queue.filter(row => row.result);
const release = row => {
  if (row.result) URL.revokeObjectURL(row.result.url);
  if (row.result?.companionPdf) URL.revokeObjectURL(row.result.companionPdf.url);
  if (row.reportUrl) URL.revokeObjectURL(row.reportUrl);
  for (let index=errors.length-1; index>=0; index--) if (errors[index].row===row) errors.splice(index,1);
  row.result = null;
  row.reportUrl = null;
  row.reportFile = null;
};
function attachReport(row,report) {
  if (row.reportUrl) URL.revokeObjectURL(row.reportUrl);
  const name = row.result?.name ?? row.file.name.replace(/[\/:*?"<>|]/g,'_')+'.'+row.target;
  const blob = new Blob([JSON.stringify(report,null,2)],{type:'application/json'});
  row.reportFile = {name:name + '.report.json', blob};
  row.reportUrl = URL.createObjectURL(blob);
  row.reportLink.href = row.reportUrl;
  row.reportLink.download = row.reportFile.name;
}
let en = new URL(location.href).searchParams.get('lang') === 'en';
let lastStatus = '';
const localized = value => en ? english(value) : value;
function renderSupportMatrix() {
  const table=$('support-matrix-table');
  const head=document.createElement('thead');
  const header=head.insertRow();
  const headers=en ? ['Source','Target','Sample readback','Target-app status'] : ['来源格式','目标格式','样本回读','客户端状态'];
  for (const value of headers) {
    const cell=element('th',value);
    cell.scope='col';
    header.append(cell);
  }
  const body=document.createElement('tbody');
  const names=new Map(targetButtons.map(button=>[button.dataset.format,button.lastElementChild.textContent]));
  const evidenceLabels={
    'sample-readback-passed':en ? 'Sample passed' : '样本通过',
    'sample-companion-pdf-passed':en ? 'Sample passed with companion PDF' : '样本添加配套 PDF 后通过',
    'sample-annotated-pdf-passed':en ? 'Sample passed with annotated PDF' : '样本添加批注 PDF 后通过',
  };
  for (const item of [...supportMatrix,...roundTripMatrix]) {
    const row=body.insertRow();
    row.insertCell().textContent=names.get(item.source);
    row.insertCell().textContent=names.get(item.target)+(item.source===item.target ? (en ? ' · Round trip' : ' · 同格式往返') : '');
    row.insertCell().textContent=evidenceLabels[directionReadbackEvidence(item.source,item.target)] ??
      (en ? 'No result listed' : '暂无记录');
    row.insertCell().textContent=localized(item.label)+(item.visualOnly ? (en ? ' · Visual output' : ' · 视觉输出') : '');
  }
  table.replaceChildren(head,body);
}
const showStatus = message => { lastStatus = message; $('status').textContent = localized(message); };
const labels = [...document.querySelectorAll('[data-en]')].map(node => ({
  text:node.firstChild, zh:node.firstChild.data, en:node.dataset.en
}));
const aria = [...document.querySelectorAll('[data-en-label]')].map(node => ({node, zh:node.getAttribute('aria-label')}));
function labelRow(row) {
  row.select.setAttribute('aria-label', en ? 'Output format for ' + row.file.name : row.file.name + ' 的目标格式');
  for (const option of row.select.options) {
      option.text = option.value ? (en && option.value==='onenote' ? 'OneNote (experimental)' : en && option.value==='hinote' ? 'Huawei Notes (beta)' : en && option.value==='freenotes' ? 'FreeNotes' : en && option.value==='marginpkg' ? 'MarginNote (experimental)' : en && option.value==='starnote' ? 'StarNote (experimental)' : en && option.value==='note' ? 'Notability' : formats[option.value])
      : row.kind ? (en ? 'Skip' : '无需转换') : (en ? 'Unavailable' : '无可用目标');
  }
  row.remove.textContent = en ? 'Remove' : '移除';
  row.reportLink.textContent = en ? 'Report' : '报告';
  row.download.textContent = en ? 'Download' : '下载';
  row.companionLink.textContent = en ? 'Linking PDF' : '配套 PDF';
  if (row.appearanceLabel) row.appearanceLabel.textContent = row.kind==='goodnotes'
    ? (en ? 'Optional PDF from the same Goodnotes notebook. Export all pages in order with annotations, and confirm the PDF shows tape in the cover or reveal state you want to keep.'
      : '可选：同一本 Goodnotes 笔记导出的 PDF。请按原页序导出全部页面及批注，并确认 PDF 中的胶带处于需要保留的遮盖或揭开状态。')
    : row.kind==='note'
    ? (en ? 'Export all pages and annotations from the same Notability notebook in their original order. Add this PDF if the converter cannot restore the source appearance. For typed body text, the PDF must contain extractable text. Objects kept in the PDF cannot be edited individually.'
      : '请从同一本 Notability 笔记按原页序导出全部页面及批注。转换器无法还原原始外观时，请添加这份 PDF。含有正文的 PDF 需保留可提取的文字。留在 PDF 中的对象不可单独编辑。')
    : row.kind==='starnote'
    ? (en ? 'Optional PDF exported from this StarNote notebook with all objects visible and all pages in order'
      : '可选：同一本 StarNote 笔记导出的 PDF，须包含全部对象的外观，并保持原页序') + (['freenotes','note'].includes(row.target) ? (en
        ? '. With native text boxes off, pages containing text use the companion PDF. Objects kept in the PDF cannot be edited individually.'
        : '。关闭原生文本框时，含文字的页面使用配套 PDF。留在底图中的对象无法单独编辑。') : '') + (['freenotes','note','goodnotes'].includes(row.target) ? (en
        ? ' Pages with fixed-layout text or recognized handwriting also use the companion PDF.'
        : '。含固定排版文字或手写识别字形的页面也使用配套 PDF。') : '') + (row.target==='note' ? (en
        ? ' Pages with unverified fonts also use the companion PDF when native text boxes are enabled. Matching ballpoint strokes may remain separately editable.'
        : '。开启原生文本框时，含未验证字体的页面也使用配套 PDF。通过外观核对的圆珠笔迹可以保留为独立对象。') : '')
    : row.kind==='freenotes' && row.target==='note'
    ? (en ? 'PDF exported from the same FreeNotes notebook, with all pages in order and text, ink, highlights and tape visible. Add it when the notebook uses fixed line heights or fonts that Notability may not render. Text kept in the PDF cannot be edited as a Notability text box.'
      : '请按原页序从同一本自由笔记导出 PDF，保留全部页面的文字、笔迹、荧光笔和胶带。使用固定行高或 Notability 可能无法显示的字体时，请添加这份 PDF 保留排版。留在 PDF 中的文字无法作为 Notability 文本框编辑。')
    : row.kind==='marginpkg'
    ? (en ? 'If the backup contains source markings the converter cannot restore, add the annotated PDF from the same MarginNote study set. Include every original document page with its annotations in document order. Affected pages use the PDF appearance and their markings cannot be edited individually.'
      : '如果备份含有无法直接恢复的原文标记，请添加同一 MarginNote 学习集导出的批注 PDF，按原文档顺序包含全部原文页面及批注。受影响页面使用 PDF 外观，标记无法单独编辑。')
    : en
    ? 'Optional PDF from the same FreeNotes notebook. Export all pages in order with page backgrounds, annotations, and tape enabled.'
    : '可选：同一本自由笔记导出的 PDF。请按原页序导出全部页面，并开启包含页面背景、包含注解和保留胶带。';
  if (row.preserveAllPdfLabel) row.preserveAllPdfLabel.textContent = en
    ? 'Preserve all pages from the PDF. Page objects cannot be edited individually.'
    : '使用配套 PDF 保留整本外观，页内对象不可单独编辑。';
  if (row.erasureLabel) row.erasureLabel.textContent = en
    ? 'Recover partially erased ink (experimental). Cut edges are approximate. Pages that need the companion PDF retain its appearance.'
    : '恢复局部擦除笔迹（实验）。擦除边缘为近似结果，需要配套 PDF 的页面会保留 PDF 外观。';
  row.status.textContent = localized(row.message);
}
function renderLanguage() {
  document.documentElement.lang = en ? 'en' : 'zh-CN';
  $('language').textContent = en ? '简体中文' : 'English';
  $('language').lang = en ? 'zh-CN' : 'en';
  for (const label of labels) label.text.data = en ? label.en : label.zh;
  for (const {node, zh} of aria) node.setAttribute('aria-label', en ? node.dataset.enLabel : zh);
  queue.forEach(labelRow);
  renderSupportMatrix();
  showStatus(lastStatus);
  renderErrors();
}
$('language').addEventListener('click', () => {
  en = !en;
  renderLanguage();
  const url = new URL(location.href);
  if (en) url.searchParams.set('lang', 'en');
  else url.searchParams.delete('lang');
  history.replaceState(history.state, '', url);
});

input.accept = inputExtensions.map(extension => '.' + extension).join(',');
for (const button of targetButtons) {
  button.addEventListener('click', () => chooseDestination(button.dataset.format));
}

function chooseDestination(target) {
  selectedTarget = target;
  for (const button of targetButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.format === target));
  }
  for (const row of queue) {
    if (row.kind) setRowTarget(row, defaultTarget(row.kind, target,targetOptions));
  }
  showStatus('');
  updateActions();
}

// A mixed queue uses each source's default until the user chooses a batch override.
let hiNoteOverride;
editableHiNote.addEventListener('change',()=>{hiNoteOverride=editableHiNote.checked;});
oneNoteTemplate.addEventListener('change',()=>{
  for (const row of queue.filter(row=>row.target==='onenote')) {
    release(row);
    updateRow(row,formats[row.kind]+' · 待转换');
  }
  updateActions();
});
function updateActions() {
  $('queue').hidden = queue.length === 0;
  $('starnote-export-hint').hidden = !queue.some(row => row.target === 'starnote');
  const needsOneNoteTemplate=queue.some(row=>row.target==='onenote' && !row.result);
  $('onenote-option').hidden=!queue.some(row=>row.target==='onenote');
  oneNoteTemplate.disabled=batchBusy;
  $('convert').disabled = batchBusy || pendingImports > 0 || (needsOneNoteTemplate && !oneNoteTemplate.files.length) ||
    !queue.some(row => row.target && !row.result);
  $('cancel').hidden = !batchBusy;
  $('download-all').hidden = completed().length < 2;
  $('download-all').disabled = batchBusy || pendingImports > 0;
  input.disabled = batchBusy;
  $('tape-option').hidden=!queue.some(row=>['goodnotes','note','freenotes'].includes(row.target) && row.kind==='starnote');
  $('audio-option').hidden=!queue.some(row=>supportsNoteAudio(row.kind,row.target));
  $('pdf-option').hidden=!queue.some(row=>supportsPdfObjectExtraction(row.kind,row.target));
  $('pdf-layout-option').hidden=$('pdf-option').hidden || !editablePdf.checked;
  const huaweiRows=queue.filter(row=>row.target==='hinote');
  $('hinote-option').hidden=!huaweiRows.length;
  if(!queue.length) hiNoteOverride=undefined;
  const oneCount=huaweiRows.filter(row=>row.kind==='onenote').length;
  editableHiNote.indeterminate=hiNoteOverride===undefined && oneCount>0 && oneCount<huaweiRows.length;
  editableHiNote.checked=hiNoteOverride ?? (oneCount>0 && oneCount===huaweiRows.length);
  editableHiNote.disabled=preservePdfText.disabled=editablePdf.disabled=nativeTape.disabled=noteAudio.disabled=noteText.disabled=vectorShapes.disabled=batchBusy;
  $('note-option').hidden=!queue.some(supportsNativeTextOption);
  $('vector-option').hidden = !queue.some(row=>row.kind==='goodnotes' && row.target==='freenotes');
  $('photo-option').hidden = !queue.some(row => row.target === 'goodnotes');
  $('appearance-option').hidden = !queue.some(row => row.kind==='freenotes' && row.target==='goodnotes');
  appearanceFiles.disabled = $('clear-appearance').disabled = batchBusy;
  $('clear-appearance').hidden = !appearanceFiles.files.length;
  compressPhotos.disabled = batchBusy;
  for (const button of targetButtons) button.disabled = batchBusy;
  for (const row of queue) {
    row.select.disabled = batchBusy || !row.kind;
    row.remove.disabled = batchBusy;
    if (row.appearancePdf) row.appearancePdf.disabled = batchBusy;
    if (row.preserveAllPdfPages) row.preserveAllPdfPages.disabled = batchBusy || !row.appearancePdf.files.length;
    if (row.recoverErasedInk) row.recoverErasedInk.disabled = batchBusy ||
      Boolean(row.appearancePdf.files.length && row.preserveAllPdfPages?.checked);
  }
}
function renderErrors() {
  const count = errors.length;
  $('help').setAttribute('aria-label', count ? (en ? 'View conversion errors: ' + count : '查看 ' + count + ' 条转换错误') : (en ? 'Help' : '查看说明'));
  $('details').replaceChildren(...errors.map(({name, message}) => {
    const item = element('li', '');
    item.append(element('strong', name), document.createTextNode(localized(message)));
    return item;
  }));
}
function updateRow(row, message) {
  row.message = message;
  row.status.textContent = localized(message);
  row.download.hidden = !row.result;
  const companion = row.result?.companionPdf;
  row.companionLink.hidden = !companion;
  if (companion) {
    row.companionLink.href = companion.url;
    row.companionLink.download = companion.name;
  } else row.companionLink.removeAttribute('href');
  row.reportLink.hidden = !row.reportUrl;
  if (row.result) {
    row.download.href = row.result.url;
    row.download.download = row.result.name;
  } else row.download.removeAttribute('href');
}
function setRowTarget(row, target) {
  if (row.target === target) return;
  release(row);
  renderErrors();
  row.target = row.select.value = target;
  labelRow(row);
  updateRow(row, target ? formats[row.kind] + ' · 待转换' : '已是目标格式');
}
function append(files) {
  if (batchBusy || !files.length) return;
  const incoming = Array.from(files);
  pendingImports++;
  updateActions();
  showStatus('正在读取文件…');
  importQueue = importQueue.then(async () => {
    let truncated = false;
    for (const file of incoming) {
      const available = 100 - queue.length;
      if (!available) {
        truncated = true;
        break;
      }
      if (!/\.zip$/i.test(file.name)) {
        await appendFile(file);
        continue;
      }
      let backup;
      try { backup = await unpackGoodNotesBackup(file, available); }
      catch (error) {
        await appendFile(file, error.message);
        continue;
      }
      for (const notebook of backup.files) await appendFile(notebook);
      truncated ||= backup.truncated;
    }
    showStatus(truncated ? '每批最多添加 100 个文件。' : '');
  }).catch(error => showStatus(error.message)).finally(() => {
    pendingImports--;
    updateActions();
  });
}
async function appendFile(file, recognitionError='') {
  let kind=sourceKind(file.name);
  const notice = file.name.toLowerCase().endsWith('.wellnote') ? await wellnoteStatus(file) : '';
  if (!notice && await shouldInspectNote(file, kind)) {
    try {kind=await identifyNoteArchive(file);}
    catch (error) {kind=null; recognitionError=error.message;}
  }
  const candidates=kind?targets(kind,targetOptions):[];
  const node = element('li', '', 'file-row');
  const details = element('div', '', 'file-meta');
  const name = element('strong', file.name);
  name.title = file.name;
  const status = element('span', '');
  details.append(name, status);
  const select = element('select', '');
  const outputCandidates = candidates;
  select.replaceChildren(new Option(kind ? '无需转换' : '无可用目标', ''), ...outputCandidates.map(key => new Option(formats[key], key)));
  select.options[0].disabled = Boolean(kind);
  const remove = element('button', '移除');
  remove.type = 'button';
  const reportLink = element('a', '报告', 'download');
  const download = element('a', '下载', 'download');
  select.value = defaultTarget(kind, selectedTarget,targetOptions);
  const companionLink = element('a', '配套 PDF', 'download');
  const row = {file, kind, select, remove, download, companionLink, reportLink, status, target:select.value, result:null};
  if (['freenotes','goodnotes','starnote','note','marginpkg'].includes(kind)) {
    const label=element('label','');
    row.appearanceInput=label;
    row.appearanceLabel=element('small','');
    row.appearancePdf=element('input','');
    row.appearancePdf.type='file';
    row.appearancePdf.accept='.pdf,application/pdf';
    label.append(row.appearanceLabel,row.appearancePdf);
    details.append(label);
    if (kind==='freenotes') {
      const appearanceMode=element('label','');
      row.preserveAllPdfPages=element('input','');
      row.preserveAllPdfPages.type='checkbox';
      row.preserveAllPdfLabel=element('small','');
      appearanceMode.append(row.preserveAllPdfPages,row.preserveAllPdfLabel);
      details.append(appearanceMode);
      const recovery=element('label','');
      row.recoverErasedInk=element('input','');
      row.recoverErasedInk.type='checkbox';
      row.erasureLabel=element('small','');
      recovery.append(row.recoverErasedInk,row.erasureLabel);
      details.append(recovery);
    }
    const resetConversion=()=>{
      release(row);
      updateRow(row,formats[row.kind]+' · 待转换');
      renderErrors();
      updateActions();
    };
    row.appearancePdf.addEventListener('change',resetConversion);
    row.recoverErasedInk?.addEventListener('change',resetConversion);
    row.preserveAllPdfPages?.addEventListener('change',resetConversion);
  }
  labelRow(row);
  queue.push(row);
  select.addEventListener('change', () => { setRowTarget(row, select.value); updateActions(); });
  remove.addEventListener('click', () => {
    release(row);
    queue.splice(queue.indexOf(row), 1);
    node.remove();
    renderErrors();
    updateActions();
    showStatus('');
  });
  node.append(details, select, download, companionLink, reportLink, remove);
  items.append(node);
  updateRow(row, notice || recognitionError || (kind ? (row.target ? formats[kind] + ' · 待转换' : '已是目标格式') : '格式暂不支持'));
}
function workerTask(payload) {
  const worker = new Worker(new URL('./worker.js?v=11', import.meta.url), {type:'module'});
  return new Promise((resolve, reject) => {
    const finish = (action, value) => {
      worker.terminate();
      if (active?.worker === worker) active = null;
      action(value);
    };
    active = {worker, cancel:() => finish(reject, new DOMException('转换已取消', 'AbortError'))};
    worker.onmessage = ({data}) => data.error ? finish(reject, Object.assign(Error(data.error),{report:data.report})) : finish(resolve, data);
    worker.onerror = () => finish(reject, Error('本地转换模块无法启动'));
    worker.onmessageerror = () => finish(reject, Error('无法读取转换结果'));
    try { worker.postMessage(payload); } catch (error) { finish(reject, error); }
  });
}
function stop() {
  generation++;
  active?.cancel();
  batchBusy = false;
  updateActions();
  showStatus('已取消。已完成的文件仍可下载。');
}
input.addEventListener('change', () => { append(input.files); input.value = ''; });
$('clear-appearance').addEventListener('click', () => { appearanceFiles.value=''; appearanceFiles.dispatchEvent(new Event('change')); });
for (const option of [editableHiNote,editablePdf,preservePdfText,compressPhotos,appearanceFiles,vectorShapes,noteText,noteAudio,nativeTape]) option.addEventListener('change', () => {
  for (const row of queue.filter(row => row.result || errors.some(error => error.row===row))) {
    if (option===editableHiNote ? row.target!=='hinote' : option===editablePdf || option===preservePdfText ? !supportsPdfObjectExtraction(row.kind,row.target) : option===nativeTape ? row.kind!=='starnote' || !['note','goodnotes','freenotes'].includes(row.target) : option===noteAudio ? !supportsNoteAudio(row.kind,row.target) : option===noteText ? !supportsNativeTextOption(row) : option===vectorShapes ? row.kind!=='goodnotes' || row.target!=='freenotes' : row.target !== 'goodnotes' || (option===appearanceFiles && row.kind!=='freenotes')) continue;
    release(row);
    updateRow(row, formats[row.kind] + ' · 待转换');
  }
  showStatus('');
  renderErrors();
  updateActions();
});
for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, event => { event.preventDefault(); drop.classList.add('drag'); });
for (const type of ['dragleave', 'drop']) drop.addEventListener(type, event => { event.preventDefault(); drop.classList.remove('drag'); });
drop.addEventListener('drop', event => append(event.dataTransfer.files));
$('convert').addEventListener('click', async () => {
  const pending = queue.filter(row => row.target && !row.result), run = ++generation;
  const used = new Set(completed().map(row => row.result.name.toLowerCase()));
  let success = 0;
  errors.length = 0;
  renderErrors();
  batchBusy = true;
  updateActions();
  for (const [index, row] of pending.entries()) {
    showStatus('正在处理 ' + (index + 1) + ' / ' + pending.length);
    updateRow(row, '转换中…');
    try {
      const oneNoteOptions=row.target==='onenote'
        ? {...targetOptions,oneNoteTemplate:oneNoteTemplate.files[0]} : {};
      const result = await workerTask({file:row.file, target:row.target, options:{...oneNoteOptions,appearancePdf:row.appearanceInput && !row.appearanceInput.hidden ? row.appearancePdf.files[0] : undefined,preserveAllPdfPages:row.preserveAllPdfPages?.checked===true && Boolean(row.appearancePdf.files.length),recoverErasedInk:row.recoverErasedInk?.checked===true,editableHiNote:hiNoteOverride,editablePdf:editablePdf.checked,preservePdfText:preservePdfText.checked,editableText:noteText.checked,nativeTape:nativeTape.checked,includeRecordings:noteAudio.checked,vectorShapes:vectorShapes.checked,compressPhotos:compressPhotos.checked,appearanceFiles:row.kind==='freenotes' && row.target==='goodnotes' ? [...appearanceFiles.files] : []}});
      if (run !== generation) return;
      const name = outputName(row.file.name, row.target, used);
      const mime=row.target==='pdf' ? 'application/pdf' : row.target==='onenote' ? 'application/onenote' : 'application/zip';
      const blob = new Blob([result.bytes], {type:mime});
      row.result = {name, url:URL.createObjectURL(blob), blob};
      if (result.companionPdf) {
        const pdf = new Blob([result.companionPdf], {type:'application/pdf'});
        row.result.companionPdf = {name:name.replace(/\.marginpkg$/i,'.pdf'), blob:pdf, url:URL.createObjectURL(pdf)};
      }
      attachReport(row,result.report);
      const direction=result.report.directionStatus?.label ?? '目标软件视觉及编辑实测：未进行';
      updateRow(row, result.pages + ' 页 · ' + result.note + ' · ' + direction);
      success++;
    } catch (error) {
      if (run !== generation) return;
      if (error.report) attachReport(row,error.report);
      const issues=error.report?.failureObjects??error.objectIssues??[];
      const locations=[...new Set(issues.map(issue=>issue.page).filter(Number.isInteger))];
      const issueSummary=issues.length
        ? (en ? ' · ' + issues.length + ' affected objects' + (locations.length ? ' on page(s) '+locations.join(', ') : '') + '; see Report'
          : ' · '+issues.length+' 个对象无法安全保留'+(locations.length?'，涉及第 '+locations.join('、')+' 页':'')+'，详见报告')
        : '';
      const message=error.message+issueSummary;
      updateRow(row, (en ? 'Conversion failed · ' : '转换失败 · ') + message);
      errors.push({row,name:row.file.name, message});
    }
  }
  batchBusy = false;
  updateActions();
  showStatus('本批完成 ' + success + ' 个，失败 ' + (pending.length - success) + ' 个。');
  renderErrors();
});
$('cancel').addEventListener('click', () => {
  for (const row of queue) if (row.message === '转换中…') updateRow(row, '已取消，可重试');
  stop();
});
$('download-all').addEventListener('click', async () => {
  const run = ++generation;
  batchBusy = true;
  updateActions();
  showStatus('正在打包…');
  try {
    const results = completed().flatMap(({result, reportFile}) => [
      {name:result.name, blob:result.blob},
      ...(result.companionPdf ? [{name:'companion-pdfs/'+result.companionPdf.name, blob:result.companionPdf.blob}] : []),
      {name:`reports/${reportFile.name}`, blob:reportFile.blob},
    ]);
    const {zip} = await workerTask({results});
    if (run !== generation) return;
    const url = URL.createObjectURL(zip), link = element('a', '');
    link.href = url;
    link.download = en ? 'Converted notes.zip' : '笔记转换结果.zip';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    showStatus('已打包 ' + results.length + ' 个文件。');
  } catch (error) { if (run === generation) showStatus(error.message); }
  finally { if (run === generation) { batchBusy = false; updateActions(); } }
});
const help = $('help-dialog');
$('help').addEventListener('click', () => help.showModal());
$('close-help').addEventListener('click', () => help.close());
help.addEventListener('click', event => { if (event.target === help) help.close(); });
updateActions();
renderLanguage();
