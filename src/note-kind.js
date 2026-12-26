import {unzip} from './archive.js';
export async function identifyNoteArchive(file) {
  const listed=await unzip(file,{namesOnly:true});
  const names=Array.isArray(listed) ? listed : listed?.names ?? Object.keys(listed ?? {});
  const session=names.some(path=>!path.startsWith('__MACOSX/')&&path.split('/').pop().toLowerCase()==='session.plist');
  const star=names.includes('extraInfo')&&names.some(path=>/^[^/]+\.note$/i.test(path)) || names.some(path=>path.endsWith('/note/pb/note_info'));
  if(session&&star)throw Error('无法区分混合的 .note 档案');
  if(session)return 'note';
  if(star)return 'starnote';
  throw Error('无法识别的 .note 文件');
}
