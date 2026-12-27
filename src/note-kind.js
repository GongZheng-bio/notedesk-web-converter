import {jsonValue, unzip} from './archive.js';
import {readPlist, UID} from './plist.js';
import {Wire} from './wire.js';

const starIndex = path => path.endsWith('/note/pb/note_info');
const starPayload = path => /^[^/]+\.note$/i.test(path);
const sessionPath = path => !path.startsWith('__MACOSX/') && /(^|\/)session\.plist$/i.test(path);

export function readStarPageIndex(bytes) {
  const info = new Wire(bytes).sub(1);
  const ids = JSON.parse(info.text(20)).pageNameList;
  const sizes = JSON.parse(info.text(12)).pageInfoMap;
  if (!Array.isArray(ids) || !ids.length || ids.length > 3000 || new Set(ids).size !== ids.length ||
      !sizes || !ids.every(id => typeof id === 'string' && id && Object.hasOwn(sizes, id) &&
        [sizes[id]?.width, sizes[id]?.height].every(n => Number.isFinite(n) && n > 0))) {
    throw Error('StarNote 页序或页面尺寸无效');
  }
  return {ids, sizes};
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
    const files = await unzip(archive, {select: name => name === path});
    readStarPageIndex(files.get(path));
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
