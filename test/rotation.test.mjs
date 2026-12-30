import test from 'node:test';
import assert from 'node:assert/strict';
import {documentModel,sheet} from '../src/model.js';
import {unzip} from '../src/archive.js';
import {readPlist,writePlist,UID} from '../src/plist.js';
import {exportNotability,importNotability} from '../src/notability.js';
import {exportGoodNotes,importGoodNotes} from '../src/goodnotes.js';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';
import {Wire,records} from '../src/wire.js';

const label=(rotation=0)=>({kind:'text',text:'横向文字 基础 ABC',fontKey:'ELEYANG-Spring-Regular',fontSize:18,
  color:'#173a7c',rect:[100,200,300,240],rotation});

test('Goodnotes native rotated text retains font, frame, angle and rotated bounds',async()=>{
  const annotations=[0,90,-90,180,32].map(label);
  const source=documentModel('旋转',[sheet([792,612],null,annotations)]);
  const result=await exportGoodNotes(source);
  assert.equal(result.nativeText,annotations.length);
  const files=await unzip(result.bytes);
  const restored=await importGoodNotes(files,'旋转');
  for(const [i,item] of restored.pages[0].annotations.entries()) {
    const original=annotations[i];
    assert.equal(item.text,original.text);
    assert.equal(item.fontKey,original.fontKey);
    assert.equal(item.color,original.color);
    assert.equal(item.fontSize,original.fontSize);
    assert.ok(Math.abs((item.rotation??0)-original.rotation)<1e-5);
    item.rect.forEach((v,j)=>assert.ok(Math.abs(v-original.rect[j])<1e-4));
  }
  const notePath=new Wire(records(files.get('index.notes.pb'))[0]).text(2);
  const rows=records(files.get(notePath));
  const rotated=new Wire(rows[3]).sub(8), bounds=rotated.sub(2);
  assert.equal(bounds.sub(1).num(1),180);
  assert.equal(bounds.sub(1).num(2),120);
  assert.equal(bounds.sub(2).num(1),40);
  assert.equal(bounds.sub(2).num(2),200);
  const fn=await importFreeNotes(await unzip((await exportFreeNotes(restored)).bytes),'往返');
  assert.equal(fn.pages[0].annotations[1].fontKey,annotations[1].fontKey);
  assert.ok(Math.abs(fn.pages[0].annotations[1].rotation-90)<1e-6);
});

for(const [paper,size] of [['letter',[792,612]],['a4',[841.89,595.28]],['legal',[1008,612]],['a3',[1190.55,841.89]]]) {
  test('Notability blank landscape '+paper+' keeps second-page text on its page',async()=>{
    const source=documentModel('横向',[sheet(size,null,[label()]),sheet(size,null,[label(90)])]);
    const files=await unzip((await exportNotability(source,{editableText:true})).bytes);
    const archive=readPlist(files.get('横向/Session.plist'),{preserveReals:true});
    const ref=id=>archive.$objects[id.index];
    const session=ref(archive.$top.$0), rich=ref(session.richText);
    const paperLayout=ref(session.NBNoteTakingSessionDocumentPaperLayoutModelKey);
    const attributes=ref(paperLayout.documentPaperAttributes);
    const add=value=>{archive.$objects.push(value);return new UID(archive.$objects.length-1);};
    attributes.paperOrientation=add('landscape');attributes.paperSize=add(paper);
    // Remove PDF layout references to exercise native paper orientation.
    for (const layout of [rich,paperLayout]) {
      for (const id of ref(layout.pageLayoutArray)['NS.objects']) {
        const entry=ref(id);
        const pairs=entry['NS.keys'].map((key,index)=>[key,entry['NS.objects'][index]])
          .filter(([key])=>!ref(key).startsWith('kPageLayoutPDF'));
        entry['NS.keys']=pairs.map(([key])=>key);
        entry['NS.objects']=pairs.map(([,value])=>value);
      }
    }
    ref(rich.pdfFiles)['NS.objects']=[];
    for (const path of files.keys()) if (path.startsWith('横向/PDFs/')) files.delete(path);
    files.set('横向/Session.plist',writePlist(archive));
    const model=await importNotability(files,'横向');
    assert.equal(model.pages.length,2);
    for(const [i,page] of model.pages.entries()) {
      assert.deepEqual(page.size,size);
      assert.equal(page.annotations.length,1);
      const item=page.annotations[0];
      assert.equal(item.text,label().text);assert.equal(item.fontKey,label().fontKey);
      item.rect.forEach((v,j)=>assert.ok(Math.abs(v-label().rect[j])<1e-4));
      assert.ok(Math.abs(item.rotation-i*90)<1e-6);
    }
    const gn=await exportGoodNotes(model);
    assert.equal(gn.nativeText,2);
    const reopened=await importGoodNotes(await unzip(gn.bytes),'回读');
    reopened.pages.forEach(page=>page.size.forEach((v,j)=>assert.ok(Math.abs(v-size[j])<1e-4)));
  });
}
