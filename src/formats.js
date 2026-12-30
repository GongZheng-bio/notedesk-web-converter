export const formats = {pdf: 'PDF', goodnotes: 'Goodnotes', note: 'Notability', freenotes: '自由笔记', marginpkg: 'MarginNote（实验）', hinote:'华为笔记（实验）', starnote:'StarNote（实验）'};
export const experimentalFormats = {onenote:'OneNote（实验）'};
export const inputFormats = {...formats, ...experimentalFormats};
export const inputExtensions = [...Object.keys(formats),'one','onepkg','wellnote','zip'];
const directionStatusCodes = Object.freeze({
  implementedUnverified: 'implemented-unverified',
  experimentalUnverified: 'experimental-unverified',
});
export const directionStatusLabels = Object.freeze({
  [directionStatusCodes.implementedUnverified]: '已实现，未完成实际软件验证',
  [directionStatusCodes.experimentalUnverified]: '实验性实现，未完成实际软件验证',
});
export function directionStatus(source,target,options) {
  const roundTrip=source===target && options?.roundTrip===true && Object.hasOwn(formats,source);
  if (!Object.hasOwn(inputFormats,source) || (!roundTrip && !targets(source,options).includes(target))) return null;
  const experimental=source==='onenote' || target==='onenote' ||
    ['hinote','marginpkg','starnote'].includes(source) || ['hinote','marginpkg','starnote'].includes(target);
  const code=experimental ? directionStatusCodes.experimentalUnverified : directionStatusCodes.implementedUnverified;
  return Object.freeze({code,label:directionStatusLabels[code],visualOnly:target==='pdf'});
}
export const supportMatrix = Object.freeze(Object.keys(formats).flatMap(source =>
  targets(source).map(target => Object.freeze({
    source,target,...directionStatus(source,target),
  }))));
// Scoped to converter readback of local native samples. The companion PDF
// cases required handwriting or tape appearance missing from the source archive.
export function directionReadbackEvidence(source,target) {
  if (!Object.hasOwn(formats,source) || !Object.hasOwn(formats,target)) return null;
  if (source==='marginpkg') return 'sample-annotated-pdf-passed';
  if (source!==target && ['freenotes','goodnotes'].includes(source)) return 'sample-companion-pdf-passed';
  return 'sample-readback-passed';
}
export const roundTripMatrix=Object.freeze(Object.keys(formats).map(format=>Object.freeze({
  source:format,target:format,...directionStatus(format,format,{roundTrip:true}),
})));
export const supportsPdfObjectExtraction = (kind,target) => kind==='pdf'
  ? Boolean(target && target!=='starnote')
  : kind==='marginpkg' && ['goodnotes','freenotes','note'].includes(target);
export const supportsNoteAudio = (kind,target='note') => target==='note'
  ? ['freenotes','hinote','starnote','onenote'].includes(kind)
  : target==='freenotes' && ['note','hinote','starnote','onenote'].includes(kind);
export const preferredTarget = {onenote:'goodnotes', hinote:'goodnotes', pdf: 'goodnotes', goodnotes: 'note', note: 'goodnotes', freenotes: 'goodnotes', marginpkg:'goodnotes',starnote:'goodnotes'};
export function defaultTarget(kind, selectedTarget, options) {
  if (!kind) return '';
  const target = selectedTarget ?? preferredTarget[kind];
  return targets(kind,options).includes(target) ? target : '';
}
export function sourceKind(name) {
  const extension = name.split('.').pop().toLowerCase();
  return name.includes('.') && ['one','onepkg'].includes(extension) ? 'onenote' : name.includes('.') && extension!=='note' && Object.hasOwn(formats, extension) ? extension : null;
}
export function targets(kind,{experimentalOneNote=false}={}) {
  return Object.keys(experimentalOneNote ? inputFormats : formats).filter(target => target !== kind);
}

export const formatCapabilities = Object.freeze({
  onenote: Object.freeze({import:true,export:false,nativeRoundTrip:false,editableModel:true,experimental:true,
    nativeTextAppend:true,nativeInkAppend:true,nativeImages:false,nativeDelete:false,
    nativePageCreation:false,packageWrite:false,clientVerified:false,experimentalSectionExport:true}),
});

export function outputName(name, target, used) {
  const dot = name.lastIndexOf('.');
  const base = ((dot > 0 ? name.slice(0,dot) : name).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'') || '笔记');
  const extension = target === 'starnote' ? 'note' : target === 'onenote' ? 'one' : target;
  const label = target === 'starnote' ? 'StarNote' : target === 'note' ? 'Notability' : target === 'onenote' ? 'OneNote' : null;
  const stem = label ? `${base}-${label}` : base;
  let output = stem + '.' + extension;
  for (let n=2; used.has(output.toLowerCase()); n++) output = stem + ' (' + n + ').' + extension;
  used.add(output.toLowerCase());
  return output;
}
