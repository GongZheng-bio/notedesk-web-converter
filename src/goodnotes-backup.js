import {unzip} from './archive.js';

export async function unpackGoodNotesBackup(file, available) {
  let notebookCount = 0;
  const entries = await unzip(file, {select(path) {
    const parts = path.split('/');
    const name = parts.at(-1);
    if (!/\.goodnotes$/i.test(name) || name.startsWith('._') || parts.includes('__MACOSX')) return false;
    notebookCount++;
    return notebookCount <= available;
  }});
  if (!notebookCount) throw Error('ZIP 中没有找到 .goodnotes 笔记。');
  return {
    files: [...entries].map(([path, bytes]) => new File([bytes], path.split('/').at(-1), {lastModified:file.lastModified})),
    truncated: notebookCount > available,
  };
}
