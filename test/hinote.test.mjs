import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {readFile} from 'node:fs/promises';
import {convert,sourceKind,targets} from '../src/converter.js';
import {unzip,zipStore} from '../src/archive.js';
import {importHiNote} from '../src/hinote.js';
import {importNotability} from '../src/notability.js';
import {importGoodNotes} from '../src/goodnotes.js';
import {importFreeNotes} from '../src/freenotes.js';
import {readPdf} from '../src/pdf.js';

const gzip = obj=>gzipSync(JSON.stringify(obj));
const record = (pageNumber,props={})=>gzip({customNotePageContent:{pageNumber,...props}});
const root = ['root.jhinote',gzip({customNoteContent:{pageRatio:.75}})];
const readers = {note:importNotability,goodnotes:importGoodNotes,freenotes:importFreeNotes};

test('HiNote conversion directions, pages sorted by number, deleted pages ignored',async()=>{
  assert.equal(sourceKind('文档.HINOTE'),'hinote');
  assert.deepEqual(targets('hinote'),['pdf','goodnotes','note','freenotes','marginpkg','starnote']);
  for (const kind of targets('hinote')) assert.ok(targets(kind).includes('hinote'));
  const bytes=zipStore([root,['pages/a.jhinote',record(2)],['pages/b.jhinote',record(1,{pageRatio:1})],['pages/c.jhinote',record(3,{isDelete:1})]]);
  const pdf=await readPdf((await convert(new File([bytes],'x.hinote'),'pdf')).bytes);
  assert.equal(pdf.getPageCount(),2);
  assert.equal(pdf.getPage(0).getHeight(),595.32);
});

test('HiNote rejects missing and invalid ink and duplicate page numbers',async()=>{
  const files=new Map([root,['pages/a.jhinote',record(1,{attachment:[{filePath:'/x.bin'}]})]]);
  await assert.rejects(importHiNote(files,'x'),/缺少/);
  files.set('files/x.bin',new Uint8Array(20));
  await assert.rejects(importHiNote(files,'x'),/笔迹/);
  files.set('pages/a.jhinote',record(1));
  files.set('pages/b.jhinote',record(1));
  await assert.rejects(importHiNote(files,'x'),/重复/);
});

const sample=process.env.HINOTE_SAMPLE ? await readFile(process.env.HINOTE_SAMPLE) : null;
test('HiNote 1.0.5 mixed pages and four local exports',{skip:!sample},async()=>{
  const file=new File([sample],'sample.hinote');
  const model=await importHiNote(await unzip(file),'sample');
  const strokes=p=>p.annotations.filter(a=>a.kind==='stroke');
  assert.equal(model.pages.flatMap(strokes).reduce((n,s)=>n+s.points.length,0),1166);
  assert.equal(model.pages[0].paper,null);
  assert.equal(model.pages[1].paper.index,0);
  for (const target of targets('hinote')) {
    const {bytes,pages}=await convert(file,target,{editableText:true});
    assert.equal(pages,2);
    if (target==='pdf') {
      assert.equal((await readPdf(bytes)).getPageCount(),2);
      continue;
    }
    const result=await readers[target](await unzip(bytes),'sample');
    assert.deepEqual(result.pages.map(p=>strokes(p).length),[17,1]);
    const objects=result.pages[0].annotations;
    assert.deepEqual(objects.filter(a=>a.kind==='text').map(a=>a.text),['Test']);
    assert.equal(objects.filter(a=>a.kind==='image').length,1);
    assert.ok(result.pages[1].paper);
    const [x,y]=strokes(model.pages[1])[0].points[0];
    const [u,v]=strokes(result.pages[1])[0].points[0];
    assert.ok(Math.hypot(x-u,y-v)<.1,target);
  }
});

test('Huawei mixed font runs keep Unicode ranges, style and alpha',async()=>{
  const files=new Map([root,['pages/a.jhinote',record(1,{pageElement:[{
    positionX:0,positionY:0,width:.5,height:.3,elementType:0,contentText:'中😀&',
    html:'<note><hw_font size="2"><b>中😀</b><font color="#80ff0000">&amp;</font></hw_font></note>'
  }]})]]);
  const {runs}=(await importHiNote(files,'x')).pages[0].annotations[0];
  assert.equal(runs[0].bold,true);
  assert.equal(runs[1].start,2);
  assert.equal(runs[1].color,'#ff0000');
  assert.equal(runs[1].opacity,128/255);
});

test('Huawei writer preserves variable width, native marker, layer order and attachment hashes',async()=>{
  const {exportHiNote}=await import('../src/hinote-export.js');
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const {gunzipSync}=await import('node:zlib');
  const {createHash}=await import('node:crypto');
  const line=stroke([[20,25],[44,77]],[1,3],'#734612',1);
  const marker=stroke([[10,13],[12,38]],[9,9],'#ffee00',.45,true);
  const text={kind:'text',rect:[30,30,150,110],fontSize:14,text:'A&B',color:'#111111'};
  const model=documentModel('demo',[sheet([300,400],null,[line,text,marker])]);
  assert.equal((await exportHiNote(model)).nativeStrokes,1);
  const result=await exportHiNote(model,{editableHiNote:true});
  const files=await unzip(result.bytes);
  const sha=b=>createHash('sha256').update(b).digest('hex');
  const md=JSON.parse(gunzipSync(files.get('custom_md.jhinote'))).customMdContents;
  for(const [name,bytes] of files) if(name.startsWith('files/'))
    assert.equal(md.find(m=>m.fileNameMdStr===sha(name.slice(6))).fileMdStr,sha(bytes));
  const [label,...ink]=(await importHiNote(files,'demo')).pages[0].annotations;
  assert.equal(label.text,text.text);
  assert.equal(ink.length,2);
  for(const [i,original] of [line,marker].entries()){
    assert.equal(ink[i].color,original.color);
    assert.ok(Math.abs(ink[i].opacity-original.opacity)<1e-5);
    original.points.forEach(([x,y],j)=>{
      assert.ok(Math.hypot(ink[i].points[j][0]-x,ink[i].points[j][1]-y)<1e-4);
      assert.ok(Math.abs(ink[i].width*ink[i].widthFactors[j]-original.width*original.widthFactors[j])<1e-4);
    });
  }
});

test('referenced Huawei M4A is opt-in and copied byte-for-byte to Notability',async()=>{
  const audio=Buffer.alloc(36);
  audio.writeUInt32BE(36,0);audio.write('moov',4);
  audio.writeUInt32BE(28,8);audio.write('mvhd',12);
  audio.writeUInt32BE(1000,28);audio.writeUInt32BE(14350,32);
  const attachment=[{filePath:'recordings/test.m4a',createTime:1700000000000}];
  const source=new File([zipStore([['root.jhinote',gzip({customNoteContent:{attachment}})],
    ['pages/a.jhinote',record(1)],['files/test.m4a',audio]])],'audio.hinote');
  for(const includeRecordings of [false,true]){
    const files=await unzip((await convert(source,'note',{includeRecordings})).bytes);
    const matches=[...files].filter(([path])=>path.endsWith('.m4a'));
    assert.equal(matches.length,Number(includeRecordings));
    if(includeRecordings) assert.ok(audio.equals(matches[0][1]));
  }
});
