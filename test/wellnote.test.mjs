import test from 'node:test';
import assert from 'node:assert/strict';
import {zipStore,unzip} from '../src/archive.js';
import {wellnoteStatus} from '../src/wellnote.js';
import {english} from '../src/language.js';
import {targets} from '../src/formats.js';
const archive=(...paths)=>zipStore(paths.map(path=>[path,new Uint8Array([1])]));
const sample=()=>archive('main/info.json','main/book/xnote.sqlite3');
test('Wellnote detection requires both markers and does not offer conversion',async()=>{
 assert.match(await wellnoteStatus(sample()),/已识别/);
 assert.match(await wellnoteStatus(archive('main/info.json')),/未识别/);
 assert.match(await wellnoteStatus(archive('main/book/xnote.sqlite3')),/未识别/);
 assert.match(english(await wellnoteStatus(new Uint8Array())),/Cannot read/);
 assert.ok(!targets('pdf').includes('wellnote'));
});
test('encrypted Wellnote metadata can be inspected without extraction',async()=>{
 const bytes=sample(),view=new DataView(bytes.buffer),first=view.getUint32(bytes.length-6,true);
 const second=first+46+view.getUint16(first+28,true);
 view.setUint16(second+8,1,true);view.setUint16(second+10,99,true);
 const status=await wellnoteStatus(new Blob([bytes]));
 assert.match(status,/已加密/);assert.match(english(status),/encrypted/);
 await assert.rejects(unzip(bytes),/无密码/);
});
