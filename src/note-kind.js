import {jsonValue, unzip} from './archive.js';
import {readPlist, UID} from './plist.js';
import {Wire} from './wire.js';

const starIndex = path => path.endsWith('/note/pb/note_info');
const starPayload = path => /^[^/]+\.note$/i.test(path);
const sessionPath = path => !path.startsWith('__MACOSX/') && /(^|\/)session\.plist$/i.test(path);

// Resolve the latest virtual page revision before looking up its resource.
function virtualPageIndex(files,root) {
  const index=new Map();
  const prefix=root+'virtual/page/pb/';
  for (const [path,bytes] of files) {
    if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/')) continue;
    for (const raw of new Wire(bytes).all(1)) {
      const row=new Wire(raw);
      const id=row.text(1);
      if (id && (!index.has(id) || row.num(3)>=index.get(id).num(3))) index.set(id,row);
    }
  }
  return index;
}

function dimension(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function virtualSize(row) {
  if (!row || row.num(5)) return;
  for (const key of [6,7,8]) {
    const rect = JSON.parse(row.text(key) || 'null');
    if (!rect) continue;
    const {left=0,top=0,right,bottom} = rect;
    if (![left,top,right,bottom].every(Number.isFinite)) continue;
    const width = dimension(right-left), height = dimension(bottom-top);
    if (width && height) return {width,height};
  }
}

export function readStarPageIndex(bytes, virtualPages = new Map()) {
  const info = new Wire(bytes).sub(1);
  let ids = JSON.parse(info.text(20) || '{}')?.pageNameList;
  const metadata = JSON.parse(info.text(12) || '{}')?.pageInfoMap ?? {};
  // Never infer order from ZIP or map iteration, or reintroduce deleted pages.
  if (ids == null || (Array.isArray(ids) && !ids.length)) {
    const active = [...virtualPages.values()].filter(row => !row.num(5));
    const ranks = active.map(row => row.num(4,NaN));
    if (!ranks.every(Number.isFinite) || new Set(ranks).size !== active.length) throw Error('StarNote 无法确定页序');
    ids = active.sort((a,b) => a.num(4)-b.num(4)).map(row => row.text(1));
  }
  if (!Array.isArray(ids) || !ids.length || ids.length > 3000 || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string' && id)) throw Error('StarNote 页序无效');
  // StarNote can leave deleted pages in pageNameList after removing their dimensions.
  ids = ids.filter(id => virtualPages.get(id)?.num(5) !== 1);
  if (!ids.length) throw Error('StarNote 没有有效页面');
  const sizes = Object.create(null);
  for (const [i,id] of ids.entries()) {
    const width = dimension(metadata[id]?.width), height = dimension(metadata[id]?.height);
    sizes[id] = width && height ? {width,height} : virtualSize(virtualPages.get(id));
    if (!sizes[id]) throw Error('StarNote 第 '+(i+1)+' 页尺寸无效');
  }
  return {ids,sizes};
}

export function starPages(files, root) {
  const virtualPages = virtualPageIndex(files,root);
  return {...readStarPageIndex(files.get(root+'note/pb/note_info'),virtualPages),virtualPages};
}

export function readNotabilitySession(bytes) {
  const archive = readPlist(bytes, {lazyObjects:true});
  const objects = archive.$objects;
  const ref = archive.$top?.$0 ?? archive.$top?.root;
  if (!['NSKeyedArchiver','GLKeyedArchiver'].includes(archive.$archiver) ||
      !(ref instanceof UID) || ref.index <= 0 || !(ref.index < objects?.length)) {
    throw Error('Notability 会话档案无效');
  }
  const session = Array.isArray(objects) ? objects[ref.index] : objects.get(ref.index);
  if (!session?.richText) throw Error('Notability 会话缺少笔记内容');
  return archive;
}

export async function identifyNoteArchive(file) {
  const names = await unzip(file, {namesOnly:true});
  const sessions = names.filter(sessionPath);
  const indexes = names.filter(starIndex);
  const payloads = names.includes('extraInfo') ? names.filter(starPayload) : [];
  if (sessions.length && (indexes.length || payloads.length)) throw Error('无法区分混合的 .note 档案');
  if (sessions.length > 1) throw Error('Notability 会话文件重复');
  if (sessions.length === 1) {
    const [path] = sessions;
    const files = await unzip(file, {select: name => name === path});
    readNotabilitySession(files.get(path));
    return 'note';
  }
  if (indexes.length || payloads.length) {
    if (indexes.length > 1 || payloads.length > 1 || (indexes.length && payloads.length)) {
      throw Error('StarNote 文档索引无效或包含多本笔记');
    }
    let [path] = indexes;
    let archive = file;
    if (payloads.length) {
      const [payload] = payloads;
      const files = await unzip(file, {select: name => name === 'extraInfo' || name === payload});
      if (jsonValue(files.get('extraInfo')).version !== 2) throw Error('仅支持单本 StarNote v2 档案');
      archive = files.get(payload);
      const nestedIndexes = (await unzip(archive, {namesOnly:true})).filter(starIndex);
      if (nestedIndexes.length !== 1) throw Error('StarNote 文档索引无效');
      [path] = nestedIndexes;
    }
    const root = path.slice(0,-'note/pb/note_info'.length);
    const files = await unzip(archive, {select: name => name === path || name.startsWith(root+'virtual/page/pb/')});
    starPages(files,root);
    return 'starnote';
  }
  throw Error('无法识别的 .note 文件');
}

export async function shouldInspectNote(file, kind) {
  if (/\.(?:note|starnote)$/i.test(file.name)) return true;
  if (kind) return false;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return head[0] === 80 && head[1] === 75 && [3, 5].includes(head[2]);
}
