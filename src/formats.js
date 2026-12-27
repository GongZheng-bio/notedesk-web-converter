export const formats = {pdf: 'PDF', goodnotes: 'Goodnotes', note: 'Notability', freenotes: '自由笔记', marginpkg: 'MarginNote（实验）', hinote:'华为笔记（实验）'};
export const inputFormats = {...formats, starnote:'StarNote'};
export const preferredTarget = {hinote:'goodnotes', pdf: 'goodnotes', goodnotes: 'note', note: 'goodnotes', freenotes: 'goodnotes', marginpkg:'goodnotes'};
export function sourceKind(name) {
  const extension = name.split('.').pop().toLowerCase();
  return name.includes('.') && extension!=='note' && Object.hasOwn(inputFormats, extension) ? extension : null;
}
export function targets(kind) { return Object.keys(inputFormats).filter(target => target !== kind && target !== 'starnote'); }

export function outputName(name, target, used) {
  const dot = name.lastIndexOf('.');
  const base = ((dot > 0 ? name.slice(0,dot) : name).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'') || '笔记');
  let output = base + '.' + target;
  for (let n=2; used.has(output.toLowerCase()); n++) output = base + ' (' + n + ').' + target;
  used.add(output.toLowerCase());
  return output;
}
