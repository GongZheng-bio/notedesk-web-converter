import {unzip} from './archive.js';
export async function wellnoteStatus(file) {
 let entries;
 try { entries=await unzip(file,{directoryOnly:true}); }
 catch { return '无法读取 Wellnote 目录，请检查文件或重新导出。'; }
 const info=entries.find(entry=>entry.name==='main/info.json');
 const db=entries.find(entry=>/^main\/[^/]+\/xnote\.sqlite3$/.test(entry.name));
 if (!info||!db) return '未识别出 Wellnote 笔记结构，请检查文件。';
 return db.encrypted||info.encrypted
  ? 'Wellnote 笔记已加密，无法直接转换。请从 Wellnote 导出含批注的 PDF，再添加 PDF。'
  : '已识别 Wellnote，暂不支持直接转换。请从 Wellnote 导出含批注的 PDF，再添加 PDF。';
}
