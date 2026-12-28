export const formats = {pdf: 'PDF', goodnotes: 'Goodnotes', note: 'Notability', freenotes: '自由笔记', marginpkg: 'MarginNote（实验）', hinote:'华为笔记（实验）', starnote:'StarNote（实验）'};
export const inputFormats = {...formats, onenote:'OneNote（实验）'};
export const preferredTarget = {onenote:'goodnotes', hinote:'goodnotes', pdf: 'goodnotes', goodnotes: 'note', note: 'goodnotes', freenotes: 'goodnotes', marginpkg:'goodnotes',starnote:'goodnotes'};
export function defaultTarget(kind, selectedTarget) {
  if (!kind) return '';
  const target = selectedTarget ?? preferredTarget[kind];
  return targets(kind).includes(target) ? target : '';
}
export function sourceKind(name) {
  const extension = name.split('.').pop().toLowerCase();
  return name.includes('.') && extension==='one' ? 'onenote' : name.includes('.') && extension!=='note' && Object.hasOwn(formats, extension) ? extension : null;
}
export function targets(kind) { return Object.keys(formats).filter(target => target !== kind); }

export function outputName(name, target, used) {
  const dot = name.lastIndexOf('.');
  const base = ((dot > 0 ? name.slice(0,dot) : name).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'') || '笔记');
  const extension = target === 'starnote' ? 'note' : target;
  const label = target === 'starnote' ? 'StarNote' : target === 'note' ? 'Notability' : null;
  const stem = label ? `${base}-${label}` : base;
  let output = stem + '.' + extension;
  for (let n=2; used.has(output.toLowerCase()); n++) output = stem + ' (' + n + ').' + extension;
  used.add(output.toLowerCase());
  return output;
}
